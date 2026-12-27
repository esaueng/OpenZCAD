import { describe, expect, it } from 'vitest';
import type { BodyRepresentation } from '@openzcad/shared';
import {
  edgeFacesInKernelOrder,
  edgeLabel,
  edgeLength,
  edgeLengthMeasurement,
  faceLabel,
  faceNameRank,
  labelSegmentsText,
  ownedTopologyName,
  splitOwnedTopologyName,
  labelWithDiameter,
  resizedFaceNameDiameter,
  sizingFaceName,
  textLabelSegments,
  topologySelectionLabel,
  type LabelSegment
} from './topologyLabels';

function makeBody(): BodyRepresentation {
  return {
    bodyId: 'body-1' as BodyRepresentation['bodyId'],
    name: 'Box',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([]),
      indices: Uint32Array.from([])
    },
    faceCount: 6,
    color: '#fff',
    exportableStep: true,
    consumed: false,
    volume: 1000,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    topology: {
      faces: [
        {
          topologyId: 'face:1',
          hash: 1,
          triangleStart: 0,
          triangleCount: 2,
          geometry: {
            surfaceType: 'plane',
            area: 100,
            center: { x: 5, y: 5, z: 10 },
            normal: { x: 0, y: 0, z: 1 }
          }
        },
        {
          topologyId: 'face:2',
          hash: 2,
          triangleStart: 2,
          triangleCount: 2,
          geometry: {
            surfaceType: 'plane',
            area: 100,
            center: { x: 5, y: 5, z: 0 },
            normal: { x: 0, y: 0, z: -1 }
          }
        },
        {
          topologyId: 'face:3',
          hash: 3,
          triangleStart: 4,
          triangleCount: 2,
          geometry: {
            surfaceType: 'cylinder',
            area: 50,
            center: { x: 5, y: 5, z: 5 },
            radius: 4,
            diameter: 8,
            featureType: 'through-hole'
          }
        },
        {
          topologyId: 'face:4',
          hash: 4,
          triangleStart: 6,
          triangleCount: 2
        }
      ],
      edges: [
        {
          topologyId: 'edge:1',
          hash: 11,
          points: [0, 0, 0, 3, 0, 0, 3, 4, 0]
        },
        { topologyId: 'edge:2', hash: 12, points: [0, 0, 0] }
      ]
    }
  };
}

describe('faceLabel', () => {
  const body = makeBody();

  it('names axis-aligned planar faces by direction', () => {
    expect(faceLabel(body, 1)).toBe('Top face');
    expect(faceLabel(body, 2)).toBe('Bottom face');
  });

  it('names through holes with their diameter', () => {
    expect(faceLabel(body, 3)).toBe('Through hole Ø8');
  });

  it('names recognized blends by their rolling-ball radius', () => {
    const blend = makeBody();
    blend.topology!.faces[3]!.geometry = {
      surfaceType: 'torus',
      area: 12,
      center: { x: 5, y: 5, z: 5 },
      featureType: 'blend',
      blendRadius: 1.25
    };
    expect(faceLabel(blend, 4)).toBe('Blend face R1.25');
  });

  it('falls back to a stable ordinal and never leaks the fingerprint', () => {
    expect(faceLabel(body, 4)).toBe('Face 4');
    expect(faceLabel(undefined, 99)).toBe('Face');
    expect(faceLabel(body, 4)).not.toContain('4'.repeat(6));
  });

  it('resolves faces by topologyId when the hash is absent', () => {
    expect(faceLabel(body, undefined, 'face:1')).toBe('Top face');
  });
});

