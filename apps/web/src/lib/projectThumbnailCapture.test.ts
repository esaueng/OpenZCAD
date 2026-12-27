import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toArtifactId,
  toProjectId,
  toUserId,
  type BodyRepresentation
} from '@openzcad/shared';
import {
  createThumbnailCapture,
  type StagedThumbnail,
  type ThumbnailCaptureHost
} from './projectThumbnailCapture';
import type { ProjectThumbnailRecord } from './localProjectStore';

const PROJECT = toProjectId('proj_capture');
const BOX = { id: 'body_box' } as unknown as BodyRepresentation;

interface FakeHost extends ThumbnailCaptureHost {
  render: ReturnType<typeof vi.fn<ThumbnailCaptureHost['render']>>;
  load: ReturnType<typeof vi.fn<ThumbnailCaptureHost['load']>>;
  save: ReturnType<typeof vi.fn<ThumbnailCaptureHost['save']>>;
}

function host(overrides: Partial<FakeHost> = {}): FakeHost {
  return {
    render: vi.fn<ThumbnailCaptureHost['render']>((bodies) =>
      bodies.length === 0 ? null : `data:image/webp;base64,${bodies.length}`
    ),
    load: vi.fn<ThumbnailCaptureHost['load']>().mockResolvedValue(null),
    save: vi.fn<ThumbnailCaptureHost['save']>().mockResolvedValue(undefined),
    queue: (work) => Promise.resolve().then(work),
    ...overrides
  };
}

function staged(
  version: number,
  bodies: BodyRepresentation[] = [BOX]
): StagedThumbnail {
  return {
    projectId: PROJECT,
    version,
    updatedAt: `2026-09-04T21:00:0${version}.000Z`,
    bodies
  };
}

afterEach(() => vi.useRealTimers());

