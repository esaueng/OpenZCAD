import { useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  assemblyCheckComponents,
  assemblyRowLeftOutParts,
  assemblySweepGroundedRefusal,
  assemblySweepOverrides,
  coverSweepRestPairs,
  planAssemblySweep,
  runAssemblySweep,
  sortSweptPairs,
  summarizeSweptPairs,
  type AssemblySweepCheck,
  type AssemblySweepPlan,
  type AssemblySweepReport,
  type AssemblySweepSource,
  type AssemblySweptPair
} from '@openzcad/document-core';
import {
  ASSEMBLY_JOINT_DOFS,
  coupledJointLimits,
  jointSweepRange,
  millimetresPerUnit,
  unsolvedAssemblyJoints,
  type AssemblyDofUnit,
  type AssemblyInterferenceReport,
  type ProjectDocument
} from '@openzcad/shared';
import { assemblyRuntime } from '../../lib/assembly/assemblyRuntime';
import {
  dofLabel,
  formatAssemblyValue,
  formatSweepSpan,
  roundSweepPosition
} from '../../lib/assembly/assemblyUi';
import {
  NO_INTERFERENCE_ROWS,
  type InterferenceRows
} from '../../lib/assembly/interferenceRows';
import {
  checkedPartName,
  describeInterference,
  describeNotFinal,
  describeSweepSummary,
  describeSweepUnknown,
  SWEEP_HELD_CAPTION,
  SWEEP_HELD_NOTE,
  SWEEP_OUTDATED_HEADLINE,
  SWEEP_OUTDATED_STATUS,
  SWEEP_REST_NOTE
} from '../../lib/assembly/interferenceUi';
import { formatNumber } from '../../lib/model';
import { MoreText } from '../MoreText';

