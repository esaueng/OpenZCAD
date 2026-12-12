import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DerivedBodyRepresentation } from '@openzcad/shared';

/**
 * #2861: a save point's card is drawn by the module App already loaded to
 * check for one (`checkpointThumbnails`), not by the entry chunk. These
 * load it as App does and drive its first use.
 */
const render = vi.hoisted(() =>
  vi.fn(
    async (_bodies: unknown[]): Promise<string | null> =>
      'data:image/webp;base64,card'
  )
);
vi.mock('./partThumbnail', () => ({ renderPartThumbnail: render }));

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  render.mockClear();
});

const bodies = [{ bodyId: 'body_1' }] as unknown as DerivedBodyRepresentation[];

describe('drawing a save point’s card (checkpointThumbnails)', () => {
  it('draws and keeps the card once', async () => {
    const store = await import('./checkpointThumbnails');
    await store.drawCheckpointThumbnail('proj_1', 'checkpoint_a', bodies);
    expect(render).toHaveBeenCalledWith(bodies);
    expect([
      ...(await store.loadCheckpointThumbnails(['checkpoint_a']))
    ]).toEqual([['checkpoint_a', 'data:image/webp;base64,card']]);
    // A card this device already holds is not drawn again.
    await store.drawCheckpointThumbnail('proj_1', 'checkpoint_a', bodies);
    expect(render).toHaveBeenCalledOnce();
  });

  it('keeps nothing when no card could be drawn', async () => {
    const store = await import('./checkpointThumbnails');
    render.mockResolvedValueOnce(null);
    await store.drawCheckpointThumbnail('proj_1', 'checkpoint_b', bodies);
    expect(await store.hasCheckpointThumbnail('checkpoint_b')).toBe(false);
    render.mockRejectedValueOnce(new Error('No WebGL'));
    await expect(
      store.drawCheckpointThumbnail('proj_1', 'checkpoint_b', bodies)
    ).rejects.toThrow('No WebGL');
    expect(await store.hasCheckpointThumbnail('checkpoint_b')).toBe(false);
  });

  it('App loads it inside the best-effort try, after the empty-model check', () => {
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
    const at = app.indexOf('async function captureCheckpointThumbnail(');
    expect(at).toBeGreaterThan(-1);
    const source = app.slice(at, app.indexOf('\n}\n', at));
    const empty = source.indexOf('if (bodies.length === 0) return;');
    const opened = source.indexOf('try {');
    const loaded = source.indexOf("await import('./lib/checkpointThumbnails')");
    const caught = source.indexOf('} catch {');
    expect(empty).toBeGreaterThan(-1);
    expect(empty).toBeLessThan(opened);
    expect(opened).toBeLessThan(loaded);
    expect(loaded).toBeLessThan(caught);
    expect(source).toContain(
      'await store.drawCheckpointThumbnail(projectId, checkpointId, bodies);'
    );
    // App no longer imports the renderer for it.
    expect(source).not.toContain("import('./lib/partThumbnail')");
  });
});
