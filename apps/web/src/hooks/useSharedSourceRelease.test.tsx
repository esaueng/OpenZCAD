import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSharedSourceRelease } from './useSharedSourceRelease';

it('releases a session it leaves, and only that one', () => {
  const first = { releaseSources: vi.fn() };
  const second = { releaseSources: vi.fn() };
  const initialProps: { session: typeof first | null } = { session: first };
  const { rerender } = renderHook(
    ({ session }: typeof initialProps) => useSharedSourceRelease(session),
    { initialProps }
  );
  rerender({ session: first });
  expect(first.releaseSources).not.toHaveBeenCalled();

  rerender({ session: second });
  expect(first.releaseSources).toHaveBeenCalledTimes(1);
  expect(second.releaseSources).not.toHaveBeenCalled();

  rerender({ session: null });
  expect(second.releaseSources).toHaveBeenCalledTimes(1);
  expect(first.releaseSources).toHaveBeenCalledTimes(1);
});
