import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode
} from 'react';
import {
  ChevronDown,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Trash2,
  X
} from 'lucide-react';
import type {
  BodyId,
  ParameterKind,
  ParameterNode,
  UnitSystem
} from '@openzcad/shared';
import { useLengthReadout } from '../lib/displayUnits';
import { formatNumber } from '../lib/model';
import { parameterDisplayName } from '../lib/parameterDisplayName';
import { namesOwnUnit, parameterUnit } from '../lib/parameterUnit';
import {
  EXPRESSION_FIELD_PROPS,
  readTypedExpression,
  typedExpressionText
} from '../lib/typedNumber';
import { parameterRefusalText, refusedForItsValue } from '../lib/valueRefusal';
import { SETTLED_ATTRIBUTE } from '../lib/exactEntryShortcut';
import { TOUCH_ONLY_QUERY } from '../hooks/useMediaQuery';
import {
  SAVE_REPRODUCTION_HINT,
  SAVE_REPRODUCTION_LABEL
} from '../lib/selectionCalloutView';
import { Tooltip } from './Tooltip';
import { useRowMenu, type RowMenuItem } from './useRowMenu';

/**
 * The parameter table rows, shared between the Build sidebar and the Tweak
 * panel. They live outside Sidebar.tsx so Tweak mode — which renders no model
 * browser at all — does not have to import one to edit a dimension.
 */

/**
 * Whether Enter lets go of the field it commits. A finger's keyboard covers
 * the model until it does; at a desk the caret stays, its text selected, as
 * an assembly joint's fields keep it: focus fell to <body> there, and the
 * next Tab started over from the top of the page (J3).
 */
const enterLeavesField = () =>
  Boolean(window.matchMedia?.(TOUCH_ONLY_QUERY).matches);

interface ToggleBody {
  bodyId: BodyId;
  name: string;
}
interface ToggleBindingProps {
  bodies?: ToggleBody[];
  onConfigureToggle?: (name: string, bodyIds: BodyId[]) => void;
}
/** Where a touch row's menu was asked for, to open it from. */
export interface ParameterMenuAt {
  clientX: number;
  clientY: number;
}

/**
 * A parameter row's actions, for a touch frame (`ParameterRowProps.frame`)
 * to offer by a swipe and in the row's menu rather than as icons on it.
 */
export interface ParameterRowActions {
  /** The parameter's identifier. */
  name: string;
  /** What the row calls it on screen: its readable name. */
  label: string;
  /** Present where the row may be renamed: opens its name for editing. */
  rename?: () => void;
  /** Present where the row's type may be changed (F05). */
  type?: {
    current: string;
    options: readonly { value: string; label: string; detail?: string }[];
    set(value: string): void;
  };
  /** Present where the Tweak curation applies, with whether it is on. */
  tweak?: { shown: boolean; set(shown: boolean): void };
  /** Present where the row may be deleted. */
  remove?: () => void;
}

export interface ParameterRowFrameProps {
  actions: ParameterRowActions;
  /** The row, given the frame's way to open its menu (from the name). */
  children(openMenu: (at: ParameterMenuAt) => void): ReactNode;
}

interface ParameterRowProps extends ToggleBindingProps {
  /**
   * The compact sheet's touch frame: the row's actions leave it for a swipe
   * and its menu, and a tap on the name opens that menu, so a parameter
   * takes one line. Absent, the actions are the row's own icons.
   */
  frame?: ComponentType<ParameterRowFrameProps>;
  /**
   * The row's Tweak toggle and Delete in one menu at its end, for a finger:
   * at 44 px each the two icons would take the room its name has.
   */
  actionsMenu?: boolean;
  /** Reader-friendly label with the exact expression identifier underneath. */
  readableName?: boolean;
  parameter: ParameterNode;
  value: number | undefined;
  onSet(name: string, expression: string): void | Promise<string | null>;
  onViewDetails?(): void;
  /** Present only while a refused rebuild is held to save as a reproduction. */
  reproductionFor?(message: string): (() => void) | undefined;
  minimum?: number;
  /**
   * I03: the document's stored units. A length parameter's value then reads
   * in the display unit, with its unit; its expression stays as stored.
   */
  units?: UnitSystem;
  onPreview?(name: string, expression: string | null): void;
  /** Absent hides the delete affordance: Tweak adjusts, it never removes. */
  onDelete?: (name: string) => void;
  /** Absent keeps the parameter name read-only, as it is in Tweak mode. */
  onRename?: (
    name: string,
    newName: string
  ) => string | null | void | Promise<string | null | void>;
  /**
   * Absent hides the curation toggle, which belongs to Build mode — the
   * workspace that decides what a share link offers, rather than the one
   * that turns what it was given.
   */
  onExpose?: (name: string, exposed: boolean) => void;
  /**
   * Whether this row is currently offered in Tweak. Distinct from
   * `parameter.exposed`: an uncurated document offers everything, so a row
   * can be shown there without carrying the flag.
   */
  exposedInTweak?: boolean;
  /**
   * Edits the gloss shown beside this parameter in Tweak. Offered only for a
   * deliberately exposed parameter: an uncurated document exposes everything,
   * and a description field under all twenty rows would bury the table it is
   * meant to explain.
   */
  onDescribe?: (name: string, description: string) => void;
  /**
   * The whole table this row sits in, as `parameterTable` writes it. A
   * refusal answers the table it was measured against: once that changes —
   * another row's edit landed, an undo, a collaborator — it is stale and
   * clears, rather than piling up beside the edits that went through.
   */
  table?: string;
  /** Every parameter's name, for a refusal to offer the one meant. */
  names?: readonly string[];
  /**
   * F05: sets what the parameter measures (null: unitless). Absent hides the
   * picker: Tweak turns values, it does not retype them. The promise answers
   * with a refusal, such as a use the new quantity would break.
   */
  onSetQuantity?: (
    name: string,
    quantity: ParameterKind | null,
    /**
     * The row's expression draft when one is unsaved or still committing:
     * the retype carries it, rather than superseding it with the stored one.
     */
    expression?: string
  ) => void | Promise<string | null>;
  /** A unitless parameter's likely quantity, offered but never applied. */
  suggestedQuantity?: ParameterKind | null;
  /**
   * An untyped parameter only ever used as a length
   * (`parametersMeasuringLength`): its number is labelled with the document's
   * unit, as a typed length's is.
   */
  measuresLength?: boolean;
}

