import { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, RotateCw, X } from 'lucide-react';
import {
  ASSEMBLY_JOINT_DOFS,
  ASSEMBLY_JOINT_KINDS,
  jointAddError,
  solveAssembly,
  type AssemblyDofLimit,
  type AssemblyJointKind,
  type ProjectDocument
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  readTypedNumber
} from '../../lib/typedNumber';
import { useTypedRefusal } from '../typedRefusal';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  useAssemblyRuntime,
  type AssemblyFramePick,
  type AssemblyJointToolState
} from '../../lib/assembly/assemblyRuntime';
import { jointFromTool } from '../../lib/assembly/assemblyView';
import {
  defaultLimit,
  dofLabel,
  JOINT_KIND_META,
  suggestJointKind,
  unitSymbol
} from '../../lib/assembly/assemblyUi';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../../hooks/useMediaQuery';
import { JointKindIcon } from './JointKindIcon';
import { useAssemblyModel } from './useAssemblyModel';

export interface JointToolCardProps {
  document: ProjectDocument;
  /**
   * Drawn for touch (the compact sheet, U12): the picks are asked for with
   * a tap. A touch-only device says "Tap" without it; elsewhere "Click".
   */
  touch?: boolean;
}

/** How a card keeps the labels of its fields that hold text they refused. */
type ChangeRefused = (
  change: (labels: readonly string[]) => readonly string[]
) => void;

/** On the tool, not the card: Enter creates the joint from outside it. */
const changeRefusedLimits: ChangeRefused = (change) =>
  assemblyRuntime.updateJointTool({
    refusedLimits: change(getAssemblyRuntime().jointTool?.refusedLimits ?? [])
  });

/**
 * The Joint tool (AS02): pick the part that moves, then its target, choose
 * the type, and Create. The viewport fills the picks; this card shows them,
 * suggests a type from what was picked, and refuses a pair already joined.
 */
export function JointToolCard({ document, touch = false }: JointToolCardProps) {
  const tool = useAssemblyRuntime((s) => s.jointTool);
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  if (!tool) return null;
  return (
    <JointToolForm
      document={document}
      tool={tool}
      pickVerb={touch || touchOnly ? 'Tap' : 'Click'}
    />
  );
}

