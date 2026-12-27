import {
  featureConsumedBodyIds,
  findBodyNode,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type {
  FeatureId,
  ProfileOperationData,
  ProjectDocument
} from '@openzcad/shared';
import {
  ArrowUpDown,
  Check,
  MoreHorizontal,
  SlidersHorizontal,
  X
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { ownedTopologyName } from '../lib/topologyLabels';
import { modelingRefusalSummary } from '../lib/modelingRefusal';
import {
  plainRefusal,
  type RefusalClassification
} from '../lib/refusalLanguage';
import type { InPlacePanelSectionView } from '../lib/inPlace/panel';
import {
  booleanOperandRole,
  type BodyPick,
  type InPlaceSlots
} from '../lib/inPlace/tools';
import { spokenValueName } from '../lib/inPlace/chipNames';
import { ENTRY_PENDING_ATTRIBUTE } from '../lib/inPlace/optionsFold';
import { useOptionsEscape } from '../lib/inPlace/optionsEscape';
import {
  blendSizesWithUnit,
  quotedBlendSizes,
  refusalSizeText,
  smallerSizeIn,
  withoutFeatureLead,
  type RefusalSizeUnit,
  type SmallerSize
} from '../lib/inPlace/sizeRefusal';
import { previewExpression } from '../lib/model';
import type { EntryRefusal } from '../hooks/useInPlaceCommand';
import { trayState, trayStep } from '../lib/compactTray';
import { tapWording } from '../lib/touchWording';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import {
  EXPRESSION_FIELD_PROPS,
  typedExpressionText
} from '../lib/typedNumber';
import {
  KEYPAD_HANDOFF_ATTRIBUTE,
  lowerCompactSheet,
  raiseCompactSheet,
  SHEET_OVERLAY_ATTRIBUTE,
  TRAY_OPTIONS_ATTRIBUTE,
  useCompactKeypadSlot,
  useCompactCommandTray
} from './compact/compactSlots';
import { useParameterDefinition } from './forms/parameterDefinition';
import {
  undefinedParameterName,
  useDefineParameterPrompt
} from './forms/defineParameterPrompt';

/**
 * The only chrome an in-place command has: its name, the one-line step it
 * is waiting on, and Cancel / Done. It takes the guidance row above the
 * command bar, so the next step is read in the same place every hint is.
 * The line stands over the buttons and the bar grows upward, so however much
 * the line has to say, Done stays where it is.
 *
 * The bar itself has no field. Inputs are picked in the model and numbers
 * live on handle chips; behind `options` sits the command's parameter
 * sheet: every choice, and every number typed in place (each also on its
 * chip while its handle stands), grouped and shown only where it applies.
 */
export interface InPlaceOption {
  id: string;
  label: string;
  value: string;
  choices: readonly {
    value: string;
    label: string;
    note?: string;
    /** Shown only as the choice's tooltip. */
    tip?: string;
  }[];
  /** Said in the row's place when there are no choices ("No other body"). */
  empty?: string;
}

/** An exact number too rare for a handle (a primitive's position). */
export interface InPlaceOptionValue {
  id: string;
  label: string;
  /**
   * As shown: the typed expression, or the number (with its unit, unless
   * `suffix` carries it beside an editable field).
   */
  text: string;
  /** The unit shown after an editable field ("mm", "°", "/in"). */
  suffix?: string;
  /** The value as a number, which arrow keys and a scrub step from. */
  value?: number;
  /**
   * `text` is the number rounded for display, short of the value held
   * (1.001 turns shown as 1). Typing that same text is then an entry of its
   * own, not the held value entered again.
   */
  rounded?: boolean;
  /** One arrow-key or scrub step. */
  step?: number;
  min?: number;
  max?: number;
  integer?: boolean;
  /** What the value means, as its row's tooltip. */
  note?: string;
  /**
   * #2393: why the value as held makes nothing beside the others (a typed
   * plane's normal of 0, 0, 0): the field is marked invalid while it stands.
   * The bar's status says it in full.
   */
  invalid?: string;
}

/**
 * A choice row this long or longer is a menu rather than buttons (a gear's
 * types); a shorter row that does not fit on one line becomes one too.
 */
const MENU_CHOICES = 6;
/** Pixels of scrub per step. */
const SCRUB_PX = 4;
const EMPTY_SCOPE: Record<string, number> = {};
const NO_ENTRY_REFUSALS: readonly EntryRefusal[] = [];
/**
 * The entry a typed value's refusal opens with, ahead of its sentence:
 * "16.51; ", or for an expression "reach is 16.51; " (the expression holds
 * no semicolon; the value may be written 1e+21, or be Infinity). Read only
 * from a field's own entry refusal, never from the bar's: a name in an
 * adapter's refusal can read like one (#2211).
 */
const ENTRY_LEAD =
  /^(?:[^;\n]* is )?-?(?:Infinity|(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?);\s*/;

interface ProfileOperationOptions {
  document: ProjectDocument;
  editing?: FeatureId;
  operation?: string;
  target?: string;
  inferred?: ProfileOperationData;
}

function profileOperationRows(input: ProfileOperationOptions) {
  const { document, editing, target, inferred } = input;
  const operation = input.operation ?? (editing ? 'new-body' : 'automatic');
  const effective =
    operation === 'automatic' && inferred ? inferred.operation : operation;
  const choices = [
    ...(!editing ? [{ value: 'automatic', label: 'Auto' }] : []),
    { value: 'new-body', label: 'New body' },
    { value: 'add', label: 'Add' },
    { value: 'cut', label: 'Cut' }
  ];
  const earlier = listFeaturesInOrder(document);
  const position = editing
    ? earlier.findIndex((feature) => feature.featureId === editing)
    : earlier.length;
  const inputs = earlier.slice(0, Math.max(position, 0));
  const consumed = new Set(inputs.flatMap(featureConsumedBodyIds));
  const producers = new Set(inputs.map((feature) => feature.featureId));
  const bodies = document.bodyOrder.flatMap((bodyId) => {
    const body = findBodyNode(document, bodyId);
    return body?.bodyType === 'solid' &&
      producers.has(body.featureId) &&
      !consumed.has(bodyId) &&
      (editing || !document.derived.bodyRepresentations[bodyId]?.consumed)
      ? [{ value: bodyId, label: body.name }]
      : [];
  });
  const rows: InPlaceOption[] = [
    { id: 'profileOperation', label: 'Operation', value: operation, choices }
  ];
  if (operation === 'add' || operation === 'cut') {
    const hasTarget = bodies.some((body) => body.value === target);
    rows.push({
      id: 'profileTarget',
      label: 'Target',
      value: hasTarget ? target! : '',
      choices: hasTarget
        ? bodies
        : [{ value: '', label: 'Select a body' }, ...bodies]
    });
  }
  return {
    rows,
    label: choices.find((choice) => choice.value === effective)?.label,
    target:
      target ||
      inferred?.targetBodyId ||
      (bodies.length === 1 ? bodies[0]?.value : undefined)
  };
}

export interface InPlaceCommandBarProps {
  title: string;
  /** The command's own name, where `title` names the feature it edits. */
  operation?: string;
  /** The effective operation shown on the shared Options disclosure. */
  operationLabel?: string;
  /** The solid profile tools share the operation disclosure and override controls. */
  profileOperation?: ProfileOperationOptions;
  /**
   * The tool's icon, which leads the compact sheet's tray row (U12 slice 4)
   * where the title is not drawn.
   */
  icon?: ReactNode;
  hint: string;
  /** What the preview is missing on screen only, under Technical details. */
  previewDetail?: string | null;
  /** False until every required slot is filled and the preview is valid. */
  canFinish: boolean;
  /**
   * Every required slot is filled and the preview of what Done would make is
   * still being checked: Enter now is held until it is, not dropped.
   */
  previewPending?: boolean;
  /**
   * Nothing but Cancel takes input (a Done being validated): what the bar
   * shows must stay what is being committed.
   */
  locked?: boolean;
  /** Shown instead of the hint while a refusal stands, in the warning tone. */
  refusal?: string | null;
  /**
   * Each value's refused entry and why, for the field it was typed in: the
   * bar's {@link refusal} may be another value's, or a warning over them.
   */
  entryRefusals?: readonly EntryRefusal[];
  /**
   * The running command and its picks: a field's note about a refused entry
   * goes once either is another ({@link noteTarget}).
   */
  sessionId?: number | null;
  slots?: Pick<InPlaceSlots, 'faces' | 'edges' | 'bodies'>;
  /**
   * The kernel's typed record of {@link refusal}, when it has one: the
   * sentence is chosen by its category, code and cause before its prose.
   */
  refusalClassification?: RefusalClassification | null;
  /**
   * The input whose change the kernel refused ("Draft angle"), named ahead
   * of the refusal so it says what to change, not only that it failed.
   */
  refusalInput?: string | null;
  /**
   * What the preview kept on the stage under {@link refusal} shows
   * (`shownSizeLabel`), when one is kept.
   */
  refusalShows?: string | null;
  /**
   * M11: the pick the refusal is about ("Back block", a body a Mirror of
   * several could not mirror), named ahead of the refusal, and what to do
   * about it, said after it.
   */
  refusalPick?: { name: string; advice: string } | null;
  /**
   * How each size a refusal quotes is shown: the document, which writes it
   * in its display unit, or a bare unit name after it (`RefusalSizeUnit`).
   */
  unitLabel?: RefusalSizeUnit | null;
  /**
   * The feature whose `Feature "<name>": ` lead the refusal opens with,
   * when the rebuild attributed it. Units go into the sizes only once the
   * lead is removed as this name: a name can hold `": ` and read like the
   * refusal itself.
   */
  refusalFeatureName?: string | null;
  /**
   * A refusal that names a size that builds ("radius 6.25 builds here")
   * offers it as one press: "Use 6.25 mm".
   */
  onTrySize?(dimension: SmallerSize['dimension'], size: number): void;
  /**
   * A note about what is on screen rather than about the request (a
   * section view hiding part of the edit), read on its own row under the
   * bar's controls. It stands beside a refusal: a refused value keeps its
   * last preview drawn.
   */
  notice?: ReactNode;
  /** Guidance and a secondary action for an accepted preview. */
  recovery?: {
    hint: ReactNode;
    label: string;
    onActivate(): void;
  };
  /**
   * Rarely used choices (a hole's style, a draft's pull direction), behind
   * a disclosure: each a short row of mutually exclusive buttons.
   */
  options?: readonly InPlaceOption[];
  onOption?(optionId: string, value: string): void;
  /** Opens exact numeric entry on the current draft before committing. */
  onPreciseValues?(): void;
  /** A command with one editable measurement can name it on the button. */
  preciseValue?: { id: string; label: string; text: string };
  /** Exact entry returns focus here. A held Enter must not also apply it. */
  ignoreRepeatedEnter?: boolean;
  /**
   * One-off actions beside the choices (a fillet's Select all edges, a
   * chamfer's Swap the two faces), under the same disclosure.
   */
  actions?: readonly { id: string; label: string }[];
  onAction?(actionId: string): void;
  /** The pick's other tools, which leave this command for theirs with it. */
  switches?: readonly {
    id: string;
    label: string;
    /** Why it cannot take the pick now; the button is greyed and says so. */
    disabledReason?: string | undefined;
  }[];
  onSwitch?(id: string): void;
  /**
   * The picks a command holds, by name, in pick order (a fillet's edges),
   * each with a remove button, as the card's list had them. The list keeps
   * `minimum` picks: their buttons are off.
   */
  picks?: {
    label: string;
    minimum: number;
    items: readonly { id: string; name: string; owner?: string }[];
  } | null;
  onRemovePick?(id: string): void;
  booleanOperands?: {
    bodies: readonly BodyPick[];
    name(id: BodyPick['bodyId']): string | undefined;
    remove(body: BodyPick): void;
    /** Puts the first Tool in the Base's place, and the Base in its. */
    swap?(): void;
    /**
     * M11: whether the viewport labels each operand Base or Tool, and the
     * switch that hides or shows those labels for this command.
     */
    labels?: { shown: boolean; onToggle(): void };
  };
  /** Exact numbers behind the same disclosure, each opening the keypad. */
  values?: readonly InPlaceOptionValue[];
  /** A value's button was pressed, at this client point (for the keypad). */
  onValue?(valueId: string, at: { x: number; y: number }): void;
  /**
   * Values are typed in place rather than on the keypad: the field's text
   * (a number or an expression) is offered here, and false refuses it.
   */
  onValueCommit?(valueId: string, text: string): boolean;
  /**
   * A refused entry given up: its field is back to the value held (Escape,
   * leaving the field, or that value entered again).
   */
  onValueRestore?(valueId: string): void;
  /** A value scrubbed on its label, before the release commits it. */
  onValuePreview?(valueId: string, value: number): void;
  /**
   * The parameters a typed value reads: a refused entry names what does not
   * evaluate, and offers to define a name no parameter has yet.
   */
  scope?: Record<string, number>;
  /**
   * How the rows are ordered and grouped (a gear's tooth form folded
   * away); without it the options come first, then the values.
   */
  sections?: readonly InPlacePanelSectionView[];
  /** What the choices come to, read-only over the rows. */
  summary?: string | null;
  /**
   * A command's own standing panel over the bar (Bend's table), set aside
   * while Options are open over the same place.
   */
  aside?: ReactNode;
  onDone(): void;
  onCancel(): void;
}

/** Seconds a preview builds before the state pill starts counting them. */
const PREVIEW_ELAPSED_AFTER_S = 2;

/**
 * What a field's entry still being typed became when Done applied it:
 * nothing to apply, applied (the request changed), or refused.
 */
type EntryFlush = 'none' | 'applied' | 'refused';

/**
 * What the line leaves out, one press away beside it: a refusal's Why?,
 * asked for in one word wherever it is said (EditRefusal, the keypad), or
 * the note on a preview that built. Why? opens the explanation in plain
 * words, whole where the line is cut short; the kernel's own text under it is
 * named as what it is. Escape closes it before it cancels the command.
 */
function BarDetails({
  explanation,
  technical,
  name
}: {
  /** The refusal in plain words, or null for a preview's note. */
  explanation: string | null;
  technical: string;
  /** Shared with the bar's Options: one of the two is open at a time. */
  name: string | undefined;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useOptionsEscape(ref, open);
  return (
    <details
      ref={ref}
      name={name}
      className="in-place-command-options"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{explanation === null ? 'Details' : 'Why?'}</summary>
      <div className="in-place-command-options-panel oz-popover in-place-command-why">
        {explanation === null ? (
          <p>{technical}</p>
        ) : (
          <>
            <p>{explanation}</p>
            <p>The model is unchanged.</p>
            <div className="in-place-command-technical">
              <span>Technical details</span>
              <p>{technical}</p>
            </div>
          </>
        )}
      </div>
    </details>
  );
}

/** The fields' entries in progress, which Done applies before finishing. */
type PendingEntries = Set<() => EntryFlush>;

export function InPlaceCommandBar({
  title,
  operation,
  operationLabel: providedOperationLabel,
  profileOperation,
  icon = null,
  hint,
  previewDetail = null,
  canFinish,
  previewPending = false,
  locked = false,
  refusal = null,
  entryRefusals = NO_ENTRY_REFUSALS,
  sessionId,
  slots,
  refusalClassification = null,
  refusalInput = null,
  refusalShows = null,
  refusalPick = null,
  unitLabel = null,
  refusalFeatureName = null,
  onTrySize,
  notice = null,
  recovery,
  options = [],
  onOption,
  onPreciseValues,
  preciseValue,
  ignoreRepeatedEnter = false,
  actions = [],
  onAction,
  switches = [],
  onSwitch,
  picks: listedPicks = null,
  onRemovePick,
  booleanOperands,
  values = [],
  onValue,
  onValueCommit,
  onValueRestore,
  onValuePreview,
  scope = EMPTY_SCOPE,
  sections,
  summary = null,
  aside = null,
  onDone,
  onCancel
}: InPlaceCommandBarProps) {
  const picks: InPlaceCommandBarProps['picks'] = booleanOperands
    ? {
        label: 'Boolean operands',
        minimum: 0,
        items: booleanOperands.bodies.map((body, index) => ({
          id: body.bodyId,
          name: `${booleanOperandRole(index)} · ${booleanOperands.name(body.bodyId) ?? 'Body'}`
        }))
      }
    : listedPicks;
  const commandRef = useRef<HTMLDivElement>(null);
  const recoveryEnterHeld = useRef(false);
  const restoreRecoveryFocus = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (button.ownerDocument.activeElement === button) {
          commandRef.current?.focus({ preventScroll: true });
        }
      };
    },
    []
  );
  const pendingEntries = useRef<PendingEntries>(new Set()).current;
  /**
   * The Done press under way found an entry it could not apply: that press
   * finishes nothing, even once leaving the field gives the entry up and
   * Done is enabled again with the value held before it.
   */
  const refusedPress = useRef(false);
  useLayoutEffect(() => {
    const command = commandRef.current;
    if (!command) return;
    command.focus({ preventScroll: true });
    return () => {
      if (command.contains(document.activeElement))
        command
          .closest('.viewer-area')
          ?.querySelector<HTMLElement>('.viewer-shell')
          ?.focus({ preventScroll: true });
    };
  }, [title]);
  // Enter pressed while the preview of the last value typed is still being
  // checked: Done waits for it rather than dropping the key. "100 Tab 60 Tab
  // 6 Enter" then Enter again lost the second Enter, and only one pressed
  // seconds later applied.
  const [queued, setQueued] = useState(false);
  const shownRecovery =
    canFinish && !previewPending && !locked && !queued && !refusal
      ? recovery
      : undefined;
  useEffect(() => {
    if (!queued) return;
    if (canFinish && !locked) {
      setQueued(false);
      onDone();
    } else if (refusal || !previewPending) {
      // Refused, or no longer waiting on a preview (a pick was taken
      // back): the Enter goes, rather than finishing something later.
      setQueued(false);
    }
  }, [queued, canFinish, previewPending, locked, refusal, onDone]);
  // A preview still being built says how long it has taken: a large
  // pattern's took over a minute behind a still "Preview", which read as
  // nothing happening at all.
  const building = previewPending && !refusal && !locked;
  const [buildingFor, setBuildingFor] = useState(0);
  useEffect(() => {
    setBuildingFor(0);
    if (!building) return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setBuildingFor(Math.floor((Date.now() - started) / 1000)),
      1000
    );
    return () => window.clearInterval(timer);
  }, [building]);
  const refusalSummary = refusal
    ? modelingRefusalSummary(refusal, operation ?? title)
    : null;
  // The rebuild's warning arrives as written: an adapter sentence, or the
  // kernel's own words ("Remus draft refused: … corner 139 …"). Only a plain
  // sentence leads; the kernel's words move behind Technical details
  // (QA 2026-11-14 finding #18).
  const lead = refusal
    ? withoutFeatureLead(
        refusal.replace(/^-?(?:\d+\.?\d*|\.\d+);\s*/, ''),
        refusalFeatureName
      )
    : null;
  const plain = lead
    ? plainRefusal(lead.text, refusalClassification ?? undefined)
    : null;
  // Units only into the adapter's own words: a lead not removed as the
  // attributed name may have left a name that reads like the refusal.
  const sentence =
    refusalSummary ??
    (plain
      ? unitLabel && lead?.adapterText
        ? blendSizesWithUnit(plain.message, unitLabel)
        : plain.message
      : null);
  // Named after translation: a kernel sentence is rewritten whole, which
  // would drop a prefix written ahead of it.
  const named = refusalInput ?? refusalPick?.name ?? null;
  const shown = sentence
    ? [named ? `${named}: ${sentence}` : sentence, refusalPick?.advice]
        .filter(Boolean)
        .join(' ')
    : sentence;
  const technical = refusal
    ? refusalSummary || plain?.detail
      ? refusal
      : null
    : previewDetail;
  const smaller = refusal && onTrySize ? smallerSizeIn(refusal) : null;
  // In the compact sheet the bar is its tray (U12 slice 4): one pinned row
  // of the tool's icon, its step, Options, Cancel and Done; the rest lies
  // in one column under it.
  const tray = useCompactCommandTray();
  // The tray is the touch frame's (U12): its sentences are read, and its
  // refusals shown, to a finger, which taps ("Tap the edges to fillet"). So
  // are the regular bar's on a tablet with no mouse. Hints are written for a
  // mouse ("click the value to type") and reworded here.
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  const pointerWords = (text: string) =>
    tray || touchOnly ? tapWording(text) : text;
  const keypadSlot = useCompactKeypadSlot();
  const optionsRef = useRef<HTMLDetailsElement>(null);
  const optionsId = useId();
  // Options and Why? open into the same space over the bar, so opening one
  // closes the other. In the tray each has its own place in the sheet.
  const foldName = useId();
  const barFold = tray ? undefined : foldName;
  const [optionsOpen, setOptionsOpen] = useState(false);
  useOptionsEscape(optionsRef, optionsOpen);
  // A refusal needs the room to be read: it raises the sheet from peek.
  useEffect(() => {
    if (tray && refusal) raiseCompactSheet(commandRef.current, 'half');
  }, [tray, refusal]);
  // Gone, it lets a lowering it held up go ahead (the sheet decides). A
  // refusal withdrawn while a newer value is checked has not gone: the
  // check may refuse again (the re-check: the sheet dropped to the row and
  // rose again for the next refusal, then stayed up once one built).
  const refusalHeld = useRef(Boolean(refusal));
  useEffect(() => {
    if (refusal) {
      refusalHeld.current = true;
      return;
    }
    if (previewPending || !refusalHeld.current) return;
    refusalHeld.current = false;
    if (tray) lowerCompactSheet(commandRef.current, 'settled');
  }, [tray, refusal, previewPending]);

  const hintRef = useRef<HTMLSpanElement>(null);
  const hintId = useId();
  // A refusal wraps to three lines; one longer than that offers the rest
  // rather than leaving its recovery to a tooltip (F014).
  const [clamped, setClamped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    setExpanded(false);
    const element = hintRef.current;
    if (!element || !shown) {
      setClamped(false);
      return;
    }
    const measure = () =>
      setClamped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [shown]);

  const profileDocument = profileOperation?.document;
  const profileEdit = profileOperation?.editing;
  const selectedOperation = profileOperation?.operation;
  const selectedTarget = profileOperation?.target;
  const inferredOperation = profileOperation?.inferred;
  const profileOptions = useMemo(
    () =>
      profileDocument
        ? profileOperationRows({
            document: profileDocument,
            editing: profileEdit,
            operation: selectedOperation,
            target: selectedTarget,
            inferred: inferredOperation
          })
        : null,
    [
      profileDocument,
      profileEdit,
      selectedOperation,
      selectedTarget,
      inferredOperation
    ]
  );
  const operationLabel = profileOptions?.label ?? providedOperationLabel;
  const optionsName = operationLabel
    ? `${title} options, ${operationLabel}`
    : `${title} options`;
  const hasOptions =
    profileOptions !== null ||
    options.length > 0 ||
    values.length > 0 ||
    actions.length > 0 ||
    Boolean(picks);
  // The chip says the step; Options keeps the operation, so a hint led by
  // the operation is not said twice in the row.
  const step =
    trayState({
      locked,
      queued,
      refused: Boolean(refusal),
      building
    }) ?? trayStep(hint, hasOptions ? operationLabel : undefined);
  const cancelButton = (
    <button
      type="button"
      className="in-place-command-cancel"
      onClick={onCancel}
      aria-keyshortcuts="Escape"
    >
      <X size={tray ? 20 : 14} aria-hidden="true" />
      {tray ? <span className="visually-hidden">Cancel</span> : 'Cancel'}
      {tray ? null : <kbd aria-hidden="true">Esc</kbd>}
    </button>
  );
  const doneButton = (
    <button
      type="button"
      className="in-place-command-done"
      onPointerDown={(event) => {
        if (locked || event.button !== 0) return;
        // A number still being typed in Options is what Done is meant to
        // finish with. Leaving the field applied it only as the press
        // went on, which held Done for its new preview, so the click was
        // lost and the count typed seemed ignored. Applied here, Done
        // waits for that preview and then finishes, as a queued Enter does.
        let applied = false;
        let refused = false;
        for (const flush of pendingEntries) {
          const outcome = flush();
          if (outcome === 'applied') applied = true;
          else if (outcome === 'refused') refused = true;
        }
        refusedPress.current = refused;
        if (refused) return;
        if (applied) setQueued(true);
      }}
      // A press whose click never came (the button was disabled under
      // it) must not swallow a later keyboard Done.
      onPointerCancel={() => {
        refusedPress.current = false;
      }}
      onKeyDown={() => {
        refusedPress.current = false;
      }}
      onClick={() => {
        if (refusedPress.current) {
          refusedPress.current = false;
          return;
        }
        onDone();
      }}
      disabled={locked || !canFinish}
      aria-keyshortcuts="Enter"
    >
      <Check size={tray ? 20 : 14} aria-hidden="true" />
      Done
      {tray ? null : <kbd aria-hidden="true">Enter</kbd>}
    </button>
  );

  function handleRecoveryKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Enter') {
      recoveryEnterHeld.current = event.type === 'keydown';
      if (event.repeat) event.preventDefault();
    } else if (event.key !== ' ') {
      return;
    }
    // Leave the native click to the button and keep the keys from the workspace.
    event.stopPropagation();
  }

  const line = (
    <>
      <span className="in-place-command-title">{title}</span>
      <span className="in-place-command-state">
        {/* Empty, and unseen, until there is something to preview: the
            pill said "Preview" over a card with nothing picked yet. */}
        {locked || queued
          ? 'Applying…'
          : refusal
            ? 'Not built'
            : building
              ? buildingFor >= PREVIEW_ELAPSED_AFTER_S
                ? `Checking… ${buildingFor} s`
                : 'Checking…'
              : canFinish
                ? 'Preview'
                : ''}
      </span>
      <span
        ref={hintRef}
        id={hintId}
        className={`in-place-command-hint${expanded ? ' is-expanded' : ''}`}
        role="status"
        aria-live="polite"
        title={shown !== null ? pointerWords(shown) : undefined}
      >
        {shown !== null
          ? pointerWords(shown)
          : (shownRecovery?.hint ?? pointerWords(hint))}
      </span>
      {refusal && refusalShows ? (
        <span className="in-place-command-shows" aria-live="polite">
          {refusalShows}
        </span>
      ) : null}
    </>
  );
  // What the line can be answered with, beside it: the rest of a long
  // refusal, a size that builds, and why.
  const ways = (
    <>
      {shown && (clamped || expanded) ? (
        <button
          type="button"
          className="in-place-command-more"
          aria-expanded={expanded}
          aria-controls={hintId}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Less' : 'More'}
        </button>
      ) : null}
      {smaller && onTrySize ? (
        <button
          type="button"
          className="in-place-command-cancel in-place-command-try"
          disabled={locked}
          onClick={() => onTrySize(smaller.dimension, smaller.size)}
        >
          Use{' '}
          {unitLabel
            ? refusalSizeText(
                String(smaller.size),
                unitLabel,
                // Kept apart from the refused size, as the sentence is.
                lead ? quotedBlendSizes(lead.text) : []
              )
            : smaller.size}
        </button>
      ) : null}
      {technical && (
        <BarDetails
          explanation={refusal && shown !== null ? pointerWords(shown) : null}
          technical={technical}
          name={barFold}
        />
      )}
      {shownRecovery && (
        <button
          ref={restoreRecoveryFocus}
          type="button"
          className="in-place-command-cancel in-place-command-recovery"
          onPointerDown={(event) => {
            if (
              event.button === 0 &&
              event.currentTarget.ownerDocument.activeElement?.closest(
                '.numeric-keypad'
              )
            ) {
              event.preventDefault();
            }
          }}
          onKeyDown={handleRecoveryKey}
          onKeyUp={handleRecoveryKey}
          onClick={shownRecovery.onActivate}
        >
          {shownRecovery.label}
        </button>
      )}
    </>
  );
  const hasWays =
    Boolean(shown && (clamped || expanded)) ||
    Boolean(smaller && onTrySize) ||
    Boolean(technical) ||
    shownRecovery !== undefined;
  const tools = (
    <>
      {/* A measurement of the command's own (a sketch fillet's radius) is
          typed from the bar. The bare way into the keypad is the tray's:
          here Options, where a command has them, hold the same numbers. */}
      {onPreciseValues && (tray || preciseValue || !hasOptions) && (
        <button
          type="button"
          className="in-place-command-cancel in-place-command-precise"
          data-testid={
            preciseValue ? `command-handle-${preciseValue.id}` : undefined
          }
          aria-label={preciseValue?.label}
          onClick={onPreciseValues}
          disabled={locked}
        >
          {preciseValue?.text ?? 'Precise values…'}
        </button>
      )}
      {hasOptions ? (
        <details
          ref={optionsRef}
          id={optionsId}
          name={barFold}
          className="in-place-command-options in-place-command-parameters"
          {...{ [TRAY_OPTIONS_ATTRIBUTE]: '' }}
          onToggle={(event) => {
            const details = event.currentTarget;
            const open = details.open;
            const handoff = details.hasAttribute(KEYPAD_HANDOFF_ATTRIBUTE);
            details.removeAttribute(KEYPAD_HANDOFF_ATTRIBUTE);
            setOptionsOpen(open);
            if (!tray) return;
            // Options open in the sheet's flow, at half height at least;
            // closed, the sheet comes back down to the row rather than
            // standing over blank space (the iPhone review), or, closed for
            // the keypad, once that goes. A refusal still standing keeps
            // the room it is read in until it goes (the sheet waits).
            if (open) raiseCompactSheet(details, 'half');
            else lowerCompactSheet(details, handoff ? 'keypad' : 'options');
          }}
        >
          {/* In the tray the row's Options button opens these; the summary
              stays only as the disclosure's own part, out of reach. */}
          <summary
            {...(tray
              ? { 'aria-hidden': true, tabIndex: -1 }
              : { 'aria-label': optionsName, title: optionsName })}
          >
            {operationLabel || options.length > 0 || values.length > 0 ? (
              <SlidersHorizontal size={14} aria-hidden="true" />
            ) : (
              <MoreHorizontal size={14} aria-hidden="true" />
            )}
            {/* Always the same word: named for the operation chosen, the
                button read as three different ones. The line says which. */}
            <span>Options</span>
          </summary>
          <div className="in-place-command-options-panel oz-popover in-place-params">
            {profileOptions && (
              <PanelSection label={undefined} compact boxed collapsed={false}>
                {profileOptions.rows.map((option) => (
                  <OptionRow
                    key={option.id}
                    option={option}
                    locked={locked}
                    onOption={(id, value) => {
                      if (
                        id === 'profileOperation' &&
                        (value === 'add' || value === 'cut') &&
                        profileOptions.target
                      ) {
                        onOption?.('profileTarget', profileOptions.target);
                      }
                      onOption?.(id, value);
                    }}
                  />
                ))}
              </PanelSection>
            )}
            {picks && picks.items.length > 0 ? (
              <ol className="edge-pick-list" aria-label={picks.label}>
                {picks.items.map((item, index) => {
                  const fullName = item.owner
                    ? ownedTopologyName(item.owner, item.name)
                    : item.name;
                  return (
                    <li key={item.id} className="edge-pick-row">
                      <span className="pick-order mono">{index + 1}</span>
                      <span className="edge-pick-name" title={fullName}>
                        {item.owner ? (
                          <span className="edge-pick-owner">
                            {ownedTopologyName(item.owner, '')}
                          </span>
                        ) : null}
                        <span className="edge-pick-entity">{item.name}</span>
                      </span>
                      {index === 0 &&
                      booleanOperands?.swap &&
                      picks.items.length > 1 ? (
                        <button
                          type="button"
                          className="edge-pick-remove edge-pick-swap"
                          aria-label="Swap base and tool"
                          title="Swap base and tool"
                          disabled={locked}
                          onClick={booleanOperands.swap}
                        >
                          <ArrowUpDown size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="edge-pick-remove"
                        aria-label={`Remove ${index + 1} ${fullName}`}
                        title={
                          picks.items.length <= picks.minimum
                            ? `${title} needs at least ${picks.minimum}`
                            : 'Remove'
                        }
                        disabled={locked || picks.items.length <= picks.minimum}
                        onClick={() => {
                          const operand = booleanOperands?.bodies[index];
                          if (operand) booleanOperands?.remove(operand);
                          else onRemovePick?.(item.id);
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ol>
            ) : null}
            {booleanOperands?.labels && booleanOperands.bodies.length > 0 ? (
              <label className="boolean-operand-labels">
                <input
                  type="checkbox"
                  checked={booleanOperands.labels.shown}
                  onChange={booleanOperands.labels.onToggle}
                />
                Base and Tool labels on the model
              </label>
            ) : null}
            {summary ? (
              <p className="in-place-params-summary">{summary}</p>
            ) : null}
            {(
              sections ?? [
                {
                  boxed: true,
                  compact: true,
                  rows: [
                    ...options.map((option) => ({
                      kind: 'option' as const,
                      id: option.id
                    })),
                    ...values.map((value) => ({
                      kind: 'value' as const,
                      id: value.id
                    }))
                  ]
                }
              ]
            ).map((section, index) => (
              <PanelSection
                key={section.label ?? `section-${index}`}
                label={section.label}
                collapsed={section.collapsed ?? false}
                compact={section.compact ?? false}
                boxed={section.boxed ?? false}
              >
                {section.rows.map((row) => {
                  if (row.kind === 'option') {
                    const option = options.find(
                      (candidate) => candidate.id === row.id
                    );
                    return option ? (
                      <OptionRow
                        key={option.id}
                        option={option}
                        locked={locked}
                        onOption={onOption}
                      />
                    ) : null;
                  }
                  const ids = row.kind === 'vector' ? row.ids : [row.id];
                  const fields = ids
                    .map((id) => values.find((value) => value.id === id))
                    .filter(
                      (value): value is InPlaceOptionValue =>
                        value !== undefined
                    );
                  if (fields.length === 0) return null;
                  if (!onValueCommit) {
                    return fields.map((value) => (
                      <KeypadValueRow
                        key={value.id}
                        value={value}
                        locked={locked}
                        onValue={onValue}
                      />
                    ));
                  }
                  return (
                    <ValueRow
                      key={ids.join(':')}
                      label={
                        row.kind === 'vector' ? row.label : fields[0]!.label
                      }
                      axes={row.kind === 'vector' ? row.axes : null}
                      fields={fields}
                      locked={locked}
                      onCommit={onValueCommit}
                      onRestore={onValueRestore}
                      onPreview={onValuePreview}
                      scope={scope}
                      pendingEntries={pendingEntries}
                      entryRefusals={entryRefusals}
                      target={noteTarget(sessionId, slots)}
                    />
                  );
                })}
              </PanelSection>
            ))}
            {actions.length > 0 ? (
              <div className="in-place-option in-place-params-actions">
                {actions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className="secondary"
                    disabled={locked}
                    onClick={() => onAction?.(action.id)}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : null}
            {switches.length > 0 ? (
              <div
                className="in-place-option in-place-params-actions in-place-params-switch"
                role="group"
                aria-label="Switch to"
              >
                <span aria-hidden="true">Switch to</span>
                {switches.map((other) => (
                  <button
                    key={other.id}
                    type="button"
                    className="secondary"
                    aria-label={`Switch to ${other.label}`}
                    title={other.disabledReason}
                    // Open while Done's check runs, as Cancel is: leaving
                    // for another tool ends it.
                    disabled={other.disabledReason !== undefined}
                    onClick={() => onSwitch?.(other.id)}
                  >
                    {other.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </>
  );

  return (
    <div
      ref={commandRef}
      className={`in-place-command${refusal ? ' refused' : ''}${
        tray ? ' is-tray' : ''
      }`}
      role="group"
      tabIndex={-1}
      aria-label={`${title} command`}
      aria-describedby={hintId}
      aria-busy={locked || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.target !== event.currentTarget)
          return;
        event.preventDefault();
        event.stopPropagation();
        // An Enter that revealed the model can still be held after the
        // button disappears and focus returns here.
        if (event.repeat && (ignoreRepeatedEnter || recoveryEnterHeld.current))
          return;
        recoveryEnterHeld.current = false;
        if (canFinish && !locked) onDone();
        else if (previewPending && !locked && !refusal) setQueued(true);
      }}
      onKeyUp={(event) => {
        if (event.key !== 'Enter' || !recoveryEnterHeld.current) return;
        recoveryEnterHeld.current = false;
        event.stopPropagation();
      }}
    >
      {tray ? (
        <div className="compact-tray-row">
          {icon ? (
            <span className="compact-tray-tool" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <span className="oz-step-chip compact-step-chip" aria-hidden="true">
            {step}
          </span>
          {hasOptions ? (
            <button
              type="button"
              className="compact-tray-button compact-tray-options"
              aria-label={optionsName}
              aria-expanded={optionsOpen}
              aria-controls={optionsId}
              title={operationLabel ?? 'Options'}
              onClick={() => {
                const details = optionsRef.current;
                if (details) details.open = !details.open;
              }}
            >
              {/* One picture for Options in every command; what the
                  operation came to stands under it, where there is room. */}
              <SlidersHorizontal size={20} aria-hidden="true" />
              {operationLabel ? (
                <span className="compact-tray-options-word">
                  {operationLabel}
                </span>
              ) : null}
            </button>
          ) : null}
          {cancelButton}
          {doneButton}
        </div>
      ) : null}
      {tray ? (
        // The keypad, when a value's chip opens it: under the pinned row.
        <div
          ref={keypadSlot}
          className="compact-keypad-host"
          {...{ [SHEET_OVERLAY_ATTRIBUTE]: '' }}
        />
      ) : null}
      {tray ? (
        <>
          {line}
          {ways}
          {tools}
        </>
      ) : (
        <>
          <div className="in-place-command-line">
            {line}
            {hasWays ? (
              <span className="in-place-command-ways">{ways}</span>
            ) : null}
          </div>
          <div className="in-place-command-actions">
            {tools}
            <span className="in-place-command-finish">
              {cancelButton}
              {doneButton}
            </span>
          </div>
        </>
      )}
      {notice ? <div className="in-place-command-notice">{notice}</div> : null}
      {aside}
    </div>
  );
}

/** A titled group of rows; a collapsed one folds shut behind its title. */
function PanelSection({
  label,
  collapsed,
  compact,
  boxed,
  children
}: {
  label: string | undefined;
  collapsed: boolean;
  compact: boolean;
  boxed: boolean;
  children: ReactNode;
}) {
  const boxClass = boxed ? ' is-boxed' : '';
  const gridClass = `in-place-params-grid${compact ? ' is-compact' : ''}`;
  // A button, not a nested <details>: the bar's own Options summary stays
  // the only summary under it.
  const [open, setOpen] = useState(!collapsed);
  const gridId = useId();
  if (collapsed && label) {
    return (
      <section
        className={`in-place-params-section is-foldable${open ? ' is-open' : ''}${boxClass}`}
        aria-label={label}
      >
        <button
          type="button"
          className="in-place-params-heading"
          aria-expanded={open}
          aria-controls={gridId}
          onClick={() => setOpen((shown) => !shown)}
        >
          {label}
        </button>
        <div className={gridClass} id={gridId} hidden={!open}>
          {children}
        </div>
      </section>
    );
  }
  return (
    <section
      className={`in-place-params-section${boxClass}`}
      aria-label={label ?? undefined}
    >
      {label ? <h3 className="in-place-params-heading">{label}</h3> : null}
      <div className={gridClass}>{children}</div>
    </section>
  );
}

/**
 * Mutually exclusive choices: a segmented row of buttons, or a menu once
 * there are too many to sit side by side (a gear's six types).
 */
function OptionRow({
  option,
  locked,
  onOption
}: {
  option: InPlaceOption;
  locked: boolean;
  onOption: ((optionId: string, value: string) => void) | undefined;
}) {
  const labelId = useId();
  const note = option.choices.find(
    (choice) => choice.value === option.value
  )?.note;
  // Buttons that would wrap onto a second line read as two rows of
  // choices: measured once laid out (the panel opens closed), the row turns
  // into a menu and stays one.
  const segments = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = segments.current;
    if (!element || overflows) return;
    // A closed Options panel is still laid out by Chrome, narrower than it
    // opens: only the open panel's width counts.
    const details = element.closest('details');
    const measure = () => {
      if (details && !details.open) return;
      if (
        element.clientWidth > 0 &&
        element.scrollWidth > element.clientWidth + 1
      ) {
        setOverflows(true);
      }
    };
    measure();
    details?.addEventListener('toggle', measure);
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      details?.removeEventListener('toggle', measure);
      observer?.disconnect();
    };
  }, [overflows]);
  const menu = overflows || option.choices.length >= MENU_CHOICES;
  return (
    <div className="in-place-option in-place-param-row">
      <span className="in-place-option-label" id={labelId}>
        {option.label}
      </span>
      {option.choices.length === 0 ? (
        // A row with nothing in it drew an empty track: say why it is empty.
        <span className="in-place-option-empty" role="note">
          {option.empty ?? 'Nothing to choose'}
        </span>
      ) : menu ? (
        <select
          className="in-place-param-select"
          aria-labelledby={labelId}
          value={option.value}
          disabled={locked}
          onChange={(event) => onOption?.(option.id, event.target.value)}
        >
          {/* Nothing chosen yet: a menu on its first entry would say it was,
              and choosing that entry would change nothing. */}
          {!option.choices.some((choice) => choice.value === option.value) && (
            <option value={option.value} disabled hidden>
              Choose…
            </option>
          )}
          {option.choices.map((choice) => (
            <option key={choice.value} value={choice.value} title={choice.tip}>
              {choice.label}
            </option>
          ))}
        </select>
      ) : (
        <div
          ref={segments}
          className="in-place-param-segments"
          role="radiogroup"
          aria-label={option.label}
        >
          {option.choices.map((choice) => (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={choice.value === option.value}
              className="in-place-option-choice"
              title={choice.tip}
              disabled={locked}
              onClick={() => onOption?.(option.id, choice.value)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
      {note ? <p className="in-place-option-note">{note}</p> : null}
    </div>
  );
}

/** A value that opens the keypad (a command that types nothing in place). */
function KeypadValueRow({
  value,
  locked,
  onValue
}: {
  value: InPlaceOptionValue;
  locked: boolean;
  onValue:
    ((valueId: string, at: { x: number; y: number }) => void) | undefined;
}) {
  return (
    <div className="in-place-option in-place-param-row is-keypad">
      <span className="in-place-option-label" aria-hidden="true">
        {value.label}
      </span>
      <button
        type="button"
        className="in-place-option-choice in-place-option-value"
        disabled={locked}
        // The visible label may be a glyph ("⌀", "R"); the name is in words.
        aria-label={spokenValueName(value.label)}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          // Exact entry takes over from Options. Leaving its flyout
          // open covers the keypad in the command lane's context.
          const details = event.currentTarget.closest('details');
          if (details?.open) {
            // In the compact tray the keypad takes the room they had.
            details.setAttribute(KEYPAD_HANDOFF_ATTRIBUTE, '');
            details.removeAttribute('open');
          }
          onValue?.(value.id, { x: box.left, y: box.bottom });
        }}
      >
        {value.text}
      </button>
    </div>
  );
}

/**
 * The command and the face or body it is on, as the user knows them. A face
 * is told by its lineage where it has one: a rebuild gives the same face
 * another hash.
 */
function noteTarget(
  sessionId: number | null | undefined,
  slots: InPlaceCommandBarProps['slots']
): string {
  const face = slots?.faces[0];
  const lineage = face?.reference ?? face?.savedReference?.reference;
  return JSON.stringify([
    sessionId,
    (face ?? slots?.edges[0] ?? slots?.bodies[0])?.bodyId,
    lineage ? [lineage.producingFeatureId, lineage.lineageName] : face?.hash
  ]);
}

/** A value within its limits, whole where it must be. */
function bounded(field: InPlaceOptionValue, value: number): number {
  let next = field.integer ? Math.round(value) : value;
  if (field.min !== undefined) next = Math.max(field.min, next);
  if (field.max !== undefined) next = Math.min(field.max, next);
  // Steps of 0.1 drift (0.30000000000000004): six places is plenty.
  return Math.round(next * 1e6) / 1e6;
}

/** A reason under the last field of a scrolled sheet starts off screen. */
function bringIntoView(node: HTMLElement | null) {
  node?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * One named number, or a point's coordinates side by side, typed in place.
 * Its name scrubs: dragged sideways it steps the value (Shift ten at a
 * time), previewing as it goes and committing on release.
 */
function ValueRow({
  label,
  axes,
  fields,
  locked,
  onCommit,
  onRestore,
  onPreview,
  scope,
  pendingEntries,
  entryRefusals,
  target
}: {
  label: string;
  axes: readonly string[] | null;
  fields: readonly InPlaceOptionValue[];
  locked: boolean;
  onCommit(valueId: string, text: string): boolean;
  onRestore: ((valueId: string) => void) | undefined;
  onPreview: ((valueId: string, value: number) => void) | undefined;
  scope: Record<string, number>;
  pendingEntries?: PendingEntries;
  entryRefusals: readonly EntryRefusal[];
  target: string;
}) {
  const firstId = useId();
  const invalidId = useId();
  // #2393: values that together make nothing say why once, under the row.
  const invalid = fields.find((field) => field.invalid)?.invalid;
  const scrub = useRef<{
    pointer: number;
    x: number;
    from: number;
    last: number;
    moved: boolean;
  } | null>(null);
  const scrubbedLast = useRef(false);
  // A coordinate is a third of the row: why it is refused goes under all
  // three, where it takes a line or two rather than a column of nine.
  const [noteHost, setNoteHost] = useState<HTMLElement | null>(null);
  // A point's row scrubs nothing: its name is not one value's.
  const scrubbed = axes ? null : fields[0]!;
  const note = fields.length === 1 ? fields[0]!.note : undefined;
  return (
    <div
      className={`in-place-param-row in-place-param-value${axes ? ' is-vector' : ''}`}
    >
      <label
        className={`in-place-option-label${scrubbed && !locked ? ' is-scrubbable' : ''}`}
        htmlFor={firstId}
        title={
          note ?? (scrubbed && !locked ? 'Drag sideways to change' : undefined)
        }
        onPointerDown={(event: PointerEvent<HTMLLabelElement>) => {
          if (!scrubbed || locked || event.button !== 0) return;
          scrub.current = {
            pointer: event.pointerId,
            x: event.clientX,
            from: scrubbed.value ?? 0,
            last: scrubbed.value ?? 0,
            moved: false
          };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerMove={(event) => {
          const state = scrub.current;
          if (!state || !scrubbed || event.pointerId !== state.pointer) return;
          const steps = Math.trunc((event.clientX - state.x) / SCRUB_PX);
          if (steps === 0 && !state.moved) return;
          state.moved = true;
          const step = (scrubbed.step ?? 1) * (event.shiftKey ? 10 : 1);
          const next = bounded(scrubbed, state.from + steps * step);
          if (next !== state.last) {
            state.last = next;
            onPreview?.(scrubbed.id, next);
          }
        }}
        onPointerUp={(event) => {
          const state = scrub.current;
          scrub.current = null;
          if (!state || !scrubbed || event.pointerId !== state.pointer) return;
          if (state.moved) {
            scrubbedLast.current = true;
            onCommit(scrubbed.id, String(state.last));
          }
        }}
        onPointerCancel={() => {
          const state = scrub.current;
          scrub.current = null;
          if (state?.moved && scrubbed) {
            onCommit(scrubbed.id, String(state.from));
          }
        }}
        onClick={(event) => {
          // A scrub's release is not a click into the field.
          if (scrubbedLast.current) {
            scrubbedLast.current = false;
            event.preventDefault();
          }
        }}
      >
        {label}
      </label>
      <div className="in-place-param-fields">
        {fields.map((field, index) => (
          <ValueField
            key={field.id}
            id={index === 0 ? firstId : undefined}
            field={field}
            axis={axes?.[index] ?? null}
            label={axes ? `${label} ${axes[index]}` : label}
            locked={locked}
            onCommit={onCommit}
            onRestore={onRestore}
            scope={scope}
            pendingEntries={pendingEntries}
            invalidId={invalidId}
            noteHost={axes ? noteHost : null}
            refusal={
              entryRefusals.find((entry) => entry.valueId === field.id)
                ?.message ?? null
            }
            target={target}
          />
        ))}
      </div>
      {axes ? <div ref={setNoteHost} className="in-place-param-notes" /> : null}
      {invalid ? (
        <span id={invalidId} className="in-place-param-error">
          {invalid}
        </span>
      ) : null}
    </div>
  );
}

function ValueField({
  id,
  field,
  axis,
  label,
  locked,
  onCommit,
  onRestore,
  scope,
  pendingEntries,
  invalidId,
  noteHost,
  refusal,
  target
}: {
  id: string | undefined;
  field: InPlaceOptionValue;
  axis: string | null;
  label: string;
  locked: boolean;
  onCommit(valueId: string, text: string): boolean;
  onRestore: ((valueId: string) => void) | undefined;
  scope: Record<string, number>;
  pendingEntries?: PendingEntries;
  /** The row's line saying why {@link InPlaceOptionValue.invalid}. */
  invalidId?: string;
  /** Where its refusal is drawn, when not inside the field. */
  noteHost: HTMLElement | null;
  /**
   * Why this field's entry was refused, while it stands. The field's own
   * range does not know every limit (a thread's length, at most what its
   * face leaves past the offset).
   */
  refusal: string | null;
  /** What the command is on ({@link noteTarget}). */
  target: string;
}) {
  // The text being typed, while the field has focus; else what is held.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  const errorId = useId();
  const noteId = useId();
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Whether focus is in the field or in the note it draws elsewhere. */
  const holds = (node: Element | null) =>
    node !== null &&
    (wrapperRef.current?.contains(node) === true ||
      (refused && noteHost?.contains(node) === true));
  // Escape's blur drops the draft rather than committing it.
  const dropOnBlur = useRef(false);
  // Focus coming back from the define offer: the entry is as it stands.
  const returning = useRef(false);
  // Whether the entry was typed since the field took focus. A field that
  // shows its value rounded reads the same before and after "1" is typed
  // over a held 1.001, so only this tells the entry from the display (#2190).
  const typed = useRef(false);
  // The same, drawn: a rounded value typed over is an entry in progress
  // though the text is unchanged (#2472).
  const [typedShown, setTypedShown] = useState(false);
  const markTyped = (value: boolean) => {
    typed.current = value;
    setTypedShown(value);
  };
  /** The text says nothing new: what is held, shown and left as it was. */
  const holdsAlready = (text: string) =>
    text.trim() === field.text.trim() && !(field.rounded && typed.current);
  const shown = draft ?? field.text;
  const suffix = field.suffix ? ` ${field.suffix}` : '';
  /** The field's own limit `typed` breaks, said; else null. */
  const limitRule = (typed: number): string | null => {
    const { min, max } = field;
    const below = min !== undefined && typed < min;
    const above = max !== undefined && typed > max;
    // #2211: a count says it takes whole numbers, and from what to what.
    if (field.integer && (below || above || !Number.isInteger(typed))) {
      const range =
        min !== undefined && max !== undefined
          ? ` from ${min} to ${max}`
          : min !== undefined
            ? ` of at least ${min}`
            : max !== undefined
              ? ` of at most ${max}`
              : '';
      return `${label} must be a whole number${range}.`;
    }
    if (below) return `${label} must be at least ${min}${suffix}.`;
    if (above) return `${label} must be at most ${max}${suffix}.`;
    return null;
  };
  /** A typed number, a decimal comma read as one, against those limits. */
  const rangeRule = (text: string): string | null => {
    const typed = Number(typedExpressionText(text));
    return Number.isFinite(typed) ? limitRule(typed) : null;
  };
  /** Why any other entry is refused: a sum's value, or what does not read. */
  const unreadRule = (text: string): string => {
    const read = typedExpressionText(text);
    if (Number.isFinite(Number(read))) return `${label} was not applied.`;
    const unread = previewExpression(read, scope);
    if (!unread.ok)
      return `${label} was not applied: ${unread.text.replace(/\.$/, '')}.`;
    return (
      (unread.value === undefined ? null : limitRule(unread.value)) ??
      `${label} was not applied.`
    );
  };
  // #2211: a refused entry given up on leaving the field (Tab, a click
  // elsewhere) is said, with why and what the field holds again; it was
  // put back without a word. Leaving refuses it once more, so its reason is
  // read a layout pass later, from the refusal that gave this field.
  const [leftRefused, setLeftRefused] = useState<string | null>(null);
  // The note stands while what it speaks of does: the value held, its unit
  // and the command's target. Once any is another it is dropped, not
  // hidden, so an undo back to them does not announce it again.
  const about = `${field.text}${suffix} ${target}`;
  const [restored, setRestored] = useState<{
    message: string;
    about: string;
  } | null>(null);
  if (restored !== null && restored.about !== about) setRestored(null);
  useLayoutEffect(() => {
    if (leftRefused === null) return;
    const left = leftRefused;
    const reason =
      rangeRule(left) ?? refusal?.replace(ENTRY_LEAD, '') ?? unreadRule(left);
    const entry = Number.isFinite(Number(typedExpressionText(left)))
      ? `${left.trim()}${suffix}`
      : left.trim();
    restoreLeft.current = null;
    setLeftRefused(null);
    setRestored({
      message: `${reason} ${entry} was not applied; ${label} is ${field.text}${suffix} again.`,
      about
    });
    onRestore?.(field.id);
    // Only on an entry left refused; the field and reason as they stand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftRefused]);
  // Gone before the note could be read, the entry is still given up: its
  // refusal must not hold Done for a field no longer there.
  const restoreLeft = useRef<(() => void) | null>(null);
  useEffect(() => () => restoreLeft.current?.(), []);
  const restoredNote = restored?.message;
  // A refused name no parameter defines yet is offered for definition in
  // place, as an expression field offers it; anything else that does not
  // evaluate says why, rather than only that it was not applied.
  const definition = useParameterDefinition();
  const undefinedName = refused
    ? undefinedParameterName(typedExpressionText(shown), scope, definition)
    : null;
  const DefinePrompt = useDefineParameterPrompt(
    definition !== null,
    undefinedName !== null
  );
  const commit = (text: string): boolean => {
    if (holdsAlready(text)) {
      // The held value entered again stands: a refusal left by an entry
      // given up goes with it, though there is nothing to set.
      setRefused(false);
      onRestore?.(field.id);
      return true;
    }
    const accepted = onCommit(field.id, text);
    setRefused(!accepted);
    if (accepted) markTyped(false);
    return accepted;
  };
  // The missing name defined (here or in Parameters), the entry is offered
  // again against the new scope: it was only waiting for that name.
  const missingName = useRef<string | null>(null);
  useEffect(() => {
    if (missingName.current === null || draft === null) return;
    if (!previewExpression(typedExpressionText(draft), scope).ok) return;
    if (commit(draft) && inputRef.current !== document.activeElement) {
      setDraft(null);
    }
    // Only on a new scope; the draft and commit as they stand then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useEffect(() => {
    missingName.current = undefinedName;
  }, [undefinedName]);
  // Done applies the entry in progress before it finishes (see the bar).
  const flushEntry = useRef<() => EntryFlush>(() => 'none');
  flushEntry.current = () => {
    if (draft === null || holdsAlready(draft)) return 'none';
    if (!commit(draft)) return 'refused';
    setDraft(null);
    return 'applied';
  };
  useEffect(() => {
    if (!pendingEntries) return;
    const flush = () => flushEntry.current();
    pendingEntries.add(flush);
    return () => {
      pendingEntries.delete(flush);
    };
  }, [pendingEntries]);
  /** The entry given up: the field holds its value again, refusal gone. */
  const giveUp = () => {
    markTyped(false);
    setDraft(null);
    setRefused(false);
    onRestore?.(field.id);
  };
  const step = (by: number) => {
    const next = bounded(field, (field.value ?? 0) + by);
    if (onCommit(field.id, String(next))) {
      setDraft(null);
      setRefused(false);
    }
  };
  const note =
    refused && undefinedName && definition && DefinePrompt ? (
      <span
        className="in-place-param-error in-place-param-define"
        onKeyDown={(event) => {
          // Escape in the offer gives the entry up, as in the field; the
          // next one cancels the command.
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          giveUp();
          inputRef.current?.focus();
        }}
      >
        <DefinePrompt
          key={undefinedName}
          name={undefinedName}
          initialValue={field.value === undefined ? '' : String(field.value)}
          noteId={noteId}
          definition={definition}
          onDefined={() => {
            const input = inputRef.current;
            if (!input) return;
            returning.current = true;
            input.focus();
            returning.current = false;
            const end = input.value.length;
            input.setSelectionRange(end, end);
          }}
        />
        <span id={errorId}>
          {touchOnly
            ? 'Until then Done waits.'
            : `Until then Done waits; Esc restores ${field.text}${suffix}.`}
        </span>
      </span>
    ) : refused ? (
      <span
        ref={bringIntoView}
        id={errorId}
        className="in-place-param-error"
        role="alert"
      >
        {rangeRule(shown) ?? unreadRule(shown)}{' '}
        {touchOnly
          ? `Correct it, or leave the field to keep ${field.text}${suffix}.`
          : `Correct it or press Esc to restore ${field.text}${suffix}.`}
      </span>
    ) : restoredNote ? (
      <span id={errorId} className="in-place-param-error" role="alert">
        {restoredNote}
      </span>
    ) : null;
  return (
    <span
      ref={wrapperRef}
      className={`in-place-param-field${
        refused || field.invalid
          ? ' is-refused'
          : restoredNote
            ? ' is-noted'
            : ''
      }`}
      title={
        refused ? `${label} cannot take ${shown}` : (field.invalid ?? undefined)
      }
      // An entry in progress: typed and saying something new (a rounded
      // value typed over counts), or refused and kept for correcting, its
      // define offer included. Leaving the field ends it, so Options
      // holding it stay open for a panel asked for meanwhile (#2472).
      {...(refused ||
      (draft !== null &&
        (draft.trim() !== field.text.trim() ||
          (field.rounded === true && typedShown)))
        ? { [ENTRY_PENDING_ATTRIBUTE]: '' }
        : {})}
      onBlur={(event) => {
        // Leaving the define offer for anywhere outside the field gives the
        // entry up, as leaving the field itself does. Not the offer going
        // away under the focus once its name is defined: the field takes
        // the focus back right after, and the entry is applied.
        if (event.target === inputRef.current || holds(event.relatedTarget))
          return;
        window.setTimeout(() => {
          if (wrapperRef.current && !holds(document.activeElement)) giveUp();
        });
      }}
    >
      {axis ? (
        <span className="in-place-param-axis" aria-hidden="true">
          {axis}
        </span>
      ) : null}
      <input
        ref={inputRef}
        id={id}
        type="text"
        // Takes parameter names and sums, which no digits-only pad can type.
        inputMode="text"
        {...EXPRESSION_FIELD_PROPS}
        aria-label={spokenValueName(label)}
        aria-invalid={refused || field.invalid !== undefined || undefined}
        aria-describedby={
          refused
            ? undefinedName && DefinePrompt
              ? noteId
              : errorId
            : field.invalid
              ? invalidId
              : restoredNote
                ? errorId
                : undefined
        }
        value={shown}
        disabled={locked}
        onFocus={(event) => {
          // Back from the define offer, the entry is the one typed, or
          // (applied already) the value it became.
          if (returning.current) {
            returning.current = false;
            return;
          }
          markTyped(false);
          setDraft(field.text);
          setRestored(null);
          event.currentTarget.select();
        }}
        onInput={(event) => {
          // Every keystroke, a paste or a cut. Not onChange: React holds
          // that back when the text ends up as it was, which is exactly
          // "1" typed over a selected "1". The text is taken here too:
          // after Enter on the untouched field there is no entry in
          // progress, and with no change reported none would begin, so
          // leaving the field would drop what was typed.
          markTyped(true);
          setDraft(event.currentTarget.value);
          setRefused(false);
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          setRefused(false);
        }}
        onBlur={(event) => {
          // Into the define offer under it, the entry waits for the name.
          if (refused && holds(event.relatedTarget)) {
            dropOnBlur.current = false;
            return;
          }
          // A refused entry is dropped on leaving, not kept half-applied:
          // the field shows the held value again, and its refusal goes,
          // once it has been read for the note saying so (#2211).
          if (draft !== null && !dropOnBlur.current && !commit(draft)) {
            const id = field.id;
            restoreLeft.current = () => onRestore?.(id);
            setLeftRefused(draft);
          }
          dropOnBlur.current = false;
          markTyped(false);
          setDraft(null);
          setRefused(false);
        }}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            if (commit(shown)) {
              setDraft(null);
              event.currentTarget.select();
            }
          } else if (event.key === 'Escape') {
            // Escape puts the field back; the next one cancels the command.
            event.preventDefault();
            event.stopPropagation();
            dropOnBlur.current = true;
            giveUp();
            event.currentTarget.blur();
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            const sign = event.key === 'ArrowUp' ? 1 : -1;
            const scale = event.shiftKey ? 10 : event.altKey ? 0.1 : 1;
            step(sign * (field.step ?? 1) * scale);
          }
        }}
      />
      {field.suffix ? (
        <span className="in-place-param-suffix" aria-hidden="true">
          {field.suffix}
        </span>
      ) : null}
      {noteHost && note ? createPortal(note, noteHost) : note}
    </span>
  );
}
