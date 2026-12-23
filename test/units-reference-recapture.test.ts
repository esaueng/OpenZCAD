/**
 * I03 stored-unit conversion, phase 4 (plan
 * `docs/plans/i03-stored-unit-conversion-plan.md` §3.2, §3.5): the
 * scaled-witness matcher, the profile matcher, and the pure reference map.
 * The kernel round trip is at the end; the corpus-wide refusal rate is in
 * `test/parity/unit-conversion.spec.ts`.
 */
import { describe, expect, it } from 'vitest';

import {
  addDatumAxis,
  addDatumPoint,
  addPrimitiveFeature,
  addSketchFeature,
  applyReferenceMap,
  chamferEdges,
  convertDocumentUnits,
  createProjectDocument,
  directEditBody,
  extrudeSketch,
  filletEdges,
  findSketch,
  importStepBody,
  listConversionReferenceSites,
  sheetMetalBody
} from '@openzcad/document-core';
import {
  computeSketchProfileAnalysis,
  computeSketchRegions,
  profileContainsPoint,
  type SketchProfile
} from '@openzcad/geometry';
import {
  blendOrientationCorrespondence,
  compareBlendOrientations,
  computeConversionReferenceMap,
  createExactKernelAdapter,
  lineageNameFamily,
  matchScaledProfile,
  matchScaledTopology,
  recaptureWindow,
  scaledWitnessMatches,
  topologyHashOfWitness,
  unitConversionGeometryOracle,
  type SourceTopologyEntity
} from '@openzcad/kernel-adapter/exact';
import {
  loadRemusTranslators,
  RemusKernel
} from '../packages/kernel-adapter/src/remus-runtime';
import { recognizePlanarEmboss } from '../packages/kernel-adapter/src/planar-emboss';
import { referenceRecaptureHooks } from '../packages/kernel-adapter/src/reference-recapture-slot';
import {
  netDistance,
  recordTessellatedBody,
  surfaceNetOf,
  tessellatedFaceDistances
} from '../packages/kernel-adapter/src/units-reference-recapture';
import type {
  BlendEdgeOrientation,
  BlendOrientationReport
} from '../packages/kernel-adapter/src/blend-orientation';
import { letteredHolder } from './support/lettered-holder';
import {
  type ExactDerivedState,
  toFeatureId,
  toUserId,
  type BodyId,
  type EdgeTopology,
  type EdgeTopologyReferenceV5,
  type EdgeWitnessV1,
  type FaceWitnessV1,
  type ParamValue,
  type ProjectDocument,
  type QuantizedTopologyPoint,
  type TopologyReferenceV5
} from '@openzcad/shared';

const QUANTUM = 1e-6;
const MM_TO_INCH = 1 / 25.4;
const INCH_TO_MM = 25.4;

const q = (value: number) => Math.round(value / QUANTUM);
const point = (x: number, y: number, z: number): QuantizedTopologyPoint => [
  q(x),
  q(y),
  q(z)
];

/** A planar face witness for a w × h rectangle at height z, in some unit. */
function planeFace(w: number, h: number, z: number, x = 0): FaceWitnessV1 {
  return {
    surfaceType: 'plane',
    perimeter: q(2 * (w + h)),
    centroid: point(x + w / 2, h / 2, z),
    analytic: { kind: 'plane', normal: [0, 0, 1_000_000_000], offset: q(z) },
    closure: { u: 'open', v: 'open' }
  };
}

function lineEdge(
  a: [number, number, number],
  b: [number, number, number]
): EdgeWitnessV1 {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const ends = [point(...a), point(...b)].sort(
    (left, right) =>
      left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
  );
  return {
    curveType: 'line',
    length: q(length),
    closed: false,
    endpoints: [ends[0]!, ends[1]!],
    midpoint: point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2)
  };
}

const scaled = (
  values: [number, number, number],
  k: number
): [number, number, number] => [values[0] * k, values[1] * k, values[2] * k];

describe('the scaled-witness matcher', () => {
  it('matches the one converted face that is the source scaled by k', () => {
    const source: SourceTopologyEntity = {
      kind: 'face',
      witness: planeFace(40, 20, 8),
      lineage: {
        producingFeatureId: toFeatureId('feat_box'),
        lineageName: 'box.face.z-max'
      }
    };
    const candidates = [
      {
        kind: 'face' as const,
        witness: planeFace(40 * MM_TO_INCH, 20 * MM_TO_INCH, 8 * MM_TO_INCH),
        lineage: source.lineage,
        id: 'top'
      },
      {
        kind: 'face' as const,
        witness: planeFace(40 * MM_TO_INCH, 20 * MM_TO_INCH, 0),
        lineage: {
          producingFeatureId: toFeatureId('feat_box'),
          lineageName: 'box.face.z-min'
        },
        id: 'bottom'
      }
    ];
    const match = matchScaledTopology(source, candidates, MM_TO_INCH);
    expect(match).toMatchObject({
      status: 'matched',
      candidate: { id: 'top' }
    });
  });

  it('refuses two faces closer than the target quantum as ambiguous', () => {
    // Converting inch → mm: two coplanar faces 0.4 µm apart in the inch
    // document are 10 nm apart in mm, within one inch quantum (25.4 nm).
    const source: SourceTopologyEntity = {
      kind: 'face',
      witness: planeFace(1, 1, 0.5)
    };
    const near = 0.5 * INCH_TO_MM;
    const candidates = [
      { kind: 'face' as const, witness: planeFace(25.4, 25.4, near) },
      { kind: 'face' as const, witness: planeFace(25.4, 25.4, near + 1e-8) }
    ];
    expect(matchScaledTopology(source, candidates, INCH_TO_MM)).toEqual({
      status: 'ambiguous',
      count: 2
    });
  });

  it('refuses a missing entity', () => {
    const source: SourceTopologyEntity = {
      kind: 'edge',
      witness: lineEdge([0, 0, 0], [10, 0, 0]),
      lineage: {
        producingFeatureId: toFeatureId('feat_box'),
        lineageName: 'box.edge.0'
      }
    };
    // The right geometry under another name, and the right name elsewhere.
    const candidates = [
      {
        kind: 'edge' as const,
        witness: lineEdge([0, 0, 0], scaled([10, 0, 0], MM_TO_INCH)),
        lineage: {
          producingFeatureId: toFeatureId('feat_box'),
          lineageName: 'box.edge.1'
        }
      },
      {
        kind: 'edge' as const,
        witness: lineEdge([0, 0, 0], scaled([0, 10, 0], MM_TO_INCH)),
        lineage: source.lineage
      }
    ];
    expect(matchScaledTopology(source, candidates, MM_TO_INCH)).toEqual({
      status: 'missing',
      count: 0
    });
  });

  it('matches a legacy hash-only pick on its scaled witness alone, uniquely', () => {
    const source: SourceTopologyEntity = {
      kind: 'edge',
      witness: lineEdge([0, 0, 0], [0, 0, 12])
    };
    const corner = (x: number, y: number) => ({
      kind: 'edge' as const,
      witness: lineEdge(scaled([x, y, 0], 0.1), scaled([x, y, 12], 0.1))
    });
    const candidates = [corner(0, 0), corner(30, 0), corner(0, 20)];
    expect(matchScaledTopology(source, candidates, 0.1)).toMatchObject({
      status: 'matched',
      candidate: candidates[0]
    });
    // A named entity is never taken for an unnamed pick.
    const named = [
      {
        ...candidates[0]!,
        lineage: { producingFeatureId: toFeatureId('f'), lineageName: 'n' }
      }
    ];
    expect(matchScaledTopology(source, named, 0.1).status).toBe('missing');
  });

  it('accepts a scaled witness either side of a cell boundary, within two quanta', () => {
    // 12.7000005 mm sits on a 1e-6 mm cell boundary; whichever way the
    // source rounded, the inch value is then measured and rounded again.
    for (const z of [12.7000005, 12.7000005 + 1e-13, 12.7000005 - 1e-13]) {
      const source = planeFace(4, 4, z);
      const target = planeFace(4 * MM_TO_INCH, 4 * MM_TO_INCH, z * MM_TO_INCH);
      expect(scaledWitnessMatches('face', source, target, MM_TO_INCH)).toBe(
        true
      );
    }
    // Arithmetic scaling misses: the rounded scaled integer is not what the
    // converted build measures, so a scaled hash would not resolve.
    const z = 0.0000005 + 1e-9 * 25.4 * 0.5;
    const remeasured = q(z * INCH_TO_MM);
    const arithmetic = Math.round(q(z) * INCH_TO_MM);
    expect(remeasured).not.toBe(arithmetic);
    expect(Math.abs(remeasured - arithmetic)).toBeLessThanOrEqual(
      recaptureWindow(INCH_TO_MM)
    );
  });

  it('refuses a witness three quanta (of the coarser unit) away', () => {
    const source = planeFace(4, 4, 2);
    const off = planeFace(
      4 * MM_TO_INCH,
      4 * MM_TO_INCH,
      2 * MM_TO_INCH + 3 * QUANTUM
    );
    expect(scaledWitnessMatches('face', source, off, MM_TO_INCH)).toBe(false);
    expect(recaptureWindow(MM_TO_INCH)).toBe(2);
    expect(recaptureWindow(INCH_TO_MM)).toBeCloseTo(50.8, 12);
  });

  it('compares open edge endpoints as an unordered pair', () => {
    // Endpoints tie on x and y; scaling a 1e-13 difference can reorder them.
    const source = lineEdge([1, 1, 0], [1, 1, 5]);
    const straight = lineEdge([0.1, 0.1, 0], [0.1, 0.1, 0.5]);
    if (straight.closed) throw new Error('expected an open edge');
    const target: EdgeWitnessV1 = {
      ...straight,
      endpoints: [straight.endpoints[1], straight.endpoints[0]]
    };
    expect(scaledWitnessMatches('edge', source, target, 0.1)).toBe(true);
  });

  it('reduces embedded imported-STEP names to their family', () => {
    expect(
      lineageNameFamily('boolean.face.target.import.step.face.0a1b2c3d')
    ).toBe('boolean.face.target.import.step.face.*');
    expect(lineageNameFamily('box.face.z-max')).toBe('box.face.z-max');
  });
});

