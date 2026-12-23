import type {
  EdgeWitnessV1,
  FaceAnalyticWitnessV1,
  FaceWitnessV1,
  FeatureId,
  QuantizedTopologyPoint,
  TopologyReferenceV5
} from '@openzcad/shared';

export type {
  EdgeTopologyReferenceV5,
  EdgeWitnessV1,
  FaceAnalyticWitnessV1,
  FaceTopologyReferenceV5,
  FaceWitnessV1,
  QuantizedTopologyPoint,
  TopologyReferenceV5
} from '@openzcad/shared';

import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';
import { edgeTopologyWitnessSignature as edgeSignatureOfWitness } from '@openzcad/shared';
import { fingerprintOfSignature } from './topology-fingerprint';
import { referenceRecaptureHooks } from './reference-recapture-slot';

/**
 * Kernel-neutral persistent-topology contracts from ADR-013.
 *
 * These values contain only frozen ADR-011 quantized integers. Kernel handles,
 * traversal positions, tessellation measurements, and proximity scores are
 * deliberately absent, so callers cannot use this module to silently rebind a
 * reference to nearby geometry.
 */

export type TopologyKind = 'edge' | 'face';

export type TopologyWitnessV1 = EdgeWitnessV1 | FaceWitnessV1;

/**
 * The only safe information available on documents written before schema v5.
 * Resolution retains ADR-011's unique-hash behavior and never treats the hash
 * as an ordinal.
 */
export interface LegacyTopologyHashReference {
  readonly kind: TopologyKind;
  readonly currentHash: number;
}

export interface TopologyLineageIdentity {
  readonly producingFeatureId: FeatureId;
  readonly lineageName: string;
}

export type TopologyLineageOperation =
  | 'primitive'
  | 'sweep'
  | 'imported-step'
  | 'imported-mesh'
  | 'rigid-transform'
  | 'mirror'
  | 'split'
  | 'hole'
  | 'shell'
  | 'solid-offset'
  | 'rib'
  | 'wrap'
  | 'draft'
  | 'thicken'
  | 'pattern'
  | 'boolean'
  | 'fillet'
  | 'chamfer'
  | 'direct-edit';

/**
 * `verified-evolution-only` is deliberately absent: capabilities describe
 * lineage the production adapter actually publishes, not bridge potential.
 */
export type TopologyLineageCapability =
  | { readonly status: 'semantic' }
  | { readonly status: 'derived' }
  | {
      readonly status: 'unsupported';
      readonly fallback: 'hash-only';
      readonly reason: string;
    };

const OPERATION_CAPABILITIES: Readonly<
  Record<TopologyLineageOperation, TopologyLineageCapability>
> = {
  primitive: { status: 'semantic' },
  sweep: { status: 'semantic' },
  /**
   * K0.6. An imported B-rep is the ROOT of its own lineage rather than a
   * transition out of an earlier one, so ADR-013's "imported STEP provenance is
   * hash-only" applies to provenance THROUGH the import, not to identity within
   * it. The name is derived from the import feature plus the face's own
   * independently measured exact witness — document data and geometry, never a
   * kernel handle or a traversal ordinal — which is exactly the `derived`
   * contract that rigid transforms and patterns already use.
   */
  'imported-step': { status: 'derived' },
  'imported-mesh': {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'An imported mesh has no feature provenance: its facets come from the source file, not from an OpenZCAD operation.'
  },
  'rigid-transform': { status: 'derived' },
  mirror: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Mirror lineage is bridge-gated until reflected orientation and the complete output relation are verified.'
  },
  split: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'The kernel split does not report which input face each half-face came from, and both cap faces are new.'
  },
  hole: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'The compound cut behind a hole does not report face ancestry through the bore.'
  },
  shell: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Shell lineage is bridge-gated until removed, offset, and generated faces have a complete output relation.'
  },
  'solid-offset': {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Solid-offset lineage is bridge-gated until every offset and generated face has a complete output relation.'
  },
  rib: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Rib lineage is hash-only until the union with the braced body has a complete output relation.'
  },
  wrap: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Wrap lineage is hash-only until the boolean with the wrapped body has a complete output relation.'
  },
  draft: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason: 'Remus does not expose a verified draft face evolution relation.'
  },
  thicken: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason: 'Remus does not expose a verified thicken face evolution relation.'
  },
  /**
   * Fillet is derived only for generated blend faces whose construction
   * history, exact support witnesses, and one-to-one role all verify. The
   * other operations below retain their shipped hash-only behavior.
   */
  /**
   * Derived per instance. The pattern feature drives the kernel's own
   * `linearPattern` / `circularPattern` / `gridPattern`, so every instance is
   * a rigid copy of the source body under a transform the feature computed
   * itself. An instance face inherits its source face's name carrying the
   * instance ordinal, verified exactly as a rigid transform is: the source
   * witness carried through that instance's transform must match the measured
   * result witness, uniquely. Where the kernel journals the operation, its
   * claimed face map has to pick the same result face as the witness match;
   * a disagreement publishes nothing.
   *
   * Instances that INTERPENETRATE are fused into one solid, and that fuse has
   * no complete output relation, so those results stay hash-only with a
   * diagnostic — the same bar the bridge-gated rows above are held to.
   */
  pattern: { status: 'derived' },
  /**
   * Derived twice and reconciled (ADR-013 boolean row, roadmap K05).
   *
   * The analytic-carrier derivation is unchanged: a result face inherits an
   * operand face's identity when both are the sole faces on one quantized
   * plane or cylinder, measured after production unification.
   *
   * On top of it, a two-operand boolean now runs through the kernel's
   * `cutWithEntityEvolution` / `fuseWithEntityEvolution` /
   * `intersectWithEntityEvolution` entry points, which name the operand face
   * every result face came from. That reaches the two cases the carrier rule
   * has to decline because the geometry alone cannot separate them — a
   * carrier two named operand faces share, and a carrier holding several
   * result faces — so a shared or split CARRIER is no longer hash-only where
   * the kernel resolves it. Its claims are candidate evidence: each one must
   * still satisfy the analytic-carrier witness relation below, the payload
   * must partition the measured result, and a handle the two derivations name
   * differently publishes neither name.
   *
   * What stays hash-only: a source the kernel maps to several result faces
   * (a genuine split has no single heir), a face with no exact analytic
   * carrier, a face the production unification step merged, and every edge
   * the payload marks `unresolved` — the kernel declining, which must never
   * be guessed past.
   *
   * Edges are carried for the `preserved` event only, and only when the
   * result edge's exact witness is the operand edge's. `modified` and
   * `generated` edges have no witness relation to verify a claim against.
   */
  boolean: { status: 'derived' },
  fillet: { status: 'derived' },
  chamfer: {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Chamfer lineage remains hash-only because generated bevel faces are not blend faces.'
  },
  'direct-edit': {
    status: 'unsupported',
    fallback: 'hash-only',
    reason:
      'Direct-edit lineage is bridge-gated until the complete output relation is exposed.'
  }
};

