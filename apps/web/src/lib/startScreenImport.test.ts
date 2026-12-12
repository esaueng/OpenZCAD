import { describe, expect, it, vi } from 'vitest';
import {
  discardEmptyStartScreenImport,
  planStartScreenImport,
  projectNameForFile,
  type StartScreenImportCleanupHost,
  type StartScreenImportHost
} from './startScreenImport';

const file = (name: string) => new File(['x'], name);

describe('planStartScreenImport', () => {
  it('restores a lone backup', () => {
    const backup = file('Lid.openzcad');
    expect(planStartScreenImport([backup])).toEqual({
      kind: 'backup',
      file: backup
    });
  });

  it('makes a project named for a CAD file', () => {
    const step = file('bracket_v2.STEP');
    expect(planStartScreenImport([step])).toEqual({
      kind: 'cad',
      name: 'bracket_v2',
      files: [step]
    });
  });

  it('makes a project for an IGES file (I06)', () => {
    const iges = file('cavity.IGS');
    expect(planStartScreenImport([iges])).toEqual({
      kind: 'cad',
      name: 'cavity',
      files: [iges]
    });
  });

  it('names a Shapr3D pair for the .shapr file', () => {
    const plan = planStartScreenImport([
      file('export.step'),
      file('Gearbox.shapr')
    ]);
    expect(plan).toMatchObject({ kind: 'cad', name: 'Gearbox' });
  });

  it('refuses a backup dropped with other files', () => {
    expect(planStartScreenImport([file('a.openzcad'), file('b.step')])).toEqual(
      {
        kind: 'refuse',
        message: '2 files dropped. Drop one .openzcad backup on its own.'
      }
    );
  });

  it('refuses a format it cannot import before making a project', () => {
    const plan = planStartScreenImport([file('model.FCStd')]);
    expect(plan.kind).toBe('refuse');
    expect(plan.kind === 'refuse' && plan.message).toContain(
      'can’t import .FCStd files'
    );
  });
});

describe('projectNameForFile', () => {
  it('drops the extension and falls back when nothing is left', () => {
    expect(projectNameForFile('Pump housing.stp')).toBe('Pump housing');
    expect(projectNameForFile('.stl')).toBe('Imported part');
    expect(projectNameForFile(`${'x'.repeat(250)}.stl`)).toHaveLength(200);
  });
});

describe('importStartScreenFiles', () => {
  type Host = StartScreenImportHost;

  function harness(
    options: {
      hosted?: boolean;
      session?: { userId: string } | null;
      sessionNow?: { userId: string } | null;
      storage?: 'account' | 'device' | null;
      created?: boolean;
    } = {}
  ) {
    const statuses: string[] = [];
    const warnings: string[] = [];
    const created: Array<{ name: string; onDevice: boolean }> = [];
    const pending: Host['pending'] = { current: null };
    const host: Host = {
      stillHosted: () => options.hosted ?? true,
      session: (options.session ?? null) as Host['session'],
      sessionNow: () =>
        (options.sessionNow === undefined
          ? (options.session ?? null)
          : options.sessionNow) as Host['session'],
      setStatus: (text) => statuses.push(text),
      warn: (message) => warnings.push(message),
      importBackup: vi.fn(async () => {}),
      chooseImportStorage: vi.fn(async () =>
        options.storage === undefined ? 'account' : options.storage
      ),
      pending,
      createProject: vi.fn(
        async (
          name: string,
          onDevice: boolean,
          onCreated: (projectId: string) => void
        ) => {
        created.push({ name, onDevice });
        onCreated('project_made');
        return options.created ?? true;
        }
      )
    };
    return { host, statuses, warnings, created, pending };
  }

  // First use of the gesture: the module loads the way the workspace loads it.
  const load = () => import('./startScreenImport');

  it('refuses a file it cannot import, on the status line and a toast', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness();
    await importStartScreenFiles(run.host, [file('notes.txt')]);
    expect(run.statuses).toHaveLength(1);
    expect(run.warnings).toEqual(run.statuses);
    expect(run.host.createProject).not.toHaveBeenCalled();
  });

  it('restores a backup', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness();
    const backup = file('Lid.openzcad');
    await importStartScreenFiles(run.host, [backup]);
    expect(run.host.importBackup).toHaveBeenCalledWith(backup);
    expect(run.host.createProject).not.toHaveBeenCalled();
  });

  it('signed out, makes a project for the files without asking', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness();
    const step = file('bracket.step');
    await importStartScreenFiles(run.host, [step]);
    expect(run.host.chooseImportStorage).not.toHaveBeenCalled();
    expect(run.created).toEqual([{ name: 'bracket', onDevice: false }]);
    expect(run.pending.current).toEqual({
      files: [step],
      projectId: 'project_made'
    });
  });

  it('signed in, asks where the project goes', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({ session: { userId: 'u1' }, storage: 'device' });
    await importStartScreenFiles(run.host, [file('bracket.step')]);
    expect(run.host.chooseImportStorage).toHaveBeenCalledWith('bracket');
    expect(run.created).toEqual([{ name: 'bracket', onDevice: true }]);
  });

  it('does nothing when the question is canceled', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({ session: { userId: 'u1' }, storage: null });
    await importStartScreenFiles(run.host, [file('bracket.step')]);
    expect(run.created).toEqual([]);
    expect(run.statuses).toEqual([]);
  });

  it('refuses when the account changed while it asked', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({
      session: { userId: 'u1' },
      sessionNow: { userId: 'u2' }
    });
    await importStartScreenFiles(run.host, [file('bracket.step')]);
    expect(run.statuses).toEqual([
      'The account changed before the import began. Import again.'
    ]);
    expect(run.created).toEqual([]);
  });

  it('lets the files go when no project was made', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({ created: false });
    await importStartScreenFiles(run.host, [file('bracket.step')]);
    expect(run.pending.current).toBeNull();
  });

  it('does nothing once the Library it was dropped on is gone', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({ hosted: false });
    await importStartScreenFiles(run.host, [file('notes.txt')]);
    expect(run.statuses).toEqual([]);
    expect(run.host.importBackup).not.toHaveBeenCalled();
    expect(run.host.createProject).not.toHaveBeenCalled();
  });
});

