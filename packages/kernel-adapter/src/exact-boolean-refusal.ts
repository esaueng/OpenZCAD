/**
 * The exact-only boolean contract.
 *
 * Remus's plain `cut` / `fuse` / `intersect` / `fuseAll` are exact-only. Where
 * the exact pipeline cannot produce a result they now THROW rather than hand
 * back a silently approximated, tessellated solid — which is the right
 * behaviour, and the reason the boolean face census that used to catch that
 * fallback is gone. What they throw is a bare `Error` carrying kernel prose,
 * so a caller that only propagates it tells the user "the kernel failed".
 *
 * The typed twins answer the same question as DATA: `cutDetailed`,
 * `fuseDetailed` and `intersectDetailed` return a status, a kernel code and a
 * category. Every boolean in the adapter goes through this module so that
 *
 * - the user reads a named product refusal — which operation refused, on
 *   which bodies, and that the geometry could not be built exactly — and
 * - downstream code branches on {@link ExactBooleanRefusal.category}, never
 *   on the English text of a message.
 *
 * Approximation is deliberately NOT offered as a rescue. Routing a refused
 * pair to `booleanWithQuality` without `exactOnly` was measured on the pinned
 * kernel against two offset unit spheres: it throws "non-manifold result" on
 * the same pair. That trades one failure for a worse one, and an approximate
 * body that would export as flats is exactly what this product refuses to
 * commit.
 */
import { RemusKernel } from './remus-runtime';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import {
  COINCIDENT_CURVED_FACES_REASON,
  CREATES_SEALED_CAVITY_REASON,
  FREEFORM_FACE_CROSSED_REASON,
  KernelRefusal,
  SEALED_CAVITY_REASON,
  kernelDetailString,
  kernelRefusalIn,
  type KernelRefusalCategory
} from './kernel-refusal';
import {
  establishedBooleanCause,
  type BooleanCauseOptions,
  type EstablishedBooleanCause
} from './exact-boolean-cause';

/** The three exact booleans with a typed twin in the pinned kernel. */
export type ExactBooleanOperation = 'cut' | 'fuse' | 'intersect';

/**
 * The kernel's own refusal taxonomy, kept in step with the pin.
 *
 * An alias of the shared {@link KernelRefusalCategory} rather than a second
 * extraction: the kernel classifies a refused boolean out of the same set it
 * uses for every other family, and the seam has exactly one copy of it.
 */
export type BooleanRefusalCategory = KernelRefusalCategory;

const OPERATION_NOUN: Record<ExactBooleanOperation, string> = {
  cut: 'Subtract',
  fuse: 'Union',
  intersect: 'Intersect'
};

/**
 * The kernel's wording for a boolean whose answer is no solid at all,
 * measured on the pin: `empty result: Cut of identical solids` and
 * `empty result: Cut with target fully contained in tool`.
 */
const EMPTY_RESULT = /^empty result\b/i;

const OPERATION_PAST_TENSE: Record<ExactBooleanOperation, string> = {
  cut: 'cut',
  fuse: 'combined',
  intersect: 'intersected'
};

/**
 * How to name the bodies to the person who asked for the operation.
 *
 * A caller that knows what the user called them passes them through; one that
 * is fusing anonymous instances or probing a candidate move does not, and
 * gets the neutral phrasing rather than an invented name.
 */
function operandPhrase(operands: readonly string[] | undefined): string {
  const named = (operands ?? []).filter((name) => name.trim().length > 0);
  if (named.length === 0) {
    return 'these bodies';
  }
  const quoted = named.map((name) => `"${name}"`);
  if (quoted.length === 1) {
    return quoted[0]!;
  }
  return `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)!}`;
}

/**
 * A cause the adapter established for a refused boolean, recorded on
 * `kernelRefusal.reason`: an operand's sealed cavity
 * ({@link sealedCavityDiagnosis}), or one of the configurations
 * `exact-boolean-cause.ts` reads from the operands.
 */
