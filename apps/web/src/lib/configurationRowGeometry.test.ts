import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  deriveAssemblyBom,
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter,
  standardPartBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type FeatureId,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  currentConfigurationRow,
  displayedConfigurationRowIds
} from './configurationRowGeometry';
import { rowBuild, type BuildAppliedRow } from '../test/rowAnswer';
import {
  isWorkerOutage,
  workerOutage,
  workerQueuedOutage
} from './backgroundWork';
import {
  buildConfigurationRowState,
  evaluateConfigurationRow,
  useConfigurationRowGeometry
} from './useConfigurationRowGeometry';
import { planarFaceTarget, selectionBodies } from './planarFaceTarget';
import { interferenceRows } from './assembly/interferenceRows';

function plate(): ProjectDocument {
  let document = createProjectDocument('Plate', toUserId('user_rows'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: widthId(document) }
  });
  document = addConfigurationRow(document, { rowId: 'large', name: 'Large' });
  return largeWidth(document, '45');
}

function widthId(document: ProjectDocument) {
  return listParameters(document).find((p) => p.name === 'width')!.parameterId;
}

function largeWidth(document: ProjectDocument, value: string) {
  return setConfigurationCell(document, {
    rowId: 'large',
    column: { kind: 'parameter', parameterId: widthId(document) },
    value
  });
}

const ready = {
  bodyRepresentations: {},
  warnings: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  analysis: 'pending'
} as GeometryReadyState;

