import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AnyCommand } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import {
  toUserId,
  type ExactDerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import type { ModelPatchHost } from './aiPatchPreflight';

/**
 * #2861: the assistant's model Preview and Apply keep only their guards,
 * epoch, busy flag and failure report in `App.tsx`; the steps after the
 * exact check load with the check's own module. These drive the first use
 * of each through a fake workspace, loading the module as App does.
 */
const run = await import('./aiPatchPreflight');

const proposal: CadPatchProposal = {
  proposalId: 'proposal_exact_box',
  summary: 'Add one box',
  assumptions: [],
  operations: [
    {
      kind: 'add_primitive',
      name: 'Exact box',
      primitiveKind: 'box',
      dimensions: {
        width: 10,
        height: 20,
        depth: 30,
        radius: null,
        bottomRadius: null,
        topRadius: null,
        majorRadius: null,
        minorRadius: null
      },
      localId: 'box'
    }
  ]
};

/** An exact rebuild of `candidate` whose one body is the patch's box. */
function exactDerived(candidate: ProjectDocument): ExactDerivedState {
  const bodyId = candidate.bodyOrder[0];
  if (!bodyId)
    return {
      bodyRepresentations: {},
      exportableBodyIds: [],
      warnings: [],
      updatedAt: candidate.derived.updatedAt
    };
  return {
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Exact box',
        source: 'primitive',
        color: '#fff',
        consumed: false,
        exportableStep: true,
        mesh: {
          kind: 'mesh',
          vertices: new Float32Array([0, 0, 0, 10, 0, 0, 10, 20, 0]),
          indices: new Uint32Array([0, 1, 2])
        },
        faceCount: 6,
        volume: 6000,
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 20, z: 30 } },
        topology: { faces: [], edges: [] }
      }
    },
    exportableBodyIds: [bodyId],
    warnings: [],
    updatedAt: candidate.derived.updatedAt
  } as unknown as ExactDerivedState;
}

function workspace(document: ProjectDocument) {
  const state = {
    live: document as ProjectDocument | undefined,
    epoch: 1,
    statuses: [] as string[]
  };
  const preview = { shown: null, unrendered: 0, tokens: 0, checking: 0 };
  const host = {
    liveDocument: () => state.live,
    previewEpoch: () => state.epoch,
    assistantPreview: { current: preview },
    setAssistantPreviewToken: vi.fn(),
    setPreviewDoc: vi.fn(),
    requestClearStage: vi.fn(),
    setStatus: (message: string) => {
      state.statuses.push(message);
    },
    geometry: {
      syncOnce: vi.fn(async (candidate: ProjectDocument) =>
        exactDerived(candidate)
      ),
      solveSketch: vi.fn()
    },
    requestTransaction: vi.fn(() => true),
    applied: vi.fn()
  } satisfies ModelPatchHost;
  return { host, state, preview };
}

describe('assistant model preview after its check (aiPatchPreflight)', () => {
  it('shows the assistant’s checked candidate and hands the agent a token', () => {
    const current = createProjectDocument('AI', toUserId('user_ai'));
    const { host, state, preview } = workspace(current);
    const candidate = { ...current, name: 'Candidate' };
    expect(
      run.showModelPatchPreview(host, {
        current,
        epoch: 1,
        agentCheck: false,
        preflight: { candidate }
      })
    ).toEqual({ ok: true });
    expect(preview).toMatchObject({
      shown: candidate,
      tokens: 1,
      unrendered: 1
    });
    expect(host.setAssistantPreviewToken).toHaveBeenCalledWith(1);
    expect(host.setPreviewDoc).toHaveBeenCalledWith(candidate);
    expect(host.requestClearStage).toHaveBeenCalledOnce();
    expect(state.statuses).toEqual(['Previewing exact proposed geometry.']);
  });

  it('shows an agent’s candidate without marking it the assistant’s', () => {
    const current = createProjectDocument('AI', toUserId('user_ai'));
    const { host, preview } = workspace(current);
    const candidate = { ...current, name: 'Candidate' };
    run.showModelPatchPreview(host, {
      current,
      epoch: 1,
      agentCheck: true,
      preflight: { candidate }
    });
    expect(preview).toMatchObject({ shown: null, tokens: 0, unrendered: 0 });
    expect(host.setAssistantPreviewToken).not.toHaveBeenCalled();
    expect(host.setPreviewDoc).toHaveBeenCalledWith(candidate);
  });

  it('changes nothing for a withdrawn check, a newer preview or a moved document', () => {
    const current = createProjectDocument('AI', toUserId('user_ai'));
    const { host, state, preview } = workspace(current);
    const candidate = { ...current, name: 'Candidate' };
    expect(
      run.showModelPatchPreview(host, {
        current,
        epoch: 1,
        agentCheck: true,
        preflight: null
      })
    ).toEqual({ ok: false, reason: 'The agent withdrew this check.' });
    const moved = {
      ok: false,
      reason:
        'The document changed during exact AI preflight. Review the refreshed proposal.'
    };
    state.epoch = 2;
    expect(
      run.showModelPatchPreview(host, {
        current,
        epoch: 1,
        agentCheck: false,
        preflight: { candidate }
      })
    ).toEqual(moved);
    state.epoch = 1;
    state.live = { ...current, version: current.version + 1 };
    expect(
      run.showModelPatchPreview(host, {
        current,
        epoch: 1,
        agentCheck: false,
        preflight: { candidate }
      })
    ).toEqual(moved);
    expect(preview).toMatchObject({ shown: null, tokens: 0 });
    expect(host.setPreviewDoc).not.toHaveBeenCalled();
    expect(state.statuses).toEqual([]);
  });
});