export type BooleanRefusalCause =
  typeof SEALED_CAVITY_REASON | EstablishedBooleanCause;

/**
 * The refusal as a clause, so a caller with its own heading — "Filling the
 * through-hole failed: …" — can say what happened without stacking two
 * headings onto one sentence.
 */
function refusalReason(
  operation: ExactBooleanOperation,
  category: BooleanRefusalCategory,
  subject: string,
  kernelMessage = '',
  cause?: BooleanRefusalCause
): string {
  const verb = OPERATION_PAST_TENSE[operation];
  // Each is proven before it is recorded, so it is stated as the cause; the
  // category sentence below would name none.
  switch (cause) {
    case SEALED_CAVITY_REASON:
      return `${subject} could not be ${verb} exactly because a body has a sealed internal cavity: the same ${OPERATION_NOUN[operation].toLowerCase()} builds once the cavity is ignored`;
    case CREATES_SEALED_CAVITY_REASON:
      return `${subject} could not be ${verb} exactly because the tool lies entirely inside the body, so the cut would leave a sealed internal cavity`;
    case COINCIDENT_CURVED_FACES_REASON:
      return `${subject} could not be ${verb} exactly because a cylindrical face of one lies exactly on a cylindrical face of the other`;
    case FREEFORM_FACE_CROSSED_REASON:
      return `${subject} could not be ${verb} exactly where one passes through a free-form (spline) face of the other`;
    default:
      break;
  }
  // An empty result is an answer, not a failure: the kernel files it under
  // `internal` (code `operation_failed`), but nothing broke — subtracting a
  // body from an identical one, or from a tool that encloses it, leaves
  // nothing. "failed internally" sent people looking for a bug.
  if (EMPTY_RESULT.test(kernelMessage)) {
    if (operation === 'cut') {
      return `subtracting ${subject} would leave nothing, because the tool covers the whole body`;
    }
    if (operation === 'intersect') {
      return `${subject} do not overlap, so nothing would be left`;
    }
  }
  switch (category) {
    case 'quality_refused':
      return `${subject} could not be ${verb} exactly, and an approximate result was declined`;
    case 'unsupported':
      return `${subject} are a combination the exact modeling engine does not support`;
    case 'nonconvergence':
      return `the exact surface intersection between ${subject} did not converge`;
    case 'resource_limit':
      return `${subject} exceeded the exact modeling engine's budget for this operation`;
    case 'tolerance_violation':
      return `${subject} could not be ${verb} within the exact tolerance`;
    case 'invalid_input':
      return `the exact modeling engine rejected the input for ${subject}`;
    case 'invalid_topology':
      return `${subject} produced an invalid topology`;
    case 'cancelled':
      return `the ${OPERATION_NOUN[operation].toLowerCase()} was cancelled`;
    case 'internal':
    default:
      return `the exact modeling engine failed internally on ${subject}`;
  }
}

/**
 * What to say when the exact pipeline declined the pair.
 *
 * Only what holds for every refusal in the category. The retired facet census
 * also told a refused union to "subtract instead — the same operands still
 * cut exactly", which it could say because it fired on a result the engine
 * HAD built; a quality refusal is a far wider trigger and the promise does not
 * survive it. Measured on the pin: a 20×20×10 box unioned with an r3 h10
 * cylinder overlapping it by ~1 µm refuses with `exact_only_unattainable` /
 * `quality_refused`, and `cutDetailed` on that same pair refuses identically
 * — so a user who followed the advice got a second refusal. Advice that fails
 * is worse than no advice.
 *
 * Repositioning is the one move worth suggesting: it is offered as something
 * that sometimes works rather than promised, and it addresses the contact
 * itself.
 */
