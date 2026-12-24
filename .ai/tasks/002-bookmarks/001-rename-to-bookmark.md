# Rename favorite chats to bookmarks

**Feature: [bookmarks](README.md)** · Status: done, checks pending · Depends on: none

**Docs:** [bookmarks](../../../docs/002-bookmarks/README.md#the-bookmarks-list)

## Goal

Marking a saved chat is called a bookmark and uses the bookmark icon everywhere. Behaviour is unchanged, and chats already marked as favorites show up as bookmarks.

## Design

- **Icons:** lucide `Bookmark` replaces `Star`, both on each chat in [SearchResultItem.tsx](../../../apps/desktop/src/windows/main/components/search/SearchResultItem.tsx) and on the toolbar's list button in [SearchHistory.tsx](../../../apps/desktop/src/windows/main/components/search/SearchHistory.tsx). Filled amber when on.
- **Text and labels:**

  | Now                     | New                   |
  | ----------------------- | --------------------- |
  | `Add to favorites`      | `Add bookmark`        |
  | `Remove from favorites` | `Remove bookmark`     |
  | `Show favorites`        | `Show bookmarks`      |
  | `Favorites` (heading)   | `Bookmarks`           |
  | `No favorites found.`   | `No bookmarks found.` |

- **Code names:** `favorite` → `bookmarked`, `favorites` → `bookmarks`, `onFavorite` → `onBookmark` in those components, [SearchResultList.tsx](../../../apps/desktop/src/windows/main/components/search/SearchResultList.tsx), [tauri-api search.ts](../../../packages/tauri-api/src/search.ts) and [search.rs](../../../apps/desktop/src-tauri/src/search.rs). The `invoke` argument names, the Rust command parameters and the serialized `SearchEntry` field must change together.
- **Database:** keep the `chat_metadata.favorite` column name, with a short comment saying it holds bookmarks. Renaming it would need a migration, and `search.rs` also reads this column from other databases when it merges them.

## Done when

- [x] unit: [search-result-list.test.tsx](../../../apps/desktop/test/search-result-list.test.tsx) and [main-window.test.tsx](../../../apps/desktop/test/main-window.test.tsx) use the new names; a test covers **Show bookmarks** requesting only bookmarked chats.
- [x] unit: the Rust tests in `search.rs` pass, including one that reads a chat stored with `favorite = 1` as bookmarked.
- [x] unit: `pnpm --filter @app/desktop test`, `rust:test` and typecheck pass.
- [x] No "favorite" is left in `apps/` or `packages/` source except the database column.
- [ ] live: a chat marked as a favorite before the change appears under **Show bookmarks** with a filled bookmark icon. → [live-checks/app](../live-checks/app.md#old-favorites)

## Open questions

- None.

## Report

- **Changes beyond the task file**
  - The toolbar button uses `Bookmark` instead of the planned `BookMarked`, as the user asked; [bookmark-open-chats](002-bookmark-open-chats.md) now uses `BookmarkPlus` and `BookmarkCheck`.
  - Added a [UI guide](../../../docs/002-bookmarks/ui-guide/search.md) for adding and removing a bookmark.
- **Unverified**
  - The interface was tried in a browser with a stand-in backend, not in the desktop app with real saved chats.
  - Rust is not installed on this PC, so its format, lint and tests ran on Linux in Docker. The Windows-only code was not compiled; this task did not change it.
- **Risks before production**
  - The search box overlaps **New Chat** in a window about 930 px wide; it did before this task too. Moved to [bookmark-open-chats](002-bookmark-open-chats.md).
- **Needs you**
  - Run the check in [live-checks/app](../live-checks/app.md#old-favorites).
