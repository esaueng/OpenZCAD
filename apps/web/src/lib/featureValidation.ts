import type {
  BlendRefusalAdvice,
  FeatureId,
  FeatureWarning
} from '@openzcad/shared';
import {
  isStaleReferenceError,
  type CommandDiagnostic
} from './interaction/machine';
import {
  blendWallTravelLimit,
  plainRefusal,
  type RefusalClassification
} from './refusalLanguage';
import {
  blendSizesWithUnit,
  withoutFeatureLead,
  type RefusalSizeUnit
} from './inPlace/sizeRefusal';

/**
 * A refusal in the two pieces the card shows: the sentence a person reads,
 * and the machinery behind a disclosure.
 *
 * The kernel adapter writes a refusal as `<sentence>\n<detail>` when it has
 * numbers worth keeping — face counts, what became what — and as a plain
 * sentence otherwise. Splitting here, once, is what lets every adapter string
 * lead with the cause without the card ever having to guess where the prose
 * ends and the census begins. A sentence the kernel itself wrote is put into
 * plain words on the same pass, and kept as detail (`refusalLanguage.ts`).
 */
export function splitRefusal(
  text: string,
  classification?: string | RefusalClassification
): Pick<
  CommandDiagnostic,
  'message' | 'detail' | 'category' | 'headline' | 'code'
> {
  return plainRefusal(text, classification);
}

/**
 * How far a refused edit's value can go, when the refusal names it: the
 * adapter's typed limit, or else the fillet travel limit the kernel states
 * in its own words (`blendWallTravelLimit`), which the adapter does not
 * type. Signed like the value. Undefined when neither is named.
 */
export function refusalTravelLimit(
  warning:
    | {
        reason: string;
        kernelRefusal?: Pick<RefusalClassification, 'limit'> | undefined;
      }
    | null
    | undefined
): number | undefined {
  if (!warning) return undefined;
  return (
    warning.kernelRefusal?.limit ?? blendWallTravelLimit(warning.reason)?.limit
  );
}

/** Preserve a preview's typed diagnostic across an asynchronous failure. */
export class PreviewRefusalError extends Error {
  constructor(public readonly diagnostic: CommandDiagnostic) {
    super(diagnostic.message);
    this.name = 'PreviewRefusalError';
  }
}

/**
 * Returns a kernel warning attributed to one named feature, without its prefix.
 *
 * Untyped warnings carry no feature id, only the adapter's `Feature "<name>":`
 * lead, so this is the attribution of last resort. `roster` is the name of
 * every feature in the document. With it, a warning is claimed only when the
 * lead names this feature and nothing else: a name another feature shares, or
 * a lead another feature's name also fits (`Rough` and `Rough": Chamfer` both
 * fit `Feature "Rough": Chamfer": …`), leaves the warning unattributed — it
 * stays on the document-level Diagnostics list rather than being pinned to a
 * guess.
 */
export function warningForFeature(
  featureName: string,
  warnings: readonly string[],
  roster?: readonly string[]
): string | null {
  const prefix = `Feature "${featureName}":`;
  if (roster && roster.filter((name) => name === featureName).length !== 1) {
    return null;
  }
  const match = warnings.find(
    (warning) =>
      warning.startsWith(prefix) &&
      !roster?.some(
        (name) =>
          name !== featureName && warning.startsWith(`Feature "${name}":`)
      )
  );
  if (!match) {
    return null;
  }
  return (
    match.slice(prefix.length).trim() ||
    'This operation does not produce valid geometry.'
  );
}

export interface ValidatedFeatureVerdictInput {
  featureName: string;
  /** Identifies the feature so a refusal can offer to open it. */
  featureId?: FeatureId;
  /** A later feature the edit only rebuilds (`AffectedFeatureTarget`). */
  dependent?: boolean;
  warnings: readonly string[];
  /**
   * Attribution for `warnings`, when the rebuild supplied it. Absent for an
   * older rebuild result, in which case the name match below is all there is.
   */
  featureWarnings?: readonly FeatureWarning[];
  bodyPresent: boolean;
  documentMoved: boolean;
  /**
   * How each size a refused fillet or chamfer quotes is written, as the
   * command bar, History's failing step and Resume write it: the document,
   * which writes it in its display unit, or a bare unit name after it
   * (`RefusalSizeUnit`). Absent, sizes stay bare.
   */
  unit?: RefusalSizeUnit | null;
}

