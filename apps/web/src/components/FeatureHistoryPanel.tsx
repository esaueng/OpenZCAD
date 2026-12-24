import { useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument,
  type FeatureNode
} from '@openzcad/shared';
import { featureHistory } from '../lib/featureHistory';
import { datumPlaneDescription } from '../lib/datumPlanes';
import {
  blockedByLabel,
  builtOnFailedFeatures,
  type BlockedFailure
} from '../lib/featureRepair';
import {
  refusingWarningDetail,
  type FeatureBuildError
} from '../lib/featureValidation';
import { plainRefusalSentence } from '../lib/refusalLanguage';
import { withStoredRefusalSource } from '../lib/refusalSource';
import { HistoryRevealContext } from './historyReveal';
import { featureIcon } from './HistoryTimeline';

interface Props {
  document: ProjectDocument;
  /** Parameter values, to state a datum's offset as a number. */
  scope?: Record<string, number>;
  selectedId: string | null;
  /** Features the current rebuild reported as failed or refused. */
  failedFeatureIds?: ReadonlySet<FeatureId>;
  /**
   * The typed warnings the rebuild attributed to `document.derived`. A
   * committed projection keeps only the warning strings (the records are
   * advice to this session, not saved state), so without these a typed
   * refusal could only be shown in the adapter's words.
   */
  featureWarnings?: readonly FeatureWarning[];
  /**
   * The session's latest typed record and the `derived` it was taken from.
   * It stands for `featureWarnings` while that `derived` is the one shown.
   * A retained rebuild, a normalization or a save echo re-attaches the same
   * build under a new `derived`, and then the record still says which of
   * those sentences were only advice (#2269).
   */
  attribution?: {
    derived: object;
    featureWarnings: readonly FeatureWarning[];
  } | null;
  /**
   * Failed steps whose missing pick an earlier failure on the same body
   * explains (`blockedFailures`): the details name that step first.
   */
  blockedFailures?: ReadonlyMap<FeatureId, BlockedFailure>;
  failure: FeatureBuildError | null;
  onSelect(id: string): void;
  onDismissFailure(): void;
}

/** Rows a list shows before the rest fold into "N more". */
const SHOWN_LINKS = 5;

/**
 * The steps a feature uses or affects, as rows of History: all of them, or
 * the first few and a button for the rest. It scrolls with the panel, never
 * in a box of its own that looks complete while it hides two rows.
 */
function FeatureLinks({
  summary,
  features,
  onSelect
}: {
  summary: string;
  features: readonly FeatureNode[];
  onSelect(id: string): void;
}) {
  const [all, setAll] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  // "1 more" would take the row it saves.
  const folded = !all && features.length > SHOWN_LINKS + 1;
  const shown = folded ? features.slice(0, SHOWN_LINKS) : features;
  return (
    <HistoryDetails summary={summary}>
      <ul ref={listRef}>
        {shown.map((feature) => (
          <li key={feature.featureId}>
            <button
              type="button"
              className="history-link"
              aria-label={`Inspect ${feature.name}`}
              title={feature.name}
              onClick={() => onSelect(feature.id)}
            >
              <span className="feature-icon">{featureIcon(feature)}</span>
              <span className="history-link-name">{feature.name}</span>
            </button>
            {/* The row's own words for the same two states. */}
            {isFeatureSuppressed(feature) && (
              <span className="history-link-state">
                {isFeatureManuallySuppressed(feature)
                  ? ' (suppressed)'
                  : ' (paused)'}
              </span>
            )}
          </li>
        ))}
      </ul>
      {folded && (
        <button
          type="button"
          className="history-links-more"
          onClick={() => {
            setAll(true);
            // The button goes; its focus goes on to the first row it showed.
            requestAnimationFrame(() =>
              listRef.current
                ?.querySelectorAll<HTMLElement>('.history-link')
                [SHOWN_LINKS]?.focus()
            );
          }}
        >
          {features.length - SHOWN_LINKS} more
        </button>
      )}
    </HistoryDetails>
  );
}

function HistoryDetails({
  summary,
  children
}: {
  summary: string;
  children: ReactNode;
}) {
  return (
    <details open>
      <summary>
        <ChevronRight
          size={12}
          className="disclosure-chevron"
          aria-hidden="true"
        />
        {summary}
      </summary>
      {children}
    </details>
  );
}

