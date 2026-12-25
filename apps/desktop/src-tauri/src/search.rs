//! Persistent prompt and conversation index. Only local main windows can call
//! these commands; guest pages report metadata through the existing bridge.
//!
//! Each submission is one `prompts` row, and each provider that accepted it is
//! one `conversations` row, so a prompt sent to several providers is saved
//! once, with every conversation it started. Search lists chats: prompts that
//! continued the same conversations are found and listed together, by the
//! first of them.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use tauri::State;
use url::Url;

const DATABASE_FILE_NAME: &str = "search.sqlite3";
/// Chats listed while the search box is empty.
const RECENT_LIMIT: usize = 20;
/// Newest matches that are ranked; older ones are left out.
const CANDIDATE_LIMIT: usize = 300;
const RESULT_LIMIT: usize = 50;
/// Words beyond this many are ignored rather than widening the query.
const MAX_TERMS: usize = 8;
/// Rows of the per-provider schema sent this close to the first row with the
/// same prompt are taken to be one submission when they are grouped.
const LEGACY_GROUP_SECONDS: i64 = 60;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchConversation {
    id: i64,
    website_id: String,
    title: String,
    url: String,
}

/// One chat, listed by its first prompt, with the latest conversation it has
/// on each provider.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchEntry {
    /// The first prompt's row ID.
    id: i64,
    /// A page title captured on one of the chat's conversations, or empty.
    title: String,
    custom_title: bool,
    bookmarked: bool,
    /// The first prompt sent in the chat.
    prompt: String,
    /// A later prompt that matches the search better than the first one.
    #[serde(skip_serializing_if = "Option::is_none")]
    matched_prompt: Option<String>,
    /// When the latest prompt was sent, as a SQLite UTC timestamp,
    /// `YYYY-MM-DD HH:MM:SS`.
    updated_at: String,
    conversations: Vec<SearchConversation>,
}

/// A chat page open in one of the browsers.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPage {
    website_id: String,
    title: String,
    url: String,
}

/// The saved chat that a set of open pages belongs to.
#[derive(Debug, PartialEq, Serialize)]
pub struct OpenChat {
    /// The first prompt's row ID.
    id: i64,
    bookmarked: bool,
}

/// Every saved prompt, oldest first and without its text, grouped into chats.
struct History {
    /// `(id, created_at)` of each prompt.
    prompts: Vec<(i64, String)>,
    /// Each prompt's conversations, by position in `prompts`.
    conversations: Vec<Vec<SearchConversation>>,
    /// Each chat's prompt positions, oldest first; the latest chat comes first.
    chats: Vec<Vec<usize>>,
    /// Each chat's title, by position in `chats`.
    titles: Vec<String>,
    custom_titles: Vec<bool>,
    bookmarks: Vec<bool>,
}

/// A prompt as copied between databases, without its row IDs.
struct StoredPrompt {
    prompt: String,
    created_at: String,
    conversations: Vec<StoredConversation>,
    custom_title: Option<String>,
    bookmarked: bool,
}

struct StoredConversation {
    website_id: String,
    title: String,
    url: String,
    created_at: String,
    updated_at: String,
}

struct SearchDatabase {
    path: PathBuf,
    connection: Connection,
}

#[derive(Clone)]
pub struct SearchStore(Arc<Mutex<SearchDatabase>>);

impl SearchStore {
    pub fn open(directory: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let path = directory.join(DATABASE_FILE_NAME);
        let connection = connect(&path)?;
        Ok(Self(Arc::new(Mutex::new(SearchDatabase {
            path,
            connection,
        }))))
    }

    /// Keeps SQLite work and waiting for its lock off the UI and async runtime threads.
    async fn run<T: Send + 'static>(
        &self,
        operation: impl FnOnce(Self) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let store = self.clone();
        tauri::async_runtime::spawn_blocking(move || operation(store))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Opens beside the active settings file, moving a database created by an
    /// older build in the default folder if one exists.
    pub fn open_for_settings(default: &Path, active: &Path) -> Result<Self, String> {
        let legacy = default.join(DATABASE_FILE_NAME);
        if default != active && legacy.exists() {
            let store = Self::open(default.to_path_buf())?;
            store.move_to(active)?;
            Ok(store)
        } else {
            Self::open(active.to_path_buf())
        }
    }

    /// Moves the live index with settings while preserving its row IDs. Entries
    /// already in the destination are appended to a staged copy before swap.
    pub fn move_to(&self, directory: &Path) -> Result<(), String> {
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        let target = directory.join(DATABASE_FILE_NAME);
        let mut database = self.0.lock().map_err(|error| error.to_string())?;
        if target == database.path {
            return Ok(());
        }
        if let (Ok(current), Ok(next)) =
            (fs::canonicalize(&database.path), fs::canonicalize(&target))
        {
            if current == next {
                return Ok(());
            }
        }

        let staged = directory.join(format!(".search-{}.sqlite3", rand::random::<u64>()));
        if let Err(error) = database
            .connection
            .execute("VACUUM INTO ?1", params![staged.to_string_lossy().as_ref()])
        {
            let _ = fs::remove_file(&staged);
            return Err(error.to_string());
        }

        let result = move_staged(&staged, &target);
        if result.is_err() {
            let _ = fs::remove_file(&staged);
        }
        result?;

        let next = connect(&target)?;
        let previous_path = std::mem::replace(&mut database.path, target);
        let previous = std::mem::replace(&mut database.connection, next);
        drop(previous);
        if let Err(error) = fs::remove_file(&previous_path) {
            eprintln!("Failed to remove the old search database: {error}");
        }
        Ok(())
    }

    fn add_prompt(&self, prompt: &str) -> Result<i64, String> {
        let database = self.0.lock().map_err(|error| error.to_string())?;
        let id = next_id(&database.connection, "prompts")?;
        database
            .connection
            .execute(
                "INSERT INTO prompts (id, prompt) VALUES (?1, ?2)",
                params![id, prompt],
            )
            .map_err(|error| error.to_string())?;
        Ok(id)
    }

