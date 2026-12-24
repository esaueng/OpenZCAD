import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  toBodyId,
  type BodyRepresentation,
  type TopologySelection
} from '@openzcad/shared';
import { createLinearProfilePreview } from '../gizmo/cylinderProfilePreview';
import { createBodyEdgeOverlay } from './edgeOverlay';
import { computeFitPose, createObjectForBody, type NdcFrame } from './scene';

// #2394: the 20% copy of the vented housing, 12.8 × 8.4 × 3.2 mm, at
// X 64…76.8, Y 40…48.4, Z −8…−4.8 and again moved by (−64, −40, +8).
const SIZE = new THREE.Vector3(12.8, 8.4, 3.2);
const OFF_ORIGIN = new THREE.Vector3(64, 40, -8);
const FRONT = new THREE.Vector3(0, -1, 0);
// The clear stage beside an open drawer, as Fit measures it.
const STAGE: NdcFrame = { minX: -1, maxX: 0.4, minY: -1, maxY: 0.8 };

/**
 * A closed box body whose minimum corner is `min`, with its twelve edges as
 * topology, built the way the viewer installs one: the solid from
 * `createObjectForBody` and the edge overlay as its child.
 */
function installedBox(min: THREE.Vector3, id = 'housing') {
  const box = new THREE.BoxGeometry(SIZE.x, SIZE.y, SIZE.z).toNonIndexed();
  box.translate(min.x + SIZE.x / 2, min.y + SIZE.y / 2, min.z + SIZE.z / 2);
  const vertices = Float32Array.from(box.getAttribute('position').array);
  box.dispose();
  const max = min.clone().add(SIZE);
  const corner = (index: number) => [
    index & 1 ? max.x : min.x,
    index & 2 ? max.y : min.y,
    index & 4 ? max.z : min.z
  ];
  const edges: [number, number][] = [];
  for (let a = 0; a < 8; a += 1) {
    for (const bit of [1, 2, 4]) if (!(a & bit)) edges.push([a, a | bit]);
  }
  const body: BodyRepresentation = {
    bodyId: toBodyId(id),
    name: id,
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices,
      indices: Uint32Array.from({ length: vertices.length / 3 }, (_, i) => i)
    },
    faceCount: 1,
    color: '#4da3ff',
    exportableStep: true,
    consumed: false,
    volume: SIZE.x * SIZE.y * SIZE.z,
    bbox: {
      min: { x: min.x, y: min.y, z: min.z },
      max: { x: max.x, y: max.y, z: max.z }
    },
    topology: {
      faces: [
        {
          topologyId: 'face-all',
          hash: 1,
          triangleStart: 0,
          triangleCount: vertices.length / 9
        }
      ],
      edges: edges.map(([a, b], index) => ({
        topologyId: `edge-${index}`,
        hash: 100 + index,
        adjacentFaceHashes: [1],
        points: [...corner(a), ...corner(b)]
      }))
    }
  };
  const object = createObjectForBody(body);
  const overlay = createBodyEdgeOverlay(body, { width: 820, height: 1180 });
  object.add(overlay);
  object.updateMatrixWorld(true);
  return { object, overlay, solid: new THREE.Box3(min, max), body };
}

