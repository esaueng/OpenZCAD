import { describe, expect, it } from 'vitest';
import {
  IDENTITY_PLACEMENT,
  assemblyJointForest,
  solveAssembly,
  unsolvedAssemblyJoints,
  type AssemblyCoupling,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointForest,
  type AssemblyJointKind,
  type AssemblySet,
  type AssemblyUnsolvedReason,
  type BodyId
} from '@openzcad/shared';

/**
 * AS09 slice 1: the shared spanning forest, loop closures and solve blocks
 * (docs/plans/assembly-closed-loop-solving.md, "Current contract and
 * graph"). Graph only: frames and values do not matter here, so every
 * joint uses one frame.
 */
const FRAME: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};
const DOFS: Record<AssemblyJointKind, number> = {
  rigid: 0,
  revolute: 1,
  slider: 1,
  cylindrical: 2,
  ball: 3,
  planar: 3
};

function component(id: string, grounded = false, bodyId = `body_${id}`) {
  return {
    id,
    name: id,
    bodyId: bodyId as BodyId,
    grounded,
    placement: IDENTITY_PLACEMENT
  };
}

function joint(
  id: string,
  parent: string,
  child: string,
  kind: AssemblyJointKind = 'revolute'
): AssemblyJoint {
  return {
    id,
    name: id,
    kind,
    parent: { componentId: parent, frame: FRAME },
    child: { componentId: child, frame: FRAME },
    values: Array.from({ length: DOFS[kind] }, () => 0),
    limits: Array.from({ length: DOFS[kind] }, () => null)
  };
}

function assembly(
  components: AssemblySet['components'],
  joints: AssemblyJoint[],
  couplings?: AssemblyCoupling[]
): AssemblySet {
  return {
    components,
    joints,
    positions: [],
    studies: [],
    ...(couplings ? { couplings } : {})
  };
}

function coupling(
  id: string,
  driver: string,
  driven: string
): AssemblyCoupling {
  return {
    id,
    name: id,
    driver: { jointId: driver, dof: 0 },
    driven: { jointId: driven, dof: 0 },
    ratio: 1,
    offset: 0
  };
}

/**
 * Every closure's path is a walk over tree joints from the closing joint's
 * parent end to its child end, each step in the sense it claims, with at
 * most one ground hop, and only between two grounded components.
 */
function expectWellFormed(set: AssemblySet, forest: AssemblyJointForest) {
  const joints = new Map(set.joints.map((j) => [j.id, j]));
  const tree = new Set(forest.tree);
  const grounded = new Set(
    set.components.filter((c) => c.grounded).map((c) => c.id)
  );
  expect(forest.links.size + forest.roots.size).toBe(set.components.length);
  expect(new Set(forest.order).size).toBe(set.components.length);
  const seen = new Set<string>();
  for (const id of forest.order) {
    const link = forest.links.get(id);
    if (link) expect(seen.has(link.upstreamId)).toBe(true);
    else expect(forest.roots.has(id)).toBe(true);
    seen.add(id);
  }
  for (const closure of forest.closures) {
    const closingJoint = joints.get(closure.jointId) as AssemblyJoint;
    expect(forest.unsolved.get(closure.jointId)).toBe('loop');
    let at = closingJoint.parent.componentId;
    let hops = 0;
    for (const step of closure.path) {
      expect(step.from).toBe(at);
      if (step.jointId === null) {
        hops += 1;
        expect(grounded.has(step.from) && grounded.has(step.to)).toBe(true);
        expect(step.from).not.toBe(step.to);
      } else {
        expect(tree.has(step.jointId)).toBe(true);
        const j = joints.get(step.jointId) as AssemblyJoint;
        const [from, to] = step.forward
          ? [j.parent.componentId, j.child.componentId]
          : [j.child.componentId, j.parent.componentId];
        expect([step.from, step.to]).toEqual([from, to]);
      }
      at = step.to;
    }
    expect(at).toBe(closingJoint.child.componentId);
    expect(hops).toBe(closure.kind === 'ground-induced' ? 1 : 0);
    expect(closure.anchor === null).toBe(closure.kind === 'ground-induced');
    // A simple cycle: no component twice on the path.
    const visited = [
      closingJoint.parent.componentId,
      ...closure.path.map((s) => s.to)
    ];
    expect(new Set(visited).size).toBe(visited.length);
    if (closure.anchor) expect(visited).toContain(closure.anchor);
  }
}

