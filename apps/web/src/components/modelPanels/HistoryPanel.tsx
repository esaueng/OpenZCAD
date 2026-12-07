import { useCallback, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FileCode2, Search } from 'lucide-react';
import { isFeatureSuppressed } from '@openzcad/shared';
import type { FeatureId, FeatureNode } from '@openzcad/shared';
import { HistoryTimeline, type HistoryRevealRequest } from '../HistoryTimeline';
import type { ModelPanelSource } from './modelPanelProps';
import type { HistoryFind, HistorySettled } from './panelViews';
import { sketchesWithBrokenProjections } from '../../lib/sketch/projection';
import {
  failedStepsInRepairOrder,
  failureLineage,
  featureNeedsRepair,
  type BlockedFailure
} from '../../lib/featureRepair';

/** The header's Find toggle, shown while the list has something to find. */
export function HistoryFindToggle({ find }: { find: HistoryFind }) {
  return (
    <button
      ref={find.toggleRef}
      type="button"
      className="history-find-toggle"
      title="Find a step"
      aria-label="Find a step"
      aria-pressed={find.open}
      onClick={find.toggle}
    >
      <Search size={12} aria-hidden="true" />
    </button>
  );
}

/**
 * The header's History-as-text button (L15). It shares the Find toggle's
 * look and touch sizing, which its class carries.
 */
/**
 * The History as text toggle now on screen. The dock and the phone lane each
 * draw their own, so the one that opened the dialog can be gone by the time
 * it closes.
 */
export function historyTextToggle(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-history-text-toggle]');
}

export function HistoryTextToggle({
  open,
  onToggle
}: {
  open: boolean;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      className="history-find-toggle"
      title="History as text"
      aria-label="History as text"
      aria-haspopup="dialog"
      aria-pressed={open}
      data-history-text-toggle=""
      onClick={onToggle}
    >
      <FileCode2 size={12} aria-hidden="true" />
    </button>
  );
}

/** The History header count. The panel always shows, empty or not. */
export function historyCount(features: readonly FeatureNode[]): number {
  return features.length;
}

/**
 * What the History panel knows about the rebuild's failures, shared by the
 * list's rows and the header's repair chip so both name the same steps.
 */
export interface HistoryRepair {
  /** Each step with a failed step upstream, and the earliest such step. */
  lineage: ReadonlyMap<FeatureId, FeatureNode>;
  /** The steps that need repair: first failures, then the rest, in order. */
  order: readonly FeatureNode[];
  /** Steps that built, but on a failed step's unchanged input. */
  builtOnFailedCount: number;
  /**
   * Steps in `order` whose missing pick an earlier failure on the same body
   * explains, each with that failure (`blockedFailures`).
   */
  blocked: ReadonlyMap<FeatureId, BlockedFailure>;
  reveal: HistoryRevealRequest | null;
  requestReveal(nodeId: string): void;
}