function profilesOf(
  circles: { id: string; x: number; y: number; r: number }[]
): SketchProfile[] {
  return computeSketchProfileAnalysis(
    circles.map((circle) => ({
      id: circle.id,
      data: {
        objectKind: 'circle',
        centerX: circle.x,
        centerY: circle.y,
        radius: circle.r
      }
    })),
    (value) => Number(value)
  ).profiles;
}

describe('the scaled-profile matcher (regionFingerprint, profileId)', () => {
  const source = profilesOf([
    { id: 'a', x: 0, y: 0, r: 10 },
    { id: 'b', x: 40, y: 0, r: 5 }
  ]);
  const record = (profile: SketchProfile) => ({
    sourceEntityIds: [...profile.sourceEntityIds].sort().join('|'),
    area: profile.area,
    samplePoint: profile.samplePoint,
    outline: Boolean(profile.outline)
  });

  it('matches the scaled region and re-captures its new fingerprint and id', () => {
    const k = MM_TO_INCH;
    const converted = profilesOf([
      { id: 'a', x: 0, y: 0, r: 10 * k },
      { id: 'b', x: 40 * k, y: 0, r: 5 * k }
    ]);
    const big = source.find((profile) =>
      profile.sourceEntityIds.includes('a')
    )!;
    const match = matchScaledProfile(record(big), converted, k);
    expect(match.status).toBe('matched');
    const chosen = (match as { candidate: SketchProfile }).candidate;
    expect(chosen.sourceEntityIds).toEqual(['a']);
    // The identity hashes change with the unit: re-captured, not scaled.
    expect(chosen.regionFingerprint).not.toBe(big.regionFingerprint);
    expect(chosen.profileId).not.toBe(big.profileId);
  });

  it('refuses a region whose scaled area does not match', () => {
    const converted = profilesOf([
      { id: 'a', x: 0, y: 0, r: 10 * MM_TO_INCH * 1.001 }
    ]);
    const big = source.find((profile) =>
      profile.sourceEntityIds.includes('a')
    )!;
    expect(matchScaledProfile(record(big), converted, MM_TO_INCH).status).toBe(
      'missing'
    );
  });
});

// ---------------------------------------------------------------------------
// The pure map
// ---------------------------------------------------------------------------

function edgeReference(
  witness: EdgeWitnessV1,
  lineageName = 'box.edge.0'
): EdgeTopologyReferenceV5 {
  return {
    kind: 'edge',
    producingFeatureId: toFeatureId('feat_box'),
    lineageName,
    currentHash: topologyHashOfWitness('edge', witness),
    witnessVersion: 1,
    witness
  };
}

function documentWithFillet(
  references: EdgeTopologyReferenceV5[],
  extra: Record<string, unknown> = {}
): ProjectDocument {
  return {
    units: 'mm',
    nodes: {
      feat_fillet: {
        id: 'feat_fillet',
        parentId: null,
        revisionId: null,
        name: 'Fillet 1',
        kind: 'feature',
        featureId: 'feat_fillet',
        featureKind: 'fillet',
        data: {
          featureKind: 'fillet',
          targetBodyId: 'body_box',
          radius: 2,
          edgeHashes: references.map((reference) => reference.currentHash),
          edgeReferences: references,
          ...extra
        }
      }
    }
  } as unknown as ProjectDocument;
}

describe('listConversionReferenceSites and applyReferenceMap', () => {
  const old = edgeReference(lineEdge([0, 0, 0], [10, 0, 0]));
  const next = edgeReference(lineEdge([0, 0, 0], [10 * MM_TO_INCH, 0, 0]));

  it('names every stored identity by JSON pointer', () => {
    const sites = listConversionReferenceSites(documentWithFillet([old]));
    expect(sites.map(({ kind, pointer }) => ({ kind, pointer }))).toEqual([
      { kind: 'hash', pointer: '/nodes/feat_fillet/data/edgeHashes/0' },
      { kind: 'topology', pointer: '/nodes/feat_fillet/data/edgeReferences/0' }
    ]);
  });

  it('applies a complete map without mutating its input', () => {
    const document = documentWithFillet([old]);
    const before = structuredClone(document);
    const result = applyReferenceMap(document, {
      '/nodes/feat_fillet/data/edgeHashes/0': next.currentHash,
      '/nodes/feat_fillet/data/edgeReferences/0': next
    });
    expect(result.ok).toBe(true);
    const data = (result as { document: ProjectDocument }).document.nodes
      .feat_fillet as unknown as {
      data: { edgeHashes: number[]; edgeReferences: TopologyReferenceV5[] };
    };
    expect(data.data.edgeHashes).toEqual([next.currentHash]);
    expect(data.data.edgeReferences).toEqual([next]);
    expect(document).toEqual(before);
  });

  it('refuses a map that misses a site, names an unknown one, or mistypes one', () => {
    const document = documentWithFillet([old]);
    // A reference object where a hash belongs.
    const wrongType: number | TopologyReferenceV5 = next;
    const result = applyReferenceMap(document, {
      '/nodes/feat_fillet/data/edgeHashes/0': wrongType,
      '/nodes/feat_fillet/data/radius': 3
    });
    expect(result.ok).toBe(false);
    expect(
      (
        result as { refusals: { code: string; pointer: string }[] }
      ).refusals.map(({ code, pointer }) => `${code} ${pointer}`)
    ).toEqual([
      'unknown-site /nodes/feat_fillet/data/radius',
      'wrong-type /nodes/feat_fillet/data/edgeHashes/0',
      'missing-site /nodes/feat_fillet/data/edgeReferences/0'
    ]);
  });

  it('refuses an edge reference whose witness does not hash to its currentHash', () => {
    const document = documentWithFillet([old]);
    const result = applyReferenceMap(document, {
      '/nodes/feat_fillet/data/edgeHashes/0': next.currentHash,
      '/nodes/feat_fillet/data/edgeReferences/0': {
        ...next,
        currentHash: next.currentHash + 1
      }
    });
    expect(result).toMatchObject({
      ok: false,
      refusals: [{ code: 'invalid-reference' }]
    });
  });
});

// ---------------------------------------------------------------------------
// Through the kernel
// ---------------------------------------------------------------------------

/**
 * A box whose twelve edges are filleted by v5 reference, then its top face
 * offset by v5 reference: the corpus holds few v5 picks, this holds 13 of
 * each kind of site. Its height sits on a 1e-6 mm cell boundary.
 */
