import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CircleCheck,
  CircleX,
  Download,
  LoaderCircle,
  Minus,
  Plus,
  Trash2,
  TriangleAlert,
  X
} from 'lucide-react';
import {
  MATERIAL_DENSITY_PRESETS,
  configurationColumnKey,
  type DerivedBodyRepresentation,
  type ConfigurationColumn,
  type ConfigurationRow,
  type ConfigurationSet,
  type FeatureId,
  type FeatureNode,
  type MassDensitySelection,
  type ParameterNode
} from '@openzcad/shared';
import type { ConfigurationCellValue } from '@openzcad/document-core';
import {
  EXPRESSION_FIELD_PROPS,
  readTypedExpression
} from '../lib/typedNumber';
import type { ConfigurationRowHealth } from '../lib/configurationRowHealth';
import {
  rowHealthViews,
  type ConfigurationRowHealthView
} from '../lib/configurationRowHealthWords';
import { Tooltip } from './Tooltip';
import { MoreText } from './MoreText';
import { useInCompactShell } from './compact/compactSlots';

/**
 * What the table can do. Each action answers with a refusal, or null when
 * it landed. The table never changes the document itself.
 */
export interface ConfigurationActions {
  create(name: string): string | null | Promise<string | null>;
  remove(): string | null | Promise<string | null>;
  addRow(name: string): string | null | Promise<string | null>;
  renameRow(
    rowId: string,
    name: string
  ): string | null | Promise<string | null>;
  deleteRow(rowId: string): string | null | Promise<string | null>;
  addColumn(
    column: ConfigurationColumn
  ): string | null | Promise<string | null>;
  deleteColumn(
    column: ConfigurationColumn
  ): string | null | Promise<string | null>;
  setCell(
    rowId: string,
    column: ConfigurationColumn,
    value: ConfigurationCellValue
  ): string | null | Promise<string | null>;
  activate(rowId: string): string | null | Promise<string | null>;
}

export interface ConfigurationTableProps {
  /** The table, with the active row as the model holds it. */
  configurations: ConfigurationSet | undefined;
  parameters: readonly ParameterNode[];
  features: readonly FeatureNode[];
  bodies: readonly DerivedBodyRepresentation[];
  /** Absent when the model cannot be edited: the table is read-only. */
  actions?: ConfigurationActions;
  /**
   * Exports one row, as STEP or through the mesh dialog. Separate from
   * `actions`: exporting needs no edit access. Absent offers no export.
   */
  onExportRow?(rowId: string, kind: 'step' | 'mesh'): void;
  /**
   * #2097, #2102: what a row's STEP writes, from the kernel's plan of that
   * export: why there is no file, or the mesh references it leaves out.
   * Null, or nulls, while no plan is read; choosing STEP then reads it.
   */
  stepExport?(
    rowId: string
  ): { unavailableReason: string | null; note: string | null } | null;
  /**
   * #2097, #2102: a row's export selector is open (focused), so its STEP
   * plan is read; the returned function says it closed. The row id is
   * handed back as it is.
   */
  onStepExportShown?(rowId: string): () => void;
  /**
   * F06 (#2463): each row's health, by row id, as the background check has
   * it for the model as it stands. The active row has none: it is the
   * model, built as it is.
   */
  rowHealth?: ReadonlyMap<string, ConfigurationRowHealth>;
  /** Goes to the sketch or feature a row's health names. */
  onRevealRowIssue?(featureId: FeatureId): void;
}

const HEALTH_ICONS = {
  ok: CircleCheck,
  'stand-in': TriangleAlert,
  failed: CircleX,
  checking: LoaderCircle,
  unchecked: Minus
} as const;

/** What a row's indicator says it goes to: "sketch Boss", "Fillet 2". */
function revealLabel(view: ConfigurationRowHealthView): string | null {
  const target = view.target;
  if (!target) return null;
  return target.kind === 'sketch' ? `sketch ${target.name}` : target.name;
}

/**
 * A row's health: OK, stand-in, failed, checking or not checked. Hover or
 * focus gives the detail; a stand-in's or failed row's goes to the sketch
 * or feature at fault when there is one.
 */
