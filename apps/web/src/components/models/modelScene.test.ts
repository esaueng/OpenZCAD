import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GreaterDepth, Matrix4, Vector3 } from 'three';
import type * as Three from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { toBodyId, type GeometryBodyRepresentation } from '@openzcad/shared';

/** Stands in for WebGL, which happy-dom does not have. */
const fake = vi.hoisted(() => {
  const draws: {
    materials: Set<Three.Material>;
    freed: number;
    camera: Three.PerspectiveCamera;
    /** Every corner drawn, on screen: the stage runs from -1 to 1. */
    corners: Three.Vector3[];
  }[] = [];
  const freed = new Set<Three.Material>();
  class FakeRenderer {
    setPixelRatio() {}
    setSize() {}
    dispose() {}
    render(scene: Three.Scene, camera: Three.PerspectiveCamera) {
      // As the real one does before it draws.
      camera.updateMatrixWorld();
      scene.updateMatrixWorld();
      const materials = new Set<Three.Material>();
      const corners: Three.Vector3[] = [];
      scene.traverseVisible((node) => {
        const { material, geometry } = node as Partial<Three.Mesh>;
        const at = geometry?.attributes.position;
        if (at && !('isLineSegments2' in node))
          for (let i = 0; i < at.count; i++)
            corners.push(
              camera.position
                .clone()
                .fromBufferAttribute(at, i)
                .applyMatrix4(node.matrixWorld)
                .project(camera)
            );
        for (const entry of Array.isArray(material) ? material : [material])
          if (entry) materials.add(entry);
      });
      for (const material of materials)
        material.addEventListener('dispose', () => freed.add(material));
      draws.push({
        materials,
        freed: freed.size,
        camera: camera.clone(),
        corners
      });
    }
  }
  return { draws, freed, FakeRenderer };
});

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof Three>()),
  WebGLRenderer: fake.FakeRenderer
}));
vi.mock('../viewer/renderProfile', () => ({
  currentRenderProfile: () => ({ antialias: false, environment: false })
}));

const { ModelScene } = await import('./modelScene');

function plate(size: number): GeometryBodyRepresentation {
  return {
    bodyId: toBodyId('body_plate'),
    name: 'Plate',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([0, 0, 0, size, 0, 0, 0, size, 0]),
      indices: Uint32Array.from([0, 1, 2])
    },
    topology: {
      faces: [],
      edges: [
        {
          topologyId: 'edge:1',
          points: [0, 0, 0, size, 0, 0],
          hash: 1,
          length: size
        }
      ]
    },
    faceCount: 1,
    color: '#334455',
    consumed: false,
    exportableStep: true,
    volume: 0,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: size, y: size, z: 0 } }
  } as unknown as GeometryBodyRepresentation;
}

/** How near the drawn model comes to the edge of the stage, which is at 1. */
function reach({ corners }: (typeof fake.draws)[number]) {
  return Math.max(...corners.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]));
}

