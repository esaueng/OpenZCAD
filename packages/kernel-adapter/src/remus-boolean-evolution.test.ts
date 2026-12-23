import { describe, expect, it } from 'vitest';
import type { EdgeWitnessV1, FaceWitnessV1, FeatureId } from '@openzcad/shared';

import { RemusKernel } from './remus-runtime';
import { topologyCandidatesForSolid } from './exact-lineage-builders';
import {
  createRemusSemanticLineage,
  decodeRemusBooleanEntityEvolution,
  deriveRemusBooleanCarrierLineage,
  deriveRemusBooleanEvolutionLineage,
  reconcileRemusBooleanLineage,
  type RemusBooleanOperand,
  type RemusLineageState,
  type RemusTopologyCandidate
} from './remus-lineage';
import { edgeLiesOnFaceCarriers } from './topology-lineage';

const FEATURE_ID = 'feature_boolean_evolution' as FeatureId;

function rowMajor(tx: number, ty: number, tz: number): Float64Array {
  return new Float64Array([1, 0, 0, tx, 0, 1, 0, ty, 0, 0, 1, tz, 0, 0, 0, 1]);
}

/**
 * Whether a straight result edge lies on a straight source edge's segment —
 * computed here from the witnesses, independently of the adapter's own
 * reader. Witness coordinates are integers in the 1e-6 document-unit
 * quantum, so `off <= 1` is one quantum of slack.
 */
function straightRemainderOf(
  result: EdgeWitnessV1,
  source: EdgeWitnessV1
): boolean {
  if (
    result.curveType !== 'LINE' ||
    source.curveType !== 'LINE' ||
    result.closed ||
    source.closed
  ) {
    return false;
  }
  const [a, b] = source.endpoints;
  const along = b.map((value, axis) => value - a[axis]!);
  const length = Math.hypot(...along);
  return result.endpoints.every((point) => {
    const offset = point.map((value, axis) => value - a[axis]!);
    const t =
      offset.reduce((sum, value, axis) => sum + value * along[axis]!, 0) /
      (length * length);
    const off = Math.hypot(
      ...offset.map((value, axis) => value - t * along[axis]!)
    );
    return t >= -1e-9 && t <= 1 + 1e-9 && off <= 1;
  });
}

/** Names every face and edge of an operand, so the carry has something to carry. */
function nameEverything(
  candidates: readonly RemusTopologyCandidate[],
  prefix: string
): RemusLineageState {
  return createRemusSemanticLineage(
    FEATURE_ID,
    'primitive',
    candidates.map((candidate, index) => ({
      ...candidate,
      lineageName: `${prefix}.${candidate.kind}.${index}`
    }))
  );
}

function planeKey(candidate: RemusTopologyCandidate): string {
  const analytic = (candidate.witness as FaceWitnessV1).analytic;
  return analytic.kind === 'plane'
    ? `plane:${analytic.normal.join(',')}:${analytic.offset}`
    : analytic.kind;
}

describe('decodeRemusBooleanEntityEvolution', () => {
  const good = JSON.stringify({
    solid: 2,
    evolution: {
      faces: [
        { face: 9, source: 0 },
        { face: 10, source: 2 }
      ],
      edges: [
        { edge: 15, event: 'modified', from: 0 },
        { edge: 16, event: 'unresolved' },
        { edge: 18, event: 'preserved', from: 2 },
        { edge: 22, event: 'generated', faceA: 2, faceB: 6 }
      ],
      vertices: [{ vertex: 4, event: 'created' }]
    }
  });

  it('decodes the measured payload shape, keeping the four edge events apart', () => {
    const decoded = decodeRemusBooleanEntityEvolution(good);
    expect(decoded.solid).toBe(2);
    expect([...decoded.faces]).toEqual([
      [9, 0],
      [10, 2]
    ]);
    expect([...decoded.edges.preserved]).toEqual([[18, 2]]);
    expect([...decoded.edges.modified]).toEqual([[15, 0]]);
    expect([...decoded.edges.generated]).toEqual([[22, [2, 6]]]);
    expect([...decoded.edges.unresolved]).toEqual([16]);
  });

  it('refuses every malformed payload rather than returning an empty record', () => {
    const rejected = [
      '{}',
      'not json',
      JSON.stringify({ evolution: { faces: [], edges: [] } }),
      JSON.stringify({ solid: -1, evolution: { faces: [], edges: [] } }),
      JSON.stringify({ solid: 1, evolution: { faces: [] } }),
      JSON.stringify({
        solid: 1,
        evolution: { faces: [{ face: 1 }], edges: [] }
      }),
      JSON.stringify({
        solid: 1,
        evolution: {
          faces: [
            { face: 1, source: 0 },
            { face: 1, source: 2 }
          ],
          edges: []
        }
      }),
      JSON.stringify({
        solid: 1,
        evolution: { faces: [], edges: [{ edge: 1, event: 'preserved' }] }
      }),
      // A fifth event the pin does not publish must decline the whole
      // payload, never be dropped as if the kernel had said nothing.
      JSON.stringify({
        solid: 1,
        evolution: { faces: [], edges: [{ edge: 1, event: 'reversed' }] }
      })
    ];
    for (const payload of rejected) {
      expect(() => decodeRemusBooleanEntityEvolution(payload)).toThrow(
        /Remus boolean evolution rejected/
      );
    }
  });
});