describe('assistant model Apply (aiPatchPreflight)', () => {
  it('checks the proposal exactly, commits it and clears the picks', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host } = workspace(base);
    await expect(run.applyModelPatch(host, { base, proposal })).resolves.toBe(
      true
    );
    expect(host.geometry.syncOnce).toHaveBeenCalled();
    expect(host.requestTransaction).toHaveBeenCalledOnce();
    const [label, commands] = host.requestTransaction.mock
      .calls[0] as unknown as [string, unknown[]];
    expect(label).toBe('Apply AI patch');
    expect(commands).toHaveLength(1);
    expect(host.applied).toHaveBeenCalledOnce();
  });

  it('refuses with the moved sentence when the document changed during the check', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host, state } = workspace(base);
    host.geometry.syncOnce.mockImplementation(async (candidate) => {
      state.live = { ...base, version: base.version + 1 };
      return exactDerived(candidate);
    });
    await expect(run.applyModelPatch(host, { base, proposal })).rejects.toThrow(
      'The document changed during exact AI preflight. Review the refreshed proposal before applying it.'
    );
    expect(host.requestTransaction).not.toHaveBeenCalled();
    expect(host.applied).not.toHaveBeenCalled();
  });

  it('does not clear the picks when the transaction is refused', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host } = workspace(base);
    host.requestTransaction.mockReturnValue(false);
    await expect(run.applyModelPatch(host, { base, proposal })).resolves.toBe(
      false
    );
    expect(host.applied).not.toHaveBeenCalled();
  });

  it('commits an agent’s checked commands on the very document it checked', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host } = workspace(base);
    // Opaque to the run: it hands them to the transaction as checked.
    const commands = [
      { type: 'agent-checked-command' }
    ] as unknown as AnyCommand[];
    const source = {
      label: 'Agent change',
      action: 'apply the agent’s change',
      checking: 'Applying the agent’s checked change…',
      moved:
        'The project changed while the agent’s change was checked. Nothing was applied.',
      baseVersion: base.version
    };
    await expect(
      run.applyModelPatch(host, {
        base,
        proposal,
        source,
        agentChecked: { base, commands }
      })
    ).resolves.toBe(true);
    expect(host.geometry.syncOnce).not.toHaveBeenCalled();
    expect(host.requestTransaction).toHaveBeenCalledWith(
      'Agent change',
      commands
    );
    // A copy at the same version is not the document the agent checked.
    const { host: other } = workspace(base);
    await expect(
      run.applyModelPatch(other, {
        base,
        proposal,
        source,
        agentChecked: { base: { ...base }, commands }
      })
    ).rejects.toThrow(source.moved);
    expect(other.requestTransaction).not.toHaveBeenCalled();
  });

  it('tells a history text source the exact refusal, and still throws it (#2141)', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host } = workspace(base);
    const reason =
      'Feature "Path pattern": 8 copies 25 apart need 175 of path, and the path is 173.664 long all the way round.';
    host.geometry.syncOnce.mockRejectedValue(new Error(reason));
    const refused = vi.fn();
    await expect(
      run.applyModelPatch(host, {
        base,
        proposal,
        source: {
          label: 'Edit history text',
          action: 'edit the history text',
          checking: 'Checking the history text against exact geometry…',
          moved: 'The model changed while the history text was checked.',
          baseVersion: base.version,
          refused
        }
      })
    ).rejects.toThrow(reason);
    expect(refused).toHaveBeenCalledExactlyOnceWith(reason);
    expect(host.requestTransaction).not.toHaveBeenCalled();
  });

  it('holds the check for the E2E gate only when one is given', async () => {
    const base = createProjectDocument('AI', toUserId('user_ai'));
    const { host } = workspace(base);
    const holdExactCheck = vi.fn(async () => undefined);
    await expect(
      run.applyModelPatch(host, { base, proposal, holdExactCheck })
    ).resolves.toBe(true);
    expect(holdExactCheck).toHaveBeenCalledOnce();
  });
});

