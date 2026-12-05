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
  requireExactBody, toUserId,
  type BodyId,
  type BodyRepresentation,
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
 * round-trips as one STEP solid with both bores. The single-bore pad the
 * issue used as its control is pinned beside them.
 *
 * Each body is held to the volume of its own outline, sampled here from the
 * periodic uniform B-spline its controls define, less its bores. The four-
 * and three-control pads differ by far more than that tolerance, so a
 * rebuild that kept the old solid under the new controls fails. The bores
 * are read from the reimported solid's cylindrical faces by axis and
 * radius, so one bore split across two faces still counts once.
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
 * The area inside a closed control spline: the periodic uniform B-spline of
 * `degree` over `controls` (wrapped), sampled by de Boor's algorithm and
 * summed by the shoelace formula. A uniform periodic curve is the same
 * whatever knot it starts on, so the knots here are 0, 1, 2, ….
 */
function periodicSplineArea(
  controls: readonly [number, number][],
  degree: number,
  samplesPerSpan = 20_000
): number {
  const wrapped = [...controls, ...controls.slice(0, degree)];
  const spans = controls.length;
  const at = (u: number): [number, number] => {
    // u runs over [degree, degree + spans); span k holds u in [k, k + 1).
    const k = Math.min(Math.floor(u), degree + spans - 1);
    const d = Array.from({ length: degree + 1 }, (_, j) => [
      ...wrapped[j + k - degree]!
    ]);
    for (let r = 1; r <= degree; r += 1) {
      for (let j = degree; j >= r; j -= 1) {
        const i = j + k - degree;
        const alpha = (u - i) / (degree + 1 - r);
        d[j] = [
          (1 - alpha) * d[j - 1]![0]! + alpha * d[j]![0]!,
          (1 - alpha) * d[j - 1]![1]! + alpha * d[j]![1]!
        ];
      }
    }
    return [d[degree]![0]!, d[degree]![1]!];
  };
  const total = spans * samplesPerSpan;
  let twice = 0;
  let previous = at(degree);
  for (let index = 1; index <= total; index += 1) {
    const next = at(degree + (index / total) * spans);
    twice += previous[0] * next[1] - next[0] * previous[1];
    previous = next;
  }
  return Math.abs(twice) / 2;
}

/**
 * The pad's exact volume: its outline's area, less the bores, by 8 mm. The
 * outline is built at the requested degree, lowered to one under the
 * control count (`controlSpline`): three controls at degree 3 build the
 * quadratic, while the stored degree stays 3.
 */
function padVolume(
  controls: readonly [number, number][],
  requested: number,
  bores: number
): number {
  const degree = Math.min(requested, controls.length - 1);
  return (
    (periodicSplineArea(controls, degree) -
      bores * Math.PI * BORE_RADIUS ** 2) *
    8
  );
}

interface Bore {
  x: number;
  y: number;
  radius: number;
  bottom: number;
  top: number;
}

/**
 * The through-bores of `body`: its cylindrical faces grouped by axis and
 * radius, each group read as one bore with the span its faces cover. Every
 * axis must run along Z.
 */
function boresOf(body: BodyRepresentation): Bore[] {
  const groups = new Map<string, Bore>();
  for (const face of body.topology?.faces ?? []) {
    const geometry = face.geometry;
    if (geometry?.surfaceType !== 'cylinder') continue;
    const { axisStart, axisEnd, radius } = geometry;
    if (!axisStart || !axisEnd || radius === undefined) {
      throw new Error('A cylindrical face without a measured axis.');
    }
    expect(
      Math.hypot(axisEnd.x - axisStart.x, axisEnd.y - axisStart.y),
      'axis along Z'
    ).toBeLessThan(1e-6);
    const key = [axisStart.x, axisStart.y, radius]
      .map((value) => value.toFixed(4))
      .join(',');
    const low = Math.min(axisStart.z, axisEnd.z);
    const high = Math.max(axisStart.z, axisEnd.z);
    const known = groups.get(key);
    groups.set(
      key,
      known
        ? {
            ...known,
            bottom: Math.min(known.bottom, low),
            top: Math.max(known.top, high)
          }
        : { x: axisStart.x, y: axisStart.y, radius, bottom: low, top: high }
    );
  }
  return [...groups.values()].sort((a, b) => a.x - b.x || a.y - b.y);
}

