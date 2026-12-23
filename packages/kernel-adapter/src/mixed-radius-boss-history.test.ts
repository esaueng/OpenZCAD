/**
 * Face offsets and boss resizes on a real mixed-radius boss history.
 *
 * The part is a box and a corner boss rounded R2 at the junction, R5, R4 and
 * R2 again, with 22 face offsets and boss resizes between: 37 features, the
 * last ten paused behind the rollback marker (see
 * `mixed-radius-boss-history.ts`). On it the user offset the Top face +14,
 * which built, then asked for edits that refused although each keeps the
 * part's topology: the Right face +1 and +28, the Front face +1 and +12, and
 * the boss from Ø45 to Ø46, Ø50 and Ø80. The Front face +18 is different: past
 * +17.5 the front face passes the boss's tangent, so the R2 round between
 * them loses its support and the edit must refuse, typed, leaving the body
 * as it was.
 *
 * Every case runs the real drag preview and the commit rebuild, and checks
 * the geometry each produces, not only that no warning came back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  normalizeDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  toEntityId,
  toFeatureId,
  type BodyId,
  type BoundingBox,
  type ExactDerivedState,
  type DirectEditOperation,
  type FaceTopology,
  type FeatureWarning,
  type GeometryReadyState,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';

import { RemusKernel, loadRemusTranslators } from './remus-runtime';
import { RemusKernelAdapter } from './exact';
import {
  MIXED_RADIUS_BOSS_TOP_OFFSET_STEP,
  buildMixedRadiusBossHistory,
  rollBackBefore
} from './mixed-radius-boss-history';

/** Rebuilding 27 features with four rounds is slow on a cold kernel. */
const REBUILD_TIMEOUT_MS = 600_000;

/** The body's extent along each axis as saved, before and after Top +14. */
const SAVED_BOUNDS = {
  min: { x: -22.5, y: -22.5, z: 0 },
  max: { x: 47, y: 65, z: 83.5 }
};

const PROBE = {
  featureId: toFeatureId('feat_mrb-probe'),
  featureNodeId: toEntityId('ent_mrb-feature-probe')
};

const history = buildMixedRadiusBossHistory();
const bodyId: BodyId = history.bodyId;
/** The saved project: Top +14 applied, ten features paused after it. */
const saved = history.document;
/** The history just before Top +14, where the recording's offsets ran. */
const beforeTop = rollBackBefore(saved, MIXED_RADIUS_BOSS_TOP_OFFSET_STEP);

let adapter: RemusKernelAdapter;
/** Commit rebuilds of the two baselines, shared by every case. */
let savedState: ExactDerivedState;
let beforeTopState: ExactDerivedState;

beforeAll(async () => {
  adapter = new RemusKernelAdapter();
  beforeTopState = await adapter.syncDocument(beforeTop);
  savedState = await adapter.syncDocument(saved);
}, REBUILD_TIMEOUT_MS);

/** A drag preview or a commit rebuild. */
type Built = GeometryReadyState | ExactDerivedState;

afterAll(() => {
  adapter?.dispose();
});

