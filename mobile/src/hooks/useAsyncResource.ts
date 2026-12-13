// Minimal data-loading hook: loading / error / refreshing / reload.
// Data lives only in component state (no persistent caching of clinical data).

import { useCallback, useEffect, useRef, useState } from 'react';

import { AppError, toAppError } from '@/lib/errors';

export interface AsyncResource<T> {
  data: T | undefined;
  loading: boolean;
  refreshing: boolean;
  error: AppError | null;
  refresh: () => Promise<void>; // pull-to-refresh (keeps current data visible)
  reload: () => Promise<void>; // retry after an error
}

export function useAsyncResource<T>(fetcher: () => Promise<T>, deps: readonly unknown[]): AsyncResource<T> {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const requestId = useRef(0);

  const stableFetcher = useCallback(fetcher, deps);

  const load = useCallback(
    async (mode: 'initial' | 'refresh') => {
      const id = ++requestId.current;
      if (mode === 'refresh') setRefreshing(true);
      else setLoading(true);
      try {
        const result = await stableFetcher();
        if (id !== requestId.current) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (id !== requestId.current) return;
        setError(toAppError(err));
      } finally {
        if (id === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [stableFetcher],
  );

  useEffect(() => {
    void load('initial');
    return () => {
      requestId.current++; // ignore responses after unmount
    };
  }, [load]);

  const refresh = useCallback(() => load('refresh'), [load]);
  const reload = useCallback(() => load('initial'), [load]);

  return { data, loading, refreshing, error, refresh, reload };
}