const QUANTITY_LABELS: Record<ParameterKind | 'unitless', string> = {
  length: 'Length',
  angle: 'Angle',
  number: 'Number',
  unitless: 'Unitless'
};
/**
 * What the picker shows at rest, in the three characters its cell has. A
 * unitless parameter read "—", which looked like an empty value or a minus
 * button rather than a type: it fits any field, so it says "any".
 */
const QUANTITY_GLYPHS: Record<ParameterKind | 'unitless', string> = {
  length: 'len',
  angle: '°',
  number: '#',
  unitless: 'any'
};
/**
 * An untyped parameter whose every use is a length (`measuresLength`), in
 * place of "Unitless": it reads in the document's unit without being typed.
 */
const AUTOMATIC_LABEL = 'Automatic';
const AUTOMATIC_DETAIL = 'Used as a length';
const QUANTITY_PHRASES: Record<ParameterKind, string> = {
  length: 'a length',
  angle: 'an angle',
  number: 'a number'
};
const QUANTITY_OPTIONS = ['unitless', 'length', 'angle', 'number'] as const;

/**
 * Every name, type and expression in a parameter table, for
 * `ParameterRow.table`: a type change by undo or a collaborator is a change
 * of table, so a refusal measured against the old type clears.
 */
export function parameterTable(parameters: readonly ParameterNode[]): string {
  return parameters
    .map(
      (parameter) =>
        `${parameter.name}:${parameter.quantity ?? ''}=${parameter.expression}`
    )
    .join('\n');
}

/** A label for a stored type; an unknown one (the loader refuses it) reads as itself. */
function quantityLabel(quantity: string): string {
  return QUANTITY_LABELS[quantity as ParameterKind] ?? quantity;
}

/**
 * What the type picker says of a parameter: its type, and what that means
 * for it. The one explanation of the amber state, a unitless parameter
 * whose uses all expect one quantity (`suggestParameterQuantities`): it is
 * the picker's tooltip and its accessible description, and the suggested
 * option says so in the list.
 */
export function parameterTypeHint(
  quantity: string | undefined,
  suggested: ParameterKind | null,
  measuresLength = false
): { label: string; detail: string } {
  if (quantity) {
    return {
      label: quantityLabel(quantity),
      detail: `Its uses are checked as ${
        QUANTITY_PHRASES[quantity as ParameterKind] ?? `a ${quantity}`
      }.`
    };
  }
  // Its number already reads "10 mm": "Unitless" beside that was a
  // contradiction, and Length unchosen under it a second one.
  if (measuresLength)
    return {
      label: AUTOMATIC_LABEL,
      detail: `${AUTOMATIC_DETAIL}. Choose ${QUANTITY_LABELS.length} to have its uses checked as one.`
    };
  return {
    label: QUANTITY_LABELS.unitless,
    detail: suggested
      ? `Its uses expect ${QUANTITY_PHRASES[suggested]}. Choose ${QUANTITY_LABELS[suggested]} to make it one.`
      : 'A plain number: it takes the unit of each field that uses it.'
  };
}

/** A reason with the full stop the sentence after it needs. */
function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

