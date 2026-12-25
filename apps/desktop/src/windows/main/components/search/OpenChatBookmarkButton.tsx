import type { OpenChatBookmark } from '../../hooks/useOpenChatBookmark';
import { BookmarkCheck, BookmarkPlus } from 'lucide-react';
import { ToolbarIconButton } from '../ToolbarIconButton';

interface OpenChatBookmarkButtonProps {
  openChat: OpenChatBookmark;
  onToggle: () => void;
}

/** Bookmarks the chats open in the browsers right now, or removes that again. */
export function OpenChatBookmarkButton({
  openChat: { available, bookmarked, saving },
  onToggle,
}: OpenChatBookmarkButtonProps) {
  return (
    <ToolbarIconButton
      aria-label="Bookmark this chat"
      aria-pressed={bookmarked}
      tooltip={bookmarked ? 'Remove bookmark from this chat' : 'Bookmark this chat'}
      disabled={!available || saving}
      disabledTooltip={available ? undefined : 'Open or start a chat to bookmark it'}
      onClick={onToggle}
    >
      {bookmarked ? (
        <BookmarkCheck className="size-4 text-amber-500" />
      ) : (
        <BookmarkPlus className="size-4" />
      )}
    </ToolbarIconButton>
  );
}
