import type {
  AssemblyComponent,
  AssemblyCoupling,
  AssemblyCouplingEnd,
  AssemblyJoint,
  AssemblyUnsolvedReason
} from './assembly';

/**
 * AS09 slice 1: the joint graph's spanning forest and its closures, shared
 * by the tree solve, the unsolved-joint report and (later) the closed-loop
 * solve. See docs/plans/assembly-closed-loop-solving.md, "Current contract
 * and graph".
 *
 * The forest is chosen in saved joint order (Kruskal with union-find), with
 * every grounded component counting as one fixed node, so the joint that
 * closes a loop is the one added last, whatever the traversal order. It is
 * then rooted as the tree solve places it: grounded components first, in
 * display order, each a root under a virtual ground; then every floating
 * tree from its first component in display order. Breadth-first from the
 * roots with each component's joints in saved order, so a component's link
 * names the same joint and sense the tree solve has always used.
 *
 * Vertices are component (instance) ids, so two instances of one source
 * body are two vertices. Graph only: no frames, no values, no units.
 */

/** How the forest reaches a non-root component. */
export interface AssemblyForestLink {
  jointId: string;
  /** True when the traversal went parent → child (the joint's own sense). */
  forward: boolean;
  /** The component the link hangs from: one step nearer its root. */
  upstreamId: string;
}

/** One step along a cycle's forest path. */
export interface AssemblyCycleStep {
  /**
   * The tree joint crossed, or null for the hop between two grounded
   * components: two fixed world placements with no motion between them.
   */
  jointId: string | null;
  from: string;
  to: string;
  /** True when the step runs the joint's parent → child; false for a ground hop. */
  forward: boolean;
}

export type AssemblyClosureKind =
  /** The cycle is closed by bodies and joints alone. */
  | 'physical'
  /**
   * The forest path passes between two different grounded components, so
   * the cycle closes through the fixed world. Refused for nonlinear solving
   * until both root poses can be held fixed in the same residual.
   */
  | 'ground-induced';

/**
 * A joint reported `loop`: the edge and the unique forest path between its
 * ends (its fundamental cycle).
 */
export interface AssemblyLoopClosure {
  jointId: string;
  kind: AssemblyClosureKind;
  /** From the closing joint's parent component to its child component. */
  path: AssemblyCycleStep[];
  /**
   * The cycle's component nearest its root, whose pose the rest of the
   * forest fixes. Null for a ground-induced closure (the fixed world).
   */
  anchor: string | null;
}

/**
 * Closures that must be solved together: their cycles share a joint with
 * free motion, or a coupling links motions in them.
 */
export interface AssemblyLoopBlock {
  /** Closing joints, in saved joint order. */
  closures: string[];
  /** Every joint on the block's cycles (closing ones included), in saved order. */
  joints: string[];
  /** Couplings whose group reaches a joint of the block, in saved order. */
  couplings: string[];
  /**
   * Joints off the block's cycles that those couplings move with it (an
   * open-chain joint geared to a loop's crank), in saved order (AS09).
   */
  followers: string[];
  /**
   * The followers' motions the couplings tie to the block, in saved joint
   * order: a follower's other motions are not the block's.
   */
  followerMotions: AssemblyCouplingEnd[];
  /** True when any closure in the block is ground-induced. */
  groundInduced: boolean;
}

export interface AssemblyJointForest {
  /** Joints the tree solve cannot move, in saved joint order. */
  unsolved: Map<string, AssemblyUnsolvedReason>;
  /** Forest joints, in saved joint order. */
  tree: string[];
  /** How each non-root component is reached. */
  links: Map<string, AssemblyForestLink>;
  /**
   * Roots: grounded components (each under the virtual ground) and the
   * first component of every floating tree.
   */
  roots: Map<string, 'grounded' | 'free'>;
  /**
   * Placement order: every component after the one it hangs from. Grounded
   * components in display order, then what they reach breadth-first, then
   * each floating root followed by its tree.
   */
  order: string[];
  /** One per `loop` joint, in saved joint order. */
  closures: AssemblyLoopClosure[];
  /** Closures grouped for solving, ordered by their first closing joint. */
  blocks: AssemblyLoopBlock[];
}

