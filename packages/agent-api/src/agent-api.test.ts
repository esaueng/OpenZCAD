import { describe, expect, it } from 'vitest';
import { CommandManager, commandsForCadPatch } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { parseCadPatchProposal } from '@openzcad/ai-contracts';
import {
  type ExactDerivedState,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  AGENT_HISTORY_TEXT_UNDO_LABEL,
  AGENT_PATCH_UNDO_LABEL,
  AgentToolError,
  JSON_RPC_INVALID_PARAMS,
  assertRetainedUndo,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  KernelGate,
  LineFramer,
  McpSession,
  TokenBucket,
  boundedRateLimits,
  createAgentApi,
  createAgentPipe,
  runCommitPlan,
  serveMcpLines,
  LIVE_AGENT_TOOL_DEFINITIONS,
  MAX_VIEW_IMAGE_BYTES,
  MAX_VIEW_IMAGE_EDGE,
  toBase64,
  type AgentApiOptions,
  type AgentLiveWorkspace,
  type AgentToolResult,
  type AgentCommitPlan,
  type AgentWorkspace,
  type LoadedProject,
  type PatchPreflight
} from './index';

function boxDocument(): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument('Block', toUserId('user_agent')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    }
  );
}

const emptyDerived = (): ExactDerivedState => ({
  bodyRepresentations: {},
  exportableBodyIds: [],
  warnings: [],
  updatedAt: new Date(0).toISOString()
});

/** An in-memory workspace: one project, a revision counter, call logs. */
class MemoryWorkspace implements AgentWorkspace {
  revision = 1;
  derives = 0;
  commits: ProjectDocument[] = [];
  constructor(public document: ProjectDocument) {}
  async projects() {
    return [
      {
        alias: 'block',
        projectId: this.document.projectId,
        name: this.document.name,
        units: this.document.units,
        version: this.document.version,
        schemaVersion: this.document.schemaVersion
      }
    ];
  }
  async load(project: string): Promise<LoadedProject> {
    if (project !== 'block' && project !== this.document.projectId)
      throw new AgentToolError('not_found', 'No such project.');
    return { document: this.document, revision: String(this.revision) };
  }
  async derive() {
    this.derives += 1;
    return emptyDerived();
  }
  plans: AgentCommitPlan[] = [];
  async commit(project: string, revision: string, plan: AgentCommitPlan) {
    if (revision !== String(this.revision))
      throw new AgentToolError('conflict', 'Moved.');
    this.plans.push(plan);
    const next = runCommitPlan(plan);
    this.document = next;
    this.revision += 1;
    this.commits.push(next);
    return this.load(project);
  }
}

/** The command list the real preflight would build, without a kernel. */
const commandPreflight: PatchPreflight = async (base, proposal, derive) => {
  const commands = commandsForCadPatch(base, proposal);
  const candidate = new CommandManager(base).runTransaction(
    'Preflight AI patch',
    commands
  );
  return {
    commands,
    candidate: { ...candidate, derived: await derive(candidate) },
    targets: []
  };
};

function widthProposal(document: ProjectDocument, width: number) {
  const feature = listFeaturesInOrder(document)[0]!;
  return {
    proposalId: 'widen',
    summary: `Make the block ${width} wide`,
    assumptions: [],
    operations: [
      {
        kind: 'set_feature_dimension',
        featureId: feature.featureId,
        field: 'width',
        value: width
      }
    ]
  };
}

function api(overrides: Partial<AgentApiOptions> = {}) {
  const workspace = new MemoryWorkspace(boxDocument());
  return {
    workspace,
    api: createAgentApi({
      workspace,
      preflight: commandPreflight,
      scope: 'edit',
      ...overrides
    })
  };
}

/** The JSON text answer, beside any image content. */
const parsed = (result: AgentToolResult) => {
  const text = result.content.find((item) => item.type === 'text');
  if (!text) throw new Error('No text content.');
  return JSON.parse(text.text) as Record<string, unknown>;
};

it('queues parallel project reads and does not charge a refused call', async () => {
  const workspace = new MemoryWorkspace(boxDocument());
  const list = workspace.projects.bind(workspace);
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = 0;
  workspace.projects = async () => {
    started += 1;
    await blocked;
    return list();
  };
  const { api: server } = api({
    workspace,
    now: () => 0,
    limits: { readBurst: 7 }
  });
  const pending = Array.from({ length: 6 }, () =>
    server.call('list_projects', {})
  );
  try {
    expect(started).toBe(2);
    expect(parsed(await server.call('list_projects', {})).error).toBe('busy');
  } finally {
    release();
  }
  expect((await Promise.all(pending)).every((result) => !result.isError)).toBe(
    true
  );
  expect(started).toBe(6);
  expect((await server.call('list_projects', {})).isError).toBe(false);
  expect(parsed(await server.call('list_projects', {})).error).toBe(
    'rate_limited'
  );
});

it('keeps file reads available while two calls wait on the exact kernel', async () => {
  const workspace = new MemoryWorkspace(boxDocument());
  const derive = workspace.derive.bind(workspace);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  workspace.derive = async (...args) => {
    entered();
    await blocked;
    return derive(...args);
  };
  const { api: server } = api({ workspace });
  const running = server.call('get_digest', { project: 'block' });
  await started;
  const queued = server.call('get_digest', { project: 'block' });
  try {
    expect((await server.call('list_projects', {})).isError).toBe(false);
  } finally {
    release();
    await Promise.all([running, queued]);
  }
});

