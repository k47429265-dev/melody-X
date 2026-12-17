interface BrandMarkProps {
  compact?: boolean;
}

export function BrandMark({ compact = false }: BrandMarkProps) {
  return (
    <div className="flex items-center gap-3 select-none">
      <svg
        width="30"
        height="30"
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="0.75"
          y="0.75"
          width="26.5"
          height="26.5"
          rx="8"
          fill="var(--bg-surface-elevated)"
          stroke="var(--border-strong)"
          strokeWidth="1.25"
        />
        <rect x="7" y="12.5" width="2.6" height="8.5" rx="1.3" fill="var(--text-muted)" />
        <rect x="12.7" y="6.8" width="2.6" height="14.2" rx="1.3" fill="var(--accent)" />
        <rect x="18.4" y="10" width="2.6" height="11" rx="1.3" fill="var(--text-primary)" />
      </svg>
      {!compact && (
        <span className="font-display text-[15px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] whitespace-nowrap shrink-0">
          Unified Music
        </span>
      )}
    </div>
  );
}
