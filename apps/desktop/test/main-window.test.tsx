import type {
  AppSettings,
  BrowserPromptRequest,
  GuestMessageEvent,
} from '@internal/multi-mind';
import type { GuestPane, OpenPage, SearchEntry } from '@internal/tauri-api';
import {
  createPromptPreset,
  DEFAULT_SETTINGS,
  DEFAULT_WEBSITES,
  OPEN_MESSAGE_PREFIX,
} from '@internal/multi-mind';
import { appApi, openExternal } from '@internal/tauri-api';
import { OverlayProvider } from '@internal/ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/windows/main/App';
import { onAiResponseCompleted } from '../src/windows/main/response-completion';

const settingsGet = vi.fn<() => Promise<AppSettings>>();
const settingsSave = vi.fn<(patch: Partial<AppSettings>) => Promise<AppSettings>>();
const newWindow = vi.fn<() => Promise<{ success: boolean; message: string }>>();
const guestSync = vi.fn<(panes: readonly GuestPane[]) => Promise<void>>();
const guestSendPrompt =
  vi.fn<(websiteId: string, request: BrowserPromptRequest) => Promise<void>>();
const guestNavigate = vi.fn<(websiteId: string, url: string) => Promise<void>>();
const searchAddPrompt = vi.fn<(prompt: string) => Promise<number>>();
const searchAddConversation =
  vi.fn<(promptId: number, websiteId: string) => Promise<number>>();
const searchUpdateConversation =
  vi.fn<(id: number, title: string, url: string) => Promise<void>>();
const searchPrompts =
  vi.fn<(query: string, all: boolean, bookmarks: boolean) => Promise<SearchEntry[]>>();
const searchDeleteChat = vi.fn<(id: number) => Promise<void>>();
const searchUpdateChat =
  vi.fn<(id: number, title?: string, bookmarked?: boolean) => Promise<void>>();
const searchFindOpenChat =
  vi.fn<
    (pages: readonly OpenPage[]) => Promise<{ id: number; bookmarked: boolean } | null>
  >();
const searchBookmarkOpenChat = vi.fn<(pages: readonly OpenPage[]) => Promise<void>>();
const guestUrl = vi.fn<(websiteId: string) => Promise<string>>();
const settingsListeners = new Set<(settings: AppSettings) => void>();
const guestListeners = new Set<(event: GuestMessageEvent) => void>();

vi.mock('@internal/tauri-api', () => ({
  openExternal: vi.fn(async () => undefined),
  appApi: {
    invoke: {
      getSettings: async () => settingsGet(),
      saveSettings: async (patch: Partial<AppSettings>) => settingsSave(patch),
      getSettingsLocation: async () => ({
        directory: 'C:\\settings',
        filePath: 'C:\\settings\\settings.json',
        defaultDirectory: 'C:\\settings',
        isDefault: true,
      }),
      newWindow: async () => newWindow(),
      getGuestConfig: async () => ({ bridgeKey: '_bridge' }),
      searchAddPrompt: async (prompt: string) => searchAddPrompt(prompt),
      searchAddConversation: async (promptId: number, websiteId: string) =>
        searchAddConversation(promptId, websiteId),
      searchUpdateConversation: async (id: number, title: string, url: string) =>
        searchUpdateConversation(id, title, url),
      searchPrompts: async (query: string, all: boolean, bookmarks: boolean) =>
        searchPrompts(query, all, bookmarks),
      searchDeleteChat: async (id: number) => searchDeleteChat(id),
      searchUpdateChat: async (id: number, title?: string, bookmarked?: boolean) =>
        searchUpdateChat(id, title, bookmarked),
      searchFindOpenChat: async (pages: readonly OpenPage[]) => searchFindOpenChat(pages),
      searchBookmarkOpenChat: async (pages: readonly OpenPage[]) =>
        searchBookmarkOpenChat(pages),
    },
    events: {
      onSettingsChanged: (callback: (settings: AppSettings) => void) => {
        settingsListeners.add(callback);
        return () => settingsListeners.delete(callback);
      },
      onGuestDownload: () => () => undefined,
      onGuestMessage: (callback: (event: GuestMessageEvent) => void) => {
        guestListeners.add(callback);
        return () => guestListeners.delete(callback);
      },
    },
    guest: {
      sync: async (panes: readonly GuestPane[]) => guestSync(panes),
      setVisible: async () => undefined,
      setOverlays: async () => true,
      run: vi.fn(async () => undefined),
      sendPrompt: async (websiteId: string, request: BrowserPromptRequest) =>
        guestSendPrompt(websiteId, request),
      cancelPrompt: vi.fn(),
      navigate: async (websiteId: string, url: string) => guestNavigate(websiteId, url),
      reload: async () => undefined,
      url: async (websiteId: string) => guestUrl(websiteId),
      cookies: async () => [],
      deleteCookies: async () => undefined,
      openDevtools: async () => undefined,
      openPopup: vi.fn(async () => undefined),
      popupMenu: async () => null,
    },
  },
}));

function stub(overrides: Partial<AppSettings> = {}): AppSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

/** Supplies the layout measurements jsdom cannot compute for a virtualized list. */
function mockSearchListSize(): void {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.hasAttribute('data-index') ? 96 : 340;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(384);
}

afterEach(() => vi.restoreAllMocks());

/** Stands in for Rust broadcasting a change made in the settings window. */
function broadcast(settings: AppSettings): void {
  settingsListeners.forEach((listener) => listener(settings));
}

