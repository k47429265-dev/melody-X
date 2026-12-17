interface LoadingStateProps {
  variant?: 'cards' | 'rows';
  count?: number;
}

export function LoadingState({ variant = 'cards', count = 4 }: LoadingStateProps) {
  const items = Array.from({ length: count }, (_, idx) => idx);

  if (variant === 'rows') {
    return (
      <div
        role="status"
        aria-label="Loading tracks"
        className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        {items.map((idx) => (
          <div key={idx} className="flex items-center gap-4 px-4 py-3 animate-pulse">
            <div className="h-10 w-10 rounded-lg bg-[var(--bg-surface-elevated)]" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-44 rounded bg-[var(--bg-surface-elevated)]" />
              <div className="h-3 w-28 rounded bg-[var(--bg-surface-elevated)]" />
            </div>
            <div className="h-3 w-10 rounded bg-[var(--bg-surface-elevated)]" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label="Loading music collection"
      className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4"
    >
      {items.map((idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 animate-pulse"
        >
          <div className="aspect-square w-full rounded-xl bg-[var(--bg-surface-elevated)]" />
          <div className="mt-3.5 h-4 w-3/4 rounded bg-[var(--bg-surface-elevated)]" />
          <div className="mt-2 h-3 w-1/2 rounded bg-[var(--bg-surface-elevated)]" />
        </div>
      ))}
    </div>
  );
}
