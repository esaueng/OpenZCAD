/**
 * Imported round parts drawn and picked as one piece.
 *
 * Many STEP exporters write each cylinder as two half faces on one surface.
 * The edge between the halves is only where the exporter cut the surface, but
 * it used to be published as a feature: an imported pipe tee showed a line
 * down the side of each pipe and along each bore, and the hover run walked
 * off the branch saddle onto it. Separately, the saddle itself arrives cut
 * into pieces wherever it crosses a seam, so a click took part of one line.
 */

import { describe, expect, it } from 'vitest';
import { createProjectDocument, importStepBody } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId, type EdgeTopology } from '@openzcad/shared';
import {
  brepEdgeDisplayRole,
  brepSmoothEdges
} from '../packages/kernel-adapter/src/exact-brep';
import { transformMatrix } from '../packages/kernel-adapter/src/exact-math';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import {
  edgeRunFrom,
  wholeEdgeFrom
} from '../packages/viewport/src/pick/edgeChain';

type Vec = { x: number; y: number; z: number };

function placed(
  kernel: RemusKernel,
  solid: number,
  translation: Vec,
  rotation: Vec = { x: 0, y: 0, z: 0 }
): number {
  kernel.transformSolid(solid, transformMatrix(translation, rotation));
  return solid;
}

/** A pipe along X, `radius` round and 80 long, centred on the origin. */
function pipe(kernel: RemusKernel, radius: number): number {
  return placed(
    kernel,
    kernel.makeCylinder(radius, 80),
    { x: -40, y: 0, z: 0 },
    { x: 0, y: 90, z: 0 }
  );
}

/**
 * A solid round bar held as two half-cylinder faces, as a STEP exporter
 * writes one: the halves meet along two lines, at the top and bottom.
 */
function splitBar(kernel: RemusKernel): number {
  const half = (keepPositiveY: boolean) =>
    kernel.cut(
      pipe(kernel, 10),
      placed(kernel, kernel.makeBox(84, 22, 22), {
        x: -42,
        y: keepPositiveY ? -22 : 0,
        z: -11
      })
    );
  return kernel.fuseAll(Uint32Array.of(half(true), half(false)));
}

/** The kernel's own tee: a 10 mm main pipe, an 8 mm branch, both bored. */
function tee(kernel: RemusKernel): number {
  const branch = kernel.makeCylinder(8, 40);
  let solid = kernel.fuseAll(Uint32Array.of(pipe(kernel, 10), branch));
  solid = kernel.cut(
    solid,
    placed(
      kernel,
      kernel.makeCylinder(8, 82),
      { x: -41, y: 0, z: 0 },
      { x: 0, y: 90, z: 0 }
    )
  );
  return kernel.cut(solid, kernel.makeCylinder(6, 41));
}

/** Edges as `exact.ts` publishes them, with the fields the pick walk reads. */
function publishedEdges(kernel: RemusKernel, solid: number): EdgeTopology[] {
  const owners = JSON.parse(kernel.edgeToFaceMap(solid)) as Record<
    string,
    number[]
  >;
  const smooth = brepSmoothEdges(kernel, solid);
  const vertexIds = new Map(
    Array.from(kernel.getSolidVertices(solid), (vertex, index) => [
      vertex,
      index
    ])
  );
  const handles = Array.from(kernel.getSolidEdges(solid));
  const mesh = kernel.meshEdgesAll(solid, 0.02, 0.06);
  try {
    const values = Array.from(mesh.positions);
    const offsets = [...Array.from(mesh.offsets), values.length];
    return handles.map((handle, index) => {
      const ends = Array.from(kernel.getEdgeVertexHandles(handle));
      return {
        topologyId: `edge:${handle}`,
        hash: handle,
        displayRole: brepEdgeDisplayRole(
          kernel,
          handle,
          owners,
          smooth?.has(handle)
        ),
        vertexIds: [vertexIds.get(ends[0]!)!, vertexIds.get(ends[1]!)!],
        points: values.slice(offsets[index], offsets[index + 1])
      };
    });
  } finally {
    mesh.free();
  }
}

describe('a round surface held as two faces', () => {
  it('publishes the joins between half cylinders of an imported bar as seams', async () => {
    const kernel = new RemusKernel();
    const adapter = await createExactKernelAdapter();
    try {
      const io = await loadRemusTranslators();
      const imported = importStepBody(
        createProjectDocument('Split bar', toUserId('user_test')),
        {
          name: 'Split bar',
          artifactId: 'artifact_split_bar',
          sourceName: 'split-bar.step',
          stepText: new TextDecoder().decode(
            io.exportStep(kernel.serializeSolid(splitBar(kernel)))
          )
        }
      );
      const result = await adapter.syncDocument(imported.document);
      expect(result.warnings).toEqual([]);
      const edges =
        result.bodyRepresentations[imported.bodyId]!.topology!.edges;
      const longitudinal = edges.filter(
        (edge) => edge.curve?.type === 'LINE' && (edge.length ?? 0) > 79
      );
      // The two lines where the half cylinders meet: hidden, not drawn.
      expect(longitudinal).toHaveLength(2);
      expect(longitudinal.map((edge) => edge.displayRole)).toEqual([
        'seam',
        'seam'
      ]);
      // Every rim is still a real edge of the part.
      const rims = edges.filter((edge) => edge.curve?.type === 'CIRCLE');
      expect(rims.length).toBeGreaterThan(0);
      expect(new Set(rims.map((edge) => edge.displayRole))).toEqual(
        new Set(['feature'])
      );
    } finally {
      adapter.dispose();
      kernel.free();
    }
  });

  it('keeps the edge between two different cylinders a feature', () => {
    const kernel = new RemusKernel();
    try {
      const edges = publishedEdges(kernel, tee(kernel));
      const saddle = edges.filter(
        (edge) =>
          edge.displayRole === 'feature' &&
          kernel.getEdgeCurveType(edge.hash) === 'BSPLINE_CURVE'
      );
      // The outer saddle and the bore saddle, each cut into pieces.
      expect(saddle.length).toBeGreaterThanOrEqual(4);
    } finally {
      kernel.free();
    }
  });
});

