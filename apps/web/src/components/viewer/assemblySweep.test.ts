import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  axisAngleQuaternion,
  jointMotion,
  solveAssembly,
  transformToFrame,
  transformToMatrix4,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblySet
} from '@openzcad/shared';
import {
  boxCorners,
  jointLinks,
  legsBetween,
  sweptReach
} from './assemblySweep';

const PIECES = 64;
/** How the camera solves a sweep: at nine even steps. */
const STEPS = 8;

/** A frame at `origin`, turned `deg` about `axis`. */
const frame = (
  origin: readonly [number, number, number] = [0, 0, 0],
  axis: readonly [number, number, number] = [0, 0, 1],
  deg = 0
): AssemblyFrame =>
  transformToFrame({
    t: { x: origin[0], y: origin[1], z: origin[2] },
    q: axisAngleQuaternion(
      { x: axis[0], y: axis[1], z: axis[2] },
      (deg * Math.PI) / 180
    )
  });

const box = (min: [number, number, number], max: [number, number, number]) =>
  new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));

/** A bar 100 long and 10 square, lying along X from its pivot. */
const BAR = box([0, -5, 0], [100, 5, 10]);

interface Rig {
  /** Each hangs from the part before it, or from the one it names. */
  joints: readonly (Partial<AssemblyJoint> & {
    kind: AssemblyJointKind;
    on?: string;
    reached?: 'from its child';
  })[];
  couplings?: AssemblySet['couplings'];
}

/** `base` standing still, then a part to each joint: `part0`, `part1`… */
function rig({ joints, couplings }: Rig): AssemblySet {
  const placement = {
    translation: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }
  };
  const component = (id: string) => ({
    id,
    name: id,
    bodyId: `body_${id}`,
    grounded: id === 'base',
    placement
  });
  return {
    components: ['base', ...joints.map((_, i) => `part${i}`)].map(component),
    joints: joints.map(({ on, reached, kind, parent, child, ...rest }, i) => {
      const upper = {
        componentId: on ?? (i === 0 ? 'base' : `part${i - 1}`),
        frame: parent?.frame ?? frame()
      };
      const lower = {
        componentId: `part${i}`,
        frame: child?.frame ?? frame()
      };
      const count = jointLinks(kind, [], []).length;
      return {
        id: `joint${i}`,
        name: `joint${i}`,
        kind,
        parent: reached ? lower : upper,
        child: reached ? upper : lower,
        values: Array.from({ length: count }, () => 0),
        limits: Array.from({ length: count }, () => null),
        ...rest
      };
    }),
    positions: [],
    studies: [],
    ...(couplings ? { couplings } : {})
  } as unknown as AssemblySet;
}

const end = (frame: AssemblyFrame) =>
  ({ componentId: '', frame }) as AssemblyJoint['parent'];

/** The set solved with one of a joint's motions at `value`. */
const solved = (set: AssemblySet, value: number, joint = 0, dof = 0) => {
  const { id, values } = set.joints[joint]!;
  const next = [...values];
  next[dof] = value;
  return solveAssembly(set, new Map([[id, next]]), [{ jointId: id, dof }]);
};

interface Sweep {
  from: number;
  to: number;
  joint?: number;
  dof?: number;
  part?: string;
  own?: THREE.Box3;
}

/** The room `part` takes, as the camera asks for it. */
const reach = (
  set: AssemblySet,
  { from, to, joint, dof, part = 'part0', own = BAR }: Sweep
) =>
  sweptReach(
    set,
    legsBetween(
      Array.from({ length: STEPS + 1 }, (_, i) =>
        solved(set, from + ((to - from) * i) / STEPS, joint, dof)
      )
    ),
    (id) => (id === part ? own : null),
    { straight: PIECES }
  );

/** The same, looked at so often that nothing much is missed. */
function lookedAt(
  set: AssemblySet,
  { from, to, joint, dof, part = 'part0', own = BAR }: Sweep,
  looks = 2_000
) {
  const seen = new THREE.Box3();
  for (let i = 0; i <= looks; i += 1) {
    const pose = solved(set, from + ((to - from) * i) / looks, joint, dof);
    seen.union(
      own
        .clone()
        .applyMatrix4(
          new THREE.Matrix4().fromArray(
            transformToMatrix4(pose.poses.get(part)!)
          )
        )
    );
  }
  return seen;
}

const sides = ({ min, max }: THREE.Box3) => [
  ...min.toArray().map((value) => -value),
  ...max.toArray()
];