describe('ModelScene', () => {
  let frame: FrameRequestCallback | null = null;
  let now = 0;
  function draw() {
    const callback = frame;
    frame = null;
    callback?.((now += 16));
  }
  beforeEach(() => {
    fake.draws.length = 0;
    fake.freed.clear();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      frame = null;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('frees every material of a replaced solid, once the next is drawn', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    for (const size of [10, 10.5, 11]) {
      scene.show({ bodies: [plate(size)] }, false);
      draw();
    }
    const [first, second, third] = fake.draws;
    // A face and an outline material each, and none carried over.
    expect(first!.materials.size).toBeGreaterThan(1);
    expect([...second!.materials].some((m) => first!.materials.has(m))).toBe(
      false
    );
    // Still held while its successor draws, so the programs stay linked.
    expect(second!.freed).toBe(0);
    expect(third!.freed).toBe(first!.materials.size);
    expect(fake.freed).toEqual(
      new Set([...first!.materials, ...second!.materials])
    );
    scene.dispose();
    expect(fake.freed.size).toBe(
      first!.materials.size + second!.materials.size + third!.materials.size
    );
  });

  it('keeps a solid that has not changed', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    const body = plate(10);
    scene.show({ bodies: [body] }, false);
    draw();
    scene.show({ bodies: [body], matrices: new Map() }, false);
    draw();
    expect(fake.draws[1]!.materials).toEqual(fake.draws[0]!.materials);
    expect(fake.freed.size).toBe(0);
    scene.dispose();
  });

  it('keeps the camera still while parts move, with room for all of it', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    const base = plate(10);
    const arm = { ...plate(20), bodyId: toBodyId('body_arm') };
    const turned = (angle: number) =>
      new Map([
        [base.bodyId, new Matrix4().toArray()],
        [arm.bodyId, new Matrix4().makeRotationZ(angle).toArray()]
      ]);
    const motion = () => [0, 1, 2, 3].map(turned);
    for (const angle of [0, 1, 2, 3]) {
      scene.show(
        { bodies: [base, arm], matrices: turned(angle), motion },
        false
      );
      draw();
    }
    expect(fake.draws).toHaveLength(4);
    const { camera } = fake.draws[0]!;
    const places = fake.draws.map(({ corners }) => corners.at(-1)!.x);
    expect(new Set(places.map((x) => x.toFixed(3))).size).toBe(4);
    for (const drawn of fake.draws) {
      for (const [i, element] of drawn.camera.matrixWorld.elements.entries())
        expect(element).toBeCloseTo(camera.matrixWorld.elements[i]!, 9);
      expect(drawn.camera.zoom).toBe(camera.zoom);
      expect(reach(drawn)).toBeLessThan(0.95);
    }
    scene.dispose();
  });

  it('paints a mark on a part, and turns it with the part', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    const gear = plate(20);
    const marks = new Map([[gear.bodyId, { x: 5, y: 2, diameter: 4 }]]);
    const turned = (angle: number) =>
      new Map([[gear.bodyId, new Matrix4().makeRotationZ(angle).toArray()]]);
    const motion = () => [0, 1].map(turned);
    for (const angle of [0, 1]) {
      scene.show(
        { bodies: [gear], matrices: turned(angle), motion, marks },
        false
      );
      draw();
      const { camera, corners } = fake.draws.at(-1)!;
      const middle = new Vector3(5, 2, 0.05)
        .applyMatrix4(new Matrix4().makeRotationZ(angle))
        .project(camera);
      expect(corners.some((at) => at.distanceTo(middle) < 1e-6)).toBe(true);
    }
    expect(fake.draws[1]!.materials).toEqual(fake.draws[0]!.materials);
    scene.dispose();
    expect(fake.freed).toEqual(fake.draws[1]!.materials);
  });

  it('dashes the edges behind a face on request, on later solids too', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    const lines = () => {
      const all = [...fake.draws.at(-1)!.materials].filter(
        (m) => m instanceof LineMaterial
      );
      const [hidden] = all.filter((m) => m.depthFunc === GreaterDepth);
      return { all, hidden, outline: all.find((m) => m !== hidden)! };
    };
    scene.show({ bodies: [plate(10)] }, false);
    draw();
    expect(lines().all).toHaveLength(1);
    scene.showHiddenLines(true);
    draw();
    const { hidden, outline } = lines();
    expect(hidden!.dashed).toBe(true);
    // Together they draw each edge once: one in front of faces, one behind.
    expect(hidden!.uniforms.depthBias).toEqual(outline.uniforms.depthBias);
    scene.show({ bodies: [plate(20)] }, false);
    draw();
    const larger = lines().hidden!;
    expect(larger).not.toBe(hidden);
    expect(larger.dashSize).toBeCloseTo(2 * hidden!.dashSize, 5);
    scene.showHiddenLines(false);
    draw();
    expect(lines().all).toHaveLength(1);
    scene.dispose();
    expect(fake.freed).toContain(hidden);
    expect(fake.freed).toContain(larger);
  });

  it('shows all of a part that shrinks in one direction only', () => {
    const scene = new ModelScene(
      document.createElement('canvas'),
      false,
      () => undefined
    );
    // A hinge leaf standing 48 high, seen level.
    const leaf = (width: number) => {
      const body = plate(width);
      body.mesh.vertices = Float32Array.from([0, 0, 0, width, 0, 0, 0, 0, 48]);
      return body;
    };
    const turned = (angle: number) =>
      new Map([[leaf(1).bodyId, new Matrix4().makeRotationZ(angle).toArray()]]);
    const view = (width: number) => ({
      bodies: [leaf(width)],
      matrices: turned(0.56),
      motion: () => [0, 0.58, 1.16, 1.75].map(turned)
    });
    scene.show(view(65), false);
    draw();
    scene.turn(-Math.PI / 4, -1);
    for (let i = 0; i < 80 && frame; i++) draw();
    scene.show(view(65), true);
    draw();
    const before = reach(fake.draws.at(-1)!);
    expect(before).toBeLessThan(0.95);
    scene.show(view(26), false);
    for (let i = 0; i < 80 && frame; i++) draw();
    expect(reach(fake.draws.at(-1)!)).toBeLessThan(1);
    // And looks as it did once it is back to its first size.
    scene.show(view(65), false);
    for (let i = 0; i < 80 && frame; i++) draw();
    expect(reach(fake.draws.at(-1)!)).toBeCloseTo(before, 2);
    scene.dispose();
  });
});
