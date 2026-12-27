import {
  assemblyComponentBodies,
  isLiveAssemblyBody,
  staleAssemblyComponents
} from '@openzcad/document-core';
import {
  ASSEMBLY_JOINT_DOFS,
  asBuiltChildFrame,
  assemblyExplodeOffset,
  flipFrame,
  frameInWorld,
  framesCoincide,
  jointWorldFrames,
  millimetresPerUnit,
  placementToTransform,
  quarterTurnFrame,
  solveAssembly,
  transformToMatrix4,
  zeroJointValues,
  type AssemblyDofLimit,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblySet,
  type AssemblySolution,
  type AssemblyUnsolvedReason,
  type BodyId,
  type BodyTopology,
  type ProjectDocument,
  type TopologySelection,
  type UnitSystem,
  type Vector3
} from '@openzcad/shared';
import type {
  AssemblyJointToolState,
  AssemblyRuntimeState
} from './assemblyRuntime';
import { loopStatus, type LoopStatus } from './loopDrive';
import { assemblyRowRenderId } from './componentRows';
import type { MeasurementViewportAnnotation } from '../measurements';

/**
 * #2808: the parts Assemble draws as their own row body, under
 * `assemblyRowRenderId`, rather than as the live body other parts share
 * (`AssemblyComponentRows.own`).
 */
export interface AssemblyOwnRowParts {
  has(componentId: string): boolean;
}

/**
 * Everything the viewport and panels draw for an assembly, derived from the
 * saved section plus the runtime's transient values. Pure: same inputs, same
 * picture. Poses are exact rigid motions applied as object matrices, so a
 * moving part never re-tessellates and never rebuilds.
 */

export interface AssemblyJointGlyph {
  jointId: string;
  name: string;
  kind: AssemblyJointKind;
  selected: boolean;
  unsolved: AssemblyUnsolvedReason | null;
  /** The parent end's frame in world coordinates (the joint's axis). */
  frame: AssemblyFrame;
  values: number[];
  limits: (AssemblyDofLimit | null)[];
}

export interface AssemblyViewModel {
  set: AssemblySet;
  /**
   * The shown solve. Its `unsolved` leaves out the closing joints of loops
   * that are solved (AS09): those move with their loop.
   */
  solution: AssemblySolution;
  /**
   * What the joint graph alone cannot move, solved loops included: what
   * coupling checks read (a closing joint is still never coupled).
   */
  graphUnsolved: ReadonlyMap<string, AssemblyUnsolvedReason>;
  /** AS09: which loops close at the shown values. */
  loops: LoopStatus;
  /** Column-major 4×4 per shown component body (three.js `fromArray`). */
  matrices: Map<BodyId, number[]>;
  componentByBody: Map<BodyId, string>;
  /** Null when nothing live descends from the component's source. */
  bodyByComponent: ReadonlyMap<string, BodyId | null>;
  /** Viewport IDs for additional occurrences, keyed by their real source body. */
  copiesByBody: ReadonlyMap<BodyId, readonly BodyId[]>;
  renderBodyByComponent: ReadonlyMap<string, BodyId>;
  staleComponents: ReadonlySet<string>;
  /** Live bodies that are not components: drawn dimmed in Assemble. */
  otherBodyIds: BodyId[];
  glyphs: AssemblyJointGlyph[];
  /** The document's unit: a slide's values are in it. Absent reads as mm. */
  lengthUnit?: UnitSystem;
  /**
   * AS03: shown exploded. Each part's matrix carries its offset, the joint
   * glyphs are hidden (they belong to the assembled pose) and a drag moves
   * the part's offset instead of its joint.
   */
  exploded: boolean;
  /** Offsets the matrices carry while exploded, by component (world). */
  explodeOffsets: Map<string, Vector3>;
  /**
   * View and Tweak: the saved pose alone (`restAssemblyView`). Parts are
   * drawn where the assembly puts them, and nothing else of Assemble is:
   * picks, drags and menus stay those of the model.
   */
  atRest?: true;
}