describe('edgeLabel / edgeLength', () => {
  const body = makeBody();

  it('names edges by ordinal', () => {
    expect(edgeLabel(body, 11)).toBe('Edge 1');
    expect(edgeLabel(body, undefined, 'edge:2')).toBe('Edge 2');
    expect(edgeLabel(undefined, 11)).toBe('Edge');
  });

  const circularBody = (adjacentFaceHashes?: number[]) => {
    const circular = makeBody();
    circular.topology!.edges[0]!.curve = {
      type: 'CIRCLE',
      circle: {
        center: { x: 0, y: 0, z: 0 },
        axis: { x: 0, y: 0, z: 1 },
        radius: 4
      }
    };
    if (adjacentFaceHashes) {
      circular.topology!.edges[0]!.adjacentFaceHashes = adjacentFaceHashes;
    }
    return circular;
  };

  it('names a circular edge by diameter, as a drawing would', () => {
    expect(edgeLabel(circularBody(), 11)).toBe('Circular edge Ø8');
  });

  it('names a rim after the feature it belongs to', () => {
    // face:3 is the through hole, face:1 the top plane it breaks through.
    expect(edgeLabel(circularBody([1, 3]), 11)).toBe('Hole edge Ø8');
  });

  it('keeps a blend rim in the radius that was filleted', () => {
    const blend = circularBody([1, 4]);
    blend.topology!.faces[3]!.geometry = {
      surfaceType: 'torus',
      area: 12,
      center: { x: 0, y: 0, z: 0 },
      featureType: 'blend',
      blendRadius: 4
    };
    expect(edgeLabel(blend, 11)).toBe('Blend edge R4');
  });

  it('names a straight edge after the two faces that meet along it', () => {
    // An ordinal identifies an edge only by elimination; the faces say what it
    // is. Only axis-aligned planes are used — "Cylindrical face Ø8" does not
    // belong in the middle of an edge's name.
    const box = makeBody();
    box.topology!.edges[0]!.adjacentFaceHashes = [1, 2];
    expect(edgeLabel(box, 11)).toBe('Top · Bottom edge');
  });

  it('falls back to the ordinal when a neighbour has no directional name', () => {
    const mixed = makeBody();
    mixed.topology!.edges[0]!.adjacentFaceHashes = [1, 3];
    expect(edgeLabel(mixed, 11)).toBe('Edge 1');
  });

  it('gives up on adjacency it cannot resolve', () => {
    const unresolved = makeBody();
    unresolved.topology!.edges[0]!.adjacentFaceHashes = [1, 999];
    expect(edgeLabel(unresolved, 11)).toBe('Edge 1');
  });

  it('measures the sampled polyline length', () => {
    expect(edgeLength(body, 11)).toBeCloseTo(7);
    expect(edgeLength(body, 12)).toBe(0);
    expect(edgeLength(undefined, 11)).toBeNull();
    expect(edgeLengthMeasurement(body, 11)).toEqual({
      value: 7,
      quality: 'sampled'
    });
  });

  it('prefers the kernel edge length and reports its provenance', () => {
    const exactBody = makeBody();
    exactBody.topology!.edges[0]!.length = 6.999_999_999;
    expect(edgeLengthMeasurement(exactBody, 11)).toEqual({
      value: 6.999_999_999,
      quality: 'exact-kernel'
    });
  });
});