function refusalRemedy(
  operation: ExactBooleanOperation,
  category: BooleanRefusalCategory,
  kernelMessage = '',
  cause?: BooleanRefusalCause
): string | null {
  switch (cause) {
    // The limit is opening the cavity where the operation asks for it (a
    // pocket whose floor cuts a torus-shaped cavity refuses at that depth,
    // while one clear of the cavity builds and keeps it). Moving the tool
    // would build a different body, not the one requested, so this states
    // the limit and offers no move.
    case SEALED_CAVITY_REASON:
      return 'The exact modeling engine cannot carry this sealed cavity through the operation yet.';
    // No move either: the cavity is the body that was asked for (#2333).
    // The engine does build some enclosed voids (a torus inside a box or
    // inside another torus), so the limit is stated for this one and not
    // for cavities at large.
    case CREATES_SEALED_CAVITY_REASON:
      return 'The exact modeling engine cannot build this enclosed void yet.';
    // Offered as something that sometimes works, never promised. Measured
    // on the pin (#2161): the R4 cutter on the capsule's R4 cap builds at
    // every other radius tried and 1 mm off the cap's axis across the
    // capsule, and still refuses 1 mm along it; the R5 cutter on a lug's R5
    // boss builds at R4.9 and 1 mm off axis, and refuses at R5.001.
    case COINCIDENT_CURVED_FACES_REASON:
      return 'The exact modeling engine cannot work along faces that coincide. A different radius or position sometimes clears it.';
    // Measured on the pin (#2175): the bore that refuses where it breaks out
    // through the spline wall builds with the wall 0.026 mm clear of it.
    case FREEFORM_FACE_CROSSED_REASON:
      return 'The exact modeling engine cannot always split a spline face. Moving the overlap clear of that face avoids it.';
    default:
      break;
  }
  if (EMPTY_RESULT.test(kernelMessage)) {
    if (operation === 'cut') {
      return 'Make the tool smaller or move it so part of the body remains.';
    }
    if (operation === 'intersect') {
      return 'Move the bodies so they overlap, then try again.';
    }
  }
  if (category !== 'quality_refused' && category !== 'tolerance_violation') {
    return null;
  }
  return operation === 'fuse'
    ? 'Repositioning the overlap sometimes clears it; otherwise keep the ' +
        'bodies separate.'
    : 'Repositioning the overlap sometimes clears it.';
}

export interface ExactBooleanRefusalInit {
  operation: ExactBooleanOperation;
  category: BooleanRefusalCategory;
  kernelCode: string;
  kernelMessage: string;
  operands?: readonly string[];
  /**
   * The cause the adapter established for the refusal
   * ({@link withEstablishedCause}); recorded as `kernelRefusal.reason`.
   */
  establishedCause?: BooleanRefusalCause;
  cause?: unknown;
}

/**
 * A boolean the exact pipeline refused, as a typed error.
 *
 * `message` is the whole product sentence; everything before its first
 * newline is what a tool card shows, and the kernel's own code and prose sit
 * behind the detail disclosure — the same split the feature warnings already
 * use. `category` is the branchable field; nothing should parse `message`.
 */
export class ExactBooleanRefusal extends KernelRefusal {
  readonly operation: ExactBooleanOperation;
  readonly operands: readonly string[];

  constructor(init: ExactBooleanRefusalInit) {
    const subject = operandPhrase(init.operands);
    const reason = refusalReason(
      init.operation,
      init.category,
      subject,
      init.kernelMessage,
      init.establishedCause
    );
    const remedy = refusalRemedy(
      init.operation,
      init.category,
      init.kernelMessage,
      init.establishedCause
    );
    super({
      family: 'boolean',
      category: init.category,
      kernelCode: init.kernelCode,
      kernelMessage: init.kernelMessage,
      ...(init.establishedCause ? { kernelReason: init.establishedCause } : {}),
      reason,
      message:
        `${OPERATION_NOUN[init.operation]} refused: ${reason}.` +
        (remedy ? ` ${remedy}` : '') +
        `\nKernel refusal ${init.kernelCode} (${init.category}): ${init.kernelMessage}`,
      ...(init.cause === undefined ? {} : { cause: init.cause })
    });
    this.name = 'ExactBooleanRefusal';
    this.operation = init.operation;
    this.operands = init.operands ?? [];
  }
}