describe('boolean entity evolution against the pinned kernel', () => {
  /** A plate carrying two equal-height bosses, fused one at a time. */
  function twoBossPlate() {
    const kernel = new RemusKernel();
    const plate = kernel.makeBox(40, 24, 10);
    const first = kernel.makeCylinder(4, 8);
    kernel.transformSolid(first, rowMajor(10, 12, 10));
    const second = kernel.makeCylinder(4, 8);
    kernel.transformSolid(second, rowMajor(30, 12, 10));
    return { kernel, plate, first, second };
  }

  it('names both caps of two equal-height bosses, which share one carrier', () => {
    const { kernel, plate, first, second } = twoBossPlate();
    const plateCandidates = topologyCandidatesForSolid(kernel, plate);
    const firstCandidates = topologyCandidatesForSolid(kernel, first);
    const step = JSON.parse(kernel.fuseWithEntityEvolution(plate, first)) as {
      solid: number;
    };
    const intermediate = topologyCandidatesForSolid(kernel, step.solid);
    const secondCandidates = topologyCandidatesForSolid(kernel, second);
    const payload = kernel.fuseWithEntityEvolution(step.solid, second);
    const evolution = decodeRemusBooleanEntityEvolution(payload);
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );

    // Both boss caps land on the same quantized plane, z = 18. One carrier
    // holding two result faces from two different sources is precisely the
    // condition the analytic-carrier rule has to decline on both counts.
    const carrierCounts = new Map<string, number>();
    for (const candidate of resultCandidates) {
      if (candidate.kind !== 'face') continue;
      const key = planeKey(candidate);
      carrierCounts.set(key, (carrierCounts.get(key) ?? 0) + 1);
    }
    expect(
      [...carrierCounts.values()].filter((count) => count > 1)
    ).not.toEqual([]);

    const operands: RemusBooleanOperand[] = [
      {
        lineage: nameEverything(intermediate, 'stack'),
        candidates: intermediate
      },
      {
        lineage: nameEverything(secondCandidates, 'boss'),
        candidates: secondCandidates
      }
    ];
    const carrier = deriveRemusBooleanCarrierLineage({
      producingFeatureId: FEATURE_ID,
      operands,
      resultCandidates
    });
    const derived = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid,
      operands,
      resultCandidates
    });

    // The whole point of the row: the kernel reaches faces the geometry
    // alone cannot separate.
    expect(derived.faceReferences.size).toBeGreaterThan(
      carrier.faceReferences.size
    );
    // Every result face that had a named source is named.
    expect(derived.faceReferences.size).toBe(
      resultCandidates.filter((candidate) => candidate.kind === 'face').length
    );

    // And the two derivations never contradict each other.
    const reconciled = reconcileRemusBooleanLineage(carrier, derived);
    expect(
      reconciled.diagnostics.filter(
        (entry) => entry.code === 'boolean-evolution-disagreement'
      )
    ).toEqual([]);
    for (const [handle, reference] of carrier.faceReferences) {
      expect(reconciled.faceReferences.get(handle)?.lineageName).toBe(
        reference.lineageName
      );
    }
    // The first fuse's own operands are measured only to prove the fixture
    // built the body the second fuse consumes.
    expect(plateCandidates.length).toBeGreaterThan(0);
    expect(firstCandidates.length).toBeGreaterThan(0);
  });

  it('publishes nothing for a source the boolean genuinely split', () => {
    const kernel = new RemusKernel();
    const plate = kernel.makeBox(40, 24, 10);
    const slot = kernel.makeBox(6, 40, 6);
    kernel.transformSolid(slot, rowMajor(17, -8, 6));
    const plateCandidates = topologyCandidatesForSolid(kernel, plate);
    const slotCandidates = topologyCandidatesForSolid(kernel, slot);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.cutWithEntityEvolution(plate, slot)
    );
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const derived = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid,
      operands: [
        {
          lineage: nameEverything(plateCandidates, 'plate'),
          candidates: plateCandidates,
          role: 'target'
        },
        {
          lineage: nameEverything(slotCandidates, 'slot'),
          candidates: slotCandidates,
          role: 'tool'
        }
      ],
      resultCandidates
    });
    const splits = derived.diagnostics.filter(
      (entry) => entry.code === 'boolean-split-source'
    );
    expect(splits.length).toBeGreaterThan(0);
    for (const split of splits) {
      for (const handle of split.resultHandles ?? []) {
        expect(derived.faceReferences.has(handle)).toBe(false);
      }
    }
  });

  it('refuses the whole payload when it does not name the production result', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(20, 20, 10);
    const tool = kernel.makeBox(6, 6, 6);
    kernel.transformSolid(tool, rowMajor(7, 7, 6));
    const boxCandidates = topologyCandidatesForSolid(kernel, box);
    const toolCandidates = topologyCandidatesForSolid(kernel, tool);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.cutWithEntityEvolution(box, tool)
    );
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const operands: RemusBooleanOperand[] = [
      {
        lineage: nameEverything(boxCandidates, 'box'),
        candidates: boxCandidates,
        role: 'target'
      },
      {
        lineage: nameEverything(toolCandidates, 'tool'),
        candidates: toolCandidates,
        role: 'tool'
      }
    ];
    const wrongResult = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid + 1,
      operands,
      resultCandidates
    });
    expect(wrongResult.faceReferences.size).toBe(0);
    expect(wrongResult.diagnostics[0]?.code).toBe('hash-only');

    // A result domain the payload does not cover is refused whole, never
    // consumed in part.
    const truncated = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid,
      operands,
      resultCandidates: resultCandidates.slice(1)
    });
    expect(truncated.faceReferences.size).toBe(0);
    expect(truncated.diagnostics[0]?.code).toBe('hash-only');
  });

  it('leaves every unresolved edge hash-only and says how many', () => {
    const kernel = new RemusKernel();
    const box = kernel.makeBox(20, 20, 10);
    const bore = kernel.makeCylinder(3, 30);
    kernel.transformSolid(bore, rowMajor(10, 10, -5));
    const boxCandidates = topologyCandidatesForSolid(kernel, box);
    const boreCandidates = topologyCandidatesForSolid(kernel, bore);
    const reported = decodeRemusBooleanEntityEvolution(
      kernel.cutWithEntityEvolution(box, bore)
    );
    // Since Remus 669d1e2 the kernel traces every edge of a bore through a
    // plate (and of every other primitive cut tried), so a real payload no
    // longer declines one. Withdraw one PRESERVED edge's record into
    // `unresolved` — an edge that would otherwise carry its name — so the
    // adapter's handling of a declined edge stays exercised on real topology.
    const [declined] = [...reported.edges.preserved.keys()];
    expect(declined).toBeDefined();
    const preserved = new Map(reported.edges.preserved);
    preserved.delete(declined!);
    const evolution = {
      ...reported,
      edges: {
        ...reported.edges,
        preserved,
        unresolved: new Set([...reported.edges.unresolved, declined!])
      }
    };
    expect(evolution.edges.unresolved.size).toBeGreaterThan(0);
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const derive = (operation?: 'cut') =>
      deriveRemusBooleanEvolutionLineage({
        producingFeatureId: FEATURE_ID,
        evolution,
        ...(operation ? { operation } : {}),
        resultSolid: evolution.solid,
        operands: [
          {
            lineage: nameEverything(boxCandidates, 'box'),
            candidates: boxCandidates,
            role: 'target'
          },
          {
            lineage: nameEverything(boreCandidates, 'bore'),
            candidates: boreCandidates,
            role: 'tool'
          }
        ],
        resultCandidates
      });
    const derived = derive('cut');
    for (const handle of evolution.edges.unresolved) {
      expect(derived.edgeReferences.has(handle)).toBe(false);
    }
    expect(
      derived.diagnostics.some(
        (entry) => entry.code === 'boolean-edge-unresolved'
      )
    ).toBe(true);
    // Generated edges have no source: the bore's two rims, full circles
    // where it meets the plate's top and bottom, are named after the face
    // pair that made each (#2510), never after a source edge.
    expect(evolution.edges.generated.size).toBe(2);
    const rimNames = [...evolution.edges.generated.keys()].map(
      (handle) => derived.edgeReferences.get(handle)?.lineageName
    );
    for (const name of rimNames) {
      expect(name).toMatch(/^boolean\.edge\.between\..*\.by\.cut$/);
    }
    expect(new Set(rimNames).size).toBe(2);
    // A full circle's name says which boolean made it, so a cut's rim and a
    // fuse's foot on the same two faces never share one (review); unknown,
    // the circle is not named.
    const blind = derive();
    for (const handle of evolution.edges.generated.keys()) {
      expect(blind.edgeReferences.has(handle)).toBe(false);
    }
    // A modified edge carries when its exact witness is unchanged, or when it
    // is a straight remainder lying on its source's line (the adapter's
    // trimmed-edge rule). Since Remus 669d1e2 the bore's seam is reported as
    // modified from the tool's seam, shortened to the plate's thickness, and
    // is the second kind; every other edge the bore modifies is split.
    const resultEdges = new Map(
      resultCandidates
        .filter((candidate) => candidate.kind === 'edge')
        .map((candidate) => [candidate.handle, candidate] as const)
    );
    const sourceWitness = (handle: number) =>
      boxCandidates
        .concat(boreCandidates)
        .find((candidate) => candidate.handle === handle)?.witness;
    const carries = ([resultHandle, sourceHandle]: [number, number]) => {
      const result = resultEdges.get(resultHandle)?.witness;
      const source = sourceWitness(sourceHandle);
      if (JSON.stringify(result) === JSON.stringify(source)) return true;
      return (
        result !== undefined &&
        source !== undefined &&
        'curveType' in result &&
        'curveType' in source &&
        straightRemainderOf(result, source)
      );
    };
    const carriedModified = [...evolution.edges.modified].filter(carries);
    for (const [handle] of evolution.edges.modified) {
      expect(derived.edgeReferences.has(handle)).toBe(
        carriedModified.some(([carried]) => carried === handle)
      );
    }
    expect(derived.edgeReferences.size).toBe(
      evolution.edges.preserved.size +
        carriedModified.length +
        evolution.edges.generated.size
    );
  });

  it('carries a modified edge whose geometry the fuse left untouched', () => {
    // An L-bracket: a wall fused onto the back of a base plate, seated 0.5 mm
    // into it. The kernel reports the base's two FRONT vertical corners and
    // its top front edge as `modified` — their neighbouring side faces were
    // re-trimmed — although their exact witnesses are byte-identical to the
    // base's own. The back corners are genuinely split by the wall and stay
    // hash-only. Before this, no vertical corner of a fused body could be
    // filleted by reference, and a demo fillet on them broke on any
    // parameter tweak that moved them (QA ZCAD-001).
    const kernel = new RemusKernel();
    const base = kernel.makeBox(80, 40, 8);
    const wall = kernel.makeBox(80, 8, 32);
    kernel.transformSolid(wall, rowMajor(0, 32, 7.5));
    const baseCandidates = topologyCandidatesForSolid(kernel, base);
    const wallCandidates = topologyCandidatesForSolid(kernel, wall);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.fuseWithEntityEvolution(base, wall)
    );
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const derived = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: 'feature_lbracket' as FeatureId,
      evolution,
      resultSolid: evolution.solid,
      operands: [
        {
          lineage: nameEverything(baseCandidates, 'base'),
          candidates: baseCandidates
        },
        {
          lineage: nameEverything(wallCandidates, 'wall'),
          candidates: wallCandidates
        }
      ],
      resultCandidates
    });
    const edgeAt = (
      from: [number, number, number],
      to: [number, number, number]
    ) => {
      const q = (p: [number, number, number]) => p.map((v) => v * 1_000_000);
      const want = JSON.stringify([q(from), q(to)]);
      return resultCandidates.find(
        (candidate) =>
          candidate.kind === 'edge' &&
          !(candidate.witness as { closed: boolean }).closed &&
          JSON.stringify(
            (candidate.witness as { endpoints: unknown }).endpoints
          ) === want
      )!;
    };
    const frontLeft = edgeAt([0, 0, 0], [0, 0, 8]);
    const frontRight = edgeAt([80, 0, 0], [80, 0, 8]);
    const topFront = edgeAt([0, 0, 8], [80, 0, 8]);
    for (const edge of [frontLeft, frontRight, topFront]) {
      expect(evolution.edges.modified.has(edge.handle)).toBe(true);
      expect(derived.edgeReferences.get(edge.handle)?.lineageName).toMatch(
        /^boolean\.edge\.operand\.0\.base\./
      );
    }
    // The back corners are split at z = 7.5 where the wall seats: two result
    // edges each, neither the original. Each piece is named by its place
    // along the corner and the number of pieces, so neither claims to be
    // the corner, and a different split later stops resolving rather than
    // moving to another segment.
    const backLeftLower = edgeAt([0, 40, 0], [0, 40, 7.5]);
    const backLeftUpper = edgeAt([0, 40, 7.5], [0, 40, 8]);
    const lower = derived.edgeReferences.get(backLeftLower.handle)?.lineageName;
    const upper = derived.edgeReferences.get(backLeftUpper.handle)?.lineageName;
    expect(lower).toMatch(
      /^boolean\.edge\.operand\.0\.base\..*\.piece\.\d\.of\.2$/
    );
    expect(upper).toMatch(
      /^boolean\.edge\.operand\.0\.base\..*\.piece\.\d\.of\.2$/
    );
    expect(lower!.replace(/\.piece\..*$/, '')).toBe(
      upper!.replace(/\.piece\..*$/, '')
    );
    expect(lower).not.toBe(upper);
    // Every carried edge still passes the unchanged-witness relation.
    for (const [handle, reference] of derived.edgeReferences) {
      expect(reference.witness).toEqual(
        resultCandidates.find(
          (candidate) =>
            candidate.kind === 'edge' && candidate.handle === handle
        )?.witness
      );
    }
  });
});