/**
 * Union-find keys: components are prefixed so no stored id can alias the
 * virtual ground node.
 */
const GROUND = 'ground';
const componentKey = (id: string) => `c:${id}`;
/** A coupled motion's key: one coordinate, not the whole joint. */
const motionKey = (jointId: string, dof: number) => `${jointId}/${dof}`;

type ForestCoupling = Pick<
  AssemblyCoupling,
  'id' | 'driver' | 'driven' | 'gears'
>;

/**
 * The couplings that still transmit motion: none touching a stale joint or
 * a stale gear. The tree solve settles values through exactly these.
 */
export function liveAssemblyCouplings<C extends ForestCoupling>(
  couplings: readonly C[],
  unsolved: ReadonlyMap<string, AssemblyUnsolvedReason>,
  staleComponents?: ReadonlySet<string>
): C[] {
  return couplings.filter(
    (coupling) =>
      unsolved.get(coupling.driver.jointId) !== 'stale-source' &&
      unsolved.get(coupling.driven.jointId) !== 'stale-source' &&
      (!coupling.gears ||
        (!staleComponents?.has(coupling.gears.driver) &&
          !staleComponents?.has(coupling.gears.driven)))
  );
}

/** Union-find over string keys, path-compressed, deterministic. */
function unionFind() {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    for (;;) {
      const next = parent.get(root);
      if (next === undefined || next === root) break;
      root = next;
    }
    // Compress the whole walked path.
    for (let at = key; at !== root;) {
      const next = parent.get(at) as string;
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  return { parent, find };
}

/**
 * The spanning forest, closures and solve blocks of an assembly's joints.
 * A joint naming a missing component is left out entirely. A joint touching
 * a stale component is reported `stale-source` and takes no part in the
 * forest. `couplings` only group blocks; they never change the forest.
 */
export function assemblyJointForest(
  set: {
    components: readonly Pick<AssemblyComponent, 'id' | 'grounded'>[];
    joints: readonly Pick<
      AssemblyJoint,
      'id' | 'parent' | 'child' | 'values'
    >[];
    couplings?: readonly ForestCoupling[];
  },
  staleComponents?: ReadonlySet<string>
): AssemblyJointForest {
  const unsolved = new Map<string, AssemblyUnsolvedReason>();
  const grounded = new Set<string>();
  const components = new Set<string>();
  const { parent: groupOf, find } = unionFind();
  for (const c of set.components) {
    components.add(c.id);
    if (c.grounded) grounded.add(c.id);
    groupOf.set(componentKey(c.id), c.grounded ? GROUND : componentKey(c.id));
  }
  groupOf.set(GROUND, GROUND);

  // Kruskal in saved joint order.
  const tree: string[] = [];
  const treeJoints: Pick<AssemblyJoint, 'id' | 'parent' | 'child'>[] = [];
  const closing: Pick<AssemblyJoint, 'id' | 'parent' | 'child'>[] = [];
  for (const joint of set.joints) {
    const a = joint.parent.componentId;
    const b = joint.child.componentId;
    if (!components.has(a) || !components.has(b)) continue;
    if (staleComponents?.has(a) || staleComponents?.has(b)) {
      unsolved.set(joint.id, 'stale-source');
      continue;
    }
    const ra = find(componentKey(a));
    const rb = find(componentKey(b));
    if (ra === rb) {
      if (grounded.has(a) && grounded.has(b))
        unsolved.set(joint.id, 'grounded-both');
      else {
        unsolved.set(joint.id, 'loop');
        closing.push(joint);
      }
      continue;
    }
    // Keep the ground node as the representative of its group.
    if (ra === GROUND) groupOf.set(rb, ra);
    else groupOf.set(ra, rb);
    tree.push(joint.id);
    treeJoints.push(joint);
  }

  // Root the forest as the tree solve places it.
  const adjacency = new Map<
    string,
    Pick<AssemblyJoint, 'id' | 'parent' | 'child'>[]
  >();
  for (const joint of treeJoints) {
    for (const end of [joint.parent.componentId, joint.child.componentId]) {
      const list = adjacency.get(end) ?? [];
      list.push(joint);
      adjacency.set(end, list);
    }
  }
  const links = new Map<string, AssemblyForestLink>();
  const roots = new Map<string, 'grounded' | 'free'>();
  const order: string[] = [];
  const placed = new Set<string>();
  const depth = new Map<string, number>();
  const visit = (start: string[]) => {
    const queue = [...start];
    for (let head = 0; head < queue.length; head += 1) {
      const id = queue[head] as string;
      for (const joint of adjacency.get(id) ?? []) {
        const forward = joint.parent.componentId === id;
        const otherId = forward
          ? joint.child.componentId
          : joint.parent.componentId;
        // The forest has no cycles: the only placed neighbour is upstream.
        if (placed.has(otherId)) continue;
        placed.add(otherId);
        order.push(otherId);
        depth.set(otherId, (depth.get(id) as number) + 1);
        links.set(otherId, { jointId: joint.id, forward, upstreamId: id });
        queue.push(otherId);
      }
    }
  };
  const groundRoots: string[] = [];
  for (const c of set.components) {
    if (!c.grounded) continue;
    placed.add(c.id);
    order.push(c.id);
    roots.set(c.id, 'grounded');
    // Depth 1: the virtual ground sits above every grounded component.
    depth.set(c.id, 1);
    groundRoots.push(c.id);
  }
  visit(groundRoots);
  for (const c of set.components) {
    if (placed.has(c.id)) continue;
    placed.add(c.id);
    order.push(c.id);
    roots.set(c.id, 'free');
    depth.set(c.id, 0);
    visit([c.id]);
  }

  // Fundamental cycles: climb both ends to their lowest common ancestor.
  const climb = (id: string) => links.get(id) as AssemblyForestLink;
  const closures: AssemblyLoopClosure[] = [];
  for (const joint of closing) {
    let a = joint.parent.componentId;
    let b = joint.child.componentId;
    const up: AssemblyCycleStep[] = [];
    const down: AssemblyCycleStep[] = [];
    let da = depth.get(a) as number;
    let db = depth.get(b) as number;
    const stepUp = (from: string): string => {
      const link = climb(from);
      up.push({
        jointId: link.jointId,
        from,
        to: link.upstreamId,
        forward: !link.forward
      });
      return link.upstreamId;
    };
    const stepDown = (to: string): string => {
      const link = climb(to);
      down.push({
        jointId: link.jointId,
        from: link.upstreamId,
        to,
        forward: link.forward
      });
      return link.upstreamId;
    };
    while (da > db) {
      a = stepUp(a);
      da -= 1;
    }
    while (db > da) {
      b = stepDown(b);
      db -= 1;
    }
    let kind: AssemblyClosureKind = 'physical';
    let anchor: string | null = a;
    while (a !== b) {
      // Two different grounded components: the path crosses the world.
      if (roots.get(a) === 'grounded' && roots.get(b) === 'grounded') {
        up.push({ jointId: null, from: a, to: b, forward: false });
        kind = 'ground-induced';
        anchor = null;
        break;
      }
      a = stepUp(a);
      b = stepDown(b);
      anchor = a;
    }
    closures.push({
      jointId: joint.id,
      kind,
      path: [...up, ...down.reverse()],
      anchor
    });
  }

  return {
    unsolved,
    tree,
    links,
    roots,
    order,
    closures,
    blocks: loopBlocks(
      set.joints,
      liveAssemblyCouplings(set.couplings ?? [], unsolved, staleComponents),
      closures
    )
  };
}

/**
 * Groups closures whose cycles share a joint with free motion, or whose
 * motions a coupling chain links (through joints outside any cycle too).
 */
function loopBlocks(
  joints: readonly Pick<AssemblyJoint, 'id' | 'values'>[],
  couplings: readonly ForestCoupling[],
  closures: readonly AssemblyLoopClosure[]
): AssemblyLoopBlock[] {
  if (closures.length === 0) return [];
  const jointIndex = new Map(joints.map((j, index) => [j.id, index]));
  const dofCount = new Map(joints.map((j) => [j.id, j.values.length]));
  // Coupled motions: one affine group per coupling component, keyed by
  // coordinate, so two couplings on different motions of one joint stay
  // apart.
  const coupled = unionFind();
  for (const coupling of couplings) {
    const a = coupled.find(
      motionKey(coupling.driver.jointId, coupling.driver.dof)
    );
    const b = coupled.find(
      motionKey(coupling.driven.jointId, coupling.driven.dof)
    );
    if (a !== b) coupled.parent.set(a, b);
  }
  const coupledMotions = new Set(
    couplings.flatMap((c) => [
      motionKey(c.driver.jointId, c.driver.dof),
      motionKey(c.driven.jointId, c.driven.dof)
    ])
  );
  /** The coupling groups a joint's coordinates belong to. */
  const groupsOf = (jointId: string): string[] => {
    const groups: string[] = [];
    for (let dof = 0; dof < (dofCount.get(jointId) ?? 0); dof += 1) {
      const key = motionKey(jointId, dof);
      if (coupledMotions.has(key)) groups.push(coupled.find(key));
    }
    return groups;
  };

  const blocks = unionFind();
  const closureKey = (index: number) => `c:${index}`;
  const cycleJoints = closures.map((closure) => {
    const ids = new Set<string>([closure.jointId]);
    for (const step of closure.path) if (step.jointId) ids.add(step.jointId);
    return ids;
  });
  const owner = new Map<string, string>();
  const join = (key: string, index: number) => {
    const other = owner.get(key);
    const mine = blocks.find(closureKey(index));
    if (other === undefined) {
      owner.set(key, mine);
      return;
    }
    const theirs = blocks.find(other);
    if (theirs !== mine) blocks.parent.set(theirs, mine);
  };
  cycleJoints.forEach((ids, index) => {
    blocks.find(closureKey(index));
    for (const id of ids) {
      if ((dofCount.get(id) ?? 0) > 0) join(`j:${id}`, index);
      for (const group of groupsOf(id)) join(`g:${group}`, index);
    }
  });

  const grouped = new Map<string, number[]>();
  closures.forEach((_, index) => {
    const root = blocks.find(closureKey(index));
    const list = grouped.get(root) ?? [];
    list.push(index);
    grouped.set(root, list);
  });
  const byJointOrder = (a: string, b: string) =>
    (jointIndex.get(a) ?? 0) - (jointIndex.get(b) ?? 0);
  const result: AssemblyLoopBlock[] = [];
  for (const members of grouped.values()) {
    const blockJoints = new Set<string>();
    for (const index of members)
      for (const id of cycleJoints[index] as Set<string>) blockJoints.add(id);
    const groups = new Set([...blockJoints].flatMap(groupsOf));
    const blockCouplings = couplings.filter((c) =>
      groups.has(coupled.find(motionKey(c.driver.jointId, c.driver.dof)))
    );
    const followerMotions = new Map<string, AssemblyCouplingEnd>();
    for (const end of blockCouplings.flatMap((c) => [c.driver, c.driven]))
      if (!blockJoints.has(end.jointId) && jointIndex.has(end.jointId))
        followerMotions.set(motionKey(end.jointId, end.dof), {
          jointId: end.jointId,
          dof: end.dof
        });
    const followers = new Set(
      [...followerMotions.values()].map((end) => end.jointId)
    );
    result.push({
      closures: members
        .map((index) => (closures[index] as AssemblyLoopClosure).jointId)
        .sort(byJointOrder),
      joints: [...blockJoints].sort(byJointOrder),
      couplings: blockCouplings.map((c) => c.id),
      followers: [...followers].sort(byJointOrder),
      followerMotions: [...followerMotions.values()].sort(
        (a, b) => byJointOrder(a.jointId, b.jointId) || a.dof - b.dof
      ),
      groundInduced: members.some(
        (index) =>
          (closures[index] as AssemblyLoopClosure).kind === 'ground-induced'
      )
    });
  }
  // Closures are already in joint order, so the first member orders blocks.
  return result.sort((a, b) =>
    byJointOrder(a.closures[0] as string, b.closures[0] as string)
  );
}