async function filletedBox(): Promise<ProjectDocument> {
  const adapter = await createExactKernelAdapter();
  try {
    const base = addPrimitiveFeature(
      createProjectDocument('Re-capture box', toUserId('user_recapture')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 12.7000005, depth: 10 }
      }
    );
    const bodyId = base.bodyOrder[0]!;
    const first = await adapter.syncDocument(base);
    const edges = (
      first.bodyRepresentations[bodyId]?.topology?.edges ?? []
    ).filter((edge) => edge.displayRole !== 'seam' && edge.reference);
    expect(edges).toHaveLength(12);
    const filleted = filletEdges(base, {
      name: 'Blend all edges',
      targetBodyId: bodyId,
      edgeHashes: edges.map((edge) => edge.hash),
      edgeReferences: edges.map((edge) => edge.reference!),
      size: 1.5
    });
    const second = await adapter.syncDocument(filleted.document);
    expect(second.warnings).toEqual([]);
    const top = (
      second.bodyRepresentations[filleted.bodyId]?.topology?.faces ?? []
    ).find(
      (face) =>
        face.reference?.lineageName === 'modifier.box.face.z-max' &&
        face.geometry?.normal !== undefined
    )!;
    expect(top).toBeDefined();
    const edited = directEditBody(filleted.document, {
      name: 'Raise top',
      targetBodyId: filleted.bodyId,
      operation: {
        kind: 'offset-face',
        faceHash: top.hash,
        faceReference: top.reference!,
        sourceSurfaceType: 'plane',
        sourceArea: top.geometry!.area,
        sourceCenter: top.geometry!.center,
        sourceNormal: top.geometry!.normal!,
        offset: 5
      }
    }).document;
    expect((await adapter.syncDocument(edited)).warnings).toEqual([]);
    return edited;
  } finally {
    adapter.dispose();
  }
}

describe('computeConversionReferenceMap', { timeout: 120_000 }, () => {
  it('refuses metre documents before building', async () => {
    const document = { units: 'm' } as ProjectDocument;
    const result = await computeConversionReferenceMap(document, {
      units: 'mm'
    } as ProjectDocument);
    expect(result).toMatchObject({
      ok: false,
      refusals: [{ code: 'unsupported-unit' }]
    });
  });

  it('re-captures v5 edge and face references, verified by rebuild, and round-trips', async () => {
    const source = await filletedBox();
    const sites = listConversionReferenceSites(source);
    expect(sites.filter((site) => site.kind === 'topology')).toHaveLength(13);
    expect(sites.filter((site) => site.kind === 'hash')).toHaveLength(13);

    const there = convertDocumentUnits(source, 'inch');
    expect(there.ok).toBe(true);
    if (!there.ok) return;
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok ? [] : result.refusals).toEqual([]);
    if (!result.ok) return;
    expect(Object.keys(result.references)).toHaveLength(26);
    for (const site of listConversionReferenceSites(result.document)) {
      // Every identity changed, and each v5 reference's hash is its own
      // re-measured witness's hash, with the same name.
      const before = sites.find((other) => other.pointer === site.pointer)!;
      if (site.kind === 'topology' && before.kind === 'topology') {
        expect(site.reference.currentHash).not.toBe(
          before.reference.currentHash
        );
        expect(site.reference.lineageName).toBe(before.reference.lineageName);
        expect(site.reference.currentHash).toBe(
          site.reference.kind === 'edge'
            ? topologyHashOfWitness('edge', site.reference.witness)
            : topologyHashOfWitness('face', site.reference.witness)
        );
      }
    }
    expect(result.report.geometry.bodies).toBeGreaterThan(0);

    const back = convertDocumentUnits(result.document, 'mm');
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const returned = await computeConversionReferenceMap(
      result.document,
      back.document
    );
    expect(returned.ok ? [] : returned.refusals).toEqual([]);
    if (!returned.ok) return;
    // Witness hashes match the original after the round trip (plan §6).
    expect(listConversionReferenceSites(returned.document)).toEqual(sites);
  });

  it('refuses a stored reference the source build never resolves, naming it', async () => {
    const source = await filletedBox();
    const there = convertDocumentUnits(source, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    // Suppress the offset edit: its face reference is then never looked up.
    const suppress = (document: ProjectDocument) => {
      const next = structuredClone(document);
      for (const node of Object.values(next.nodes))
        if (node.kind === 'feature' && node.name === 'Raise top')
          node.metadata = { ...node.metadata, suppressed: true };
      return next;
    };
    const result = await computeConversionReferenceMap(
      suppress(source),
      suppress(there.document)
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.refusals.map(({ code, subject, field }) => ({
        code,
        subject: subject.replace(/ \(.*\)$/, ''),
        field
      }))
    ).toEqual([
      {
        code: 'source-unresolved',
        subject: 'Raise top',
        field: 'operation.faceHash'
      },
      {
        code: 'source-unresolved',
        subject: 'Raise top',
        field: 'operation.faceReference'
      }
    ]);
  });
});

// ---------------------------------------------------------------------------
// Review regressions (PR #1977)
// ---------------------------------------------------------------------------

async function buildOnce(
  document: ProjectDocument
): Promise<ExactDerivedState> {
  const adapter = await createExactKernelAdapter();
  try {
    return await adapter.syncDocument(document);
  } finally {
    adapter.dispose();
  }
}

/**
 * A pad whose left side runs from (0, 10, 0) to (0.000002, 0, 0) mm. In mm
 * the first point is witness end 0 (x 0 < 2 quanta); in inches both x
 * coordinates quantize to 0, so end 0 becomes the second point (y sorts).
 */
async function nearTiePad(): Promise<{
  document: ProjectDocument;
  bodyId: BodyId;
  edge: EdgeTopologyReferenceV5;
}> {
  const lines = [
    [0, 10, 0.000002, 0],
    [0.000002, 0, 20, 0],
    [20, 0, 20, 10],
    [20, 10, 0, 10]
  ] as const;
  const sketched = addSketchFeature(
    createProjectDocument('Near tie', toUserId('user_recapture')),
    {
      name: 'Profile',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: lines.map(([x1, y1, x2, y2]) => ({
        objectKind: 'line' as const,
        x1,
        y1,
        x2,
        y2
      }))
    }
  );
  const objectIds = [
    ...(findSketch(sketched.document, sketched.sketchId)?.objectIds ?? [])
  ];
  const { document, bodyId } = extrudeSketch(sketched.document, {
    name: 'Pad',
    sketchId: sketched.sketchId,
    distance: 5,
    profiles: [{ all: true, sourceEntityIds: objectIds }]
  });
  const derived = await buildOnce(document);
  expect(derived.warnings).toEqual([]);
  const edge = derived.bodyRepresentations[bodyId]?.topology?.edges.find(
    (candidate) => {
      const witness = candidate.reference?.witness;
      return (
        witness !== undefined &&
        !witness.closed &&
        JSON.stringify(witness.endpoints) ===
          JSON.stringify([
            [0, 10_000_000, 0],
            [2, 0, 0]
          ])
      );
    }
  )?.reference;
  if (!edge) throw new Error('The near-tie edge was not built.');
  return { document, bodyId, edge };
}

