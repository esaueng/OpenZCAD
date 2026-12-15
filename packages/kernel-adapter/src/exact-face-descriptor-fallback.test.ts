/**
 * Hash-only direct-edit face picks whose stored fingerprint names no face
 * fall back to the face's recorded measurements, but only to a unique match
 * (ADR-011, December 2026 amendment).
 *
 * The real-kernel cases stand in for a kernel change that moves only the
 * perimeter term of an unchanged face's fingerprint: each edit is saved
 * hash-only with the hash its own face would have had with a perimeter a few
 * micrometres different. The edit must build exactly what it builds under
 * its correct hash. Everything else refuses exactly as before: measurements
 * that match no face or several, a face that matches the measurements but is
 * not the picked face (its fingerprint differs beyond the perimeter window),
 * a perimeter drift beyond the window, and a legacy positional hash.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  importStepBody,
  transformBody
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type DirectEditOperation,
  type ExactDerivedState,
  type FaceTopology,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';

import { RemusKernelAdapter } from './exact';
import {
  DESCRIPTOR_DIRECTION_TOLERANCE,
  DESCRIPTOR_LINEAR_TOLERANCE,
  PERIMETER_DRIFT_CAP,
  perimeterDriftWindow,
  recordedFacePinOf,
  uniqueDescriptorMatch,
  type DescriptorCandidate,
  type RecordedFacePin
} from './exact-face-descriptor-fallback';
import {
  cylinderAnalyticSignature,
  faceFingerprintOf,
  faceFingerprintWithinPerimeterWindow,
  MAX_PERIMETER_WINDOW_STEPS,
  planeAnalyticSignature,
  type FaceSample
} from './topology-fingerprint';
import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';

const TIMEOUT_MS = 240_000;
const MISSING =
  'A selected face no longer exists. Re-select the face(s) and re-create this feature.';
const POSITIONAL =
  'A selected face was saved by an older version of OpenZCAD that recorded positions instead of geometry. Re-select the face(s) and re-create this feature.';
/** A perimeter drift inside the window, and one just beyond it. */
const DRIFT = 0.004;
const BEYOND = PERIMETER_DRIFT_CAP + 100 * GEOMETRY_LINEAR_TOLERANCE;

describe('faceFingerprintWithinPerimeterWindow', () => {
  const sample: FaceSample = {
    surfaceType: 'plane',
    perimeter: 36,
    analytic: planeAnalyticSignature({ x: 0, y: 0, z: 1 }, 3),
    centroid: { x: 2.5, y: 2.5, z: 3 }
  };
  const at = (perimeter: number, overrides: Partial<FaceSample> = {}) =>
    faceFingerprintOf({ ...sample, ...overrides, perimeter });

  it('finds the hash the same face had at any perimeter inside the window', () => {
    for (const shift of [0, 1e-6, -DRIFT, PERIMETER_DRIFT_CAP])
      expect(
        faceFingerprintWithinPerimeterWindow(
          sample,
          at(36 + shift),
          PERIMETER_DRIFT_CAP
        )
      ).toBe(true);
  });

  it('refuses a perimeter just beyond the window', () => {
    for (const shift of [
      PERIMETER_DRIFT_CAP + GEOMETRY_LINEAR_TOLERANCE,
      -(PERIMETER_DRIFT_CAP + GEOMETRY_LINEAR_TOLERANCE),
      24 // the post inside a frame: perimeter 12 against the frame's 36
    ])
      expect(
        faceFingerprintWithinPerimeterWindow(
          sample,
          at(36 + shift),
          PERIMETER_DRIFT_CAP
        )
      ).toBe(false);
  });

  it('refuses any other term, whatever the perimeter', () => {
    for (const other of [
      { centroid: { x: -2.5, y: -2.5, z: 3 } },
      { analytic: planeAnalyticSignature({ x: 0, y: 0, z: 1 }, 4) },
      { surfaceType: 'cylinder' },
      { centroid: null }
    ])
      expect(
        faceFingerprintWithinPerimeterWindow(
          sample,
          at(36, other),
          PERIMETER_DRIFT_CAP
        )
      ).toBe(false);
  });
});