describe('which two faces are one round surface', () => {
  /** A kernel whose faces 10 and 11 carry the given analytic records. */
  function fake(type: string, first: object, second: object): RemusKernel {
    return {
      getSurfaceType: () => type,
      getAnalyticSurfaceParams: (face: number) =>
        JSON.stringify(face === 10 ? first : second)
    } as unknown as RemusKernel;
  }
  const role = (kernel: RemusKernel, smooth?: boolean) =>
    brepEdgeDisplayRole(kernel, 7, { '7': [10, 11] }, smooth);

  it('compares a cylinder by its axis line, not the point its record names', () => {
    const a = { origin: [0, 0, 0], axis: [1, 0, 0], radius: 10 };
    expect(role(fake('cylinder', a, { ...a, origin: [25, 0, 0] }))).toBe(
      'seam'
    );
    expect(role(fake('cylinder', a, { ...a, axis: [-1, 0, 0] }))).toBe('seam');
    // Parallel but a millimetre off: a different cylinder.
    expect(role(fake('cylinder', a, { ...a, origin: [0, 1, 0] }))).toBe(
      'feature'
    );
    expect(role(fake('cylinder', a, { ...a, radius: 10.5 }))).toBe('feature');
  });

  it('keeps the two nappes of a double cone apart', () => {
    const a = { apex: [0, 0, 5], axis: [0, 0, -1], halfAngle: 0.4 };
    expect(role(fake('cone', a, { ...a }))).toBe('seam');
    expect(role(fake('cone', a, { ...a, axis: [0, 0, 1] }))).toBe('feature');
    expect(role(fake('cone', a, { ...a, halfAngle: 0.5 }))).toBe('feature');
  });

  it('needs the G1 verdict for a torus, whose record names no axis', () => {
    const a = { center: [0, 0, 0], majorRadius: 20, minorRadius: 5 };
    expect(role(fake('torus', a, { ...a }), true)).toBe('seam');
    expect(role(fake('torus', a, { ...a }), false)).toBe('feature');
    expect(role(fake('torus', a, { ...a }))).toBe('feature');
    expect(role(fake('torus', a, { ...a, minorRadius: 4 }), true)).toBe(
      'feature'
    );
  });

  it('leaves two coplanar planes alone', () => {
    const a = { normal: [0, 0, 1], d: 3 };
    expect(role(fake('plane', a, { ...a }), true)).toBe('feature');
  });
});

describe('a click on a curve cut at a seam', () => {
  it('takes, and stops at, the whole saddle where the branch meets the main pipe', () => {
    const kernel = new RemusKernel();
    try {
      const solid = tee(kernel);
      const edges = publishedEdges(kernel, solid);
      const owners = JSON.parse(kernel.edgeToFaceMap(solid)) as Record<
        string,
        number[]
      >;
      // The outer saddle: every edge between the main pipe's outer wall and
      // the branch's outer wall, which the kernel cuts into several pieces.
      const radiusOf = (face: number) =>
        (
          JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
            radius?: number;
          }
        ).radius;
      const outerSaddle = edges
        .filter((edge) => {
          const faces = [...new Set(owners[String(edge.hash)] ?? [])];
          return (
            faces.length === 2 &&
            faces.map(radiusOf).sort().join() === [10, 8].sort().join()
          );
        })
        .map((edge) => edge.topologyId);
      expect(outerSaddle.length).toBeGreaterThan(1);

      for (const seed of outerSaddle) {
        expect([...wholeEdgeFrom(edges, seed)].sort()).toEqual(
          [...outerSaddle].sort()
        );
      }
      // A rim is still one edge on its own.
      const rim = edges.find(
        (edge) =>
          edge.displayRole === 'feature' &&
          kernel.getEdgeCurveType(edge.hash) === 'CIRCLE'
      )!;
      expect(wholeEdgeFrom(edges, rim.topologyId)).toEqual([rim.topologyId]);
      // The double-click run is unchanged by this: it is at least the saddle.
      expect(edgeRunFrom(edges, outerSaddle[0]!).length).toBeGreaterThanOrEqual(
        outerSaddle.length
      );
    } finally {
      kernel.free();
    }
  });
});