/** `box` holds all of `seen`, and stands at most `slack` out from it. */
function expectAround(box: THREE.Box3, seen: THREE.Box3, slack: number) {
  const seenSides = sides(seen);
  sides(box).forEach((side, i) => {
    expect(side).toBeGreaterThanOrEqual(seenSides[i]! - 1e-6);
    expect(side).toBeLessThanOrEqual(seenSides[i]! + slack);
  });
}

/** As far as a corner of the bar gets from its pivot. */
const RADIUS = Math.hypot(100, 5);

describe('the room a turning part takes', () => {
  const hinge = rig({ joints: [{ kind: 'revolute' }] });

  it('is the whole circle, however many turns and steps meet', () => {
    for (const [from, to] of [
      [0, 360],
      [-180, 180],
      [0, 720],
      // Eight steps of a whole turn each: the same pose at every one.
      [0, 2880],
      // And of a half: only the two ends of a line through the pivot.
      [0, 1440],
      [-2880, 0],
      [-1000, 3000],
      [90, -2790],
      [0, 360e6]
    ] as const) {
      const room = reach(hinge, { from, to });
      expectAround(
        room,
        box([-RADIUS, -RADIUS, 0], [RADIUS, RADIUS, 10]),
        1e-6
      );
    }
  });

  it('is the arc of a part of a turn, and its furthest point between steps', () => {
    for (const [from, to] of [
      [0, 90],
      [0, 47],
      [-30, 200],
      [-350, -10],
      [130, 170],
      [350, 372]
    ] as const) {
      const sweep = { from, to };
      expectAround(reach(hinge, sweep), lookedAt(hinge, sweep), 0.05);
    }
    // 0 to 100° passes straight up at 90°, between two steps.
    expect(reach(hinge, { from: 0, to: 100 }).max.y).toBeCloseTo(RADIUS, 9);
  });

  it('is nothing where nothing moves', () => {
    expect(reach(hinge, { from: 30, to: 30 }).isEmpty()).toBe(true);
    const pair = rig({ joints: [{ kind: 'revolute' }, { kind: 'rigid' }] });
    // Neither what stands still nor what is not drawn.
    const still = sweptReach(
      pair,
      legsBetween([solved(pair, 0), solved(pair, 90)]),
      (id) => (id === 'base' ? BAR : null)
    );
    expect(still.isEmpty()).toBe(true);
    // What hangs from the moving part goes with it.
    const carried = { from: 0, to: 2880, part: 'part1' };
    expect(reach(pair, carried).min.x).toBeCloseTo(-RADIUS, 9);
    expect(sweptReach(pair, [], () => BAR).isEmpty()).toBe(true);
  });

  it('is about a leaning axis, off the part, from either end of the joint', () => {
    for (const reached of [undefined, 'from its child'] as const) {
      const leaning = rig({
        joints: [
          {
            kind: 'revolute',
            reached,
            parent: end(frame([30, -20, 5], [1, 2, 0.5], 70)),
            child: end(frame([10, 40, -15], [0, 1, 3], 25))
          },
          // Bolted on at an angle, and still one motion: still exact.
          { kind: 'rigid', parent: end(frame([5, 5, 5], [1, 1, 0], 40)) }
        ]
      });
      for (const part of ['part0', 'part1'])
        for (const [from, to] of [
          [-40, 75],
          [0, 2880],
          [200, -560]
        ] as const) {
          const sweep = { from, to, part };
          expectAround(reach(leaning, sweep), lookedAt(leaning, sweep), 0.05);
        }
    }
  });
});

