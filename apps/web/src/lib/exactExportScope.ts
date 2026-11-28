import type { ExactExportPlanState } from '../hooks/useExactExportPlans';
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

/** Said for the moment between an entry point opening and its plan. */
export const EXACT_EXPORT_CHECKING = 'Checking…';

/**
 * "exact bodies (2, 1 mesh reference left out)" / "visible exact bodies (2,
 * 1 hidden, 1 mesh reference left out)", in the way `exportScopeLabel`
 * counts an all-bodies scope.
 */
function exactScopeLabel(
  scope: ExportScope,
  exact: number,
  meshes: number
): string {
  const left = [
    ...(scope.hiddenExcluded > 0 ? [`${scope.hiddenExcluded} hidden`] : []),
    `${meshes} mesh ${meshes === 1 ? 'reference' : 'references'}`
  ].join(', ');
  return `${scope.hiddenExcluded > 0 ? 'visible ' : ''}exact bodies (${exact}, ${left} left out)`;
}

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
  const { plan } = state;
  if (plan.refusal === null && plan.note === null) return null;
  return {
    unavailableReason: plan.refusal,
    note: plan.refusal === null ? plan.note : null,
    scopeLabel:
      plan.refusal === null &&
      scope !== null &&
      !scope.selection &&
      plan.meshReferences.length > 0
        ? exactScopeLabel(
            scope,
            plan.bodyIds.length,
            plan.meshReferences.length
          )
        : null
  };
}