function failures(state: Built): FeatureWarning[] {
  return (state.featureWarnings ?? []).filter(
    (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
  );
}

function body(state: Built) {
  const representation = state.bodyRepresentations[bodyId];
  expect(representation, 'the edited body is rebuilt').toBeDefined();
  return representation!;
}

function committed(state: ExactDerivedState) {
  const representation = state.bodyRepresentations[bodyId];
  expect(representation, 'the edited body is rebuilt').toBeDefined();
  return representation!;
}

function faces(state: ExactDerivedState): FaceTopology[] {
  const topology = committed(state).topology;
  expect(topology, 'the edited body has topology').toBeDefined();
  return topology!.faces;
}

/** A deferred preview has no topology. Beyond x=30 the boss cannot
 * bound the block, so the mesh itself must reach the new face plane. */
function expectBlockPlane(state: Built, normal: Vector3, at: number) {
  const { vertices, indices } = body(state).mesh;
  let extent = -Infinity;
  for (const index of indices) {
    const x = vertices[index * 3]!;
    if (x <= 30) continue;
    extent = Math.max(
      extent,
      normal.x * x +
        normal.y * vertices[index * 3 + 1]! +
        normal.z * vertices[index * 3 + 2]!
    );
  }
  expect(extent).toBeCloseTo(at, 4);
}

/** Both seam rounds, both chains around the R4 side, and the R5 cap.
 * Check the analytic pieces independently of their transient face hashes. */
function expectRounds(state: ExactDerivedState) {
  const radii = faces(state)
    .flatMap(({ geometry: g }) => {
      if (!g) return [];
      if (g.surfaceType === 'torus')
        return [`torus ${g.minorRadius?.toFixed(5)}`];
      if (
        g.surfaceType === 'cylinder' &&
        g.radius !== undefined &&
        g.radius < 10
      )
        return [`cylinder ${g.radius.toFixed(5)}`];
      return [];
    })
    .sort();
  expect(radii).toEqual([
    ...Array<string>(8).fill('cylinder 2.00000'),
    'cylinder 4.00000',
    ...Array<string>(3).fill('torus 2.00000'),
    'torus 5.00000'
  ]);
}

function expectBounds(actual: BoundingBox, expected: BoundingBox): void {
  for (const end of ['min', 'max'] as const) {
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(actual[end][axis], `${end}.${axis}`).toBeCloseTo(
        expected[end][axis],
        4
      );
    }
  }
}

function withBound(
  bounds: BoundingBox,
  end: 'min' | 'max',
  axis: 'x' | 'y' | 'z',
  value: number
): BoundingBox {
  return {
    min: { ...bounds.min },
    max: { ...bounds.max },
    [end]: { ...bounds[end], [axis]: value }
  };
}

const sameDirection = (a: Vector3 | undefined, b: Vector3) =>
  !!a &&
  Math.abs(a.x - b.x) < 1e-9 &&
  Math.abs(a.y - b.y) < 1e-9 &&
  Math.abs(a.z - b.z) < 1e-9;

/** The planar faces with outward normal `normal` lying in `n·x = offset`. */
function planarFacesAt(
  state: ExactDerivedState,
  normal: Vector3,
  offset: number
): FaceTopology[] {
  return faces(state).filter(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      sameDirection(face.geometry.normal, normal) &&
      face.geometry.planeOffset !== undefined &&
      Math.abs(face.geometry.planeOffset - offset) < 1e-6
  );
}

/** The single largest such face: the one a user picks for the offset. */
function pickPlanarFace(
  state: ExactDerivedState,
  normal: Vector3,
  offset: number
): FaceTopology {
  const candidates = planarFacesAt(state, normal, offset).sort(
    (a, b) => b.geometry!.area - a.geometry!.area
  );
  expect(candidates.length, `a face at n·x = ${offset}`).toBeGreaterThan(0);
  return candidates[0]!;
}

/** The boss wall: the cylinder face on the Z axis that is not a round. */
function bossWalls(state: ExactDerivedState, radius: number): FaceTopology[] {
  return faces(state).filter(
    (face) =>
      face.geometry?.surfaceType === 'cylinder' &&
      face.geometry.featureType !== 'blend' &&
      face.geometry.radius !== undefined &&
      Math.abs(face.geometry.radius - radius) < 1e-6 &&
      [face.geometry.axisStart, face.geometry.axisEnd].every(
        (point) =>
          !!point && Math.abs(point.x) < 1e-6 && Math.abs(point.y) < 1e-6
      )
  );
}

function offsetFace(face: FaceTopology, offset: number): DirectEditOperation {
  const geometry = face.geometry!;
  return {
    kind: 'offset-face',
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {}),
    sourceSurfaceType: 'plane',
    sourceArea: geometry.area,
    sourceCenter: geometry.center,
    sourceNormal: geometry.normal!,
    offset,
    ambiguousRim: 'refuse'
  };
}