/**
 * The warning that refuses this feature, or null.
 *
 * A name prefix cannot answer this on its own. It repeats across features, and
 * the rebuild loop writes the same `Feature "<name>":` shape whether a feature
 * FAILED to build or was deliberately SKIPPED because it is suppressed — so a
 * gate reading strings refused an edit whenever some unrelated feature was
 * suppressed under a colliding name, and blamed the wrong feature whenever a
 * name repeated. Attribution decides both.
 *
 * Builder-raised warnings now carry that judgement too. `advisory` means the
 * result is real and merely approximate — curves that came back faceted, a
 * pattern whose overlapping instances did not merge — and refusing those would
 * destroy work that succeeded. `refusal` means a shape was produced and is the
 * wrong one, which is what every union check reports.
 *
 * A present provenance channel is complete, including when it is empty. Only
 * `build-failed` and `refusal` records may reject a modern rebuild. Results
 * from an older adapter that lack the channel retain the name-based fallback.
 */
export function refusingWarning(
  featureName: string,
  warnings: readonly string[],
  featureWarnings?: readonly FeatureWarning[],
  featureId?: FeatureId,
  roster?: readonly string[]
): string | null {
  return (
    refusingWarningDetail(
      featureName,
      warnings,
      featureWarnings,
      featureId,
      roster
    )?.reason ?? null
  );
}

/**
 * The adapter's sentence without its `Feature "<name>": ` lead, removed as
 * the known name and nothing else. The name is the user's and may hold
 * quotes or `": ` (`Rough": Chamfer could not be created … distance 2.`),
 * so a lead that is not exactly the name's stays on: later formatting then
 * sees a lead and writes no units into it (`withoutFeatureLead`).
 */
export function withoutFeatureName(
  message: string,
  featureName: string
): string {
  const lead = `Feature "${featureName}": `;
  return message.startsWith(lead) ? message.slice(lead.length) : message;
}

/**
 * The refusing warning with the kernel's classification beside it.
 *
 * The record already holds the category the adapter read off the kernel's
 * typed result, so the card can be specific about the cause without the
 * presenter matching the sentence. A rebuild that predates the channel — or
 * a refusal the kernel did not categorise — carries no category, and the copy
 * falls back exactly as it did.
 *
 * Without typed records the warning is matched by name alone, which is where
 * `roster` (every feature's name) keeps an ambiguous lead from being claimed;
 * see `warningForFeature`.
 */
export function refusingWarningDetail(
  featureName: string,
  warnings: readonly string[],
  featureWarnings?: readonly FeatureWarning[],
  featureId?: FeatureId,
  roster?: readonly string[]
): {
  reason: string;
  category?: string;
  advice?: BlendRefusalAdvice;
  kernelRefusal?: FeatureWarning['kernelRefusal'];
} | null {
  if (!featureWarnings) {
    const reason = warningForFeature(featureName, warnings, roster);
    return reason === null ? null : { reason };
  }
  const failure = featureWarnings.find(
    (entry) =>
      (entry.kind === 'build-failed' || entry.kind === 'refusal') &&
      (featureId
        ? entry.featureId === featureId
        : entry.featureName === featureName)
  );
  if (failure) {
    return {
      reason:
        withoutFeatureName(failure.message, failure.featureName).trim() ||
        'This operation does not produce valid geometry.',
      ...(failure.kernelRefusal
        ? {
            category: failure.kernelRefusal.category,
            kernelRefusal: failure.kernelRefusal
          }
        : {}),
      ...(failure.blendAdvice ? { advice: failure.blendAdvice } : {})
    };
  }
  return null;
}

/**
 * Why the rebuild refused, and what the user can do about it.
 *
 * The kernel attributes its warning to a feature by name, which is how a new
 * edit learns that an *existing* feature is what could not be rebuilt. That
 * feature is the thing to go and change, so it travels with the message
 * rather than being described in it.
 */