type ViewRuntime = Pick<
  AssemblyRuntimeState,
  'overrides' | 'placementOverrides' | 'selectedJointId' | 'jointTool'
> &
  Partial<
    Pick<
      AssemblyRuntimeState,
      'motionSetup' | 'drivers' | 'exploded' | 'explodeOverrides'
    >
  >;

export const TOOL_PREVIEW_JOINT_ID = '__joint_tool_preview__';
/** The joint Make it move previews before Create. */
export const MOTION_SETUP_PREVIEW_JOINT_ID = '__motion_setup_preview__';

/**
 * The joint the tool would create from its picks. As-built when the two
 * picked frames already coincide in the world (same point, same axis line):
 * the moving part stays put. Otherwise snapped: the moving part's frame is
 * aligned onto the target's, with the tool's flip and quarter turns.
 */
export function jointFromTool(
  solution: AssemblySolution,
  tool: AssemblyJointToolState,
  id: string,
  name: string
): { joint: AssemblyJoint; asBuilt: boolean } | null {
  const { parent, child } = tool;
  if (!parent || !child || parent.componentId === child.componentId)
    return null;
  const parentPose = solution.poses.get(parent.componentId);
  const childPose = solution.poses.get(child.componentId);
  if (!parentPose || !childPose) return null;
  const coincide = framesCoincide(
    frameInWorld(parentPose, parent.frame),
    frameInWorld(childPose, child.frame)
  );
  let childFrame: AssemblyFrame;
  if (coincide) {
    childFrame = asBuiltChildFrame(
      parentPose,
      parent.frame,
      childPose,
      tool.kind
    );
  } else {
    // Picked frames point out of their faces, so mating parts face each
    // other: the moving frame is reversed onto the target's axis by default
    // (a face lands against the face, a pin goes into its hole). Flip undoes it.
    childFrame = tool.flip ? child.frame : flipFrame(child.frame);
    for (let turn = 0; turn < ((tool.quarterTurns % 4) + 4) % 4; turn += 1)
      childFrame = quarterTurnFrame(childFrame);
  }
  const dofs = ASSEMBLY_JOINT_DOFS[tool.kind];
  return {
    asBuilt: coincide !== null,
    joint: {
      id,
      name,
      kind: tool.kind,
      parent: {
        componentId: parent.componentId,
        frame: parent.frame,
        source: parent.source
      },
      child: {
        componentId: child.componentId,
        frame: childFrame,
        source: child.source
      },
      values: zeroJointValues(tool.kind),
      limits: dofs.map(() => null)
    }
  };
}

