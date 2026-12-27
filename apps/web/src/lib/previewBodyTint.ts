import {
  PREVIEW_BODY_COLOR,
  type FaceTopology,
  type GeometryBodyRepresentation,
  type Vector3
} from '@openzcad/shared';

/**
 * A result that keeps faces the part already has: drawn in its own colour,
 * with only `previewFaces` in the preview hue.
 */
export interface PreviewTintedBody extends GeometryBodyRepresentation {
  previewFaces?: readonly FaceTopology[];
}

function sameGeometry(
  preview: GeometryBodyRepresentation,
  applied: GeometryBodyRepresentation | undefined
): boolean {
  if (!applied) return false;
  if (preview === applied || preview.mesh === applied.mesh) return true;
  const a = preview.projectionRevision;
  const b = applied.projectionRevision;
  if (a && b && a.session === b.session) return a.geometry === b.geometry;
  // A rebuild may copy buffers without changing the body. Compare exact
  // display values when no shared projection identity is available.
  return (['vertices', 'indices'] as const).every((key) => {
    const left = preview.mesh[key];
    const right = applied.mesh[key];
    return left.length === right.length && left.every((v, i) => v === right[i]);
  });
}

/** How much of a trimmed or grown face has to lie on the one it was. */
const KEPT_FACE_OVERLAP = 0.5;

/** The slack two exact surfaces are still one surface in, in model units. */
const SURFACE_TOLERANCE = 1e-6;

type Box = readonly [number[], number[]];

interface AppliedFace {
  face: FaceTopology;
  body: GeometryBodyRepresentation;
  box?: Box;
}

function faceBox(body: GeometryBodyRepresentation, face: FaceTopology): Box {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  const { vertices, indices } = body.mesh;
  const end = (face.triangleStart + face.triangleCount) * 3;
  for (let i = face.triangleStart * 3; i < end; i += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = vertices[indices[i]! * 3 + axis]!;
      low[axis] = Math.min(low[axis]!, value);
      high[axis] = Math.max(high[axis]!, value);
    }
  }
  return [low, high];
}

/** How much of `box` lies in `other`: 0 to 1, along the axes it extends in. */
function overlap(box: Box, other: Box): number {
  let share = 1;
  for (let axis = 0; axis < 3; axis += 1) {
    const [low, high] = [box[0][axis]!, box[1][axis]!];
    const common =
      Math.min(high, other[1][axis]!) - Math.max(low, other[0][axis]!);
    if (common < -SURFACE_TOLERANCE) return 0;
    if (high - low > SURFACE_TOLERANCE) share *= common / (high - low);
  }
  return share;
}

/**
 * Where a face on the same surface is filed: its kind, and how far out its
 * plane is or how wide its cylinder, to the hundredth. Two keys when that
 * lies on the edge between two. Every face of a scaled import is new, and
 * read against each of the part's in turn 5000 of them held the page up.
 */
function surfaceKeys({ geometry }: FaceTopology): string[] {
  const size = geometry?.normal ? geometry.planeOffset : geometry?.radius;
  if (size === undefined) return [];
  const [low, high] = [size - SURFACE_TOLERANCE, size + SURFACE_TOLERANCE].map(
    (edge) => `${geometry!.surfaceType}:${Math.round(edge * 100)}`
  ) as [string, string];
  return low === high ? [low] : [low, high];
}

/** The two faces are cut from one plane, or from one cylinder. */
function sameSurface(a: FaceTopology, b: FaceTopology): boolean {
  const p = a.geometry;
  const q = b.geometry;
  if (!p || !q || p.surfaceType !== q.surfaceType) return false;
  const dot = (u: Vector3, v: Vector3) => u.x * v.x + u.y * v.y + u.z * v.z;
  if (p.normal && q.normal) {
    return (
      p.planeOffset !== undefined &&
      q.planeOffset !== undefined &&
      Math.abs(p.planeOffset - q.planeOffset) < SURFACE_TOLERANCE &&
      dot(p.normal, q.normal) > 1 - 1e-12
    );
  }
  if (
    p.radius === undefined ||
    q.radius === undefined ||
    Math.abs(p.radius - q.radius) >= SURFACE_TOLERANCE ||
    !p.axisStart ||
    !p.axisEnd ||
    !q.axisStart ||
    !q.axisEnd
  )
    return false;
  const from = q.axisStart;
  const less = (u: Vector3) => ({
    x: u.x - from.x,
    y: u.y - from.y,
    z: u.z - from.z
  });
  const along = less(q.axisEnd);
  const length = Math.hypot(along.x, along.y, along.z);
  return [p.axisStart, p.axisEnd].every((end) => {
    const to = less(end);
    const off = Math.hypot(
      to.y * along.z - to.z * along.y,
      to.z * along.x - to.x * along.z,
      to.x * along.y - to.y * along.x
    );
    return off < SURFACE_TOLERANCE * length;
  });
}

/**
 * The faces of a result the part does not have yet: a hole's wall, a
 * fillet's round, a cut's sides and floor. A face an edit only trimmed or
 * grew is the one it was. Null when nothing tells them apart, a frame
 * drawn before its topology and a result that is new all over (or only
 * loses faces) alike: the whole body is the preview then.
 */
function facesAdded(
  body: GeometryBodyRepresentation,
  applied: ReadonlyMap<string, readonly AppliedFace[]>,
  hashes: ReadonlySet<number>
): FaceTopology[] | null {
  const faces = body.topology?.faces ?? [];
  const added = faces.filter((face) => {
    if (hashes.has(face.hash)) return false;
    let box: Box | undefined;
    return !surfaceKeys(face).some((key) =>
      applied.get(key)?.some((was) => {
        if (!sameSurface(face, was.face)) return false;
        box ??= faceBox(body, face);
        was.box ??= faceBox(was.body, was.face);
        return overlap(box, was.box) >= KEPT_FACE_OVERLAP;
      })
    );
  });
  return added.length > 0 && added.length < faces.length ? added : null;
}

/**
 * Tint unapplied geometry, including edits that retain their body's ID: the
 * faces a command adds, on a part left in its own colour. All over, a 6 mm
 * cut turned the whole box mint and neither it nor the part's colour showed.
 */
export function tintPreviewResultBodies(
  previewBodies: GeometryBodyRepresentation[],
  appliedBodies: Readonly<Record<string, GeometryBodyRepresentation>>
): PreviewTintedBody[] {
  const applied = new Map<string, AppliedFace[]>();
  const hashes = new Set<number>();
  let changed = false;
  const tinted = previewBodies.map((body) => {
    if (sameGeometry(body, appliedBodies[body.bodyId])) return body;
    changed = true;
    if (hashes.size === 0) {
      for (const was of Object.values(appliedBodies)) {
        for (const face of was.topology?.faces ?? []) {
          hashes.add(face.hash);
          const filed = { face, body: was };
          for (const key of surfaceKeys(face)) {
            const there = applied.get(key);
            if (there) there.push(filed);
            else applied.set(key, [filed]);
          }
        }
      }
    }
    const previewFaces = facesAdded(body, applied, hashes);
    return previewFaces
      ? { ...body, previewFaces }
      : { ...body, color: PREVIEW_BODY_COLOR };
  });
  return changed ? tinted : previewBodies;
}