describe('re-capture review regressions', { timeout: 180_000 }, () => {
  it('remaps a datum vertex end when the converted witness orders the ends the other way', async () => {
    const { document: pad, bodyId, edge } = await nearTiePad();
    const { document: source, featureId } = addDatumPoint(pad, {
      name: 'Corner',
      definition: {
        kind: 'offset',
        from: { type: 'edge-vertex', bodyId, edgeReference: edge, end: 0 },
        offset: { x: 0, y: 0, z: 0 }
      }
    });
    const before = await buildOnce(source);
    expect(before.datumPoints?.[featureId]).toEqual({ x: 0, y: 10, z: 0 });

    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok ? [] : result.refusals).toEqual([]);
    if (!result.ok) return;
    const node = Object.values(result.document.nodes).find(
      (candidate) =>
        candidate.kind === 'feature' && candidate.featureId === featureId
    ) as unknown as {
      data: { definition: { from: { end: 0 | 1 } } };
    };
    expect(node.data.definition.from.end).toBe(1);
    const after = await buildOnce(result.document);
    const point = after.datumPoints?.[featureId];
    expect(point?.x).toBeCloseTo(0, 9);
    expect(point?.y).toBeCloseTo(10 / 25.4, 9);
    expect(point?.z).toBeCloseTo(0, 9);
    expect(result.report.geometry.datums).toBe(1);
  });

  it('refuses an edge whose end order is significant when the ends swap', async () => {
    const { document: pad, bodyId, edge } = await nearTiePad();
    const source = addDatumAxis(pad, {
      name: 'Side axis',
      definition: {
        kind: 'edge',
        source: { type: 'edge', bodyId, edgeReference: edge }
      }
    }).document;
    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.refusals.map(({ code, subject, field }) => ({
        code,
        subject: subject.replace(/ \(.*\)$/, ''),
        field
      }))
    ).toEqual([
      {
        code: 'endpoint-order',
        subject: 'Side axis',
        field: 'definition.source.edgeReference'
      }
    ]);
  });

  it('the geometry oracle refuses a datum that moved, even when every body matches', () => {
    const empty = (point: { x: number; y: number; z: number }) =>
      ({
        bodyRepresentations: {},
        exportableBodyIds: [],
        warnings: [],
        datumPoints: { feat_point: point }
      }) as unknown as ExactDerivedState;
    const k = MM_TO_INCH;
    const same = unitConversionGeometryOracle(
      empty({ x: 0, y: 10, z: 0 }),
      empty({ x: 0, y: 10 * k, z: 0 }),
      k
    );
    const moved = unitConversionGeometryOracle(
      empty({ x: 0, y: 10, z: 0 }),
      empty({ x: 0.000002 * k, y: 0, z: 0 }),
      k
    );
    expect(moved.refusals.map(({ code, field }) => `${code} ${field}`)).toEqual(
      ['geometry-mismatch datumPoints.y']
    );
    expect(same.refusals).toEqual([]);
    expect(same.stats.datums).toBe(1);
  });

  /**
   * Two inch boxes whose +Y faces sit at 1.0000001 and 1.0000004 in: one
   * legacy fingerprint in inches, two in millimetres. Each is offset by a
   * hash-only pick.
   */
  async function twinBoxes(): Promise<ProjectDocument> {
    let document = createProjectDocument(
      'Twins',
      toUserId('user_recapture'),
      'inch'
    );
    for (const [name, height] of [
      ['A', 1.0000001],
      ['B', 1.0000004]
    ] as const)
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 2, height, depth: 1 }
      });
    const built = await buildOnce(document);
    const tops = document.bodyOrder.map((bodyId) =>
      built.bodyRepresentations[bodyId]!.topology!.faces.find(
        (face) => face.geometry?.normal?.y === 1
      )!
    );
    // The shared legacy fingerprint the review describes.
    expect(tops[0]!.hash).toBe(tops[1]!.hash);
    document.bodyOrder.forEach((bodyId, index) => {
      const top = tops[index]!;
      document = directEditBody(document, {
        name: `Raise ${index === 0 ? 'A' : 'B'}`,
        targetBodyId: bodyId,
        operation: {
          kind: 'offset-face',
          faceHash: top.hash,
          sourceSurfaceType: 'plane',
          sourceArea: top.geometry!.area,
          sourceCenter: top.geometry!.center,
          sourceNormal: top.geometry!.normal!,
          offset: 0.5
        }
      }).document;
    });
    expect((await buildOnce(document)).warnings).toEqual([]);
    return document;
  }

  const suppressing = (name: string, document: ProjectDocument) => {
    const next = structuredClone(document);
    for (const node of Object.values(next.nodes))
      if (node.kind === 'feature' && node.name === name)
        node.metadata = { ...node.metadata, suppressed: true };
    return next;
  };

  it('never lets one feature’s lookup stand in for a suppressed feature’s identical hash', async () => {
    const source = suppressing('Raise B', await twinBoxes());
    const there = convertDocumentUnits(source, 'mm');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.refusals.map(({ code, subject, field }) => ({
        code,
        subject: subject.replace(/ \(.*\)$/, ''),
        field
      }))
    ).toEqual([
      {
        code: 'source-unresolved',
        subject: 'Raise B',
        field: 'operation.faceHash'
      }
    ]);
  });

  it('re-captures two features’ identical hashes each from its own lookup', async () => {
    const source = await twinBoxes();
    const there = convertDocumentUnits(source, 'mm');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok ? [] : result.refusals).toEqual([]);
    if (!result.ok) return;
    const hashes = listConversionReferenceSites(result.document).map(
      (site) => site.kind === 'hash' && site.hash
    );
    expect(hashes).toHaveLength(2);
    expect(new Set(hashes).size).toBe(2);
    expect((await buildOnce(result.document)).warnings).toEqual([]);
  });

  it('refuses imported raised lettering by name (a known limitation)', async () => {
    const kernel = new RemusKernel();
    const io = await loadRemusTranslators();
    let source: ProjectDocument;
    try {
      const step = io.exportStep(
        kernel.serializeSolids(Uint32Array.of(letteredHolder(kernel)))
      );
      const solids = kernel.deserializeSolids(io.importStep(step));
      const selection = recognizePlanarEmboss(kernel, solids[0]!);
      if (!selection) throw new Error('The lettering must be recognized.');
      source = importStepBody(
        createProjectDocument('Lettering', toUserId('user_recapture')),
        {
          name: 'Text',
          artifactId: 'public-generated-lettering',
          sourceName: 'public-generated-lettering.step',
          stepText: new TextDecoder().decode(step),
          planarEmboss: { part: 'text', selection }
        }
      ).document;
    } finally {
      kernel.free();
    }
    expect((await buildOnce(source)).warnings).toEqual([]);
    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The lettering check compares its whole measured selection (hashes,
    // tidied depth and bounds) as one serialized key, never through a
    // re-capture hook, so its hashes are never looked up. Fails closed.
    expect(
      [
        ...new Set(
          result.refusals.map(
            ({ code, field }) => `${code} ${field?.replace(/\.\d+$/, '')}`
          )
        )
      ].sort()
    ).toEqual([
      'source-unresolved planarEmboss.selection.capFaceHashes',
      'source-unresolved planarEmboss.selection.supportFaceHash'
    ]);
  });

  it('returns busy, not a rejected promise, to a second call in the same tick', async () => {
    const source = await filletedBox();
    const there = convertDocumentUnits(source, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    const [first, second] = await Promise.all([
      computeConversionReferenceMap(source, there.document),
      computeConversionReferenceMap(source, there.document)
    ]);
    expect(first.ok ? [] : first.refusals).toEqual([]);
    expect(second).toMatchObject({
      ok: false,
      refusals: [{ code: 'busy' }]
    });
  });
});

/**
 * Review of PR 1977: an asymmetric blend reads the kernel's native edge
 * direction or face order, which a witness match cannot see.
 */
