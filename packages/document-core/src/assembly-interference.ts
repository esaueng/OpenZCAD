import {
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  solveAssembly,
  transformToMatrix4,
  type AssemblyInterferenceOperand,
  type AssemblyInterferencePair,
  type AssemblyInterferenceReport,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { assemblyComponentBodies, assemblyRowDrawnParts } from './assembly';
import { isLiveAssemblyBody } from './assembly-bom';
import type { AssemblySweepCheck } from './assembly-interference-sweep';

/**
 * AS04: the parts an interference check reads, in display order, each with
 * the model's live body it stands for; the rest are `missing`.
 *
 * A part whose own Configuration names another row than the model's active
 * one (`assemblyRowDrawnParts`) is always among them: its row decides what
 * it shows, and only an exact build of that row can say what that is, so
 * the active row building no body for it does not make it missing. The
 * check resolves such a part's geometry from its row (#2388).
 */
export function assemblyCheckComponents(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId),
  /**
   * #2914: parts pinned to another row that the worker's own build of the
   * row leaves out (`assemblyRowLeftOutParts`): missing, as Assemble draws
   * them, so no loop runs through them.
   */
  leftOut: ReadonlySet<string> = new Set()
): {
  components: { componentId: string; bodyId: BodyId }[];
  missing: string[];
} {
  const set = document.assembly;
  if (!set) return { components: [], missing: [] };
  const bodies = assemblyComponentBodies(document, isLive);
  // No row is built here: every part naming another row comes back pending.
  const fromRow = new Map(
    assemblyRowDrawnParts(
      document,
      () => undefined,
      (_built, bodyId) => isLive(bodyId)
    ).map((part) => [part.componentId, part])
  );
  const components: { componentId: string; bodyId: BodyId }[] = [];
  const missing: string[] = [];
  for (const component of set.components) {
    if (leftOut.has(component.id) && fromRow.has(component.id)) {
      missing.push(component.id);
      continue;
    }
    const bodyId =
      bodies.get(component.id) ??
      fromRow.get(component.id)?.componentBodyId ??
      null;
    if (bodyId) components.push({ componentId: component.id, bodyId });
    else missing.push(component.id);
  }
  return { components, missing };
}

/**
 * #2914: the parts pinned to another configuration row than the active one
 * that the check still counts as present (`assemblyCheckComponents` takes
 * them as pending), in display order. Only a build of the row can say
 * whether it shows them.
 */
export function assemblyPendingRowParts(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
): string[] {
  const pinned = new Set(
    assemblyRowDrawnParts(
      document,
      () => undefined,
      (_built, bodyId) => isLive(bodyId)
    ).map((part) => part.componentId)
  );
  return assemblyCheckComponents(document, isLive)
    .components.map((component) => component.componentId)
    .filter((componentId) => pinned.has(componentId));
}

/**
 * AS09 (#2914): the parts pinned to another configuration row that the
 * worker's own build of their row leaves out (the row suppresses, consumes
 * or hides what makes them), as the interference check resolves them.
 * Assemble draws nothing for such a part, so no loop runs through it.
 *
 * It asks `check` (the sweep's worker request) for no position at all, so
 * the worker only builds the rows and resolves the parts, and reads the
 * parts it says their row shows no body for (`leftOut`). A part whose row
 * shows a body, even one with no exact solids to check (a mesh reference,
 * which is missing from the check but drawn and joined), or that the main
 * thread already has missing, is not listed. Nothing is listed when a build read was not clean: a stand-in
 * may show nothing where the row shows a body, so the part is still
 * judged present. A row that cannot be built refuses as the check does.
 */
export async function assemblyRowLeftOutParts(
  document: ProjectDocument,
  check: AssemblySweepCheck,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
): Promise<Set<string>> {
  const pending = new Set(assemblyPendingRowParts(document, isLive));
  if (pending.size === 0) return new Set();
  const { components } = assemblyCheckComponents(document, isLive);
  rowProbes += 1;
  const report = await check(
    document,
    components,
    [],
    `rows-${rowProbes}-${Date.now().toString(36)}`
  );
  if (report.provisional) return new Set();
  return new Set(
    (report.leftOut ?? []).filter((componentId) => pending.has(componentId))
  );
}

let rowProbes = 0;

/**
 * #2914: the pinned parts whose rows can decide that an open loop is not
 * there: leaving every pending one out lifts the refusal `refuses` makes
 * with the parts as the check has them. Empty when there is no refusal,
 * no such part, or leaving them all out does not lift it.
 */
export function assemblyRowsDecideLoop(
  document: ProjectDocument,
  refuses: (leftOut: ReadonlySet<string>) => string | null | undefined,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
): string[] {
  const pending = assemblyPendingRowParts(document, isLive);
  if (pending.length === 0) return [];
  return refuses(new Set(pending)) ? [] : pending;
}