function resizeBoss(face: FaceTopology, radius: number): DirectEditOperation {
  const geometry = face.geometry!;
  return {
    kind: 'resize-cylindrical-face',
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {}),
    sourceRadius: geometry.radius!,
    sourceAxisStart: geometry.axisStart!,
    sourceAxisEnd: geometry.axisEnd!,
    concavity: 'boss',
    radius
  };
}

/** Preview the proposed append, then commit at the rollback marker. */
async function previewAndCommit(
  document: ProjectDocument,
  name: string,
  operation: DirectEditOperation
): Promise<[preview: GeometryReadyState, commit: ExactDerivedState]> {
  const command = commandFactories.directEditBody({
    name,
    targetBodyId: bodyId,
    operation,
    ids: PROBE
  });
  const baseline = await adapter.syncDocument(document);
  expect(probeWarnings(baseline)).toEqual([]);
  const preview = await adapter.previewGeometry(command.apply(document), {
    deferTopology: true,
    proposeCarry: true
  });
  const manager = new CommandManager(document);
  manager.execute(command);
  const marker = document === beforeTop ? 26 : 27;
  expect(manager.document.featureOrder.slice(marker)).toEqual([
    PROBE.featureId,
    ...document.featureOrder.slice(marker)
  ]);
  const commit = await adapter.syncDocument(manager.document);
  return [preview, commit];
}

function probeWarnings(state: Built): string[] {
  return failures(state).map((warning) => warning.message);
}

