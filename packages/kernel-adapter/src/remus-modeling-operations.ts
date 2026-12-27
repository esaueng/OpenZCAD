import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';
import {
  modelingOperationRefusal,
  operationErrorCategory
} from './remus-operation-refusal';
import {
  canReadShellCause,
  openDirections,
  shellRefusalCause,
  wallThinnedByRound,
  type ShellCauseKernel,
  type ShellRefusalCause,
  type ShellTrial
} from './shell-refusal-cause';

const VOLUME_DEFLECTION_RATIO = 1e-4;
/**
 * How much finer the second reading of a disputed volume is taken.
 * `kernel.volume` integrates exactly where it can and measures the
 * tessellation otherwise, without saying which. A reading that moves when the
 * mesh is refined was sampled, and that movement bounds how far apart two
 * sampled readings of congruent solids can honestly sit.
 */
const VOLUME_REFINEMENT = 4;
const NORMAL_TOLERANCE = 1e-9;

export interface RemusModelingPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface RemusMirrorInput {
  readonly targetSolid: number;
  readonly planePoint: RemusModelingPoint;
  readonly planeNormal: RemusModelingPoint;
}

export interface RemusShellInput {
  readonly targetSolid: number;
  readonly thickness: number;
  readonly openingFaces: readonly number[];
}

export interface RemusSolidOffsetInput {
  readonly targetSolid: number;
  readonly distance: number;
}

export interface RemusDraftInput {
  readonly targetSolid: number;
  readonly faces: readonly number[];
  readonly pullDirection: RemusModelingPoint;
  readonly neutralPoint: RemusModelingPoint;
  readonly angleDegrees: number;
}

export interface RemusThickenInput {
  readonly sourceSolid: number;
  readonly face: number;
  readonly thickness: number;
}

/**
 * The pinned Remus calls and read-only gates used by these helpers.
 *
 * The B-rep readers of {@link ShellCauseKernel} and the checkpoint calls are
 * optional: with them a Shell counts its walls by the faces it opens and a
 * refused one says why; without them it keeps the closed-body wall rule and
 * the kernel's own words.
 */
export interface RemusModelingKernel extends Partial<ShellCauseKernel> {
  checkpoint?(): number;
  restore?(checkpoint: number): void;
  discardCheckpoint?(checkpoint: number): void;
  mirror(
    solid: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number
  ): number;
  shell(solid: number, thickness: number, openFaces: Uint32Array): number;
  offsetSolidV2(solid: number, distance: number): number;
  draft(
    solid: number,
    faces: Uint32Array,
    pullX: number,
    pullY: number,
    pullZ: number,
    neutralX: number,
    neutralY: number,
    neutralZ: number,
    angleDegrees: number
  ): number;
  thicken(face: number, thickness: number): number;
  boundingBox(solid: number): Float64Array;
  getSolidFaces(solid: number): Uint32Array;
  getSolidShells(solid: number): Uint32Array;
  validateSolid(solid: number): number;
  volume(solid: number, deflection: number): number;
}

export interface RemusModelingOperations {
  mirror(input: RemusMirrorInput): number;
  shell(input: RemusShellInput): number;
  offsetSolid(input: RemusSolidOffsetInput): number;
  draft(input: RemusDraftInput): number;
  thicken(input: RemusThickenInput): number;
}

interface SolidSnapshot {
  readonly faces: readonly number[];
  readonly shells: readonly number[];
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly volume: number;
  /** Deflection `volume` was read at; only a sampled reading depends on it. */
  readonly volumeDeflection: number;
  readonly scale: number;
  readonly linearTolerance: number;
  readonly volumeTolerance: number;
}

function finitePoint(value: RemusModelingPoint, label: string): void {
  if (![value.x, value.y, value.z].every(Number.isFinite)) {
    throw new Error(`${label} must contain three finite coordinates.`);
  }
}

