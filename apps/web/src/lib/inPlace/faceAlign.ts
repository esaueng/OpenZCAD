import type {
  ParametricVector3,
  ProjectDocument,
  Vector3
} from '@openzcad/shared';
import { eulerDegrees } from './primitives';
import {
  REFERENCE_ALIGN_REF_KINDS,
  referenceAlignFromRefs,
  referenceAlignHint,
  referenceAlignKindOf,
  referenceAlignPickKinds,
  takeReferenceAlignRef
} from './referenceAlign';
import type { FacePick, InPlaceContext, InPlaceToolSpec } from './tools';

/**
 * M10 (slice 5b): Align, face to face. The body of the first picked flat
 * face is placed so that face lies flush on the second, a flat face of
 * another body. It is a one-time rigid placement, stored as the Move that
 * Move itself writes (rotation, pivot and translation, all numbers): nothing
 * links it to the target face, so editing the target later does not move
 * the aligned body.
 *
 * The contract:
 * - Rotation: the smallest turn taking the moving face's outward normal
 *   onto the opposite of the target's (onto the target's own normal with
 *   Flip). Already there: no turn. Exactly the wrong way round: half a turn
 *   about {@link halfTurnAxis}, an axis in the moving face's plane.
 * - The turn is about the moving face's centroid, so that point stays put.
 * - Translation: along the target normal only, by the signed distance that
 *   lands the moving face's plane on the target's, plus `offset` (a gap
 *   measured out of the target face along its normal). The in-plane
 *   position is where the turn left it.
 */

/** Why a pick cannot be aligned; each code has one plain sentence. */
export type FaceAlignRefusal =
  'not-planar' | 'same-body' | 'not-live' | 'no-normal';

export const FACE_ALIGN_REFUSALS: Record<FaceAlignRefusal, string> = {
  'not-planar': 'Align takes flat faces only · pick a flat face.',
  'same-body':
    'Both faces are on the same body · pick the target face on another body.',
  'not-live':
    'That body is used up by a later feature · pick a face of a body in the model.',
  'no-normal':
    'This flat face has no measured direction · pick another flat face.'
};

/**
 * Below this sine of the angle between the two normals (about 1e-9 rad),
 * they count as parallel: no turn when they already point the wanted way,
 * the deterministic half turn when they point exactly against it. Between
 * that and a real turn the axis of the smallest turn is still well defined
 * to within 1e-7 rad.
 */
export const FACE_ALIGN_PARALLEL_SINE = 1e-9;

export interface FaceAlignInput {
  /** The moving face's outward unit normal and a point on it (its centroid). */
  moving: { normal: Vector3; point: Vector3 };
  /** The target face's outward unit normal and a point on it. */
  target: { normal: Vector3; point: Vector3 };
  /** Make the faces point the same way instead of face to face. */
  flip?: boolean;
  /** Gap out of the target face along its normal; 0 is flush. */
  offset?: number;
}

export interface FaceAlignPlacement {
  /** The turn, as Move stores it: `Rz · Ry · Rx`, in degrees. */
  rotationDeg: Vector3;
  /** The point the turn is about: the moving face's point. */
  pivot: Vector3;
  translation: Vector3;
  /** The 3×3 turn itself, rows first, for checks and the preview. */
  rotation: readonly [Vector3, Vector3, Vector3];
}

const IDENTITY: readonly [Vector3, Vector3, Vector3] = [
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: 1 }
];

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vector3, b: Vector3): Vector3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

function scaled(a: Vector3, by: number): Vector3 {
  return { x: a.x * by, y: a.y * by, z: a.z * by };
}

