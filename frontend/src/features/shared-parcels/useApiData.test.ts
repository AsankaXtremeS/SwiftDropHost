import { act, renderHook, waitFor } from '@testing-library/react';
import { useApiData } from './useApiData';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

afterEach(() => {
  jest.useRealTimers();
});

test('does not poll when no refresh interval is configured', async () => {
  jest.useFakeTimers();
  const load = jest.fn().mockResolvedValue('initial');
  const { result, unmount } = renderHook(() => useApiData('orders', load));

  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current).toMatchObject({ status: 'success', data: 'initial' });

  await act(async () => {
    await jest.advanceTimersByTimeAsync(10_000);
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);

  unmount();
});

test('refreshes after the interval without overlapping requests or clearing visible data', async () => {
  jest.useFakeTimers();
  const next = deferred<string>();
  const load = jest.fn().mockResolvedValueOnce('initial').mockReturnValueOnce(next.promise);
  const { result, unmount } = renderHook(() =>
    useApiData('orders', load, { refreshIntervalMs: 5_000 }),
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current).toMatchObject({ status: 'success', data: 'initial' });

  await act(async () => {
    await jest.advanceTimersByTimeAsync(5_000);
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.current).toMatchObject({ status: 'success', data: 'initial' });

  await act(async () => {
    await jest.advanceTimersByTimeAsync(10_000);
  });
  expect(load).toHaveBeenCalledTimes(2);

  await act(async () => {
    next.resolve('updated');
    await next.promise;
  });
  await waitFor(() => expect(result.current).toMatchObject({ status: 'success', data: 'updated' }));

  unmount();
  expect(jest.getTimerCount()).toBe(0);
});

test('recovers on a later poll after a temporary request failure', async () => {
  jest.useFakeTimers();
  const load = jest
    .fn()
    .mockRejectedValueOnce(new Error('temporary failure'))
    .mockResolvedValue('recovered');
  const { result, unmount } = renderHook(() =>
    useApiData('orders', load, { refreshIntervalMs: 5_000 }),
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current).toMatchObject({ status: 'error' });

  await act(async () => {
    await jest.advanceTimersByTimeAsync(5_000);
  });
  expect(result.current).toMatchObject({ status: 'success', data: 'recovered' });
  expect(load).toHaveBeenCalledTimes(2);

  unmount();
  expect(jest.getTimerCount()).toBe(0);
});