function validHandle(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function inspectSolid(
  kernel: RemusModelingKernel,
  solid: number,
  label: string
): SolidSnapshot {
  if (!validHandle(solid)) {
    throw new Error(`${label} must be a non-negative safe integer handle.`);
  }
  const rawBounds = Array.from(kernel.boundingBox(solid));
  if (
    rawBounds.length !== 6 ||
    rawBounds.some((coordinate) => !Number.isFinite(coordinate))
  ) {
    throw new Error(`${label} has no finite six-coordinate bounding box.`);
  }
  const bounds: SolidSnapshot['bounds'] = [
    rawBounds[0]!,
    rawBounds[1]!,
    rawBounds[2]!,
    rawBounds[3]!,
    rawBounds[4]!,
    rawBounds[5]!
  ];
  const extents = [
    bounds[3] - bounds[0],
    bounds[4] - bounds[1],
    bounds[5] - bounds[2]
  ];
  const scale = Math.max(1, ...extents.map(Math.abs));
  const linearTolerance = Math.max(GEOMETRY_LINEAR_TOLERANCE, scale * 1e-9);
  if (
    extents.some(
      (extent) => !Number.isFinite(extent) || extent <= linearTolerance
    )
  ) {
    throw new Error(`${label} must have three non-degenerate extents.`);
  }
  const faces = Array.from(kernel.getSolidFaces(solid)).sort(
    (left, right) => left - right
  );
  const shells = Array.from(kernel.getSolidShells(solid)).sort(
    (left, right) => left - right
  );
  if (faces.length === 0 || shells.length === 0) {
    throw new Error(`${label} is empty or has no closed shell.`);
  }
  if (kernel.validateSolid(solid) !== 0) {
    throw new Error(`${label} is not a valid closed solid.`);
  }
  const volumeDeflection = Math.max(
    linearTolerance,
    scale * VOLUME_DEFLECTION_RATIO
  );
  const volume = kernel.volume(solid, volumeDeflection);
  const volumeTolerance = Math.max(
    linearTolerance ** 3,
    Math.abs(volume) * 1e-9
  );
  if (!Number.isFinite(volume) || volume <= volumeTolerance) {
    throw new Error(`${label} has no finite positive volume.`);
  }
  return {
    faces,
    shells,
    bounds,
    volume,
    volumeDeflection,
    scale,
    linearTolerance,
    volumeTolerance
  };
}

function sameNumbers(
  left: readonly number[],
  right: readonly number[],
  tolerance = 0
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) =>
      tolerance === 0
        ? value === right[index]
        : Math.abs(value - right[index]!) <= tolerance
    )
  );
}

function assertInputUnchanged(
  before: SolidSnapshot,
  after: SolidSnapshot,
  operation: string
): void {
  if (
    !sameNumbers(before.faces, after.faces) ||
    !sameNumbers(before.shells, after.shells) ||
    !sameNumbers(before.bounds, after.bounds, before.linearTolerance) ||
    Math.abs(before.volume - after.volume) > before.volumeTolerance
  ) {
    throw new Error(`${operation} mutated its input solid.`);
  }
}

function assertNewOutputHandle(
  input: number,
  output: number,
  operation: string
): void {
  if (!validHandle(output) || output === input) {
    throw new Error(`${operation} did not return a new solid handle.`);
  }
}

/**
 * A refusal's cause code, with the limit it names when it names one, or the
 * value the adapter built instead when that is what it proved.
 */
interface RefusalCause {
  readonly reason: string;
  readonly limit?: number;
  readonly builds?: number;
}

function operationFailure(
  operation: string,
  error: unknown,
  cause: RefusalCause | null = null
): Error {
  const detail =
    error instanceof Error ? error.message : 'unknown kernel error';
  return modelingOperationRefusal(
    operation,
    error,
    `Remus ${operation} refused: ${detail}`,
    'modeling',
    cause?.reason,
    cause?.limit,
    cause?.builds
  );
}