export function useHistoryRepair({
  features,
  representations,
  failedFeatureIds,
  blockedFailures,
  geometryPending = false,
  previewPending = false,
  document,
  settled: held
}: Pick<
  ModelPanelSource,
  | 'features'
  | 'representations'
  | 'failedFeatureIds'
  | 'blockedFailures'
  | 'geometryPending'
  | 'previewPending'
  | 'document'
> & {
  /**
   * Where the last settled verdict is kept, when something that outlives
   * the panel holds it (`HistorySettled`), so a remount during a live
   * preview keeps it. Without it the hook keeps its own.
   */
  settled?: HistorySettled['repair'];
}): HistoryRepair {
  const [reveal, setReveal] = useState<HistoryRevealRequest | null>(null);
  const requestReveal = useCallback(
    (nodeId: string) =>
      setReveal((current) => ({ nodeId, seq: (current?.seq ?? 0) + 1 })),
    []
  );
  // The last settled verdict, for while a live preview is up. Pending
  // geometry has no verdict of its own, and calling nothing broken then
  // dropped the chip and every row's warning for the length of a face drag,
  // only for them all to return at the commit (beta recording, 2026-12). A
  // preview changes nothing in the history until it commits, so the panel
  // keeps saying what it last knew, narrowed to the steps still there.
  // Other pending analysis (a step just added, an import) says nothing is
  // broken, as before: the render before it can judge a step whose mesh has
  // not arrived yet, and holding that would show a failure that is not one.
  const ownSettled = useRef<{
    projectId: string | undefined;
    needsRepair: ReadonlySet<FeatureId>;
    blocked: ReadonlyMap<FeatureId, BlockedFailure>;
  } | null>(null);
  const projectId = document?.projectId;
  const verdict = useMemo(() => {
    // A held verdict is scoped to its project by its holder
    // (`useHistorySettled`); the hook's own is checked here.
    const settled = held
      ? held.current
      : ownSettled.current?.projectId === projectId
        ? ownSettled.current
        : null;
    const needsRepair = new Set<FeatureId>(
      geometryPending
        ? (previewPending ? features : [])
            .filter((feature) => settled?.needsRepair.has(feature.featureId))
            .map((feature) => feature.featureId)
        : features
            .filter((feature) =>
              featureNeedsRepair(feature, representations, failedFeatureIds)
            )
            .map((feature) => feature.featureId)
    );
    // Only a step still needing repair is blocked; held like the verdict
    // while a preview is up.
    const blocked = new Map(
      [
        ...((geometryPending ? settled?.blocked : blockedFailures) ?? [])
      ].filter(([featureId]) => needsRepair.has(featureId))
    );
    if (!geometryPending) {
      if (held) held.current = { needsRepair, blocked };
      else ownSettled.current = { projectId, needsRepair, blocked };
    }
    const lineage = document
      ? failureLineage(document, needsRepair)
      : new Map<FeatureId, FeatureNode>();
    return {
      lineage,
      blocked,
      order: failedStepsInRepairOrder(features, needsRepair, lineage, blocked),
      builtOnFailedCount: features.filter(
        (feature) =>
          lineage.has(feature.featureId) &&
          !needsRepair.has(feature.featureId) &&
          !isFeatureSuppressed(feature)
      ).length
    };
  }, [
    features,
    representations,
    failedFeatureIds,
    blockedFailures,
    geometryPending,
    previewPending,
    document,
    projectId,
    held
  ]);
  return { ...verdict, reveal, requestReveal };
}

/** "1 step needs repair" / "4 steps need repair". */
function stepsNeedRepair(count: number): string {
  return count === 1 ? '1 step needs repair' : `${count} steps need repair`;
}

/**
 * The header's summary of what needs repair, shown only while something
 * does. Each press selects the next step to fix — the first failures, then
 * those that failed after them — and wraps, so the edit card and History
 * details for each are one press away. A plain button: no live region, so
 * the list's own status lines are what is announced.
 */
export function HistoryRepairChip({
  repair,
  selectedFeatureNodeId,
  onSelectFeature
}: {
  repair: HistoryRepair;
  selectedFeatureNodeId: string | null;
  onSelectFeature(nodeId: string): void;
}) {
  const { order, builtOnFailedCount, blocked } = repair;
  if (order.length === 0) return null;
  const at = order.findIndex((feature) => feature.id === selectedFeatureNodeId);
  const next = order[(at + 1) % order.length]!;
  const summary = stepsNeedRepair(order.length);
  const blockedNote =
    blocked.size === 0
      ? ''
      : ` ${blocked.size} ${blocked.size === 1 ? 'is' : 'are'} blocked by an earlier failed step: fix that first.`;
  const builtOn =
    builtOnFailedCount === 0
      ? ''
      : ` ${builtOnFailedCount} later ${builtOnFailedCount === 1 ? 'step' : 'steps'} built on a failed step.`;
  return (
    <button
      type="button"
      className="history-repair-chip"
      aria-label={`${summary}. Show ${next.name}`}
      title={`${summary}.${blockedNote}${builtOn} Show ${next.name}.`}
      onClick={() => {
        // Selecting the selected step would clear it: only bring it back
        // into view.
        if (next.id !== selectedFeatureNodeId) onSelectFeature(next.id);
        repair.requestReveal(next.id);
      }}
    >
      <AlertTriangle size={12} aria-hidden="true" />
      <span className="mono">{order.length}</span>
      <span className="history-repair-chip-label">
        {order.length === 1 ? 'needs repair' : 'need repair'}
      </span>
    </button>
  );
}

