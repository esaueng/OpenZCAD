import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  convertDocumentUnits,
  createCheckpoint,
  createProjectDocument,
  estimateUnitsConvertUndo,
  unitsConvertFactor
} from '@openzcad/document-core';
import { CommandManager } from '@openzcad/command-system';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { PreparedConversion } from '../components/ConvertUnitsDialog';
import type { Measurement } from './measurements';
import { saveLocalProject } from './localProjectStore';
import { withLockManager } from '../test/fakeLockManager';
import { workspaceStorageClaim } from '../test/workspaceStorageClaim';
import {
  convertStoredUnitsCopy,
  convertStoredUnitsInPlace,
  KEPT_MEASUREMENTS_WAIT_MS,
  prepareStoredUnitsConversion,
  type UnitsConversionCopyHost,
  type UnitsConversionHost
} from './unitsConversionRun';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

const USER = toUserId('user_units_run');

function boxDocument(name = 'Bracket'): ProjectDocument {
  return createCheckpoint(
    addPrimitiveFeature(createProjectDocument(name, USER, 'mm'), {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 10, depth: 20 }
    }),
    'First save'
  );
}

/** What the worker would return for `document` → inches. */
function preparedFor(document: ProjectDocument): PreparedConversion {
  const converted = convertDocumentUnits(document, 'inch');
  if (!converted.ok) throw new Error('refused');
  const payload = {
    from: 'mm' as const,
    to: 'inch' as const,
    factor: unitsConvertFactor('mm', 'inch'),
    references: {}
  };
  return {
    ok: true,
    payload,
    sourceVersion: document.version,
    report: converted.report,
    references: {
      factor: 1 / 25.4,
      sites: { topology: 0, hash: 0, profileId: 0, edgeEnd: 0 },
      geometry: {
        bodies: 1,
        volumes: 1,
        areas: 1,
        datums: 0,
        faces: 0,
        sampledFaces: 0
      },
      timings: { source: 0, translate: 0, verify: 0 }
    },
    undo: estimateUnitsConvertUndo(document, payload, USER)
  };
}

function host(
  manager: CommandManager | null,
  overrides: Partial<UnitsConversionHost> = {}
) {
  return {
    manager: () => manager,
    sources: new WeakMap<PreparedConversion, ProjectDocument>(),
    editRefusal: () => null,
    ownership: () => null,
    openElsewhereNotice: 'Open in another tab.',
    deviceOnlyHistory: () => false,
    collaboration: () => null,
    keptMeasurements: () => [],
    onMeasurementsLoaded: () => () => undefined,
    keepCheckedMeasurements:
      vi.fn<UnitsConversionHost['keepCheckedMeasurements']>(),
    showConverted: vi.fn(),
    setStatus: vi.fn<(message: string) => void>(),
    ...overrides
  } satisfies UnitsConversionHost;
}

describe('Convert units after its run module loads', () => {
  it('refuses a check for another project, and a check with nothing open', async () => {
    const source = boxDocument();
    const run = host(new CommandManager(source, USER));
    const preparation = await prepareStoredUnitsConversion(
      run,
      'inch',
      undefined,
      'some-other-project'
    );
    expect(preparation.ok).toBe(false);
    expect(!preparation.ok && preparation.refusals[0]?.code).toBe('stale');
    await expect(
      prepareStoredUnitsConversion(host(null), 'inch')
    ).rejects.toThrow('No project is open to convert.');
  });

  it('refuses a result it did not check, and a workspace that cannot edit, before writing', async () => {
    const source = boxDocument();
    const manager = new CommandManager(source, USER);
    const prepared = preparedFor(source);

    const unknown = host(manager);
    const stale = await convertStoredUnitsInPlace(unknown, prepared);
    expect(!stale.ok && stale.refusals[0]?.code).toBe('stale');

    const locked = host(manager, {
      editRefusal: () => 'Cannot convert stored units: read only.'
    });
    locked.sources.set(prepared, source);
    const refused = await convertStoredUnitsInPlace(locked, prepared);
    expect(!refused.ok && refused.refusals[0]?.message).toBe(
      'Cannot convert stored units: read only.'
    );

    for (const run of [unknown, locked]) {
      expect(run.showConverted).not.toHaveBeenCalled();
      expect(run.setStatus).not.toHaveBeenCalled();
    }
    expect(manager.document.units).toBe('mm');
  });

  it('converts in place once the claim is confirmed, then puts it on screen', async () => {
    withLockManager();
    const source = boxDocument();
    await saveLocalProject(source);
    const manager = new CommandManager(source, USER);
    const tab = await workspaceStorageClaim(source.projectId);
    const prepared = preparedFor(source);
    const showConverted = vi.fn<UnitsConversionHost['showConverted']>();
    const run = host(manager, { ownership: tab.read, showConverted });
    run.sources.set(prepared, source);

    const outcome = await convertStoredUnitsInPlace(run, prepared);

    const message =
      'Converted stored units to inches. “Before unit conversion (mm → in)” was saved first: restore it from Revisions to go back.';
    expect(outcome).toEqual({ ok: true, message });
    expect(manager.document.units).toBe('inch');
    expect(showConverted).toHaveBeenCalledOnce();
    expect(showConverted.mock.calls[0]![0].document).toBe(manager.document);
    expect(run.setStatus).toHaveBeenCalledWith(message);
    tab.giveUp();
  });
});

