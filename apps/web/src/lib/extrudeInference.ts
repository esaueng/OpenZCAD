import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  findSketch,
  numberedFeatureName,
  type createBodyFeatureIds,
  type ExtrudeInput
} from '@openzcad/document-core';
import {
  classifyExtrudeOperation,
  extrudeBoundsCanShareVolume,
  type ExtrudeInferenceBody,
  type ExtrudeOperationInference,
  type ExtrudeUnionMeasurement
} from '@openzcad/kernel-adapter/extrude-inference';
import { ownEntry } from '@openzcad/shared';
import type {
  BodyId,
  BodyRepresentation,
  BoundingBox,
  ExactDerivedState,
  FeatureId,
  ProjectDocument,
  SketchProfileReference
} from '@openzcad/shared';
import { refusingWarning } from './featureValidation';

import { profileTravelDirection } from './inPlace/profileTravelDirection';
import type {
  InPlaceContext,
  InPlaceRequest,
  InPlaceSlots
} from './inPlace/tools';

/**
 * Every rebuild here is a checked one: inference compares exact volumes, so
 * it never reads a provisional projection (W01 S3).
 */
type DerivedState = ExactDerivedState;
type ExtrudeCommand = ReturnType<typeof commandFactories.extrudeSketch>;

export interface ResolvedExtrude {
  command: ExtrudeCommand;
  document: ProjectDocument;
  derived: DerivedState;
  inference: Omit<ExtrudeOperationInference, 'reason'> & {
    reason: ExtrudeOperationInference['reason'] | 'explicit';
  };
  baseVersion: number;
  /** The standalone sweep's outer bound, when this resolution built the tool. */
  toolBounds?: BoundingBox;
  /**
   * F01 multi-target through all: one more through-all cut per extra target,
   * applied after `command` in `document` and committed with it as one step.
   */
  extraCommands?: ExtrudeCommand[];
}

export type ExtrudeChoice =
  | { operation: 'automatic' }
  | { operation: 'new-body' }
  /** Intersect (ZC-060) is explicit only; inference never proposes it. */
  | {
      operation: 'add' | 'cut' | 'intersect';
      targetBodyId?: BodyId;
      /**
       * F01 multi-target through all: more bodies a through-all cut goes
       * through. Each is cut by its own through-all extrude of the same
       * profile, consuming and replacing that body, all created as one
       * step. Cut through all only; never inferred.
       */
      alsoTargetBodyIds?: BodyId[];
    };

export interface ResolveExtrudeOptions {
  choice?: ExtrudeChoice;
  base: ProjectDocument;
  input: ExtrudeInput;
  derive(document: ProjectDocument): Promise<DerivedState>;
  /**
   * For a sketch attached to a body's face: which body, and which way the
   * extrusion runs along that face's outward normal. Direction carries the
   * user's intent where volume measurement alone cannot. Into the body, a
   * profile overhanging the rim only partially overlaps — which measures as
   * "add" — but the gesture means cut. Away from it, a boss meets its target
   * exactly at the sketched face and shares no volume at all, so the
   * measurement says new-body while the gesture means join.
   */
  faceAttachment?: ProfileFaceAttachment;
}

export interface ProfileFaceAttachment {
  bodyId: BodyId;
  direction: 'into' | 'away' | 'unknown';
}

const EXPLICIT_OPERATION_LABELS = {
  add: 'Add',
  cut: 'Cut',
  intersect: 'Intersect'
} as const;

/** Rewrites an extrude input's stored operation without touching the rest. */
export function withOperation(
  input: ExtrudeInput,
  operation: 'new-body' | 'add' | 'cut' | 'intersect',
  targetBodyId?: BodyId
): ExtrudeInput {
  const { operation: _operation, targetBodyId: _target, ...rest } = input;
  return {
    ...rest,
    operation,
    ...(targetBodyId === undefined ? {} : { targetBodyId })
  };
}

function inferenceBody(
  bodyId: BodyId,
  derived: DerivedState
): ExtrudeInferenceBody | null {
  const body = ownEntry(derived.bodyRepresentations, bodyId);
  return body
    ? {
        bodyId,
        name: body.name,
        volume: body.volume,
        bbox: body.bbox
      }
    : null;
}