function runOperation(
  kernel: RemusModelingKernel,
  operation: string,
  inputSolid: number,
  invoke: () => number,
  validateOutput: (
    input: SolidSnapshot,
    output: SolidSnapshot,
    outputSolid: number
  ) => void,
  /**
   * Reads why the kernel refused, for an operation that can tell. Called
   * with the input proved unchanged; a cause it cannot prove is null.
   */
  causeOf?: (error: unknown, input: SolidSnapshot) => RefusalCause | null
): number {
  const input = inspectSolid(kernel, inputSolid, 'Target solid');
  let outputSolid: number;
  try {
    outputSolid = invoke();
  } catch (error) {
    const afterFailure = inspectSolid(kernel, inputSolid, 'Target solid');
    assertInputUnchanged(input, afterFailure, operation);
    throw operationFailure(operation, error, causeOf?.(error, input) ?? null);
  }
  const unchangedInput = inspectSolid(kernel, inputSolid, 'Target solid');
  assertInputUnchanged(input, unchangedInput, operation);
  assertNewOutputHandle(inputSolid, outputSolid, operation);
  const output = inspectSolid(kernel, outputSolid, `${operation} output`);
  validateOutput(input, output, outputSolid);
  return outputSolid;
}

interface RefinedVolumes {
  readonly source: number;
  readonly output: number;
  /** The larger move of either reading under refinement. */
  readonly sampling: number;
}

/**
 * Re-reads two volumes at a finer deflection. Returns `null` when either
 * finer reading fails or is not finite, so the caller keeps its refusal.
 */
function refineVolumes(
  kernel: RemusModelingKernel,
  sourceSolid: number,
  source: SolidSnapshot,
  outputSolid: number,
  output: SolidSnapshot
): RefinedVolumes | null {
  let fineSource: number;
  let fineOutput: number;
  try {
    fineSource = kernel.volume(
      sourceSolid,
      source.volumeDeflection / VOLUME_REFINEMENT
    );
    fineOutput = kernel.volume(
      outputSolid,
      output.volumeDeflection / VOLUME_REFINEMENT
    );
  } catch {
    return null;
  }
  if (!Number.isFinite(fineSource) || !Number.isFinite(fineOutput)) {
    return null;
  }
  return {
    source: fineSource,
    output: fineOutput,
    sampling: Math.max(
      Math.abs(source.volume - fineSource),
      Math.abs(output.volume - fineOutput)
    )
  };
}

/**
 * Whether a rigid motion's output carries its source's volume. Exact readings
 * must agree to `volumeTolerance`. A reading that moves under refinement was
 * measured on the tessellation, which places a reflected copy's facets
 * differently; such readings must agree, at the finer deflection, to within
 * the larger move either made. A wrong solid differs by a fixed amount that
 * refinement does not shrink, so it is still refused unless the difference
 * is below what the sampled measurement can resolve at all.
 */
function rigidVolumeVerdict(
  kernel: RemusModelingKernel,
  sourceSolid: number,
  source: SolidSnapshot,
  outputSolid: number,
  output: SolidSnapshot
): string | null {
  if (Math.abs(source.volume - output.volume) <= source.volumeTolerance) {
    return null;
  }
  const exactDetail = `source ${source.volume}, output ${output.volume}, tolerance ${source.volumeTolerance}`;
  const refined = refineVolumes(
    kernel,
    sourceSolid,
    source,
    outputSolid,
    output
  );
  if (refined === null || refined.sampling <= source.volumeTolerance) {
    return exactDetail;
  }
  if (Math.abs(refined.source - refined.output) <= refined.sampling) {
    return null;
  }
  return `${exactDetail}; at deflection ${source.volumeDeflection / VOLUME_REFINEMENT} source ${refined.source}, output ${refined.output}, sampling ${refined.sampling}`;
}

