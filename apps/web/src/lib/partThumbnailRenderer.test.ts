import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Three from 'three';
import {
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toBodyId, toUserId, type BodyRepresentation } from '@openzcad/shared';
import { preloadDocumentFonts } from './textFonts';

/** Stands in for WebGL, which happy-dom does not have. */
const fake = vi.hoisted(() => {
  const state = {
    created: 0,
    disposed: 0,
    contextsLost: 0,
    environments: 0,
    lost: false,
    draw: null as {
      objects: string[];
      direction: number[];
      positions: ArrayLike<number>[];
    } | null
  };
  class FakeRenderer {
    domElement = { toDataURL: () => 'data:image/webp;base64,card' };
    constructor() {
      state.created += 1;
      state.lost = false;
    }
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    render(scene: Three.Scene, camera: Three.Camera) {
      const objects: string[] = [];
      const positions: ArrayLike<number>[] = [];
      scene.traverse((object) => {
        objects.push(object.type);
        if (object.type === 'Mesh')
          positions.push(
            (object as Three.Mesh).geometry.getAttribute('position').array
          );
      });
      state.draw = {
        objects,
        direction: camera.getWorldDirection(camera.position.clone()).toArray(),
        positions
      };
    }
    getContext() {
      return { isContextLost: () => state.lost };
    }
    dispose() {
      state.disposed += 1;
    }
    forceContextLoss() {
      state.contextsLost += 1;
    }
  }
  class FakePmrem {
    fromScene() {
      state.environments += 1;
      return { texture: { dispose() {} } };
    }
    dispose() {}
  }
  return { state, FakeRenderer, FakePmrem };
});

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof Three>();
  return {
    ...actual,
    WebGLRenderer: fake.FakeRenderer,
    PMREMGenerator: fake.FakePmrem
  };
});

vi.mock('./textFonts', () => ({
  preloadDocumentFonts: vi.fn().mockResolvedValue(undefined)
}));

const {
  prepareThumbnailBodies,
  renderPartThumbnail,
  renderThumbnailFrame,
  thumbnailEdgeSegments
} = await import('./partThumbnail');
const { preparedBodies } =
  await import('../../../../packages/viewport/src/render/preparedBody');

function triangle(): BodyRepresentation {
  return {
    bodyId: toBodyId('body_card'),
    name: 'Card',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      indices: Uint32Array.from([0, 1, 2])
    },
    faceCount: 1,
    color: '#334455',
    consumed: false,
    exportableStep: true,
    volume: 0,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } }
  };
}

