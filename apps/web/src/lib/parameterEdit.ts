import { growingHolderHistories } from '@openzcad/command-system';
import { getParameterScope, listParameters } from '@openzcad/document-core';
import { ownEntry } from '@openzcad/shared';
import type {
  DerivedState,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import { presentedDiagnostics } from './diagnosticsRows';
import { newBlockingFeatureWarnings, newExactWarnings } from './exactWarnings';
import { withoutFeatureLead } from './inPlace/sizeRefusal';
import { LOFT_CONNECTION_MISS } from './refusalLanguage';

/** Only advertise bounds from a construction whose stored history still matches. */
export function parameterMinimums(
  document: ProjectDocument
): Record<string, number> {
  const minimums: Record<string, number> = {};
  for (const { recipe } of growingHolderHistories(document)) {
    minimums[recipe.parameter] = Math.max(
      minimums[recipe.parameter] ?? -Infinity,
      recipe.minimumOpening
    );
    if (recipe.height) {
      const { parameter, minimumHeight } = recipe.height;
      minimums[parameter] = Math.max(
        minimums[parameter] ?? -Infinity,
        minimumHeight
      );
    }
  }
  return minimums;
}

/** A cheap refusal before any worker work, including edits to driving aliases. */
export function parameterInputError(
  base: ProjectDocument,
  candidate: ProjectDocument,
  /** Recognized bounds from this exact base for a pure parameter draft. */
  minimums?: Readonly<Record<string, number>>
): string | null {
  const before = getParameterScope(base).scope;
  const { scope, errors } = getParameterScope(candidate);
  if (errors.length) return errors[0]!;
  for (const [name, minimum] of Object.entries(
    minimums ?? parameterMinimums(candidate)
  )) {
    if (
      before[name] !== scope[name] &&
      scope[name] !== undefined &&
      scope[name] < minimum
    ) {
      return `${name} must be at least ${minimum} ${candidate.units}.`;
    }
  }
  return null;
}

/**
 * The parameter-edit commit gate: refuses when the candidate rebuild reports
 * a warning the base did not already carry. Shares newExactWarnings with AI
 * preflight, so both gates agree on which provenance blocks (build-failed
 * and refusal only — a new advisory is successful work, not a failure) and
 * subtract by occurrence with feature identity (a Set would let one
 * pre-existing warning hide a newly failing same-named feature).
 */
export function parameterBuildError(
  base: ProjectDocument,
  derived: DerivedState
): string | null {
  const warning = newExactWarnings(base, derived)[0];
  if (warning) return warning;
  for (const id of base.derived.exportableBodyIds) {
    if (!ownEntry(derived.bodyRepresentations, id))
      return 'The edit did not rebuild an existing result body.';
  }
  return null;
}

/** A refused parameter edit as the Parameters row says it. */
export interface ParameterRefusal {
  /** The sentence the row shows. */
  message: string;
  /** The rebuild's own text, when the sentence translates it. */
  detail?: string;
}

/**
 * A build warning as a parameter refusal shows it. Only the kernel's loft
 * corner miss is reworded: its section index counts from zero, so "is not a
 * vertex of section 1" is the second station (#2329). It reads as the
 * Diagnostics list, History and the command bar say it, after the failing
 * feature's name, with the kernel's text kept whole as `detail`. Every other
 * warning is returned exactly as written: the general table would turn an
 * adapter sentence that names an edge or a copy, with its advice, into the
 * generic sentence.
 *
 * `record` is the warning's attributed record, if the rebuild kept one: its
 * feature name and the kernel's code. It is read only when it is the record
 * for this exact text.
 */
export function presentedBuildWarning(
  warning: string,
  record?: FeatureWarning
): ParameterRefusal {
  const attributed = record && record.message === warning ? record : undefined;
  // The kernel's words only: a feature named like the refusal is not one.
  const body = withoutFeatureLead(warning, attributed?.featureName).text;
  if (!LOFT_CONNECTION_MISS.test(body)) return { message: warning };
  const [row] = presentedDiagnostics(
    [warning],
    attributed ? [attributed] : undefined
  );
  if (!row?.detail) return { message: warning };
  return {
    message: row.featureName
      ? `Feature "${row.featureName}": ${row.message}`
      : row.message,
    detail: warning
  };
}

/**
 * The text a parameter row's Save reproduction matches against the captured
 * warning: the rebuild's own text behind `message` when `shown` is the row's
 * reworded refusal, else `message` itself. The reworded sentence drops the
 * kernel's point, so two same-named lofts that miss the same station read
 * alike; the raw text tells them apart.
 */
export function parameterRefusalDiagnostic(
  shown: ParameterRefusal | undefined,
  message: string
): string {
  return shown?.detail !== undefined && shown.message === message
    ? shown.detail
    : message;
}

/**
 * {@link parameterBuildError}, worded for the Parameters row: the same gate,
 * so it refuses exactly the edits that one does, with a translated kernel
 * sentence and the rebuild's own text as its detail.
 */
export function parameterBuildRefusal(
  base: ProjectDocument,
  derived: DerivedState
): ParameterRefusal | null {
  const error = parameterBuildError(base, derived);
  if (error === null) return null;
  return presentedBuildWarning(
    error,
    newBlockingFeatureWarnings(base, derived)?.[0]
  );
}

/**
 * Whether an edit typed against `base` can be re-checked against `live`: the
 * named parameter reads the same in both, so nothing but the edit itself would
 * change it. Absent from both counts — the edit is the one creating it.
 */
export function parameterUntouchedSince(
  base: ProjectDocument,
  live: ProjectDocument,
  name: string
): boolean {
  // Expression and quantity both: an undo or a collaborator may retype the
  // parameter (F05) without touching its expression, and a retry must not
  // overwrite that.
  const stateIn = (document: ProjectDocument) => {
    const parameter = listParameters(document).find(
      (candidate) => candidate.name === name
    );
    return parameter
      ? `${parameter.quantity ?? 'unitless'}\u0000${parameter.expression}`
      : null;
  };
  return stateIn(base) === stateIn(live);
}
