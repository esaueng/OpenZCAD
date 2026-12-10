import { describe, expect, it, vi } from 'vitest';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import type { ExactExportPlan } from '@openzcad/kernel-adapter/exact';
import { exportScope } from './exportScope';
import {
  EXACT_EXPORT_CHECKING,
  EXACT_EXPORT_SUBSTITUTE_HINT,
  exactExportControls,
  exactExportFailureNote,
  exactExportUnread,
  readExactExportPlanAtClick,
  runExactExportClick,
  sameExportClickToken,
  exportClickMindsSelection,
  type ExportClickToken
} from './exactExportScope';
import type { ExactExportRequest } from '../hooks/useExactExportPlans';

function scopeOf(
  ids: string[],
  selected: string | null = null,
  hidden: string[] = []
) {
  return exportScope(
    ids.map((bodyId) => ({
      bodyId,
      exportable: true,
      hidden: hidden.includes(bodyId),
      withheld: false
    })),
    selected
  );
}

const note =
  'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';

function plan(overrides: Partial<ExactExportPlan>): ExactExportPlan {
  return {
    bodyIds: ['a', 'b'] as BodyId[],
    meshReferences: [],
    note: null,
    refusal: null,
    rowName: null,
    ...overrides
  };
}

describe('STEP and IGES controls read the kernel plan (#2097, #2102)', () => {
  it('adds nothing before a plan is read, and a brief check while it is', () => {
    expect(exactExportControls({ status: 'unknown' }, scopeOf(['a']))).toBe(
      null
    );
    expect(exactExportControls({ status: 'checking' }, scopeOf(['a']))).toEqual(
      {
        unavailableReason: EXACT_EXPORT_CHECKING,
        note: null,
        scopeLabel: null
      }
    );
  });

  it('has an opening read first only a plan nothing asked for, with nothing else stopping it (#2942)', () => {
    expect(exactExportUnread(null, { status: 'unknown' })).toBe(true);
    expect(exactExportUnread(null, { status: 'checking' })).toBe(false);
    expect(exactExportUnread(null, { status: 'ready', plan: plan({}) })).toBe(
      false
    );
    expect(exactExportUnread(null, { status: 'failed', error: 'x' })).toBe(
      false
    );
    expect(
      exactExportUnread('Show a body before exporting.', { status: 'unknown' })
    ).toBe(false);
  });

  it("says the plan's note and counts what it leaves out", () => {
    const ready = plan({ meshReferences: ['Scan'], note });
    expect(
      exactExportControls(
        { status: 'ready', plan: ready },
        scopeOf(['a', 'm', 'b'])
      )
    ).toEqual({
      unavailableReason: null,
      note,
      scopeLabel: 'exact bodies (2, 1 mesh reference left out)'
    });
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({
            bodyIds: ['a'] as BodyId[],
            meshReferences: ['Scan', 'Scan 2'],
            note
          })
        },
        scopeOf(['a', 'b', 'm', 'n'], null, ['b'])
      )?.scopeLabel
    ).toBe('visible exact bodies (1, 1 hidden, 2 mesh references left out)');
    // A selection, or another row, keeps the shared label.
    expect(
      exactExportControls(
        { status: 'ready', plan: ready },
        scopeOf(['a', 'm'], 'a')
      )?.scopeLabel
    ).toBeNull();
    expect(
      exactExportControls({ status: 'ready', plan: ready }, null)?.scopeLabel
    ).toBeNull();
  });

  it("is off with the plan's refusal, and quiet for a plain plan", () => {
    const refusal =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({ bodyIds: [], meshReferences: ['Scan'], refusal })
        },
        scopeOf(['m'])
      )
    ).toEqual({
      unavailableReason: refusal,
      note: null,
      // #2460: counted, not "all bodies".
      scopeLabel: 'exact bodies (0, 1 mesh reference left out)'
    });
    // Another row's (View's) mesh-only refusal is counted too.
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({ bodyIds: [], meshReferences: ['Scan'], refusal })
        },
        null
      )?.scopeLabel
    ).toBe('exact bodies (0, 1 mesh reference left out)');
    // A refusal that names no mesh reference keeps the shared label.
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({ bodyIds: [], refusal: 'Show a body before exporting.' })
        },
        scopeOf(['a'])
      )?.scopeLabel
    ).toBeNull();
    expect(
      exactExportControls({ status: 'ready', plan: plan({}) }, scopeOf(['a']))
    ).toBeNull();
  });

  it('is off, saying so, once the plan could not be read (P2)', () => {
    expect(
      exactExportControls(
        { status: 'failed', error: 'Geometry worker restarted.' },
        null
      )
    ).toEqual({
      unavailableReason:
        'STEP and IGES could not be checked: Geometry worker restarted. Reopen this menu to check again.',
      note: null,
      scopeLabel: null
    });
  });
});

