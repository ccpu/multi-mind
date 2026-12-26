import type { PromptPreset, PromptPresetDraft } from '@internal/multi-mind';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { promptPresetLabel } from '@internal/multi-mind';
import { Checkbox, cn } from '@pixpilot/shadcn';
import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@pixpilot/shadcn-ui';
import { RotateCcw, SendHorizontal, Settings } from 'lucide-react';
import { useCallback, useId, useState } from 'react';
import { OverriddenTooltip } from './OverriddenTooltip';
import { promptSurface } from './prompt-surface';
import { PromptPresetForm } from './PromptPresetForm';

/**
 * The look of the pill. The real badge and the one the row is measured with
 * share it, because a measurement is only worth anything if it is of the same
 * box.
 */
function pillClass(checked: boolean): string {
  return cn(
    'relative flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs',
    checked
      ? 'border-secondary bg-secondary text-secondary-foreground'
      : 'text-muted-foreground',
  );
}

interface PromptPresetBadgeProps {
  preset: PromptPreset;
  checked: boolean;
  /** A ticked use-once preset that has already gone out in this chat. */
  used: boolean;
  /** The ticked presets leaving this one out; empty when nothing does. */
  overriddenBy: readonly PromptPreset[];
  onToggle: (promptId: string) => void;
  onReuse: (promptId: string) => void;
  onChange: (promptId: string, draft: PromptPresetDraft) => void;
  onRemove: (promptId: string) => void;
}

/**
 * One preset above the prompt box. Clicking anywhere on it ticks it, which
 * decides whether it wraps the prompt, or sends it if it is an immediate one.
 * Hovering it shows a settings button that opens the editor over the badge
 * itself, so a wording can be fixed without leaving the prompt. Dragging it
 * reorders the library. It has to sit inside the bar's `SortableContext`.
 *
 * A use-once preset that has gone out stays ticked but fades, and grows a
 * button that lets it go out with one more message.
 */
export function PromptPresetBadge({
  preset,
  checked,
  used,
  overriddenBy,
  onToggle,
  onReuse,
  onChange,
  onRemove,
}: PromptPresetBadgeProps) {
  const [open, setOpen] = useState(false);
  const controlId = useId();
  const label = promptPresetLabel(preset);
  const overridden = overriddenBy.length > 0;

  const handleToggle = useCallback(() => onToggle(preset.id), [onToggle, preset.id]);

  const handleReuse = useCallback(() => onReuse(preset.id), [onReuse, preset.id]);

  const handleChange = useCallback(
    (draft: PromptPresetDraft) => onChange(preset.id, draft),
    [onChange, preset.id],
  );

  const handleRemove = useCallback(() => {
    onRemove(preset.id);
    setOpen(false);
  }, [onRemove, preset.id]);

  /*
   * The whole pill is the drag source, with no handle of its own. Clicking it
   * still works: the bar's sensor only starts a drag once the pointer has
   * moved, and swallows the click that ends one.
   */
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: preset.id,
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <OverriddenTooltip overriddenBy={overriddenBy}>
        <PopoverAnchor asChild>
          {/*
            A label, so a click anywhere on the pill lands on its main control:
            the tick, or the send arrow. The other buttons keep their own clicks.
          */}
          <label
            ref={setNodeRef}
            htmlFor={controlId}
            {...listeners}
            title={used ? `${label} was sent in this chat` : label}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            className={cn(
              pillClass(!preset.sendImmediately && checked),
              'group/badge cursor-pointer',
              overridden && 'opacity-50',
              isDragging && 'z-10 cursor-grabbing shadow-md',
            )}
          >
            {preset.sendImmediately ? (
              <Button
                id={controlId}
                type="button"
                variant="ghost"
                size="icon"
                className="size-3.5 p-0 [&_svg]:size-3.5"
                aria-label={`Send ${label} now`}
                title={`Send ${label} to enabled pages`}
                onClick={handleToggle}
              >
                <SendHorizontal className="-rotate-90" />
              </Button>
            ) : (
              <Checkbox
                id={controlId}
                className={cn('size-3.5', used && !overridden && 'opacity-50')}
                checked={checked}
                aria-label={`Use ${label}`}
                onCheckedChange={handleToggle}
              />
            )}
            {used && (
              <button
                type="button"
                aria-label={`Send ${label} again`}
                title={`Send ${label} again with the next message`}
                className="text-muted-foreground hover:text-foreground"
                onClick={handleReuse}
              >
                <RotateCcw className="size-3" />
              </button>
            )}
            <span
              className={cn('max-w-40 truncate', used && !overridden && 'opacity-50')}
            >
              {label}
            </span>
            {/*
              Laid over the end of the label, so it takes no room of its own. Its
              solid background hides the text under it.
            */}
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={`Edit ${label}`}
                title={`Edit ${label}`}
                className="absolute inset-y-0 right-0 flex w-5 items-center justify-center rounded-r-md bg-background text-muted-foreground opacity-0 group-hover/badge:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100"
              >
                <Settings className="size-3" />
              </button>
            </PopoverTrigger>
          </label>
        </PopoverAnchor>
      </OverriddenTooltip>

      <PopoverContent {...promptSurface} align="start" className="w-150">
        <PromptPresetForm
          key={preset.id}
          preset={preset}
          onChange={handleChange}
          onRemove={handleRemove}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * The badge with nothing behind it, laid out only so the row can be measured.
 * It is hidden from the accessibility tree, so nothing else ever sees it.
 */
export function PromptPresetBadgeGhost({
  preset,
  checked,
  used,
}: Pick<PromptPresetBadgeProps, 'checked' | 'preset' | 'used'>) {
  return (
    <span className={pillClass(!preset.sendImmediately && checked)}>
      <span className="size-3.5" />
      <span className="max-w-40 truncate">{promptPresetLabel(preset)}</span>
      {used && <span className="size-3" />}
    </span>
  );
}
