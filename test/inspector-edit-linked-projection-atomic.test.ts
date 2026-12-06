// @vitest-environment happy-dom

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCadDocumentDigest,
  parseCadPatchProposal,
  validateCadPatchProposalAgainstDigest
} from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandFactories,
  type AnyCommand
} from '@openzcad/command-system';
import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder,
  transformBody
} from '@openzcad/document-core';
import {
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactExportPlanOptions,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { compileHistoryEdit, printHistory } from '@openzcad/scripting';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type EntityId,
  type FeatureNode,
  type ProjectDocument,
  type SketchConstraintData,
  type SketchObjectData,
  type SketchPlaneRef
} from '@openzcad/shared';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  affectedFeatureTargets,
  editAffectedFeatureTargets
} from '../apps/web/src/lib/affectedFeatureTargets';
import { applyPrimitiveCommand } from '../apps/web/src/lib/primitivePlacement';
import { omittedFailedHistoryBodies } from '../apps/web/src/lib/exportOmissions';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { projectionFromPick } from '../apps/web/src/lib/sketch/projection';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { validatedEdit } from './support/validated-commit';

/**
 * #2253: a Feature Inspector edit is atomic. An edit whose rebuild breaks a
 * solid built from a linked projection of the edited body is refused, with
 * the reason on the card, and the document, both solids and the all-bodies
 * STEP stay exactly as they were. History as text refuses the same edit of
 * the same model. A document that holds such a failure anyway (saved by a
 * build before the refusal) never exports a short file as a plain success:
 * the export plan leaves the failed body out by name.
 *
 * Both filed models are driven through the hook the inspector commits with
 * (`useValidatedFeatureCommit`), with the targets `App.tsx` hands it: the
 * stock box's Width (`onApplyPrimitive`) and the Transform's tilt
 * (`onApplyTransform`, through `applyValidatedFeature`).
 */

const reading: ExactExportPlanOptions = { failures: exportFailureReader };
const DEG = Math.PI / 180;

let adapter: ExactKernelAdapter;
let kernel: RemusKernel;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
  kernel = new RemusKernel();
}, 120_000);
afterAll(() => {
  adapter.dispose();
  kernel.free();
});

const derive = (document: ProjectDocument) => adapter.syncDocument(document);

async function stepSolids(step: string): Promise<number> {
  const io = await loadRemusTranslators();
  return kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
    .length;
}

function featureNamed(document: ProjectDocument, name: string): FeatureNode {
  const feature = listFeaturesInOrder(document).find(
    (candidate) => candidate.name === name
  );
  if (!feature) throw new Error(`No feature named ${name}.`);
  return feature;
}

/**
 * The all-bodies STEP of `document`, with the plan it was written from. The
 * request is the File menu's (`exportRequestBodyIds` in App.tsx): the bodies
 * on screen, then the saved bodies a failed feature built nothing for
 * (`omittedFailedHistoryBodies`), which the plan names instead of writing.
 */
async function allBodiesStep(document: ProjectDocument) {
  const onScreen = document.bodyOrder.filter(
    (bodyId) => document.derived.bodyRepresentations[bodyId] !== undefined
  );
  const omitted = omittedFailedHistoryBodies(document).map(
    (entry) => entry.bodyId
  );
  const written = await adapter.exportExact(
    'step',
    document,
    { rowId: null, bodyIds: [...onScreen, ...omitted] },
    reading
  );
  if (written.format !== 'step') throw new Error('Expected a STEP file.');
  return {
    plan: written.plan,
    bodyCount: written.report.bodyCount,
    solids: await stepSolids(written.report.text)
  };
}

/** History as text: the printed history with one edit, through exact preflight. */
async function historyTextApply(
  document: ProjectDocument,
  edit: (text: string) => string
) {
  const printed = printHistory(document);
  const text = edit(printed);
  expect(text, 'the history text edit applies').not.toBe(printed);
  const compiled = compileHistoryEdit(document, text);
  expect(
    compiled.diagnostics.filter((entry) => entry.severity === 'error')
  ).toEqual([]);
  const proposal = validateCadPatchProposalAgainstDigest(
    parseCadPatchProposal(structuredClone(compiled.proposal)),
    createCadDocumentDigest(document)
  );
  return preflightCadPatch(document, proposal, derive, (candidate, sketchId) =>
    adapter.solveSketch(candidate, sketchId)
  );
}

