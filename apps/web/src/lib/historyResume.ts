import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  type FeatureId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  featureFailure,
  featureFailureReason,
  listNames,
  type RefusedDependent
} from './featureSuppression';

/**
 * One move of the rollback marker: the metadata commands it commits as a
 * single transaction, and the features it brings back into the build.
 */
export interface RollbackMarkerMove {
  commands: AnyCommand[];
  /**
   * Paused features the move resumes that will actually build again, in
   * history order. A feature the user also suppressed by hand stays out of
   * the build, so it is not listed.
   */
  resumed: FeatureNode[];
  /** Features the move newly pauses, in history order. */
  paused: FeatureNode[];
}

/**
 * What Resume full history says it did. The note that hand-suppressed
 * features stay suppressed is said only when one is: it was said every time,
 * on a model with nothing suppressed, where it read as a warning about
 * something that was not there.
 */
export function resumeHistoryMessage(features: readonly FeatureNode[]): string {
  const kept = features.filter(isFeatureManuallySuppressed).length;
  if (kept === 0) return 'Full history resumed.';
  return kept === 1
    ? 'Full history resumed. 1 feature you suppressed stays suppressed.'
    : `Full history resumed. ${kept} features you suppressed stay suppressed.`;
}

/**
 * The marker after `features[markerIndex]`, or at the end of history when
 * `markerIndex` is null (Resume full history).
 */