export function ParameterRow({
  readableName = false,
  onSetQuantity,
  suggestedQuantity = null,
  measuresLength = false,
  parameter,
  value,
  onSet,
  onViewDetails,
  reproductionFor,
  onPreview,
  minimum,
  units,
  onDelete,
  onRename,
  onExpose,
  exposedInTweak,
  onDescribe,
  bodies = [],
  onConfigureToggle,
  table,
  names,
  frame: Frame,
  actionsMenu = false
}: ParameterRowProps) {
  const displayName = parameterDisplayName(
    parameter.name,
    parameter.description
  );
  // Expressions are case-sensitive. If a label only capitalises an
  // identifier, keep the exact spelling as the single visible name.
  const useIdentifier =
    displayName.toLowerCase() === parameter.name.toLowerCase();
  // Only where an expression can be typed from it: Tweak reads as a panel of
  // controls, each label in sentence case.
  const exactSpelling = useIdentifier && (onRename || onDelete);
  const readableLabel = (
    <span className="param-readable-name">
      <span>{exactSpelling ? parameter.name : displayName}</span>
      {/* The name an expression uses, where the parameters are written. Tweak
          only sets values: its rows keep to one line, with the name in the
          row's title. A touch row names it in its menu. */}
      {!useIdentifier && !Frame && (onRename || onDelete) && (
        <code>{parameter.name}</code>
      )}
    </span>
  );
  const [expression, setExpression] = useState(parameter.expression);
  const [editing, setEditing] = useState(false);
  const [syncedExpression, setSyncedExpression] = useState(
    parameter.expression
  );
  const changedByUser = useRef(false);
  const latestParameter = useRef(parameter);
  latestParameter.current = parameter;
  const submission = useRef(0);
  /** The expression a commit is still applying, for a retype to carry. */
  const submittingExpression = useRef<string | null>(null);
  /** F05: the latest type choice; earlier answers are superseded. */
  const quantitySubmission = useRef(0);
  const [error, setError] = useState<{
    message: string;
    detailsAvailable: boolean;
  } | null>(null);
  /** The field still holds what was refused, not what the document does. */
  const refused = error !== null && expression !== parameter.expression;
  const [renameError, setRenameError] = useState<string | null>(null);
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (error || renameError)
      feedbackRef.current?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest'
      });
  }, [error, renameError]);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(parameter.name);
  const [pending, setPending] = useState(false);
  const nameEditorRef = useRef<HTMLInputElement | null>(null);
  const renameButtonRef = useRef<HTMLButtonElement | null>(null);
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;
  // A row can unmount with an edit still typed in it (its panel moving across
  // the phone breakpoint, say) and no blur to commit or cancel it: the model
  // must not keep previewing a value nobody can see.
  useEffect(
    () => () => {
      if (changedByUser.current) {
        onPreviewRef.current?.(latestParameter.current.name, null);
      }
    },
    []
  );
  // Set when Enter or Escape closes the rename editor: the keyboard is here,
  // so focus returns to the name rather than falling to <body>.
  const refocusName = useRef(false);
  useEffect(() => {
    if (!renaming && refocusName.current) {
      refocusName.current = false;
      renameButtonRef.current?.focus();
    }
  }, [renaming]);

  async function commitRename() {
    const newName = nameDraft.trim();
    if (!newName || newName === parameter.name) {
      setNameDraft(parameter.name);
      setRenameError(null);
      setRenaming(false);
      return;
    }
    try {
      const refusal = await onRename?.(parameter.name, newName);
      if (refusal) {
        setRenameError(`${sentence(refusal)} No change applied.`);
        keepRenaming();
        return;
      }
      setRenameError(null);
      setRenaming(false);
    } catch (cause) {
      setRenameError(
        cause instanceof Error
          ? cause.message
          : 'The parameter could not be renamed.'
      );
      keepRenaming();
    }
  }

  /** A refused rename from Enter puts the caret back in the name to fix. */
  function keepRenaming() {
    if (refocusName.current) {
      refocusName.current = false;
      nameEditorRef.current?.focus();
    }
  }

  // Undo/redo, document hydration and collaborator edits all replace the
  // canonical expression underneath us. Adopt it, but never yank the field out
  // from under someone who is actively typing in it.
  if (parameter.expression !== syncedExpression) {
    setSyncedExpression(parameter.expression);
    if (!editing) {
      setExpression(parameter.expression);
      changedByUser.current = false;
    }
  }
  const [syncedTable, setSyncedTable] = useState(table);
  const [syncedQuantity, setSyncedQuantity] = useState(parameter.quantity);
  if (table !== syncedTable || parameter.quantity !== syncedQuantity) {
    setSyncedTable(table);
    setSyncedQuantity(parameter.quantity);
    // The draft a refusal kept goes with it, unless it is being corrected.
    if (error && !editing) setExpression(parameter.expression);
    setError(null);
    // A type choice still in flight answers the old table: drop its reply.
    ++quantitySubmission.current;
  }

  // Enter blurs the field to commit it; refused, the caret goes back to what
  // was typed so it can be corrected without another click.
  const refocusExpression = useRef(false);
  const expressionRef = useRef<HTMLInputElement | null>(null);
  /** The value did not go in: it stays in the field, with the reason. */
  function refuse(message: string, detailsAvailable: boolean) {
    setError({ message, detailsAvailable });
    if (refocusExpression.current && document.activeElement === document.body)
      expressionRef.current?.focus();
    refocusExpression.current = false;
  }

  async function commit() {
    // Left as it was refused: it still says so.
    if (!changedByUser.current && error) return;
    // Enter already sent this one, and its answer is still to come.
    if (!changedByUser.current && submittingExpression.current !== null) return;
    if (!changedByUser.current) {
      setExpression(parameter.expression);
      onPreview?.(parameter.name, null);
      return;
    }
    const reading = readTypedExpression(expression);
    if (!reading.ok) {
      changedByUser.current = false;
      onPreview?.(parameter.name, null);
      refuse(reading.reason, false);
      return;
    }
    const trimmed = reading.text.trim();
    if (!trimmed || trimmed === parameter.expression) {
      changedByUser.current = false;
      setExpression(parameter.expression);
      onPreview?.(parameter.name, null);
      return;
    }
    changedByUser.current = false;
    const token = ++submission.current;
    submittingExpression.current = trimmed;
    setError(null);
    setPending(true);
    try {
      const refusal = await onSet(parameter.name, trimmed);
      if (token !== submission.current) return;
      if (refusal) {
        refuse(refusal, true);
      } else if (trimmed !== expression.trim()) {
        // Written as the document has it ("32,5" is 32.5 there).
        setExpression(trimmed);
      }
    } catch {
      if (token !== submission.current) return;
      refuse('The parameter could not be updated.', false);
    } finally {
      if (token === submission.current) {
        setPending(false);
        submittingExpression.current = null;
        refocusExpression.current = false;
      }
    }
  }

  /** F05: gives the parameter a type, from the row's picker or its menu. */
  const chooseQuantity = (next: ParameterKind | 'unitless') => {
    if (!onSetQuantity) return;
    // Each choice supersedes the last: its refusal clears now, and a slower
    // answer to an earlier choice is ignored.
    const token = ++quantitySubmission.current;
    // Choosing a type blurs the expression first, starting its commit; the
    // retype would supersede it with the stored expression. It carries the
    // draft instead, and the expression commit's own answer is dropped. So
    // does a refused draft: the type may be all that was wrong with it.
    const typed =
      changedByUser.current || refused ? readTypedExpression(expression) : null;
    const text = typed?.ok ? typed.text.trim() : '';
    const draft =
      submittingExpression.current ??
      (text && text !== parameter.expression ? text : undefined);
    if (draft === undefined) {
      // Nothing to carry: the reason goes, and what it was about with it.
      setExpression(parameter.expression);
    } else {
      ++submission.current;
      submittingExpression.current = null;
      changedByUser.current = false;
      setPending(false);
    }
    setError(null);
    void (async () => {
      const refusal = await onSetQuantity(
        parameter.name,
        next === 'unitless' ? null : next,
        ...(draft !== undefined ? [draft] : [])
      );
      if (token !== quantitySubmission.current) return;
      setError(refusal ? { message: refusal, detailsAvailable: false } : null);
    })();
  };

  const automatic = measuresLength && !parameter.quantity;
  const typeHint = parameterTypeHint(
    parameter.quantity,
    suggestedQuantity,
    automatic
  );
  const refusalText = error
    ? parameterRefusalText(error.message, {
        name: parameter.name,
        label: displayName,
        typed: expression,
        ...(names ? { names } : {})
      })
    : '';
  const saveReproduction =
    error && !refusedForItsValue(error.message)
      ? reproductionFor?.(error.message)
      : undefined;
  const describable = onDescribe && parameter.exposed === true;
  // I03: a length parameter shown in another unit reads converted, named.
  const readout = useLengthReadout(units ?? 'mm');
  const converted =
    units !== undefined &&
    parameter.quantity === 'length' &&
    readout.shown !== units;
  const formatQuantity = (number: number) =>
    converted
      ? `${formatNumber(readout.length(number))} ${readout.symbol}`
      : formatNumber(number);
  const formattedValue = value === undefined ? 'err' : formatQuantity(value);
  const showValue =
    value === undefined || formattedValue !== parameter.expression.trim();
  // What the stored number is in, muted beside it: never in the field, whose
  // text is the expression. A length shown converted keeps it too, since that
  // is what a number typed here is read in, unless the text names its own.
  const unit =
    converted && namesOwnUnit(expression)
      ? ''
      : parameterUnit(parameter, units, measuresLength);
  const valueText = !showValue
    ? unit
    : value === undefined
      ? formattedValue
      : converted
        ? [unit, formattedValue].filter(Boolean).join(' = ')
        : `${formattedValue}${unit === '°' ? '' : ' '}${unit}`.trim();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const inMenu = actionsMenu && !Frame && Boolean(onExpose || onDelete);
  const startRename = () => {
    setNameDraft(parameter.name);
    setRenameError(null);
    setRenaming(true);
  };
  /** Deletes, then moves focus on once the row is gone (not on a refusal). */
  const remove = (from: HTMLElement) => {
    if (!onDelete) return;
    const next = focusAfterDelete(from);
    const list = from.closest('.param-list');
    onDelete(parameter.name);
    // The delete re-renders synchronously; once this row is gone, focus
    // moves on instead of falling to <body>. A refused delete leaves the
    // row, and focus, where they were.
    setTimeout(() => {
      if (from.isConnected) return;
      // The last parameter's delete turns "Add parameter" into its form.
      (next?.isConnected
        ? next
        : list?.querySelector<HTMLElement>('.param-create input')
      )?.focus();
    }, 0);
  };
  const actions: ParameterRowActions = {
    name: parameter.name,
    label: useIdentifier
      ? parameter.name
      : `${displayName} · ${parameter.name}`,
    ...(onRename ? { rename: startRename } : {}),
    ...(onSetQuantity && !parameter.toggle
      ? {
          type: {
            current: parameter.quantity ?? 'unitless',
            options: QUANTITY_OPTIONS.map((option) => ({
              value: option,
              label:
                option === 'unitless' && automatic
                  ? AUTOMATIC_LABEL
                  : QUANTITY_LABELS[option],
              ...(option === 'unitless'
                ? { detail: automatic ? AUTOMATIC_DETAIL : 'Any use' }
                : option === suggestedQuantity && !parameter.quantity
                  ? { detail: 'Suggested by its uses' }
                  : {})
            })),
            set: (next: string) =>
              chooseQuantity(next as ParameterKind | 'unitless')
          }
        }
      : {}),
    ...(onExpose
      ? {
          tweak: {
            shown: exposedInTweak ?? false,
            set: (shown: boolean) => onExpose(parameter.name, shown)
          }
        }
      : {}),
    ...(onDelete
      ? {
          remove: () => {
            if (rowRef.current) remove(rowRef.current);
          }
        }
      : {})
  };
  const rowMenu = useRowMenu();
  const menuFor = () => {
    const { rename, tweak, remove: removeRow } = actions;
    const items: RowMenuItem[] = [];
    if (rename)
      items.push({
        id: 'rename',
        label: 'Rename',
        icon: <Pencil size={14} />,
        run: rename
      });
    if (navigator.clipboard)
      items.push({
        id: 'copy',
        label: 'Copy name',
        icon: <Copy size={14} />,
        run: () => void navigator.clipboard.writeText(parameter.name)
      });
    if (tweak)
      items.push({
        id: 'tweak',
        label: tweak.shown ? 'Hide from Tweak' : 'Show in Tweak',
        icon: tweak.shown ? <EyeOff size={14} /> : <Eye size={14} />,
        run: () => tweak.set(!tweak.shown)
      });
    if (removeRow)
      items.push({
        id: 'delete',
        label: 'Delete',
        icon: <Trash2 size={14} />,
        danger: true,
        section: true,
        run: removeRow
      });
    return { id: parameter.name, heading: actions.label, items };
  };
  const renderRow = (openMenu?: (at: ParameterMenuAt) => void) => (
    <div
      ref={rowRef}
      className="param-row"
      title={`${parameter.name} = ${parameter.expression}`}
      // Not on a touch row, whose own menu is a hold and a tap away, nor in
      // Tweak, whose rows only turn values.
      onContextMenu={
        !Frame && (onRename || onExpose || onDelete)
          ? (event) => rowMenu.openAt(event, menuFor())
          : undefined
      }
    >
      {renaming ? (
        <input
          ref={nameEditorRef}
          className="param-name-editor mono"
          value={nameDraft}
          {...EXPRESSION_FIELD_PROPS}
          autoFocus
          aria-label={`Rename parameter ${parameter.name}`}
          aria-invalid={renameError ? true : undefined}
          aria-describedby={
            renameError
              ? `parameter-feedback-${parameter.parameterId}`
              : undefined
          }
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setNameDraft(event.target.value);
            setRenameError(null);
          }}
          onBlur={() => void commitRename()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              // Cancelled, or the same key press went on to click the name
              // button that takes focus back, and reopened this editor.
              event.preventDefault();
              refocusName.current = true;
              event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              refocusName.current = true;
              setNameDraft(parameter.name);
              setRenameError(null);
              setRenaming(false);
            }
          }}
        />
      ) : openMenu ? (
        // A touch row's name opens its menu (Rename, Tweak, Delete): the
        // actions are not icons on the row, and this reaches them without
        // a swipe or a hold, for a keyboard and a screen reader too.
        <button
          ref={renameButtonRef}
          type="button"
          className={`param-name param-name-button${readableName ? '' : ' mono'}`}
          aria-label={`More actions for parameter ${parameter.name}`}
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            openMenu({ clientX: box.left, clientY: box.bottom });
          }}
        >
          {readableName ? readableLabel : <span>{parameter.name}</span>}
        </button>
      ) : onRename ? (
        <button
          ref={renameButtonRef}
          type="button"
          className={`param-name param-name-button${readableName ? '' : ' mono'}`}
          // The whole name first: a long one is cut to two lines.
          title={
            useIdentifier
              ? `Rename parameter ${parameter.name}`
              : `${displayName}\nRename parameter ${parameter.name}`
          }
          aria-label={`Rename parameter ${parameter.name}`}
          onClick={startRename}
        >
          {readableName ? readableLabel : <span>{parameter.name}</span>}
          <Pencil size={12} aria-hidden="true" />
        </button>
      ) : readableName ? (
        readableLabel
      ) : (
        <span className="param-name mono">{parameter.name}</span>
      )}
      {parameter.toggle ? (
        <button
          type="button"
          role="switch"
          className="param-toggle oz-switch"
          aria-label={`Toggle ${parameter.name}`}
          aria-checked={value === 1}
          onClick={() => {
            void onSet(parameter.name, value === 1 ? '0' : '1');
          }}
        />
      ) : (
        <input
          ref={expressionRef}
          className="param-expression mono"
          value={expression}
          // Where the cell is still too narrow, the whole expression is
          // one hover away.
          title={expression}
          {...EXPRESSION_FIELD_PROPS}
          // Refused text is still the field's own to undo, wherever Enter
          // left the caret.
          {...(editing || refused ? {} : { [SETTLED_ATTRIBUTE]: '' })}
          aria-label={`Expression for ${parameter.name}`}
          aria-invalid={refused || undefined}
          aria-describedby={
            error || pending || minimum !== undefined
              ? `parameter-feedback-${parameter.parameterId}`
              : undefined
          }
          onChange={(event) => {
            changedByUser.current = true;
            submittingExpression.current = null;
            setEditing(true);
            ++submission.current;
            setError(null);
            setPending(false);
            setExpression(event.target.value);
            onPreview?.(
              parameter.name,
              typedExpressionText(event.target.value)
            );
          }}
          onFocus={() => {
            changedByUser.current = false;
            setEditing(true);
          }}
          onBlur={() => {
            setEditing(false);
            void commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              if (enterLeavesField()) {
                refocusExpression.current = true;
                event.currentTarget.blur();
                return;
              }
              setEditing(false);
              void commit();
              event.currentTarget.select();
            }
            if (event.key === 'Escape') {
              ++submission.current;
              submittingExpression.current = null;
              setPending(false);
              setError(null);
              onPreview?.(parameter.name, null);
              changedByUser.current = false;
              setExpression(parameter.expression);
            }
          }}
        />
      )}
      {/* Always a cell, empty when it would repeat the expression: the
            row is a grid, and a missing cell moved the buttons after it
            one track to the left. */}
      {!parameter.toggle && (
        <span
          className={`param-value mono ${value === undefined ? 'error' : ''}`}
        >
          {/* In a touch frame its own element, so the row can set the
                value under the field and the type beside it. */}
          {Frame ? (
            <>
              <span className="param-value-text">
                {!showValue ? '' : converted ? formattedValue : valueText}
              </span>
              <span className="param-unit">
                {showValue && !converted ? '' : unit}
              </span>
            </>
          ) : onSetQuantity ? (
            // The unit is the picker's own label here, so a value in another
            // one goes after it.
            showValue && !converted ? (
              <span className="param-computed">{formattedValue}</span>
            ) : (
              ''
            )
          ) : (
            valueText
          )}
          {onSetQuantity && !Frame && (
            <span
              className={`param-quantity-chip${suggestedQuantity && !parameter.quantity ? ' suggested' : ''}`}
            >
              {/* What shows: the type's glyph and a chevron, so the cell
                    reads as a picker. The select lies over them, unseen, and
                    lists the types by their full names. */}
              <span className="param-quantity-glyph" aria-hidden="true">
                {unit ||
                  (QUANTITY_GLYPHS[
                    (parameter.quantity ?? 'unitless') as ParameterKind
                  ] ??
                    parameter.quantity)}
              </span>
              <ChevronDown size={9} aria-hidden="true" />
              <Tooltip
                label={`Type · ${typeHint.label}`}
                description={typeHint.detail}
                multiline
              >
                <select
                  className={`param-quantity${suggestedQuantity && !parameter.quantity ? ' suggested' : ''}`}
                  aria-label={`Type of ${parameter.name}`}
                  // Always there for a screen reader; the tooltip's own
                  // description takes over while it shows.
                  aria-description={`${typeHint.label}. ${typeHint.detail}`}
                  // Empty, so the row's own title ("width = 80") does not
                  // show under the tooltip.
                  title=""
                  value={parameter.quantity ?? 'unitless'}
                  onChange={(event) =>
                    chooseQuantity(
                      event.target.value as ParameterKind | 'unitless'
                    )
                  }
                >
                  {QUANTITY_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option === 'unitless' && automatic
                        ? AUTOMATIC_LABEL
                        : QUANTITY_LABELS[option]}
                      {option === 'unitless'
                        ? automatic
                          ? ' (used as a length)'
                          : ' (any use)'
                        : option === suggestedQuantity && !parameter.quantity
                          ? ' · suggested'
                          : ''}
                    </option>
                  ))}
                  {parameter.quantity &&
                    !(QUANTITY_OPTIONS as readonly string[]).includes(
                      parameter.quantity
                    ) && (
                      // A stored type this build does not know still
                      // shows as the chosen one.
                      <option value={parameter.quantity}>
                        {parameter.quantity}
                      </option>
                    )}
                </select>
              </Tooltip>
            </span>
          )}
          {/* On one line: this narrow cell broke the value from its unit. */}
          {onSetQuantity && !Frame && showValue && converted ? (
            <span className="param-computed">
              {formattedValue.replaceAll(' ', '\u00a0')}
            </span>
          ) : (
            ''
          )}
        </span>
      )}
      {onExpose && !Frame && !inMenu && (
        <button
          type="button"
          className={`param-expose${exposedInTweak ? ' on' : ''}`}
          aria-pressed={exposedInTweak ?? false}
          title={
            exposedInTweak
              ? `${parameter.name} is offered in Tweak mode and share links`
              : `${parameter.name} is hidden from Tweak mode and share links`
          }
          aria-label={`${exposedInTweak ? 'Hide' : 'Show'} ${parameter.name} in Tweak mode`}
          onClick={() => onExpose(parameter.name, !exposedInTweak)}
        >
          {exposedInTweak ? (
            <Eye size={12} aria-hidden="true" />
          ) : (
            <EyeOff size={12} aria-hidden="true" />
          )}
        </button>
      )}
      {onDelete && !Frame && !inMenu && (
        <button
          type="button"
          className="row-delete"
          title={`Delete parameter ${parameter.name}`}
          aria-label={`Delete parameter ${parameter.name}`}
          onClick={(event) => remove(event.currentTarget)}
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      )}
      {inMenu && (
        <button
          type="button"
          className="row-more"
          title="More actions"
          aria-label={`More actions for parameter ${parameter.name}`}
          aria-haspopup="menu"
          aria-expanded={rowMenu.openId !== null}
          onClick={(event) => rowMenu.openBelow(event.currentTarget, menuFor())}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      )}
      {rowMenu.menu}
    </div>
  );
  return (
    <div
      className={describable ? 'param-entry' : undefined}
      data-param-entry=""
    >
      {Frame ? <Frame actions={actions}>{renderRow}</Frame> : renderRow()}
      {(renameError || error || pending || minimum !== undefined) && (
        <p
          ref={feedbackRef}
          id={`parameter-feedback-${parameter.parameterId}`}
          className={`parameter-feedback${renameError || error ? ' error' : ''}`}
          role={renameError || error ? 'alert' : 'status'}
        >
          {renameError ? (
            renameError
          ) : error ? (
            <>
              <span>{sentence(refusalText)} No change applied.</span>
              {error.detailsAvailable && (onViewDetails || saveReproduction) ? (
                <span className="parameter-feedback-actions">
                  {error.detailsAvailable && onViewDetails ? (
                    <button
                      type="button"
                      className="activity-log-link"
                      onClick={onViewDetails}
                    >
                      View details
                    </button>
                  ) : null}
                  {error.detailsAvailable && saveReproduction ? (
                    <button
                      type="button"
                      className="activity-log-link"
                      title={SAVE_REPRODUCTION_HINT}
                      onClick={saveReproduction}
                    >
                      {SAVE_REPRODUCTION_LABEL}
                    </button>
                  ) : null}
                </span>
              ) : null}
            </>
          ) : pending ? (
            'Checking geometry…'
          ) : (
            `Minimum ${formatQuantity(minimum ?? Number.NaN)}`
          )}
        </p>
      )}
      {parameter.toggle && onConfigureToggle && (
        <ToggleBodyBindings
          bodies={bodies}
          selected={parameter.toggle.bodyIds}
          onChange={(bodyIds) => onConfigureToggle(parameter.name, bodyIds)}
        />
      )}
      {describable && (
        <ParameterDescriptionField
          parameter={parameter}
          onDescribe={onDescribe}
        />
      )}
    </div>
  );
}

