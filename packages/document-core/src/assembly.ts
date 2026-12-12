import {
  ASSEMBLY_JOINT_DOFS,
  assertAssemblySet,
  clampJointValues,
  coupledJointValues,
  couplingAddError,
  couplingImmovableJoint,
  couplingLimitsConflict,
  couplingOffsetAtPose,
  screwSense,
  deepClone,
  emptyAssemblySet,
  isAssemblySetEmpty,
  jointAddError,
  normalizeQuaternion,
  ownEntry,
  solveAssembly,
  transformToPlacement,
  IDENTITY_PLACEMENT,
  type AssemblyComponent,
  type AssemblyCoupling,
  type AssemblyCouplingEnd,
  type AssemblyCouplingGears,
  type AssemblyCouplingKind,
  type AssemblyCouplingUnits,
  type AssemblyDofLimit,
  type AssemblyJoint,
  type AssemblyJointEnd,
  type AssemblyJointKind,
  type AssemblyMotionStudy,
  type AssemblyPlacement,
  type AssemblySet,
  type BodyId,
  type FeatureId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  assertAssemblyCouplingSchema,
  assertAssemblyScrewCouplingSchema,
  assertAssemblyExplodeSchema,
  assertAssemblyInstancesSchema,
  assertAssemblySchema,
  assertComponentConfigurationSchema
} from './document-content-schema';
import { getParameterHiddenBodyIds } from './index';
import { bodySourceMap } from './object-folders';
import { isLiveAssemblyBody } from './assembly-bom';

/**
 * AS01/AS02/AS06/AS07 assembly commands (schema v54). Each carries explicit
 * ids, names, frames and values, so undo, redo and replay reproduce the same
 * assembly, and none of them changes geometry: a rebuild never reads
 * `assembly`. A structural edit (joints, grounding, components) first writes
 * every component's current solved pose into its placement, so nothing on
 * screen jumps when the joint graph changes.
 *
 * Schema v56 adds couplings. Every command that writes joint values, limits
 * or couplings settles the coupled values before it returns, so the stored
 * values always satisfy every coupling: the joint that was written leads
 * and the joints coupled to it follow.
 */

export interface AssemblyComponentsAddInput {
  components: {
    componentId: string;
    name: string;
    bodyId: BodyId;
    grounded: boolean;
    /** Defaults to the identity: the body where it was modelled. */
    placement?: AssemblyPlacement;
  }[];
}

export interface AssemblyComponentUpdateInput {
  componentId: string;
  name?: string;
  grounded?: boolean;
  placement?: AssemblyPlacement;
  /**
   * F06 (schema v90): the configuration row the component shows, or null
   * to follow the document's active row.
   */
  configurationId?: string | null;
}

export interface AssemblyComponentDeleteInput {
  componentId: string;
}

export interface AssemblyJointAddInput {
  joint: AssemblyJoint;
}

export interface AssemblyJointUpdateInput {
  jointId: string;
  name?: string;
  /** A new kind resets the values to zero and clears the limits. */
  kind?: AssemblyJointKind;
  parent?: AssemblyJointEnd;
  child?: AssemblyJointEnd;
  values?: number[];
  limits?: (AssemblyDofLimit | null)[];
}

export interface AssemblyJointDeleteInput {
  jointId: string;
}

/** A drag or a saved position applied: joint values and free placements. */
export interface AssemblyPoseSetInput {
  values?: Record<string, number[]>;
  placements?: Record<string, AssemblyPlacement>;
  /**
   * Schema v56. The motions that were moved, most important first: in a
   * coupled group the first of them leads and the joints coupled to it
   * follow, whatever other values are written beside it. Absent, the first
   * written member of each group (in the group's stored order) leads.
   */
  drivers?: AssemblyCouplingEnd[];
}

export interface AssemblyPositionSaveInput {
  positionId: string;
  name: string;
  values: Record<string, number[]>;
}

export interface AssemblyPositionDeleteInput {
  positionId: string;
}

export interface AssemblyCouplingAddInput {
  coupling: {
    id: string;
    name: string;
    driver: AssemblyCouplingEnd;
    driven: AssemblyCouplingEnd;
    /** Driven units per driver unit; never zero. */
    ratio: number;
    /**
     * Omitted, the coupling holds the pose both joints are in now (a meshed
     * pair keeps its tooth phase). Given, the driven joint moves to it.
     */
    offset?: number;
    /** The gear parts it was placed for, when it is a gear pair. */
    gears?: AssemblyCouplingGears;
    /** AS08 (schema v160): `screw` for a coupling made as a screw. */
    kind?: AssemblyCouplingKind;
    /**
     * AS08: the units the ratio was typed in (driver's, driven's). When
     * given, a coupling whose motions have other units is refused
     * (`coupling:units`). Checked only; never stored.
     */
    units?: AssemblyCouplingUnits;
  };
}

export interface AssemblyCouplingUpdateInput {
  couplingId: string;
  name?: string;
  /** A new ratio keeps the current pose unless `offset` is given too. */
  ratio?: number;
  offset?: number;
  /** AS08: the units a new ratio was typed in; checked, never stored. */
  units?: AssemblyCouplingUnits;
}

export interface AssemblyCouplingDeleteInput {
  couplingId: string;
}

