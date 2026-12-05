import { describe, expect, it } from 'vitest';
import { referenceAlignMatrix } from '@openzcad/geometry';
import type {
  BodyId,
  DatumAxisEdgeSource,
  EdgeTopologyReferenceV5,
  FacePlaneSource,
  FeatureId,
  Vector3
} from '@openzcad/shared';
import type { RefPick } from './datums';
import { ALIGN_LINKED, faceAlignSpec } from './faceAlign';
import {
  REFERENCE_ALIGN_REFUSALS,
  referenceAlignAxisFlip,
  referenceAlignCommand,
  referenceAlignFromRefs,
  referenceAlignPickKinds,
  resolveReferenceAlign,
  takeReferenceAlignRef
} from './referenceAlign';
import {
  inPlaceFaceMode,
  inPlaceFacesOverEdges,
  inPlaceRefKinds,
  type InPlaceContext,
  type InPlaceSlots
} from './tools';

const MOVING = 'body_moving' as BodyId;
const TARGET = 'body_target' as BodyId;

const faceSource = (bodyId: BodyId, tag: string) =>
  ({
    type: 'face',
    bodyId,
    faceReference: { tag }
  }) as unknown as FacePlaneSource;
const edgeSource = (bodyId: BodyId, tag: string): DatumAxisEdgeSource => ({
  type: 'edge',
  bodyId,
  edgeReference: { tag } as unknown as EdgeTopologyReferenceV5
});

const face = (bodyId: BodyId, tag: string, normal: Vector3): RefPick => ({
  kind: 'plane',
  key: `${bodyId}:${tag}`,
  source: faceSource(bodyId, tag),
  origin: { x: 0, y: 0, z: 0 },
  normal
});
const edge = (
  bodyId: BodyId,
  tag: string,
  a: Vector3,
  b: Vector3
): RefPick => ({
  kind: 'edge',
  key: `${bodyId}:${tag}`,
  source: edgeSource(bodyId, tag),
  ends: [a, b]
});
const corner = (bodyId: BodyId, tag: string): RefPick => ({
  kind: 'point',
  key: `${bodyId}:${tag}`,
  source: {
    type: 'edge-vertex',
    bodyId,
    edgeReference: { tag } as unknown as EdgeTopologyReferenceV5,
    end: 0
  },
  at: { x: 0, y: 0, z: 0 }
});
const datumPlane = (id: string): RefPick => ({
  kind: 'plane',
  key: `datum:${id}`,
  source: { type: 'datum', datumFeatureId: id as FeatureId },
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 }
});

const X = { x: 1, y: 0, z: 0 };
const Y = { x: 0, y: 1, z: 0 };
const Z = { x: 0, y: 0, z: 1 };
const O = { x: 0, y: 0, z: 0 };

const slots = (refs: RefPick[]): InPlaceSlots => ({
  profiles: [],
  axis: null,
  path: [],
  guide: [],
  faces: [],
  bodies: [],
  plane: null,
  edges: [],
  refs,
  image: null
});