/**
 * The extrusion's own result, or null when it did not build. A failed add or
 * cut passes its target through under the result id (ADR-017, November
 * 2026), so a body there is not proof the extrusion built: its failure
 * record decides.
 */
function builtResult(
  derived: DerivedState,
  extrusion: { bodyId: BodyId; featureId: FeatureId; name: string }
): BodyRepresentation | null {
  return refusingWarning(
    extrusion.name,
    derived.warnings,
    derived.featureWarnings,
    extrusion.featureId
  )
    ? null
    : (ownEntry(derived.bodyRepresentations, extrusion.bodyId) ?? null);
}

function isMeasuredZeroOverlap(
  derived: DerivedState,
  featureName: string,
  target: ExtrudeInferenceBody,
  baselineWarnings: readonly string[],
  toolName: string
): boolean {
  const expected =
    `Feature "${featureName}": Stored add ${toolName} no longer overlaps ` +
    `${target.name}; operation was not re-inferred.`;
  // The refused add hands its target through, consuming it (ADR-017), so
  // only the refusal itself says the two shared nothing.
  return (
    derived.warnings.filter((warning) => warning === expected).length >
    baselineWarnings.filter((warning) => warning === expected).length
  );
}

/**
 * Resolve an extrusion once from exact union measurements, then rebuild the
 * stored result operation. Every geometry call remains in the browser worker.
 */
/**
 * F01 multi-target through all: the further bodies an explicit cut choice
 * names, checked (each once, never the target, each still live). None
 * unless the extent is through all.
 */
function throughAllExtraTargets(options: ResolveExtrudeOptions): BodyId[] {
  const choice = options.choice;
  if (
    choice?.operation !== 'cut' ||
    !choice.alsoTargetBodyIds?.length ||
    options.input.endCondition !== 'through-all'
  ) {
    return [];
  }
  const seen = new Set<BodyId>(
    choice.targetBodyId ? [choice.targetBodyId] : []
  );
  return choice.alsoTargetBodyIds.map((bodyId) => {
    if (seen.has(bodyId)) {
      throw new Error('Each body a cut goes through is named once.');
    }
    seen.add(bodyId);
    const target = ownEntry(options.base.derived.bodyRepresentations, bodyId);
    if (!target || target.consumed) {
      throw new Error(
        'A body the cut goes through is no longer available. Pick the bodies again.'
      );
    }
    return bodyId;
  });
}

export async function resolveExtrudeOperation(
  options: ResolveExtrudeOptions
): Promise<ResolvedExtrude> {
  const reserved = commandFactories.extrudeSketch(options.input).payload;
  const resultBodyId = reserved.ids?.bodyId;
  const featureId = reserved.ids?.featureId;
  if (!resultBodyId || !featureId) {
    throw new Error('Extrude could not reserve a result body.');
  }
  const reservedResult = {
    bodyId: resultBodyId,
    featureId,
    name: reserved.name
  };

  const choice = options.choice;
  if (choice && choice.operation !== 'automatic') {
    const targetBodyId =
      choice.operation === 'new-body' ? undefined : choice.targetBodyId;
    if (choice.operation !== 'new-body' && !targetBodyId) {
      throw new Error(
        `Select a target body for ${EXPLICIT_OPERATION_LABELS[choice.operation]}.`
      );
    }
    if (targetBodyId) {
      const target = ownEntry(
        options.base.derived.bodyRepresentations,
        targetBodyId
      );
      if (!target || target.consumed) {
        throw new Error(
          'The selected extrusion target is no longer available. Select a target body.'
        );
      }
    }
    const command = commandFactories.extrudeSketch(
      withOperation(reserved, choice.operation, targetBodyId)
    );
    command.validate(options.base);
    let document = command.apply(options.base);
    // One through-all cut per further body, each numbered against the
    // document as it stands ("Extrude", "Extrude 2"…), with ids of its own.
    const { ids: _ids, ...plain } = reserved;
    const extraCommands = throughAllExtraTargets(options).map((bodyId) => {
      const extra = commandFactories.extrudeSketch({
        ...withOperation(plain, 'cut', bodyId),
        name: numberedFeatureName(document, reserved.name)
      });
      extra.validate(document);
      document = extra.apply(document);
      return extra;
    });
    const derived = await options.derive(document);
    const result = builtResult(derived, reservedResult);
    if (!result) {
      throw new Error(
        derived.warnings.at(-1) ??
          'The selected extrusion operation did not produce an exact result body.'
      );
    }
    for (const extra of extraCommands) {
      const ids = extra.payload.ids!;
      if (
        !builtResult(derived, {
          bodyId: ids.bodyId,
          featureId: ids.featureId,
          name: extra.payload.name
        })
      ) {
        // The refusal of this very cut, not whatever warning came last.
        const own = derived.featureWarnings?.find(
          (warning) => warning.featureId === ids.featureId
        );
        throw new Error(
          own?.message ??
            'One of the extra through-all cuts did not produce an exact result body.'
        );
      }
    }
    return {
      command,
      document,
      derived,
      ...(extraCommands.length > 0 ? { extraCommands } : {}),
      ...(choice.operation === 'new-body'
        ? { toolBounds: result.solidBounds }
        : {}),
      baseVersion: options.base.version,
      inference: {
        operation: choice.operation,
        ...(targetBodyId ? { targetBodyId } : {}),
        reason: 'explicit',
        tolerance: 0
      }
    };
  }

  return inferProfileOperation({
    base: options.base,
    toolName: 'extrusion',
    result: reservedResult,
    commandFor: (operation, target) =>
      commandFactories.extrudeSketch(
        withOperation(reserved, operation, target)
      ),
    derive: options.derive,
    faceAttachment: options.faceAttachment
  });
}

