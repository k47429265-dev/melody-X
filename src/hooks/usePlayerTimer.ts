import { useEffect } from 'react';
import { useNavigationStore, usePlayerStore } from '../core';

/**
 * Global player keyboard shortcuts (Space to toggle play/pause when supported,
 * Escape to close player/queue overlays). Progress timing is driven natively
 * by Phase 4 PlaybackManager adapters.
 */
export function usePlayerTimer() {
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const canPlayPause = usePlayerStore((s) => s.capabilities.canPlayPause);
  const isExpandedPlayerOpen = useNavigationStore((s) => s.isExpandedPlayerOpen);
  const isQueueOpen = useNavigationStore((s) => s.isQueueOpen);
  const goBack = useNavigationStore((s) => s.goBack);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (event.key === 'Escape' && (isExpandedPlayerOpen || isQueueOpen)) {
        event.preventDefault();
        goBack();
        return;
      }

      if (event.code === 'Space' && !isEditable && canPlayPause) {
        event.preventDefault();
        togglePlayPause();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canPlayPause, goBack, isExpandedPlayerOpen, isQueueOpen, togglePlayPause]);
}