describe('Align by references: picks (M10, schema v168)', () => {
  it('takes the moving pick, then the target; clicks take them back', () => {
    const a = face(MOVING, 'a', X);
    const b = face(TARGET, 'b', Z);
    const c = face(TARGET, 'c', Y);
    expect(takeReferenceAlignRef([], a)).toEqual([a]);
    expect(takeReferenceAlignRef([a], b)).toEqual([a, b]);
    // Another target replaces the target.
    expect(takeReferenceAlignRef([a, b], c)).toEqual([a, c]);
    // The target clicked again comes out; the moving pick clears both.
    expect(takeReferenceAlignRef([a, b], b)).toEqual([a]);
    expect(takeReferenceAlignRef([a, b], a)).toEqual([]);
  });

  it('narrows the next click to the moving pick’s kind', () => {
    expect(referenceAlignPickKinds([])).toEqual([
      'plane',
      'edge',
      'point',
      'datum-axis'
    ]);
    expect(referenceAlignPickKinds([face(MOVING, 'a', X)])).toEqual(['plane']);
    expect(referenceAlignPickKinds([edge(MOVING, 'e', O, Y)])).toEqual([
      'edge',
      'datum-axis'
    ]);
    expect(referenceAlignPickKinds([corner(MOVING, 'p')])).toEqual(['point']);
  });

  it('refuses each wrong pair in a plain sentence', () => {
    const refusal = (refs: RefPick[], live?: BodyId[]) =>
      referenceAlignFromRefs(refs, false, 0, live);
    // A datum cannot be the moving pick: it moves no body.
    expect(
      faceAlignSpec.hint(slots([datumPlane('d')]), { placement: ALIGN_LINKED })
    ).toBe(REFERENCE_ALIGN_REFUSALS['moving-off-body']);
    // A face onto an edge.
    const mixed = [face(MOVING, 'a', X), edge(TARGET, 'e', O, Y)];
    expect(refusal(mixed)).toBeNull();
    expect(faceAlignSpec.hint(slots(mixed), { placement: ALIGN_LINKED })).toBe(
      REFERENCE_ALIGN_REFUSALS['mixed-kinds']
    );
    // A target on the moving body.
    const same = [face(MOVING, 'a', X), face(MOVING, 'b', Z)];
    expect(refusal(same)).toBeNull();
    expect(faceAlignSpec.hint(slots(same), { placement: ALIGN_LINKED })).toBe(
      REFERENCE_ALIGN_REFUSALS['same-body']
    );
    // A body a later feature used up.
    const pair = [face(MOVING, 'a', X), face(TARGET, 'b', Z)];
    expect(refusal(pair, [TARGET])).toBeNull();
    expect(refusal(pair, [MOVING])).toBeNull();
    expect(refusal(pair, [MOVING, TARGET])).not.toBeNull();
  });

  it('asks for the datums its picks name, flip and gap included', () => {
    const placed = referenceAlignFromRefs(
      [face(MOVING, 'a', X), datumPlane('shelf')],
      true,
      2.5
    );
    expect(placed).toEqual({
      targetBodyId: MOVING,
      align: {
        kind: 'plane',
        moving: {
          type: 'new-plane',
          definition: {
            kind: 'offset',
            source: faceSource(MOVING, 'a'),
            offset: 0
          }
        },
        target: { type: 'datum', featureId: 'shelf' },
        flip: true,
        offset: 2.5
      }
    });
    // An edge pair carries no gap; a corner pair no flip.
    const edges = referenceAlignFromRefs(
      [edge(MOVING, 'e', O, Y), edge(TARGET, 'f', O, X)],
      false,
      4
    );
    expect(edges?.align).toEqual({
      kind: 'axis',
      moving: {
        type: 'new-axis',
        definition: { kind: 'edge', source: edgeSource(MOVING, 'e') }
      },
      target: {
        type: 'new-axis',
        definition: { kind: 'edge', source: edgeSource(TARGET, 'f') }
      }
    });
    const corners = referenceAlignFromRefs(
      [corner(MOVING, 'p'), corner(TARGET, 'q')],
      true,
      4
    );
    expect(corners?.align.kind).toBe('point');
    expect(corners?.align.flip).toBeUndefined();
    expect(corners?.align.offset).toBeUndefined();
  });

  it('stores the shorter turn for an edge pair, Flip the other one', () => {
    const along = edge(MOVING, 'e', O, Y);
    const same = edge(TARGET, 'f', O, { x: 0.1, y: 1, z: 0 });
    const against = edge(TARGET, 'g', Y, O);
    expect(referenceAlignAxisFlip(along, same, false)).toBe(false);
    expect(referenceAlignAxisFlip(along, same, true)).toBe(true);
    // The target edge's datum runs the other way: the shorter turn is the
    // stored flip.
    expect(referenceAlignAxisFlip(along, against, false)).toBe(true);
    expect(referenceAlignAxisFlip(along, against, true)).toBe(false);
  });

  it('names the new datums once they have ids', () => {
    const placed = referenceAlignFromRefs(
      [face(MOVING, 'a', X), face(TARGET, 'b', Z)],
      false,
      0
    )!;
    expect(
      resolveReferenceAlign(placed.align, { moving: 'm' as FeatureId })
    ).toBeNull();
    expect(
      resolveReferenceAlign(placed.align, {
        moving: 'm' as FeatureId,
        target: 't' as FeatureId
      })
    ).toEqual({
      kind: 'plane',
      moving: { type: 'datum', datumFeatureId: 'm' },
      target: { type: 'datum', datumFeatureId: 't' }
    });
  });

  it('adds a datum per face, edge or corner, then the Move, in one command', () => {
    const placed = referenceAlignFromRefs(
      [face(MOVING, 'a', X), datumPlane('shelf')],
      false,
      0
    )!;
    const names: string[] = [];
    const command = referenceAlignCommand(
      MOVING,
      placed.align,
      'Align',
      (base) => {
        names.push(base);
        return base;
      }
    );
    // Only the face needs a datum: the shelf is one already.
    expect(names).toEqual(['Align from 1']);
    expect(command.commands?.map((step) => step.kind)).toEqual([
      'feature.datum-plane',
      'feature.transform'
    ]);
  });
});