function minus(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function unit(a: Vector3): Vector3 | null {
  const length = Math.hypot(a.x, a.y, a.z);
  if (!Number.isFinite(length) || length < 1e-12) return null;
  return scaled(a, 1 / length);
}

/**
 * The axis of the half turn when the normals point exactly the wrong way:
 * `unit(n × X)`, or `unit(n × Y)` when the normal leans within about 26° of
 * ±X (|n·X| ≥ 0.9). It lies in the face's plane, and it does not jump for a
 * normal a hair off a principal direction. A face facing +Z turns about +Y,
 * one facing +X about +Z, one facing +Y about −Z.
 */
export function halfTurnAxis(normal: Vector3): Vector3 {
  const e: Vector3 =
    Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return unit(cross(normal, e))!;
}

/** The turn by `angle` (given as its cosine and sine) about unit `k`. */
function turnAbout(
  k: Vector3,
  cos: number,
  sin: number
): [Vector3, Vector3, Vector3] {
  const t = 1 - cos;
  return [
    {
      x: cos + k.x * k.x * t,
      y: k.x * k.y * t - k.z * sin,
      z: k.x * k.z * t + k.y * sin
    },
    {
      x: k.y * k.x * t + k.z * sin,
      y: cos + k.y * k.y * t,
      z: k.y * k.z * t - k.x * sin
    },
    {
      x: k.z * k.x * t - k.y * sin,
      y: k.z * k.y * t + k.x * sin,
      z: cos + k.z * k.z * t
    }
  ];
}

/**
 * The smallest turn taking unit `from` onto unit `to`, per the contract
 * above. The turn's axis is the part of `to` across `from`, taken as a
 * unit vector in `from`'s plane, so `from`'s image is exact even when the
 * two are nearly opposite.
 */
export function smallestTurn(
  from: Vector3,
  to: Vector3
): readonly [Vector3, Vector3, Vector3] {
  const cos = Math.max(-1, Math.min(1, dot(from, to)));
  const across = minus(to, scaled(from, dot(from, to)));
  const sin = Math.hypot(across.x, across.y, across.z);
  if (sin < FACE_ALIGN_PARALLEL_SINE) {
    if (cos > 0) return IDENTITY;
    return turnAbout(halfTurnAxis(from), -1, 0);
  }
  const k = unit(cross(from, scaled(across, 1 / sin)))!;
  return turnAbout(k, cos, sin);
}

function apply(
  rotation: readonly [Vector3, Vector3, Vector3],
  v: Vector3
): Vector3 {
  return {
    x: dot(rotation[0], v),
    y: dot(rotation[1], v),
    z: dot(rotation[2], v)
  };
}

/** Columns of a rotation: where it takes X, Y and Z. */
function columns(rotation: readonly [Vector3, Vector3, Vector3]) {
  const [r0, r1, r2] = rotation;
  return {
    x: { x: r0.x, y: r1.x, z: r2.x },
    y: { x: r0.y, y: r1.y, z: r2.y },
    z: { x: r0.z, y: r1.z, z: r2.z }
  };
}

/** Same composition as the kernel's `transformMatrix`: `Rz · Ry · Rx`. */
export function rotationFromDegrees(deg: Vector3): [Vector3, Vector3, Vector3] {
  const [a, b, c] = [deg.x, deg.y, deg.z].map((v) => (v * Math.PI) / 180);
  const [ca, sa, cb, sb, cc, sc] = [
    Math.cos(a!),
    Math.sin(a!),
    Math.cos(b!),
    Math.sin(b!),
    Math.cos(c!),
    Math.sin(c!)
  ];
  return [
    { x: cc * cb, y: cc * sb * sa - sc * ca, z: cc * sb * ca + sc * sa },
    { x: sc * cb, y: sc * sb * sa + cc * ca, z: sc * sb * ca - cc * sa },
    { x: -sb, y: cb * sa, z: cb * ca }
  ];
}

/**
 * Where Align puts the moving body, or null when a normal is missing or
 * not a direction. The stored rotation is the Euler form of the turn; the
 * translation is measured with that stored form, so what the kernel
 * rebuilds is what this says.
 */
export function faceAlignPlacement(
  input: FaceAlignInput
): FaceAlignPlacement | null {
  const from = unit(input.moving.normal);
  const target = unit(input.target.normal);
  if (!from || !target) return null;
  const to = input.flip ? target : scaled(target, -1);
  const turn = smallestTurn(from, to);
  const cols = columns(turn);
  const rotationDeg = eulerDegrees(cols.x, cols.y, cols.z);
  const stored = rotationFromDegrees(rotationDeg);
  const pivot = input.moving.point;
  // The pivot stays put under the turn, so it is the point to bring onto
  // the target plane (plus the gap); the turned face's plane passes there.
  const gap = input.offset ?? 0;
  const distance = dot(minus(input.target.point, pivot), target) + gap;
  const translation = scaled(target, distance);
  return {
    rotationDeg,
    pivot: { ...pivot },
    translation: {
      x: translation.x || 0,
      y: translation.y || 0,
      z: translation.z || 0
    },
    rotation: stored
  };
}

/** A point of the moving body, where the placement puts it. */
export function placePoint(
  placement: Pick<FaceAlignPlacement, 'rotation' | 'pivot' | 'translation'>,
  point: Vector3
): Vector3 {
  const turned = apply(placement.rotation, minus(point, placement.pivot));
  return {
    x: turned.x + placement.pivot.x + placement.translation.x,
    y: turned.y + placement.pivot.y + placement.translation.y,
    z: turned.z + placement.pivot.z + placement.translation.z
  };
}

/** A direction of the moving body, where the placement turns it. */
export function placeDirection(
  placement: Pick<FaceAlignPlacement, 'rotation'>,
  direction: Vector3
): Vector3 {
  return apply(placement.rotation, direction);
}

/** Why these picks cannot be aligned, or null; the face itself first. */
export function faceAlignFaceRefusal(
  faces: readonly FacePick[],
  face: FacePick,
  ctx?: Pick<InPlaceContext, 'liveBodyIds'>
): FaceAlignRefusal | null {
  if (
    face.surfaceType !== undefined &&
    face.surfaceType.toLowerCase() !== 'plane'
  )
    return 'not-planar';
  if (face.surfaceType !== undefined && !face.normal) return 'no-normal';
  const live = ctx?.liveBodyIds?.();
  // Move moves only a body that is in the model now; so does Align, and
  // it lands only on such a body.
  if (live && live.length > 0 && !live.includes(face.bodyId)) return 'not-live';
  // The moving face clicked again is taken back, not refused.
  const moving = faces[0];
  if (moving && moving.bodyId === face.bodyId && moving.hash !== face.hash)
    return 'same-body';
  return null;
}

/** Why the two picked faces cannot be aligned, or null. */
export function faceAlignPairRefusal(
  faces: readonly FacePick[],
  ctx?: Pick<InPlaceContext, 'liveBodyIds'>
): FaceAlignRefusal | null {
  const [moving, target] = faces;
  if (!moving) return null;
  const first = faceAlignFaceRefusal([], moving, ctx);
  if (first || !target) return first;
  if (target.bodyId === moving.bodyId) return 'same-body';
  return faceAlignFaceRefusal([moving], target, ctx);
}

function anchor(face: FacePick): Vector3 | null {
  return face.centroid ?? face.center ?? face.point ?? null;
}

/** The placement two picked faces ask for, or null. */
export function faceAlignFromPicks(
  faces: readonly FacePick[],
  flip: boolean,
  offset: number
): FaceAlignPlacement | null {
  const [moving, target] = faces;
  if (!moving?.normal || !target?.normal) return null;
  const from = anchor(moving);
  const onto = anchor(target);
  if (!from || !onto) return null;
  return faceAlignPlacement({
    moving: { normal: moving.normal, point: from },
    target: { normal: target.normal, point: onto },
    flip,
    offset: Number.isFinite(offset) ? offset : 0
  });
}

const zeroTurn = (deg: Vector3) => deg.x === 0 && deg.y === 0 && deg.z === 0;

/** M10 (schema v168): the Placement option's value that links the Align. */
export const ALIGN_LINKED = 'linked';

const linked = (options?: Record<string, string>) =>
  options?.placement === ALIGN_LINKED;

/**
 * Align (M10 slice 5b): a flat face on the body to move, then a flat face
 * on another body; Done stores the Move that puts the first flush on the
 * second. Two faces, in pick order: the first is the moving one.
 *
 * Placement: Follows picks (schema v168) takes a face, straight edge or
 * corner on the body to move and a target of the same kind on another body
 * or a datum instead, and stores the Align by references (see
 * `referenceAlign.ts`); Once keeps the numbers-only Move above.
 */
export const faceAlignSpec: InPlaceToolSpec = {
  id: 'align',
  title: 'Align',
  profileMode: 'none',
  faceMode: 'pair',
  wantsAxis: false,
  wantsPath: false,
  values: [
    {
      id: 'offset',
      label: 'Offset',
      unit: 'length',
      initial: 0,
      // Signed: a negative gap sinks the face into the target.
      note: 'Gap between the faces, out of the target face'
    }
  ],
  options: [
    {
      id: 'flip',
      label: 'Faces',
      choices: [
        { value: 'no', label: 'Face to face' },
        {
          value: 'yes',
          label: 'Flip',
          tip: 'The faces point the same way, flush in one plane; edges run the other way'
        }
      ],
      initial: 'no'
    },
    {
      // M10 (schema v168): Once stores numbers (nothing follows the picks);
      // Follows picks stores the datums and re-solves at every rebuild.
      id: 'placement',
      label: 'Placement',
      choices: [
        {
          value: 'once',
          label: 'Once',
          tip: 'Placed by numbers: later edits to either face do not move it'
        },
        {
          value: ALIGN_LINKED,
          label: 'Follows picks',
          tip: 'Faces, edges or corners; the body follows them when they move'
        }
      ],
      initial: 'once'
    }
  ],
  refsWhen: {
    optionId: 'placement',
    value: ALIGN_LINKED,
    kinds: REFERENCE_ALIGN_REF_KINDS
  },
  takeRef: takeReferenceAlignRef,
  narrowRefKinds: referenceAlignPickKinds,
  refuseFace: (slots, face, ctx) => {
    const code = faceAlignFaceRefusal(slots.faces, face, ctx);
    return code ? FACE_ALIGN_REFUSALS[code] : null;
  },
  hint(slots, options, ctx) {
    if (linked(options))
      return referenceAlignHint(slots.refs, ctx?.liveBodyIds?.());
    const code = faceAlignPairRefusal(slots.faces, ctx);
    if (code) return FACE_ALIGN_REFUSALS[code];
    if (slots.faces.length === 0)
      return 'Click a flat face on the body to move';
    if (slots.faces.length === 1) return 'Click a flat face on the target body';
    return 'Drag the offset, or click it to type';
  },
  ready: (slots, options, ctx) =>
    linked(options)
      ? referenceAlignFromRefs(slots.refs, false, 0, ctx?.liveBodyIds?.()) !==
        null
      : slots.faces.length === 2 &&
        faceAlignPairRefusal(slots.faces, ctx) === null,
  request(slots, _values, options, ctx, numbers) {
    if (linked(options)) {
      const placed = referenceAlignFromRefs(
        slots.refs,
        options.flip === 'yes',
        numbers?.offset ?? 0,
        ctx?.liveBodyIds?.()
      );
      return placed
        ? {
            tool: 'transform',
            targetBodyId: placed.targetBodyId,
            translation: { x: 0, y: 0, z: 0 },
            referenceAlign: placed.align
          }
        : null;
    }
    if (slots.faces.length !== 2) return null;
    if (faceAlignPairRefusal(slots.faces, ctx)) return null;
    const placement = faceAlignFromPicks(
      slots.faces,
      options.flip === 'yes',
      numbers?.offset ?? 0
    );
    if (!placement) return null;
    const turned = !zeroTurn(placement.rotationDeg);
    return {
      tool: 'transform',
      targetBodyId: slots.faces[0]!.bodyId,
      translation: placement.translation,
      ...(turned
        ? { rotationDeg: placement.rotationDeg, pivot: placement.pivot }
        : {})
    };
  },
  handles(slots, _values, _ctx, options) {
    if (linked(options)) {
      // The gap is measured out of the target plane, along its normal.
      const target = slots.refs[1];
      if (
        slots.refs.length !== 2 ||
        target?.kind !== 'plane' ||
        referenceAlignKindOf(slots.refs[0]!) !== 'plane'
      )
        return [];
      const direction = unit(target.normal);
      if (!direction) return [];
      return [
        {
          valueId: 'offset',
          kind: 'linear',
          key: `${target.key}:align-offset`,
          params: { origin: target.origin, direction }
        }
      ];
    }
    const target = slots.faces[1];
    const origin = target ? anchor(target) : null;
    if (slots.faces.length !== 2 || !target?.normal || !origin) return [];
    const direction = unit(target.normal);
    if (!direction) return [];
    return [
      {
        valueId: 'offset',
        kind: 'linear',
        key: `${target.bodyId}:${target.hash}:align-offset`,
        params: { origin, direction }
      }
    ];
  }
};

/** A Move by numbers alone: what Align stores, and what it can undo. */
export interface PlainMove {
  translation: Vector3;
  rotationDeg: Vector3;
  pivot: Vector3;
}

function numeric(v: ParametricVector3 | undefined): Vector3 | null {
  if (!v) return { x: 0, y: 0, z: 0 };
  const { x, y, z } = v;
  return typeof x === 'number' && typeof y === 'number' && typeof z === 'number'
    ? { x, y, z }
    : null;
}

/**
 * The Move a previewed document applies to `bodyId` that the committed one
 * does not: read from the preview's own features, so it is the Move of the
 * frame on screen, never a newer request still building. Null unless there
 * is exactly one such step and it moves this body in place by numbers alone
 * (a rotation, a pivot and a translation, as Align stores them).
 */
export function previewedMove(
  preview: Pick<ProjectDocument, 'featureOrder' | 'nodes'>,
  committed: Pick<ProjectDocument, 'featureOrder'>,
  bodyId: string
): PlainMove | null {
  const known = new Set(committed.featureOrder);
  const added = preview.featureOrder.filter((id) => !known.has(id));
  if (added.length !== 1) return null;
  const node = Object.values(preview.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.featureId === added[0]
  );
  if (node?.kind !== 'feature') return null;
  const data = node.data;
  if (
    data.featureKind !== 'transform' ||
    data.targetBodyId !== bodyId ||
    data.copy ||
    data.transform.scale !== undefined ||
    data.axisRotation ||
    data.csysAlign ||
    data.referenceAlign
  )
    return null;
  const translation = numeric(data.transform.translation);
  const rotationDeg = numeric(data.transform.rotationDeg);
  const pivot = numeric(data.transform.pivot);
  return translation && rotationDeg && pivot
    ? { translation, rotationDeg, pivot }
    : null;
}

/** Where a moved face's normal and point stood before `move`. */
export function unmovedFaceGeometry(
  move: PlainMove,
  normal: Vector3,
  at: Vector3
): { normal: Vector3; at: Vector3 } {
  const rotation = rotationFromDegrees(move.rotationDeg);
  // x' = R(x − p) + p + t, so x = Rᵀ(x' − p − t) + p; a normal turns by Rᵀ.
  const back = (v: Vector3): Vector3 => ({
    x: rotation[0].x * v.x + rotation[1].x * v.y + rotation[2].x * v.z,
    y: rotation[0].y * v.x + rotation[1].y * v.y + rotation[2].y * v.z,
    z: rotation[0].z * v.x + rotation[1].z * v.y + rotation[2].z * v.z
  });
  const local = back(minus(minus(at, move.pivot), move.translation));
  return {
    normal: back(normal),
    at: {
      x: local.x + move.pivot.x,
      y: local.y + move.pivot.y,
      z: local.z + move.pivot.z
    }
  };
}

/** A face as a body's topology lists it, as far as matching needs. */
export interface MatchableFace {
  topologyId: string;
  hash: number;
  geometry?: {
    normal?: Vector3;
    centroid?: Vector3;
    center: Vector3;
    area: number;
  };
}

/** The plane check: within 1e-6 in direction and in mm. */
const SAME_PLANE = 1e-6;

/**
 * The committed face a click on the moved preview of the same body means.
 * A rigid Move renames every face but keeps the body's faces and their
 * order, so when both lists hold the same number of faces the clicked
 * face's ordinal names it; that face must then lie, moved back, in the
 * clicked face's plane, or the match is refused. Should the counts differ,
 * the face is told apart from coplanar neighbours by its moved-back centre
 * and its area. Null when nothing matches.
 */
export function committedFaceForPreviewPick<F extends MatchableFace>(
  move: PlainMove,
  previewFaces: readonly F[],
  committedFaces: readonly F[],
  clicked: F
): F | null {
  const shown = clicked.geometry;
  if (!shown?.normal) return null;
  const back = unmovedFaceGeometry(
    move,
    shown.normal,
    shown.centroid ?? shown.center
  );
  const inPlane = (face: F) => {
    const g = face.geometry;
    const at = g?.centroid ?? g?.center;
    if (!g?.normal || !at) return false;
    return (
      dot(g.normal, back.normal) > 1 - SAME_PLANE &&
      Math.abs(dot(minus(at, back.at), back.normal)) < SAME_PLANE
    );
  };
  const index = previewFaces.indexOf(clicked);
  if (index >= 0 && previewFaces.length === committedFaces.length) {
    const same = committedFaces[index]!;
    return inPlane(same) ? same : null;
  }
  // Not one for one: the coplanar face whose centre and area agree.
  let best: F | null = null;
  let nearest = Infinity;
  for (const face of committedFaces) {
    const g = face.geometry;
    if (!g || !inPlane(face)) continue;
    if (Math.abs(g.area - shown.area) > SAME_PLANE * Math.max(1, shown.area))
      continue;
    const at = g.centroid ?? g.center;
    const d = minus(at, back.at);
    const distance = Math.hypot(d.x, d.y, d.z);
    if (distance < nearest) {
      nearest = distance;
      best = face;
    }
  }
  return best !== null && nearest < SAME_PLANE * 1e3 ? best : null;
}