    /// Links a provider to a prompt, once per provider.
    fn add_conversation(&self, prompt_id: i64, website_id: &str) -> Result<i64, String> {
        let database = self.0.lock().map_err(|error| error.to_string())?;
        let id = next_id(&database.connection, "conversations")?;
        database
            .connection
            .query_row(
                "INSERT INTO conversations (id, prompt_id, website_id) VALUES (?1, ?2, ?3)
                 ON CONFLICT (prompt_id, website_id)
                 DO UPDATE SET updated_at = CURRENT_TIMESTAMP
                 RETURNING id",
                params![id, prompt_id, website_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    }

    fn update_conversation(&self, id: i64, title: &str, url: &str) -> Result<(), String> {
        require_http(url)?;
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .connection
            .execute(
                "UPDATE conversations SET title = ?2, url = ?3,
                 updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                params![id, title, url],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// Removes the entire grouped chat and its local metadata atomically.
    fn delete_chat(&self, id: i64) -> Result<(), String> {
        let mut database = self.0.lock().map_err(|error| error.to_string())?;
        let history = load_history(&database.connection)?;
        let chat = history
            .chats
            .iter()
            .find(|chat| {
                chat.iter()
                    .any(|&position| history.prompts[position].0 == id)
            })
            .ok_or("Chat not found")?;
        let transaction = database
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        for &position in chat {
            transaction
                .execute(
                    "DELETE FROM prompts WHERE id = ?1",
                    params![history.prompts[position].0],
                )
                .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())
    }

    /// Every word must appear in one of a chat's prompts or in one of its
    /// conversation titles or URLs. Results are ranked by where the words were
    /// found, latest chat first within a rank; an empty query lists the most
    /// recent chats.
    fn update_chat(
        &self,
        id: i64,
        title: Option<String>,
        bookmarked: Option<bool>,
    ) -> Result<(), String> {
        let mut database = self.0.lock().map_err(|error| error.to_string())?;
        let history = load_history(&database.connection)?;
        let chat = history
            .chats
            .iter()
            .find(|chat| chat.iter().any(|&p| history.prompts[p].0 == id))
            .ok_or("Chat not found")?;
        let transaction = database
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        for &position in chat {
            let prompt_id = history.prompts[position].0;
            transaction
                .execute(
                    "INSERT INTO chat_metadata (prompt_id) VALUES (?1) ON CONFLICT DO NOTHING",
                    params![prompt_id],
                )
                .map_err(|e| e.to_string())?;
            if let Some(ref title) = title {
                let title = title.trim();
                if title.is_empty() {
                    return Err("Title cannot be empty".into());
                }
                transaction
                    .execute(
                        "UPDATE chat_metadata SET custom_title = ?2 WHERE prompt_id = ?1",
                        params![prompt_id, title],
                    )
                    .map_err(|e| e.to_string())?;
            }
            if let Some(bookmarked) = bookmarked {
                transaction
                    .execute(
                        "UPDATE chat_metadata SET favorite = ?2 WHERE prompt_id = ?1",
                        params![prompt_id, bookmarked],
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        transaction.commit().map_err(|error| error.to_string())
    }

    /// The latest saved chat holding every one of the pages.
    fn find_open_chat(&self, pages: &[OpenPage]) -> Result<Option<OpenChat>, String> {
        let database = self.0.lock().map_err(|error| error.to_string())?;
        let history = load_history(&database.connection)?;
        Ok(history.chat_of(pages).map(|index| OpenChat {
            id: history.prompts[history.chats[index][0]].0,
            bookmarked: history.bookmarks[index],
        }))
    }

    /// Bookmarks the chat the pages belong to. Pages that no saved chat holds
    /// are saved as one with an empty prompt, which later prompts sent in the
    /// same conversations join.
    fn bookmark_open_chat(&self, pages: &[OpenPage]) -> Result<(), String> {
        if pages.is_empty() {
            return Err("No chat is open.".into());
        }
        for page in pages {
            require_http(&page.url)?;
        }
        let mut database = self.0.lock().map_err(|error| error.to_string())?;
        let transaction = database
            .connection
            .transaction()
            .map_err(|error| error.to_string())?;
        let history = load_history(&transaction)?;
        let prompt_ids = if let Some(index) = history.chat_of(pages) {
            history.chats[index]
                .iter()
                .map(|&position| history.prompts[position].0)
                .collect()
        } else {
            let prompt_id = next_id(&transaction, "prompts")?;
            transaction
                .execute(
                    "INSERT INTO prompts (id, prompt) VALUES (?1, '')",
                    params![prompt_id],
                )
                .map_err(|error| error.to_string())?;
            for page in pages {
                transaction
                    .execute(
                        "INSERT INTO conversations (id, prompt_id, website_id, title, url)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![
                            next_id(&transaction, "conversations")?,
                            prompt_id,
                            page.website_id,
                            page.title,
                            page.url,
                        ],
                    )
                    .map_err(|error| error.to_string())?;
            }
            vec![prompt_id]
        };
        for prompt_id in prompt_ids {
            transaction
                .execute(
                    "INSERT INTO chat_metadata (prompt_id, favorite) VALUES (?1, 1)
                     ON CONFLICT (prompt_id) DO UPDATE SET favorite = 1",
                    params![prompt_id],
                )
                .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())
    }

    #[cfg(test)]
    fn search(&self, query: &str) -> Result<Vec<SearchEntry>, String> {
        self.search_options(query, false, false)
    }

    fn search_options(
        &self,
        query: &str,
        all: bool,
        bookmarks: bool,
    ) -> Result<Vec<SearchEntry>, String> {
        let database = self.0.lock().map_err(|error| error.to_string())?;
        let connection = &database.connection;
        let history = load_history(connection)?;
        let terms = search_terms(query);
        if terms.is_empty() {
            return (0..history.chats.len())
                .filter(|&index| !bookmarks || history.bookmarks[index])
                .take(if all || bookmarks {
                    usize::MAX
                } else {
                    RECENT_LIMIT
                })
                .map(|index| {
                    let mut first = String::new();
                    for &position in &history.chats[index] {
                        first = prompt_text(connection, history.prompts[position].0)?;
                        if !first.is_empty() {
                            break;
                        }
                    }
                    Ok(history.entry(index, first, None))
                })
                .collect();
        }

        // The prompts holding each word, matched in SQLite so their text
        // is only read for the chats that hold every word.
        let mut statement = connection
            .prepare_cached("SELECT id FROM prompts WHERE prompt LIKE ?1 ESCAPE '\\'")
            .map_err(|error| error.to_string())?;
        let matches = terms
            .iter()
            .map(|term| {
                statement
                    .query_map(params![like_pattern(term)], |row| row.get::<_, i64>(0))?
                    .collect::<Result<HashSet<_>, _>>()
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;

        let phrase = normalize(query);
        let mut ranked = Vec::new();
        for (index, chat) in history.chats.iter().enumerate() {
            if bookmarks && !history.bookmarks[index] {
                continue;
            }
            let conversations = chat
                .iter()
                .flat_map(|&position| &history.conversations[position])
                .collect::<Vec<_>>();
            let mut titles = conversations
                .iter()
                .map(|conversation| conversation.title.to_lowercase())
                .collect::<Vec<_>>();
            titles.push(history.titles[index].to_lowercase());
            let urls = conversations
                .iter()
                .map(|conversation| conversation.url.to_lowercase())
                .collect::<Vec<_>>();
            let found = terms.iter().zip(&matches).all(|(term, ids)| {
                chat.iter()
                    .any(|&position| ids.contains(&history.prompts[position].0))
                    || titles
                        .iter()
                        .chain(&urls)
                        .any(|text| text.contains(term.as_str()))
            });
            if !found {
                continue;
            }

            let mut prompts = chat
                .iter()
                .map(|&position| prompt_text(connection, history.prompts[position].0))
                .collect::<Result<Vec<_>, _>>()?;
            // Bookmarking open pages saves them without a prompt.
            prompts.retain(|prompt| !prompt.is_empty());
            let (order, best) = rank(&prompts, &titles, &phrase, &terms);
            let matched_prompt = best.map(|position| std::mem::take(&mut prompts[position]));
            let first = prompts.into_iter().next().unwrap_or_default();
            ranked.push((order, history.entry(index, first, matched_prompt)));
            if !all && !bookmarks && ranked.len() == CANDIDATE_LIMIT {
                break;
            }
        }
        // Stable, so each rank keeps the latest-first order of the chats.
        ranked.sort_by_key(|(order, _)| Reverse(*order));
        Ok(ranked
            .into_iter()
            .take(if all || bookmarks {
                usize::MAX
            } else {
                RESULT_LIMIT
            })
            .map(|(_, entry)| entry)
            .collect())
    }
}

impl History {
    /// The latest chat whose conversations include every one of the pages.
    fn chat_of(&self, pages: &[OpenPage]) -> Option<usize> {
        if pages.is_empty() {
            return None;
        }
        self.chats.iter().position(|chat| {
            let conversations = latest_conversations(chat, &self.conversations);
            pages.iter().all(|page| {
                conversations.iter().any(|conversation| {
                    conversation.website_id == page.website_id && conversation.url == page.url
                })
            })
        })
    }

    fn entry(&self, index: usize, prompt: String, matched_prompt: Option<String>) -> SearchEntry {
        let chat = &self.chats[index];
        let latest = chat[chat.len() - 1];
        SearchEntry {
            id: self.prompts[chat[0]].0,
            title: self.titles[index].clone(),
            custom_title: self.custom_titles[index],
            bookmarked: self.bookmarks[index],
            prompt,
            matched_prompt,
            updated_at: self.prompts[latest].1.clone(),
            conversations: latest_conversations(chat, &self.conversations),
        }
    }
}

fn require_http(url: &str) -> Result<(), String> {
    let parsed = Url::parse(url).map_err(|error| error.to_string())?;
    if matches!(parsed.scheme(), "http" | "https") {
        Ok(())
    } else {
        Err("Only HTTP or HTTPS conversation URLs can be saved.".into())
    }
}

fn connect(path: &Path) -> Result<Connection, String> {
    let mut connection = Connection::open(path).map_err(|error| error.to_string())?;
    initialize(&mut connection)?;
    Ok(connection)
}

fn initialize(connection: &mut Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS prompts (
                id INTEGER PRIMARY KEY,
                prompt TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS search_id_sequences (
                name TEXT PRIMARY KEY,
                last_id INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_metadata (
                prompt_id INTEGER PRIMARY KEY REFERENCES prompts (id) ON DELETE CASCADE,
                custom_title TEXT,
                -- Holds bookmarks. Keep the name: databases merged from elsewhere use it too.
                favorite INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS prompts_by_age ON prompts (created_at DESC, id DESC);
            CREATE TABLE IF NOT EXISTS conversations (
                id INTEGER PRIMARY KEY,
                prompt_id INTEGER NOT NULL REFERENCES prompts (id) ON DELETE CASCADE,
                website_id TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                url TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (prompt_id, website_id)
            );
            INSERT INTO search_id_sequences (name, last_id)
                SELECT 'prompts', COALESCE(MAX(id), 0) FROM prompts WHERE true
                ON CONFLICT(name) DO UPDATE SET last_id = MAX(last_id, excluded.last_id);
            INSERT INTO search_id_sequences (name, last_id)
                SELECT 'conversations', COALESCE(MAX(id), 0) FROM conversations WHERE true
                ON CONFLICT(name) DO UPDATE SET last_id = MAX(last_id, excluded.last_id);",
        )
        .map_err(|error| error.to_string())?;

    // Builds before prompts were grouped kept one row per provider.
    if !has_table(connection, "prompt_entries")? {
        return Ok(());
    }
    let legacy = read_legacy(connection)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    insert_history(&transaction, &legacy)?;
    transaction
        .execute_batch("DROP TABLE prompt_entries")
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())
}

fn has_table(connection: &Connection, name: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            params![name],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

/// Reserves IDs permanently so late page updates cannot target a new record.
fn next_id(connection: &Connection, table: &str) -> Result<i64, String> {
    let query = match table {
        "prompts" => "INSERT INTO search_id_sequences (name, last_id)
            VALUES ('prompts', (SELECT COALESCE(MAX(id), 0) + 1 FROM prompts))
            ON CONFLICT(name) DO UPDATE SET last_id = MAX(last_id, (SELECT COALESCE(MAX(id), 0) FROM prompts)) + 1
            RETURNING last_id",
        "conversations" => "INSERT INTO search_id_sequences (name, last_id)
            VALUES ('conversations', (SELECT COALESCE(MAX(id), 0) + 1 FROM conversations))
            ON CONFLICT(name) DO UPDATE SET last_id = MAX(last_id, (SELECT COALESCE(MAX(id), 0) FROM conversations)) + 1
            RETURNING last_id",
        _ => return Err("Unknown search ID sequence".into()),
    };
    connection
        .query_row(query, [], |row| row.get(0))
        .map_err(|error| error.to_string())
}

/// Lowercased, deduplicated words of a query.
fn search_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    for term in query.split_whitespace().map(str::to_lowercase) {
        if !terms.contains(&term) {
            terms.push(term);
        }
    }
    terms.truncate(MAX_TERMS);
    terms
}

fn like_pattern(term: &str) -> String {
    let escaped = term
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Ranks a chat holding every word, given its prompts and lowercased titles.
/// 3: a prompt holds the query as typed. 2: a prompt holds every word.
/// 1: every word is in a prompt or a conversation title. 0: a URL was needed.
///
/// Also returns the earliest prompt that matches best, when that is a later
/// one than the first.
fn rank(
    prompts: &[String],
    titles: &[String],
    phrase: &str,
    terms: &[String],
) -> (u8, Option<usize>) {
    let prompts = prompts
        .iter()
        .map(|prompt| normalize(prompt))
        .collect::<Vec<_>>();
    let scores = prompts
        .iter()
        .map(|prompt| {
            let words = terms
                .iter()
                .filter(|term| prompt.contains(term.as_str()))
                .count();
            (prompt.contains(phrase), words)
        })
        .collect::<Vec<_>>();
    // The last of equal maximums, so the earliest prompt when counting down.
    let best = (0..scores.len())
        .rev()
        .max_by_key(|&position| scores[position]);

    let in_text = |term: &String| {
        prompts
            .iter()
            .chain(titles)
            .any(|text| text.contains(term.as_str()))
    };
    let order = if scores.iter().any(|(phrase, _)| *phrase) {
        3
    } else if scores.iter().any(|(_, words)| *words == terms.len()) {
        2
    } else if terms.iter().all(in_text) {
        1
    } else {
        0
    };
    (order, best.filter(|&position| position > 0))
}

fn prompt_text(connection: &Connection, id: i64) -> Result<String, String> {
    connection
        .prepare_cached("SELECT prompt FROM prompts WHERE id = ?1")
        .map_err(|error| error.to_string())?
        .query_row(params![id], |row| row.get(0))
        .map_err(|error| error.to_string())
}

/// Reads every prompt's age and conversations, without the prompt text, and
/// groups them into chats.
fn load_history(connection: &Connection) -> Result<History, String> {
    let prompts = connection
        .prepare_cached("SELECT id, created_at FROM prompts ORDER BY created_at, id")
        .map_err(|error| error.to_string())?
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let positions = prompts
        .iter()
        .enumerate()
        .map(|(position, (id, _))| (*id, position))
        .collect::<HashMap<_, _>>();

    let mut conversations = vec![Vec::new(); prompts.len()];
    let rows = connection
        .prepare_cached(
            "SELECT id, prompt_id, website_id, title, url FROM conversations ORDER BY id",
        )
        .map_err(|error| error.to_string())?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(1)?,
                SearchConversation {
                    id: row.get(0)?,
                    website_id: row.get(2)?,
                    title: row.get(3)?,
                    url: row.get(4)?,
                },
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    for (prompt_id, conversation) in rows {
        if let Some(&position) = positions.get(&prompt_id) {
            conversations[position].push(conversation);
        }
    }

    let chats = group_chats(&conversations);
    let mut titles = chat_titles(&chats, &conversations);
    let metadata = connection
        .prepare("SELECT prompt_id, custom_title, favorite FROM chat_metadata")
        .map_err(|e| e.to_string())?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(id, title, bookmarked)| (id, (title, bookmarked)))
        .collect::<HashMap<_, _>>();
    let mut custom_titles = Vec::new();
    let mut bookmarks = Vec::new();
    for (index, chat) in chats.iter().enumerate() {
        let items = chat
            .iter()
            .filter_map(|&p| metadata.get(&prompts[p].0))
            .collect::<Vec<_>>();
        let custom = items.iter().find_map(|(title, _)| title.as_ref());
        if let Some(title) = custom {
            titles[index] = title.clone();
        }
        custom_titles.push(custom.is_some());
        bookmarks.push(items.iter().any(|(_, bookmarked)| *bookmarked));
    }
    Ok(History {
        prompts,
        conversations,
        chats,
        titles,
        custom_titles,
        bookmarks,
    })
}

/// Groups prompts, given oldest first, into chats, latest chat first. A prompt
/// continues an earlier one when one of its conversations has the same address
/// on the same provider — unless the two have different addresses on another
/// provider, as two chats do on a provider that keeps one address for all.
fn group_chats(conversations: &[Vec<SearchConversation>]) -> Vec<Vec<usize>> {
    let mut parent = (0..conversations.len()).collect::<Vec<_>>();
    // Each group's address on each provider, kept on its root.
    let mut addresses = conversations
        .iter()
        .map(|items| {
            items
                .iter()
                .filter(|conversation| !conversation.url.is_empty())
                .map(|conversation| (conversation.website_id.as_str(), conversation.url.as_str()))
                .collect::<HashMap<_, _>>()
        })
        .collect::<Vec<_>>();
    // The latest prompt with each address on each provider.
    let mut owners = HashMap::new();
    for (position, items) in conversations.iter().enumerate() {
        for conversation in items
            .iter()
            .filter(|conversation| !conversation.url.is_empty())
        {
            let key = (conversation.website_id.as_str(), conversation.url.as_str());
            if let Some(owner) = owners.insert(key, position) {
                join(&mut parent, &mut addresses, owner, position);
            }
        }
    }

    let mut chats: Vec<Vec<usize>> = Vec::new();
    let mut indexes = HashMap::new();
    for position in 0..conversations.len() {
        let root = find(&mut parent, position);
        let index = *indexes.entry(root).or_insert_with(|| {
            chats.push(Vec::new());
            chats.len() - 1
        });
        chats[index].push(position);
    }
    chats.sort_by_key(|chat| Reverse(chat.last().copied()));
    chats
}

fn find(parent: &mut [usize], mut position: usize) -> usize {
    while parent[position] != position {
        parent[position] = parent[parent[position]];
        position = parent[position];
    }
    position
}

/// Joins the groups of two prompts unless they have different addresses on
/// one provider.
fn join(parent: &mut [usize], addresses: &mut [HashMap<&str, &str>], a: usize, b: usize) {
    let (mut a, mut b) = (find(parent, a), find(parent, b));
    if a == b {
        return;
    }
    if addresses[a].len() < addresses[b].len() {
        std::mem::swap(&mut a, &mut b);
    }
    let conflict = addresses[b]
        .iter()
        .any(|(website, url)| addresses[a].get(website).is_some_and(|other| other != url));
    if conflict {
        return;
    }
    let moved = std::mem::take(&mut addresses[b]);
    addresses[a].extend(moved);
    parent[b] = a;
}

/// The latest title captured on each chat's conversations. A title that more
/// than one chat carries on a provider, such as the provider's own name, says
/// nothing about the chat and is passed over.
fn chat_titles(chats: &[Vec<usize>], conversations: &[Vec<SearchConversation>]) -> Vec<String> {
    let mut owners = HashMap::new();
    let mut generic = HashSet::new();
    for (index, chat) in chats.iter().enumerate() {
        for conversation in chat.iter().flat_map(|&position| &conversations[position]) {
            if conversation.title.is_empty() {
                continue;
            }
            let key = (
                conversation.website_id.as_str(),
                conversation.title.as_str(),
            );
            if *owners.entry(key).or_insert(index) != index {
                generic.insert(key);
            }
        }
    }
    chats
        .iter()
        .map(|chat| {
            chat.iter()
                .rev()
                .flat_map(|&position| &conversations[position])
                .find(|conversation| {
                    !conversation.title.is_empty()
                        && !generic.contains(&(
                            conversation.website_id.as_str(),
                            conversation.title.as_str(),
                        ))
                })
                .map(|conversation| conversation.title.clone())
                .unwrap_or_default()
        })
        .collect()
}

/// The latest conversation on each provider in a chat, passing over one that
/// never got an address for an earlier one that did.
fn latest_conversations(
    chat: &[usize],
    conversations: &[Vec<SearchConversation>],
) -> Vec<SearchConversation> {
    let mut latest: Vec<SearchConversation> = Vec::new();
    for conversation in chat
        .iter()
        .rev()
        .flat_map(|&position| &conversations[position])
    {
        match latest
            .iter_mut()
            .find(|item| item.website_id == conversation.website_id)
        {
            Some(item) if item.url.is_empty() && !conversation.url.is_empty() => {
                *item = conversation.clone();
            }
            Some(_) => {}
            None => latest.push(conversation.clone()),
        }
    }
    latest
}

/// Reads grouped prompts plus any rows still in the per-provider table.
fn read_history(connection: &Connection) -> Result<Vec<StoredPrompt>, String> {
    let mut history = Vec::new();
    if has_table(connection, "prompts")? {
        let mut statement = connection
            .prepare("SELECT id, prompt, created_at FROM prompts ORDER BY id")
            .map_err(|error| error.to_string())?;
        let prompts = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    StoredPrompt {
                        prompt: row.get(1)?,
                        created_at: row.get(2)?,
                        conversations: Vec::new(),
                        custom_title: None,
                        bookmarked: false,
                    },
                ))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        let positions = prompts
            .iter()
            .enumerate()
            .map(|(position, (id, _))| (*id, position))
            .collect::<HashMap<_, _>>();
        history = prompts.into_iter().map(|(_, prompt)| prompt).collect();
        if has_table(connection, "chat_metadata")? {
            let mut statement = connection
                .prepare("SELECT prompt_id, custom_title, favorite FROM chat_metadata")
                .map_err(|e| e.to_string())?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, title, bookmarked) = row.map_err(|e| e.to_string())?;
                if let Some(&position) = positions.get(&id) {
                    history[position].custom_title = title;
                    history[position].bookmarked = bookmarked;
                }
            }
        }

        let mut statement = connection
            .prepare(
                "SELECT prompt_id, website_id, title, url, created_at, updated_at
                 FROM conversations ORDER BY id",
            )
            .map_err(|error| error.to_string())?;
        let conversations = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    StoredConversation {
                        website_id: row.get(1)?,
                        title: row.get(2)?,
                        url: row.get(3)?,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    },
                ))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        for (prompt_id, conversation) in conversations {
            if let Some(&position) = positions.get(&prompt_id) {
                history[position].conversations.push(conversation);
            }
        }
    }
    if has_table(connection, "prompt_entries")? {
        history.extend(read_legacy(connection)?);
    }
    Ok(history)
}

/// Groups per-provider rows back into submissions: consecutive rows with the
/// same prompt, sent shortly after each other, to different providers.
fn read_legacy(connection: &Connection) -> Result<Vec<StoredPrompt>, String> {
    let mut statement = connection
        .prepare(
            "SELECT website_id, prompt, title, url, created_at, updated_at,
                    CAST(strftime('%s', created_at) AS INTEGER)
             FROM prompt_entries ORDER BY id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(1)?,
                row.get::<_, Option<i64>>(6)?.unwrap_or_default(),
                StoredConversation {
                    website_id: row.get(0)?,
                    title: row.get(2)?,
                    url: row.get(3)?,
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                },
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    let mut history: Vec<StoredPrompt> = Vec::new();
    let mut group_seconds = 0;
    for (prompt, seconds, conversation) in rows {
        match history.last_mut() {
            Some(last)
                if last.prompt == prompt
                    && seconds - group_seconds <= LEGACY_GROUP_SECONDS
                    && last
                        .conversations
                        .iter()
                        .all(|existing| existing.website_id != conversation.website_id) =>
            {
                last.conversations.push(conversation);
            }
            _ => {
                group_seconds = seconds;
                history.push(StoredPrompt {
                    prompt,
                    created_at: conversation.created_at.clone(),
                    conversations: vec![conversation],
                    custom_title: None,
                    bookmarked: false,
                });
            }
        }
    }
    Ok(history)
}

fn insert_history(connection: &Connection, history: &[StoredPrompt]) -> Result<(), String> {
    let mut add_prompt = connection
        .prepare("INSERT INTO prompts (id, prompt, created_at) VALUES (?1, ?2, ?3)")
        .map_err(|error| error.to_string())?;
    let mut add_conversation = connection
        .prepare(
            "INSERT OR IGNORE INTO conversations
             (id, prompt_id, website_id, title, url, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .map_err(|error| error.to_string())?;
    for stored in history {
        let prompt_id = next_id(connection, "prompts")?;
        add_prompt
            .execute(params![prompt_id, stored.prompt, stored.created_at])
            .map_err(|error| error.to_string())?;
        if stored.custom_title.is_some() || stored.bookmarked {
            connection.execute("INSERT INTO chat_metadata (prompt_id, custom_title, favorite) VALUES (?1, ?2, ?3)", params![prompt_id, stored.custom_title, stored.bookmarked]).map_err(|e| e.to_string())?;
        }
        for conversation in &stored.conversations {
            add_conversation
                .execute(params![
                    next_id(connection, "conversations")?,
                    prompt_id,
                    conversation.website_id,
                    conversation.title,
                    conversation.url,
                    conversation.created_at,
                    conversation.updated_at,
                ])
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn move_staged(staged: &Path, target: &Path) -> Result<(), String> {
    if target.exists() {
        let mut staged_connection = Connection::open(staged).map_err(|error| error.to_string())?;
        import_history(&mut staged_connection, target)?;
    }

    let backup = target.with_file_name(format!(".search-backup-{}.sqlite3", rand::random::<u64>()));
    if target.exists() {
        fs::rename(target, &backup).map_err(|error| error.to_string())?;
    }
    if let Err(error) = fs::rename(staged, target) {
        if backup.exists() {
            if let Err(restore_error) = fs::rename(&backup, target) {
                return Err(format!(
                    "{error}; destination database backup at {} could not be restored: {restore_error}",
                    backup.display()
                ));
            }
        }
        return Err(error.to_string());
    }
    if backup.exists() {
        if let Err(error) = fs::remove_file(&backup) {
            eprintln!("Failed to remove the old destination search database: {error}");
        }
    }
    Ok(())
}

fn import_history(destination: &mut Connection, source_path: &Path) -> Result<(), String> {
    let source = Connection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| error.to_string())?;
    let history = read_history(&source)?;
    let transaction = destination
        .transaction()
        .map_err(|error| error.to_string())?;
    insert_history(&transaction, &history)?;
    transaction.commit().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn search_add_prompt(
    store: State<'_, SearchStore>,
    prompt: String,
) -> Result<i64, String> {
    store.run(move |store| store.add_prompt(&prompt)).await
}

#[tauri::command]
pub async fn search_add_conversation(
    store: State<'_, SearchStore>,
    prompt_id: i64,
    website_id: String,
) -> Result<i64, String> {
    store
        .run(move |store| store.add_conversation(prompt_id, &website_id))
        .await
}

#[tauri::command]
pub async fn search_update_conversation(
    store: State<'_, SearchStore>,
    id: i64,
    title: String,
    url: String,
) -> Result<(), String> {
    store
        .run(move |store| store.update_conversation(id, &title, &url))
        .await
}

#[tauri::command]
pub async fn search_prompts(
    store: State<'_, SearchStore>,
    query: String,
    all: Option<bool>,
    bookmarks: Option<bool>,
) -> Result<Vec<SearchEntry>, String> {
    store
        .run(move |store| {
            store.search_options(&query, all.unwrap_or(false), bookmarks.unwrap_or(false))
        })
        .await
}

#[tauri::command]
pub async fn search_update_chat(
    store: State<'_, SearchStore>,
    id: i64,
    title: Option<String>,
    bookmarked: Option<bool>,
) -> Result<(), String> {
    store
        .run(move |store| store.update_chat(id, title, bookmarked))
        .await
}

#[tauri::command]
pub async fn search_find_open_chat(
    store: State<'_, SearchStore>,
    pages: Vec<OpenPage>,
) -> Result<Option<OpenChat>, String> {
    store.run(move |store| store.find_open_chat(&pages)).await
}

#[tauri::command]
pub async fn search_bookmark_open_chat(
    store: State<'_, SearchStore>,
    pages: Vec<OpenPage>,
) -> Result<(), String> {
    store
        .run(move |store| store.bookmark_open_chat(&pages))
        .await
}

#[tauri::command]
pub async fn search_delete_chat(store: State<'_, SearchStore>, id: i64) -> Result<(), String> {
    store.run(move |store| store.delete_chat(id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_store() -> SearchStore {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize(&mut connection).unwrap();
        SearchStore(Arc::new(Mutex::new(SearchDatabase {
            path: PathBuf::new(),
            connection,
        })))
    }

    /// Saves a prompt with one conversation per `(website, title, url)`.
    fn save(store: &SearchStore, prompt: &str, conversations: &[(&str, &str, &str)]) -> i64 {
        let id = store.add_prompt(prompt).unwrap();
        for (website_id, title, url) in conversations {
            let conversation = store.add_conversation(id, website_id).unwrap();
            store.update_conversation(conversation, title, url).unwrap();
        }
        id
    }

    fn prompts(entries: &[SearchEntry]) -> Vec<&str> {
        entries.iter().map(|entry| entry.prompt.as_str()).collect()
    }

    #[test]
    fn database_work_runs_off_the_calling_thread_and_shares_the_live_store() {
        let store = memory_store();
        let calling_thread = std::thread::current().id();
        let (worker_thread, id) = tauri::async_runtime::block_on(store.run(|store| {
            Ok((
                std::thread::current().id(),
                store.add_prompt("Background prompt")?,
            ))
        }))
        .unwrap();

        assert_ne!(worker_thread, calling_thread);
        assert_eq!(store.search("Background prompt").unwrap()[0].id, id);
    }

    #[test]
    fn deleting_a_chat_removes_its_followups_and_metadata_only() {
        let store = memory_store();
        let first = save(
            &store,
            "first",
            &[("claude", "First", "https://example.com/1")],
        );
        let followup = save(
            &store,
            "followup",
            &[("claude", "Next", "https://example.com/1")],
        );
        let other = save(
            &store,
            "other",
            &[("claude", "Other", "https://example.com/2")],
        );
        store
            .update_chat(first, Some("Bookmarked".into()), Some(true))
            .unwrap();

        store.delete_chat(followup).unwrap();
        assert_eq!(prompts(&store.search("").unwrap()), ["other"]);
        assert!(store.search("followup").unwrap().is_empty());
        let database = store.0.lock().unwrap();
        let deleted_rows: i64 = database
            .connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM conversations WHERE prompt_id IN (?1, ?2)) +
                    (SELECT COUNT(*) FROM chat_metadata WHERE prompt_id IN (?1, ?2))",
                params![first, followup],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(deleted_rows, 0);
        drop(database);
        assert!(store.delete_chat(first).is_err());
        assert_eq!(store.search("").unwrap()[0].id, other);
    }

    #[test]
    fn deleted_ids_cannot_be_reused_by_later_chats() {
        let store = memory_store();
        let old_prompt = save(
            &store,
            "old",
            &[("claude", "Old", "https://example.com/old")],
        );
        let old_conversation = store.search("").unwrap()[0].conversations[0].id;
        store.delete_chat(old_prompt).unwrap();

        let new_prompt = save(
            &store,
            "new",
            &[("claude", "New", "https://example.com/new")],
        );
        let new_conversation = store.search("").unwrap()[0].conversations[0].id;
        assert!(new_prompt > old_prompt);
        assert!(new_conversation > old_conversation);
        store
            .update_conversation(old_conversation, "Stale", "https://example.com/stale")
            .unwrap();
        assert_eq!(
            store.search("").unwrap()[0].conversations[0].url,
            "https://example.com/new"
        );
    }

    #[test]
    fn upgrading_existing_history_reserves_old_ids_before_deletion() {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize(&mut connection).unwrap();
        connection
            .execute("INSERT INTO prompts (id, prompt) VALUES (100, 'old')", [])
            .unwrap();
        connection
            .execute(
                "INSERT INTO conversations (id, prompt_id, website_id) VALUES (200, 100, 'claude')",
                [],
            )
            .unwrap();
        initialize(&mut connection).unwrap();
        let store = SearchStore(Arc::new(Mutex::new(SearchDatabase {
            path: PathBuf::new(),
            connection,
        })));
        store.delete_chat(100).unwrap();
        let prompt = store.add_prompt("new").unwrap();
        assert!(prompt > 100);
        assert!(store.add_conversation(prompt, "claude").unwrap() > 200);
    }

    #[test]
    fn bookmarks_and_custom_titles_survive_updates_and_filter_all_history() {
        let store = memory_store();
        let first = save(
            &store,
            "first",
            &[("claude", "Original", "https://example.com/1")],
        );
        let conversation = store.search("").unwrap()[0].conversations[0].id;
        store
            .update_chat(first, Some("My title".into()), Some(true))
            .unwrap();
        store
            .update_conversation(
                conversation,
                "Updated provider title",
                "https://example.com/1",
            )
            .unwrap();
        for i in 0..25 {
            save(&store, &format!("other {i}"), &[]);
        }
        assert_eq!(store.search("").unwrap().len(), 20);
        assert_eq!(store.search_options("", true, false).unwrap().len(), 26);
        let bookmarks = store.search_options("", false, true).unwrap();
        assert_eq!(bookmarks.len(), 1);
        assert_eq!(bookmarks[0].title, "My title");
        assert!(bookmarks[0].custom_title && bookmarks[0].bookmarked);
        assert_eq!(
            store.search_options("my title", false, true).unwrap().len(),
            1
        );
        store.update_chat(first, None, Some(false)).unwrap();
        assert!(store.search_options("", false, true).unwrap().is_empty());
        assert!(store.update_chat(first, Some("  ".into()), None).is_err());
    }

    #[test]
    fn chats_stored_as_favorites_are_read_as_bookmarked() {
        let store = memory_store();
        let marked = save(&store, "marked", &[]);
        save(&store, "plain", &[]);
        store
            .0
            .lock()
            .unwrap()
            .connection
            .execute(
                "INSERT INTO chat_metadata (prompt_id, favorite) VALUES (?1, 1)",
                params![marked],
            )
            .unwrap();

        let bookmarks = store.search_options("", false, true).unwrap();
        assert_eq!(prompts(&bookmarks), ["marked"]);
        assert_eq!(
            serde_json::to_value(&bookmarks[0]).unwrap()["bookmarked"],
            true
        );
    }

    fn open_pages(pages: &[(&str, &str, &str)]) -> Vec<OpenPage> {
        pages
            .iter()
            .map(|(website_id, title, url)| OpenPage {
                website_id: (*website_id).into(),
                title: (*title).into(),
                url: (*url).into(),
            })
            .collect()
    }

    #[test]
    fn bookmarking_open_pages_marks_the_chat_already_saved_with_them() {
        let store = memory_store();
        let claude = ("claude", "Turbo", "https://claude.ai/chat/1");
        let chatgpt = ("chatgpt", "Turbo", "https://chatgpt.com/c/9");
        let first = save(&store, "first", &[claude, chatgpt]);
        save(&store, "followup", &[claude, chatgpt]);
        let pages = open_pages(&[claude, chatgpt]);
        assert_eq!(
            store.find_open_chat(&pages).unwrap(),
            Some(OpenChat {
                id: first,
                bookmarked: false
            })
        );

        store.bookmark_open_chat(&pages).unwrap();
        assert!(store.find_open_chat(&pages).unwrap().unwrap().bookmarked);
        assert_eq!(store.search("").unwrap().len(), 1);

        store.update_chat(first, None, Some(false)).unwrap();
        assert!(!store.find_open_chat(&pages).unwrap().unwrap().bookmarked);
    }

    #[test]
    fn bookmarking_unknown_open_pages_saves_one_chat_that_later_prompts_join() {
        let store = memory_store();
        let claude = ("claude", "Turbo caching", "https://claude.ai/chat/1");
        let chatgpt = ("chatgpt", "ChatGPT", "https://chatgpt.com/c/9");
        let pages = open_pages(&[claude, chatgpt]);
        assert_eq!(store.find_open_chat(&pages).unwrap(), None);

        store.bookmark_open_chat(&pages).unwrap();
        store.bookmark_open_chat(&pages).unwrap();
        let bookmarks = store.search_options("", false, true).unwrap();
        assert_eq!(prompts(&bookmarks), [""]);
        assert_eq!(bookmarks[0].conversations.len(), 2);
        let found = store.search_options("caching", false, true).unwrap();
        assert_eq!(prompts(&found), [""]);

        save(&store, "How do I cache?", &[claude, chatgpt]);
        for query in ["", "cache", "caching"] {
            let joined = store.search_options(query, false, true).unwrap();
            assert_eq!(prompts(&joined), ["How do I cache?"], "query {query:?}");
            assert_eq!(joined[0].matched_prompt, None);
        }
    }

    #[test]
    fn open_pages_sharing_only_one_address_with_a_chat_are_another_chat() {
        let store = memory_store();
        let grok = ("grok", "", "https://x.com/i/grok");
        save(
            &store,
            "first chat",
            &[grok, ("claude", "", "https://claude.ai/chat/1")],
        );
        let pages = open_pages(&[grok, ("claude", "", "https://claude.ai/chat/2")]);
        assert_eq!(store.find_open_chat(&pages).unwrap(), None);

        store.bookmark_open_chat(&pages).unwrap();
        assert_eq!(store.search("").unwrap().len(), 2);
        assert_eq!(store.search_options("", false, true).unwrap().len(), 1);
    }

    #[test]
    fn rejects_open_pages_that_cannot_be_reopened() {
        let store = memory_store();
        assert!(store.bookmark_open_chat(&[]).is_err());
        assert_eq!(store.find_open_chat(&[]).unwrap(), None);
        let pages = open_pages(&[("claude", "", "about:blank")]);
        assert!(store.bookmark_open_chat(&pages).is_err());
        assert!(store.search("").unwrap().is_empty());
    }

    #[test]
    fn finds_substrings_and_treats_like_metacharacters_as_text() {
        let store = memory_store();
        save(
            &store,
            "Explain SQLite_% queries",
            &[("chatgpt", "SQLite guide", "https://chatgpt.com/c/abc123")],
        );
        save(&store, "Explain SQLite queries", &[]);

        assert_eq!(store.search("lite_%").unwrap().len(), 1);
        assert_eq!(store.search("abc12").unwrap().len(), 1);
        assert_eq!(store.search("GUIDE").unwrap().len(), 1);
        assert!(store.search("nothing").unwrap().is_empty());
    }

    #[test]
    fn lists_a_prompt_once_with_every_provider_it_was_sent_to() {
        let store = memory_store();
        let id = store.add_prompt("Cache turbo in CI").unwrap();
        let claude = store.add_conversation(id, "claude").unwrap();
        let gemini = store.add_conversation(id, "gemini").unwrap();
        assert_eq!(store.add_conversation(id, "claude").unwrap(), claude);
        store
            .update_conversation(gemini, "Turbo caching", "https://gemini.google.com/app/1")
            .unwrap();

        let results = store.search("turbo").unwrap();
        assert_eq!(results.len(), 1);
        let websites = results[0]
            .conversations
            .iter()
            .map(|conversation| conversation.website_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(websites, ["claude", "gemini"]);
        assert_eq!(
            results[0].conversations[1].url,
            "https://gemini.google.com/app/1"
        );
        assert!(store.add_conversation(id + 100, "claude").is_err());
    }

    #[test]
    fn matches_every_word_across_prompt_titles_and_urls() {
        let store = memory_store();
        save(
            &store,
            "can I use the current cache",
            &[(
                "gemini",
                "Caching Turborepo in GitHub Actions",
                "https://gemini.google.com/app/49",
            )],
        );
        save(&store, "github actions matrix", &[]);

        assert_eq!(
            prompts(&store.search("cache github").unwrap()),
            ["can I use the current cache"]
        );
        assert_eq!(prompts(&store.search("gemini   CACHE").unwrap()).len(), 1);
        assert_eq!(store.search("github").unwrap().len(), 2);
        assert!(store.search("cache matrix").unwrap().is_empty());
    }

    #[test]
    fn ranks_prompt_matches_above_title_and_url_matches() {
        let store = memory_store();
        save(&store, "rust errors in detail", &[]);
        save(&store, "how do I handle rust errors", &[]);
        save(&store, "errors, but in rust", &[]);
        save(
            &store,
            "unrelated question",
            &[("claude", "Rust errors", "https://claude.ai/chat/1")],
        );
        save(
            &store,
            "newest question",
            &[("claude", "", "https://claude.ai/rust/errors")],
        );

        assert_eq!(
            prompts(&store.search("rust errors").unwrap()),
            [
                "how do I handle rust errors",
                "rust errors in detail",
                "errors, but in rust",
                "unrelated question",
                "newest question",
            ]
        );
    }

    #[test]
    fn an_empty_query_lists_recent_prompts_newest_first() {
        let store = memory_store();
        save(&store, "first", &[]);
        save(&store, "second", &[]);

        assert_eq!(prompts(&store.search("  ").unwrap()), ["second", "first"]);
    }

    #[test]
    fn lists_follow_up_prompts_as_one_chat_by_its_first_prompt_and_title() {
        let store = memory_store();
        let first = save(
            &store,
            "How do I cache turbo?",
            &[
                ("claude", "Claude", "https://claude.ai/chat/1"),
                ("chatgpt", "ChatGPT", "https://chatgpt.com/c/9"),
            ],
        );
        save(
            &store,
            "Something else",
            &[("claude", "Claude", "https://claude.ai/chat/2")],
        );
        save(
            &store,
            "And in GitHub Actions?",
            &[
                (
                    "claude",
                    "Turbo caching - Claude",
                    "https://claude.ai/chat/1",
                ),
                ("chatgpt", "Turbo cache", "https://chatgpt.com/c/9"),
            ],
        );

        let recent = store.search("").unwrap();
        assert_eq!(
            prompts(&recent),
            ["How do I cache turbo?", "Something else"]
        );
        assert_eq!(recent[0].id, first);
        assert_eq!(recent[0].title, "Turbo caching - Claude");
        let urls = recent[0]
            .conversations
            .iter()
            .map(|conversation| conversation.url.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            urls,
            ["https://claude.ai/chat/1", "https://chatgpt.com/c/9"]
        );
        // "Claude" names more than one chat, so it is no chat's title.
        assert_eq!(recent[1].title, "");

        let found = store.search("github").unwrap();
        assert_eq!(prompts(&found), ["How do I cache turbo?"]);
        assert_eq!(
            found[0].matched_prompt.as_deref(),
            Some("And in GitHub Actions?")
        );
        assert_eq!(store.search("cache").unwrap()[0].matched_prompt, None);
        assert_eq!(store.search("turbo github").unwrap().len(), 1);
    }

    #[test]
    fn keeps_chats_apart_that_share_an_address_on_only_one_provider() {
        let store = memory_store();
        save(
            &store,
            "first chat",
            &[
                ("grok", "", "https://x.com/i/grok"),
                ("claude", "", "https://claude.ai/chat/1"),
            ],
        );
        save(
            &store,
            "second chat",
            &[
                ("grok", "", "https://x.com/i/grok"),
                ("claude", "", "https://claude.ai/chat/2"),
            ],
        );
        save(
            &store,
            "second chat, continued",
            &[
                ("grok", "", "https://x.com/i/grok"),
                ("claude", "", "https://claude.ai/chat/2"),
            ],
        );

        assert_eq!(
            prompts(&store.search("").unwrap()),
            ["second chat", "first chat"]
        );
    }

    fn create_legacy_table(connection: &Connection) {
        connection
            .execute_batch(
                "CREATE TABLE prompt_entries (
                    id INTEGER PRIMARY KEY,
                    website_id TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO prompt_entries (website_id, prompt, url, created_at) VALUES
                    ('gemini', 'Same prompt', 'https://gemini.google.com/app/1', '2026-09-25 10:00:00'),
                    ('chatgpt', 'Same prompt', 'https://chatgpt.com/c/1', '2026-09-25 10:00:02'),
                    ('chatgpt', 'Other prompt', '', '2026-09-25 10:01:00'),
                    ('gemini', 'Same prompt', '', '2026-09-25 11:00:00');",
            )
            .unwrap();
    }

    #[test]
    fn groups_rows_saved_per_provider_by_older_builds() {
        let mut connection = Connection::open_in_memory().unwrap();
        create_legacy_table(&connection);
        initialize(&mut connection).unwrap();
        assert!(!has_table(&connection, "prompt_entries").unwrap());
        let store = SearchStore(Arc::new(Mutex::new(SearchDatabase {
            path: PathBuf::new(),
            connection,
        })));

        let results = store.search("same").unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].updated_at, "2026-09-25 11:00:00");
        assert_eq!(results[1].conversations.len(), 2);
        assert_eq!(results[1].conversations[1].url, "https://chatgpt.com/c/1");
        assert_eq!(store.search("other").unwrap().len(), 1);
    }

    fn temp_root() -> PathBuf {
        let base = std::env::temp_dir().join("multi-mind-search-tests");
        fs::create_dir_all(&base).unwrap();
        let root = base.join(rand::random::<u64>().to_string());
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn clean(root: &Path) {
        let base = std::env::temp_dir()
            .join("multi-mind-search-tests")
            .canonicalize()
            .unwrap();
        let root = root.canonicalize().unwrap();
        assert!(root.starts_with(&base) && root != base);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn starts_beside_moved_settings_and_migrates_the_default_database() {
        let root = temp_root();
        let default = root.join("default");
        let active = root.join("My Drive").join("app-data").join("multi-mind");
        let legacy = SearchStore::open(default.clone()).unwrap();
        let id = save(
            &legacy,
            "Older prompt",
            &[("claude", "Older title", "https://claude.ai/chat/123")],
        );
        drop(legacy);

        fs::create_dir_all(&active).unwrap();
        fs::write(
            default.join("settings-location.json"),
            serde_json::json!({ "directory": active.display().to_string() }).to_string(),
        )
        .unwrap();
        let settings = crate::settings::SettingsStore::load(default.clone());
        assert_eq!(settings.directory(), active);

        let store = SearchStore::open_for_settings(&default, &settings.directory()).unwrap();
        assert!(active.join(DATABASE_FILE_NAME).exists());
        assert!(!default.join(DATABASE_FILE_NAME).exists());
        assert_eq!(store.search("Older prompt").unwrap()[0].id, id);
        drop(store);
        clean(&root);
    }

    #[test]
    fn moving_the_data_folder_merges_existing_history_and_preserves_live_ids() {
        let root = temp_root();
        let source = root.join("source");
        let target = root.join("target");
        let store = SearchStore::open(source.clone()).unwrap();
        let live_id = save(
            &store,
            "Live prompt",
            &[("chatgpt", "", "https://chatgpt.com/c/1")],
        );
        let other = SearchStore::open(target.clone()).unwrap();
        let target_id = save(
            &other,
            "Target prompt",
            &[("claude", "", "https://claude.ai/chat/1")],
        );
        other
            .update_chat(target_id, Some("Saved target".into()), Some(true))
            .unwrap();
        drop(other);

        store.move_to(&target).unwrap();
        assert!(!source.join(DATABASE_FILE_NAME).exists());
        assert_eq!(store.search("Live prompt").unwrap()[0].id, live_id);
        let merged = store.search("Target prompt").unwrap();
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].title, "Saved target");
        assert!(merged[0].bookmarked);
        assert_eq!(merged[0].conversations[0].url, "https://claude.ai/chat/1");
        store.add_prompt("After move").unwrap();
        drop(store);
        let reopened = SearchStore::open(target).unwrap();
        assert_eq!(reopened.search("After move").unwrap().len(), 1);
        drop(reopened);
        clean(&root);
    }

    #[test]
    fn moving_onto_a_database_from_an_older_build_groups_its_rows() {
        let root = temp_root();
        let target = root.join("target");
        fs::create_dir_all(&target).unwrap();
        create_legacy_table(&Connection::open(target.join(DATABASE_FILE_NAME)).unwrap());
        let store = SearchStore::open(root.join("source")).unwrap();
        save(&store, "Live prompt", &[]);

        store.move_to(&target).unwrap();
        assert_eq!(store.search("same").unwrap().len(), 2);
        assert_eq!(store.search("Live").unwrap().len(), 1);
        drop(store);
        clean(&root);
    }
}
