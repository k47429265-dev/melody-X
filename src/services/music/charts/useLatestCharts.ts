import { useCallback, useEffect, useState } from 'react';
import type { LatestSongsResponse } from './LatestSongsReferenceService';
import { musicApiClient } from '../client/MusicApiClient';

let sharedLatestData: LatestSongsResponse | null = null;
let sharedInFlight: Promise<LatestSongsResponse> | null = null;
const listeners = new Set<(data: LatestSongsResponse | null) => void>();

function notifyListeners(data: LatestSongsResponse | null): void {
  for (const listener of listeners) {
    listener(data);
  }
}

export function getCachedLatestCharts(): LatestSongsResponse | null {
  return sharedLatestData;
}

export function useLatestCharts() {
  const [data, setData] = useState<LatestSongsResponse | null>(sharedLatestData);
  const [loading, setLoading] = useState(!sharedLatestData);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onUpdate = (next: LatestSongsResponse | null) => {
      setData(next);
      if (next) {
        setLoading(false);
      }
    };
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const fetchLatest = useCallback(async (forceRefresh: boolean, signal?: AbortSignal) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else if (!sharedLatestData) {
      setLoading(true);
    }
    setError(null);

    try {
      let request = !forceRefresh ? sharedInFlight : null;
      if (!request) {
        request = musicApiClient.getLatestSongs({
          refresh: forceRefresh,
          signal,
        });
        sharedInFlight = request;
      }
      const result = await request;
      if (sharedInFlight === request) {
        sharedInFlight = null;
      }
      if (signal?.aborted) return;
      sharedLatestData = result;
      setData(result);
      notifyListeners(result);
    } catch (err) {
      sharedInFlight = null;
      if (err instanceof Error && err.name === 'AbortError') return;
      if (!sharedLatestData) {
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Unable to load latest charts right now.';
        setError(message);
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (sharedLatestData) {
      setData(sharedLatestData);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    void fetchLatest(false, controller.signal);
    return () => controller.abort();
  }, [fetchLatest]);

  return {
    data,
    loading,
    refreshing,
    error,
    refresh: () => fetchLatest(true),
  };
}
