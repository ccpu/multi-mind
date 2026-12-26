# Bookmarks

[← Docs index](../README.md) · Tasks: [bookmarks](../../.ai/tasks/002-bookmarks/README.md)

A bookmark marks a saved chat so it is easy to find again. A _chat_ here is the conversation open in one or more AI browsers at the same time, as the search list shows it.

| Toolbar button         | Icon                                                  | Does                                            |
| ---------------------- | ----------------------------------------------------- | ----------------------------------------------- |
| **Bookmark this chat** | `BookmarkPlus`, amber `BookmarkCheck` when bookmarked | bookmarks what the open browsers show right now |
| **Show bookmarks**     | `Bookmark`, filled amber while the list is shown      | lists every bookmarked chat                     |

How to use it: [search guide](ui-guide/search.md).

## The bookmarks list

- Each chat in the search list has a bookmark icon too, which adds or removes its bookmark.
- Removing a bookmark never deletes the chat; it stays in the search history.
- Opening a bookmark reopens its chat in every browser it was saved from.
- **Bookmarked only**, at the top right of the search list, narrows the list to bookmarks and keeps the words typed in the search box.
- Selecting the search box always shows the unfiltered list; only **Show bookmarks** and **Bookmarked only** filter it.
- A chat bookmarked before any prompt was sent from the app is listed by its page title, or by its provider names.

## Bookmark the open chats

```mermaid
flowchart TD
    CLICK(["Press Bookmark this chat"]) --> READ["Read the address and title<br/>of every open browser"]
    READ --> SKIP["Skip browsers on their start page"]
    SKIP --> KNOWN{"Saved chat with<br/>these addresses?"}
    KNOWN -->|bookmarked| REMOVE["Remove the bookmark"]
    KNOWN -->|not bookmarked| MARK["Bookmark it"]
    KNOWN -->|no| SAVE["Save the open chats as one chat,<br/>bookmarked"]
```

- Works for any open chat, including one typed straight into the site or opened from its sidebar, which the search history does not know yet.
- A start page is the site's own address with no chat in it, such as `https://claude.ai/new`. With no browser showing a chat, the button is disabled. Sign-in pages do not count as chats either.
- Other pages of a site, such as its settings, cannot be told from a chat and can be bookmarked.

## Decisions

- One press makes one bookmark for all open browsers together, because a saved chat already groups them and reopens them together.
- The two buttons have different icons, so "bookmark this" and "show my bookmarks" are not confused.
