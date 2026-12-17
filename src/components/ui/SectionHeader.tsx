import type { ReactNode } from 'react';

interface SectionHeaderProps {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
  rightSlot?: ReactNode;
  headingId?: string;
}

export function SectionHeader({
  title,
  subtitle,
  actionLabel,
  onAction,
  rightSlot,
  headingId,
}: SectionHeaderProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2
          id={headingId}
          className="font-display text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
        >
          {title}
        </h2>
        {subtitle && (
          <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
            {subtitle}
          </p>
        )}
      </div>

      {rightSlot ? (
        <div className="shrink-0">{rightSlot}</div>
      ) : actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="text-[13px] font-medium text-[var(--accent-text)] transition-colors hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/50 rounded-md px-1 py-0.5 whitespace-nowrap shrink-0"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}
