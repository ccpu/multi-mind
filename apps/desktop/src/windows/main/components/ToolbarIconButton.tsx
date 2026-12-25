import type { ComponentProps } from 'react';
import { ButtonExtended } from '@pixpilot/shadcn-ui';

const TOOLTIP_BELOW = { tooltipContent: { side: 'bottom' } } as const;

type ToolbarIconButtonProps = Omit<
  ComponentProps<typeof ButtonExtended>,
  'size' | 'slots' | 'type'
> & { 'aria-label': string };

/** A toolbar button showing only an icon, named by its tooltip. */
export function ToolbarIconButton({
  variant = 'ghost',
  tooltip,
  ...props
}: ToolbarIconButtonProps) {
  return (
    <ButtonExtended
      {...props}
      type="button"
      variant={variant}
      size="icon-sm"
      tooltip={tooltip ?? props['aria-label']}
      slots={TOOLTIP_BELOW}
    />
  );
}
