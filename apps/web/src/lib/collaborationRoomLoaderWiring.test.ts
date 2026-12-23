import { describe, expect, it, vi } from 'vitest';

/**
 * #2861 review: the room loader hands the shared retrying loader its own
 * chunk name and the build-list fallback, so a failure that names no file
 * (Safari) is still retried afresh. Captured as the loader is built.
 */
const built = vi.hoisted(
  () =>
    [] as Array<{
      chunk: string;
      unnamed: (() => URL | null) | undefined;
    }>
);
vi.mock('./staleChunk', () => ({
  loadChunkRetryingFresh: (
    chunk: string,
    _load: unknown,
    _importUrl: unknown,
    unnamed?: () => URL | null
  ) => {
    built.push({ chunk, unnamed });
    return () => Promise.reject(new Error('not loaded in this test'));
  }
}));

describe('the room loader’s retry wiring', () => {
  it('names its chunk and falls back to the build’s list for an unnamed failure', async () => {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'oz-lazy-chunks';
    script.textContent = JSON.stringify([
      'assets/collaborationRoom-DH5kRpYW.js'
    ]);
    document.head.append(script);
    try {
      await import('./collaborationRoomLoader');
      expect(built).toHaveLength(1);
      expect(built[0]!.chunk).toBe('collaborationRoom');
      expect(built[0]!.unnamed?.()?.pathname).toMatch(
        /\/assets\/collaborationRoom-DH5kRpYW\.js$/
      );
    } finally {
      script.remove();
    }
  });
});
