import type {
  EdgeTopologyReferenceV5,
  EdgeWitnessV1,
  FaceTopologyReferenceV5,
  FaceWitnessV1,
  FeatureId
} from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import {
  deriveRemusMoveFacesDirectEditLineage,
  deriveRemusPredictedCarrierDirectEditLineage,
  type RemusLineageState,
  type RemusTopologyCandidate
} from './remus-lineage';
import { topologyHashOfWitness } from './topology-lineage';

const PRIMITIVE = 'feature_box' as FeatureId;
const UNIT = 1_000_000_000;

function plane(
  normal: [number, number, number],
  offset: number,
  perimeter: number,
  centroid: [number, number, number]
): FaceWitnessV1 {
  return {
    surfaceType: 'plane',
    perimeter,
    centroid,
    analytic: { kind: 'plane', normal, offset },
    closure: { u: 'open', v: 'open' }
  };
}

function cylinder(radius: number, perimeter: number): FaceWitnessV1 {
  return {
    surfaceType: 'cylinder',
    perimeter,
    centroid: [0, 0, 5],
    analytic: {
      kind: 'cylinder',
      axis: [0, 0, UNIT],
      axisFoot: [0, 0, 0],
      radius
    },
    closure: { u: 'closed', v: 'open' }
  };
}

const EDGE: EdgeWitnessV1 = {
  curveType: 'LINE',
  length: 10,
  closed: false,
  endpoints: [
    [0, 0, 0],
    [10, 0, 0]
  ],
  midpoint: [5, 0, 0]
};

function reference(
  lineageName: string,
  witness: FaceWitnessV1
): FaceTopologyReferenceV5 {
  return {
    kind: 'face',
    producingFeatureId: PRIMITIVE,
    lineageName,
    currentHash: topologyHashOfWitness('face', witness),
    witnessVersion: 1,
    witness
  };
}

function face(handle: number, witness: FaceWitnessV1): RemusTopologyCandidate {
  return { handle, kind: 'face', witness };
}

/** Source faces, each named after its key unless `unnamed` lists it. */
function sourceOf(
  faces: Record<string, [number, FaceWitnessV1]>,
  unnamed: readonly string[] = []
): { state: RemusLineageState; candidates: RemusTopologyCandidate[] } {
  const state: RemusLineageState = {
    faceReferences: new Map(),
    edgeReferences: new Map(),
    diagnostics: []
  };
  const candidates: RemusTopologyCandidate[] = [];
  for (const [name, [handle, witness]] of Object.entries(faces)) {
    candidates.push(face(handle, witness));
    if (!unnamed.includes(name))
      state.faceReferences.set(handle, reference(name, witness));
  }
  return { state, candidates };
}

function namesOf(state: RemusLineageState | undefined): Map<number, string> {
  return new Map(
    [...(state?.faceReferences ?? [])].map(([handle, ref]) => [
      handle,
      ref.lineageName
    ])
  );
}

const TOP = plane([0, 0, UNIT], 10_000_000, 120_000_000, [0, 0, 10_000_000]);
const SIDE = plane([UNIT, 0, 0], 15_000_000, 80_000_000, [15_000_000, 0, 0]);
const WALL = cylinder(6_000_000, 90_000_000);