/**
 * The refusal behind an error, however deeply a caller wrapped it.
 *
 * Several call sites add their own context with `{ cause }`, so branching on
 * `instanceof` at the top level alone would lose the category exactly where
 * the added context made the message longest.
 */
export function exactBooleanRefusalOf(
  error: unknown
): ExactBooleanRefusal | null {
  return kernelRefusalIn(
    error,
    (refusal): refusal is ExactBooleanRefusal =>
      refusal instanceof ExactBooleanRefusal
  );
}

/** The refusal clause behind an error, for callers with their own heading. */
export function exactBooleanRefusalReason(error: unknown): string | null {
  return exactBooleanRefusalOf(error)?.reason ?? null;
}

export type ExactBooleanOutcome =
  | { status: 'ok'; solid: number }
  | { status: 'refused'; refusal: ExactBooleanRefusal };

/** The typed twin for `operation`. */
function detailedBoolean(
  kernel: RemusKernel,
  operation: ExactBooleanOperation,
  a: number,
  b: number
) {
  return operation === 'cut'
    ? kernel.cutDetailed(a, b)
    : operation === 'fuse'
      ? kernel.fuseDetailed(a, b)
      : kernel.intersectDetailed(a, b);
}

/**
 * Run one exact boolean and return the kernel's verdict as data.
 *
 * For the probes — "do these two share material?", "would this move fuse?" —
 * a refusal is an answer rather than an exception, and they read this
 * directly. Note that the typed twins report an invalid handle the same way,
 * so a programming error surfaces as `invalid_input` instead of a throw.
 */
export function exactBooleanOutcome(
  kernel: RemusKernel,
  operation: ExactBooleanOperation,
  a: number,
  b: number,
  operands?: readonly string[]
): ExactBooleanOutcome {
  const detailed = detailedBoolean(kernel, operation, a, b);
  if (detailed.status === 'ok') {
    return { status: 'ok', solid: detailed.value };
  }
  const details = detailed.details ?? {};
  return {
    status: 'refused',
    refusal: new ExactBooleanRefusal({
      operation,
      category: detailed.category,
      kernelCode: kernelDetailString(details, 'kernelCode') ?? detailed.code,
      kernelMessage:
        kernelDetailString(details, 'message') ??
        'the exact modeling engine gave no further detail',
      operands
    })
  };
}

/**
 * What rerunning a refused pair with its sealed cavities filled establishes:
 * the cavity is what the engine could not carry, the pair shares no material
 * at all, or nothing.
 */
type CavityDiagnosis = 'sealed_cavity' | 'empty' | null;

/**
 * The least share of a filled intersection that must be measured outside
 * the operands' voids before the real intersection is said to have material.
 *
 * The volumes compared are the kernel's measures of different bodies, each
 * good to rounding that grows with the body's size and distance from the
 * origin, so a smaller difference shows nothing either way. It is a bar for
 * blaming the cavity only. It is never a bar for calling the intersection
 * empty: a millionth of a 1 m cube is 1,000 mm³, and 975 mm³ of material
 * outside the void was once reported as bodies that do not overlap.
 */
const MATERIAL_VOLUME_RATIO = 1e-6;

/**
 * Whether the intersection of two filled operands still has material once
 * the voids are taken back out.
 *
 * `A ∩ B` is the filled intersection minus both operands' voids, so a tool
 * that sits inside a void intersects the filled body and shares nothing with
 * the real one: the answer is no solid, and a cavity that was never going to
 * be carried is not the cause.
 *
 * - `'empty'` only where the kernel itself finds nothing left: each hollow
 *   operand's voids are built as a solid (its filled stand-in minus itself)
 *   and subtracted from the intersection in turn, and the subtraction comes
 *   back with no faces or as the kernel's own empty result ("target fully
 *   contained in tool"). That is the exact classifier's answer, not a
 *   comparison of volumes.
 * - `'sealed_cavity'` where material is measured beyond
 *   {@link MATERIAL_VOLUME_RATIO}: a filled intersection larger than every
 *   void together cannot be swallowed by them, which settles nearly every
 *   pair on two volumes; otherwise what the subtractions left, or, where one
 *   of them refused, the intersection less the part measured inside each
 *   operand's voids. Two operands' voids may overlap each other, so that
 *   last figure counts the overlap twice and can only understate the
 *   material.
 * - null otherwise: nothing is established, and the refusal keeps the words
 *   it had.
 */
