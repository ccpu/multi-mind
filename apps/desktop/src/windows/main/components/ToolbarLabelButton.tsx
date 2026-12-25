import type { ReactNode } from 'react';
import { ButtonExtended } from '@pixpilot/shadcn-ui';

/** The label is only missing, and so only worth a tooltip, in a narrow window. */
const NARROW_TOOLTIP = {
  tooltipContent: { side: 'bottom', className: 'lg:hidden' },
} as const;

interface ToolbarLabelButtonProps {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}

/** A toolbar button that drops its label for a tooltip in a narrow window. */
export function ToolbarLabelButton({ icon, label, onClick }: ToolbarLabelButtonProps) {
  return (
    <ButtonExtended
      type="button"
      variant="ghost"
      size="sm"
      tooltip={label}
      slots={NARROW_TOOLTIP}
      onClick={onClick}
    >
      {icon}
      <span className="max-lg:sr-only">{label}</span>
    </ButtonExtended>
  );
}