describe('a configuration row build an export reads', () => {
  it('is only the build of the row as the document now stands', async () => {
    let finish: (() => void) | undefined;
    let calls = 0;
    const build: BuildAppliedRow = () => {
      calls += 1;
      if (calls === 1) return Promise.resolve(ready);
      // The second build is still running.
      return new Promise((resolve) => {
        finish = () => resolve(ready);
      });
    };
    const first = plate();
    const { result, rerender } = renderHook(
      ({ document }) =>
        useConfigurationRowGeometry(document, ['large'], rowBuild(build)),
      { initialProps: { document: first } }
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      listParameters(currentConfigurationRow(result.current, 'large')!).find(
        (p) => p.name === 'width'
      )!.expression
    ).toBe('45');

    // Large changes while the model rebuilds: the old build stays drawn,
    // but nothing that must match the model may read it.
    rerender({ document: largeWidth(first, '60') });
    await waitFor(() => expect(finish).toBeDefined());
    expect(result.current.builds.get('large')).toBeDefined();
    expect(currentConfigurationRow(result.current, 'large')).toBeNull();

    await act(async () => {
      finish!();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      listParameters(currentConfigurationRow(result.current, 'large')!).find(
        (p) => p.name === 'width'
      )!.expression
    ).toBe('60');
  });
});

describe('a configuration row build', () => {
  it('keeps the build’s own failure attribution', async () => {
    // Assemble's export scope reads which feature left a part unbuilt in
    // its row, so the row's warning record must come with its build.
    const document = plate();
    const featureWarnings = [
      {
        featureId: document.featureOrder[0]!,
        featureName: 'Plate',
        kind: 'build-failed' as const,
        message: 'failed'
      }
    ];
    const build: BuildAppliedRow = () =>
      Promise.resolve({ ...ready, featureWarnings });
    const { result } = renderHook(() =>
      useConfigurationRowGeometry(document, ['large'], rowBuild(build))
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      currentConfigurationRow(result.current, 'large')!.derived.featureWarnings
    ).toEqual(featureWarnings);
  });
});

describe('a configuration row the worker could not take', () => {
  it('is never the row’s failure: the build rejects, and only a real failure is one', async () => {
    const document = plate();
    const crashed: BuildAppliedRow = () =>
      Promise.reject(workerOutage('Geometry worker crashed.'));
    await expect(
      evaluateConfigurationRow(
        document,
        'large',
        rowBuild(crashed),
        new AbortController().signal
      )
    ).rejects.toSatisfy(isWorkerOutage);
    const refused: BuildAppliedRow = () =>
      Promise.reject(new Error('The fillet radius is too large.'));
    await expect(
      evaluateConfigurationRow(
        document,
        'large',
        rowBuild(refused),
        new AbortController().signal
      )
    ).resolves.toMatchObject({
      kind: 'failed',
      stage: 'build',
      reason: 'The fillet radius is too large.'
    });
  });

  it('is shown in Assemble as still being built, with no failure of its own', async () => {
    const document = plate();
    const build: BuildAppliedRow = () =>
      Promise.reject(workerOutage('Geometry worker crashed.'));
    const { result } = renderHook(() =>
      useConfigurationRowGeometry(document, ['large'], rowBuild(build))
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    expect(result.current.failures?.has('large')).toBe(false);
  });
});

describe('a configuration row built as a stand-in', () => {
  // The row's own record: a feature failed, so its input stands in for it.
  const standIn = {
    ...ready,
    featureWarnings: [
      {
        featureId: 'feat_label',
        featureName: 'Label cut',
        message: 'Feature "Label cut": Open Sans has not loaded.',
        kind: 'build-failed'
      }
    ]
  } as GeometryReadyState;
  const clean = { ...ready, featureWarnings: [] } as GeometryReadyState;

  it('is drawn, but built again when another try is asked for, and a clean row is not', async () => {
    let fontLanded = false;
    let calls = 0;
    let finish: (() => void) | undefined;
    const build: BuildAppliedRow = () => {
      calls += 1;
      const built = fontLanded ? clean : standIn;
      if (calls !== 2) return Promise.resolve(built);
      // The second build is held, to see the hook while it runs.
      return new Promise((resolve) => {
        finish = () => resolve(built);
      });
    };
    const document = plate();
    const { result, rerender } = renderHook(
      ({ retry }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          retry
        ),
      { initialProps: { retry: 'a' } }
    );
    await waitFor(() =>
      expect(result.current.builds.get('large')).toBeDefined()
    );
    // Drawn and current, but marked: its build was not clean.
    expect(result.current.builds.get('large')).toMatchObject({ standIn: true });
    expect(currentConfigurationRow(result.current, 'large')).not.toBeNull();
    // Nothing asks for another try: it is not built again.
    rerender({ retry: 'a' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    // The font lands and another try is asked for: the same content is
    // built again, and the stand-in stays drawn, marked, meanwhile.
    fontLanded = true;
    rerender({ retry: 'b' });
    await waitFor(() => expect(finish).toBeDefined());
    expect(result.current.builds.get('large')).toMatchObject({ standIn: true });
    await act(async () => {
      finish!();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(calls).toBe(2);

    // A clean row is the finished build of its content: no retry builds it.
    rerender({ retry: 'c' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toBe(2);
  });

  it('is built once for each try, and stays marked while it stays a stand-in', async () => {
    let calls = 0;
    const build: BuildAppliedRow = async () => {
      calls += 1;
      return standIn;
    };
    const document = plate();
    const { result, rerender } = renderHook(
      ({ retry }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          retry
        ),
      { initialProps: { retry: 'a' } }
    );
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({ retry: 'a' })
    );
    rerender({ retry: 'b' });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({ retry: 'b' })
    );
    expect(calls).toBe(2);
    expect(result.current.builds.get('large')).toMatchObject({ standIn: true });
  });

  it('says whether a stand-in waited on a font or a file, or failed for its own reasons', async () => {
    const document = plate();
    const state = (ready: GeometryReadyState) =>
      buildConfigurationRowState(
        document,
        'large',
        rowBuild(async () => ready),
        new AbortController().signal
      ).then(({ standIn, waiting }) => ({ standIn, waiting }));
    // The feature failed and nothing was awaited: a fillet too large, say.
    expect(await state(standIn)).toEqual({ standIn: true, waiting: false });
    // The same record from a build that ran without its font.
    expect(await state({ ...standIn, waiting: true })).toEqual({
      standIn: true,
      waiting: true
    });
    // A build that waited is a stand-in whatever its record says.
    expect(await state({ ...clean, waiting: true })).toEqual({
      standIn: true,
      waiting: true
    });
    expect(await state(clean)).toEqual({ standIn: false, waiting: false });
  });

  it('never stops a build under way for another try, and builds a stand-in that lands from before the asking once more', async () => {
    const signals: AbortSignal[] = [];
    const finish: ((ready: GeometryReadyState) => void)[] = [];
    const build = vi.fn<BuildAppliedRow>((_row, options) => {
      signals.push(options.signal);
      return new Promise((resolve) => {
        finish.push(resolve);
      });
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ retry }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          retry
        ),
      { initialProps: { retry: 'a' } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    // Another try is asked for twice while the row's first build runs.
    for (const retry of ['b', 'c']) {
      rerender({ retry });
      await act(async () => {
        await Promise.resolve();
      });
      expect(build).toHaveBeenCalledTimes(1);
      expect(signals[0]!.aborted).toBe(false);
      expect(result.current.builds.has('large')).toBe(false);
    }
    // It lands as a stand-in, begun before the asking: built once more,
    // for the try as it now stands, and the first build was never stopped.
    await act(async () => {
      finish[0]!(standIn);
    });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    expect(signals[0]!.aborted).toBe(false);
    expect(result.current.builds.get('large')).toMatchObject({
      standIn: true,
      retry: 'a'
    });
    await act(async () => {
      finish[1]!(clean);
    });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false,
        retry: 'c'
      })
    );
    expect(build).toHaveBeenCalledTimes(2);
    expect(signals[1]!.aborted).toBe(false);
  });

  it('builds a row that lands clean once, however often another try was asked for meanwhile', async () => {
    const signals: AbortSignal[] = [];
    let finish: (ready: GeometryReadyState) => void = () => {};
    const build = vi.fn<BuildAppliedRow>((_row, options) => {
      signals.push(options.signal);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ retry }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          retry
        ),
      { initialProps: { retry: 'a' } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    rerender({ retry: 'b' });
    rerender({ retry: 'c' });
    await act(async () => {
      finish(clean);
    });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(false);
  });

  it('keeps a row build under way while the model rebuilds, and builds nothing new until it is ready', async () => {
    const signals: AbortSignal[] = [];
    let finish: (ready: GeometryReadyState) => void = () => {};
    const build = vi.fn<BuildAppliedRow>((_row, options) => {
      signals.push(options.signal);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    // A font recovers: the model rebuilds live while the row solves.
    rerender({ ready: false });
    rerender({ ready: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(signals[0]!.aborted).toBe(false);
    expect(build).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(clean);
    });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('tries a row again once the model is back after a worker restart failed it', async () => {
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(() => {
      calls += 1;
      // The worker crashes during the first preview and rejects it.
      return calls === 1
        ? Promise.reject(workerOutage('Geometry worker restarted.', true))
        : Promise.resolve(clean);
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    // The replacement worker rebuilds the live model: same geometry, same
    // retry token.
    rerender({ ready: false });
    rerender({ ready: true });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('tries a row that keeps taking the worker down once more, not for every restart', async () => {
    const build = vi.fn<BuildAppliedRow>(() =>
      Promise.reject(workerOutage('Geometry worker restarted.', true))
    );
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    // Every try restarts the worker, whose live build succeeds again.
    for (let restart = 0; restart < 3; restart += 1) {
      rerender({ ready: false });
      rerender({ ready: true });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(result.current.errors.has('large')).toBe(true);
  });

  it('keeps a recovery owed to a stand-in across a change of the rows named', async () => {
    const standIn = {
      ...clean,
      featureWarnings: [
        { featureId: 'f', kind: 'failed', message: 'Waiting on a font.' }
      ],
      waiting: true
    } as unknown as GeometryReadyState;
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(() => {
      calls += 1;
      if (calls === 1) return Promise.resolve(standIn);
      // The recovery's try is left under way; later tries land clean.
      if (calls === 2) return new Promise(() => {});
      return Promise.resolve(clean);
    });
    const document = addConfigurationRow(plate(), {
      rowId: 'huge',
      name: 'Huge'
    });
    const { result, rerender } = renderHook(
      ({ ready, rows }) =>
        useConfigurationRowGeometry(document, rows, rowBuild(build), ready),
      { initialProps: { ready: true, rows: ['large'] } }
    );
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: true
      })
    );
    // The font recovers: the model comes back built, and the stand-in row
    // is tried again; the user pins another component while it builds.
    rerender({ ready: false, rows: ['large'] });
    rerender({ ready: true, rows: ['large'] });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    rerender({ ready: true, rows: ['large', 'huge'] });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
  });

  it('holds recoveries fonts landing ask for once a row keeps taking the worker down, though a check still tries again', async () => {
    const build = vi.fn<BuildAppliedRow>(() =>
      Promise.reject(workerOutage('Geometry worker restarted.', true))
    );
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready, retry, recover }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready,
          retry,
          recover
        ),
      { initialProps: { ready: true, retry: '0', recover: 'f0' } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    // Each restart lands fonts again and rebuilds the model.
    for (let restart = 1; restart <= 3; restart += 1) {
      rerender({ ready: false, retry: '0', recover: `f${restart}` });
      rerender({ ready: true, retry: '0', recover: `f${restart}` });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).toHaveBeenCalledTimes(2);
    // A check asked for by the user is a try every time, and a new
    // request: one more recovery follows its restart, and no more (#2473).
    rerender({ ready: true, retry: '1', recover: 'f3' });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(3));
    for (let restart = 4; restart <= 7; restart += 1) {
      rerender({ ready: false, retry: '1', recover: `f${restart}` });
      rerender({ ready: true, retry: '1', recover: `f${restart}` });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).toHaveBeenCalledTimes(4);
    expect(result.current.builds.get('large')).toBeUndefined();
    expect(result.current.errors.has('large')).toBe(true);
  });

  it('tries a failed row again when View names it afresh', async () => {
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(() => {
      calls += 1;
      return calls <= 2
        ? Promise.reject(workerOutage('Geometry worker restarted.', true))
        : Promise.resolve(clean);
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready, rows }) =>
        useConfigurationRowGeometry(document, rows, rowBuild(build), ready),
      { initialProps: { ready: true, rows: ['large'] as string[] } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    // Its recovery fails too.
    rerender({ ready: false, rows: ['large'] });
    rerender({ ready: true, rows: ['large'] });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    // View shows the active row, then the failed one again.
    rerender({ ready: true, rows: [] });
    rerender({ ready: true, rows: ['large'] });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(build).toHaveBeenCalledTimes(3);
  });

  it('starts no row while the model is not built, and starts it once it is', async () => {
    const build = vi.fn<BuildAppliedRow>(() => Promise.resolve(clean));
    const document = plate();
    const { rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: false } }
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).not.toHaveBeenCalled();
    rerender({ ready: true });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
  });

  it('still stops a build under way when the geometry it is of changes', async () => {
    const signals: AbortSignal[] = [];
    const build = vi.fn<BuildAppliedRow>((_row, options) => {
      signals.push(options.signal);
      return new Promise(() => {});
    });
    const { rerender } = renderHook(
      ({ document }) =>
        useConfigurationRowGeometry(document, ['large'], rowBuild(build), true),
      { initialProps: { document: plate() } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    rerender({ document: largeWidth(plate(), '60') });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
  });

  it('keeps a refused row as refused, with no build, and tries it again when asked', async () => {
    let calls = 0;
    const build: BuildAppliedRow = async () => {
      calls += 1;
      throw new Error('The Large configuration could not be built.');
    };
    const document = plate();
    const { result, rerender } = renderHook(
      ({ retry }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          retry
        ),
      { initialProps: { retry: 'a' } }
    );
    // Nothing is drawn for it until it lands one way or the other.
    expect(result.current.builds.has('large')).toBe(false);
    expect(result.current.errors.has('large')).toBe(false);
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    expect(result.current.builds.has('large')).toBe(false);
    expect(calls).toBe(1);
    rerender({ retry: 'b' });
    await waitFor(() => expect(calls).toBe(2));
    expect(result.current.errors.get('large')).toBe(
      'The Large configuration could not be built.'
    );
  });
});

/** `plate()` with its part pinned to the Large row. */
function pinnedLarge(): ProjectDocument {
  const base = plate();
  const document = addAssemblyComponents(base, {
    components: [
      {
        componentId: 'pinned',
        name: 'Pinned',
        bodyId: base.bodyOrder[0]!,
        grounded: true
      }
    ]
  });
  return updateAssemblyComponent(document, {
    componentId: 'pinned',
    configurationId: 'large'
  });
}

/** The row a row build was asked for. */
function rowOf(row: ProjectDocument): string | undefined {
  return row.configurations?.activeRowId;
}

describe('a configuration row’s automatic recovery (#2473)', () => {
  const clean = { ...ready, featureWarnings: [] } as GeometryReadyState;
  // Built without a text face still to come.
  const waitingOnFont = {
    ...ready,
    featureWarnings: [
      {
        featureId: 'feat_label',
        featureName: 'Label cut',
        message: 'Feature "Label cut": Open Sans has not loaded.',
        kind: 'build-failed'
      }
    ],
    waiting: true
  } as GeometryReadyState;

  it('builds a row needing two late fonts again as each one lands', async () => {
    // Neither face is in by the first build's budget; the first lands
    // during the first recovery's budget, the second after it.
    let fontsIn = 0;
    const build = vi.fn<BuildAppliedRow>(async () =>
      fontsIn >= 2 ? clean : waitingOnFont
    );
    const document = pinnedLarge();
    const { result, rerender } = renderHook(
      ({ recover }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          '0',
          recover
        ),
      { initialProps: { recover: '0:model' } }
    );
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: true,
        waiting: true
      })
    );
    // The first font lands: built again, and still waits on the second.
    fontsIn = 1;
    rerender({ recover: '1:model' });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: true,
        epoch: 1
      })
    );
    // A result beside it stays not final meanwhile.
    expect(interferenceRows(document, result.current).notFinal).toBe('loading');
    // The second lands: built again, now clean, with no check asked for.
    fontsIn = 2;
    rerender({ recover: '2:model' });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(build).toHaveBeenCalledTimes(3);
    expect(interferenceRows(document, result.current).notFinal).toBeNull();
  });

  it('builds a row again when the model builds to other geometry after a font recovery', async () => {
    let sourceIn = false;
    const build = vi.fn<BuildAppliedRow>(async () =>
      sourceIn ? clean : waitingOnFont
    );
    const document = plate();
    const { result, rerender } = renderHook(
      ({ recover }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          true,
          '0',
          recover
        ),
      { initialProps: { recover: '0:a' } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    // A font lands, and its recovery still stands in.
    rerender({ recover: '1:a' });
    await waitFor(() => expect(build).toHaveBeenCalledTimes(2));
    // An imported file arrives and the model builds to other geometry.
    sourceIn = true;
    rerender({ recover: '1:b' });
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(build).toHaveBeenCalledTimes(3);
  });

  it('builds a stand-in row again after each worker restart it was not out for', async () => {
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(async () => {
      calls += 1;
      return calls < 4 ? waitingOnFont : clean;
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    // The worker goes down for something else three times, while the row
    // waits as a stand-in: each comeback is a try.
    for (let restart = 1; restart <= 3; restart += 1) {
      rerender({ ready: false });
      rerender({ ready: true });
      await waitFor(() => expect(build).toHaveBeenCalledTimes(restart + 1));
    }
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
  });

  it('holds a row once queued and started crashes together reach the bound', async () => {
    // Queued behind another job's crash once (1), then taking the worker
    // down itself twice (3, then 5): held past the bound, not at it.
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(() => {
      calls += 1;
      return Promise.reject(
        calls === 1
          ? workerQueuedOutage('Geometry worker crashed.')
          : workerOutage('Geometry worker crashed.', true)
      );
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    for (let restart = 1; restart <= 6; restart += 1) {
      rerender({ ready: false });
      rerender({ ready: true });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    expect(build).toHaveBeenCalledTimes(3);
    expect(result.current.errors.has('large')).toBe(true);
  });

  it('keeps trying a row that was only queued behind each crash', async () => {
    // Three times another job takes the worker down while this row's
    // preview still waits in its queue: the worker had not started it.
    let calls = 0;
    const build = vi.fn<BuildAppliedRow>(() => {
      calls += 1;
      return calls <= 3
        ? Promise.reject(workerQueuedOutage('Geometry worker crashed.'))
        : Promise.resolve(clean);
    });
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready
        ),
      { initialProps: { ready: true } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    for (let restart = 1; restart <= 3; restart += 1) {
      rerender({ ready: false });
      rerender({ ready: true });
      await waitFor(() => expect(build).toHaveBeenCalledTimes(restart + 1));
    }
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false,
        workerDowns: 3
      })
    );
  });

  it('still holds a row that takes the worker down before the worker says it started', async () => {
    // Each try runs the worker out of memory before its first word: the
    // host takes it for queued, every time.
    const build = vi.fn<BuildAppliedRow>(() =>
      Promise.reject(workerQueuedOutage('Geometry worker crashed.'))
    );
    const document = plate();
    const { result, rerender } = renderHook(
      ({ ready, recover }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready,
          '0',
          recover
        ),
      { initialProps: { ready: true, recover: '0' } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    for (let restart = 1; restart <= 10; restart += 1) {
      rerender({ ready: false, recover: String(restart) });
      rerender({ ready: true, recover: String(restart) });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    // Four restarts, and no more.
    expect(build).toHaveBeenCalledTimes(4);
    expect(result.current.errors.has('large')).toBe(true);
  });

  it('keeps a row named afresh owed its try when another pin stops that try', async () => {
    const pending: AbortSignal[] = [];
    let largeCalls = 0;
    const build = vi.fn<BuildAppliedRow>((row, options) => {
      if (rowOf(row) !== 'large') return Promise.resolve(clean);
      largeCalls += 1;
      // The row takes the worker down twice: its recoveries are spent.
      if (largeCalls <= 2)
        return Promise.reject(workerOutage('Geometry worker restarted.', true));
      // Its fresh build is left under way, to be stopped.
      if (largeCalls === 3) {
        pending.push(options.signal);
        return new Promise(() => {});
      }
      return Promise.resolve(clean);
    });
    const document = addConfigurationRow(plate(), {
      rowId: 'huge',
      name: 'Huge'
    });
    const { result, rerender } = renderHook(
      ({ ready, rows }) =>
        useConfigurationRowGeometry(document, rows, rowBuild(build), ready),
      { initialProps: { ready: true, rows: ['large'] as string[] } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    rerender({ ready: false, rows: ['large'] });
    rerender({ ready: true, rows: ['large'] });
    await waitFor(() => expect(largeCalls).toBe(2));
    rerender({ ready: false, rows: ['large'] });
    rerender({ ready: true, rows: ['large'] });
    await act(async () => {
      await Promise.resolve();
    });
    expect(largeCalls).toBe(2);
    // Unpinned, then pinned again: a fresh request.
    rerender({ ready: true, rows: [] });
    rerender({ ready: true, rows: ['large'] });
    await waitFor(() => expect(largeCalls).toBe(3));
    // Another component is pinned while it builds: the build is stopped,
    // and the fresh request it answered is still owed.
    rerender({ ready: true, rows: ['large', 'huge'] });
    await waitFor(() => expect(pending[0]!.aborted).toBe(true));
    await waitFor(() =>
      expect(result.current.builds.get('large')).toMatchObject({
        standIn: false
      })
    );
    expect(largeCalls).toBe(4);
    expect(result.current.builds.get('huge')).toMatchObject({
      standIn: false
    });
  });

  it('holds a row that takes the worker down on every try, with results beside it not final', async () => {
    const build = vi.fn<BuildAppliedRow>(() =>
      Promise.reject(workerOutage('Geometry worker went silent.', true))
    );
    const document = pinnedLarge();
    const { result, rerender } = renderHook(
      ({ ready, recover }) =>
        useConfigurationRowGeometry(
          document,
          ['large'],
          rowBuild(build),
          ready,
          '0',
          recover
        ),
      { initialProps: { ready: true, recover: '0' } }
    );
    await waitFor(() => expect(result.current.errors.has('large')).toBe(true));
    // Every restart lands its fonts again and builds the model again.
    for (let restart = 1; restart <= 10; restart += 1) {
      rerender({ ready: false, recover: String(restart) });
      rerender({ ready: true, recover: String(restart) });
      await act(async () => {
        await Promise.resolve();
      });
      rerender({ ready: true, recover: `${restart}:font` });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await Promise.resolve();
    });
    // The first build and one recovery, and no more.
    expect(build).toHaveBeenCalledTimes(2);
    expect(result.current.failures?.has('large')).toBe(false);
    expect(interferenceRows(document, result.current).notFinal).toBe('unbuilt');
  });
});

/** 99 parts in 100 rows, each part pinned to its own other row. */
function ninetyNinePinned(): ProjectDocument {
  let document = plate();
  for (let i = 0; i < 98; i += 1) {
    document = addConfigurationRow(document, {
      rowId: `row_${i}`,
      name: `Row ${i}`
    });
    document = addPrimitiveFeature(document, {
      name: `Lug ${i}`,
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
  }
  const rows = document.configurations!.rows.filter(
    (row) => row.id !== document.configurations!.activeRowId
  );
  const bodies = document.bodyOrder;
  document = addAssemblyComponents(document, {
    components: rows.map((_row, i) => ({
      componentId: `c_${i}`,
      name: `Part ${i}`,
      bodyId: bodies[i]!,
      grounded: true
    }))
  });
  rows.forEach((row, i) => {
    document = updateAssemblyComponent(document, {
      componentId: `c_${i}`,
      configurationId: row.id
    });
  });
  return document;
}

describe('the rows the workspace builds', () => {
  it('builds no pinned row outside View and Assemble, however often a dimension changes (P2)', async () => {
    let builds = 0;
    const build: BuildAppliedRow = () => {
      builds += 1;
      return Promise.resolve(ready);
    };
    const pinned = ninetyNinePinned();
    expect(
      pinned.assembly!.components.filter((c) => c.configurationId)
    ).toHaveLength(99);
    const rowsIn = (document: ProjectDocument) =>
      displayedConfigurationRowIds(document, {
        viewRowId: null,
        assemble: false
      });
    expect(rowsIn(pinned).filter(Boolean)).toEqual([]);
    const { rerender } = renderHook(
      ({ document }) =>
        useConfigurationRowGeometry(
          document,
          rowsIn(document),
          rowBuild(build)
        ),
      { initialProps: { document: pinned } }
    );
    let document = pinned;
    for (const width of ['21', '22', '23', '24', '25']) {
      document = setParameter(document, { name: 'width', expression: width });
      rerender({ document });
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(builds).toBe(0);
    // Assemble draws each part's row, so it asks for all 99.
    expect(
      new Set(
        displayedConfigurationRowIds(pinned, {
          viewRowId: null,
          assemble: true
        }).filter(Boolean)
      ).size
    ).toBe(99);
  });

  it('builds a row whose id holds a newline as that row (P2)', async () => {
    let document = plate();
    const rowId = 'wide\nvariant';
    document = addConfigurationRow(document, { rowId, name: 'Wide' });
    const built: string[] = [];
    const build: BuildAppliedRow = (row) => {
      built.push(row.configurations!.activeRowId);
      return Promise.resolve(ready);
    };
    const { result } = renderHook(() =>
      useConfigurationRowGeometry(document, [rowId], rowBuild(build))
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, rowId)).not.toBeNull()
    );
    expect(built).toEqual([rowId]);
  });

  it('never says an error of an earlier document state (P3)', async () => {
    const build: BuildAppliedRow = () => Promise.resolve(ready);
    const failing = largeWidth(plate(), 'nosuch * 2');
    const { result, rerender } = renderHook(
      ({ document }) =>
        useConfigurationRowGeometry(document, ['large'], rowBuild(build)),
      { initialProps: { document: failing } }
    );
    await waitFor(() =>
      expect(result.current.errors.get('large')).toMatch(/nosuch/)
    );
    // The row is fixed: the old error is not said for the new state.
    rerender({ document: largeWidth(failing, '50') });
    expect(result.current.errors.get('large')).toBeUndefined();
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(result.current.errors.size).toBe(0);
  });
});

describe('a configuration row’s standard parts (#2807)', () => {
  /**
   * A screw matched into a hole, built by the model's active row A as two
   * screws at 20; a part pinned to row B, whose own build matches it into
   * three bores at 12 (a thinner plate, more points).
   */
  function rig() {
    let document = standardPartBody(
      createProjectDocument('Rig', toUserId('user_rows')),
      {
        name: 'Screws',
        partKind: 'screw',
        system: 'iso',
        size: 'M6',
        origin: { x: 0, y: 0, z: 0 },
        axis: { x: 0, y: 0, z: -1 },
        hole: { featureId: 'feat_hole' as FeatureId }
      }
    ).document;
    const screws = document.bodyOrder[0]!;
    const featureId = listFeaturesInOrder(document).at(-1)!.featureId;
    document = createConfigurations(document, { rowId: 'a', name: 'A' });
    document = addConfigurationRow(document, { rowId: 'b', name: 'B' });
    document = updateAssemblyComponent(
      addAssemblyComponents(document, {
        components: [
          { componentId: 's', name: 'Screws', bodyId: screws, grounded: true }
        ]
      }),
      { componentId: 's', configurationId: 'b' }
    );
    const body = {
      [screws]: { bodyId: screws, name: 'Screws', consumed: false }
    } as unknown as ProjectDocument['derived']['bodyRepresentations'];
    document = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: body,
        standardParts: { [featureId]: { lengthsMm: [20, 20] } }
      }
    };
    return { document, screws, featureId, body };
  }

  async function rowBom(
    document: ProjectDocument,
    screws: BodyId,
    built: GeometryReadyState
  ) {
    const row = (
      await buildConfigurationRowState(
        document,
        'b',
        rowBuild(async () => built),
        new AbortController().signal
      )
    ).document;
    const bom = deriveAssemblyBom(
      document,
      undefined,
      new Map([
        ['s', { rowId: 'b', rowName: 'B', bodyId: screws, document: row }]
      ])
    );
    return {
      row,
      rows: bom.rows.map((entry) => [entry.name, entry.quantity, entry.status])
    };
  }

  it('lists a pinned part at its own row’s matched length and bore count', async () => {
    const { document, screws, featureId, body } = rig();
    // Following the model: two at the active row's 20.
    expect(
      deriveAssemblyBom({
        ...document,
        assembly: {
          ...document.assembly!,
          components: document.assembly!.components.map(
            ({ configurationId: _row, ...component }) => component
          )
        }
      }).rows.map((entry) => [entry.name, entry.quantity, entry.status])
    ).toEqual([['ISO 4762 M6×1 × 20 socket head cap screw', 2, 'ready']]);
    const own = { [featureId]: { lengthsMm: [12, 12, 12] } };
    const { row, rows } = await rowBom(document, screws, {
      ...ready,
      bodyRepresentations: body,
      standardParts: own
    });
    expect(row.derived.standardParts).toEqual(own);
    expect(rows).toEqual([
      ['ISO 4762 M6×1 × 12 socket head cap screw', 3, 'ready']
    ]);
  });

  it('never lends the active row’s lengths to a row that placed none', async () => {
    const { document, screws, body } = rig();
    const { row, rows } = await rowBom(document, screws, {
      ...ready,
      bodyRepresentations: body
    });
    expect(row.derived.standardParts).toBeUndefined();
    // Uncounted, so Missing: never two at the active row's 20.
    expect(rows).toEqual([['Screws (B)', 1, 'missing']]);
  });
});

describe('a planar face picked on another configuration row', () => {
  const bodyId = 'body_plate' as BodyId;
  const body = (topologyId: string) =>
    ({
      bodyId,
      name: 'Plate',
      topology: {
        faces: [
          {
            topologyId,
            hash: 7,
            triangleCount: 2,
            geometry: {
              surfaceType: 'plane',
              center: { x: 0, y: 0, z: 4 },
              normal: { x: 0, y: 0, z: 1 }
            }
          }
        ],
        edges: []
      }
    }) as unknown as ProjectDocument['derived']['bodyRepresentations'][BodyId];
  const selection = {
    kind: 'face' as const,
    bodyId,
    topologyId: 'face_row_only',
    hash: 99
  };

  it('resolves against the shown row’s bodies, not the active row’s', () => {
    // The active row builds the plate without that face.
    const active = { [bodyId]: body('face_other') };
    const shown = {
      derived: { bodyRepresentations: { [bodyId]: body('face_row_only') } }
    } as unknown as ProjectDocument;
    expect(planarFaceTarget(active, selection)).toBe(null);
    expect(
      planarFaceTarget(selectionBodies(active, false, shown), selection)
    ).toMatchObject({ bodyId, topologyId: 'face_row_only' });
    // A preview replaces the model wholesale, and no row is shown.
    expect(selectionBodies(active, true, shown)).toBe(active);
    expect(selectionBodies(active, false, null)).toBe(active);
  });
});
