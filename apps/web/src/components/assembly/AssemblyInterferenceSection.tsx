import { useEffect, useMemo, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  assemblyInterferenceOperands,
  assemblyRowLeftOutParts,
  modelBuildFingerprint,
  modelContentHash,
  sortInterferencePairs,
  summarizeInterference
} from '@openzcad/document-core';
import type {
  AssemblyInterferenceOperand,
  AssemblyInterferenceReport,
  ProjectDocument
} from '@openzcad/shared';
import {
  assemblyRuntime,
  useAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import { assemblyViewLeavesRest } from '../../lib/assembly/assemblyView';
import {
  NO_INTERFERENCE_ROWS,
  type InterferenceRows
} from '../../lib/assembly/interferenceRows';
import {
  checkedPartName,
  describeInterference,
  describeInterferenceSummary,
  describeNotFinal,
  INTERFERENCE_OTHER_POSITION,
  INTERFERENCE_OUTDATED_HEADLINE,
  INTERFERENCE_OUTDATED_STATUS
} from '../../lib/assembly/interferenceUi';
import { AssemblyMotionInterference } from './AssemblyMotionInterference';
import type { AssemblySweepCheck } from '@openzcad/document-core';

export type CheckInterference = (
  document: ProjectDocument,
  operands: AssemblyInterferenceOperand[]
) => Promise<AssemblyInterferenceReport>;

type CheckState =
  | { kind: 'idle' }
  | { kind: 'running'; key: string }
  | {
      kind: 'done';
      key: string;
      report: AssemblyInterferenceReport;
      /**
       * #2914: the pinned parts the worker found their rows leave out, which
       * the check posed the rest without; empty when it asked none.
       */
      leftOut: string[];
      /**
       * The pinned rows on screen when the result was posted
       * (`InterferenceRows.notFinal`). Read then and never again.
       */
      rows: InterferenceRows['notFinal'];
    }
  | { kind: 'failed'; key: string; message: string }
  /** #2914: the loop stayed open once the worker resolved the rows. */
  | { kind: 'refused'; key: string; message: string };

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** "A", "A and B", "A, B and C". */
function listNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * AS04: exact pairwise interference of the assembled parts. Check runs the
 * M09 clash query on every pair of components at their solved pose (never
 * the exploded view), in the geometry worker. The list leads with what needs
 * attention; a pair's witness opens under it and picks both parts on the
 * model. A result is tied to the model and poses it checked, and says so
 * when either has changed since.
 *
 * The pose checked is the saved one, the rest position, whatever the view
 * shows: every summary names it, and says so outright while a study, a
 * scrub, a sweep's "Show" or the exploded view draws the parts somewhere
 * else (#2154).
 *
 * A check that returns after its inputs changed is shown as out of date,
 * and its summary is not posted to the workspace status as if current. Its
 * inputs are the model's content (`modelContentHash`), not only the
 * document version: a model can be replaced at the same version. They are
 * also the build it was shown by (`modelBuildFingerprint`): the same model
 * builds otherwise once a text font or an imported file it waited on
 * arrives.
 *
 * A check builds its own configuration rows and starts at once: it never
 * waits for the rows the view draws, and nothing is queued behind them.
 * The view builds those on its own, so they are only read (`rows`), once,
 * as they stand when the result is posted. A result is final only when
 * every build it read was clean (the check says so itself, `provisional`)
 * and every pinned row on screen at that moment was the clean build of the
 * model (`rows.notFinal`), which is then the row the check built. One
 * posted beside a stand-in, a refused row or a row still to land is not
 * final and stays so whatever the view draws afterwards: the check's own
 * build of a row and the view's can differ (#2464), so a row landing later
 * says nothing for a result that was not posted beside it. Only checking
 * again gives a final one. Anything not final is shown as such, never
 * posted or reused as current, and the sweep never takes it for the pairs
 * it leaves at rest. Asking has the view build its stand-in rows again
 * (`onCheckStart`). A check that returns after this section is gone
 * (Assemble was left) posts nothing.
 */
export function AssemblyInterferenceSection({
  document,
  check,
  checkSweep,
  rows,
  onCheckStart,
  onStatus
}: {
  document: ProjectDocument;
  check: CheckInterference;
  /** AS04 through motion; absent hides it. */
  checkSweep?: AssemblySweepCheck;
  /**
   * The pinned configuration rows as the view draws them. Absent, the
   * view draws none on its own.
   */
  rows?: InterferenceRows;
  /** A check or sweep was asked for: stand-in rows are worth another try. */
  onCheckStart?(): void;
  onStatus(message: string): void;
}) {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });
  const [openPair, setOpenPair] = useState<string | null>(null);
  const run = useRef(0);
  const selected = useAssemblyRuntime((s) => s.selectedComponentIds);
  const overrides = useAssemblyRuntime((s) => s.overrides);
  const placementOverrides = useAssemblyRuntime((s) => s.placementOverrides);
  const exploded = useAssemblyRuntime((s) => s.exploded);
  const explodeOverrides = useAssemblyRuntime((s) => s.explodeOverrides);
  const set = document.assembly;
  // Whether the view draws the parts away from the pose this check reads.
  const elsewhere = assemblyViewLeavesRest(set, {
    overrides,
    placementOverrides,
    exploded,
    explodeOverrides
  });
  // AS09: `open` when a loop is open at the rest position (a driven loop
  // that does not close, or a declined one that does not line up, #2892);
  // there is no assembled pose to check until it closes.
  const { operands, missing, open, rowsDecide } = useMemo(
    () => assemblyInterferenceOperands(document),
    [document]
  );
  // #2914: open only through parts pinned to another row, which that row
  // may leave out. Only the worker's build of the row can say, so Check
  // asks it first, then judges the loop with the parts it leaves out.
  const decidable = rowsDecide && checkSweep ? rowsDecide : null;
  // The model a result is of: its content, whatever its version says, and
  // the build that shows it.
  const model = useMemo(
    () =>
      `${document.projectId}:${document.version}:${modelContentHash(document)}:${modelBuildFingerprint(document)}`,
    [document]
  );
  const key = `${model}:${JSON.stringify(operands)}`;
  const shown = rows ?? NO_INTERFERENCE_ROWS;
  // What a check that is still running is compared with when it returns,
  // and the rows the view draws by then. Read only while mounted: once the
  // section is gone nothing is current, and this would only ever hold what
  // was current when it went.
  const current = useRef({ key, rows: shown });
  current.current = { key, rows: shown };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const names = new Map(set?.components.map((c) => [c.id, c.name]) ?? []);
  const enough = operands.length >= 2;

  const start = () => {
    if (open && !decidable) return;
    const token = ++run.current;
    const abandoned = () => !mounted.current || run.current !== token;
    setState({ kind: 'running', key });
    setOpenPair(null);
    onCheckStart?.();
    const failed = (error: unknown) => {
      if (abandoned()) return;
      const message =
        error instanceof Error ? error.message : 'The check failed.';
      setState({ kind: 'failed', key, message });
      onStatus(`Interference check failed: ${message}`);
    };
    const checkParts = (
      parts: AssemblyInterferenceOperand[],
      unresolved: readonly string[],
      leftOut: string[]
    ) =>
      check(document, parts).then((report) => {
        if (abandoned()) return;
        // Components the main thread could not resolve are missing too.
        const merged = {
          ...report,
          missing: [...new Set([...unresolved, ...report.missing])]
        };
        // Beside the rows the view draws as they stand now, not waited
        // for, and kept with the result: this is the one time they are read.
        const now = current.current;
        setState({
          kind: 'done',
          key,
          report: merged,
          leftOut,
          rows: now.rows.notFinal
        });
        // Of the parts as they were when it started: not the current ones.
        onStatus(
          now.key !== key
            ? INTERFERENCE_OUTDATED_STATUS
            : (describeNotFinal('check', merged, now.rows.notFinal)?.status ??
                describeInterferenceSummary(summarizeInterference(merged))
                  .status)
        );
      }, failed);
    if (!decidable || !checkSweep) {
      void checkParts(operands, missing, []);
      return;
    }
    // #2914: the parts the worker's rows leave out are missing, and the
    // loop is judged again without them before anything is checked.
    assemblyRowLeftOutParts(document, checkSweep).then((leftOut) => {
      if (abandoned()) return;
      const parts = assemblyInterferenceOperands(document, undefined, leftOut);
      if (parts.open) {
        setState({ kind: 'refused', key, message: parts.open });
        // Of the parts as they were when it started: not the current ones.
        onStatus(
          current.current.key !== key
            ? INTERFERENCE_OUTDATED_STATUS
            : parts.open
        );
        return;
      }
      void checkParts(parts.operands, parts.missing, [...leftOut]);
    }, failed);
  };
  const pinnedNames = (decidable ?? []).map(
    (id) => names.get(id) ?? 'Removed part'
  );
  const openText = !open
    ? null
    : decidable
      ? `${open} If the configuration ${listNames(pinnedNames)} ${
          pinnedNames.length === 1 ? 'is' : 'are'
        } pinned to leaves ${pinnedNames.length === 1 ? 'it' : 'them'} out, there is no loop: Check builds it to see.`
      : open;

  const busy = state.kind === 'running';
  const stale = state.kind !== 'idle' && state.key !== key;
  const report = state.kind === 'done' ? state.report : null;
  // Beside the rows as they stood when it was posted, never as they are
  // now: a row that lands afterwards does not make an earlier result final.
  const notFinal =
    state.kind === 'done'
      ? describeNotFinal('check', state.report, state.rows)
      : null;
  // What a sweep may take for the pairs its motion leaves at rest: a result
  // of the model and the positions as they are now, and no other. Never one
  // that is not final: a part in it may have been a stand-in.
  const currentRest = report && !stale && !notFinal ? report : null;
  const summary = report ? summarizeInterference(report) : null;
  // As checked: a part in another configuration row is named with its row.
  const name = (id: string) =>
    checkedPartName(
      names.get(id) ?? 'Removed part',
      report?.configurations?.[id]
    );
  const attention = report
    ? sortInterferencePairs(report.pairs).filter(
        (pair) =>
          pair.verdict.kind !== 'clear' || pair.verdict.touching === true
      )
    : [];

  return (
    <div
      className="assembly-interference"
      // The pinned rows as the view draws them now. Nothing here waits on
      // it; whoever drives the panel (a browser test) can.
      data-pinned-rows={shown.notFinal ?? 'drawn'}
    >
      <div className="assembly-interference-head">
        <p className="assembly-muted" role="status">
          {!enough
            ? 'Add a second part to check for interference.'
            : state.kind === 'refused' && !stale
              ? state.message
              : // A result of these parts speaks for itself (#2914).
                openText && !busy && (state.kind === 'idle' || stale)
                ? openText
                : busy
                  ? `Checking ${plural((operands.length * (operands.length - 1)) / 2, 'pair')} exactly…`
                  : state.kind === 'failed'
                    ? `The check failed: ${state.message}`
                    : // The live region: an old result's clearance is never
                      // read out as if it held now.
                      stale
                      ? INTERFERENCE_OUTDATED_HEADLINE
                      : notFinal
                        ? notFinal.headline
                        : summary
                          ? `${describeInterferenceSummary(summary).headline}${
                              elsewhere ? ` ${INTERFERENCE_OTHER_POSITION}` : ''
                            }`
                          : 'Checks every pair of parts at the rest position, with the exact kernel.'}
        </p>
        <button
          type="button"
          className="assembly-link-button"
          disabled={!enough || busy || (!!open && !decidable)}
          onClick={start}
          title="Exact pairwise check of the parts at the rest position"
        >
          {state.kind === 'idle' ? 'Check' : 'Check again'}
        </button>
      </div>
      {stale ? (
        <p className="assembly-interference-stale">
          <TriangleAlert size={12} aria-hidden="true" />
          Out of date: parts moved since this check.
        </p>
      ) : notFinal ? (
        <p className="assembly-interference-stale">
          <TriangleAlert size={12} aria-hidden="true" />
          {notFinal.note}
        </p>
      ) : null}
      {report && summary ? (
        <>
          {attention.length > 0 ? (
            <ul className="assembly-list" aria-label="Interference">
              {attention.map((pair) => {
                const id = `${pair.a}|${pair.b}`;
                const text = describeInterference(pair.verdict, document.units);
                const open = openPair === id;
                const picked =
                  selected.includes(pair.a) && selected.includes(pair.b);
                return (
                  <li
                    key={id}
                    className={`assembly-row is-${text.tone}${picked ? ' is-selected' : ''}`}
                  >
                    <div className="assembly-row-line">
                      <button
                        type="button"
                        className="assembly-row-main"
                        aria-expanded={open}
                        aria-label={`${name(pair.a)} and ${name(pair.b)}: ${text.value}`}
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
                          className={`assembly-interference-value is-${text.tone}`}
                        >
                          {text.value}
                        </span>
                      </button>
                    </div>
                    {open ? (
                      <p className="assembly-interference-witness">
                        {text.detail}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p className="assembly-muted">
            {[
              summary.clear > 0 ? `${plural(summary.clear, 'pair')} clear` : '',
              summary.touching > 0
                ? `${plural(summary.touching, 'pair')} touching`
                : '',
              summary.unknown > 0
                ? `${plural(summary.unknown, 'pair')} not checked exactly`
                : '',
              summary.missing > 0
                ? `${plural(summary.missing, 'part')} with no geometry to check`
                : ''
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </>
      ) : null}
      {checkSweep ? (
        <AssemblyMotionInterference
          document={document}
          model={model}
          rest={currentRest}
          restLeftOut={state.kind === 'done' ? state.leftOut : []}
          check={checkSweep}
          rows={shown}
          {...(onCheckStart ? { onStart: onCheckStart } : {})}
          onStatus={onStatus}
        />
      ) : null}
    </div>
  );
}