describe('mixed-radius boss history', () => {
  it('reconstructs 37 features with the last ten paused', () => {
    expect(history.featureCount).toBe(37);
    expect(history.pausedCount).toBe(10);
    expect(saved.featureOrder).toHaveLength(37);
    const paused = saved.featureOrder.filter(
      (featureId) =>
        Object.values(saved.nodes).find(
          (node) => node.kind === 'feature' && node.featureId === featureId
        )?.metadata?.rollbackSuppressed === true
    );
    expect(paused).toEqual(saved.featureOrder.slice(27));
  });

  it(
    'rebuilds the saved baseline: every active feature builds',
    () => {
      expect(probeWarnings(beforeTopState)).toEqual([]);
      expect(probeWarnings(savedState)).toEqual([]);
      expect(
        (savedState.featureWarnings ?? []).filter(
          (warning) => warning.kind === 'suppressed'
        )
      ).toHaveLength(10);
      expect(savedState.exportableBodyIds).toContain(bodyId);
      expectBounds(body(savedState).bbox, SAVED_BOUNDS);
      expectBounds(body(beforeTopState).bbox, SAVED_BOUNDS);
      // The boss is Ø45 in both, the box top at 24 before Top +14, 38 after.
      expect(bossWalls(savedState, 22.5)).not.toHaveLength(0);
      expect(bossWalls(beforeTopState, 22.5)).not.toHaveLength(0);
      expect(
        planarFacesAt(beforeTopState, { x: 0, y: 0, z: 1 }, 24)
      ).not.toHaveLength(0);
      expect(planarFacesAt(savedState, { x: 0, y: 0, z: 1 }, 24)).toHaveLength(
        0
      );
      expect(
        planarFacesAt(savedState, { x: 0, y: 0, z: 1 }, 38)
      ).not.toHaveLength(0);
    },
    REBUILD_TIMEOUT_MS
  );

  it(
    'offsets the Top face +14 as the saved history did',
    async () => {
      const top = pickPlanarFace(beforeTopState, { x: 0, y: 0, z: 1 }, 24);
      const [preview, commit] = await previewAndCommit(
        beforeTop,
        'Offset face',
        offsetFace(top, 14)
      );
      for (const state of [preview, commit]) {
        expect(probeWarnings(state)).toEqual([]);
        expectBounds(body(state).bbox, SAVED_BOUNDS);
        expectBlockPlane(state, { x: 0, y: 0, z: 1 }, 38);
      }
      expectRounds(commit);
      expect(planarFacesAt(commit, { x: 0, y: 0, z: 1 }, 24)).toHaveLength(0);
      expect(planarFacesAt(commit, { x: 0, y: 0, z: 1 }, 38)).not.toHaveLength(
        0
      );
      expect(committed(commit).volume).toBeCloseTo(
        committed(savedState).volume,
        3
      );
    },
    REBUILD_TIMEOUT_MS
  );

  describe.each([
    {
      face: 'Right',
      normal: { x: 1, y: 0, z: 0 },
      at: 47,
      bound: ['max', 'x'] as const,
      offsets: [1, 28]
    },
    {
      face: 'Front',
      normal: { x: 0, y: -1, z: 0 },
      at: 5,
      // The boss, not the front face, bounds the part in -y.
      bound: undefined,
      offsets: [1, 12]
    }
  ])('the $face face', ({ normal, at, bound, offsets }) => {
    it.each(offsets)(
      `offsets +%d through the preview and the commit`,
      async (offset) => {
        const picked = pickPlanarFace(beforeTopState, normal, at);
        const before = committed(beforeTopState);
        const [preview, commit] = await previewAndCommit(
          beforeTop,
          'Offset face',
          offsetFace(picked, offset)
        );
        const expected = bound
          ? withBound(before.bbox, bound[0], bound[1], at + offset)
          : before.bbox;
        for (const state of [preview, commit]) {
          expect(probeWarnings(state)).toEqual([]);
          expectBounds(body(state).bbox, expected);
          expectBlockPlane(state, normal, at + offset);
        }
        // The face moved, whole, and nothing is left at its old plane.
        expect(planarFacesAt(commit, normal, at)).toHaveLength(0);
        expect(
          planarFacesAt(commit, normal, at + offset)
            .map((moved) => moved.geometry!.area)
            .reduce((sum, area) => sum + area, 0)
        ).toBeGreaterThan(0);
        expectRounds(commit);
        // The rounds and the boss are carried, not lost.
        expect(bossWalls(commit, 22.5)).not.toHaveLength(0);
        expect(committed(commit).volume).toBeGreaterThan(before.volume);
      },
      REBUILD_TIMEOUT_MS
    );
  });

  it(
    'refuses the Front face +18, typed, and keeps the body as it was',
    async () => {
      const front = pickPlanarFace(beforeTopState, { x: 0, y: -1, z: 0 }, 5);
      const before = committed(beforeTopState);
      const [preview, commit] = await previewAndCommit(
        beforeTop,
        'Offset face',
        offsetFace(front, 18)
      );
      for (const state of [preview, commit]) {
        const refusal = failures(state).find(
          (warning) => warning.featureId === PROBE.featureId
        );
        expect(refusal?.kind).toBe('build-failed');
        expect(refusal?.kernelRefusal).toBeDefined();
        expect(refusal?.message).toContain(
          'the blend leaves the wall at a move of 17.5, and 18 was asked'
        );
        // No other feature fails, and the body is the last good one.
        expect(
          failures(state).filter(
            (warning) => warning.featureId !== PROBE.featureId
          )
        ).toEqual([]);
        expectBounds(body(state).bbox, before.bbox);
      }
      expect(committed(commit).volume).toBeCloseTo(before.volume, 6);
      expect(faces(commit)).toHaveLength(faces(beforeTopState).length);
      expect(planarFacesAt(commit, { x: 0, y: -1, z: 0 }, 5)).not.toHaveLength(
        0
      );
    },
    REBUILD_TIMEOUT_MS
  );

  it(
    're-picks the moved front, undoes and redoes a pull and reopens at the marker',
    async () => {
      const manager = new CommandManager(beforeTop);
      const normal = { x: 0, y: -1, z: 0 };
      const move = (state: ExactDerivedState, at: number, travel: number) => {
        const face = pickPlanarFace(state, normal, at);
        manager.execute(
          commandFactories.offsetFace({
            name: 'Offset face',
            targetBodyId: bodyId,
            operation: offsetFace(face, travel)
          })
        );
      };
      move(beforeTopState, 5, 12);
      const first = await adapter.syncDocument(manager.document);
      expect(probeWarnings(first)).toEqual([]);
      const afterFirst = manager.document.featureOrder;
      move(first, 17, -1);
      const second = await adapter.syncDocument(manager.document);
      expect(probeWarnings(second)).toEqual([]);
      expect(planarFacesAt(second, normal, 16)).toHaveLength(1);
      expect(committed(second).volume).toBeLessThan(committed(first).volume);
      manager.undo();
      expect(manager.document.featureOrder).toEqual(afterFirst);
      const undone = await adapter.syncDocument(manager.document);
      expect(probeWarnings(undone)).toEqual([]);
      expect(planarFacesAt(undone, normal, 17)).toHaveLength(1);
      expect(committed(undone).volume).toBeCloseTo(committed(first).volume, 6);
      manager.redo();
      const reopened = normalizeDocument(
        JSON.parse(
          JSON.stringify(withoutDerivedProjection(manager.document))
        ) as ProjectDocument
      );
      expect(reopened.featureOrder.slice(-11)).toEqual(
        beforeTop.featureOrder.slice(-11)
      );
      const fresh = new RemusKernelAdapter();
      try {
        const rebuilt = await fresh.syncDocument(reopened);
        expect(probeWarnings(rebuilt)).toEqual([]);
        expectRounds(rebuilt);
        expect(planarFacesAt(rebuilt, normal, 16)).toHaveLength(1);
        expect(committed(rebuilt).volume).toBeCloseTo(
          committed(second).volume,
          6
        );
      } finally {
        fresh.dispose();
      }
    },
    REBUILD_TIMEOUT_MS
  );

  it.each([46, 50, 80])(
    'resizes the boss from Ø45 to Ø%d through the preview and the commit',
    async (diameter) => {
      const radius = diameter / 2;
      const walls = bossWalls(savedState, 22.5);
      expect(walls).toHaveLength(1);
      const before = committed(savedState);
      const [preview, commit] = await previewAndCommit(
        saved,
        'Resize Cylinder',
        resizeBoss(walls[0]!, radius)
      );
      const expected = withBound(
        withBound(before.bbox, 'min', 'x', -radius),
        'min',
        'y',
        -radius
      );
      for (const state of [preview, commit]) {
        expect(probeWarnings(state)).toEqual([]);
        expectBounds(body(state).bbox, expected);
      }
      expectRounds(commit);
      expect(bossWalls(commit, 22.5)).toHaveLength(0);
      expect(bossWalls(commit, radius)).not.toHaveLength(0);
      expect(committed(commit).volume).toBeGreaterThan(before.volume);
    },
    REBUILD_TIMEOUT_MS
  );
});

it(
  'replays the saved boss resize and downstream offset into one full-volume STEP solid',
  async () => {
    expect(failures(savedState)).toEqual([]);
    expect(savedState.exportableBodyIds).toContain(bodyId);
    // 237402.35617 through Remus 2026.3.22; 2026.3.25's volume quadrature
    // reads it 0.0025 m³ (1e-8 relative) larger.
    const originalVolume = 237402.35872227562;
    expect(committed(savedState).volume).toBeCloseTo(originalVolume, 4);
    const exported = await adapter.exportStepBodies(saved);
    expect(exported.skipped).toEqual([]);
    expect(exported.bodies).toEqual([{ bodyId, solidCount: 1 }]);
    const io = await loadRemusTranslators();
    const kernel = new RemusKernel();
    try {
      const ids = kernel.deserializeSolids(
        io.importStep(new TextEncoder().encode(exported.text))
      );
      expect(ids).toHaveLength(1);
      // The raw STEP reader reports millimetres for this metre-based document.
      expect(kernel.volume(ids[0]!, 0.01) / 1e9).toBeCloseTo(originalVolume, 4);
    } finally {
      kernel.free();
    }
  },
  REBUILD_TIMEOUT_MS
);
