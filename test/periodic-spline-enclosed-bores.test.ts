import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  importStepBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { compileHistoryEdit, printHistory } from '@openzcad/scripting';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from '../packages/kernel-adapter/src/boolean-result-validation';

/**
 * Issue #2372, end to end on the pinned kernel: a closed periodic control
 * spline pad with two enclosed R4 bores, then the spline cut to three
 * controls in History as text. On Remus 2026.1.171 the edit was refused at
 * the downstream Cut ("could not measure extrusion overlap"); from Remus
 * bae4544 both edits (degree 3 kept, and degree 2) rebuild, and the result
 * round-trips as one STEP solid with both bore cylinders. The single-bore
 * pad the issue used as its control is pinned beside them.
 *
 * Every edit goes the way Apply takes it: the compiled proposal passes
 * exact preflight and commits as one step.
 */
const user = toUserId('user_periodic_bores');
const BORE_RADIUS = 4;
const FOUR_CONTROLS: [number, number][] = [
  [115, 0],
  [42, 132],
  [-38, 3],
  [42, -68]
];
const LEFT = { x: 25, y: 35 };
const RIGHT = { x: 55, y: 35 };

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

const spline = (
  points: [number, number][],
  degree: 2 | 3
): SketchObjectData => ({
  objectKind: 'spline',
  method: 'control',
  degree,
  closed: true,
  points: points.map(([x, y]) => ({ x, y }))
});

const bore = (centre: { x: number; y: number }): SketchObjectData => ({
  objectKind: 'circle',
  radius: BORE_RADIUS,
  centerX: centre.x,
  centerY: centre.y
});

/** An 8 mm pad of `outline`, with `bores` cut 9 mm down from its top. */
function padWithBores(
  outline: SketchObjectData,
  bores: SketchObjectData[]
): { document: ProjectDocument; cutId: BodyId } {
  const all = (document: ProjectDocument, sketchId: string) => [
    {
      all: true as const,
      sourceEntityIds: [...findSketch(document, sketchId as never)!.objectIds]
    }
  ];
  const pad = addSketchFeature(createProjectDocument('Pad', user), {
    name: 'Outline',
    objects: [outline]
  });
  const extruded = extrudeSketch(pad.document, {
    name: 'Pad',
    sketchId: pad.sketchId,
    distance: 8,
    profiles: all(pad.document, pad.sketchId)
  });
  const tool = addSketchFeature(extruded.document, {
    name: 'Bores',
    planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
    objects: bores
  });
  const cut = extrudeSketch(tool.document, {
    name: 'Cut',
    sketchId: tool.sketchId,
    distance: -9,
    operation: 'cut',
    targetBodyId: extruded.bodyId,
    profiles: all(tool.document, tool.sketchId)
  });
  return { document: cut.document, cutId: cut.bodyId };
}