/** "Revolute 1", "Revolute 2"…: the next unused default joint name. */
export function nextJointName(
  set: AssemblySet | undefined,
  kind: AssemblyJointKind
): string {
  const base = kind.charAt(0).toUpperCase() + kind.slice(1);
  const names = new Set((set?.joints ?? []).map((j) => j.name));
  for (let n = 1; ; n += 1)
    if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

/**
 * Allocate viewport identities independently of placements and playback.
 * A part in `own` (#2808) is drawn under its own id, its body supplied by
 * its row, so it neither takes nor copies the live body others share.
 */
export function assemblyViewParts(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean,
  own?: AssemblyOwnRowParts
) {
  const bodyByComponent = assemblyComponentBodies(document, isLive);
  const renderBodyByComponent = new Map<string, BodyId>();
  const componentByBody = new Map<BodyId, string>();
  const copiesByBody = new Map<BodyId, BodyId[]>();
  const usedIds = new Set(document.bodyOrder);
  for (const [componentId, bodyId] of bodyByComponent) {
    if (!bodyId) continue;
    let renderId = bodyId;
    if (own?.has(componentId)) renderId = assemblyRowRenderId(componentId);
    else if (componentByBody.has(bodyId)) {
      const copies = copiesByBody.get(bodyId) ?? [];
      let suffix = 0;
      do {
        renderId = `assembly-instance:${componentId}:${suffix++}` as BodyId;
      } while (usedIds.has(renderId));
      usedIds.add(renderId);
      copies.push(renderId);
      copiesByBody.set(bodyId, copies);
    }
    renderBodyByComponent.set(componentId, renderId);
    componentByBody.set(renderId, componentId);
  }
  return {
    bodyByComponent,
    renderBodyByComponent,
    componentByBody,
    copiesByBody,
    staleComponents: staleAssemblyComponents(bodyByComponent),
    otherBodyIds: document.bodyOrder.filter(
      (bodyId) => isLive(bodyId) && !componentByBody.has(bodyId)
    )
  };
}

/** Each occurrence draws the current source's geometry under its viewport ID. */
export function assemblyRenderBodies<T extends { bodyId: BodyId }>(
  bodies: readonly T[],
  copiesByBody: AssemblyViewModel['copiesByBody'] | undefined
): readonly T[] {
  if (!copiesByBody?.size) return bodies;
  return bodies.flatMap((body) => [
    body,
    ...(copiesByBody.get(body.bodyId) ?? []).map((bodyId) => ({
      ...body,
      bodyId
    }))
  ]);
}

/** Nothing on screen beyond the saved assembly. */
const SAVED_VIEW: ViewRuntime = {
  overrides: new Map(),
  placementOverrides: new Map(),
  selectedJointId: null,
  jointTool: null
};

/**
 * The assembly as Assemble's panels show it: their parts (built, not
 * consumed), at the runtime's values, or at the saved ones. The panels
 * read it through `useAssemblyModel`; an export reads it at the saved
 * values (`exportLoopRefusal`), so both see the same loops.
 */
export function panelAssemblyView(
  document: ProjectDocument,
  runtime: ViewRuntime = SAVED_VIEW
): AssemblyViewModel | null {
  return buildAssemblyView(document, runtime, (bodyId) =>
    isLiveAssemblyBody(document, bodyId)
  );
}

/**
 * The assembly as saved, for a mode that only shows it. View and Tweak drew
 * every part where it was modelled, so the same project stood open at 30° in
 * Assemble and closed everywhere else, and jumped with each change of mode.
 * Null when nothing is posed.
 */
export function restAssemblyView(
  document: ProjectDocument,
  parts: ReturnType<typeof assemblyViewParts>
): AssemblyViewModel | null {
  const view = buildAssemblyView(document, SAVED_VIEW, undefined, parts);
  if (!view || view.matrices.size === 0) return null;
  return { ...view, glyphs: [], otherBodyIds: [], atRest: true };
}

/**
 * The body a pick at rest is on. A second occurrence of a part is drawn as
 * a copy only the viewport knows; the model has its source body.
 */
export function pickedAssemblyBody(
  view: Pick<AssemblyViewModel, 'atRest' | 'copiesByBody'> | null,
  bodyId: BodyId
): BodyId {
  if (view?.atRest)
    for (const [source, copies] of view.copiesByBody)
      if (copies.includes(bodyId)) return source;
  return bodyId;
}

/**
 * The further occurrence each repeated part was picked on, by the body its
 * occurrences share. A part picked on its first has none.
 */
export type PickedAssemblyCopies = ReadonlyMap<string, string>;

/**
 * The occurrences picked once `drawn`, a body on screen, is picked too, or
 * nothing is. A plain pick starts over; one that adds says only where its own
 * part was picked, and leaves the others where they were.
 */
export function copiesAfterPick(
  view: Parameters<typeof pickedAssemblyBody>[0],
  picked: PickedAssemblyCopies,
  drawn: BodyId | undefined,
  additive: boolean
): PickedAssemblyCopies {
  const next = new Map(additive ? picked : []);
  if (drawn) {
    const source = pickedAssemblyBody(view, drawn);
    if (source === drawn) next.delete(source);
    else next.set(source, drawn);
  }
  return next.size + picked.size === 0 ? picked : next;
}

/** What the model has selected, by the bodies it knows. */
interface NamedSelection {
  selectedBodyIds: string[];
  selectedTopology: TopologySelection | null;
  selectedEdges: TopologySelection[];
}

/**
 * The picked occurrences the selection still names the part of. A part let
 * go and chosen again by name (Objects, a History row) was picked on none.
 */
export function copiesStillPicked(
  picked: PickedAssemblyCopies,
  { selectedBodyIds, selectedTopology, selectedEdges }: NamedSelection
): PickedAssemblyCopies {
  const named = new Set<string | undefined>([
    ...selectedBodyIds,
    selectedTopology?.bodyId,
    ...selectedEdges.map((edge) => edge.bodyId)
  ]);
  const kept = [...picked].filter(([source]) => named.has(source));
  return kept.length === picked.size ? picked : new Map(kept);
}

/**
 * The model's selection as it is drawn: on the occurrences it was picked on.
 * The model names the shared body, which alone lit the part's first
 * occurrence for a click on the second.
 */
export function selectionOnCopies<
  Selection extends NamedSelection & {
    focusFaces: readonly TopologySelection[];
  }
>(selection: Selection, copies: PickedAssemblyCopies): Selection {
  if (copies.size === 0) return selection;
  const drawn = (bodyId: string) => copies.get(bodyId) ?? bodyId;
  const onCopy = (item: TopologySelection) => ({
    ...item,
    bodyId: drawn(item.bodyId) as BodyId
  });
  const { selectedTopology } = selection;
  return {
    ...selection,
    selectedBodyIds: selection.selectedBodyIds.map(drawn),
    selectedTopology: selectedTopology && onCopy(selectedTopology),
    selectedEdges: selection.selectedEdges.map(onCopy),
    focusFaces: selection.focusFaces.map(onCopy)
  };
}

/** A mesh's xyz run at a column-major pose; the same run without one. */
export function posedPositions<T extends ArrayLike<number>>(
  positions: T,
  pose: readonly number[] | undefined
): T | Float32Array {
  if (!pose) return positions;
  const placed = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    for (let row = 0; row < 3; row += 1)
      placed[i + row] =
        pose[row]! * x +
        pose[row + 4]! * y +
        pose[row + 8]! * z +
        pose[row + 12]!;
  }
  return placed;
}

