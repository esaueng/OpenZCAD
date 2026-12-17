import { ownEntry } from '@openzcad/shared';
import type {
  BodyId,
  DirectEditOperation,
  ProjectDocument
} from '@openzcad/shared';
import {
  foldedFaceOffset,
  resolveCommand,
  type AnyCommand
} from '@openzcad/command-system';

import { createdFeatureId, directEditRejection } from './directEdit';
import {
  refusalTravelLimit,
  refusingWarningDetail,
  splitRefusal,
  validatedFeatureRejection
} from './featureValidation';
import type { CommandDiagnostic } from './interaction/machine';
import { foldedOffsetLimit } from './interaction/offsetPreview';
import { withRefusalSource } from './refusalSource';
import type { ValidatedFeatureTarget } from '../hooks/useValidatedFeatureCommit';

export interface DirectEditVerdictInput {
  command: AnyCommand;
  targetBodyId: BodyId;
  /** The candidate's rebuild. */
  derived: ProjectDocument['derived'];
  /** The document the edit was applied to; its unit words refusal sizes. */
  base: ProjectDocument;
  /** The document changed while the edit validated. */
  documentMoved: boolean;
  /**
   * Every feature the edit can change (a source edit and its downstream
   * branch, `affectedFeatureTargets`); absent for a plain direct edit,
   * which is judged by its own label and target body.
   */
  validationTargets?: readonly ValidatedFeatureTarget[];
}

/**
 * Whether a validated direct edit commits: null when it does, else the
 * refusal the app shows. The one judgement `useDirectEditCommit` applies to
 * a rebuilt candidate, shared so headless tools judge an edit as the app
 * does.
 */
export function directEditVerdict(
  input: DirectEditVerdictInput
): CommandDiagnostic | null {
  const { command, targetBodyId, derived, base, documentMoved } = input;
  let rejection: CommandDiagnostic | null = null;
  if (input.validationTargets) {
    for (const target of input.validationTargets) {
      rejection = validatedFeatureRejection({
        featureName: target.featureName,
        ...(target.featureId ? { featureId: target.featureId } : {}),
        ...(target.dependent ? { dependent: true } : {}),
        warnings: derived.warnings,
        ...(derived.featureWarnings
          ? { featureWarnings: derived.featureWarnings }
          : {}),
        bodyPresent: Boolean(
          ownEntry(derived.bodyRepresentations, target.resultBodyId)
        ),
        documentMoved,
        unit: base
      });
      if (rejection) {
        break;
      }
    }
    if (!rejection && input.validationTargets.length === 0 && documentMoved) {
      rejection = {
        message: 'The document changed while the edit was validating.'
      };
    }
    return rejection;
  }
  // Judged as what it did to `base`: a push/pull folded into the Offset
  // face before it answers for that feature's records, not a new one's.
  const resolved = resolveCommand(command, base);
  const featureId = createdFeatureId(resolved) ?? resolved.amends;
  const message = directEditRejection({
    label: command.label,
    warnings: derived.warnings,
    ...(derived.featureWarnings
      ? { featureWarnings: derived.featureWarnings }
      : {}),
    ...(featureId ? { featureId } : {}),
    bodyPresent: Boolean(ownEntry(derived.bodyRepresentations, targetBodyId)),
    documentMoved
  });
  // Classified exactly as the live preview classifies it
  // (`offsetPreviewRejection`), so the two cannot word or route the
  // same refusal differently.
  const warning = refusingWarningDetail(
    command.label,
    derived.warnings,
    derived.featureWarnings,
    featureId
  );
  if (!message) return null;
  // Worded for where its face came from: an imported wall has no size in
  // History to change (`refusalSource.ts`).
  const refusal = splitRefusal(
    message,
    withRefusalSource(
      warning?.kernelRefusal ?? warning?.category,
      base,
      commandOperation(resolved.payload)
    )
  );
  // How far the face can go, as the preview carries it, so a typed value
  // refused at commit offers the value just inside the limit too. A fold's
  // limit is on the feature's total; said, as the preview says it, in the
  // drag's own travel, so its sentence and "Keep" do not offer the total as
  // a drag (`foldedOffsetLimit`).
  const limit = foldedOffsetLimit(
    refusalTravelLimit(warning),
    resolved.amends ? foldedFaceOffset(base, resolved.amends) : undefined
  );
  return limit === undefined ? refusal : { ...refusal, limit };
}

/**
 * The face edit a command carries: a new direct edit's `operation`, or the
 * one a fold writes into the feature it amends. Undefined for any other
 * command.
 */
function commandOperation(payload: unknown): DirectEditOperation | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const own = (payload as { operation?: unknown }).operation;
  const folded = (payload as { data?: { operation?: unknown } }).data
    ?.operation;
  const operation = own ?? folded;
  return typeof operation === 'object' &&
    operation !== null &&
    typeof (operation as { kind?: unknown }).kind === 'string'
    ? (operation as DirectEditOperation)
    : undefined;
}

/**
 * Whether a rebuild fails a feature that built on the document it started
 * from. A direct edit appended to history has nothing after it to fail; one
 * placed earlier does, and not everything it can break is a validation
 * target (a datum on a moved face carries no body to check).
 */
export function introducesBuildFailure(
  base: Pick<ProjectDocument['derived'], 'warnings' | 'featureWarnings'>,
  rebuilt: Pick<ProjectDocument['derived'], 'warnings' | 'featureWarnings'>
): boolean {
  if (base.featureWarnings && rebuilt.featureWarnings) {
    const failing = new Set(
      base.featureWarnings
        .filter((warning) => warning.kind !== 'advisory')
        .map((warning) => warning.featureId)
    );
    return rebuilt.featureWarnings.some(
      (warning) =>
        warning.kind !== 'advisory' && !failing.has(warning.featureId)
    );
  }
  const known = new Set(base.warnings);
  return rebuilt.warnings.some((warning) => !known.has(warning));
}
