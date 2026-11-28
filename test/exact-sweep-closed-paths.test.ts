import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  addSketchObjects,
  createProjectDocument,
  findSketch,
  importStepBody,
  sweepProfile,
  type SweepInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type ProjectDocument,
  type SketchObjectData,
  type SketchSectionReference
} from '@openzcad/shared';
import { plainRefusal } from '../apps/web/src/lib/refusalLanguage';
import {
  profileSketch,
  ringProfileSketch,
  roundProfile
} from './fixtures/swept-elbow';

/**
 * An exact sweep round a closed circular path (#2331, #2332): a tangent
 * chain of arcs that returns to its start, a sketch Circle, or one arc drawn
 * through a full turn. Each is a capless ring of toroidal faces whose volume
 * is Pappus's: the section's area times the circle its centroid travels.
 *
 * The pinned kernel builds these rings but its fast `volume` reads them as
 * nothing (and reads a holed section carried round any arc as its end caps
 * alone), which the positive-volume gate took for an empty solid.
 */
const user = toUserId('user_exact_sweep_closed');

const PATH_RADIUS = 20;
const OUTER = 3;
const BORE = 1.8;
/** 3553.057584 mm³. */
const SOLID_RING = 2 * Math.PI ** 2 * PATH_RADIUS * OUTER ** 2;
/** 2273.956854 mm³. */
const HOLLOW_RING = 2 * Math.PI ** 2 * PATH_RADIUS * (OUTER ** 2 - BORE ** 2);

/** An arc of the path circle: centre (20, 0) on the front plane. */
const arc = (startAngleDeg: number, endAngleDeg: number): SketchObjectData => ({
  objectKind: 'arc',
  centerX: PATH_RADIUS,
  centerY: 0,
  radius: PATH_RADIUS,
  startAngleDeg,
  endAngleDeg
});
const circle: SketchObjectData = {
  objectKind: 'circle',
  centerX: PATH_RADIUS,
  centerY: 0,
  radius: PATH_RADIUS
};

/** Each starts at the profile, at the origin (the circle's 180° point). */
const closedPaths: [string, SketchObjectData[]][] = [
  ['two tangent semicircles', [arc(180, 360), arc(0, 180)]],
  [
    'four quarter arcs',
    [arc(180, 270), arc(270, 360), arc(0, 90), arc(90, 180)]
  ],
  ['a sketch circle', [circle]],
  ['an arc through a full turn', [arc(180, 540)]]
];

type Start = { document: ProjectDocument; section: SketchSectionReference };

function sweepAlong(
  start: Start,
  path: readonly SketchObjectData[],
  options: Partial<SweepInput> = {}
) {
  const [first, ...rest] = path;
  const sketch = addSketchFeature(start.document, {
    name: 'Path',
    plane: 'XZ',
    offset: 0,
    object: first!
  });
  const document =
    rest.length === 0
      ? sketch.document
      : addSketchObjects(sketch.document, {
          sketchId: sketch.sketchId,
          objects: [...rest]
        }).document;
  return sweepProfile(document, {
    name: 'Ring',
    profile: start.section,
    path: {
      sketchId: sketch.sketchId,
      entityIds: findSketch(document, sketch.sketchId)!.objectIds
    },
    mode: 'standard',
    construction: 'in-place',
    ...options
  });
}