describe('kept measurements across an in-place conversion (#2361)', () => {
  const row = (
    id: string,
    sourceUnit: 'mm' | 'inch',
    status: 'current' | 'unresolved'
  ) =>
    ({
      id,
      label: id,
      status,
      sourceUnit,
      targets: [],
      visible: true
    }) as unknown as Measurement;

  it('keeps the rows the check re-attached and names the ones it could not', async () => {
    withLockManager();
    const source = boxDocument();
    await saveLocalProject(source);
    const manager = new CommandManager(source, USER);
    const tab = await workspaceStorageClaim(source.projectId);
    const attachedBefore = row('Cap to top', 'mm', 'current');
    const lostBefore = row('Farthest', 'mm', 'current');
    const prepared: PreparedConversion = {
      ...preparedFor(source),
      measurements: {
        projectId: source.projectId,
        from: 'mm',
        to: 'inch',
        rows: [
          {
            before: attachedBefore,
            after: row('Cap to top', 'inch', 'current')
          },
          { before: lostBefore, after: row('Farthest', 'inch', 'unresolved') }
        ],
        lost: [{ id: 'Farthest', label: 'Farthest' }]
      }
    };
    const keepCheckedMeasurements =
      vi.fn<UnitsConversionHost['keepCheckedMeasurements']>();
    const run = host(manager, { ownership: tab.read, keepCheckedMeasurements });
    run.sources.set(prepared, source);

    const outcome = await convertStoredUnitsInPlace(run, prepared);

    expect(outcome.ok && outcome.message).toContain(
      'The kept measurement “Farthest” could not be re-attached and shows Unresolved; measure it again.'
    );
    expect(keepCheckedMeasurements).toHaveBeenCalledOnce();
    const [projectId, apply] = keepCheckedMeasurements.mock.calls[0]!;
    expect(projectId).toBe(source.projectId);
    // Applied on the workbench's refreshes (measurement-conversion-check
    // covers what it installs); a unit neither side of the conversion is
    // left alone.
    const list = [attachedBefore, lostBefore];
    expect(apply(list, 'cm', manager.document.version, [])).toBe(list);
    tab.giveUp();
  });

  it('refuses a kept list that gained a row after the check (#2999)', async () => {
    withLockManager();
    const source = boxDocument();
    await saveLocalProject(source);
    const manager = new CommandManager(source, USER);
    const tab = await workspaceStorageClaim(source.projectId);
    const checked = row('Cap to top', 'mm', 'current');
    const prepared: PreparedConversion = {
      ...preparedFor(source),
      measurements: {
        projectId: source.projectId,
        from: 'mm',
        to: 'inch',
        rows: [
          { before: checked, after: row('Cap to top', 'inch', 'current') }
        ],
        lost: []
      },
      measurementsRead: [checked]
    };
    // A newer cloud record of the list arrived after the check read it.
    let kept: readonly Measurement[] = [
      checked,
      row('Farthest', 'mm', 'current')
    ];
    const keepCheckedMeasurements =
      vi.fn<UnitsConversionHost['keepCheckedMeasurements']>();
    const run = host(manager, {
      ownership: tab.read,
      keptMeasurements: () => kept,
      keepCheckedMeasurements
    });
    run.sources.set(prepared, source);

    const refused = await convertStoredUnitsInPlace(run, prepared);
    expect(refused).toEqual({
      ok: false,
      refusals: [
        expect.objectContaining({
          code: 'stale',
          message:
            'The kept measurements changed after the conversion was checked. Check it again.'
        })
      ]
    });
    expect(manager.document.units).toBe('mm');
    expect(keepCheckedMeasurements).not.toHaveBeenCalled();

    // Only re-measured since (a status, a reading): still the rows checked.
    kept = [{ ...checked, status: 'stale' }];
    const outcome = await convertStoredUnitsInPlace(run, prepared);
    expect(outcome.ok).toBe(true);
    expect(manager.document.units).toBe('inch');
    expect(keepCheckedMeasurements).toHaveBeenCalledOnce();
    tab.giveUp();
  });

  it('hands the open project’s kept rows to the check', async () => {
    const source = boxDocument();
    const rows = [row('Cap to top', 'mm', 'current')];
    const keptMeasurements = vi.fn<UnitsConversionHost['keptMeasurements']>(
      () => rows
    );
    const prepareUnitsConversionInWorker = vi.fn(async () =>
      preparedFor(source)
    );
    vi.doMock('./unitsConversionWorkerClient', () => ({
      prepareUnitsConversionInWorker
    }));
    try {
      const run = host(new CommandManager(source, USER), { keptMeasurements });
      await prepareStoredUnitsConversion(run, 'inch');
      expect(keptMeasurements).toHaveBeenCalledWith(source.projectId);
      expect(prepareUnitsConversionInWorker).toHaveBeenCalledWith(
        source,
        'inch',
        expect.objectContaining({ measurements: rows })
      );
    } finally {
      vi.doUnmock('./unitsConversionWorkerClient');
    }
  });

  it('waits for a list still loading, then checks it (a copy just opened)', async () => {
    const source = boxDocument();
    const rows = [row('Cap to top', 'mm', 'current')];
    let loaded: readonly Measurement[] | undefined;
    const listeners = new Set<() => void>();
    const prepareUnitsConversionInWorker = vi.fn(async () => ({
      ...preparedFor(source),
      measurements: {
        projectId: source.projectId,
        from: 'mm' as const,
        to: 'inch' as const,
        rows: [],
        lost: []
      }
    }));
    vi.doMock('./unitsConversionWorkerClient', () => ({
      prepareUnitsConversionInWorker
    }));
    try {
      const run = host(new CommandManager(source, USER), {
        keptMeasurements: () => loaded,
        onMeasurementsLoaded: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }
      });
      const checking = prepareStoredUnitsConversion(run, 'inch');
      await Promise.resolve();
      expect(prepareUnitsConversionInWorker).not.toHaveBeenCalled();
      loaded = rows;
      for (const listener of [...listeners]) listener();
      const preparation = await checking;
      expect(prepareUnitsConversionInWorker).toHaveBeenCalledWith(
        source,
        'inch',
        expect.objectContaining({ measurements: rows })
      );
      expect(preparation.ok && preparation.measurementsUnchecked).toBe(
        undefined
      );
      // Bound to the rows it read, for the commit to compare (#2999).
      expect(preparation.ok && preparation.measurementsRead).toBe(rows);
      expect(listeners.size).toBe(0);
    } finally {
      vi.doUnmock('./unitsConversionWorkerClient');
    }
  });

  it('says the kept rows were not checked when the worker could not check them', async () => {
    const source = boxDocument();
    const rows = [row('Cap to top', 'mm', 'current')];
    // A passing preparation without a check: the worker's check failed.
    const prepareUnitsConversionInWorker = vi.fn(async () =>
      preparedFor(source)
    );
    vi.doMock('./unitsConversionWorkerClient', () => ({
      prepareUnitsConversionInWorker
    }));
    try {
      const run = host(new CommandManager(source, USER), {
        keptMeasurements: () => rows
      });
      const preparation = await prepareStoredUnitsConversion(run, 'inch');
      expect(preparation.ok && preparation.measurementsUnchecked).toBe(true);
      expect(preparation.ok && preparation.measurementsRead).toBe(undefined);
      // No rows at all is nothing to check, not an unchecked list; a row
      // that arrives before the commit is not one the check read.
      const empty = host(new CommandManager(source, USER));
      const none = await prepareStoredUnitsConversion(empty, 'inch');
      expect(none.ok && none.measurementsUnchecked).toBe(undefined);
      expect(none.ok && none.measurementsRead).toEqual([]);
    } finally {
      vi.doUnmock('./unitsConversionWorkerClient');
    }
  });

  it('says in the outcome when the kept rows were not checked', async () => {
    withLockManager();
    const source = boxDocument();
    await saveLocalProject(source);
    const manager = new CommandManager(source, USER);
    const tab = await workspaceStorageClaim(source.projectId);
    const prepared: PreparedConversion = {
      ...preparedFor(source),
      measurementsUnchecked: true
    };
    const run = host(manager, { ownership: tab.read });
    run.sources.set(prepared, source);
    const outcome = await convertStoredUnitsInPlace(run, prepared);
    expect(outcome.ok && outcome.message).toMatch(
      / Kept measurements could not be read, so they were not checked; any on a Boolean result may show Unresolved\.$/
    );
    tab.giveUp();
  });

  it('says the kept rows were not checked when their list never loads', async () => {
    vi.useFakeTimers();
    const source = boxDocument();
    const prepareUnitsConversionInWorker = vi.fn(async () =>
      preparedFor(source)
    );
    vi.doMock('./unitsConversionWorkerClient', () => ({
      prepareUnitsConversionInWorker
    }));
    try {
      const run = host(new CommandManager(source, USER), {
        keptMeasurements: () => undefined
      });
      const checking = prepareStoredUnitsConversion(run, 'inch');
      await vi.advanceTimersByTimeAsync(KEPT_MEASUREMENTS_WAIT_MS);
      const preparation = await checking;
      expect(preparation.ok && preparation.measurementsUnchecked).toBe(true);
      const calls = prepareUnitsConversionInWorker.mock.calls as unknown as [
        unknown,
        unknown,
        Record<string, unknown>
      ][];
      expect(calls[0]![2]).not.toHaveProperty('measurements');
    } finally {
      vi.useRealTimers();
      vi.doUnmock('./unitsConversionWorkerClient');
    }
  });
});

