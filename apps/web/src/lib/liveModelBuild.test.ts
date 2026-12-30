import { describe, expect, it } from 'vitest';
import {
  toUserId,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import {
  createLiveModelBuild,
  type LiveBuild,
  type LiveFrame
} from './liveModelBuild';
import { defaultsFor, modelAtPath, type ModelValues } from './publicModels';

type Host = Parameters<typeof createLiveModelBuild>[0];
type Geometry = ReturnType<Host['geometry']>;
type Kind = 'preview' | 'exact';

interface Call {
  kind: Kind;
  document: ProjectDocument;
  finish: (warning?: string) => Promise<void>;
}

const owner = toUserId('local');
const flush = () => new Promise((resolve) => setTimeout(resolve));

/** Stands in for the worker: each request waits until the test answers it. */
function setup() {
  const calls: Call[] = [];
  const frames: LiveFrame[] = [];
  const builds: LiveBuild[] = [];
  function answer(kind: Kind, document: ProjectDocument, signal?: AbortSignal) {
    const bodyIds = document.assembly?.components.map(
      (part) => part.bodyId
    ) ?? ['solid'];
    const bodyRepresentations = Object.fromEntries(
      bodyIds.map((bodyId) => [
        bodyId,
        { bodyId, exportableStep: true } as GeometryBodyRepresentation
      ])
    );
    return new Promise<unknown>((resolve, reject) => {
      const abort = () =>
        reject(new DOMException('Preview cancelled.', 'AbortError'));
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort);
      calls.push({
        kind,
        document,
        finish: (warning) => {
          resolve({
            ...document.derived,
            bodyRepresentations,
            featureWarnings: warning
              ? [{ kind: 'build-failed', message: warning }]
              : []
          });
          return flush() as Promise<void>;
        }
      });
    });
  }
  const geometry = {
    previewGeometry: (document, options) =>
      answer('preview', document, options?.signal),
    syncOnce: (document, _bodies, _state, options) =>
      answer('exact', document, options?.signal)
  } as Geometry;
  const live = createLiveModelBuild({
    geometry: () => geometry,
    onFrame: (frame) => frames.push(frame),
    onBuilt: (build) => builds.push(build)
  });
  return {
    live,
    calls,
    frames,
    builds,
    kinds: () => calls.map((call) => call.kind),
    async request(slug: string, change: ModelValues = {}) {
      const model = modelAtPath('/models/' + slug)!;
      const values = { ...defaultsFor(model), ...change };
      live.request({ model, values, owner });
      await flush();
      return values;
    }
  };
}