type InPlaceProfileRequest = Extract<
  InPlaceRequest,
  { tool: 'revolve' | 'sweep' | 'loft' }
>;
type ProfileResultIds = ReturnType<typeof createBodyFeatureIds>;

/** Publish the automatic card preview with the exact command that built it. */
export async function resolveInPlaceProfileOperation(options: {
  base: ProjectDocument;
  request: InPlaceProfileRequest;
  inputs: { slots: InPlaceSlots; context: InPlaceContext };
  command: AnyCommand;
  commandFor(
    request: InPlaceProfileRequest,
    name: string,
    ids: ProfileResultIds
  ): AnyCommand;
  name: string;
  derive(document: ProjectDocument): Promise<DerivedState>;
  signal?: AbortSignal;
}) {
  const { base, request, inputs, command, name, derive, signal } = options;
  signal?.throwIfAborted();
  const leaf = command.commands?.at(-1) ?? command;
  const ids = (leaf.payload as { ids?: ProfileResultIds }).ids;
  if (!ids) throw new Error('The profile could not reserve a result body.');
  const start =
    request.tool === 'revolve'
      ? request.sketchId
      : request.tool === 'sweep'
        ? request.profile.sketchId
        : request.sections[0]?.sketchId;
  const plane = start ? findSketch(base, start)?.planeRef : undefined;
  const resolved = await inferProfileOperation({
    base,
    result: { ...ids, name },
    toolName: request.tool,
    commandFor: (operation, targetBodyId) =>
      operation === 'new-body'
        ? command
        : options.commandFor(
            { ...request, profileOperation: { operation, targetBodyId } },
            name,
            ids
          ),
    derive,
    signal,
    faceAttachment:
      plane?.type === 'face'
        ? {
            bodyId: plane.bodyId,
            direction: profileTravelDirection(
              request,
              inputs.slots,
              inputs.context
            )
          }
        : undefined
  });
  const { operation, targetBodyId } = resolved.inference;
  return {
    ...resolved,
    profileOperation: {
      operation: operation === 'intersect' ? ('new-body' as const) : operation,
      targetBodyId
    }
  };
}

interface ProfileCommand {
  validate(base: ProjectDocument): void;
  apply(base: ProjectDocument): ProjectDocument;
}

/** Resolve a profile tool once, using its stored Add preview to measure overlap. */
export async function inferProfileOperation<
  Command extends ProfileCommand
>(options: {
  base: ProjectDocument;
  toolName: string;
  result: { bodyId: BodyId; featureId: FeatureId; name: string };
  commandFor(operation: 'new-body' | 'add' | 'cut', target?: BodyId): Command;
  derive(document: ProjectDocument): Promise<DerivedState>;
  faceAttachment?: ProfileFaceAttachment;
  signal?: AbortSignal;
}): Promise<
  Omit<ResolvedExtrude, 'command' | 'extraCommands'> & { command: Command }