function intersectionBeyondVoids(
  scratch: RemusKernel,
  common: number,
  operands: readonly (readonly [own: number, filled: number])[]
): CavityDiagnosis {
  const faceCount = (solid: number) => scratch.getSolidFaces(solid).length;
  if (faceCount(common) === 0) return 'empty';
  const volume = (solid: number) =>
    scratch.volume(solid, MEASUREMENT_DEFLECTION);
  const shared = volume(common);
  const measurable = shared * MATERIAL_VOLUME_RATIO;
  const hollow = operands.filter(([own, filled]) => own !== filled);
  const voidVolume = hollow.reduce(
    (total, [own, filled]) => total + volume(filled) - volume(own),
    0
  );
  if (shared - voidVolume > measurable) return 'sealed_cavity';

  const voids: number[] = [];
  for (const [own, filled] of hollow) {
    const built = detailedBoolean(scratch, 'cut', filled, own);
    if (built.status !== 'ok') return null;
    voids.push(built.value);
  }
  // What is left of the intersection outside the voids taken out so far;
  // null once a subtraction refused for a reason other than leaving nothing.
  let outside: number | null = common;
  for (const cavity of voids) {
    const cut = detailedBoolean(scratch, 'cut', outside, cavity);
    if (cut.status === 'ok') {
      if (faceCount(cut.value) === 0) return 'empty';
      outside = cut.value;
      continue;
    }
    if (
      EMPTY_RESULT.test(kernelDetailString(cut.details ?? {}, 'message') ?? '')
    ) {
      return 'empty';
    }
    outside = null;
    break;
  }
  if (outside !== null) {
    return volume(outside) > measurable ? 'sealed_cavity' : null;
  }
  let inVoids = 0;
  for (const cavity of voids) {
    const overlap = detailedBoolean(scratch, 'intersect', common, cavity);
    if (overlap.status !== 'ok') return null;
    if (faceCount(overlap.value) > 0) inVoids += volume(overlap.value);
  }
  return shared - inVoids > measurable ? 'sealed_cavity' : null;
}

/**
 * What a refused pair's sealed cavities have to do with the refusal.
 *
 * A body with a sealed cavity has an inner shell, and `getSolidShells`
 * lists the outer one first. The pair is rerun with each such operand
 * replaced by its outer shell as a solid of its own, which is the same body
 * with its voids filled. If that builds, the cavity is what stopped the real
 * pair, provided the body the real pair should build has material:
 *
 * - Subtract and Union always do. A filled tool has no void for the rest of
 *   the target to hide in, so whatever the filled subtraction leaves reaches
 *   the target's material; a union is never nothing. Both answers keep the
 *   cavity (a tool inside the void removes nothing, or adds an island), so
 *   the cavity is what the engine could not carry.
 * - Intersect may not: see {@link intersectionBeyondVoids}.
 *
 * It runs in a kernel of its own. The two operands are copied in through
 * their serialized form and the whole kernel is freed afterwards, so the
 * document's arena is only read: nothing is allocated in it and nothing is
 * retired from it. Retiring scratch from the document kernel scanned its
 * live arena for references, which made one refusal cost grow with every
 * unrelated body in the document and left retired slots behind each time.
 *
 * Null for a pair without a cavity, a pair that refuses filled as well, and
 * a kernel that cannot answer: then no cause is established and none is
 * stated.
 */