export function topologyLineageCapability(
  operation: TopologyLineageOperation
): TopologyLineageCapability {
  return OPERATION_CAPABILITIES[operation];
}

export type WitnessInspection =
  | { readonly status: 'supported' }
  | { readonly status: 'invalid'; readonly reason: string }
  | { readonly status: 'unsupported'; readonly reason: string };

function isQuantizedInteger(value: number): boolean {
  return Number.isSafeInteger(value);
}

function inspectPoint(
  point: QuantizedTopologyPoint,
  label: string
): WitnessInspection {
  if (
    !Array.isArray(point) ||
    point.length !== 3 ||
    !point.every(isQuantizedInteger)
  ) {
    return {
      status: 'invalid',
      reason: `${label} must contain exactly three safe quantized integers.`
    };
  }
  return { status: 'supported' };
}

function comparePoints(
  left: QuantizedTopologyPoint,
  right: QuantizedTopologyPoint
): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

function isCanonicalDirection(direction: QuantizedTopologyPoint): boolean {
  for (const component of direction) {
    if (component !== 0) {
      return component > 0;
    }
  }
  return false;
}

function isFreeFormClass(value: string): boolean {
  const normalized = value
    .toLowerCase()
    .replaceAll('_', '')
    .replaceAll('-', '');
  return normalized.includes('bspline') || normalized.includes('nurbs');
}

function inspectEdgeWitness(witness: EdgeWitnessV1): WitnessInspection {
  if (witness.curveType.trim().length === 0) {
    return { status: 'invalid', reason: 'Edge curveType must not be empty.' };
  }
  if (!isQuantizedInteger(witness.length)) {
    return {
      status: 'invalid',
      reason: 'Edge length must be a safe quantized integer.'
    };
  }
  if (witness.length < 0) {
    return {
      status: 'invalid',
      reason: 'Edge length must not be negative.'
    };
  }

  if (!witness.closed) {
    const start = inspectPoint(witness.endpoints[0], 'Edge endpoint');
    if (start.status !== 'supported') {
      return start;
    }
    const end = inspectPoint(witness.endpoints[1], 'Edge endpoint');
    if (end.status !== 'supported') {
      return end;
    }
    const midpoint = inspectPoint(witness.midpoint, 'Edge midpoint');
    if (midpoint.status !== 'supported') {
      return midpoint;
    }
    if (comparePoints(witness.endpoints[0], witness.endpoints[1]) > 0) {
      return {
        status: 'invalid',
        reason: 'Open-edge endpoints must be stored in lexicographic order.'
      };
    }
    return { status: 'supported' };
  }

  const center = inspectPoint(witness.center, 'Closed-edge center');
  if (center.status !== 'supported') {
    return center;
  }
  if (witness.axis) {
    const axis = inspectPoint(witness.axis, 'Closed-edge axis');
    if (axis.status !== 'supported') {
      return axis;
    }
    if (!isCanonicalDirection(witness.axis)) {
      return {
        status: 'invalid',
        reason: 'Closed-edge axis must be non-zero and sign-canonical.'
      };
    }
  }
  if (isFreeFormClass(witness.curveType)) {
    return {
      status: 'unsupported',
      reason: 'Closed B-spline/NURBS edges have no cross-kernel exact witness.'
    };
  }
  return { status: 'supported' };
}

function inspectAnalyticWitness(
  witness: FaceAnalyticWitnessV1
): WitnessInspection {
  if (witness.kind === 'none') {
    return { status: 'supported' };
  }
  if (witness.kind === 'plane') {
    const normal = inspectPoint(witness.normal, 'Plane normal');
    if (normal.status !== 'supported') {
      return normal;
    }
    if (!isCanonicalDirection(witness.normal)) {
      return {
        status: 'invalid',
        reason: 'Plane normal must be non-zero and sign-canonical.'
      };
    }
    if (!isQuantizedInteger(witness.offset)) {
      return {
        status: 'invalid',
        reason: 'Plane offset must be a safe quantized integer.'
      };
    }
    return { status: 'supported' };
  }

  const axis = inspectPoint(witness.axis, 'Cylinder axis');
  if (axis.status !== 'supported') {
    return axis;
  }
  if (!isCanonicalDirection(witness.axis)) {
    return {
      status: 'invalid',
      reason: 'Cylinder axis must be non-zero and sign-canonical.'
    };
  }
  const foot = inspectPoint(witness.axisFoot, 'Cylinder axis foot');
  if (foot.status !== 'supported') {
    return foot;
  }
  if (!isQuantizedInteger(witness.radius) || witness.radius < 0) {
    return {
      status: 'invalid',
      reason: 'Cylinder radius must be a non-negative quantized integer.'
    };
  }
  return { status: 'supported' };
}

function inspectFaceWitness(witness: FaceWitnessV1): WitnessInspection {
  if (witness.surfaceType.trim().length === 0) {
    return {
      status: 'invalid',
      reason: 'Face surfaceType must not be empty.'
    };
  }
  if (!isQuantizedInteger(witness.perimeter) || witness.perimeter < 0) {
    return {
      status: 'invalid',
      reason: 'Face perimeter must be a non-negative quantized integer.'
    };
  }
  if (witness.centroid) {
    const centroid = inspectPoint(witness.centroid, 'Face centroid');
    if (centroid.status !== 'supported') {
      return centroid;
    }
  }
  const analytic = inspectAnalyticWitness(witness.analytic);
  if (analytic.status !== 'supported') {
    return analytic;
  }
  const normalizedSurfaceType = witness.surfaceType.toLowerCase();
  if (
    (normalizedSurfaceType === 'plane' && witness.analytic.kind !== 'plane') ||
    (normalizedSurfaceType === 'cylinder' &&
      witness.analytic.kind !== 'cylinder') ||
    (normalizedSurfaceType !== 'plane' &&
      normalizedSurfaceType !== 'cylinder' &&
      witness.analytic.kind !== 'none')
  ) {
    return {
      status: 'invalid',
      reason: 'Face analytic witness must match its exact surface class.'
    };
  }
  if (isFreeFormClass(witness.surfaceType)) {
    if (witness.closure.u !== 'open' || witness.closure.v !== 'open') {
      return {
        status: 'unsupported',
        reason:
          'Closed or unknown B-spline/NURBS surface closure is unsupported.'
      };
    }
  }
  return { status: 'supported' };
}

export function inspectTopologyWitness(
  kind: 'edge',
  witness: EdgeWitnessV1
): WitnessInspection;
export function inspectTopologyWitness(
  kind: 'face',
  witness: FaceWitnessV1
): WitnessInspection;
export function inspectTopologyWitness(
  kind: TopologyKind,
  witness: TopologyWitnessV1
): WitnessInspection {
  return inspectWitnessByKind(kind, witness);
}

function inspectWitnessByKind(
  kind: TopologyKind,
  witness: TopologyWitnessV1
): WitnessInspection {
  return kind === 'edge'
    ? inspectEdgeWitness(witness as EdgeWitnessV1)
    : inspectFaceWitness(witness as FaceWitnessV1);
}

