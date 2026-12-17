import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, Music2 } from 'lucide-react';
import {
  fetchTrackLyrics,
  getActiveLyricLineIndex,
  type LyricsLookupResult,
} from '../../services/lyrics/LyricsService';
import type { PlayableTrack } from '../../services/playback/PlaybackState';

interface LyricsPanelProps {
  track: PlayableTrack;
  positionSec: number;
  onSeekTo?: (seconds: number) => void;
  canSeek?: boolean;
}

export function LyricsPanel({
  track,
  positionSec,
  onSeekTo,
  canSeek = false,
}: LyricsPanelProps) {
  const [result, setResult] = useState<LyricsLookupResult | null>(null);
  const [loading, setLoading] = useState(false);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setResult(null);

    void fetchTrackLyrics({
      title: track.title,
      artist: track.artist,
      album: track.album,
      durationSec: track.durationSec,
      signal: controller.signal,
    }).then((res) => {
      if (!controller.signal.aborted) {
        setResult(res);
        setLoading(false);
      }
    });

    return () => controller.abort();
  }, [track.id, track.title, track.artist, track.album, track.durationSec]);

  const syncedLines = result?.syncedLines ?? [];
  const activeIdx =
    syncedLines.length > 0 ? getActiveLyricLineIndex(syncedLines, positionSec) : -1;

  useEffect(() => {
    if (activeIdx >= 0 && activeLineRef.current) {
      activeLineRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }, [activeIdx]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-14 text-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-text)]" />
        <p className="mt-3 text-[13px] text-[var(--text-secondary)]">
          Checking authorized lyrics via LRCLIB...
        </p>
      </div>
    );
  }

  if (!result || result.status === 'unavailable' || result.status === 'error') {
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-center space-y-2.5">
        <Music2 className="mx-auto h-6 w-6 text-[var(--text-muted)]" />
        <p className="text-[14px] font-medium text-[var(--text-primary)]">
          Lyrics Unavailable
        </p>
        <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
          {result?.message ?? 'Authorized lyrics were not found for this track.'}
        </p>
        <p className="text-[11px] text-[var(--text-muted)]">
          Unified Music uses only the open LRCLIB API and never scrapes copyrighted lyrics websites.
        </p>
      </div>
    );
  }

  if (result.status === 'instrumental') {
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-center space-y-2">
        <Music2 className="mx-auto h-6 w-6 text-[var(--accent-text)]" />
        <p className="text-[14px] font-medium text-[var(--text-primary)]">
          Instrumental Recording
        </p>
        <p className="text-[12px] text-[var(--text-muted)]">
          {result.message}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[380px]">
      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] pb-2 border-b border-[var(--border-subtle)]">
        <span>
          {syncedLines.length > 0 ? 'Time-synced lyrics' : 'Plain lyrics'} · Source: {result.sourceName}
        </span>
        <a
          href={result.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
        >
          <span>LRCLIB</span>
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>

      <div className="mt-3 flex-1 overflow-y-auto pr-1 space-y-1.5">
        {syncedLines.length > 0 ? (
          syncedLines.map((line, index) => {
            const isCurrent = index === activeIdx;
            return (
              <button
                key={`${line.timeSec}-${index}`}
                ref={isCurrent ? activeLineRef : null}
                type="button"
                disabled={!canSeek}
                onClick={() => canSeek && onSeekTo?.(line.timeSec)}
                className={`block w-full rounded-lg px-2.5 py-1.5 text-left text-[14px] leading-relaxed transition-colors ${
                  isCurrent
                    ? 'bg-[var(--accent-soft)] font-semibold text-[var(--text-primary)]'
                    : index < activeIdx
                      ? 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                } ${canSeek ? 'cursor-pointer' : 'cursor-default'}`}
              >
                {line.text}
              </button>
            );
          })
        ) : (
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-[var(--text-secondary)] px-1">
            {result.plainLyrics}
          </pre>
        )}
      </div>

      <p className="pt-2.5 mt-2 border-t border-[var(--border-subtle)] text-[10px] text-[var(--text-muted)]">
        {result.attributionNotice}
      </p>
    </div>
  );
}