describe('agent API scope', () => {
  it('lists only the tools the granted scope allows', () => {
    const names = (scope: 'read' | 'preflight' | 'edit') =>
      api({ scope })
        .api.tools()
        .map((tool) => tool.name);
    expect(names('read')).toEqual([
      'list_projects',
      'get_document',
      'get_digest',
      'get_patch_schema',
      'get_history_text'
    ]);
    expect(names('preflight')).toEqual([
      'list_projects',
      'get_document',
      'get_digest',
      'get_patch_schema',
      'preflight_patch',
      'get_history_text',
      'preflight_history_text'
    ]);
    expect(names('edit')).toEqual([
      'list_projects',
      'get_document',
      'get_digest',
      'get_patch_schema',
      'preflight_patch',
      'apply_patch',
      'get_history_text',
      'preflight_history_text',
      'apply_history_text'
    ]);
  });

  it('refuses a tool outside the scope and writes nothing', async () => {
    const { api: readOnly, workspace } = api({ scope: 'preflight' });
    const result = await readOnly.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version,
      proposal: widthProposal(workspace.document, 60)
    });
    expect(result.isError).toBe(true);
    expect(parsed(result)).toMatchObject({ ok: false, error: 'scope' });
    expect(workspace.commits).toHaveLength(0);
    expect(workspace.derives).toBe(0);
  });

  it('marks only the two apply tools as writing', () => {
    const tools = api().api.tools();
    expect(
      tools.filter((tool) => !tool.annotations.readOnlyHint).map((t) => t.name)
    ).toEqual(['apply_patch', 'apply_history_text']);
    for (const name of ['apply_patch', 'apply_history_text'])
      expect(
        tools.find((tool) => tool.name === name)!.annotations.destructiveHint
      ).toBe(true);
  });

  it('constrains the patch tools by the assistant patch schema', () => {
    const tools = api().api.tools();
    const schema = tools.find((tool) => tool.name === 'get_patch_schema');
    expect(schema).toBeDefined();
    for (const name of ['preflight_patch', 'apply_patch']) {
      const tool = tools.find((entry) => entry.name === name)!;
      const properties = tool.inputSchema.properties as Record<
        string,
        { properties?: Record<string, unknown> }
      >;
      expect(properties.proposal?.properties).toHaveProperty('operations');
    }
  });
});