function surfaceCounts(document: ProjectDocument, bodyId: BodyId) {
  const counts: Record<string, number> = {};
  for (const face of document.derived.bodyRepresentations[bodyId]!.topology!
    .faces) {
    const type = face.geometry?.surfaceType ?? 'unknown';
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

const rel = (measured: number, exact: number) =>
  Math.abs(measured - exact) / exact;

const count = (text: string, entity: string) =>
  text.split(`${entity}(`).length - 1;

describe(
  'exact sweeps round a closed path (#2331, #2332)',
  { timeout: 180_000 },
  () => {
    let adapter: ExactKernelAdapter;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    });

    afterAll(() => adapter.dispose());

    async function built(swept: { document: ProjectDocument; bodyId: BodyId }) {
      const derived = await adapter.syncDocument(swept.document);
      return { document: { ...swept.document, derived }, bodyId: swept.bodyId };
    }

    const solidStart = () =>
      profileSketch(createProjectDocument('Ring', user), roundProfile(OUTER));
    const hollowStart = () =>
      ringProfileSketch(createProjectDocument('Tube ring', user), OUTER, BORE);

    for (const [name, path] of closedPaths) {
      it(`sweeps a disc round ${name} into a capless ring at Pappus's volume`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(solidStart(), path)
        );
        expect(document.derived.warnings).toEqual([]);
        const counts = surfaceCounts(document, bodyId);
        // No end caps: every face is a piece of the one torus.
        expect(Object.keys(counts)).toEqual(['torus']);
        expect(
          rel(document.derived.bodyRepresentations[bodyId]!.volume, SOLID_RING)
        ).toBeLessThan(1e-9);
      });

      it(`sweeps a tube wall round ${name} into a hollow ring at its net volume`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(hollowStart(), path)
        );
        expect(document.derived.warnings).toEqual([]);
        expect(Object.keys(surfaceCounts(document, bodyId))).toEqual(['torus']);
        expect(
          rel(document.derived.bodyRepresentations[bodyId]!.volume, HOLLOW_RING)
        ).toBeLessThan(1e-9);
      });
    }

    it('seams a circle path at the profile, so it builds the ring an arc from there does', async () => {
      const fromCircle = await built(sweepAlong(solidStart(), [circle]));
      const fromArc = await built(sweepAlong(solidStart(), [arc(180, 540)]));
      const faces = (result: typeof fromCircle) =>
        result.document.derived.bodyRepresentations[
          result.bodyId
        ]!.topology!.faces.map((face) => face.geometry?.area)
          .sort()
          .map((area) => Number(area!.toFixed(6)));
      expect(faces(fromCircle)).toEqual(faces(fromArc));
    });

    for (const [name, start, exact, tori] of [
      ['solid', solidStart, SOLID_RING, 2],
      ['hollow', hollowStart, HOLLOW_RING, 4]
    ] as const) {
      it(`exports the ${name} ring to STEP and re-imports it as one valid solid`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(start(), [arc(180, 360), arc(0, 180)])
        );
        const step = await adapter.exportStep(document, [bodyId]);
        expect(count(step, 'MANIFOLD_SOLID_BREP')).toBe(1);
        expect(count(step, 'TOROIDAL_SURFACE')).toBe(tori);
        // Capless: no planar end faces at all.
        expect(count(step, 'PLANE')).toBe(0);
        expect(count(step, 'ADVANCED_FACE')).toBe(tori);
        const imported = importStepBody(
          createProjectDocument('Round trip', user),
          {
            name: 'Ring',
            artifactId: `exact-sweep-ring-${name}`,
            sourceName: 'ring.step',
            stepText: step
          }
        );
        const rebuilt = await adapter.syncDocument(imported.document);
        expect(rebuilt.warnings).toEqual([]);
        const body = rebuilt.bodyRepresentations[imported.bodyId]!;
        expect(body.importedStepDeclaredSolidCount).toBe(1);
        expect(body.exportableStep).toBe(true);
        expect(rel(body.volume, exact)).toBeLessThan(1e-6);
      });
    }

    it('measures the 359° tube control exactly, where the kernel read almost nothing', async () => {
      // #2331's control: the last arc one degree short. It always built; its
      // volume read 0.00016 mm³ instead of 2267.64.
      const { document, bodyId } = await built(
        sweepAlong(hollowStart(), [arc(180, 360), arc(0, 179)])
      );
      expect(document.derived.warnings).toEqual([]);
      expect(surfaceCounts(document, bodyId)).toEqual({ plane: 2, torus: 4 });
      expect(
        rel(
          document.derived.bodyRepresentations[bodyId]!.volume,
          (HOLLOW_RING * 359) / 360
        )
      ).toBeLessThan(1e-9);
    });

    it('still refuses an arc with no sweep, building nothing', async () => {
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [arc(180, 180)])
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(warning!.message).toContain(
        'Sweep path arc must have a non-zero sweep.'
      );
    });

    it('says a closed path has no end for a profile position to start from', async () => {
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [circle], {
          profilePosition: 'closest-endpoint'
        })
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(plainRefusal(warning!.message).message).toBe(
        'A profile position applies to an open path on a sweep that turns with it, with no twist, scale, guide rail or parallel orientation.'
      );
    });

    it('tells a sampled sweep that only an exact one follows a closed curve', async () => {
      for (const path of [[circle], [arc(180, 540)]]) {
        const start = solidStart();
        const sketch = addSketchFeature(start.document, {
          name: 'Path',
          plane: 'XZ',
          offset: 0,
          object: path[0]!
        });
        const swept = sweepProfile(sketch.document, {
          name: 'Sampled',
          profile: start.section,
          path: {
            sketchId: sketch.sketchId,
            entityIds: findSketch(sketch.document, sketch.sketchId)!.objectIds
          },
          mode: 'standard'
        });
        const { document, bodyId } = await built(swept);
        expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
        const [warning] = document.derived.featureWarnings ?? [];
        expect(warning!.message).toContain(
          'only an exact sweep follows it as a path'
        );
      }
    });
  }
);