/** Adds the study, or replaces the one with the same id. */
export interface AssemblyStudySetInput {
  study: AssemblyMotionStudy;
}

/**
 * AS03 exploded view (schema v61). `offsets` writes each named component's
 * offset (world, the placements' length unit); null or a zero vector puts the part back. `reset`
 * first clears every offset, so `{ reset: true, offsets: {} }` collapses the
 * view. One command is one undo step: a drag commits the part it moved.
 */
export interface AssemblyExplodeSetInput {
  offsets: Record<string, Vector3 | null>;
  reset?: boolean;
}

export interface AssemblyStudyDeleteInput {
  studyId: string;
}

function withAssembly(
  document: ProjectDocument,
  edit: (set: AssemblySet) => AssemblySet
): ProjectDocument {
  assertAssemblySchema(document.schemaVersion);
  const before = document.assembly ?? emptyAssemblySet();
  const after = edit(deepClone(before));
  // An edit that changes nothing returns the same document, which the
  // command manager records as no edit at all.
  if (JSON.stringify(after) === JSON.stringify(before)) return document;
  // Any edit (fixing a part in place, moving a joint's end) that would stop
  // a coupled joint is refused: its mate would go on moving alone.
  const stuck = couplingImmovableJoint(after);
  if (stuck)
    throw new Error(
      `That would leave ${stuck.joint.name} unable to move (it would close a loop or join two fixed parts), and ${stuck.coupling.name} moves it with another joint. Remove ${stuck.coupling.name} first.`
    );
  const assembly = isAssemblySetEmpty(after) ? undefined : after;
  assertAssemblySet(assembly);
  const { assembly: _previous, ...rest } = document;
  return {
    ...rest,
    // Fresh arrays: the command manager appends this command to the log of
    // the document returned here, and a shared array would write it into
    // the previous document too.
    commandLog: [...document.commandLog],
    revisions: [...document.revisions],
    checkpoints: [...document.checkpoints],
    ...(assembly ? { assembly } : {}),
    version: document.version + 1
  };
}

function cleanName(name: string, what: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(`${what} needs a name.`);
  return trimmed;
}

function component(set: AssemblySet, componentId: string): AssemblyComponent {
  const found = set.components.find((c) => c.id === componentId);
  if (!found) throw new Error(`Component ${componentId} not found.`);
  return found;
}

function joint(set: AssemblySet, jointId: string): AssemblyJoint {
  const found = set.joints.find((j) => j.id === jointId);
  if (!found) throw new Error(`Joint ${jointId} not found.`);
  return found;
}

function placement(value: AssemblyPlacement): AssemblyPlacement {
  return {
    translation: { ...value.translation },
    rotation: normalizeQuaternion(value.rotation)
  };
}

/** Writes every component's solved pose into its placement. */
function freezePlacements(document: ProjectDocument, set: AssemblySet): void {
  // A cold replay can lack a build. Use authored body membership there; an
  // installed build also knows about consumed and unavailable geometry.
  const derived = document.derived;
  const built =
    derived.featureWarnings !== undefined ||
    Object.keys(derived.bodyRepresentations).length > 0;
  const bodies = assemblyComponentBodies(
    { ...document, assembly: set },
    built ? (id) => isLiveAssemblyBody(document, id) : undefined
  );
  const solution = solveAssembly(
    set,
    undefined,
    undefined,
    staleAssemblyComponents(bodies)
  );
  for (const c of set.components) {
    const pose = solution.poses.get(c.id);
    if (pose) c.placement = transformToPlacement(pose);
  }
}

/**
 * Writes the joint values the limits and couplings allow. `written` are
 * values being written now and `drivers` the motions that lead their
 * coupled groups (else the first written member of each group does).
 */
function settleJointValues(
  set: AssemblySet,
  written: Readonly<Record<string, readonly number[]>> = {},
  drivers?: readonly AssemblyCouplingEnd[]
): void {
  const settled = coupledJointValues(
    set,
    new Map(Object.entries(written)),
    drivers
  );
  for (const j of set.joints) j.values = settled.get(j.id) ?? j.values;
}

function couplingOf(set: AssemblySet, couplingId: string): AssemblyCoupling {
  const found = set.couplings?.find((c) => c.id === couplingId);
  if (!found) throw new Error(`Coupling ${couplingId} not found.`);
  return found;
}

/** Refuses limits that leave a coupled group no position to be in. */
function assertCoupledLimits(set: AssemblySet): void {
  const conflict = couplingLimitsConflict(set);
  if (conflict === null) return;
  const name = set.couplings?.find((c) => c.id === conflict)?.name;
  throw new Error(
    `Those limits leave ${name ?? 'the coupled joints'} no position every joint can reach.`
  );
}

/**
 * Drops tracks, saved values and couplings that name joints or motions no
 * longer present, and couplings whose gear left the assembly (a gear keyed
 * to a shaft is not an end of the coupled joint, so the joint outlives it).
 */
