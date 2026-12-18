import { useEffect, useState, type FormEvent } from 'react';
import { Globe, Lock, X } from 'lucide-react';

interface PlaylistModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  initialName?: string;
  initialDescription?: string;
  initialIsPublic?: boolean;
  onSubmit: (name: string, description: string, isPublic: boolean) => void;
  onClose: () => void;
}

export function PlaylistModal({
  isOpen,
  mode,
  initialName = '',
  initialDescription = '',
  initialIsPublic = false,
  onSubmit,
  onClose,
}: PlaylistModalProps) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [isPublic, setIsPublic] = useState(initialIsPublic);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setName(initialName);
      setDescription(initialDescription);
      setIsPublic(initialIsPublic);
      setError('');
    }
  }, [initialDescription, initialIsPublic, initialName, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Please enter a playlist name.');
      return;
    }
    onSubmit(name.trim(), description.trim(), isPublic);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="playlist-modal-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <h2
            id="playlist-modal-title"
            className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
          >
            {mode === 'create' ? 'Create Playlist' : 'Edit Playlist Details'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="playlist-name-input"
              className="block text-[13px] font-medium text-[var(--text-secondary)]"
            >
              Playlist Name
            </label>
            <input
              id="playlist-name-input"
              type="text"
              autoFocus
              maxLength={120}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError('');
              }}
              placeholder="e.g. Midnight Coding"
              className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {error && <p className="mt-1.5 text-[12px] text-[#EF4444]">{error}</p>}
          </div>

          <div>
            <label
              htmlFor="playlist-desc-input"
              className="block text-[13px] font-medium text-[var(--text-secondary)]"
            >
              Description
            </label>
            <textarea
              id="playlist-desc-input"
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional mood, genre, or notes..."
              className="mt-1.5 w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
            <div className="flex items-center gap-2.5 min-w-0">
              {isPublic ? (
                <Globe className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
              ) : (
                <Lock className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              )}
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-[var(--text-primary)]">
                  {isPublic ? 'Public Playlist' : 'Private Playlist'}
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {isPublic
                    ? 'Visible read-only to other listeners when cloud synced.'
                    : 'Only visible to your account.'}
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="h-4 w-4 rounded accent-[var(--accent)]"
            />
          </label>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex h-10 items-center rounded-xl bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              {mode === 'create' ? 'Create Playlist' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