/**
 * The issue's first model: a 20 × 10 × 5 mm stock box, its front top edge
 * projected linked (construction) into a fixed XY sketch at Z8, and a
 * 20 × 6 mm rectangle whose lower corners are coincident with the
 * projection's ends and whose width is a 20 mm constraint, extruded 3 mm as
 * a separate solid.
 */
async function constrainedPlate() {
  const manager = new CommandManager(
    createProjectDocument('Inspector atomic', toUserId('user_inspector_atomic'))
  );
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Stock',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    })
  );
  const stockId = manager.document.bodyOrder[0]!;
  const plane: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };
  const built = await derive(manager.document);
  const edge = built.bodyRepresentations[stockId]!.topology!.edges.find(
    (candidate) => {
      const p = candidate.points;
      const end = p.length - 3;
      return (
        candidate.reference &&
        candidate.curve?.type === 'LINE' &&
        p[1] === 0 &&
        p[end + 1] === 0 &&
        p[2] === 5 &&
        p[end + 2] === 5 &&
        p[0] !== p[end]
      );
    }
  );
  expect(edge, 'the verified front top edge').toBeDefined();
  const projected = projectEdgeToSketch(
    projectableCurveFromTopology(edge!),
    frameForPlaneRef(plane, Number)
  );
  if (projected.status !== 'projected' || projected.data.objectKind !== 'line')
    throw new Error('Expected an exact projected line.');
  const line = (
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): SketchObjectData => ({ objectKind: 'line', x1, y1, x2, y2 });
  manager.execute(
    commandFactories.addSketch({
      name: 'Linked sketch',
      planeRef: plane,
      objects: [
        {
          ...projected.data,
          // The same endpoint names whatever the kernel edge's direction.
          x1: 0,
          y1: 0,
          x2: 20,
          y2: 0,
          construction: true,
          projection: {
            mode: 'linked',
            source: { bodyId: stockId, edgeReference: edge!.reference! }
          }
        },
        line(0, 0, 20, 0),
        line(20, 0, 20, 6),
        line(20, 6, 0, 6),
        line(0, 6, 0, 0)
      ]
    })
  );
  const sketchId = manager.document.sketchOrder.at(-1)!;
  const [projection, bottom, right, top, left] = findSketch(
    manager.document,
    sketchId
  )!.objectIds as [EntityId, EntityId, EntityId, EntityId, EntityId];
  const constrain = (constraint: SketchConstraintData) =>
    manager.execute(
      commandFactories.addSketchConstraint({ sketchId, constraint })
    );
  const loop = [bottom, right, top, left];
  for (const [index, id] of loop.entries())
    constrain({
      constraintKind: 'coincident',
      a: { objectId: id, point: 'end' },
      b: { objectId: loop[(index + 1) % 4]!, point: 'start' }
    });
  for (const point of ['start', 'end'] as const)
    constrain({
      constraintKind: 'coincident',
      a: { objectId: bottom, point },
      b: { objectId: projection, point }
    });
  constrain({ constraintKind: 'horizontal', objectId: top });
  constrain({ constraintKind: 'vertical', objectId: right });
  constrain({ constraintKind: 'vertical', objectId: left });
  constrain({
    constraintKind: 'distance',
    a: { objectId: right, point: 'start' },
    b: { objectId: right, point: 'end' },
    value: 6
  });
  constrain({
    constraintKind: 'distance',
    a: { objectId: bottom, point: 'start' },
    b: { objectId: bottom, point: 'end' },
    value: 20
  });
  manager.execute(
    commandFactories.extrudeSketch({
      name: 'Plate',
      sketchId,
      distance: 3,
      profiles: [{ all: true, sourceEntityIds: loop }]
    })
  );
  const plateId = manager.document.bodyOrder.at(-1)!;
  const document = {
    ...manager.document,
    derived: await derive(manager.document)
  };
  expect(document.derived.warnings).toEqual([]);
  return {
    manager: new CommandManager(document),
    stockId,
    plateId
  };
}

/**
 * The issue's second model: an R13 sector from −35° to 55° extruded 16 mm,
 * tilted about world X through the origin to `tilt`, with the three edges
 * of its upper cap projected linked into a fixed XY sketch at Z30 (an
 * unconstrained contour) and extruded 8 mm as a new body.
 */
