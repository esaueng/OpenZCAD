import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import {
  Link2,
  Pause,
  PencilLine,
  Pin,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
  X
} from 'lucide-react';
import { commandFactories } from '@openzcad/command-system';
import {
  findBodyNode,
  listNodesByKind,
  type AssemblyBomRowPart
} from '@openzcad/document-core';
import {
  ownEntry,
  ASSEMBLY_JOINT_DOFS,
  MAX_ASSEMBLY_MAGNITUDE,
  MAX_ASSEMBLY_NAME_LENGTH,
  coupledJointLimits,
  couplingsOfJoint,
  createId,
  screwOfCoupling,
  type AssemblyComponent,
  type AssemblyCoupling,
  type AssemblyDofLimit,
  type AssemblyDofUnit,
  type AssemblyJoint,
  type AssemblySet,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  readTypedNumber
} from '../../lib/typedNumber';
import { NumberInput } from '../forms/NumberInput';
import { useTypedRefusal } from '../typedRefusal';
import {
  removeAssemblyComponent,
  toggleComponentGrounded,
  toggleJointPlayback,
  type AssemblyExecute
} from '../../lib/assembly/assembleWorkspace';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  useAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import type { AssemblyViewModel } from '../../lib/assembly/assemblyView';
import type { AssemblyUnavailablePart } from '../../lib/assembly/componentRows';
import { describeRowHealth } from '../../lib/configurationRowHealthWords';
import { gearCouplingMismatch } from '../../lib/assembly/gearCouplingCheck';
import {
  assemblyLengthScale,
  defaultLimit,
  dofLabel,
  JOINT_KIND_META,
  nextPositionName,
  setAnimatePrefs,
  sliderRange,
  sliderTrack,
  sliderTrackPosition,
  sliderTrackValue,
  sweepUnavailableReason,
  unitSymbol,
  unsolvedReasonText,
  useAnimatePrefs,
  viewDragDofChoices
} from '../../lib/assembly/assemblyUi';
import { formatStudyTime } from '../../lib/assembly/motionStudy';
import { AssemblyNameField } from './AssemblyNameField';
import { PlaybackControl } from './PlaybackControl';
import { gearMeshCardContext } from './gearMeshEntry';
import { JointCouplingEditor } from './JointCouplingEditor';
import { couplingTargets } from '../../lib/assembly/jointCoupling';
import {
  applyPositionLoopRefusal,
  drivenBlock,
  loopJointNote,
  loopStudyPose,
  savePositionLoopRefusal
} from '../../lib/assembly/loopDrive';

export interface AssemblyDetailsProps {
  document: ProjectDocument;
  execute: AssemblyExecute;
  onStatus(message: string): void;
  model: AssemblyViewModel;
}

function NumberField({
  value,
  label,
  unit,
  lengthUnit,
  disabled = false,
  holdDraft = false,
  onEdit,
  onCommit
}: {
  value: number;
  label: string;
  unit?: AssemblyDofUnit;
  lengthUnit?: UnitSystem;
  disabled?: boolean;
  /**
   * Frames are replacing the value (an Animate sweep plays): a draft typed
   * now is kept over them until it commits or is abandoned (#2957).
   */
  holdDraft?: boolean;
  /** The user typed into it. */
  onEdit?(): void;
  /** `duringSweep`: the value was typed while an Animate sweep played. */
  onCommit(value: number, duringSweep: boolean): void;
}) {
  const shown = Number((Math.round(value * 1000) / 1000).toString());
  const [draft, setDraft] = useState(String(shown));
  // Whether the draft holds something typed and not yet committed. Only
  // that is ever committed: comparing the draft with `shown` is not enough,
  // because a new value from outside (a scrub moving a study's playhead)
  // renders before the draft catches up, and the field's blur in between
  // would key its stale text there (#2087).
  const edited = useRef(false);
  // Whether that draft was typed while frames were replacing the value,
  // so a frame (or the sweep ending) does not replace it (#2957).
  const held = useRef(false);
  const refusal = useTypedRefusal();
  const { refuse } = refusal;
  useEffect(() => {
    if (edited.current && held.current) return;
    // A value from outside replaces whatever was typed over the old one.
    edited.current = false;
    held.current = false;
    setDraft(String(shown));
    refuse(null);
  }, [shown, refuse]);
  const commit = (leaving = false) => {
    if (!edited.current) return;
    // A refused draft is still the user's: it stays in the field until it is
    // corrected or given up. Left during a sweep, it is given up: the field
    // goes back to showing the frames.
    const typed = draft.trim() === '' ? null : readTypedNumber(draft);
    if (typed && !typed.ok && !(leaving && held.current)) {
      refuse(typed.reason);
      return;
    }
    refuse(null);
    edited.current = false;
    const duringSweep = held.current;
    held.current = false;
    // Typed over a sweep, the shown value is only the frame it reached, so
    // a draft that happens to match it is still the value to save.
    if (typed?.ok && (duringSweep || typed.value !== shown))
      onCommit(typed.value, duringSweep);
    // A refused value (AS09: a loop that cannot reach it) leaves the shown
    // value unchanged, so put it back; an accepted one re-renders over it.
    setDraft(String(shown));
  };
  return (
    // As wide as the value it shows, sign and every decimal (#2312).
    <span
      className="assembly-number assembly-number-fit"
      style={
        { '--assembly-number-chars': String(shown).length } as CSSProperties
      }
    >
      <input
        type="text"
        inputMode={numberKeyboard({})}
        {...EXPRESSION_FIELD_PROPS}
        {...refusal.inputProps}
        aria-label={label}
        value={draft}
        disabled={disabled}
        onChange={(event) => {
          // Once typed over a sweep, the draft stays so until it commits or
          // is replaced, however many keystrokes come after the sweep ends.
          held.current = (edited.current && held.current) || holdDraft;
          edited.current = true;
          refuse(null);
          setDraft(event.target.value);
          onEdit?.();
        }}
        onBlur={() => commit(true)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape' && refusal.reason !== null) {
            event.preventDefault();
            event.stopPropagation();
            edited.current = false;
            held.current = false;
            refuse(null);
            setDraft(String(shown));
          }
        }}
      />
      {unit ? (
        <span className="assembly-unit">{unitSymbol(unit, lengthUnit)}</span>
      ) : null}
      {refusal.note}
    </span>
  );
}

