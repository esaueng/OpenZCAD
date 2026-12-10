import type { ExactExportPlan } from '@openzcad/kernel-adapter/exact';
import type {
  ExactExportPlanState,
  ExactExportRequest
} from '../hooks/useExactExportPlans';
import type { ExportScope } from './exportScope';

/**
 * #2097, #2102, F06: what the STEP and IGES controls say. They never
 * predict what the exporter writes: they show the kernel's own plan of the
 * export (`planExactExport`), read on demand when an entry point opens
 * (`useExactExportPlans`), and the exporter writes that same plan.
 */
export interface ExactExportControls {
  /** Why STEP and IGES are off: the plan's refusal, or a brief check. */
  unavailableReason: string | null;
  /** The mesh references left out, said beside the STEP and IGES titles. */
  note: string | null;
  /** The STEP scope label while mesh references are left out. */
  scopeLabel: string | null;
}

/** #2463: said after a refusal the export dialog can answer. */
export const EXACT_EXPORT_SUBSTITUTE_HINT =
  'Export to choose whether to use the active configuration for them.';

/** Said for the moment between an entry point opening and its plan. */
export const EXACT_EXPORT_CHECKING = 'Checking…';

/**
 * Said once the plan could not be read, after its retries (the worker
 * restarted, say). Reopening the entry point reads it again.
 */
export function exactExportCheckFailed(error: string): string {
  return `STEP and IGES could not be checked: ${error.replace(/[.\s]+$/, '')}. Reopen this menu to check again.`;
}

/**
 * "exact bodies (2, 1 mesh reference left out)" / "visible exact bodies (2,
 * 1 hidden, 1 mesh reference left out)", in the way `exportScopeLabel`
 * counts an all-bodies scope.
 */
function exactScopeLabel(
  scope: Pick<ExportScope, 'hiddenExcluded'>,
  exact: number,
  meshes: number
): string {
  const left = [
    ...(scope.hiddenExcluded > 0 ? [`${scope.hiddenExcluded} hidden`] : []),
    `${meshes} mesh ${meshes === 1 ? 'reference' : 'references'}`
  ].join(', ');
  return `${scope.hiddenExcluded > 0 ? 'visible ' : ''}exact bodies (${exact}, ${left} left out)`;
}

/** Another row's scope, which hides nothing the label could count. */
const NO_HIDDEN = { hiddenExcluded: 0 };

/**
 * What the STEP and IGES controls show of `state`, or null when there is
 * nothing to add to the shared scope: no plan read yet (the click reads
 * it), or a plan that writes the scope as it is. `scope` is the active
 * row's export scope, for its label; null for another row.
 */
export function exactExportControls(
  state: ExactExportPlanState,
  scope: ExportScope | null
): ExactExportControls | null {
  if (state.status === 'unknown') return null;
  if (state.status === 'checking')
    return {
      unavailableReason: EXACT_EXPORT_CHECKING,
      note: null,
      scopeLabel: null
    };
  if (state.status === 'failed')
    return {
      unavailableReason: exactExportCheckFailed(state.error),
      note: null,
      scopeLabel: null
    };
  const { plan } = state;
  if (plan.refusal === null && plan.note === null) return null;
  // #2463: a refusal the user may answer by exporting parts using the
  // active configuration leaves STEP and IGES on: the click asks.
  if (plan.substitutable?.length)
    return {
      unavailableReason: null,
      note: `${plan.refusal} ${EXACT_EXPORT_SUBSTITUTE_HINT}`,
      scopeLabel: null
    };
  // #2460: a refusal of mesh references alone counts them too ("exact
  // bodies (0, 1 mesh reference left out)"), not "all bodies", for another
  // row as well: nothing in its scope is written, whatever it hides.
  const meshes = plan.meshReferences.length;
  const labelScope =
    scope ?? (plan.refusal !== null && meshes > 0 ? NO_HIDDEN : null);
  return {
    unavailableReason: plan.refusal,
    note: plan.refusal === null ? plan.note : null,
    scopeLabel:
      labelScope !== null && !scope?.selection && meshes > 0
        ? exactScopeLabel(labelScope, plan.bodyIds.length, meshes)
        : null
  };
}

/**
 * #2942: whether an entry point that opens now has a plan to read first:
 * nothing has asked for it yet (`unknown`), and nothing known without the
 * kernel (`syncReason`) already stops STEP and IGES. Until the opening
 * takes its hold, such an entry point says `EXACT_EXPORT_CHECKING`, not
 * the scope the controls offer before any read.
 */
export function exactExportUnread(
  syncReason: string | null,
  state: ExactExportPlanState
): boolean {
  return syncReason === null && state.status === 'unknown';
}

/**
 * #2254, #2255: what a read plan says of the bodies a failed feature keeps
 * out of the file and the ones written from retained sketch geometry: its
 * note, or null when it owes none. Undefined while no plan says (none read
 * yet, a refusal, a failed read): the caller then says what the model on
 * screen shows, which is all it has. A row that is not on screen, or a part
 * pinned to one, is built by the plan alone, so only the plan can name what
 * that build left out.
 */
export function exactExportFailureNote(
  state: ExactExportPlanState
): string | null | undefined {
  return state.status === 'ready' ? state.plan.failures?.note : undefined;
}

/**
 * #2097, #2102, F06: what one STEP or IGES click is for, read at the click
 * and again after each await of it: the workspace (its command manager),
 * the project, the document's content, its active row, the row and scope
 * the click writes, and whether a saved version is previewed. Another
 * project or the library, an edit, a configuration switch, a scope change
 * or a preview opening meanwhile each change it, and the click is dropped.
 */
