import { describe, expect, it } from 'vitest';
import { AGENT_PATCH_UNDO_LABEL } from '@openzcad/agent-api';
import { CommandManager, commandsForCadPatch } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type ExactDerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import { connectInProcessAgent } from './inProcessAgentPipe';
import {
  LIVE_AGENT_RETRY_AFTER_MS,
  LIVE_PROJECT_ALIAS,
  type LiveAgentHost
} from './liveAgentWorkspace';

function boxDocument(name = 'Block'): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument(name, toUserId('user_live_agent')),
    {
      name,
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

const width = (document: ProjectDocument) =>
  (
    listFeaturesInOrder(document)[0]!.data as unknown as {
      dimensions: { width: number };
    }
  ).dimensions.width;

/**
 * A tab's workspace without the app: a command manager for the open
 * project, and switches for the user's state.
 */
function fakeTab(document = boxDocument()) {
  const tab = {
    manager: new CommandManager(document) as CommandManager | null,
    epoch: 1,
    busy: null as string | null,
    refusal: null as string | null,
    previews: [] as ProjectDocument[],
    applies: 0,
    /** Checks the workspace discarded; the app shows nothing for them. */
    discarded: 0,
    /** Refusals the app's preview path showed the user. */
    refusals: [] as string[]
  };
  const host: LiveAgentHost = {
    document: () => tab.manager?.document ?? null,
    projectEpoch: () => tab.epoch,
    userBusy: () => tab.busy,
    editRefusal: () => tab.refusal,
    derive: async () => emptyDerived(),
    async preflight(base, proposal, derive) {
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
    },
    // The app's preview path: a discarded check (null) changes nothing it
    // shows; a refusal clears the preview and is shown as the status.
    async preview(_proposal, check) {
      try {
        const checked = await check();
        if (!checked) {
          tab.discarded += 1;
          return { ok: false, reason: 'The agent withdrew this check.' };
        }
        tab.previews.push(checked.candidate);
        return { ok: true };
      } catch (error) {
        tab.refusals.push((error as Error).message);
        return { ok: false, reason: (error as Error).message };
      }
    },
    async apply({ base, commands, label }) {
      tab.applies += 1;
      // The app's own guards: the edit refusal and the exact version fence.
      if (tab.refusal || tab.manager?.document !== base) return false;
      tab.manager.runTransaction(label, commands);
      return true;
    }
  };
  return { tab, host };
}

interface Answer {
  result: {
    structuredContent: Record<string, unknown>;
    serverInfo?: { name: string };
    tools?: { name: string }[];
  };
}
const answerOf = (text: string | null) => JSON.parse(text!) as Answer;

let nextId = 1;
async function call(
  agent: ReturnType<typeof connectInProcessAgent>,
  name: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const answer = await agent.request(
    JSON.stringify({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  );
  return answerOf(answer).result.structuredContent;
}

async function connect(
  host: LiveAgentHost,
  scope: 'read' | 'preflight' | 'edit' = 'edit',
  gestureTarget: EventTarget = new EventTarget()
) {
  const agent = connectInProcessAgent({ host, scope, gestureTarget });
  const initialized = answerOf(
    await agent.request(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' }
      })
    )
  );
  expect(initialized.result.serverInfo?.name).toBe('openzcad-live');
  return agent;
}

function widthProposal(document: ProjectDocument, value: number) {
  return {
    proposalId: 'widen',
    summary: `Make the block ${value} wide`,
    assumptions: [],
    operations: [
      {
        kind: 'set_feature_dimension',
        featureId: listFeaturesInOrder(document)[0]!.featureId,
        field: 'width',
        value
      }
    ]
  };
}

describe('LiveAgentWorkspace', () => {
  it('lists only the open project and refuses any other', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host, 'read');
    const listed = await call(agent, 'list_projects');
    expect(listed).toMatchObject({
      scope: 'read',
      projects: [
        {
          alias: LIVE_PROJECT_ALIAS,
          projectId: tab.manager!.document.projectId,
          name: 'Block'
        }
      ]
    });
    expect(listed.projects).toHaveLength(1);
    expect(
      await call(agent, 'get_document', { project: 'some-other-project' })
    ).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('previews a preflight and applies one undoable step through the app', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const checked = await call(agent, 'preflight_patch', {
      project: LIVE_PROJECT_ALIAS,
      proposal: widthProposal(before, 60)
    });
    expect(checked).toMatchObject({ ok: true, applied: false });
    expect(tab.previews.map(width)).toEqual([60]);
    expect(tab.manager!.document).toBe(before);

    const applied = await call(agent, 'apply_patch', {
      project: LIVE_PROJECT_ALIAS,
      expectedVersion: before.version,
      proposal: widthProposal(before, 60)
    });
    expect(applied).toMatchObject({
      ok: true,
      applied: true,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    });
    const after = tab.manager!.document;
    expect(width(after)).toBe(60);
    expect(after.editHistory!.entries.at(-1)!.label).toBe(
      AGENT_PATCH_UNDO_LABEL
    );
    expect(after.editHistory!.cursor).toBe(
      (before.editHistory?.cursor ?? 0) + 1
    );
    expect(width(tab.manager!.undo())).toBe(40);
  });

  it('pauses for good once another project opens', async () => {
    const { host, tab } = fakeTab();
    const original = tab.manager;
    const agent = await connect(host);
    expect(await call(agent, 'list_projects')).toMatchObject({
      projects: [{ alias: LIVE_PROJECT_ALIAS }]
    });
    tab.manager = new CommandManager(boxDocument('Other'));
    tab.epoch += 1;
    expect(await call(agent, 'list_projects')).toMatchObject({
      ok: false,
      error: 'paused'
    });
    // Opening the first project again does not resume the session.
    tab.manager = original;
    tab.epoch += 1;
    expect(
      await call(agent, 'get_digest', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'paused' });
    expect(agent.session.workspace.isPaused).toBe(true);
  });

  it('pauses when the project changes and returns between calls', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    tab.epoch += 2;
    expect(
      await call(agent, 'get_document', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'paused' });
  });

  it('answers busy while the user works, and retries succeed afterwards', async () => {
    const { host, tab } = fakeTab();
    const gestures = new EventTarget();
    const agent = await connect(host, 'edit', gestures);
    tab.busy = 'The user has a tool open.';
    const refused = await call(agent, 'get_digest', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(refused).toMatchObject({
      ok: false,
      error: 'busy',
      retryAfterMs: LIVE_AGENT_RETRY_AFTER_MS
    });
    expect(refused.message).toMatch(/tool open/);
    tab.busy = null;

    const pointer = (type: string) =>
      Object.assign(new Event(type), { pointerId: 7 });
    gestures.dispatchEvent(pointer('pointerdown'));
    expect(
      await call(agent, 'get_digest', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'busy' });
    gestures.dispatchEvent(pointer('pointerup'));
    expect(
      await call(agent, 'get_digest', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ version: tab.manager!.document.version });
  });

  it('refuses an apply the user started working during, before it commits', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      tab.busy = 'The user is editing in the viewport.';
      return result;
    };
    expect(
      await call(agent, 'apply_patch', {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'busy' });
    expect(tab.applies).toBe(0);
    expect(tab.manager!.document).toBe(before);
  });

  it('keeps the scope the tab granted', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host, 'read');
    const listed = answerOf(
      await agent.request(
        JSON.stringify({ jsonrpc: '2.0', id: 'tools', method: 'tools/list' })
      )
    );
    const names = listed.result.tools!.map((tool) => tool.name);
    expect(names).toContain('get_digest');
    expect(names).not.toContain('preflight_patch');
    expect(names).not.toContain('apply_patch');
    const before = tab.manager!.document;
    expect(
      await call(agent, 'apply_patch', {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'scope' });
    expect(tab.previews).toHaveLength(0);
    expect(tab.manager!.document).toBe(before);
  });

  it('refuses to apply for a viewer, with the app’s reason', async () => {
    const { host, tab } = fakeTab();
    tab.refusal = 'This shared project is read-only';
    const agent = await connect(host);
    const before = tab.manager!.document;
    // A viewer may still read and preview.
    expect(
      await call(agent, 'preflight_patch', {
        project: LIVE_PROJECT_ALIAS,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: true, applied: false });
    const refused = await call(agent, 'apply_patch', {
      project: LIVE_PROJECT_ALIAS,
      expectedVersion: before.version,
      proposal: widthProposal(before, 60)
    });
    expect(refused).toMatchObject({ ok: false, error: 'refused' });
    expect(refused.message).toMatch(/This shared project is read-only/);
    expect(tab.applies).toBe(0);
    expect(tab.manager!.document).toBe(before);
  });

  it('never commits a call still in flight when the session closes', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      await held;
      return result;
    };
    const pending = agent.request(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'late',
        method: 'tools/call',
        params: {
          name: 'apply_patch',
          arguments: {
            project: LIVE_PROJECT_ALIAS,
            expectedVersion: before.version,
            proposal: widthProposal(before, 60)
          }
        }
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    agent.close();
    release();
    expect(await pending).toBeNull();
    expect(tab.applies).toBe(0);
    expect(tab.manager!.document).toBe(before);
    expect(agent.session.workspace.isPaused).toBe(true);
  });

  it('shows nothing for a check that finishes after the session closed', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      await held;
      return result;
    };
    const pending = agent.request(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'closed-preview',
        method: 'tools/call',
        params: {
          name: 'preflight_patch',
          arguments: {
            project: LIVE_PROJECT_ALIAS,
            proposal: widthProposal(before, 60)
          }
        }
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    agent.close();
    release();
    expect(await pending).toBeNull();
    expect(tab.previews).toHaveLength(0);
    expect(tab.discarded).toBe(1);
  });

  it('shows no refusal for a check that fails after the session closed', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    host.preflight = async () => {
      await held;
      throw new Error('Feature "Block": the exact rebuild warned.');
    };
    const pending = agent.request(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'closed-refusal',
        method: 'tools/call',
        params: {
          name: 'preflight_patch',
          arguments: {
            project: LIVE_PROJECT_ALIAS,
            proposal: widthProposal(before, 60)
          }
        }
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    agent.close();
    release();
    expect(await pending).toBeNull();
    expect(tab.refusals).toEqual([]);
    expect(tab.discarded).toBe(1);
  });

  it('discards a late rejection that is not an Error, keeping paused', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    host.preflight = async () => {
      await held;
      // A value String() cannot even convert.
      throw Object.create(null) as Error;
    };
    const pending = call(agent, 'preflight_patch', {
      project: LIVE_PROJECT_ALIAS,
      proposal: widthProposal(tab.manager!.document, 60)
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    tab.epoch += 1;
    release();
    expect(await pending).toMatchObject({ ok: false, error: 'paused' });
    expect(tab.refusals).toEqual([]);
    expect(tab.discarded).toBe(1);
  });

  it('still shows a refusal for a live session', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    host.preflight = async () => {
      throw new Error('Feature "Block": the exact rebuild warned.');
    };
    const refused = await call(agent, 'preflight_patch', {
      project: LIVE_PROJECT_ALIAS,
      proposal: widthProposal(tab.manager!.document, 60)
    });
    expect(refused).toMatchObject({ ok: false, error: 'refused' });
    expect(tab.refusals).toEqual([
      'Feature "Block": the exact rebuild warned.'
    ]);
    expect(tab.discarded).toBe(0);
  });

  it('shows nothing for a check that finishes after the user started working', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      tab.busy = 'The user is previewing a saved version.';
      return result;
    };
    expect(
      await call(agent, 'preflight_patch', {
        project: LIVE_PROJECT_ALIAS,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'busy' });
    expect(tab.previews).toHaveLength(0);
    expect(tab.discarded).toBe(1);
  });

  it('keeps a preflight across a rebuild that only attaches derived state', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      tab.manager!.commitDerivedState(emptyDerived());
      return result;
    };
    expect(
      await call(agent, 'preflight_patch', {
        project: LIVE_PROJECT_ALIAS,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: true, applied: false });
    expect(tab.manager!.document).not.toBe(before);
    expect(tab.previews.map(width)).toEqual([60]);
  });

  it('refuses a preflight whose model was replaced while it was loading', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const derive = host.derive;
    let replaced = false;
    host.derive = async (...args) => {
      // The first derivation is the digest base; the copy lands meanwhile.
      if (!replaced) {
        replaced = true;
        tab.manager = new CommandManager({
          ...before,
          nodes: { ...before.nodes }
        });
      }
      return derive(...args);
    };
    expect(
      await call(agent, 'preflight_patch', {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.previews).toHaveLength(0);
  });

  it('answers paused before naming any project once paused', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    tab.epoch += 1;
    expect(
      await call(agent, 'get_document', { project: 'some-other-project' })
    ).toMatchObject({ ok: false, error: 'paused' });
  });

  it('refuses a preflight whose document was replaced at the same version', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      // An adopted copy: same project and version, another model.
      tab.manager = new CommandManager({
        ...before,
        nodes: { ...before.nodes }
      });
      return result;
    };
    expect(
      await call(agent, 'preflight_patch', {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'conflict' });
  });

  it('reports a conflict when the document moved after it was loaded', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    const preflight = host.preflight;
    host.preflight = async (...args) => {
      const result = await preflight(...args);
      // The user's own edit lands while the agent's check runs.
      tab.manager!.runTransaction('User edit', []);
      tab.manager!.commitDerivedState(emptyDerived());
      return result;
    };
    expect(
      await call(agent, 'apply_patch', {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: widthProposal(before, 60)
      })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.applies).toBe(0);
    expect(width(tab.manager!.document)).toBe(40);
  });
});