const AXES = ['x', 'y', 'z'] as const;

/** Where a free part stands, typed as X, Y and Z and set together. */
function PlacementForm({
  name,
  unit,
  translation: { x, y, z },
  onPlace
}: {
  name: string;
  unit: string;
  translation: Record<(typeof AXES)[number], number>;
  onPlace(translation: Record<(typeof AXES)[number], number>): void;
}) {
  const [draft, setDraft] = useState({
    x: String(x),
    y: String(y),
    z: String(z)
  });
  const refusal = useTypedRefusal();
  const [refusedAxis, setRefusedAxis] = useState<string | null>(null);
  const { refuse } = refusal;
  // Undo or an outside placement edit puts the fields back to where the
  // part is, without removing the focused field or the submit button.
  useEffect(() => {
    setDraft({ x: String(x), y: String(y), z: String(z) });
    refuse(null);
  }, [x, y, z, refuse]);
  return (
    <form
      className="assembly-placement"
      aria-label={`Placement of ${name}`}
      onSubmit={(event) => {
        event.preventDefault();
        const next = { x, y, z };
        for (const axis of AXES) {
          const typed = readTypedNumber(draft[axis]);
          if (typed.ok && Math.abs(typed.value) <= MAX_ASSEMBLY_MAGNITUDE) {
            next[axis] = typed.value;
            continue;
          }
          setRefusedAxis(axis);
          refuse(
            `${axis.toUpperCase()}: ${
              typed.ok
                ? `at most ${MAX_ASSEMBLY_MAGNITUDE} ${unit} either way.`
                : typed.reason
            }`
          );
          return;
        }
        refuse(null);
        onPlace(next);
      }}
    >
      <p className="assembly-muted">Placement ({unit})</p>
      <div className="assembly-placement-fields">
        {AXES.map((axis) => (
          <label key={axis} className="assembly-number">
            <span>{axis.toUpperCase()}</span>
            <NumberInput
              {...(refusedAxis === axis ? refusal.inputProps : {})}
              name={axis}
              value={draft[axis]}
              onText={(text) => {
                refuse(null);
                setDraft((current) => ({ ...current, [axis]: text }));
              }}
            />
          </label>
        ))}
      </div>
      {refusal.note}
      <button type="submit" className="assembly-link-button">
        Set placement
      </button>
    </form>
  );
}

/**
 * A coupling in a few words. A gear pair: "0.5 turns per turn, the other
 * way" for two gears, "12.57 mm per turn" for a rack and its pinion. AS08:
 * "screw, 2 mm lead, right-hand" for a screw, and a ratio set by hand as it
 * was typed, "-0.1 mm per °".
 */
