import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMPORT_RETRY_MS, useRetryingImport } from './useRetryingImport';

describe('useRetryingImport (#2463)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

  it('tries a failed load again, says it failed meanwhile, and keeps what loads', async () => {
    // Before: React.lazy kept the first load's empty fallback as its
    // answer, so a chunk that failed once left Assemble's pinned parts
    // waiting until a reload.
    const module = { default: 'host' };
    const load = vi
      .fn<() => Promise<typeof module>>()
      .mockRejectedValueOnce(
        new Error('Failed to fetch dynamically imported module')
      )
      .mockResolvedValue(module);
    const { result } = renderHook(() => useRetryingImport(true, load, 'p1'));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ module: null, failed: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMPORT_RETRY_MS);
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ module, failed: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMPORT_RETRY_MS * 10);
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('waits longer after each failure, and tries at once for another project', async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error('offline'));
    const { rerender } = renderHook(
      ({ key }) => useRetryingImport(true, load, key),
      { initialProps: { key: 'p1' } }
    );
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMPORT_RETRY_MS);
    });
    expect(load).toHaveBeenCalledTimes(2);
    // The second wait is twice the first.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IMPORT_RETRY_MS);
    });
    expect(load).toHaveBeenCalledTimes(2);
    rerender({ key: 'p2' });
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('loads nothing until it is wanted', async () => {
    const load = vi.fn(async () => 'host');
    const { rerender, result } = renderHook(
      ({ wanted }) => useRetryingImport(wanted, load),
      { initialProps: { wanted: false } }
    );
    await settle();
    expect(load).not.toHaveBeenCalled();
    rerender({ wanted: true });
    await settle();
    expect(result.current.module).toBe('host');
  });
});