/** The bores found, as cut: R4 at `centres`, through all 8 mm of the pad. */
function expectBores(found: Bore[], centres: { x: number; y: number }[]) {
  expect(found).toHaveLength(centres.length);
  found.forEach((bore, index) => {
    expect(bore.x).toBeCloseTo(centres[index]!.x, 6);
    expect(bore.y).toBeCloseTo(centres[index]!.y, 6);
    expect(bore.radius).toBeCloseTo(BORE_RADIUS, 6);
    expect(bore.bottom).toBeCloseTo(0, 6);
    expect(bore.top).toBeCloseTo(8, 6);
  });
}

/**
 * Export `bodyId` as STEP, import the file into a new document and build
 * it: the solids the file declares, and the body it builds there.
 */
async function roundTrip(document: ProjectDocument, bodyId: BodyId) {
  const stepText = await adapter.exportStep(document, [bodyId]);
  const imported = importStepBody(createProjectDocument('Round trip', user), {
    name: 'Round trip',
    artifactId: `periodic-bores-${bodyId}`,
    sourceName: 'round-trip.step',
    stepText
  });
  const built = await synced(imported.document, imported.bodyId);
  return {
    solids: [...stepText.matchAll(/=\s*MANIFOLD_SOLID_BREP\s*\(/g)].length,
    withVoids: [...stepText.matchAll(/=\s*BREP_WITH_VOIDS\s*\(/g)].length,
    body: built.derived.bodyRepresentations[imported.bodyId]!
  };
}

/**
 * Hold `bodyId` as `document` holds it, and its STEP round trip, to
 * `volume` and to R4 through-bores at `centres`.
 */
async function expectPad(
  document: ProjectDocument,
  bodyId: BodyId,
  volume: number,
  centres: { x: number; y: number }[]
) {
  const body = document.derived.bodyRepresentations[bodyId]!;
  expect(requireExactBody(body).volume / volume - 1, 'volume').toBeCloseTo(0, 4);
  const again = await roundTrip(document, bodyId);
  expect({ solids: again.solids, withVoids: again.withVoids }).toEqual({
    solids: 1,
    withVoids: 0
  });
  expect(requireExactBody(again.body).volume / volume - 1, 'round-trip volume').toBeCloseTo(0, 4);
  expectBores(boresOf(requireExactBody(again.body)), centres);
}

const BOTH = [LEFT, RIGHT];

describe('#2372: enclosed bores in a periodic spline pad cut to three controls', () => {
  it('builds the four-control cubic pad with both bores, the starting model', async () => {
    const { document, cutId } = padWithBores(spline(FOUR_CONTROLS, 3), [
      bore(LEFT),
      bore(RIGHT)
    ]);
    const built = await synced(document, cutId);
    await expectPad(built, cutId, padVolume(FOUR_CONTROLS, 3, 2), BOTH);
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
      const fourControls = padVolume(FOUR_CONTROLS, 3, 2);
      const threeControls = padVolume(FOUR_CONTROLS.slice(0, 3), requested, 2);
      // The edit moves the body measurably, so keeping the old solid fails.
      expect(requireExactBody(before.derived.bodyRepresentations[cutId]!).volume).toBeCloseTo(
        fourControls,
        0
      );
      expect(Math.abs(fourControls - threeControls)).toBeGreaterThan(
        0.05 * fourControls
      );
      const after = await applyText(before, (text) =>
        degree(withoutFourthControl(text))
      );
      expect(storedSpline(after)).toEqual({
        degree: requested,
        points: FOUR_CONTROLS.slice(0, 3)
      });
      // The state Apply committed, and a fresh rebuild of that document.
      await expectPad(after, cutId, threeControls, BOTH);
      const rebuilt = await synced(after, cutId);
      await expectPad(rebuilt, cutId, threeControls, BOTH);
    },
    300_000
  );

  it('builds the three-control quadratic pad with the left bore alone, the issue control', async () => {
    const { document, cutId } = padWithBores(
      spline(FOUR_CONTROLS.slice(0, 3), 2),
      [bore(LEFT)]
    );
    const built = await synced(document, cutId);
    await expectPad(built, cutId, padVolume(FOUR_CONTROLS.slice(0, 3), 2, 1), [
      LEFT
    ]);
  }, 300_000);
});