/**
 * AS04 input: every component of the saved assembly at its solved pose (the
 * stored joint values, never an exploded offset or a transient drag), with the
 * live body it shows. Interference is a property of the assembled product,
 * so the exploded view, which only pulls parts apart for presentation, never
 * enters it. A component whose body is gone is reported in `missing` rather
 * than dropped, so a broken reference never reads as "no interference".
 *
 * AS09: a loop that is open at the stored values has no assembled pose to
 * check, so `open` says why and the check must not run: a loop the solver
 * drives that does not close, or a loop it declines whose closing joints
 * do not line up (#2892). A declined loop built closed is checked.
 *
 * #2914: a part pinned to another row counts as present until its row is
 * built. When the loop is open only through such parts (leaving them all
 * out closes it), `rowsDecide` names them: the check first has the worker
 * resolve them (`assemblyRowLeftOutParts`) and asks again with the ones it
 * leaves out (`leftOut`), which are then missing, as Assemble draws them.
 */
export function assemblyInterferenceOperands(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId),
  leftOut: ReadonlySet<string> = new Set()
): {
  operands: AssemblyInterferenceOperand[];
  missing: string[];
  open?: string;
  /** The pinned parts whose rows decide whether `open` stands (#2914). */
  rowsDecide?: string[];
} {
  const set = document.assembly;
  if (!set) return { operands: [], missing: [] };
  const { components, missing } = assemblyCheckComponents(
    document,
    isLive,
    leftOut
  );
  const stale = new Set(missing);
  const solution = solveAssembly(set, undefined, undefined, stale);
  const openAt = (staleComponents: ReadonlySet<string>) =>
    assemblyOpenLoops(set, {
      millimetresPerUnit: millimetresPerUnit(document.units),
      staleComponents
    })[0];
  const loop = openAt(stale);
  const rowsDecide = loop
    ? assemblyRowsDecideLoop(
        document,
        (rows) => (openAt(new Set([...stale, ...rows])) ? 'open' : null),
        isLive
      ).filter((componentId) => !leftOut.has(componentId))
    : [];
  const operands: AssemblyInterferenceOperand[] = [];
  for (const { componentId, bodyId } of components) {
    const pose = solution.poses.get(componentId);
    if (!pose) {
      missing.push(componentId);
      continue;
    }
    operands.push({ componentId, bodyId, matrix: transformToMatrix4(pose) });
  }
  // Display order, as the parts list has them.
  const order = new Map(set.components.map((c, index) => [c.id, index]));
  missing.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return loop
    ? {
        operands,
        missing,
        open: `${assemblyOpenLoopMessage(set, loop)} Close it to check for interference.`,
        ...(rowsDecide.length > 0 ? { rowsDecide } : {})
      }
    : { operands, missing };
}

/**
 * The pairs that need attention first: interference (largest measured volume
 * first, unmeasured after), then unknowns, then contact; clear pairs keep
 * display order behind them. Stable, so equal pairs keep the kernel's order.
 */
export function sortInterferencePairs(
  pairs: readonly AssemblyInterferencePair[]
): AssemblyInterferencePair[] {
  const rank = (pair: AssemblyInterferencePair) => {
    const verdict = pair.verdict;
    if (verdict.kind === 'interference') return 0;
    if (verdict.kind === 'unknown') return 1;
    return verdict.touching === true ? 2 : 3;
  };
  return pairs
    .map((pair, index) => ({ pair, index }))
    .sort((left, right) => {
      const byRank = rank(left.pair) - rank(right.pair);
      if (byRank !== 0) return byRank;
      const a = left.pair.verdict;
      const b = right.pair.verdict;
      if (a.kind === 'interference' && b.kind === 'interference') {
        const volume = (b.volume ?? -1) - (a.volume ?? -1);
        if (volume !== 0) return volume;
      }
      return left.index - right.index;
    })
    .map(({ pair }) => pair);
}

/** Counts for a one-line summary. */
export function summarizeInterference(report: AssemblyInterferenceReport): {
  interfering: number;
  unknown: number;
  touching: number;
  clear: number;
  missing: number;
} {
  const summary = {
    interfering: 0,
    unknown: 0,
    touching: 0,
    clear: 0,
    missing: report.missing.length
  };
  for (const { verdict } of report.pairs) {
    if (verdict.kind === 'interference') summary.interfering += 1;
    else if (verdict.kind === 'unknown') summary.unknown += 1;
    else if (verdict.touching === true) summary.touching += 1;
    else summary.clear += 1;
  }
  return summary;
}