> {
  const {
    base,
    toolName,
    result: reservedResult,
    commandFor,
    signal
  } = options;
  const newBodyCommand = commandFor('new-body');
  newBodyCommand.validate(base);
  const newBodyDocument = newBodyCommand.apply(base);
  const newBodyDerived = await options.derive(newBodyDocument);
  const extrusion = builtResult(newBodyDerived, reservedResult);
  if (!extrusion) {
    if (toolName === 'extrusion') {
      throw new Error('Extrude preview did not produce an exact result body.');
    }
    throw new Error(
      refusingWarning(
        reservedResult.name,
        newBodyDerived.warnings,
        newBodyDerived.featureWarnings,
        reservedResult.featureId
      ) ?? 'The profile did not produce an exact result body.'
    );
  }
  const liveTargets = base.bodyOrder.flatMap((bodyId) => {
    const body = inferenceBody(bodyId, newBodyDerived);
    const rendered = ownEntry(newBodyDerived.bodyRepresentations, bodyId);
    return body &&
      rendered &&
      !rendered.consumed &&
      (toolName === 'extrusion' || !rendered.meshReference)
      ? [body]
      : [];
  });
  const candidates = liveTargets.filter((target) =>
    extrudeBoundsCanShareVolume(extrusion.bbox, target.bbox)
  );
  const measurements: ExtrudeUnionMeasurement[] = [];
  const unresolved: ExtrudeInferenceBody[] = [];
  const addPreviews = new Map<
    BodyId,
    {
      command: Command;
      document: ProjectDocument;
      derived: DerivedState;
    }
  >();

  for (const target of candidates) {
    try {
      signal?.throwIfAborted();
      const command = commandFor('add', target.bodyId);
      command.validate(base);
      const document = command.apply(base);
      const derived = await options.derive(document);
      const result = builtResult(derived, reservedResult);
      if (!result) {
        // The stored-add rebuild deliberately refuses when its exact
        // common-volume measurement is zero. For inference that is a valid
        // measurement, not a kernel refusal: record the disjoint union volume
        // so a bounding-box-only decoy cannot veto another unambiguous target.
        if (
          isMeasuredZeroOverlap(
            derived,
            reservedResult.name,
            target,
            newBodyDerived.warnings,
            toolName
          )
        ) {
          measurements.push({
            target,
            unionVolume: target.volume + extrusion.volume
          });
          continue;
        }
        throw new Error('Stored add preview produced no exact result body.');
      }
      measurements.push({ target, unionVolume: result.volume });
      addPreviews.set(target.bodyId, { command, document, derived });
    } catch {
      signal?.throwIfAborted();
      unresolved.push(target);
    }
  }

  const measured = classifyExtrudeOperation(
    extrusion,
    measurements,
    unresolved,
    liveTargets.length
  );
  let inference = measured;
  const attachment = options.faceAttachment;
  if (attachment?.direction === 'into') {
    if (
      inference.operation === 'add' &&
      inference.targetBodyId === attachment.bodyId
    ) {
      inference = { ...inference, operation: 'cut', reason: 'into-face-body' };
    }
  } else if (attachment) {
    // A boss touching only at the sketched face never reaches the candidate
    // list — tangency fails the bounds test — so the target is taken from the
    // live bodies directly. The exact rebuild still has the final say: it
    // refuses an add whose operands do not even touch.
    if (
      inference.operation === 'new-body' &&
      inference.reason === 'no-overlap'
    ) {
      const target = liveTargets.find(
        (candidate) => candidate.bodyId === attachment.bodyId
      );
      if (target) {
        inference = {
          ...inference,
          operation: 'add',
          targetBodyId: target.bodyId,
          targetBodyName: target.name,
          reason: 'onto-face-body'
        };
      }
    }
  }
  const standalone = () => {
    return {
      command: newBodyCommand,
      document: newBodyDocument,
      derived: newBodyDerived,
      toolBounds: extrusion.solidBounds,
      inference: measured,
      baseVersion: base.version
    };
  };
  if (inference.operation === 'new-body') return standalone();

  if (inference.operation === 'add' && inference.targetBodyId) {
    const preview = addPreviews.get(inference.targetBodyId);
    if (preview) {
      return {
        ...preview,
        inference,
        toolBounds: extrusion.solidBounds,
        baseVersion: base.version
      };
    }
  }

  if (!inference.targetBodyId) {
    throw new Error('The inferred operation has no target body.');
  }
  // The shared classifier only infers these two replacement modes.
  const operation = inference.operation === 'cut' ? 'cut' : 'add';
  const command = commandFor(operation, inference.targetBodyId);
  command.validate(base);
  const document = command.apply(base);
  const derived = await options.derive(document);
  if (!builtResult(derived, reservedResult)) {
    if (toolName === 'extrusion') {
      throw new Error(
        'Inferred extrusion did not produce an exact result body.'
      );
    }
    // With no reliable direction, a face-attached profile may have moved
    // away from its source face (for example a path seating a sweep elsewhere).
    if (
      attachment?.direction === 'unknown' &&
      inference.reason === 'onto-face-body'
    )
      return standalone();
    throw new Error(
      refusingWarning(
        reservedResult.name,
        derived.warnings,
        derived.featureWarnings,
        reservedResult.featureId
      ) ?? 'The inferred operation did not produce an exact result body.'
    );
  }
  return {
    command,
    document,
    derived,
    toolBounds: extrusion.solidBounds,
    inference,
    baseVersion: base.version
  };
}

