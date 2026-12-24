import {
  AlertTriangle,
  CirclePause,
  CircleDashed,
  CirclePlay,
  FileCode2,
  History,
  MoreHorizontal,
  Trash2
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react';
import {
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  type FeatureId,
  type FeatureNode
} from '@openzcad/shared';
import { useDisplayUnits } from '../../lib/displayUnits';
import { isTouchLongPress } from '../../lib/touchLongPress';
import {
  blockedByLabel,
  featureNeedsRepair,
  type BlockedFailure
} from '../../lib/featureRepair';
import { featureRowValue, featureValueSummary } from '../../lib/featureSummary';
import {
  featureIcon,
  findRollbackMarkerIndex,
  type HistoryRowActions
} from '../HistoryTimeline';
import { HistoryRevealContext } from '../historyReveal';
import type {
  ModelPanelSource,
  PendingHistoryStep
} from '../modelPanels/modelPanelProps';
import {
  isSwipe,
  reorderTarget,
  restOffset,
  swipeOffset,
  swipeRest,
  type SwipeSide
} from './rowGestures';
import { dismissActionSheet } from './CompactActionSheet';
import { SheetHeadAction } from './sheetHeadAction';
import { SwipeActionTaps } from './swipeActionTap';
import {
  SAVE_PREVIEW_LIVE_ONLY_NOTE,
  SAVE_PREVIEW_LIVE_ONLY_TAG,
  previewedVersionPanelNote
} from '../../lib/saveStatePreview';

export type CompactHistoryListProps = Pick<
  ModelPanelSource,
  | 'features'
  | 'representations'
  | 'failedFeatureIds'
  | 'blockedFailures'
  | 'geometryPending'
  | 'selectedFeatureNodeId'
  | 'parameterValues'
  | 'units'
  | 'historyDetails'
  | 'onFeatureContextMenu'
  | 'onToggleFeatureSuppression'
  | 'onRollbackAfterFeature'
  | 'onResumeHistory'
  | 'onReorderFeature'
  | 'reorderBusy'
  | 'onRenameFeature'
  | 'onDeleteFeatures'
  | 'pendingHistoryStep'
  | 'editingHistoryFeatureId'
  | 'previewedVersion'
> &
  Partial<Pick<ModelPanelSource, 'onSelectFeature'>> & {
    /** A tap on a row: opens the step's edit (a sketch opens to edit it). */
    onEditStep(feature: FeatureNode): void;
    /** History as text (L15), where the workspace can show it. */
    historyText?: { open: boolean; toggle(): void } | null;
  };

type RowStatus = 'live-only' | 'suppressed' | 'paused' | 'failed' | null;

/** Keeps the pointer's moves on the row while it swipes or drags. */
function capture(event: ReactPointerEvent<HTMLElement>) {
  try {
    event.currentTarget.setPointerCapture(event.pointerId);
  } catch {
    // A pointer the browser no longer tracks: its moves still arrive here.
  }
}

const STATUS_WORDS: Record<Exclude<RowStatus, null>, string> = {
  'live-only': 'not in the previewed version',
  suppressed: 'suppressed',
  paused: 'rolled back',
  failed: 'needs repair'
};

/** A finger's travel, after a hold, that lifts the row to drag it. */
const LIFT_SLOP_PX = 10;

interface Gesture {
  pointerId: number;
  x: number;
  y: number;
  base: number;
  swiping: boolean;
  /** A finger's press: a context menu during it is a hold, native or not. */
  touch: boolean;
  /**
   * Held still long enough to open the row's menu (a touch long press):
   * the midpoints of every row then, to drop against if it moves on.
   */
  held: number[] | null;
  /** Moved on after the hold: the row is being dragged to a new place. */
  dragging: boolean;
}

/**
 * History as a touch list (U12 slice 5): full-width rows with the step's
 * icon, its name (wrapping to two lines rather than cut mid-word) and its
 * value. A tap opens the step's edit, a swipe left offers Suppress and
 * Delete, a swipe right Roll back to here, and a long press the row's whole
 * menu, which is also behind each row's More button: every swipe action is
 * reachable without swiping. Held and then moved, the row lifts and drags
 * to a new place, as an iOS list does; the menu's Move up and Move down do
 * the same a step at a time, for a keyboard and a screen reader.
 */
export function CompactHistoryList({
  features,
  representations,
  failedFeatureIds,
  blockedFailures,
  geometryPending = false,
  selectedFeatureNodeId,
  onSelectFeature,
  parameterValues,
  units,
  historyDetails,
  onFeatureContextMenu,
  onToggleFeatureSuppression,
  onRollbackAfterFeature,
  onResumeHistory,
  onReorderFeature,
  reorderBusy = false,
  onRenameFeature,
  onDeleteFeatures,
  onEditStep,
  historyText,
  pendingHistoryStep = null,
  editingHistoryFeatureId = null,
  previewedVersion = null
}: CompactHistoryListProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const shownUnits = useDisplayUnits(units);
  // One row open at a time, as a list of swipeable rows does.
  const [open, setOpen] = useState<{ id: string; side: SwipeSide } | null>(
    null
  );
  const [renamingId, setRenamingId] = useState<FeatureId | null>(null);
  const [drag, setDrag] = useState<{ id: string; dy: number } | null>(null);
  // A revealed action runs on its finger's lift, and the clicks a swipe or
  // such a run end with are not taps (see swipeActionTap).
  const [taps] = useState(() => new SwipeActionTaps<string>());
  useEffect(() => () => taps.dispose(), [taps]);

  // A row deleted or undone away takes its open actions and its rename.
  useEffect(() => {
    if (open && !features.some((feature) => feature.id === open.id)) {
      setOpen(null);
    }
    if (
      renamingId &&
      !features.some((feature) => feature.featureId === renamingId)
    ) {
      setRenamingId(null);
    }
  }, [features, open, renamingId]);

  const revealFrame = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (revealFrame.current !== null)
        cancelAnimationFrame(revealFrame.current);
    },
    []
  );
  /** Scrolls a step's row into view, next frame (after a selection). */
  const revealRow = (id: string) => {
    if (revealFrame.current !== null) cancelAnimationFrame(revealFrame.current);
    revealFrame.current = requestAnimationFrame(() => {
      revealFrame.current = null;
      listRef.current
        ?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView?.({ block: 'nearest' });
    });
  };
  /**
   * The step that blocks a row, as the regular History's badge shows it:
   * selected and scrolled to. A step whose edit opens on selection (a
   * Fillet's card, an in-place command) opens it, as it does in the regular
   * History, and that command's row takes the sheet: the jump lands in the
   * root's repair. Any other step's details open below the list.
   */
  const showBlockingStep = (id: string) => {
    // Selecting the selected step would clear it: only bring it into view.
    if (id !== selectedFeatureNodeId) onSelectFeature?.(id);
    revealRow(id);
  };

  // The menu may stand open over an undo that moves the step: Move up and
  // Move down read where it is when chosen, not where it was, and hand the
  // move to the workspace as it is then, which plans it against the live
  // document rather than the one the menu opened over.
  const featuresRef = useRef(features);
  featuresRef.current = features;
  const onReorderRef = useRef(onReorderFeature);
  onReorderRef.current = onReorderFeature;
  const moveStep = (featureId: FeatureId, step: -1 | 1) => {
    const current = featuresRef.current;
    const at = current.findIndex((entry) => entry.featureId === featureId);
    const target = at + step;
    if (at < 0 || target < 0 || target >= current.length) return;
    onReorderRef.current(featureId, target);
  };

  const rollbackIndex = findRollbackMarkerIndex(features);
  const last = features.length - 1;

  const rowActions = (
    feature: FeatureNode,
    index: number
  ): HistoryRowActions => ({
    endOfHistory:
      rollbackIndex === index
        ? 'marker'
        : rollbackIndex < 0 && index === last
          ? 'last'
          : null,
    rollBack: () => onRollbackAfterFeature(feature.featureId, feature.name),
    resume: onResumeHistory,
    move: { step: (direction) => moveStep(feature.featureId, direction) },
    ...(onRenameFeature
      ? { rename: () => setRenamingId(feature.featureId) }
      : {})
  });

  const midpoints = () =>
    [
      ...(listRef.current?.querySelectorAll<HTMLElement>(
        '[data-history-row]'
      ) ?? [])
    ].map((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2;
    });

  // A refused edit of a step: that step's row brings it back. A new step
  // that was not built (or one still being made) has no row of its own: it
  // trails the list, as in the regular History panel.
  const pendingOnRow =
    pendingHistoryStep !== null &&
    features.some((feature) => feature.featureId === editingHistoryFeatureId);
  const pendingRow =
    pendingHistoryStep && !pendingOnRow ? (
      <PendingStepRow step={pendingHistoryStep} />
    ) : null;

  if (features.length === 0) {
    return (
      <div className="compact-panel-list">
        {pendingRow ? (
          <ol className="compact-rows" aria-label="History steps">
            {pendingRow}
          </ol>
        ) : (
          <p className="compact-panel-empty">No steps yet</p>
        )}
      </div>
    );
  }

  // #2431: as the regular History says, the list is the project's.
  const previewNote = previewedVersionPanelNote(
    previewedVersion,
    previewedVersion
      ? features.filter(
          (feature) => !previewedVersion.featureIds.has(feature.featureId)
        ).length
      : 0,
    { one: 'step', many: 'steps' }
  );

  return (
    <div className="compact-panel-list">
      {historyText ? (
        // In the sheet's head beside Close: a row of its own above the
        // list held one 44px button (owner design review N10).
        <SheetHeadAction>
          <button
            type="button"
            className="compact-icon-button"
            aria-label="History as text"
            aria-haspopup="dialog"
            aria-pressed={historyText.open}
            data-history-text-toggle=""
            onClick={historyText.toggle}
          >
            <FileCode2 size={20} aria-hidden="true" />
          </button>
        </SheetHeadAction>
      ) : null}
      {previewNote ? (
        <p className="model-preview-note" role="note">
          <CircleDashed size={16} aria-hidden="true" />
          <span>{previewNote}</span>
        </p>
      ) : null}
      <ol
        ref={listRef}
        className="compact-rows"
        aria-label="History steps"
        onPointerDownCapture={() => taps.press()}
        onClickCapture={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          const onActions = Boolean(target?.closest('.compact-row-actions'));
          if (!taps.takeClick(onActions)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {features.map((feature, index) => {
          const actions = rowActions(feature, index);
          // #2431: a step the previewed version does not have says so first.
          const status: RowStatus =
            previewedVersion &&
            !previewedVersion.featureIds.has(feature.featureId)
              ? 'live-only'
              : isFeatureManuallySuppressed(feature)
                ? 'suppressed'
                : isFeatureRollbackSuppressed(feature)
                  ? 'paused'
                  : !geometryPending &&
                      featureNeedsRepair(
                        feature,
                        representations,
                        failedFeatureIds
                      )
                    ? 'failed'
                    : null;
          const bodyName = (bodyId: string) => representations[bodyId]?.name;
          // As the regular History's row: a Boolean says what it added or
          // cut, the operand that tells it from the row above, not a whole
          // sentence a phone cuts off before it.
          const value = featureRowValue(
            feature,
            featureValueSummary(
              feature,
              parameterValues,
              units,
              bodyName,
              shownUnits
            ),
            bodyName
          );
          // Only a step still needing repair is blocked, as in the regular
          // History.
          const blocked =
            status === 'failed'
              ? blockedFailures?.get(feature.featureId)
              : undefined;
          return [
            <CompactHistoryRow
              key={feature.id}
              feature={feature}
              index={index}
              value={value ?? ''}
              status={status}
              blocked={blocked ?? null}
              onShowBlocking={() => {
                if (blocked) showBlockingStep(blocked.root.id);
              }}
              selected={feature.id === selectedFeatureNodeId}
              actions={actions}
              refusal={
                pendingOnRow && feature.featureId === editingHistoryFeatureId
                  ? pendingHistoryStep
                  : null
              }
              open={open?.id === feature.id ? open.side : null}
              renaming={renamingId === feature.featureId}
              reorderBusy={reorderBusy}
              dragDy={drag?.id === feature.id ? drag.dy : null}
              midpoints={midpoints}
              canDelete={Boolean(onDeleteFeatures)}
              taps={taps}
              onOpen={(side) => setOpen(side ? { id: feature.id, side } : null)}
              anyOpen={open !== null}
              closeOpen={() => setOpen(null)}
              onDrag={(dy) =>
                setDrag(dy === null ? null : { id: feature.id, dy })
              }
              onEdit={() => onEditStep(feature)}
              onMenu={(at) => onFeatureContextMenu(at, feature, actions)}
              onSuppress={() => {
                setOpen(null);
                onToggleFeatureSuppression(feature);
              }}
              onDelete={() => {
                setOpen(null);
                onDeleteFeatures?.([feature.featureId]);
              }}
              onRollBack={() => {
                setOpen(null);
                if (actions.endOfHistory === 'marker') actions.resume();
                else actions.rollBack();
              }}
              onReorder={(target) =>
                onReorderFeature(feature.featureId, target)
              }
              onRename={(name) => onRenameFeature?.(feature.featureId, name)}
              onRenameDone={() => setRenamingId(null)}
            />,
            rollbackIndex === index ? (
              <li key="rollback-marker" className="compact-row-marker">
                <button
                  type="button"
                  className="compact-menu-row"
                  onClick={onResumeHistory}
                >
                  <span className="compact-menu-icon" aria-hidden="true">
                    <History size={20} />
                  </span>
                  <span className="compact-menu-label">
                    Resume full history
                  </span>
                </button>
              </li>
            ) : null
          ];
        })}
        {pendingRow}
      </ol>
      {/* The details' Show buttons scroll to their row in this list. */}
      <HistoryRevealContext.Provider value={revealRow}>
        {historyDetails}
      </HistoryRevealContext.Provider>
    </div>
  );
}

interface CompactHistoryRowProps {
  feature: FeatureNode;
  index: number;
  value: string;
  status: RowStatus;
  /** The earlier failure that explains this step's lost pick. */
  blocked: BlockedFailure | null;
  /** Selects the step `blocked` names and scrolls to it. */
  onShowBlocking(): void;
  selected: boolean;
  actions: HistoryRowActions;
  /** The refused edit of this step, while one is set aside. */
  refusal: PendingHistoryStep | null;
  open: SwipeSide | null;
  anyOpen: boolean;
  renaming: boolean;
  reorderBusy: boolean;
  dragDy: number | null;
  midpoints(): number[];
  canDelete: boolean;
  /** The list's taps on revealed actions, and the clicks it swallows. */
  taps: SwipeActionTaps<string>;
  onOpen(side: SwipeSide | null): void;
  closeOpen(): void;
  onDrag(dy: number | null): void;
  onEdit(): void;
  onMenu(at: { clientX: number; clientY: number }): void;
  onSuppress(): void;
  onDelete(): void;
  onRollBack(): void;
  onReorder(target: number): void;
  onRename(name: string): void;
  onRenameDone(): void;
}

function CompactHistoryRow({
  feature,
  index,
  value,
  status,
  blocked,
  onShowBlocking,
  selected,
  actions,
  refusal,
  open,
  anyOpen,
  renaming,
  reorderBusy,
  dragDy,
  midpoints,
  canDelete,
  taps,
  onOpen,
  closeOpen,
  onDrag,
  onEdit,
  onMenu,
  onSuppress,
  onDelete,
  onRollBack,
  onReorder,
  onRename,
  onRenameDone
}: CompactHistoryRowProps) {
  const gesture = useRef<Gesture | null>(null);
  const faceRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  // A lifted row holds the list still under the finger. The browser takes
  // a touch's scroll on its first move unless a listener that may cancel
  // it was there when the touch began, so the face carries one from the
  // start; it cancels nothing until a hold (useTileReorder does the same).
  useEffect(() => {
    const face = faceRef.current;
    if (!face) return;
    const holdStill = (event: TouchEvent) => {
      if (event.cancelable && gesture.current?.held) event.preventDefault();
    };
    face.addEventListener('touchmove', holdStill, { passive: false });
    return () => face.removeEventListener('touchmove', holdStill);
  }, []);
  const suppressed = status === 'suppressed';
  // Rolling back after the last step does nothing: that side has no action.
  const startCount = actions.endOfHistory === 'last' ? 0 : 1;
  const counts = { start: startCount, end: canDelete ? 2 : 1 };
  const shown = offset ?? restOffset(open, counts);
  const rollbackLabel =
    actions.endOfHistory === 'marker'
      ? 'Resume full history'
      : `Roll back to ${feature.name}`;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || renaming) return;
    gesture.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      base: restOffset(open, counts),
      swiping: false,
      touch: event.pointerType === 'touch',
      held: null,
      dragging: false
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = gesture.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (press.held) {
      if (!press.dragging) {
        if (Math.hypot(dx, dy) <= LIFT_SLOP_PX) return;
        // Moved on from the hold: the menu it opened gives way to the drag.
        dismissActionSheet();
        if (reorderBusy) {
          gesture.current = null;
          return;
        }
        press.dragging = true;
        taps.swallowRowClick();
        capture(event);
      }
      onDrag(dy);
      return;
    }
    if (!press.swiping) {
      if (!isSwipe(dx, dy)) return;
      press.swiping = true;
      // The click this press may end with is not a tap on the step.
      taps.swallowRowClick();
      capture(event);
    }
    setOffset(swipeOffset(press.base, dx, counts));
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = gesture.current;
    if (!press || press.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (press.dragging && press.held) {
      onDrag(null);
      if (event.type === 'pointercancel') return;
      const target = reorderTarget(press.held, index, event.clientY - press.y);
      if (target !== index) onReorder(target);
      return;
    }
    if (!press.swiping) return;
    const rest =
      event.type === 'pointercancel'
        ? open
        : swipeRest(swipeOffset(press.base, event.clientX - press.x, counts));
    setOffset(null);
    onOpen(rest);
  };

  const revealed = (side: SwipeSide) => open === side || (offset ?? 0) !== 0;

  /**
   * A revealed action's handlers. A finger or pen runs it when it lifts,
   * not on the click the browser may make of the tap: Chromium on Linux
   * and ChromeOS drops the tap that stops a fling, and the swipe that
   * revealed it flings. A mouse, the keyboard and a screen reader click.
   */
  const tapAction = (side: SwipeSide, key: string, run: () => void) => {
    const id = `${feature.id}:${key}`;
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (open === side) taps.pressAction(event, id);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (taps.release(event) !== id || open !== side) return;
        taps.ran(event);
        run();
      },
      // Moved past the slop, the press is a drag, even back where it began.
      onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) =>
        taps.move(event),
      onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) =>
        taps.cancel(event),
      onClick: run
    };
  };

  return (
    <li
      className={`compact-row${selected ? ' is-selected' : ''}${
        status ? ` is-${status}` : ''
      }${dragDy !== null ? ' is-dragging' : ''}`}
      data-history-row=""
      data-node-id={feature.id}
      style={
        dragDy !== null ? { transform: `translateY(${dragDy}px)` } : undefined
      }
      onContextMenu={(event) => {
        event.preventDefault();
        closeOpen();
        // A finger's hold opens the menu; moved on, it lifts the row. The
        // hold is ours on iOS (touchLongPress) and the browser's own on
        // Android, whose native menu cancels ours.
        const press = gesture.current;
        if (
          press &&
          !press.swiping &&
          (press.touch || isTouchLongPress(event.nativeEvent))
        ) {
          press.held = midpoints();
        }
        onMenu(event);
      }}
    >
      {startCount > 0 ? (
        <div
          className="compact-row-actions is-start"
          aria-hidden={!revealed('start') || undefined}
        >
          <button
            type="button"
            className="compact-row-action is-rollback"
            aria-label={rollbackLabel}
            tabIndex={open === 'start' ? 0 : -1}
            {...tapAction('start', 'rollback', onRollBack)}
          >
            <History size={20} aria-hidden="true" />
            <span className="compact-row-action-label">
              {actions.endOfHistory === 'marker' ? 'Resume' : 'Roll back'}
            </span>
          </button>
        </div>
      ) : null}
      <div
        className="compact-row-actions is-end"
        aria-hidden={!revealed('end') || undefined}
      >
        <button
          type="button"
          className="compact-row-action is-suppress"
          aria-label={`${suppressed ? 'Resume' : 'Suppress'} ${feature.name}`}
          tabIndex={open === 'end' ? 0 : -1}
          {...tapAction('end', 'suppress', onSuppress)}
        >
          {suppressed ? (
            <CirclePlay size={20} aria-hidden="true" />
          ) : (
            <CirclePause size={20} aria-hidden="true" />
          )}
          <span className="compact-row-action-label">
            {suppressed ? 'Resume' : 'Suppress'}
          </span>
        </button>
        {canDelete ? (
          <button
            type="button"
            className="compact-row-action is-delete"
            aria-label={`Delete ${feature.name}`}
            tabIndex={open === 'end' ? 0 : -1}
            {...tapAction('end', 'delete', onDelete)}
          >
            <Trash2 size={20} aria-hidden="true" />
            <span className="compact-row-action-label">Delete</span>
          </button>
        ) : null}
      </div>
      <div
        ref={faceRef}
        className={`compact-row-face${offset !== null ? ' is-swiping' : ''}`}
        style={
          shown !== 0 ? { transform: `translateX(${shown}px)` } : undefined
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        {renaming ? (
          <RenameField
            name={feature.name}
            onCommit={onRename}
            onDone={onRenameDone}
          />
        ) : (
          <button
            type="button"
            className="compact-row-main"
            aria-current={selected || undefined}
            onClick={() => {
              // A tap elsewhere puts an open row's actions away first.
              if (anyOpen) {
                closeOpen();
                return;
              }
              onEdit();
            }}
          >
            <span className="compact-row-icon" aria-hidden="true">
              {featureIcon(feature)}
            </span>
            <span className="compact-row-text">
              <span className="compact-row-name">{feature.name}</span>
              {status ? (
                <span className="visually-hidden">
                  , {STATUS_WORDS[status]}
                  {blocked ? `, blocked by ${blockedByLabel(blocked)}` : ''}
                </span>
              ) : null}
            </span>
            {value ? <span className="compact-row-value">{value}</span> : null}
            {status === 'live-only' ? (
              <span
                className="compact-row-tag"
                aria-hidden="true"
                title={SAVE_PREVIEW_LIVE_ONLY_NOTE}
              >
                {SAVE_PREVIEW_LIVE_ONLY_TAG}
              </span>
            ) : null}
            {status === 'failed' ? (
              <AlertTriangle
                className="compact-row-alert"
                size={18}
                aria-hidden="true"
              />
            ) : null}
            {refusal && !refusal.onReopen ? (
              <span
                className="compact-row-refused"
                role="status"
                title={`${refusal.title} not applied: ${refusal.message}`}
              >
                <AlertTriangle size={16} aria-hidden="true" />
                <span>edit not applied</span>
              </span>
            ) : null}
          </button>
        )}
        {refusal?.onReopen && !renaming ? (
          // Beside the row's button, as in the regular History: the row
          // still opens the step, and this brings back the refused edit.
          <button
            type="button"
            className="compact-row-refused is-reopen"
            data-own-enter=""
            title={`${refusal.title} not applied: ${refusal.message} Reopen the edit to see why.`}
            aria-label={`${refusal.title}, edit not applied. Reopen it`}
            onClick={refusal.onReopen}
          >
            <AlertTriangle size={16} aria-hidden="true" />
            <span>edit not applied</span>
          </button>
        ) : null}
        {blocked && !renaming ? (
          // Beside the row's button, as in the regular History: a tap on
          // the row still opens this step, and this shows the step that
          // failed first, which is the one to repair.
          <button
            type="button"
            className="compact-row-blocked"
            data-own-enter=""
            title={`Blocked by ${blockedByLabel(blocked)}. Its pick was made on the model that step built: repair that step first.`}
            aria-label={`Blocked by ${blockedByLabel(blocked)}. Show it`}
            onClick={() => {
              closeOpen();
              onShowBlocking();
            }}
          >
            {/* The words give way on a narrow phone, where the row's name
                needs the room; the label keeps them for a screen reader. */}
            <span className="compact-row-blocked-words">blocked by </span>#
            {blocked.position}
          </button>
        ) : null}
        <button
          type="button"
          className="compact-icon-button compact-row-more"
          aria-label={`More actions for ${feature.name}`}
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            closeOpen();
            onMenu({ clientX: box.left, clientY: box.bottom });
          }}
        >
          <MoreHorizontal size={20} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