describe('native blend orientation', { timeout: 180_000 }, () => {
  const k = MM_TO_INCH;
  const pt = (x: number, y: number, z: number) => [x, y, z] as const;
  const edge = (
    samples: (readonly [number, number, number])[],
    faces: FaceWitnessV1[]
  ): BlendEdgeOrientation => ({
    samples: samples as unknown as BlendEdgeOrientation['samples'],
    faces
  });
  const sourceEdge = edge(
    [pt(0, 0, 0), pt(10, 0, 0), pt(30, 0, 0), pt(40, 0, 0)],
    [planeFace(40, 10, 0), planeFace(40, 12, 10)]
  );
  const scaledEdge = (order: 'same' | 'reversed' | 'faces') => {
    const samples = sourceEdge.samples.map((sample) => scaled([...sample], k));
    const faces = [
      planeFace(40 * k, 10 * k, 0),
      planeFace(40 * k, 12 * k, 10 * k)
    ];
    return edge(
      order === 'reversed' ? samples.reverse() : samples,
      order === 'faces' ? faces.reverse() : faces
    );
  };

  it('tells a kept, reversed and face-swapped edge apart', () => {
    expect(
      blendOrientationCorrespondence(sourceEdge, scaledEdge('same'), k)
    ).toBe('same');
    expect(
      blendOrientationCorrespondence(sourceEdge, scaledEdge('reversed'), k)
    ).toBe('reversed');
    expect(
      blendOrientationCorrespondence(sourceEdge, scaledEdge('faces'), k)
    ).toBe('reversed');
    // A closed edge's start and end coincide; its curve samples still decide.
    const loop = edge(
      [pt(1, 0, 0), pt(0, 1, 0), pt(0, -1, 0), pt(1, 0, 0)],
      [planeFace(2, 2, 0)]
    );
    const flipped = edge(
      [pt(k, 0, 0), pt(0, -k, 0), pt(0, k, 0), pt(k, 0, 0)],
      [planeFace(2 * k, 2 * k, 0)]
    );
    expect(blendOrientationCorrespondence(loop, flipped, k)).toBe('reversed');
  });

  it('refuses a blend whose edge set changed, by feature', () => {
    const refusals = compareBlendOrientations(
      new Map([
        ['feat_a', [{ label: 'selection', reads: 'r', edges: [sourceEdge] }]]
      ]),
      new Map(),
      k,
      (feature) => `Fillet (${feature})`,
      'converted'
    );
    expect(refusals.map(({ code, subject }) => `${code} ${subject}`)).toEqual([
      'blend-orientation Fillet (feat_a)'
    ]);
  });

  /** One box edge blended by `blend`, in millimetres. */
  async function blendedBox(
    blend: (
      document: ProjectDocument,
      input: {
        name: string;
        targetBodyId: BodyId;
        edgeHashes: number[];
        edgeReferences: EdgeTopologyReferenceV5[];
      },
      picked: EdgeTopology
    ) => ProjectDocument
  ): Promise<ProjectDocument> {
    const base = addPrimitiveFeature(
      createProjectDocument('Blend orientation', toUserId('user_recapture')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 12, depth: 10 }
      }
    );
    const bodyId = base.bodyOrder[0]!;
    const built = await buildOnce(base);
    const picked = (built.bodyRepresentations[bodyId]?.topology?.edges ?? [])
      .filter((candidate) => candidate.displayRole !== 'seam')
      .find((candidate) => candidate.reference)!;
    const document = blend(
      base,
      {
        name: 'Blend',
        targetBodyId: bodyId,
        edgeHashes: [picked.hash],
        edgeReferences: [picked.reference!]
      },
      picked
    );
    expect((await buildOnce(document)).warnings).toEqual([]);
    return document;
  }

  const variableFillet = () =>
    blendedBox(
      (document, input) =>
        filletEdges(document, { ...input, size: 1, endRadius: 3 }).document
    );
  /** Whether the kernel draws `edge` from its witness end 0 to end 1. */
  const runOf = (edge: EdgeTopology): boolean => {
    const witness = edge.reference!.witness;
    if (witness.closed) throw new Error('Expected an open edge.');
    const far = edge.points.slice(-3);
    const near = (end: 0 | 1) => {
      const [x, y, z] = witness.endpoints[end].map((value) => value * 1e-6);
      return Math.hypot(far[0]! - x!, far[1]! - y!, far[2]! - z!);
    };
    return near(1) < near(0);
  };
  /** M03 (v151): a radius set at each corner of the edge, not start → end. */
  const perCornerFillet = () =>
    blendedBox(
      (document, input, picked) =>
        filletEdges(document, {
          ...input,
          size: 1,
          endRadius: 1,
          radiusLaw: 'linear',
          vertexRadii: [
            { edge: 0, end: 0, radius: 1.5 },
            { edge: 0, end: 1, radius: 3.5 }
          ],
          edgeRuns: [runOf(picked)]
        }).document
    );
  const twoDistanceChamfer = () =>
    blendedBox(
      (document, input) =>
        chamferEdges(document, { ...input, size: 1, distance2: 2.5 }).document
    );

  /**
   * Cold adapters for the three re-capture builds; build `which` (2: the
   * converted build, 3: the verification build) reports every blend edge
   * through `mutate`, as a kernel that rebuilt it the other way would.
   */
  function reorienting(
    which: number,
    mutate: (edge: BlendEdgeOrientation) => BlendEdgeOrientation
  ) {
    let builds = 0;
    return async () => {
      const real = await createExactKernelAdapter({
        historyCheckpointLimit: 0,
        importedStepCacheBytes: 0,
        importedMeshCacheBytes: 0,
        measuredShapeCacheBytes: 0
      });
      builds += 1;
      if (builds !== which) return real;
      const syncDocument = real.syncDocument.bind(real);
      real.syncDocument = async (document) => {
        const hooks = referenceRecaptureHooks();
        const note = hooks?.noteBlendOrientation;
        if (hooks && note)
          hooks.noteBlendOrientation = (report: BlendOrientationReport) =>
            note.call(hooks, { ...report, edges: report.edges.map(mutate) });
        return syncDocument(document);
      };
      return real;
    };
  }
  const reverse = (edge: BlendEdgeOrientation): BlendEdgeOrientation => ({
    ...edge,
    samples: [...edge.samples].reverse() as never
  });
  const swapFaces = (edge: BlendEdgeOrientation): BlendEdgeOrientation => ({
    ...edge,
    faces: [...edge.faces].reverse()
  });
  const codes = (
    result: Awaited<ReturnType<typeof computeConversionReferenceMap>>
  ) =>
    result.ok
      ? []
      : result.refusals.map(
          ({ code, subject, field }) =>
            `${code} ${subject.replace(/ \(.*\)$/, '')} ${field}`
        );

  it('re-captures a two-distance chamfer whose edges keep their direction', async () => {
    const source = await twoDistanceChamfer();
    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(codes(result)).toEqual([]);
    expect(result.ok && result.report.geometry.faces).toBeGreaterThan(0);
  });

  it('re-captures a variable fillet, matching its B-spline face by surface and trim', async () => {
    // The blend face is a B-spline whose area the kernel integrates over a
    // tessellation at a deflection fixed in model units, so the area itself
    // differs between the builds (about 0.5% in inches); the surface does
    // not, and the oracle compares that instead.
    const source = await variableFillet();
    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document);
    expect(codes(result)).toEqual([]);
    expect(result.ok && result.report.geometry.sampledFaces).toBe(1);
  });

  for (const unit of ['inch', 'cm'] as const)
    it(`re-captures a fillet with a radius at each corner into ${unit}`, async () => {
      const source = await perCornerFillet();
      const there = convertDocumentUnits(source, unit);
      if (!there.ok) throw new Error('conversion refused');
      const result = await computeConversionReferenceMap(
        source,
        there.document
      );
      expect(codes(result)).toEqual([]);
      if (!result.ok) return;
      expect(result.report.geometry.sampledFaces).toBe(1);
      expect(result.report.geometry.faces).toBeGreaterThan(1);
      const converted = (await buildOnce(result.document)).bodyRepresentations;
      const before = (await buildOnce(source)).bodyRepresentations;
      const k = result.report.factor;
      for (const [id, body] of Object.entries(before))
        expect(converted[id as BodyId]!.volume).toBeCloseTo(
          body.volume * k ** 3,
          9
        );
    });

  /**
   * A one-body build whose faces are `[class, area, centre x, exact]` in
   * millimetres, scaled to `unit` millimetres per unit. A B-spline face
   * measures a different area in each unit, as the kernel's does.
   */
  const tessellatedBody = (
    unit: number,
    faces: [string, number, number, boolean][]
  ): ExactDerivedState =>
    ({
      bodyRepresentations: {
        ['body_a' as BodyId]: {
          bodyId: 'body_a' as BodyId,
          name: 'Block',
          source: 'primitive',
          mesh: { kind: 'mesh', vertices: [], indices: [] },
          faceCount: faces.length,
          color: '#888888',
          exportableStep: true,
          consumed: false,
          volume: 10 * unit ** 3,
          bbox: {
            min: { x: 0, y: 0, z: 0 },
            max: { x: 4 * unit, y: 1 * unit, z: 1 * unit }
          },
          topology: {
            faces: faces.map(([surfaceType, area, center, exact]) => ({
              hash: 0,
              topologyId: 'face:0',
              triangleStart: 0,
              triangleCount: 0,
              geometry: {
                surfaceType,
                area: (exact || unit === 1 ? area : area * 0.92) * unit ** 2,
                ...(exact ? { areaProvenance: 'exact' as const } : {}),
                center: { x: center * unit, y: 0, z: 0 }
              }
            })),
            edges: []
          }
        }
      },
      exportableBodyIds: ['body_a' as BodyId],
      warnings: []
    }) as unknown as ExactDerivedState;
  const evidenceOf = (rows: [number, [number, number][]][]) =>
    new Map([
      ['body_a' as BodyId, new Map(rows.map(([i, row]) => [i, new Map(row)]))]
    ]);

  it('the geometry oracle matches a tessellated face by its surface, not its area', () => {
    const faces: [string, number, number, boolean][] = [
      ['plane', 4, 2, true],
      ['bspline', 125.46, 1, false]
    ];
    const k = 1 / 25.4;
    const fields = (distance?: number) =>
      unitConversionGeometryOracle(
        tessellatedBody(1, faces),
        tessellatedBody(k, faces),
        k,
        distance === undefined ? undefined : evidenceOf([[1, [[1, distance]]]])
      ).refusals.map((refusal) => refusal.field);
    // No evidence: refused by name, never compared by area instead.
    expect(fields()).toEqual(['tessellatedFaces']);
    expect(fields(1e-14)).toEqual([]);
    // Past the box's kernel tolerance, both sides of the pair refuse.
    expect(fields(1e-4)).toEqual(['faces.1', 'convertedFaces.1']);
    expect(fields(Infinity)).toEqual(['faces.1', 'convertedFaces.1']);
  });

  it('the geometry oracle refuses two tessellated faces matching one converted face', () => {
    // Review: two source B-spline faces at one centre, of different areas,
    // both lying on converted face 1; converted face 2 is left unclaimed.
    // Their areas no longer tell them apart, so the pairing must be one to
    // one.
    const faces: [string, number, number, boolean][] = [
      ['plane', 4, 2, true],
      ['bspline', 10, 1, false],
      ['bspline', 20, 1, false]
    ];
    const k = 0.1;
    const result = unitConversionGeometryOracle(
      tessellatedBody(1, faces),
      tessellatedBody(k, faces),
      k,
      evidenceOf([
        [
          1,
          [
            [1, 0],
            [2, Infinity]
          ]
        ],
        [
          2,
          [
            [1, 0],
            [2, Infinity]
          ]
        ]
      ])
    );
    expect(result.refusals.map((refusal) => refusal.field)).toEqual([
      'convertedFaces.1',
      'convertedFaces.2'
    ]);
    // Paired one to one, the same faces pass.
    expect(
      unitConversionGeometryOracle(
        tessellatedBody(1, faces),
        tessellatedBody(k, faces),
        k,
        evidenceOf([
          [
            1,
            [
              [1, 0],
              [2, Infinity]
            ]
          ],
          [
            2,
            [
              [1, Infinity],
              [2, 0]
            ]
          ]
        ])
      ).refusals
    ).toEqual([]);
  });

  /**
   * Kernel-backed: a 40 × 12 × 10 box with one edge filleted `start` →
   * `end` (and an interior station), built in mm and, scaled, in the
   * target unit, compared the way the verification build compares them.
   */
  function blendDistance(
    k: number,
    converted: { start: number; end: number; mid?: number },
    source: { start: number; end: number; mid?: number } = {
      start: 1.5,
      end: 3.5,
      mid: 2.5
    }
  ): number {
    const build = (
      kernel: RemusKernel,
      scale: number,
      radii: { start: number; end: number; mid?: number }
    ) => {
      const box = kernel.makeBox(40 * scale, 12 * scale, 10 * scale);
      const edge = Array.from(kernel.getSolidEdges(box)).find((candidate) => {
        const ends = Array.from(kernel.getEdgeVertices(candidate));
        return [1, 2, 4, 5].every((axis) => Math.abs(ends[axis]!) < 1e-9);
      })!;
      return kernel.filletVariable(
        box,
        JSON.stringify([
          {
            edge,
            law: 'linear',
            start: radii.start * scale,
            end: radii.end * scale,
            ...(radii.mid === undefined
              ? {}
              : { stations: [{ at: 0.5, radius: radii.mid * scale }] })
          }
        ])
      );
    };
    const sourceKernel = new RemusKernel();
    const targetKernel = new RemusKernel();
    try {
      const solid = build(sourceKernel, 1, source);
      const record = recordTessellatedBody(
        sourceKernel,
        [solid],
        Array.from(sourceKernel.getSolidFaces(solid))
      );
      if (!record || 'failure' in record) throw new Error('Not recorded.');
      expect(record.faces.filter((face) => face.tessellated)).toHaveLength(1);
      const target = build(targetKernel, k, converted);
      const distances = tessellatedFaceDistances(
        targetKernel,
        [target],
        Array.from(targetKernel.getSolidFaces(target)),
        record,
        k
      );
      if ('failure' in distances) throw new Error(distances.failure);
      const [row] = [...distances.values()];
      expect(row!.size).toBe(1);
      return [...row!.values()][0]!;
    } finally {
      sourceKernel.free();
      targetKernel.free();
    }
  }

  for (const [unit, k] of [
    ['inch', 1 / 25.4],
    ['cm', 0.1]
  ] as const) {
    it(`the kernel comparison accepts the same blend face built in ${unit}`, () => {
      // Within the 1e-6 model-unit tolerance; pointToFaceDistance itself
      // resolves to about 1e-7.
      expect(blendDistance(k, { start: 1.5, end: 3.5, mid: 2.5 })).toBeLessThan(
        1e-6
      );
    });
    it(`the kernel comparison refuses one end radius 1% off in ${unit}`, () => {
      expect(
        blendDistance(k, { start: 1.5, end: 3.5 * 1.01, mid: 2.5 })
      ).toBeGreaterThan(1e-4);
    });
    it(`the kernel comparison refuses an interior radius 1% off in ${unit}`, () => {
      // The ends, and so the face's vertices, are unchanged: only the
      // surface between them differs.
      expect(
        blendDistance(k, { start: 1.5, end: 3.5, mid: 2.5 * 1.01 })
      ).toBeGreaterThan(1e-4);
    });
  }

  for (const [method, why] of [
    ['serializeSolids', 'the source build could not save the body'],
    [
      'deserializeSolids',
      'the verification build could not load the source body'
    ]
  ] as const)
    it(`refuses a fillet whose surfaces cannot be compared (${method} fails)`, async () => {
      // A body with a B-spline face whose comparison cannot be made refuses
      // by name; its area is never compared instead (a kernel load limit,
      // for example).
      const source = await perCornerFillet();
      const there = convertDocumentUnits(source, 'inch');
      if (!there.ok) throw new Error('conversion refused');
      const prototype = RemusKernel.prototype as unknown as Record<
        string,
        unknown
      >;
      const original = prototype[method];
      prototype[method] = () => {
        throw new Error('load limit');
      };
      let result: Awaited<ReturnType<typeof computeConversionReferenceMap>>;
      try {
        result = await computeConversionReferenceMap(source, there.document);
      } finally {
        prototype[method] = original;
      }
      expect(codes(result)).toEqual([
        'geometry-mismatch Block Body tessellatedFaces'
      ]);
      expect(result.ok ? '' : result.refusals[0]!.message).toContain(
        `${why} (load limit)`
      );
    });

  it('bounds rational surfaces by their normalized weights', () => {
    // Review: a quadratic with poles x = [0, 1, 0] and weights 1e-14 each
    // has its midpoint at x = 0.5; a middle weight of 9e-13 moves it to
    // 0.989 while the poles stay put. An absolute weight allowance passed
    // that; the normalized weights differ by 99%, which refuses.
    const net = (weights: number[], knotsV = [0, 1]) =>
      surfaceNetOf({
        degreeU: 2,
        degreeV: 1,
        nbPolesU: 3,
        nbPolesV: 2,
        multiplicitiesU: [3, 3],
        multiplicitiesV: knotsV
          .map(() => 1)
          .fill(2, 0, 1)
          .fill(2, -1),
        knotsU: [0, 1],
        knotsV,
        isPeriodicU: false,
        isPeriodicV: false,
        isRational: true,
        poles: [
          [
            [0, 0, 0],
            [0, 1, 0]
          ],
          [
            [1, 0, 0],
            [1, 1, 0]
          ],
          [
            [0, 0, 0],
            [0, 1, 0]
          ]
        ],
        weights: [
          [weights[0], weights[0]],
          [weights[1], weights[1]],
          [weights[2], weights[2]]
        ]
      })!;
    const even = net([1e-14, 1e-14, 1e-14]);
    expect(netDistance(even, net([1e-14, 9e-13, 1e-14]))).toBe(Infinity);
    // A uniform scale of every weight is the same surface.
    expect(netDistance(even, net([3, 3, 3]))).toBe(0);
    // A small relative change is bounded, by 2δ/(1 − δ) × the pole reach.
    const nudged = netDistance(even, net([1e-14, 1e-14 * (1 + 1e-9), 1e-14]));
    expect(nudged).toBeGreaterThan(0);
    expect(nudged).toBeLessThan(3e-9);
    // A non-positive weight is not a net the bound holds for.
    expect(net([1, 0, 1])).toBeNull();
    // Knots must agree exactly after normalization: an affine change of
    // parameter is the same surface, any other change refuses.
    expect(netDistance(net([1, 1, 1], [0, 1]), net([1, 1, 1], [2, 4]))).toBe(0);
    expect(
      netDistance(
        net([1, 1, 1], [0, 0.5, 1]),
        net([1, 1, 1], [0, 0.5 + 1e-15, 1])
      )
    ).toBe(Infinity);
  });

  it('refuses a converted per-corner fillet with one corner radius 1% off', async () => {
    const source = await perCornerFillet();
    const there = convertDocumentUnits(source, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    const document = structuredClone(there.document);
    const node = Object.values(document.nodes).find(
      (candidate) =>
        candidate.kind === 'feature' && candidate.data.featureKind === 'fillet'
    )!;
    if (node.kind !== 'feature' || node.data.featureKind !== 'fillet')
      throw new Error('Expected the fillet.');
    const corner = node.data.vertexRadii![1]!;
    node.data.vertexRadii![1] = {
      ...corner,
      radius:
        typeof corner.radius === 'number' ? corner.radius * 1.01 : corner.radius
    };
    expect(typeof corner.radius).toBe('number');
    const result = await computeConversionReferenceMap(source, document);
    expect(codes(result)).toContain('geometry-mismatch Block Body volume');
  });

  it('refuses a variable fillet whose edge the converted build runs the other way', async () => {
    const source = await variableFillet();
    const there = convertDocumentUnits(source, 'inch');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document, {
      createAdapter: reorienting(2, reverse)
    });
    expect(codes(result)).toEqual(['blend-orientation Blend edgeHashes.0']);
  });

  it('refuses a two-distance chamfer whose faces the verification build lists the other way', async () => {
    const source = await twoDistanceChamfer();
    const there = convertDocumentUnits(source, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(source, there.document, {
      createAdapter: reorienting(3, swapFaces)
    });
    expect(codes(result)).toEqual(['blend-orientation Blend edgeHashes.0']);
  });

  it('the geometry oracle refuses a blend built mirrored on a symmetric body', () => {
    // Two trimmed faces whose vertex means, areas and totals all survive the
    // swap; only their area centroids trade places.
    const body = (
      unit: number,
      [left, right]: [number, number]
    ): ExactDerivedState =>
      ({
        bodyRepresentations: {
          body_1: {
            name: 'Block',
            bbox: {
              min: { x: -20 * unit, y: 0, z: 0 },
              max: { x: 20 * unit, y: 10 * unit, z: 10 * unit }
            },
            volume: 4000 * unit ** 3,
            faceCount: 2,
            consumed: false,
            exportableStep: true,
            topology: {
              faces: [10, 12].map((area, index) => ({
                topologyId: `f${index}`,
                hash: index + 1,
                triangleStart: 0,
                triangleCount: 0,
                geometry: {
                  surfaceType: 'plane',
                  area: area * unit ** 2,
                  areaProvenance: 'exact',
                  center: { x: 0, y: 5 * unit, z: index * 10 * unit },
                  centroid: {
                    x: (index === 0 ? left : right) * unit,
                    y: 5 * unit,
                    z: index * 10 * unit
                  },
                  centroidProvenance: 'exact'
                }
              })),
              edges: [],
              vertices: []
            }
          }
        },
        exportableBodyIds: ['body_1'],
        warnings: []
      }) as unknown as ExactDerivedState;
    const kept = unitConversionGeometryOracle(
      body(1, [-1, 1]),
      body(k, [-1, 1]),
      k
    );
    expect(kept.refusals).toEqual([]);
    expect(kept.stats.faces).toBe(2);
    const mirrored = unitConversionGeometryOracle(
      body(1, [-1, 1]),
      body(k, [1, -1]),
      k
    );
    expect(
      mirrored.refusals.map(({ code, field }) => `${code} ${field}`)
    ).toEqual(['geometry-mismatch faces.0', 'geometry-mismatch faces.1']);
  });
});