export function rollbackMarkerMove(
  features: readonly FeatureNode[],
  markerIndex: number | null
): RollbackMarkerMove {
  const move: RollbackMarkerMove = { commands: [], resumed: [], paused: [] };
  features.forEach((feature, index) => {
    const rollbackSuppressed = markerIndex !== null && index > markerIndex;
    if (isFeatureRollbackSuppressed(feature) === rollbackSuppressed) return;
    move.commands.push(
      commandFactories.setNodeMetadata(
        {
          nodeId: feature.id,
          metadata: {
            [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: rollbackSuppressed
              ? true
              : null
          }
        },
        rollbackSuppressed
          ? `Roll back ${feature.name}`
          : `Resume ${feature.name}`
      )
    );
    if (rollbackSuppressed) move.paused.push(feature);
    else if (!isFeatureManuallySuppressed(feature)) move.resumed.push(feature);
  });
  return move;
}

/**
 * A History row's own Resume: one command that clears both its suppression
 * and its rollback pause, and the features whose build it can change.
 */
export interface RowResume {
  feature: FeatureNode;
  command: AnyCommand;
  /**
   * The resumed row, then every later feature that builds with or without
   * it, in history order. A later feature that already built and now fails
   * can only fail because of the row; features before it rebuild unchanged.
   */
  checked: FeatureNode[];
}

/**
 * The resume a row's suppression toggle commits, or null when the row is
 * building and the toggle suppresses it instead.
 */
export function rowResume(
  features: readonly FeatureNode[],
  featureId: FeatureId
): RowResume | null {
  const index = features.findIndex(
    (feature) => feature.featureId === featureId
  );
  const feature = features[index];
  if (!feature || !isFeatureSuppressed(feature)) return null;
  return {
    feature,
    command: commandFactories.setNodeMetadata(
      {
        nodeId: feature.id,
        metadata: {
          [FEATURE_SUPPRESSED_METADATA_KEY]: null,
          [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: null
        }
      },
      `Resume ${feature.name}`
    ),
    checked: [
      feature,
      ...features
        .slice(index + 1)
        .filter((later) => !isFeatureSuppressed(later))
    ]
  };
}

/**
 * `derived` with the typed records this session recorded for it
 * (`attribution`, kept beside the document because a committed rebuild
 * stores only warning strings), or `derived` as it is when they belong to
 * another rebuild. A Resume baseline reads it, so a failure is known by its
 * feature id as the candidate's is, and a name two features share neither
 * hides a new failure nor reports an old one again.
 *
 * The rebuild is recognised by its warning list, not the container: a
 * revision that keeps the geometry (a display-unit change rebinding sketch
 * geometry, say) copies `derived` but carries the same list over, and its
 * records with it.
 */
export function withFeatureAttribution(
  derived: ProjectDocument['derived'],
  attribution: {
    derived: ProjectDocument['derived'];
    featureWarnings: readonly NonNullable<
      ProjectDocument['derived']['featureWarnings']
    >[number][];
  } | null
): ProjectDocument['derived'] {
  return attribution &&
    (attribution.derived === derived ||
      attribution.derived.warnings === derived.warnings)
    ? { ...derived, featureWarnings: [...attribution.featureWarnings] }
    : derived;
}

/**
 * The checked features a row resume is not blamed for: later features that
 * already fail in `derived`, the rebuild of the document before the resume
 * (null when that rebuild is not in yet, so none is known), and the row
 * itself when a rollback in this session paused it while it was failing.
 */
export function rowResumeAlreadyFailing(
  resume: RowResume,
  derived: ProjectDocument['derived'] | null,
  rollbackFailing: ReadonlySet<FeatureId> = new Set(),
  roster?: readonly string[]
): Set<FeatureId> {
  // Give `derived` its typed records where they exist: a warning string
  // whose name two features share is pinned on neither (`roster`), so a
  // baseline without them can only over-report a failure as new.
  const failing = new Set(
    derived ? failingFeatureIds(resume.checked.slice(1), derived, roster) : []
  );
  if (
    isFeatureRollbackSuppressed(resume.feature) &&
    rollbackFailing.has(resume.feature.featureId)
  )
    failing.add(resume.feature.featureId);
  return failing;
}

/**
 * The features that do not build in `derived`, among `features`. Recorded
 * when a rollback pauses them, so a later resume does not blame itself for
 * a failure the model already had. `roster` is every feature's name in the
 * document, so an untyped warning is not pinned to a feature by a name it
 * shares (`featureFailure`).
 */
export function failingFeatureIds(
  features: readonly FeatureNode[],
  derived: ProjectDocument['derived'],
  roster?: readonly string[]
): FeatureId[] {
  return features
    .filter(
      (feature) => featureFailureReason(feature, derived, roster) !== null
    )
    .map((feature) => feature.featureId);
}

/**
 * The resumed features that would not rebuild in the candidate `derived`,
 * in history order. A feature in `alreadyFailing` was failing when it was
 * paused, so its failure is not the resume's doing and is left out.
 */
export function resumeFailures(
  resumed: readonly FeatureNode[],
  derived: ProjectDocument['derived'],
  alreadyFailing: ReadonlySet<FeatureId> = new Set(),
  roster?: readonly string[]
): RefusedDependent[] {
  return resumed.flatMap((feature): RefusedDependent[] => {
    if (alreadyFailing.has(feature.featureId)) return [];
    const failure = featureFailure(feature, derived, roster);
    return failure
      ? [{ featureId: feature.featureId, name: feature.name, ...failure }]
      : [];
  });
}

/** The plain sentence for a resume that would leave features failing. */
export function resumeRefusalMessage(
  failures: readonly Pick<RefusedDependent, 'name'>[]
): string {
  const count = failures.length;
  return `Resuming would leave ${count} ${count === 1 ? 'feature' : 'features'} unable to rebuild: ${listNames(failures.map((failure) => failure.name))}.`;
}

/**
 * Thrown from a validated commit's `validateDerived` hook so the candidate is
 * not committed. Deliberately not a `FeatureBuildError`: the user is asked
 * whether to resume anyway, so no History failure record is filed for it.
 */
export class HistoryResumeRefusal extends Error {
  constructor(public readonly failures: readonly RefusedDependent[]) {
    super(resumeRefusalMessage(failures));
    this.name = 'HistoryResumeRefusal';
  }
}

/** Throws the refusal when any resumed feature newly fails, for `validateDerived`. */
export function validateHistoryResume(
  resumed: readonly FeatureNode[],
  derived: ProjectDocument['derived'],
  alreadyFailing?: ReadonlySet<FeatureId>,
  roster?: readonly string[]
): void {
  const failures = resumeFailures(resumed, derived, alreadyFailing, roster);
  if (failures.length) throw new HistoryResumeRefusal(failures);
}

/**
 * The resume prompt that still answers the open document, or null. It was
 * checked against one version; any later edit, undo or other project makes
 * its failure list stale, so it is dropped rather than acted on.
 */
export function activeResumePrompt<
  T extends { projectId: string; version: number }
>(
  pending: T | null,
  document: { projectId: string; version: number } | null | undefined
): T | null {
  return pending &&
    document &&
    pending.projectId === document.projectId &&
    pending.version === document.version
    ? pending
    : null;
}

/**
 * Each failure with its history step (1-based, in `features` order) when
 * another feature in the document shares its name. Copies and auto names
 * can leave two rows called "Fillet 1"; the Resume dialog lists failures by
 * name, so without the step a namesake's failure could not be told from the
 * row that builds. A name no other feature has is left as it is.
 */
export function withNamesakeSteps<
  T extends { featureId: FeatureId; name: string }
>(
  failures: readonly T[],
  features: readonly Pick<FeatureNode, 'featureId' | 'name'>[]
): (T & { step?: number })[] {
  const uses = new Map<string, number>();
  for (const feature of features)
    uses.set(feature.name, (uses.get(feature.name) ?? 0) + 1);
  return failures.map((failure) => {
    if ((uses.get(failure.name) ?? 0) < 2) return failure;
    const index = features.findIndex(
      (feature) => feature.featureId === failure.featureId
    );
    return index < 0 ? failure : { ...failure, step: index + 1 };
  });
}