function pruneJointReferences(set: AssemblySet): void {
  const joints = new Map(set.joints.map((j) => [j.id, j]));
  if (set.couplings) {
    const has = (end: AssemblyCouplingEnd) => {
      const j = joints.get(end.jointId);
      return !!j && end.dof < ASSEMBLY_JOINT_DOFS[j.kind].length;
    };
    const parts = new Set(set.components.map((c) => c.id));
    set.couplings = set.couplings.filter(
      (c) =>
        has(c.driver) &&
        has(c.driven) &&
        (!c.gears || (parts.has(c.gears.driver) && parts.has(c.gears.driven)))
    );
    if (set.couplings.length === 0) delete set.couplings;
  }
  for (const study of set.studies) {
    study.tracks = study.tracks.filter((track) => {
      const j = joints.get(track.jointId);
      return !!j && track.dof < ASSEMBLY_JOINT_DOFS[j.kind].length;
    });
  }
  for (const position of set.positions) {
    for (const jointId of Object.keys(position.values)) {
      const j = joints.get(jointId);
      if (
        !j ||
        position.values[jointId]?.length !== ASSEMBLY_JOINT_DOFS[j.kind].length
      )
        delete position.values[jointId];
    }
  }
}

export function addAssemblyComponents(
  document: ProjectDocument,
  input: AssemblyComponentsAddInput
): ProjectDocument {
  if (input.components.length === 0)
    throw new Error('Choose at least one body.');
  const known = new Set(document.bodyOrder);
  return withAssembly(document, (set) => {
    for (const entry of input.components) {
      if (!known.has(entry.bodyId))
        throw new Error(`Body ${entry.bodyId} is not in this project.`);
      if (set.components.some((c) => c.id === entry.componentId))
        throw new Error(`Component ${entry.componentId} already exists.`);
      if (set.components.some((c) => c.bodyId === entry.bodyId))
        assertAssemblyInstancesSchema(document.schemaVersion);
      set.components.push({
        id: entry.componentId,
        name: cleanName(entry.name, 'A component'),
        bodyId: entry.bodyId,
        grounded: entry.grounded,
        placement: placement(entry.placement ?? IDENTITY_PLACEMENT)
      });
    }
    return set;
  });
}

export function updateAssemblyComponent(
  document: ProjectDocument,
  input: AssemblyComponentUpdateInput
): ProjectDocument {
  if (input.configurationId !== undefined) {
    assertComponentConfigurationSchema(document.schemaVersion);
    if (
      input.configurationId !== null &&
      !document.configurations?.rows.some(
        (row) => row.id === input.configurationId
      )
    )
      throw new Error('That configuration is not in this document.');
  }
  return withAssembly(document, (set) => {
    if (input.grounded !== undefined) freezePlacements(document, set);
    const target = component(set, input.componentId);
    if (input.configurationId === null) delete target.configurationId;
    else if (input.configurationId !== undefined)
      target.configurationId = input.configurationId;
    if (input.name !== undefined)
      target.name = cleanName(input.name, 'A component');
    if (input.grounded !== undefined) target.grounded = input.grounded;
    if (input.placement !== undefined)
      target.placement = placement(input.placement);
    return set;
  });
}

export function deleteAssemblyComponent(
  document: ProjectDocument,
  input: AssemblyComponentDeleteInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    component(set, input.componentId);
    freezePlacements(document, set);
    set.components = set.components.filter((c) => c.id !== input.componentId);
    if (set.explode && Object.hasOwn(set.explode.offsets, input.componentId)) {
      const { [input.componentId]: _removed, ...offsets } = set.explode.offsets;
      if (Object.keys(offsets).length > 0) set.explode = { offsets };
      else delete set.explode;
    }
    set.joints = set.joints.filter(
      (j) =>
        j.parent.componentId !== input.componentId &&
        j.child.componentId !== input.componentId
    );
    pruneJointReferences(set);
    return set;
  });
}

function jointEnd(end: AssemblyJointEnd): AssemblyJointEnd {
  return deepClone(end);
}

export function addAssemblyJoint(
  document: ProjectDocument,
  input: AssemblyJointAddInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    const incoming = input.joint;
    if (set.joints.some((j) => j.id === incoming.id))
      throw new Error(`Joint ${incoming.id} already exists.`);
    const error = jointAddError(
      set,
      incoming.parent.componentId,
      incoming.child.componentId
    );
    if (error) throw new Error(error);
    freezePlacements(document, set);
    const dofs = ASSEMBLY_JOINT_DOFS[incoming.kind].length;
    const limits = Array.from(
      { length: dofs },
      (_, i) => incoming.limits[i] ?? null
    );
    set.joints.push({
      id: incoming.id,
      name: cleanName(incoming.name, 'A joint'),
      kind: incoming.kind,
      parent: jointEnd(incoming.parent),
      child: jointEnd(incoming.child),
      limits,
      values: clampJointValues({ kind: incoming.kind, limits }, incoming.values)
    });
    return set;
  });
}