/** The pre-AS09 union-find, kept verbatim as the oracle for `unsolved`. */
function legacyUnsolved(
  set: Pick<AssemblySet, 'components' | 'joints'>,
  staleComponents?: ReadonlySet<string>
): Map<string, AssemblyUnsolvedReason> {
  const unsolved = new Map<string, AssemblyUnsolvedReason>();
  const GROUND = '\u0000ground';
  const grounded = new Set<string>();
  const parentOf = new Map<string, string>();
  for (const c of set.components) {
    if (c.grounded) grounded.add(c.id);
    parentOf.set(c.id, c.grounded ? GROUND : c.id);
  }
  parentOf.set(GROUND, GROUND);
  const find = (id: string): string => {
    let root = id;
    for (;;) {
      const next = parentOf.get(root);
      if (next === undefined || next === root) break;
      root = next;
    }
    parentOf.set(id, root);
    return root;
  };
  for (const joint of set.joints) {
    const a = joint.parent.componentId;
    const b = joint.child.componentId;
    if (!parentOf.has(a) || !parentOf.has(b)) continue;
    if (staleComponents?.has(a) || staleComponents?.has(b)) {
      unsolved.set(joint.id, 'stale-source');
      continue;
    }
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) {
      unsolved.set(
        joint.id,
        grounded.has(a) && grounded.has(b) ? 'grounded-both' : 'loop'
      );
      continue;
    }
    parentOf.set(ra === GROUND ? rb : ra, ra === GROUND ? ra : rb);
  }
  return unsolved;
}