const pinnedRefusal =
  'Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is over-constrained.';
const boss = {
  componentId: 'c_boss',
  componentName: 'Boss',
  rowId: 'row_large',
  rowName: 'Large',
  activeRowName: 'Small',
  kind: 'failed' as const,
  reason: 'Distance is over-constrained.'
};

describe('a refusal the user may answer with the active row (#2463)', () => {
  it('leaves STEP and IGES on, the refusal said beside them', () => {
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({
            bodyIds: [],
            refusal: pinnedRefusal,
            substitutable: [boss]
          })
        },
        scopeOf(['a'])
      )
    ).toEqual({
      unavailableReason: null,
      note: `${pinnedRefusal} ${EXACT_EXPORT_SUBSTITUTE_HINT}`,
      scopeLabel: null
    });
  });

  it('keeps a refusal that offers nothing off', () => {
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({ bodyIds: [], refusal: pinnedRefusal })
        },
        scopeOf(['a'])
      )?.unavailableReason
    ).toBe(pinnedRefusal);
  });
});

describe('the failure note a plan owes (#2254, #2255)', () => {
  it('is the plan’s once one is read, and nobody’s before', () => {
    const owed =
      'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write.';
    // Nothing read, being read, refused or unreadable: the caller says what
    // the model on screen shows.
    expect(exactExportFailureNote({ status: 'unknown' })).toBeUndefined();
    expect(exactExportFailureNote({ status: 'checking' })).toBeUndefined();
    expect(
      exactExportFailureNote({ status: 'failed', error: 'gone' })
    ).toBeUndefined();
    expect(
      exactExportFailureNote({
        status: 'ready',
        plan: plan({ bodyIds: [], refusal: owed })
      })
    ).toBeUndefined();
    // A plan that read its build: its note, or that it owes none.
    expect(
      exactExportFailureNote({
        status: 'ready',
        plan: plan({ failures: { heldOut: 1, stale: 0, note: owed } })
      })
    ).toBe(owed);
    expect(
      exactExportFailureNote({
        status: 'ready',
        plan: plan({ failures: { heldOut: 0, stale: 0, note: null } })
      })
    ).toBeNull();
  });
});

describe('a STEP or IGES click waiting on its plan (P3)', () => {
  const request = {
    document: { projectId: 'project_a' } as ProjectDocument,
    rowId: null,
    bodyIds: []
  } satisfies ExactExportRequest;

  it('is dropped once the workspace it came from is left during the read', async () => {
    let current = true;
    const read = readExactExportPlanAtClick(
      async () => {
        // The user opens another project, or the library, meanwhile.
        current = false;
        return plan({});
      },
      request,
      () => current
    );
    await expect(read).resolves.toEqual({ status: 'left' });
    // A failed read is dropped too, rather than exported unread.
    current = true;
    await expect(
      readExactExportPlanAtClick(
        async () => {
          current = false;
          throw new Error('Geometry worker restarted.');
        },
        request,
        () => current
      )
    ).resolves.toEqual({ status: 'left' });
  });

  it('goes on with the plan, or unread, while it is still there', async () => {
    const read = plan({});
    await expect(
      readExactExportPlanAtClick(
        async () => read,
        request,
        () => true
      )
    ).resolves.toEqual({ status: 'plan', plan: read });
    await expect(
      readExactExportPlanAtClick(
        async () => {
          throw new Error('Geometry worker restarted.');
        },
        request,
        () => true
      )
    ).resolves.toEqual({ status: 'unread' });
  });
});