function sealedCavityDiagnosis(
  kernel: RemusKernel,
  operation: ExactBooleanOperation,
  a: number,
  b: number
): CavityDiagnosis {
  let scratch: RemusKernel | null = null;
  try {
    if (
      kernel.getSolidShells(a).length <= 1 &&
      kernel.getSolidShells(b).length <= 1
    ) {
      return null;
    }
    const isolated = new RemusKernel();
    scratch = isolated;
    const own = isolated.deserializeSolids(
      kernel.serializeSolids(Uint32Array.of(a, b))
    );
    const [ownA, ownB] = [own[0], own[1]];
    if (own.length !== 2 || ownA === undefined || ownB === undefined) {
      return null;
    }
    const filled = (solid: number): number => {
      const shells = isolated.getSolidShells(solid);
      return shells.length > 1 ? isolated.solidFromShell(shells[0]!) : solid;
    };
    const filledA = filled(ownA);
    const filledB = ownB === ownA ? filledA : filled(ownB);
    const retry = detailedBoolean(isolated, operation, filledA, filledB);
    if (retry.status !== 'ok') return null;
    if (operation !== 'intersect') return 'sealed_cavity';
    return intersectionBeyondVoids(
      isolated,
      retry.value,
      ownB === ownA
        ? [[ownA, filledA]]
        : [
            [ownA, filledA],
            [ownB, filledB]
          ]
    );
  } catch {
    // The diagnosis could not run; the refusal it was explaining stands.
    return null;
  } finally {
    scratch?.free();
  }
}

/**
 * A refusal with what its operands' sealed cavities establish about it.
 *
 * The exact pipeline sorts a result's closed shells into outer and cavity
 * shells by a signed volume. Before Remus 1c7415d that read zero for a shell
 * of a cylinder wall and two round caps, so a boolean that kept such a
 * cavity refused as `exact_only_unattainable` wherever the tool sat (issues
 * #2383 and #2385), and the category's sentence advised repositioning the
 * overlap. That pin reads those shells by their surface flux
 * (esaueng/remus#2287), and Remus c1aa1cd (esaueng/remus#2319) reads a
 * torus-shaped cavity's shell too, so a through hole beside one builds. A
 * pocket whose floor cuts a torus-shaped cavity still refuses (the kernel
 * cannot split that torus face), as does an island united inside a void.
 *
 * {@link sealedCavityDiagnosis} reruns the refused pair with the cavities
 * filled, on the failure path only. It is diagnosis, never a rescue: the
 * filled result is discarded with the kernel it was built in, and a pair
 * that refuses filled as well keeps the refusal it had. Where the rerun shows
 * an intersection that lies wholly inside a void, the pair shares no
 * material and the refusal is the one an empty intersection always gets
 * ({@link refuseEmptyIntersection}), not a cavity the engine could not
 * carry. Probes that read a refusal as an answer call
 * {@link exactBooleanOutcome} and never pay for it.
 */
export function withSealedCavityCause(
  kernel: RemusKernel,
  refusal: ExactBooleanRefusal,
  a: number,
  b: number
): ExactBooleanRefusal {
  if (
    refusal.category !== 'quality_refused' ||
    refusal.kernelCode !== 'exact_only_unattainable' ||
    refusal.kernelReason !== undefined
  ) {
    return refusal;
  }
  const diagnosis = sealedCavityDiagnosis(kernel, refusal.operation, a, b);
  if (diagnosis === null) return refusal;
  if (diagnosis === 'empty') {
    return emptyIntersectionRefusal(refusal.operands, refusal.cause);
  }
  return new ExactBooleanRefusal({
    operation: refusal.operation,
    category: refusal.category,
    kernelCode: refusal.kernelCode,
    kernelMessage: refusal.kernelMessage,
    operands: refusal.operands,
    establishedCause: SEALED_CAVITY_REASON,
    ...(refusal.cause === undefined ? {} : { cause: refusal.cause })
  });
}