describe('generated boolean edges', () => {
  /** Fuses two operands with every face and edge named, as the adapter would. */
  function fuseNamed(
    kernel: RemusKernel,
    target: number,
    tool: number
  ): {
    derived: RemusLineageState;
    resultCandidates: RemusTopologyCandidate[];
  } {
    const targetCandidates = topologyCandidatesForSolid(kernel, target);
    const toolCandidates = topologyCandidatesForSolid(kernel, tool);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.fuseWithEntityEvolution(target, tool)
    );
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const derived = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid,
      operands: [
        {
          lineage: nameEverything(targetCandidates, 'target'),
          candidates: targetCandidates
        },
        {
          lineage: nameEverything(toolCandidates, 'tool'),
          candidates: toolCandidates
        }
      ],
      resultCandidates
    });
    return { derived, resultCandidates };
  }

  const betweenNames = (state: RemusLineageState) =>
    [...state.edgeReferences.values()]
      .map((reference) => reference.lineageName)
      .filter((name) => name.startsWith('boolean.edge.between.'));

  it('names the seam a union makes after the two faces that meet there', () => {
    // A plate and a flange that overlap along one long edge: the union's
    // inside corner is a new edge with no operand edge to inherit from.
    const kernel = new RemusKernel();
    const plate = kernel.makeBox(80, 40, 5);
    const flange = kernel.makeBox(80, 5, 40);
    const { derived } = fuseNamed(kernel, plate, flange);
    const names = betweenNames(derived);
    expect(names.length).toBeGreaterThan(0);
    // Every such name pairs one target face with one tool face.
    for (const name of names) {
      const [left, right] = name
        .slice('boolean.edge.between.'.length)
        .split('|');
      expect([left!.split('.')[0], right!.split('.')[0]].sort()).toEqual([
        'operand',
        'operand'
      ]);
      expect(left).not.toBe(right);
    }
  });

  it('names no edge when one face pair meets in more than one place', () => {
    // A plate with a rectangular through-hole and a box fused over half of it:
    // the box's left side
    // crosses the plate's top on both sides of the bore, so that one face
    // pair makes two separate edges, and neither is "the" edge between them.
    const kernel = new RemusKernel();
    const blank = kernel.makeBox(40, 40, 10);
    // Keep the naming witness on the qualified all-planar boolean path.
    const bore = kernel.makeBox(10, 10, 30);
    kernel.transformSolid(bore, rowMajor(15, 15, -10));
    const plate = (
      JSON.parse(kernel.cutWithEntityEvolution(blank, bore)) as {
        solid: number;
      }
    ).solid;
    const cover = kernel.makeBox(20, 40, 20);
    kernel.transformSolid(cover, rowMajor(20, 0, 5));
    const { derived, resultCandidates } = fuseNamed(kernel, plate, cover);

    // The cover's left side is the plane x = 20; the plate's top is z = 10.
    // Find their name pair among what was published, if anything.
    const names = betweenNames(derived);
    const edgesOnSeam = resultCandidates.filter((candidate) => {
      if (candidate.kind !== 'edge') return false;
      const witness = candidate.witness as {
        closed: boolean;
        endpoints?: number[][];
      };
      return (
        !witness.closed &&
        witness.endpoints!.every(
          (point) => point[0] === 20_000_000 && point[2] === 10_000_000
        )
      );
    });
    // The premise: separate seam segments either side of the bore (the
    // kernel may split one of them further).
    expect(edgesOnSeam.length).toBeGreaterThanOrEqual(2);
    for (const candidate of edgesOnSeam) {
      expect(derived.edgeReferences.get(candidate.handle)).toBeUndefined();
    }
    // Seams that are a unique pair (the cover's front meeting the plate's
    // top, say) are still named.
    expect(names.length).toBeGreaterThan(0);
  });

  it('preserves material and face provenance on the repaired curved-bore union', () => {
    const kernel = new RemusKernel();
    const blank = kernel.makeBox(40, 40, 10);
    const bore = kernel.makeCylinder(5, 30);
    kernel.transformSolid(bore, rowMajor(20, 20, -10));
    const plate = JSON.parse(kernel.cutWithEntityEvolution(blank, bore)) as {
      solid: number;
    };
    const cover = kernel.makeBox(20, 40, 20);
    kernel.transformSolid(cover, rowMajor(20, 0, 5));
    expect(kernel.validateSolid(plate.solid)).toBe(0);
    expect(kernel.validateSolid(cover)).toBe(0);
    // The 1.58 result had three validation errors and lost 32.53 mm^3.
    // The cover fills half the bore over the top 5 mm only.
    const fused = kernel.fuse(plate.solid, cover);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.fuseWithEntityEvolution(plate.solid, cover)
    );
    for (const solid of [fused, evolution.solid]) {
      expect(kernel.validateSolid(solid)).toBe(0);
      expect(kernel.volume(solid, 0.0005)).toBeCloseTo(
        28_000 - Math.PI * 5 ** 2 * 7.5,
        3
      );
      expect(kernel.classifyPoint(solid, 18, 20, 8, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(solid, 22, 20, 3, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(solid, 22, 20, 8, 1e-7)).toBe('inside');
    }
    const sources = new Set([
      ...kernel.getSolidFaces(plate.solid),
      ...kernel.getSolidFaces(cover)
    ]);
    const outputs = new Set(kernel.getSolidFaces(evolution.solid));
    const wall = [...sources].find(
      (face) => kernel.getSurfaceType(face) === 'cylinder'
    );
    expect(wall).toBeDefined();
    expect([...evolution.faces.values()]).toContain(wall);
    for (const [result, source] of evolution.faces) {
      expect(outputs.has(result)).toBe(true);
      expect(sources.has(source)).toBe(true);
      expect(kernel.getSurfaceType(result)).toBe(kernel.getSurfaceType(source));
    }
  });
});