describe('agent API patch contract', () => {
  it('applies a checked patch as one undoable transaction', async () => {
    const { api: edit, workspace } = api();
    const before = workspace.document;
    const result = await edit.call('apply_patch', {
      project: 'block',
      expectedVersion: before.version,
      proposal: widthProposal(before, 60)
    });
    expect(result.isError).toBe(false);
    const report = parsed(result);
    expect(report).toMatchObject({
      ok: true,
      applied: true,
      previousVersion: before.version,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    });
    expect(workspace.commits).toHaveLength(1);
    const after = workspace.document;
    expect(report.version).toBe(after.version);
    expect(after.version).toBeGreaterThan(before.version);
    const history = after.editHistory!;
    expect(history.cursor).toBe((before.editHistory?.cursor ?? 0) + 1);
    expect(history.entries.at(-1)!.label).toBe(AGENT_PATCH_UNDO_LABEL);
    const feature = (doc: ProjectDocument) =>
      listFeaturesInOrder(doc)[0]!.data as unknown as {
        dimensions: { width: number };
      };
    expect(feature(after).dimensions.width).toBe(60);
    const undone = new CommandManager(after).undo();
    expect(feature(undone).dimensions.width).toBe(40);
    expect(undone.editHistory!.cursor).toBe(history.cursor - 1);
  });

  it('commits a checked plan, not a finished document', async () => {
    // A live workspace hands the plan to the app's own Apply: it must carry
    // the preflight's commands, the base they were built against, the
    // proposal and the undo label, and never a document to store.
    const { api: edit, workspace } = api();
    const before = workspace.document;
    const proposal = widthProposal(before, 60);
    const result = await edit.call('apply_patch', {
      project: 'block',
      expectedVersion: before.version,
      proposal
    });
    expect(parsed(result)).toMatchObject({ ok: true, applied: true });
    expect(workspace.plans).toHaveLength(1);
    const plan = workspace.plans[0]!;
    expect(plan.label).toBe(AGENT_PATCH_UNDO_LABEL);
    expect(plan.proposal.proposalId).toBe('widen');
    expect(plan.base.projectId).toBe(before.projectId);
    expect(plan.base.version).toBe(before.version);
    expect(JSON.stringify(plan.commands)).toBe(
      JSON.stringify(
        commandsForCadPatch(before, parseCadPatchProposal(proposal))
      )
    );
    expect(plan).not.toHaveProperty('document');
    // The file workspace's transaction is the one the plan describes.
    const next = runCommitPlan(plan);
    expect(next.editHistory!.entries.at(-1)!.label).toBe(
      AGENT_PATCH_UNDO_LABEL
    );
    expect(next.derived).toBe(plan.derived);
  });

  it('refuses an empty or unundoable plan before the workspace sees it', async () => {
    const base = boxDocument();
    expect(() =>
      runCommitPlan({
        base,
        proposal: parseCadPatchProposal(widthProposal(base, 60)),
        commands: [],
        label: AGENT_PATCH_UNDO_LABEL,
        derived: emptyDerived()
      })
    ).toThrow(/changes nothing/);
  });

  it('refuses a change whose undo entry the history cannot keep', async () => {
    // A rename snapshots the whole node before and after. A node carrying a
    // multi-megabyte payload turns a one-operation proposal into an undo
    // entry over ADR-023's 8,000,000-byte budget, which the history drops.
    const document = boxDocument();
    const feature = listFeaturesInOrder(document)[0]!;
    const heavy: ProjectDocument = {
      ...document,
      nodes: {
        ...document.nodes,
        [feature.id]: {
          ...feature,
          metadata: { payload: 'x'.repeat(4_100_000) }
        }
      }
    };
    const workspace = new MemoryWorkspace(heavy);
    const edit = createAgentApi({
      workspace,
      preflight: commandPreflight,
      scope: 'edit'
    });
    const result = await edit.call('apply_patch', {
      project: 'block',
      expectedVersion: heavy.version,
      proposal: {
        proposalId: 'rename',
        summary: 'Rename the block',
        assumptions: [],
        operations: [
          {
            kind: 'rename_feature',
            featureId: feature.featureId,
            name: 'Base block'
          }
        ]
      }
    });
    const refusal = parsed(result);
    expect(refusal).toMatchObject({ ok: false, error: 'refused' });
    expect(refusal.message).toMatch(/too large for the undo history/);
    expect(workspace.commits).toHaveLength(0);
    expect(workspace.plans).toHaveLength(0);
  });

  it('accepts only a transaction that kept its own newest undo entry', () => {
    const base = boxDocument();
    const kept = new CommandManager(base).runTransaction(
      AGENT_PATCH_UNDO_LABEL,
      commandsForCadPatch(base, parseCadPatchProposal(widthProposal(base, 60)))
    );
    expect(() => assertRetainedUndo(base, kept)).not.toThrow();
    const dropped: ProjectDocument = {
      ...kept,
      editHistory: { ...kept.editHistory!, entries: [], cursor: 0, trimmed: 1 }
    };
    expect(() => assertRetainedUndo(base, dropped)).toThrow(/too large/);
    expect(() => assertRetainedUndo(kept, kept)).toThrow(/too large/);
  });

  it('preflights without writing', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('preflight_patch', {
      project: 'block',
      proposal: widthProposal(workspace.document, 60)
    });
    const report = parsed(result);
    expect(report).toMatchObject({
      ok: true,
      applied: false,
      version: workspace.document.version
    });
    expect(report.candidateVersion).toBeGreaterThan(workspace.document.version);
    expect(workspace.commits).toHaveLength(0);
  });

  it('refuses a stale expectedVersion before any kernel work', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version + 5,
      proposal: widthProposal(workspace.document, 60)
    });
    expect(parsed(result)).toMatchObject({ error: 'conflict' });
    expect(workspace.derives).toBe(0);
    expect(workspace.commits).toHaveLength(0);
  });

  it('does not spend exact-kernel budget on a stale call', async () => {
    const { api: edit, workspace } = api({
      now: () => 0,
      limits: { kernelPerMinute: 1, kernelBurst: 1 }
    });
    for (let attempt = 0; attempt < 3; attempt += 1)
      expect(
        parsed(
          await edit.call('preflight_patch', {
            project: 'block',
            expectedVersion: workspace.document.version + 1,
            proposal: widthProposal(workspace.document, 60)
          })
        )
      ).toMatchObject({ error: 'conflict' });
    expect(
      (
        await edit.call('preflight_patch', {
          project: 'block',
          expectedVersion: workspace.document.version,
          proposal: widthProposal(workspace.document, 60)
        })
      ).isError
    ).toBe(false);
  });

  it('requires expectedVersion to apply', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('apply_patch', {
      project: 'block',
      proposal: widthProposal(workspace.document, 60)
    });
    expect(parsed(result)).toMatchObject({ error: 'invalid' });
  });

  it('refuses a proposal naming a feature the project lacks', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version,
      proposal: {
        ...widthProposal(workspace.document, 60),
        operations: [
          {
            kind: 'set_feature_dimension',
            featureId: 'feature_missing',
            field: 'width',
            value: 60
          }
        ]
      }
    });
    const refusal = parsed(result);
    expect(refusal).toMatchObject({ ok: false, error: 'refused' });
    expect(refusal.message).toMatch(/feature_missing not found/);
    expect(workspace.commits).toHaveLength(0);
  });

  it('refuses a proposal that fails the patch schema', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('preflight_patch', {
      project: 'block',
      proposal: { proposalId: 'x', operations: [{ kind: 'format_disk' }] }
    });
    const refusal = parsed(result);
    expect(refusal).toMatchObject({ ok: false, error: 'invalid' });
    expect(refusal.message).toMatch(/^The proposal is not valid/);
    expect(workspace.derives).toBe(1);
  });

  it('refuses drawing-sheet operations', async () => {
    const { api: edit, workspace } = api();
    const result = await edit.call('preflight_patch', {
      project: 'block',
      proposal: {
        proposalId: 'x',
        summary: 'Remove notes',
        assumptions: [],
        operations: [
          {
            kind: 'remove_drawing_annotations',
            sheetId: 'sheet_1',
            annotationIds: ['a']
          }
        ]
      }
    });
    expect(parsed(result)).toMatchObject({ ok: false, error: 'invalid' });
    expect(workspace.commits).toHaveLength(0);
  });

  it('reports an exact refusal and writes nothing', async () => {
    const { workspace } = api();
    const refusing = createAgentApi({
      workspace,
      scope: 'edit',
      preflight: async () => {
        throw new Error(
          'Block did not produce its expected exact result body.'
        );
      }
    });
    const result = await refusing.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version,
      proposal: widthProposal(workspace.document, 60)
    });
    expect(parsed(result)).toMatchObject({
      error: 'refused',
      message: 'Block did not produce its expected exact result body.'
    });
    expect(workspace.commits).toHaveLength(0);
  });

  it('refuses unknown arguments and unknown projects', async () => {
    const { api: edit } = api();
    expect(
      parsed(await edit.call('get_document', { project: 'block', path: '/' }))
    ).toMatchObject({ error: 'invalid' });
    expect(
      parsed(await edit.call('get_document', { project: '../etc/passwd' }))
    ).toMatchObject({ error: 'not_found' });
  });

  it('answers the canonical document without derived state or undo history', async () => {
    const { api: edit, workspace } = api();
    const result = parsed(
      await edit.call('get_document', { project: 'block' })
    );
    const document = result.document as Record<string, unknown>;
    expect(document.projectId).toBe(workspace.document.projectId);
    expect(document).not.toHaveProperty('derived');
    expect(document).not.toHaveProperty('editHistory');
    const small = createAgentApi({
      workspace,
      preflight: commandPreflight,
      scope: 'read',
      maxDocumentBytes: 100
    });
    expect(
      parsed(await small.call('get_document', { project: 'block' }))
    ).toMatchObject({ error: 'too_large' });
  });

  it('caches the exact digest per stored revision', async () => {
    const { api: edit, workspace } = api();
    await edit.call('get_digest', { project: 'block' });
    await edit.call('get_digest', { project: 'block' });
    expect(workspace.derives).toBe(1);
    workspace.revision += 1;
    await edit.call('get_digest', { project: 'block' });
    expect(workspace.derives).toBe(2);
  });
});