describe('perimeterDriftWindow', () => {
  it('is 1e-4 of the perimeter, capped at 0.01 and never under a quantum', () => {
    // The mixed-radius boss wall, 331.79 mm round, takes the cap.
    expect(perimeterDriftWindow(331.7851358294481)).toBe(PERIMETER_DRIFT_CAP);
    expect(perimeterDriftWindow(36)).toBeCloseTo(0.0036, 15);
    expect(perimeterDriftWindow(0.0048)).toBe(GEOMETRY_LINEAR_TOLERANCE);
    expect(perimeterDriftWindow(0)).toBe(GEOMETRY_LINEAR_TOLERANCE);
  });

  it('keeps a small post out of a small frame it shares every other term with', () => {
    // Re-check finding 1 (f0cbefb): the frame and post 2500x smaller across.
    // Their perimeters, 0.0144 and 0.0048 mm, sit inside an absolute
    // ±0.01 mm of each other, but not within 1e-4 of the post's own.
    const post: FaceSample = {
      surfaceType: 'plane',
      perimeter: 0.0048,
      analytic: planeAnalyticSignature({ x: 0, y: 0, z: 1 }, 3),
      centroid: { x: 0.001, y: 0.001, z: 3 }
    };
    const frameHash = faceFingerprintOf({ ...post, perimeter: 0.0144 });
    expect(
      faceFingerprintWithinPerimeterWindow(post, frameHash, PERIMETER_DRIFT_CAP)
    ).toBe(true);
    expect(
      faceFingerprintWithinPerimeterWindow(
        post,
        frameHash,
        perimeterDriftWindow(post.perimeter)
      )
    ).toBe(false);
    // The post's own hash still matches exactly.
    expect(
      faceFingerprintWithinPerimeterWindow(
        post,
        faceFingerprintOf(post),
        perimeterDriftWindow(post.perimeter)
      )
    ).toBe(true);
  });
});

describe('the perimeter window search bound', () => {
  const sample: FaceSample = {
    surfaceType: 'plane',
    perimeter: 1.2e10,
    analytic: planeAnalyticSignature({ x: 0, y: 0, z: 1 }, 100),
    centroid: { x: 1.5e9, y: 1.5e9, z: 100 }
  };

  it('refuses, at once, a perimeter whose quanta are past the safe integers', () => {
    // Re-check finding 2 (f0cbefb): a 3e9 mm box's top quantizes to about
    // 1.2e16, where step + 1 === step and the old loop never ended.
    const started = performance.now();
    expect(
      faceFingerprintWithinPerimeterWindow(
        sample,
        987654321,
        PERIMETER_DRIFT_CAP
      )
    ).toBe(false);
    expect(
      faceFingerprintWithinPerimeterWindow(
        { ...sample, perimeter: Number.MAX_VALUE },
        987654321,
        PERIMETER_DRIFT_CAP
      )
    ).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('visits at most the capped number of quanta whatever the window', () => {
    const small = { ...sample, perimeter: 10 };
    const beyondCap = faceFingerprintOf({
      ...small,
      perimeter:
        10 + (MAX_PERIMETER_WINDOW_STEPS + 1) * GEOMETRY_LINEAR_TOLERANCE
    });
    const atCap = faceFingerprintOf({
      ...small,
      perimeter: 10 + MAX_PERIMETER_WINDOW_STEPS * GEOMETRY_LINEAR_TOLERANCE
    });
    const started = performance.now();
    expect(faceFingerprintWithinPerimeterWindow(small, beyondCap, 1e9)).toBe(
      false
    );
    expect(faceFingerprintWithinPerimeterWindow(small, atCap, 1e9)).toBe(true);
    for (const window of [Number.NaN, Number.POSITIVE_INFINITY, -1])
      expect(faceFingerprintWithinPerimeterWindow(small, atCap, window)).toBe(
        false
      );
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('uniqueDescriptorMatch', () => {
  const bossPin: RecordedFacePin = {
    surface: 'cylinder',
    radius: 6,
    axisStart: { x: 0, y: 0, z: 10 },
    axisEnd: { x: 0, y: 0, z: 30 },
    concavity: 'boss'
  };
  const wall = (
    handle: number,
    overrides: Partial<
      Extract<DescriptorCandidate, { surface: 'cylinder' }>
    > = {}
  ): DescriptorCandidate => ({
    handle,
    surface: 'cylinder',
    radius: 6,
    axisStart: { x: 0, y: 0, z: 10 },
    axisEnd: { x: 0, y: 0, z: 30 },
    concavity: 'boss',
    blend: false,
    ...overrides
  });
  const topPin: RecordedFacePin = {
    surface: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    center: { x: 5, y: 5, z: 10 },
    area: 100
  };
  const top = (
    handle: number,
    overrides: Partial<Extract<DescriptorCandidate, { surface: 'plane' }>> = {}
  ): DescriptorCandidate => ({
    handle,
    surface: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    center: { x: 5, y: 5, z: 10 },
    area: 100,
    ...overrides
  });

  it('takes the one cylinder that matches every pin', () => {
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(1, { radius: 7 }),
        wall(2),
        wall(3, { axisEnd: { x: 0, y: 0, z: 40 } })
      ])
    ).toBe(2);
    // The measured axis may run the other way.
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(4, {
          axisStart: { x: 0, y: 0, z: 30 },
          axisEnd: { x: 0, y: 0, z: 10 }
        })
      ])
    ).toBe(4);
  });

  it('refuses two identical cylinders', () => {
    expect(uniqueDescriptorMatch(bossPin, [wall(1), wall(2)])).toBeNull();
  });

  it('refuses two planes that both satisfy the pins', () => {
    // Two coplanar halves that share every vertex share the vertex mean and,
    // being congruent, the area.
    expect(uniqueDescriptorMatch(topPin, [top(1), top(2)])).toBeNull();
    // The area pin alone does not separate them either.
    expect(
      uniqueDescriptorMatch(topPin, [top(1), top(2, { area: 100.0001 })])
    ).toBeNull();
  });

  it('refuses when no face matches', () => {
    expect(uniqueDescriptorMatch(bossPin, [])).toBeNull();
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(1, { radius: 6 + 2 * DESCRIPTOR_LINEAR_TOLERANCE })
      ])
    ).toBeNull();
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(1, {
          axisStart: { x: 2 * DESCRIPTOR_LINEAR_TOLERANCE, y: 0, z: 10 }
        })
      ])
    ).toBeNull();
    expect(
      uniqueDescriptorMatch(topPin, [
        top(1, {
          center: { x: 5, y: 5 + 2 * DESCRIPTOR_LINEAR_TOLERANCE, z: 10 }
        })
      ])
    ).toBeNull();
    expect(
      uniqueDescriptorMatch(topPin, [
        top(1, {
          normal: {
            x: Math.sin(2 * DESCRIPTOR_DIRECTION_TOLERANCE),
            y: 0,
            z: Math.cos(2 * DESCRIPTOR_DIRECTION_TOLERANCE)
          }
        })
      ])
    ).toBeNull();
    // Area beyond the offset's own guard (1e-5 relative).
    expect(
      uniqueDescriptorMatch(topPin, [top(1, { area: 100.01 })])
    ).toBeNull();
  });

  it('never stands a blend, the other concavity or another surface in', () => {
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(1, { blend: true }),
        wall(2, { concavity: 'hole' }),
        wall(3, { concavity: undefined }),
        top(4)
      ])
    ).toBeNull();
    // A blend twin beside the wall does not make the wall ambiguous.
    expect(
      uniqueDescriptorMatch(bossPin, [wall(1, { blend: true }), wall(2)])
    ).toBe(2);
    expect(uniqueDescriptorMatch(topPin, [wall(1)])).toBeNull();
  });

  it('accepts drift inside the fingerprint quanta and either plane normal', () => {
    const half = DESCRIPTOR_LINEAR_TOLERANCE / 2;
    expect(
      uniqueDescriptorMatch(bossPin, [
        wall(1, {
          radius: 6 + half,
          axisStart: { x: half, y: 0, z: 10 },
          axisEnd: { x: 0, y: 0, z: 30 - half }
        })
      ])
    ).toBe(1);
    expect(
      uniqueDescriptorMatch(topPin, [
        top(1, {
          normal: { x: 0, y: 0, z: -1 },
          center: { x: 5 + half, y: 5, z: 10 },
          area: 100.0005
        })
      ])
    ).toBe(1);
  });
});