export function couplingSummary(
  set: Pick<AssemblySet, 'joints'>,
  coupling: AssemblyCoupling,
  lengthUnit: UnitSystem = 'mm'
): string {
  const length = unitSymbol('mm', lengthUnit);
  const unitOf = (end: AssemblyCoupling['driver']) => {
    const found = set.joints.find((j) => j.id === end.jointId);
    return found ? ASSEMBLY_JOINT_DOFS[found.kind][end.dof] : undefined;
  };
  const from = unitOf(coupling.driver);
  const to = unitOf(coupling.driven);
  const size = Math.abs(coupling.ratio);
  const number = (value: number) => String(Number(value.toFixed(4)));
  const screw = screwOfCoupling(set, coupling);
  if (screw)
    return `screw, ${number(screw.lead)} ${length} lead, ${screw.hand}-hand`;
  // A ratio set by hand (AS08) reads as it was typed: signed, in the units
  // the form showed beside it, to six significant digits.
  if (!coupling.gears && from && to)
    return `${String(Number(coupling.ratio.toPrecision(6)))} ${unitSymbol(
      to,
      lengthUnit
    )} per ${unitSymbol(from, lengthUnit)}`;
  if (from === 'deg' && to === 'deg')
    return `${number(size)} turns per turn, ${
      coupling.ratio < 0 ? 'the other way' : 'the same way'
    }`;
  if (from === 'deg' && to === 'mm')
    return `${number(size * 360)} ${length} per turn`;
  if (from === 'mm' && to === 'deg')
    return `${number(360 / size)} ${length} per turn`;
  if (from === 'mm' && to === 'mm')
    return `${number(size)} ${length} per ${length}, ${
      coupling.ratio < 0 ? 'the other way' : 'the same way'
    }`;
  return `ratio ${number(size)}`;
}

/**
 * A selected joint, opened under its row (AS02/AS06): one line per value
 * (slider and number), its limits, Animate and saved positions. Dragging
 * and playback move parts without adding history; a released value or a
 * limit is one undo step.
 */