/** Where a fit puts `box` on screen: its NDC centre and size. */
function framing(objects: THREE.Object3D[], box: THREE.Box3, frame?: NdcFrame) {
  const camera = new THREE.PerspectiveCamera(45, 820 / 1180, 0.1, 4000);
  camera.up.set(0, 0, 1);
  const pose = computeFitPose(camera, objects, FRONT, 0, frame);
  camera.position.copy(pose.position);
  camera.near = pose.near;
  camera.far = pose.far;
  camera.lookAt(pose.target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const screen = new THREE.Box2();
  for (let index = 0; index < 8; index += 1) {
    const corner = new THREE.Vector3(
      index & 1 ? box.max.x : box.min.x,
      index & 2 ? box.max.y : box.min.y,
      index & 4 ? box.max.z : box.min.z
    ).project(camera);
    screen.expandByPoint(new THREE.Vector2(corner.x, corner.y));
  }
  return {
    distance: pose.position.distanceTo(pose.target),
    center: screen.getCenter(new THREE.Vector2()),
    size: screen.getSize(new THREE.Vector2())
  };
}

function selection(topologyId: string): TopologySelection {
  return { bodyId: toBodyId('housing'), kind: 'edge', topologyId };
}

describe('Fit bounds of an installed body (#2394)', () => {
  it.each([
    { name: 'the whole canvas', frame: undefined },
    { name: 'the clear stage', frame: STAGE }
  ])(
    'frames a lone off-origin body as it frames the same body at the origin, into $name',
    ({ frame }) => {
      const away = installedBox(OFF_ORIGIN);
      const home = installedBox(new THREE.Vector3());
      const offOrigin = framing([away.object], away.solid, frame);
      const atOrigin = framing([home.object], home.solid, frame);
      expect(offOrigin.distance).toBeCloseTo(atOrigin.distance, 4);
      expect(offOrigin.size.x).toBeCloseTo(atOrigin.size.x, 4);
      expect(offOrigin.size.y).toBeCloseTo(atOrigin.size.y, 4);
      expect(offOrigin.center.x).toBeCloseTo(atOrigin.center.x, 4);
      expect(offOrigin.center.y).toBeCloseTo(atOrigin.center.y, 4);
      // And it fills the frame: the wider span reaches the frame's edge.
      const limitX = frame ? (frame.maxX - frame.minX) / 2 : 1;
      expect(offOrigin.size.x / 2).toBeGreaterThan(limitX * 0.4);
    }
  );

  it("bounds a body by its solid, not its edge overlay's empty batches", () => {
    const { object, overlay, solid } = installedBox(OFF_ORIGIN);
    // The hover, selection and face-boundary batches start empty and hidden.
    expect(overlay.hoverEdges.visible).toBe(false);
    expect(new THREE.Box3().setFromObject(overlay.hoverEdges).isEmpty()).toBe(
      true
    );
    const bounds = new THREE.Box3().setFromObject(object);
    expect(bounds.min.distanceTo(solid.min)).toBeLessThan(1e-4);
    expect(bounds.max.distanceTo(solid.max)).toBeLessThan(1e-4);
  });

  it("keeps a refilled highlight batch's spare slots out of the bounds", () => {
    const { object, overlay, solid } = installedBox(OFF_ORIGIN);
    // Twelve edges grow the selection batch; one edge then leaves eleven
    // zeroed segments behind it in the same buffer.
    overlay.setSelected(
      Array.from({ length: 12 }, (_, index) => selection(`edge-${index}`))
    );
    overlay.setSelected([selection('edge-0')]);
    for (let frame = 0; frame < 60 && overlay.step(16); frame += 1) {
      // run the selection tier to rest
    }
    expect(overlay.selectedEdges.visible).toBe(true);
    expect(overlay.selectedEdges.geometry.instanceCount).toBe(1);
    const drawn = new THREE.Box3().setFromObject(overlay.selectedEdges);
    expect(drawn.min.x).toBeCloseTo(OFF_ORIGIN.x, 4);
    const bounds = new THREE.Box3().setFromObject(object);
    expect(bounds.min.distanceTo(solid.min)).toBeLessThan(1e-4);
    expect(bounds.max.distanceTo(solid.max)).toBeLessThan(1e-4);
  });

  it('keeps the bounds after a drag preview is applied and cancelled', () => {
    // A box has no tangent edges, so its tangent batch holds only the
    // placeholder segment. The preview moves the idle batches in place and
    // remeasures every geometry it moved, on each move and on cancel.
    const { object, overlay, solid } = installedBox(OFF_ORIGIN);
    expect(overlay.idleTangentEdges.visible).toBe(false);
    const preview = createLinearProfilePreview(object, {
      axisStart: { x: OFF_ORIGIN.x, y: OFF_ORIGIN.y, z: OFF_ORIGIN.z },
      axisEnd: { x: solid.max.x, y: OFF_ORIGIN.y, z: OFF_ORIGIN.z }
    });
    expect(preview).not.toBeNull();
    expect(preview!.apply(4)).toBe(true);
    const stretched = new THREE.Box3().setFromObject(object);
    expect(stretched.min.distanceTo(solid.min)).toBeLessThan(1e-4);
    expect(stretched.max.x).toBeCloseTo(solid.max.x + 4, 4);
    preview!.restore();
    const bounds = new THREE.Box3().setFromObject(object);
    expect(bounds.min.distanceTo(solid.min)).toBeLessThan(1e-4);
    expect(bounds.max.distanceTo(solid.max)).toBeLessThan(1e-4);
  });

  it('still frames every body of a multi-body model', () => {
    const left = installedBox(OFF_ORIGIN, 'left');
    const right = installedBox(new THREE.Vector3(120, 10, 30), 'right');
    const union = left.solid.clone().union(right.solid);
    const installed = framing([left.object, right.object], union, STAGE);
    // The same fit as the bare solids', which hold no helper geometry.
    const solids = [left.solid, right.solid].map((box) => {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(SIZE.x, SIZE.y, SIZE.z)
      );
      mesh.position.copy(box.getCenter(new THREE.Vector3()));
      mesh.updateMatrixWorld();
      return mesh;
    });
    const bare = framing(solids, union, STAGE);
    expect(installed.distance).toBeCloseTo(bare.distance, 4);
    expect(installed.center.x).toBeCloseTo(bare.center.x, 4);
    expect(installed.center.y).toBeCloseTo(bare.center.y, 4);
    // Both bodies are in the stage.
    expect(installed.center.x - installed.size.x / 2).toBeGreaterThan(
      STAGE.minX - 1e-6
    );
    expect(installed.center.x + installed.size.x / 2).toBeLessThan(
      STAGE.maxX + 1e-6
    );
  });

  // The UI review: a phone held landscape showed the fitted part 140 px wide
  // on an 852 px screen, since a fit keeps the model to half the canvas's
  // height whatever its frame.
  it('fills its frame to the margin when asked not to pad', () => {
    const model = new THREE.Mesh(new THREE.BoxGeometry(SIZE.x, SIZE.y, SIZE.z));
    model.updateMatrixWorld();
    const camera = new THREE.PerspectiveCamera(45, 852 / 393, 0.1, 5000);
    const margin = 0.1;
    const reach = (padded: boolean) => {
      const pose = computeFitPose(camera, [model], FRONT, margin, STAGE, {
        padded
      });
      const from = camera.clone();
      from.position.copy(pose.position);
      from.lookAt(pose.target);
      from.updateMatrixWorld();
      const corners = Array.from({ length: 8 }, (_, index) =>
        new THREE.Vector3(
          (index & 1 ? 0.5 : -0.5) * SIZE.x,
          (index & 2 ? 0.5 : -0.5) * SIZE.y,
          (index & 4 ? 0.5 : -0.5) * SIZE.z
        ).project(from)
      );
      const middle = {
        x: (STAGE.minX + STAGE.maxX) / 2,
        y: (STAGE.minY + STAGE.maxY) / 2
      };
      // How much of the frame's half-size the farthest corner takes.
      return Math.max(
        ...corners.map((corner) =>
          Math.max(
            Math.abs(corner.x - middle.x) / ((STAGE.maxX - STAGE.minX) / 2),
            Math.abs(corner.y - middle.y) / ((STAGE.maxY - STAGE.minY) / 2)
          )
        )
      );
    };
    expect(reach(false)).toBeCloseTo(1 - margin, 3);
    expect(reach(true)).toBeLessThan(0.7);
  });

  it('lands with the roll it is given', () => {
    const model = new THREE.Mesh(new THREE.BoxGeometry(SIZE.x, SIZE.y, SIZE.z));
    model.updateMatrixWorld();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    const above = new THREE.Vector3(0, 0, 1);
    const up = new THREE.Vector3(1, 0, 0);
    expect(computeFitPose(camera, [model], above).up).toBeUndefined();
    const pose = computeFitPose(camera, [model], above, 0, STAGE, { up });
    expect(pose.up?.toArray()).toEqual([1, 0, 0]);
    // Framed left of the middle, along the roll it lands with: X up, the
    // camera slides along Y.
    expect(pose.target.x).toBeCloseTo(
      computeFitPose(
        camera,
        [model],
        above,
        0,
        {
          ...STAGE,
          minX: -1,
          maxX: 1
        },
        { up }
      ).target.x,
      0
    );
    expect(Math.abs(pose.target.y)).toBeGreaterThan(1);
  });
});
