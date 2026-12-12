import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCadDocumentDigest,
  parseCadPatchProposal,
  type CadDigestDrawing,
  type CadDigestDrawingEdge
} from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type DrawingAnnotation,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type EdgeTopology,
  type ProjectDocument
} from '@openzcad/shared';
import { projectView } from '../apps/web/src/lib/drawing/projectView';
import { projectionBodyInput } from '../apps/web/src/lib/drawing/sheetSources';
import {
  markBrokenHosts,
  markHiddenLeaders,
  resolveSheetAnnotations
} from '../apps/web/src/lib/drawing/annotations';
import {
  drawingAssistantDigest,
  type DrawingAssistantSource
} from '../apps/web/src/lib/drawing/assistantContext';
import {
  preflightDrawingPatch,
  previewedAutoDimensionCommands,
  scopedAutoDimensions
} from '../apps/web/src/lib/drawing/assistantPreflight';
import { planAutoDimensions } from '../apps/web/src/lib/drawing/autoDimension';
import { auditDrawingDimensions } from '../apps/web/src/lib/drawing/dimensionAudit';

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const sheetId = 'dsht_one' as DrawingSheetId;
const frontId = 'dvw_front' as DrawingViewId;

/** A 20 wide, 10 tall box on a one-view sheet, drawn as Draw would draw it. */
async function drawnPlate() {
  let document = addPrimitiveFeature(
    createProjectDocument('Plate', toUserId('test')),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 6, depth: 10 }
    }
  );
  const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
  const bodyId = document.bodyOrder[0]!;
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
  const base = document;
  const manager = new CommandManager(document);
  manager.execute(commandFactories.addDrawingSheet({ sheet }));
  document = manager.document;
  const projection = projectView({
    orientation: 'front',
    hiddenLines: false,
    bodies: [projectionBodyInput(bodies[bodyId]!)!]
  });
  const views = [{ view: sheet.views[0]!, projection }];
  const source = (doc: ProjectDocument): DrawingAssistantSource => ({
    sheetId,
    ready: true,
    bodies,
    units: doc.units,
    digest: () =>
      drawingAssistantDigest({
        sheet: doc.drawings!.sheets[0]!,
        views,
        bodies,
        units: doc.units,
        ready: true
      }),
    autoDimension: () =>
      planAutoDimensions(doc.drawings!.sheets[0]!, views, bodies, doc.units)
  });
  return { base, document, manager, bodies, bodyId, source, views };
}

// An edge running into the view draws as a point: neither level nor plumb.
const level = (edge: CadDigestDrawingEdge) =>
  edge.curve === 'line' &&
  edge.ends![0][1] === edge.ends![1][1] &&
  edge.ends![0][0] !== edge.ends![1][0];
const plumb = (edge: CadDigestDrawingEdge) =>
  edge.curve === 'line' &&
  edge.ends![0][0] === edge.ends![1][0] &&
  edge.ends![0][1] !== edge.ends![1][1];

/** The top edge and the right edge of the front view, by digest geometry. */
function topAndRight(drawing: CadDigestDrawing) {
  const edges = drawing.views[0]!.edges;
  const top = edges
    .filter(level)
    .reduce((best, edge) =>
      edge.ends![0][1] > best.ends![0][1] ? edge : best
    );
  const right = edges
    .filter(plumb)
    .reduce((best, edge) =>
      edge.ends![0][0] > best.ends![0][0] ? edge : best
    );
  return { top, right };
}

function linear(
  ref: string,
  direction: 'horizontal' | 'vertical',
  placementMm: { x: number; y: number }
) {
  return {
    annotationKind: 'linear',
    viewId: frontId,
    direction,
    from: { edgeRef: ref, anchor: 'first' },
    to: { edgeRef: ref, anchor: 'second' },
    edgeRefs: [],
    text: null,
    placementMm,
    decimals: null
  };
}

function proposalOf(...annotations: unknown[]) {
  return {
    proposalId: 'p1',
    summary: 'Dimension the plate',
    assumptions: [],
    preserveGeometry: false,
    operations: [{ kind: 'add_drawing_annotations', sheetId, annotations }]
  };
}