function pointSignature(point: QuantizedTopologyPoint): string {
  return point.join(',');
}

function analyticSignatureOfWitness(witness: FaceAnalyticWitnessV1): string {
  switch (witness.kind) {
    case 'none':
      return '';
    case 'plane':
      return `pl${pointSignature(witness.normal)};d${witness.offset}`;
    case 'cylinder':
      return (
        `cy${pointSignature(witness.axis)};` +
        `ft${pointSignature(witness.axisFoot)};r${witness.radius}`
      );
  }
}

function faceSignatureOfWitness(witness: FaceWitnessV1): string {
  return [
    witness.surfaceType,
    'P',
    witness.perimeter,
    analyticSignatureOfWitness(witness.analytic),
    witness.centroid ? pointSignature(witness.centroid) : 'nc'
  ].join(':');
}

/**
 * M02: a 128-bit name for a face's exact ADR-011 witness, for features that
 * name the faces they add after themselves. The 32-bit fingerprint can name
 * two different faces alike across rebuilds (review: an emboss's bottom and,
 * once its sketch moved, its top), and a lineage name is trusted over the
 * witness, so a name must not collide where the geometry differs. `corners`
 * adds what the witness leaves out (re-check: a trim reflected across its
 * middle keeps its perimeter, vertex centroid and carrier): the caller's
 * exact account of where the face's vertices stand.
 */