/**
 * Where focus goes when a row's delete removes it: the next parameter's name
 * (or expression, where names are read-only), the open add form's name field
 * after the last one, the previous parameter, or "Add parameter".
 */
function focusAfterDelete(inRow: HTMLElement): HTMLElement | null {
  const entry = inRow.closest('[data-param-entry]');
  if (!entry) return null;
  let add: HTMLElement | null = null;
  for (const sibling of [
    entry.nextElementSibling,
    entry.previousElementSibling
  ]) {
    const target = sibling?.querySelector<HTMLElement>(
      '.param-name-button, input'
    );
    if (target) return target;
    if (sibling?.matches('.param-add-open')) add = sibling as HTMLElement;
  }
  return add;
}

/**
 * The description under an exposed parameter. Its own component so the
 * draft state resets cleanly when curation is toggled off and on, and so it
 * follows the same commit-on-blur, revert-on-Escape contract as the
 * expression field above it.
 */
function ParameterDescriptionField({
  parameter,
  onDescribe
}: {
  parameter: ParameterNode;
  onDescribe: (name: string, description: string) => void;
}) {
  const canonical = parameter.description ?? '';
  const [draft, setDraft] = useState(canonical);
  const [synced, setSynced] = useState(canonical);
  const [editing, setEditing] = useState(false);

  if (canonical !== synced) {
    setSynced(canonical);
    if (!editing) {
      setDraft(canonical);
    }
  }

  // What Enter last sent, so leaving the field does not send it again.
  const sent = useRef<string | null>(null);
  function commit() {
    if (draft.trim() !== canonical && draft !== sent.current) {
      sent.current = draft;
      onDescribe(parameter.name, draft);
    }
  }

  return (
    <input
      className="param-description"
      value={draft}
      placeholder="What this controls (shown in Tweak)"
      spellCheck
      maxLength={140}
      aria-label={`Description for ${parameter.name}`}
      {...(editing ? {} : { [SETTLED_ATTRIBUTE]: '' })}
      onChange={(event) => {
        sent.current = null;
        setEditing(true);
        setDraft(event.target.value);
      }}
      onFocus={() => setEditing(true)}
      onBlur={() => {
        setEditing(false);
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          if (enterLeavesField()) {
            event.currentTarget.blur();
            return;
          }
          setEditing(false);
          commit();
          event.currentTarget.select();
        }
        if (event.key === 'Escape') {
          setDraft(canonical);
        }
      }}
    />
  );
}