describe('createThumbnailCapture', () => {
  it('captures a part left alone for two seconds by default', async () => {
    vi.useFakeTimers();
    const capture = createThumbnailCapture();
    const h = host();
    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.render).toHaveBeenCalledOnce();
  });

  it('waits for input to stop and exact work to finish, while leave-time flush still captures', async () => {
    vi.useFakeTimers();
    const capture = createThumbnailCapture({ idleMs: 4000 });
    const h = host();
    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(3500);
    capture.activity();
    await vi.advanceTimersByTimeAsync(3500);
    expect(h.render).not.toHaveBeenCalled();
    capture.setBusy(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.render).not.toHaveBeenCalled();
    capture.setBusy(false);
    await vi.advanceTimersByTimeAsync(3999);
    expect(h.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.render).toHaveBeenCalledOnce();
    capture.stage(staged(4), h);
    capture.setBusy(true);
    capture.activity();
    await capture.flush();
    expect(h.save).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({ version: 4 })
    );
  });

  it('prepares dense meshes off the main thread before an idle capture, never before a leave flush', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    let release!: () => void;
    const prepare = vi.fn<NonNullable<ThumbnailCaptureHost['prepare']>>(
      (bodies) => {
        order.push(`prepare ${bodies.length}`);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      }
    );
    const capture = createThumbnailCapture();
    const h = host({
      prepare,
      render: vi.fn<ThumbnailCaptureHost['render']>(() => {
        order.push('render');
        return 'data:image/webp;base64,1';
      })
    });
    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(2000);
    expect(order).toEqual(['prepare 1']);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['prepare 1', 'render']);
    // Leaving draws at once, from whatever is prepared by then.
    capture.stage(staged(4), h);
    await capture.flush();
    expect(order).toEqual(['prepare 1', 'render', 'render']);
    expect(h.save).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({ version: 4 })
    );
  });

  it('never makes a leave wait on idle preparation already under way', async () => {
    vi.useFakeTimers();
    // A stalled worker: the idle capture's preparation never settles.
    const prepare = vi.fn<NonNullable<ThumbnailCaptureHost['prepare']>>(
      () => new Promise<void>(() => undefined)
    );
    const capture = createThumbnailCapture();
    const h = host({ prepare });
    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(2000);
    expect(prepare).toHaveBeenCalledOnce();
    expect(h.render).not.toHaveBeenCalled();
    let left = false;
    void capture.flush().then(() => {
      left = true;
    });
    // Only microtasks: no worker deadline is allowed to pass.
    await vi.advanceTimersByTimeAsync(0);
    expect(left).toBe(true);
    expect(h.render).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ version: 3 })
    );
    expect(prepare).toHaveBeenCalledOnce();
  });

  it('drops an idle capture whose version moved on while it prepared', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const h = host({
      prepare: vi
        .fn<NonNullable<ThumbnailCaptureHost['prepare']>>()
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            })
        )
        .mockResolvedValue(undefined)
    });
    const capture = createThumbnailCapture();
    capture.stage(staged(2), h);
    await vi.advanceTimersByTimeAsync(2000);
    capture.stage(staged(5), h);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.render).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ version: 5 })
    );
  });

  it('skips an obsolete capture after storage loading instead of drawing it on the input thread', async () => {
    vi.useFakeTimers();
    let release!: (value: ProjectThumbnailRecord | null) => void;
    const capture = createThumbnailCapture();
    const h = host({
      load: vi
        .fn<ThumbnailCaptureHost['load']>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            })
        )
        .mockResolvedValue(null)
    });
    capture.stage(staged(2), h);
    await vi.advanceTimersByTimeAsync(4000);
    capture.stage(staged(4), h);
    release(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(h.render).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ version: 4 })
    );
  });
  it('captures a staged part once the idle timer comes due', async () => {
    vi.useFakeTimers();
    const capture = createThumbnailCapture({ idleMs: 4000 });
    const captured = vi.fn();
    capture.subscribe(captured);
    const h = host();

    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(3999);
    expect(h.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(h.render).toHaveBeenCalledWith([BOX], undefined);
    expect(h.save).toHaveBeenCalledWith(PROJECT, {
      source: 'data:image/webp;base64,1',
      version: 3,
      updatedAt: '2026-09-04T21:00:03.000Z'
    });
    expect(captured).toHaveBeenCalledWith({
      projectId: PROJECT,
      version: 3,
      updatedAt: '2026-09-04T21:00:03.000Z',
      source: 'data:image/webp;base64,1'
    });
  });

  it('writes the record on flush without waiting for the timer', async () => {
    // The journey that used to lose the card: model, then leave within the
    // idle window. The record has to exist before flush resolves, because the
    // shelf that loads next reads it straight away.
    vi.useFakeTimers();
    const capture = createThumbnailCapture({ idleMs: 4000 });
    const h = host();

    capture.stage(staged(3), h);
    await capture.flush();

    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0]?.[1]).toMatchObject({ version: 3 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.render).toHaveBeenCalledTimes(1);
  });

  it('replaces a matching legacy no-geometry card for a sketch-only project', async () => {
    const { document } = addSketchFeature(
      createProjectDocument('Sketch', toUserId('owner')),
      {
        name: 'Sketch',
        objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 10 }]
      }
    );
    const entry = { ...staged(document.version, []), sketchDocument: document };
    const source = 'data:image/webp;base64,SKETCH';
    const capture = createThumbnailCapture();
    const h = host();
    h.load.mockResolvedValue({
      projectId: PROJECT,
      updatedAt: entry.updatedAt,
      version: entry.version,
      source: null
    });
    h.render.mockReturnValue(source);

    capture.stage(entry, h);
    await capture.flush();

    expect(h.render).toHaveBeenCalledWith([], document);
    expect(h.save).toHaveBeenCalledWith(PROJECT, {
      source,
      version: entry.version,
      updatedAt: entry.updatedAt
    });
  });

  it('reuses a matching no-geometry card for an empty sketch', async () => {
    const { document } = addSketchFeature(
      createProjectDocument('Sketch', toUserId('owner')),
      { name: 'Sketch', objects: [] }
    );
    const entry = { ...staged(document.version, []), sketchDocument: document };
    const capture = createThumbnailCapture();
    const h = host();
    h.load.mockResolvedValue({
      projectId: PROJECT,
      updatedAt: entry.updatedAt,
      version: entry.version,
      source: null
    });

    capture.stage(entry, h);
    await capture.flush();

    expect(h.render).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it.each(['activity', 'busy'] as const)(
    'retries an idle capture skipped by %s when flush joins before it settles',
    async (reason) => {
      vi.useFakeTimers();
      const capture = createThumbnailCapture();
      let flush: Promise<void> | undefined;
      let queueCalls = 0;
      const h = host({
        queue: async (work) => {
          if (++queueCalls === 1) {
            if (reason === 'activity') capture.activity();
            else capture.setBusy(true);
            const skipped = work();
            // Leave after the queue decides to skip but before captureOnce
            // observes that result. A joined flush still owes a capture.
            flush = capture.flush();
            return skipped;
          }
          return work();
        }
      });

      capture.stage(staged(3), h);
      await vi.advanceTimersByTimeAsync(4000);
      expect(flush).toBeDefined();
      await flush;
      expect(h.render).toHaveBeenCalledOnce();
      expect(h.save).toHaveBeenCalledWith(
        PROJECT,
        expect.objectContaining({ version: 3 })
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.render).toHaveBeenCalledOnce();
    }
  );

  it('replaces the empty-phase record with the modelled version', async () => {
    // A new project records "no geometry" for its first version; the box
    // added a moment later must overwrite it on the way out.
    vi.useFakeTimers();
    const capture = createThumbnailCapture({ idleMs: 4000 });
    const h = host();

    capture.stage(staged(1, []), h);
    await vi.advanceTimersByTimeAsync(4000);
    expect(h.save).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({ source: null, version: 1 })
    );

    capture.stage(staged(3), h);
    await vi.advanceTimersByTimeAsync(500);
    await capture.flush();

    expect(h.save).toHaveBeenLastCalledWith(
      PROJECT,
      expect.objectContaining({
        source: 'data:image/webp;base64,1',
        version: 3
      })
    );
  });

  it('does not render a version that is already on disk', async () => {
    const capture = createThumbnailCapture();
    const captured = vi.fn();
    capture.subscribe(captured);
    const h = host({
      load: vi.fn<ThumbnailCaptureHost['load']>().mockResolvedValue({
        projectId: PROJECT,
        source: 'data:image/webp;base64,OLD',
        artifactId: toArtifactId('artifact_old'),
        version: 3,
        updatedAt: '2026-09-04T21:00:03.000Z'
      })
    });

    capture.stage(staged(3), h);
    await capture.flush();

    expect(h.render).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
    expect(captured).toHaveBeenCalledWith(
      expect.objectContaining({ version: 3, artifactId: 'artifact_old' })
    );
  });

  it('redraws a card stored with its old black ground, unless the account holds it', async () => {
    const opaque = `data:image/webp;base64,${btoa(`RIFF\0\0\0\0WEBPVP8 ${'\0'.repeat(30)}`)}`;
    for (const artifactId of [undefined, toArtifactId('artifact_old')]) {
      const capture = createThumbnailCapture();
      const h = host({
        load: vi.fn<ThumbnailCaptureHost['load']>().mockResolvedValue({
          projectId: PROJECT,
          source: opaque,
          ...(artifactId ? { artifactId } : {}),
          version: 3,
          updatedAt: '2026-09-04T21:00:03.000Z'
        })
      });
      capture.stage(staged(3), h);
      await capture.flush();
      expect(h.render).toHaveBeenCalledTimes(artifactId ? 0 : 1);
    }
  });

  it('flushes with nothing staged, and with the staged version written', async () => {
    const capture = createThumbnailCapture();
    await expect(capture.flush()).resolves.toBeUndefined();
    const h = host();
    capture.stage(staged(2), h);
    await capture.flush();
    await capture.flush();
    expect(h.render).toHaveBeenCalledTimes(1);
  });

  it('captures the newer version staged while a capture is in flight', async () => {
    const capture = createThumbnailCapture();
    let releaseSave: () => void = () => undefined;
    const h = host({
      save: vi
        .fn<ThumbnailCaptureHost['save']>()
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseSave = resolve;
            })
        )
        .mockResolvedValue(undefined)
    });

    capture.stage(staged(2), h);
    const first = capture.flush();
    await vi.waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    capture.stage(staged(4, [BOX, BOX]), h);
    releaseSave();
    await first;

    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save.mock.calls[1]?.[1]).toMatchObject({
      source: 'data:image/webp;base64,2',
      version: 4
    });
  });

  it('keeps the existing record when the render fails, and retries on the next flush', async () => {
    const capture = createThumbnailCapture();
    const h = host({
      render: vi
        .fn<ThumbnailCaptureHost['render']>()
        .mockImplementationOnce(() => {
          throw new Error('no webgl context');
        })
        .mockReturnValue('data:image/webp;base64,OK')
    });

    capture.stage(staged(3), h);
    await capture.flush();
    expect(h.save).not.toHaveBeenCalled();

    await capture.flush();
    expect(h.save).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ source: 'data:image/webp;base64,OK' })
    );
  });

  it('forgets a discarded entry so a later flush cannot resurrect it', async () => {
    vi.useFakeTimers();
    const capture = createThumbnailCapture({ idleMs: 4000 });
    const h = host();

    capture.stage(staged(3), h);
    capture.discard();
    await vi.advanceTimersByTimeAsync(10_000);
    await capture.flush();

    expect(h.render).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });
});
