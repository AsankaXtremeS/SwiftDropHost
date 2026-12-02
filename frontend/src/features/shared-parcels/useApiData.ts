import { useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../../api/errors';

export type ApiDataState<T> =
  { status: 'loading' } | { status: 'success'; data: T } | { status: 'error'; message: string };

/**
 * Loads data with {@code load} whenever {@code key} changes (put every input of the request in the
 * key). Results of an older key are ignored.
 *
 * {@code retry()} loads again with the same key and shows "loading" (after an error).
 * {@code reload()} also loads again but keeps showing the current data until the new data arrives
 * (after a live update, an edit or a new note), so the screen doesn't flash.
 */
export function useApiData<T>(
  key: string,
  load: () => Promise<T>,
  options: { refreshIntervalMs?: number } = {},
): ApiDataState<T> & { retry: () => void; reload: () => void } {
  const [attempt, setAttempt] = useState({ n: 0, silent: false });
  const [loaded, setLoaded] = useState<{
    key: string;
    baseKey: string;
    state: ApiDataState<T>;
  } | null>(null);
  const fullKey = `${key}#${attempt.n}`;
  const { refreshIntervalMs } = options;
  // The latest load function, so callers can pass an inline arrow without re-running the effect.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const fetch = async () => {
      try {
        const data = await loadRef.current();
        if (active) setLoaded({ key: fullKey, baseKey: key, state: { status: 'success', data } });
      } catch (err: unknown) {
        if (active) {
          setLoaded({
            key: fullKey,
            baseKey: key,
            state: { status: 'error', message: getErrorMessage(err) },
          });
        }
      }

      if (active && refreshIntervalMs !== undefined && refreshIntervalMs > 0) {
        timer = setTimeout(fetch, refreshIntervalMs);
      }
    };

    void fetch();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [fullKey, key, refreshIntervalMs]);

  let state: ApiDataState<T> = { status: 'loading' };
  if (loaded?.key === fullKey) {
    state = loaded.state;
  } else if (attempt.silent && loaded?.baseKey === key && loaded.state.status === 'success') {
    state = loaded.state;
  }
  return {
    ...state,
    retry: () => setAttempt((a) => ({ n: a.n + 1, silent: false })),
    reload: () => setAttempt((a) => ({ n: a.n + 1, silent: true })),
  };
}