describe('agent API history text (L15)', () => {
  it('reads the history as text and applies an edit as one undo step', async () => {
    const { api: edit, workspace } = api();
    const before = workspace.document;
    const read = parsed(
      await edit.call('get_history_text', { project: 'block' })
    );
    expect(read.version).toBe(before.version);
    const text = read.text as string;
    expect(text).toMatch(/^openzcad history 1\nunits mm\n/);
    expect(text).toContain('dimensions: { width: 40, height: 30, depth: 20 }');
    const edited = text.replace('width: 40', 'width: 60');

    const checked = parsed(
      await edit.call('preflight_history_text', {
        project: 'block',
        expectedVersion: before.version,
        text: edited
      })
    );
    expect(checked).toMatchObject({
      ok: true,
      applied: false,
      changes: ['Edit Block: dimensions']
    });
    expect(workspace.commits).toHaveLength(0);

    const applied = parsed(
      await edit.call('apply_history_text', {
        project: 'block',
        expectedVersion: before.version,
        text: edited
      })
    );
    expect(applied).toMatchObject({
      ok: true,
      applied: true,
      undoLabel: AGENT_HISTORY_TEXT_UNDO_LABEL,
      changes: ['Edit Block: dimensions']
    });
    expect(workspace.commits).toHaveLength(1);
    const after = workspace.document;
    const width = (doc: ProjectDocument) =>
      (
        listFeaturesInOrder(doc)[0]!.data as unknown as {
          dimensions: { width: number };
        }
      ).dimensions.width;
    expect(width(after)).toBe(60);
    expect(after.editHistory!.entries.at(-1)!.label).toBe(
      AGENT_HISTORY_TEXT_UNDO_LABEL
    );
    expect(width(new CommandManager(after).undo())).toBe(40);
    // The applied document prints back as exactly the text that was sent.
    expect(
      parsed(await edit.call('get_history_text', { project: 'block' })).text
    ).toBe(edited);
  });

  it('refuses a text with problems by line and column, an unchanged text and a stale one', async () => {
    const { api: edit, workspace } = api();
    const version = workspace.document.version;
    const text = parsed(
      await edit.call('get_history_text', { project: 'block' })
    ).text as string;
    const bad = parsed(
      await edit.call('apply_history_text', {
        project: 'block',
        expectedVersion: version,
        text: text.replace('width: 40', 'width: `40 deg`')
      })
    );
    expect(bad).toMatchObject({ ok: false, error: 'invalid' });
    expect(bad.message).toMatch(/1 problem: \d+:\d+ /);
    expect(
      parsed(
        await edit.call('apply_history_text', {
          project: 'block',
          expectedVersion: version,
          text
        })
      )
    ).toMatchObject({ ok: false, error: 'refused' });
    expect(
      parsed(
        await edit.call('preflight_history_text', {
          project: 'block',
          expectedVersion: version + 1,
          text
        })
      )
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(workspace.commits).toHaveLength(0);
  });

  it('keeps apply_history_text behind the edit scope', async () => {
    const { api: preflightOnly, workspace } = api({ scope: 'preflight' });
    const text = parsed(
      await preflightOnly.call('get_history_text', { project: 'block' })
    ).text as string;
    const result = parsed(
      await preflightOnly.call('apply_history_text', {
        project: 'block',
        expectedVersion: workspace.document.version,
        text: text.replace('width: 40', 'width: 60')
      })
    );
    expect(result).toMatchObject({ ok: false, error: 'scope' });
    expect(workspace.commits).toHaveLength(0);
  });
});

describe('agent API rate limits', () => {
  it('may lower but never raise the defaults', () => {
    expect(boundedRateLimits({ kernelPerMinute: 3 }).kernelPerMinute).toBe(3);
    expect(() => boundedRateLimits({ kernelPerMinute: 13 })).toThrow(
      /lowered, not raised/
    );
    expect(() => boundedRateLimits({ readPerMinute: 0 })).toThrow(
      /positive whole number/
    );
  });

  it('refills a token bucket over time', () => {
    let now = 0;
    const bucket = new TokenBucket(2, 6, () => now);
    bucket.take('kernel');
    bucket.take('kernel');
    let refusal: unknown;
    try {
      bucket.take('kernel');
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(AgentToolError);
    expect((refusal as AgentToolError).code).toBe('rate_limited');
    expect((refusal as AgentToolError).retryAfterMs).toBe(10_000);
    now = 10_000;
    expect(() => bucket.take('kernel')).not.toThrow();
  });

  it('limits kernel calls separately from reads', async () => {
    let now = 0;
    const { api: edit, workspace } = api({
      now: () => now,
      limits: { kernelPerMinute: 2, kernelBurst: 2 }
    });
    const preflight = () =>
      edit.call('preflight_patch', {
        project: 'block',
        proposal: widthProposal(workspace.document, 60)
      });
    expect((await preflight()).isError).toBe(false);
    expect((await preflight()).isError).toBe(false);
    const limited = parsed(await preflight());
    expect(limited).toMatchObject({ error: 'rate_limited' });
    expect(limited.retryAfterMs).toBe(30_000);
    expect((await edit.call('list_projects', {})).isError).toBe(false);
    now = 30_000;
    expect((await preflight()).isError).toBe(false);
  });

  it('limits reads', async () => {
    const { api: edit } = api({
      now: () => 0,
      limits: { readPerMinute: 2, readBurst: 2 }
    });
    await edit.call('list_projects', {});
    await edit.call('list_projects', {});
    expect(parsed(await edit.call('list_projects', {}))).toMatchObject({
      error: 'rate_limited'
    });
  });
});

describe('kernel gate', () => {
  it('runs one job, lets one wait and refuses a third', async () => {
    const gate = new KernelGate(60_000);
    let finish!: () => void;
    const first = gate.run(
      () => new Promise<string>((resolve) => (finish = () => resolve('a')))
    );
    const order: string[] = [];
    const second = gate.run(async () => {
      order.push('second');
      return 'b';
    });
    await expect(gate.run(async () => 'c')).rejects.toMatchObject({
      code: 'busy'
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    finish();
    await expect(first).resolves.toBe('a');
    await expect(second).resolves.toBe('b');
    expect(gate.queued).toBe(0);
  });

  it('reports a timeout at once but holds the kernel until the job settles', async () => {
    const gate = new KernelGate(10);
    let signalled: AbortSignal | undefined;
    let finish!: () => void;
    const slow = gate.run(
      (deadline) =>
        new Promise<void>((resolve) => {
          signalled = deadline.signal;
          finish = resolve;
        })
    );
    await expect(slow).rejects.toMatchObject({ code: 'timeout' });
    expect(signalled!.aborted).toBe(true);
    const ran: string[] = [];
    const next = gate.run(async () => ran.push('next'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ran).toEqual([]);
    finish();
    await next;
    expect(ran).toEqual(['next']);
  });

  it('never commits a patch whose call already timed out', async () => {
    const workspace = new MemoryWorkspace(boxDocument());
    let release!: () => void;
    const timedOut = createAgentApi({
      workspace,
      scope: 'edit',
      kernelTimeoutMs: 10,
      preflight: async (base, proposal, derive) => {
        await new Promise<void>((resolve) => (release = resolve));
        return commandPreflight(base, proposal, derive);
      }
    });
    const result = await timedOut.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version,
      proposal: widthProposal(workspace.document, 60)
    });
    expect(parsed(result)).toMatchObject({ error: 'timeout' });
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(workspace.commits).toHaveLength(0);
  });

  it('refuses to apply when the clock passed the deadline while the kernel held the event loop', async () => {
    // A synchronous kernel call blocks timers: model it by moving the clock
    // past the budget inside preflight without ever yielding to the timer.
    let now = 0;
    const workspace = new MemoryWorkspace(boxDocument());
    const blocking = createAgentApi({
      workspace,
      scope: 'edit',
      now: () => now,
      kernelTimeoutMs: 120_000,
      preflight: (base, proposal, derive) => {
        now += 200_000;
        return commandPreflight(base, proposal, derive);
      }
    });
    const result = await blocking.call('apply_patch', {
      project: 'block',
      expectedVersion: workspace.document.version,
      proposal: widthProposal(workspace.document, 60)
    });
    expect(parsed(result)).toMatchObject({ error: 'timeout' });
    expect(workspace.commits).toHaveLength(0);
  });

  it('cancels derivation by the clock, not only by the timer', async () => {
    let now = 0;
    const gate = new KernelGate(1_000, () => now);
    const seen = await gate.run(async (deadline) => {
      const before = deadline.expired();
      now = 1_000;
      return [before, deadline.expired(), deadline.signal.aborted];
    });
    expect(seen).toEqual([false, true, true]);
  });

  it('never reports a claimed write as timed out', async () => {
    const gate = new KernelGate(10);
    const written = await gate.run(async (deadline) => {
      expect(deadline.claim()).toBe(true);
      // The write outlives the budget; the timer must not reject the call.
      await new Promise((resolve) => setTimeout(resolve, 40));
      return 'written';
    });
    expect(written).toBe('written');
  });

  it('reports a write claimed during commit as applied even past the timer', async () => {
    const document = boxDocument();
    const workspace = new MemoryWorkspace(document);
    const commit = workspace.commit.bind(workspace);
    workspace.commit = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return commit(...args);
    };
    const slowWrite = createAgentApi({
      workspace,
      scope: 'edit',
      // The clock never passes the budget before the claim; the real timer
      // (200 ms) fires while the 600 ms write is under way.
      now: () => 0,
      kernelTimeoutMs: 200,
      preflight: commandPreflight
    });
    const result = await slowWrite.call('apply_patch', {
      project: 'block',
      expectedVersion: document.version,
      proposal: widthProposal(document, 60)
    });
    expect(parsed(result)).toMatchObject({ ok: true, applied: true });
    expect(workspace.commits).toHaveLength(1);
  });
});

describe('agent pipe', () => {
  function pipe() {
    const sent: string[] = [];
    const mcp = new McpSession({
      api: api().api,
      serverInfo: { name: 'openzcad', version: 'test' }
    });
    return {
      sent,
      pipe: createAgentPipe(mcp, (message) => sent.push(message), 4096)
    };
  }
  const initialize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18' }
  });

  it('answers whole messages through the dispatcher', async () => {
    const { sent, pipe: agent } = pipe();
    await agent.receive(initialize);
    await agent.receive(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    );
    await agent.receive(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'call',
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} }
      })
    );
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]!)).toMatchObject({
      id: 1,
      result: { protocolVersion: '2025-06-18' }
    });
    const listed = JSON.parse(sent[1]!) as {
      id: unknown;
      result: { structuredContent: { projects: { alias: string }[] } };
    };
    expect(listed.id).toBe('call');
    expect(listed.result.structuredContent.projects[0]!.alias).toBe('block');
  });

  it('refuses unparseable and oversized messages, and goes quiet once closed', async () => {
    const { sent, pipe: agent } = pipe();
    await agent.receive('{not json');
    await agent.receive(`"${'x'.repeat(5000)}"`);
    expect(
      sent.map(
        (message) =>
          (JSON.parse(message) as { error: { code: number } }).error.code
      )
    ).toEqual([JSON_RPC_PARSE_ERROR, JSON_RPC_INVALID_REQUEST]);
    agent.close();
    expect(agent.closed).toBe(true);
    await agent.receive(initialize);
    expect(sent).toHaveLength(2);
  });
});