describe('edgeLiesOnFaceCarriers', () => {
  const plane = (
    normal: [number, number, number],
    offset: number
  ): FaceWitnessV1 => ({
    surfaceType: 'plane',
    perimeter: 0,
    centroid: null,
    analytic: {
      kind: 'plane',
      normal: normal.map((component) => component * 1_000_000_000) as [
        number,
        number,
        number
      ],
      offset: offset * 1_000_000
    },
    closure: { u: 'open', v: 'open' }
  });
  const line = (
    from: [number, number, number],
    to: [number, number, number]
  ): EdgeWitnessV1 => ({
    curveType: 'line',
    length: 0,
    closed: false,
    endpoints: [
      from.map((value) => value * 1_000_000) as [number, number, number],
      to.map((value) => value * 1_000_000) as [number, number, number]
    ],
    midpoint: from.map(
      (value, index) => ((value + to[index]!) / 2) * 1_000_000
    ) as [number, number, number]
  });
  const top = plane([0, 0, 1], 5);
  const front = plane([0, 1, 0], 5);

  it('accepts the line where two planes meet and nothing else', () => {
    expect(
      edgeLiesOnFaceCarriers(line([0, 5, 5], [80, 5, 5]), [top, front])
    ).toBe(true);
    // On the top but a millimetre behind the front face.
    expect(
      edgeLiesOnFaceCarriers(line([0, 6, 5], [80, 6, 5]), [top, front])
    ).toBe(false);
    // A flipped normal is the same carrier.
    expect(
      edgeLiesOnFaceCarriers(line([0, 5, 5], [80, 5, 5]), [
        plane([0, 0, -1], -5),
        front
      ])
    ).toBe(true);
  });

  it('accepts a full circle where a bore meets a plane, and nothing near it (#2510)', () => {
    // A Ø6 bore on the vertical axis through (10, 15), meeting z = 5.
    const bore: FaceWitnessV1 = {
      surfaceType: 'cylinder',
      perimeter: 0,
      centroid: null,
      analytic: {
        kind: 'cylinder',
        axis: [0, 0, 1_000_000_000],
        axisFoot: [10_000_000, 15_000_000, 0],
        radius: 3_000_000
      },
      closure: { u: 'closed', v: 'open' }
    };
    const circle = (
      center: [number, number, number],
      radius: number,
      axis: [number, number, number] | null = [0, 0, 1]
    ): EdgeWitnessV1 => ({
      curveType: 'CIRCLE',
      length: Math.round(2 * Math.PI * radius * 1_000_000),
      closed: true,
      center: center.map((value) => value * 1_000_000) as [
        number,
        number,
        number
      ],
      axis: axis
        ? (axis.map((value) => Math.round(value * 1_000_000_000)) as [
            number,
            number,
            number
          ])
        : null
    });
    expect(edgeLiesOnFaceCarriers(circle([10, 15, 5], 3), [top, bore])).toBe(
      true
    );
    // Off the plane, the wrong size, off the bore's axis.
    expect(edgeLiesOnFaceCarriers(circle([10, 15, 6], 3), [top, bore])).toBe(
      false
    );
    expect(edgeLiesOnFaceCarriers(circle([10, 15, 5], 3.5), [top, bore])).toBe(
      false
    );
    expect(edgeLiesOnFaceCarriers(circle([11, 15, 5], 3), [top, bore])).toBe(
      false
    );
    // Tilted: not a cross-section of the bore, nor in the plane.
    const tilt = [0, Math.sin(0.01), Math.cos(0.01)] as [
      number,
      number,
      number
    ];
    expect(edgeLiesOnFaceCarriers(circle([10, 15, 5], 3, tilt), [bore])).toBe(
      false
    );
    // No axis, or not a circle: nothing to check, so it fails closed.
    expect(
      edgeLiesOnFaceCarriers(circle([10, 15, 5], 3, null), [top, bore])
    ).toBe(false);
    expect(
      edgeLiesOnFaceCarriers(
        { ...circle([10, 15, 5], 3), curveType: 'ELLIPSE' },
        [top, bore]
      )
    ).toBe(false);
  });

  it('fails closed for a degenerate circle and for no faces', () => {
    expect(edgeLiesOnFaceCarriers(line([0, 5, 5], [80, 5, 5]), [])).toBe(false);
    expect(
      edgeLiesOnFaceCarriers(
        {
          curveType: 'circle',
          length: 0,
          closed: true,
          center: [0, 0, 5_000_000],
          axis: [0, 0, 1_000_000_000]
        },
        [top]
      )
    ).toBe(false);
  });
});
