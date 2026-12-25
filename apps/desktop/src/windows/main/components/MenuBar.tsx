import type { WebsiteInfo } from '@internal/multi-mind';
import type { SearchConversation } from '@internal/tauri-api';
import type { OpenChatBookmark } from '../hooks/useOpenChatBookmark';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@pixpilot/shadcn';
import { ToggleButton } from '@pixpilot/shadcn-ui';
import {
  Columns3,
  Copy,
  EllipsisVertical,
  Library,
  MessageCircle,
  Settings,
} from 'lucide-react';
import { SearchHistory } from './search/SearchHistory';
import { ToolbarIconButton } from './ToolbarIconButton';
import { ToolbarLabelButton } from './ToolbarLabelButton';

interface MenuBarProps {
  /** The sites enabled in the settings window, in the order set there. */
  websites: readonly WebsiteInfo[];
  /** Includes disabled providers so saved results can re-enable them. */
  allWebsites: readonly WebsiteInfo[];
  /** Ids of the sites whose browser is open. */
  activeWebsites: readonly string[];
  /** The chats open in those browsers, for bookmarking them. */
  openChat: OpenChatBookmark;
  onReload: () => void;
  onResetLayout: () => void;
  onToggleWebsite: (websiteId: string) => void;
  onOpenSettings: () => void;
  /** Opens the full list of prompt presets. */
  onOpenPrompts: () => void;
  /** Opens another copy of this window, signed in to the same sites. */
  onNewWindow: () => void;
  /** Reopens saved conversations picked in the search box. */
  onOpenConversations: (conversations: readonly SearchConversation[]) => void;
}

/**
 * Port of the `menuStrip` built in `MainForm.Designer.cs` and
 * `MainForm.InitializeMenues`, rebuilt on `@pixpilot/shadcn-ui`. What is left
 * here are the actions; everything configurable moved to the settings window,
 * which is also what decides which site toggles appear on the right.
 */
export function MenuBar({
  websites,
  allWebsites,
  activeWebsites,
  openChat,
  onReload,
  onResetLayout,
  onToggleWebsite,
  onOpenSettings,
  onOpenPrompts,
  onNewWindow,
  onOpenConversations,
}: MenuBarProps) {
  return (
    <header
      onPointerEnter={openChat.refresh}
      className="grid h-10 shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,20rem)_minmax(max-content,1fr)] items-center gap-2 border-b bg-background px-2 select-none"
    >
      <div className="flex min-w-0 items-center gap-1">
        {/* `modal={false}` so closing the menu does not fight the settings dialog for focus. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolbarIconButton aria-label="More options">
              <EllipsisVertical />
            </ToolbarIconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-48">
            <DropdownMenuItem onSelect={onOpenSettings}>
              <Settings />
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onOpenPrompts}>
              <Library />
              Prompts
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <ToolbarLabelButton icon={<Copy />} label="New Window" onClick={onNewWindow} />
        <ToolbarLabelButton
          icon={<Columns3 />}
          label="Reset Layout"
          onClick={onResetLayout}
        />
        <ToolbarLabelButton
          icon={<MessageCircle />}
          label="New Chat"
          onClick={onReload}
        />
      </div>

      <SearchHistory
        websites={allWebsites}
        openChat={openChat}
        onOpenConversations={onOpenConversations}
      />

      <div className="flex min-w-0 items-center justify-end gap-1">
        {websites.map((website) => {
          const label = website.name === '' ? '(unnamed)' : website.name.toUpperCase();

          return (
            <ToggleButton
              key={website.id}
              size="xs"
              variant="ghost"
              checkedProps={{ variant: 'secondary' }}
              checked={activeWebsites.includes(website.id)}
              onChange={() => onToggleWebsite(website.id)}
              checkedContent={label}
              uncheckedContent={label}
            />
          );
        })}
      </div>
    </header>
  );
}