describe('MCP session', () => {
  const session = () =>
    new McpSession({
      api: api().api,
      serverInfo: { name: 'openzcad', version: 'test' },
      instructions: 'Use the tools.'
    });

  it('negotiates the protocol revision', async () => {
    const known = await session().handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} }
    });
    expect(known?.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'openzcad' },
      instructions: 'Use the tools.'
    });
    const unknown = await session().handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01' }
    });
    expect(unknown?.result).toMatchObject({ protocolVersion: '2025-11-25' });
  });

  it('serves no tools before initialize', async () => {
    const response = await session().handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list'
    });
    expect(response?.error?.code).toBe(JSON_RPC_INVALID_REQUEST);
  });

  it('lists and calls tools after initialize', async () => {
    const mcp = session();
    await mcp.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    });
    expect(
      await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })
    ).toBeNull();
    expect(mcp.ready).toBe(true);
    const list = await mcp.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list'
    });
    expect(
      (list?.result as { tools: { name: string }[] }).tools.map((t) => t.name)
    ).toContain('apply_patch');
    const call = await mcp.handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_projects', arguments: {} }
    });
    expect(call?.result).toMatchObject({ isError: false });
    const unknownTool = await mcp.handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'rm_rf', arguments: {} }
    });
    expect(unknownTool?.error?.code).toBe(JSON_RPC_INVALID_PARAMS);
    const unknownMethod = await mcp.handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/list'
    });
    expect(unknownMethod?.error?.code).toBe(JSON_RPC_METHOD_NOT_FOUND);
  });

  it('refuses malformed messages and batches', async () => {
    const mcp = session();
    expect((await mcp.handle([]))?.error?.code).toBe(JSON_RPC_INVALID_REQUEST);
    expect(
      (await mcp.handle({ jsonrpc: '1.0', id: 1, method: 'ping' }))?.error?.code
    ).toBe(JSON_RPC_INVALID_REQUEST);
    expect(
      (await mcp.handle({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' }))
        ?.error?.code
    ).toBe(JSON_RPC_INVALID_REQUEST);
    expect(
      await mcp.handle({ jsonrpc: '2.0', id: 'p', method: 'ping' })
    ).toEqual({ jsonrpc: '2.0', id: 'p', result: {} });
  });
});

describe('MCP line transport', () => {
  it('frames lines across chunks and skips an oversized line', () => {
    const lines: string[] = [];
    let oversized = 0;
    const framer = new LineFramer(
      16,
      (line) => lines.push(line),
      () => (oversized += 1)
    );
    framer.push('{"a":');
    framer.push('1}\r\n{"b":2}\n');
    framer.push('x'.repeat(10));
    framer.push('y'.repeat(10));
    framer.push('z\n{"c":3}\n');
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
    expect(oversized).toBe(1);
  });

  it('answers parse errors and serves requests over a stream', async () => {
    const written: string[] = [];
    async function* input() {
      yield '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n';
      yield 'not json\n';
      yield '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}';
    }
    await serveMcpLines(
      input(),
      (line) => written.push(line),
      new McpSession({
        api: api().api,
        serverInfo: { name: 'openzcad', version: 'test' }
      })
    );
    const responses = written.map(
      (line) =>
        JSON.parse(line) as {
          id: number | null;
          error?: { code: number };
          result?: { isError: boolean };
        }
    );
    expect(written.every((line) => line.endsWith('\n'))).toBe(true);
    expect(responses.find((r) => r.id === null)?.error?.code).toBe(
      JSON_RPC_PARSE_ERROR
    );
    expect(responses.find((r) => r.id === 2)?.result?.isError).toBe(false);
  });
});

/** The open workspace's own surface, without an app. */
class FakeLive implements AgentLiveWorkspace {
  image = { width: 800, height: 600, png: new Uint8Array([137, 80, 78, 71]) };
  maxEdges: number[] = [];
  sheet: ReturnType<AgentLiveWorkspace['drawing']> = null;
  undos = 0;
  async selection() {
    return {
      version: 1,
      selection: {
        featureIds: [],
        bodyIds: ['body_1'],
        topologies: [
          {
            bodyId: 'body_1',
            kind: 'edge' as const,
            topologyId: 'edge:3',
            hash: 1234
          }
        ]
      }
    };
  }
  async viewImage(_project: string, maxEdge: number) {
    this.maxEdges.push(maxEdge);
    return { version: 1, ...this.image };
  }
  drawing() {
    return this.sheet;
  }
  async undoAgentChange() {
    this.undos += 1;
    return {
      previousVersion: 3,
      version: 4,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    };
  }
}

describe('agent API live-only tools (L21)', () => {
  const liveNames = LIVE_AGENT_TOOL_DEFINITIONS.map((tool) => tool.name);

  it('keeps the file server’s list free of them', async () => {
    const { api: file } = api();
    const names = file.tools().map((tool) => tool.name);
    for (const name of liveNames) {
      expect(names).not.toContain(name);
      expect(file.knows(name)).toBe(false);
    }
    await expect(
      file.call('get_selection', { project: 'block' })
    ).rejects.toThrow('Unknown tool');
  });

  it('keeps the file server’s answer to an out-of-scope history-text tool', async () => {
    const { api: read } = api({ scope: 'read' });
    const session = new McpSession({
      api: read,
      serverInfo: { name: 'test', version: '0' }
    });
    await session.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    });
    const answer = await session.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'apply_history_text',
        arguments: { project: 'block', expectedVersion: 1, text: 'x' }
      }
    });
    expect(answer?.error?.code).toBe(JSON_RPC_INVALID_PARAMS);
  });

  it('answers a live session’s out-of-scope history-text tool with a scope refusal', async () => {
    const { api: read } = api({ scope: 'read', live: new FakeLive() });
    expect(read.knows('apply_history_text')).toBe(true);
    const session = new McpSession({
      api: read,
      serverInfo: { name: 'test', version: '0' }
    });
    await session.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    });
    const answer = await session.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'apply_history_text',
        arguments: { project: 'block', expectedVersion: 1, text: 'x' }
      }
    });
    expect(answer?.error).toBeUndefined();
    expect((answer?.result as AgentToolResult).structuredContent).toMatchObject(
      { ok: false, error: 'scope' }
    );
  });

  it('lists them by scope, with their annotations', () => {
    const live = new FakeLive();
    const listed = (scope: 'read' | 'preflight' | 'edit') =>
      api({ live, scope })
        .api.tools()
        .map((tool) => tool.name)
        .filter((name) => liveNames.includes(name));
    expect(listed('read')).toEqual(['get_selection', 'get_view_image']);
    expect(listed('preflight')).toEqual(['get_selection', 'get_view_image']);
    expect(listed('edit')).toEqual([
      'get_selection',
      'get_view_image',
      'undo_agent_change'
    ]);
    const byName = Object.fromEntries(
      LIVE_AGENT_TOOL_DEFINITIONS.map((tool) => [tool.name, tool])
    );
    for (const name of ['get_selection', 'get_view_image'])
      expect(byName[name]).toMatchObject({
        scope: 'read',
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      });
    expect(byName.undo_agent_change).toMatchObject({
      scope: 'edit',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    });
  });

  it('refuses undo_agent_change outside the edit scope, also over MCP', async () => {
    const live = new FakeLive();
    const { api: preflight } = api({ live, scope: 'preflight' });
    expect(
      parsed(await preflight.call('undo_agent_change', { project: 'block' }))
    ).toMatchObject({ ok: false, error: 'scope' });
    const session = new McpSession({
      api: preflight,
      serverInfo: { name: 'test', version: '0' }
    });
    await session.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    });
    const answer = await session.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'undo_agent_change', arguments: { project: 'block' } }
    });
    // A known tool outside the grant is a scope refusal, not an unknown one.
    expect(answer?.error).toBeUndefined();
    expect((answer?.result as AgentToolResult).structuredContent).toMatchObject(
      { error: 'scope' }
    );
    expect(live.undos).toBe(0);
  });

  it('answers the selection and undoes through the live workspace', async () => {
    const live = new FakeLive();
    const { api: edit } = api({ live });
    expect(
      parsed(await edit.call('get_selection', { project: 'block' }))
    ).toMatchObject({
      version: 1,
      selection: { topologies: [{ kind: 'edge', hash: 1234 }] }
    });
    expect(
      parsed(await edit.call('undo_agent_change', { project: 'block' }))
    ).toMatchObject({
      ok: true,
      undone: true,
      previousVersion: 3,
      version: 4,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    });
  });

  it('returns the view as MCP image content within its bounds', async () => {
    const live = new FakeLive();
    const { api: read } = api({ live, scope: 'read' });
    const result = await read.call('get_view_image', { project: 'block' });
    expect(result.isError).toBe(false);
    expect(result.content[0]).toEqual({
      type: 'image',
      data: Buffer.from(live.image.png).toString('base64'),
      mimeType: 'image/png'
    });
    expect(result.structuredContent).toEqual({
      version: 1,
      width: 800,
      height: 600,
      bytes: 4,
      mimeType: 'image/png'
    });
    expect(live.maxEdges).toEqual([MAX_VIEW_IMAGE_EDGE]);
    expect(MAX_VIEW_IMAGE_EDGE).toBe(1024);
  });

  it('refuses a view image over the byte or edge bound', async () => {
    const live = new FakeLive();
    const { api: read } = api({
      live,
      scope: 'read',
      limits: { readBurst: 3 }
    });
    live.image = {
      width: 1024,
      height: 768,
      png: new Uint8Array(MAX_VIEW_IMAGE_BYTES + 1)
    };
    const heavy = await read.call('get_view_image', { project: 'block' });
    expect(parsed(heavy)).toMatchObject({ ok: false, error: 'too_large' });
    expect(heavy.content.some((item) => item.type === 'image')).toBe(false);
    live.image = { width: 1025, height: 10, png: new Uint8Array(8) };
    expect(
      parsed(await read.call('get_view_image', { project: 'block' }))
    ).toMatchObject({ ok: false, error: 'too_large' });
    live.image = {
      width: 1024,
      height: 1024,
      png: new Uint8Array(MAX_VIEW_IMAGE_BYTES)
    };
    expect(
      (await read.call('get_view_image', { project: 'block' })).isError
    ).toBe(false);
  });

  it('encodes base64 as Buffer does', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 10_000]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 11) & 255);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });

  const removeNotes = {
    proposalId: 'x',
    summary: 'Remove notes',
    assumptions: [],
    operations: [
      {
        kind: 'remove_drawing_annotations',
        sheetId: 'sheet_1',
        annotationIds: ['a']
      }
    ]
  };

  it('refuses drawing operations while the user is not in Draw with a sheet open', async () => {
    const live = new FakeLive();
    const { api: edit, workspace } = api({ live });
    let checked = 0;
    const { api: counted } = api({
      live,
      workspace,
      preflight: async (...args) => {
        checked += 1;
        return commandPreflight(...args);
      }
    });
    for (const server of [edit, counted]) {
      const result = parsed(
        await server.call('preflight_patch', {
          project: 'block',
          proposal: removeNotes
        })
      );
      expect(result).toMatchObject({ ok: false, error: 'refused' });
      expect(String(result.message)).toContain('open in Draw');
    }
    expect(checked).toBe(0);
    expect(workspace.commits).toHaveLength(0);
  });

  it('validates drawing operations against the open sheet and reports it', async () => {
    const live = new FakeLive();
    live.sheet = {
      sheetId: 'sheet_1',
      name: 'Sheet 1',
      units: 'mm',
      ready: true,
      scale: '1:1',
      paperMm: { width: 420, height: 297 },
      views: [],
      annotations: [
        {
          annotationId: 'a',
          kind: 'note',
          viewId: null,
          edgeRefs: [],
          value: null,
          label: 'NOTE',
          broken: null
        }
      ]
    };
    let seen: unknown;
    const { api: edit } = api({
      live,
      preflight: async (base, proposal) => {
        seen = proposal.operations;
        return {
          commands: [],
          candidate: base,
          targets: [],
          sheet: {
            sheetId: 'sheet_1',
            annotationsBefore: 1,
            annotationsAfter: 0,
            leftOut: []
          }
        };
      }
    });
    const digest = parsed(await edit.call('get_digest', { project: 'block' }));
    expect(digest.digest).toMatchObject({ drawing: { sheetId: 'sheet_1' } });
    const result = parsed(
      await edit.call('preflight_patch', {
        project: 'block',
        proposal: removeNotes
      })
    );
    expect(seen).toEqual(removeNotes.operations);
    expect(result).toMatchObject({
      ok: true,
      applied: false,
      bodies: [],
      sheet: { sheetId: 'sheet_1', annotationsBefore: 1, annotationsAfter: 0 }
    });
    // An annotation the sheet lacks fails validation against it.
    expect(
      parsed(
        await edit.call('preflight_patch', {
          project: 'block',
          proposal: {
            ...removeNotes,
            operations: [{ ...removeNotes.operations[0], annotationIds: ['z'] }]
          }
        })
      )
    ).toMatchObject({ ok: false, error: 'invalid' });
  });
});
