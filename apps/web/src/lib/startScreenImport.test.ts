import { describe, expect, it, vi } from 'vitest';
import {
  planStartScreenImport,
  projectNameForFile,
  type StartScreenImportHost
} from './startScreenImport';

const file = (name: string) => new File(['x'], name);

describe('planStartScreenImport', () => {
  it('refuses an empty file before a project is made for it', () => {
    expect(planStartScreenImport([new File([], 'part.stl')])).toEqual({
      kind: 'refuse',
      message: 'part.stl is empty.'
    });
  });

  it('says it takes backups when it refuses a file type', () => {
    expect(planStartScreenImport([file('notes.txt')])).toMatchObject({
      message: expect.stringContaining('or an .openzcad backup') as string
    });
  });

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