export function updateAssemblyJoint(
  document: ProjectDocument,
  input: AssemblyJointUpdateInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    const structural =
      input.kind !== undefined ||
      input.parent !== undefined ||
      input.child !== undefined;
    if (structural) freezePlacements(document, set);
    const target = joint(set, input.jointId);
    if (input.name !== undefined)
      target.name = cleanName(input.name, 'A joint');
    if (input.kind !== undefined && input.kind !== target.kind) {
      target.kind = input.kind;
      target.values = ASSEMBLY_JOINT_DOFS[input.kind].map(() => 0);
      target.limits = ASSEMBLY_JOINT_DOFS[input.kind].map(() => null);
      // A ratio between a turn and a slide means nothing for the new kind.
      if (set.couplings)
        set.couplings = set.couplings.filter(
          (c) =>
            c.driver.jointId !== target.id && c.driven.jointId !== target.id
        );
    }
    if (input.parent !== undefined) target.parent = jointEnd(input.parent);
    if (input.child !== undefined) target.child = jointEnd(input.child);
    if (
      target.parent.componentId === target.child.componentId ||
      set.joints.some(
        (j) =>
          j.id !== target.id &&
          [j.parent.componentId, j.child.componentId].sort().join('|') ===
            [target.parent.componentId, target.child.componentId]
              .sort()
              .join('|')
      )
    )
      throw new Error('These components are already joined.');
    if (input.limits !== undefined) {
      const dofs = ASSEMBLY_JOINT_DOFS[target.kind].length;
      target.limits = Array.from({ length: dofs }, (_, i) => {
        const limit = input.limits?.[i] ?? null;
        if (limit && limit.min > limit.max)
          throw new Error('A limit needs its minimum at or below its maximum.');
        return limit ? { min: limit.min, max: limit.max } : null;
      });
    }
    const values = clampJointValues(target, input.values ?? target.values);
    pruneJointReferences(set);
    if (set.couplings) {
      assertCoupledLimits(set);
      settleJointValues(
        set,
        { [target.id]: values },
        values.map((_, dof) => ({ jointId: target.id, dof }))
      );
    } else target.values = values;
    return set;
  });
}

export function deleteAssemblyJoint(
  document: ProjectDocument,
  input: AssemblyJointDeleteInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    joint(set, input.jointId);
    freezePlacements(document, set);
    set.joints = set.joints.filter((j) => j.id !== input.jointId);
    pruneJointReferences(set);
    return set;
  });
}

export function setAssemblyPose(
  document: ProjectDocument,
  input: AssemblyPoseSetInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    for (const jointId of Object.keys(input.values ?? {})) joint(set, jointId);
    settleJointValues(set, input.values, input.drivers);
    for (const [componentId, value] of Object.entries(input.placements ?? {})) {
      component(set, componentId).placement = placement(value);
    }
    return set;
  });
}

export function addAssemblyCoupling(
  document: ProjectDocument,
  input: AssemblyCouplingAddInput
): ProjectDocument {
  assertAssemblyCouplingSchema(document.schemaVersion);
  return withAssembly(document, (set) => {
    const incoming = input.coupling;
    if (set.couplings?.some((c) => c.id === incoming.id))
      throw new Error(`Coupling ${incoming.id} already exists.`);
    const draft = {
      driver: { jointId: incoming.driver.jointId, dof: incoming.driver.dof },
      driven: { jointId: incoming.driven.jointId, dof: incoming.driven.dof },
      ratio: incoming.ratio,
      ...(incoming.offset === undefined ? {} : { offset: incoming.offset }),
      ...(incoming.units ? { units: incoming.units } : {})
    };
    const refusal = couplingAddError(set, draft, solveAssembly(set).unsolved);
    if (refusal) throw new Error(refusal.message);
    if (incoming.kind !== undefined) {
      assertAssemblyScrewCouplingSchema(document.schemaVersion);
      if (incoming.kind !== 'screw')
        throw new Error(`Coupling ${incoming.id} has an unknown kind.`);
      if (incoming.gears)
        throw new Error('A coupling cannot be both a screw and a gear pair.');
      // A screw turns one revolute joint and slides one slider about the
      // part they share, along the turning axis.
      const sense =
        draft.driver.dof === 0 && draft.driven.dof === 0
          ? screwSense(set, draft.driver.jointId, draft.driven.jointId)
          : {
              code: 'screw:turn',
              message: 'A screw couples a revolute joint’s turn to a slide.'
            };
      if ('code' in sense) throw new Error(sense.message);
    }
    (set.couplings ??= []).push({
      id: incoming.id,
      name: cleanName(incoming.name, 'A coupling'),
      driver: draft.driver,
      driven: draft.driven,
      ratio: draft.ratio,
      offset: draft.offset ?? couplingOffsetAtPose(set, draft),
      ...(incoming.gears
        ? {
            gears: {
              driver: incoming.gears.driver,
              driven: incoming.gears.driven
            }
          }
        : {}),
      ...(incoming.kind === undefined ? {} : { kind: incoming.kind })
    });
    settleJointValues(set);
    return set;
  });
}

export function updateAssemblyCoupling(
  document: ProjectDocument,
  input: AssemblyCouplingUpdateInput
): ProjectDocument {
  assertAssemblyCouplingSchema(document.schemaVersion);
  return withAssembly(document, (set) => {
    const target = couplingOf(set, input.couplingId);
    if (input.name !== undefined)
      target.name = cleanName(input.name, 'A coupling');
    if (input.ratio !== undefined || input.offset !== undefined) {
      const ratio = input.ratio ?? target.ratio;
      const draft = {
        driver: target.driver,
        driven: target.driven,
        ratio,
        // A new ratio alone turns about the current pose: nothing jumps.
        ...(input.offset !== undefined
          ? { offset: input.offset }
          : input.ratio !== undefined
            ? {}
            : { offset: target.offset }),
        ...(input.units ? { units: input.units } : {})
      };
      const others = {
        joints: set.joints,
        couplings: (set.couplings ?? []).filter((c) => c.id !== target.id)
      };
      const refusal = couplingAddError(others, draft);
      if (refusal) throw new Error(refusal.message);
      target.ratio = ratio;
      target.offset = draft.offset ?? couplingOffsetAtPose(set, draft);
      settleJointValues(set);
    }
    return set;
  });
}

