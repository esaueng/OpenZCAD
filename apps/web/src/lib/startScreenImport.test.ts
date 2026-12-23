import { describe, expect, it, vi } from 'vitest';
import {
  planStartScreenImport,
  projectNameForFile,
  trashEmptyStartScreenImport,
  type PendingStartImport,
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

  it('keeps the id the account was sent but never answered for', async () => {
    const { importStartScreenFiles } = await load();
    const run = harness({ session: { userId: 'u1' } });
    run.host.createProject = async (_name, _onDevice, onCreated) => {
      onCreated('project_made', 'project_sent');
      return true;
    };
    const step = file('bracket.step');
    await importStartScreenFiles(run.host, [step]);
    expect(run.pending.current).toEqual({
      files: [step],
      projectId: 'project_made',
      unansweredId: 'project_sent'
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
describe('trashEmptyStartScreenImport', () => {
  const made = { projectId: 'project_made', version: 1 };
  const refusal =
    'spline.dxf has no importable sketch geometry: SPLINE (degree 4).';

  const pendingOf = (files: File[]): PendingStartImport => ({
    files,
    projectId: made.projectId
  });

  function harness(
    options: {
      open?: { projectId: string; version: number } | null;
      running?: boolean;
      status?: { text: string; at: number };
      homeLeaves?: boolean;
      moveFails?: boolean;
      saved?: number | undefined;
    } = {}
  ) {
    // The Library's projects: the one made for the file and one before it.
    const library = new Set(['project_before', made.projectId]);
    const trash: string[] = [];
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
      moveToTrash: vi.fn(async (projectId: string) => {
        if (options.moveFails) throw new Error('storage blocked');
        library.delete(projectId);
        trash.push(projectId);
      }),
      setStatus: (text) => statuses.push(text),
      warn: (message) => warnings.push(message)
    };
    return { host, library, trash, statuses, warnings };
  }

  it('moves the project a refused DXF made to the trash and says why on the Library', async () => {
    const run = harness();
    const moved = await trashEmptyStartScreenImport(
      run.host,
      made,
      pendingOf([file('spline.dxf')]),
      1
    );
    expect(moved).toBe(true);
    expect(run.host.goHome).toHaveBeenCalledOnce();
    // The Library count is what it was before the import.
    expect([...run.library]).toEqual(['project_before']);
    expect(run.trash).toEqual([made.projectId]);
    const said = `${refusal} Its empty project is in the trash.`;
    expect(run.statuses).toEqual([said]);
    expect(run.warnings).toEqual([said]);
  });

  it('keeps a project the import added to', async () => {
    const run = harness({ open: { ...made, version: 2 } });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.dxf')]),
        1
      )
    ).toBe(false);
    expect(run.host.goHome).not.toHaveBeenCalled();
    expect(run.library.size).toBe(2);
  });

  it('keeps the project when another one is open', async () => {
    const run = harness({ open: { projectId: 'project_before', version: 1 } });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.step')]),
        1
      )
    ).toBe(false);
    expect(run.host.moveToTrash).not.toHaveBeenCalled();
  });

  it('waits out an import still running', async () => {
    const run = harness({ running: true });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.stl')]),
        1
      )
    ).toBe(false);
    expect(run.host.moveToTrash).not.toHaveBeenCalled();
  });

  it('leaves a Shapr3D pair at its preview', async () => {
    const run = harness();
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('Gearbox.shapr'), file('export.step')]),
        1
      )
    ).toBe(false);
    expect(run.host.goHome).not.toHaveBeenCalled();
  });

  it('trashes the project a lone .shapr made, refused for its missing STEP', async () => {
    const run = harness({
      status: {
        text: 'Shapr3D migration requires exactly one .shapr project and one companion .step or .stp file.',
        at: 2
      }
    });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('Gearbox.shapr')]),
        1
      )
    ).toBe(true);
    expect([...run.library]).toEqual(['project_before']);
  });

  it('keeps a project edited and saved while Home closed it', async () => {
    const run = harness({ saved: 2 });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.dxf')]),
        1
      )
    ).toBe(false);
    expect(run.host.moveToTrash).not.toHaveBeenCalled();
    expect(run.statuses).toEqual([]);
  });

  it('keeps the project when Home could not close it', async () => {
    const run = harness({ homeLeaves: false });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.dxf')]),
        1
      )
    ).toBe(false);
    expect(run.host.moveToTrash).not.toHaveBeenCalled();
    expect(run.statuses).toEqual([]);
  });

  it('says the file was not imported when the import said nothing', async () => {
    const run = harness({ status: { text: 'Created a.', at: 1 } });
    await trashEmptyStartScreenImport(
      run.host,
      made,
      pendingOf([file('a.dxf')]),
      1
    );
    expect(run.statuses).toEqual([
      'a.dxf was not imported. Its empty project is in the trash.'
    ]);
  });

  it('counts several files that were not imported', async () => {
    const run = harness({ status: { text: '', at: 1 } });
    await trashEmptyStartScreenImport(
      run.host,
      made,
      pendingOf([file('a.stl'), file('b.stl')]),
      1
    );
    expect(run.statuses).toEqual([
      '2 files were not imported. Its empty project is in the trash.'
    ]);
  });

  it('trashes the project the account never answered for first', async () => {
    const run = harness();
    await trashEmptyStartScreenImport(
      run.host,
      made,
      { ...pendingOf([file('a.dxf')]), unansweredId: 'project_sent' },
      1
    );
    expect(run.trash).toEqual(['project_sent', made.projectId]);
  });

  it('says so when the project could not be moved, which stays listed', async () => {
    const run = harness({ moveFails: true });
    expect(
      await trashEmptyStartScreenImport(
        run.host,
        made,
        pendingOf([file('a.dxf')]),
        1
      )
    ).toBe(true);
    const said = `${refusal} Its empty project could not be moved to the trash.`;
    expect(run.library.size).toBe(2);
    expect(run.statuses).toEqual([said]);
    expect(run.warnings).toEqual([said]);
  });
});