function RowHealthIndicator({
  rowName,
  view,
  onReveal
}: {
  rowName: string;
  view: ConfigurationRowHealthView;
  onReveal: ((featureId: FeatureId) => void) | undefined;
}) {
  const Icon = HEALTH_ICONS[view.health.kind];
  const goTo = onReveal ? revealLabel(view) : null;
  const description = goTo
    ? `${view.message} Select to go to ${goTo}.`
    : view.message;
  return (
    <Tooltip
      label={`${rowName} · ${view.label}`}
      description={description}
      multiline
    >
      <button
        type="button"
        className={`configuration-health is-${view.health.kind}`}
        aria-label={`${rowName}: ${view.label}`}
        aria-description={description}
        // Empty, so no native title shows under the tooltip.
        title=""
        data-health={view.health.kind}
        onClick={() => {
          if (goTo && view.target) onReveal?.(view.target.featureId);
        }}
      >
        <Icon
          size={13}
          aria-hidden="true"
          className={view.health.kind === 'checking' ? 'spin' : undefined}
        />
      </button>
    </Tooltip>
  );
}

function materialValue(selection: MassDensitySelection | undefined): string {
  if (!selection || selection.kind === 'unit') return 'unit';
  if (selection.kind === 'preset') return `preset:${selection.presetId}`;
  return 'custom';
}

function materialFrom(value: string): MassDensitySelection {
  return value.startsWith('preset:')
    ? { kind: 'preset', presetId: value.slice('preset:'.length) }
    : { kind: 'unit' };
}

function nextRowName(set: ConfigurationSet): string {
  const names = new Set(set.rows.map((row) => row.name.toLocaleLowerCase()));
  for (let index = set.rows.length + 1; ; index += 1) {
    const name = `Configuration ${index}`;
    if (!names.has(name.toLocaleLowerCase())) return name;
  }
}

/**
 * A text cell that commits on Enter or blur. A refused name reverts; a refused
 * value stays to be corrected, marked, as in every other field for one.
 */
function TextCell({
  value,
  label,
  readOnly,
  expression = false,
  onCommit,
  onGiveUp
}: {
  value: string;
  /** Takes a value, not a name. */
  expression?: boolean;
  label: string;
  readOnly: boolean;
  onCommit(value: string): Promise<boolean>;
  /** A refused value was taken back: its reason goes with it. */
  onGiveUp?(): void;
}) {
  const [draft, setDraft] = useState(value);
  const [refused, setRefused] = useState<string | null>(null);
  const invalid = refused !== null && draft.trim() === refused;
  useEffect(() => {
    setDraft(value);
    setRefused(null);
  }, [value]);
  const giveUp = () => {
    setDraft(value);
    if (refused === null) return;
    setRefused(null);
    onGiveUp?.();
  };
  const commit = async () => {
    const text = draft.trim();
    if (text === value) {
      giveUp();
      return;
    }
    if (await onCommit(text)) setRefused(null);
    else if (expression) setRefused(text);
    else setDraft(value);
  };
  return (
    <input
      className="mono configuration-cell-input"
      value={draft}
      aria-label={label}
      {...(expression ? EXPRESSION_FIELD_PROPS : { spellCheck: false })}
      readOnly={readOnly}
      onChange={(event) => setDraft(event.target.value)}
      aria-invalid={invalid || undefined}
      // Leaving a refused value alone asks nothing again; Enter does.
      onBlur={() => {
        if (!invalid) void commit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void commit();
        }
        if (event.key === 'Escape') giveUp();
      }}
    />
  );
}

/**
 * F06: the variant table, under the parameters. Rows are named
 * configurations; columns are parameters, feature suppression, body
 * visibility and material. The radio picks the active row.
 */