type OperationInference = Pick<
  ResolvedExtrude['inference'],
  'operation' | 'targetBodyId'
>;

const OPERATION_PHRASES: Record<OperationInference['operation'], string> = {
  cut: 'cut into the body',
  add: 'add to the body',
  intersect: 'keep only what it shares with the body',
  'new-body': 'make a new body'
};

const OUTCOME_PHRASES: Record<OperationInference['operation'], string> = {
  cut: ', cut into the body',
  add: ', added to the body',
  intersect: ', intersected with the body',
  'new-body': ' as a new body'
};

/**
 * The status line for a committed region extrusion. It printed the stored
 * operation token — "Extruded region by 10 mm (new-body)." — where a
 * sentence belongs.
 */
export function regionExtrudeOutcome(
  resolved: {
    inference: Pick<OperationInference, 'operation'>;
    command?: { payload: { endCondition?: string } };
    extraCommands?: readonly unknown[];
  },
  distance: number,
  units = ''
): string {
  // A through-all cut was committed with a dormant distance; naming it would
  // report a depth the build never used.
  if (resolved.command?.payload.endCondition === 'through-all') {
    const bodies = 1 + (resolved.extraCommands?.length ?? 0);
    return resolved.inference.operation === 'add'
      ? 'Extruded the region through all of the target, added to the body.'
      : bodies > 1
        ? `Cut the region through all of ${bodies} bodies.`
        : 'Cut the region through all of the target.';
  }
  // F01 (v29): nor does a to-face extrude, whose face decides the depth.
  if (resolved.command?.payload.endCondition === 'to-face') {
    return `Extruded region up to the face${OUTCOME_PHRASES[resolved.inference.operation]}.`;
  }
  // F01 (v130): nor does an extrude up to the next face of its target.
  if (resolved.command?.payload.endCondition === 'to-next') {
    return `Extruded region up to the next face${OUTCOME_PHRASES[resolved.inference.operation]}.`;
  }
  return `Extruded region by ${distance} ${units}${OUTCOME_PHRASES[resolved.inference.operation]}.`;
}

/**
 * The refusal for selected profiles that would not extrude the same way on
 * their own, or null when they agree.
 *
 * One drag extrudes every selected profile by the same value as one feature
 * with one operation. Classified together, a profile over the body and one
 * beside it measure as a partial overlap and silently become an add, so the
 * pocket the user dragged never appears. Agreement is checked instead, and a
 * mix is refused in one sentence that says how to get each result.
 */