export function deleteAssemblyCoupling(
  document: ProjectDocument,
  input: AssemblyCouplingDeleteInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    couplingOf(set, input.couplingId);
    set.couplings = (set.couplings ?? []).filter(
      (c) => c.id !== input.couplingId
    );
    if (set.couplings.length === 0) delete set.couplings;
    return set;
  });
}

export function saveAssemblyPosition(
  document: ProjectDocument,
  input: AssemblyPositionSaveInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    const entry = {
      id: input.positionId,
      name: cleanName(input.name, 'A position'),
      values: deepClone(input.values)
    };
    const index = set.positions.findIndex((p) => p.id === input.positionId);
    if (index >= 0) set.positions[index] = entry;
    else set.positions.push(entry);
    return set;
  });
}

export function deleteAssemblyPosition(
  document: ProjectDocument,
  input: AssemblyPositionDeleteInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    if (!set.positions.some((p) => p.id === input.positionId))
      throw new Error(`Position ${input.positionId} not found.`);
    set.positions = set.positions.filter((p) => p.id !== input.positionId);
    return set;
  });
}

export function setAssemblyStudy(
  document: ProjectDocument,
  input: AssemblyStudySetInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    const study = deepClone(input.study);
    study.name = cleanName(study.name, 'A motion study');
    const index = set.studies.findIndex((s) => s.id === study.id);
    if (index >= 0) set.studies[index] = study;
    else set.studies.push(study);
    return set;
  });
}

export function deleteAssemblyStudy(
  document: ProjectDocument,
  input: AssemblyStudyDeleteInput
): ProjectDocument {
  return withAssembly(document, (set) => {
    if (!set.studies.some((s) => s.id === input.studyId))
      throw new Error(`Motion study ${input.studyId} not found.`);
    set.studies = set.studies.filter((s) => s.id !== input.studyId);
    return set;
  });
}

export function setAssemblyExplode(
  document: ProjectDocument,
  input: AssemblyExplodeSetInput
): ProjectDocument {
  assertAssemblyExplodeSchema(document.schemaVersion);
  return withAssembly(document, (set) => {
    const offsets: Record<string, Vector3> = input.reset
      ? {}
      : { ...(set.explode?.offsets ?? {}) };
    for (const [componentId, offset] of Object.entries(input.offsets)) {
      component(set, componentId);
      if (
        offset === null ||
        (offset.x === 0 && offset.y === 0 && offset.z === 0)
      )
        delete offsets[componentId];
      else {
        if (![offset.x, offset.y, offset.z].every(Number.isFinite))
          throw new Error('An exploded-view offset must be a finite length.');
        offsets[componentId] = { x: offset.x, y: offset.y, z: offset.z };
      }
    }
    // Display order, so the stored record does not depend on edit order.
    const ordered: Record<string, Vector3> = {};
    for (const c of set.components)
      if (Object.hasOwn(offsets, c.id)) ordered[c.id] = offsets[c.id]!;
    if (Object.keys(ordered).length > 0) set.explode = { offsets: ordered };
    else delete set.explode;
    return set;
  });
}

/**
 * The body each component shows now. A component keeps its body while that
 * body is live; when a later feature remade or consumed it, the component
 * follows to the newest live body made from it. Null when nothing live
 * descends from it (the body was deleted). `isLive` says whether a body is
 * shown (not consumed); without it every listed body counts as live.
 */
/** The bodies made from each body (`bodySourceMap`), as parts follow them. */
function componentBodyChildren(
  document: ProjectDocument
): Map<BodyId, BodyId[]> {
  const children = new Map<BodyId, BodyId[]>();
  for (const [bodyId, source] of bodySourceMap(document)) {
    if (!source) continue;
    const list = children.get(source) ?? [];
    list.push(bodyId);
    children.set(source, list);
  }
  return children;
}

/**
 * The bodies `assemblyComponentBodies` searches for a part made from
 * `bodyId` once that body no longer stands: each body made from it in turn,
 * in the order it visits them.
 */
