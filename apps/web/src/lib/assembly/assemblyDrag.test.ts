import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  IDENTITY_PLACEMENT,
  axisAngleQuaternion,
  dragSpecFor,
  invertTransform,
  solveAssembly,
  transformPoint,
  transformToPlacement,
  type AssemblyDragSpec,
  type AssemblyPlacement,
  type AssemblySet,
  type BodyId,
  type RigidTransform,
  type Vector3
} from '@openzcad/shared';
import {
  assemblyDragReading,
  beginAssemblyDrag,
  formatAssemblyDragValue,
  readAssemblyDrag
} from './assemblyDrag';

const ORIGIN_FRAME = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

const PIVOT_FRAME = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function revolute(overrides: Partial<AssemblyDragSpec> = {}): AssemblyDragSpec {
  return {
    jointId: 'pivot',
    dof: 0,
    unit: 'deg',
    axisFrame: PIVOT_FRAME,
    axis: { x: 0, y: 0, z: 1 },
    direction: 1,
    startValue: 0,
    limit: { min: 0, max: 35 },
    ...overrides
  };
}

/** A ray straight down onto the XY plane at polar (radius, deg). */
function downAt(radius: number, deg: number, height = 50): THREE.Ray {
  const a = THREE.MathUtils.degToRad(deg);
  return new THREE.Ray(
    new THREE.Vector3(radius * Math.cos(a), radius * Math.sin(a), height),
    new THREE.Vector3(0, 0, -1)
  );
}