describe('direct-edit lineage by exact predicted carrier', () => {
  it('carries untouched faces by carrier and the edited face to its predicted carrier', () => {
    const { state, candidates } = sourceOf({
      top: [1, TOP],
      side: [2, SIDE],
      wall: [3, WALL]
    });
    // Every result witness differs from its source: the resize re-trims the
    // planes, and the wall moves to its new radius.
    const top: FaceWitnessV1 = {
      ...TOP,
      perimeter: 118_000_000,
      centroid: [1, 0, 10]
    };
    const side = { ...SIDE, perimeter: 81_000_000 };
    const wall = cylinder(8_000_000, 110_000_000);
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [face(11, top), face(12, side), face(13, wall)],
      predicted: new Map([[3, wall.analytic]])
    });
    expect(namesOf(lineage)).toEqual(
      new Map([
        [11, 'top'],
        [12, 'side'],
        [13, 'wall']
      ])
    );
    // The carried reference records the measured result witness.
    const carried = lineage!.faceReferences.get(13)!;
    expect(carried.witness).toEqual(wall);
    expect(carried.currentHash).toBe(topologyHashOfWitness('face', wall));
    expect(carried.producingFeatureId).toBe(PRIMITIVE);
  });

  it('publishes no name for two coplanar faces sharing a carrier', () => {
    // Two named faces on one plane: a carrier cannot tell them apart, so
    // neither is carried, whether the result keeps both or merges them.
    const left = plane([0, 0, UNIT], 10_000_000, 40_000_000, [-5, 0, 10]);
    const right = plane([0, 0, UNIT], 10_000_000, 40_000_000, [5, 0, 10]);
    const { state, candidates } = sourceOf({
      left: [1, left],
      right: [2, right],
      side: [3, SIDE]
    });
    for (const results of [
      [
        face(11, { ...left, perimeter: 41_000_000 }),
        face(12, { ...right, perimeter: 41_000_000 })
      ],
      [face(11, { ...left, perimeter: 82_000_000, centroid: [0, 0, 10] })]
    ]) {
      const lineage = deriveRemusPredictedCarrierDirectEditLineage({
        source: state,
        sourceCandidates: candidates,
        resultCandidates: [
          ...results,
          face(13, { ...SIDE, perimeter: 79_000_000 })
        ],
        predicted: new Map()
      });
      expect(namesOf(lineage)).toEqual(new Map([[13, 'side']]));
    }
  });

  it('fails closed when an unnamed source face shares the carrier', () => {
    const twin = plane([0, 0, UNIT], 10_000_000, 30_000_000, [9, 9, 10]);
    const { state, candidates } = sourceOf({ top: [1, TOP], twin: [2, twin] }, [
      'twin'
    ]);
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [face(11, { ...TOP, perimeter: 1 })],
      predicted: new Map()
    });
    expect(namesOf(lineage)).toEqual(new Map());
  });

  it('fails closed when the result splits the carrier', () => {
    const { state, candidates } = sourceOf({ top: [1, TOP] });
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [
        face(11, { ...TOP, perimeter: 50_000_000, centroid: [-5, 0, 10] }),
        face(12, { ...TOP, perimeter: 50_000_000, centroid: [5, 0, 10] })
      ],
      predicted: new Map()
    });
    expect(namesOf(lineage)).toEqual(new Map());
  });

  it('refuses both names when the edited face is predicted onto another face’s carrier', () => {
    const lower = plane([0, 0, UNIT], 4_000_000, 60_000_000, [0, 0, 4]);
    const { state, candidates } = sourceOf({
      top: [1, TOP],
      lower: [2, lower]
    });
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [face(11, { ...lower, perimeter: 120_000_000 })],
      predicted: new Map([[1, lower.analytic]])
    });
    expect(namesOf(lineage)).toEqual(new Map());
  });

  it('carries nothing onto a face whose surface the command does not determine', () => {
    const band = cylinder(2_000_000, 30_000_000);
    const { state, candidates } = sourceOf({ band: [1, band], top: [2, TOP] });
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      // The rebuilt band happens to land on the old band's carrier.
      resultCandidates: [
        face(11, { ...band, perimeter: 31_000_000 }),
        face(12, { ...TOP, perimeter: 1 })
      ],
      predicted: new Map([[1, null]])
    });
    expect(namesOf(lineage)).toEqual(new Map([[12, 'top']]));
  });

  it('does not carry a source reference its own body no longer verifies', () => {
    const { state } = sourceOf({ top: [1, TOP] });
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      // The measured source face no longer has the reference's witness.
      sourceCandidates: [face(1, { ...TOP, perimeter: TOP.perimeter + 1 })],
      resultCandidates: [face(11, { ...TOP, perimeter: 5 })],
      predicted: new Map()
    });
    expect(namesOf(lineage)).toEqual(new Map());
  });

  it('carries non-analytic faces and edges only when their exact witness is unchanged', () => {
    const freeform: FaceWitnessV1 = {
      surfaceType: 'torus',
      perimeter: 20_000_000,
      centroid: [0, 0, 12],
      analytic: { kind: 'none' },
      closure: { u: 'closed', v: 'closed' }
    };
    const { state, candidates } = sourceOf({ band: [1, freeform] });
    const edge: EdgeTopologyReferenceV5 = {
      kind: 'edge',
      producingFeatureId: PRIMITIVE,
      lineageName: 'edge.x',
      currentHash: topologyHashOfWitness('edge', EDGE),
      witnessVersion: 1,
      witness: EDGE
    };
    state.edgeReferences.set(5, edge);
    const unchanged = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [
        face(11, freeform),
        { handle: 15, kind: 'edge', witness: EDGE }
      ],
      predicted: new Map()
    });
    expect(namesOf(unchanged)).toEqual(new Map([[11, 'band']]));
    expect(unchanged!.edgeReferences.get(15)?.lineageName).toBe('edge.x');
    const changed = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [
        face(11, { ...freeform, perimeter: 21_000_000 }),
        { handle: 15, kind: 'edge', witness: { ...EDGE, length: 11 } }
      ],
      predicted: new Map()
    });
    expect(namesOf(changed)).toEqual(new Map());
    expect(changed!.edgeReferences.size).toBe(0);
  });

  it('withholds a carrier name the retired positional reader placed elsewhere', () => {
    // A boss resize journaled by inference: the retired reader put "side"
    // on the top and "top" on the side. A document saved then stores those
    // names with the other face's witness, so neither carrier name may be
    // published; an unchanged witness still proves its face.
    const lower = plane([0, 0, UNIT], 0, 120_000_000, [0, 0, 0]);
    const { state, candidates } = sourceOf({
      top: [1, TOP],
      side: [2, SIDE],
      bottom: [3, lower]
    });
    const lineage = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [
        face(11, { ...TOP, perimeter: 1 }),
        face(12, { ...SIDE, perimeter: 2 }),
        face(13, lower)
      ],
      predicted: new Map(),
      retiredPlacements: new Map([
        [1, 12],
        [2, 11],
        [3, 11]
      ])
    });
    expect(namesOf(lineage)).toEqual(new Map([[13, 'bottom']]));
    // Where the retired reading agrees, the carrier name is published.
    const agreeing = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [
        face(11, { ...TOP, perimeter: 1 }),
        face(12, { ...SIDE, perimeter: 2 })
      ],
      predicted: new Map(),
      retiredPlacements: new Map([
        [1, 11],
        [2, 12]
      ])
    });
    expect(namesOf(agreeing)).toEqual(
      new Map([
        [11, 'top'],
        [12, 'side']
      ])
    );
  });

  it('publishes nothing without a source lineage', () => {
    expect(
      deriveRemusPredictedCarrierDirectEditLineage({
        source: undefined,
        sourceCandidates: [face(1, TOP)],
        resultCandidates: [face(11, TOP)],
        predicted: new Map()
      })
    ).toBeUndefined();
  });

  it('carries a re-trimmed cone by its exact curved carrier, and only a unique one', () => {
    // A chamfer cone has no analytic witness term; its carrier key is read
    // from the kernel's exact surface. A blend removal re-trims it.
    const cone = (perimeter: number, centroid: [number, number, number]) =>
      ({
        surfaceType: 'cone',
        perimeter,
        centroid,
        analytic: { kind: 'none' },
        closure: { u: 'closed', v: 'open' }
      }) satisfies FaceWitnessV1;
    const band = cone(30_000_000, [0, 0, 9_500_000]);
    const { state, candidates } = sourceOf({ top: [1, TOP], band: [2, band] });
    const trimmed = cone(32_000_000, [0, 0, 9_400_000]);
    const results = [face(11, { ...TOP, perimeter: 1 }), face(12, trimmed)];
    const carried = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: results,
      predicted: new Map(),
      curvedCarriers: {
        source: new Map([[2, 'cone:A']]),
        result: new Map([[12, 'cone:A']])
      }
    });
    expect(namesOf(carried)).toEqual(
      new Map([
        [11, 'top'],
        [12, 'band']
      ])
    );
    expect(carried!.faceReferences.get(12)!.witness).toEqual(trimmed);

    // Without the key, or with the carrier split in two, nothing is guessed.
    for (const curvedCarriers of [
      undefined,
      {
        source: new Map([[2, 'cone:A']]),
        result: new Map([
          [12, 'cone:A'],
          [13, 'cone:A']
        ])
      },
      {
        source: new Map([[2, 'cone:A']]),
        result: new Map([[12, 'cone:B']])
      }
    ]) {
      const lineage = deriveRemusPredictedCarrierDirectEditLineage({
        source: state,
        sourceCandidates: candidates,
        resultCandidates: [
          ...results,
          face(13, cone(5_000_000, [0, 0, 1_000_000]))
        ],
        predicted: new Map(),
        ...(curvedCarriers ? { curvedCarriers } : {})
      });
      expect(namesOf(lineage).get(12)).toBeUndefined();
    }

    // A face the command edits takes its predicted carrier, never this key.
    const edited = deriveRemusPredictedCarrierDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: results,
      predicted: new Map([[2, null]]),
      curvedCarriers: {
        source: new Map([[2, 'cone:A']]),
        result: new Map([[12, 'cone:A']])
      }
    });
    expect(namesOf(edited).get(12)).toBeUndefined();
  });
});