export type HistoryPanelProps = Pick<
  ModelPanelSource,
  | 'features'
  | 'localAppend'
  | 'representations'
  | 'failedFeatureIds'
  | 'relatedFeatureIds'
  | 'geometryPending'
  | 'geometryPendingShown'
  | 'previewPending'
  | 'incoming'
  | 'selectedFeatureNodeId'
  | 'hiddenBodyIds'
  | 'hiddenSketchIds'
  | 'document'
  | 'parameterValues'
  | 'units'
  | 'historyDetails'
  | 'pendingHistoryStep'
  | 'editingHistoryFeatureId'
  | 'onSelectFeature'
  | 'onToggleBodyVisibility'
  | 'onToggleSketchVisibility'
  | 'onFeatureContextMenu'
  | 'onToggleFeatureSuppression'
  | 'onRollbackAfterFeature'
  | 'onResumeHistory'
  | 'onReorderFeature'
  | 'reorderBusy'
  | 'onRenameFeature'
  | 'onEditSketch'
  | 'onDeleteFeatures'
> & {
  find: HistoryFind;
  repair: HistoryRepair;
  /** The rows' last settled statuses, held above the panel. */
  settled?: HistorySettled;
};

export function HistoryPanel({
  features,
  localAppend,
  representations,
  failedFeatureIds,
  relatedFeatureIds,
  geometryPending = false,
  geometryPendingShown = geometryPending,
  previewPending = false,
  incoming = null,
  selectedFeatureNodeId,
  hiddenBodyIds,
  hiddenSketchIds,
  document,
  parameterValues,
  units,
  historyDetails,
  pendingHistoryStep,
  editingHistoryFeatureId,
  onSelectFeature,
  onToggleBodyVisibility,
  onToggleSketchVisibility,
  onFeatureContextMenu,
  onToggleFeatureSuppression,
  onRollbackAfterFeature,
  onResumeHistory,
  onReorderFeature,
  reorderBusy,
  onRenameFeature,
  onDeleteFeatures,
  onEditSketch,
  find,
  repair,
  settled
}: HistoryPanelProps) {
  return (
    <>
      <HistoryTimeline
        key={document?.projectId}
        features={features}
        localAppend={localAppend}
        representations={representations}
        failedFeatureIds={failedFeatureIds}
        failureLineage={repair.lineage}
        blockedFailures={repair.blocked}
        revealRequest={repair.reveal}
        relatedFeatureIds={relatedFeatureIds}
        geometryPending={geometryPending}
        geometryPendingShown={geometryPendingShown && !previewPending}
        previewPending={previewPending}
        settledStatuses={settled?.rows}
        incoming={incoming}
        selectedFeatureNodeId={selectedFeatureNodeId}
        hiddenBodyIds={hiddenBodyIds}
        hiddenSketchIds={hiddenSketchIds}
        brokenProjectionSketchIds={
          document ? sketchesWithBrokenProjections(document) : undefined
        }
        parameterValues={parameterValues}
        units={units}
        pendingStep={pendingHistoryStep ?? null}
        editingFeatureId={editingHistoryFeatureId ?? null}
        findOpen={find.open}
        onCloseFind={find.close}
        onSelectFeature={onSelectFeature}
        onToggleBodyVisibility={onToggleBodyVisibility}
        onToggleSketchVisibility={onToggleSketchVisibility}
        onFeatureContextMenu={onFeatureContextMenu}
        onToggleFeatureSuppression={onToggleFeatureSuppression}
        onRollbackAfterFeature={onRollbackAfterFeature}
        onResumeHistory={onResumeHistory}
        onReorderFeature={onReorderFeature}
        reorderBusy={reorderBusy}
        onRenameFeature={onRenameFeature}
        onDeleteFeatures={onDeleteFeatures}
        onEditSketch={onEditSketch}
      />
      {/* Below the list, so selecting a row never pushes the rows down. */}
      {historyDetails}
    </>
  );
}