describe('recordedFacePinOf', () => {
  it('pins only the edits whose measurements identify one face', () => {
    expect(
      recordedFacePinOf({
        kind: 'resize-through-hole',
        faceHash: 1,
        sourceDiameter: 8,
        sourceAxisStart: { x: 0, y: 0, z: 0 },
        sourceAxisEnd: { x: 0, y: 0, z: 5 },
        diameter: 10
      })
    ).toEqual({
      surface: 'cylinder',
      radius: 4,
      axisStart: { x: 0, y: 0, z: 0 },
      axisEnd: { x: 0, y: 0, z: 5 },
      concavity: 'hole'
    });
    expect(
      recordedFacePinOf({
        kind: 'remove-face-feature',
        faceHash: 1,
        sourceSurfaceType: 'plane',
        sourceArea: 4,
        sourceCenter: { x: 0, y: 0, z: 0 }
      })
    ).toBeUndefined();
    expect(
      recordedFacePinOf({
        kind: 'resize-blend',
        faceHash: 1,
        surfaceClass: 'cylinder',
        recordedRadius: 2,
        recordedCenter: { x: 0, y: 0, z: 0 },
        recordedAxis: { x: 0, y: 0, z: 1 },
        newRadius: 3
      })
    ).toBeUndefined();
  });
});

/**
 * A 40 × 30 × 20 block (x, y, z from the origin) with a Ø12 boss standing
 * 20 on its top and a Ø8 bore through it: one boss wall, one bore wall, and
 * a top face around both.
 */
function blockWithBossAndBore(): { document: ProjectDocument; body: BodyId } {
  let document = addPrimitiveFeature(
    createProjectDocument('Descriptor fallback', toUserId('user_fallback')),
    {
      name: 'Box',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    }
  );
  const block = document.bodyOrder[0]!;
  document = addPrimitiveFeature(document, {
    name: 'Boss',
    primitiveKind: 'cylinder',
    dimensions: { radius: 6, height: 30 }
  });
  const boss = document.bodyOrder.at(-1)!;
  document = transformBody(document, {
    name: 'Place boss',
    targetBodyId: boss,
    translation: { x: 12, y: 15, z: 10 }
  }).document;
  const united = booleanBodies(document, {
    name: 'Union',
    operation: 'union',
    targetBodyIds: [block, boss]
  });
  document = addPrimitiveFeature(united.document, {
    name: 'Bore tool',
    primitiveKind: 'cylinder',
    dimensions: { radius: 4, height: 80 }
  });
  const bore = document.bodyOrder.at(-1)!;
  document = transformBody(document, {
    name: 'Place bore',
    targetBodyId: bore,
    translation: { x: 30, y: 15, z: -30 }
  }).document;
  const cut = booleanBodies(document, {
    name: 'Bore',
    operation: 'subtract',
    targetBodyIds: [united.bodyId, bore]
  });
  return { document: cut.document, body: cut.bodyId };
}