describe('App routes a failed load of the module into each handler’s catch', () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');

  function handler(start: string, end: string): string {
    const at = app.indexOf(start);
    expect(at, start).toBeGreaterThan(-1);
    const stop = app.indexOf(end, at);
    expect(stop, end).toBeGreaterThan(at);
    return app.slice(at, stop);
  }

  /** `import(specifier)` sits after `try {` and before its `catch`. */
  function importInsideTry(source: string, load: string, fallback: string) {
    const loaded = source.indexOf(load);
    expect(loaded, load).toBeGreaterThan(-1);
    const opened = source.lastIndexOf('try {', loaded);
    expect(opened).toBeGreaterThan(-1);
    const caught = source.indexOf('} catch (error) {', loaded);
    expect(caught).toBeGreaterThan(loaded);
    // No other `try` opens between, so this catch is that try's.
    expect(source.slice(opened + 1, loaded)).not.toContain('try {');
    expect(source.slice(caught)).toContain(fallback);
  }

  it('Preview: the module loads inside its try, beside the check', () => {
    const preview = handler(
      'async function handlePreviewPatch(',
      'function handleApplyPatch('
    );
    const model = preview.slice(preview.indexOf('if (drawingModeRef.current)'));
    importInsideTry(
      model,
      "import('./lib/aiPatchPreflight')",
      "errorMessage(error, 'Patch preview failed.')"
    );
    // The status and the check's start stay before the load (first gesture).
    expect(preview.indexOf("setStatus('Checking the AI preview")).toBeLessThan(
      preview.indexOf("import('./lib/aiPatchPreflight')")
    );
  });

  it('Apply: busy and the checking line are set before the module loads', () => {
    const apply = handler(
      'async function applyPatch(',
      '// L21 live agent bridge'
    );
    importInsideTry(
      apply,
      "import('./lib/aiPatchPreflight')",
      "errorMessage(error, 'Patch could not be applied.')"
    );
    const loaded = apply.indexOf("import('./lib/aiPatchPreflight')");
    expect(apply.indexOf('setBusy(true);')).toBeLessThan(loaded);
    expect(
      apply.indexOf("'Checking the AI change against exact geometry…'")
    ).toBeLessThan(loaded);
    expect(apply).toMatch(
      /finally \{[\s\S]*if \(report\(\)\.clearBusy\) setBusy\(false\);/
    );
  });

  // #2861 review: a load that fails while an agent's check is out must not
  // overrule that check's withdrawal, so the check settles first, as before.
  it('Preview: a withdrawn check returns before the module is awaited', () => {
    const preview = handler(
      'async function handlePreviewPatch(',
      'function handleApplyPatch('
    );
    const model = preview.slice(preview.indexOf('if (drawingModeRef.current)'));
    expect(model).not.toContain('Promise.all(');
    const asked = model.indexOf(
      "const load = import('./lib/aiPatchPreflight');"
    );
    const checked = model.indexOf('const preflight = await pending;');
    const withdrawn = model.indexOf(
      "return { ok: false, reason: 'The agent withdrew this check.' };"
    );
    const loaded = model.indexOf('const run = await load;');
    expect(asked).toBeGreaterThan(-1);
    expect(model.slice(asked, checked)).toContain('load.catch(');
    expect(asked).toBeLessThan(checked);
    expect(checked).toBeLessThan(withdrawn);
    expect(withdrawn).toBeLessThan(loaded);
  });

  it('keeps the moved steps out of App', () => {
    for (const moved of [
      'Previewing exact proposed geometry.',
      'before applying it.',
      'commitCheckedPatch'
    ])
      expect(app, moved).not.toContain(moved);
  });
});
