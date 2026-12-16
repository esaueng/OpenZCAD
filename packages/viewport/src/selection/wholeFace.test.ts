import { describe, expect, it } from 'vitest';
import type { EdgeTopology, FaceTopology } from '@openzcad/shared';
import { wholeFaceFrom } from './wholeFace';

function face(hash: number, triangleStart = hash * 10): FaceTopology {
  return {
    topologyId: `face:${hash}`,
    hash,
    triangleStart,
    triangleCount: 10
  };
}

function edge(
  hash: number,
  adjacentFaceHashes: number[],
  displayRole: 'feature' | 'seam'
): EdgeTopology {
  return {
    topologyId: `edge:${hash}`,
    hash,
    displayRole,
    adjacentFaceHashes,
    points: []
  };
}

/**
 * The run pipe of an imported tee: its wall in two halves (1, 2) joined
 * along two seams, an end cap (3) on a drawn rim, and a branch wall (4)
 * meeting it along the drawn saddle.
 */
function importedTee() {
  const faces = [face(1), face(2), face(3), face(4)];
  const edges = [
    edge(10, [1, 2], 'seam'),
    edge(11, [2, 1], 'seam'),
    edge(12, [1, 3], 'feature'),
    edge(13, [2, 3], 'feature'),
    edge(14, [1, 4], 'feature'),
    edge(15, [4, 4], 'seam')
  ];
  return { faces, edges };
}

describe('wholeFaceFrom', () => {
  it('takes both halves of a wall from either half', () => {
    const topology = importedTee();

    expect(wholeFaceFrom(topology, 'face:1').map((f) => f.hash)).toEqual([
      1, 2
    ]);
    expect(wholeFaceFrom(topology, 'face:2').map((f) => f.hash)).toEqual([
      1, 2
    ]);
  });

  it('stops at drawn edges and ignores a periodic seam inside one face', () => {
    const topology = importedTee();

    expect(wholeFaceFrom(topology, 'face:3').map((f) => f.hash)).toEqual([3]);
    expect(wholeFaceFrom(topology, 'face:4').map((f) => f.hash)).toEqual([4]);
  });

  it('joins a wall held in more than two pieces', () => {
    const faces = [face(1), face(2), face(3), face(4)];
    const edges = [
      edge(10, [1, 2], 'seam'),
      edge(11, [2, 3], 'seam'),
      edge(12, [3, 4], 'seam')
    ];

    expect(
      wholeFaceFrom({ faces, edges }, 'face:4').map((f) => f.hash)
    ).toEqual([1, 2, 3, 4]);
  });

  it('joins nothing through a hash two faces share', () => {
    const twin = { ...face(2, 90), topologyId: 'face:2b' };
    const faces = [face(1), face(2), twin];
    const edges = [edge(10, [1, 2], 'seam')];

    expect(
      wholeFaceFrom({ faces, edges }, 'face:1').map((f) => f.hash)
    ).toEqual([1]);
    expect(wholeFaceFrom({ faces, edges }, 'face:2b')).toEqual([twin]);
  });

  it('answers an unknown face with nothing', () => {
    expect(wholeFaceFrom(importedTee(), 'face:99')).toEqual([]);
  });

  it('reads one grouping per topology', () => {
    const topology = importedTee();

    expect(wholeFaceFrom(topology, 'face:1')).toBe(
      wholeFaceFrom(topology, 'face:2')
    );
    // New edges (a rebuild) are grouped again.
    const rebuilt = {
      faces: topology.faces,
      edges: topology.edges.map((e) =>
        e.hash === 10 || e.hash === 11
          ? { ...e, displayRole: 'feature' as const }
          : e
      )
    };
    expect(wholeFaceFrom(rebuilt, 'face:1').map((f) => f.hash)).toEqual([1]);
  });
  it('names the first of two hemispheres that share one id, as lookups by id do', () => {
    // A native sphere: both hemispheres hash alike, so both publish one id
    // and the equator names one hash on both sides.
    const north = face(7, 0);
    const south = face(7, 40);
    const edges = [edge(20, [7, 7], 'seam')];

    expect(wholeFaceFrom({ faces: [north, south], edges }, 'face:7')).toEqual([
      north
    ]);
  });

  it('groups a wall split into many pieces in any order', () => {
    const count = 2000;
    const faces = Array.from({ length: count }, (_, at) => face(at + 1, at));
    // Seams listed from the far end inward, the order that built the longest
    // parent chain.
    const edges = Array.from({ length: count - 1 }, (_, at) =>
      edge(10_000 + at, [count - at - 1, count - at], 'seam')
    );

    const wall = wholeFaceFrom({ faces, edges }, 'face:1');
    expect(wall).toHaveLength(count);
    expect(wholeFaceFrom({ faces, edges }, `face:${count}`)).toBe(wall);
  });
});
