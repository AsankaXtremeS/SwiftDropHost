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
): ApiDataState<T> & { retry: () => void; reload: () => void } {
  const [attempt, setAttempt] = useState({ n: 0, silent: false });
  const [loaded, setLoaded] = useState<{
    key: string;
    baseKey: string;
    state: ApiDataState<T>;
  } | null>(null);
  const fullKey = `${key}#${attempt.n}`;
  // The latest load function, so callers can pass an inline arrow without re-running the effect.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    let active = true;
    loadRef.current().then(
      (data) => {
        if (active) setLoaded({ key: fullKey, baseKey: key, state: { status: 'success', data } });
      },
      (err: unknown) => {
        if (active)
          setLoaded({
            key: fullKey,
            baseKey: key,
            state: { status: 'error', message: getErrorMessage(err) },
          });
      },
    );
    return () => {
      active = false;
    };
  }, [fullKey, key]);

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