describe('assistant drawing operations (D06 slice E)', () => {
  it('lists each drawn edge once, in paper mm from the view centre', async () => {
    const { document, source } = await drawnPlate();
    const drawing = source(document).digest();
    const view = drawing.views[0]!;
    expect(drawing).toMatchObject({ sheetId, ready: true, scale: '2:1' });
    expect(view).toMatchObject({
      widthMm: 40,
      heightMm: 20,
      edgeInventoryComplete: true
    });
    // A box's 12 edges, under refs that do not change between reads.
    expect(view.edges.map((edge) => edge.ref)).toEqual(
      Array.from({ length: 12 }, (_, index) => `v1:e${index + 1}`)
    );
    expect(source(document).digest()).toEqual(drawing);
    const { top, right } = topAndRight(drawing);
    expect(top.ends).toEqual([
      [-20, 10],
      [20, 10]
    ]);
    expect(right.ends).toEqual([
      [20, -10],
      [20, 10]
    ]);
  });

  it('proposes two dimensions, checks them, and applies them as one undo step', async () => {
    const { base, document, manager, bodies, source } = await drawnPlate();
    const sheetSource = source(document);
    const drawing = sheetSource.digest();
    const { top, right } = topAndRight(drawing);
    const digest = {
      ...createCadDocumentDigest(document, {
        featureIds: [],
        bodyIds: [],
        topologies: []
      }),
      drawing
    };
    const proposal = parseCadPatchProposal(
      proposalOf(
        linear(top.ref, 'horizontal', { x: 0, y: 14 }),
        linear(right.ref, 'vertical', { x: 28, y: 0 })
      ),
      digest
    );

    const { commands, sheet } = preflightDrawingPatch(
      document,
      proposal,
      sheetSource
    );
    const values = [
      ...resolveSheetAnnotations(sheet, bodies, document.units).values()
    ].map((resolution) => resolution.ok && resolution.resolved.label);
    expect(values).toEqual(['20', '10']);
    // The stored references are the ones a pick of the same edge makes.
    expect(
      sheet.annotations!.every(
        (annotation) =>
          annotation.kind === 'linear' &&
          'edge' in annotation.from &&
          annotation.from.edge.reference?.currentHash ===
            annotation.from.edge.hash
      )
    ).toBe(true);

    manager.runTransaction('Apply AI annotations', commands);
    const applied = manager.document;
    expect(applied.drawings!.sheets[0]!.annotations).toHaveLength(2);
    expect(manager.undoIsDrawingOnly).toBe(true);
    manager.undo();
    expect('annotations' in manager.document.drawings!.sheets[0]!).toBe(false);
    manager.redo();
    expect(manager.document.drawings).toEqual(applied.drawings);
    expect(replayCommands(base, applied.commandLog).drawings).toEqual(
      applied.drawings
    );

    // The next turn reads the dimensions back with their values and refs.
    const next = source(applied).digest();
    expect(next.annotations).toEqual([
      expect.objectContaining({
        kind: 'linear',
        edgeRefs: [top.ref, top.ref],
        value: 20,
        label: '20',
        broken: null
      }),
      expect.objectContaining({
        edgeRefs: [right.ref, right.ref],
        value: 10,
        broken: null
      })
    ]);

    // ...and can remove one by id, again as one step.
    const removal = parseCadPatchProposal(
      {
        proposalId: 'p2',
        summary: 'Drop the height',
        assumptions: [],
        operations: [
          {
            kind: 'remove_drawing_annotations',
            sheetId,
            annotationIds: [next.annotations[1]!.annotationId]
          }
        ]
      },
      { ...digest, drawing: next }
    );
    manager.runTransaction(
      'Apply AI annotations',
      commandsForCadPatch(applied, removal)
    );
    expect(manager.document.drawings!.sheets[0]!.annotations).toHaveLength(1);
  });

  it('refuses a proposal whose annotation does not resolve', async () => {
    const { document, source } = await drawnPlate();
    const sheetSource = source(document);
    const drawing = sheetSource.digest();
    const edges = drawing.views[0]!.edges.filter(level);
    // Two parallel edges make no angle: the contract cannot know that,
    // the drawn model does.
    const proposal = parseCadPatchProposal(
      proposalOf({
        annotationKind: 'angle',
        viewId: frontId,
        direction: null,
        from: null,
        to: null,
        edgeRefs: [edges[0]!.ref, edges[1]!.ref],
        text: null,
        placementMm: { x: 0, y: 20 },
        decimals: null
      }),
      {
        ...createCadDocumentDigest(document, {
          featureIds: [],
          bodyIds: [],
          topologies: []
        }),
        drawing
      }
    );
    expect(() =>
      preflightDrawingPatch(document, proposal, sheetSource)
    ).toThrow(/does not pass the drawing check/);
    expect(() =>
      preflightDrawingPatch(document, proposal, {
        ...sheetSource,
        ready: false
      })
    ).toThrow(/Update it/);
    expect(() => preflightDrawingPatch(document, proposal, null)).toThrow(
      /Open the sheet in Draw/
    );
  });

  it('refuses a proposal that repeats a dimension, and reports what is missing', async () => {
    const { document, source } = await drawnPlate();
    const sheetSource = source(document);
    const drawing = sheetSource.digest();
    // The check reads the plate's sizes; nothing states them yet.
    expect(drawing.audit).toMatchObject({ stated: 0, redundant: [] });
    expect(drawing.audit!.missing.length).toBeGreaterThan(0);
    const edges = drawing.views[0]!.edges.filter(level);
    const { right } = topAndRight(drawing);
    const digest = {
      ...createCadDocumentDigest(document, {
        featureIds: [],
        bodyIds: [],
        topologies: []
      }),
      drawing
    };
    // The top and bottom edges are both 20 long: the width, stated twice.
    const twice = parseCadPatchProposal(
      proposalOf(
        linear(edges[0]!.ref, 'horizontal', { x: 0, y: 14 }),
        linear(edges[1]!.ref, 'horizontal', { x: 0, y: -14 }),
        linear(right.ref, 'vertical', { x: 28, y: 0 })
      ),
      digest
    );
    expect(() => preflightDrawingPatch(document, twice, sheetSource)).toThrow(
      /repeats a value/
    );
    // Width and height alone pass, though the depth is still missing: a
    // front-view request leaves the top view's size out on purpose.
    const once = parseCadPatchProposal(
      proposalOf(
        linear(edges[0]!.ref, 'horizontal', { x: 0, y: 14 }),
        linear(right.ref, 'vertical', { x: 28, y: 0 })
      ),
      digest
    );
    expect(() =>
      preflightDrawingPatch(document, once, sheetSource)
    ).not.toThrow();
  });

  it('refuses an ungrounded edge rather than look it up', async () => {
    const { document } = await drawnPlate();
    const raw = parseCadPatchProposal(
      proposalOf(linear('v1:e1', 'horizontal', { x: 0, y: 14 }))
    );
    expect(() => commandsForCadPatch(document, raw)).toThrow(
      /not checked against the sheet/
    );
  });

  describe('auto_dimension_drawing: the generator behind the assistant', () => {
    const autoProposal = (
      viewIds: string[] | null,
      dimensionKinds: string[] | null,
      extra: unknown[] = []
    ) => ({
      proposalId: 'auto',
      summary: 'Dimension the sheet',
      assumptions: [],
      preserveGeometry: false,
      operations: [
        { kind: 'auto_dimension_drawing', sheetId, viewIds, dimensionKinds },
        ...extra
      ]
    });
    const digestOf = (
      document: ProjectDocument,
      drawing: CadDigestDrawing
    ) => ({
      ...createCadDocumentDigest(document, {
        featureIds: [],
        bodyIds: [],
        topologies: []
      }),
      drawing
    });

    it('adds what the check finds missing, as one undo step, and names what the views cannot show', async () => {
      const { document, manager, bodies, source } = await drawnPlate();
      const sheetSource = source(document);
      const proposal = parseCadPatchProposal(
        autoProposal(null, null),
        digestOf(document, sheetSource.digest())
      );
      const { commands, sheet, leftOut } = preflightDrawingPatch(
        document,
        proposal,
        sheetSource
      );
      const values = [
        ...resolveSheetAnnotations(sheet, bodies, document.units).values()
      ].map((resolution) => resolution.ok && resolution.resolved.label);
      expect(values.sort()).toEqual(['10', '20']);
      // The one front view cannot show the box's third axis: reported.
      expect(leftOut.length).toBeGreaterThan(0);
      const audit = auditDrawingDimensions(sheet, bodies, document.units);
      expect(audit.redundant).toEqual([]);
      expect(audit.missing).toEqual([]);

      manager.runTransaction('Apply AI annotations', commands);
      expect(manager.document.drawings!.sheets[0]!.annotations).toHaveLength(2);
      manager.undo();
      expect('annotations' in manager.document.drawings!.sheets[0]!).toBe(
        false
      );
    });

    it('reports what a scope leaves out, and refuses a scope that leaves nothing', async () => {
      const { document, source } = await drawnPlate();
      const sheetSource = source(document);
      const digest = digestOf(document, sheetSource.digest());
      expect(() =>
        preflightDrawingPatch(
          document,
          parseCadPatchProposal(autoProposal(null, ['radius']), digest),
          sheetSource
        )
      ).toThrow(
        /^Auto-dimension has nothing to add\. Left out: 2 linear dimensions, by request; /
      );
      // Run again with the dimensions in place: the generator adds nothing.
      const { commands } = preflightDrawingPatch(
        document,
        parseCadPatchProposal(autoProposal([frontId], ['linear']), digest),
        sheetSource
      );
      const manager = new CommandManager(document);
      manager.runTransaction('Apply AI annotations', commands);
      expect(() =>
        preflightDrawingPatch(
          manager.document,
          parseCadPatchProposal(
            autoProposal(null, null),
            digestOf(manager.document, source(manager.document).digest())
          ),
          source(manager.document)
        )
      ).toThrow(/^Auto-dimension has nothing to add/);
    });

    it('refuses an unknown view, another operation beside it, and a malformed scope', async () => {
      const { document, source } = await drawnPlate();
      const digest = digestOf(document, source(document).digest());
      expect(() =>
        parseCadPatchProposal(autoProposal(['dvw_nope'], null), digest)
      ).toThrow('View dvw_nope is not on the sheet.');
      expect(() =>
        parseCadPatchProposal(
          autoProposal(null, null, [
            {
              kind: 'remove_drawing_annotations',
              sheetId,
              annotationIds: ['dann_x']
            }
          ]),
          digest
        )
      ).toThrow(/proposed alone/);
      expect(() =>
        parseCadPatchProposal(autoProposal(null, ['ordinate']), digest)
      ).toThrow('auto_dimension_drawing has invalid dimensionKinds.');
      expect(() =>
        parseCadPatchProposal(autoProposal([], null), digest)
      ).toThrow('auto_dimension_drawing has invalid viewIds.');
    });

    it('scopes a Ø span (a bolt-circle pitch) as a diameter, not a linear dimension', async () => {
      const { document, source } = await drawnPlate();
      const pitch = {
        annotationId: 'dann_pitch',
        kind: 'linear',
        viewId: frontId,
        diameter: true
      } as unknown as DrawingAnnotation;
      const span = {
        annotationId: 'dann_span',
        kind: 'linear',
        viewId: frontId
      } as unknown as DrawingAnnotation;
      const fake = {
        ...source(document),
        autoDimension: () => ({
          annotations: [pitch, span],
          skipped: [],
          onHiddenLines: 0,
          sectionAdvice: null
        })
      };
      const scoped = (dimensionKinds: ('linear' | 'diameter')[]) =>
        scopedAutoDimensions(
          {
            kind: 'auto_dimension_drawing',
            sheetId,
            viewIds: null,
            dimensionKinds
          },
          fake,
          (viewId) => viewId
        );
      expect(scoped(['diameter'])).toEqual({
        annotations: [pitch],
        leftOut: ['1 linear dimension, by request']
      });
      expect(scoped(['linear'])).toEqual({
        annotations: [span],
        leftOut: ['1 diameter, by request']
      });
    });

    it('applies exactly the previewed plan, only for that proposal on that document', async () => {
      const { document, manager, source } = await drawnPlate();
      const digest = digestOf(document, source(document).digest());
      const proposal = parseCadPatchProposal(autoProposal(null, null), digest);
      const { commands } = preflightDrawingPatch(
        document,
        proposal,
        source(document)
      );
      const previewed = { proposal, document, commands };
      // The previewed commands themselves, not a fresh plan.
      expect(
        previewedAutoDimensionCommands(proposal, previewed, document)
      ).toBe(commands);
      // Another proposal, even with the same provider id, is not the one
      // previewed.
      const twin = parseCadPatchProposal(
        autoProposal(null, ['linear']),
        digest
      );
      expect(twin.proposalId).toBe(proposal.proposalId);
      expect(() =>
        previewedAutoDimensionCommands(twin, previewed, document)
      ).toThrow(/changed since these dimensions were previewed/);
      // Any edit after the preview: refused, not re-planned.
      manager.execute(
        commandFactories.renameNode({
          nodeId: document.rootNodeId,
          name: 'Plate, edited'
        })
      );
      expect(() =>
        previewedAutoDimensionCommands(proposal, previewed, manager.document)
      ).toThrow(/changed since these dimensions were previewed/);
      expect(() =>
        previewedAutoDimensionCommands(proposal, null, document)
      ).toThrow(/changed since these dimensions were previewed/);
      // A proposal naming its own annotations compiles as before.
      expect(
        previewedAutoDimensionCommands(proposalOf() as never, null, document)
      ).toBeNull();
    });

    it('waits for the views to be drawn before planning', async () => {
      const { document, source } = await drawnPlate();
      const { autoDimension: _drawn, ...undrawn } = source(document);
      void _drawn;
      expect(() =>
        preflightDrawingPatch(
          document,
          parseCadPatchProposal(
            autoProposal(null, null),
            digestOf(document, source(document).digest())
          ),
          undrawn
        )
      ).toThrow('Wait for every view to be drawn, then ask again.');
    });
  });

  it('reports a datum whose leader its view hides, and the frame citing it, as broken (#3172)', async () => {
    const { bodies, bodyId, views } = await drawnPlate();
    const body = bodies[bodyId]!;
    const { min, max } = body.bbox;
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    // The top edge at depth y: the front view looks along +Y, so with
    // hidden lines off the back one lies behind the front one and the view
    // draws nothing of it.
    const topAt = (y: number): EdgeTopology => {
      const found = body.topology!.edges.filter((edge) => {
        if (edge.displayRole === 'seam') return false;
        const p = edge.points;
        return [p.slice(0, 3), p.slice(p.length - 3)].every(
          (point) => near(point[1]!, y) && near(point[2]!, max.z)
        );
      });
      expect(found).toHaveLength(1);
      return found[0]!;
    };
    const refOf = (edge: EdgeTopology) => ({
      bodyId,
      hash: edge.hash,
      ...(edge.reference ? { reference: edge.reference } : {})
    });
    const annotations: DrawingAnnotation[] = [
      {
        annotationId: 'dan_a' as DrawingAnnotation['annotationId'],
        kind: 'datum-feature',
        viewId: frontId,
        letter: 'A',
        leader: refOf(topAt(max.y)),
        placementMm: { x: -30, y: 20 }
      },
      {
        annotationId: 'dan_pos' as DrawingAnnotation['annotationId'],
        kind: 'feature-control-frame',
        viewId: frontId,
        leader: refOf(topAt(min.y)),
        characteristic: 'parallelism',
        amount: 0.05,
        datums: [{ letter: 'A' }],
        placementMm: { x: 30, y: 20 }
      }
    ];
    const sheet: DrawingSheet = {
      sheetId,
      name: 'Sheet 1',
      paper: { size: 'A3', orientation: 'landscape' },
      scale: { numerator: 2, denominator: 1 },
      projectionAngle: 'third',
      titleBlock: {},
      source: { fingerprint: 'v1:test' },
      views: [views[0]!.view],
      annotations
    };
    // The workspace's resolutions: the datum's leader is hidden, and the
    // frame citing it waits on it.
    const workspace = markBrokenHosts(
      sheet,
      markHiddenLeaders(
        sheet,
        resolveSheetAnnotations(sheet, bodies, 'mm'),
        views,
        'mm',
        bodies
      )
    );
    const broken = (id: DrawingAnnotation['annotationId']) => {
      const entry = workspace.get(id);
      return entry && !entry.ok ? entry : null;
    };
    expect(broken(annotations[0]!.annotationId)?.reason).toBe('leader-hidden');
    expect(broken(annotations[1]!.annotationId)?.reason).toBe('datum-broken');
    // The digest says the same, whether it resolves the sheet itself or is
    // handed the workspace's resolutions.
    const expected = annotations.map(({ annotationId }) => ({
      annotationId,
      broken: broken(annotationId)!.message
    }));
    for (const resolutions of [undefined, workspace]) {
      const digest = drawingAssistantDigest({
        sheet,
        views,
        bodies,
        units: 'mm',
        ready: true,
        ...(resolutions ? { resolutions } : {})
      });
      expect(
        digest.annotations.map(({ annotationId, broken }) => ({
          annotationId,
          broken
        }))
      ).toEqual(expected);
    }
  });
});