describe('assembly drag', () => {
  it('turns a revolute by the pointer angle about the axis', () => {
    const session = beginAssemblyDrag(
      revolute(),
      { kind: 'revolute', values: [0] },
      downAt(40, 0),
      { x: 40, y: 0, z: 2 }
    )!;
    expect(session.mode).toBe('angle');
    const reading = readAssemblyDrag(session, downAt(40, 12))!;
    expect(reading.value).toBeCloseTo(12, 9);
    expect(reading.values).toEqual([reading.value]);
    expect(reading.atLimit).toBeNull();
  });

  it('measures from where the pointer pressed, not from the grab point', () => {
    const session = beginAssemblyDrag(
      revolute(),
      { kind: 'revolute', values: [0] },
      downAt(40, 5),
      { x: 40, y: 0, z: 0 }
    )!;
    expect(readAssemblyDrag(session, downAt(40, 5))!.value).toBeCloseTo(0, 9);
    expect(readAssemblyDrag(session, downAt(40, 15))!.value).toBeCloseTo(10, 9);
  });

  it('soft-stops at the limits and comes straight back', () => {
    const session = beginAssemblyDrag(
      revolute(),
      { kind: 'revolute', values: [0] },
      downAt(40, 0),
      { x: 40, y: 0, z: 0 }
    )!;
    const past = readAssemblyDrag(session, downAt(40, 60))!;
    expect(past.value).toBe(35);
    expect(past.atLimit).toBe('max');
    const below = readAssemblyDrag(session, downAt(40, -10))!;
    expect(below.value).toBe(0);
    expect(below.atLimit).toBe('min');
    expect(readAssemblyDrag(session, downAt(40, 20))!.value).toBeCloseTo(20, 9);
  });

  it('keeps turning past half a turn without wrapping', () => {
    const session = beginAssemblyDrag(
      revolute({ limit: null }),
      { kind: 'revolute', values: [0] },
      downAt(40, 0),
      { x: 40, y: 0, z: 0 }
    )!;
    for (const deg of [60, 120, 170, 200, 260])
      readAssemblyDrag(session, downAt(40, deg));
    expect(readAssemblyDrag(session, downAt(40, 300))!.value).toBeCloseTo(
      300,
      9
    );
  });

  it('reverses for a joint reached from its child side', () => {
    const session = beginAssemblyDrag(
      revolute({ direction: -1, startValue: 20, limit: null }),
      { kind: 'revolute', values: [20] },
      downAt(40, 0),
      { x: 40, y: 0, z: 0 }
    )!;
    expect(readAssemblyDrag(session, downAt(40, 5))!.value).toBeCloseTo(15, 9);
  });

  it('keeps the joint’s other motions while one is dragged', () => {
    const session = beginAssemblyDrag(
      revolute({ limit: null }),
      { kind: 'cylindrical', values: [0, 7.5] },
      downAt(40, 0),
      { x: 40, y: 0, z: 0 }
    )!;
    expect(readAssemblyDrag(session, downAt(40, 30))!.values[1]).toBe(7.5);
  });

  it('reads nothing from a turn plane seen edge-on', () => {
    const session = beginAssemblyDrag(
      revolute(),
      { kind: 'revolute', values: [0] },
      downAt(40, 0),
      { x: 40, y: 0, z: 0 }
    )!;
    const edgeOn = new THREE.Ray(
      new THREE.Vector3(-100, 10, 0),
      new THREE.Vector3(1, 0, 0)
    );
    expect(readAssemblyDrag(session, edgeOn)).toBeNull();
  });

  it('slides along the axis where the ray passes closest', () => {
    const spec: AssemblyDragSpec = {
      ...revolute(),
      unit: 'mm',
      axis: { x: 1, y: 0, z: 0 },
      startValue: 2,
      limit: { min: -5, max: 10 }
    };
    const session = beginAssemblyDrag(
      spec,
      { kind: 'slider', values: [2] },
      new THREE.Ray(new THREE.Vector3(3, 1, 50), new THREE.Vector3(0, 0, -1)),
      { x: 3, y: 1, z: 0 }
    )!;
    expect(session.mode).toBe('linear');
    const reading = readAssemblyDrag(
      session,
      new THREE.Ray(new THREE.Vector3(7, 4, 50), new THREE.Vector3(0, 0, -1))
    )!;
    expect(reading.value).toBeCloseTo(6, 9);
    const far = readAssemblyDrag(
      session,
      new THREE.Ray(new THREE.Vector3(30, 0, 50), new THREE.Vector3(0, 0, -1))
    )!;
    expect(far.value).toBe(10);
    expect(far.atLimit).toBe('max');
  });

  it('steps before clamping, so a limit is reached exactly', () => {
    const session = { spec: revolute(), baseValues: [0] };
    expect(assemblyDragReading(session, 12.34, 1).value).toBe(12);
    expect(assemblyDragReading(session, 34.8, 1).value).toBe(35);
    expect(
      assemblyDragReading(
        { ...session, spec: revolute({ limit: null }) },
        0.3000001,
        0.1
      ).value
    ).toBe(0.3);
  });

  it('formats the chip with its unit and the limit it rests on', () => {
    expect(formatAssemblyDragValue(12, 'deg', null)).toBe('12.0°');
    expect(formatAssemblyDragValue(35, 'deg', 'max')).toBe('35.0° · max');
    expect(formatAssemblyDragValue(-0.01, 'mm', 'min')).toBe('0.0 mm · min');
  });

  // #2387: a ball joint reached from its child side. The wrist is held by a
  // grounded rigid follower and the bracket hangs from it, so Turn Z turns
  // the bracket about its own current Z, not the fixed wrist frame's Z.
  it('turns a reversed ball root about its current Turn Z axis', () => {
    const START = [70, 89.75, -55];
    // Place the wrist where the bracket's joint puts it at the start pose,
    // then hold it there: the follower is grounded, the bracket released.
    const asBuilt = reversedBallSet(START, { bracketGrounded: true });
    const wrist = transformToPlacement(
      solveAssembly(asBuilt).poses.get('wrist') as RigidTransform
    );
    const set = reversedBallSet(START, { wrist, limited: true });
    const solution = solveAssembly(set);
    expect(solution.roles.get('bracket')).toBe('driven');
    const bracketPose = solution.poses.get('bracket') as RigidTransform;
    expect(transformPoint(bracketPose, { x: 0, y: 0, z: 0 }).x).toBeCloseTo(
      20,
      9
    );
    // The grab on the bracket's front face, as in the issue.
    const grab: Vector3 = { x: 13.79, y: -15, z: 9.83 };
    const grabLocal = transformPoint(invertTransform(bracketPose), grab);
    const spec = dragSpecFor(set, solution, 'bracket')!;
    expect(spec.jointId).toBe('ball');
    expect(spec.direction).toBe(-1);

    // Orthographic Front: the camera looks along +Y.
    const front = (p: Vector3) =>
      new THREE.Ray(
        new THREE.Vector3(p.x, p.y - 200, p.z),
        new THREE.Vector3(0, 1, 0)
      );
    const session = beginAssemblyDrag(spec, set.joints[0]!, front(grab), grab)!;
    // Where the grabbed point goes at a Turn Z (Y and X held), from the
    // solver alone: a pointer over that spot must read that Turn Z.
    const at = (deg: number) =>
      transformPoint(
        solveAssembly(reversedBallSet([deg, 89.75, -55], { wrist })).poses.get(
          'bracket'
        ) as RigidTransform,
        grabLocal
      );
    expect(at(60).z).toBeLessThan(grab.z);
    expect(readAssemblyDrag(session, front(at(60)))!.value).toBeCloseTo(60, 6);
    // Further down it reaches the lower stop instead of rising.
    const past = readAssemblyDrag(session, front(at(45)))!;
    expect(past.value).toBe(53.625);
    expect(past.atLimit).toBe('min');
    expect(past.values.slice(1)).toEqual([89.75, -55]);
  });

  // #2379: a ball drags the turn chosen in its details, about that turn's
  // axis at the current pose, holding the other two: on the wrist itself,
  // on its rigid follower, and on the bracket hanging from a held wrist.
  it('drags a ball’s chosen Turn Y or Turn X and holds the other turns', () => {
    const START = [70, 89.75, -55];
    const forward = reversedBallSet(START, { bracketGrounded: true });
    const wrist = transformToPlacement(
      solveAssembly(forward).poses.get('wrist') as RigidTransform
    );
    const cases = [
      {
        dragged: 'wrist',
        build: (values: number[]) =>
          reversedBallSet(values, { bracketGrounded: true })
      },
      {
        dragged: 'follower',
        build: (values: number[]) =>
          reversedBallSet(values, { bracketGrounded: true })
      },
      {
        dragged: 'bracket',
        build: (values: number[]) => reversedBallSet(values, { wrist })
      }
    ];
    for (const { dragged, build } of cases) {
      for (const dof of [1, 2]) {
        const set = build(START);
        const solution = solveAssembly(set);
        const pose = solution.poses.get(dragged) as RigidTransform;
        const spec = dragSpecFor(
          set,
          solution,
          dragged,
          new Map([['ball', dof]])
        )!;
        expect(spec.jointId).toBe('ball');
        expect(spec.dof).toBe(dof);
        const grabLocal: Vector3 = { x: 9, y: -6, z: 4 };
        const grab = transformPoint(pose, grabLocal);
        // Look straight down the turn's axis.
        const a = spec.axis;
        const look = (p: Vector3) =>
          new THREE.Ray(
            new THREE.Vector3(
              p.x - 200 * a.x,
              p.y - 200 * a.y,
              p.z - 200 * a.z
            ),
            new THREE.Vector3(a.x, a.y, a.z).normalize()
          );
        const session = beginAssemblyDrag(
          spec,
          set.joints[0]!,
          look(grab),
          grab
        )!;
        // Where the grabbed point goes at a value of the chosen turn, the
        // others held, from the solver alone.
        const at = (deg: number) => {
          const values = [...START];
          values[dof] = deg;
          return transformPoint(
            solveAssembly(build(values)).poses.get(dragged) as RigidTransform,
            grabLocal
          );
        };
        const target = (START[dof] as number) + 25;
        const reading = readAssemblyDrag(session, look(at(target)))!;
        expect(reading.value).toBeCloseTo(target, 6);
        const held = [...START];
        held[dof] = reading.value;
        expect(reading.values).toEqual(held);
      }
    }
  });
});