export function faceWitnessName(witness: FaceWitnessV1, corners = ''): string {
  const text = `${faceSignatureOfWitness(witness)}|${corners}`;
  // cyrb128: four 32-bit lanes; not cryptographic, and need not be.
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i += 1) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1, h2, h3, h4]
    .map((lane) => (lane >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

export function topologyHashOfWitness(
  kind: 'edge',
  witness: EdgeWitnessV1
): number;
export function topologyHashOfWitness(
  kind: 'face',
  witness: FaceWitnessV1
): number;
export function topologyHashOfWitness(
  kind: TopologyKind,
  witness: TopologyWitnessV1
): number {
  return fingerprintOfSignature(
    kind === 'edge'
      ? edgeSignatureOfWitness(witness as EdgeWitnessV1)
      : faceSignatureOfWitness(witness as FaceWitnessV1)
  );
}

/**
 * The lineage name an imported STEP face or edge carries (K0.6).
 *
 * A modelled body names its topology from the feature contract — a box has an
 * `x.min` face because the command said so. An import has no such contract: the
 * file is the whole of the semantic input, and the only kernel-neutral thing
 * that identifies one face within it is the face's own exact ADR-011 witness.
 * So the name IS the fingerprint, in hex.
 *
 * That satisfies ADR-013's prohibition — this is neither a kernel handle nor a
 * traversal ordinal nor a viewport id, it is a deterministic function of exact
 * geometry — and it makes the name cross-kernel stable everywhere ADR-011
 * fingerprints already are. Uniqueness is not assumed: the callers publish a
 * reference only when the name and the candidate are both one-to-one, so two
 * faces with identical witnesses (a sphere's two hemispheres) publish nothing
 * rather than something ambiguous.
 */
export function importedStepLineageName(
  kind: TopologyKind,
  hash: number
): string {
  return `import.step.${kind}.${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * The exact comparison key behind {@link topologyWitnessesEqual}: two
 * witnesses are equal exactly when their keys are. Lets a caller index many
 * candidates once instead of comparing every pair.
 */
export function topologyWitnessKey(
  kind: TopologyKind,
  witness: TopologyWitnessV1
): string {
  return witnessKey(kind, witness);
}

function witnessKey(kind: TopologyKind, witness: TopologyWitnessV1): string {
  if (kind === 'edge') {
    const edge = witness as EdgeWitnessV1;
    return `edge:${edgeSignatureOfWitness(edge)}`;
  }
  const face = witness as FaceWitnessV1;
  return [
    'face',
    faceSignatureOfWitness(face),
    face.closure.u,
    face.closure.v
  ].join(':');
}

export function topologyWitnessesEqual(
  kind: TopologyKind,
  left: TopologyWitnessV1,
  right: TopologyWitnessV1
): boolean {
  return witnessKey(kind, left) === witnessKey(kind, right);
}

/**
 * A witness derived by transforming quantized coordinates cannot promise the
 * same integers as a witness measured on the transformed body: the source's
 * half-quantum placement error rotates into every component, and the two
 * pipelines round independently. The reals differ by under one quantum, so
 * after both roundings each integer differs by at most ~2. Two quanta of a
 * 1e-6 grid is still sub-nanometre — far inside geometric tolerance — while
 * the surrounding uniqueness gates keep resolution fail-closed: a band that
 * matches two candidates is reported as ambiguous, never bound.
 */
const KNOWN_TRANSFORM_QUANTUM_SLACK = 2;

function quantaNearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= KNOWN_TRANSFORM_QUANTUM_SLACK;
}

function pointsNearlyEqual(
  left: QuantizedTopologyPoint,
  right: QuantizedTopologyPoint
): boolean {
  return (
    quantaNearlyEqual(left[0], right[0]) &&
    quantaNearlyEqual(left[1], right[1]) &&
    quantaNearlyEqual(left[2], right[2])
  );
}

/**
 * Canonicalization picks a direction's sign from its leading nonzero
 * component; noise straddling zero can flip the two pipelines' choices, so a
 * near-match must accept the negated form too.
 */
function directionsNearlyAligned(
  left: QuantizedTopologyPoint,
  right: QuantizedTopologyPoint
): { aligned: boolean; flipped: boolean } {
  if (pointsNearlyEqual(left, right)) {
    return { aligned: true, flipped: false };
  }
  if (pointsNearlyEqual(left, [-right[0], -right[1], -right[2]])) {
    return { aligned: true, flipped: true };
  }
  return { aligned: false, flipped: false };
}

function analyticsNearlyEqual(
  left: FaceAnalyticWitnessV1,
  right: FaceAnalyticWitnessV1
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === 'none') {
    return true;
  }
  if (left.kind === 'plane' && right.kind === 'plane') {
    const alignment = directionsNearlyAligned(left.normal, right.normal);
    return (
      alignment.aligned &&
      quantaNearlyEqual(
        left.offset,
        alignment.flipped ? -right.offset : right.offset
      )
    );
  }
  if (left.kind === 'cylinder' && right.kind === 'cylinder') {
    // Negating the axis leaves the perpendicular foot unchanged, so the foot
    // compares directly under either orientation.
    return (
      directionsNearlyAligned(left.axis, right.axis).aligned &&
      pointsNearlyEqual(left.axisFoot, right.axisFoot) &&
      quantaNearlyEqual(left.radius, right.radius)
    );
  }
  return false;
}

/**
 * Equality up to independent-rounding noise, for matching a witness that was
 * *derived* (transformed in quantized space) against one that was *measured*.
 * Discrete structure — curve/surface type, closedness, closure, null-ness —
 * still compares exactly; only quantized numbers get the slack, and endpoint
 * order and direction sign accept the tie-noise permutations the exact
 * comparators are known to flip on.
 */
export function topologyWitnessesNearlyEqual(
  kind: TopologyKind,
  left: TopologyWitnessV1,
  right: TopologyWitnessV1
): boolean {
  if (kind === 'edge') {
    const first = left as EdgeWitnessV1;
    const second = right as EdgeWitnessV1;
    if (
      first.curveType !== second.curveType ||
      first.closed !== second.closed ||
      !quantaNearlyEqual(first.length, second.length)
    ) {
      return false;
    }
    if (first.closed && second.closed) {
      if (!pointsNearlyEqual(first.center, second.center)) {
        return false;
      }
      if (first.axis === null || second.axis === null) {
        return first.axis === second.axis;
      }
      return directionsNearlyAligned(first.axis, second.axis).aligned;
    }
    if (!first.closed && !second.closed) {
      // Endpoints sort by quantized lexicographic order, which noise can
      // swap when the endpoints tie on a leading axis; accept either pairing.
      return (
        pointsNearlyEqual(first.midpoint, second.midpoint) &&
        ((pointsNearlyEqual(first.endpoints[0], second.endpoints[0]) &&
          pointsNearlyEqual(first.endpoints[1], second.endpoints[1])) ||
          (pointsNearlyEqual(first.endpoints[0], second.endpoints[1]) &&
            pointsNearlyEqual(first.endpoints[1], second.endpoints[0])))
      );
    }
    return false;
  }
  const first = left as FaceWitnessV1;
  const second = right as FaceWitnessV1;
  if (
    first.surfaceType !== second.surfaceType ||
    first.closure.u !== second.closure.u ||
    first.closure.v !== second.closure.v ||
    !quantaNearlyEqual(first.perimeter, second.perimeter)
  ) {
    return false;
  }
  if (first.centroid === null || second.centroid === null) {
    if (first.centroid !== second.centroid) {
      return false;
    }
  } else if (!pointsNearlyEqual(first.centroid, second.centroid)) {
    return false;
  }
  return analyticsNearlyEqual(first.analytic, second.analytic);
}

export type EvolutionRelation =
  | { readonly kind: 'unchanged' }
  | {
      readonly kind: 'known-transform';
      /** Independently derived by applying the document transform exactly. */
      readonly expectedResultWitness: TopologyWitnessV1;
    }
  | { readonly kind: 'analytic-carrier' };

export interface TopologyEvolutionInput {
  readonly operation:
    | 'rigid-transform'
    | 'pattern'
    | 'boolean'
    | 'fillet'
    | 'chamfer'
    | 'direct-edit';
  readonly kind: TopologyKind;
  readonly sourceWitness: TopologyWitnessV1;
  readonly resultWitness: TopologyWitnessV1;
  readonly relation: EvolutionRelation;
}

export interface VerifiedTopologyEvolution {
  readonly status: 'verified';
  readonly operation: 'rigid-transform' | 'pattern' | 'boolean' | 'fillet';
  readonly kind: TopologyKind;
  readonly sourceWitness: TopologyWitnessV1;
  readonly resultWitness: TopologyWitnessV1;
  readonly resultHash: number;
}

export type TopologyEvolutionVerification =
  | VerifiedTopologyEvolution
  | {
      readonly status: 'rejected';
      readonly reason: string;
    }
  | {
      readonly status: 'unsupported';
      readonly fallback: 'hash-only';
      readonly reason: string;
    };

function analyticCarriersEqual(
  kind: TopologyKind,
  sourceWitness: TopologyWitnessV1,
  resultWitness: TopologyWitnessV1
): boolean {
  if (kind !== 'face') {
    return false;
  }
  const source = sourceWitness as FaceWitnessV1;
  const result = resultWitness as FaceWitnessV1;
  if (source.analytic.kind !== result.analytic.kind) {
    return false;
  }
  if (source.analytic.kind === 'plane' && result.analytic.kind === 'plane') {
    return (
      pointSignature(source.analytic.normal) ===
        pointSignature(result.analytic.normal) &&
      source.analytic.offset === result.analytic.offset
    );
  }
  if (
    source.analytic.kind === 'cylinder' &&
    result.analytic.kind === 'cylinder'
  ) {
    return (
      pointSignature(source.analytic.axis) ===
        pointSignature(result.analytic.axis) &&
      pointSignature(source.analytic.axisFoot) ===
        pointSignature(result.analytic.axisFoot) &&
      source.analytic.radius === result.analytic.radius
    );
  }
  return false;
}

/**
 * Quanta (of the linear tolerance) a measured point may sit off a carrier and
 * still be on it: the point and the carrier are rounded independently.
 */
const CARRIER_POINT_SLACK = 4;
/** Direction components are quantized this much finer than coordinates. */
const DIRECTION_QUANTUM_SCALE = 1000;

function pointOnAnalyticCarrier(
  point: QuantizedTopologyPoint,
  analytic: FaceAnalyticWitnessV1
): boolean {
  const tolerance = GEOMETRY_LINEAR_TOLERANCE;
  const slack = CARRIER_POINT_SLACK * tolerance;
  const p = point.map((component) => component * tolerance);
  if (analytic.kind === 'plane') {
    const n = analytic.normal.map(
      (component) => (component * tolerance) / DIRECTION_QUANTUM_SCALE
    );
    const length = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (!(length > 0)) return false;
    const signed = (n[0]! * p[0]! + n[1]! * p[1]! + n[2]! * p[2]!) / length;
    return Math.abs(signed - analytic.offset * tolerance) <= slack;
  }
  if (analytic.kind === 'cylinder') {
    const a = analytic.axis.map(
      (component) => (component * tolerance) / DIRECTION_QUANTUM_SCALE
    );
    const length = Math.hypot(a[0]!, a[1]!, a[2]!);
    if (!(length > 0)) return false;
    const foot = analytic.axisFoot.map((component) => component * tolerance);
    const v = [p[0]! - foot[0]!, p[1]! - foot[1]!, p[2]! - foot[2]!];
    const along = (v[0]! * a[0]! + v[1]! * a[1]! + v[2]! * a[2]!) / length;
    const radial = Math.sqrt(
      Math.max(0, v[0]! ** 2 + v[1]! ** 2 + v[2]! ** 2 - along ** 2)
    );
    return Math.abs(radial - analytic.radius * tolerance) <= slack;
  }
  return false;
}

/**
 * Most a closed circle's axis may lean off a cylinder's axis (the sine of the
 * angle between them) and still be one of its cross-sections: a few direction
 * quanta, far below any modelled tilt.
 */
const CIRCLE_AXIS_PARALLEL_SINE = 1e-6;

/**
 * A closed circle witness as its unit axis and four points a quarter turn
 * apart, in coordinate quanta, or null for any other closed edge. The witness
 * keeps the centre, the axis and the length, and a circle's radius is its
 * length over 2π.
 */
function closedCircleSamples(
  edge: EdgeWitnessV1
): { axis: [number, number, number]; points: QuantizedTopologyPoint[] } | null {
  if (
    !edge.closed ||
    edge.axis === null ||
    edge.curveType.toLowerCase() !== 'circle'
  ) {
    return null;
  }
  const norm = Math.hypot(edge.axis[0], edge.axis[1], edge.axis[2]);
  const radius = edge.length / (2 * Math.PI);
  if (!(norm > 0) || !(radius > CARRIER_POINT_SLACK)) return null;
  const axis = edge.axis.map((component) => component / norm) as [
    number,
    number,
    number
  ];
  // Any unit u ⟂ axis, from the basis vector least along it; v = axis × u.
  const least = axis
    .map((component, index) => ({ index, size: Math.abs(component) }))
    .sort((left, right) => left.size - right.size)[0]!.index;
  const basis: [number, number, number] = [0, 0, 0];
  basis[least] = 1;
  const cross = (
    a: readonly number[],
    b: readonly number[]
  ): [number, number, number] => [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!
  ];
  const raw = cross(axis, basis);
  const rawLength = Math.hypot(...raw);
  const u = raw.map((component) => component / rawLength);
  const v = cross(axis, u);
  const at = (direction: readonly number[], sign: number) =>
    edge.center.map(
      (component, index) => component + sign * radius * direction[index]!
    ) as unknown as QuantizedTopologyPoint;
  return { axis, points: [at(u, 1), at(v, 1), at(u, -1), at(v, -1)] };
}

/**
 * Whether an edge lies on the exact analytic carriers of every given face,
 * within rounding: an open edge by both endpoints and its midpoint, a closed
 * circle by four points a quarter turn apart.
 *
 * This is the evidence a boolean's `generated` edge is held to before it is
 * named after the two operand faces whose intersection the kernel says made
 * it. The edge has no source edge to compare with, so the relation is to its
 * faces: an edge that does not sit on both carriers is not their
 * intersection, whatever the payload claims.
 *
 * Four points settle a circle: a plane holding three of them holds the
 * circle, and a sphere meets a circle off it in at most two points. A
 * cylinder could meet a tilted circle in four, so a circle on a cylinder
 * must also share its axis direction; it is then a cross-section, which
 * three points on the cylinder pin down. A bore's rim where it meets a floor
 * or leaves the far face (#2510) is such a circle. Any other closed edge
 * (an ellipse, a closed spline, a circle without an axis) and a free-form
 * carrier cannot be checked this way and fail closed.
 */
export function edgeLiesOnFaceCarriers(
  edge: EdgeWitnessV1,
  faces: readonly FaceWitnessV1[],
  sphereCarriers: readonly (QuantizedSphereCarrier | undefined)[] = []
): boolean {
  if (faces.length === 0) {
    return false;
  }
  const circle = edge.closed ? closedCircleSamples(edge) : null;
  if (edge.closed && circle === null) {
    return false;
  }
  const points = edge.closed
    ? circle!.points
    : [edge.endpoints[0], edge.endpoints[1], edge.midpoint];
  return faces.every((face, index) => {
    const sphere = sphereCarriers[index];
    if (face.analytic.kind === 'none' && face.surfaceType === 'sphere') {
      return (
        sphere !== undefined &&
        points.every((point) => pointOnSphereCarrier(point, sphere))
      );
    }
    if (circle && face.analytic.kind === 'cylinder') {
      const [x, y, z] = face.analytic.axis;
      const norm = Math.hypot(x, y, z);
      const [a, b, c] = circle.axis;
      if (
        !(norm > 0) ||
        Math.hypot(b * z - c * y, c * x - a * z, a * y - b * x) / norm >
          CIRCLE_AXIS_PARALLEL_SINE
      ) {
        return false;
      }
    }
    return points.every((point) =>
      pointOnAnalyticCarrier(point, face.analytic)
    );
  });
}

/**
 * A sphere measured outside the frozen ADR-011 witness (which has no sphere
 * term): centre and radius in the same coordinate quantum. Supplied by the
 * caller from the kernel's analytic parameters, never persisted.
 */
export interface QuantizedSphereCarrier {
  readonly center: QuantizedTopologyPoint;
  readonly radius: number;
}

function pointOnSphereCarrier(
  point: QuantizedTopologyPoint,
  sphere: QuantizedSphereCarrier
): boolean {
  if (!(sphere.radius > 0)) return false;
  const tolerance = GEOMETRY_LINEAR_TOLERANCE;
  const distance = Math.hypot(
    (point[0] - sphere.center[0]) * tolerance,
    (point[1] - sphere.center[1]) * tolerance,
    (point[2] - sphere.center[2]) * tolerance
  );
  return (
    Math.abs(distance - sphere.radius * tolerance) <=
    CARRIER_POINT_SLACK * tolerance
  );
}

/** Exactly the same quantized sphere: same centre, same radius. */
export function sameSphereCarrier(
  left: QuantizedSphereCarrier | undefined,
  right: QuantizedSphereCarrier | undefined
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    pointSignature(left.center) === pointSignature(right.center) &&
    left.radius === right.radius
  );
}

/**
 * Where an open straight edge sits along a source straight edge's line, as
 * the parameter of its midpoint (0 at the source's first endpoint, 1 at its
 * second), or null when it does not lie on that line.
 *
 * A boolean that trims an edge — the top edge of a plate's side, cut back to
 * where a fused flange now stands — reports it as `modified` with a changed
 * witness, and one it splits reports several pieces from one source. Lying
 * on the source's line, both ends and the middle, is the evidence that a
 * result edge is a remainder of that source rather than some other edge the
 * payload mislabelled; the parameter orders the pieces of a split.
 */
export function straightEdgePositionOnSource(
  result: EdgeWitnessV1,
  source: EdgeWitnessV1
): number | null {
  if (
    result.closed ||
    source.closed ||
    result.curveType !== 'LINE' ||
    source.curveType !== 'LINE'
  ) {
    return null;
  }
  const tolerance = GEOMETRY_LINEAR_TOLERANCE;
  const slack = CARRIER_POINT_SLACK * tolerance;
  const real = (point: QuantizedTopologyPoint) =>
    point.map((component) => component * tolerance);
  const start = real(source.endpoints[0]);
  const end = real(source.endpoints[1]);
  const direction = [
    end[0]! - start[0]!,
    end[1]! - start[1]!,
    end[2]! - start[2]!
  ];
  const length = Math.hypot(direction[0]!, direction[1]!, direction[2]!);
  if (!(length > slack)) return null;
  const unit = direction.map((component) => component / length);
  const along = (point: number[]) =>
    (point[0]! - start[0]!) * unit[0]! +
    (point[1]! - start[1]!) * unit[1]! +
    (point[2]! - start[2]!) * unit[2]!;
  const offLine = (point: number[]) => {
    const t = along(point);
    return Math.hypot(
      point[0]! - (start[0]! + unit[0]! * t),
      point[1]! - (start[1]! + unit[1]! * t),
      point[2]! - (start[2]! + unit[2]! * t)
    );
  };
  const points = [
    real(result.endpoints[0]),
    real(result.endpoints[1]),
    real(result.midpoint)
  ];
  if (points.some((point) => offLine(point) > slack)) {
    return null;
  }
  return along(points[2]!) / length;
}

type OpenEdgeWitness = Extract<EdgeWitnessV1, { closed: false }>;

function isOpenEdgeWitness(edge: EdgeWitnessV1): edge is OpenEdgeWitness {
  return !edge.closed;
}

/**
 * Smallest angle (radians) a piece's midpoint may sit from the wall's seam
 * and still be ordered: a midpoint that close to the cut could fall on either
 * side of it after an edit, so the whole loop declines instead.
 */
const SEAM_ORDER_MARGIN = 1e-3;

/**
 * Orders the pieces of one generated intersection loop around a cylinder
 * wall, or returns null.
 *
 * A boolean that meets a cylinder wall can hand back its intersection with
 * another face as several `generated` edges of the same face pair: the kernel
 * cuts the loop at the wall's own parameter breaks. No piece is "the" edge
 * between the two faces, but each has a fixed place around the wall. The
 * wall carries exactly one seam — a straight line on its carrier, parallel to
 * the axis — and that seam is the angular origin: each piece is placed by the
 * angle of its midpoint about the wall's axis measured from the seam, turning
 * right-handed about the canonical axis direction.
 *
 * Fails closed when any piece is not open or does not lie on the wall, when
 * there is not exactly one seam line on the wall's carrier among
 * `resultEdges`, when a midpoint sits within {@link SEAM_ORDER_MARGIN} of the
 * seam, or when two midpoints share an angle. The returned array is the
 * pieces' indices in order.
 */
export function orderPiecesAroundCylinderSeam(
  pieces: readonly EdgeWitnessV1[],
  wall: FaceAnalyticWitnessV1,
  resultEdges: readonly EdgeWitnessV1[]
): number[] | null {
  if (wall.kind !== 'cylinder' || pieces.length < 2) return null;
  const open = pieces.filter(isOpenEdgeWitness);
  if (
    open.length !== pieces.length ||
    open.some(
      (piece) =>
        ![piece.endpoints[0], piece.endpoints[1], piece.midpoint].every(
          (point) => pointOnAnalyticCarrier(point, wall)
        )
    )
  ) {
    return null;
  }
  const tolerance = GEOMETRY_LINEAR_TOLERANCE;
  const axisRaw = wall.axis.map(
    (component) => (component * tolerance) / DIRECTION_QUANTUM_SCALE
  );
  const axisLength = Math.hypot(axisRaw[0]!, axisRaw[1]!, axisRaw[2]!);
  if (!(axisLength > 0)) return null;
  const axis = axisRaw.map((component) => component / axisLength);
  const foot = wall.axisFoot.map((component) => component * tolerance);
  const radial = (point: QuantizedTopologyPoint) => {
    const v = point.map(
      (component, index) => component * tolerance - foot[index]!
    );
    const along = v[0]! * axis[0]! + v[1]! * axis[1]! + v[2]! * axis[2]!;
    return v.map((component, index) => component - along * axis[index]!);
  };
  const seams = resultEdges.filter(isOpenEdgeWitness).filter((edge) => {
    if (edge.curveType !== 'LINE') return false;
    const points = [edge.endpoints[0], edge.endpoints[1], edge.midpoint];
    if (!points.every((point) => pointOnAnalyticCarrier(point, wall))) {
      return false;
    }
    const a = radial(edge.endpoints[0]);
    const b = radial(edge.endpoints[1]);
    return (
      Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) <=
      CARRIER_POINT_SLACK * tolerance
    );
  });
  if (seams.length !== 1) return null;
  const origin = radial(seams[0]!.midpoint);
  const originLength = Math.hypot(origin[0]!, origin[1]!, origin[2]!);
  if (!(originLength > 0)) return null;
  const e1 = origin.map((component) => component / originLength);
  const e2 = [
    axis[1]! * e1[2]! - axis[2]! * e1[1]!,
    axis[2]! * e1[0]! - axis[0]! * e1[2]!,
    axis[0]! * e1[1]! - axis[1]! * e1[0]!
  ];
  const angles = open.map((piece) => {
    const r = radial(piece.midpoint);
    const angle = Math.atan2(
      r[0]! * e2[0]! + r[1]! * e2[1]! + r[2]! * e2[2]!,
      r[0]! * e1[0]! + r[1]! * e1[1]! + r[2]! * e1[2]!
    );
    return angle < 0 ? angle + 2 * Math.PI : angle;
  });
  if (
    angles.some(
      (angle) =>
        angle < SEAM_ORDER_MARGIN || angle > 2 * Math.PI - SEAM_ORDER_MARGIN
    )
  ) {
    return null;
  }
  const order = angles.map((_, index) => index);
  order.sort((left, right) => angles[left]! - angles[right]!);
  for (let index = 1; index < order.length; index += 1) {
    if (
      angles[order[index]!]! - angles[order[index - 1]!]! <
      SEAM_ORDER_MARGIN
    ) {
      return null;
    }
  }
  return order;
}

export function verifyTopologyEvolution(
  input: TopologyEvolutionInput
): TopologyEvolutionVerification {
  if (input.operation === 'chamfer' || input.operation === 'direct-edit') {
    const unsupported = topologyLineageCapability(input.operation);
    if (unsupported.status === 'unsupported') {
      return unsupported;
    }
    return {
      status: 'rejected',
      reason: 'Unsupported-operation capability table is inconsistent.'
    };
  }

  const sourceInspection = inspectWitnessByKind(
    input.kind,
    input.sourceWitness
  );
  if (sourceInspection.status !== 'supported') {
    return {
      status: 'rejected',
      reason: `Source witness is ${sourceInspection.status}: ${sourceInspection.reason}`
    };
  }
  const resultInspection = inspectWitnessByKind(
    input.kind,
    input.resultWitness
  );
  if (resultInspection.status !== 'supported') {
    return {
      status: 'rejected',
      reason: `Result witness is ${resultInspection.status}: ${resultInspection.reason}`
    };
  }

  let compatible = false;
  switch (input.relation.kind) {
    case 'unchanged':
      compatible = topologyWitnessesEqual(
        input.kind,
        input.sourceWitness,
        input.resultWitness
      );
      break;
    case 'known-transform': {
      // A pattern instance is a rigid copy under a transform the feature
      // computed from the document, so the same evidence standard applies:
      // the source witness carried through that transform, compared exactly.
      if (
        input.operation !== 'rigid-transform' &&
        input.operation !== 'pattern'
      ) {
        return {
          status: 'rejected',
          reason:
            'Known-transform evidence is valid only for rigid transforms and pattern instances.'
        };
      }
      const expectedInspection = inspectWitnessByKind(
        input.kind,
        input.relation.expectedResultWitness
      );
      // The expected witness was derived in quantized space, so it carries
      // rounding noise a measured witness does not; exact integer equality
      // here would reject every rotation that is not grid-preserving.
      compatible =
        expectedInspection.status === 'supported' &&
        topologyWitnessesNearlyEqual(
          input.kind,
          input.relation.expectedResultWitness,
          input.resultWitness
        );
      break;
    }
    case 'analytic-carrier':
      if (input.operation !== 'boolean' && input.operation !== 'fillet') {
        return {
          status: 'rejected',
          reason:
            'Analytic-carrier evidence is enabled only for gated boolean and fillet transitions.'
        };
      }
      compatible = analyticCarriersEqual(
        input.kind,
        input.sourceWitness,
        input.resultWitness
      );
      break;
  }

  if (!compatible) {
    return {
      status: 'rejected',
      reason: `The ${input.relation.kind} witness relation does not match exactly.`
    };
  }

  return {
    status: 'verified',
    operation: input.operation,
    kind: input.kind,
    sourceWitness: input.sourceWitness,
    resultWitness: input.resultWitness,
    resultHash:
      input.kind === 'edge'
        ? topologyHashOfWitness('edge', input.resultWitness as EdgeWitnessV1)
        : topologyHashOfWitness('face', input.resultWitness as FaceWitnessV1)
  };
}

export type CandidateLineage =
  | {
      readonly source: 'semantic' | 'derived';
      readonly identity: TopologyLineageIdentity;
    }
  | {
      readonly source: 'kernel-evolution';
      readonly identity: TopologyLineageIdentity;
      readonly verification: TopologyEvolutionVerification;
    };

interface TopologyResolutionCandidateCommon {
  readonly currentHash: number;
  readonly witnessVersion: 1;
  readonly lineage?: CandidateLineage;
  /** Opaque caller value, such as a kernel-local sub-shape handle. */
  readonly value?: unknown;
}

export interface EdgeTopologyResolutionCandidate extends TopologyResolutionCandidateCommon {
  readonly kind: 'edge';
  readonly witness: EdgeWitnessV1;
}

export interface FaceTopologyResolutionCandidate extends TopologyResolutionCandidateCommon {
  readonly kind: 'face';
  readonly witness: FaceWitnessV1;
}

export type TopologyResolutionCandidate =
  EdgeTopologyResolutionCandidate | FaceTopologyResolutionCandidate;

export type LineageAvailability =
  | { readonly status: 'available' }
  /**
   * The body publishes lineage, but not for every entity: some transition in
   * its history published no name for some faces or edges (ADR-013
   * "explicitly marked no lineage"). A name the body still publishes resolves
   * exactly as under `available`, and its ambiguity or unverified evidence is
   * still terminal. A name the body no longer publishes anywhere may be
   * lineage that was never carried rather than an entity that is gone, so it
   * takes ADR-013 step 2 — the stored hash plus the exact stored witness,
   * unique — restricted to entities the body publishes no name for. It can
   * never move a reference onto an entity that carries a different name.
   */
  | { readonly status: 'partial' }
  | {
      readonly status: 'unsupported';
      readonly operation: TopologyLineageOperation;
      readonly reason?: string;
    };

export type TopologyResolutionFailureReason =
  | 'invalid-reference'
  | 'unsupported-witness'
  | 'lineage-not-found'
  | 'lineage-unverified'
  | 'ambiguous-lineage'
  | 'hash-not-found'
  | 'ambiguous-hash';

export type TopologyResolutionResult =
  | {
      readonly status: 'resolved';
      readonly via: 'lineage' | 'hash-fallback' | 'legacy-hash';
      readonly candidate: TopologyResolutionCandidate;
    }
  | {
      readonly status: 'failed';
      readonly reason: TopologyResolutionFailureReason;
      readonly message: string;
    };

function isTopologyReferenceV5(
  reference: TopologyReferenceV5 | LegacyTopologyHashReference
): reference is TopologyReferenceV5 {
  return 'producingFeatureId' in reference;
}

function validLineageIdentity(identity: TopologyLineageIdentity): boolean {
  return (
    String(identity.producingFeatureId).trim().length > 0 &&
    identity.lineageName.trim().length > 0
  );
}

function sameLineageIdentity(
  left: TopologyLineageIdentity,
  right: TopologyLineageIdentity
): boolean {
  return (
    left.producingFeatureId === right.producingFeatureId &&
    left.lineageName === right.lineageName
  );
}

function candidateInspection(
  candidate: TopologyResolutionCandidate
): WitnessInspection {
  const inspection =
    candidate.kind === 'edge'
      ? inspectTopologyWitness('edge', candidate.witness)
      : inspectTopologyWitness('face', candidate.witness);
  if (inspection.status !== 'supported') {
    return inspection;
  }
  const expectedHash =
    candidate.kind === 'edge'
      ? topologyHashOfWitness('edge', candidate.witness)
      : topologyHashOfWitness('face', candidate.witness);
  if (candidate.currentHash !== expectedHash) {
    return {
      status: 'invalid',
      reason: 'Candidate hash does not match its exact witness.'
    };
  }
  return { status: 'supported' };
}

function kernelEvolutionIsBound(
  candidate: TopologyResolutionCandidate,
  lineage: Extract<CandidateLineage, { source: 'kernel-evolution' }>
): boolean {
  const verification = lineage.verification;
  return (
    verification.status === 'verified' &&
    verification.kind === candidate.kind &&
    verification.resultHash === candidate.currentHash &&
    topologyWitnessesEqual(
      candidate.kind,
      verification.resultWitness,
      candidate.witness
    )
  );
}

/** A named candidate whose own witness, and kernel claim if any, hold up. */
function lineageCandidateBound(
  candidate: TopologyResolutionCandidate
): boolean {
  const lineage = candidate.lineage;
  return (
    candidateInspection(candidate).status === 'supported' &&
    lineage !== undefined &&
    (lineage.source !== 'kernel-evolution' ||
      kernelEvolutionIsBound(candidate, lineage))
  );
}

/**
 * Whether one face name is the other under one or more `boolean.face.operand.0.`
 * prefixes: the first operand's face, which an inactive Boolean passes through.
 */
function operandSlotAlias(left: string, right: string): boolean {
  const [outer, inner] =
    left.length > right.length ? [left, right] : [right, left];
  return (
    outer.endsWith(inner) &&
    /^(?:boolean\.face\.operand\.0\.)+$/.test(
      outer.slice(0, outer.length - inner.length)
    )
  );
}

function resolveByHash(
  reference: TopologyReferenceV5 | LegacyTopologyHashReference,
  candidates: readonly TopologyResolutionCandidate[],
  via: 'hash-fallback' | 'legacy-hash'
): TopologyResolutionResult {
  const matches = candidates.filter((candidate) => {
    if (
      candidate.kind !== reference.kind ||
      candidate.currentHash !== reference.currentHash ||
      candidateInspection(candidate).status !== 'supported'
    ) {
      return false;
    }
    if (!isTopologyReferenceV5(reference)) {
      return true;
    }
    return topologyWitnessesEqual(
      reference.kind,
      reference.witness,
      candidate.witness
    );
  });

  if (matches.length === 1) {
    return { status: 'resolved', via, candidate: matches[0]! };
  }
  if (matches.length > 1) {
    return {
      status: 'failed',
      reason: 'ambiguous-hash',
      message: `The selected ${reference.kind} hash matches multiple exact candidates.`
    };
  }
  return {
    status: 'failed',
    reason: 'hash-not-found',
    message: `The selected ${reference.kind} no longer has a unique exact hash match.`
  };
}

/**
 * Resolves only exact, unique candidates. A v5 lineage failure is terminal;
 * hash fallback is enabled solely for legacy references or an operation that
 * the caller explicitly marks unsupported by ADR-013.
 */
export function resolveTopologyReference(
  reference: TopologyReferenceV5 | LegacyTopologyHashReference,
  candidates: readonly TopologyResolutionCandidate[],
  lineageAvailability: LineageAvailability = { status: 'available' }
): TopologyResolutionResult {
  const hooks = referenceRecaptureHooks();
  return hooks
    ? hooks.resolveTopology(
        reference,
        candidates,
        lineageAvailability,
        (next) =>
          resolveTopologyReferenceDirect(next, candidates, lineageAvailability)
      )
    : resolveTopologyReferenceDirect(
        reference,
        candidates,
        lineageAvailability
      );
}

function resolveTopologyReferenceDirect(
  reference: TopologyReferenceV5 | LegacyTopologyHashReference,
  candidates: readonly TopologyResolutionCandidate[],
  lineageAvailability: LineageAvailability
): TopologyResolutionResult {
  if (
    !Number.isSafeInteger(reference.currentHash) ||
    reference.currentHash <= 0
  ) {
    return {
      status: 'failed',
      reason: 'invalid-reference',
      message: 'Topology reference hash must be a positive safe integer.'
    };
  }
  if (!isTopologyReferenceV5(reference)) {
    return resolveByHash(reference, candidates, 'legacy-hash');
  }
  if (!validLineageIdentity(reference)) {
    return {
      status: 'failed',
      reason: 'invalid-reference',
      message:
        'Topology lineage identity must contain a feature and stable name.'
    };
  }
  const referenceInspection =
    reference.kind === 'edge'
      ? inspectTopologyWitness('edge', reference.witness)
      : inspectTopologyWitness('face', reference.witness);
  if (referenceInspection.status !== 'supported') {
    return {
      status: 'failed',
      reason:
        referenceInspection.status === 'unsupported'
          ? 'unsupported-witness'
          : 'invalid-reference',
      message: referenceInspection.reason
    };
  }
  const referenceHash =
    reference.kind === 'edge'
      ? topologyHashOfWitness('edge', reference.witness)
      : topologyHashOfWitness('face', reference.witness);
  if (referenceHash !== reference.currentHash) {
    return {
      status: 'failed',
      reason: 'invalid-reference',
      message: 'Topology reference hash does not match its exact witness.'
    };
  }

  if (lineageAvailability.status === 'unsupported') {
    return resolveByHash(reference, candidates, 'hash-fallback');
  }

  const identity: TopologyLineageIdentity = reference;
  const namedCandidates = candidates.filter(
    (candidate) =>
      candidate.kind === reference.kind &&
      candidate.lineage &&
      sameLineageIdentity(candidate.lineage.identity, identity)
  );
  const compatible = namedCandidates.filter(lineageCandidateBound);

  if (compatible.length === 1) {
    return {
      status: 'resolved',
      via: 'lineage',
      candidate: compatible[0]!
    };
  }
  if (compatible.length > 1) {
    return {
      status: 'failed',
      reason: 'ambiguous-lineage',
      message: `The selected ${reference.kind} lineage resolves to multiple compatible candidates.`
    };
  }
  if (namedCandidates.length > 0) {
    return {
      status: 'failed',
      reason: 'lineage-unverified',
      message: `The selected ${reference.kind} lineage has no witness-verified candidate.`
    };
  }
  // #3253: a conditional Boolean passes its first operand's faces through
  // under their own names while off, and names them after operand slot 0
  // while on. Either name stands for the other only on the one such face whose
  // exact witness is unchanged, under a name no other face carries: a face the
  // cut changed refuses. A tool's face never qualifies: a Subtract's cavity
  // wall can share the unoriented witness of a target face that has moved.
  const passedThrough = candidates.filter(
    (candidate) =>
      reference.kind === 'face' &&
      candidate.kind === 'face' &&
      candidate.lineage !== undefined &&
      operandSlotAlias(
        candidate.lineage.identity.lineageName,
        identity.lineageName
      ) &&
      lineageCandidateBound(candidate) &&
      topologyWitnessesEqual('face', reference.witness, candidate.witness)
  );
  const alias = passedThrough[0]?.lineage?.identity;
  if (
    alias &&
    passedThrough.length === 1 &&
    candidates.filter(
      (candidate) =>
        candidate.lineage &&
        sameLineageIdentity(candidate.lineage.identity, alias)
    ).length === 1
  ) {
    return { status: 'resolved', via: 'lineage', candidate: passedThrough[0]! };
  }
  if (lineageAvailability.status === 'partial') {
    const fallback = resolveByHash(
      reference,
      candidates.filter((candidate) => !candidate.lineage),
      'hash-fallback'
    );
    if (fallback.status === 'resolved') {
      return fallback;
    }
  }
  return {
    status: 'failed',
    reason: 'lineage-not-found',
    message:
      reference.kind === 'face' && splitGearCapPart(identity.lineageName)
        ? "The selected part of the gear's end cap no longer exists. Re-pick the face."
        : `The selected ${reference.kind} lineage no longer exists.`
  };
}

/**
 * The body's part of an end cap that partial gear teeth split (M14, schema
 * v55), `gear.face.cap.start|end.body`, under whatever later feature carries
 * the name. Only the refusal's wording reads it: once the caps rejoin, a
 * reference to that part refuses rather than resolving to any other face.
 */
function splitGearCapPart(lineageName: string): boolean {
  return /(?:^|\.)gear\.face\.cap\.(?:start|end)\.body(?:\[\d+\])?$/.test(
    lineageName
  );
}

/**
 * The availability a caller with a lineage state passes for one kind of
 * entity: `partial` when some candidate of that kind carries no name, so a
 * stored name the body lost may still take the exact-witness fallback onto
 * one of those unnamed entities; `available` when the body names them all.
 */
export function lineageAvailabilityFor(
  kind: TopologyKind,
  candidates: readonly TopologyResolutionCandidate[]
): LineageAvailability {
  return candidates.some(
    (candidate) => candidate.kind === kind && !candidate.lineage
  )
    ? { status: 'partial' }
    : { status: 'available' };
}
