import {
  assemblyExplodeOffset,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  solveAssembly,
  transformToMatrix4,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { assemblyComponentBodies, staleAssemblyComponents } from './assembly';
import { isLiveAssemblyBody } from './assembly-bom';

/**
 * AS03 exploded drawing views (schema v114): where an exploded view draws
 * each body, as a column-major 4×4 world matrix by body id. A body some
 * component shows is placed at that component's solved pose (the stored
 * joint values) with its stored exploded offset applied after it, the
 * translation the Assemble viewport shows exploded (`T(offset) · pose`).
 * A body no component shows is absent: it is drawn where it was modelled.
 * Distinct source lineages that converge keep the later part's placement.
 * Drawing callers must refuse a view that would collapse a shared source.
 */
export function assemblyExplodedMatrices(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
): Map<BodyId, number[]> {
  const matrices = new Map<BodyId, number[]>();
  const set = document.assembly;
  if (!set) return matrices;
  const bodies = assemblyComponentBodies(document, isLive);
  const solution = solveAssembly(
    set,
    undefined,
    undefined,
    staleAssemblyComponents(bodies)
  );
  for (const component of set.components) {
    const bodyId = bodies.get(component.id);
    const pose = solution.poses.get(component.id);
    if (!bodyId || !pose) continue;
    const offset = assemblyExplodeOffset(set, component.id);
    matrices.set(
      bodyId,
      transformToMatrix4(
        offset
          ? {
              t: {
                x: pose.t.x + offset.x,
                y: pose.t.y + offset.y,
                z: pose.t.z + offset.z
              },
              q: pose.q
            }
          : pose
      )
    );
  }
  return matrices;
}

/**
 * AS09 (#2893): why exploded views cannot draw the assembly, or null. An
 * exploded view places each part from the tree solve of the stored joint
 * values (`assemblyExplodedMatrices`); while a loop does not close at
 * those values (a loop the solver drives, or one it declines whose closing
 * joints do not line up), that solve draws it open. As export, interference
 * and saved positions do, the view is refused instead: `bodyIds` are every
 * body the exploded view would place, so a view drawing any of them is
 * refused, and one drawing none is drawn as before.
 *
 * Solved exactly as `assemblyExplodedMatrices` solves (the same parts left
 * out for want of a live body), so it speaks of the loops the view draws.
 */
export function assemblyExplodedOpenLoop(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
): { message: string; bodyIds: ReadonlySet<BodyId> } | null {
  const set = document.assembly;
  if (!set || set.joints.length === 0) return null;
  const bodies = assemblyComponentBodies(document, isLive);
  const loop = assemblyOpenLoops(set, {
    millimetresPerUnit: millimetresPerUnit(document.units),
    staleComponents: staleAssemblyComponents(bodies)
  })[0];
  if (!loop) return null;
  const bodyIds = new Set<BodyId>();
  for (const bodyId of bodies.values()) if (bodyId) bodyIds.add(bodyId);
  return {
    message: `${assemblyOpenLoopMessage(set, loop)} Close it in Assemble to draw the view exploded.`,
    bodyIds
  };
}

/**
 * A key for the placements an exploded view draws `bodyIds` at: identical
 * placements give identical keys, so a sheet's model fence moves exactly
 * when a part of an exploded view is posed or pulled out differently.
 * Rounded to 1e-9 of the matrix entries, well below any drawn difference.
 */
export function explodedPlacementKey(
  matrices: ReadonlyMap<BodyId, readonly number[]>,
  bodyIds: readonly BodyId[]
): string {
  return [...new Set(bodyIds)]
    .sort()
    .map((bodyId) => {
      const matrix = matrices.get(bodyId);
      return matrix
        ? `${bodyId}:${matrix.map((value) => Math.round(value * 1e9) / 1e9).join(',')}`
        : `${bodyId}:-`;
    })
    .join(';');
}