/**
 * The face's own fingerprint with its perimeter moved by `shift`: the hash a
 * build whose boundary edges summed `shift` differently would have stored
 * for this very face. Rebuilt from the published geometry and the witness's
 * quantized perimeter, and checked to reproduce the real hash at no shift.
 */
function driftedHash(
  face: FaceTopology,
  shift: number,
  /** For a face without a witness: its exact perimeter, worked out by hand. */
  expectedPerimeter?: number
): number {
  const geometry = face.geometry!;
  let analytic: string;
  if (geometry.surfaceType === 'plane') {
    analytic = planeAnalyticSignature(geometry.normal!, geometry.planeOffset!);
  } else {
    const start = geometry.axisStart!;
    const end = geometry.axisEnd!;
    const span = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    analytic = cylinderAnalyticSignature(
      start,
      {
        x: (end.x - start.x) / span,
        y: (end.y - start.y) / span,
        z: (end.z - start.z) / span
      },
      geometry.radius!
    );
  }
  const partial = {
    surfaceType: geometry.surfaceType,
    analytic,
    centroid: geometry.center
  };
  let quanta = face.reference?.witness.perimeter;
  if (quanta === undefined && expectedPerimeter !== undefined) {
    // The kernel's sum differs from the hand value by rounding only.
    const guess = Math.round(expectedPerimeter / GEOMETRY_LINEAR_TOLERANCE);
    for (let step = guess - 100; step <= guess + 100; step += 1)
      if (
        faceFingerprintOf({
          ...partial,
          perimeter: step * GEOMETRY_LINEAR_TOLERANCE
        }) === face.hash
      )
        quanta = step;
  }
  expect(quanta, 'the face perimeter').toBeDefined();
  const sample: FaceSample = {
    ...partial,
    perimeter: quanta! * GEOMETRY_LINEAR_TOLERANCE
  };
  expect(faceFingerprintOf(sample), 'the rebuilt fingerprint').toBe(face.hash);
  return faceFingerprintOf({ ...sample, perimeter: sample.perimeter + shift });
}

function failuresOf(state: ExactDerivedState): string[] {
  return (state.featureWarnings ?? [])
    .filter(
      (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
    )
    .map((warning) => warning.message);
}

function topologyOf(state: ExactDerivedState, body: BodyId): FaceTopology[] {
  const faces = state.bodyRepresentations[body]?.topology?.faces;
  expect(faces, 'the body has topology').toBeDefined();
  return faces!;
}

function box(
  document: ProjectDocument,
  name: string,
  size: Vector3,
  at: Vector3
): { document: ProjectDocument; body: BodyId } {
  let next = addPrimitiveFeature(document, {
    name,
    primitiveKind: 'box',
    dimensions: { width: size.x, height: size.y, depth: size.z }
  });
  const body = next.bodyOrder.at(-1)!;
  next = transformBody(next, {
    name: `Place ${name}`,
    targetBodyId: body,
    translation: at
  }).document;
  return { document: next, body };
}

/**
 * A square frame `outer` wide around a 4 × 4 opening, 2 tall, with a 3 × 3
 * post centred in the opening at the frame's height, as two bodies, all
 * scaled by `xy` across (never in height). At outer 5 the frame's top and
 * the post's top share a plane, a vertex-mean centre and an area (9 mm²
 * unscaled).
 */
function frameParts(
  outer: number,
  xy = 1
): {
  document: ProjectDocument;
  ring: BodyId;
  post: BodyId;
} {
  const frame = box(
    createProjectDocument('Frame and post', toUserId('user_fallback')),
    'Frame',
    { x: outer * xy, y: outer * xy, z: 2 },
    { x: (2.5 - outer / 2) * xy, y: (2.5 - outer / 2) * xy, z: 1 }
  );
  const opening = box(
    frame.document,
    'Opening',
    { x: 4 * xy, y: 4 * xy, z: 4 },
    { x: 0.5 * xy, y: 0.5 * xy, z: 0 }
  );
  const ring = booleanBodies(opening.document, {
    name: 'Ring',
    operation: 'subtract',
    targetBodyIds: [frame.body, opening.body]
  });
  const post = box(
    ring.document,
    'Post',
    { x: 3 * xy, y: 3 * xy, z: 2 },
    { x: xy, y: xy, z: 1 }
  );
  return { document: post.document, ring: ring.bodyId, post: post.body };
}

/** The frame and post fused onto an 8 × 8 base plate: one solid. */
function frameAndPostOnPlate(
  outer: number,
  xy = 1
): Promise<{ document: ProjectDocument; body: BodyId }> {
  const parts = frameParts(outer, xy);
  const base = box(
    parts.document,
    'Base',
    { x: 8 * xy, y: 8 * xy, z: 1 },
    { x: -1.5 * xy, y: -1.5 * xy, z: 0 }
  );
  const framed = booleanBodies(base.document, {
    name: 'Frame on base',
    operation: 'union',
    targetBodyIds: [base.body, parts.ring]
  });
  const result = booleanBodies(framed.document, {
    name: 'Post on base',
    operation: 'union',
    targetBodyIds: [framed.bodyId, parts.post]
  });
  return Promise.resolve({ document: result.document, body: result.bodyId });
}

/** The frame and post as one imported body of two solids. */
async function frameAndPostCompound(
  adapter: RemusKernelAdapter,
  outer: number
): Promise<{ document: ProjectDocument; body: BodyId }> {
  const parts = frameParts(outer);
  const stepText = await adapter.exportStep(parts.document, [
    parts.ring,
    parts.post
  ]);
  const imported = importStepBody(
    createProjectDocument('Frame and post', toUserId('user_fallback')),
    {
      name: 'Frame and post',
      sourceName: 'frame-and-post.step',
      artifactId: `artifact_frame_${outer}`,
      stepText
    }
  );
  return { document: imported.document, body: imported.bodyId };
}

/** A 10 tall R5 cylinder cut to the quarter a 6 × 6 box at `corner` keeps. */
function quarterCylinder(corner: Vector3): {
  document: ProjectDocument;
  body: BodyId;
} {
  let document = addPrimitiveFeature(
    createProjectDocument('Quarter cylinder', toUserId('user_fallback')),
    {
      name: 'Cylinder',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5, height: 10 }
    }
  );
  const cylinder = document.bodyOrder[0]!;
  const keep = box(document, 'Keep', { x: 6, y: 6, z: 12 }, corner);
  const quarter = booleanBodies(keep.document, {
    name: 'Quarter',
    operation: 'intersect',
    targetBodyIds: [cylinder, keep.body]
  });
  document = quarter.document;
  return { document, body: quarter.bodyId };
}