/**
 * A step that is not in History: a new one refused (a tap reopens it, with
 * the value tried and why it was refused) or one still being made.
 */
function PendingStepRow({ step }: { step: PendingHistoryStep }) {
  return (
    <li className="compact-row-marker is-pending">
      {step.onReopen ? (
        <button
          type="button"
          className="compact-menu-row"
          data-own-enter=""
          title={`${step.message} Reopen the edit to see why.`}
          aria-label={`${step.title}, not built. Reopen it`}
          onClick={step.onReopen}
        >
          <span className="compact-menu-icon" aria-hidden="true">
            <AlertTriangle size={20} />
          </span>
          <span className="compact-menu-label">{step.title}</span>
          <span className="compact-row-pending-state">not built</span>
        </button>
      ) : (
        <div className="compact-menu-row" role="status" title={step.message}>
          <span className="compact-menu-icon" aria-hidden="true">
            <AlertTriangle size={20} />
          </span>
          <span className="compact-menu-label">{step.title}</span>
          <span className="compact-row-pending-state">not built</span>
        </div>
      )}
    </li>
  );
}

/** The row's name as a field, for Rename from its menu. */
function RenameField({
  name,
  onCommit,
  onDone
}: {
  name: string;
  onCommit(name: string): void;
  onDone(): void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const settled = useRef(false);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const finish = (keep: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const next = inputRef.current?.value.trim() ?? '';
    if (keep && next && next !== name) onCommit(next);
    onDone();
  };
  return (
    <input
      ref={inputRef}
      type="text"
      className="compact-row-rename"
      defaultValue={name}
      aria-label={`Rename ${name}`}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === 'Enter');
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}