describe('datum position tolerance', () => {
  const at = (x: number, y: number) =>
    ({
      bodyRepresentations: {},
      exportableBodyIds: [],
      warnings: [],
      datumPoints: { feat_point: { x, y, z: 0 } }
    }) as unknown as ExactDerivedState;

  it('is per component: a far-out X never widens the check on Y', () => {
    for (const x of [0, 1000]) {
      const moved = unitConversionGeometryOracle(at(x, 0), at(x, 0.0000015), 1);
      expect(
        moved.refusals.map(({ code, field }) => `${code} ${field}`)
      ).toEqual(['geometry-mismatch datumPoints.y']);
      // Kernel noise on the far-out component itself is still accepted.
      expect(
        unitConversionGeometryOracle(at(x, 0), at(x * (1 + 1e-13), 0), 1)
          .refusals
      ).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// #2139: a straight boundary split in one unit and whole in another
// ---------------------------------------------------------------------------

/**
 * The issue's part: a 120 × 100 mm blank with a window at X 28–88, Y 22–65,
 * 2 mm stock, R2, K 0.44, and one centred Up bend on the X = 60 line across
 * the window. On the Remus pin of the fix its millimetre build splits the
 * straight X = 120, Z = 0 boundary at Y = 22 and its centimetre build does
 * not (esaueng/remus#2057).
 */
function windowedSheet(angleDeg: number): ProjectDocument {
  const rectangle = (x0: number, y0: number, x1: number, y1: number) => ({
    objectKind: 'rectangle' as const,
    width: x1 - x0,
    height: y1 - y0,
    centerX: (x0 + x1) / 2,
    centerY: (y0 + y1) / 2
  });
  const { document, sketchId } = addSketchFeature(
    createProjectDocument('Windowed sheet', toUserId('user_recapture')),
    {
      name: 'Blank',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        rectangle(0, 0, 120, 100),
        rectangle(28, 22, 88, 65),
        {
          objectKind: 'line',
          x1: 60,
          y1: 0,
          x2: 60,
          y2: 100,
          construction: true
        }
      ]
    }
  );
  const objectIds = findSketch(document, sketchId)!.objectIds;
  const profile = computeSketchRegions(
    objectIds.flatMap((id) => {
      const node = document.nodes[id];
      return node?.kind === 'sketch-object' ? [{ id, data: node.data }] : [];
    }),
    (value: ParamValue) => Number(value)
  ).find((candidate) => profileContainsPoint(candidate, { x: 5, y: 5 }))!;
  return sheetMetalBody(document, {
    name: 'Sheet metal 1',
    sketchId,
    profiles: [
      {
        profileId: profile.profileId,
        regionFingerprint: profile.regionFingerprint,
        samplePoint: profile.samplePoint,
        sourceArea: profile.area,
        sourceEntityIds: profile.sourceEntityIds
      }
    ],
    thickness: 2,
    bendRadius: 2,
    kFactor: 0.44,
    relief: { shape: 'none' },
    bends: [
      {
        id: 'b1',
        line: { sketchId, objectId: objectIds[2]! },
        angleDeg,
        direction: 'up'
      }
    ]
  }).document;
}

describe(
  'a straight edge split in one unit only (#2139)',
  { timeout: 180_000 },
  () => {
    for (const unit of ['inch', 'cm'] as const)
      it(`converts the windowed sheet from mm to ${unit} and back`, async () => {
        const source = windowedSheet(70);
        const there = convertDocumentUnits(source, unit);
        if (!there.ok) throw new Error('conversion refused');
        const result = await computeConversionReferenceMap(
          source,
          there.document
        );
        expect(result.ok ? [] : result.refusals).toEqual([]);
        if (!result.ok) return;
        const back = convertDocumentUnits(result.document, 'mm');
        if (!back.ok) throw new Error('conversion refused');
        const returned = await computeConversionReferenceMap(
          result.document,
          back.document
        );
        expect(returned.ok ? [] : returned.refusals).toEqual([]);
      });

    /**
     * A copy of the built sheet with one straight edge between two plane
     * faces split at `at` (its midpoint by default). Both faces get their
     * vertex means moved, as a real extra vertex moves them; `faces` puts
     * the second piece on other faces, and `centroid` moves the faces' area
     * centroids too.
     */
    function splitCopy(
      built: ExactDerivedState,
      options: {
        at?: (a: number[], b: number[]) => number[];
        faces?: (faces: number[]) => number[];
        centroid?: boolean;
      } = {}
    ): ExactDerivedState {
      const copy = structuredClone(built);
      const body = Object.values(copy.bodyRepresentations)[0]!;
      const topology = body.topology!;
      const planar = (hash: number) =>
        topology.faces.some(
          (face) => face.hash === hash && face.geometry?.centroid
        );
      const index = topology.edges.findIndex(
        (edge) =>
          edge.curve?.type === 'LINE' &&
          edge.adjacentFaceHashes?.length === 2 &&
          edge.adjacentFaceHashes.every(planar)
      );
      const edge = topology.edges[index]!;
      const a = edge.points.slice(0, 3);
      const b = edge.points.slice(-3);
      const mid = (options.at ?? ((p, q) => p.map((v, i) => (v + q[i]!) / 2)))(
        a,
        b
      );
      const id =
        Math.max(...topology.edges.flatMap((e) => e.vertexIds ?? [])) + 1;
      const [start, end] = edge.vertexIds!;
      topology.edges[index] = {
        ...edge,
        vertexIds: [start, id],
        points: [...a, ...mid]
      };
      topology.edges.push({
        ...edge,
        hash: edge.hash + 1,
        topologyId: `${edge.topologyId}.split`,
        vertexIds: [id, end],
        adjacentFaceHashes: (options.faces ?? ((faces) => faces))([
          ...edge.adjacentFaceHashes!
        ]),
        points: [...mid, ...b]
      });
      topology.vertices?.push({
        id,
        point: { x: mid[0]!, y: mid[1]!, z: mid[2]! }
      });
      for (const face of topology.faces)
        if (edge.adjacentFaceHashes!.includes(face.hash)) {
          face.geometry!.center = {
            ...face.geometry!.center,
            x: face.geometry!.center.x + 0.5
          };
          if (options.centroid)
            face.geometry!.centroid = {
              ...face.geometry!.centroid!,
              x: face.geometry!.centroid!.x + 0.5
            };
        }
      return copy;
    }

    const refused = (from: ExactDerivedState, to: ExactDerivedState) =>
      unitConversionGeometryOracle(from, to, 1).refusals.map(
        ({ field, message }) => `${field}: ${message}`
      );

    it('accepts a collinear split both ways, and refuses any other change', async () => {
      const built = await buildOnce(windowedSheet(70));
      const edges = Object.values(built.bodyRepresentations)[0]!.topology!.edges
        .length;
      expect(refused(built, splitCopy(built))).toEqual([]);
      expect(refused(splitCopy(built), built)).toEqual([]);

      const notOnly = `edges: edges ${edges} became ${edges + 1}, and not only by a straight edge split in two along the same faces.`;
      // The new vertex off the line: a kinked boundary, not a split one.
      expect(
        refused(
          built,
          splitCopy(built, {
            at: (p, q) =>
              p.map((v, i) => (v + q[i]!) / 2 + (i === 2 ? 0.01 : 0))
          })
        )
      ).toContain(notOnly);
      // The vertex past an end: the pieces overlap instead of meeting.
      expect(
        refused(
          built,
          splitCopy(built, { at: (p, q) => p.map((v, i) => 2 * q[i]! - v) })
        )
      ).toContain(notOnly);
      // One piece on other faces.
      expect(
        refused(
          built,
          splitCopy(built, { faces: (faces) => [faces[0]!, faces[0]! + 1] })
        )
      ).toContain(notOnly);
      // The faces' area centroids moved too: the faces themselves changed.
      expect(
        refused(built, splitCopy(built, { centroid: true })).filter((line) =>
          line.startsWith('faces.')
        )
      ).toHaveLength(2);
    });

    /**
     * A copy of the built sheet whose first straight edge between two plane
     * faces is replaced by `pieces` straight edges through `through(s)`, the
     * point at fraction s along it, plus `loop` more straight edges closing
     * a polygon of radius 0.001 on the same faces.
     */
    function rewired(
      built: ExactDerivedState,
      pieces: number,
      through: (a: number[], b: number[], s: number) => number[],
      loop = 0
    ): ExactDerivedState {
      const copy = structuredClone(built);
      const topology = Object.values(copy.bodyRepresentations)[0]!.topology!;
      const planar = (hash: number) =>
        topology.faces.some(
          (face) => face.hash === hash && face.geometry?.centroid
        );
      const index = topology.edges.findIndex(
        (edge) =>
          edge.curve?.type === 'LINE' &&
          edge.adjacentFaceHashes?.length === 2 &&
          edge.adjacentFaceHashes.every(planar)
      );
      const edge = topology.edges[index]!;
      const a = edge.points.slice(0, 3);
      const b = edge.points.slice(-3);
      let next =
        Math.max(...topology.edges.flatMap((e) => e.vertexIds ?? [])) + 1;
      const piece = (p: number[], q: number[], from: number, to: number) => ({
        ...edge,
        hash: edge.hash + next,
        topologyId: `${edge.topologyId}.${next}`,
        vertexIds: [from, to] as [number, number],
        points: [...p, ...q]
      });
      const ids = [
        edge.vertexIds![0],
        ...Array.from({ length: pieces - 1 }, () => next++),
        edge.vertexIds![1]
      ];
      const at = ids.map((_, i) =>
        i === 0 ? a : i === pieces ? b : through(a, b, i / pieces)
      );
      topology.edges.splice(
        index,
        1,
        ...ids.slice(1).map((id, i) => piece(at[i]!, at[i + 1]!, ids[i]!, id))
      );
      const ring = Array.from({ length: loop }, (_, i) => {
        const angle = (2 * Math.PI * i) / loop;
        return [
          a[0]! + 0.001 * Math.cos(angle),
          a[1]! + 0.001 * Math.sin(angle),
          a[2]!
        ];
      });
      const first = next;
      next += loop;
      topology.edges.push(
        ...ring.map((p, i) =>
          piece(p, ring[(i + 1) % loop]!, first + i, first + ((i + 1) % loop))
        )
      );
      return copy;
    }

    it('refuses a boundary bent by many small kinks, and a closed chain, in finite time', async () => {
      const built = await buildOnce(windowedSheet(70));
      const midpoint = (a: number[], b: number[], s: number) =>
        a.map((v, i) => v + s * (b[i]! - v));
      // A straight edge in 200 collinear pieces is still the same edge.
      expect(refused(built, rewired(built, 200, midpoint))).toEqual([]);
      // Bowed 1e-4 out of the line at its middle, flat at both ends: each
      // vertex is within 5e-8 of its neighbours' chord, but the joined edge
      // is not straight.
      const bowed = rewired(built, 200, (a, b, s) => {
        const d = b.map((v, i) => v - a[i]!);
        const c = [d[1]! - d[2]!, d[2]! - d[0]!, d[0]! - d[1]!];
        const n = Math.hypot(...c);
        const bump = 1e-4 * Math.sin(Math.PI * s) ** 2;
        return midpoint(a, b, s).map((v, i) => v + (bump * c[i]!) / n);
      });
      expect(
        refused(built, bowed).some((line) => line.startsWith('edges:'))
      ).toBe(true);
      // A 200-sided ring of radius 0.001: every vertex is within 5e-7 of its
      // neighbours' chord, so a walk round it never reaches an end.
      expect(
        refused(built, rewired(built, 2, midpoint, 200)).some((line) =>
          line.startsWith('edges:')
        )
      ).toBe(true);
    });
  }
);
