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
  type SketchSectionReference,
  type UnitSystem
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

    it('exports the solid ring to STEP and re-imports it as one valid solid', async () => {
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [arc(180, 360), arc(0, 180)])
      );
      const step = await adapter.exportStep(document, [bodyId]);
      expect(count(step, 'MANIFOLD_SOLID_BREP')).toBe(1);
      expect(count(step, 'CLOSED_SHELL')).toBe(1);
      expect(count(step, 'TOROIDAL_SURFACE')).toBe(2);
      // Capless: no planar end faces at all.
      expect(count(step, 'PLANE')).toBe(0);
      expect(count(step, 'ADVANCED_FACE')).toBe(2);
      const imported = importStepBody(
        createProjectDocument('Round trip', user),
        {
          name: 'Ring',
          artifactId: 'exact-sweep-ring-solid',
          sourceName: 'ring.step',
          stepText: step
        }
      );
      const rebuilt = await adapter.syncDocument(imported.document);
      expect(rebuilt.warnings).toEqual([]);
      const body = rebuilt.bodyRepresentations[imported.bodyId]!;
      expect(body.importedStepDeclaredSolidCount).toBe(1);
      expect(body.exportableStep).toBe(true);
      expect(rel(body.volume, SOLID_RING)).toBeLessThan(1e-6);
      expect(await adapter.exportIges(document, [bodyId])).toMatch(/186/);
    });

    it('refuses an exact file of the hollow ring, whose bore wall is filed in the outer shell', async () => {
      // The kernel returns the tube ring's outer and bore walls in one shell
      // though they share no edge. Written shell by shell that is one
      // CLOSED_SHELL in two parts, which ISO 10303-42 does not allow, so the
      // exact writers refuse the body by name; the model itself is sound.
      const { document, bodyId } = await built(
        sweepAlong(hollowStart(), [arc(180, 360), arc(0, 180)])
      );
      expect(document.derived.warnings).toEqual([]);
      const refusal = (format: string) =>
        `${format} export refused: "Ring" has a sealed internal cavity that the exact modeling engine recorded as a loose part of the outer surface, which an exact ${format} file cannot describe. Export "Ring" as a mesh (STL or 3MF) instead, or remove the cavity before exporting.`;
      await expect(adapter.exportStep(document, [bodyId])).rejects.toThrow(
        refusal('STEP')
      );
      await expect(
        adapter.exportStepReport(document, [bodyId], { protocol: 'ap242' })
      ).rejects.toThrow(refusal('STEP'));
      await expect(adapter.exportIges(document, [bodyId])).rejects.toThrow(
        refusal('IGES')
      );
      // The same ring from a circle and from a full-turn arc is the same
      // body, refused the same.
      for (const path of [[circle], [arc(180, 540)]]) {
        const other = await built(sweepAlong(hollowStart(), path));
        await expect(
          adapter.exportStep(other.document, [other.bodyId])
        ).rejects.toThrow(refusal('STEP'));
      }
    });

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

    // Review of #2455: the span is judged as drawn, before any wrapping. At
    // a radius of 100 m an arc 1e-8° short of a full turn has its ends
    // 0.0000175 mm apart, which the kernel sweeps as an open tube with two
    // caps; only ends that meet are a ring.
    const FAR = 100_000;
    const farArc = (
      startAngleDeg: number,
      endAngleDeg: number
    ): SketchObjectData => ({
      objectKind: 'arc',
      centerX: FAR,
      centerY: 0,
      radius: FAR,
      startAngleDeg,
      endAngleDeg
    });

    for (const [name, start, end] of [
      ['ending just short of a full turn', 180, 539.99999999],
      ['ending just before where it starts', 180, 179.99999999]
    ] as const) {
      it(`keeps a 100 m arc ${name} open, with its two caps`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(solidStart(), [farArc(start, end)])
        );
        expect(document.derived.warnings).toEqual([]);
        expect(document.derived.featureWarnings ?? []).toEqual([]);
        expect(surfaceCounts(document, bodyId).plane).toBe(2);
        expect(
          rel(
            document.derived.bodyRepresentations[bodyId]!.volume,
            2 * Math.PI ** 2 * FAR * OUTER ** 2
          )
        ).toBeLessThan(1e-9);
      });
    }

    it('closes a 100 m arc whose ends meet within what the kernel tells apart', async () => {
      // 1e-10° short: the ends are 0.00000017 mm apart, one point to the
      // kernel, so the path is the closed circle and the ring has no caps.
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [farArc(180, 539.9999999999)])
      );
      expect(document.derived.warnings).toEqual([]);
      expect(Object.keys(surfaceCounts(document, bodyId))).toEqual(['torus']);
    });

    for (const [startDeg, endDeg] of [
      [180, 541],
      [180, 900],
      [900, 180]
    ] as const) {
      it(`refuses an arc drawn from ${startDeg}° to ${endDeg}°, past the 360° a sketch arc may run`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(solidStart(), [arc(startDeg, endDeg)])
        );
        expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
        const [warning] = document.derived.featureWarnings ?? [];
        expect(warning!.message).toContain(
          'Sweep path arc must not run more than 360 degrees.'
        );
      });
    }

    it('refuses an arc one turn backwards, which the sketch draws as nothing', async () => {
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [arc(540, 180)])
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(warning!.message).toContain(
        'Sweep path arc must have a non-zero sweep.'
      );
    });

    it('refuses a sliver of an arc instead of sweeping the whole circle', async () => {
      // 1e-5° at radius 20 is a chord of 0.0000035 mm. The kernel reads arc
      // ends that close as a full circle, so this built a whole ring.
      const { document, bodyId } = await built(
        sweepAlong(solidStart(), [arc(180, 180.00001)])
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(warning!.message).toContain(
        'Sweep path arc must have a non-zero sweep.'
      );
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

    // Review of #2455: a sampled sweep splits an arc into quarter turns, so
    // an arc short of a full turn is open there whatever its gap.
    it('builds a sampled sweep along an arc 0.00001° short of a full turn, as before', async () => {
      const start = solidStart();
      const sketch = addSketchFeature(start.document, {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        object: arc(180, 539.99999)
      });
      const { document, bodyId } = await built(
        sweepProfile(sketch.document, {
          name: 'Sampled',
          profile: start.section,
          path: {
            sketchId: sketch.sketchId,
            entityIds: findSketch(sketch.document, sketch.sketchId)!.objectIds
          },
          mode: 'standard'
        })
      );
      expect(document.derived.featureWarnings ?? []).toEqual([]);
      expect(document.derived.warnings).toEqual([]);
      const body = document.derived.bodyRepresentations[bodyId]!;
      // Faceted (2.2% under the ring it nearly is), as it built before.
      expect(rel(body.volume, SOLID_RING)).toBeLessThan(0.03);
    });

    // The same R 20 mm arc, 0.00015 mm short of a full turn, drawn in each
    // unit: an open tube with two caps in all three. The kernel measures in
    // the document's unit, where in inches those ends are 0.0000059 apart,
    // close enough for one kernel edge to be the whole circle.
    const GAP_MM = 0.00015;
    for (const [units, millimetres] of [
      ['mm', 1],
      ['cm', 10],
      ['inch', 25.4]
    ] as [UnitSystem, number][]) {
      it(`reads an arc 0.00015 mm short of a full turn as open in ${units}`, async () => {
        const radius = PATH_RADIUS / millimetres;
        const short =
          (2 * Math.asin(GAP_MM / (2 * PATH_RADIUS)) * 180) / Math.PI;
        const start = profileSketch(
          createProjectDocument('Units', user, units),
          roundProfile(OUTER / millimetres)
        );
        const path: SketchObjectData = {
          objectKind: 'arc',
          centerX: radius,
          centerY: 0,
          radius,
          startAngleDeg: 180,
          endAngleDeg: 540 - short
        };
        const exact = await built(sweepAlong(start, [path]));
        expect(exact.document.derived.warnings).toEqual([]);
        expect(exact.document.derived.featureWarnings ?? []).toEqual([]);
        expect(surfaceCounts(exact.document, exact.bodyId).plane).toBe(2);
        expect(
          rel(
            exact.document.derived.bodyRepresentations[exact.bodyId]!.volume,
            SOLID_RING / millimetres ** 3
          )
        ).toBeLessThan(1e-5);
        // Within 0.000005 mm it is the closed circle in every unit.
        const closing =
          (2 * Math.asin(0.000005 / (2 * PATH_RADIUS)) * 180) / Math.PI;
        const ring = await built(
          sweepAlong(start, [{ ...path, endAngleDeg: 540 - closing }])
        );
        expect(ring.document.derived.warnings).toEqual([]);
        expect(Object.keys(surfaceCounts(ring.document, ring.bodyId))).toEqual([
          'torus'
        ]);
      });
    }

    // Review of #2455, round 3. The kernel joins path ends across a distance
    // that grows with how far the path stands from the origin, so 200 m out
    // it reads these ends as one point and refuses the open arc for the
    // corner it then finds there. Its join distance is not guessed at: the
    // arc is built as drawn, and read as the closed circle only when the
    // kernel has refused it open.
    const farStart = (units: UnitSystem, offset: number, radius: number) =>
      profileSketch(createProjectDocument('Far', user, units), {
        objectKind: 'circle',
        radius,
        centerX: offset,
        centerY: 0
      });
    const shortArc = (
      offset: number,
      radius: number,
      gap: number
    ): SketchObjectData => ({
      objectKind: 'arc',
      centerX: offset + radius,
      centerY: 0,
      radius,
      startAngleDeg: 180,
      endAngleDeg: 540 - (2 * Math.asin(gap / (2 * radius)) * 180) / Math.PI
    });

    for (const [units, millimetres, edges] of [
      ['mm', 1, 'one edge'],
      ['inch', 25.4, 'two edges'],
      // A metre document's kernel joins ends 0.001 mm apart at the origin
      // already, so there the arc is a ring at both places.
      ['m', 1000, 'two edges']
    ] as [UnitSystem, number, string][]) {
      for (const offsetMm of [0, 200_000]) {
        it(`builds an arc 0.00015 mm short of a full turn (${edges}) ${offsetMm} mm from the origin in ${units}`, async () => {
          const offset = offsetMm / millimetres;
          const radius = PATH_RADIUS / millimetres;
          const { document, bodyId } = await built(
            sweepAlong(farStart(units, offset, OUTER / millimetres), [
              shortArc(offset, radius, GAP_MM / millimetres)
            ])
          );
          expect(document.derived.warnings).toEqual([]);
          expect(document.derived.featureWarnings ?? []).toEqual([]);
          const counts = surfaceCounts(document, bodyId);
          if (offsetMm === 0 && units !== 'm') {
            // Where the kernel can tell the ends apart: a tube, two caps.
            expect(counts.plane).toBe(2);
          } else {
            // Where it cannot: the ring it reads the path as.
            expect(Object.keys(counts)).toEqual(['torus']);
          }
          expect(
            rel(
              document.derived.bodyRepresentations[bodyId]!.volume,
              SOLID_RING / millimetres ** 3
            )
          ).toBeLessThan(1e-5);
        });
      }
    }

    it('keeps the open arc’s refusal when the closed circle is refused too', async () => {
      // A disc of radius 25 reaches past the centre of a radius-20 path, so
      // no reading of it sweeps. 200 m out the kernel refuses the open arc
      // for the corner where it joins the ends, and then the closed circle
      // for a profile that reaches past the arc's axis: the refusal shown
      // is the first, of the path as drawn.
      const offset = 200_000;
      const { document, bodyId } = await built(
        sweepAlong(farStart('mm', offset, 25), [
          shortArc(offset, PATH_RADIUS, GAP_MM)
        ])
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(plainRefusal(warning!.message).message).toBe(
        'The sweep path has a 0° corner next to an arc. A mitre is cut only between straight lines: set Corners to Round, or join the arc tangentially.'
      );
    });

    it('leaves an arc drawn visibly short refused, never closed for it', async () => {
      // 0.05 mm short at radius 20, 100 km out, where the kernel joins ends
      // 0.1 mm apart. That gap is a quarter of a hundredth of the radius,
      // nothing the closed circle may stand in for, so the refusal stays.
      const offset = 100_000_000;
      const { document, bodyId } = await built(
        sweepAlong(farStart('mm', offset, OUTER), [
          shortArc(offset, PATH_RADIUS, 0.05)
        ])
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(plainRefusal(warning!.message).message).toBe(
        'The sweep path has a 0.1° corner next to an arc. A mitre is cut only between straight lines: set Corners to Round, or join the arc tangentially.'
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