function ToggleBodyBindings(props: {
  bodies: ToggleBody[];
  selected: BodyId[];
  onChange(bodyIds: BodyId[]): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="param-bindings"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Bodies ({props.selected.length})</summary>
      {/* Closed details still create layout objects for their descendants.
          Large bindings must not rebuild hundreds of hidden native inputs
          whenever edit readiness changes. Selection lives in the parameter. */}
      {open && <ToggleBodyChoices {...props} />}
    </details>
  );
}

function ToggleBodyChoices({
  bodies,
  selected,
  onChange,
  created = false
}: {
  bodies: ToggleBody[];
  selected: BodyId[];
  onChange(bodyIds: BodyId[]): void;
  /** In the form for a new one, which has no switch yet to read. */
  created?: boolean;
}) {
  return (
    <fieldset className="param-body-choices">
      <legend>Show these bodies when on</legend>
      {bodies.length === 0 ? <p>No bodies yet.</p> : null}
      {bodies.map((body) => (
        <label key={body.bodyId}>
          <input
            type="checkbox"
            checked={selected.includes(body.bodyId)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, body.bodyId]
                  : selected.filter((id) => id !== body.bodyId)
              )
            }
          />
          <span>{body.name}</span>
        </label>
      ))}
      <p>
        {created ? 'It starts on. ' : ''}Off hides these bodies from view and
        exports. Unions and cuts stay.
      </p>
    </fieldset>
  );
}