export interface ExportClickToken {
  workspace: object | null;
  projectId: string | null;
  /** `exactExportContentKey` of the document, or null for none. */
  contentKey: string | null;
  activeRowId: string | null;
  /** The row the click writes: another row's id, or null for the active one. */
  rowId: string | null;
  /**
   * The active row's scope the click asks for (the bodies to write and the
   * ones a failed feature keeps out, which the plan names); empty for
   * another row.
   */
  bodyIds: readonly string[];
  /** Whether that scope is the user's body selection (#2258). */
  selection: boolean;
  previewActive: boolean;
}

/**
 * #2258: whether a click's token keeps the body-selection mode. Only a STEP
 * of the active row writes a different file for a selection (it leaves the
 * other bodies' PMI out of scope); IGES, and another row, write the same.
 */
export function exportClickMindsSelection(
  output: string,
  rowId: string | null,
  selection: boolean
): boolean {
  return output === 'export-step' && rowId === null && selection;
}

export function sameExportClickToken(
  a: ExportClickToken,
  b: ExportClickToken
): boolean {
  return (
    a.workspace === b.workspace &&
    a.projectId === b.projectId &&
    a.contentKey === b.contentKey &&
    a.activeRowId === b.activeRowId &&
    a.rowId === b.rowId &&
    a.selection === b.selection &&
    a.previewActive === b.previewActive &&
    a.bodyIds.length === b.bodyIds.length &&
    a.bodyIds.every((bodyId, i) => bodyId === b.bodyIds[i])
  );
}

/** What one await of a click came to: its value, its error, or `left`. */
export type ExportClickStep<T> =
  | { status: 'done'; value: T }
  | { status: 'failed'; error: unknown }
  | { status: 'left' };

/**
 * `work` started now (a throw is its error) and awaited, then `stillCurrent`
 * asked: `left` once it says no.
 */
async function settleAtClick<T>(
  work: () => PromiseLike<T>,
  stillCurrent: () => boolean
): Promise<ExportClickStep<T>> {
  try {
    const value = await work();
    return stillCurrent() ? { status: 'done', value } : { status: 'left' };
  } catch (error) {
    return stillCurrent() ? { status: 'failed', error } : { status: 'left' };
  }
}

/**
 * The one guard of a STEP or IGES click: the token `capture` reads at the
 * click is kept, and `current` reads it again and compares. `step` starts
 * and awaits one piece of the click's work, then asks `current`: each await
 * before the export starts (its plan, the writer's module) goes through it,
 * so a click whose token changed is dropped there, silently.
 */
export function exportClickGuard(capture: () => ExportClickToken) {
  const atClick = capture();
  const current = () => sameExportClickToken(atClick, capture());
  return {
    current,
    step: <T>(work: () => PromiseLike<T>) => settleAtClick(work, current)
  };
}

/**
 * #2097, #2102: a STEP or IGES click's plan, read before the export runs
 * (`ensure`). The read can take a while, so the click is dropped
 * (`left`) when `stillCurrent` (the click's `exportClickGuard`) says what
 * it was for changed meanwhile. `unread` when the worker could not read
 * it: the export reads it again.
 */
export async function readExactExportPlanAtClick(
  ensure: (request: ExactExportRequest) => Promise<ExactExportPlan>,
  request: ExactExportRequest,
  stillCurrent: () => boolean
): Promise<
  | { status: 'plan'; plan: ExactExportPlan }
  | { status: 'unread' }
  | { status: 'left' }
> {
  const read = await settleAtClick(() => ensure(request), stillCurrent);
  if (read.status === 'left') return read;
  return read.status === 'done'
    ? { status: 'plan', plan: read.value }
    : { status: 'unread' };
}

/**
 * #2097, #2102, F06: one STEP or IGES click, from its plan to the export:
 * the plan is read (`ensure`), a refusal said, the writer's module loaded
 * (`load`), then `write` starts the export job. The guard
 * (`exportClickGuard` of `token`) is asked after the plan and the module;
 * once what the click was for changed there, nothing is written or said.
 * Once `write` starts, the job writes the file of the click's `request`:
 * a later edit, switch or navigation does not cancel it.
 */
export async function runExactExportClick<M>(input: {
  /** The click's `ExportClickToken`, read now. */
  token: () => ExportClickToken;
  ensure: (request: ExactExportRequest) => Promise<ExactExportPlan>;
  request: ExactExportRequest;
  /** The module that writes the file, imported on demand. */
  load: () => PromiseLike<M>;
  /** Says the plan's refusal; `plan` may offer a substitution (#2463). */
  refuse: (reason: string, plan: ExactExportPlan) => void;
  /** Says why the module could not be loaded. */
  unloaded: (error: unknown) => void;
  /** Starts the export job of the click's `request` with the module. */
  write: (module: M, request: ExactExportRequest) => Promise<void>;
}): Promise<'written' | 'refused' | 'unloaded' | 'left'> {
  const click = exportClickGuard(input.token);
  const read = await readExactExportPlanAtClick(
    input.ensure,
    input.request,
    click.current
  );
  if (read.status === 'left') return 'left';
  // `unread`: the worker could not read the plan; the export reads it
  // again, and says what stops it.
  if (read.status === 'plan' && read.plan.refusal !== null) {
    if (!click.current()) return 'left';
    input.refuse(read.plan.refusal, read.plan);
    return 'refused';
  }
  const loaded = await click.step(input.load);
  if (loaded.status === 'left') return 'left';
  // The token can change in a microtask after the import settles: ask
  // again right before saying anything or starting the job, with no await
  // between the check and the start.
  if (!click.current()) return 'left';
  if (loaded.status === 'failed') {
    input.unloaded(loaded.error);
    return 'unloaded';
  }
  await input.write(loaded.value, input.request);
  return 'written';
}