describe('group-route wall resize lineage by construction history', () => {
  // The kernel journals a resize through the wall's blend group as
  // construction history. The adapter reads the pairs, and still withholds
  // a name the retired positional reader (2026-11-03 to 2026-11-12) placed
  // on another face: a document saved then stores that name with the other
  // face's witness.
  const lower = plane([0, 0, UNIT], 0, 120_000_000, [0, 0, 0]);
  const source = () =>
    sourceOf({ top: [1, TOP], side: [2, SIDE], bottom: [3, lower] });
  const results = [
    face(11, { ...TOP, perimeter: 1 }),
    face(12, { ...SIDE, perimeter: 2 }),
    face(13, lower)
  ];
  const journal = new Map([
    [1, 11],
    [2, 12],
    [3, 13]
  ]);

  it('carries every journal-mapped name when no retired reading is given', () => {
    const { state, candidates } = source();
    const lineage = deriveRemusMoveFacesDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: results,
      relation: { faceMap: journal, conflictedSources: new Set() }
    });
    expect(namesOf(lineage)).toEqual(
      new Map([
        [11, 'top'],
        [12, 'side'],
        [13, 'bottom']
      ])
    );
  });

  it('withholds a journal-mapped name the retired positional reader placed elsewhere', () => {
    const { state, candidates } = source();
    // The retired reader swapped "top" and "side". The bottom's witness is
    // unchanged, which proves it whatever that reading said of it.
    const lineage = deriveRemusMoveFacesDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: results,
      relation: {
        faceMap: journal,
        conflictedSources: new Set(),
        retiredPlacements: new Map([
          [1, 12],
          [2, 11],
          [3, 11]
        ])
      }
    });
    expect(namesOf(lineage)).toEqual(new Map([[13, 'bottom']]));
    expect(lineage!.diagnostics.at(-1)!.message).toContain(
      '2 withheld where the retired positional reader placed them differently'
    );
  });

  it('withholds a name from a face the retired reader gave another name', () => {
    // The retired reader agreed about "top" and said nothing of "side", but
    // put "bottom" on the side's face: a saved "bottom" may mean that face,
    // so "side" is not published on it, and "bottom" is not published on
    // its real owner.
    const moved = plane([0, 0, UNIT], 0, 110_000_000, [0, 0, 0]);
    const { state, candidates } = source();
    const lineage = deriveRemusMoveFacesDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: [results[0]!, results[1]!, face(13, moved)],
      relation: {
        faceMap: journal,
        conflictedSources: new Set(),
        retiredPlacements: new Map([
          [1, 11],
          [3, 12]
        ])
      }
    });
    expect(namesOf(lineage)).toEqual(new Map([[11, 'top']]));
  });

  describe('two source faces that share a name', () => {
    // A saved reference holds only the name, so the name is published on
    // neither face: wherever it went, it would draw a reference saved on
    // the other. The reference falls back to its exact witness, as it did
    // while these resizes were read by predicted carrier.
    const twins = (
      relation: {
        faceMap: ReadonlyMap<number, number>;
        retiredPlacements?: ReadonlyMap<number, number>;
      },
      results: readonly RemusTopologyCandidate[] = [
        face(11, { ...TOP, perimeter: 1 }),
        face(12, { ...TOP, perimeter: 2 }),
        face(13, { ...SIDE, perimeter: 3 })
      ]
    ) => {
      const state: RemusLineageState = {
        faceReferences: new Map([
          [1, reference('twin', TOP)],
          [2, reference('twin', SIDE)],
          [3, reference('other', WALL)]
        ]),
        edgeReferences: new Map(),
        diagnostics: []
      };
      return deriveRemusMoveFacesDirectEditLineage({
        source: state,
        sourceCandidates: [face(1, TOP), face(2, SIDE), face(3, WALL)],
        resultCandidates: results,
        relation: { ...relation, conflictedSources: new Set() }
      });
    };

    it('withholds the name where the retired reader placed the other face', () => {
      // The retired reader put the faces on 11 and 12; the journal maps
      // them to 12 and 13. Tested by the last face alone, its placement
      // (12) would clear the first face's claim on 12, and a saved
      // reference holding face 11's witness would resolve onto 12 by name.
      const lineage = twins({
        faceMap: new Map([
          [1, 12],
          [2, 13]
        ]),
        retiredPlacements: new Map([
          [1, 11],
          [2, 12]
        ])
      });
      expect(namesOf(lineage)).toEqual(new Map());
    });

    it('withholds the name from a face the retired reader left unplaced', () => {
      // The retired reader placed only face 2, on 12; the journal maps the
      // faces to 11 and 13. Tested face by face, face 1 has no placement to
      // dispute 11, and a saved reference holding face 12's witness would
      // resolve onto 11 by name.
      const lineage = twins({
        faceMap: new Map([
          [1, 11],
          [2, 13]
        ]),
        retiredPlacements: new Map([[2, 12]])
      });
      expect(namesOf(lineage)).toEqual(new Map());
    });

    it('withholds the name from a twin whose exact witness is unchanged', () => {
      // Face 12 changed; 11 and 13 keep the exact witnesses of sources 2
      // and 3. The retired reader published the shared name on 12 alone.
      // Published now on 11, where the journal and the unchanged witness
      // agree, it would draw the reference saved on 12.
      const lineage = twins(
        {
          faceMap: new Map([
            [1, 12],
            [2, 11],
            [3, 13]
          ]),
          retiredPlacements: new Map([
            [1, 12],
            [2, 13],
            [3, 11]
          ])
        },
        [face(11, SIDE), face(12, { ...TOP, perimeter: 2 }), face(13, WALL)]
      );
      expect(namesOf(lineage)).toEqual(new Map([[13, 'other']]));
      expect(
        lineage?.diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            '2 withheld because more than one source face carries the name'
          )
        )
      ).toBe(true);
    });

    it('withholds the name even on the one face the retired reader put it on', () => {
      // The retired reader's only placement is face 2 on 12, and the
      // journal's only pair is face 1 onto 12.
      const lineage = twins({
        faceMap: new Map([[1, 12]]),
        retiredPlacements: new Map([[2, 12]])
      });
      expect(namesOf(lineage)).toEqual(new Map());
    });

    it('still reports a face the journal and its witness name differently', () => {
      // The journal claims 11 for the shared name; the unchanged witness of
      // source 3 claims it for `other`.
      const lineage = twins(
        {
          faceMap: new Map([[1, 11]]),
          retiredPlacements: new Map()
        },
        [face(11, WALL), face(12, { ...TOP, perimeter: 2 })]
      );
      expect(namesOf(lineage)).toEqual(new Map());
      expect(
        lineage?.diagnostics.some((diagnostic) =>
          diagnostic.message.includes(
            'named a result face twin where the measured witnesses named it other'
          )
        )
      ).toBe(true);
    });

    it('does not take two names for one because their joined text is equal', () => {
      const state: RemusLineageState = {
        faceReferences: new Map([
          [
            1,
            {
              ...reference('cap:rim', TOP),
              producingFeatureId: 'feat_A' as FeatureId
            }
          ],
          [
            2,
            {
              ...reference('rim', SIDE),
              producingFeatureId: 'feat_A:cap' as FeatureId
            }
          ]
        ]),
        edgeReferences: new Map(),
        diagnostics: []
      };
      const lineage = deriveRemusMoveFacesDirectEditLineage({
        source: state,
        sourceCandidates: [face(1, TOP), face(2, SIDE)],
        resultCandidates: [
          face(11, { ...TOP, perimeter: 1 }),
          face(12, { ...SIDE, perimeter: 2 })
        ],
        relation: {
          faceMap: new Map([
            [1, 11],
            [2, 12]
          ]),
          conflictedSources: new Set(),
          retiredPlacements: new Map()
        }
      });
      expect(namesOf(lineage)).toEqual(
        new Map([
          [11, 'cap:rim'],
          [12, 'rim']
        ])
      );
    });

    it('leaves a relation with no retired reading as it was', () => {
      // A local-route resize or a face move: construction history that
      // never went through the retired reader keeps both names.
      const lineage = twins({
        faceMap: new Map([
          [1, 12],
          [2, 13]
        ])
      });
      expect(namesOf(lineage)).toEqual(
        new Map([
          [12, 'twin'],
          [13, 'twin']
        ])
      );
    });
  });

  it('publishes every name where the retired reading agrees', () => {
    const { state, candidates } = source();
    const lineage = deriveRemusMoveFacesDirectEditLineage({
      source: state,
      sourceCandidates: candidates,
      resultCandidates: results,
      relation: {
        faceMap: journal,
        conflictedSources: new Set(),
        retiredPlacements: new Map(journal)
      }
    });
    expect(namesOf(lineage)).toEqual(
      new Map([
        [11, 'top'],
        [12, 'side'],
        [13, 'bottom']
      ])
    );
  });
});
