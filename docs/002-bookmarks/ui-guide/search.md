# Bookmarks in the toolbar and search list

[← Bookmarks](../README.md)

## Bookmark the open chats

Bookmarks what the open browsers show right now, as one chat. Clicking again removes the bookmark.

```yaml
who: anyone
page: main window
needs: a chat open in at least one browser
steps:
  - click: Bookmark this chat
see: the button turns into an amber bookmark with a tick
```

## Show only bookmarks in a search

```yaml
who: anyone
page: main window
steps:
  - type: a word, in the search box
  - click: Bookmarked only, at the top right of the list
see: only bookmarked chats holding that word
```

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