async function tiltedSector(tilt: number) {
  const a = -35 * DEG;
  const b = 55 * DEG;
  const sector = addSketchFeature(
    createProjectDocument('Inspector tilt', toUserId('user_inspector_atomic')),
    {
      name: 'Sector',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'line',
          x1: 0,
          y1: 0,
          x2: 13 * Math.cos(a),
          y2: 13 * Math.sin(a)
        },
        {
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 13,
          startAngleDeg: -35,
          endAngleDeg: 55
        },
        {
          objectKind: 'line',
          x1: 13 * Math.cos(b),
          y1: 13 * Math.sin(b),
          x2: 0,
          y2: 0
        }
      ]
    }
  );
  const stock = extrudeSketch(sector.document, {
    name: 'Stock',
    sketchId: sector.sketchId,
    distance: 16,
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(sector.document, sector.sketchId)!.objectIds
        ]
      }
    ]
  });
  const tilted = transformBody(stock.document, {
    name: 'Tilt',
    targetBodyId: stock.bodyId,
    translation: { x: 0, y: 0, z: 0 },
    rotationDeg: { x: tilt, y: 0, z: 0 }
  }).document;
  const derived = await derive(tilted);
  const cap = upperCap(derived, stock.bodyId, tilt);
  const planeRef: SketchPlaneRef = {
    type: 'canonical',
    plane: 'XY',
    offset: 30
  };
  const pick = projectionFromPick({
    document: { ...tilted, derived },
    sketch: null,
    selection: {
      bodyId: stock.bodyId,
      kind: 'face',
      topologyId: cap.topologyId,
      hash: cap.hash
    },
    basis: frameForPlaneRef(planeRef, Number),
    mode: 'linked',
    construction: false
  });
  expect(pick.objects.map((object) => object.objectKind)).toEqual(
    expect.arrayContaining(['line', 'ellipse', 'line'])
  );
  const linked = addSketchFeature(tilted, {
    name: 'Linked cap',
    planeRef,
    objects: pick.objects
  });
  const pad = extrudeSketch(linked.document, {
    name: 'Pad',
    sketchId: linked.sketchId,
    distance: 8,
    profiles: [
      {
        all: true,
        sourceEntityIds: [
          ...findSketch(linked.document, linked.sketchId)!.objectIds
        ]
      }
    ]
  });
  const document = {
    ...pad.document,
    derived: await derive(pad.document)
  };
  expect(document.derived.warnings).toEqual([]);
  expect(document.derived.bodyRepresentations[pad.bodyId]).toBeDefined();
  return {
    manager: new CommandManager(document),
    stockId: stock.bodyId,
    padId: pad.bodyId
  };
}

/** The face whose every edge lies in the tilted cap plane, 16 mm out. */
function upperCap(derived: DerivedState, bodyId: BodyId, tilt: number) {
  const normal = [0, -Math.sin(tilt * DEG), Math.cos(tilt * DEG)] as const;
  const topology = derived.bodyRepresentations[bodyId]!.topology!;
  const cap = topology.faces.find((face) => {
    const edges = topology.edges.filter(
      (edge) =>
        edge.displayRole !== 'seam' &&
        (edge.adjacentFaceHashes ?? []).includes(face.hash)
    );
    return (
      edges.length > 0 &&
      edges.every((edge) => {
        for (let i = 0; i < edge.points.length; i += 3) {
          const along =
            normal[0] * edge.points[i]! +
            normal[1] * edge.points[i + 1]! +
            normal[2] * edge.points[i + 2]!;
          if (Math.abs(along - 16) > 1e-6) return false;
        }
        return true;
      })
    );
  });
  if (!cap) throw new Error('Expected the tilted upper cap.');
  return cap;
}

/** The Transform card's Apply (`onApplyTransform` in App.tsx). */
function tiltEdit(
  document: ProjectDocument,
  stockId: BodyId,
  tilt: number
): { command: AnyCommand; feature: FeatureNode } {
  const feature = featureNamed(document, 'Tilt');
  return {
    feature,
    command: commandFactories.updateFeature(
      {
        featureId: feature.featureId,
        name: 'Tilt',
        data: {
          featureKind: 'transform',
          targetBodyId: stockId,
          transform: {
            translation: { x: 0, y: 0, z: 0 },
            rotationDeg: { x: tilt, y: 0, z: 0 }
          }
        },
        clearData: ['axisRotation']
      },
      'Edit Tilt'
    )
  };
}