/**
 * A refusal with the cause its operands establish, where they establish one.
 *
 * An operand's sealed cavity is read first ({@link withSealedCavityCause}),
 * then the configurations `exact-boolean-cause.ts` reads: a tool wholly
 * inside its target, coincident cylindrical faces, a free-form face crossed
 * (issues #2333, #2161, #2175). Each of those refuses on the pin as
 * `exact_only_unattainable`, whose sentence could only advise repositioning
 * the overlap.
 *
 * Diagnosis on the failure path, never a rescue: a refusal with no
 * established cause is returned as it came, and probes that read a refusal
 * as an answer call {@link exactBooleanOutcome} and never pay for it.
 */
export function withEstablishedCause(
  kernel: RemusKernel,
  refusal: ExactBooleanRefusal,
  a: number,
  b: number,
  options?: BooleanCauseOptions
): ExactBooleanRefusal {
  const cavity = withSealedCavityCause(kernel, refusal, a, b);
  if (
    cavity !== refusal ||
    refusal.category !== 'quality_refused' ||
    refusal.kernelCode !== 'exact_only_unattainable' ||
    refusal.kernelReason !== undefined
  ) {
    return cavity;
  }
  const cause = establishedBooleanCause(
    kernel,
    refusal.operation,
    a,
    b,
    options
  );
  if (cause === null) return refusal;
  return new ExactBooleanRefusal({
    operation: refusal.operation,
    category: refusal.category,
    kernelCode: refusal.kernelCode,
    kernelMessage: refusal.kernelMessage,
    operands: refusal.operands,
    establishedCause: cause,
    ...(refusal.cause === undefined ? {} : { cause: refusal.cause })
  });
}

/** Run one exact boolean, refusing by name rather than by kernel prose. */
export function exactBoolean(
  kernel: RemusKernel,
  operation: ExactBooleanOperation,
  a: number,
  b: number,
  operands?: readonly string[]
): number {
  const outcome = exactBooleanOutcome(kernel, operation, a, b, operands);
  if (outcome.status === 'refused') {
    throw withEstablishedCause(kernel, outcome.refusal, a, b);
  }
  return outcome.solid;
}

export function exactCut(
  kernel: RemusKernel,
  target: number,
  tool: number,
  operands?: readonly string[]
): number {
  return exactBoolean(kernel, 'cut', target, tool, operands);
}

export function exactFuse(
  kernel: RemusKernel,
  a: number,
  b: number,
  operands?: readonly string[]
): number {
  return exactBoolean(kernel, 'fuse', a, b, operands);
}

export function exactIntersect(
  kernel: RemusKernel,
  a: number,
  b: number,
  operands?: readonly string[]
): number {
  return refuseEmptyIntersection(
    kernel,
    exactBoolean(kernel, 'intersect', a, b, operands),
    operands
  );
}

/**
 * The adapter's code for an intersection that leaves no material. The kernel
 * refuses an empty cut itself (`empty result: …`), but answers an
 * intersection of bodies that share no volume with an empty solid.
 */
export const EMPTY_INTERSECTION_CODE = 'empty_result';

/** The refusal for an intersection whose operands share no volume. */
function emptyIntersectionRefusal(
  operands?: readonly string[],
  cause?: unknown
): ExactBooleanRefusal {
  return new ExactBooleanRefusal({
    operation: 'intersect',
    category: 'invalid_input',
    kernelCode: EMPTY_INTERSECTION_CODE,
    kernelMessage: 'empty result: the operands share no volume',
    operands,
    ...(cause === undefined ? {} : { cause })
  });
}

/**
 * Refuse an intersection that left no material, by name.
 *
 * An empty solid has no vertices, so its box, mesh and measures all throw an
 * untyped `solid has no vertices` that took the whole document sync down
 * with it. A modelling intersection that shares no volume is the user's
 * answer to correct, not an internal failure, so it is refused with the
 * sentence the empty-result wording already gives it. Probes that read an
 * empty intersection as "no shared volume" call {@link exactBooleanOutcome}
 * directly and are unaffected.
 */
export function refuseEmptyIntersection(
  kernel: RemusKernel,
  solid: number,
  operands?: readonly string[]
): number {
  if (kernel.getSolidFaces(solid).length > 0) return solid;
  throw emptyIntersectionRefusal(operands);
}

