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
 * - `rerun`: runs the export again, with the parts confirmed. The caller
 *   passes its latest handler, so a confirmation reads the document as it
 *   is then, never the one the refused export started from; the kernel
 *   substitutes only parts that still refuse and are still pinned to the
 *   row confirmed.
 */
export function rowOverrideOffer(input: {
  format: string;
  refusal: string;
  parts: readonly RowSubstitution[] | undefined;
  chosen?: readonly RowSubstitution[] | undefined;
  document: ProjectDocument | null;
  rerun(parts: readonly RowSubstitution[]): void;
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
    confirm: () => input.rerun(all)
  };
}

/** The pairs an export is told to substitute, for `parts` (none: none). */
export function activeRowPairs(
  parts: readonly RowSubstitution[] | undefined
): ActiveRowOverride[] | undefined {
  return parts?.map(({ componentId, rowId }) => ({ componentId, rowId }));
}