describe('Convert a copy after its run module loads', () => {
  function copyHost(overrides: Partial<UnitsConversionCopyHost> = {}) {
    const original = boxDocument();
    const copy = boxDocument('Bracket (copy)');
    let open: ProjectDocument | undefined = original;
    const run = {
      openDocument: () => open,
      listed: () => undefined,
      duplicate: vi.fn(
        async (
          _project: Parameters<UnitsConversionCopyHost['duplicate']>[0],
          _reason: string,
          onWarning: (warning: string) => void
        ) => {
          onWarning('Its kept measurements could not be copied.');
          return copy.projectId;
        }
      ),
      openProject: vi.fn(async () => {
        open = copy;
      }),
      prepare: vi.fn(async () => preparedFor(copy)),
      convert: vi.fn(async (): Promise<{ ok: true; message: string }> => ({
        ok: true,
        message: 'converted'
      })),
      setStatus: vi.fn<(message: string) => void>(),
      ...overrides
    } satisfies UnitsConversionCopyHost;
    return { run, original, copy };
  }

  it('copies, opens the copy, then checks and converts the copy only', async () => {
    const { run, original, copy } = copyHost();
    const steps: string[] = [];
    const outcome = await convertStoredUnitsCopy(run, 'inch', (step) =>
      steps.push(step)
    );

    expect(steps).toEqual(['copying', 'checking', 'converting']);
    expect(run.duplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: original.projectId,
        name: 'Bracket'
      }),
      'Copied to convert to inches',
      expect.any(Function)
    );
    expect(run.openProject).toHaveBeenCalledWith(copy.projectId);
    expect(run.prepare).toHaveBeenCalledWith('inch', copy.projectId);
    expect(outcome.ok).toBe(true);
    const message = outcome.ok ? outcome.message : '';
    expect(message).toMatch(
      /^Made “Bracket \(copy\)” and converted it to inches\. Bracket is unchanged\. “Before unit conversion \(mm → in\)” was saved in the copy first\./
    );
    expect(message).toMatch(/ Its kept measurements could not be copied\.$/);
    expect(run.setStatus).toHaveBeenCalledWith(message);
  });

  it('says when the copy’s kept measurements could not be checked (#2361)', async () => {
    const { run, copy } = copyHost({
      prepare: vi.fn(async () => ({
        ...preparedFor(boxDocument('Bracket (copy)')),
        measurementsUnchecked: true as const
      }))
    });
    void copy;
    const outcome = await convertStoredUnitsCopy(run, 'inch', () => undefined);
    expect(outcome.ok && outcome.message).toMatch(
      / Kept measurements could not be read, so they were not checked; any on a Boolean result may show Unresolved\.$/
    );
  });

  it('says how far it got when the copy is not made, or does not open', async () => {
    const none = copyHost({ openDocument: () => undefined }).run;
    expect(await convertStoredUnitsCopy(none, 'inch', vi.fn())).toEqual({
      ok: false,
      refusals: [
        expect.objectContaining({ message: 'No project is open to convert.' })
      ]
    });

    const uncopied = copyHost({ duplicate: vi.fn(async () => null) }).run;
    const notCopied = await convertStoredUnitsCopy(uncopied, 'inch', vi.fn());
    expect(!notCopied.ok && notCopied.refusals[0]?.message).toBe(
      'Bracket could not be copied, so nothing was converted.'
    );

    const unopened = copyHost({ openProject: vi.fn(async () => undefined) });
    const notOpened = await convertStoredUnitsCopy(
      unopened.run,
      'inch',
      vi.fn()
    );
    expect(!notOpened.ok && notOpened.refusals[0]?.message).toBe(
      'The copy was made but did not open. Open it from the project list and convert it there. Its kept measurements could not be copied.'
    );
    for (const run of [none, uncopied, unopened.run]) {
      expect(run.prepare).not.toHaveBeenCalled();
      expect(run.convert).not.toHaveBeenCalled();
    }
  });
});
