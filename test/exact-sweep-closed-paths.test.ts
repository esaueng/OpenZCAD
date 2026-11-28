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
import {
  plainRefusal,
  plainRefusalSentence
} from '../apps/web/src/lib/refusalLanguage';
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

    // Review of #2455, rounds 3 and 4. The kernel joins path ends across a
    // distance that grows with how far the path stands from the origin, so
    // far enough out it reads an arc's two ends as one point and refuses the
    // open arc for the corner it then finds there. That refusal is the
    // sweep's answer, as it is on main: an open arc is built as drawn and is
    // never read as the closed circle, because its gap may be meant.
    const CORNER_REFUSAL = (degrees: string) =>
      `The sweep path has a ${degrees}° corner next to an arc. A mitre is cut only between straight lines: set Corners to Round, or join the arc tangentially.`;
    const FOLD_REFUSAL =
      'The sweep would fold through itself: the path runs along the profile, or the profile is too big for a bend and reaches past the bend’s centre. Draw the profile across the path, or use a larger bend radius or a smaller profile.';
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
    const refusalOf = (document: ProjectDocument, bodyId: BodyId) => {
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      return plainRefusal(warning!.message).message;
    };

    // The arc 0.00015 mm short of a full turn, where the kernel joins its
    // ends: 200 m from the origin in millimetres and inches, and anywhere in
    // a metre document, whose kernel joins ends 0.001 mm apart at the origin
    // already. Main refuses each of these too; none is a ring.
    for (const [units, millimetres, offsetMm] of [
      ['mm', 1, 200_000],
      ['inch', 25.4, 200_000],
      ['m', 1000, 0],
      ['m', 1000, 200_000]
    ] as [UnitSystem, number, number][]) {
      it(`refuses an arc 0.00015 mm short of a full turn ${offsetMm} mm from the origin in ${units}, where the kernel joins its ends`, async () => {
        const offset = offsetMm / millimetres;
        const { document, bodyId } = await built(
          sweepAlong(farStart(units, offset, OUTER / millimetres), [
            shortArc(offset, PATH_RADIUS / millimetres, GAP_MM / millimetres)
          ])
        );
        expect(refusalOf(document, bodyId)).toBe(CORNER_REFUSAL('0'));
      });
    }

    // A C-clip: a disc of radius 3 carried round a radius-100 arc that stops
    // 0.09 mm short of closing. The opening is the part. Its gap is 0.0009
    // of the radius in every unit, and round 3's second reading of such an
    // arc made a capless closed ring of it 100 km from the origin.
    const CLIP_RADIUS = 100;
    const CLIP_GAP = 0.09;
    const CLIP_VOLUME =
      Math.PI *
      OUTER ** 2 *
      CLIP_RADIUS *
      (2 * Math.PI - 2 * Math.asin(CLIP_GAP / (2 * CLIP_RADIUS)));

    for (const [units, millimetres] of [
      ['mm', 1],
      ['inch', 25.4]
    ] as [UnitSystem, number][]) {
      for (const offsetMm of [0, 200_000]) {
        it(`builds a C-clip open, with its two caps, ${offsetMm} mm from the origin in ${units}`, async () => {
          const offset = offsetMm / millimetres;
          const { document, bodyId } = await built(
            sweepAlong(farStart(units, offset, OUTER / millimetres), [
              shortArc(
                offset,
                CLIP_RADIUS / millimetres,
                CLIP_GAP / millimetres
              )
            ])
          );
          expect(document.derived.warnings).toEqual([]);
          expect(document.derived.featureWarnings ?? []).toEqual([]);
          expect(surfaceCounts(document, bodyId)).toEqual({
            plane: 2,
            torus: 1
          });
          expect(
            rel(
              document.derived.bodyRepresentations[bodyId]!.volume,
              CLIP_VOLUME / millimetres ** 3
            )
          ).toBeLessThan(1e-9);
        });
      }

      it(`never closes a C-clip into a ring 100 km from the origin in ${units}`, async () => {
        // There the kernel joins ends 0.1 mm apart and refuses the arc, as
        // it does on main. The clip is refused; its opening is not sealed.
        const offset = 100_000_000 / millimetres;
        const { document, bodyId } = await built(
          sweepAlong(farStart(units, offset, OUTER / millimetres), [
            shortArc(offset, CLIP_RADIUS / millimetres, CLIP_GAP / millimetres)
          ])
        );
        expect(refusalOf(document, bodyId)).toBe(CORNER_REFUSAL('0.1'));
      });
    }

    it('shows the open arc’s own refusal for a profile too big for it, as main does', async () => {
      // A disc of radius 25 reaches past the centre of a radius-20 path, so
      // nothing sweeps it. Where the kernel keeps the arc's ends apart it
      // says so: at the origin, and 200 m out when the arc stops 0.05 mm
      // short.
      for (const [offset, gap] of [
        [0, GAP_MM],
        [200_000, 0.05]
      ] as const) {
        const { document, bodyId } = await built(
          sweepAlong(farStart('mm', offset, 25), [
            shortArc(offset, PATH_RADIUS, gap)
          ])
        );
        expect(refusalOf(document, bodyId), `${offset}`).toBe(FOLD_REFUSAL);
      }
      // 200 m out with the ends 0.00015 mm apart the kernel joins them and
      // refuses the path for that corner before it looks at the profile.
      // That is the open build's refusal, the same as main's: no second
      // sweep is tried, so none can stand in front of it or behind it.
      const { document, bodyId } = await built(
        sweepAlong(farStart('mm', 200_000, 25), [
          shortArc(200_000, PATH_RADIUS, GAP_MM)
        ])
      );
      expect(refusalOf(document, bodyId)).toBe(CORNER_REFUSAL('0'));
    });

    it('leaves an arc drawn visibly short refused, never closed for it', async () => {
      // 0.05 mm short at radius 20, 100 km out, where the kernel joins ends
      // 0.1 mm apart: refused for the corner, as on main.
      const offset = 100_000_000;
      const { document, bodyId } = await built(
        sweepAlong(farStart('mm', offset, OUTER), [
          shortArc(offset, PATH_RADIUS, 0.05)
        ])
      );
      expect(refusalOf(document, bodyId)).toBe(CORNER_REFUSAL('0.1'));
    });

    // Review of #2455, round 5. 100 km from the origin the kernel joins path
    // ends 0.1 mm apart. An arc of radius 100 m that stops 0.05 mm short of
    // a full turn is carried by one kernel edge whose ends it joins without
    // a word: the sweep comes back as two toroidal faces and no caps, a
    // closed ring for a path drawn open. Main refuses this sweep. The result
    // is checked for its two end caps and the ring is refused by name.
    const JOINED_REFUSAL =
      'The exact modeling engine joined the ends of this open sweep path into a ring. Close the path, or leave a larger gap between its ends.';
    const RING_OFFSET_MM = 100_000_000;
    const RING_RADIUS_MM = 100_000;
    const RING_DISC_MM = 50;
    for (const [units, millimetres] of [
      ['mm', 1],
      ['inch', 25.4]
    ] as [UnitSystem, number][]) {
      it(`refuses the ring the kernel makes of an arc 0.05 mm short of a full turn 100 km out in ${units}`, async () => {
        const offset = RING_OFFSET_MM / millimetres;
        const radius = RING_RADIUS_MM / millimetres;
        const { document, bodyId } = await built(
          sweepAlong(farStart(units, offset, RING_DISC_MM / millimetres), [
            {
              objectKind: 'arc',
              centerX: offset + radius,
              centerY: 0,
              radius,
              startAngleDeg: 180,
              // 0.05 mm of chord at this radius, whatever the unit.
              endAngleDeg: 539.9999713521103
            }
          ])
        );
        expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
        const [warning] = document.derived.featureWarnings ?? [];
        expect(warning!.kernelRefusal).toMatchObject({
          category: 'unsupported',
          code: 'sweep-path:open-ends-joined'
        });
        // What the History card shows, with the feature's name taken off.
        expect(
          plainRefusalSentence(
            warning!.message,
            warning!.kernelRefusal,
            null,
            'Ring'
          )
        ).toBe(JOINED_REFUSAL);
      });

      it(`still builds a ring round the same circle drawn closed 100 km out in ${units}`, async () => {
        const offset = RING_OFFSET_MM / millimetres;
        const radius = RING_RADIUS_MM / millimetres;
        for (const path of [
          {
            objectKind: 'circle',
            centerX: offset + radius,
            centerY: 0,
            radius
          },
          {
            objectKind: 'arc',
            centerX: offset + radius,
            centerY: 0,
            radius,
            startAngleDeg: 180,
            endAngleDeg: 540
          }
        ] satisfies SketchObjectData[]) {
          const { document, bodyId } = await built(
            sweepAlong(farStart(units, offset, RING_DISC_MM / millimetres), [
              path
            ])
          );
          expect(document.derived.featureWarnings ?? []).toEqual([]);
          expect(Object.keys(surfaceCounts(document, bodyId))).toEqual([
            'torus'
          ]);
          expect(
            rel(
              document.derived.bodyRepresentations[bodyId]!.volume,
              (2 * Math.PI ** 2 * RING_RADIUS_MM * RING_DISC_MM ** 2) /
                millimetres ** 3
            )
          ).toBeLessThan(1e-9);
        }
      });
    }

    // The check is of the solid, so it holds for any path and profile. The
    // second case is the one a count of faces that measure like the profile
    // would pass: a square of side 10 round a square path of side 20 has
    // inner walls that are 10 by 10 too, and the ring has sixteen planar
    // faces. None of them is the profile, lying where it was drawn.
    for (const [name, profile, path] of [
      [
        'two semicircles, the second stopping 0.05 mm short',
        {
          objectKind: 'circle',
          radius: RING_DISC_MM,
          centerX: RING_OFFSET_MM,
          centerY: 0
        },
        [
          {
            objectKind: 'arc',
            centerX: RING_OFFSET_MM + RING_RADIUS_MM,
            centerY: 0,
            radius: RING_RADIUS_MM,
            startAngleDeg: 180,
            endAngleDeg: 360
          },
          {
            objectKind: 'arc',
            centerX: RING_OFFSET_MM + RING_RADIUS_MM,
            centerY: 0,
            radius: RING_RADIUS_MM,
            startAngleDeg: 0,
            endAngleDeg: 179.9999713521103
          }
        ]
      ],
      [
        'a square of lines, the last stopping 0.05 mm short, under a square profile',
        {
          objectKind: 'rectangle',
          width: 10,
          height: 10,
          centerX: RING_OFFSET_MM,
          centerY: 0
        },
        [
          [0, 0, 0, 20],
          [0, 20, 20, 20],
          [20, 20, 20, 0],
          [20, 0, 0.05, 0]
        ].map(([x1, y1, x2, y2]) => ({
          objectKind: 'line',
          x1: RING_OFFSET_MM + x1!,
          y1: y1!,
          x2: RING_OFFSET_MM + x2!,
          y2: y2!
        }))
      ]
    ] satisfies [string, SketchObjectData, SketchObjectData[]][]) {
      it(`refuses the ring the kernel makes 100 km out of ${name}`, async () => {
        const { document, bodyId } = await built(
          sweepAlong(
            profileSketch(createProjectDocument('Far', user), profile),
            path
          )
        );
        expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
        const [warning] = document.derived.featureWarnings ?? [];
        expect(warning!.kernelRefusal).toMatchObject({
          code: 'sweep-path:open-ends-joined'
        });
        expect(warning!.message).toContain(JOINED_REFUSAL);
      });
    }

    it('still builds the square ring 100 km out when its path is drawn closed', async () => {
      const { document, bodyId } = await built(
        sweepAlong(
          profileSketch(createProjectDocument('Far', user), {
            objectKind: 'rectangle',
            width: 10,
            height: 10,
            centerX: RING_OFFSET_MM,
            centerY: 0
          }),
          [
            [0, 0, 0, 20],
            [0, 20, 20, 20],
            [20, 20, 20, 0],
            [20, 0, 0, 0]
          ].map(([x1, y1, x2, y2]) => ({
            objectKind: 'line',
            x1: RING_OFFSET_MM + x1!,
            y1: y1!,
            x2: RING_OFFSET_MM + x2!,
            y2: y2!
          }))
        )
      );
      expect(document.derived.featureWarnings ?? []).toEqual([]);
      expect(surfaceCounts(document, bodyId)).toEqual({ plane: 16 });
      expect(
        rel(document.derived.bodyRepresentations[bodyId]!.volume, 8000)
      ).toBeLessThan(1e-9);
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