/** A body's faces and edges as {@link posedPositions} places its mesh. */
export function posedTopology<
  Topology extends Pick<BodyTopology, 'faces' | 'edges'>
>(
  topology: Topology | undefined,
  pose: readonly number[] | undefined
): Topology | undefined {
  if (!topology || !pose) return topology;
  return {
    ...topology,
    edges: topology.edges.map((edge) => ({
      ...edge,
      points: Array.from(posedPositions(edge.points, pose))
    }))
  };
}

function posedPoint(point: Vector3, pose: readonly number[]): Vector3 {
  const [x, y, z] = [0, 1, 2].map(
    (row) =>
      pose[row]! * point.x +
      pose[row + 4]! * point.y +
      pose[row + 8]! * point.z +
      pose[row + 12]!
  );
  return { x: x!, y: y!, z: z! };
}

const UNMOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Two parts moved as one: what was measured between them still holds. */
function movedAlike(
  a: readonly number[] = UNMOVED,
  b: readonly number[] = UNMOVED
): boolean {
  return a.every((value, index) => Math.abs(value - b[index]!) <= 1e-9);
}

/**
 * Kept measurements over parts drawn at their saved pose. A result is read
 * where the parts were modelled, so one on a single part, or between parts
 * that moved as one, goes where they stand. One between parts that moved
 * apart has no place here: its figure is not the gap on screen. It stays
 * listed, and Measure, which draws the parts as modelled, shows it again.
 */