// #2246: a Library import that added nothing (a DXF whose only entity the
// sketch importer refuses) left a saved "No geometry" project named after
// the file, and the Library count went up by one.
describe('discardEmptyStartScreenImport', () => {
  const made = { projectId: 'project_made', version: 1 };
  const refusal =
    'spline.dxf has no importable sketch geometry: SPLINE (degree 4).';

  function harness(
    options: {
      open?: { projectId: string; version: number } | null;
      running?: boolean;
      status?: { text: string; at: number };
      homeLeaves?: boolean;
      destroyFails?: boolean;
      saved?: number | undefined;
    } = {}
  ) {
    // The Library's projects: the one made for the file and one before it.
    const library = new Set(['project_before', made.projectId]);
    let open: { projectId: string; version: number } | null =
      options.open === undefined ? made : options.open;
    const statuses: string[] = [];
    const warnings: string[] = [];
    const host: StartScreenImportCleanupHost = {
      current: () => open,
      importRunning: () => options.running ?? false,
      savedVersion: async () =>
        'saved' in options ? options.saved : made.version,
      lastStatus: () => options.status ?? { text: refusal, at: 2 },
      goHome: vi.fn(async () => {
        if (options.homeLeaves ?? true) open = null;
      }),
      destroy: vi.fn(async () => {
        if (options.destroyFails) throw new Error('offline');
        library.delete(made.projectId);
      }),
      setStatus: (text) => statuses.push(text),
      warn: (message) => warnings.push(message)
    };
    return { host, library, statuses, warnings };
  }

  it('removes the project a refused DXF made and keeps the refusal on the Library', async () => {
    const run = harness();
    const discarded = await discardEmptyStartScreenImport(
      run.host,
      made,
      [file('spline.dxf')],
      1
    );
    expect(discarded).toBe(true);
    expect(run.host.goHome).toHaveBeenCalledOnce();
    // The Library count is what it was before the import.
    expect([...run.library]).toEqual(['project_before']);
    expect(run.statuses).toEqual([refusal]);
    expect(run.warnings).toEqual([refusal]);
  });

  it('keeps a project the import added to', async () => {
    const run = harness({ open: { ...made, version: 2 } });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.dxf')], 1)
    ).toBe(false);
    expect(run.host.goHome).not.toHaveBeenCalled();
    expect(run.library.size).toBe(2);
  });

  it('keeps the project when another one is open', async () => {
    const run = harness({ open: { projectId: 'project_before', version: 1 } });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.step')], 1)
    ).toBe(false);
    expect(run.host.destroy).not.toHaveBeenCalled();
  });

  it('waits out an import still running', async () => {
    const run = harness({ running: true });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.stl')], 1)
    ).toBe(false);
    expect(run.host.destroy).not.toHaveBeenCalled();
  });

  it('leaves a Shapr3D pair at its preview', async () => {
    const run = harness();
    expect(
      await discardEmptyStartScreenImport(
        run.host,
        made,
        [file('Gearbox.shapr'), file('export.step')],
        1
      )
    ).toBe(false);
    expect(run.host.goHome).not.toHaveBeenCalled();
  });

  it('removes the project a lone .shapr made, refused for its missing STEP', async () => {
    const run = harness({
      status: {
        text: 'Shapr3D migration requires exactly one .shapr project and one companion .step or .stp file.',
        at: 2
      }
    });
    expect(
      await discardEmptyStartScreenImport(
        run.host,
        made,
        [file('Gearbox.shapr')],
        1
      )
    ).toBe(true);
    expect([...run.library]).toEqual(['project_before']);
  });

  it('keeps a project edited and saved while Home closed it', async () => {
    const run = harness({ saved: 2 });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.dxf')], 1)
    ).toBe(false);
    expect(run.host.destroy).not.toHaveBeenCalled();
    expect(run.statuses).toEqual([]);
  });

  it('keeps the project when Home could not close it', async () => {
    const run = harness({ homeLeaves: false });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.dxf')], 1)
    ).toBe(false);
    expect(run.host.destroy).not.toHaveBeenCalled();
    expect(run.statuses).toEqual([]);
  });

  it('says the file was not imported when the import said nothing', async () => {
    const run = harness({ status: { text: 'Created a.', at: 1 } });
    await discardEmptyStartScreenImport(run.host, made, [file('a.dxf')], 1);
    expect(run.statuses).toEqual(['a.dxf was not imported.']);
  });

  it('says so when the project could not be removed', async () => {
    const run = harness({ destroyFails: true });
    expect(
      await discardEmptyStartScreenImport(run.host, made, [file('a.dxf')], 1)
    ).toBe(true);
    const said = `${refusal} Its empty project could not be removed.`;
    expect(run.statuses).toEqual([said]);
    expect(run.warnings).toEqual([said]);
  });
});
