import { useEffect } from 'react';
import { useNavigationStore, usePlayerStore } from '../core';

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * Global Web keyboard shortcuts for accessible playback & navigation:
 * - Space: Play / Pause
 * - '/': Jump to Search
 * - Shift + ArrowRight / ArrowLeft: Next / Previous track
 * - Shift + ArrowUp / ArrowDown: Volume up / down
 * - 'm' / 'M': Toggle Mute
 * - Escape: Close expanded player or queue drawer
 */
export function useKeyboardShortcuts(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === 'Escape') {
        const nav = useNavigationStore.getState();
        if (nav.isExpandedPlayerOpen) {
          nav.setExpandedPlayerOpen(false);
          return;
        }
        if (nav.isQueueOpen) {
          nav.setQueueOpen(false);
          return;
        }
        return;
      }

      if (isEditableElement(event.target)) return;

      if (event.key === ' ' || event.code === 'Space') {
        event.preventDefault();
        usePlayerStore.getState().togglePlayPause();
        return;
      }

      if (event.key === '/') {
        event.preventDefault();
        useNavigationStore.getState().navigate('search');
        requestAnimationFrame(() => {
          const searchInput = document.querySelector<HTMLInputElement>(
            'input[type="search"], input[aria-label*="Search"]',
          );
          searchInput?.focus();
        });
        return;
      }

      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        usePlayerStore.getState().toggleMute();
        return;
      }

      if (event.shiftKey && event.key === 'ArrowRight') {
        event.preventDefault();
        usePlayerStore.getState().nextTrack();
        return;
      }

      if (event.shiftKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        usePlayerStore.getState().previousTrack();
        return;
      }

      if (event.shiftKey && event.key === 'ArrowUp') {
        event.preventDefault();
        const player = usePlayerStore.getState();
        player.setVolume(Math.min(1, Number((player.volume + 0.1).toFixed(2))));
        return;
      }

      if (event.shiftKey && event.key === 'ArrowDown') {
        event.preventDefault();
        const player = usePlayerStore.getState();
        player.setVolume(Math.max(0, Number((player.volume - 0.1).toFixed(2))));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}
