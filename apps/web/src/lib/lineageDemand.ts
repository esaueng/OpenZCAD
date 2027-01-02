import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BodyId, TopologySelection } from '@openzcad/shared';
import type { InteractionState } from './interaction/machine';

/**
 * Transient boolean-lineage demand (K05 on-demand probe).
 *
 * A set of body ids whose producing booleans must run the entity-evolution
 * probe. UI state only: it rides the geometry sync request like `analysis`,
 * is mixed into the per-feature history digest and the worker rebuild cache
 * key, and never reaches the persisted document, the canonical content, or
 * cloud sync.
 *
 * Sticky per open document: ids are only added while the document is open,
 * never removed, so lineage does not flip back and forth. Cleared when the
 * open document (project) changes.
 */

/** Sorted, deduplicated demand for wire/cache keys. */
export function normalizeLineageDemand(
  demand: readonly BodyId[] | ReadonlySet<BodyId> | undefined | null
): BodyId[] {
  if (!demand) {
    return [];
  }
  const ids: readonly BodyId[] = Array.isArray(demand)
    ? (demand as readonly BodyId[])
    : [...demand];
  const unique: BodyId[] = [...new Set<BodyId>(ids)];
  return unique.sort();
}

/** Stable key for a demand set; `[]` when empty. */
export function lineageDemandKey(
  demand: readonly BodyId[] | ReadonlySet<BodyId> | undefined | null
): string {
  return JSON.stringify(normalizeLineageDemand(demand));
}

/** Bodies a selection demands lineage for: face/edge picks on B demand B. */
export function demandedBodiesForSelections(
  selections:
    readonly TopologySelection[] | TopologySelection | null | undefined
): BodyId[] {
  if (!selections) {
    return [];
  }
  const list: readonly TopologySelection[] = Array.isArray(selections)
    ? selections
    : [selections];
  const bodies = new Set<BodyId>();
  for (const selection of list) {
    // Any sub-shape pick demands its body. `body` picks do not: they name
    // the publisher without proving a topology read. A future `vertex` pick
    // is covered by the same rule via the else branch.
    if (selection && selection.kind !== 'body') {
      bodies.add(selection.bodyId);
    }
  }
  return [...bodies];
}

/** Bodies an interaction state demands lineage for (started commands count). */
export function demandedBodiesForInteraction(
  interaction: InteractionState | null | undefined
): BodyId[] {
  if (interaction?.mode === 'edges') {
    return demandedBodiesForSelections(interaction.edges);
  }
  const bodyId: unknown =
    interaction?.mode === 'face' ? interaction.target.bodyId : undefined;
  return typeof bodyId === 'string' && bodyId ? [bodyId as BodyId] : [];
}

/** Merge new bodies into a sticky demand set; never shrinks. */
export function mergeLineageDemand(
  current: ReadonlySet<BodyId>,
  added: readonly BodyId[] | ReadonlySet<BodyId>
): Set<BodyId> {
  const next = new Set(current);
  for (const id of added) {
    next.add(id);
  }
  return next;
}

/**
 * Sticky lineage demand for the open document.
 *
 * - Adds bodies from topology selections and command (interaction) state.
 * - Adds the bodies the document itself asks about (`documentBodies`: a
 *   simulation study's), from the first render on, so opening a project
 *   builds once.
 * - Never shrinks while `projectId` is stable: deleting a study, or undoing
 *   one, leaves its bodies named rather than building the model again.
 * - Clears when `projectId` changes (document switch).
 *
 * Returns the sorted demand array for sync requests plus an `addBodies`
 * escape hatch for command entry points that pick topology without going
 * through the selection state (hole face pick, face-attached sketch, direct
 * edit, dimension).
 */
const NO_DEMAND: readonly BodyId[] = [];

export function useLineageDemand(input: {
  projectId: string | undefined;
  selections: readonly TopologySelection[];
  interaction: InteractionState | null | undefined;
  /** Keep the array while its bodies are the same. */
  documentBodies?: readonly BodyId[];
}): { demand: readonly BodyId[]; addBodies(bodies: readonly BodyId[]): void } {
  const {
    projectId,
    selections,
    interaction,
    documentBodies = NO_DEMAND
  } = input;
  const [held, setHeld] = useState<{
    projectId: string | undefined;
    demand: readonly BodyId[];
  }>({ projectId, demand: NO_DEMAND });
  const addBodies = useCallback(
    (bodies: readonly BodyId[]) => {
      setHeld((previous) => {
        const base = previous.projectId === projectId ? previous.demand : [];
        const missing = bodies.filter((bodyId) => !base.includes(bodyId));
        return missing.length === 0 && previous.projectId === projectId
          ? previous
          : {
              projectId,
              demand: normalizeLineageDemand([...base, ...missing])
            };
      });
    },
    [projectId]
  );
  useEffect(() => {
    const fresh = [
      ...demandedBodiesForSelections(selections),
      ...demandedBodiesForInteraction(interaction)
    ];
    setHeld((previous) => {
      const base = previous.projectId === projectId ? previous.demand : [];
      const missing = fresh.filter((bodyId) => !base.includes(bodyId));
      return missing.length === 0 && previous.projectId === projectId
        ? previous
        : { projectId, demand: normalizeLineageDemand([...base, ...missing]) };
    });
  }, [projectId, selections, interaction]);
  // A project switch clears the demand on this very render, before the
  // effect above records the new project.
  const current = held.projectId === projectId ? held.demand : NO_DEMAND;
  const demand = useMemo(
    () =>
      documentBodies.every((bodyId) => current.includes(bodyId))
        ? current
        : normalizeLineageDemand([...current, ...documentBodies]),
    [current, documentBodies]
  );
  // Held as the same array, so holding it is not a change of demand.
  useEffect(() => {
    if (demand === current) return;
    setHeld((previous) => {
      const base = previous.projectId === projectId ? previous.demand : [];
      // A pick made in the same render is already in there.
      const picked = base.filter((bodyId) => !demand.includes(bodyId));
      return {
        projectId,
        demand:
          picked.length === 0
            ? demand
            : normalizeLineageDemand([...demand, ...picked])
      };
    });
  }, [projectId, current, demand]);
  return { demand, addBodies };
}
