import type {
  ActiveRowOverride,
  RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import type { ProjectDocument } from '@openzcad/shared';
import type { RowOverrideOffer } from '../components/RowOverrideDialog';

/**
 * #2463: the offer a refusal of `parts` makes, or null when it names none.
 *
 * - `chosen`: the parts the user chose for the export that was refused
 *   again. They are offered once more beside the new ones (a part named
 *   again is the refusal's, with its row now), so the dialog says every
 *   part the next export would substitute, and nothing is substituted that
 *   was not confirmed in it.
 * - `runner`: read once, at the confirmation, it is the export as the
 *   latest handler would run it: the document that handler exports, and
 *   the call that runs it. The check below and the export read that one
 *   snapshot, so they cannot disagree (a project switch the command
 *   manager has made but the handler not yet seen exports nothing).
 * - The offer belongs to `document`'s project: confirmed while the runner
 *   exports another project (or none), it does nothing but close, so it
 *   never exports a project other than the one it named.
 * - The consent is bound to each part's pinned row and the active row the
 *   dialog named (`consentHolds`): when either changed by the confirmation
 *   (another row made active while the refused export built, a pin moved),
 *   the export runs again with nothing substituted, so whatever still
 *   refuses is offered afresh, in the words of the document as it is.
 */
export function rowOverrideOffer(input: {
  format: string;
  refusal: string;
  parts: readonly RowSubstitution[] | undefined;
  chosen?: readonly RowSubstitution[] | undefined;
  document: ProjectDocument | null;
  /** The export as it would run now: see above. */
  runner(): RowOverrideRunner;
}): RowOverrideOffer | null {
  const parts = input.parts ?? [];
  if (parts.length === 0) return null;
  const named = new Set(parts.map((part) => part.componentId));
  const all = [
    ...(input.chosen ?? []).filter((part) => !named.has(part.componentId)),
    ...parts
  ];
  return {
    format: input.format,
    refusal: input.refusal,
    parts: all,
    document: input.document,
    confirm: () => {
      const run = input.runner();
      const now = run.document;
      if (!now || now.projectId !== input.document?.projectId) return;
      run.rerun(consentHolds(all, input.document, now) ? all : undefined);
    }
  };
}

/** An export as a handler would run it: its document, and the run. */
export interface RowOverrideRunner {
  /** The document the handler exports. */
  document: ProjectDocument | null;
  rerun(parts: readonly RowSubstitution[] | undefined): void;
}

/**
 * Whether a consent to substitute `parts`, given on `offered`, still holds
 * for `now`: the same project, each part still pinned to the row named, and
 * the same configuration active as the one its geometry would come from.
 */
export function consentHolds(
  parts: readonly RowSubstitution[],
  offered: ProjectDocument | null,
  now: ProjectDocument | null
): boolean {
  if (!offered || !now || offered.projectId !== now.projectId) return false;
  const active = now.configurations?.activeRowId ?? null;
  return parts.every(
    (part) =>
      (part.activeRowId === undefined || part.activeRowId === active) &&
      now.assembly?.components.find((entry) => entry.id === part.componentId)
        ?.configurationId === part.rowId
  );
}

/** The pairs an export is told to substitute, for `parts` (none: none). */
export function activeRowPairs(
  parts: readonly RowSubstitution[] | undefined
): ActiveRowOverride[] | undefined {
  return parts?.map(({ componentId, rowId }) => ({ componentId, rowId }));
}
