import { describe, expect, it } from 'vitest';
import { AGENT_PATCH_UNDO_LABEL } from '@openzcad/agent-api';
import { parseCadPatchProposal } from '@openzcad/ai-contracts';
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
import type {
  ViewportImageRequest,
  ViewportImageSource
} from '../../components/viewer/viewportImage';
import type { DrawingAssistantSource } from '../drawing/assistantContext';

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
    refusals: [] as string[],
    /** Sheet edits answer to their own guard (Draw allows them). */
    drawingRefusal: null as string | null,
    selection: { featureIds: [], bodyIds: [], topologies: [] } as ReturnType<
      LiveAgentHost['selection']
    >,
    viewport: null as ViewportImageSource | null,
    drawing: null as DrawingAssistantSource | null,
    /** A failed edit the user set aside: History's newest row. */
    parked: false,
    undos: 0
  };
  const host: LiveAgentHost = {
    document: () => tab.manager?.document ?? null,
    projectEpoch: () => tab.epoch,
    consentRequired: () => false,
    userBusy: () => tab.busy,
    editRefusal: (drawing) => (drawing ? tab.drawingRefusal : tab.refusal),
    selection: () => tab.selection,
    viewport: () => tab.viewport,
    drawingSource: () => tab.drawing,
    // The app's Undo: only on the very document the agent read, never past
    // a parked refusal, and under the edit guard.
    undo(expected) {
      if (tab.manager?.document !== expected || tab.parked) return 'conflict';
      if (tab.refusal) return 'refused';
      tab.undos += 1;
      tab.manager.undo();
      return null;
    },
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

/** A viewer capture that records what it was asked to draw. */
function fakeViewport(width: number, height: number) {
  const requests: ViewportImageRequest[] = [];
  const viewport: ViewportImageSource = {
    capture(request) {
      requests.push(request);
      return {
        width: request.width,
        height: request.height,
        rgba: new Uint8Array(request.width * request.height * 4).fill(200)
      };
    },
    viewSize: () => ({ width, height }),
    maxSide: 8192,
    motionView: () => null
  };
  return { viewport, requests };
}

async function applyWidth(
  agent: ReturnType<typeof connectInProcessAgent>,
  document: ProjectDocument,
  value: number
) {
  return call(agent, 'apply_patch', {
    project: LIVE_PROJECT_ALIAS,
    expectedVersion: document.version,
    proposal: widthProposal(document, value)
  });
}

describe('LiveAgentWorkspace live-only tools (L21 B6)', () => {
  it('lists them only to a live session, by the scope the tab granted', async () => {
    const { host } = fakeTab();
    const names = async (scope: 'read' | 'edit') => {
      const agent = await connect(host, scope);
      const listed = answerOf(
        await agent.request(
          JSON.stringify({ jsonrpc: '2.0', id: 'tools', method: 'tools/list' })
        )
      );
      return listed.result.tools!.map((tool) => tool.name);
    };
    const read = await names('read');
    expect(read).toEqual(
      expect.arrayContaining(['get_selection', 'get_view_image'])
    );
    expect(read).not.toContain('undo_agent_change');
    expect(await names('edit')).toContain('undo_agent_change');
  });

  it('answers the selection as the digest names it', async () => {
    const { host, tab } = fakeTab();
    const bodyId = tab.manager!.document.bodyOrder[0]!;
    tab.selection = {
      featureIds: [],
      bodyIds: [],
      topologies: [
        { bodyId, kind: 'edge', topologyId: 'edge:4', hash: 77 },
        { bodyId, kind: 'edge', topologyId: 'edge:9', hash: 78 }
      ]
    };
    const agent = await connect(host, 'read');
    expect(
      await call(agent, 'get_selection', { project: LIVE_PROJECT_ALIAS })
    ).toEqual({
      version: tab.manager!.document.version,
      selection: {
        featureIds: [],
        bodyIds: [String(bodyId)],
        topologies: [
          {
            bodyId: String(bodyId),
            kind: 'edge',
            topologyId: 'edge:4',
            hash: 77
          },
          {
            bodyId: String(bodyId),
            kind: 'edge',
            topologyId: 'edge:9',
            hash: 78
          }
        ]
      }
    });
    tab.busy = 'The user is editing in the viewport.';
    expect(
      await call(agent, 'get_selection', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'busy' });
    tab.busy = null;
    tab.epoch += 1;
    expect(
      await call(agent, 'get_selection', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'paused' });
  });

  it('draws the view offscreen as a PNG no longer than 1024 px', async () => {
    const { host, tab } = fakeTab();
    const { viewport, requests } = fakeViewport(2400, 1200);
    tab.viewport = viewport;
    const agent = await connect(host, 'read');
    const answer = answerOf(
      await agent.request(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'image',
          method: 'tools/call',
          params: {
            name: 'get_view_image',
            arguments: { project: LIVE_PROJECT_ALIAS }
          }
        })
      )
    ) as unknown as {
      result: {
        content: { type: string; data?: string; mimeType?: string }[];
        structuredContent: Record<string, unknown>;
      };
    };
    expect(requests).toEqual([
      { width: 1024, height: 512, transparent: false, showGrid: false }
    ]);
    expect(answer.result.structuredContent).toMatchObject({
      width: 1024,
      height: 512,
      mimeType: 'image/png'
    });
    const image = answer.result.content[0]!;
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const png = Buffer.from(image.data!, 'base64');
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(512);
    expect(answer.result.structuredContent.bytes).toBe(png.length);
  });

  it('sends no image once the session paused while it was encoded', async () => {
    const { host, tab } = fakeTab();
    const { viewport } = fakeViewport(800, 600);
    const capture = viewport.capture.bind(viewport);
    tab.viewport = {
      ...viewport,
      capture(request) {
        // Another project opens while the picture is encoded.
        tab.epoch += 1;
        return capture(request);
      }
    };
    const agent = await connect(host, 'read');
    expect(
      await call(agent, 'get_view_image', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'paused' });
  });

  it('refuses a view image with no model or no viewport, drawing nothing', async () => {
    const empty = fakeTab(
      createProjectDocument('Empty', toUserId('user_live_agent'))
    );
    const shown = fakeViewport(800, 600);
    empty.tab.viewport = shown.viewport;
    const agent = await connect(empty.host, 'read');
    const noModel = await call(agent, 'get_view_image', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(noModel).toMatchObject({ ok: false, error: 'refused' });
    expect(noModel.message).toMatch(/no model/);

    const { host, tab } = fakeTab();
    const modelAgent = await connect(host, 'read');
    const noViewport = await call(modelAgent, 'get_view_image', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(noViewport).toMatchObject({ ok: false, error: 'refused' });
    expect(noViewport.message).toMatch(/viewport/);
    tab.viewport = fakeViewport(0, 0).viewport;
    expect(
      await call(modelAgent, 'get_view_image', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'refused' });
    tab.viewport = shown.viewport;
    tab.busy = 'The model is rebuilding.';
    expect(
      await call(modelAgent, 'get_view_image', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'busy' });
    expect(shown.requests).toHaveLength(0);
  });

  it('undoes its own newest change through the app, once', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    expect(await applyWidth(agent, before, 60)).toMatchObject({
      applied: true
    });
    const applied = tab.manager!.document;
    const undone = await call(agent, 'undo_agent_change', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(undone).toMatchObject({
      ok: true,
      undone: true,
      previousVersion: applied.version,
      version: tab.manager!.document.version,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    });
    expect(tab.undos).toBe(1);
    expect(width(tab.manager!.document)).toBe(40);
    // Nothing of this session's is left to undo; the user's own steps stay.
    const again = await call(agent, 'undo_agent_change', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(again).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.undos).toBe(1);
  });

  it('still undoes its change after the app normalizes the document', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    // A rebuild's normalization (a topology reference repair after a
    // fillet) adds a revision and a version, but no history step.
    const document = tab.manager!.document;
    tab.manager!.normalize(
      commandsForCadPatch(
        document,
        parseCadPatchProposal(widthProposal(document, 60))
      )[0]!
    );
    expect(tab.manager!.document.version).toBeGreaterThan(document.version);
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: true, undone: true });
    expect(width(tab.manager!.document)).toBe(40);
  });

  it('keeps a change the user took over out of reach after a later one of its own', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    // The user edits after it, then undoes their own edit.
    const document = tab.manager!.document;
    tab.manager!.runTransaction(
      'Edit Block',
      commandsForCadPatch(
        document,
        parseCadPatchProposal(widthProposal(document, 70))
      )
    );
    tab.manager!.undo();
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    // The agent's next change is its own to undo; the first stays the user's.
    await applyWidth(agent, tab.manager!.document, 80);
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: true, undone: true });
    expect(width(tab.manager!.document)).toBe(60);
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(width(tab.manager!.document)).toBe(60);
    expect(tab.undos).toBe(1);
  });

  it('waits to change anything while the user is typing in a field', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    const applied = tab.manager!.document;
    const field = document.createElement('input');
    field.type = 'text';
    document.body.append(field);
    field.focus();
    try {
      expect(await applyWidth(agent, applied, 70)).toMatchObject({
        ok: false,
        error: 'busy'
      });
      expect(
        await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
      ).toMatchObject({ ok: false, error: 'busy' });
      expect(tab.manager!.document).toBe(applied);
      // Reading does not disturb a draft.
      expect(
        await call(agent, 'get_selection', { project: LIVE_PROJECT_ALIAS })
      ).toMatchObject({ version: applied.version });
    } finally {
      field.remove();
    }
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: true });
  });

  it('undoes two of its own changes newest first', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    await applyWidth(agent, tab.manager!.document, 80);
    expect(width(tab.manager!.document)).toBe(80);
    await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS });
    expect(width(tab.manager!.document)).toBe(60);
    await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS });
    expect(width(tab.manager!.document)).toBe(40);
    expect(tab.undos).toBe(2);
  });

  it('refuses with conflict after the user edits, undoes or redoes, and changes nothing', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    // The user's own edit is now the newest step.
    const document = tab.manager!.document;
    tab.manager!.runTransaction(
      'Edit Block',
      commandsForCadPatch(
        document,
        parseCadPatchProposal(widthProposal(document, 70))
      )
    );
    const edited = tab.manager!.document;
    const refused = await call(agent, 'undo_agent_change', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(refused).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.manager!.document).toBe(edited);
    // Undoing the user's step brings the agent's back to the cursor, but
    // the user moved the history since: still theirs.
    tab.manager!.undo();
    const rewound = tab.manager!.document;
    expect(width(rewound)).toBe(60);
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.manager!.document).toBe(rewound);
    expect(tab.undos).toBe(0);
  });

  it('refuses with conflict when the user undid the agent’s change themselves', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    tab.manager!.undo();
    tab.manager!.redo();
    const redone = tab.manager!.document;
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.manager!.document).toBe(redone);
  });

  it('holds undo to the apply rules: scope, role, busy, parked refusal and pause', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    await applyWidth(agent, tab.manager!.document, 60);
    const applied = tab.manager!.document;

    const reader = await connect(host, 'preflight');
    expect(
      await call(reader, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'scope' });

    tab.refusal = 'This shared project is read-only';
    const viewer = await call(agent, 'undo_agent_change', {
      project: LIVE_PROJECT_ALIAS
    });
    expect(viewer).toMatchObject({ ok: false, error: 'refused' });
    expect(viewer.message).toMatch(/read-only/);
    tab.refusal = null;

    tab.busy = 'The user has a tool open.';
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'busy' });
    tab.busy = null;

    tab.parked = true;
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    tab.parked = false;
    expect(tab.manager!.document).toBe(applied);
    expect(tab.undos).toBe(0);

    tab.epoch += 1;
    expect(
      await call(agent, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'paused' });
    expect(tab.manager!.document).toBe(applied);
  });

  it('does not undo another session’s change', async () => {
    const { host, tab } = fakeTab();
    const first = await connect(host);
    const second = await connect(host);
    await applyWidth(first, tab.manager!.document, 60);
    const applied = tab.manager!.document;
    expect(
      await call(second, 'undo_agent_change', { project: LIVE_PROJECT_ALIAS })
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(tab.manager!.document).toBe(applied);
  });

  const removeNote = {
    proposalId: 'drop_note',
    summary: 'Remove the note',
    assumptions: [],
    operations: [
      {
        kind: 'remove_drawing_annotations',
        sheetId: 'dsht_one',
        annotationIds: ['ann_1']
      }
    ]
  };

  it('refuses drawing operations unless the sheet is open in Draw', async () => {
    const { host, tab } = fakeTab();
    const agent = await connect(host);
    const before = tab.manager!.document;
    for (const name of ['preflight_patch', 'apply_patch']) {
      const refused = await call(agent, name, {
        project: LIVE_PROJECT_ALIAS,
        expectedVersion: before.version,
        proposal: removeNote
      });
      expect(refused).toMatchObject({ ok: false, error: 'refused' });
      expect(refused.message).toMatch(/open in Draw/);
    }
    expect(tab.previews).toHaveLength(0);
    expect(tab.refusals).toHaveLength(0);
    expect(tab.applies).toBe(0);
    expect(tab.manager!.document).toBe(before);
  });
});