describe('edgeFacesInKernelOrder (#2273)', () => {
  // Faces 1–4 joined into one piece by edges 11 (1|2), 13 (2|3), 14 (3|4).
  const joined = (edge11: number[]) => {
    const body = makeBody();
    body.topology!.edges = [
      {
        topologyId: 'edge:1',
        hash: 11,
        points: [],
        adjacentFaceHashes: edge11
      },
      {
        topologyId: 'edge:3',
        hash: 13,
        points: [],
        adjacentFaceHashes: [2, 3]
      },
      { topologyId: 'edge:4', hash: 14, points: [], adjacentFaceHashes: [3, 4] }
    ];
    return body;
  };
  const named = (body: BodyRepresentation | undefined, hash: number) =>
    edgeFacesInKernelOrder(
      body,
      body?.topology?.edges.find((edge) => edge.hash === hash) ?? {}
    );

  it('names the two faces in the order the body publishes them, not by hash', () => {
    // adjacentFaceHashes is sorted by hash; the kernel lists face 3 first
    // only if the body does. Swap the published order of faces 1 and 2.
    const body = joined([1, 2]);
    expect(named(body, 11)).toEqual(['Top face', 'Bottom face']);
    const faces = body.topology!.faces;
    [faces[0], faces[1]] = [faces[1]!, faces[0]!];
    expect(named(body, 11)).toEqual(['Bottom face', 'Top face']);
    expect(named(body, 14)).toEqual(['Through hole Ø8', 'Face 4']);
  });

  it('says nothing it cannot tell', () => {
    // A seam borders one face twice; a face that does not resolve; no edge.
    expect(named(joined([1, 1]), 11)).toBeNull();
    expect(named(joined([1, 999]), 11)).toBeNull();
    expect(named(joined([1, 2]), 404)).toBeNull();
    expect(named(undefined, 11)).toBeNull();
    expect(
      edgeFacesInKernelOrder(undefined, { adjacentFaceHashes: [1, 2] })
    ).toBeNull();
  });

  it('says nothing on a body in two pieces, which the blend fuses first', () => {
    const body = joined([1, 2]);
    // Faces 1|2 and 3|4 no longer meet: two solids.
    body.topology!.edges.splice(1, 1);
    expect(named(body, 11)).toBeNull();
    expect(named(body, 14)).toBeNull();
  });

  it('says nothing when the two faces read the same name (review of #3145)', () => {
    // A box turned 45° about Y: neither face is axis-aligned, so both read
    // "Planar face" and two fields of that name would tell nobody which.
    const body = joined([1, 2]);
    const [top, bottom] = body.topology!.faces;
    top!.geometry = { ...top!.geometry!, normal: { x: 0.6, y: 0, z: 0.8 } };
    bottom!.geometry = {
      ...bottom!.geometry!,
      normal: { x: 0.8, y: 0, z: -0.6 }
    };
    expect(faceLabel(body, 1)).toBe('Planar face');
    expect(faceLabel(body, 2)).toBe('Planar face');
    expect(named(body, 11)).toBeNull();
  });

  it('says nothing of a face whose hash another face shares', () => {
    const body = joined([1, 2]);
    // Faces 3 and 4 share a hash: an edge naming it names neither.
    body.topology!.faces[3]!.hash = 3;
    body.topology!.edges[2]!.adjacentFaceHashes = [3, 1];
    expect(named(body, 14)).toBeNull();
    expect(named(body, 13)).toBeNull();
    expect(named(body, 11)).toEqual(['Top face', 'Bottom face']);
  });
});

describe('topologySelectionLabel', () => {
  const body = makeBody();

  it('shares the body-qualified vocabulary used by measurement targets', () => {
    expect(
      topologySelectionLabel(body, {
        kind: 'face',
        hash: 3,
        topologyId: 'face:3'
      })
    ).toBe('Box · Through hole Ø8');
    expect(topologySelectionLabel(body, { kind: 'body' })).toBe('Box');
  });

  // G9 of the 11 October 2026 review: the Hole card listed "Box 1 · top"
  // while the viewport tag on the same face said "Box 1 · Top face".
  it('spells every owned face and edge one way', () => {
    expect(ownedTopologyName('Box 1', 'Top face')).toBe('Box 1 · Top face');
    expect(ownedTopologyName('Box 1', 'Front · Top edge')).toBe(
      'Box 1 · Front · Top edge'
    );
    expect(
      topologySelectionLabel(body, {
        kind: 'face',
        hash: 1,
        topologyId: 'face:1'
      })
    ).toBe(ownedTopologyName('Box', faceLabel(body, 1, 'face:1')));
    expect(topologySelectionLabel(body, { kind: 'edge', hash: 11 })).toBe(
      ownedTopologyName('Box', edgeLabel(body, 11))
    );
  });

  it('sorts the six box directions first', () => {
    expect(faceNameRank('Top face')).toBe(0);
    expect(faceNameRank('Right face')).toBe(5);
    expect(faceNameRank('Through hole Ø8')).toBe(6);
  });
});