export function FeatureHistoryPanel({
  document,
  scope = {},
  selectedId,
  failedFeatureIds,
  featureWarnings,
  attribution,
  blockedFailures,
  failure,
  onSelect,
  onDismissFailure
}: Props) {
  const revealRow = useContext(HistoryRevealContext);
  const graph = useMemo(() => featureHistory(document), [document]);
  const selected = graph.features.find((feature) => feature.id === selectedId);
  const downstream = selected ? graph.downstream(selected.featureId) : [];
  const parents = selected
    ? graph.features.filter((feature) =>
        graph.parents.get(selected.featureId)?.has(feature.featureId)
      )
    : [];
  const missing = selected
    ? [...(graph.missing.get(selected.featureId) ?? [])]
    : [];
  const upstreamFailure = useMemo(
    () =>
      selected && failedFeatureIds && !isFeatureSuppressed(selected)
        ? builtOnFailedFeatures(document, failedFeatureIds).get(
            selected.featureId
          )
        : undefined,
    [document, failedFeatureIds, selected]
  );
  const blocked =
    selected && !isFeatureSuppressed(selected)
      ? blockedFailures?.get(selected.featureId)
      : undefined;
  const culprit = failure?.featureId
    ? graph.features.find((feature) => feature.featureId === failure.featureId)
    : undefined;
  // Worded as the command bar words it: a typed code by its code, kernel
  // text in plain words, an adapter sentence as it is.
  const records =
    featureWarnings ??
    (attribution?.derived === document.derived
      ? attribution.featureWarnings
      : document.derived.featureWarnings);
  const refusing =
    selected && !isFeatureSuppressed(selected)
      ? refusingWarningDetail(
          selected.name,
          records
            ? document.derived.warnings
            : withoutRecordedAdvice(
                document.derived.warnings,
                attribution?.featureWarnings,
                selected.featureId
              ),
          records,
          selected.featureId,
          // Untyped warnings name a feature only by its name: claimed only
          // when that name is this feature's alone.
          graph.features.map((feature) => feature.name)
        )
      : null;
  // A blend's sizes in the document's display unit, as the bar shows them.
  const warning = refusing
    ? plainRefusalSentence(
        refusing.reason,
        // A reopened project's saved refusal has no record: a resize's is
        // read back from its words and this step's stored edit.
        withStoredRefusalSource(
          refusing.kernelRefusal ?? refusing.category,
          refusing.reason,
          document,
          selected?.featureId
        ),
        document
      )
    : null;
  // The row already names the feature, and an ordinary one that is in the
  // build says nothing here: only a state the row cannot show at a glance.
  const status = !selected
    ? null
    : isFeatureRollbackSuppressed(selected)
      ? 'Paused by rollback'
      : isFeatureSuppressed(selected)
        ? 'Suppressed'
        : blocked
          ? `Blocked by ${blockedByLabel(blocked)}`
          : warning || missing.length > 0
            ? 'Needs repair'
            : upstreamFailure
              ? 'Built on a failed step'
              : null;
  const showsUses = parents.length > 0 || missing.length > 0;
  // A datum's definition is its source: said in words, beside what it uses.
  const datumSource = selected
    ? datumPlaneDescription(document, selected, scope, document.units)
    : null;
  const hasDetails =
    selected !== undefined &&
    (status !== null ||
      showsUses ||
      downstream.length > 0 ||
      datumSource !== null);
  // Rollback status and Resume live at the top of the History list itself.
  // A standalone feature with nothing to report draws no block at all: four
  // lines saying its name, that it was built and that nothing relates to it
  // cost a row-click 130px for no news.
  if (!hasDetails && !failure) return null;
  return (
    <section className="feature-history-panel" aria-label="History details">
      {failure && (
        <div className="feature-history-failure" role="alert">
          <strong>Edit not saved{culprit ? ` · ${culprit.name}` : ''}</strong>
          <p>{failure.message}</p>
          <p>The model is unchanged. Fix the failing feature and retry.</p>
          {culprit && (
            <button
              type="button"
              className="secondary"
              onClick={() => onSelect(culprit.id)}
            >
              Edit {culprit.name}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            onClick={onDismissFailure}
          >
            Dismiss failure
          </button>
        </div>
      )}
      {selected && hasDetails && (
        <div>
          {status && <p>{status}</p>}
          {datumSource && <p>Plane: {datumSource}</p>}
          {blocked && (
            <>
              <p role="alert">
                {blockedByLabel(blocked)} failed first, and this step’s pick was
                made on the model it built. Repair it first.
              </p>
              <button
                type="button"
                className="secondary history-blocked-show"
                onClick={() => {
                  onSelect(blocked.root.id);
                  revealRow?.(blocked.root.id);
                }}
              >
                Show {blockedByLabel(blocked)}
              </button>
              {warning && <p className="muted">{warning}</p>}
            </>
          )}
          {!blocked && warning && <p role="alert">{warning}</p>}
          {!warning && upstreamFailure && (
            <p>
              “{upstreamFailure.name}” failed, so this step uses its input
              unchanged. Repair it first.
            </p>
          )}
          {missing.length > 0 && (
            <p role="alert">
              An input {missing.join(' or ')} is missing. Undo its deletion or
              edit this feature's references.
            </p>
          )}
          {showsUses &&
            (parents.length > 0 ? (
              <FeatureLinks
                key={`uses-${selected.id}`}
                summary={`Uses ${parents.length} earlier ${parents.length === 1 ? 'feature' : 'features'}`}
                features={parents}
                onSelect={onSelect}
              />
            ) : (
              <HistoryDetails summary="Uses missing inputs">
                <p className="muted">Earlier inputs could not be resolved.</p>
              </HistoryDetails>
            ))}
          {downstream.length > 0 && (
            <>
              <FeatureLinks
                key={`affects-${selected.id}`}
                summary={`Affects ${downstream.length} later ${downstream.length === 1 ? 'feature' : 'features'}`}
                features={downstream}
                onSelect={onSelect}
              />
              <p className="muted">
                Deleting or suppressing this can break these. Undo restores
                them.
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The shown warning strings, less those the session's typed record calls
 * this step's advice (#2269).
 *
 * Without records for the shown `derived`, a warning is matched to a step by
 * its `Feature "<name>":` lead alone, and a print advisory reads as a
 * refusal. A record from the same build under another `derived` still
 * knows the sentence: one it typed as this step's non-refusing warning, and
 * as no step's refusal, is left out. A sentence it never typed stays in.
 */
function withoutRecordedAdvice(
  warnings: readonly string[],
  recorded: readonly FeatureWarning[] | undefined,
  featureId: FeatureId
): readonly string[] {
  if (!recorded?.length) return warnings;
  const refusing = (entry: FeatureWarning) =>
    entry.kind === 'build-failed' || entry.kind === 'refusal';
  const advice = new Set(
    recorded
      .filter((entry) => entry.featureId === featureId && !refusing(entry))
      .map((entry) => entry.message)
  );
  for (const entry of recorded)
    if (refusing(entry)) advice.delete(entry.message);
  return advice.size
    ? warnings.filter((warning) => !advice.has(warning))
    : warnings;
}
