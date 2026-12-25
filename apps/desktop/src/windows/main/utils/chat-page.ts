import type { WebsiteInfo } from '@internal/multi-mind';

const SIGN_IN_HOST = /^(?:accounts|auth|login)\./iu;
const SIGN_IN_PATH = /\/(?:log[-_]?in|sign[-_]?(?:in|up)|auth|oauth2?)(?:\/|$)/iu;

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function trimSlash(path: string): string {
  return path.replace(/\/+$/u, '');
}

/**
 * Whether a browser shows something worth coming back to, rather than the
 * site's start page or its sign-in. The query counts, since some sites tell
 * their chats apart by nothing else.
 */
export function isChatPage(url: string, website: WebsiteInfo): boolean {
  const page = parseUrl(url);
  if (page === null || !/^https?:$/u.test(page.protocol)) {
    return false;
  }
  if (SIGN_IN_HOST.test(page.hostname) || SIGN_IN_PATH.test(page.pathname)) {
    return false;
  }
  const start = parseUrl(website.url);
  return (
    start === null ||
    page.search !== '' ||
    page.origin !== start.origin ||
    trimSlash(page.pathname) !== trimSlash(start.pathname)
  );
}
