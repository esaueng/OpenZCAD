import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_PATCH_UNDO_LABEL } from '@openzcad/agent-api';
import type { CadDigestDrawing } from '@openzcad/ai-contracts';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  findDrawingSheet
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import { connectInProcessAgent } from '../apps/web/src/lib/agent/inProcessAgentPipe';
import type {
  LiveAgentCheck,
  LiveAgentHost
} from '../apps/web/src/lib/agent/liveAgentWorkspace';
import {
  drawingAssistantDigest,
  type DrawingAssistantSource
} from '../apps/web/src/lib/drawing/assistantContext';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';

/**
 * L21 slice B6: a live agent's drawing-sheet proposal is checked against
 * the sheet open in Draw (`preflightDrawingPatch`, as the assistant's own),
 * shown on it, applied as one "Apply agent patch" step and undone with
 * `undo_agent_change` — on a sheet drawn from the exact kernel.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_live' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;

/** A box on a one-view sheet, open in Draw in a fake tab. */
async function drawingTab() {
  const plate = addPrimitiveFeature(
    createProjectDocument('Plate', toUserId('test')),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 6, depth: 10 }
    }
  );
  const bodies = (await adapter.syncDocument(plate)).bodyRepresentations;
  const bodyId = plate.bodyOrder[0]!;
  const sheet: DrawingSheet = {
    sheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 2, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: [
      {
        viewId: frontId,
        orientation: 'front',
        bodyIds: [bodyId],
        centerMm: { x: 120, y: 150 },
        hiddenLines: false
      }
    ]
  };
  const manager = new CommandManager(plate);
  manager.execute(commandFactories.addDrawingSheet({ sheet }));
  const views = [
    {
      view: sheet.views[0]!,
      projection: projectView({
        orientation: 'front',
        hiddenLines: false,
        bodies: [projectionBodyInput(bodies[bodyId]!)!]
      })
    }
  ];
  const tab = {
    manager,
    inDraw: true,
    previews: [] as LiveAgentCheck[],
    undos: 0
  };
  const source = (): DrawingAssistantSource => ({
    sheetId,
    ready: true,
    bodies,
    units: tab.manager.document.units,
    digest: () =>
      drawingAssistantDigest({
        sheet: findDrawingSheet(tab.manager.document, sheetId)!,
        views,
        bodies,
        units: tab.manager.document.units,
        ready: true
      })
  });
  const host: LiveAgentHost = {
    document: () => tab.manager.document,
    projectEpoch: () => 1,
    consentRequired: () => false,
    userBusy: () => null,
    // In Draw the model is locked and sheets are not.
    editRefusal: (drawing) =>
      drawing ? null : 'Draw mode edits drawing sheets only',
    selection: () => ({ featureIds: [], bodyIds: [], topologies: [] }),
    viewport: () => null,
    drawingSource: () => (tab.inDraw ? source() : null),
    undo(expected) {
      if (tab.manager.document !== expected) return 'conflict';
      tab.undos += 1;
      tab.manager.undo();
      return null;
    },
    // get_digest derives the model; a sheet edit never does.
    derive: (document) => adapter.syncDocument(document),
    preflight: async () => {
      throw new Error('A sheet edit never runs the model preflight.');
    },
    async preview(_proposal, check) {
      const checked = await check();
      if (!checked) return { ok: false, reason: 'Withdrawn.' };
      tab.previews.push(checked);
      return { ok: true };
    },
    // The app's sheet Apply for an agent: its checked commands, on the
    // very document they were checked on.
    async apply({ base, commands, label }) {
      if (tab.manager.document !== base) return false;
      tab.manager.runTransaction(label, commands);
      return true;
    }
  };
  return { tab, host };
}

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
  return (
    JSON.parse(answer!) as {
      result: { structuredContent: Record<string, unknown> };
    }
  ).result.structuredContent;
}