export function ConfigurationTable({
  configurations,
  parameters,
  features,
  bodies,
  actions,
  onExportRow,
  stepExport,
  onStepExportShown,
  rowHealth,
  onRevealRowIssue
}: ConfigurationTableProps) {
  // The phone keeps what configurations are one tap away (4 Dec 2026).
  const compactShell = useInCompactShell();
  // Why the last edit was refused, and the value cell it was typed in.
  const [refused, setRefused] = useState<{
    reason: string;
    cell?: string;
  } | null>(null);
  const error = refused?.reason;
  // The export selectors open now, by row, each with what closes it.
  const shownExports = useRef(new Map<string, () => void>());
  useEffect(() => {
    const shown = shownExports.current;
    return () => {
      for (const release of shown.values()) release();
      shown.clear();
    };
  }, []);
  const closeExport = (rowId: string) => {
    shownExports.current.get(rowId)?.();
    shownExports.current.delete(rowId);
  };
  const [adding, setAdding] = useState('');
  const readOnly = !actions;
  // Each row's health in words, with the sketch or feature it names.
  const healthViews = useMemo(
    () =>
      rowHealth && configurations
        ? rowHealthViews(configurations.rows, features, rowHealth)
        : null,
    [rowHealth, configurations, features]
  );

  async function run(
    action: () => string | null | Promise<string | null>,
    cell?: string
  ): Promise<boolean> {
    let refusal: string | null;
    try {
      refusal = await action();
    } catch (caught) {
      refusal =
        caught instanceof Error ? caught.message : 'That was not changed.';
    }
    setRefused(refusal === null ? null : { reason: refusal, cell });
    return refusal === null;
  }

  // A row just added is there to be named: its name field takes the focus,
  // which the button that added it would otherwise keep, or hand to whatever
  // button React drew in its place.
  const tableRef = useRef<HTMLDivElement | null>(null);
  const focusRowRef = useRef<number | null>(null);
  function runAdd(index: number, add: Parameters<typeof run>[0]) {
    focusRowRef.current = index;
    void run(add).then((added) => {
      // Refused, no row comes for it: left standing, the next one to arrive
      // (a redo, someone else's) would take the focus from the person.
      if (!added) focusRowRef.current = null;
    });
  }
  const rowCount = configurations?.rows.length ?? 0;
  useEffect(() => {
    const index = focusRowRef.current;
    if (index === null || index >= rowCount) return;
    focusRowRef.current = null;
    const field = tableRef.current?.querySelectorAll<HTMLInputElement>(
      'tbody th .configuration-cell-input'
    )[index];
    field?.focus();
    field?.select();
  }, [rowCount]);

  if (!configurations) {
    return (
      <div className="configuration-table param-section">
        <h3 className="param-section-title">Configurations</h3>
        {compactShell ? (
          <MoreText className="muted sidebar-hint">
            Named variants: parameters, suppressed features, bodies and
            material.
          </MoreText>
        ) : (
          <p className="muted sidebar-hint">
            Named variants: parameters, suppressed features, bodies and
            material.
          </p>
        )}
        {actions && (
          <button
            type="button"
            className="param-add-open"
            onClick={() => runAdd(0, () => actions.create('Default'))}
          >
            <Plus size={14} aria-hidden="true" /> Add configurations
          </button>
        )}
        {error && (
          <p className="parameter-feedback error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  const parameterById = new Map(
    parameters.map((parameter) => [parameter.parameterId, parameter])
  );
  const featureById = new Map(
    features.map((feature) => [feature.featureId, feature])
  );
  const bodyById = new Map(bodies.map((body) => [body.bodyId, body]));
  const columnTitle = (column: ConfigurationColumn): string => {
    switch (column.kind) {
      case 'parameter':
        return (
          parameterById.get(column.parameterId)?.name ?? 'Deleted parameter'
        );
      case 'suppression':
        return `${featureById.get(column.featureId)?.name ?? 'Deleted feature'} built`;
      case 'body':
        return `${bodyById.get(column.bodyId)?.name ?? 'Deleted body'} shown`;
      case 'material':
        return 'Material';
    }
  };
  const used = new Set(configurations.columns.map(configurationColumnKey));
  // Rows that fail or stand in, listed under the table with their detail.
  const issues = configurations.rows.flatMap((row) => {
    const view =
      row.id === configurations.activeRowId
        ? undefined
        : healthViews?.get(row.id);
    return view &&
      (view.health.kind === 'failed' || view.health.kind === 'stand-in')
      ? [{ row, view }]
      : [];
  });
  const candidate = (column: ConfigurationColumn, label: string) => ({
    column,
    label,
    key: configurationColumnKey(column)
  });
  const candidates = [
    ...parameters.map((parameter) =>
      candidate(
        { kind: 'parameter', parameterId: parameter.parameterId },
        `Parameter: ${parameter.name}`
      )
    ),
    ...features.map((feature) =>
      candidate(
        { kind: 'suppression', featureId: feature.featureId },
        `Suppress: ${feature.name}`
      )
    ),
    ...bodies.map((body) =>
      candidate({ kind: 'body', bodyId: body.bodyId }, `Show: ${body.name}`)
    ),
    candidate({ kind: 'material' }, 'Material')
  ].filter((entry) => !used.has(entry.key));

  const cell = (row: ConfigurationRow, column: ConfigurationColumn) => {
    const title = columnTitle(column);
    const label = `${title}, ${row.name}`;
    switch (column.kind) {
      case 'parameter': {
        const key = `${row.id}/${configurationColumnKey(column)}`;
        return (
          <TextCell
            value={row.parameters[column.parameterId] ?? ''}
            label={label}
            readOnly={readOnly}
            expression
            // Another cell's reason stays with it.
            onGiveUp={() =>
              setRefused((now) => (now?.cell === key ? null : now))
            }
            onCommit={async (value) => {
              const reading = readTypedExpression(value);
              return run(
                () =>
                  reading.ok
                    ? actions!.setCell(row.id, column, reading.text)
                    : reading.reason,
                key
              );
            }}
          />
        );
      }
      case 'suppression':
        return (
          <input
            type="checkbox"
            aria-label={label}
            checked={row.suppressed[column.featureId] !== true}
            disabled={readOnly}
            onChange={(event) =>
              void run(() =>
                actions!.setCell(row.id, column, !event.target.checked)
              )
            }
          />
        );
      case 'body':
        return (
          <input
            type="checkbox"
            aria-label={label}
            checked={row.bodies[column.bodyId] === true}
            disabled={readOnly}
            onChange={(event) =>
              void run(() =>
                actions!.setCell(row.id, column, event.target.checked)
              )
            }
          />
        );
      case 'material':
        return (
          <select
            aria-label={label}
            value={materialValue(row.material)}
            disabled={readOnly}
            onChange={(event) =>
              void run(() =>
                actions!.setCell(
                  row.id,
                  column,
                  materialFrom(event.target.value)
                )
              )
            }
          >
            <option value="unit">None</option>
            {row.material?.kind === 'custom' && (
              <option value="custom">
                Custom ({row.material.densityKgPerM3} kg/m³)
              </option>
            )}
            {MATERIAL_DENSITY_PRESETS.map((preset) => (
              <option key={preset.id} value={`preset:${preset.id}`}>
                {preset.label}
              </option>
            ))}
          </select>
        );
    }
  };

  return (
    <div className="configuration-table param-section" ref={tableRef}>
      <div className="configuration-header">
        <h3 className="param-section-title">Configurations</h3>
        {actions && (
          <button
            type="button"
            className="icon-button"
            title="Remove configurations (the model keeps the active one)"
            aria-label="Remove configurations"
            onClick={() => void run(() => actions.remove())}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="configuration-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Configuration</th>
              {configurations.columns.map((column) => (
                <th scope="col" key={configurationColumnKey(column)}>
                  <span className="configuration-column-title">
                    {columnTitle(column)}
                    {actions && (
                      <button
                        type="button"
                        className="icon-button"
                        title={`Remove column ${columnTitle(column)}`}
                        aria-label={`Remove column ${columnTitle(column)}`}
                        onClick={() =>
                          void run(() => actions.deleteColumn(column))
                        }
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    )}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {configurations.rows.map((row) => {
              const active = row.id === configurations.activeRowId;
              const step = onExportRow ? (stepExport?.(row.id) ?? null) : null;
              const health = active ? undefined : healthViews?.get(row.id);
              return (
                <tr key={row.id} className={active ? 'active' : undefined}>
                  <th scope="row">
                    <span className="configuration-row-name">
                      {/* A finger's reach on touch: beside a 44px name
                          field, a tap meant for the 13px radio began a
                          rename. */}
                      <label className="configuration-pick">
                        <input
                          type="radio"
                          name="active-configuration"
                          aria-label={`Use ${row.name}`}
                          checked={active}
                          disabled={readOnly}
                          onChange={() =>
                            void run(() => actions!.activate(row.id))
                          }
                          // A click on the checked radio fires no change, yet
                          // while another row is still switching it is a new
                          // pick: it must overtake that switch, so the last
                          // click wins. With nothing pending it does nothing.
                          onClick={() => {
                            if (active)
                              void run(() => actions!.activate(row.id));
                          }}
                        />
                      </label>
                      <TextCell
                        value={row.name}
                        label={`Name of ${row.name}`}
                        readOnly={readOnly}
                        onCommit={(name) =>
                          run(() => actions!.renameRow(row.id, name))
                        }
                      />
                      {health ? (
                        <RowHealthIndicator
                          rowName={row.name}
                          view={health}
                          onReveal={onRevealRowIssue}
                        />
                      ) : (
                        // The active row has no health; its slot stays so
                        // every row's Export lines up.
                        healthViews && (
                          <span
                            className="configuration-health-slot"
                            aria-hidden="true"
                          />
                        )
                      )}
                      {onExportRow && (
                        <span className="configuration-export">
                          <Download size={13} aria-hidden="true" />
                          <select
                            // The download glyph is what shows; the select lies over
                            // it, unseen, and lists the formats.
                            title={`Export ${row.name}`}
                            aria-label={`Export ${row.name}`}
                            value=""
                            onFocus={() => {
                              closeExport(row.id);
                              if (onStepExportShown)
                                shownExports.current.set(
                                  row.id,
                                  onStepExportShown(row.id)
                                );
                            }}
                            onBlur={() => closeExport(row.id)}
                            onChange={(event) => {
                              const kind = event.target.value;
                              if (kind === 'step' || kind === 'mesh')
                                onExportRow(row.id, kind);
                            }}
                          >
                            <option value="">Export…</option>
                            <option
                              value="step"
                              disabled={Boolean(step?.unavailableReason)}
                              title={
                                step?.unavailableReason ??
                                step?.note ??
                                undefined
                              }
                            >
                              STEP
                            </option>
                            <option value="mesh">3MF, STL…</option>
                          </select>
                        </span>
                      )}
                      {actions && !active && (
                        <button
                          type="button"
                          className="icon-button"
                          title={`Delete ${row.name}`}
                          aria-label={`Delete ${row.name}`}
                          onClick={() =>
                            void run(() => actions.deleteRow(row.id))
                          }
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      )}
                    </span>
                  </th>
                  {configurations.columns.map((column) => (
                    <td key={configurationColumnKey(column)}>
                      {cell(row, column)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {issues.length > 0 && (
        <ul
          className="configuration-health-list"
          aria-label="Configuration problems"
        >
          {issues.map(({ row, view }) => {
            const Icon = HEALTH_ICONS[view.health.kind];
            const goTo = onRevealRowIssue ? revealLabel(view) : null;
            return (
              <li
                key={row.id}
                className={`configuration-health-issue is-${view.health.kind}`}
              >
                <Icon size={12} aria-hidden="true" />
                <span>{view.message}</span>
                {goTo && view.target && (
                  <button
                    type="button"
                    className="configuration-health-go"
                    onClick={() => onRevealRowIssue?.(view.target!.featureId)}
                  >
                    Go to {goTo}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {actions && (
        <div className="configuration-actions">
          <button
            type="button"
            className="secondary"
            onClick={() =>
              runAdd(configurations.rows.length, () =>
                actions.addRow(nextRowName(configurations))
              )
            }
          >
            <Plus size={13} aria-hidden="true" /> Add configuration
          </button>
          <select
            aria-label="Add column"
            value={adding}
            onChange={(event) => {
              const key = event.target.value;
              const candidate = candidates.find((entry) => entry.key === key);
              setAdding('');
              if (candidate)
                void run(() => actions.addColumn(candidate.column));
            }}
          >
            <option value="">Add column…</option>
            {candidates.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && (
        <p className="parameter-feedback error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
