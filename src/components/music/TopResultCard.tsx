import { Pause, Play, Sparkles } from 'lucide-react';
import { formatDuration } from '../../core';
import type { TopSearchResult } from '../../services/music/core/MusicEngine';
import { Artwork } from '../ui/Artwork';
import { SectionHeader } from '../ui/SectionHeader';

interface TopResultCardProps {
  result: TopSearchResult;
  isPlaying: boolean;
  canPlay: boolean;
  onPlay: () => void;
  onSelectEntity?: () => void;
  accentClassName?: string;
  cardRoundedClassName?: string;
}

/**
 * Unified hero card for the best search match across Song, Artist, and Album.
 * Keeps metadata clean and never exposes backend source names or badges.
 */
export function TopResultCard({
  result,
  isPlaying,
  canPlay,
  onPlay,
  onSelectEntity,
  accentClassName = 'text-[var(--accent-text)]',
  cardRoundedClassName = 'rounded-2xl',
}: TopResultCardProps) {
  if (result.kind === 'track') {
    const track = result.item;
    return (
      <section className="space-y-3">
        <SectionHeader
          title="Top Result"
          rightSlot={
            <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${accentClassName}`}>
              <Sparkles className="h-3 w-3" />
              Best match
            </span>
          }
        />
        <div
          className={`group flex items-center gap-4 ${cardRoundedClassName} border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]`}
        >
          <div className="h-16 w-16 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]">
            <Artwork
              src={track.artworkUrl}
              alt={track.title}
              size="md"
              className="h-full w-full"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-[19px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {track.title}
            </p>
            <p className="mt-0.5 truncate text-[13px] sm:text-[14px] text-[var(--text-secondary)]">
              {track.artist}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
              <span>Song</span>
              {track.album && track.album !== track.title && (
                <>
                  <span aria-hidden="true">•</span>
                  <span className="truncate max-w-[200px]">{track.album}</span>
                </>
              )}
              {track.duration !== null && track.duration > 0 && (
                <>
                  <span aria-hidden="true">•</span>
                  <span className="font-mono-tabular">{formatDuration(track.duration)}</span>
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onPlay}
            aria-label={isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            {isPlaying ? (
              <Pause className="h-5 w-5 fill-current" />
            ) : (
              <Play className="h-5 w-5 fill-current translate-x-[1px]" />
            )}
          </button>
        </div>
      </section>
    );
  }

  if (result.kind === 'artist') {
    const artist = result.item;
    return (
      <section className="space-y-3">
        <SectionHeader
          title="Top Result"
          rightSlot={
            <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${accentClassName}`}>
              <Sparkles className="h-3 w-3" />
              Best match
            </span>
          }
        />
        <div
          className={`group flex items-center gap-4 ${cardRoundedClassName} border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]`}
        >
          <button
            type="button"
            onClick={onSelectEntity}
            className="flex min-w-0 flex-1 items-center gap-4 text-left focus-visible:outline-none"
          >
            <div className="h-16 w-16 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]">
              <Artwork
                src={artist.artworkUrl}
                alt={artist.name}
                size="md"
                shape="circle"
                className="h-full w-full"
              />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-[19px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                {artist.name}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
                <span>Artist</span>
                {artist.genres.length > 0 && (
                  <>
                    <span aria-hidden="true">•</span>
                    <span className="truncate max-w-[200px]">{artist.genres[0]}</span>
                  </>
                )}
              </div>
            </div>
          </button>
          {canPlay && (
            <button
              type="button"
              onClick={onPlay}
              aria-label={isPlaying ? `Pause ${artist.name}` : `Play ${artist.name}`}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
            >
              {isPlaying ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="h-5 w-5 fill-current translate-x-[1px]" />
              )}
            </button>
          )}
        </div>
      </section>
    );
  }

  const album = result.item;
  return (
    <section className="space-y-3">
      <SectionHeader
        title="Top Result"
        rightSlot={
          <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${accentClassName}`}>
            <Sparkles className="h-3 w-3" />
            Best match
          </span>
        }
      />
      <div
        className={`group flex items-center gap-4 ${cardRoundedClassName} border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]`}
      >
        <button
          type="button"
          onClick={onSelectEntity}
          className="flex min-w-0 flex-1 items-center gap-4 text-left focus-visible:outline-none"
        >
          <div className="h-16 w-16 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]">
            <Artwork
              src={album.artworkUrl}
              alt={album.title}
              size="md"
              className="h-full w-full"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-[19px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {album.title}
            </p>
            <p className="mt-0.5 truncate text-[13px] sm:text-[14px] text-[var(--text-secondary)]">
              {album.artist}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
              <span>Album</span>
              {album.releaseDate && (
                <>
                  <span aria-hidden="true">•</span>
                  <span>{album.releaseDate.slice(0, 4)}</span>
                </>
              )}
              {album.trackCount && album.trackCount > 0 && (
                <>
                  <span aria-hidden="true">•</span>
                  <span>{album.trackCount} tracks</span>
                </>
              )}
            </div>
          </div>
        </button>
        {canPlay && (
          <button
            type="button"
            onClick={onPlay}
            aria-label={isPlaying ? `Pause ${album.title}` : `Play ${album.title}`}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            {isPlaying ? (
              <Pause className="h-5 w-5 fill-current" />
            ) : (
              <Play className="h-5 w-5 fill-current translate-x-[1px]" />
            )}
          </button>
        )}
      </div>
    </section>
  );
}