/** The panes are only measured and sent down once the guest config arrives. */
async function waitForPanes(): Promise<GuestPane[]> {
  await waitFor(() => {
    expect(guestSync).toHaveBeenCalled();
  });

  const calls = guestSync.mock.calls as [readonly GuestPane[]][];

  return [...(calls.at(-1)?.[0] ?? [])];
}

beforeEach(() => {
  vi.clearAllMocks();
  settingsListeners.clear();
  guestListeners.clear();
  // The prompt box behaviour below is the same whichever editor is in it, and
  // the plain one is the one jsdom can be typed into.
  settingsGet.mockResolvedValue(stub({ promptEditor: 'plain' }));
  settingsSave.mockImplementation(async (patch) => stub(patch));
  newWindow.mockResolvedValue({
    success: true,
    message: 'Window "main-2" opened successfully.',
  });
  guestSync.mockResolvedValue(undefined);
  guestSendPrompt.mockResolvedValue(undefined);
  guestNavigate.mockResolvedValue(undefined);
  searchAddPrompt.mockResolvedValue(1);
  searchAddConversation.mockResolvedValue(1);
  searchUpdateConversation.mockResolvedValue(undefined);
  searchPrompts.mockResolvedValue([]);
  searchDeleteChat.mockResolvedValue(undefined);
  searchUpdateChat.mockResolvedValue(undefined);
  searchFindOpenChat.mockResolvedValue(null);
  searchBookmarkOpenChat.mockResolvedValue(undefined);
  guestUrl.mockImplementation(
    async (websiteId) => DEFAULT_WEBSITES.find((site) => site.id === websiteId)!.url,
  );
});

