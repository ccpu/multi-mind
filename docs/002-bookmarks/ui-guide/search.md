# Bookmarks in the search list

[← Bookmarks](../README.md)

## Bookmark a saved chat

Marks a chat from the search history so it is listed under **Show bookmarks**.

```yaml
who: anyone
page: main window
needs: a saved chat
steps:
  - click: Show all history
  - click: Add bookmark, on the chat
see: the chat's bookmark icon is filled amber
```

## Remove a bookmark

Takes the chat off the bookmarks list; it stays in the search history.

```yaml
who: anyone
page: main window
needs: a bookmarked chat
steps:
  - click: Show bookmarks
  - click: Remove bookmark, on the chat
see: the chat leaves the list; with none left, "No bookmarks found."
```
