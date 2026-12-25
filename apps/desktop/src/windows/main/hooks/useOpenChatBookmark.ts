import type { GuestPageReport, WebsiteInfo } from '@internal/multi-mind';
import type { OpenPage } from '@internal/tauri-api';
import { appApi } from '@internal/tauri-api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAiResponseCompleted } from '../response-completion';
import { isChatPage } from '../utils/chat-page';

export interface OpenChatBookmark {
  /** Whether any open browser shows a chat. */
  available: boolean;
  /** Whether the open chats are bookmarked together. */
  bookmarked: boolean;
  saving: boolean;
  /** Reads the browsers again. */
  refresh: () => void;
  /** Adds or removes the bookmark; rejects when that could not be saved. */
  toggle: () => Promise<void>;
}

export interface UseOpenChatBookmarkResult {
  openChat: OpenChatBookmark;
  /** Takes each browser's page reports, for their titles. */
  reportOpenPage: (websiteId: string, page: GuestPageReport) => void;
}

const NO_CHAT = { available: false, bookmarked: false };

/**
 * Follows whether the chats open in the browsers are bookmarked. Addresses are
 * always read live: a site can move to another chat without a page report.
 */
export function useOpenChatBookmark(
  websites: readonly WebsiteInfo[],
): UseOpenChatBookmarkResult {
  const [status, setStatus] = useState(NO_CHAT);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const titlesRef = useRef(new Map<string, string>());
  /** Only the latest read may set the status. */
  const readRef = useRef(0);
  const websitesRef = useRef(websites);
  websitesRef.current = websites;

  const readPages = useCallback(async (): Promise<OpenPage[]> => {
    const pages = await Promise.all(
      websitesRef.current.map(async (website) => {
        try {
          const url = await appApi.guest.url(website.id);
          const title = titlesRef.current.get(website.id) ?? '';
          return isChatPage(url, website) ? [{ websiteId: website.id, title, url }] : [];
        } catch {
          // The browser is still being created, or has just been closed.
          return [];
        }
      }),
    );
    return pages.flat();
  }, []);

  const read = useCallback(async () => {
    readRef.current += 1;
    const { current } = readRef;
    const pages = await readPages();
    let next = NO_CHAT;
    if (pages.length > 0) {
      const chat = await appApi.invoke.searchFindOpenChat(pages);
      next = { available: true, bookmarked: chat?.bookmarked ?? false };
    }
    if (readRef.current === current) {
      setStatus((previous) =>
        previous.available === next.available && previous.bookmarked === next.bookmarked
          ? previous
          : next,
      );
    }
  }, [readPages]);

  const refresh = useCallback(() => {
    read().catch((error: unknown) => {
      console.error('Failed to look up the open chats:', error);
    });
  }, [read]);

  const openIds = websites.map((website) => website.id).join('\u0000');
  useEffect(refresh, [refresh, openIds]);
  useEffect(() => onAiResponseCompleted(refresh), [refresh]);
  useEffect(
    () => () => {
      readRef.current += 1;
    },
    [],
  );

  const { bookmarked } = status;
  const toggle = useCallback(async () => {
    if (savingRef.current) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const pages = await readPages();
      if (pages.length > 0) {
        const chat = await appApi.invoke.searchFindOpenChat(pages);
        // A browser may have moved to another chat since the button was drawn;
        // one that already is what was asked for is left alone.
        if (!bookmarked && chat?.bookmarked !== true) {
          await appApi.invoke.searchBookmarkOpenChat(pages);
        } else if (bookmarked && chat?.bookmarked === true) {
          await appApi.invoke.searchUpdateChat(chat.id, undefined, false);
        }
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
      refresh();
    }
  }, [bookmarked, readPages, refresh]);

  const reportOpenPage = useCallback(
    (websiteId: string, page: GuestPageReport) => {
      titlesRef.current.set(websiteId, page.title);
      refresh();
    },
    [refresh],
  );

  const openChat = useMemo(
    () => ({ ...status, saving, refresh, toggle }),
    [status, saving, refresh, toggle],
  );
  return { openChat, reportOpenPage };
}