function assertScaleAppropriateDistance(
  value: number,
  input: SolidSnapshot,
  label: string,
  /**
   * For a distance that eats into the solid (a shell wall), how many walls
   * stand along each axis: the material runs out once they fill the extent.
   * Null for an outward distance, which never runs out and leaves its limit
   * to the kernel.
   */
  wallsAlongAxis: readonly number[] | null
): void {
  if (!Number.isFinite(value) || value <= input.linearTolerance) {
    throw new Error(
      `${label} must be finite and positive at the solid's scale.`
    );
  }
  if (!wallsAlongAxis) return;
  for (let axis = 0; axis < 3; axis += 1) {
    const walls = wallsAlongAxis[axis]!;
    const extent = input.bounds[axis + 3]! - input.bounds[axis]!;
    if (walls > 0 && value * walls >= extent - input.linearTolerance) {
      // One wall on an axis with a side opened, two on a closed one: the
      // sentence says what ran out, not which extent, since it is no longer
      // always the thinnest.
      throw new Error(
        `${label} is oversized for the target solid: the walls it leaves standing would meet. Use a thinner wall.`
      );
    }
  }
}

/**
 * How many shell walls stand along each axis of the target's box.
 *
 * A closed body keeps a wall on both sides of every axis, which is where
 * "twice the wall must fit the thinnest extent" comes from. An opened face
 * takes the wall off the side it faces: with the top of a tray open, the
 * floor is the only wall along its height, and a wall of more than half the
 * height is still a valid tray (#2153). Each count is a bound no valid shell
 * escapes (see {@link openDirections}), so the kernel still decides every
 * shell this lets through. A kernel without the readers keeps two walls.
 */
function shellWallsAlongAxis(
  kernel: RemusModelingKernel,
  openingFaces: readonly number[]
): number[] {
  if (
    typeof kernel.getSurfaceType !== 'function' ||
    typeof kernel.getFaceNormal !== 'function'
  ) {
    return [2, 2, 2];
  }
  const open = openDirections(
    {
      getSurfaceType: kernel.getSurfaceType.bind(kernel),
      getFaceNormal: kernel.getFaceNormal.bind(kernel)
    },
    openingFaces,
    NORMAL_TOLERANCE
  );
  return [0, 1, 2].map(
    (axis) => (open[axis] ? 0 : 1) + (open[axis + 3] ? 0 : 1)
  );
}

/**
 * The adapter's own refusal, in the kernel's form, for a wall the kernel
 * would build thinner than asked ({@link wallThinnedByRound}).
 */
const THINNED_BY_ROUND =
  'shell: unsupported configuration: a rounded face runs tangent into an opened face, and the wall is thinner than its radius, so it would thin to nothing at the rim';

/** The kernel's refusal for an opening it has no flat rim face to close. */
const NO_FLAT_RIM =
  /free loop of the shelled body lies in none of the opened faces' planes/;

function boundsContain(
  outer: SolidSnapshot,
  inner: SolidSnapshot,
  tolerance: number
): boolean {
  return (
    outer.bounds[0] <= inner.bounds[0] + tolerance &&
    outer.bounds[1] <= inner.bounds[1] + tolerance &&
    outer.bounds[2] <= inner.bounds[2] + tolerance &&
    outer.bounds[3] >= inner.bounds[3] - tolerance &&
    outer.bounds[4] >= inner.bounds[4] - tolerance &&
    outer.bounds[5] >= inner.bounds[5] - tolerance
  );
}

function mirrorSolid(
  kernel: RemusModelingKernel,
  input: RemusMirrorInput
): number {
  finitePoint(input.planePoint, 'Mirror plane point');
  finitePoint(input.planeNormal, 'Mirror plane normal');
  const normalLength = Math.hypot(
    input.planeNormal.x,
    input.planeNormal.y,
    input.planeNormal.z
  );
  if (
    !Number.isFinite(normalLength) ||
    Math.abs(normalLength - 1) > NORMAL_TOLERANCE
  ) {
    throw new Error(
      'Mirror plane normal must be finite, non-zero, and normalized.'
    );
  }
  return runOperation(
    kernel,
    'mirror',
    input.targetSolid,
    () =>
      kernel.mirror(
        input.targetSolid,
        input.planePoint.x,
        input.planePoint.y,
        input.planePoint.z,
        input.planeNormal.x,
        input.planeNormal.y,
        input.planeNormal.z
      ),
    (source, output, outputSolid) => {
      const mismatch = rigidVolumeVerdict(
        kernel,
        input.targetSolid,
        source,
        outputSolid,
        output
      );
      if (mismatch !== null) {
        throw new Error(
          `Mirror output did not preserve exact solid volume (${mismatch}).`
        );
      }
    }
  );
}