describe('live model build', () => {
  it('draws the solid first, then completes it for export', async () => {
    const t = setup();
    const values = await t.request('spacer');
    expect(t.kinds()).toEqual(['preview']);
    await t.calls[0]!.finish();
    expect(t.frames).toMatchObject([{ values, bodies: [{ bodyId: 'solid' }] }]);
    expect(t.builds).toEqual([]);
    expect(t.kinds()).toEqual(['preview', 'exact']);
    await t.calls[1]!.finish();
    expect(t.builds).toHaveLength(1);
    expect(t.builds[0]).toMatchObject({ values, owner });
    expect(t.builds[0]).toHaveProperty('seed');
  });

  it('skips to the newest settings and never completes replaced ones', async () => {
    const t = setup();
    const height = modelAtPath('/models/spacer')!.fields[0];
    const at = (step: number) => ({ [height.key]: String(height.min + step) });
    const first = await t.request('spacer', at(0));
    await t.request('spacer', at(1));
    await t.request('spacer', at(2));
    const newest = await t.request('spacer', at(3));
    // One build at a time, however fast the slider moves.
    expect(t.kinds()).toEqual(['preview']);
    await t.calls[0]!.finish();
    // Drawn although replaced, so the model keeps moving during a drag.
    expect(t.frames.map((frame) => frame.values)).toEqual([first]);
    expect(t.kinds()).toEqual(['preview', 'preview']);
    await t.calls[1]!.finish();
    await t.calls[2]!.finish();
    expect(t.frames.map((frame) => frame.values)).toEqual([first, newest]);
    expect(t.builds.map((build) => build.values)).toEqual([newest]);
  });

  it('drops an export build when a setting moves again', async () => {
    const t = setup();
    await t.request('spacer');
    await t.calls[0]!.finish();
    expect(t.kinds()).toEqual(['preview', 'exact']);
    const height = modelAtPath('/models/spacer')!.fields[0];
    const next = await t.request('spacer', {
      [height.key]: String(height.max)
    });
    expect(t.kinds()).toEqual(['preview', 'exact', 'preview']);
    await t.calls[1]!.finish();
    expect(t.builds).toEqual([]);
    await t.calls[2]!.finish();
    await t.calls[3]!.finish();
    expect(t.builds.map((build) => build.values)).toEqual([next]);
  });

  it('shows and reports nothing once a setting is out of range', async () => {
    const t = setup();
    await t.request('spacer');
    t.live.cancel();
    await t.calls[0]!.finish();
    expect(t.frames).toEqual([]);
    expect(t.builds).toEqual([]);
    expect(t.kinds()).toEqual(['preview']);
    // The loop is free again for the corrected setting.
    await t.request('spacer');
    await t.calls[1]!.finish();
    await t.calls[2]!.finish();
    expect(t.builds).toHaveLength(1);
  });

  it('reports a failed feature without drawing it, and can retry', async () => {
    const t = setup();
    const values = await t.request('spacer');
    await t.calls[0]!.finish('Bore is too wide.');
    expect(t.frames).toEqual([]);
    expect(t.builds).toEqual([{ values, owner, error: 'Bore is too wide.' }]);
    t.live.reset();
    await t.request('spacer');
    await t.calls[1]!.finish();
    await t.calls[2]!.finish();
    expect(t.builds[1]).toHaveProperty('seed');
  });

  it('keeps a failure on the way to newer settings to itself', async () => {
    const t = setup();
    await t.request('spacer');
    const height = modelAtPath('/models/spacer')!.fields[0];
    await t.request('spacer', { [height.key]: String(height.max) });
    await t.calls[0]!.finish('Bore is too wide.');
    expect(t.builds).toEqual([]);
    expect(t.kinds()).toEqual(['preview', 'preview']);
  });

  it('moves a joint without rebuilding any solid', async () => {
    const t = setup();
    await t.request('linear-slide');
    await t.calls[0]!.finish();
    await t.calls[1]!.finish();
    const moved = await t.request('linear-slide', { position: '60' });
    expect(t.calls).toHaveLength(2);
    expect(t.frames.at(-1)!.values).toEqual(moved);
    const posed = t.builds.at(-1)!;
    expect(posed.values).toEqual(moved);
    const joint = (build: LiveBuild) =>
      'seed' in build &&
      build.seed.document.assembly?.joints.find((j) => j.kind !== 'rigid')
        ?.values[0];
    expect(joint(posed)).toBe(60);
    // A new size with the joint moved does need new solids.
    const size = modelAtPath('/models/linear-slide')!.fields.find(
      (f) => !f.motion
    )!;
    await t.request('linear-slide', {
      position: '60',
      [size.key]: String(size.max)
    });
    expect(t.kinds()).toEqual(['preview', 'exact', 'preview']);
  });

  it('leaves the slow timing marks out of what a drag draws', async () => {
    const t = setup();
    const values = await t.request('spur-gear-drive');
    await t.calls[0]!.finish();
    expect(t.frames).toMatchObject([{ values }]);
    expect(t.kinds()).toEqual(['preview', 'exact']);
    await t.calls[1]!.finish();
    const [built] = t.builds;
    if (!built || !('seed' in built)) throw new Error('Nothing was built');
    const [draft, exact] = t.calls.map((call) => call.document);
    const marks = ({ nodes }: ProjectDocument) =>
      Object.values(nodes).filter(
        (node) => node.kind === 'feature' && node.name === 'Timing mark'
      ).length;
    // What is downloaded and opened in the editor is the last, not the draft.
    expect([draft!, exact!, built.seed.document].map(marks)).toEqual([0, 2, 2]);
    expect(built.seed.document.assembly?.components).toEqual(
      exact!.assembly?.components
    );
  });

  it('goes quiet when the page closes', async () => {
    const t = setup();
    await t.request('spacer');
    t.live.dispose();
    await flush();
    await t.request('spacer');
    expect(t.calls).toHaveLength(1);
    expect(t.frames).toEqual([]);
    expect(t.builds).toEqual([]);
  });
});