function componentBodySearch(
  children: ReadonlyMap<BodyId, readonly BodyId[]>,
  bodyId: BodyId
): BodyId[] {
  const out: BodyId[] = [];
  const seen = new Set<BodyId>([bodyId]);
  const queue = [...(children.get(bodyId) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift() as BodyId;
    if (seen.has(next)) continue;
    seen.add(next);
    out.push(next);
    queue.push(...(children.get(next) ?? []));
  }
  return out;
}

export function assemblyComponentBodies(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = () => true
): Map<string, BodyId | null> {
  const result = new Map<string, BodyId | null>();
  const set = document.assembly;
  if (!set) return result;
  const order = new Map(document.bodyOrder.map((id, index) => [id, index]));
  const children = componentBodyChildren(document);
  const resolve = (bodyId: BodyId): BodyId | null => {
    if (order.has(bodyId) && isLive(bodyId)) return bodyId;
    let best: BodyId | null = null;
    for (const next of componentBodySearch(children, bodyId))
      if (
        order.has(next) &&
        isLive(next) &&
        (best === null || (order.get(next) ?? -1) > (order.get(best) ?? -1))
      )
        best = next;
    return best;
  };
  const sources = new Map<BodyId, BodyId | null>();
  for (const c of set.components) {
    if (!sources.has(c.bodyId)) sources.set(c.bodyId, resolve(c.bodyId));
    result.set(c.id, sources.get(c.bodyId) ?? null);
  }
  return result;
}

/** Names of occurrences that a one-placement-per-body consumer would collapse. */
export function sharedAssemblySourceNames(
  set: AssemblySet,
  resolved: ReadonlyMap<string, BodyId | null>
): Map<BodyId, string[]> {
  const bySource = new Map<BodyId, AssemblyComponent[]>();
  for (const component of set.components) {
    const group = bySource.get(component.bodyId) ?? [];
    group.push(component);
    bySource.set(component.bodyId, group);
  }
  const repeated = new Map<BodyId, string[]>();
  for (const group of bySource.values()) {
    if (group.length < 2) continue;
    const bodyId = resolved.get(group[0]!.id);
    if (bodyId)
      repeated.set(bodyId, [
        ...(repeated.get(bodyId) ?? []),
        ...group.map((c) => c.name)
      ]);
  }
  return repeated;
}

/** Instance ids whose authored source has no live geometry in this view. */
export function staleAssemblyComponents(
  bodies: ReadonlyMap<string, BodyId | null>
): Set<string> {
  return new Set(
    [...bodies].filter(([, bodyId]) => bodyId === null).map(([id]) => id)
  );
}

/**
 * F06 (#2464): every body `assemblyComponentBodies` may resolve a part made
 * from `bodyId` to, where it is not known which bodies a build holds (a
 * configuration row that failed): the body itself while `stands` says it
 * does, and otherwise every body its search visits.
 */
export function assemblyComponentBodyCandidates(
  document: ProjectDocument,
  bodyId: BodyId,
  stands: (bodyId: BodyId) => boolean
): Set<BodyId> {
  return new Set<BodyId>(
    stands(bodyId)
      ? [bodyId]
      : [
          bodyId,
          ...componentBodySearch(componentBodyChildren(document), bodyId)
        ]
  );
}

/**
 * F06: a part whose own Configuration names a row other than the document's
 * active one, as Assemble draws it. A part naming the active row, or a row
 * no longer in the table (which Assemble draws as the active row), is not
 * one of these: it follows the model.
 */
export interface AssemblyRowDrawnPart {
  componentId: string;
  componentName: string;
  rowId: string;
  rowName: string;
  /** The body the part was made from. */
  componentBodyId: BodyId;
  /**
   * The model's live body the part stands for (`assemblyComponentBodies`),
   * which its row's body is drawn in place of; null when the active row
   * builds none.
   */
  liveBodyId: BodyId | null;
  /**
   * The body of the row's own build that Assemble draws for the part, or
   * null when that row shows none (suppressed, consumed or hidden there).
   */
  rowBodyId: BodyId | null;
  /**
   * The row is not built yet, so what it shows is unknown. Assemble draws
   * the part as the model has it until the row lands.
   */
  pending: boolean;
  /**
   * Why the built row shows no body for the part, when the reason is a
   * feature that failed to rebuild there and built nothing: the row did not
   * suppress, consume or hide the part, so an export says it is missing
   * rather than counting it as hidden. Absent when the row shows a body,
   * leaves the part out on purpose, or gave no reason.
   */
  rowFailure?: AssemblyRowFailure;
  /**
   * #2808: the other parts, by id, that stand for `liveBodyId` too but are
   * not drawn as this part is: one that follows the model, or one pinned
   * to another row or shown as another body of it (two parts whose built
   * rows both show nothing are drawn alike). The row's body cannot
   * be drawn in place of the live body without drawing it for them as
   * well, so Assemble draws it as the part's own body
   * (`AssemblyRowDraw.shared`), and an export, which writes the live body
   * once, refuses the part. Absent when no such part shares it.
   */
  sharesLiveBodyWith?: string[];
}

/** The feature whose failure in a part's own row left the part unbuilt. */
export interface AssemblyRowFailure {
  featureId: FeatureId;
  featureName: string;
}

/**
 * F06: what Assemble draws for each part that shows another configuration,
 * in display order. This is the one place that decides it: the viewport
 * draws from it, and an export takes its scope and its refusal from it
 * (`assemblyRowDraw`), so a file cannot differ from the view unsaid.
 *
 * `rowDocument` gives a named row built on its own (the document with that
 * row active and the bodies it builds), or nothing while it is not built.
 * `isLive` says whether a document's build shows a body (built and not
 * consumed); a row's own hidden bodies are read from the row. `rowFailure`
 * gives, for a built row that shows nothing for a part, the feature whose
 * failure there left the part's body unbuilt (or null): only the caller
 * holds the row build's warning record.
 */
export function assemblyRowDrawnParts(
  document: ProjectDocument,
  rowDocument: (rowId: string) => ProjectDocument | null | undefined,
  isLive: (document: ProjectDocument, bodyId: BodyId) => boolean = (
    built,
    bodyId
  ) => {
    const body = ownEntry(built.derived.bodyRepresentations, bodyId);
    return Boolean(body && !body.consumed);
  },
  rowFailure?: (
    built: ProjectDocument,
    component: AssemblyComponent
  ) => AssemblyRowFailure | null
): AssemblyRowDrawnPart[] {
  const set = document.assembly;
  const table = document.configurations;
  if (!set || !table) return [];
  const rows = new Map(table.rows.map((row) => [row.id, row]));
  const pinned = set.components.filter((c) => {
    const row = c.configurationId ? rows.get(c.configurationId) : undefined;
    return row !== undefined && row.id !== table.activeRowId;
  });
  if (pinned.length === 0) return [];
  const live = assemblyComponentBodies(document, (bodyId) =>
    isLive(document, bodyId)
  );
  const shownIn = new Map<string, Map<string, BodyId | null> | null>();
  const builtRows = new Map<string, ProjectDocument>();
  // #3196: parts a built row hides on purpose, by row: the row built their
  // body, so no failure there (of a body made from it, say) is theirs.
  const hiddenIn = new Map<string, Set<string>>();
  const shown = (rowId: string) => {
    if (!shownIn.has(rowId)) {
      const built = rowDocument(rowId);
      if (!built) shownIn.set(rowId, null);
      else {
        builtRows.set(rowId, built);
        // Membership is the current assembly's; the row lends its geometry.
        const bodies = assemblyComponentBodies(
          { ...built, assembly: set },
          (bodyId) => isLive(built, bodyId)
        );
        const hidden = getParameterHiddenBodyIds(built);
        const hiddenParts = new Set<string>();
        for (const [componentId, bodyId] of bodies)
          if (bodyId && hidden.has(bodyId)) {
            bodies.set(componentId, null);
            hiddenParts.add(componentId);
          }
        hiddenIn.set(rowId, hiddenParts);
        shownIn.set(rowId, bodies);
      }
    }
    return shownIn.get(rowId) ?? null;
  };
  const parts: AssemblyRowDrawnPart[] = pinned.map((c) => {
    const row = rows.get(c.configurationId!)!;
    const bodies = shown(row.id);
    const rowBodyId = bodies?.get(c.id) ?? null;
    const built = builtRows.get(row.id);
    const failure =
      built && rowBodyId === null && !hiddenIn.get(row.id)?.has(c.id)
        ? (rowFailure?.(built, c) ?? null)
        : null;
    return {
      componentId: c.id,
      componentName: c.name,
      rowId: row.id,
      rowName: row.name,
      componentBodyId: c.bodyId,
      liveBodyId: live.get(c.id) ?? null,
      rowBodyId,
      pending: bodies === null,
      ...(failure ? { rowFailure: failure } : {})
    };
  });
  // #2808: parts that stand for one live body (a body and its rigid copy
  // joined, say) are drawn differently once one shows another row.
  const standFor = new Map<BodyId, string[]>();
  for (const [componentId, bodyId] of live)
    if (bodyId)
      standFor.set(bodyId, [...(standFor.get(bodyId) ?? []), componentId]);
  const drawnFromRow = new Map(parts.map((part) => [part.componentId, part]));
  for (const part of parts) {
    if (part.liveBodyId === null) continue;
    const others = (standFor.get(part.liveBodyId) ?? []).filter((id) => {
      if (id === part.componentId) return false;
      const other = drawnFromRow.get(id);
      if (!other) return true;
      // Two parts whose built rows both show nothing are drawn alike.
      if (
        !part.pending &&
        !other.pending &&
        part.rowBodyId === null &&
        other.rowBodyId === null
      )
        return false;
      return other.rowId !== part.rowId || other.rowBodyId !== part.rowBodyId;
    });
    if (others.length > 0) part.sharesLiveBodyWith = others;
  }
  return parts;
}

/**
 * F06: the rows `assemblyRowDrawnParts` needs built to say what an export
 * of `bodyIds` holds: each row a part names (not the active one) while the
 * part's body, or a body made from it, is among them. Every such row
 * without `bodyIds`, as for a whole-model export.
 */
export function assemblyExportRowIds(
  document: ProjectDocument,
  bodyIds?: readonly BodyId[]
): string[] {
  const set = document.assembly;
  const table = document.configurations;
  if (!set || !table) return [];
  const scope = bodyIds ? new Set(bodyIds) : null;
  const inScope = scope
    ? assemblyComponentBodies(document, (bodyId) => scope.has(bodyId))
    : null;
  const rowIds = new Set<string>();
  for (const c of set.components) {
    const rowId = c.configurationId;
    if (
      rowId === undefined ||
      rowId === table.activeRowId ||
      !table.rows.some((row) => row.id === rowId)
    )
      continue;
    if (!inScope || inScope.get(c.id)) rowIds.add(rowId);
  }
  return [...rowIds];
}

/** F06: what the row-drawn parts make of the model's bodies (`assemblyRowDraw`). */
export interface AssemblyRowDraw {
  /**
   * The bodies Assemble draws from another row than the document's, by the
   * id it draws them under: the model's live body the part stands for, else
   * the row's own body. An export of the document cannot write these.
   */
  fromRow: Map<BodyId, AssemblyRowDrawnPart>;
  /**
   * Bodies of the model Assemble draws nothing for, because the part that
   * stands for them shows a row without them. An export leaves them out.
   */
  removed: Set<BodyId>;
  /**
   * The `removed` bodies whose part's row shows nothing because a feature
   * failed to rebuild there (`AssemblyRowDrawnPart.rowFailure`), by the
   * part. Assemble draws nothing for them either, but they are missing, not
   * hidden: an export reports each as left out by that failure.
   */
  failed: Map<BodyId, AssemblyRowDrawnPart>;
  /**
   * #2808: parts drawn from their own row whose live body other parts stand
   * for and draw otherwise (`AssemblyRowDrawnPart.sharesLiveBodyWith`), by
   * part id. They decide nothing about that body, which stays the model's
   * (or another part's): Assemble draws each as its own body, and an export,
   * which writes the live body once, refuses them.
   */
  shared: Map<string, AssemblyRowDrawnPart>;
  /**
   * AS09 (#3045): the parts that draw nothing and stand for no body the
   * model shows, by part id: their row shows no body for them, and the
   * model builds none. Assemble's solve leaves them out, as it leaves out
   * any part without a shown body, and so does an export's
   * (`exportAssemblyPlacements`). A part whose live body the model shows
   * keeps its place in Assemble's solve, its mesh only hidden, so it is not
   * here.
   */
  leftOut: Set<string>;
}

/**
 * F06: `assemblyRowDrawnParts` by body, for the viewport's hidden set and
 * an export's scope alike. Where parts stand for one model body and are
 * drawn alike, the later one decides; where they are drawn otherwise, none
 * does (`shared`). A part whose row is not built counts as drawn from it:
 * the cautious reading for an export, whose exact build of every row it
 * needs then decides. The viewport passes only the parts whose rows are
 * built.
 */
export function assemblyRowDraw(
  parts: readonly AssemblyRowDrawnPart[]
): AssemblyRowDraw {
  const fromRow = new Map<BodyId, AssemblyRowDrawnPart>();
  const removed = new Set<BodyId>();
  const failed = new Map<BodyId, AssemblyRowDrawnPart>();
  const shared = new Map<string, AssemblyRowDrawnPart>();
  const leftOut = new Set<string>();
  // Re-inserted, so the map stays in the deciding parts' display order.
  const draw = (bodyId: BodyId, part: AssemblyRowDrawnPart) => {
    fromRow.delete(bodyId);
    fromRow.set(bodyId, part);
    removed.delete(bodyId);
    failed.delete(bodyId);
  };
  // The deciding part's reason stands: a later part that leaves the body
  // out on purpose clears an earlier part's failure.
  const remove = (bodyId: BodyId, part: AssemblyRowDrawnPart) => {
    removed.add(bodyId);
    failed.delete(bodyId);
    if (part.rowFailure) failed.set(bodyId, part);
  };
  for (const part of parts) {
    if (part.sharesLiveBodyWith) shared.set(part.componentId, part);
    else if (part.pending) draw(part.liveBodyId ?? part.componentBodyId, part);
    else if (part.rowBodyId !== null)
      draw(part.liveBodyId ?? part.rowBodyId, part);
    else if (part.liveBodyId !== null) {
      fromRow.delete(part.liveBodyId);
      remove(part.liveBodyId, part);
    } else leftOut.add(part.componentId);
  }
  // A part that draws nothing at all: the body it was made from is not the
  // model's to write either, should a caller have scoped it unbuilt.
  for (const part of parts)
    if (
      !part.pending &&
      part.liveBodyId === null &&
      part.rowBodyId === null &&
      !fromRow.has(part.componentBodyId)
    )
      remove(part.componentBodyId, part);
  return { fromRow, removed, failed, shared, leftOut };
}

/**
 * F06: the parts an export of `bodyIds` would have to write from another
 * row than the document's, in display order: those `assemblyRowDraw`
 * draws from their own row under one of the written ids. A caller that
 * scoped a part before its row was built may name it by the body it was
 * made from, or the model's live one, so those count too. Every such part
 * without `bodyIds`, as for a whole-model export.
 */
export function assemblyExportRowParts(
  draw: AssemblyRowDraw,
  bodyIds?: readonly BodyId[]
): AssemblyRowDrawnPart[] {
  return assemblyExportRowEntries(draw, bodyIds).map(([, part]) => part);
}

/**
 * {@link assemblyExportRowParts}, each with the id `assemblyRowDraw` draws
 * it under, for a caller that also reads what the part's row built there.
 */
export function assemblyExportRowEntries(
  draw: AssemblyRowDraw,
  bodyIds?: readonly BodyId[]
): [BodyId, AssemblyRowDrawnPart][] {
  const scope = bodyIds ? new Set(bodyIds) : null;
  return [...draw.fromRow].filter(
    ([bodyId, part]) =>
      !scope ||
      scope.has(bodyId) ||
      scope.has(part.componentBodyId) ||
      (part.liveBodyId !== null && scope.has(part.liveBodyId))
  );
}