function shellSolid(
  kernel: RemusModelingKernel,
  input: RemusShellInput
): number {
  const source = inspectSolid(kernel, input.targetSolid, 'Target solid');
  assertScaleAppropriateDistance(
    input.thickness,
    source,
    'Shell thickness',
    null
  );
  if (input.openingFaces.length === 0) {
    throw new Error('Shell requires at least one opening face.');
  }
  if (input.openingFaces.some((handle) => !validHandle(handle))) {
    throw new Error('Shell opening faces must be safe integer handles.');
  }
  const uniqueOpenings = new Set(input.openingFaces);
  if (uniqueOpenings.size !== input.openingFaces.length) {
    throw new Error('Shell opening faces must be unique.');
  }
  const sourceFaces = new Set(source.faces);
  if ([...uniqueOpenings].some((handle) => !sourceFaces.has(handle))) {
    throw new Error('Shell opening face does not belong to the target solid.');
  }
  assertScaleAppropriateDistance(
    input.thickness,
    source,
    'Shell thickness',
    shellWallsAlongAxis(kernel, input.openingFaces)
  );
  const shellAt = (
    thickness: number,
    causeOf?: (error: unknown, original: SolidSnapshot) => RefusalCause | null
  ): number =>
    runOperation(
      kernel,
      'shell',
      input.targetSolid,
      () => {
        if (
          canReadShellCause(kernel) &&
          wallThinnedByRound(
            kernel,
            input.targetSolid,
            input.openingFaces,
            thickness,
            source.linearTolerance
          )
        ) {
          throw new Error(THINNED_BY_ROUND);
        }
        return kernel.shell(
          input.targetSolid,
          thickness,
          Uint32Array.from(input.openingFaces)
        );
      },
      (original, output) => {
        if (!boundsContain(original, output, original.linearTolerance)) {
          throw new Error(
            'Shell output escaped the input bounds, indicating an oversized or self-intersecting wall.'
          );
        }
        if (output.volume >= original.volume - original.volumeTolerance) {
          throw new Error(
            'Shell output did not remove a finite interior volume.'
          );
        }
      },
      causeOf
    );
  return shellAt(input.thickness, (error, original) =>
    shellCause(kernel, input, original, error, shellAt)
  );
}

/**
 * Why the kernel refused this shell, where the target's B-rep proves it
 * ({@link shellRefusalCause}). Only an `unsupported` refusal is read: the
 * kernel's other categories already say what is wrong.
 */
function shellCause(
  kernel: RemusModelingKernel,
  input: RemusShellInput,
  original: SolidSnapshot,
  error: unknown,
  shellAt: (thickness: number) => number
): ShellRefusalCause | null {
  const message = error instanceof Error ? error.message : '';
  if (
    operationErrorCategory(message) !== 'unsupported' ||
    !canReadShellCause(kernel)
  ) {
    return null;
  }
  const { checkpoint, restore, discardCheckpoint } = kernel;
  // A trial shell is built and thrown away, so it needs a checkpoint to be
  // thrown away to; without one that cause is left unread. The probe is
  // read in the trial before it goes: a point of the body the trial no
  // longer holds as material is in its cavity.
  const trial: ShellTrial | null =
    typeof checkpoint === 'function' &&
    typeof restore === 'function' &&
    typeof discardCheckpoint === 'function'
      ? (thickness, probe) => {
          const mark = checkpoint.call(kernel);
          try {
            const shelled = shellAt(thickness);
            return {
              probeInCavity:
                kernel.classifyPoint(
                  shelled,
                  probe[0],
                  probe[1],
                  probe[2],
                  original.linearTolerance
                ) === 'outside'
            };
          } catch {
            return null;
          } finally {
            restore.call(kernel, mark);
            discardCheckpoint.call(kernel, mark);
          }
        }
      : null;
  return shellRefusalCause(
    kernel,
    input.targetSolid,
    input.openingFaces,
    input.thickness,
    original.linearTolerance,
    message === THINNED_BY_ROUND
      ? 'thinned-by-round'
      : NO_FLAT_RIM.test(message)
        ? 'no-flat-rim'
        : null,
    trial
  );
}