describe('renderThumbnailFrame', () => {
  beforeEach(() => {
    fake.state.lost = true; // force a fresh renderer per test
    renderThumbnailFrame([triangle()]);
    Object.assign(fake.state, {
      created: 0,
      disposed: 0,
      contextsLost: 0,
      environments: 0,
      draw: null
    });
  });

  it('sends four views of one unchanged part and no project internals', async () => {
    const { sendInspection } = await import('./watchInspection');
    const doc = createProjectDocument('Card', toUserId('local'));
    const body = triangle();
    doc.derived.bodyRepresentations[body.bodyId] = body;
    const postMessage = vi.fn(async (_json: string) => 'Queued');
    const draw = vi.spyOn(fake.FakeRenderer.prototype, 'render');
    try {
      await expect(
        sendInspection(doc, { postMessage }, () => true)
      ).resolves.toBe('Queued');
      const sent: unknown = JSON.parse(postMessage.mock.calls[0]![0]);
      expect(sent).toEqual({
        v: 1,
        name: 'Card',
        revision: doc.version,
        readings: [],
        images: Array(4).fill('card')
      });
      expect(
        new Set(
          draw.mock.calls.map(([, camera]) =>
            camera.position.toArray().join(',')
          )
        ).size
      ).toBe(4);
      await expect(
        sendInspection(doc, { postMessage }, () => false)
      ).rejects.toThrow('part changed');
      expect(postMessage).toHaveBeenCalledTimes(1);
    } finally {
      draw.mockRestore();
    }
  });

  it('draws every card with one kept renderer', () => {
    // A renderer per card cost a context and a full set of shader links on
    // every idle capture, blocking the main thread mid-gesture on software GL.
    expect(renderThumbnailFrame([triangle()])).toBe(
      'data:image/webp;base64,card'
    );
    expect(renderThumbnailFrame([triangle()])).toBe(
      'data:image/webp;base64,card'
    );

    expect(fake.state.created).toBe(0);
    expect(fake.state.disposed).toBe(0);
    expect(fake.state.contextsLost).toBe(0);
    // The studio environment is baked with the renderer, not per card.
    expect(fake.state.environments).toBe(0);
  });

  it('replaces the renderer once the browser takes its context away', () => {
    fake.state.lost = true;

    expect(renderThumbnailFrame([triangle()])).toBe(
      'data:image/webp;base64,card'
    );

    expect(fake.state.created).toBe(1);
    expect(fake.state.disposed).toBe(1);
    expect(fake.state.environments).toBe(1);
  });

  it('does not create a context for a document with nothing to draw', () => {
    fake.state.lost = true;

    expect(renderThumbnailFrame([])).toBeNull();

    expect(fake.state.created).toBe(0);
  });

  it('frames open curves and points head-on when there are no live body meshes', () => {
    const { document } = addSketchFeature(
      createProjectDocument('Sketch', toUserId('owner')),
      {
        name: 'Sketch',
        planeRef: { type: 'canonical', plane: 'YZ', offset: 25 },
        objects: [
          { objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 10 },
          { objectKind: 'point', x: 10, y: 15 }
        ]
      }
    );
    expect(
      renderThumbnailFrame([{ ...triangle(), consumed: true }], document)
    ).toContain('data:image/webp');
    expect(fake.state.draw?.objects).toEqual([
      'Scene',
      'Group',
      'Line2',
      'Points'
    ]);
    expect(fake.state.draw?.direction[0]).toBeCloseTo(-1);

    renderThumbnailFrame([triangle()], document);
    expect(fake.state.draw?.objects).not.toContain('Line2');
    expect(fake.state.draw?.objects).not.toContain('Points');
  });

  it('preloads sketch fonts when the body has no mesh triangles', async () => {
    const { document } = addSketchFeature(
      createProjectDocument('Sketch', toUserId('owner')),
      {
        name: 'Sketch',
        objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 20, y2: 10 }]
      }
    );
    const body = triangle();
    body.mesh.indices = new Uint32Array();

    expect(await renderPartThumbnail([body], document)).toContain(
      'data:image/webp'
    );
    expect(preloadDocumentFonts).toHaveBeenCalledWith(document);
  });

  it('draws a dense body from its own worker preparation, never the viewport’s', async () => {
    const posted: { bodies: { mesh: { vertices: Float32Array } }[] }[] = [];
    const terminated = vi.fn();
    // The card's preparation is recognisable by its positions.
    const marker = Float32Array.of(7, 7, 7, 8, 8, 8, 9, 9, 9);
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: MessageEvent) => void;
        terminate = terminated;
        postMessage(message: {
          id: number;
          chunk: number;
          bodies: { mesh: { vertices: Float32Array } }[];
        }) {
          posted.push(message);
          queueMicrotask(() =>
            this.onmessage?.({
              data: {
                id: message.id,
                chunk: message.chunk,
                prepared: message.bodies.map(() => ({
                  geometry: {
                    positions: marker,
                    normals: new Float32Array(9),
                    depth: new Float32Array(3),
                    indices: Uint32Array.of(0, 1, 2)
                  },
                  tangentIds: new Set(),
                  silhouettes: null
                }))
              }
            } as MessageEvent)
          );
        }
      }
    );
    try {
      const dense = triangle();
      dense.mesh.indices = new Uint32Array(60_003);
      // The viewport's own preparation of the same projection, not installed yet.
      const viewport = {
        geometry: {
          positions: new Float32Array(9),
          normals: new Float32Array(9),
          depth: new Float32Array(3),
          indices: Uint32Array.of(0, 1, 2)
        },
        tangentIds: new Set<string>(),
        silhouettes: null
      };
      preparedBodies.set(dense, viewport);
      await prepareThumbnailBodies([dense, triangle()]);
      expect(posted).toHaveLength(1);
      expect(posted[0]!.bodies).toHaveLength(1);
      // A copy crossed to the worker; the projection keeps its own arrays.
      expect(posted[0]!.bodies[0]!.mesh.vertices).not.toBe(dense.mesh.vertices);
      expect(posted[0]!.bodies[0]!.mesh.vertices).toEqual(dense.mesh.vertices);
      expect(terminated).toHaveBeenCalledOnce();

      renderThumbnailFrame([dense]);
      expect(fake.state.draw?.positions).toEqual([marker]);
      expect(preparedBodies.get(dense)?.geometry).toBe(viewport.geometry);
      // Used once: a later card prepares again or builds in the frame.
      renderThumbnailFrame([dense]);
      expect(fake.state.draw?.positions[0]).not.toEqual(marker);
      expect(preparedBodies.get(dense)?.geometry).toBe(viewport.geometry);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('builds in the frame when no preparation worker can start', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('unsupported');
        }
      }
    );
    try {
      const dense = triangle();
      dense.mesh.indices = new Uint32Array(60_003);
      await expect(prepareThumbnailBodies([dense])).resolves.toBeUndefined();
      expect(renderThumbnailFrame([dense])).toBe('data:image/webp;base64,card');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('draws all of a body’s edges as one segment batch', () => {
    const body: BodyRepresentation = {
      ...triangle(),
      topology: {
        faces: [
          { topologyId: 'face', hash: 1, triangleStart: 0, triangleCount: 1 }
        ],
        edges: [
          { topologyId: 'a', hash: 2, points: [0, 0, 0, 10, 0, 0, 10, 10, 0] },
          { topologyId: 'b', hash: 3, points: [0, 10, 0, 0, 0, 0] },
          {
            topologyId: 'seam',
            hash: 4,
            displayRole: 'seam',
            points: [1, 1, 1, 2, 2, 2]
          }
        ]
      }
    };
    expect([...thumbnailEdgeSegments(body)]).toEqual([
      0, 0, 0, 10, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 0
    ]);
    renderThumbnailFrame([body]);
    const objects = fake.state.draw!.objects;
    expect(objects.filter((type) => type === 'LineSegments2')).toHaveLength(1);
    expect(objects).not.toContain('Line2');
  });
});
