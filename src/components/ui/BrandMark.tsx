interface BrandMarkProps {
  compact?: boolean;
  size?: 'sm' | 'md';
}

export function BrandMark({ compact = false, size = 'md' }: BrandMarkProps) {
  const iconDim = size === 'sm' ? 30 : 34;

  return (
    <div className="flex items-center gap-2.5 select-none">
      <svg
        width={iconDim}
        height={iconDim}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="9"
          fill="var(--bg-surface-elevated)"
          stroke="var(--border-strong)"
          strokeWidth="1.2"
        />
        <rect x="8.5" y="13.5" width="3" height="10" rx="1.5" fill="var(--accent)" fillOpacity="0.58" />
        <rect x="14.5" y="8" width="3" height="15.5" rx="1.5" fill="var(--accent)" />
        <rect x="20.5" y="11" width="3" height="12.5" rx="1.5" fill="var(--accent)" fillOpacity="0.82" />
      </svg>
      {!compact && (
        <span className="font-display text-[20px] font-semibold tracking-[-0.025em] text-[var(--text-primary)] whitespace-nowrap shrink-0 leading-none">
          Melody X
        </span>
      )}
    </div>
  );
}
