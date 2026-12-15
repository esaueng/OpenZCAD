/**
 * Hash-only direct-edit face picks whose stored fingerprint names no face
 * fall back to the face's recorded measurements, but only to a unique match
 * (ADR-011, December 2026 amendment).
 *
 * The real-kernel cases stand in for a kernel change that moves one
 * fingerprint term under an unchanged face: each edit is saved hash-only,
 * then its hash is replaced by one no face carries. The edit must build
 * exactly what it builds under its correct hash, and refuse exactly as
 * before when its measurements match no face. The ambiguity rule is pinned
 * on measured candidates, where two identical faces are easy to state.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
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
  recordedFacePinOf,
  uniqueDescriptorMatch,
  type DescriptorCandidate,
  type RecordedFacePin
} from './exact-face-descriptor-fallback';

const TIMEOUT_MS = 240_000;
const MISSING =
  'A selected face no longer exists. Re-select the face(s) and re-create this feature.';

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

  function facesOf(state: ExactDerivedState): FaceTopology[] {
    const faces = state.bodyRepresentations[base.body]?.topology?.faces;
    expect(faces, 'the body has topology').toBeDefined();
    return faces!;
  }

  function failures(state: ExactDerivedState): string[] {
    return (state.featureWarnings ?? [])
      .filter(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'refusal'
      )
      .map((warning) => warning.message);
  }

  /** A hash no face of the base body carries, outside the ordinal range. */
  function absentHash(): number {
    const used = new Set(facesOf(baseState).map((face) => face.hash));
    let hash = 0x5eed_0000;
    while (used.has(hash)) hash += 1;
    return hash;
  }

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

  function resizeBoss(): DirectEditOperation {
    const wall = cylinderWall(undefined);
    const geometry = wall.geometry!;
    return {
      kind: 'resize-cylindrical-face',
      faceHash: wall.hash,
      sourceRadius: geometry.radius!,
      sourceAxisStart: geometry.axisStart!,
      sourceAxisEnd: geometry.axisEnd!,
      concavity: 'boss',
      radius: 7.5
    };
  }

  function resizeBore(): DirectEditOperation {
    const wall = cylinderWall('through-hole');
    const geometry = wall.geometry!;
    return {
      kind: 'resize-through-hole',
      faceHash: wall.hash,
      sourceDiameter: geometry.diameter!,
      sourceAxisStart: geometry.axisStart!,
      sourceAxisEnd: geometry.axisEnd!,
      diameter: 10
    };
  }

  function offsetTop(): DirectEditOperation {
    const face = planeFacing({ x: 0, y: 0, z: 1 });
    const geometry = face.geometry!;
    return {
      kind: 'offset-face',
      faceHash: face.hash,
      sourceSurfaceType: 'plane',
      sourceArea: geometry.area,
      sourceCenter: geometry.center,
      sourceNormal: geometry.normal!,
      offset: 3,
      ambiguousRim: 'refuse'
    };
  }

  function offsetTopAndFront(): DirectEditOperation {
    const top = offsetTop();
    if (top.kind !== 'offset-face') throw new Error('unreachable');
    const front = planeFacing({ x: 0, y: -1, z: 0 });
    const geometry = front.geometry!;
    return {
      kind: 'offset-faces',
      faceHash: top.faceHash,
      sourceSurfaceType: 'plane',
      sourceArea: top.sourceArea,
      sourceCenter: top.sourceCenter,
      sourceNormal: top.sourceNormal,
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
    };
  }

  async function build(
    operation: DirectEditOperation
  ): Promise<ExactDerivedState> {
    const manager = new CommandManager(base.document);
    manager.execute(
      commandFactories.directEditBody({
        name: 'Edit',
        targetBodyId: base.body,
        operation
      })
    );
    return adapter.syncDocument(manager.document);
  }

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

  it.each([
    ['a boss resize', resizeBoss],
    ['a through-hole resize', resizeBore],
    ['a face offset', offsetTop],
    ['a multi-face offset', offsetTopAndFront]
  ])(
    'resolves %s whose hash names no face, building what the right hash builds',
    async (_name, operationOf) => {
      const operation = operationOf();
      const reference = await build(operation);
      expect(failures(reference)).toEqual([]);
      const volumeBefore = baseState.bodyRepresentations[base.body]!.volume;
      expect(
        Math.abs(
          reference.bodyRepresentations[base.body]!.volume - volumeBefore
        )
      ).toBeGreaterThan(1);

      const stale: DirectEditOperation = {
        ...operation,
        faceHash: absentHash()
      };
      if (stale.kind === 'offset-faces') {
        stale.additionalFaces = stale.additionalFaces.map((face, index) => ({
          ...face,
          faceHash: absentHash() + 1 + index
        }));
      }
      const recovered = await build(stale);
      expect(failures(recovered)).toEqual([]);
      expectSameSolid(recovered, reference);
    },
    TIMEOUT_MS
  );

  it.each([
    [
      'a boss radius no wall has',
      () => ({ ...resizeBoss(), sourceRadius: 6.001 }) as DirectEditOperation
    ],
    [
      'a boss recorded as a hole',
      () => ({ ...resizeBoss(), concavity: 'hole' }) as DirectEditOperation
    ],
    [
      'a bore axis no wall has',
      () => {
        const operation = resizeBore();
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
        const operation = offsetTop();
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
      const state = await build({ ...operationOf(), faceHash: absentHash() });
      expect(failures(state)).toEqual([`Feature "Edit": ${MISSING}`]);
      // The edit leaves the body as it was.
      expect(state.bodyRepresentations[base.body]!.volume).toBeCloseTo(
        baseState.bodyRepresentations[base.body]!.volume,
        9
      );
    },
    TIMEOUT_MS
  );

  it(
    'keeps a hash-only edit that names a live face on its hash',
    async () => {
      // Measurements that match no face do not matter while the hash
      // resolves: the fallback runs only after the hash names nothing, and
      // the edit's own guard then judges the face as it always did.
      const operation = offsetTop();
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
    'refuses a boss wall a fin splits into two halves that both match',
    async () => {
      // A 2-thick fin through the boss's axis, as tall as the boss above the
      // block, cuts its wall into two arcs with the same radius, axis span
      // and orientation: the recorded wall describes both.
      let document = addPrimitiveFeature(base.document, {
        name: 'Fin',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 2, depth: 20 }
      });
      const fin = document.bodyOrder.at(-1)!;
      document = transformBody(document, {
        name: 'Place fin',
        targetBodyId: fin,
        translation: { x: -3, y: 14, z: 20 }
      }).document;
      const finned = booleanBodies(document, {
        name: 'Union fin',
        operation: 'union',
        targetBodyIds: [base.body, fin]
      });
      const finnedState = await adapter.syncDocument(finned.document);
      const halves = finnedState.bodyRepresentations[
        finned.bodyId
      ]!.topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'cylinder' &&
          face.geometry.featureType !== 'blend' &&
          Math.abs(face.geometry.radius! - 6) < 1e-9
      );
      expect(halves).toHaveLength(2);
      const [first, second] = halves.map((face) => face.geometry!);
      expect(second!.axisStart).toEqual(first!.axisStart);
      expect(second!.axisEnd).toEqual(first!.axisEnd);

      const resize = (faceHash: number): DirectEditOperation => ({
        kind: 'resize-cylindrical-face',
        faceHash,
        sourceRadius: first!.radius!,
        sourceAxisStart: first!.axisStart!,
        sourceAxisEnd: first!.axisEnd!,
        concavity: 'boss',
        radius: 7
      });
      const used = new Set(
        finnedState.bodyRepresentations[finned.bodyId]!.topology!.faces.map(
          (face) => face.hash
        )
      );
      let stale = 0x5eed_0000;
      while (used.has(stale)) stale += 1;
      const manager = new CommandManager(finned.document);
      manager.execute(
        commandFactories.directEditBody({
          name: 'Edit',
          targetBodyId: finned.bodyId,
          operation: resize(stale)
        })
      );
      const state = await adapter.syncDocument(manager.document);
      expect(
        (state.featureWarnings ?? [])
          .filter(
            (warning) =>
              warning.kind === 'build-failed' || warning.kind === 'refusal'
          )
          .map((warning) => warning.message)
      ).toEqual([`Feature "Edit": ${MISSING}`]);
      expect(state.bodyRepresentations[finned.bodyId]!.volume).toBeCloseTo(
        finnedState.bodyRepresentations[finned.bodyId]!.volume,
        9
      );
    },
    TIMEOUT_MS
  );
});