type SweepState =
  | { kind: 'idle' }
  | {
      kind: 'running';
      key: string;
      pairs: number;
      /** Pairs the motion holds away from rest: checked once each. */
      held: number;
      positions: number;
      /**
       * #2914: the worker is building the rows of parts pinned to another
       * row first, to see whether a loop through them is there at all.
       */
      resolving?: true;
    }
  | {
      kind: 'done';
      key: string;
      source: AssemblySweepSource;
      unit: AssemblyDofUnit | 's';
      /** The motion as the picker named it when it was swept. */
      label: string;
      report: AssemblySweepReport;
      /** Pinned parts the worker found their rows leave out (#2914). */
      leftOut: string[];
      /**
       * The pinned rows on screen when the result was posted
       * (`InterferenceRows.notFinal`). Read then and never again.
       */
      rows: InterferenceRows['notFinal'];
    }
  | { kind: 'failed'; key: string; message: string }
  /** #2914: still refused once the worker resolved the pinned parts. */
  | { kind: 'refused'; key: string; message: string };

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Whether two sets of left-out parts are the same (#2914). */
function sameParts(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

const sourceValue = (source: AssemblySweepSource) =>
  source.kind === 'joint'
    ? `joint:${source.jointId}:${source.dof}`
    : `study:${source.studyId}`;

/**
 * AS04 interference through motion: the exact pairwise check at positions
 * along one joint's sweep or one motion study, for the pairs the motion can
 * move relative to each other, and once for each pair it holds away from
 * its rest position. Every figure says it was sampled: an overlap
 * shorter than one step can fall between positions, so nothing is called
 * clear outright. "Show" poses the assembly at a pair's worst position, as
 * a transient scrub that is never saved.
 *
 * Every pair is accounted for. A pair the motion leaves where it rests is
 * not checked here: it takes the verdict of the static check above while
 * that result is current (`rest`), and is otherwise listed as not checked.
 * The summary line counts what was not decided or not checked as well as
 * what overlaps, so neither ever reads as "no overlap" (#2183).
 *
 * A sweep that returns after the motion picked, the parts or the model's
 * content changed is shown as out of date, and its summary is not posted to
 * the workspace status as if current. One that returns after this section
 * is gone (Assemble was left) posts nothing.
 *
 * As the static check above, a sweep starts at once, for the motion picked
 * when it was asked for: it never waits for the rows the view draws, and
 * nothing is queued behind them. It is final only when every build it read
 * was clean and every pinned row on screen when it was posted (`rows`, read
 * once, as they stood) was the clean build of the model. Rows that land
 * afterwards never make it final: only sweeping again does.
 */
export function AssemblyMotionInterference({
  document,
  model,
  rest,
  restLeftOut = [],
  check,
  rows = NO_INTERFERENCE_ROWS,
  onStart,
  onStatus
}: {
  document: ProjectDocument;
  /** What names the model a result is of: its content, not its version. */
  model: string;
  /** The static check's result, when it is of the model as it is now. */
  rest: AssemblyInterferenceReport | null;
  /**
   * #2914: the pinned parts `rest` was checked without. Its verdicts are
   * taken only by a sweep that left out the same parts: with others left
   * out, a part can be posed elsewhere than the check posed it.
   */
  restLeftOut?: readonly string[];
  check: AssemblySweepCheck;
  /** The pinned configuration rows as the view draws them. */
  rows?: InterferenceRows;
  /** A sweep was asked for: stand-in rows are worth another try. */
  onStart?(): void;
  onStatus(message: string): void;
}) {
  const set = document.assembly;
  // The parts a sweep plans with: which have a live body is derived state,
  // so it is not in the model's content.
  const checked = useMemo(() => assemblyCheckComponents(document), [document]);
  const parts = useMemo(() => JSON.stringify(checked), [checked]);
  const sources = useMemo(() => {
    const out: {
      value: string;
      label: string;
      source: AssemblySweepSource;
      /**
       * Why it cannot be swept as the assembly stands, said before Sweep
       * is clicked (#2373), or null. The planner still asks again.
       */
      unavailable: string | null;
    }[] = [];
    if (!set) return out;
    const stale = new Set(checked.missing);
    const unsolved = unsolvedAssemblyJoints(set, stale);
    for (const joint of set.joints) {
      const units = ASSEMBLY_JOINT_DOFS[joint.kind];
      units.forEach((unit, dof) => {
        // As Animate sweeps it: a coupled joint as far as its mates allow.
        const range = jointSweepRange(
          { kind: joint.kind, limits: coupledJointLimits(set, joint) },
          dof
        );
        if (!range) return;
        const source: AssemblySweepSource = {
          kind: 'joint',
          jointId: joint.id,
          dof
        };
        // A joint with more than one free value names which one moves, as
        // its details and the motion timeline do (#2316): a ball's three
        // turns can share one range.
        const motion =
          units.length > 1
            ? `${joint.name} · ${dofLabel(joint.kind, dof)}`
            : joint.name;
        out.push({
          value: sourceValue(source),
          label: `${motion} (${formatAssemblyValue(range.min, unit, document.units)} to ${formatAssemblyValue(range.max, unit, document.units)})`,
          source,
          unavailable: assemblySweepGroundedRefusal(
            set,
            source,
            stale,
            unsolved
          )
        });
      });
    }
    for (const study of set.studies) {
      if (study.tracks.length === 0 || !(study.durationS > 0)) continue;
      const source: AssemblySweepSource = { kind: 'study', studyId: study.id };
      out.push({
        value: sourceValue(source),
        label: `${study.name} (${formatNumber(study.durationS)} s study)`,
        source,
        unavailable: null
      });
    }
    return out;
  }, [set, document.units, checked]);
  const [chosen, setChosen] = useState<string>('');
  const [state, setState] = useState<SweepState>({ kind: 'idle' });
  const [openPair, setOpenPair] = useState<string | null>(null);
  const run = useRef(0);
  // The motion picked, while it can be swept; else the first that can. The
  // pick is kept, so it comes back once its joint can move again (#2373).
  // When none can, the pick (else the first) is shown with why.
  const selected =
    sources.find((entry) => entry.value === chosen && !entry.unavailable) ??
    sources.find((entry) => !entry.unavailable) ??
    sources.find((entry) => entry.value === chosen) ??
    sources[0] ??
    null;
  const blocked = selected?.unavailable ?? null;
  const names = new Map(set?.components.map((c) => [c.id, c.name]) ?? []);
  const key = selected ? `${model}:${selected.value}:${parts}` : '';
  // What a sweep that is still running is compared with when it returns,
  // the static result it may take for the pairs left at rest, and the rows
  // the view draws by then. Read only while mounted: once the section is
  // gone nothing is current.
  const current = useRef({ key, rest, restLeftOut, rows });
  current.current = { key, rest, restLeftOut, rows };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!set || sources.length === 0) return null;

  const format = (value: number, unit: AssemblyDofUnit | 's') =>
    unit === 's'
      ? `${formatNumber(roundSweepPosition(value, unit))} s`
      : formatAssemblyValue(value, unit, document.units);
  // A spacing, and an upper bound on where a start or end lies: rounded up
  // and never shown as zero (#2314).
  const span = (value: number, unit: AssemblyDofUnit | 's') =>
    formatSweepSpan(value, unit, document.units);
  const bound = (value: number, unit: AssemblyDofUnit | 's') =>
    formatSweepSpan(value, unit, document.units, 'up');
  // How far before a shown start (after a shown end) a turn can lie,
  // measured from the position as shown: "up to 0.009 s before 0.3 s"
  // reaches back past the last position decided clear, 0.2917 s.
  const margins = (
    stretch: AssemblySweptPair['overlaps'][number],
    unit: AssemblyDofUnit | 's'
  ) => {
    const from = roundSweepPosition(stretch.from, unit, document.units);
    const to = roundSweepPosition(stretch.to, unit, document.units);
    return `it may start up to ${bound(Math.max(0, from - (stretch.from - stretch.fromWithin)), unit)} before ${format(stretch.from, unit)} and end up to ${bound(Math.max(0, stretch.to + stretch.toWithin - to), unit)} after ${format(stretch.to, unit)}`;
  };

  const start = () => {
    if (!selected || selected.unavailable) return;
    const { source, label } = selected;
    const planned = planAssemblySweep(document, source);
    // #2914: a loop refuses the sweep only through parts pinned to another
    // row: the worker's build of the row decides whether they are there.
    if (!planned.ok && !planned.rowsDecide) {
      onStatus(planned.reason);
      return;
    }
    const token = ++run.current;
    setOpenPair(null);
    onStart?.();
    // Left behind (the section gone, or another sweep begun), it stops
    // asking the worker for positions nobody will read.
    const abandoned = () => !mounted.current || run.current !== token;
    const sweep = (plan: AssemblySweepPlan, leftOut: string[]) => {
      setState({
        kind: 'running',
        key,
        pairs: plan.pairs.length,
        held: plan.held.length,
        positions: plan.positions.length
      });
      return runAssemblySweep(document, plan, check, abandoned).then(
        (report) => ({ report, plan, leftOut })
      );
    };
    let swept: Promise<{
      report: AssemblySweepReport;
      plan: AssemblySweepPlan;
      leftOut: string[];
    } | null>;
    if (planned.ok) swept = sweep(planned.plan, []);
    else {
      setState({
        kind: 'running',
        key,
        pairs: 0,
        held: 0,
        positions: 0,
        resolving: true
      });
      swept = assemblyRowLeftOutParts(document, check).then((leftOut) => {
        if (abandoned()) return null;
        const again = planAssemblySweep(document, source, undefined, leftOut);
        if (!again.ok) {
          setState({ kind: 'refused', key, message: again.reason });
          // Of the motion and parts as they were when it started.
          onStatus(
            current.current.key !== key ? SWEEP_OUTDATED_STATUS : again.reason
          );
          return null;
        }
        return sweep(again.plan, [...leftOut]);
      });
    }
    swept.then(
      (result) => {
        if (!result || abandoned()) return;
        const { report, plan, leftOut } = result;
        // Beside the rows the view draws as they stand now, not waited
        // for, and kept with the result: this is the one time they are read.
        const now = current.current;
        setState({
          kind: 'done',
          key,
          source: plan.source,
          unit: plan.unit,
          label,
          report,
          leftOut,
          rows: now.rows.notFinal
        });
        // Of the motion and parts as they were when it started. A current
        // static result speaks for the pairs the motion leaves at rest.
        onStatus(
          now.key !== key
            ? SWEEP_OUTDATED_STATUS
            : (describeNotFinal('sweep', report, now.rows.notFinal)?.status ??
                describeSweepSummary(
                  summarizeSweptPairs(
                    coverSweepRestPairs(
                      report,
                      sameParts(leftOut, now.restLeftOut) ? now.rest : null
                    )
                  ),
                  report.checked,
                  label,
                  report.heldOnly === true
                ).status)
        );
      },
      (error: unknown) => {
        if (!mounted.current || run.current !== token) return;
        const message =
          error instanceof Error ? error.message : 'The check failed.';
        setState({ kind: 'failed', key, message });
        onStatus(`Interference through motion failed: ${message}`);
      }
    );
  };

  /**
   * Poses a position the way the motion's own player shows it: a study at
   * its playhead with the study open (so a pose made there keys the
   * timeline, as a scrub does), a joint by its own value alone.
   */
  const show = (
    source: AssemblySweepSource,
    at: number,
    /** The pinned parts the sweep found left out (#2914). */
    leftOut: readonly string[]
  ) => {
    const known =
      source.kind === 'joint'
        ? set.joints.some((joint) => joint.id === source.jointId)
        : set.studies.some((study) => study.id === source.studyId);
    if (!known) {
      onStatus('That motion is no longer in the assembly; sweep again.');
      return;
    }
    // A study's loops closed as the sweep checked them (AS09): with the
    // same units and the same parts left out as stale.
    const { overrides, drivers } = assemblySweepOverrides(
      set,
      source,
      at,
      millimetresPerUnit(document.units),
      new Set(
        assemblyCheckComponents(document, undefined, new Set(leftOut)).missing
      )
    );
    assemblyRuntime.stop();
    if (source.kind === 'study') {
      assemblyRuntime.selectStudy(source.studyId);
      assemblyRuntime.setStudyTime(at);
    }
    assemblyRuntime.setOverrides(overrides, drivers);
  };

  const busy = state.kind === 'running';
  const stale = state.kind !== 'idle' && state.key !== key;
  // The pairs the motion leaves at rest take the static check's verdicts
  // only while both results are of the model as it is now: an out-of-date
  // sweep is never completed from a newer static result.
  const done =
    state.kind === 'done'
      ? {
          ...state,
          report: coverSweepRestPairs(
            state.report,
            stale || !sameParts(state.leftOut, restLeftOut) ? null : rest
          )
        }
      : null;
  // #2914: a current static result that counted other parts than this
  // sweep (it left out pinned parts the static check kept, or the other
  // way round): checking again gives the same, so it is not asked for.
  const otherParts =
    state.kind === 'done' &&
    !stale &&
    rest !== null &&
    !sameParts(state.leftOut, restLeftOut);
  // Beside the rows as they stood when it was posted, as the check above.
  const notFinal = done
    ? describeNotFinal('sweep', done.report, done.rows)
    : null;
  // As checked: a part in another configuration row is named with its row.
  const name = (id: string) =>
    checkedPartName(
      names.get(id) ?? 'Removed part',
      done?.report.configurations[id]
    );
  const attention = done
    ? sortSweptPairs(done.report.pairs).filter(
        (pair) =>
          pair.overlaps.length > 0 || pair.unknownAt.length > 0 || pair.touches
      )
    : [];
  const quiet = done
    ? done.report.pairs.filter((pair) => !attention.includes(pair))
    : [];
  const quietHeld = quiet.filter((pair) => pair.held).length;
  const quietRest = quiet.filter((pair) => pair.atRest).length;
  const quietMoving = quiet.length - quietHeld - quietRest;
  const unchecked = done ? done.report.unchecked.length : 0;
  // #2313: the even positions, one step apart, and those added between
  // them where a pair's result turns. Only the even ones are a step apart,
  // so the two are counted apart. (A sweep with no pair to check has
  // checked none of its positions.)
  const evenly = done
    ? Math.min(done.report.checked, done.report.positions.length)
    : 0;
  const refined = done ? done.report.checked - evenly : 0;

  const pairValue = (pair: AssemblySweptPair, unit: AssemblyDofUnit | 's') => {
    if (pair.overlaps.length > 0)
      return pair.overlaps
        .map((stretch) =>
          stretch.from === stretch.to
            ? `at ${format(stretch.from, unit)}`
            : `${format(stretch.from, unit)} to ${format(stretch.to, unit)}`
        )
        .join(', ');
    // A pair checked once is unknown in that one pose, not at each position.
    if (pair.unknownAt.length > 0)
      return pair.held
        ? 'Unknown where held'
        : pair.atRest
          ? 'Unknown at rest'
          : `Unknown at ${plural(pair.unknownAt.length, 'position')}`;
    return 'Touching';
  };

  return (
    <div className="assembly-interference-motion">
      <h4 className="assembly-interference-motion-title">Through motion</h4>
      <select
        className="assembly-select"
        aria-label="Motion to check"
        value={selected?.value ?? ''}
        onChange={(event) => setChosen(event.target.value)}
      >
        {sources.map((entry) => (
          <option
            key={entry.value}
            value={entry.value}
            disabled={entry.unavailable !== null}
          >
            {entry.unavailable
              ? `${entry.label}: cannot move, both ends grounded`
              : entry.label}
          </option>
        ))}
      </select>
      <div className="assembly-interference-head">
        {/* Not a second status role: the section's own status leads. */}
        <p className="assembly-muted" aria-live="polite">
          {busy && state.resolving
            ? 'Checking which parts their pinned configurations leave out…'
            : busy
              ? `Checking ${[
                  state.pairs > 0
                    ? `${plural(state.pairs, 'moving pair')} at ${plural(state.positions, 'position')}`
                    : '',
                  state.held > 0
                    ? `${plural(state.held, 'pair')} held away from rest`
                    : ''
                ]
                  .filter(Boolean)
                  .join(', and ')}…`
              : blocked
                ? blocked
                : state.kind === 'refused' && !stale
                  ? state.message
                  : state.kind === 'failed'
                    ? `The check failed: ${state.message}`
                    : stale
                      ? SWEEP_OUTDATED_HEADLINE
                      : notFinal
                        ? notFinal.headline
                        : done
                          ? describeSweepSummary(
                              summarizeSweptPairs(done.report),
                              done.report.checked,
                              done.label,
                              done.report.heldOnly === true
                            ).headline
                          : 'Checks moving pairs along the motion.'}
        </p>
        <button
          type="button"
          className="assembly-link-button"
          disabled={busy || blocked !== null}
          onClick={start}
          title={
            blocked ?? 'Exact pairwise check at positions along the motion'
          }
        >
          {state.kind === 'idle' ? 'Sweep' : 'Sweep again'}
        </button>
      </div>
      {stale ? (
        <p className="assembly-interference-stale">
          <TriangleAlert size={12} aria-hidden="true" />
          Out of date: parts or motion changed since this check.
        </p>
      ) : notFinal ? (
        <p className="assembly-interference-stale">
          <TriangleAlert size={12} aria-hidden="true" />
          {notFinal.note}
        </p>
      ) : null}
      {done ? (
        <>
          {attention.length > 0 ? (
            <ul
              className="assembly-list"
              aria-label="Interference through motion"
            >
              {attention.map((pair) => {
                const id = `${pair.a}|${pair.b}`;
                const open = openPair === id;
                const tone =
                  pair.overlaps.length > 0
                    ? 'interference'
                    : pair.unknownAt.length > 0
                      ? 'unknown'
                      : 'contact';
                const value = pairValue(pair, done.unit);
                const worst = pair.worst;
                return (
                  <li key={id} className={`assembly-row is-${tone}`}>
                    <div className="assembly-row-line">
                      <button
                        type="button"
                        className="assembly-row-main"
                        aria-expanded={open}
                        aria-label={`${name(pair.a)} and ${name(pair.b)}: ${value}`}
                        onClick={() => {
                          setOpenPair(open ? null : id);
                          assemblyRuntime.selectComponents(
                            open ? [] : [pair.a, pair.b]
                          );
                        }}
                      >
                        <span className="assembly-row-name">
                          {name(pair.a)} · {name(pair.b)}
                        </span>
                        <span
                          className={`assembly-interference-value is-${tone}`}
                        >
                          {value}
                        </span>
                      </button>
                    </div>
                    {open ? (
                      <div className="assembly-interference-witness">
                        {worst ? (
                          <p>
                            {`Largest overlap at ${format(worst.at, done.unit)}: `}
                            {
                              describeInterference(
                                worst.verdict,
                                document.units
                              ).detail
                            }
                          </p>
                        ) : null}
                        {pair.held ? <p>{SWEEP_HELD_NOTE}</p> : null}
                        {pair.atRest ? <p>{SWEEP_REST_NOTE}</p> : null}
                        {pair.unknownAt.length > 0 ? (
                          <p>
                            {describeSweepUnknown(
                              pair.unknownAt
                                .slice(0, 6)
                                .map((at) => format(at, done.unit)),
                              pair.unknownAt.length > 6,
                              pair.unknownReasons
                            )}
                          </p>
                        ) : null}
                        {pair.overlaps.some(
                          (stretch) =>
                            stretch.fromWithin >
                              done.report.resolution + 1e-9 ||
                            stretch.toWithin > done.report.resolution + 1e-9
                        ) ? (
                          <p>
                            {`Positions that could not be checked exactly lie beside this overlap: ${pair.overlaps
                              .map((stretch) => margins(stretch, done.unit))
                              .join('; ')}.`}
                          </p>
                        ) : null}
                        {worst && !stale ? (
                          <button
                            type="button"
                            className="assembly-link-button"
                            onClick={() =>
                              show(done.source, worst.at, done.leftOut)
                            }
                          >
                            {`Show at ${format(worst.at, done.unit)}`}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p className="assembly-muted">
            {[
              quietMoving > 0
                ? `${plural(quietMoving, 'moving pair')} clear at every position checked`
                : '',
              quietHeld > 0
                ? `${plural(quietHeld, 'pair')} held away from rest, clear where held`
                : '',
              quietRest > 0
                ? `${plural(quietRest, 'pair')} left at rest, clear in the check above`
                : '',
              unchecked > 0
                ? otherParts
                  ? `${plural(unchecked, 'pair')} left at rest, not checked: the check above counts parts this sweep leaves out`
                  : `${plural(unchecked, 'pair')} left at rest, not checked: run Check above`
                : '',
              done.report.missing.length > 0
                ? `${plural(done.report.missing.length, 'part')} with no geometry to check`
                : ''
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {/* One line; how the positions were picked, and what a step can
              miss, one tap away (the full sentence stays in the text). */}
          <div className="assembly-muted">
            {done.report.heldOnly
              ? 'Checked once, parts held in one position'
              : `Sampled at ${plural(evenly, 'position')}, every ${span(done.report.step, done.unit)}`}
            <MoreText summary="Details">
              {done.report.heldOnly
                ? SWEEP_HELD_CAPTION
                : `Sampled: ${plural(evenly, 'position')}, every ${span(done.report.step, done.unit)}${refined > 0 ? `, plus ${refined} more between them where a result changes` : ''}, with each start and end found to within ${bound(done.report.resolution, done.unit)} where the positions beside it could be checked exactly. An overlap shorter than one step can fall between positions.`}
            </MoreText>
          </div>
        </>
      ) : null}
    </div>
  );
}