describe('#2253 an inspector edit that breaks a linked-projection solid', () => {
  it('refuses the stock Width edit with the projected conflict and keeps both solids', async () => {
    const { manager, plateId } = await constrainedPlate();
    const before = manager.document;
    const beforeStep = await allBodiesStep(before);
    expect(beforeStep.plan.failures).toEqual({
      heldOut: 0,
      stale: 0,
      note: null
    });
    expect(beforeStep.solids).toBe(2);

    // History as text refuses the 20 → 28 mm width.
    await expect(
      historyTextApply(before, (text) =>
        text.replace(
          '{ width: 20, height: 10, depth: 5 }',
          '{ width: 28, height: 10, depth: 5 }'
        )
      )
    ).rejects.toThrow(/linked projections/);

    // The inspector's Apply on the same model, with App.tsx's targets.
    const stock = featureNamed(before, 'Stock');
    const command = applyPrimitiveCommand(
      before,
      stock,
      'Stock',
      { width: 28, height: 10, depth: 5 },
      { x: 0, y: 0, z: 0 }
    );
    const targets = affectedFeatureTargets(before, stock.featureId);
    expect(targets.map((target) => target.resultBodyId)).toContain(plateId);
    const run = await validatedEdit(manager, command, targets, derive);
    expect(run.outcome).toBe('rejected');
    expect(run.committed).toEqual([]);
    expect(run.failures.at(-1)).toMatch(
      /Persistent sketch relations cannot follow the linked projections/
    );
    expect(run.rejections.at(-1)?.featureName).toBe('Plate');
    // The exact last valid document (its undo history included), not a copy.
    expect(manager.document).toBe(before);
    const after = await allBodiesStep(manager.document);
    expect(after.plan.bodyIds).toEqual(beforeStep.plan.bodyIds);
    expect(after.solids).toBe(2);
  }, 120_000);

  it('refuses the Transform tilt to exactly 90° that degenerates one linked edge of a mixed boundary', async () => {
    const { manager, stockId, padId } = await tiltedSector(89.99);
    const before = manager.document;
    expect((await allBodiesStep(before)).solids).toBe(2);

    await expect(
      historyTextApply(before, (text) => text.replace(/89\.99\b/, '90'))
    ).rejects.toThrow(/Pad/);

    const { command, feature } = tiltEdit(before, stockId, 90);
    const targets = editAffectedFeatureTargets(
      before,
      command.apply(before),
      feature.featureId
    );
    expect(targets.map((target) => target.resultBodyId)).toContain(padId);
    const run = await validatedEdit(manager, command, targets, derive);
    expect(run.outcome).toBe('rejected');
    expect(run.committed).toEqual([]);
    expect(run.rejections.at(-1)?.featureName).toBe('Pad');
    expect(manager.document).toBe(before);
    expect((await allBodiesStep(manager.document)).solids).toBe(2);

    // An edit every link follows still applies, and rebuilds both solids.
    const valid = tiltEdit(before, stockId, 120);
    const applied = await validatedEdit(
      manager,
      valid.command,
      editAffectedFeatureTargets(
        before,
        valid.command.apply(before),
        valid.feature.featureId
      ),
      derive
    );
    expect(applied.outcome).toBe('committed');
    const rebuilt = {
      ...manager.document,
      derived: await derive(manager.document)
    };
    expect(rebuilt.derived.warnings).toEqual([]);
    expect((await allBodiesStep(rebuilt)).solids).toBe(2);
  }, 120_000);

  it('names the failed solid when a document already holds the broken edit', async () => {
    const { manager, plateId } = await constrainedPlate();
    const stock = featureNamed(manager.document, 'Stock');
    // As a build before the refusal committed it, and a saved copy holds it.
    manager.execute(
      applyPrimitiveCommand(
        manager.document,
        stock,
        'Stock',
        { width: 28, height: 10, depth: 5 },
        { x: 0, y: 0, z: 0 }
      )
    );
    const broken = {
      ...manager.document,
      derived: await derive(manager.document)
    };
    expect(broken.derived.bodyRepresentations[plateId]).toBeUndefined();
    // The File menu's request asks for the Plate that is not on screen.
    expect(
      omittedFailedHistoryBodies(broken).map((entry) => entry.bodyId)
    ).toEqual([plateId]);
    const written = await allBodiesStep(broken);
    expect(written.plan.refusal).toBeNull();
    expect(written.plan.bodyIds).not.toContain(plateId);
    expect(written.plan.failures?.heldOut).toBe(1);
    expect(written.plan.failures?.note).toMatch(
      /^Plate Body not exported: “Linked sketch” failed to rebuild/
    );
    expect(written.bodyCount).toBe(1);
    expect(written.solids).toBe(1);
  }, 120_000);
});