describe('descriptor fallback on a rebuilt body', () => {
  let adapter: RemusKernelAdapter;
  let base: { document: ProjectDocument; body: BodyId };
  let baseState: ExactDerivedState;

  beforeAll(async () => {
    adapter = new RemusKernelAdapter();
    base = blockWithBossAndBore();
    baseState = await adapter.syncDocument(base.document);
  }, TIMEOUT_MS);

  afterAll(() => {
    adapter?.dispose();
  });

  const facesOf = (state: ExactDerivedState) => topologyOf(state, base.body);
  const failures = failuresOf;

  /** The bore (`through-hole`) or the boss wall (no feature role, so no blend). */
  function cylinderWall(featureType: 'through-hole' | undefined) {
    const walls = facesOf(baseState).filter(
      (face) =>
        face.geometry?.surfaceType === 'cylinder' &&
        face.geometry.featureType === featureType
    );
    expect(walls).toHaveLength(1);
    return walls[0]!;
  }

  function planeFacing(normal: Vector3): FaceTopology {
    const planes = facesOf(baseState).filter(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        face.geometry.normal &&
        Math.abs(face.geometry.normal.x - normal.x) < 1e-9 &&
        Math.abs(face.geometry.normal.y - normal.y) < 1e-9 &&
        Math.abs(face.geometry.normal.z - normal.z) < 1e-9
    );
    // The block's face, not the boss's cap or the bore's rim.
    return planes.sort((a, b) => b.geometry!.area - a.geometry!.area)[0]!;
  }

  /** An edit and the faces it picks, first face first. */
  interface Pick {
    operation: DirectEditOperation;
    faces: FaceTopology[];
  }

  function resizeBoss(): Pick {
    const wall = cylinderWall(undefined);
    const geometry = wall.geometry!;
    return {
      faces: [wall],
      operation: {
        kind: 'resize-cylindrical-face',
        faceHash: wall.hash,
        sourceRadius: geometry.radius!,
        sourceAxisStart: geometry.axisStart!,
        sourceAxisEnd: geometry.axisEnd!,
        concavity: 'boss',
        radius: 7.5
      }
    };
  }

  function resizeBore(): Pick {
    const wall = cylinderWall('through-hole');
    const geometry = wall.geometry!;
    return {
      faces: [wall],
      operation: {
        kind: 'resize-through-hole',
        faceHash: wall.hash,
        sourceDiameter: geometry.diameter!,
        sourceAxisStart: geometry.axisStart!,
        sourceAxisEnd: geometry.axisEnd!,
        diameter: 10
      }
    };
  }

  function offsetOf(face: FaceTopology, offset: number): DirectEditOperation {
    const geometry = face.geometry!;
    return {
      kind: 'offset-face',
      faceHash: face.hash,
      sourceSurfaceType: 'plane',
      sourceArea: geometry.area,
      sourceCenter: geometry.center,
      sourceNormal: geometry.normal!,
      offset,
      ambiguousRim: 'refuse'
    };
  }

  function offsetTop(): Pick {
    const face = planeFacing({ x: 0, y: 0, z: 1 });
    return { faces: [face], operation: offsetOf(face, 3) };
  }

  function offsetTopAndFront(): Pick {
    const top = planeFacing({ x: 0, y: 0, z: 1 });
    const front = planeFacing({ x: 0, y: -1, z: 0 });
    const first = offsetOf(top, 2);
    if (first.kind !== 'offset-face') throw new Error('unreachable');
    const geometry = front.geometry!;
    return {
      faces: [top, front],
      operation: {
        kind: 'offset-faces',
        faceHash: top.hash,
        sourceSurfaceType: 'plane',
        sourceArea: first.sourceArea,
        sourceCenter: first.sourceCenter,
        sourceNormal: first.sourceNormal,
        offset: 2,
        additionalFaces: [
          {
            faceHash: front.hash,
            sourceSurfaceType: 'plane',
            sourceArea: geometry.area,
            sourceCenter: geometry.center,
            sourceNormal: geometry.normal!
          }
        ]
      }
    };
  }

  /** The pick saved under hashes whose perimeter term was `shift` off. */
  function drifted(pick: Pick, shift: number): DirectEditOperation {
    const [first, ...rest] = pick.faces.map((face) => driftedHash(face, shift));
    const operation: DirectEditOperation = {
      ...pick.operation,
      faceHash: first!
    };
    if (operation.kind === 'offset-faces')
      operation.additionalFaces = operation.additionalFaces.map(
        (face, index) => ({ ...face, faceHash: rest[index]! })
      );
    return operation;
  }

  async function buildOn(
    document: ProjectDocument,
    body: BodyId,
    operation: DirectEditOperation
  ): Promise<ExactDerivedState> {
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.directEditBody({
        name: 'Edit',
        targetBodyId: body,
        operation
      })
    );
    return adapter.syncDocument(manager.document);
  }

  const build = (operation: DirectEditOperation) =>
    buildOn(base.document, base.body, operation);

  /** What two builds share when they are the same solid. */
  function signature(state: ExactDerivedState) {
    const body = state.bodyRepresentations[base.body]!;
    return {
      volume: body.volume,
      bbox: body.bbox,
      faces: facesOf(state)
        .map((face) => face.hash)
        .sort((a, b) => a - b)
    };
  }

  function expectSameSolid(
    actual: ExactDerivedState,
    expected: ExactDerivedState
  ) {
    const a = signature(actual);
    const b = signature(expected);
    expect(a.volume).toBeCloseTo(b.volume, 9);
    for (const end of ['min', 'max'] as const)
      for (const axis of ['x', 'y', 'z'] as const)
        expect(a.bbox[end][axis]).toBeCloseTo(b.bbox[end][axis], 9);
    // Same faces, by the fingerprints of their exact geometry.
    expect(a.faces).toEqual(b.faces);
  }

  function expectRefusedUnchanged(
    state: ExactDerivedState,
    before: ExactDerivedState,
    body: BodyId,
    message: string
  ) {
    expect(failuresOf(state)).toEqual([`Feature "Edit": ${message}`]);
    expect(state.bodyRepresentations[body]!.volume).toBeCloseTo(
      before.bodyRepresentations[body]!.volume,
      9
    );
  }

  const PICKS = [
    ['a boss resize', resizeBoss],
    ['a through-hole resize', resizeBore],
    ['a face offset', offsetTop],
    ['a multi-face offset', offsetTopAndFront]
  ] as const;

  it.each(PICKS)(
    'resolves %s saved when its perimeter was slightly different, building what the right hash builds',
    async (_name, pickOf) => {
      const pick = pickOf();
      const reference = await build(pick.operation);
      expect(failures(reference)).toEqual([]);
      const volumeBefore = baseState.bodyRepresentations[base.body]!.volume;
      expect(
        Math.abs(
          reference.bodyRepresentations[base.body]!.volume - volumeBefore
        )
      ).toBeGreaterThan(1);
      for (const shift of [DRIFT, -DRIFT]) {
        const recovered = await build(drifted(pick, shift));
        expect(failures(recovered)).toEqual([]);
        expectSameSolid(recovered, reference);
      }
    },
    TIMEOUT_MS
  );

  it.each(PICKS)(
    'refuses %s whose perimeter drifted beyond the window',
    async (_name, pickOf) => {
      const state = await build(drifted(pickOf(), BEYOND));
      expectRefusedUnchanged(state, baseState, base.body, MISSING);
    },
    TIMEOUT_MS
  );

  it(
    'refuses an arbitrary stale hash although the measurements match',
    async () => {
      const used = new Set(facesOf(baseState).map((face) => face.hash));
      let stale = 987654321;
      while (used.has(stale)) stale += 1;
      for (const pickOf of [resizeBoss, offsetTop]) {
        const state = await build({ ...pickOf().operation, faceHash: stale });
        expectRefusedUnchanged(state, baseState, base.body, MISSING);
      }
    },
    TIMEOUT_MS
  );

  it.each([
    [
      'a boss radius no wall has',
      () =>
        ({
          ...drifted(resizeBoss(), DRIFT),
          sourceRadius: 6.001
        }) as DirectEditOperation
    ],
    [
      'a boss recorded as a hole',
      () =>
        ({
          ...drifted(resizeBoss(), DRIFT),
          concavity: 'hole'
        }) as DirectEditOperation
    ],
    [
      'a bore axis no wall has',
      () => {
        const operation = drifted(resizeBore(), DRIFT);
        if (operation.kind !== 'resize-through-hole') throw new Error();
        return {
          ...operation,
          sourceAxisEnd: {
            ...operation.sourceAxisEnd,
            x: operation.sourceAxisEnd.x + 0.001
          }
        };
      }
    ],
    [
      'a face centre no face has',
      () => {
        const operation = drifted(offsetTop(), DRIFT);
        if (operation.kind !== 'offset-face') throw new Error();
        return {
          ...operation,
          sourceCenter: {
            ...operation.sourceCenter,
            y: operation.sourceCenter.y + 0.001
          }
        };
      }
    ]
  ])(
    'refuses as before when %s',
    async (_name, operationOf) => {
      const state = await build(operationOf());
      expectRefusedUnchanged(state, baseState, base.body, MISSING);
    },
    TIMEOUT_MS
  );

  it(
    'keeps a hash-only edit that names a live face on its hash',
    async () => {
      // Measurements that match no face do not matter while the hash
      // resolves: the fallback runs only after the hash names nothing, and
      // the edit's own guard then judges the face as it always did.
      const operation = offsetTop().operation;
      if (operation.kind !== 'offset-face') throw new Error();
      const state = await build({
        ...operation,
        sourceCenter: {
          ...operation.sourceCenter,
          y: operation.sourceCenter.y + 0.001
        }
      });
      expect(failures(state)).toEqual([]);
    },
    TIMEOUT_MS
  );

  it(
    'refuses a legacy positional hash although the measurements match',
    async () => {
      // Review finding 3 (round 1): a hash in [1, face count] is an ordinal
      // the pre-ADR-011 adapter wrote, and no face may stand in for it.
      const cube = box(
        createProjectDocument('Cube', toUserId('user_fallback')),
        'Cube',
        { x: 10, y: 10, z: 10 },
        { x: 0, y: 0, z: 0 }
      );
      const before = await adapter.syncDocument(cube.document);
      const faces = topologyOf(before, cube.body);
      expect(faces).toHaveLength(6);
      const top = faces.find(
        (face) =>
          face.geometry?.normal?.z === 1 && face.geometry.center.z === 10
      )!;
      const state = await buildOn(cube.document, cube.body, {
        ...offsetOf(top, 2),
        faceHash: 1
      });
      expectRefusedUnchanged(state, before, cube.body, POSITIONAL);
    },
    TIMEOUT_MS
  );

  it(
    'refuses a boss wall a fin splits into two halves that both match',
    async () => {
      // A 2-thick fin through the boss's axis, as tall as the boss above the
      // block, cuts its wall into two arcs with the same radius, axis span
      // and orientation: the recorded wall describes both.
      const fin = box(
        base.document,
        'Fin',
        { x: 30, y: 2, z: 20 },
        { x: -3, y: 14, z: 20 }
      );
      const finned = booleanBodies(fin.document, {
        name: 'Union fin',
        operation: 'union',
        targetBodyIds: [base.body, fin.body]
      });
      const finnedState = await adapter.syncDocument(finned.document);
      const halves = topologyOf(finnedState, finned.bodyId).filter(
        (face) =>
          face.geometry?.surfaceType === 'cylinder' &&
          face.geometry.featureType !== 'blend' &&
          Math.abs(face.geometry.radius! - 6) < 1e-9
      );
      expect(halves).toHaveLength(2);
      const [first, second] = halves;
      expect(second!.geometry!.axisStart).toEqual(first!.geometry!.axisStart);
      expect(second!.geometry!.axisEnd).toEqual(first!.geometry!.axisEnd);
      const geometry = first!.geometry!;
      // The one half's own hash, drifted: only ambiguity can refuse it.
      const state = await buildOn(finned.document, finned.bodyId, {
        kind: 'resize-cylindrical-face',
        faceHash: driftedHash(
          first!,
          DRIFT,
          // Two arcs of R6 either side of the 2-wide fin, and two 20 sides.
          2 * 6 * (Math.PI - 2 * Math.asin(1 / 6)) + 2 * 20
        ),
        sourceRadius: geometry.radius!,
        sourceAxisStart: geometry.axisStart!,
        sourceAxisEnd: geometry.axisEnd!,
        concavity: 'boss',
        radius: 7
      });
      expectRefusedUnchanged(state, finnedState, finned.bodyId, MISSING);
    },
    TIMEOUT_MS
  );

  it.each([
    ['one solid on a base plate', 'plate', 1],
    ['an imported body of two solids', 'compound', 1],
    // Re-check finding 1 (f0cbefb): 2500x smaller across, the two tops'
    // perimeters (0.0144 and 0.0048 mm) fit an absolute ±0.01 mm window.
    ['one solid 2500x smaller across', 'plate', 0.0004]
  ] as const)(
    'refuses a frame offset whose measurements now name only the post inside it, on %s',
    async (_name, form, xy) => {
      const frameAndPost = (outer: number) =>
        form === 'plate'
          ? frameAndPostOnPlate(outer, xy)
          : frameAndPostCompound(adapter, outer);
      // Review finding 1 (round 1). At outer 5 the frame's top and the post's
      // top share plane, centre and area; widening the frame upstream leaves
      // the post the only face with the recorded measurements. It is not the
      // picked face: its perimeter is 12, the frame's was 36.
      const saved = await frameAndPost(5);
      const savedState = await adapter.syncDocument(saved.document);
      const tops = topologyOf(savedState, saved.body).filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          face.geometry.normal?.z === 1 &&
          Math.abs(face.geometry.center.z - 3) < 1e-9
      );
      expect(tops).toHaveLength(2);
      for (const top of tops)
        expect(top.geometry!.area).toBeCloseTo(9 * xy * xy, 12);
      const frameTop = tops.find(
        (face) =>
          face.reference!.witness.perimeter === Math.round(36_000_000 * xy)
      )!;
      expect(frameTop, 'the frame top').toBeDefined();
      const operation = offsetOf(frameTop, 2);

      const widened = await frameAndPost(6);
      const widenedState = await adapter.syncDocument(widened.document);
      expect(failuresOf(widenedState)).toEqual([]);
      const state = await buildOn(widened.document, widened.body, operation);
      expectRefusedUnchanged(state, widenedState, widened.body, MISSING);
      // The post's top did not move.
      expect(state.bodyRepresentations[widened.body]!.bbox.max.z).toBeCloseTo(
        3,
        9
      );
    },
    TIMEOUT_MS
  );

  it(
    'refuses a stale hash on a box too large for its perimeter quanta, at once',
    async () => {
      // Re-check finding 2 (f0cbefb): the top of a 3e9 × 3e9 box matches its
      // recorded measurements uniquely, and its perimeter (1.2e10 mm) is past
      // the safe integers in quanta. The search must refuse, not spin.
      const huge = box(
        createProjectDocument('Huge box', toUserId('user_fallback')),
        'Huge',
        { x: 3e9, y: 3e9, z: 100 },
        { x: 0, y: 0, z: 0 }
      );
      const before = await adapter.syncDocument(huge.document);
      expect(failuresOf(before)).toEqual([]);
      const top = topologyOf(before, huge.body).find(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          face.geometry.normal?.z === 1
      )!;
      expect(top).toBeDefined();
      const started = performance.now();
      const state = await buildOn(huge.document, huge.body, {
        ...offsetOf(top, 2),
        faceHash: top.hash === 987654321 ? 987654322 : 987654321
      });
      expect(failuresOf(state)).toEqual([`Feature "Edit": ${MISSING}`]);
      expect(performance.now() - started).toBeLessThan(60_000);
    },
    TIMEOUT_MS
  );

  it(
    "refuses a quarter wall's resize on the opposite quarter that replaced it",
    async () => {
      // Review finding 2 (round 1): radius, axis span and concavity cannot
      // tell the +X+Y quarter of a wall from the −X−Y one; its vertex centroid
      // can, and the fingerprint carries it.
      const saved = quarterCylinder({ x: 0, y: 0, z: -1 });
      const savedState = await adapter.syncDocument(saved.document);
      const walls = topologyOf(savedState, saved.body).filter(
        (face) => face.geometry?.surfaceType === 'cylinder'
      );
      expect(walls).toHaveLength(1);
      const wall = walls[0]!;
      const geometry = wall.geometry!;
      expect(geometry.center.x).toBeGreaterThan(0);
      const operation: DirectEditOperation = {
        kind: 'resize-cylindrical-face',
        faceHash: wall.hash,
        sourceRadius: geometry.radius!,
        sourceAxisStart: geometry.axisStart!,
        sourceAxisEnd: geometry.axisEnd!,
        concavity: 'boss',
        radius: 6
      };
      // The saved quarter itself resizes.
      expect(
        failuresOf(await buildOn(saved.document, saved.body, operation))
      ).toEqual([]);

      const opposite = quarterCylinder({ x: -6, y: -6, z: -1 });
      const oppositeState = await adapter.syncDocument(opposite.document);
      const other = topologyOf(oppositeState, opposite.body).find(
        (face) => face.geometry?.surfaceType === 'cylinder'
      )!;
      expect(other.geometry!.center.x).toBeLessThan(0);
      expect(other.geometry!.radius).toBeCloseTo(geometry.radius!, 12);
      const state = await buildOn(opposite.document, opposite.body, operation);
      expectRefusedUnchanged(state, oppositeState, opposite.body, MISSING);
    },
    TIMEOUT_MS
  );
});