describe('main window', () => {
  it('renders the menu strip and the prompt panel', async () => {
    render(<App />);

    expect(screen.getByRole('button', { name: 'New Chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset Layout' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More options' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument();
    expect(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(settingsGet).toHaveBeenCalledTimes(1);
    });
  });

  it('no longer configures the prompt size from the menu strip', () => {
    render(<App />);

    expect(screen.queryByRole('button', { name: 'TexBox Size' })).not.toBeInTheDocument();
  });

  it('opens the settings dialog from the overflow menu', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Radix opens menus on pointerdown, which jsdom does not model; Enter does it.
    screen.getByRole('button', { name: 'More options' }).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
  });

  it('opens the prompt list from the overflow menu', async () => {
    const user = userEvent.setup();
    render(<App />);

    screen.getByRole('button', { name: 'More options' }).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Prompts' }));

    expect(await screen.findByRole('dialog', { name: 'Prompts' })).toBeInTheDocument();
  });

  /*
   * Another instance is another window in this process, because the signed-in
   * sites live in one browser profile that only one process may hold open.
   * Which window it becomes is Rust's to decide, so the press carries nothing.
   */
  it('opens another main window from the menu strip', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'New Window' }));

    expect(newWindow).toHaveBeenCalledTimes(1);
  });

  it('lists every enabled website as a toggle, unticked while closed', async () => {
    render(<App />);

    expect(await screen.findByRole('button', { name: 'CLAUDE' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CHATGPT' })).toBeInTheDocument();
  });

  it('presses a website toggle once its browser is open', async () => {
    const user = userEvent.setup();
    render(<App />);

    const claude = screen.getByRole('button', { name: 'CLAUDE' });
    expect(claude).toHaveAttribute('aria-pressed', 'false');

    await user.click(claude);

    expect(settingsSave).toHaveBeenCalledWith({ activeWebsites: ['claude'] });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'CLAUDE' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
  });

  it('drops a website from the menu strip once the settings window disables it', async () => {
    render(<App />);
    expect(await screen.findByRole('button', { name: 'CLAUDE' })).toBeInTheDocument();

    broadcast(
      stub({
        websites: DEFAULT_WEBSITES.map((website) =>
          website.id === 'claude' ? { ...website, enabled: false } : website,
        ),
      }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'CLAUDE' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'CHATGPT' })).toBeInTheDocument();
  });

  it('follows the prompt size the settings window broadcasts', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 20, autoShrinkSize: 15, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);

    // The stored settings have to have landed first, or the load resolving
    // after the broadcast would put the old size straight back.
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 15%"]')).not.toBeNull();
    });

    broadcast(stub({ panelButtonSize: 40, autoShrinkSize: 5, promptEditor: 'plain' }));

    await waitFor(() => {
      expect(container.querySelector('[style*="height: 5%"]')).not.toBeNull();
    });

    await user.type(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
      'hello',
    );

    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();
  });

  it('stays collapsed after a press outside, even holding text, until the box itself is pressed', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);
    const box = await screen.findByPlaceholderText(/Ask every enabled model/u);
    await user.type(box, 'hello');
    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();

    fireEvent.mouseDown(document.body);
    expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();

    // Nothing but the box itself opens it again: not the window resizing, and
    // not the settings changing.
    fireEvent(window, new Event('resize'));
    broadcast(stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }));
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();
    });

    await user.click(box);
    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();
  });

  it('stays open when the editor redraws the text pressed, as a double-click does', async () => {
    settingsGet.mockResolvedValue(stub({ panelButtonSize: 40, autoShrinkSize: 10 }));
    const { container } = render(<App />);
    const editor = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.CodeMirror');
      expect(element).not.toBeNull();
      return element!;
    });
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();
    });

    fireEvent.click(editor);
    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();

    // CodeMirror handles the press first and swaps the line out from under it.
    const line = document.createElement('span');
    editor.append(line);
    editor.addEventListener('mousedown', () => line.remove(), { once: true });
    fireEvent.mouseDown(line);

    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();
  });

  it('sets the collapsed size from the splitter while the box is shrunk', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();
    });

    screen.getByRole('separator', { name: 'Resize prompt box' }).focus();
    await user.keyboard('{ArrowUp}');

    expect(settingsSave).toHaveBeenCalledWith({ autoShrinkSize: 11 });
    expect(container.querySelector('[style*="height: 11%"]')).not.toBeNull();
  });

  it('sets the expanded size from the splitter once the box is open', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);
    await user.type(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
      'hello',
    );
    expect(container.querySelector('[style*="height: 40%"]')).not.toBeNull();

    screen.getByRole('separator', { name: 'Resize prompt box' }).focus();
    await user.keyboard('{ArrowDown}');

    expect(settingsSave).toHaveBeenCalledWith({ panelButtonSize: 39 });
    expect(container.querySelector('[style*="height: 39%"]')).not.toBeNull();
  });

  it('follows the pointer while the splitter is dragged, and keeps where it is let go', async () => {
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();
    });

    const handle = screen.getByRole('separator', { name: 'Resize prompt box' });
    vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 1000,
      height: 1000,
    } as DOMRect);

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 900 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 750 });

    expect(container.querySelector('[style*="height: 25%"]')).not.toBeNull();
    expect(settingsSave).not.toHaveBeenCalledWith({ autoShrinkSize: 25 });

    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 750 });

    expect(settingsSave).toHaveBeenCalledWith({ autoShrinkSize: 25 });
  });

  it('stops the splitter where the prompt box contents would start to overflow', async () => {
    settingsGet.mockResolvedValue(
      stub({ panelButtonSize: 40, autoShrinkSize: 10, promptEditor: 'plain' }),
    );
    const { container } = render(<App />);
    await waitFor(() => {
      expect(container.querySelector('[style*="height: 10%"]')).not.toBeNull();
    });

    const handle = screen.getByRole('separator', { name: 'Resize prompt box' });
    vi.spyOn(handle.parentElement!, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 1000,
      height: 1000,
    } as DOMRect);

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 900 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 995 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 995 });

    // 92px of a 1000px window.
    expect(settingsSave).toHaveBeenCalledWith({ autoShrinkSize: 9.2 });
  });

  it('builds the prompt box as a markdown editor by default', async () => {
    settingsGet.mockResolvedValue(stub());
    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelector('.EasyMDEContainer')).not.toBeNull();
    });
  });

  it('swaps the prompt box for a plain one when the setting says so', async () => {
    const { container } = render(<App />);

    expect(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
    ).toBeInTheDocument();
    expect(container.querySelector('.EasyMDEContainer')).toBeNull();
  });

  it('clears the prompt and records it in the history on submit', async () => {
    const user = userEvent.setup();
    render(<App />);

    const textbox = await screen.findByPlaceholderText(/Ask every enabled model/u);
    await user.type(textbox, 'first prompt');
    await user.click(screen.getByRole('button', { name: 'Submit' }));

    expect(textbox).toHaveValue('');

    await user.click(textbox);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');

    expect(textbox).toHaveValue('first prompt');
  });

  it('shows and dismisses a selector error in the affected browser pane', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['chatgpt'] }),
    );
    render(<App />);

    await user.type(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
      'hello',
    );
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(guestSendPrompt).toHaveBeenCalled());

    const attemptId = guestSendPrompt.mock.calls[0]?.[1].attemptId;
    expect(attemptId).toBeDefined();
    guestListeners.forEach((listener) =>
      listener({
        websiteId: 'chatgpt',
        message: `__prompt_error__${JSON.stringify({
          attemptId,
          kind: 'input',
          selector: '#missing',
        })}`,
      }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Selector not found');
    await user.click(
      screen.getByRole('button', { name: 'Dismiss chatgpt prompt error' }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('delivers completion to feature subscribers after submitting through the main prompt box', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['chatgpt'] }),
    );
    const completed = vi.fn();
    const stop = onAiResponseCompleted(completed);
    try {
      render(<App />);
      await user.type(
        await screen.findByPlaceholderText(/Ask every enabled model/u),
        'hello',
      );
      await user.click(screen.getByRole('button', { name: 'Submit' }));
      await waitFor(() => expect(guestSendPrompt).toHaveBeenCalled());
      const attemptId = guestSendPrompt.mock.calls[0]?.[1].attemptId;
      expect(attemptId).toBeDefined();
      for (const status of ['observing', 'generating', 'completed', 'completed']) {
        guestListeners.forEach((listener) =>
          listener({
            websiteId: 'chatgpt',
            message: `__response__${JSON.stringify({ attemptId, status, responseId: 'answer', url: 'https://chatgpt.com/c/one' })}`,
          }),
        );
      }
      expect(completed).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          websiteId: 'chatgpt',
          attemptId,
          responseId: 'answer',
        }),
      );
    } finally {
      stop();
    }
  });

  it('sends the prompt to the one browser picked under Conversation', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['chatgpt', 'claude'] }),
    );
    render(<App />);
    await waitForPanes();

    await user.type(
      await screen.findByPlaceholderText(/Ask every enabled model/u),
      'hello',
    );
    await user.click(screen.getByRole('button', { name: 'Conversation' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /claude/iu }),
    );

    await waitFor(() => {
      expect(guestSendPrompt).toHaveBeenCalledTimes(1);
    });
    expect(guestSendPrompt.mock.calls[0]?.[0]).toBe('claude');
    expect(guestSendPrompt.mock.calls[0]?.[1].prompt).toContain('hello');
  });

  /*
   * A ticked preset is a prompt of its own: the box being empty used to stop
   * the send outright, which left a preset-only prompt with no way out.
   */
  it.each(['', 'Unfinished draft'])(
    'sends an immediate preset alone with textbox content %j',
    async (draft) => {
      const user = userEvent.setup();
      settingsGet.mockResolvedValue(
        stub({
          promptEditor: 'plain',
          activeWebsites: ['claude', 'chatgpt'],
          prompts: [
            createPromptPreset({
              name: 'Quick',
              value: 'Quick prompt',
              sendImmediately: true,
              sendOnce: true,
              overrideOthers: true,
            }),
            {
              ...createPromptPreset({ value: 'Other preset', overrideOthers: true }),
              id: 'other',
            },
          ],
          activePrompts: ['other'],
        }),
      );
      render(<App />);
      await waitForPanes();
      const textbox = screen.getByPlaceholderText(/Ask every enabled model/u);
      if (draft !== '') {
        await user.type(textbox, draft);
      }

      await user.click(screen.getByRole('button', { name: 'Send Quick now' }));
      await user.click(screen.getByRole('button', { name: 'Send Quick now' }));

      expect(guestSendPrompt).toHaveBeenCalledTimes(4);
      expect(new Set(guestSendPrompt.mock.calls.map(([id]) => id))).toStrictEqual(
        new Set(['claude', 'chatgpt']),
      );
      for (const [, request] of guestSendPrompt.mock.calls) {
        expect(request.prompt).toBe('Quick prompt');
      }
      expect(textbox).toHaveValue(draft);
      expect(settingsSave).not.toHaveBeenCalled();
    },
  );

  it('does not include a previously ticked immediate preset on normal submit', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            ...createPromptPreset({
              name: 'Quick',
              value: 'Quick prompt',
              sendImmediately: true,
              overrideOthers: true,
            }),
            id: 'quick',
          },
        ],
        activePrompts: ['quick'],
      }),
    );
    render(<App />);
    await waitForPanes();
    await user.type(
      screen.getByPlaceholderText(/Ask every enabled model/u),
      'Typed prompt',
    );
    await user.click(screen.getByRole('button', { name: 'Submit' }));

    expect(guestSendPrompt).toHaveBeenCalledTimes(1);
    expect(guestSendPrompt.mock.calls[0]?.[1].prompt).toBe('Typed prompt');
  });

  it('sends the ticked presets on their own when the box is empty', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            location: 'start',
            sendImmediately: false,
            sendOnce: false,
            untickOnNewChat: false,
            overrideOthers: false,
          },
        ],
        activePrompts: ['terse'],
      }),
    );
    render(<App />);
    await waitForPanes();

    await user.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(guestSendPrompt).toHaveBeenCalledTimes(1);
    });
    expect(guestSendPrompt.mock.calls[0]?.[0]).toBe('claude');
    expect(guestSendPrompt.mock.calls[0]?.[1].prompt).toContain('Be terse.');
  });

  it('sends a use-once preset once per chat, keeping it ticked, until sent again or New Chat', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            location: 'start',
            sendImmediately: false,
            sendOnce: true,
            untickOnNewChat: false,
            overrideOthers: false,
          },
        ],
        activePrompts: ['terse'],
      }),
    );
    render(<App />);
    await waitForPanes();
    const textbox = screen.getByPlaceholderText(/Ask every enabled model/u);

    const submit = async (text: string) => {
      await user.type(textbox, text);
      await user.click(screen.getByRole('button', { name: 'Submit' }));
    };

    await submit('first');
    expect(screen.getByRole('checkbox', { name: 'Use Terse' })).toBeChecked();
    expect(settingsSave).not.toHaveBeenCalled();
    await submit('second');
    await user.click(screen.getByRole('button', { name: 'Send Terse again' }));
    await submit('third');
    await submit('fourth');
    await user.click(screen.getByRole('button', { name: 'New Chat' }));
    expect(
      screen.queryByRole('button', { name: 'Send Terse again' }),
    ).not.toBeInTheDocument();
    await submit('fifth');

    await waitFor(() => {
      expect(guestSendPrompt).toHaveBeenCalledTimes(5);
    });
    const scripts = guestSendPrompt.mock.calls.map((call) => call[1].prompt);
    expect(scripts.map((script) => script.includes('Be terse.'))).toStrictEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
  });

  it('sends a used preset again once it is unticked and ticked afresh', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            location: 'start',
            sendImmediately: false,
            sendOnce: true,
            untickOnNewChat: false,
            overrideOthers: false,
          },
        ],
        activePrompts: ['terse'],
      }),
    );
    render(<App />);
    await waitForPanes();
    const textbox = screen.getByPlaceholderText(/Ask every enabled model/u);
    const checkbox = screen.getByRole('checkbox', { name: 'Use Terse' });

    await user.type(textbox, 'first');
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await user.click(checkbox);
    await user.click(checkbox);
    await user.type(textbox, 'second');
    await user.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(guestSendPrompt).toHaveBeenCalledTimes(2);
    });
    expect(guestSendPrompt.mock.calls[1]?.[1].prompt ?? '').toContain('Be terse.');
  });

  it('sends only the overriding preset while it is ticked', async () => {
    const user = userEvent.setup();
    const preset = {
      location: 'end',
      sendImmediately: false,
      sendOnce: false,
      untickOnNewChat: false,
    } as const;
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            ...preset,
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            sendImmediately: false,
            sendOnce: true,
            overrideOthers: false,
          },
          {
            ...preset,
            id: 'json',
            name: 'JSON',
            value: 'Answer as JSON.',
            overrideOthers: true,
          },
        ],
        activePrompts: ['terse', 'json'],
      }),
    );
    render(<App />);
    await waitForPanes();

    await user.type(screen.getByPlaceholderText(/Ask every enabled model/u), 'ask');
    await user.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() => {
      expect(guestSendPrompt).toHaveBeenCalledTimes(1);
    });
    const script = guestSendPrompt.mock.calls[0]?.[1].prompt ?? '';
    expect(script).toContain('Answer as JSON.');
    expect(script).not.toContain('Be terse.');
    expect(screen.getByRole('checkbox', { name: 'Use Terse' })).toBeChecked();
  });

  it('unticks chat-only presets on startup and again in a new window', async () => {
    const user = userEvent.setup();
    const stored = stub({
      promptEditor: 'plain',
      prompts: [
        {
          id: 'chat',
          name: 'Chat only',
          value: 'For this chat.',
          location: 'end',
          sendImmediately: false,
          sendOnce: true,
          untickOnNewChat: true,
          overrideOthers: true,
        },
        {
          id: 'kept',
          name: 'Kept',
          value: 'Keep using this.',
          location: 'end',
          sendImmediately: false,
          sendOnce: true,
          untickOnNewChat: false,
          overrideOthers: false,
        },
      ],
      activePrompts: ['chat', 'kept'],
    });
    settingsGet.mockResolvedValue(stored);
    const firstWindow = render(<App />);

    expect(
      await screen.findByRole('checkbox', { name: 'Use Chat only' }),
    ).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Use Kept' })).toBeChecked();
    expect(settingsSave).toHaveBeenCalledExactlyOnceWith({ activePrompts: ['kept'] });

    await user.click(screen.getByRole('checkbox', { name: 'Use Chat only' }));
    expect(screen.getByRole('checkbox', { name: 'Use Chat only' })).toBeChecked();
    firstWindow.unmount();
    settingsSave.mockClear();

    render(<App />);

    expect(
      await screen.findByRole('checkbox', { name: 'Use Chat only' }),
    ).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Use Kept' })).toBeChecked();
    expect(settingsSave).toHaveBeenCalledExactlyOnceWith({ activePrompts: ['kept'] });
  });

  it('unticks the presets that last for one chat on New Chat', async () => {
    const user = userEvent.setup();
    const preset = {
      name: '',
      value: '',
      location: 'end',
      sendImmediately: false,
      sendOnce: false,
      overrideOthers: false,
    } as const;
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          { ...preset, id: 'chat', name: 'Chat only', untickOnNewChat: true },
          { ...preset, id: 'kept', name: 'Kept', untickOnNewChat: false },
        ],
        activePrompts: ['kept'],
      }),
    );
    render(<App />);
    await waitForPanes();

    expect(settingsSave).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: 'Use Chat only' }));
    expect(settingsSave).toHaveBeenCalledWith({ activePrompts: ['kept', 'chat'] });
    settingsSave.mockClear();
    await user.click(screen.getByRole('button', { name: 'New Chat' }));

    expect(settingsSave).toHaveBeenCalledExactlyOnceWith({ activePrompts: ['kept'] });
  });

  it('saves a prompt once with a conversation per provider and updates its address', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['claude', 'chatgpt'] }),
    );
    searchAddPrompt.mockResolvedValue(7);
    searchAddConversation.mockImplementation(async (_promptId, websiteId) =>
      websiteId === 'claude' ? 1 : 2,
    );
    render(<App />);
    await waitForPanes();

    await user.type(
      screen.getByPlaceholderText(/Ask every enabled model/u),
      'Compare these',
    );
    await user.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => {
      expect(searchAddConversation).toHaveBeenCalledWith(7, 'claude');
      expect(searchAddConversation).toHaveBeenCalledWith(7, 'chatgpt');
    });
    expect(searchAddPrompt).toHaveBeenCalledTimes(1);
    expect(searchAddPrompt).toHaveBeenCalledWith('Compare these');

    guestListeners.forEach((listener) =>
      listener({
        websiteId: 'chatgpt',
        message: '__page__{"url":"https://chatgpt.com/c/123","title":"Comparison"}',
      }),
    );
    await waitFor(() => {
      expect(searchUpdateConversation).toHaveBeenCalledWith(
        2,
        'Comparison',
        'https://chatgpt.com/c/123',
      );
    });
  });

  it('shows loading immediately and allows typing while history is still loading', async () => {
    const user = userEvent.setup();
    let finish: (entries: SearchEntry[]) => void = () => undefined;
    searchPrompts.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<App />);
    await waitForPanes();

    const input = screen.getByRole('textbox', { name: 'Search saved prompts' });
    await user.click(input);
    expect(await screen.findByText('Loading saved prompts…')).toBeInTheDocument();
    await user.type(input, 'cache');
    expect(input).toHaveValue('cache');
    finish([]);

    expect(await screen.findByText('No saved prompts found.')).toBeInTheDocument();
    expect(searchPrompts).toHaveBeenLastCalledWith('cache', false, false);
  });

  it('opens all history separately from the recent chats shown on focus', async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitForPanes();

    await user.click(screen.getByRole('textbox', { name: 'Search saved prompts' }));
    await waitFor(() => expect(searchPrompts).toHaveBeenCalledWith('', false, false));
    await user.click(screen.getByRole('button', { name: 'Show all history' }));
    await waitFor(() => expect(searchPrompts).toHaveBeenCalledWith('', true, false));
  });

  it('shows only bookmarked chats and says when there are none', async () => {
    mockSearchListSize();
    const user = userEvent.setup();
    searchPrompts.mockImplementation(async (_query, _all, bookmarks) =>
      bookmarks
        ? [
            {
              id: 12,
              title: 'Saved chat',
              bookmarked: true,
              prompt: 'A saved prompt',
              updatedAt: '',
              conversations: [],
            },
          ]
        : [],
    );
    render(<App />);
    await waitForPanes();

    const showBookmarks = screen.getByRole('button', { name: 'Show bookmarks' });
    await user.click(showBookmarks);
    expect(await screen.findByText('Bookmarks')).toBeInTheDocument();
    expect(searchPrompts).toHaveBeenLastCalledWith('', true, true);
    expect(showBookmarks).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    searchPrompts.mockResolvedValue([]);
    await user.click(showBookmarks);
    await user.click(showBookmarks);
    expect(await screen.findByText('No bookmarks found.')).toBeInTheDocument();
  });

  it('filters a search to bookmarks from the list itself, keeping the words typed', async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitForPanes();

    await user.type(
      screen.getByRole('textbox', { name: 'Search saved prompts' }),
      'cache',
    );
    expect(await screen.findByText('Search results')).toBeInTheDocument();
    const filter = screen.getByRole('button', { name: 'Bookmarked only' });
    expect(filter).toHaveAttribute('aria-pressed', 'false');

    await user.click(filter);
    await waitFor(() =>
      expect(searchPrompts).toHaveBeenLastCalledWith('cache', false, true),
    );
    expect(await screen.findByText('No bookmarks found.')).toBeInTheDocument();

    // Still there with nothing found, or the filter could not be taken off.
    await user.click(screen.getByRole('button', { name: 'Bookmarked only' }));
    await waitFor(() =>
      expect(searchPrompts).toHaveBeenLastCalledWith('cache', false, false),
    );
  });

  it('drops the bookmark filter when the search box is selected', async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitForPanes();

    const input = screen.getByRole('textbox', { name: 'Search saved prompts' });
    const showBookmarks = screen.getByRole('button', { name: 'Show bookmarks' });

    // With the bookmarks still on screen.
    await user.click(showBookmarks);
    expect(await screen.findByText('No bookmarks found.')).toBeInTheDocument();
    await user.click(input);
    expect(await screen.findByText('No saved prompts yet.')).toBeInTheDocument();
    expect(searchPrompts).toHaveBeenLastCalledWith('', true, false);
    expect(showBookmarks).toHaveAttribute('aria-pressed', 'false');

    // And after the list was closed, filtered from its own button.
    await user.click(screen.getByRole('button', { name: 'Bookmarked only' }));
    expect(await screen.findByText('No bookmarks found.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByText('No bookmarks found.')).not.toBeInTheDocument(),
    );
    await user.click(input);
    expect(await screen.findByText('No saved prompts yet.')).toBeInTheDocument();
    expect(searchPrompts).toHaveBeenLastCalledWith('', true, false);
  });

  it('names the icon-only toolbar buttons in a tooltip', async () => {
    const user = userEvent.setup();
    render(<App />);
    await waitForPanes();

    for (const name of ['More options', 'Show all history', 'Show bookmarks']) {
      await user.hover(screen.getByRole('button', { name }));
      expect(await screen.findByRole('tooltip', { name })).toBeInTheDocument();
    }
  });

  describe('bookmark this chat', () => {
    const chatUrl = 'https://claude.ai/chat/1';

    function openSites(...activeWebsites: string[]) {
      settingsGet.mockResolvedValue(stub({ promptEditor: 'plain', activeWebsites }));
    }

    function reportPage(websiteId: string, url: string, title: string) {
      guestListeners.forEach((listener) =>
        listener({ websiteId, message: `__page__${JSON.stringify({ url, title })}` }),
      );
    }

    const button = () => screen.getByRole('button', { name: 'Bookmark this chat' });

    it('is disabled while no browser is open or only start pages are', async () => {
      render(<App />);
      await waitForPanes();
      expect(button()).toBeDisabled();

      broadcast(
        stub({ promptEditor: 'plain', activeWebsites: ['claude', 'chatgpt', 'gemini'] }),
      );
      await waitFor(() => expect(guestUrl).toHaveBeenCalledWith('gemini'));
      expect(button()).toBeDisabled();
      expect(searchFindOpenChat).not.toHaveBeenCalled();
    });

    it('bookmarks the open chats without the start pages, then removes it again', async () => {
      const user = userEvent.setup();
      openSites('claude', 'chatgpt');
      guestUrl.mockImplementation(async (websiteId) =>
        websiteId === 'claude' ? chatUrl : 'https://chatgpt.com/',
      );
      let bookmarked = false;
      searchFindOpenChat.mockImplementation(async () =>
        bookmarked ? { id: 5, bookmarked } : null,
      );
      searchBookmarkOpenChat.mockImplementation(async () => {
        bookmarked = true;
      });
      searchUpdateChat.mockImplementation(async () => {
        bookmarked = false;
      });
      render(<App />);
      await waitForPanes();
      reportPage('claude', chatUrl, 'Turbo caching');
      await waitFor(() => expect(button()).toBeEnabled());
      expect(button()).toHaveAttribute('aria-pressed', 'false');

      await user.click(button());
      expect(searchBookmarkOpenChat).toHaveBeenCalledExactlyOnceWith([
        { websiteId: 'claude', title: 'Turbo caching', url: chatUrl },
      ]);
      await waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'true'));

      await user.click(button());
      expect(searchUpdateChat).toHaveBeenCalledExactlyOnceWith(5, undefined, false);
      await waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'false'));
    });

    it('notices a chat the site opened without reporting it once the toolbar is reached', async () => {
      const user = userEvent.setup();
      openSites('claude');
      render(<App />);
      await waitForPanes();
      await waitFor(() => expect(guestUrl).toHaveBeenCalled());
      expect(button()).toBeDisabled();

      guestUrl.mockResolvedValue(chatUrl);
      await user.hover(screen.getByRole('banner'));
      await waitFor(() => expect(button()).toBeEnabled());
    });

    it('says so when the bookmark could not be saved', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const user = userEvent.setup();
      openSites('claude');
      guestUrl.mockResolvedValue(chatUrl);
      searchBookmarkOpenChat.mockRejectedValue(new Error('disk full'));
      render(<App />);
      await waitForPanes();
      await waitFor(() => expect(button()).toBeEnabled());

      await user.click(button());
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Could not save changes. Try again.',
      );
      expect(button()).toHaveAttribute('aria-pressed', 'false');
    });
  });

  it('deletes saved chats only after confirmation and refreshes the list', async () => {
    mockSearchListSize();
    const user = userEvent.setup();
    let deleted = false;
    const entry: SearchEntry = {
      id: 12,
      title: 'Saved chat',
      prompt: 'A saved prompt',
      updatedAt: '',
      conversations: [],
    };
    searchPrompts.mockImplementation(async () => (deleted ? [] : [entry]));
    searchDeleteChat.mockImplementation(async () => {
      deleted = true;
    });
    render(
      <OverlayProvider>
        <App />
      </OverlayProvider>,
    );
    await waitForPanes();
    const input = screen.getByRole('textbox', { name: 'Search saved prompts' });
    await user.click(input);
    await user.click(await screen.findByRole('button', { name: 'Delete saved chat' }));
    let confirmation = await screen.findByRole('dialog', { name: 'Delete saved chat?' });
    expect(confirmation).toHaveTextContent('provider websites');
    await user.click(within(confirmation).getByRole('button', { name: 'Cancel' }));
    expect(searchDeleteChat).not.toHaveBeenCalled();

    await user.click(input);
    await user.click(await screen.findByRole('button', { name: 'Delete saved chat' }));
    confirmation = await screen.findByRole('dialog', { name: 'Delete saved chat?' });
    await user.click(
      within(confirmation).getByRole('button', { name: 'Delete permanently' }),
    );
    await waitFor(() => expect(searchDeleteChat).toHaveBeenCalledExactlyOnceWith(12));
    await user.click(input);
    expect(await screen.findByText('No saved prompts yet.')).toBeInTheDocument();
  });

  it('enables a disabled provider and opens a saved conversation', async () => {
    mockSearchListSize();
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        websites: DEFAULT_WEBSITES.map((website) =>
          website.id === 'chatgpt' ? { ...website, enabled: false } : website,
        ),
      }),
    );
    searchPrompts.mockResolvedValue([
      {
        id: 12,
        title: 'Comparison',
        prompt: 'Compare these',
        updatedAt: '2026-09-25 10:00:00',
        conversations: [
          {
            id: 3,
            websiteId: 'chatgpt',
            title: 'Comparison',
            url: 'https://chatgpt.com/c/123',
          },
        ],
      },
    ]);
    render(<App />);
    await screen.findByPlaceholderText(/Ask every enabled model/u);

    await user.type(
      screen.getByRole('textbox', { name: 'Search saved prompts' }),
      'Compare',
    );
    await user.click(await screen.findByRole('button', { name: /Compare these/u }));

    expect(settingsSave).toHaveBeenCalledWith(
      expect.objectContaining({
        activeWebsites: ['chatgpt'],
        websites: expect.arrayContaining([
          expect.objectContaining({ id: 'chatgpt', enabled: true }),
        ]),
      }),
    );
    await waitFor(() => {
      expect(guestNavigate).toHaveBeenCalledWith('chatgpt', 'https://chatgpt.com/c/123');
    });
  });

  it('lists a chat by its title and first prompt and opens all or one of its providers', async () => {
    mockSearchListSize();
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['claude', 'chatgpt'] }),
    );
    searchPrompts.mockResolvedValue([
      {
        id: 12,
        title: 'Turbo - ChatGPT',
        prompt: 'Cache turbo in CI',
        matchedPrompt: 'And in GitHub Actions?',
        updatedAt: '2026-09-25 10:00:00',
        conversations: [
          { id: 3, websiteId: 'claude', title: '', url: 'https://claude.ai/chat/1' },
          { id: 4, websiteId: 'chatgpt', title: 'Turbo', url: 'https://chatgpt.com/c/2' },
          { id: 5, websiteId: 'gemini', title: '', url: '' },
        ],
      },
    ]);
    render(<App />);
    await waitForPanes();

    // Focusing the empty box lists recent prompts.
    await user.click(screen.getByRole('textbox', { name: 'Search saved prompts' }));
    expect(await screen.findByText('Recent chats')).toBeInTheDocument();
    expect(searchPrompts).toHaveBeenCalledWith('', false, false);
    // The captured title, without the provider name, then the first prompt.
    expect(
      screen.getAllByRole('button', {
        name: /^Turbo\s*Cache turbo in CI\s*↳ And in GitHub Actions\?$/u,
      }),
    ).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Open gemini conversation' }),
    ).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Open chatgpt conversation' }));
    await waitFor(() => {
      expect(guestNavigate).toHaveBeenCalledWith('chatgpt', 'https://chatgpt.com/c/2');
    });
    expect(guestNavigate).not.toHaveBeenCalledWith('claude', 'https://claude.ai/chat/1');

    await user.click(screen.getByRole('textbox', { name: 'Search saved prompts' }));
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(guestNavigate).toHaveBeenCalledWith('claude', 'https://claude.ai/chat/1');
    });
  });

  it('sends nothing when the box is empty and no preset is ticked', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({ promptEditor: 'plain', activeWebsites: ['claude'] }),
    );
    render(<App />);
    await waitForPanes();

    await user.click(screen.getByRole('button', { name: 'Submit' }));

    expect(guestSendPrompt).not.toHaveBeenCalled();
  });

  /*
   * The preset text belongs to the sites, not to the box: what the user typed
   * is what comes back on Ctrl+Shift+Z.
   */
  it('keeps the presets out of the prompt history', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        activeWebsites: ['claude'],
        prompts: [
          {
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            location: 'start',
            sendImmediately: false,
            sendOnce: false,
            untickOnNewChat: false,
            overrideOthers: false,
          },
        ],
        activePrompts: ['terse'],
      }),
    );
    render(<App />);
    await waitForPanes();

    const textbox = screen.getByPlaceholderText(/Ask every enabled model/u);
    await user.type(textbox, 'first prompt');
    await user.click(screen.getByRole('button', { name: 'Submit' }));

    await user.click(textbox);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');

    expect(textbox).toHaveValue('first prompt');
  });

  it('writes a prompt preset added from the prompt panel back to the settings file', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'New prompt' }));

    expect(settingsSave).toHaveBeenCalledWith({
      prompts: [expect.objectContaining({ name: '', value: '', location: 'end' })],
    });
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
  });

  it('ticks a preset the settings file already holds', async () => {
    const user = userEvent.setup();
    settingsGet.mockResolvedValue(
      stub({
        promptEditor: 'plain',
        prompts: [
          {
            id: 'terse',
            name: 'Terse',
            value: 'Be terse.',
            location: 'start',
            sendImmediately: false,
            sendOnce: false,
            untickOnNewChat: false,
            overrideOthers: false,
          },
        ],
      }),
    );
    render(<App />);

    await user.click(await screen.findByRole('checkbox', { name: 'Use Terse' }));

    expect(settingsSave).toHaveBeenCalledWith({ activePrompts: ['terse'] });
  });

  /*
   * The Electron port put an actual `<webview>` in the tree. Here the page
   * lays out an empty box per site and Rust draws the browser over it, so what
   * has to be right is the list of boxes: one per open site, each with the URL
   * to start at and the scripts to run in it.
   */
  describe('embedded browsers', () => {
    it('opens a guest link in the OS default browser without creating a popup', async () => {
      render(<App />);
      await waitForPanes();

      const url = 'https://example.com/docs';
      guestListeners.forEach((listener) =>
        listener({
          websiteId: 'claude',
          message: `${OPEN_MESSAGE_PREFIX}${JSON.stringify({ url })}`,
        }),
      );

      expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
      expect(appApi.guest.openPopup).not.toHaveBeenCalled();
    });

    it('sends one pane per open site, with its scripts', async () => {
      settingsGet.mockResolvedValue(
        stub({ promptEditor: 'plain', activeWebsites: ['claude', 'chatgpt'] }),
      );
      render(<App />);

      const panes = await waitForPanes();

      expect(panes.map((pane) => pane.websiteId)).toStrictEqual(['claude', 'chatgpt']);
      expect(panes[0]?.url).toBe('https://claude.ai/new');
      expect(panes[0]?.scripts).toHaveLength(2);
      expect(panes[0]?.scripts.join('\n')).not.toContain('_find');
    });

    it('sends nothing at all while no site is open', async () => {
      render(<App />);
      await screen.findByPlaceholderText(/Ask every enabled model/u);

      const panes = await waitForPanes();

      expect(panes).toStrictEqual([]);
    });

    it('takes every open browser back to its URL on New Chat', async () => {
      const user = userEvent.setup();
      settingsGet.mockResolvedValue(
        stub({ promptEditor: 'plain', activeWebsites: ['claude'] }),
      );
      render(<App />);
      await waitForPanes();

      await user.click(screen.getByRole('button', { name: 'New Chat' }));

      expect(guestNavigate).toHaveBeenCalledWith('claude', 'https://claude.ai/new');
    });
  });
});