export function JointDetails({
  document,
  execute,
  onStatus,
  model,
  joint,
  onDelete,
  onRename
}: AssemblyDetailsProps & {
  joint: AssemblyJoint;
  /** Deletes this joint (the panel announces it, with Undo). */
  onDelete?(): void;
  /** Renames it in its row: touch's way to the row's double-click. */
  onRename?(): void;
}) {
  const playback = useAssemblyRuntime((s) => s.playback);
  const studyId = useAssemblyRuntime((s) => s.selectedStudyId);
  const studyTimeS = useAssemblyRuntime((s) => s.studyTimeS);
  const study = studyId
    ? model.set.studies.find((candidate) => candidate.id === studyId)
    : undefined;
  const prefs = useAnimatePrefs();
  const app = { document, execute, onStatus };
  const lengthUnit = document.units;
  const lengthScale = assemblyLengthScale(lengthUnit);
  const units = ASSEMBLY_JOINT_DOFS[joint.kind];
  const values = model.solution.values.get(joint.id) ?? joint.values;
  const unsolved = model.solution.unsolved.get(joint.id) ?? null;
  // AS09: a solved loop's closing joint drives the loop like any other of
  // its joints (slice 3); it is still not dragged in the viewport, whose
  // drag picks the joint above a part.
  const closesLoop = model.loops.solved.has(joint.id);
  const loopNotice = useAssemblyRuntime((s) => s.loopNotice);
  // #2379: which of a ball's turns a drag in the view moves.
  const dragChoices = viewDragDofChoices(joint.kind);
  const dragDof = useAssemblyRuntime((s) => s.dragDofs.get(joint.id) ?? 0);
  // A joint coupled to the loop from outside it is no joint of the loop,
  // but its own refused value is still its notice (AS09 slice 4).
  const notice =
    loopNotice &&
    (loopNotice.joints.includes(joint.id) ||
      loopNotice.driver?.jointId === joint.id)
      ? loopNotice
      : null;
  // AS09: locked, or open (over-constrained or not closing), as it stands.
  const loopNote = loopJointNote(model.loops, joint.id);
  const lockedLoop = loopNote?.kind === 'locked';
  // Per motion: a joint coupled to a loop from outside it (AS09 slice 4)
  // has motions the loop does not move.
  const lockedDof = (dof: number) =>
    loopJointNote(model.loops, joint.id, dof)?.kind === 'locked';
  // A joint of a loop the solver drives: a sweep sets one motion, which
  // would open the loop, so it is not swept (a motion study keys one of
  // its motions and closes the rest, AS09 slice 4).
  const inSolvedLoop = drivenBlock(model.loops, joint.id) !== null;
  const playing = playback?.kind === 'joint' && playback.jointId === joint.id;
  const couplings = couplingsOfJoint(model.set, joint.id);
  // AS08: the inline form that couples this joint, or edits one coupling.
  const [couplingForm, setCouplingForm] = useState<
    null | { mode: 'new' } | { mode: 'edit'; couplingId: string }
  >(null);
  const editedCoupling =
    couplingForm?.mode === 'edit'
      ? couplings.find((c) => c.id === couplingForm.couplingId)
      : undefined;
  const canCouple =
    joint.kind !== 'ball' &&
    units.length > 0 &&
    unsolved === null &&
    couplingTargets(model.set, joint, model.graphUnsolved).length > 0;
  // Read the gears only for a joint that is coupled.
  const coupled = couplings.length > 0;
  const gears = useMemo(
    () => (coupled ? gearMeshCardContext(document) : null),
    [coupled, document]
  );
  // What it can really travel: its own limits and those of its mates.
  const sweepReason = sweepUnavailableReason({
    kind: joint.kind,
    limits: coupledJointLimits(model.set, joint)
  });

  const preview = (
    dof: number,
    value: number,
    mode: 'gesture' | 'typed' = 'gesture',
    /** Typed while a sweep played, which may have ended since. */
    duringSweep = false
  ) => {
    // A sweep's frame is never an edit: the edit that ends it, or a value
    // typed over it that commits after a `once` sweep left its last frame
    // showing, starts from where the joint's other motions rest (or, with
    // a study open, from the study's pose), not from where the sweep
    // showed them (#2957).
    const sweepEnded = playback?.kind === 'joint' || duringSweep;
    // With a study open the value is keyed at the playhead, so the joint's
    // other motions start from the pose the study shows there (its loops
    // closed, as the timeline shows it), not from the displayed values: a
    // key a limit holds short (#2958) is no edit, and writing it back would
    // key it.
    const studyPose = study
      ? loopStudyPose(
          model.set,
          study,
          Math.min(getAssemblyRuntime().studyTimeS, study.durationS)
        )
      : null;
    // A slider step taken while a study plays pauses it where it shows, as
    // typing does (#2835), and builds on the study's pose there, so the
    // step is keyed at the time it was taken and every other part stays
    // where the study shows it. Ending playback as an edit would start
    // from rest, and the timeline would show the study's pose over the
    // step before its key-up commits it (#2985). A gesture is never
    // refused outright (AS09), so pausing first changes nothing a refusal
    // should have left alone.
    const pausesStudy =
      mode === 'gesture' &&
      studyPose !== null &&
      getAssemblyRuntime().playback?.kind === 'study';
    if (pausesStudy)
      assemblyRuntime.pauseStudyForEdit(
        studyPose.overrides,
        studyPose.drivers,
        studyPose.notice
      );
    // The edit stops playback only once it is accepted: a typed value a
    // closed loop refuses leaves a running sweep and its pose alone (#2876).
    const endPlayback = !pausesStudy && (playback !== null || duringSweep);
    const held = studyPose
      ? (studyPose.overrides.get(joint.id) ?? joint.values)
      : sweepEnded
        ? joint.values
        : values;
    const next = [...held];
    next[dof] = value;
    return assemblyRuntime.setOverride(joint.id, next, dof, mode, {
      endPlayback
    });
  };
  const commit = () => assemblyRuntime.commitOverrides();
  // A slider saves only a value it changed. Taking and leaving focus (a
  // Tab's key-up, a blur) or a press that moves nothing is no edit: the
  // edit layer may then hold an Animate sweep's frame, or a `once` sweep's
  // last one, which is never saved as the joint's rest pose (#2992).
  const sliderChanged = useRef(false);
  const commitSlider = () => {
    if (!sliderChanged.current) return;
    sliderChanged.current = false;
    commit();
  };

  const setLimits = (limits: (AssemblyDofLimit | null)[]) =>
    execute(
      commandFactories.updateAssemblyJoint(
        { jointId: joint.id, limits },
        'Set joint limits'
      )
    );

  return (
    <div
      id={`assembly-details-${joint.id}`}
      className="assembly-details"
      aria-label={`${joint.name} details`}
    >
      <p className="assembly-details-kind">
        {JOINT_KIND_META[joint.kind].label} ·{' '}
        {JOINT_KIND_META[joint.kind].hint.toLowerCase()}. Drag the moving part
        in the view
        {dragChoices ? ` to set ${dofLabel(joint.kind, dragDof)}` : ''}, or set
        a value here.
      </p>
      {dragChoices ? (
        <div className="assembly-drag-choice">
          <span className="assembly-muted">Drag turns</span>
          <span
            className="assembly-segmented oz-segmented"
            role="group"
            aria-label="Drag in the view sets"
          >
            {dragChoices.map((dof) => {
              const label = dofLabel(joint.kind, dof);
              const active = dof === dragDof;
              return (
                <button
                  key={dof}
                  type="button"
                  className={active ? 'oz-segment is-active' : 'oz-segment'}
                  aria-pressed={active}
                  aria-label={label}
                  title={`Drag in the view sets ${label}`}
                  onClick={() => assemblyRuntime.setDragDof(joint.id, dof)}
                >
                  {label.replace(/^Turn /, '')}
                </button>
              );
            })}
          </span>
        </div>
      ) : null}
      {unsolved ? (
        <p className="assembly-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>Can’t move: {unsolvedReasonText(unsolved)}.</span>
        </p>
      ) : null}
      {closesLoop && !lockedLoop ? (
        <p className="assembly-recording" role="note">
          <span>Closes a loop: setting it moves the whole loop.</span>
        </p>
      ) : null}
      {loopNote && loopNote.message !== notice?.message ? (
        loopNote.warning ? (
          <p className="assembly-banner" role="status">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{loopNote.message}</span>
          </p>
        ) : (
          <p className="assembly-recording" role="note">
            <span>{loopNote.message}</span>
          </p>
        )
      ) : null}
      {notice ? (
        <p className="assembly-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{notice.message}</span>
        </p>
      ) : null}
      {study ? (
        // With a study open, a value set here becomes a key at the playhead
        // (the timeline's pose sink), not the rest pose: never silently.
        <p className="assembly-recording" role="note">
          <span className="motion-recording-dot" aria-hidden="true" />
          <span>
            Recording into {study.name}: values key at{' '}
            {formatStudyTime(Math.min(studyTimeS, study.durationS))} s. Close
            the animation to edit the rest pose.
          </span>
        </p>
      ) : null}

      {units.map((unit, dof) => {
        const value = values[dof] ?? 0;
        const range = sliderRange(unit, joint.limits[dof], value, lengthUnit);
        const step = unit === 'deg' ? 0.5 : lengthScale.step;
        // Whole steps to either end, so Home and End reach the limits (#2180).
        const track = sliderTrack(range, step);
        const label = dofLabel(joint.kind, dof);
        const limit = joint.limits[dof] ?? null;
        const withLimit = (next: AssemblyDofLimit | null) =>
          setLimits(
            units.map((_, i) => (i === dof ? next : (joint.limits[i] ?? null)))
          );
        return (
          <div className="assembly-dof-block" key={dof}>
            <div className="assembly-dof">
              <span className="assembly-dof-label">{label}</span>
              <input
                type="range"
                className="assembly-slider"
                aria-label={`${label} slider`}
                min={track.min}
                max={track.max}
                step={track.step}
                value={sliderTrackPosition(value, range, track)}
                disabled={unsolved !== null || lockedDof(dof)}
                onChange={(event) => {
                  sliderChanged.current = true;
                  preview(
                    dof,
                    sliderTrackValue(
                      Number(event.currentTarget.value),
                      range,
                      track
                    )
                  );
                }}
                onPointerUp={commitSlider}
                onKeyUp={commitSlider}
                onBlur={commitSlider}
              />
              <NumberField
                value={value}
                unit={unit}
                lengthUnit={lengthUnit}
                label={label}
                disabled={lockedDof(dof)}
                // Typing pauses a playing study where it shows, so the
                // value is keyed at the time it was typed at, not wherever
                // the clock has run on to by the time it commits (#2835).
                onEdit={() => assemblyRuntime.pauseStudy()}
                // An Animate sweep plays on while a value is typed: the
                // draft is kept over its frames, and committing it stops
                // the sweep (#2957).
                holdDraft={playback?.kind === 'joint'}
                onCommit={(next, duringSweep) => {
                  // A value a closed loop refused saves nothing (AS09).
                  if (preview(dof, next, 'typed', duringSweep)) commit();
                }}
              />
            </div>
            <div className="assembly-limit">
              <label className="assembly-check">
                <input
                  type="checkbox"
                  checked={limit !== null}
                  onChange={(event) =>
                    withLimit(
                      event.currentTarget.checked
                        ? defaultLimit(unit, value, lengthUnit)
                        : null
                    )
                  }
                />
                <span>Limit</span>
              </label>
              {limit ? (
                <span className="assembly-limit-range">
                  <NumberField
                    value={limit.min}
                    label={`${label} minimum`}
                    onCommit={(min) =>
                      min <= limit.max
                        ? withLimit({ min, max: limit.max })
                        : onStatus(
                            'The minimum must be at or below the maximum.'
                          )
                    }
                  />
                  <span className="assembly-muted">to</span>
                  <NumberField
                    value={limit.max}
                    unit={unit}
                    lengthUnit={lengthUnit}
                    label={`${label} maximum`}
                    onCommit={(max) =>
                      max >= limit.min
                        ? withLimit({ min: limit.min, max })
                        : onStatus(
                            'The maximum must be at or above the minimum.'
                          )
                    }
                  />
                </span>
              ) : (
                <span className="assembly-muted">Moves freely</span>
              )}
            </div>
          </div>
        );
      })}

      {couplings.map((coupling) => {
        const stale = gears ? gearCouplingMismatch(gears, coupling) : null;
        return stale ? (
          <p className="assembly-banner" role="status" key={coupling.id}>
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{stale}</span>
          </p>
        ) : null;
      })}

      {couplings.map((coupling) => {
        const otherId =
          coupling.driver.jointId === joint.id
            ? coupling.driven.jointId
            : coupling.driver.jointId;
        const other = model.set.joints.find((j) => j.id === otherId);
        return (
          <p className="assembly-coupling" key={coupling.id}>
            <Link2 size={13} aria-hidden="true" />
            <span>
              {coupling.name}: moves with {other?.name ?? 'another joint'} ·{' '}
              {couplingSummary(model.set, coupling, lengthUnit)}
            </span>
            {coupling.gears ? null : (
              <button
                type="button"
                className="assembly-link-button"
                aria-label={`Edit ${coupling.name}`}
                title="Change the ratio; the joints keep their saved pose"
                onClick={() =>
                  setCouplingForm({ mode: 'edit', couplingId: coupling.id })
                }
              >
                Edit
              </button>
            )}
            <button
              type="button"
              className="assembly-link-button"
              aria-label={`Remove ${coupling.name}`}
              title="The joints stay; they stop moving together"
              onClick={() =>
                execute(
                  commandFactories.deleteAssemblyCoupling({
                    couplingId: coupling.id
                  })
                )
              }
            >
              Remove
            </button>
          </p>
        );
      })}

      {couplingForm && (couplingForm.mode === 'new' || editedCoupling) ? (
        <JointCouplingEditor
          key={couplingForm.mode === 'edit' ? couplingForm.couplingId : 'new'}
          set={model.set}
          unsolved={model.graphUnsolved}
          joint={joint}
          {...(editedCoupling ? { coupling: editedCoupling } : {})}
          lengthUnit={lengthUnit}
          onApply={(command, done) => {
            if (!execute(command)) return false;
            setCouplingForm(null);
            onStatus(done);
            return true;
          }}
          onCancel={() => setCouplingForm(null)}
        />
      ) : canCouple ? (
        <button
          type="button"
          className="assembly-link-button"
          title="Make another joint move with this one: by a ratio, or as a screw"
          onClick={() => setCouplingForm({ mode: 'new' })}
        >
          <Link2 size={12} aria-hidden="true" />
          Couple with another joint
        </button>
      ) : null}

      {units.length > 0 ? (
        <div className="assembly-animate" role="group" aria-label="Animate">
          <button
            type="button"
            className="secondary assembly-play"
            disabled={
              !playing &&
              (sweepReason !== null || unsolved !== null || inSolvedLoop)
            }
            title={
              inSolvedLoop
                ? 'A joint of a closed loop is moved by hand for now.'
                : (sweepReason ?? undefined)
            }
            onClick={() =>
              playing
                ? assemblyRuntime.stop()
                : toggleJointPlayback(app, joint.id)
            }
          >
            {playing ? (
              <Pause size={13} aria-hidden="true" />
            ) : (
              <Play size={13} aria-hidden="true" />
            )}
            {playing ? 'Pause' : 'Play'}
          </button>
          <PlaybackControl
            mode={prefs.mode}
            onModeChange={(mode) => setAnimatePrefs({ mode })}
            sweepS={prefs.sweepS}
            onSweepChange={(sweepS) => setAnimatePrefs({ sweepS })}
          />
        </div>
      ) : null}
      {sweepReason && units.length > 0 ? (
        <p className="assembly-muted">{sweepReason}</p>
      ) : null}

      {onDelete || onRename ? (
        <div className="assembly-detail-actions">
          {onRename ? (
            <button
              type="button"
              className="assembly-link-button"
              onClick={onRename}
            >
              <PencilLine size={12} aria-hidden="true" />
              Rename joint
            </button>
          ) : null}
          {onDelete ? (
            <button
              type="button"
              className="assembly-link-button is-danger"
              title="Delete this joint (Delete). Undo brings it back."
              onClick={onDelete}
            >
              <Trash2 size={12} aria-hidden="true" />
              Delete joint
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * F06 (#2463): why a part pinned to a failed row is not shown, in the
 * configuration table's words ("Large: sketch Boss can't be solved — …").
 */
export function unavailablePartMessage(
  document: ProjectDocument,
  { rowName, failure }: AssemblyUnavailablePart
): string {
  return describeRowHealth(listNodesByKind(document, 'feature'), rowName, {
    kind: 'failed',
    failure
  });
}

/** A failed row's detail without the row's name it leads with. */
function unavailableDetail(
  document: ProjectDocument,
  part: AssemblyUnavailablePart
) {
  const { rowName } = part;
  const message = unavailablePartMessage(document, part);
  const prefix = `${rowName}: `;
  if (!message.startsWith(prefix)) return message;
  const detail = message.slice(prefix.length);
  return detail.charAt(0).toUpperCase() + detail.slice(1);
}

/** A selected part, opened under its row: fixed or not, and how it moves. */
export function ComponentDetails({
  document,
  execute,
  onStatus,
  model,
  component,
  unavailable,
  checking,
  rowPart,
  staleNote,
  onInstanceAdded,
  onRename
}: AssemblyDetailsProps & {
  component: AssemblyComponent;
  /**
   * #2185: why its source has no geometry (deleted, or failed to rebuild
   * and naming the feature to repair), from `staleSourceFlag`.
   */
  staleNote?: string;
  onInstanceAdded(componentId: string): void;
  /**
   * F06 (#2463): the part's own configuration row failed to build, so the
   * view leaves it out rather than draw the active row in its place.
   */
  unavailable?: AssemblyUnavailablePart;
  /**
   * #3196: the part's own configuration row is still being built, or can't
   * be for now: what its row's badge says, so the details say it too.
   */
  checking?: string;
  /**
   * #2390: the part's own configuration row as it shows it, when the part
   * names another row: its body is named from that row's build, as the
   * view draws it and the bill of materials lists it.
   */
  rowPart?: AssemblyBomRowPart;
  /** Renames it in its row: touch's way to the row's double-click. */
  onRename?(): void;
}) {
  const app = { document, execute, onStatus };
  const role = model.solution.roles.get(component.id) ?? 'free';
  const link = model.solution.links.get(component.id);
  const via = link
    ? model.set.joints.find((j) => j.id === link.jointId)?.name
    : undefined;
  const bodyId = model.bodyByComponent.get(component.id) ?? null;
  // #2390: a part pinned to another row is named from that row's build,
  // which may show another body than the active row's. A body only such a
  // row builds has no representation here; its body node still names it,
  // never its raw id.
  const shown =
    rowPart?.bodyId && rowPart.document
      ? { bodyId: rowPart.bodyId, built: rowPart.document }
      : bodyId
        ? { bodyId, built: document }
        : null;
  const bodyName =
    bodyId && shown
      ? (ownEntry(shown.built.derived.bodyRepresentations, shown.bodyId)
          ?.name ??
        (findBodyNode(shown.built, shown.bodyId)?.name.trim() || shown.bodyId))
      : null;
  const sameSource = model.set.components.filter(
    (part) => part.bodyId === component.bodyId
  );
  const addInstance = () => {
    const names = new Set(model.set.components.map((part) => part.name));
    const base = bodyName ?? component.name;
    let name: string;
    for (let index = 2; ; index += 1) {
      const suffix = ` ${index}`;
      name = `${base.slice(0, MAX_ASSEMBLY_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`;
      if (!names.has(name)) break;
    }
    const componentId = createId<'AssemblyComponent'>('comp');
    if (
      execute(
        commandFactories.addAssemblyComponents({
          components: [
            { componentId, bodyId: component.bodyId, name, grounded: false }
          ]
        })
      )
    ) {
      onInstanceAdded(componentId);
      onStatus(`Added ${name}.`);
    }
  };
  const { placement } = component;
  const roleText =
    role === 'grounded'
      ? 'Fixed at its saved placement.'
      : role === 'driven'
        ? `Moves with ${via ?? 'its joint'}. Drag it in the view to try.`
        : 'Free to place. Press J to connect it to another part.';
  return (
    <div
      id={`assembly-details-${component.id}`}
      className="assembly-details"
      aria-label={`${component.name} details`}
    >
      <p className="assembly-details-kind">{roleText}</p>
      {/* #3196: in the order the part's row flags it, so the two agree. */}
      {staleNote ? (
        <p className="assembly-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{staleNote}</span>
        </p>
      ) : unavailable ? (
        <p className="assembly-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            Not shown: configuration “{unavailable.rowName}” can't be built.{' '}
            {unavailableDetail(document, unavailable)}
          </span>
        </p>
      ) : checking ? (
        <p className="assembly-muted" role="status">
          {checking}
        </p>
      ) : bodyName === null ? (
        <p className="assembly-banner" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            {component.name} has a stale source. Its body no longer resolves.
          </span>
        </p>
      ) : (
        <p className="assembly-muted">Source body: {bodyName}</p>
      )}
      {bodyName !== null &&
      !unavailable &&
      sameSource.every((part) => !part.configurationId) ? (
        <button
          type="button"
          className="assembly-link-button"
          onClick={addInstance}
        >
          <Plus size={12} aria-hidden="true" />
          Add another instance
        </button>
      ) : null}
      {bodyName !== null && !unavailable && role === 'free' ? (
        <PlacementForm
          name={component.name}
          unit={unitSymbol('mm', document.units)}
          translation={placement.translation}
          onPlace={(translation) =>
            execute(
              commandFactories.updateAssemblyComponent(
                {
                  componentId: component.id,
                  placement: { ...placement, translation }
                },
                'Move assembly instance'
              )
            )
          }
        />
      ) : null}
      {document.configurations && sameSource.length === 1 ? (
        <label className="assembly-configuration">
          <span>Configuration</span>
          <select
            value={component.configurationId ?? ''}
            onChange={(event) =>
              execute(
                commandFactories.updateAssemblyComponent({
                  componentId: component.id,
                  configurationId: event.target.value || null
                })
              )
            }
          >
            <option value="">{`Active (${
              document.configurations.rows.find(
                (row) => row.id === document.configurations!.activeRowId
              )?.name ?? 'none'
            })`}</option>
            {document.configurations.rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="assembly-detail-actions">
        <button
          type="button"
          className={`assembly-fix${component.grounded ? ' is-fixed' : ''}`}
          aria-pressed={component.grounded}
          onClick={() => toggleComponentGrounded(app, component.id)}
        >
          <Pin size={13} aria-hidden="true" />
          {component.grounded ? 'Fixed' : 'Fix in place'}
        </button>
        {onRename ? (
          <button
            type="button"
            className="assembly-link-button"
            onClick={onRename}
          >
            <PencilLine size={12} aria-hidden="true" />
            Rename part
          </button>
        ) : null}
        <button
          type="button"
          className="assembly-link-button is-danger"
          onClick={() => {
            if (removeAssemblyComponent(app, component.id))
              assemblyRuntime.selectComponent(null);
          }}
        >
          Remove from assembly
        </button>
      </div>
    </div>
  );
}

/**
 * Saved positions (AS06): where every joint is, saved under a name to come
 * back to. They belong to the whole assembly, not to one joint, so they sit
 * in their own section. A chip applies its position; a double-click renames
 * it; × deletes it. Each is one undoable command.
 *
 * AS09: a position never holds or makes an open loop. Saving is refused
 * while a loop the solver drives does not close at the shown pose, and
 * applying a position whose values leave one open is refused whole.
 */
export function AssemblyPositions({
  execute,
  model,
  onStatus,
  frame = (action, chips) => (
    <>
      {chips}
      {action}
    </>
  )
}: Pick<AssemblyDetailsProps, 'execute' | 'model'> & {
  onStatus(message: string, options?: { refusal?: boolean }): void;
  /** Places Save position (a section's heading) apart from the chips. */
  frame?(action: ReactNode, chips: ReactNode): ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const currentValues = (): Record<string, number[]> =>
    Object.fromEntries(
      model.set.joints.map((j) => [
        j.id,
        [...(model.solution.values.get(j.id) ?? j.values)]
      ])
    );
  const chips = (
    <div className="assembly-positions" role="group" aria-label="Positions">
      {model.set.positions.map((position) =>
        renaming === position.id ? (
          <AssemblyNameField
            key={position.id}
            value={position.name}
            label={`Rename ${position.name}`}
            autoFocus
            onDone={() => setRenaming(null)}
            onCommit={(name) =>
              execute(
                // Saving under the same id replaces it: a rename keeps the
                // values and the chip's place.
                commandFactories.saveAssemblyPosition({
                  positionId: position.id,
                  name,
                  values: position.values
                })
              )
            }
          />
        ) : (
          <span key={position.id} className="assembly-position-chip">
            <button
              type="button"
              className="assembly-position-apply"
              title={`Move the joints to ${position.name} · double-click to rename`}
              onClick={(event) => {
                if (event.detail > 1) return;
                const refusal = applyPositionLoopRefusal(model.set, position);
                if (refusal) {
                  onStatus(refusal, { refusal: true });
                  return;
                }
                assemblyRuntime.stop();
                execute(
                  commandFactories.setAssemblyPose(
                    { values: position.values },
                    `Apply position ${position.name}`
                  )
                );
              }}
              onDoubleClick={() => setRenaming(position.id)}
            >
              {position.name}
            </button>
            <button
              type="button"
              className="assembly-position-delete"
              aria-label={`Delete ${position.name}`}
              title="Delete"
              onClick={() =>
                execute(
                  commandFactories.deleteAssemblyPosition({
                    positionId: position.id
                  })
                )
              }
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        )
      )}
      {saving ? (
        <AssemblyNameField
          value={nextPositionName(model.set)}
          label="Position name"
          autoFocus
          commitUnchanged
          onDone={() => setSaving(false)}
          onCommit={(name) => {
            // Again as it is saved: the pose may have moved (a study
            // playing) while the name was typed.
            const refusal = savePositionLoopRefusal(
              model.set,
              model.loops,
              currentValues()
            );
            if (refusal) {
              onStatus(refusal, { refusal: true });
              return;
            }
            execute(
              commandFactories.saveAssemblyPosition({
                positionId: createId<'AssemblyPosition'>('pos'),
                name,
                values: currentValues()
              })
            );
          }}
        />
      ) : null}
    </div>
  );
  const action = saving ? null : (
    <button
      type="button"
      className="assembly-link-button"
      title="Save where every joint is now, to come back to"
      onClick={() => {
        const refusal = savePositionLoopRefusal(
          model.set,
          model.loops,
          currentValues()
        );
        if (refusal) onStatus(refusal, { refusal: true });
        else setSaving(true);
      }}
    >
      <Plus size={12} aria-hidden="true" />
      Save position
    </button>
  );
  return frame(action, saving || model.set.positions.length > 0 ? chips : null);
}