async function connect(host: LiveAgentHost) {
  const agent = connectInProcessAgent({
    host,
    scope: 'edit',
    gestureTarget: new EventTarget()
  });
  await agent.request(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' }
    })
  );
  return agent;
}

/** A dimension on the front view's widest level edge. */
function widthDimension(drawing: CadDigestDrawing) {
  const edge = drawing.views[0]!.edges.find(
    (candidate) =>
      candidate.curve === 'line' &&
      candidate.ends![0][1] === candidate.ends![1][1] &&
      candidate.ends![0][1] > 0
  )!;
  return {
    proposalId: 'dimension_width',
    summary: 'Dimension the width',
    assumptions: [],
    operations: [
      {
        kind: 'add_drawing_annotations',
        sheetId,
        annotations: [
          {
            annotationKind: 'linear',
            viewId: frontId,
            direction: 'horizontal',
            from: { edgeRef: edge.ref, anchor: 'first' },
            to: { edgeRef: edge.ref, anchor: 'second' },
            edgeRefs: [],
            text: null,
            placementMm: { x: 0, y: 14 },
            decimals: null
          }
        ]
      }
    ]
  };
}

const annotationsOf = (document: ProjectDocument) =>
  findDrawingSheet(document, sheetId)?.annotations?.length ?? 0;

describe('live agent drawing operations (L21 B6)', () => {
  it('previews, applies and undoes a sheet edit the user has open in Draw', async () => {
    const { tab, host } = await drawingTab();
    const agent = await connect(host);
    const digest = (await call(agent, 'get_digest', { project: 'open' })) as {
      version: number;
      digest: { drawing?: CadDigestDrawing };
    };
    expect(digest.digest.drawing).toMatchObject({ sheetId, ready: true });
    const proposal = widthDimension(digest.digest.drawing!);

    const checked = await call(agent, 'preflight_patch', {
      project: 'open',
      expectedVersion: digest.version,
      proposal
    });
    expect(checked).toMatchObject({
      ok: true,
      applied: false,
      bodies: [],
      sheet: { sheetId, annotationsBefore: 0, annotationsAfter: 1 }
    });
    expect(tab.previews).toHaveLength(1);
    expect(tab.previews[0]!.drawing!.sheet.annotations).toHaveLength(1);
    expect(annotationsOf(tab.manager.document)).toBe(0);

    const applied = await call(agent, 'apply_patch', {
      project: 'open',
      expectedVersion: digest.version,
      proposal
    });
    expect(applied).toMatchObject({
      ok: true,
      applied: true,
      undoLabel: AGENT_PATCH_UNDO_LABEL
    });
    expect(annotationsOf(tab.manager.document)).toBe(1);
    expect(tab.manager.undoLabel).toBe(AGENT_PATCH_UNDO_LABEL);

    expect(
      await call(agent, 'undo_agent_change', { project: 'open' })
    ).toMatchObject({ ok: true, undone: true });
    expect(annotationsOf(tab.manager.document)).toBe(0);
    expect(tab.undos).toBe(1);
  });

  it('refuses once the user leaves Draw, before checking or applying', async () => {
    const { tab, host } = await drawingTab();
    const agent = await connect(host);
    const digest = (await call(agent, 'get_digest', { project: 'open' })) as {
      version: number;
      digest: { drawing?: CadDigestDrawing };
    };
    const proposal = widthDimension(digest.digest.drawing!);
    tab.inDraw = false;
    const before = tab.manager.document;
    const refused = await call(agent, 'apply_patch', {
      project: 'open',
      expectedVersion: digest.version,
      proposal
    });
    expect(refused).toMatchObject({ ok: false, error: 'refused' });
    expect(refused.message).toMatch(/open in Draw/);
    expect(tab.previews).toHaveLength(0);
    expect(tab.manager.document).toBe(before);
    // Out of Draw the digest no longer offers the sheet.
    expect(
      (
        (await call(agent, 'get_digest', { project: 'open' })) as {
          digest: { drawing?: unknown };
        }
      ).digest.drawing
    ).toBeUndefined();
  });
});