function offsetSolid(
  kernel: RemusModelingKernel,
  input: RemusSolidOffsetInput
): number {
  const source = inspectSolid(kernel, input.targetSolid, 'Target solid');
  assertScaleAppropriateDistance(input.distance, source, 'Solid offset', null);
  return runOperation(
    kernel,
    'solid offset',
    input.targetSolid,
    () => kernel.offsetSolidV2(input.targetSolid, input.distance),
    (original, output) => {
      if (!boundsContain(output, original, original.linearTolerance)) {
        throw new Error(
          'Positive solid offset did not contain the input bounds.'
        );
      }
      if (output.volume <= original.volume + original.volumeTolerance) {
        throw new Error(
          'Positive solid offset did not add a finite outward volume.'
        );
      }
    }
  );
}

function draftSolid(
  kernel: RemusModelingKernel,
  input: RemusDraftInput
): number {
  finitePoint(input.pullDirection, 'Draft pull direction');
  finitePoint(input.neutralPoint, 'Draft neutral point');
  const length = Math.hypot(
    input.pullDirection.x,
    input.pullDirection.y,
    input.pullDirection.z
  );
  if (!Number.isFinite(length) || length <= NORMAL_TOLERANCE) {
    throw new Error('Draft pull direction must be finite and non-zero.');
  }
  if (
    input.faces.length === 0 ||
    input.faces.some((face) => !validHandle(face)) ||
    new Set(input.faces).size !== input.faces.length
  ) {
    throw new Error('Draft faces must be a non-empty unique handle set.');
  }
  const source = inspectSolid(kernel, input.targetSolid, 'Target solid');
  const sourceFaces = new Set(source.faces);
  if (input.faces.some((face) => !sourceFaces.has(face))) {
    throw new Error('Draft face does not belong to the target solid.');
  }
  if (!Number.isFinite(input.angleDegrees) || input.angleDegrees === 0) {
    throw new Error('Draft angle must be finite and non-zero.');
  }
  return runOperation(
    kernel,
    'draft',
    input.targetSolid,
    () =>
      kernel.draft(
        input.targetSolid,
        Uint32Array.from(input.faces),
        input.pullDirection.x / length,
        input.pullDirection.y / length,
        input.pullDirection.z / length,
        input.neutralPoint.x,
        input.neutralPoint.y,
        input.neutralPoint.z,
        input.angleDegrees
      ),
    () => {}
  );
}

function thickenFace(
  kernel: RemusModelingKernel,
  input: RemusThickenInput
): number {
  const source = inspectSolid(kernel, input.sourceSolid, 'Source solid');
  if (!validHandle(input.face) || !source.faces.includes(input.face)) {
    throw new Error('Thicken face must belong to the source solid.');
  }
  if (
    !Number.isFinite(input.thickness) ||
    Math.abs(input.thickness) <= source.linearTolerance
  ) {
    throw new Error('Thicken distance must be finite and non-zero.');
  }
  return runOperation(
    kernel,
    'thicken',
    input.sourceSolid,
    () => kernel.thicken(input.face, input.thickness),
    () => {}
  );
}

/**
 * Creates the narrow, side-effect-free operation surface consumed by the
 * exact adapter. Document/history integration and original+copy semantics stay
 * outside this module.
 */
export function createRemusModelingOperations(
  kernel: RemusModelingKernel
): RemusModelingOperations {
  return {
    mirror: (input) => mirrorSolid(kernel, input),
    shell: (input) => shellSolid(kernel, input),
    offsetSolid: (input) => offsetSolid(kernel, input),
    draft: (input) => draftSolid(kernel, input),
    thicken: (input) => thickenFace(kernel, input)
  };
}