const blocking = (derived: DerivedState) =>
  (derived.featureWarnings ?? []).filter(
    (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
  );

/** Sync `document` and hold its body to no refusal, exact and closed. */
async function synced(
  document: ProjectDocument,
  bodyId: BodyId
): Promise<ProjectDocument> {
  const derived = await adapter.syncDocument(document);
  expect(blocking(derived).map((warning) => warning.message)).toEqual([]);
  const body = derived.bodyRepresentations[bodyId];
  expect(body, `body ${bodyId}`).toBeDefined();
  expect(body!.exportableStep, 'exact').toBe(true);
  expect(
    isClosedConsistentlyOrientedMesh(
      inspectTriangleMeshClosure(body!.mesh.vertices, body!.mesh.indices)
    ),
    'closed mesh'
  ).toBe(true);
  return { ...document, derived };
}

/** Apply edited history text the way History's Apply does. */
async function applyText(
  document: ProjectDocument,
  edit: (text: string) => string
): Promise<ProjectDocument> {
  const text = printHistory(document);
  const edited = edit(text);
  expect(edited, 'the edit changes the text').not.toBe(text);
  const compiled = compileHistoryEdit(document, edited);
  expect(
    compiled.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')
  ).toEqual([]);
  expect(compiled.proposal?.operations).toHaveLength(1);
  // The workspace hands History's proposal straight to exact preflight
  // (`commitCheckedPatch`), as here; a refused rebuild throws.
  const checked = await preflightCadPatch(
    document,
    compiled.proposal!,
    (candidate) => adapter.syncDocument(candidate)
  );
  const manager = new CommandManager(document);
  manager.runTransaction('Edit history text', checked.commands);
  manager.commitDerivedState(checked.candidate.derived);
  return manager.document;
}

/** The text with the spline's fourth control point removed. */
function withoutFourthControl(text: string): string {
  const fourth = /,\s*\{\s*x: 42,\s*y: -68\s*\}/;
  expect(text).toMatch(fourth);
  return text.replace(fourth, '');
}

/** The spline's stored control points and degree in `document`. */
function storedSpline(document: ProjectDocument) {
  const outline = Object.values(document.nodes).find(
    (node) =>
      node?.kind === 'sketch-object' && node.data.objectKind === 'spline'
  );
  if (outline?.kind !== 'sketch-object') throw new Error('No spline.');
  if (outline.data.objectKind !== 'spline') throw new Error('No spline.');
  return {
    degree: outline.data.degree,
    points: outline.data.points.map(({ x, y }) => [x, y])
  };
}

/**
 * Export `bodyId` as STEP and read what the file declares: its solids, and
 * the radius of each cylindrical surface. Then import it and build it, so
 * the file is held to the same exact, closed body.
 */
async function stepOf(document: ProjectDocument, bodyId: BodyId) {
  const stepText = await adapter.exportStep(document, [bodyId]);
  const imported = importStepBody(createProjectDocument('Round trip', user), {
    name: 'Round trip',
    artifactId: `periodic-bores-${bodyId}`,
    sourceName: 'round-trip.step',
    stepText
  });
  await synced(imported.document, imported.bodyId);
  return {
    solids: [...stepText.matchAll(/=\s*MANIFOLD_SOLID_BREP\s*\(/g)].length,
    withVoids: [...stepText.matchAll(/=\s*BREP_WITH_VOIDS\s*\(/g)].length,
    cylinders: [
      ...stepText.matchAll(
        /=\s*CYLINDRICAL_SURFACE\s*\([^;]*,\s*([-\d.eE+]+)\s*\)\s*;/g
      )
    ].map((match) => Number(match[1]))
  };
}

const TWO_BORES = { solids: 1, withVoids: 0, cylinders: [4, 4] };

describe('#2372: enclosed bores in a periodic spline pad cut to three controls', () => {
  it('builds the four-control cubic pad with both bores, the starting model', async () => {
    const { document, cutId } = padWithBores(spline(FOUR_CONTROLS, 3), [
      bore(LEFT),
      bore(RIGHT)
    ]);
    const built = await synced(document, cutId);
    expect(await stepOf(built, cutId)).toEqual(TWO_BORES);
  }, 300_000);

  it.each([
    ['keeps the requested degree 3', 3, (text: string) => text],
    [
      'changes the requested degree to 2',
      2,
      (text: string) => {
        expect(text).toMatch(/degree: 3/);
        return text.replace(/degree: 3/, 'degree: 2');
      }
    ]
  ] as const)(
    'rebuilds the Cut with both bores when the edit %s',
    async (_name, requested, degree) => {
      const { document, cutId } = padWithBores(spline(FOUR_CONTROLS, 3), [
        bore(LEFT),
        bore(RIGHT)
      ]);
      const before = await synced(document, cutId);
      const after = await applyText(before, (text) =>
        degree(withoutFourthControl(text))
      );
      expect(storedSpline(after)).toEqual({
        degree: requested,
        points: FOUR_CONTROLS.slice(0, 3)
      });
      const rebuilt = await synced(after, cutId);
      expect(await stepOf(rebuilt, cutId)).toEqual(TWO_BORES);
    },
    300_000
  );

  it('builds the three-control quadratic pad with the left bore alone, the issue control', async () => {
    const { document, cutId } = padWithBores(
      spline(FOUR_CONTROLS.slice(0, 3), 2),
      [bore(LEFT)]
    );
    const built = await synced(document, cutId);
    expect(await stepOf(built, cutId)).toEqual({
      solids: 1,
      withVoids: 0,
      cylinders: [4]
    });
  }, 300_000);
});