export function validatedFeatureRejection(
  input: ValidatedFeatureVerdictInput
): CommandDiagnostic | null {
  const warning = refusingWarningDetail(
    input.featureName,
    input.warnings,
    input.featureWarnings,
    input.featureId
  );
  if (warning) {
    // The reason is the adapter's own text only when its lead was removed
    // as the feature's name, exactly (`withoutFeatureName`); only then do
    // its sizes take the unit.
    const lead = withoutFeatureLead(warning.reason);
    const worded = splitRefusal(
      lead.text,
      warning.kernelRefusal ?? warning.category
    );
    // A replayed feature's travel belongs to its own saved offset. Offering
    // it as Keep on the upstream control would change a different dimension.
    const travel = input.dependent
      ? warning.kernelRefusal?.limit
      : refusalTravelLimit(warning);
    const split =
      input.unit && lead.adapterText
        ? {
            ...worded,
            message: blendSizesWithUnit(worded.message, input.unit)
          }
        : worded;
    return {
      ...split,
      // A later feature lost a saved pick to this edit. The adapter's
      // sentence says "this feature", which on the edited feature's card
      // reads as the feature being edited: name the one that broke, and keep
      // the adapter's words as detail.
      ...(input.dependent && isStaleReferenceError(split)
        ? {
            message: dependentReferenceMessage(input.featureName),
            detail: [split.message, split.detail].filter(Boolean).join('\n')
          }
        : {}),
      ...(warning.advice ? { advice: warning.advice } : {}),
      ...(travel !== undefined ? { limit: travel } : {}),
      ...(input.featureId
        ? {
            culprit: {
              featureId: input.featureId,
              featureName: input.featureName,
              ...(input.dependent ? { dependent: true } : {})
            }
          }
        : {})
    };
  }
  if (!input.bodyPresent) {
    return { message: 'The operation did not produce its result body.' };
  }
  if (input.documentMoved) {
    return { message: 'The document changed while the operation validated.' };
  }
  return null;
}

/** A rebuild's warnings, with their typed attribution where it has one. */
export interface RebuildWarnings {
  warnings: readonly string[];
  featureWarnings?: readonly FeatureWarning[];
}

/**
 * Each entity name a document holds (its features' and bodies'), as a token
 * standing for the entities of that name: what `featureFailedBefore` puts
 * in place of a name in a failure's sentence, so renaming the sketch a
 * pattern runs along does not make its standing failure a new one. A name
 * several entities share stands for all of them.
 */
export function entityNameTokens(
  entities: Iterable<{ id: string; name: string }>
): ReadonlyMap<string, string> {
  const ids = new Map<string, string[]>();
  for (const { id, name } of entities) {
    if (name.trim() === '') continue;
    ids.set(name, [...(ids.get(name) ?? []), id]);
  }
  return new Map(
    [...ids].map(([name, of]) => [
      name,
      `\u0000${[...new Set(of)].sort().join(',')}\u0000`
    ])
  );
}

