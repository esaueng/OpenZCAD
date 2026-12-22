import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  convertDocumentUnits,
  createProjectDocument,
  findSketch,
  holeBody,
  revolveSketch,
  thickenFace
} from '@openzcad/document-core';
import {
  computeConversionReferenceMap,
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import {
  refreshMeasurements,
  type Measurement
} from '../apps/web/src/lib/measurements';
import { resolveFace } from '../apps/web/src/lib/topologyResolution';

/**
 * Saved references to a partial revolve that meets its axis, across
 * remus#2906.
 *
 * Every hash, value and position below was recorded on Remus 2026.3.41
 * (86c5a127c), where such a revolve gave each ring its own copy of a corner
 * on the axis. Remus 2026.3.47 (c9c9bcbb4) keeps one corner there, which
 * moves the vertex mean in the faces' hashes and nothing else.
 */

type Profile = readonly (readonly [number, number])[];

/** One corner on the axis: a wedge with a conical hollow. */
const CORNER: Profile = [
  [2, 0],
  [6, 0],
  [0, 8]
];
/** An edge along the axis: a slice of a cylinder. */
const EDGE: Profile = [
  [0, 0],
  [5, 0],
  [5, 5],
  [0, 5]
];
/** An edge along the axis under a narrower second step. */
const STEPPED: Profile = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 6],
  [0, 6]
];

const OUTER_CONE = 3652563548;
const INNER_CONE = 3325162281;
const SLICE_BOTTOM = 3651345663;
const SLICE_TOP = 3893523769;
const STEP_END = 3200490781;

function revolve(
  profile: Profile,
  angleDeg: number
): { document: ProjectDocument; bodyId: BodyId } {
  const { document, sketchId } = addSketchFeature(
    createProjectDocument('Axis corner', toUserId('user_axis_corner')),
    {
      name: 'Profile',
      plane: 'XZ',
      offset: 0,
      objects: profile.map(([x1, y1], index) => {
        const [x2, y2] = profile[(index + 1) % profile.length]!;
        return { objectKind: 'line' as const, x1, y1, x2, y2 };
      })
    }
  );
  return revolveSketch(document, {
    name: 'Revolve',
    sketchId,
    axis: 'vertical',
    angleDeg,
    profile: {
      all: true,
      sourceEntityIds: [...findSketch(document, sketchId)!.objectIds]
    }
  });
}

/** A row as 2026.3.41 stored it, with this document's own body id. */
function storedRow(
  bodyId: BodyId,
  kind: 'face-area' | 'parallel-distance',
  hashes: readonly number[],
  value: number
): Measurement {
  return {
    id: `${kind}:${hashes.join(':')}`,
    kind,
    label: 'Stored on 2026.3.41',
    targets: hashes.map((hash) => ({
      bodyId,
      bodyName: 'Revolve Body',
      kind: 'face' as const,
      topologyId: `face:${hash}`,
      hash,
      label: 'Revolve Body · Face',
      point: { x: 0, y: 0, z: 0 },
      semantic:
        kind === 'face-area' ? ('face-center' as const) : ('pick' as const),
      quality: 'tessellated' as const
    })),
    result: { value, dimension: kind === 'face-area' ? 'area' : 'length' },
    quality: 'exact-kernel',
    status: 'current',
    sourceRevision: 1,
    sourceUnit: 'mm',
    visible: true
  };
}