// PR #2048 review: a Union's cylinder dragged out to a size the kernel
// refused read "Cylindrical face Ø24 · Ø 42 mm" — the card rebuilt its name
// from the last frame that built while the line beside it followed the hand.
describe('resizedFaceNameDiameter', () => {
  it("takes the preview's diameter while it answers for the hand", () => {
    expect(resizedFaceNameDiameter(24, 12, 12)).toBe(24);
  });

  it('drops the number while the hand holds a refused or pending size', () => {
    // Refused at R21 (Ø42); the frame on screen is still R12.
    expect(resizedFaceNameDiameter(24, 12, 21)).toBeUndefined();
    // No frame built yet for this drag.
    expect(resizedFaceNameDiameter(24, undefined, 21)).toBeUndefined();
    const named: readonly LabelSegment[] = [
      { kind: 'text', text: 'Union 1 · Cylindrical face ' },
      { kind: 'diameter', diameter: 12 }
    ];
    expect(
      labelSegmentsText(
        labelWithDiameter(named, resizedFaceNameDiameter(24, 12, 21))
      )
    ).toBe('Union 1 · Cylindrical face');
  });

  it('measures as before when no hand holds the handle', () => {
    expect(resizedFaceNameDiameter(24, 12, null)).toBe(24);
    expect(resizedFaceNameDiameter(undefined, 12, null)).toBeUndefined();
  });
});

// Beta recording, 2026-11: dragging a union's cylinder Ø12→Ø23 read
// "Union 1 · Cylindrical face Ø12 · Ø 23 mm" — the name, taken from the
// committed face, kept the size the drag was replacing. Beta recording,
// 2026-12: following the drag instead rewrote the name on every frame
// ("… Ø85", "… Ø95", "… Ø100") and dropped its number for a frame whenever
// the hand outran the preview ("Cylindrical face", then "… Ø105").
describe('labelWithDiameter', () => {
  const named: readonly LabelSegment[] = [
    { kind: 'text', text: 'Union 1 · ' },
    { kind: 'text', text: 'Cylindrical face ' },
    { kind: 'diameter', diameter: 12 }
  ];

  it('names the measured diameter, not the committed one', () => {
    const shown = labelWithDiameter(named, 23);
    expect(labelSegmentsText(shown)).toBe('Union 1 · Cylindrical face Ø23');
    // Still a live node, so the drag keeps rewriting it in place.
    expect(shown.at(-1)).toEqual({ kind: 'diameter', diameter: 23 });
  });

  it('drops the number rather than show a stale one', () => {
    expect(labelSegmentsText(labelWithDiameter(named, undefined))).toBe(
      'Union 1 · Cylindrical face'
    );
    expect(labelSegmentsText(labelWithDiameter(named, Number.NaN))).toBe(
      'Union 1 · Cylindrical face'
    );
  });

  it('leaves a name without a diameter alone', () => {
    const plain = textLabelSegments('Box 1 · Top face ');
    expect(labelWithDiameter(plain, 23)).toBe(plain);
    expect(labelWithDiameter(plain, undefined)).toBe(plain);
  });
});

describe('sizingFaceName', () => {
  const named = (diameter: number): readonly LabelSegment[] => [
    { kind: 'text', text: 'Union 1 · ' },
    { kind: 'text', text: 'Cylindrical face ' },
    { kind: 'diameter', diameter }
  ];

  it('names the face without a size while the hand resizes it', () => {
    expect(labelSegmentsText(sizingFaceName(named(85)))).toBe(
      'Union 1 · Cylindrical face'
    );
  });

  it('reads the same at every size the drag passes through', () => {
    const shown = new Set(
      [85, 95, 100, 105, 120, 55, 70].map((diameter) =>
        labelSegmentsText(sizingFaceName(named(diameter)))
      )
    );
    expect([...shown]).toEqual(['Union 1 · Cylindrical face']);
  });

  it('leaves a name without a diameter alone', () => {
    const plain = textLabelSegments('Box 1 · Top face ');
    expect(sizingFaceName(plain)).toBe(plain);
  });
});

describe('splitOwnedTopologyName', () => {
  it('gives back the two parts a name was made of', () => {
    const name = ownedTopologyName('Mounting Bracket', 'Top face');
    expect(splitOwnedTopologyName(name)).toEqual({
      owner: 'Mounting Bracket',
      entity: 'Top face'
    });
  });

  it('leaves a name with no owner whole', () => {
    expect(splitOwnedTopologyName('XY plane')).toEqual({
      owner: null,
      entity: 'XY plane'
    });
  });
});