describe('one token guards every await of a STEP or IGES click', () => {
  const request = {
    document: { projectId: 'project_a' } as ProjectDocument,
    rowId: null,
    bodyIds: ['body_a' as BodyId]
  } satisfies ExactExportRequest;
  const workspace = {};
  const atClick: ExportClickToken = {
    workspace,
    projectId: 'project_a',
    contentKey: 'content-1',
    activeRowId: 'default',
    rowId: null,
    bodyIds: ['body_a'],
    selection: false,
    previewActive: false
  };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  /** A click whose token is `now`, with what it said and wrote. */
  function click(
    now: { token: ExportClickToken },
    steps: {
      ensure?: () => Promise<ExactExportPlan>;
      load?: () => Promise<string>;
    } = {}
  ) {
    const refuse = vi.fn();
    const unloaded = vi.fn();
    const write = vi.fn(async () => undefined);
    const run = runExactExportClick({
      token: () => now.token,
      ensure: steps.ensure ?? (async () => plan({})),
      request,
      load: steps.load ?? (async () => 'module'),
      refuse,
      unloaded,
      write
    });
    return { run, refuse, unloaded, write };
  }

  it('writes once every await comes back to the same click', async () => {
    const now = { token: atClick };
    const run = click(now);
    await expect(run.run).resolves.toBe('written');
    expect(run.write).toHaveBeenCalledWith('module', request);
  });

  it('never starts the job or says anything once the token changes after the last await (round 7)', async () => {
    // The token flips some microtasks after the module settles: whatever
    // the depth, nothing starts or is said for a click that changed first.
    for (let depth = 0; depth < 6; depth += 1) {
      for (const refusal of [null, 'Nothing to export.']) {
        const now = { token: atClick };
        let flipped = false;
        const flip = () => {
          flipped = true;
          now.token = { ...atClick, previewActive: true };
        };
        const later = (n: number) =>
          n === 0 ? flip() : queueMicrotask(() => later(n - 1));
        const saidAfterFlip: string[] = [];
        const run = runExactExportClick({
          token: () => now.token,
          ensure: async () => {
            if (refusal) later(depth);
            return plan({ refusal });
          },
          request,
          load: () =>
            Promise.resolve('module').then((module) => {
              later(depth);
              return module;
            }),
          refuse: () => {
            if (flipped) saidAfterFlip.push('refuse');
          },
          unloaded: () => {
            if (flipped) saidAfterFlip.push('unloaded');
          },
          write: async () => {
            if (flipped) saidAfterFlip.push('write');
          }
        });
        await run;
        expect(saidAfterFlip, `depth ${depth}`).toEqual([]);
      }
    }
  });

  it('lets only a STEP of the active row mind the selection mode (round 8)', () => {
    expect(exportClickMindsSelection('export-step', null, true)).toBe(true);
    // IGES writes the same file either way: clearing a selection never
    // drops it.
    expect(exportClickMindsSelection('export-iges', null, true)).toBe(false);
    expect(exportClickMindsSelection('export-step', 'wide', true)).toBe(false);
    expect(exportClickMindsSelection('export-step', null, false)).toBe(false);
  });

  it('drops a click whose selection mode changed though its bodies did not (round 7)', () => {
    expect(sameExportClickToken(atClick, { ...atClick, selection: true })).toBe(
      false
    );
  });

  it('a change after the job starts does not stop the write', async () => {
    const now = { token: atClick };
    const saved = deferred<void>();
    let started = false;
    const write = vi.fn(async () => {
      started = true;
      // A saved version opens and the model is edited while the job runs.
      now.token = { ...atClick, previewActive: true, contentKey: 'content-2' };
      await saved.promise;
    });
    const run = runExactExportClick({
      token: () => now.token,
      ensure: async () => plan({}),
      request,
      load: async () => 'module',
      refuse: vi.fn(),
      unloaded: vi.fn(),
      write
    });
    await vi.waitFor(() => expect(started).toBe(true));
    saved.resolve();
    await expect(run).resolves.toBe('written');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('an edit during the write still writes the click-time document', async () => {
    // The live document, as an edit replaces it.
    const live = { document: request.document };
    const now = { token: atClick };
    const files: string[] = [];
    const built = deferred<void>();
    let started = false;
    const clickRequest: ExactExportRequest = {
      ...request,
      document: live.document
    };
    const run = runExactExportClick({
      token: () => now.token,
      ensure: async () => plan({}),
      request: clickRequest,
      load: async () => 'module',
      refuse: vi.fn(),
      unloaded: vi.fn(),
      write: async (_module, clicked) => {
        started = true;
        await built.promise;
        files.push(`file of ${clicked.document.projectId}`);
      }
    });
    await vi.waitFor(() => expect(started).toBe(true));
    // The edit lands mid-write: another document, another content key.
    live.document = { projectId: 'project_edited' } as ProjectDocument;
    now.token = { ...atClick, contentKey: 'content-2' };
    built.resolve();
    await expect(run).resolves.toBe('written');
    expect(files).toEqual(['file of project_a']);
  });

  it('writes nothing once a saved version opens while the writer loads (P2)', async () => {
    // IGES with its module not cached yet: the import is still loading.
    const now = { token: atClick };
    const module = deferred<string>();
    const run = click(now, { load: () => module.promise });
    await Promise.resolve();
    await Promise.resolve();
    now.token = { ...atClick, previewActive: true };
    module.resolve('iges');
    await expect(run.run).resolves.toBe('left');
    expect(run.write).not.toHaveBeenCalled();
    expect(run.refuse).not.toHaveBeenCalled();
    expect(run.unloaded).not.toHaveBeenCalled();
  });

  it('writes nothing once the configuration switches while the plan is read (P2)', async () => {
    // STEP from the Tweak rail, its plan not cached: the same workspace and
    // project, another active row and content when the plan lands.
    const now = { token: atClick };
    const read = deferred<ExactExportPlan>();
    const run = click(now, { ensure: () => read.promise });
    now.token = {
      ...atClick,
      contentKey: 'content-2',
      activeRowId: 'wide'
    };
    read.resolve(plan({ refusal: 'Show a body before exporting.' }));
    await expect(run.run).resolves.toBe('left');
    expect(run.write).not.toHaveBeenCalled();
    // Nor is the old row's refusal said.
    expect(run.refuse).not.toHaveBeenCalled();
  });

  it('drops a click on an edit, another scope or another row alone', async () => {
    for (const change of [
      { contentKey: 'content-2' },
      { activeRowId: 'wide' },
      { rowId: 'wide', bodyIds: [] },
      { bodyIds: ['body_b'] },
      { workspace: {} },
      { projectId: 'project_b' }
    ] satisfies Partial<ExportClickToken>[]) {
      const now = { token: atClick };
      const read = deferred<ExactExportPlan>();
      const run = click(now, { ensure: () => read.promise });
      now.token = { ...atClick, ...change };
      read.resolve(plan({}));
      await expect(run.run, JSON.stringify(change)).resolves.toBe('left');
      expect(run.write).not.toHaveBeenCalled();
    }
  });

  it('hands a refusal that offers a substitution to the click, and writes nothing (#2463)', async () => {
    const offered = plan({
      bodyIds: [],
      refusal: pinnedRefusal,
      substitutable: [boss]
    });
    const refused = click({ token: atClick }, { ensure: async () => offered });
    await expect(refused.run).resolves.toBe('refused');
    expect(refused.refuse).toHaveBeenCalledWith(pinnedRefusal, offered);
    // Without the explicit choice, nothing is written.
    expect(refused.write).not.toHaveBeenCalled();
  });

  it('says a refusal or a failed load only while the click holds', async () => {
    const refused = click(
      { token: atClick },
      { ensure: async () => plan({ refusal: 'Nothing to export.' }) }
    );
    await expect(refused.run).resolves.toBe('refused');
    expect(refused.refuse).toHaveBeenCalledWith(
      'Nothing to export.',
      expect.objectContaining({ refusal: 'Nothing to export.' })
    );
    expect(refused.write).not.toHaveBeenCalled();
    const failed = click(
      { token: atClick },
      {
        load: async () => {
          throw new Error('Chunk failed to load.');
        }
      }
    );
    await expect(failed.run).resolves.toBe('unloaded');
    expect(failed.unloaded).toHaveBeenCalledWith(
      new Error('Chunk failed to load.')
    );
    const now = { token: atClick };
    const left = click(now, {
      load: async () => {
        now.token = { ...atClick, previewActive: true };
        throw new Error('Chunk failed to load.');
      }
    });
    await expect(left.run).resolves.toBe('left');
    expect(left.unloaded).not.toHaveBeenCalled();
  });
});