/** The pre-AS09 tree-solve traversal, kept as the oracle for links/order. */
function legacyTraversal(
  set: AssemblySet,
  unsolved: Map<string, AssemblyUnsolvedReason>
) {
  const ids = new Set(set.components.map((c) => c.id));
  const adjacency = new Map<string, AssemblyJoint[]>();
  for (const j of set.joints) {
    const a = j.parent.componentId;
    const b = j.child.componentId;
    if (!ids.has(a) || !ids.has(b) || unsolved.has(j.id)) continue;
    for (const end of [a, b])
      adjacency.set(end, [...(adjacency.get(end) ?? []), j]);
  }
  const order: string[] = [];
  const links = new Map<string, { jointId: string; forward: boolean }>();
  const placed = new Set<string>();
  const used = new Set<string>();
  const visit = (start: string[]) => {
    const queue = [...start];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      for (const j of adjacency.get(id) ?? []) {
        if (used.has(j.id)) continue;
        const forward = j.parent.componentId === id;
        const other = forward ? j.child.componentId : j.parent.componentId;
        if (placed.has(other)) continue;
        used.add(j.id);
        placed.add(other);
        order.push(other);
        links.set(other, { jointId: j.id, forward });
        queue.push(other);
      }
    }
  };
  const grounded = set.components.filter((c) => c.grounded).map((c) => c.id);
  for (const id of grounded) {
    placed.add(id);
    order.push(id);
  }
  visit(grounded);
  for (const c of set.components) {
    if (placed.has(c.id)) continue;
    placed.add(c.id);
    order.push(c.id);
    visit([c.id]);
  }
  return { order, links };
}

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('assembly joint forest (AS09 slice 1)', () => {
  it('closes a grounded four-bar at its last joint, anchored at the ground link', () => {
    // ground → crank → coupler → rocker → ground, as saved.
    const set = assembly(
      [
        component('ground', true),
        component('crank'),
        component('coupler'),
        component('rocker')
      ],
      [
        joint('a', 'ground', 'crank'),
        joint('b', 'crank', 'coupler'),
        joint('c', 'coupler', 'rocker'),
        joint('d', 'rocker', 'ground')
      ]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect(forest.tree).toEqual(['a', 'b', 'c']);
    expect([...forest.unsolved]).toEqual([['d', 'loop']]);
    expect(forest.closures).toEqual([
      {
        jointId: 'd',
        kind: 'physical',
        anchor: 'ground',
        path: [
          { jointId: 'c', from: 'rocker', to: 'coupler', forward: false },
          { jointId: 'b', from: 'coupler', to: 'crank', forward: false },
          { jointId: 'a', from: 'crank', to: 'ground', forward: false }
        ]
      }
    ]);
    expect(forest.blocks).toEqual([
      {
        closures: ['d'],
        joints: ['a', 'b', 'c', 'd'],
        couplings: [],
        followers: [],
        followerMotions: [],
        groundInduced: false
      }
    ]);
  });

  it('walks reversed joints in their own sense', () => {
    // The rocker joint is saved child-first and the crank is reached from
    // its child side: the path still runs parent end → child end.
    const set = assembly(
      [
        component('ground', true),
        component('crank'),
        component('coupler'),
        component('rocker')
      ],
      [
        joint('a', 'crank', 'ground'),
        joint('b', 'crank', 'coupler'),
        joint('c', 'rocker', 'coupler'),
        joint('d', 'ground', 'rocker')
      ]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect(forest.links.get('crank')).toEqual({
      jointId: 'a',
      forward: false,
      upstreamId: 'ground'
    });
    const closure = forest.closures[0];
    expect(closure?.jointId).toBe('d');
    expect(closure?.path.map((s) => [s.jointId, s.forward])).toEqual([
      ['a', false],
      ['b', true],
      ['c', false]
    ]);
  });

  it('anchors a floating loop at its nearest component to the floating root', () => {
    // No ground: the first component in display order is the root, and the
    // loop hangs below it from `hub`.
    const set = assembly(
      [
        component('base'),
        component('hub'),
        component('left'),
        component('right')
      ],
      [
        joint('mount', 'base', 'hub', 'rigid'),
        joint('l', 'hub', 'left'),
        joint('r', 'hub', 'right'),
        joint('tie', 'left', 'right')
      ]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect([...forest.roots]).toEqual([['base', 'free']]);
    expect(forest.closures[0]?.anchor).toBe('hub');
    expect(forest.closures[0]?.kind).toBe('physical');
    // The rigid mount is not on the cycle.
    expect(forest.blocks[0]?.joints).toEqual(['l', 'r', 'tie']);
  });

  it('keeps two floating trees apart, each rooted at its first component', () => {
    const set = assembly(
      [component('p'), component('x'), component('q'), component('y')],
      [joint('qy', 'y', 'q'), joint('px', 'p', 'x')]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect([...forest.roots]).toEqual([
      ['p', 'free'],
      ['q', 'free']
    ]);
    expect(forest.order).toEqual(['p', 'x', 'q', 'y']);
    expect(forest.closures).toEqual([]);
    expect(forest.blocks).toEqual([]);
  });

  it('separates a ground-induced closure from a physical cycle', () => {
    // g1 → a → b → g2: the last joint closes only through the fixed world.
    const set = assembly(
      [
        component('g1', true),
        component('a'),
        component('b'),
        component('g2', true)
      ],
      [
        joint('g1a', 'g1', 'a'),
        joint('ab', 'a', 'b'),
        joint('bg2', 'b', 'g2'),
        joint('g1g2', 'g1', 'g2', 'rigid')
      ]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect([...forest.unsolved]).toEqual([
      ['bg2', 'loop'],
      ['g1g2', 'grounded-both']
    ]);
    // Only loop joints are closures: the direct ground pair is not.
    expect(forest.closures.map((c) => c.jointId)).toEqual(['bg2']);
    const closure = forest.closures[0];
    expect(closure?.kind).toBe('ground-induced');
    expect(closure?.anchor).toBeNull();
    expect(closure?.path).toEqual([
      { jointId: 'ab', from: 'b', to: 'a', forward: false },
      { jointId: 'g1a', from: 'a', to: 'g1', forward: false },
      { jointId: null, from: 'g1', to: 'g2', forward: false }
    ]);
    expect(forest.blocks[0]?.groundInduced).toBe(true);
  });

  it('treats a loop through one grounded component as physical', () => {
    // Two grounds, but this cycle returns to the ground it left.
    const set = assembly(
      [
        component('g1', true),
        component('g2', true),
        component('a'),
        component('b')
      ],
      [joint('g1a', 'g1', 'a'), joint('ab', 'a', 'b'), joint('bg1', 'b', 'g1')]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect(forest.closures[0]?.kind).toBe('physical');
    expect(forest.closures[0]?.anchor).toBe('g1');
  });

  it('leaves joints with missing ends out, and stale joints out of the forest', () => {
    const set = assembly(
      [component('g', true), component('a'), component('b'), component('old')],
      [
        joint('ga', 'g', 'a'),
        joint('gone', 'a', 'missing'),
        joint('ab', 'a', 'b'),
        joint('aold', 'a', 'old'),
        joint('oldb', 'old', 'b'),
        joint('bg', 'b', 'g')
      ]
    );
    const forest = assemblyJointForest(set, new Set(['old']));
    expectWellFormed(set, forest);
    expect(forest.unsolved.has('gone')).toBe(false);
    expect(forest.tree).toEqual(['ga', 'ab']);
    expect([...forest.unsolved]).toEqual([
      ['aold', 'stale-source'],
      ['oldb', 'stale-source'],
      ['bg', 'loop']
    ]);
    // The stale component floats on its own.
    expect(forest.roots.get('old')).toBe('free');
    expect(forest.closures.map((c) => c.jointId)).toEqual(['bg']);
  });

  it('follows saved joint order, not display order, to choose the closing joint', () => {
    const components = [
      component('ground', true),
      component('crank'),
      component('coupler'),
      component('rocker')
    ];
    const joints = [
      joint('a', 'ground', 'crank'),
      joint('b', 'crank', 'coupler'),
      joint('c', 'coupler', 'rocker'),
      joint('d', 'rocker', 'ground')
    ];
    const reordered = assemblyJointForest(
      assembly(components, [
        joints[3],
        joints[0],
        joints[2],
        joints[1]
      ] as AssemblyJoint[])
    );
    expect(reordered.closures.map((c) => c.jointId)).toEqual(['b']);
    const redisplayed = assemblyJointForest(
      assembly([...components].reverse(), joints)
    );
    expect(redisplayed.closures.map((c) => c.jointId)).toEqual(['d']);
  });

  it('gives repeated instances of one source their own vertices', () => {
    // Two links made from the same body close a loop between instances.
    const set = assembly(
      [
        component('ground', true),
        component('link_1', false, 'body_link'),
        component('link_2', false, 'body_link'),
        component('coupler')
      ],
      [
        joint('p1', 'ground', 'link_1'),
        joint('p2', 'ground', 'link_2'),
        joint('c1', 'link_1', 'coupler'),
        joint('c2', 'link_2', 'coupler')
      ]
    );
    const forest = assemblyJointForest(set);
    expectWellFormed(set, forest);
    expect(forest.closures).toHaveLength(1);
    expect(forest.closures[0]?.jointId).toBe('c2');
    expect(forest.closures[0]?.path.map((s) => s.to)).toEqual([
      'ground',
      'link_1',
      'coupler'
    ]);
  });

  it('groups loops that share a moving joint and splits ones that share only a rigid joint', () => {
    // Two loops hang from one rigid strut. Sharing it couples nothing.
    const rigidShared = assembly(
      [
        component('g', true),
        component('s'),
        component('a'),
        component('b'),
        component('c'),
        component('d')
      ],
      [
        joint('gs', 'g', 's', 'rigid'),
        joint('sa', 's', 'a'),
        joint('ab', 'a', 'b'),
        joint('bg', 'b', 'g'),
        joint('sc', 's', 'c'),
        joint('cd', 'c', 'd'),
        joint('dg', 'd', 'g')
      ]
    );
    const split = assemblyJointForest(rigidShared);
    expectWellFormed(rigidShared, split);
    expect(split.blocks.map((b) => b.closures)).toEqual([['bg'], ['dg']]);

    // A scissor stage: two loops share the moving centre pivot.
    const shared = assembly(
      [
        component('g', true),
        component('l1'),
        component('l2'),
        component('top'),
        component('slide')
      ],
      [
        joint('g1', 'g', 'l1'),
        joint('mid', 'l1', 'l2'),
        joint('t1', 'l1', 'top'),
        joint('t2', 'l2', 'top', 'slider'),
        joint('g2', 'l2', 'slide'),
        joint('gs', 'g', 'slide', 'slider')
      ]
    );
    const joined = assemblyJointForest(shared);
    expectWellFormed(shared, joined);
    expect(joined.closures.map((c) => c.jointId)).toEqual(['t2', 'gs']);
    expect(joined.blocks).toHaveLength(1);
    expect(joined.blocks[0]?.closures).toEqual(['t2', 'gs']);
  });

  it('groups loops linked by a coupling, also through an open-chain joint', () => {
    const loops = [
      component('g', true),
      component('a'),
      component('b'),
      component('c'),
      component('d'),
      component('e')
    ];
    const joints = [
      joint('ga', 'g', 'a'),
      joint('ab', 'a', 'b'),
      joint('bg', 'b', 'g'),
      joint('gc', 'g', 'c'),
      joint('cd', 'c', 'd'),
      joint('dg', 'd', 'g'),
      joint('ge', 'g', 'e')
    ];
    const apart = assemblyJointForest(assembly(loops, joints));
    expect(apart.blocks).toHaveLength(2);

    const direct = assemblyJointForest(
      assembly(loops, joints, [coupling('k', 'ga', 'gc')])
    );
    expect(direct.blocks).toHaveLength(1);
    expect(direct.blocks[0]?.couplings).toEqual(['k']);

    // ga ↔ ge (open chain) ↔ cd: one affine group spans both loops.
    const chained = assemblyJointForest(
      assembly(loops, joints, [
        coupling('k1', 'ga', 'ge'),
        coupling('k2', 'ge', 'cd')
      ])
    );
    expect(chained.blocks).toHaveLength(1);
    expect(chained.blocks[0]?.couplings).toEqual(['k1', 'k2']);
    expect(chained.blocks[0]?.joints).not.toContain('ge');
    // The open joint between them moves with the block (AS09 slice 4).
    expect(chained.blocks[0]?.followers).toEqual(['ge']);
    expect(chained.blocks[0]?.followerMotions).toEqual([
      { jointId: 'ge', dof: 0 }
    ]);
  });

  it('keys coupling groups by coordinate, not by joint', () => {
    // Review finding: an open cylindrical joint whose turn is coupled to
    // one loop and whose slide is coupled to another links nothing.
    const set = assembly(
      [
        component('g', true),
        component('a'),
        component('b'),
        component('c'),
        component('d'),
        component('e')
      ],
      [
        joint('ga', 'g', 'a'),
        joint('ab', 'a', 'b'),
        joint('bg', 'b', 'g'),
        joint('gc', 'g', 'c'),
        joint('cd', 'c', 'd', 'slider'),
        joint('dg', 'd', 'g'),
        joint('ge', 'g', 'e', 'cylindrical')
      ],
      [
        coupling('turn', 'ga', 'ge'),
        { ...coupling('slide', 'ge', 'cd'), driver: { jointId: 'ge', dof: 1 } }
      ]
    );
    const forest = assemblyJointForest(set);
    expect(forest.blocks.map((b) => [b.closures, b.couplings])).toEqual([
      [['bg'], ['turn']],
      [['dg'], ['slide']]
    ]);
    // The same motion of the open joint does link them.
    const linked = assemblyJointForest({
      ...set,
      couplings: [coupling('turn', 'ga', 'ge'), coupling('again', 'ge', 'cd')]
    });
    expect(linked.blocks).toHaveLength(1);
  });

  it('ignores couplings the tree solve drops for a stale joint', () => {
    const set = assembly(
      [
        component('g', true),
        component('a'),
        component('b'),
        component('c'),
        component('d'),
        component('e')
      ],
      [
        joint('ga', 'g', 'a'),
        joint('ab', 'a', 'b'),
        joint('bg', 'b', 'g'),
        joint('gc', 'g', 'c'),
        joint('cd', 'c', 'd'),
        joint('dg', 'd', 'g'),
        joint('ge', 'g', 'e')
      ],
      [coupling('k1', 'ga', 'ge'), coupling('k2', 'ge', 'cd')]
    );
    expect(assemblyJointForest(set).blocks).toHaveLength(1);
    const stale = assemblyJointForest(set, new Set(['e']));
    expect(stale.unsolved.get('ge')).toBe('stale-source');
    expect(stale.blocks.map((b) => [b.closures, b.couplings])).toEqual([
      [['bg'], []],
      [['dg'], []]
    ]);
  });

  it('never aliases a stored component id with the virtual ground', () => {
    // Review finding: ids are free text, so a floating component may carry
    // the ground node's old private key. It must stay a component.
    for (const id of ['\u0000ground', 'ground', 'c:g']) {
      const set = assembly(
        [component('g', true), component(id)],
        [joint('j', 'g', id)]
      );
      const forest = assemblyJointForest(set);
      expectWellFormed(set, forest);
      expect([...forest.unsolved]).toEqual([]);
      expect(forest.links.get(id)?.upstreamId).toBe('g');
      expect(solveAssembly(set).roles.get(id)).toBe('driven');
    }
  });

  it('matches the pre-AS09 report and tree traversal on random graphs', () => {
    const next = random(0x5eed);
    const kinds: AssemblyJointKind[] = ['rigid', 'revolute', 'slider', 'ball'];
    const seen = { physical: 0, 'ground-induced': 0 };
    for (let trial = 0; trial < 300; trial += 1) {
      const count = 1 + Math.floor(next() * 9);
      const components = Array.from({ length: count }, (_, i) =>
        component(
          `c${i}`,
          next() < 0.25,
          next() < 0.3 ? 'body_shared' : `b${i}`
        )
      );
      const ids = [...components.map((c) => c.id), 'ghost'];
      const joints: AssemblyJoint[] = [];
      const jointCount = Math.floor(next() * 14);
      for (let j = 0; j < jointCount; j += 1) {
        const a = ids[Math.floor(next() * ids.length)] as string;
        const b = ids[Math.floor(next() * ids.length)] as string;
        if (a === b) continue;
        joints.push(
          joint(`j${j}`, a, b, kinds[Math.floor(next() * kinds.length)])
        );
      }
      const stale = new Set(
        components.filter(() => next() < 0.1).map((c) => c.id)
      );
      const set = assembly(components, joints);
      const forest = assemblyJointForest(set, stale);
      expectWellFormed(set, forest);
      for (const closure of forest.closures) seen[closure.kind] += 1;
      expect([...forest.unsolved]).toEqual([...legacyUnsolved(set, stale)]);
      expect([...unsolvedAssemblyJoints(set, stale)]).toEqual([
        ...forest.unsolved
      ]);

      const legacy = legacyTraversal(set, forest.unsolved);
      expect(forest.order).toEqual(legacy.order);
      const solution = solveAssembly(set, undefined, undefined, stale);
      expect([...solution.poses.keys()]).toEqual(legacy.order);
      expect([...solution.links]).toEqual([...legacy.links]);
      for (const [id, link] of forest.links)
        expect({ jointId: link.jointId, forward: link.forward }).toEqual(
          legacy.links.get(id)
        );
      for (const c of components)
        expect(solution.roles.get(c.id)).toBe(
          forest.roots.get(c.id) ?? 'driven'
        );
    }
    // The sample really exercises both kinds of closure.
    expect(seen.physical).toBeGreaterThan(50);
    expect(seen['ground-induced']).toBeGreaterThan(10);
  });
});
