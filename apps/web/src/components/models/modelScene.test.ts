import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Three from 'three';
import { toBodyId, type GeometryBodyRepresentation } from '@openzcad/shared';

/** Stands in for WebGL, which happy-dom does not have. */
const fake = vi.hoisted(() => {
  const draws: { materials: Set<Three.Material>; freed: number }[] = [];
  const freed = new Set<Three.Material>();
  class FakeRenderer {
    setPixelRatio() {}
    setSize() {}
    dispose() {}
    render(scene: Three.Scene) {
      const materials = new Set<Three.Material>();
      scene.traverse((node) => {
        const { material } = node as Partial<Three.Mesh>;
        for (const entry of Array.isArray(material) ? material : [material])
          if (entry) materials.add(entry);
      });
      for (const material of materials)
        material.addEventListener('dispose', () => freed.add(material));
      draws.push({ materials, freed: freed.size });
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
});