export function measurementsAtRest(
  annotations: MeasurementViewportAnnotation[],
  view: Pick<AssemblyViewModel, 'matrices' | 'bodyByComponent'>
): MeasurementViewportAnnotation[] {
  const partBodies = new Set(view.bodyByComponent.values());
  return annotations.flatMap((annotation) => {
    const bodyIds = annotation.bodyIds ?? [];
    // A part drawn only under a row's own id (#2808) is not where its body is.
    if (bodyIds.some((id) => partBodies.has(id) && !view.matrices.has(id)))
      return [];
    const [pose, ...others] = bodyIds.map((id) => view.matrices.get(id));
    if (!others.every((other) => movedAlike(pose, other))) return [];
    if (!pose) return [annotation];
    const { extent } = annotation;
    const corners = extent
      ? [extent.min.x, extent.max.x].flatMap((x) =>
          [extent.min.y, extent.max.y].flatMap((y) =>
            [extent.min.z, extent.max.z].map((z) =>
              posedPoint({ x, y, z }, pose)
            )
          )
        )
      : [];
    const bound = (pick: (...values: number[]) => number): Vector3 => ({
      x: pick(...corners.map(({ x }) => x)),
      y: pick(...corners.map(({ y }) => y)),
      z: pick(...corners.map(({ z }) => z))
    });
    return [
      {
        ...annotation,
        anchor: posedPoint(annotation.anchor, pose),
        segments: annotation.segments.map((segment) => ({
          ...segment,
          start: posedPoint(segment.start, pose),
          end: posedPoint(segment.end, pose)
        })),
        ...(extent
          ? {
              extent: { ...extent, min: bound(Math.min), max: bound(Math.max) }
            }
          : {})
      }
    ];
  });
}

