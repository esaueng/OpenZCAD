import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  addSketchObjects,
  assertDocumentContentCommandSchema,
  assertDocumentContentSchema,
  createProjectDocument,
  findSketch,
  renameParameter,
  setParameter,
  sweepProfile,
  type SweepInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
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
 * M04 (schema v135): round corners on an exact sweep. Each corner of the
 * path, between straight runs or beside an arc in the corner's plane, is
 * rounded by the arc of the corner radius tangent to both sides; the
 * profile's centroid rides the rounded centre line, so by Pappus the volume
 * is the profile's area times that line's length.
 */
const user = toUserId('user_exact_sweep_round');

function sweepWith(
  start: { document: ProjectDocument; section: SketchSectionReference },
  path: readonly SketchObjectData[],
  options: Pick<SweepInput, 'cornerRadius' | 'orientation'>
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
    name: 'Rounded',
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

/** Up 20, then 20 across. */
const ell: SketchObjectData[] = [
  { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 },
  { objectKind: 'line', x1: 0, y1: 20, x2: 20, y2: 20 }
];

/** Up 20, then a radius-10 arc leaving square to the line, along +x. */
const lineThenArc: SketchObjectData[] = [
  { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 },
  {
    objectKind: 'arc',
    centerX: 0,
    centerY: 30,
    radius: 10,
    startAngleDeg: 270,
    endAngleDeg: 360
  }
];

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

describe('exact sweep round corners (M04, v135)', { timeout: 120_000 }, () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  afterAll(() => adapter.dispose());

  async function built(swept: { document: ProjectDocument; bodyId: BodyId }) {
    const derived = await adapter.syncDocument(swept.document);
    return { document: { ...swept.document, derived }, bodyId: swept.bodyId };
  }

  it('writes the schema it introduces', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(135);
  });

  it('rounds a square corner of a tube into one torus band', async () => {
    const start = profileSketch(
      createProjectDocument('Round', user),
      roundProfile(1)
    );
    const { document, bodyId } = await built(
      sweepWith(start, ell, { cornerRadius: 5 })
    );
    expect(document.derived.warnings).toEqual([]);
    expect(surfaceCounts(document, bodyId)).toEqual({
      plane: 2,
      cylinder: 2,
      torus: 1
    });
    const centreLine = 2 * 15 + 5 * (Math.PI / 2);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        Math.PI * centreLine
      )
    ).toBeLessThan(1e-9);
  });

  it('rounds a corner next to an arc, which a mitre cannot take', async () => {
    const start = profileSketch(
      createProjectDocument('By an arc', user),
      roundProfile(1)
    );
    const { document, bodyId } = await built(
      sweepWith(start, lineThenArc, { cornerRadius: 2 })
    );
    expect(document.derived.warnings).toEqual([]);
    // The line offset by 2 meets the arc's circle offset to 12; the line
    // keeps 20 − (√140 − 10), the fillet and the arc each π/2 − θ, sin θ = 1/6.
    const theta = Math.asin(1 / 6);
    const centreLine =
      20 -
      (Math.sqrt(140) - 10) +
      2 * (Math.PI / 2 - theta) +
      10 * (Math.PI / 2 - theta);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        Math.PI * centreLine
      )
    ).toBeLessThan(1e-9);
  });

  it('refuses a radius that does not fit, in a plain sentence', async () => {
    const start = profileSketch(
      createProjectDocument('Too big', user),
      roundProfile(1)
    );
    const { document, bodyId } = await built(
      sweepWith(start, ell, { cornerRadius: 25 })
    );
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    const [warning] = document.derived.featureWarnings ?? [];
    expect(plainRefusal(warning!.message).message).toBe(
      'A round corner of radius 25 does not fit the curves beside it. Use a smaller corner radius.'
    );
  });

  // #2330: up 25, across 30, up 18. Two rounds of radius 15 take 15 off
  // each end of the middle line, all of it, and meet at its midpoint.
  const elbows: SketchObjectData[] = [
    { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 25 },
    { objectKind: 'line', x1: 0, y1: 25, x2: 30, y2: 25 },
    { objectKind: 'line', x1: 30, y1: 25, x2: 30, y2: 43 }
  ];
  const tubeWall = Math.PI * (3 ** 2 - 1.8 ** 2);

  it('joins two rounds that exactly consume the straight between them', async () => {
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Touching', user), 3, 1.8),
        elbows,
        { cornerRadius: 15 }
      )
    );
    expect(document.derived.warnings).toEqual([]);
    // No middle cylinder: an outer and a bore wall on each leg and each bend.
    expect(surfaceCounts(document, bodyId)).toEqual({
      plane: 2,
      cylinder: 4,
      torus: 4
    });
    // 1087.976278 mm³, the tangent-arc control's volume.
    const centreLine = 10 + 3 + 2 * 15 * (Math.PI / 2);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        tubeWall * centreLine
      )
    ).toBeLessThan(1e-9);
  });

  it('builds the same body as the rounds drawn as tangent arcs', async () => {
    const drawn: SketchObjectData[] = [
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 10 },
      {
        objectKind: 'arc',
        centerX: 15,
        centerY: 10,
        radius: 15,
        startAngleDeg: 90,
        endAngleDeg: 180
      },
      {
        objectKind: 'arc',
        centerX: 15,
        centerY: 40,
        radius: 15,
        startAngleDeg: 270,
        endAngleDeg: 360
      },
      { objectKind: 'line', x1: 30, y1: 40, x2: 30, y2: 43 }
    ];
    const start = () =>
      profileSketch(createProjectDocument('Control', user), roundProfile(3));
    const rounded = await built(
      sweepWith(start(), elbows, { cornerRadius: 15 })
    );
    const control = await built(sweepWith(start(), drawn, {}));
    expect(rounded.document.derived.warnings).toEqual([]);
    expect(control.document.derived.warnings).toEqual([]);
    expect(surfaceCounts(rounded.document, rounded.bodyId)).toEqual(
      surfaceCounts(control.document, control.bodyId)
    );
    expect(
      rel(
        rounded.document.derived.bodyRepresentations[rounded.bodyId]!.volume,
        control.document.derived.bodyRepresentations[control.bodyId]!.volume
      )
    ).toBeLessThan(1e-12);
  });

  it('keeps the kernel’s own rounding while a piece of the straight is left', async () => {
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Nearly', user), 3, 1.8),
        elbows,
        { cornerRadius: 14.9 }
      )
    );
    expect(document.derived.warnings).toEqual([]);
    expect(surfaceCounts(document, bodyId)).toEqual({
      plane: 2,
      cylinder: 6,
      torus: 4
    });
    const centreLine = 10.1 + 0.2 + 3.1 + 2 * 14.9 * (Math.PI / 2);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        tubeWall * centreLine
      )
    ).toBeLessThan(1e-9);
  });

  it('still refuses rounds that overlap on the straight between them', async () => {
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Overlap', user), 3, 1.8),
        elbows,
        { cornerRadius: 15.1 }
      )
    );
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    const [warning] = document.derived.featureWarnings ?? [];
    expect(plainRefusal(warning!.message).message).toBe(
      'A round corner of radius 15.1 does not fit the curves beside it. Use a smaller corner radius.'
    );
  });

  // Review of #2455. The same path a thousand times larger: the rounds of
  // radius 15000 still exactly consume the 30 m straight.
  const farElbows: SketchObjectData[] = [
    { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 25_000 },
    { objectKind: 'line', x1: 0, y1: 25_000, x2: 30_000, y2: 25_000 },
    { objectKind: 'line', x1: 30_000, y1: 25_000, x2: 30_000, y2: 43_000 }
  ];

  it('joins the rounds on a path a thousand times larger', async () => {
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Far', user), 3, 1.8),
        farElbows,
        { cornerRadius: 15_000 }
      )
    );
    expect(document.derived.warnings).toEqual([]);
    expect(surfaceCounts(document, bodyId)).toEqual({
      plane: 2,
      cylinder: 4,
      torus: 4
    });
    const centreLine = 10_000 + 3_000 + 2 * 15_000 * (Math.PI / 2);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        tubeWall * centreLine
      )
    ).toBeLessThan(1e-9);
  });

  it('refuses rounds that overlap by 0.00002 mm on a 30 m straight', async () => {
    // Radius 15000.00001 takes 0.00001 mm too much off each end: a real
    // overlap, far outside what the arithmetic can lose.
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Far overlap', user), 3, 1.8),
        farElbows,
        { cornerRadius: 15_000.00001 }
      )
    );
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    const [warning] = document.derived.featureWarnings ?? [];
    expect(plainRefusal(warning!.message).message).toBe(
      'A round corner of radius 15000.00001 does not fit the curves beside it. Use a smaller corner radius.'
    );
  });

  // Review of #2455: a real overlap is one wherever the path stands. Rounds
  // of 15.000002 overlap by 0.000004 mm on the 30 mm straight, at the origin
  // and 10 km along x, where the coordinates can lose only 0.00000007 mm.
  for (const offset of [0, 10_000_000]) {
    const moved = elbows.map((entry) =>
      entry.objectKind === 'line'
        ? {
            ...entry,
            x1: Number(entry.x1) + offset,
            x2: Number(entry.x2) + offset
          }
        : entry
    );
    const start = () =>
      profileSketch(createProjectDocument('Moved', user), {
        objectKind: 'circle',
        radius: 3,
        centerX: offset,
        centerY: 0
      });

    it(`joins rounds that exactly consume the straight ${offset} mm along x`, async () => {
      const { document, bodyId } = await built(
        sweepWith(start(), moved, { cornerRadius: 15 })
      );
      expect(document.derived.warnings).toEqual([]);
      expect(surfaceCounts(document, bodyId)).toEqual({
        plane: 2,
        cylinder: 2,
        torus: 2
      });
    });

    it(`refuses rounds that overlap by 0.000004 mm ${offset} mm along x`, async () => {
      const { document, bodyId } = await built(
        sweepWith(start(), moved, { cornerRadius: 15.000002 })
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(plainRefusal(warning!.message).message).toBe(
        'A round corner of radius 15.000002 does not fit the curves beside it. Use a smaller corner radius.'
      );
    });
  }

  // Review of #2455, round 3. Up 25, across 30.2, up 18, rounded at 15.1:
  // the rounds exactly consume the middle line. 10 km along x the line's
  // ends are stored to the nearest 0.0000000019 mm and it reads 7.45e-10 mm
  // from 30.2, which a tolerance of 1e-12 of the line took for an overlap.
  for (const offset of [0, 10_000_000]) {
    it(`joins 15.1 mm rounds that exactly consume a 30.2 mm straight ${offset} mm along x`, async () => {
      const path: SketchObjectData[] = [
        { objectKind: 'line', x1: offset, y1: 0, x2: offset, y2: 25 },
        { objectKind: 'line', x1: offset, y1: 25, x2: offset + 30.2, y2: 25 },
        {
          objectKind: 'line',
          x1: offset + 30.2,
          y1: 25,
          x2: offset + 30.2,
          y2: 43
        }
      ];
      const { document, bodyId } = await built(
        sweepWith(
          profileSketch(createProjectDocument('Moved 15.1', user), {
            objectKind: 'circle',
            radius: 3,
            centerX: offset,
            centerY: 0
          }),
          path,
          { cornerRadius: 15.1 }
        )
      );
      expect(document.derived.warnings).toEqual([]);
      expect(document.derived.featureWarnings ?? []).toEqual([]);
      expect(surfaceCounts(document, bodyId)).toEqual({
        plane: 2,
        cylinder: 2,
        torus: 2
      });
      const centreLine = 9.9 + 2.9 + 2 * 15.1 * (Math.PI / 2);
      expect(
        rel(
          document.derived.bodyRepresentations[bodyId]!.volume,
          Math.PI * 9 * centreLine
        )
      ).toBeLessThan(1e-6);
    });
  }

  // Two 100 m rounds each consume 50 mm on the middle line. A real
  // 5e-8 mm overlap is below the kernel's linear tolerance, but larger
  // than the error of the sketch's tangent-point calculation.
  function shallowRounds(
    middle: number,
    gap = 0,
    { radius = 1e5, opposite = false, shift = 0, omit = false } = {}
  ) {
    const turn = 2 * Math.atan(50 / radius);
    const bend = {
      x: middle * Math.sin(turn),
      y: 100 + middle * Math.cos(turn)
    };
    const lastTurn = opposite ? 0 : 2 * turn;
    const lastX = bend.x + shift;
    return built(
      sweepWith(
        profileSketch(createProjectDocument('Shallow', user), roundProfile(3)),
        [
          { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 100 - gap },
          { objectKind: 'line', x1: 0, y1: 100, x2: bend.x, y2: bend.y },
          {
            objectKind: 'line',
            x1: lastX,
            y1: bend.y,
            x2: lastX + 100 * Math.sin(lastTurn),
            y2: bend.y + 100 * Math.cos(lastTurn)
          }
        ],
        omit ? {} : { cornerRadius: radius }
      )
    );
  }

  it.each([0, 1e-10])(
    'builds two meeting 100 m rounds with a %s mm joint gap',
    async (gap) => {
      const { document, bodyId } = await shallowRounds(100, gap);
      expect(document.derived.warnings).toEqual([]);
      expect(surfaceCounts(document, bodyId)).toEqual({
        plane: 2,
        cylinder: 2,
        torus: 2
      });
      const length = 100 + 4e5 * Math.atan(50 / 1e5);
      expect(
        rel(
          document.derived.bodyRepresentations[bodyId]!.volume,
          Math.PI * 9 * length
        )
      ).toBeLessThan(1e-6);
    }
  );

  it.each([0, 1e-10])(
    'refuses 100 m rounds overlapping by 5e-8 mm with a %s mm joint gap',
    async (gap) => {
      const { document, bodyId } = await shallowRounds(100 - 5e-8, gap);
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      const [warning] = document.derived.featureWarnings ?? [];
      expect(plainRefusal(warning!.message).message).toBe(
        'A round corner of radius 100000 does not fit the curves beside it. Use a smaller corner radius.'
      );
    }
  );

  it.each([-1e-10, 0, 1e-10])(
    'refuses overlapping opposite rounds with a %s mm transverse gap',
    async (shift) => {
      const { document, bodyId } = await shallowRounds(100 - 5e-8, 0, {
        opposite: true,
        shift
      });
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      expect(
        document.derived.featureWarnings?.[0]?.kernelRefusal
      ).toMatchObject({
        code: 'exact_sweep_refused'
      });
    }
  );

  it('leaves turns within the kernel tangent tolerance unrounded', async () => {
    const middle = 100 - 5e-8;
    const { document, bodyId } = await shallowRounds(middle, 0, {
      radius: 2e8
    });
    expect(document.derived.warnings).toEqual([]);
    expect(document.derived.featureWarnings ?? []).toEqual([]);
    expect(
      rel(
        document.derived.bodyRepresentations[bodyId]!.volume,
        Math.PI * 9 * (200 + middle)
      )
    ).toBeLessThan(1e-6);
  });

  it('preserves an unrounded sweep when the kernel treats both turns as tangent', async () => {
    const middle = 100 - 5e-8;
    const options = {
      radius: 50 / Math.tan(1.00001e-6 / 2),
      opposite: true,
      shift: -1e-10
    };
    const plain = await shallowRounds(middle, 0, { ...options, omit: true });
    const rounded = await shallowRounds(middle, 0, options);
    for (const { document, bodyId } of [plain, rounded]) {
      expect(document.derived.warnings).toEqual([]);
      expect(document.derived.featureWarnings ?? []).toEqual([]);
      expect(surfaceCounts(document, bodyId).torus).toBeUndefined();
      expect(document.derived.bodyRepresentations[bodyId]!.volume).toBeCloseTo(
        8482.300163277298,
        6
      );
    }
    expect(surfaceCounts(rounded.document, rounded.bodyId)).toEqual(
      surfaceCounts(plain.document, plain.bodyId)
    );
  });

  it('still refuses overlapping rounds just above the kernel tangent cutoff', async () => {
    const { document, bodyId } = await shallowRounds(100 - 5e-8, 0, {
      radius: 50 / Math.tan(1.00005e-6 / 2),
      opposite: true,
      shift: -1e-10
    });
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    expect(document.derived.featureWarnings?.[0]?.kernelRefusal).toMatchObject({
      code: 'exact_sweep_refused'
    });
  });

  // The second line starts just below the previous tip. Closing the loop
  // moves it onto that tip, changing which shallow corners Remus rounds.
  function closedShallowRounds(
    b: number,
    x: number,
    z: number,
    radius: number,
    reversed: boolean
  ) {
    const L = 2 ** 25;
    const q1 = x + L;
    const q2 = q1 + 47e6;
    const q3 = q2 + L;
    const points: [number, number][] = [
      [0, -L],
      [0, 0],
      [x, z],
      [x, z + L],
      [q1, z + 2 * L],
      [q2, z + 2 * L],
      [q3, z + L],
      [q3, z],
      [q3, -L],
      [q3, -2 * L],
      [q2, -3 * L],
      [L, -3 * L],
      [0, -2 * L],
      [0, -L]
    ];
    const path = points.slice(1).map(([x, y], i): SketchObjectData => {
      const x1 = points[i]![0] / 1024;
      const y1 = (i === 1 ? b : points[i]![1]) / 1024;
      const x2 = x / 1024;
      const y2 = y / 1024;
      return i === 1 && reversed
        ? { objectKind: 'line', x1: x2, y1: y2, x2: x1, y2: y1 }
        : { objectKind: 'line', x1, y1, x2, y2 };
    });
    const start = profileSketch(
      createProjectDocument('Closed', user),
      {
        objectKind: 'rectangle',
        width: 6,
        height: 6,
        centerX: 0,
        centerY: 0
      },
      -L / 1024
    );
    return built(sweepWith(start, path, { cornerRadius: radius / 1024 }));
  }

  it.each([false, true])(
    'refuses overlapping rounds activated by closing a path (reversed edge %s)',
    async (reversed) => {
      const { document, bodyId } = await closedShallowRounds(
        -2.5579538487363607e-13,
        0.000050075024007493555,
        50.0750189999747,
        50075014.04249441,
        reversed
      );
      expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
      expect(
        document.derived.featureWarnings?.[0]?.kernelRefusal
      ).toMatchObject({
        code: 'exact_sweep_refused'
      });
    }
  );

  it.each([false, true])(
    'keeps a closed sweep when closure makes the shallow turns tangent (reversed edge %s)',
    async (reversed) => {
      const { document, bodyId } = await closedShallowRounds(
        -2.8421709430404007e-13,
        0.000049999169999991664,
        49.99999999997472,
        50000830.06377489,
        reversed
      );
      expect(document.derived.warnings).toEqual([]);
      expect(document.derived.featureWarnings ?? []).toEqual([]);
      expect(document.derived.bodyRepresentations[bodyId]!.volume).toBeCloseTo(
        16450564.2606,
        3
      );
    }
  );

  // Rounds of 6000 exactly consume the 12 m straight between the corners.
  const gappedBy = (gap: number): SketchObjectData[] => [
    { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 10_000 - gap },
    { objectKind: 'line', x1: 0, y1: 10_000, x2: 12_000, y2: 10_000 },
    { objectKind: 'line', x1: 12_000, y1: 10_000, x2: 12_000, y2: 17_200 }
  ];

  it('leaves a gap between two lines of the path refused, not bridged', async () => {
    // The first leg stops 0.009 mm short of the corner. The kernel refuses
    // the open chain; rounding the path here must not close the gap for it.
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Gap', user), 3, 1.8),
        gappedBy(0.009),
        { cornerRadius: 6_000 }
      )
    );
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    const [warning] = document.derived.featureWarnings ?? [];
    expect(plainRefusal(warning!.message).message).toBe(
      'The sweep path must be one connected chain of curves, end to end.'
    );
  });

  it('joins the rounds across a joint within the explicit-arc retry tolerance', async () => {
    // 0.000005 mm apart, 17 m from the origin, within the adapter’s join.
    const { document, bodyId } = await built(
      sweepWith(
        ringProfileSketch(createProjectDocument('Joined', user), 3, 1.8),
        gappedBy(0.000005),
        { cornerRadius: 6_000 }
      )
    );
    expect(document.derived.warnings).toEqual([]);
    expect(surfaceCounts(document, bodyId)).toEqual({
      plane: 2,
      cylinder: 4,
      torus: 4
    });
  });

  it('refuses a corner radius in degrees instead of reading its bare number', async () => {
    const start = profileSketch(
      createProjectDocument('Units', user),
      roundProfile(1)
    );
    const { document, bodyId } = await built(
      sweepWith(start, ell, { cornerRadius: '5 deg' })
    );
    expect(document.derived.bodyRepresentations[bodyId]).toBeUndefined();
    const [warning] = document.derived.featureWarnings ?? [];
    expect(warning!.message).toContain('corner radius');
  });

  it('rewrites a corner radius expression when its parameter is renamed', () => {
    const start = profileSketch(
      setParameter(createProjectDocument('Rename', user), {
        name: 'bend',
        expression: '5 mm'
      }),
      roundProfile(1)
    );
    const swept = sweepWith(start, ell, { cornerRadius: 'bend' });
    const renamed = renameParameter(swept.document, {
      name: 'bend',
      newName: 'cornerBend'
    });
    const feature = Object.values(renamed.nodes).find(
      (node) => node.kind === 'feature' && node.data.featureKind === 'sweep'
    );
    expect(feature?.kind === 'feature' && feature.data).toMatchObject({
      cornerRadius: 'cornerBend'
    });
  });

  it('refuses a replayed or stored round corner in a document older than v135', () => {
    expect(() =>
      assertDocumentContentCommandSchema({
        schemaVersion: 134 as never,
        commandLog: [
          {
            kind: 'feature.sweep',
            payload: { construction: 'in-place', cornerRadius: 5 }
          }
        ] as never,
        editHistory: undefined
      })
    ).toThrow(/135/);
    const start = profileSketch(
      createProjectDocument('Stored', user),
      roundProfile(1)
    );
    const swept = sweepWith(start, ell, { cornerRadius: 5 });
    expect(() => assertDocumentContentSchema(swept.document)).not.toThrow();
    expect(() =>
      assertDocumentContentSchema({
        ...swept.document,
        schemaVersion: 134 as never,
        commandLog: []
      })
    ).toThrow(/135/);
  });

  it('refuses round corners with a parallel orientation before building', () => {
    const start = profileSketch(
      createProjectDocument('Both', user),
      roundProfile(1)
    );
    expect(() =>
      sweepWith(start, ell, { cornerRadius: 2, orientation: 'parallel' })
    ).toThrow('turns with its path');
  });
});