export function mixedExtrudeRefusal(
  inferences: readonly OperationInference[]
): string | null {
  const operations: OperationInference['operation'][] = [];
  for (const inference of inferences) {
    if (!operations.includes(inference.operation)) {
      operations.push(inference.operation);
    }
  }
  if (operations.length === 2) {
    return (
      `One selected profile would ${OPERATION_PHRASES[operations[0]!]} and ` +
      `another would ${OPERATION_PHRASES[operations[1]!]}, so extrude them ` +
      'separately or choose an operation.'
    );
  }
  if (operations.length > 2) {
    return (
      'The selected profiles would cut, add and make a new body at once, so ' +
      'extrude them separately or choose an operation.'
    );
  }
  // One extrude stores one target body, so profiles that agree on cut or add
  // but sit over different bodies cannot be one feature either.
  const targets = new Set(
    inferences.map((inference) => inference.targetBodyId ?? null)
  );
  if (targets.size > 1) {
    return 'The selected profiles sit over different bodies; extrude them separately.';
  }
  return null;
}

/**
 * Combined verdicts every part of the extrusion necessarily shares. Inside one
 * body as a whole means each profile is inside it; touching nothing as a whole
 * means each profile touches nothing. Anything else can hide profiles that
 * disagree — including a boss grown onto its sketched face, whose verdict is
 * taken from the attachment rather than measured, so a profile beside the
 * face rides along unless each is classified on its own.
 */
const UNIFORM_REASONS: ReadonlySet<ResolvedExtrude['inference']['reason']> =
  new Set(['explicit', 'enclosed', 'no-overlap', 'no-live-body']);

/** Whether a combined verdict is one every selected profile must share. */
export function combinedVerdictIsUniform(
  reason: ResolvedExtrude['inference']['reason']
): boolean {
  return UNIFORM_REASONS.has(reason);
}

/**
 * One profile's own verdict. On a face-attached sketch a profile off the
 * face cannot be joined to the face's body, so its attached rebuild refuses;
 * measured without the attachment it is what it really is, a new body.
 */
async function profileInference(
  options: ResolveExtrudeOptions
): Promise<OperationInference | null> {
  try {
    return (await resolveExtrudeOperation(options)).inference;
  } catch {
    if (!options.faceAttachment) {
      return null;
    }
  }
  const { faceAttachment: _attachment, ...unattached } = options;
  try {
    return (await resolveExtrudeOperation(unattached)).inference;
  } catch {
    return null;
  }
}

/**
 * Infers each profile reference of an automatic extrusion on its own and
 * returns the refusal when they disagree (see `mixedExtrudeRefusal`).
 *
 * `combined` is the verdict for the whole selection, or null when the
 * combined build itself failed. When it is one every profile must share, the
 * per-profile rebuilds are skipped, so a plate of pockets pays nothing extra.
 * An explicit operation is the user's answer to the question and is never
 * second-guessed; a single region has nothing to disagree with. A profile whose own inference fails proves
 * nothing either way and is left to the combined build to report.
 */
export async function regionInferenceRefusal(
  options: ResolveExtrudeOptions,
  combined: Pick<ResolvedExtrude['inference'], 'reason'> | null,
  /**
   * One reference per selected region, for this check only. The stored input
   * collapses a text object to one entity-wide reference, which would hide
   * glyphs that straddle a body edge; each glyph is judged on its own here.
   */
  regionProfiles: readonly SketchProfileReference[] = options.input.profiles ??
    []
): Promise<string | null> {
  if (
    (options.choice && options.choice.operation !== 'automatic') ||
    (combined && combinedVerdictIsUniform(combined.reason))
  ) {
    return null;
  }
  const profiles = regionProfiles;
  if (profiles.length < 2) {
    return null;
  }
  const inferences: OperationInference[] = [];
  for (const profile of profiles) {
    const inference = await profileInference({
      ...options,
      input: { ...options.input, profiles: [profile] }
    });
    if (inference) {
      inferences.push(inference);
    }
  }
  return mixedExtrudeRefusal(inferences);
}

/** A discarded command must not publish a late result or refusal. */
export async function resolveCurrentExtrude(
  options: ResolveExtrudeOptions,
  isCurrent: () => boolean
): Promise<ResolvedExtrude | null> {
  if (!isCurrent()) return null;
  try {
    const resolved = await resolveExtrudeOperation(options);
    return isCurrent() ? resolved : null;
  } catch (error) {
    if (!isCurrent()) return null;
    throw error;
  }
}
