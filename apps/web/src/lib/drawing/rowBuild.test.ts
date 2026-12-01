import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addConfigurationRow,
  createConfigurations,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureId,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  failedRowMessage,
  failedRowReason,
  forgetDrawingRowBuild,
  peekDrawingRowBuild,
  resetDrawingRowBuilds,
  sharedDrawingRowBuild,
  standInRowMessage,
  type DrawingRowBuild,
  type RequestDrawingRowBuild
} from './rowBuild';
import { drawingRowBuildOf, evaluateDrawingRow } from './evaluateDrawingRow';

const project = (() => {
  let document = createConfigurations(
    createProjectDocument('Bracket', toUserId('test')),
    { rowId: 'row_small', name: 'Small' }
  );
  document = addConfigurationRow(document, {
    rowId: 'row_large',
    name: 'Large'
  });
  return document;
})();

const KEY = 'row_large\u0001content';

function built(row: ProjectDocument): DrawingRowBuild {
  return {
    kind: 'built',
    row,
    built: { bodies: {}, failedBodies: new Map(), failedFeatures: [] }
  };
}

afterEach(() => resetDrawingRowBuilds());

describe('sharedDrawingRowBuild (#2463)', () => {
  it('builds a row once for every reader of it, and holds what it landed as', async () => {
    let release!: () => void;
    const request = vi.fn<RequestDrawingRowBuild>(
      (document, rowId) =>
        new Promise((resolve) => {
          release = () =>
            resolve(built({ ...document, name: `built ${rowId}` }));
        })
    );
    const signal = new AbortController().signal;
    const view = sharedDrawingRowBuild(project, KEY, request, signal);
    const mass = sharedDrawingRowBuild(project, KEY, request, signal);
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBeUndefined();
    release();
    const [a, b] = await Promise.all([view, mass]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![1]).toBe('row_large');
    expect(a).toBe(b);
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBe(a);
    // Held: a later reader is answered from it.
    await sharedDrawingRowBuild(project, KEY, request, signal);
    expect(request).toHaveBeenCalledTimes(1);
    // Let go: built again.
    forgetDrawingRowBuild(project.projectId, KEY);
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBeUndefined();
    const again = sharedDrawingRowBuild(project, KEY, request, signal);
    release();
    await again;
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('cancels a build once every reader has stopped waiting, and never holds it', async () => {
    let seen: AbortSignal | null = null;
    const request = vi.fn<RequestDrawingRowBuild>(
      (_document, _rowId, signal) => {
        seen = signal;
        return new Promise(() => undefined);
      }
    );
    const first = new AbortController();
    const second = new AbortController();
    const a = sharedDrawingRowBuild(project, KEY, request, first.signal);
    const b = sharedDrawingRowBuild(project, KEY, request, second.signal);
    first.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    // One reader still waits: the build goes on.
    expect(seen!.aborted).toBe(false);
    second.abort();
    await expect(b).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen!.aborted).toBe(true);
    // Asked again, it is built again.
    void sharedDrawingRowBuild(
      project,
      KEY,
      request,
      new AbortController().signal
    ).catch(() => undefined);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not hold a build the worker could not take', async () => {
    const request = vi
      .fn<RequestDrawingRowBuild>()
      .mockRejectedValueOnce(new Error('Geometry worker unavailable.'))
      .mockImplementation(async (document) => built(document));
    const signal = new AbortController().signal;
    await expect(
      sharedDrawingRowBuild(project, KEY, request, signal)
    ).rejects.toThrow('Geometry worker unavailable.');
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBeUndefined();
    await sharedDrawingRowBuild(project, KEY, request, signal);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('answers a stand-in that waited on a font, but never holds it (#2463)', async () => {
    const request = vi
      .fn<RequestDrawingRowBuild>()
      .mockImplementationOnce(async (document) => ({
        kind: 'stand-in',
        waiting: true,
        row: document,
        built: { bodies: {}, failedBodies: new Map(), failedFeatures: [] }
      }))
      .mockImplementation(async (document) => built(document));
    const signal = new AbortController().signal;
    const first = await sharedDrawingRowBuild(project, KEY, request, signal);
    expect(first).toMatchObject({ kind: 'stand-in', waiting: true });
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBeUndefined();
    // Asked again (a font landed): built again, and held now it is final.
    const second = await sharedDrawingRowBuild(project, KEY, request, signal);
    expect(second.kind).toBe('built');
    expect(request).toHaveBeenCalledTimes(2);
    expect(peekDrawingRowBuild(project.projectId, KEY)).toBe(second);
  });

  it('keeps each project’s rows apart', async () => {
    const request = vi.fn<RequestDrawingRowBuild>(async (document) =>
      built(document)
    );
    const signal = new AbortController().signal;
    const other = { ...project, projectId: 'project_other' as never };
    await sharedDrawingRowBuild(project, KEY, request, signal);
    await sharedDrawingRowBuild(other, KEY, request, signal);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('a drawing row’s words (#2463)', () => {
  it('says a failed row as the configuration table does, led by Failed', () => {
    expect(
      failedRowMessage(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'solve',
        reason: 'Pegs is Over-constrained.',
        error: Object.assign(new Error('Pegs is Over-constrained.'), {
          sketchId: 'sketch_gone',
          status: 'Over-constrained'
        })
      })
    ).toBe("Failed — Large: sketch Pegs can't be solved — over-constrained.");
    // Less the row's name, for a sentence that names it already.
    expect(
      failedRowReason(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'build',
        reason: 'The kernel refused the boss.',
        error: new Error('x')
      })
    ).toBe("the model can't be built — the kernel refused the boss.");
    expect(
      failedRowMessage(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'apply',
        reason: 'Configuration "Large": "w" is not a parameter.',
        error: new Error('x')
      })
    ).toBe(
      'Failed — Large: its values can\'t be applied — "w" is not a parameter.'
    );
  });

  it('says a stand-in row with the feature that failed in it', () => {
    expect(
      standInRowMessage(project, {
        kind: 'stand-in',
        waiting: false,
        row: {
          ...project,
          configurations: {
            ...project.configurations!,
            activeRowId: 'row_large'
          }
        },
        built: {
          bodies: {},
          failedBodies: new Map(),
          failedFeatures: ['Bore'],
          standInFeatures: [
            {
              featureId: 'feature_bore' as FeatureId,
              name: 'Bore',
              message: 'The bore misses the part.'
            }
          ]
        }
      })
    ).toBe(
      "Stand-in — Large: Bore doesn't build in this configuration — the bore misses the part."
    );
  });
});

describe('evaluateDrawingRow (#2463)', () => {
  const ready = (
    warnings: GeometryReadyState['featureWarnings'] = []
  ): GeometryReadyState => ({
    bodyRepresentations: {},
    warnings: [],
    featureWarnings: warnings,
    updatedAt: '2026-12-01T00:00:00.000Z',
    analysis: 'pending'
  });

  /** The row's status as the export's row build lands it. */
  const landed = (
    row: ProjectDocument,
    kind: 'built' | 'stand-in' = 'built',
    waiting = false
  ) => vi.fn(async () => ({ kind, row, waiting }) as const);

  it('takes the export’s status for the row, and draws the document it returned', async () => {
    const solved = { ...project, name: 'solved by the row build' };
    const status = landed(solved);
    const build = vi.fn(async (_row: ProjectDocument) => ready());
    const result = await evaluateDrawingRow(
      project,
      'row_large',
      status,
      build,
      new AbortController().signal
    );
    expect(status).toHaveBeenCalledWith(
      project,
      'row_large',
      expect.any(AbortSignal)
    );
    expect(result.kind).toBe('built');
    if (result.kind !== 'built') return;
    // What Draw projects is the document the export's row build returned.
    expect(result.row).toBe(solved);
    expect(build).toHaveBeenCalledTimes(1);
    expect(build.mock.calls[0]![0]).toBe(solved);
  });

  it('classifies nothing itself: a row the export fails is failed, though Draw’s own build would stand in', async () => {
    // #2463: a linked sheet that cannot follow the row's moved edge fails
    // the export's row build after its rebuild. Draw's display build of
    // that row would only have warned (a stand-in); it is never asked.
    const build = vi.fn(async () =>
      ready([
        {
          kind: 'build-failed',
          featureId: 'feature_above' as FeatureId,
          featureName: 'Above',
          message: 'The sketch cannot follow its linked edge.'
        } as never
      ])
    );
    const result = await evaluateDrawingRow(
      project,
      'row_large',
      async () => ({
        kind: 'failed',
        stage: 'build',
        reason: 'Above cannot be solved: the edge moved.',
        sketchId: 'sketch_above',
        status: 'the edge moved',
        transient: false
      }),
      build,
      new AbortController().signal
    );
    expect(result.kind).toBe('failed');
    expect(build).not.toHaveBeenCalled();
    if (result.kind !== 'failed') return;
    expect(result.stage).toBe('build');
    expect(result.reason).toBe('Above cannot be solved: the edge moved.');
    expect(result.error).toMatchObject({
      sketchId: 'sketch_above',
      status: 'the edge moved'
    });
    // And the stand-in is the export's, not Draw's: a clean display build
    // of a row the export calls a stand-in is a stand-in.
    const standIn = await evaluateDrawingRow(
      project,
      'row_large',
      landed(project, 'stand-in', true),
      vi.fn(async () => ready()),
      new AbortController().signal
    );
    expect(standIn).toMatchObject({ kind: 'stand-in', waiting: true });
  });

  it('rejects, as the worker could not take it, when the solver failed this moment', async () => {
    const build = vi.fn(async () => ready());
    await expect(
      evaluateDrawingRow(
        project,
        'row_large',
        async () => ({
          kind: 'failed',
          stage: 'solve',
          reason: 'The solver stopped.',
          transient: true
        }),
        build,
        new AbortController().signal
      )
    ).rejects.toMatchObject({ workerOutage: true });
    expect(build).not.toHaveBeenCalled();
  });

  it('reads a stand-in build’s failed features from its own record', () => {
    const result = drawingRowBuildOf({
      kind: 'stand-in',
      waiting: false,
      row: project,
      built: ready([
        {
          kind: 'build-failed',
          featureId: 'feature_rev' as FeatureId,
          featureName: 'Revolve 1',
          message: 'The angle must be greater than zero.'
        } as never
      ])
    });
    expect(result.kind).toBe('stand-in');
    if (result.kind !== 'stand-in') return;
    expect(result.built.failedFeatures).toEqual(['Revolve 1']);
    expect(result.built.standInFeatures).toEqual([
      {
        featureId: 'feature_rev',
        name: 'Revolve 1',
        message: 'The angle must be greater than zero.'
      }
    ]);
    expect(result.built.failedBodies.size).toBe(0);
    expect(result.built.bodies).toEqual({});
  });
});