export function buildAssemblyView(
  document: ProjectDocument,
  runtime: ViewRuntime,
  isLive: (bodyId: BodyId) => boolean = () => true,
  parts = assemblyViewParts(document, isLive)
): AssemblyViewModel | null {
  const saved = document.assembly;
  if (!saved) return null;
  const { staleComponents, renderBodyByComponent } = parts;
  let set: AssemblySet = saved;
  if (runtime.placementOverrides.size > 0) {
    set = {
      ...saved,
      components: saved.components.map((c) => {
        const placement = runtime.placementOverrides.get(c.id);
        return placement ? { ...c, placement } : c;
      })
    };
  }
  const tool = runtime.jointTool;
  if (
    tool?.step === 'review' &&
    tool.parent &&
    tool.child &&
    !staleComponents.has(tool.parent.componentId) &&
    !staleComponents.has(tool.child.componentId)
  ) {
    const base = solveAssembly(
      set,
      runtime.overrides,
      runtime.drivers,
      staleComponents
    );
    const preview = jointFromTool(base, tool, TOOL_PREVIEW_JOINT_ID, 'Preview');
    if (preview) set = { ...set, joints: [...set.joints, preview.joint] };
  }
  const setupPreview = runtime.motionSetup?.preview;
  if (setupPreview) {
    const baseId = setupPreview.parent.componentId;
    // Create fixes a floating base before adding the joint. Preview the
    // same grounding without mutating the saved assembly; otherwise the
    // solver can anchor an earlier-listed moving part and move the base.
    const groundBase =
      solveAssembly(set, undefined, undefined, staleComponents).roles.get(
        baseId
      ) === 'free';
    set = {
      ...set,
      components: groundBase
        ? set.components.map((component) =>
            component.id === baseId
              ? { ...component, grounded: true }
              : component
          )
        : set.components,
      joints: [
        ...set.joints,
        { ...setupPreview, id: MOTION_SETUP_PREVIEW_JOINT_ID }
      ]
    };
  }
  const solved = solveAssembly(
    set,
    runtime.overrides,
    runtime.drivers,
    staleComponents
  );
  // AS09: a loop whose shown values close it is solved, not "can't move".
  // The joint graph still calls its closing joint a loop (`graphUnsolved`),
  // which couplings keep reading: a closing joint is never coupled.
  const loops = loopStatus(set, solved.values, {
    millimetresPerUnit: millimetresPerUnit(document.units),
    staleComponents
  });
  const solution: AssemblySolution =
    loops.solved.size === 0
      ? solved
      : {
          ...solved,
          unsolved: new Map(
            [...solved.unsolved].filter(
              ([id, reason]) => reason !== 'loop' || !loops.solved.has(id)
            )
          )
        };
  const matrices = new Map<BodyId, number[]>();
  const exploded = runtime.exploded === true;
  const explodeOffsets = new Map<string, Vector3>();
  for (const component of set.components) {
    const bodyId = renderBodyByComponent.get(component.id);
    const pose = solution.poses.get(component.id);
    if (!bodyId || !pose) continue;
    const offset = exploded
      ? (runtime.explodeOverrides?.get(component.id) ??
        assemblyExplodeOffset(set, component.id))
      : null;
    if (offset) explodeOffsets.set(component.id, offset);
    // The offset is applied after the pose: a world translation.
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
  const glyphs: AssemblyJointGlyph[] = [];
  for (const joint of exploded ? [] : set.joints) {
    if (solution.unsolved.get(joint.id) === 'stale-source') continue;
    const frames = jointWorldFrames(solution, joint);
    if (!frames) continue;
    glyphs.push({
      jointId: joint.id,
      name: joint.name,
      kind: joint.kind,
      selected:
        joint.id === runtime.selectedJointId ||
        joint.id === TOOL_PREVIEW_JOINT_ID ||
        joint.id === MOTION_SETUP_PREVIEW_JOINT_ID,
      unsolved: solution.unsolved.get(joint.id) ?? null,
      frame: frames.parent,
      values: solution.values.get(joint.id) ?? [...joint.values],
      limits: joint.limits
    });
  }
  return {
    set,
    solution,
    graphUnsolved: solved.unsolved,
    loops,
    matrices,
    ...parts,
    lengthUnit: document.units,
    glyphs,
    exploded,
    explodeOffsets
  };
}

/**
 * Whether the view draws a part anywhere but its rest position, the pose the
 * saved joint values and placements solve to (which the static interference
 * check reads). Every way `buildAssemblyView` moves a part counts: a
 * transient joint value (a study, a scrub, a sweep's "Show"), a placement
 * being dragged, and the exploded view's offsets, which it applies on top of
 * the solved pose. Exploded with no part pulled out is still the rest
 * position.
 */
export function assemblyViewLeavesRest(
  set: AssemblySet | undefined,
  runtime: Pick<
    AssemblyRuntimeState,
    'overrides' | 'placementOverrides' | 'exploded' | 'explodeOverrides'
  >
): boolean {
  if (runtime.placementOverrides.size > 0) return true;
  for (const [jointId, values] of runtime.overrides) {
    const saved = set?.joints.find((joint) => joint.id === jointId)?.values;
    if (
      !saved ||
      values.some((value, dof) => Math.abs(value - (saved[dof] ?? 0)) > 1e-9)
    )
      return true;
  }
  if (!runtime.exploded || !set) return false;
  return set.components.some((component) => {
    const offset =
      runtime.explodeOverrides.get(component.id) ??
      assemblyExplodeOffset(set, component.id);
    return (
      offset !== null &&
      Math.max(Math.abs(offset.x), Math.abs(offset.y), Math.abs(offset.z)) >
        1e-9
    );
  });
}

/** A component's placement as a column-major matrix (identity: as modelled). */
export function placementMatrix(
  set: AssemblySet,
  componentId: string
): number[] | null {
  const component = set.components.find((c) => c.id === componentId);
  return component
    ? transformToMatrix4(placementToTransform(component.placement))
    : null;
}