export function AddParameterRow({
  onSet,
  onRefused,
  onConfigureToggle,
  bodies = [],
  existingNames = []
}: ToggleBindingProps & {
  onSet(name: string, expression: string): void | Promise<string | null>;
  /**
   * An add refused here, before it reached `onSet`: the workspace's status
   * says so too, rather than still reporting the add before it.
   */
  onRefused?(name: string, message: string): void;
  /**
   * Names already in the table. Setting a parameter is set-by-name, so an
   * add under a taken name silently replaced that parameter — and every
   * feature using it. The add row refuses one instead.
   */
  existingNames?: readonly string[];
}) {
  // At rest one quiet row that says what it does. With no parameter yet the
  // form is the panel, so it is open; it also stays while it is being used.
  const [opened, setOpened] = useState(false);
  const open = opened || existingNames.length === 0;
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const expressionRef = useRef<HTMLInputElement | null>(null);
  /** The field or button that takes focus once the form opens or closes. */
  const focusNext = useRef<'name' | 'opener' | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'name') nameRef.current?.focus();
    if (next === 'opener') openerRef.current?.focus();
  }, [open]);
  const [name, setName] = useState('');
  const [expression, setExpression] = useState('');
  const [type, setType] = useState<'number' | 'toggle'>('number');
  const [bodyIds, setBodyIds] = useState<BodyId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const feedbackId = useId();
  // Bumped by every edit, so a refusal or a success that lands after the
  // user has typed something new neither reports on nor clears the new text.
  const edits = useRef(0);

  function edited() {
    edits.current += 1;
    setError(null);
    setOpened(true);
  }

  function close() {
    edits.current += 1;
    setName('');
    setExpression('');
    setBodyIds([]);
    setType('number');
    setError(null);
    focusNext.current = 'opener';
    setOpened(false);
  }

  async function submit() {
    const trimmedName = name.trim();
    const reading = readTypedExpression(expression);
    const trimmedExpression = (reading.ok ? reading.text : expression).trim();
    if (!trimmedName) return;
    const toggle = type === 'toggle' && onConfigureToggle;
    if (!toggle && !trimmedExpression) return;
    if (!toggle && !reading.ok) {
      setError(`${reading.reason} Not added.`);
      return;
    }
    if (existingNames.includes(trimmedName)) {
      const message = `${trimmedName} already exists. Change it in its own row.`;
      setError(message);
      onRefused?.(trimmedName, message);
      return;
    }
    const submitted = edits.current;
    if (toggle) {
      toggle(trimmedName, bodyIds);
    } else {
      let refusal: string | null | void;
      try {
        refusal = await onSet(trimmedName, trimmedExpression);
      } catch {
        refusal = 'The parameter could not be added.';
      }
      if (submitted !== edits.current) return;
      // A refused add keeps what was typed, so it can be corrected.
      if (refusal) {
        setError(
          `${sentence(
            parameterRefusalText(refusal, {
              label: trimmedName,
              typed: trimmedExpression,
              names: existingNames
            })
          )} Not added.`
        );
        return;
      }
    }
    setName('');
    setExpression('');
    setBodyIds([]);
    setError(null);
  }

  // Enter in the name moves on to the value it still needs; an on/off
  // parameter, or a value already typed, leaves it nothing but to add.
  const needsExpression = type === 'number' && !expression.trim();

  if (!open) {
    return (
      <button
        ref={openerRef}
        type="button"
        className="param-add-open"
        onClick={() => {
          focusNext.current = 'name';
          setOpened(true);
        }}
      >
        <Plus size={14} aria-hidden="true" /> Add parameter
      </button>
    );
  }

  return (
    <form
      className="param-create"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        // Escape puts the form away once there is a list to go back to.
        if (event.key !== 'Escape' || existingNames.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="param-create-head">
        <h3 className="param-section-title">New parameter</h3>
        {onConfigureToggle && (
          <div
            className="param-create-type oz-segmented"
            role="radiogroup"
            aria-label="New parameter type"
            onKeyDown={(event) => {
              if (!/^Arrow/.test(event.key)) return;
              event.preventDefault();
              edited();
              setType(type === 'toggle' ? 'number' : 'toggle');
              event.currentTarget
                .querySelector<HTMLElement>('[aria-checked="false"]')
                ?.focus();
            }}
          >
            {(['number', 'toggle'] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                className="oz-segment"
                aria-checked={type === option}
                tabIndex={type === option ? 0 : -1}
                onClick={() => {
                  edited();
                  setType(option);
                }}
              >
                {option === 'toggle' ? 'On/off' : 'Number'}
              </button>
            ))}
          </div>
        )}
        {existingNames.length > 0 && (
          <button
            type="button"
            className="param-create-close"
            title="Close"
            aria-label="Close new parameter"
            onClick={close}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className={`param-add${type === 'toggle' ? ' is-toggle' : ''}`}>
        <label className="param-create-field">
          <span>Name</span>
          <input
            ref={nameRef}
            className="mono"
            placeholder={type === 'toggle' ? 'show_text' : 'width'}
            value={name}
            {...EXPRESSION_FIELD_PROPS}
            enterKeyHint={needsExpression ? 'next' : 'done'}
            aria-label="New parameter name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? feedbackId : undefined}
            onChange={(event) => {
              edited();
              setName(event.target.value);
            }}
            onKeyDown={(event) => {
              if (
                event.key !== 'Enter' ||
                event.nativeEvent.isComposing ||
                !needsExpression
              )
                return;
              event.preventDefault();
              expressionRef.current?.focus();
            }}
          />
        </label>
        {type === 'toggle' ? null : (
          <label className="param-create-field">
            <span>Expression</span>
            <input
              ref={expressionRef}
              className="mono"
              placeholder="30"
              value={expression}
              {...EXPRESSION_FIELD_PROPS}
              aria-label="New parameter expression"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? feedbackId : undefined}
              onChange={(event) => {
                edited();
                setExpression(event.target.value);
              }}
            />
          </label>
        )}
        <button
          type="submit"
          className="secondary"
          title="Add parameter"
          aria-label="Add parameter"
        >
          Add
        </button>
      </div>
      {error ? (
        <p id={feedbackId} className="parameter-feedback error" role="alert">
          {error}
        </p>
      ) : null}
      {type === 'toggle' && (
        <ToggleBodyChoices
          bodies={bodies}
          selected={bodyIds}
          onChange={setBodyIds}
          created
        />
      )}
    </form>
  );
}