/** `message` with each name of `tokens` that stands alone in it a token. */
function withEntityTokens(
  message: string,
  tokens: ReadonlyMap<string, string> | undefined
): string {
  if (!tokens || tokens.size === 0) return message;
  const names = [...tokens.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${names
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|')})(?![\\p{L}\\p{N}])`,
    'gu'
  );
  return message.replace(pattern, (name) => tokens.get(name) ?? name);
}

/**
 * A failure's structured identity: the kernel's refusal code and cause,
 * and a blend's verdict, or null for a failure with neither, which only
 * its sentence describes.
 */
function failureCode(entry: FeatureWarning): string | null {
  const parts: unknown[] = [];
  const refusal = entry.kernelRefusal;
  if (refusal)
    parts.push([
      refusal.family,
      refusal.operation ?? null,
      refusal.category,
      refusal.code,
      refusal.reason ?? null
    ]);
  const advice = entry.blendAdvice;
  if (advice)
    parts.push([
      advice.operation,
      advice.kind,
      advice.kind === 'structural' ? advice.cause : null
    ]);
  return parts.length > 0 ? JSON.stringify(parts) : null;
}

/**
 * Whether the model already had the failure a candidate rebuild reports for
 * one feature: a failure the design carries (History's "Resume anyway")
 * rather than one the change under validation causes.
 *
 * The same failure, not merely a failure on the same feature: every failing
 * record the candidate reports for it must be one the model `before` had, of
 * the same kind and the same structured code (the kernel's refusal code and
 * cause, a blend's verdict), with the feature's own edge picks as they were
 * (`sameEdgeRefs`). A fillet that failed for its radius and now has lost its
 * edges fails anew, and a smaller radius will not mend that, so the edit is
 * refused for it (#2439). Only a failure with no structured code is told by
 * its sentence, with every entity name in it a token (`names`, of each
 * document: `entityNameTokens`): renaming the sketch a failing path pattern
 * runs along renames it in the sentence, and is not a new failure. Both
 * sentences are read with the names of both documents, whole words only, so
 * renaming that sketch to a word the sentence already has ("path") does not
 * make the same sentence read as another.
 *
 * With typed attribution for the model `before`, its failing records on the
 * feature answer it. A saved document carries only the sentences, which
 * cannot say whether one was a failure or an advisory, nor whose it was
 * when names repeat: then only the failures the candidate reports, on a
 * feature no other shares its name with (`uniqueName`), each matching a
 * saved sentence, count.
 */
export function featureFailedBefore(input: {
  featureName: string;
  featureId?: FeatureId;
  uniqueName: boolean;
  before: RebuildWarnings;
  candidate: RebuildWarnings;
  /** Whether the feature's edge picks are the same in both. Default true. */
  sameEdgeRefs?: boolean;
  /** The entity names of the document before and of the candidate. */
  names?: {
    before: ReadonlyMap<string, string>;
    candidate: ReadonlyMap<string, string>;
  };
}): boolean {
  const { featureName, featureId, before, candidate, names } = input;
  if (input.sameEdgeRefs === false) return false;
  const failing = (entry: FeatureWarning) =>
    (featureId
      ? entry.featureId === featureId
      : entry.featureName === featureName) &&
    (entry.kind === 'build-failed' || entry.kind === 'refusal');
  // Each sentence read with every name either document has: a name only
  // one has (the word a sketch was just renamed to) is a token in both, so
  // a sentence that never named the entity reads alike in each. Where both
  // have a name, each document's own entities stand for it.
  const thenNames = names && new Map([...names.candidate, ...names.before]);
  const nowNames = names && new Map([...names.before, ...names.candidate]);
  const then = (message: string) => withEntityTokens(message, thenNames);
  const now = (message: string) => withEntityTokens(message, nowNames);
  // What the candidate says of the feature: typed records, or else its
  // sentences, each standing for a failure of unknown kind.
  const reported: {
    kind?: FeatureWarning['kind'];
    code: string | null;
    message: string;
  }[] = candidate.featureWarnings
    ? candidate.featureWarnings.filter(failing).map((entry) => ({
        kind: entry.kind,
        code: failureCode(entry),
        message: now(entry.message)
      }))
    : candidate.warnings
        .filter((warning) => warning.startsWith(`Feature "${featureName}":`))
        .map((message) => ({ code: null, message: now(message) }));
  if (reported.length === 0) return false;
  if (before.featureWarnings) {
    const had = before.featureWarnings.filter(failing).map((entry) => ({
      kind: entry.kind,
      code: failureCode(entry),
      message: then(entry.message)
    }));
    return reported.every((failure) =>
      had.some(
        (earlier) =>
          (failure.kind === undefined || earlier.kind === failure.kind) &&
          earlier.code === failure.code &&
          (failure.code !== null || earlier.message === failure.message)
      )
    );
  }
  if (!input.uniqueName) return false;
  const saved = new Set(before.warnings.map(then));
  return reported.every((failure) => saved.has(failure.message));
}

/**
 * What a card says when this edit strands a later feature's saved edge or
 * face pick: which feature, and the two ways forward.
 */
export function dependentReferenceMessage(featureName: string): string {
  return `“${featureName}” can no longer find an edge or face it was applied to after this change. Edit “${featureName}” and pick them again, or try a smaller change.`;
}

/** Keeps exact failure attribution intact while crossing async edit boundaries. */
export class FeatureBuildError extends Error {
  constructor(
    message: string,
    public readonly featureId: FeatureId | undefined,
    public readonly featureName: string
  ) {
    super(message);
    this.name = 'FeatureBuildError';
  }
}