describe('the room of a joint with other motions', () => {
  it('follows every kind of joint as the solve moves it', () => {
    const values = {
      rigid: [],
      revolute: [35],
      slider: [12],
      cylindrical: [50, -8],
      ball: [20, -35, 70],
      planar: [15, -6, 110]
    } as const;
    for (const [kind, at] of Object.entries(values) as [
      AssemblyJointKind,
      readonly number[]
    ][]) {
      const product = jointLinks(kind, at, at).reduce<THREE.Matrix4>(
        (all, link) => all.premultiply(link as THREE.Matrix4),
        new THREE.Matrix4()
      );
      transformToMatrix4(jointMotion(kind, at)).forEach((value, i) =>
        expect(product.elements[i]).toBeCloseTo(value, 12)
      );
    }
  });

  it('is exact where one of them is swept and the others are held', () => {
    for (const [kind, values, dofs] of [
      ['slider', [0], [0]],
      ['cylindrical', [40, 25], [0, 1]],
      ['ball', [20, 50, -30], [0, 1, 2]],
      ['planar', [15, -10, 65], [0, 1, 2]]
    ] as const)
      for (const dof of dofs) {
        const set = rig({
          joints: [
            {
              kind,
              values: [...values],
              parent: end(frame([10, 0, 5], [1, 1, 1], 30)),
              child: end(frame([20, 5, 0]))
            }
          ]
        });
        const sweep = { from: -200, to: 1240, dof };
        expectAround(reach(set, sweep), lookedAt(set, sweep), 0.05);
      }
  });

  it('holds a screw: a turn and a slide, both coupled to a knob', () => {
    const screw = rig({
      joints: [
        { kind: 'revolute' },
        { kind: 'cylindrical', on: 'base', child: end(frame([-20, 0, 0])) }
      ],
      couplings: [
        {
          id: 'turns',
          name: 'turns',
          driver: { jointId: 'joint0', dof: 0 },
          driven: { jointId: 'joint1', dof: 0 },
          ratio: 2,
          offset: 0
        },
        {
          id: 'slides',
          name: 'slides',
          driver: { jointId: 'joint0', dof: 0 },
          driven: { jointId: 'joint1', dof: 1 },
          ratio: 0.05,
          offset: 0
        }
      ]
    });
    for (const [from, to] of [
      [0, 1440],
      [0, 180],
      [20, 65]
    ] as const) {
      const sweep = { from, to, part: 'part1' };
      expectAround(reach(screw, sweep), lookedAt(screw, sweep), 1);
    }
  });
});

describe('the room of what is coupled to the joint', () => {
  const geared = (
    ratio: number,
    on: 'base' | 'part0',
    parent = end(frame([150, 0, 0])),
    kind: AssemblyJointKind = 'revolute'
  ) =>
    rig({
      joints: [{ kind }, { kind, on, parent }],
      couplings: [
        {
          id: 'gear',
          name: 'gear',
          driver: { jointId: 'joint0', dof: 0 },
          driven: { jointId: 'joint1', dof: 0 },
          ratio,
          offset: 0
        }
      ]
    });

  it('is a gear’s own circle, turned faster than the one that drives it', () => {
    // Four turns of its own to each step.
    const room = reach(geared(-32, 'base'), {
      from: 0,
      to: 360,
      part: 'part1'
    });
    expectAround(
      room,
      box([150 - RADIUS, -RADIUS, 0], [150 + RADIUS, RADIUS, 10]),
      1e-6
    );
  });

  it('holds a planet on its carrier, and little more', () => {
    for (const [ratio, from, to, slack] of [
      [-1, 0, 90, 3],
      [-1, 0, 360, 10],
      [2, -45, 200, 10],
      // Many turns, and it is both circles, whole.
      [-7.3, 1000, -2600, 0.5],
      [-32, 0, 3600, 0.5]
    ] as const) {
      const set = geared(ratio, 'part0');
      const sweep = { from, to, part: 'part1' };
      expectAround(reach(set, sweep), lookedAt(set, sweep), slack);
    }
  });

  it('stands still where a turn undoes the one that carries it', () => {
    // About one line, either way up, and 32 turns of it.
    for (const [ratio, parent] of [
      [-1, end(frame([0, 0, 25], [0, 0, 1], 30))],
      [1, end(frame([0, 0, 25], [1, 0, 0], 180))]
    ] as const) {
      const set = geared(ratio, 'part0', parent);
      const sweep = { from: 0, to: 11_520, part: 'part1' };
      expectAround(reach(set, sweep), lookedAt(set, sweep, 200), 1e-6);
    }
    // A slide back along another.
    const slides = geared(-1, 'part0', end(frame([30, 0, 0])), 'slider');
    const sweep = { from: 0, to: 900, part: 'part1' };
    expectAround(reach(slides, sweep), lookedAt(slides, sweep, 200), 1e-6);
  });

  it('carries a part it keeps level round, and does not turn it', () => {
    const level = geared(-1, 'part0');
    const some = { from: 0, to: 70, part: 'part1' };
    expectAround(reach(level, some), lookedAt(level, some), 0.05);
    for (const to of [360, 11_520])
      expectAround(
        reach(level, { from: 0, to, part: 'part1' }),
        box([-150, -155, 0], [250, 155, 10]),
        1e-6
      );
  });

  it('takes turns for one only where the solve holds them together', () => {
    const pair = geared(-1, 'part0', end(frame()));
    const apart = {
      ...pair,
      couplings: [
        { ...pair.couplings![0]!, gears: { driver: 'wheel', driven: 'pinion' } }
      ]
    } as AssemblySet;
    // One gear's source is gone: each turns by its own track, to its limit.
    const stale = new Set(['wheel']);
    const at = (first: number, second: number) =>
      solveAssembly(
        apart,
        new Map([
          ['joint0', [first]],
          ['joint1', [second]]
        ]),
        [
          { jointId: 'joint0', dof: 0 },
          { jointId: 'joint1', dof: 0 }
        ],
        stale
      );
    const room = sweptReach(
      apart,
      legsBetween([at(0, 0), at(180, -180)]),
      (id) => (id === 'part1' ? BAR : null),
      { stale }
    );
    // 180° of one before any of the other is among what they may do.
    expect(room.min.x).toBeLessThanOrEqual(-RADIUS);
  });

  it('holds what turns about other axes as well', () => {
    const wrist = rig({
      joints: [
        { kind: 'revolute', parent: end(frame([0, 0, 40], [1, 0, 0], 90)) },
        { kind: 'revolute', parent: end(frame([80, 0, 0], [0, 1, 0], 70)) },
        {
          kind: 'cylindrical',
          parent: end(frame([60, 10, 0], [1, 1, 0], 50)),
          child: end(frame([-10, 0, 0], [0, 1, 0], 90))
        }
      ],
      couplings: [
        ['a', 'joint1', 0, -1.5],
        ['b', 'joint2', 0, 4],
        ['c', 'joint2', 1, 0.2]
      ].map(([id, jointId, dof, ratio]) => ({
        id,
        name: id,
        driver: { jointId: 'joint0', dof: 0 },
        driven: { jointId, dof },
        ratio,
        offset: 10
      })) as never
    });
    for (const [from, to, slack] of [
      [0, 60, 5],
      [-120, 240, 25],
      // Loose by now, and still around all of it.
      [0, 2880, 350]
    ] as const) {
      const sweep = { from, to, part: 'part2' };
      expectAround(reach(wrist, sweep), lookedAt(wrist, sweep), slack);
    }
  });
});