describe('references saved before a partial revolve shared its axis corner', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  afterAll(() => {
    adapter.dispose();
  });

  async function bodies(document: ProjectDocument) {
    const derived = await adapter.syncDocument(document);
    return {
      warnings: derived.warnings,
      byId: derived.bodyRepresentations
    };
  }

  it.each([
    ['the outer cone', CORNER, OUTER_CONE, 'cone', 31.415926535898148],
    ['the inner cone', CORNER, INNER_CONE, 'cone', 8.635412228943434],
    ['the bottom sector', EDGE, SLICE_BOTTOM, 'plane', 13.089969389957476],
    ['the top sector', EDGE, SLICE_TOP, 'plane', 13.089969389957476]
  ] as const)(
    'keeps an area row on %s',
    async (_name, profile, hash, surface, area) => {
      const { document, bodyId } = revolve(profile, 60);
      const body = (await bodies(document)).byId[bodyId]!;
      const found = resolveFace(body, { topologyId: `face:${hash}`, hash });
      expect(found.ok && found.entry.geometry?.surfaceType).toBe(surface);
      expect(found.ok && found.via).toBe('hash');

      const [row] = refreshMeasurements(
        [storedRow(bodyId, 'face-area', [hash], area)],
        [body],
        2
      );
      expect(row).toMatchObject({ status: 'current' });
      expect(row!.result.value).toBeCloseTo(area, 9);
      // The refreshed row stores the face's identity of today.
      expect(row!.targets[0]!.hash).toBe(found.ok && found.entry.hash);
      expect(row!.targets[0]!.hash).not.toBe(hash);
    }
  );

  it('keeps a distance row between two such faces', async () => {
    const { document, bodyId } = revolve(EDGE, 60);
    const [row] = refreshMeasurements(
      [storedRow(bodyId, 'parallel-distance', [SLICE_BOTTOM, SLICE_TOP], 5)],
      [(await bodies(document)).byId[bodyId]!],
      2
    );
    expect(row).toMatchObject({ status: 'current' });
    expect(row!.result.value).toBeCloseTo(5, 9);
  });

  it('leaves a row unresolved when its face really changed', async () => {
    for (const [profile, angle] of [
      [CORNER, 61],
      [CORNER, 360],
      [
        [
          [2, 0],
          [6, 0],
          [3, 8]
        ],
        60
      ]
    ] as const) {
      const { document, bodyId } = revolve(profile, angle);
      const [row] = refreshMeasurements(
        [storedRow(bodyId, 'face-area', [OUTER_CONE], 31.415926535898148)],
        [(await bodies(document)).byId[bodyId]!],
        2
      );
      expect(row).toMatchObject({ status: 'unresolved', reason: 'not-found' });
    }
  });

  it('never chooses between two faces, nor over a current identity', async () => {
    const { document, bodyId } = revolve(CORNER, 60);
    const body = (await bodies(document)).byId[bodyId]!;
    const faces = body.topology!.faces;
    const face = faces.find((entry) => entry.formerHash === OUTER_CONE)!;
    const other = faces.find((entry) => entry.formerHash === undefined)!;
    const withFaces = (next: typeof faces): BodyRepresentation => ({
      ...body,
      topology: { ...body.topology!, faces: next }
    });
    expect(
      resolveFace(withFaces([...faces, { ...face, hash: 1 }]), {
        hash: OUTER_CONE
      })
    ).toEqual({ ok: false, reason: 'ambiguous' });
    const current = { ...other, topologyId: 'face:current', hash: OUTER_CONE };
    expect(
      resolveFace(withFaces([...faces, current]), { hash: OUTER_CONE })
    ).toMatchObject({ ok: true, entry: current });
  });

  it.each([
    ['the bottom sector', SLICE_BOTTOM],
    ['the top sector', SLICE_TOP]
  ])('rebuilds a saved Thicken on %s', async (_name, faceHash) => {
    const source = revolve(EDGE, 60);
    const saved = thickenFace(source.document, {
      name: 'Thicken',
      targetBodyId: source.bodyId,
      faceHash,
      thickness: 0.3
    });
    const { warnings, byId } = await bodies(saved.document);
    expect(warnings).toEqual([]);
    expect(byId[saved.bodyId]?.volume).toBeCloseTo(3.9269908169872387, 9);
  });

  it('refuses a saved Thicken whose face really changed', async () => {
    const source = revolve(EDGE, 61);
    const saved = thickenFace(source.document, {
      name: 'Thicken',
      targetBodyId: source.bodyId,
      faceHash: SLICE_BOTTOM,
      thickness: 0.3
    });
    const { warnings } = await bodies(saved.document);
    expect(warnings.join('\n')).toContain('no longer exists');
  });

  function savedHole() {
    const source = revolve(STEPPED, 60);
    // No `positionAnchor`: measured from the vertex mean, as the oldest
    // holes are, and that mean is what remus#2906 moved.
    return holeBody(source.document, {
      name: 'Hole',
      targetBodyId: source.bodyId,
      faceHash: STEP_END,
      style: 'simple',
      diameter: 0.4,
      depthMode: 'blind',
      depth: 0.7,
      position: { u: 0.7, v: 0.4 }
    });
  }

  it('drills a saved hole where it was, not from the moved vertex mean', async () => {
    const saved = savedHole();
    const { warnings, byId } = await bodies(saved.document);
    expect(warnings).toEqual([]);
    const body = byId[saved.bodyId]!;
    expect(body.volume).toBeCloseTo(70.65583552369438, 9);
    const bore = body.topology!.faces.find(
      (face) => face.reference?.lineageName === 'hole.face.bore'
    )!;
    expect(bore.geometry!.center.x).toBeCloseTo(1.525, 9);
    expect(bore.geometry!.center.y).toBeCloseTo(-0.07301779121439832, 9);
    expect(bore.geometry!.center.z).toBeCloseTo(-5.65, 9);
  });

  it('re-captures a former identity when the stored unit changes', async () => {
    const source = revolve(EDGE, 60);
    const saved = thickenFace(source.document, {
      name: 'Thicken',
      targetBodyId: source.bodyId,
      faceHash: SLICE_TOP,
      thickness: 0.3
    }).document;
    const there = convertDocumentUnits(saved, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(saved, there.document);
    expect(result.ok ? [] : result.refusals).toEqual([]);
    if (!result.ok) return;
    expect((await bodies(result.document)).warnings).toEqual([]);
  });

  it('keeps such a hole in place when the stored unit changes', async () => {
    const saved = savedHole();
    const there = convertDocumentUnits(saved.document, 'cm');
    if (!there.ok) throw new Error('conversion refused');
    const result = await computeConversionReferenceMap(
      saved.document,
      there.document
    );
    expect(result.ok ? [] : result.refusals).toEqual([]);
    if (!result.ok) return;
    const { warnings, byId } = await bodies(result.document);
    expect(warnings).toEqual([]);
    const bore = byId[saved.bodyId]!.topology!.faces.find(
      (face) => face.reference?.lineageName === 'hole.face.bore'
    )!;
    expect(bore.geometry!.center.x).toBeCloseTo(0.1525, 9);
    expect(bore.geometry!.center.y).toBeCloseTo(-0.007301779121439832, 9);
    expect(bore.geometry!.center.z).toBeCloseTo(-0.565, 9);
  });
});
