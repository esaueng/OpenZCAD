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
  onDrawingRowBuild,
  peekDrawingRowBuild,
  resetDrawingRowBuilds,
  sharedDrawingRowBuild,
  sameRowBuild,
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

  it('holds a stand-in that waited on a font only until one lands, and says when a build lands (#2463)', async () => {
    const request = vi
      .fn<RequestDrawingRowBuild>()
      .mockImplementationOnce(async (document) => ({
        kind: 'stand-in',
        waiting: true,
        row: document,
        built: {
          bodies: {},
          failedBodies: new Map(),
          failedFeatures: [],
          buildId: 'waited'
        }
      }))
      .mockImplementation(async (document) => built(document));
    const signal = new AbortController().signal;
    const heard = vi.fn();
    const stop = onDrawingRowBuild(project.projectId, KEY, heard);
    const first = await sharedDrawingRowBuild(
      project,
      KEY,
      request,
      signal,
      '0'
    );
    expect(first).toMatchObject({ kind: 'stand-in', waiting: true });
    // Every reader gets that one build while no font has landed.
    expect(
      await sharedDrawingRowBuild(project, KEY, request, signal, '0')
    ).toBe(first);
    expect(peekDrawingRowBuild(project.projectId, KEY, '0')).toBe(first);
    // A font lands: it no longer stands for the row, and is built again.
    expect(peekDrawingRowBuild(project.projectId, KEY, '1')).toBeUndefined();
    const second = await sharedDrawingRowBuild(
      project,
      KEY,
      request,
      signal,
      '1'
    );
    expect(second.kind).toBe('built');
    expect(request).toHaveBeenCalledTimes(2);
    // Held now it is final, whatever lands next.
    expect(peekDrawingRowBuild(project.projectId, KEY, '2')).toBe(second);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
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

  it('reads a row’s status and geometry from one build, with one request', async () => {
    const solved = { ...project, name: 'solved by the row build' };
    const geometry = ready();
    const request = vi.fn(async () => ({
      kind: 'built' as const,
      row: solved,
      waiting: false,
      geometry
    }));
    const result = await evaluateDrawingRow(
      project,
      'row_large',
      request,
      new AbortController().signal
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      project,
      'row_large',
      expect.any(AbortSignal)
    );
    expect(result.kind).toBe('built');
    if (result.kind !== 'built') return;
    // What Draw projects is the document that build returned, and its
    // bodies are that build's.
    expect(result.row).toBe(solved);
    expect(result.built.bodies).toBe(geometry.bodyRepresentations);
    expect(result.built.buildId).toEqual(expect.any(String));
  });

  it('cannot pair a status with another build’s geometry when a font lands between them', async () => {
    // #2463: the race the review found. A font lands while the row is
    // being built. The answer before it (a stand-in that waited) and the
    // answer after it (built) are each one build's status and geometry,
    // never the one's status with the other's bodies.
    let fontLanded = false;
    const before = ready();
    const after = ready();
    const request = vi.fn(async () => {
      const answer = fontLanded
        ? {
            kind: 'built' as const,
            row: project,
            waiting: false,
            geometry: after
          }
        : {
            kind: 'stand-in' as const,
            row: project,
            waiting: true,
            geometry: before
          };
      fontLanded = true;
      return answer;
    });
    const first = await evaluateDrawingRow(
      project,
      'row_large',
      request,
      new AbortController().signal
    );
    const second = await evaluateDrawingRow(
      project,
      'row_large',
      request,
      new AbortController().signal
    );
    expect(first).toMatchObject({ kind: 'stand-in', waiting: true });
    expect(second.kind).toBe('built');
    if (first.kind === 'failed' || second.kind === 'failed') return;
    expect(first.built.bodies).toBe(before.bodyRepresentations);
    expect(second.built.bodies).toBe(after.bodyRepresentations);
    expect(first.built.buildId).not.toBe(second.built.buildId);
    expect(sameRowBuild(first.built, second.built)).toBe(false);
    expect(sameRowBuild(second.built, second.built)).toBe(true);
  });

  it('classifies nothing itself: a row the export’s build fails is failed, with no geometry', async () => {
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
      new AbortController().signal
    );
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.stage).toBe('build');
    expect(result.reason).toBe('Above cannot be solved: the edge moved.');
    expect(result.error).toMatchObject({
      sketchId: 'sketch_above',
      status: 'the edge moved'
    });
    expect('built' in result).toBe(false);
  });

  it('rejects, as the worker could not take it, when the solver failed this moment', async () => {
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
        new AbortController().signal
      )
    ).rejects.toMatchObject({ workerOutage: true });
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