/**
 * #2387's fixture: a bracket and a wrist on an oblique ball joint, with a
 * follower fixed rigidly to the wrist. Lengths mm, angles deg.
 */
function reversedBallSet(
  values: number[],
  options: {
    bracketGrounded?: boolean;
    wrist?: AssemblyPlacement;
    limited?: boolean;
  }
): AssemblySet {
  const wrist = options.wrist ?? IDENTITY_PLACEMENT;
  const part = (
    id: string,
    grounded: boolean,
    placement: AssemblyPlacement
  ) => ({
    id,
    name: id,
    bodyId: `body_${id}` as BodyId,
    grounded,
    placement
  });
  return {
    components: [
      part('bracket', options.bracketGrounded === true, {
        translation: { x: 20, y: -15, z: 7 },
        rotation: axisAngleQuaternion({ x: 0, y: 0, z: 1 }, Math.PI / 2)
      }),
      part('wrist', false, wrist),
      part('follower', options.bracketGrounded !== true, wrist)
    ],
    joints: [
      {
        id: 'ball',
        name: 'Ball',
        kind: 'ball',
        parent: {
          componentId: 'bracket',
          frame: {
            origin: { x: 28, y: 15, z: 22 },
            zAxis: { x: 0.6, y: 0, z: 0.8 },
            xAxis: { x: 0.8, y: 0, z: -0.6 }
          }
        },
        child: {
          componentId: 'wrist',
          frame: {
            origin: { x: 2.5, y: 1.25, z: 3.75 },
            zAxis: { x: 0, y: 1, z: 0 },
            xAxis: { x: 1, y: 0, z: 0 }
          }
        },
        values,
        limits: [
          options.limited ? { min: 53.625, max: 96.375 } : null,
          null,
          null
        ]
      },
      {
        id: 'mount',
        name: 'Mount',
        kind: 'rigid',
        parent: { componentId: 'wrist', frame: ORIGIN_FRAME },
        child: { componentId: 'follower', frame: ORIGIN_FRAME },
        values: [],
        limits: []
      }
    ],
    positions: [],
    studies: []
  };
}