function JointToolForm({
  document,
  tool,
  pickVerb
}: {
  document: ProjectDocument;
  tool: AssemblyJointToolState;
  /** How a pick is made on this device: a tap or a click. */
  pickVerb: 'Tap' | 'Click';
}) {
  const model = useAssemblyModel(document);
  const set = document.assembly;
  // Until a type is chosen by hand, the picks choose it.
  const [chosen, setChosen] = useState(false);
  const suggested =
    tool.child && tool.parent
      ? suggestJointKind(tool.child.source.kind, tool.parent.source.kind)
      : null;
  useEffect(() => {
    if (!chosen && suggested && suggested !== tool.kind)
      assemblyRuntime.updateJointTool({ kind: suggested, limits: undefined });
  }, [chosen, suggested, tool.kind]);

  const asBuilt = useMemo(() => {
    if (!set || !model || tool.step !== 'review') return false;
    return (
      jointFromTool(
        solveAssembly(set, undefined, undefined, model.staleComponents),
        tool,
        'preview',
        'preview'
      )?.asBuilt ?? false
    );
  }, [model, set, tool]);
  const refusal =
    set && tool.child && tool.parent
      ? model?.staleComponents.has(tool.parent.componentId) ||
        model?.staleComponents.has(tool.child.componentId)
        ? 'A picked part has a stale source. Re-pick a live part.'
        : jointAddError(set, tool.parent.componentId, tool.child.componentId)
      : null;
  // Its field shows what was typed, not the number Create would save.
  const refusedLimit = tool.refusedLimits?.[0];
  const canCreate = tool.step === 'review' && refusal === null && !refusedLimit;
  const units = ASSEMBLY_JOINT_DOFS[tool.kind];
  const componentName = (pick: AssemblyFramePick | null) =>
    pick
      ? (set?.components.find((c) => c.id === pick.componentId)?.name ??
        'A component')
      : null;

  const setLimit = (dof: number, limit: AssemblyDofLimit | null) =>
    assemblyRuntime.updateJointTool({
      limits: units.map((_, i) =>
        i === dof ? limit : (tool.limits?.[i] ?? null)
      )
    });

  const step = (
    end: 'child' | 'parent',
    index: number,
    title: string,
    prompt: string
  ) => {
    const pick = tool[end];
    const active = tool.step === end;
    return (
      <li
        className={`assembly-step${active ? ' is-active' : ''}${pick ? ' is-done' : ''}`}
        aria-current={active ? 'step' : undefined}
        // Where focus goes when the tool opens (AssemblyPanel).
        tabIndex={-1}
      >
        <span className="assembly-step-index">{index}</span>
        <span className="assembly-step-text">
          <span className="assembly-step-title">{title}</span>
          <span className="assembly-muted">
            {pick ? `${componentName(pick)} · ${pick.source.label}` : prompt}
          </span>
        </span>
        {pick ? (
          <button
            type="button"
            className="assembly-row-text-action"
            onClick={() => assemblyRuntime.repickJointEnd(end)}
          >
            Re-pick
          </button>
        ) : null}
      </li>
    );
  };

  return (
    <section className="assembly-joint-tool" aria-label="Add joint">
      <header className="assembly-joint-tool-header">
        <h2 className="assembly-panel-title">Add joint</h2>
        <button
          type="button"
          className="assembly-icon-button"
          aria-label="Close the joint tool"
          title="Cancel (Esc)"
          onClick={() => assemblyRuntime.closeJointTool()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <ol className="assembly-steps">
        {step(
          'child',
          1,
          'Moving part',
          `${pickVerb} a hole, face or edge on the part that moves.`
        )}
        {step(
          'parent',
          2,
          'Target',
          `${pickVerb} where it attaches on another part.`
        )}
      </ol>
      {tool.step !== 'review' ? (
        <label className="assembly-configuration assembly-pick-part">
          <span>Part to pick</span>
          <select
            value={tool.pickComponentId ?? ''}
            onChange={(event) => {
              const id = event.currentTarget.value || null;
              assemblyRuntime.selectComponent(id);
              assemblyRuntime.updateJointTool({ pickComponentId: id });
            }}
          >
            <option value="">Any part in the view</option>
            {set?.components.map((component) => (
              <option
                key={component.id}
                value={component.id}
                disabled={
                  model?.staleComponents.has(component.id) ||
                  (tool.step === 'parent' &&
                    component.id === tool.child?.componentId)
                }
              >
                {component.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="assembly-kind-grid" role="group" aria-label="Joint type">
        {ASSEMBLY_JOINT_KINDS.map((kind: AssemblyJointKind) => (
          <button
            key={kind}
            type="button"
            className={`assembly-kind-option${tool.kind === kind ? ' is-active' : ''}`}
            aria-pressed={tool.kind === kind}
            title={JOINT_KIND_META[kind].hint}
            onClick={() => {
              setChosen(true);
              if (kind !== tool.kind)
                assemblyRuntime.updateJointTool({ kind, limits: undefined });
            }}
          >
            <JointKindIcon kind={kind} />
            <span className="assembly-kind-text">
              <span className="assembly-kind-label">
                {JOINT_KIND_META[kind].label}
              </span>
              <span className="assembly-kind-hint">
                {JOINT_KIND_META[kind].hint}
              </span>
            </span>
            {suggested === kind ? (
              <span className="assembly-kind-suggested">Suggested</span>
            ) : null}
          </button>
        ))}
      </div>

      {tool.step === 'review' ? (
        asBuilt ? (
          <p className="assembly-notice">
            Already aligned. This pose becomes 0.
          </p>
        ) : (
          <div className="assembly-tool-row">
            <button
              type="button"
              className="secondary"
              aria-pressed={tool.flip}
              onClick={() =>
                assemblyRuntime.updateJointTool({ flip: !tool.flip })
              }
            >
              <ArrowDownUp size={13} aria-hidden="true" />
              Flip
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                assemblyRuntime.updateJointTool({
                  quarterTurns: (tool.quarterTurns + 1) % 4
                })
              }
            >
              <RotateCw size={13} aria-hidden="true" />
              Rotate 90°
            </button>
          </div>
        )
      ) : null}

      {units.length > 0 ? (
        <details className="assembly-tool-limits">
          <summary>
            Limits <span className="assembly-muted">(optional)</span>
          </summary>
          {units.map((unit, dof) => {
            const limit = tool.limits?.[dof] ?? null;
            const label = dofLabel(tool.kind, dof);
            return (
              <div className="assembly-limit" key={dof}>
                <label className="assembly-check">
                  <input
                    type="checkbox"
                    checked={limit !== null}
                    onChange={(event) =>
                      setLimit(
                        dof,
                        event.currentTarget.checked
                          ? defaultLimit(unit, 0, document.units)
                          : null
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
                {limit ? (
                  <span className="assembly-limit-range">
                    <LimitInput
                      label={`${label} minimum`}
                      value={limit.min}
                      onRefused={changeRefusedLimits}
                      onChange={(min) =>
                        setLimit(dof, { min, max: Math.max(min, limit.max) })
                      }
                    />
                    <span className="assembly-muted">to</span>
                    <LimitInput
                      label={`${label} maximum`}
                      value={limit.max}
                      onRefused={changeRefusedLimits}
                      onChange={(max) =>
                        setLimit(dof, { min: Math.min(max, limit.min), max })
                      }
                    />
                    <span className="assembly-unit">
                      {unitSymbol(unit, document.units)}
                    </span>
                  </span>
                ) : null}
              </div>
            );
          })}
        </details>
      ) : null}

      <label className="assembly-check">
        <input
          type="checkbox"
          checked={tool.preview}
          onChange={(event) =>
            assemblyRuntime.updateJointTool({
              preview: event.currentTarget.checked
            })
          }
        />
        <span>Preview motion</span>
      </label>

      {refusal ? (
        <p className="form-error" role="alert">
          {refusal}
        </p>
      ) : null}

      <div className="assembly-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => assemblyRuntime.closeJointTool()}
        >
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={!canCreate}
          title={
            refusedLimit ? `Correct “${refusedLimit}” first` : 'Create (Enter)'
          }
          onClick={() => assemblyRuntime.createJoint()}
        >
          Create
        </button>
      </div>
    </section>
  );
}

/**
 * One end of a joint's range, here and in Make it move. Text it cannot read
 * stays in the field with the reason, and the card hears of it: its Create
 * would otherwise save the number from before, which nothing shows.
 */
export function LimitInput({
  label,
  value,
  onChange,
  onRefused
}: {
  label: string;
  value: number;
  onChange(value: number): void;
  /** Stable: a change of it reports the field again. */
  onRefused: ChangeRefused;
}) {
  const [draft, setDraft] = useState(String(value));
  const refusal = useTypedRefusal();
  const { refuse } = refusal;
  const refused = refusal.reason !== null;
  useEffect(() => {
    if (!refused) return;
    onRefused((labels) => [...labels, label]);
    return () =>
      onRefused((labels) => labels.filter((other) => other !== label));
  }, [refused, label, onRefused]);
  useEffect(() => {
    setDraft(String(value));
    refuse(null);
  }, [value, refuse]);
  const commit = () => {
    // Emptied, the field goes back to what it held.
    const typed = draft.trim() === '' ? null : readTypedNumber(draft);
    if (typed && !typed.ok) {
      refusal.refuse(typed.reason);
      return;
    }
    refusal.refuse(null);
    setDraft(String(typed?.value ?? value));
    if (typed && typed.value !== value) onChange(typed.value);
  };
  return (
    <span className="assembly-number">
      <input
        type="text"
        inputMode={numberKeyboard({})}
        {...EXPRESSION_FIELD_PROPS}
        {...refusal.inputProps}
        aria-label={label}
        value={draft}
        onChange={(event) => {
          refusal.refuse(null);
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape' && refusal.reason !== null) {
            // The first Escape gives the entry up; the next one is the card's.
            event.preventDefault();
            event.stopPropagation();
            refusal.refuse(null);
            setDraft(String(value));
          }
        }}
      />
      {refusal.note}
    </span>
  );
}
