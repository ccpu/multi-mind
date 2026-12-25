import { DEFAULT_WEBSITES } from '@internal/multi-mind';
import { describe, expect, it } from 'vitest';
import { isChatPage } from '../src/windows/main/utils/chat-page';

function check(websiteId: string, url: string): boolean {
  return isChatPage(
    url,
    DEFAULT_WEBSITES.find((site) => site.id === websiteId)!,
  );
}

describe('isChatPage', () => {
  it.each([
    ['claude', 'https://claude.ai/new'],
    ['claude', 'https://claude.ai/new/'],
    ['chatgpt', 'https://chatgpt.com/#top'],
    ['claude', 'about:blank'],
    ['claude', ''],
    ['claude', 'https://claude.ai/login?returnTo=%2Fnew'],
    ['chatgpt', 'https://chatgpt.com/auth/login'],
    ['deepseek', 'https://chat.deepseek.com/sign_in'],
    ['gemini', 'https://accounts.google.com/v3/anything'],
  ])('%s at "%s" is no chat', (websiteId, url) => {
    expect(check(websiteId, url)).toBe(false);
  });

  it.each([
    ['claude', 'https://claude.ai/chat/1'],
    ['chatgpt', 'https://chatgpt.com/c/9'],
    // Only the query tells this one from the start page.
    ['grok', 'https://x.com/i/grok?conversation=1'],
    ['perplexity', 'https://www.perplexity.ai/search/how-to-login-1'],
  ])('%s at "%s" is a chat', (websiteId, url) => {
    expect(check(websiteId, url)).toBe(true);
  });
});