describe('Align: Placement switches the picks (M10)', () => {
  const linked = { placement: ALIGN_LINKED, flip: 'no' };
  const once = { placement: 'once', flip: 'no' };

  it('takes faces once, datum sources while it follows picks', () => {
    expect(inPlaceFaceMode(faceAlignSpec, once)).toBe('pair');
    expect(inPlaceRefKinds(faceAlignSpec, once)).toBeUndefined();
    expect(inPlaceFaceMode(faceAlignSpec, linked)).toBeUndefined();
    expect(inPlaceRefKinds(faceAlignSpec, linked)).toEqual([
      'plane',
      'edge',
      'point',
      'datum-axis'
    ]);
    // An edge click is a pick of its own while it follows picks.
    expect(inPlaceFacesOverEdges(faceAlignSpec, once)).toBe(true);
    expect(inPlaceFacesOverEdges(faceAlignSpec, linked)).toBe(false);
  });

  it('makes a reference Move only from a valid pair', () => {
    const ctx = {
      liveBodyIds: () => [MOVING, TARGET]
    } as unknown as InPlaceContext;
    const pair = [face(MOVING, 'a', X), face(TARGET, 'b', Z)];
    expect(faceAlignSpec.ready(slots(pair.slice(0, 1)), linked, ctx)).toBe(
      false
    );
    expect(faceAlignSpec.ready(slots(pair), linked, ctx)).toBe(true);
    expect(faceAlignSpec.ready(slots(pair), once, ctx)).toBe(false);
    expect(
      faceAlignSpec.request(slots(pair), { offset: 1 }, linked, ctx, {
        offset: 1
      })
    ).toMatchObject({
      tool: 'transform',
      targetBodyId: MOVING,
      translation: { x: 0, y: 0, z: 0 },
      referenceAlign: { kind: 'plane', offset: 1 }
    });
    // The offset arrow stands on the target plane, along its normal.
    expect(faceAlignSpec.handles(slots(pair), {}, ctx, linked)).toEqual([
      expect.objectContaining({
        valueId: 'offset',
        kind: 'linear',
        params: { origin: O, direction: Z }
      })
    ]);
    const edges = [edge(MOVING, 'e', O, Y), edge(TARGET, 'f', O, X)];
    expect(faceAlignSpec.handles(slots(edges), {}, ctx, linked)).toEqual([]);
  });
});

describe('referenceAlignMatrix (M10, schema v168)', () => {
  const apply = (m: number[], p: Vector3): Vector3 => ({
    x: m[0]! * p.x + m[1]! * p.y + m[2]! * p.z + m[3]!,
    y: m[4]! * p.x + m[5]! * p.y + m[6]! * p.z + m[7]!,
    z: m[8]! * p.x + m[9]! * p.y + m[10]! * p.z + m[11]!
  });
  const close = (a: Vector3, b: Vector3) => {
    expect(a.x).toBeCloseTo(b.x, 12);
    expect(a.y).toBeCloseTo(b.y, 12);
    expect(a.z).toBeCloseTo(b.z, 12);
  };

  it('turns a plane against the target and lands it, keeping its place', () => {
    const m = referenceAlignMatrix({
      kind: 'plane',
      moving: { origin: { x: 11, y: 0.5, z: 0.5 }, normal: X },
      target: { origin: { x: 2, y: 1.5, z: 2 }, normal: Z },
      flip: false,
      offset: 0
    });
    // The pivot lands on the target plane right above itself.
    close(apply(m, { x: 11, y: 0.5, z: 0.5 }), { x: 11, y: 0.5, z: 2 });
    close(apply(m, { x: 10, y: 0, z: 0 }), { x: 10.5, y: 0, z: 3 });
  });

  it('half-turns exactly opposite normals about n × X, or n × Y near X', () => {
    const same = (normal: Vector3) =>
      referenceAlignMatrix({
        kind: 'plane',
        moving: { origin: O, normal },
        target: { origin: O, normal },
        flip: false,
        offset: 0
      });
    // A face up onto a face up: half a turn about +Y (Z × X).
    close(apply(same(Z), X), { x: -1, y: 0, z: 0 });
    close(apply(same(Z), Y), Y);
    // A face along +X turns about +Z (X × Y).
    close(apply(same(X), Z), Z);
    close(apply(same(X), Y), { x: 0, y: -1, z: 0 });
  });

  it('makes lines collinear without sliding along the target', () => {
    const m = referenceAlignMatrix({
      kind: 'axis',
      moving: { origin: { x: 11, y: 0, z: 1 }, direction: Y },
      target: { origin: { x: 0, y: 3, z: 2 }, direction: X },
      flip: false
    });
    close(apply(m, { x: 11, y: 0, z: 1 }), { x: 11, y: 3, z: 2 });
    close(apply(m, { x: 11, y: 1, z: 1 }), { x: 12, y: 3, z: 2 });
  });

  it('carries a point onto a point unturned, and refuses no direction', () => {
    const m = referenceAlignMatrix({
      kind: 'point',
      moving: { x: 1, y: 2, z: 3 },
      target: { x: -4, y: 0, z: 9 }
    });
    close(apply(m, { x: 2, y: 2, z: 3 }), { x: -3, y: 0, z: 9 });
    expect(() =>
      referenceAlignMatrix({
        kind: 'axis',
        moving: { origin: O, direction: O },
        target: { origin: O, direction: X },
        flip: false
      })
    ).toThrow(/no direction/);
  });
});
