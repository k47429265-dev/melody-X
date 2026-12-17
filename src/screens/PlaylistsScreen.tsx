import { useMemo, useRef, useState } from 'react';
import {
  Globe,
  ListMusic,
  Lock,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CURATED_PLAYLISTS,
  MOCK_TRACKS,
  type Playlist,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { PlaylistModal } from '../components/music/PlaylistModal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { SectionHeader } from '../components/ui/SectionHeader';
import { useAuthStore } from '../features/authentication/authStore';
import {
  usePersonalizationStore,
  type SmartPlaylistRuleType,
} from '../services/personalization/personalizationStore';
import { parseAndValidateImportedPlaylistJson } from '../services/playlists/PlaylistPortability';
import { evaluateSmartPlaylist } from '../services/playlists/SmartPlaylistEngine';
import { syncSmartPlaylistToCloud } from '../services/supabase/personalizationDb';

interface PlaylistsScreenProps {
  onCreatePlaylist: () => void;
}

export function PlaylistsScreen({ onCreatePlaylist }: PlaylistsScreenProps) {
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const recentlyPlayedTrackIds = useLibraryStore((s) => s.recentlyPlayedTrackIds);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const updatePlaylist = useLibraryStore((s) => s.updatePlaylist);
  const updatePlaylistArtwork = useLibraryStore((s) => s.updatePlaylistArtwork);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);

  const openPlaylist = useNavigationStore((s) => s.openPlaylist);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const authMode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);

  const smartPlaylists = usePersonalizationStore((s) => s.smartPlaylists);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const addSmartPlaylist = usePersonalizationStore((s) => s.addSmartPlaylist);
  const deleteSmartPlaylist = usePersonalizationStore((s) => s.deleteSmartPlaylist);

  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [deletingPlaylist, setDeletingPlaylist] = useState<Playlist | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [showSmartBuilder, setShowSmartBuilder] = useState(false);
  const [smartName, setSmartName] = useState('');
  const [smartRule, setSmartRule] = useState<SmartPlaylistRuleType>('favorites-by-genre');
  const [smartFilter, setSmartFilter] = useState('Ambient');
  const [smartMax, setSmartMax] = useState(20);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const evaluatedSmart = useMemo(
    () =>
      smartPlaylists.map((def) => ({
        definition: def,
        tracks: evaluateSmartPlaylist(def, {
          catalogTracks: MOCK_TRACKS,
          discoveredTracks,
          favoriteTrackIds,
          recentlyPlayedTrackIds,
          listeningHistory,
        }),
      })),
    [
      smartPlaylists,
      discoveredTracks,
      favoriteTrackIds,
      recentlyPlayedTrackIds,
      listeningHistory,
    ],
  );

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    setImportNotice(null);
    try {
      const text = await file.text();
      const result = parseAndValidateImportedPlaylistJson(text, [
        ...MOCK_TRACKS,
        ...discoveredTracks,
      ]);
      if (!result.valid) {
        setImportNotice(`Import failed: ${result.error}`);
        return;
      }
      const created = createPlaylist(
        result.name,
        result.description,
        result.matchedTrackIds,
        result.isPublic,
      );
      if (result.artworkUrl) {
        updatePlaylistArtwork(created.id, result.artworkUrl);
      }
      setImportNotice(
        `Imported "${created.name}" with ${result.matchedTrackIds.length} matched tracks` +
          (result.skippedCount > 0
            ? ` (${result.skippedCount} unrecognized entries skipped).`
            : '.'),
      );
    } catch {
      setImportNotice('Unable to read the selected playlist file.');
    }
  };

  const handleCreateSmartPlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    const created = addSmartPlaylist({
      name: smartName.trim() || 'Custom Smart Mix',
      description: `Dynamic rule: ${smartRule}${smartFilter ? ` (${smartFilter})` : ''}`,
      ruleType: smartRule,
      genreFilter: smartRule === 'favorites-by-genre' ? smartFilter.trim() : undefined,
      providerFilter: smartRule === 'provider-match' ? smartFilter.trim() : undefined,
      maxTracks: smartMax,
    });
    if (user?.id) {
      void syncSmartPlaylistToCloud(user.id, created);
    }
    setSmartName('');
    setShowSmartBuilder(false);
  };

  return (
    <div className="space-y-11">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-6">
        <div>
          <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
            Playlists
          </h1>
          <p className="mt-1.5 max-w-xl text-[14px] text-[var(--text-secondary)]">
            {authMode === 'authenticated'
              ? 'Create, organize, import/export, and sync manual & smart playlists across Web and Android.'
              : 'Create, organize, import/export, and build dynamic smart playlists saved locally in Guest Mode.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              void handleImportFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4 text-[var(--accent-text)]" />
            <span>Import JSON</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSmartBuilder((v) => !v)}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-4 w-4 text-[var(--accent-text)]" />
            <span>New Smart Playlist</span>
          </button>

          <button
            type="button"
            onClick={onCreatePlaylist}
            className="inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Create Playlist</span>
          </button>
        </div>
      </header>

      {importNotice && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-3 text-[13px] text-[var(--text-primary)]">
          {importNotice}
        </div>
      )}

      {/* Custom Smart Playlist Builder */}
      {showSmartBuilder && (
        <form
          onSubmit={handleCreateSmartPlaylist}
          className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Create Rule-Based Smart Playlist
            </h2>
            <button
              type="button"
              onClick={() => setShowSmartBuilder(false)}
              className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              maxLength={80}
              value={smartName}
              onChange={(e) => setSmartName(e.target.value)}
              placeholder="Smart playlist name"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <select
              value={smartRule}
              onChange={(e) => setSmartRule(e.target.value as SmartPlaylistRuleType)}
              aria-label="Smart playlist rule"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="favorites-by-genre">Favorites by Genre</option>
              <option value="recently-played">Recently Played</option>
              <option value="most-played">Most Played</option>
              <option value="recently-added">Recently Added</option>
              <option value="open-license">Open-License Direct Audio</option>
            </select>
            {smartRule === 'favorites-by-genre' ? (
              <input
                type="text"
                value={smartFilter}
                onChange={(e) => setSmartFilter(e.target.value)}
                placeholder="Genre (e.g. Ambient, Jazz)"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            ) : (
              <input
                type="number"
                min={5}
                max={100}
                value={smartMax}
                onChange={(e) => setSmartMax(Number(e.target.value))}
                aria-label="Maximum tracks"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            )}
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              Save Smart Playlist
            </button>
          </div>
        </form>
      )}

      {/* Smart Playlists */}
      <section aria-labelledby="smart-playlists-heading" className="space-y-4">
        <SectionHeader
          headingId="smart-playlists-heading"
          title="Smart Playlists"
          subtitle="Automatically refreshed from your favorites, playback history, and rules"
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {evaluatedSmart.map(({ definition, tracks }) => (
            <div
              key={definition.id}
              className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="h-4 w-4 text-[var(--accent-text)] shrink-0" />
                    <h3 className="truncate font-display text-[15px] font-semibold text-[var(--text-primary)]">
                      {definition.name}
                    </h3>
                  </div>
                  {!definition.isBuiltIn && (
                    <button
                      type="button"
                      onClick={() => deleteSmartPlaylist(definition.id)}
                      aria-label={`Delete smart playlist ${definition.name}`}
                      className="text-[var(--text-muted)] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-[12px] text-[var(--text-secondary)] line-clamp-2">
                  {definition.description}
                </p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                  {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
                </span>
                <button
                  type="button"
                  disabled={tracks.length === 0}
                  onClick={() =>
                    playQueue(tracks, 0, { contextLabel: definition.name })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] disabled:opacity-40"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>Play</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* User-Created Playlists */}
      <section aria-labelledby="user-playlists-heading" className="space-y-4">
        <SectionHeader
          headingId="user-playlists-heading"
          title="Your Playlists"
          subtitle={
            authMode === 'authenticated'
              ? 'Synced with your Supabase cloud library'
              : 'Persisted locally · Sign in from Settings to enable cloud sync'
          }
        />

        {userPlaylists.length === 0 ? (
          <EmptyState
            icon={<ListMusic className="h-5 w-5" />}
            title="You haven't created a playlist yet"
            description="Create a playlist with a custom name and description, then add and reorder any tracks from the catalog."
            actionLabel="Create Playlist"
            onAction={onCreatePlaylist}
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {userPlaylists.map((playlist) => (
              <div
                key={playlist.id}
                className="flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openPlaylist(playlist.id)}
                      className="min-w-0 text-left focus-visible:outline-none"
                    >
                      <h3 className="truncate font-display text-[16px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)]">
                        {playlist.name}
                      </h3>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setEditingPlaylist(playlist)}
                        aria-label={`Rename ${playlist.name}`}
                        title="Edit playlist"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingPlaylist(playlist)}
                        aria-label={`Delete ${playlist.name}`}
                        title="Delete playlist"
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[#DC2626]/15 hover:text-[#EF4444]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[13px] text-[var(--text-secondary)]">
                    {playlist.description || 'No description added.'}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                  <span className="inline-flex items-center gap-2 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                    <span>
                      {playlist.trackIds.length}{' '}
                      {playlist.trackIds.length === 1 ? 'track' : 'tracks'}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px]">
                      {playlist.isPublic ? (
                        <>
                          <Globe className="h-3 w-3 text-[var(--accent-text)]" />
                          <span>Public</span>
                        </>
                      ) : (
                        <>
                          <Lock className="h-3 w-3" />
                          <span>Private</span>
                        </>
                      )}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => openPlaylist(playlist.id)}
                    className="text-[13px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    Open playlist
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Curated Editorial Playlists */}
      <section aria-labelledby="curated-playlists-heading" className="space-y-4">
        <SectionHeader
          headingId="curated-playlists-heading"
          title="Curated Playlists"
          subtitle="Editorial mixes ready to stream"
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {CURATED_PLAYLISTS.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      </section>

      <PlaylistModal
        isOpen={Boolean(editingPlaylist)}
        mode="edit"
        initialName={editingPlaylist?.name ?? ''}
        initialDescription={editingPlaylist?.description ?? ''}
        initialIsPublic={Boolean(editingPlaylist?.isPublic)}
        onSubmit={(name, description, isPublic) => {
          if (editingPlaylist) {
            updatePlaylist(editingPlaylist.id, name, description, isPublic);
          }
        }}
        onClose={() => setEditingPlaylist(null)}
      />

      <ConfirmDialog
        isOpen={Boolean(deletingPlaylist)}
        title="Delete playlist?"
        description={`Are you sure you want to permanently delete "${deletingPlaylist?.name ?? ''}"? This cannot be undone.`}
        confirmLabel="Delete Playlist"
        destructive
        onConfirm={() => {
          if (deletingPlaylist) {
            deletePlaylist(deletingPlaylist.id);
          }
          setDeletingPlaylist(null);
        }}
        onCancel={() => setDeletingPlaylist(null)}
      />
    </div>
  );
}