/**
 * The two members a failing fold step was working on.
 *
 * The accumulator is everything fused so far, which has no single name, so
 * only the member being added is named — that is the one the user can move.
 */
function memberNames(
  labels: readonly string[] | undefined,
  index: number
): readonly string[] | undefined {
  const label = labels?.[index];
  return label === undefined ? undefined : [label];
}

/**
 * Retire a solid the diagnosis fold created, and only one it created.
 *
 * `deleteSolid` retires the handle and its unshared topology subtree; shared
 * topology and every caller-owned input survive it, which is what makes it
 * safe to drop a superseded accumulator while the fold keeps going. It
 * throws for a handle that is already gone or still referenced, and a failed
 * release must never replace the refusal the fold exists to report.
 */
function releaseIntermediate(kernel: RemusKernel, solid: number): void {
  try {
    kernel.deleteSolid(solid);
  } catch {
    // Nothing to do: the fold is diagnosis, and an arena handle it could not
    // retire is not a reason to lose the attribution.
  }
}

function firstRefusedMember(
  kernel: RemusKernel,
  solids: readonly number[],
  labels: readonly string[] | undefined,
  cause: unknown
): ExactBooleanRefusal | null {
  let accumulated = solids[0];
  if (accumulated === undefined) {
    return null;
  }
  // Every partial union the fold builds is scratch. `owned` is the one the
  // fold allocated and still holds; the caller's inputs are never in it.
  let owned: number | null = null;
  try {
    for (let index = 1; index < solids.length; index += 1) {
      let outcome: ExactBooleanOutcome;
      try {
        outcome = exactBooleanOutcome(
          kernel,
          'fuse',
          accumulated,
          solids[index]!,
          memberNames(labels, index)
        );
      } catch {
        // The fold exists only to attribute a refusal that already happened.
        // If it cannot run at all, the original error is still the answer.
        return null;
      }
      if (outcome.status === 'refused') {
        return withEstablishedCause(
          kernel,
          new ExactBooleanRefusal({
            operation: 'fuse',
            category: outcome.refusal.category,
            kernelCode: outcome.refusal.kernelCode,
            kernelMessage: outcome.refusal.kernelMessage,
            operands: memberNames(labels, index),
            cause
          }),
          accumulated,
          solids[index]!
        );
      }
      if (owned !== null) {
        releaseIntermediate(kernel, owned);
      }
      accumulated = outcome.solid;
      owned = outcome.solid;
    }
    return null;
  } finally {
    if (owned !== null) {
      releaseIntermediate(kernel, owned);
    }
  }
}

/**
 * Fuse a cluster, and on refusal say WHICH member the exact engine declined.
 *
 * `fuseAll` has no typed twin in the pin and reduces overlapping solids in a
 * balanced tree, so its bare throw names nothing: a hundred-instance pattern
 * reports one sentence about the whole row. The pairwise fold runs only after
 * that throw, purely to attribute it — the first `fuseDetailed` refusal
 * identifies the member, and its label goes into the message.
 *
 * The fold is diagnosis, not a rescue. A left fold can succeed where the
 * balanced reduction refused; accepting that result would make a cluster's
 * fate depend on the order the diagnosis happened to take, so when the fold
 * finds no culprit the original refusal stands unchanged. Because the partial
 * unions it builds are scratch, each is retired as soon as the next step
 * supersedes it and the last is retired on the way out — the fold leaves the
 * arena as it found it, holding at most one extra solid at a time.
 *
 * It costs a second pass, bounded by the cluster: a feature may contribute at
 * most 100 solids, and 99 fuses plus their releases measured 54 ms on the pin
 * for a 100-box row. That is spent only after `fuseAll` has already thrown.
 */
export function exactFuseAll(
  kernel: RemusKernel,
  solids: readonly number[],
  labels?: readonly string[]
): number {
  try {
    return kernel.fuseAll(Uint32Array.from(solids));
  } catch (error) {
    throw firstRefusedMember(kernel, solids, labels, error) ?? error;
  }
}
