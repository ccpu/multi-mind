# Bookmark the open chats

**Feature: [bookmarks](README.md)** · Status: done, checks pending · Depends on: [rename-to-bookmark](001-rename-to-bookmark.md)

**Docs:** [bookmark the open chats](../../../docs/002-bookmarks/README.md#bookmark-the-open-chats)

## Goal

A **Bookmark this chat** button in the toolbar, just before **Show bookmarks**, bookmarks the chats open in the AI browsers right now. Pressing it again removes the bookmark.

## Design

The flow is drawn in the [doc](../../../docs/002-bookmarks/README.md#bookmark-the-open-chats).

- **Button:** `BookmarkPlus` icon with `aria-pressed`, changing to an amber `BookmarkCheck` when the open chats are bookmarked; plain `Bookmark` is already **Show bookmarks**. Its own component, placed beside the search box's buttons in [SearchHistory.tsx](../../../apps/desktop/src/windows/main/components/search/SearchHistory.tsx). An open bookmarks list refreshes after a press, and removing the bookmark from the list updates the button.
- **Which pages:** on press, read each open browser's live address with the existing `guest_url` command, and its title from the last page report. Page reports alone are not enough: [guest.rs](../../../apps/desktop/src-tauri/src/guest.rs) sends one from `report_page` with the title, so an address change under the same title can be missed.
- **Start pages:** skip a browser whose address has the same origin and path as its `website.url` and no query. The query matters: Grok's start page is `x.com/i/grok`, and its chats may differ only by query. Skip non-HTTP addresses too.
- **Backend** in [search.rs](../../../apps/desktop/src-tauri/src/search.rs), taking pages as `{ websiteId, title, url }[]`:
  - **Look up:** the saved chat whose latest conversation has the same address for every given page; returns its id and whether it is bookmarked, or nothing. Used for the bookmarked state, refreshed when a page is reported or a browser opens or closes.
  - **Bookmark:** mark that chat, or save a new one (one `prompts` row with empty text, one conversation per page, bookmarked) in a single transaction. `group_chats` then joins later prompts sent in the same chats to it.
  - **Remove:** the existing `search_update_chat`.
  - Register each new command in [build.rs](../../../apps/desktop/src-tauri/build.rs), [lib.rs](../../../apps/desktop/src-tauri/src/lib.rs) and [default.json](../../../apps/desktop/src-tauri/capabilities/default.json), and wrap it in [tauri-api search.ts](../../../packages/tauri-api/src/search.ts).
- **Chats with no prompt text:** list one by its page title, or by its provider names when the title is empty. Once a prompt joins the chat, show the first non-empty prompt.
- **Toolbar space:** in a window about 930 px wide the search box already overlaps **New Chat** in [MenuBar.tsx](../../../apps/desktop/src/windows/main/components/MenuBar.tsx), and this button takes more room. Fix the overlap here.
- **Failure:** show the list's existing error style ("Could not save changes. Try again.").

## Done when

- [x] unit (Rust): bookmarking known addresses marks the existing chat; unknown ones create one bookmarked chat with a conversation per page; pressing twice creates no duplicate; a later prompt with the same addresses joins it.
- [x] unit (Rust): two different chats sharing one provider's address but not another's stay separate.
- [x] unit: the button is disabled with no browser open or only start pages, skips start pages, keeps an address that differs only by query, and shows as bookmarked only while the open chats are bookmarked.
- [x] unit: a chat with no prompt text shows its title, or its provider names.
- [x] unit: `pnpm --filter @app/desktop test`, `rust:test`, `rust:lint` and typecheck pass.
- [ ] live ([live-checks/app](../live-checks/app.md#bookmark-the-open-chats)): open a chat from Claude's own sidebar and one from ChatGPT's, press the button, start a New Chat, then open the bookmark → both chats are back.
- [x] live: at 930 px wide, no toolbar items overlap.
- [ ] live: the bookmark is still listed after an app restart.

## Open questions

- None.

## Report

- **Changes beyond the task file**
  - The search list has a **Bookmarked only** filter, and its heading now also shows while searching or when nothing is found.
  - The icon-only toolbar buttons have tooltips. Below 1024 px wide, **New Window**, **Reset Layout** and **New Chat** show only their icons, which fixes the overlap.
  - **Show bookmarks** always opens the bookmarks when the list is closed; it used to switch the filter off if it was still on.
  - Sign-in pages are skipped like start pages.
  - The button's state is also refreshed when the pointer enters the toolbar and when an answer completes, since a site can change chats without a page report.
- **Unverified**
  - The interface, including the 930 px check, was tried in a browser with a stand-in backend, not in the desktop app.
- **Needs you**
  - Run the checks in [live-checks/app](../live-checks/app.md#bookmark-the-open-chats).