describe('the room of motions that do not go in step', () => {
  const both = { jointId: 'joint0', dof: 0 };
  const chain = (limit: number) =>
    rig({
      joints: [
        { kind: 'revolute', limits: [{ min: -limit, max: limit }] },
        {
          kind: 'revolute',
          limits: [{ min: -limit, max: limit }],
          parent: end(frame([100, 0, 0]))
        }
      ]
    });
  const at = (set: AssemblySet, share: number) =>
    solveAssembly(
      set,
      new Map([
        ['joint0', [1440 * share]],
        ['joint1', [-720 * share]]
      ]),
      [both, { jointId: 'joint1', dof: 0 }]
    );

  it('holds two hinges, one at its limit before the other', () => {
    const set = chain(90);
    const poses = (count: number) =>
      Array.from({ length: count + 1 }, (_, i) => at(set, i / count));
    const seen = new THREE.Box3();
    for (const { poses: placed } of poses(4_000))
      seen.union(
        BAR.clone().applyMatrix4(
          new THREE.Matrix4().fromArray(
            transformToMatrix4(placed.get('part1')!)
          )
        )
      );
    // Eight poses: both are at their limits by the second. Then 63.
    for (const [count, slack] of [
      [8, 110],
      [63, 25]
    ] as const) {
      const room = sweptReach(set, legsBetween(poses(count)), (id) =>
        id === 'part1' ? BAR : null
      );
      expectAround(room, seen, slack);
    }
  });
});

describe('what a look costs', () => {
  it('is no more for a million turns than for one', () => {
    const chain = rig({
      joints: [{ kind: 'revolute' }, { kind: 'revolute' }],
      couplings: [
        {
          id: 'gear',
          name: 'gear',
          driver: { jointId: 'joint0', dof: 0 },
          driven: { jointId: 'joint1', dof: 0 },
          ratio: 1,
          offset: 0
        }
      ]
    });
    const pieces = (to: number) => {
      const own = BAR.clone();
      let corners = 0;
      Object.defineProperty(own, 'min', {
        get: () => {
          corners += 1;
          return BAR.min;
        }
      });
      reach(chain, { from: 0, to, part: 'part1', own });
      return corners;
    };
    expect(pieces(360e6)).toBe(pieces(360));
    // Each piece as an arc and as a whole circle.
    expect(pieces(360)).toBeLessThanOrEqual(2 * PIECES);
  });
});

it('a box has eight corners', () => {
  expect(
    new Set(boxCorners(BAR).map((corner) => corner.toArray().join())).size
  ).toBe(8);
});
