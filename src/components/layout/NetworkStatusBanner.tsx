import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

/**
 * Unobtrusive network status banner displayed strictly when the browser loses
 * connectivity. Reminds users that local playlists and the offline mock catalog
 * remain usable while cloud sync waits for reconnection.
 */
export function NetworkStatusBanner() {
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => setIsOffline(false);

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[12px] font-medium text-amber-200"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-300" />
      <span>
        You are offline — local playlists and the offline catalog remain available. Cloud changes
        will sync when reconnected.
      </span>
    </div>
  );
}
