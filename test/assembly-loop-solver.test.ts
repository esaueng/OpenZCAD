import { describe, expect, it } from 'vitest';
import {
  IDENTITY_PLACEMENT,
  LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD,
  LOOP_CLOSURE_LINEAR_TOLERANCE_MM,
  UNIT_TO_MM,
  MAX_ASSEMBLY_MAGNITUDE,
  assemblyLoopClosureGaps,
  assemblyLoopStudyFrame,
  coupledJointValues,
  couplingLimitsConflict,
  motionStudyValues,
  solveAssembly,
  solveAssemblyLoops,
  transformPoint,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblyLoopSolveRequest,
  type AssemblyMotionStudy,
  type AssemblySet,
  type BodyId,
  type Vector3
} from '@openzcad/shared';

/**
 * AS09 slice 2: the pure planar closed-loop solver against closed-form
 * mechanism oracles (docs/plans/assembly-closed-loop-solving.md, slice 2).
 * Oracle points are read from the tree solve's poses, never from the
 * solver's residual. Lengths in the document unit, angles in degrees.
 *
 * Tolerances used here:
 * - closure: the solver's acceptance targets, 0.001 mm and 1e-5 rad
 *   (LOOP_CLOSURE_*), re-read through the tree solve;
 * - oracle points: 1e-4 mm. The corrector polishes to 1e-3 of the
 *   acceptance target, so a pose sits far inside 0.001 mm; 1e-4 mm leaves
 *   room for the conditioning near a reach bound;
 * - stop positions: the singularity band stops a four-bar within about
 *   1e-6 rad of driver travel of its fold, and halving within the step
 *   budget gets within 0.05° of it from a 2° sample.
 */
const DEG = Math.PI / 180;
const ORACLE_MM = 1e-4;
const v = (x: number, y: number, z = 0): Vector3 => ({ x, y, z });

function frame(
  origin: Vector3,
  zAxis: Vector3 = v(0, 0, 1),
  xAxis: Vector3 = v(1, 0, 0)
): AssemblyFrame {
  return { origin, zAxis, xAxis };
}

function component(id: string, grounded = false) {
  return {
    id,
    name: id,
    bodyId: `body_${id}` as BodyId,
    grounded,
    placement: IDENTITY_PLACEMENT
  };
}

function joint(
  id: string,
  kind: AssemblyJointKind,
  parent: [string, AssemblyFrame],
  child: [string, AssemblyFrame],
  values: number[]
): AssemblyJoint {
  return {
    id,
    name: id,
    kind,
    parent: { componentId: parent[0], frame: parent[1] },
    child: { componentId: child[0], frame: child[1] },
    values,
    limits: values.map(() => null)
  };
}

const angle = (p: Vector3) => Math.atan2(p.y, p.x) / DEG;

/**
 * Four-bar oracle: crank tip A = a(cos θ, sin θ), rocker pivot D = (d, 0).
 * The coupler tip P is an intersection of the circles |P − A| = b and
 * |P − D| = c; `branch` picks the side of AD it lies on. Null out of reach.
 */
function fourBarOracle(
  a: number,
  b: number,
  c: number,
  d: number,
  thetaDeg: number,
  branch: 1 | -1
): { A: Vector3; P: Vector3; area: number } | null {
  const A = v(a * Math.cos(thetaDeg * DEG), a * Math.sin(thetaDeg * DEG));
  const D = v(d, 0);
  const e = Math.hypot(D.x - A.x, D.y - A.y);
  const along = (b * b - c * c + e * e) / (2 * e);
  const h2 = b * b - along * along;
  if (h2 < 0) return null;
  const ux = (D.x - A.x) / e;
  const uy = (D.y - A.y) / e;
  const h = branch * Math.sqrt(h2);
  const P = v(A.x + along * ux - h * uy, A.y + along * uy + h * ux);
  // Signed area of triangle A, P, D.
  const area = ((P.x - A.x) * (D.y - A.y) - (P.y - A.y) * (D.x - A.x)) / 2;
  return { A, P, area };
}

interface FourBar {
  set: AssemblySet;
  a: number;
  b: number;
  c: number;
  d: number;
}

/**
 * A grounded planar four-bar. Every link is drawn along its own X axis from
 * its first pivot. Joint order closes the loop at `tie`.
 */
function fourBar(
  a: number,
  b: number,
  c: number,
  d: number,
  thetaDeg: number,
  branch: 1 | -1,
  options: { rockerZ?: number } = {}
): FourBar {
  const oracle = fourBarOracle(a, b, c, d, thetaDeg, branch);
  if (!oracle) throw new Error('fixture out of reach');
  const { A, P } = oracle;
  const couplerDeg = angle(v(P.x - A.x, P.y - A.y));
  const rockerDeg = angle(v(P.x - d, P.y));
  return {
    a,
    b,
    c,
    d,
    set: {
      components: [
        component('ground', true),
        component('crank'),
        component('coupler'),
        component('rocker')
      ],
      joints: [
        joint(
          'crank',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['crank', frame(v(0, 0))],
          [thetaDeg]
        ),
        joint(
          'coupler',
          'revolute',
          ['crank', frame(v(a, 0))],
          ['coupler', frame(v(0, 0))],
          [couplerDeg - thetaDeg]
        ),
        joint(
          'rocker',
          'revolute',
          ['ground', frame(v(d, 0, options.rockerZ ?? 0))],
          ['rocker', frame(v(0, 0))],
          [rockerDeg]
        ),
        joint(
          'tie',
          'revolute',
          ['coupler', frame(v(b, 0))],
          ['rocker', frame(v(c, 0))],
          [rockerDeg - couplerDeg]
        )
      ],
      positions: [],
      studies: []
    }
  };
}

function withValues(
  set: AssemblySet,
  values: ReadonlyMap<string, readonly number[]>
): AssemblySet {
  return {
    ...set,
    joints: set.joints.map((j) => ({
      ...j,
      values: [...(values.get(j.id) ?? j.values)]
    }))
  };
}

/** World point of a component-local point under the tree solve. */
function worldPoint(
  set: AssemblySet,
  values: ReadonlyMap<string, readonly number[]>,
  componentId: string,
  local: Vector3
): Vector3 {
  const pose = solveAssembly(set, values).poses.get(componentId);
  if (!pose) throw new Error(`no pose for ${componentId}`);
  return transformPoint(pose, local);
}

function expectNear(actual: Vector3, expected: Vector3, tolerance: number) {
  expect(
    Math.hypot(
      actual.x - expected.x,
      actual.y - expected.y,
      actual.z - expected.z
    )
  ).toBeLessThanOrEqual(tolerance);
}

function expectClosed(
  set: AssemblySet,
  values: ReadonlyMap<string, readonly number[]>,
  closing: string[],
  millimetresPerUnit = 1
) {
  for (const gap of assemblyLoopClosureGaps(set, values, closing).values()) {
    expect(gap.linear * millimetresPerUnit).toBeLessThanOrEqual(
      LOOP_CLOSURE_LINEAR_TOLERANCE_MM
    );
    expect(gap.angular).toBeLessThanOrEqual(LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD);
  }
}

/** Drives one coordinate through `targets`, one request per sample. */
function sweep(
  initial: AssemblySet,
  jointId: string,
  targets: number[],
  request: Omit<AssemblyLoopSolveRequest, 'driver' | 'values'> = {}
) {
  let set = initial;
  const results = [];
  for (const value of targets) {
    const result = solveAssemblyLoops(set, {
      ...request,
      driver: { jointId, dof: 0, value }
    });
    results.push({ value, result, before: set });
    if (!result.ok) break;
    set = withValues(set, result.values);
  }
  return { set, results };
}

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  const n = Math.round((to - from) / step);
  for (let i = 1; i <= n; i += 1) out.push(from + i * step);
  return out;
}

describe('planar four-bar against the circle-intersection oracle', () => {
  // Strict Grashof, shortest link (the crank) next to ground:
  // s + l = 20 + 70 < p + q = 50 + 60, so the crank turns fully.
  const grashof = [20, 70, 50, 60] as const;

  for (const branch of [1, -1] as const) {
    it(`turns a Grashof crank two full turns on the ${branch > 0 ? 'upper' : 'lower'} branch`, () => {
      const start = fourBar(...grashof, 0, branch);
      const { set, results } = sweep(start.set, 'crank', range(0, 720, 5));
      expect(results.every((r) => r.result.ok)).toBe(true);
      let witnessTimesArea: number | null = null;
      for (const { value, result } of results) {
        if (!result.ok) throw new Error(result.diagnostic.message);
        // The crank is kept unwrapped across full turns.
        expect(result.values.get('crank')?.[0]).toBeCloseTo(value, 9);
        const oracle = fourBarOracle(...grashof, value, branch);
        if (!oracle) throw new Error('unreachable');
        const coupler = worldPoint(
          start.set,
          result.values,
          'coupler',
          v(grashof[1], 0)
        );
        const rocker = worldPoint(
          start.set,
          result.values,
          'rocker',
          v(grashof[2], 0)
        );
        expectNear(coupler, oracle.P, ORACLE_MM);
        expectNear(rocker, oracle.P, ORACLE_MM);
        expectClosed(start.set, result.values, ['tie']);
        // The mode witness keeps one sign against the oracle's signed area.
        const report = result.blocks[0];
        expect(report?.witness).not.toBeNull();
        const product = Math.sign((report?.witness ?? 0) * oracle.area);
        witnessTimesArea ??= product;
        expect(product).toBe(witnessTimesArea);
        expect(report?.mobility).toBe(1);
      }
      expect(set.joints[0]?.values[0]).toBeCloseTo(720, 9);
    });
  }

  it('gives the two branches opposite witnesses', () => {
    // The witness is the passive Jacobian's determinant: it needs a driver.
    const hold = { driver: { jointId: 'crank', dof: 0, value: 30 } };
    const up = solveAssemblyLoops(fourBar(...grashof, 30, 1).set, hold);
    const down = solveAssemblyLoops(fourBar(...grashof, 30, -1).set, hold);
    if (!up.ok || !down.ok) throw new Error('fixture does not close');
    expect(up.blocks[0]?.witness).not.toBeNull();
    expect(up.blocks[0]?.witness).toBe(-(down.blocks[0]?.witness ?? 0));
  });

  // Non-Grashof: s + l = 30 + 60 > p + q = 40 + 45. The crank swings
  // between the reach bounds |A − D| = b + c on either side of the ground.
  const triple = [40, 30, 45, 60] as const;
  const reach =
    Math.acos(
      (triple[0] ** 2 + triple[3] ** 2 - (triple[1] + triple[2]) ** 2) /
        (2 * triple[0] * triple[3])
    ) / DEG;

  for (const direction of [1, -1] as const) {
    it(`stops a non-Grashof crank at its ${direction > 0 ? 'upper' : 'lower'} reach bound and recovers`, () => {
      const start = fourBar(...triple, 0, 1);
      const { results } = sweep(
        start.set,
        'crank',
        range(0, direction * 120, direction * 2)
      );
      const last = results[results.length - 1];
      if (!last || last.result.ok) throw new Error('expected a stop');
      expect(last.result.diagnostic.code).toBe('loop:singular');
      expect(last.result.diagnostic.message).toMatch(/stops at crank/);
      // Every accepted sample matches the oracle on the starting branch.
      for (const { value, result } of results.slice(0, -1)) {
        if (!result.ok) throw new Error('unexpected refusal');
        const oracle = fourBarOracle(...triple, value, 1);
        if (!oracle) throw new Error('accepted past reach');
        expectNear(
          worldPoint(start.set, result.values, 'coupler', v(triple[1], 0)),
          oracle.P,
          ORACLE_MM
        );
      }
      // The held pose is closed, on the starting side and just short of the bound.
      const reached = last.result.reached;
      if (!reached) throw new Error('expected a reached pose');
      const theta = reached.get('crank')?.[0] ?? NaN;
      expect(direction * theta).toBeLessThanOrEqual(reach);
      expect(direction * theta).toBeGreaterThan(reach - 0.05);
      expectClosed(start.set, reached, ['tie']);
      const oracle = fourBarOracle(...triple, theta, 1);
      if (!oracle) throw new Error('reached past reach');
      expectNear(
        worldPoint(start.set, reached, 'coupler', v(triple[1], 0)),
        oracle.P,
        ORACLE_MM * 10
      );
      // Leaving the stop backwards recovers in the same gesture.
      const back = solveAssemblyLoops(withValues(start.set, reached), {
        driver: { jointId: 'crank', dof: 0, value: theta - direction * 5 }
      });
      expect(back.ok).toBe(true);
    });
  }

  it('refuses an unreachable typed value without returning a wrong pose', () => {
    const start = fourBar(...triple, 0, 1);
    const result = solveAssemblyLoops(start.set, {
      driver: { jointId: 'crank', dof: 0, value: 120 },
      maxSteps: 64
    });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:singular');
    // The farthest accepted pose is valid and short of the bound.
    const theta = result.reached?.get('crank')?.[0] ?? NaN;
    expect(theta).toBeLessThanOrEqual(reach);
    expect(theta).toBeGreaterThan(reach - 0.05);
    expectClosed(start.set, result.reached as Map<string, number[]>, ['tie']);
  });

  it('refuses a driver seeded exactly at its fold', () => {
    // At the reach bound coupler and rocker are collinear: the crank's
    // value is stationary, so it has no leverage there.
    const start = fourBar(...triple, reach, 1);
    const result = solveAssemblyLoops(start.set, {
      driver: { jointId: 'crank', dof: 0, value: reach - 5 }
    });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:driver-unavailable');
    expect(result.reached).toBeNull();
    // Another driver still moves it.
    const rocker = start.set.joints[2]?.values[0] ?? 0;
    const other = solveAssemblyLoops(start.set, {
      driver: { jointId: 'rocker', dof: 0, value: rocker - 3 }
    });
    expect(other.ok).toBe(true);
  });

  it('stops at a change point instead of switching branch', () => {
    // Grashof equality: s + l = 20 + 60 = p + q = 40 + 40. At θ = 0 the
    // circles are tangent (|A − D| = b − c) and both branches meet.
    const links = [20, 60, 40, 40] as const;
    const start = fourBar(...links, 30, 1);
    const { results } = sweep(start.set, 'crank', range(30, -30, -1));
    const last = results[results.length - 1];
    if (!last || last.result.ok) throw new Error('expected a stop');
    expect(last.result.diagnostic.code).toBe('loop:singular');
    const theta = last.result.reached?.get('crank')?.[0] ?? NaN;
    expect(theta).toBeGreaterThan(0);
    expect(theta).toBeLessThanOrEqual(1);
    const oracle = fourBarOracle(...links, theta, 1);
    if (!oracle) throw new Error('unreachable');
    expectNear(
      worldPoint(
        start.set,
        last.result.reached as Map<string, number[]>,
        'coupler',
        v(links[1], 0)
      ),
      oracle.P,
      ORACLE_MM * 10
    );
  });

  it('closes a seed that is slightly open, on its own branch', () => {
    // A legacy file's values 3° open. With no driver every coordinate may
    // move; the closed pose must still be a true four-bar pose on the
    // seed's branch, near the seed.
    const start = fourBar(...grashof, 40, -1);
    const open = withValues(
      start.set,
      new Map([['rocker', [(start.set.joints[2]?.values[0] ?? 0) + 3]]])
    );
    const result = solveAssemblyLoops(open);
    if (!result.ok) throw new Error(result.diagnostic.message);
    const theta = result.values.get('crank')?.[0] ?? NaN;
    expect(Math.abs(theta - 40)).toBeLessThan(3);
    const oracle = fourBarOracle(...grashof, theta, -1);
    expectNear(
      worldPoint(open, result.values, 'rocker', v(grashof[2], 0)),
      oracle?.P as Vector3,
      ORACLE_MM
    );
    expectClosed(open, result.values, ['tie']);
  });

  it('refuses a loop whose parts are out of line, keeping the saved values', () => {
    // The rocker pivot sits 5 mm out of the plane: no planar motion closes it.
    const start = fourBar(...grashof, 40, 1, { rockerZ: 5 });
    const result = solveAssemblyLoops(start.set);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:no-closure');
    expect(result.reached).toBeNull();
    expect(result.diagnostic.linearResidual).toBeCloseTo(5, 6);
    const moved = solveAssemblyLoops(start.set, {
      driver: { jointId: 'crank', dof: 0, value: 45 }
    });
    expect(moved.ok).toBe(false);
  });

  it('stops at a passive limit and names it', () => {
    const start = fourBar(...grashof, 0, 1);
    const rockerAt0 = start.set.joints[2]?.values[0] ?? 0;
    const limited: AssemblySet = {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'rocker'
          ? { ...j, limits: [{ min: rockerAt0 - 1, max: rockerAt0 + 1 }] }
          : j
      )
    };
    const { results } = sweep(limited, 'crank', range(0, 360, 2));
    const last = results[results.length - 1];
    if (!last || last.result.ok) throw new Error('expected a stop');
    expect(last.result.diagnostic.code).toBe('loop:over-constrained');
    expect(last.result.diagnostic.bound?.jointId).toBe('rocker');
    const held = last.result.reached ?? last.before.joints[2]?.values;
    expect(held).toBeTruthy();
  });

  it('spends no more than its step budget on a large request', () => {
    const start = fourBar(...grashof, 0, 1);
    const capped = solveAssemblyLoops(start.set, {
      driver: { jointId: 'crank', dof: 0, value: 90 }
    });
    if (capped.ok) throw new Error('expected the budget to stop it');
    expect(capped.diagnostic.code).toBe('loop:budget');
    // Four continuation steps of at most 10° each (shorter where the
    // tangent is steep), and the pose held there is closed.
    const held = capped.reached?.get('crank')?.[0] ?? NaN;
    expect(held).toBeGreaterThan(20);
    expect(held).toBeLessThanOrEqual(40);
    expectClosed(start.set, capped.reached as Map<string, number[]>, ['tie']);
    const typed = solveAssemblyLoops(start.set, {
      driver: { jointId: 'crank', dof: 0, value: 90 },
      maxSteps: 16
    });
    expect(typed.ok).toBe(true);
  });

  it('solves the same mechanism saved in reverse order and sense', () => {
    const forward = fourBar(...grashof, 10, 1);
    const flip = (j: AssemblyJoint): AssemblyJoint => ({
      ...j,
      parent: j.child,
      child: j.parent,
      // Reversed sense: the child frame now leads, so the turn negates.
      values: j.values.map((x) => -x)
    });
    const reversed: AssemblySet = {
      ...forward.set,
      joints: [...forward.set.joints].reverse().map(flip)
    };
    // Now `crank` closes the loop; drive the rocker side's joint instead.
    const result = solveAssemblyLoops(reversed, {
      driver: {
        jointId: 'coupler',
        dof: 0,
        value: (reversed.joints[2]?.values[0] ?? 0) + 4
      }
    });
    if (!result.ok) throw new Error(result.diagnostic.message);
    expectClosed(reversed, result.values, ['crank']);
    // Same physical pose as the forward fixture moved to the same tip.
    const tip = worldPoint(reversed, result.values, 'crank', v(grashof[0], 0));
    const theta = angle(tip);
    const oracle = fourBarOracle(...grashof, theta, 1);
    expectNear(
      worldPoint(reversed, result.values, 'coupler', v(grashof[1], 0)),
      oracle?.P as Vector3,
      ORACLE_MM
    );
  });
});

describe('review regressions', () => {
  it('calls a stop at the far fold singular after leaving the near one', () => {
    // 40/30/45/60 mm: the crank reaches ±95.08°. Seeded just inside the
    // lower bound (poorly conditioned) and typed past the upper one, it
    // must stop at the upper fold and say so.
    const reach =
      Math.acos((40 ** 2 + 60 ** 2 - (30 + 45) ** 2) / (2 * 40 * 60)) / DEG;
    const { set } = fourBar(40, 30, 45, 60, -reach + 0.001, 1);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 120 },
      maxSteps: 64
    });
    if (result.ok) throw new Error('expected a stop');
    expect(result.diagnostic.code).toBe('loop:singular');
    const held = result.reached?.get('crank')?.[0] ?? NaN;
    expect(held).toBeGreaterThan(reach - 0.05);
    expect(held).toBeLessThanOrEqual(reach);
  });

  it('keeps the mode across a toggle when the passive Jacobian is not square', () => {
    // Review finding: a second closure between the same parts makes the
    // passive Jacobian rectangular, so it has no determinant witness. A
    // step across the change point at 0° must still be refused, never
    // land on the other branch. (Documents refuse a second joint between
    // one pair; the solver must not rely on that.)
    const links = [20, 60, 40, 40] as const;
    const start = fourBar(...links, 1, 1);
    const tie = start.set.joints[3] as AssemblyJoint;
    const doubled: AssemblySet = {
      ...start.set,
      joints: [...start.set.joints, { ...tie, id: 'tie2', name: 'tie2' }]
    };
    const result = solveAssemblyLoops(doubled, {
      driver: { jointId: 'crank', dof: 0, value: -1 }
    });
    if (result.ok) {
      // Only acceptable if it stayed on the starting branch.
      const oracle = fourBarOracle(...links, -1, 1);
      expectNear(
        worldPoint(doubled, result.values, 'coupler', v(links[1], 0)),
        oracle?.P as Vector3,
        ORACLE_MM
      );
    } else expect(result.diagnostic.code).toBe('loop:singular');
    const reached = result.ok ? result.values : result.reached;
    if (reached) {
      const theta = reached.get('crank')?.[0] ?? NaN;
      const oracle = fourBarOracle(...links, theta, 1);
      expectNear(
        worldPoint(doubled, reached, 'coupler', v(links[1], 0)),
        oracle?.P as Vector3,
        ORACLE_MM * 10
      );
    }
  });

  it('says when another loop stays open while a driver elsewhere moves', () => {
    // Review finding: success for the driver must not read as every loop
    // being closed.
    const start = fourBar(20, 70, 50, 60, 30, 1, { rockerZ: 1 });
    const set: AssemblySet = {
      ...start.set,
      components: [...start.set.components, component('leaf')],
      joints: [
        ...start.set.joints,
        joint(
          'leaf',
          'revolute',
          ['ground', frame(v(0, -50))],
          ['leaf', frame(v(0, 0))],
          [0]
        )
      ]
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'leaf', dof: 0, value: 30 }
    });
    if (!result.ok) throw new Error('the leaf is free to move');
    expect(result.values.get('leaf')).toEqual([30]);
    expect(result.closed).toBe(false);
    expect(result.open).toEqual(['tie']);
    expect(result.blocks[0]?.closed).toBe(false);
    expect(result.blocks[0]?.diagnostic?.code).toBe('loop:no-closure');
    // A closed assembly says so.
    const fine = solveAssemblyLoops(fourBar(20, 70, 50, 60, 30, 1).set);
    expect(fine.ok && fine.closed).toBe(true);
  });

  it('never reports a refused block as closed', () => {
    // Re-check finding: with one corrector iteration the open seed cannot
    // close, so the block is refused and keeps its open seed. Its report
    // must say open, measured on the values handed back.
    const start = fourBar(20, 70, 50, 60, 30, 1);
    const set: AssemblySet = {
      ...start.set,
      components: [...start.set.components, component('leaf')],
      joints: [
        ...start.set.joints.map((j) =>
          j.id === 'tie' ? { ...j, values: [(j.values[0] ?? 0) + 5.3] } : j
        ),
        joint(
          'leaf',
          'revolute',
          ['ground', frame(v(0, -50))],
          ['leaf', frame(v(0, 0))],
          [0]
        )
      ]
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'leaf', dof: 0, value: 30 },
      maxIterations: 1
    });
    if (!result.ok) throw new Error('the leaf is free to move');
    expect(result.closed).toBe(false);
    expect(result.open).toEqual(['tie']);
    const report = result.blocks[0];
    expect(report?.closed).toBe(false);
    expect(report?.angularResidual).toBeCloseTo(5.3 * DEG, 6);
    expect(result.values.get('tie')).toEqual(set.joints[3]?.values);
  });

  it('hands back a reached pose that includes every other block as solved', () => {
    // Re-check finding: the driver's block stops (one step), and a later
    // block closes from an open seed. The reached pose must carry that
    // closed block, not the open seed it had when the driver stopped.
    const a = fourBar(20, 70, 50, 60, 30, 1).set;
    const b = fourBar(20, 70, 50, 60, 30, 1).set;
    const rename = (id: string) => (id === 'ground' ? id : `${id}B`);
    const set: AssemblySet = {
      ...a,
      components: [
        ...a.components,
        ...b.components
          .filter((c) => c.id !== 'ground')
          .map((c) => ({ ...c, id: rename(c.id), name: rename(c.id) }))
      ],
      joints: [
        ...a.joints,
        ...b.joints.map((j) => ({
          ...j,
          id: `${j.id}B`,
          name: `${j.id}B`,
          parent: { ...j.parent, componentId: rename(j.parent.componentId) },
          child: { ...j.child, componentId: rename(j.child.componentId) },
          values: j.id === 'tie' ? [(j.values[0] ?? 0) + 5.3] : j.values
        }))
      ]
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 60 },
      maxSteps: 1
    });
    if (result.ok) throw new Error('expected the step budget to stop it');
    expect(result.blocks[1]?.closed).toBe(true);
    const reached = result.reached;
    if (!reached) throw new Error('expected a reached pose');
    expectClosed(set, reached, ['tie', 'tieB']);
  });

  it('lists open loops in saved joint order', () => {
    // Re-check finding: two open blocks whose closing joints interleave in
    // saved order must not be listed block by block.
    const left = fourBar(20, 70, 50, 60, 30, 1, { rockerZ: 1 }).set;
    const rename = (id: string) => (id === 'ground' ? id : `${id}B`);
    const right = fourBar(20, 70, 50, 60, 30, 1, { rockerZ: 1 }).set;
    const moved = right.joints.map((j) => ({
      ...j,
      id: `${j.id}B`,
      name: `${j.id}B`,
      parent: { ...j.parent, componentId: rename(j.parent.componentId) },
      child: { ...j.child, componentId: rename(j.child.componentId) }
    }));
    const set: AssemblySet = {
      ...left,
      components: [
        ...left.components,
        ...right.components
          .filter((c) => c.id !== 'ground')
          .map((c) => ({ ...c, id: rename(c.id), name: rename(c.id) }))
      ],
      // A closes at tie and again at tie2 (one block); B's tieB is saved
      // between them.
      joints: [
        ...left.joints,
        ...moved,
        { ...(left.joints[3] as AssemblyJoint), id: 'tie2', name: 'tie2' }
      ]
    };
    const withLeaf: AssemblySet = {
      ...set,
      components: [...set.components, component('leaf')],
      joints: [
        ...set.joints,
        joint(
          'leaf',
          'revolute',
          ['ground', frame(v(0, -50))],
          ['leaf', frame(v(0, 0))],
          [0]
        )
      ]
    };
    const result = solveAssemblyLoops(withLeaf, {
      driver: { jointId: 'leaf', dof: 0, value: 30 }
    });
    // Both blocks are open; `open` follows the saved order of the joints.
    const open = result.ok ? result.open : [];
    expect(open).toEqual(['tie', 'tieB', 'tie2']);
  });

  it('terminates when a step cannot change a huge unwrapped value', () => {
    // Review finding: at 1e19° a 10° step rounds away. With an unbounded
    // step budget the continuation must still stop.
    const seed = 1e19;
    const a = seed * DEG;
    const effective = (2 * Math.atan2(Math.sin(a / 2), Math.cos(a / 2))) / DEG;
    const start = fourBar(20, 70, 50, 60, effective, 1);
    const set = withValues(start.set, new Map([['crank', [seed]]]));
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: seed + 1e6 },
      maxSteps: Number.POSITIVE_INFINITY
    });
    expect(result.ok).toBe(false);
  });

  it('drives a two-degree-of-freedom loop of sliders whose angular row is empty', () => {
    // Re-check finding: four sliders X, Y, X, Y close through a revolute
    // pinned at 0° by a zero-width limit. No coordinate moves the angular
    // closure row, so the three passive slides face two effective rows and
    // keep one free direction: a regular two-degree-of-freedom loop, not a
    // singular seed.
    const along = (z: Vector3) => (origin: Vector3) =>
      frame(origin, z, z.x === 1 ? v(0, 1, 0) : v(1, 0, 0));
    const x = along(v(1, 0, 0));
    const y = along(v(0, 1, 0));
    const set: AssemblySet = {
      components: [
        component('ground', true),
        component('a'),
        component('b'),
        component('c'),
        component('d')
      ],
      joints: [
        joint('x1', 'slider', ['ground', x(v(0, 0))], ['a', x(v(0, 0))], [10]),
        joint('y1', 'slider', ['a', y(v(0, 0))], ['b', y(v(0, 0))], [20]),
        joint('x2', 'slider', ['b', x(v(0, 0))], ['c', x(v(0, 0))], [-10]),
        joint('y2', 'slider', ['c', y(v(0, 0))], ['d', y(v(0, 0))], [-20]),
        {
          ...joint(
            'pin',
            'revolute',
            ['d', frame(v(0, 0))],
            ['ground', frame(v(0, 0))],
            [0]
          ),
          limits: [{ min: 0, max: 0 }]
        }
      ],
      positions: [],
      studies: []
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'x1', dof: 0, value: 10.1 }
    });
    if (!result.ok) throw new Error(result.diagnostic.message);
    expect(result.blocks[0]?.mobility).toBe(2);
    expectClosed(set, result.values, ['pin']);
    const value = (id: string) => result.values.get(id)?.[0] ?? NaN;
    expect(Math.abs(value('x1') - 10.1)).toBeLessThanOrEqual(1e-12);
    // The opposite slide follows exactly; the free pair stays balanced.
    expect(Math.abs(value('x2') + 10.1)).toBeLessThanOrEqual(ORACLE_MM);
    expect(Math.abs(value('y1') + value('y2'))).toBeLessThanOrEqual(ORACLE_MM);
  });

  it('calls a fold ahead of the request singular when the steps run out first', () => {
    // Second re-check finding: on this four-bar the crank folds at about
    // 13.489°. Typed to 13.59°, the default four steps end short of it,
    // conditioning worse with every step; that stop names the fold. With
    // the typed budget the crank stops at the fold itself.
    const { set } = fourBar(60, 8.4, 5.6, 58, 4.3, -1);
    const short = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 13.59 }
    });
    if (short.ok) throw new Error('expected a stop');
    expect(short.diagnostic.code).toBe('loop:singular');
    const reached = short.reached;
    if (!reached) throw new Error('expected movement');
    const theta = reached.get('crank')?.[0] ?? NaN;
    expect(theta).toBeGreaterThan(4.3);
    expect(theta).toBeLessThan(13.489);
    expectClosed(set, reached, ['tie']);
    const oracle = fourBarOracle(60, 8.4, 5.6, 58, theta, -1);
    if (!oracle) throw new Error('reached past reach');
    expectNear(
      worldPoint(set, reached, 'coupler', v(8.4, 0)),
      oracle.P,
      ORACLE_MM
    );
    const typed = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 13.59 },
      maxSteps: 64
    });
    if (typed.ok) throw new Error('expected a stop at the fold');
    expect(typed.diagnostic.code).toBe('loop:singular');
    const held = typed.reached?.get('crank')?.[0] ?? NaN;
    expect(held).toBeGreaterThan(13.489 - 0.05);
    expect(held).toBeLessThan(13.4893);
  });

  it('calls a reachable request that runs out of steps a budget stop, not singular (#2813)', () => {
    // Both mechanisms condition worse with every default step, but the
    // requested value lies short of any fold: the stop ran out of steps,
    // it did not run into a fold, and the next sample carries on.
    const cases = [
      // The pivot separation stays inside the closure interval all the way.
      { links: [10, 12, 60, 60], from: 120, to: 220, short: 160 },
      // The fold is at about 13.489°, past the request.
      { links: [60, 8.4, 5.6, 58], from: 4.3, to: 13.4, short: 13.4 },
      // 0.01° short of the same fold.
      { links: [60, 8.4, 5.6, 58], from: 4.3, to: 13.48, short: 13.48 }
    ] as const;
    for (const { links, from, to, short } of cases) {
      const [a, b, c, d] = links;
      const { set } = fourBar(a, b, c, d, from, -1);
      const stop = solveAssemblyLoops(set, {
        driver: { jointId: 'crank', dof: 0, value: to }
      });
      if (stop.ok) throw new Error('expected the budget to stop it');
      expect(stop.diagnostic.code).toBe('loop:budget');
      expect(stop.diagnostic.message).toMatch(/before reaching the requested/);
      // The held pose is the four default steps' pose, on the seed's branch.
      const reached = stop.reached;
      if (!reached) throw new Error('expected movement');
      const theta = reached.get('crank')?.[0] ?? NaN;
      expect(theta).toBeGreaterThan(from);
      expect(theta).toBeLessThanOrEqual(short);
      expectClosed(set, reached, ['tie']);
      const oracle = fourBarOracle(a, b, c, d, theta, -1);
      if (!oracle) throw new Error('reached past reach');
      expectNear(
        worldPoint(set, reached, 'coupler', v(b, 0)),
        oracle.P,
        ORACLE_MM
      );
      // The next samples, each holding the last one's pose as a gesture
      // does, reach the value on the same branch with budget stops only.
      let held: ReadonlyMap<string, readonly number[]> = reached;
      let end: ReturnType<typeof solveAssemblyLoops> | null = null;
      for (let sample = 0; sample < 4 && !end?.ok; sample += 1) {
        end = solveAssemblyLoops(withValues(set, held), {
          driver: { jointId: 'crank', dof: 0, value: to }
        });
        if (!end.ok) {
          expect(end.diagnostic.code).toBe('loop:budget');
          held = end.reached ?? held;
        }
      }
      if (!end?.ok) throw new Error('expected to reach the value');
      expect(end.values.get('crank')?.[0]).toBeCloseTo(to, 9);
      const final = fourBarOracle(a, b, c, d, to, -1);
      if (!final) throw new Error('unreachable');
      expectNear(
        worldPoint(set, end.values, 'coupler', v(b, 0)),
        final.P,
        ORACLE_MM
      );
    }
    // Example 1 by the numbers: four 10° steps from 120°.
    const { set } = fourBar(10, 12, 60, 60, 120, -1);
    const first = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 220 }
    });
    expect(first.ok ? NaN : first.reached?.get('crank')?.[0]).toBeCloseTo(
      160,
      9
    );
  });

  it('tells a request just short of a fold from one just past it (#2813)', () => {
    // The look-ahead tells the two apart on either side of the fold at
    // about 13.489°, with the default four steps.
    const { set } = fourBar(60, 8.4, 5.6, 58, 4.3, -1);
    const code = (value: number) => {
      const result = solveAssemblyLoops(set, {
        driver: { jointId: 'crank', dof: 0, value }
      });
      if (result.ok) throw new Error('expected a stop');
      return result.diagnostic.code;
    };
    expect(code(13.47)).toBe('loop:budget');
    expect(code(13.5)).toBe('loop:singular');
    expect(code(20)).toBe('loop:singular');
  });

  it('names the fold, not a limit the motion only touches', () => {
    // Re-check finding: an auxiliary link pinned at the crank's ground
    // pivot and joined to the crank by an in-plane slider at that pivot.
    // Closure holds the slider at 0 mm all the way, so a [−1, 0] mm limit
    // on it removes no travel; the stop is still the four-bar's fold.
    const reach =
      Math.acos((40 ** 2 + 60 ** 2 - (30 + 45) ** 2) / (2 * 40 * 60)) / DEG;
    const run = (limited: boolean) => {
      const { set: base } = fourBar(40, 30, 45, 60, 10, 1);
      const slide = (origin: Vector3) => frame(origin, v(1, 0, 0), v(0, 1, 0));
      const set: AssemblySet = {
        ...base,
        components: [...base.components, component('aux')],
        joints: [
          ...base.joints,
          joint(
            'auxPin',
            'revolute',
            ['ground', frame(v(0, 0))],
            ['aux', frame(v(0, 0))],
            [10]
          ),
          {
            ...joint(
              'auxSlide',
              'slider',
              ['aux', slide(v(0, 0))],
              ['crank', slide(v(0, 0))],
              [0]
            ),
            limits: [limited ? { min: -1, max: 0 } : null]
          }
        ]
      };
      const result = solveAssemblyLoops(set, {
        driver: { jointId: 'crank', dof: 0, value: 120 },
        maxSteps: 64
      });
      if (result.ok) throw new Error('expected a stop');
      const reached = result.reached;
      if (!reached) throw new Error('expected movement');
      expect(Math.abs(reached.get('auxSlide')?.[0] ?? NaN)).toBeLessThanOrEqual(
        ORACLE_MM
      );
      return {
        code: result.diagnostic.code,
        held: reached.get('crank')?.[0] ?? NaN
      };
    };
    const free = run(false);
    const limited = run(true);
    expect(free.code).toBe('loop:singular');
    expect(limited.code).toBe('loop:singular');
    for (const { held } of [free, limited]) {
      expect(held).toBeGreaterThan(reach - 0.05);
      expect(held).toBeLessThanOrEqual(reach);
    }
  });

  it('names a passive limit that binds at the extremum of its coordinate (#2812)', () => {
    // At this crank angle the rocker of a 10/5/20/10 mm four-bar is at its
    // smallest: a crank turn either way raises it, so a cap at its starting
    // angle binds, though the first-order push on it is zero.
    const theta = Math.acos(-0.25) / DEG;
    const { set } = fourBar(10, 5, 20, 10, theta, 1);
    const rocker0 = set.joints.find((j) => j.id === 'rocker')
      ?.values[0] as number;
    const capped = (limit: { min: number; max: number }): AssemblySet => ({
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'rocker' ? { ...j, limits: [limit] } : j
      )
    });
    for (const turn of [1, -1]) {
      const request = {
        driver: { jointId: 'crank', dof: 0, value: theta + turn },
        maxRejectedSteps: 1
      };
      const free = solveAssemblyLoops(set, request);
      if (!free.ok) throw new Error(free.diagnostic.message);
      const oracle = fourBarOracle(10, 5, 20, 10, theta + turn, 1);
      if (!oracle) throw new Error('oracle out of reach');
      const rocker = free.values.get('rocker')?.[0] as number;
      expect(
        Math.abs(rocker - angle(v(oracle.P.x - 10, oracle.P.y)))
      ).toBeLessThanOrEqual(1e-6);
      expect(rocker).toBeGreaterThan(rocker0 + 0.02);
      const result = solveAssemblyLoops(
        capped({ min: rocker0 - 90, max: rocker0 }),
        request
      );
      if (result.ok) throw new Error('expected the limit to stop it');
      expect(result.diagnostic.code).toBe('loop:over-constrained');
      expect(result.diagnostic.bound).toEqual({
        jointId: 'rocker',
        dof: 0,
        side: 'max'
      });
      expect(result.diagnostic.message).toMatch(/rocker is at its limit/);
      // A floor at the same angle does not bind: the rocker leaves it.
      const floor = solveAssemblyLoops(
        capped({ min: rocker0, max: rocker0 + 90 }),
        request
      );
      if (!floor.ok) throw new Error(floor.diagnostic.message);
      expect(floor.values.get('rocker')?.[0]).toBeCloseTo(rocker, 9);
    }
  });

  /**
   * The 40/30/45/60 mm four-bar on branch +1 with the auxiliary link of the
   * test above (its pin saved at 10°, closed from there): the slider is
   * held at 0 mm, with a maximum 1e-8 mm above, inside the contact distance.
   */
  function nearSlider(
    theta: number,
    rockerLimit: { min: number; max: number } | null,
    auxFirst: boolean
  ): AssemblySet {
    const { set: base } = fourBar(40, 30, 45, 60, theta, 1);
    const slide = (origin: Vector3) => frame(origin, v(1, 0, 0), v(0, 1, 0));
    const aux = [
      joint(
        'auxPin',
        'revolute',
        ['ground', frame(v(0, 0))],
        ['aux', frame(v(0, 0))],
        [10]
      ),
      {
        ...joint(
          'auxSlide',
          'slider',
          ['aux', slide(v(0, 0))],
          ['crank', slide(v(0, 0))],
          [0]
        ),
        limits: [{ min: -1, max: 1e-8 }]
      }
    ];
    const joints = base.joints.map((j) =>
      j.id === 'rocker' && rockerLimit ? { ...j, limits: [rockerLimit] } : j
    );
    return {
      ...base,
      components: [...base.components, component('aux')],
      joints: auxFirst ? [...aux, ...joints] : [...joints, ...aux]
    };
  }

  it('names the clamped limit, not a nearby one the motion never reaches (#2812 review)', () => {
    // Review finding: the rocker capped at its starting angle stops the
    // crank, and the slider's maximum, scanned first, must not take its name.
    const rocker0 = fourBar(40, 30, 45, 60, 40, 1).set.joints.find(
      (j) => j.id === 'rocker'
    )?.values[0] as number;
    const set = nearSlider(40, { min: rocker0 - 90, max: rocker0 }, true);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 41 },
      maxRejectedSteps: 1
    });
    if (result.ok) throw new Error('expected the limit to stop it');
    expect(result.diagnostic.code).toBe('loop:over-constrained');
    expect(result.diagnostic.bound).toEqual({
      jointId: 'rocker',
      dof: 0,
      side: 'max'
    });
  });

  it('names a binding limit when the refused attempt crosses a fold (#3041)', () => {
    // A 10/2/c/5 mm four-bar on branch −1 whose crank and coupler fold
    // back on each other at 10°: the rocker is at its largest there, the
    // fold is at about 11.478°, and a floor at the rocker's starting angle
    // binds as soon as the crank turns. With one refused attempt the walk's
    // only try (to about 12.86°) lands past the fold.
    const c = 3.1961507722608067;
    const { set } = fourBar(10, 2, c, 5, 10, -1);
    const rocker0 = set.joints.find((j) => j.id === 'rocker')
      ?.values[0] as number;
    expect(rocker0).toBeCloseTo(25.762597, 6);
    const floored: AssemblySet = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'rocker'
          ? { ...j, limits: [{ min: rocker0, max: rocker0 + 90 }] }
          : j
      )
    };
    // Unlimited, the rocker falls below the floor before the fold.
    const free = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 10.5 },
      maxRejectedSteps: 1
    });
    if (!free.ok) throw new Error(free.diagnostic.message);
    expect(free.values.get('rocker')?.[0]).toBeCloseTo(25.642268, 6);
    for (const value of [10.5, 20]) {
      const result = solveAssemblyLoops(floored, {
        driver: { jointId: 'crank', dof: 0, value },
        maxRejectedSteps: 1
      });
      if (result.ok) throw new Error('expected the limit to stop it');
      expect(result.diagnostic.code).toBe('loop:over-constrained');
      expect(result.diagnostic.bound).toEqual({
        jointId: 'rocker',
        dof: 0,
        side: 'min'
      });
      expect(result.diagnostic.message).toMatch(/rocker is at its limit/);
    }
  });

  it('names a limit the free motion crosses before a fold, never one it does not (#3041)', () => {
    // Property: for four-bars resting on a rocker limit, with a request
    // past the fold ahead, the stop names the limit exactly when the
    // circle-intersection oracle crosses it before the fold (by more than
    // 1e-3°), and otherwise stops as the unlimited loop does.
    // Fixtures: the issue's link lengths with the crank at assorted angles
    // (a first-order push), and lengths that fold crank and coupler back
    // at the starting angle (an extremum of the rocker: a second-order
    // push). Every request budget from one refused attempt to the default.
    const [a, b, d] = [10, 2, 5];
    const rockerAt = (c: number, theta: number, branch: 1 | -1) => {
      const o = fourBarOracle(a, b, c, d, theta, branch);
      return o ? angle(v(o.P.x - d, o.P.y)) : null;
    };
    let named = 0;
    let unnamed = 0;
    for (const theta0 of [-20, -5, 5, 10, 25]) {
      const folded = Math.hypot(
        (a - b) * Math.cos(theta0 * DEG) - d,
        (a - b) * Math.sin(theta0 * DEG)
      );
      for (const c of [3.1961507722608067, folded]) {
        for (const branch of [1, -1] as const) {
          const r0 = rockerAt(c, theta0, branch);
          if (r0 === null) continue;
          const { set } = fourBar(a, b, c, d, theta0, branch);
          for (const turn of [1, -1]) {
            // The oracle's range of the rocker up to the fold.
            let theta = theta0;
            let [low, high] = [r0, r0];
            for (;;) {
              const r = rockerAt(c, theta + turn * 1e-3, branch);
              if (r === null) break;
              theta += turn * 1e-3;
              [low, high] = [Math.min(low, r), Math.max(high, r)];
            }
            for (const side of ['min', 'max'] as const) {
              const crossing = side === 'min' ? r0 - low : high - r0;
              if (crossing > 0 && crossing <= 1e-3) continue;
              const limit =
                side === 'min'
                  ? { min: r0, max: r0 + 170 }
                  : { min: r0 - 170, max: r0 };
              const limited: AssemblySet = {
                ...set,
                joints: set.joints.map((j) =>
                  j.id === 'rocker' ? { ...j, limits: [limit] } : j
                )
              };
              for (const beyond of [0.5, 3])
                for (const maxRejectedSteps of [1, 2, 8]) {
                  const request = {
                    driver: {
                      jointId: 'crank',
                      dof: 0,
                      value: theta + turn * beyond
                    },
                    maxRejectedSteps
                  };
                  const result = solveAssemblyLoops(limited, request);
                  if (result.ok) throw new Error('expected a stop');
                  const case_ = `θ0 ${theta0}, c ${c}, branch ${branch}, turn ${turn}, ${side}, ${maxRejectedSteps} refused`;
                  if (crossing > 0) {
                    expect(result.diagnostic.code, case_).toBe(
                      'loop:over-constrained'
                    );
                    expect(result.diagnostic.bound, case_).toEqual({
                      jointId: 'rocker',
                      dof: 0,
                      side
                    });
                    named += 1;
                  } else {
                    // A limit the motion leaves stops it as the unlimited
                    // loop stops: at the fold, or short of it on budget.
                    const free = solveAssemblyLoops(set, request);
                    if (free.ok) throw new Error('expected a stop');
                    expect(result.diagnostic.code, case_).toBe(
                      free.diagnostic.code
                    );
                    expect(result.diagnostic.bound, case_).toBeUndefined();
                    unnamed += 1;
                  }
                }
            }
          }
        }
      }
    }
    // Both kinds of case are exercised.
    expect(named).toBeGreaterThan(50);
    expect(unnamed).toBeGreaterThan(50);
    // About 600 requests: about a second here, more on a loaded runner.
  }, 30_000);

  it('names a binding limit when the stop is a hair short of the fold (#3041 review)', () => {
    // Review finding: a 40/30/45/60 mm four-bar on branch −1 whose fold is
    // about 1e-4° of crank ahead of the start. The refused attempt (about
    // 2.86°) needs more than eight halvings to land short of the fold, and
    // the rocker falls below its starting angle well before it.
    const theta = 95.07871579273348;
    const { set } = fourBar(40, 30, 45, 60, theta, -1);
    const rocker0 = set.joints.find((j) => j.id === 'rocker')
      ?.values[0] as number;
    expect(rocker0).toBeCloseTo(148.09068, 4);
    const free = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: theta + 1e-4 },
      maxRejectedSteps: 1
    });
    if (!free.ok) throw new Error(free.diagnostic.message);
    expect(free.values.get('rocker')?.[0]).toBeLessThan(rocker0 - 0.005);
    const floored: AssemblySet = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'rocker'
          ? { ...j, limits: [{ min: rocker0, max: rocker0 + 90 }] }
          : j
      )
    };
    for (const turn of [1e-4, 10]) {
      const result = solveAssemblyLoops(floored, {
        driver: { jointId: 'crank', dof: 0, value: theta + turn },
        maxRejectedSteps: 1
      });
      if (result.ok) throw new Error('expected the limit to stop it');
      expect(result.diagnostic.code).toBe('loop:over-constrained');
      expect(result.diagnostic.bound).toEqual({
        jointId: 'rocker',
        dof: 0,
        side: 'min'
      });
    }
  });

  it('keeps a budget stop beside a limit the motion never reaches (#2812 review)', () => {
    const result = solveAssemblyLoops(nearSlider(92, null, false), {
      driver: { jointId: 'crank', dof: 0, value: 102 },
      maxRejectedSteps: 1
    });
    if (result.ok) throw new Error('expected a stop');
    expect(result.diagnostic.code).toBe('loop:budget');
    expect(result.diagnostic.bound).toBeUndefined();
  });
});

describe('in-line slider-crank against r cos θ ± √(l² − r² sin² θ)', () => {
  function sliderCrank(r: number, l: number, thetaDeg: number, root: 1 | -1) {
    const t = thetaDeg * DEG;
    const s =
      r * Math.cos(t) + root * Math.sqrt(l * l - (r * Math.sin(t)) ** 2);
    const rodDeg = angle(v(s - r * Math.cos(t), -r * Math.sin(t)));
    const set: AssemblySet = {
      components: [
        component('ground', true),
        component('crank'),
        component('rod'),
        component('block')
      ],
      joints: [
        joint(
          'crank',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['crank', frame(v(0, 0))],
          [thetaDeg]
        ),
        joint(
          'rod',
          'revolute',
          ['crank', frame(v(r, 0))],
          ['rod', frame(v(0, 0))],
          [rodDeg - thetaDeg]
        ),
        joint(
          'slide',
          'slider',
          ['ground', frame(v(0, 0), v(1, 0, 0), v(0, 1, 0))],
          ['block', frame(v(0, 0), v(1, 0, 0), v(0, 1, 0))],
          [s]
        ),
        joint(
          'pin',
          'revolute',
          ['rod', frame(v(l, 0))],
          ['block', frame(v(0, 0))],
          [-rodDeg]
        )
      ],
      positions: [],
      studies: []
    };
    return set;
  }
  const slide = (r: number, l: number, thetaDeg: number, root: 1 | -1) => {
    const t = thetaDeg * DEG;
    const disc = l * l - (r * Math.sin(t)) ** 2;
    return disc < 0 ? null : r * Math.cos(t) + root * Math.sqrt(disc);
  };

  for (const root of [1, -1] as const) {
    it(`follows the ${root > 0 ? '+' : '−'} root through a full turn`, () => {
      const start = sliderCrank(30, 80, 0, root);
      const { results } = sweep(start, 'crank', range(0, 360, 6));
      let witness: number | null | undefined;
      for (const { value, result } of results) {
        if (!result.ok) throw new Error(result.diagnostic.message);
        const expected = slide(30, 80, value, root) as number;
        // Driven value and joint point, compared independently.
        expect(
          Math.abs((result.values.get('slide')?.[0] ?? NaN) - expected)
        ).toBeLessThanOrEqual(ORACLE_MM);
        expectNear(
          worldPoint(start, result.values, 'rod', v(80, 0)),
          v(expected, 0),
          ORACLE_MM
        );
        witness ??= result.blocks[0]?.witness;
        expect(result.blocks[0]?.witness).toBe(witness);
      }
      expect(results).toHaveLength(60);
    });
  }

  it('stops at the zero-discriminant boundary and refuses an unreachable input', () => {
    // r = 30 > l = 20: the crank reaches only |sin θ| ≤ l / r.
    const bound = Math.asin(20 / 30) / DEG;
    const start = sliderCrank(30, 20, 0, 1);
    const { results } = sweep(start, 'crank', range(0, 60, 2));
    const last = results[results.length - 1];
    if (!last || last.result.ok) throw new Error('expected a stop');
    expect(last.result.diagnostic.code).toBe('loop:singular');
    const theta = last.result.reached?.get('crank')?.[0] ?? NaN;
    expect(theta).toBeLessThanOrEqual(bound);
    expect(theta).toBeGreaterThan(bound - 0.05);
    const expected = slide(30, 20, theta, 1) as number;
    expect(
      Math.abs((last.result.reached?.get('slide')?.[0] ?? NaN) - expected)
    ).toBeLessThanOrEqual(ORACLE_MM * 10);

    const typed = solveAssemblyLoops(start, {
      driver: { jointId: 'crank', dof: 0, value: 60 },
      maxSteps: 64
    });
    expect(typed.ok).toBe(false);
  });
});

describe('units and scale', () => {
  const grashof = [20, 70, 50, 60] as const;
  const targets = range(0, 90, 5);
  const reference = sweep(fourBar(...grashof, 0, 1).set, 'crank', targets);

  for (const [label, scale, millimetresPerUnit] of [
    ['inch document', 1 / UNIT_TO_MM.inch, UNIT_TO_MM.inch],
    ['metre document', 1 / UNIT_TO_MM.m, UNIT_TO_MM.m],
    ['long links (mm)', 1000, 1],
    ['short links (mm)', 0.01, 1]
  ] as const) {
    it(`matches the millimetre solve for ${label}`, () => {
      const links = grashof.map((x) => x * scale) as unknown as typeof grashof;
      const start = fourBar(...links, 0, 1);
      const { results } = sweep(start.set, 'crank', targets, {
        millimetresPerUnit
      });
      expect(results).toHaveLength(reference.results.length);
      results.forEach(({ value, result }, index) => {
        const ref = reference.results[index]?.result;
        if (!result.ok || !ref?.ok) throw new Error('refused');
        // Angles do not depend on the length unit.
        for (const id of ['coupler', 'rocker', 'tie'])
          expect(
            Math.abs(
              (result.values.get(id)?.[0] ?? NaN) -
                (ref.values.get(id)?.[0] ?? NaN)
            )
          ).toBeLessThanOrEqual(1e-4);
        expectClosed(start.set, result.values, ['tie'], millimetresPerUnit);
        const oracle = fourBarOracle(...links, value, 1);
        expectNear(
          worldPoint(start.set, result.values, 'coupler', v(links[1], 0)),
          oracle?.P as Vector3,
          // The oracle tolerance in this document's unit (and per scale).
          (ORACLE_MM / millimetresPerUnit) * Math.max(1, scale)
        );
      });
    });
  }
});

describe('refusals', () => {
  const grashof = [20, 70, 50, 60] as const;

  it('refuses joint kinds outside the planar slice', () => {
    const start = fourBar(...grashof, 10, 1);
    const balled: AssemblySet = {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'coupler'
          ? {
              ...j,
              kind: 'ball',
              values: [j.values[0] ?? 0, 0, 0],
              limits: [null, null, null]
            }
          : j
      )
    };
    const result = solveAssemblyLoops(balled);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:unsupported');
    expect(result.diagnostic.message).toMatch(/ball/);
  });

  it('refuses axes that are not parallel', () => {
    const start = fourBar(...grashof, 10, 1);
    const tilted: AssemblySet = {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'rocker'
          ? {
              ...j,
              parent: {
                ...j.parent,
                frame: frame(
                  v(60, 0),
                  v(0, Math.sin(0.01), Math.cos(0.01)),
                  v(1, 0, 0)
                )
              }
            }
          : j
      )
    };
    const result = solveAssemblyLoops(tilted);
    expect(result.ok ? null : result.diagnostic.code).toBe('loop:unsupported');
  });

  it('refuses a ground-induced closure', () => {
    // Two grounds: crank on one, rocker on the other.
    const start = fourBar(...grashof, 10, 1);
    const split: AssemblySet = {
      ...start.set,
      components: [...start.set.components, component('ground2', true)],
      joints: start.set.joints.map((j) =>
        j.id === 'rocker'
          ? { ...j, parent: { ...j.parent, componentId: 'ground2' } }
          : j
      )
    };
    const result = solveAssemblyLoops(split);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:unsupported');
    expect(result.diagnostic.message).toMatch(/two grounded parts/);
  });

  it('reports a closed triangle as locked and refuses to drive it', () => {
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('b')],
      joints: [
        // An equilateral triangle on a 30 mm base, seeded 2° open.
        joint(
          'ga',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [60]
        ),
        joint(
          'ab',
          'revolute',
          ['a', frame(v(30, 0))],
          ['b', frame(v(0, 0))],
          [-118]
        ),
        joint(
          'bg',
          'revolute',
          ['b', frame(v(30, 0))],
          ['ground', frame(v(30, 0))],
          [60]
        )
      ],
      positions: [],
      studies: []
    };
    // It closes from the open seed, then refuses to move.
    const closed = solveAssemblyLoops(set);
    if (!closed.ok) throw new Error(closed.diagnostic.message);
    expect(closed.blocks[0]?.mobility).toBe(0);
    const driven = solveAssemblyLoops(withValues(set, closed.values), {
      driver: { jointId: 'ga', dof: 0, value: 10 }
    });
    if (driven.ok) throw new Error('expected a refusal');
    expect(driven.diagnostic.code).toBe('loop:locked');
    expect(driven.diagnostic.mobility).toBe(0);
  });

  it('leaves a document without loops alone', () => {
    const set: AssemblySet = {
      components: [component('ground', true), component('a')],
      joints: [
        joint(
          'ga',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [0]
        )
      ],
      positions: [],
      studies: []
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'ga', dof: 0, value: 30 }
    });
    expect(result.ok && result.values.get('ga')).toEqual([30]);
    expect(result.ok && result.blocks).toEqual([]);
  });
});

/**
 * AS09 slice 3: a one-stage scissor lift, the first block with more than one
 * closure. Two links of length L cross at their midpoints. Link A turns on a
 * pin at the base's left end and carries a block that slides along the top;
 * link B rides a block that slides along the base and turns on a pin at the
 * top's left end. Six parts, seven joints, two closures (`center`, `footA`),
 * one degree of freedom. Oracle, read from the tree solve's poses: with the
 * end pivots P0 (base pin), R0 (base slide), Q0 (top pin) and Q1 (top
 * slide), the lift height h = Q0.y − P0.y and span s = R0.x − P0.x satisfy
 * h² + s² = L², both slides travel the same s, both centre pivots sit at
 * (s/2, h/2), and the top stays level. Lengths in the document unit.
 */
describe('one-stage scissor lift against height² + span² = link²', () => {
  /** Lift at link angle φ (deg) above the base; negative φ lifts below it. */
  function scissor(L: number, phiDeg: number): AssemblySet {
    const s = L * Math.cos(phiDeg * DEG);
    const slideFrame = (origin: Vector3) =>
      frame(origin, v(1, 0, 0), v(0, 1, 0));
    return {
      components: [
        component('base', true),
        component('linkA'),
        component('slideBase'),
        component('linkB'),
        component('top'),
        component('slideTop')
      ],
      joints: [
        joint(
          'pinA',
          'revolute',
          ['base', frame(v(0, 0))],
          ['linkA', frame(v(0, 0))],
          [phiDeg]
        ),
        joint(
          'slideB',
          'slider',
          ['base', slideFrame(v(0, 0))],
          ['slideBase', slideFrame(v(0, 0))],
          [s]
        ),
        joint(
          'footB',
          'revolute',
          ['slideBase', frame(v(0, 0))],
          ['linkB', frame(v(0, 0))],
          [180 - phiDeg]
        ),
        joint(
          'center',
          'revolute',
          ['linkA', frame(v(L / 2, 0))],
          ['linkB', frame(v(L / 2, 0))],
          [180 - 2 * phiDeg]
        ),
        joint(
          'pinTop',
          'revolute',
          ['linkB', frame(v(L, 0))],
          ['top', frame(v(0, 0))],
          [phiDeg - 180]
        ),
        joint(
          'slideT',
          'slider',
          ['top', slideFrame(v(0, 0))],
          ['slideTop', slideFrame(v(0, 0))],
          [s]
        ),
        joint(
          'footA',
          'revolute',
          ['linkA', frame(v(L, 0))],
          ['slideTop', frame(v(0, 0))],
          [-phiDeg]
        )
      ],
      positions: [],
      studies: []
    };
  }

  /** Checks the oracle at a pose; returns height and span. */
  function expectScissor(
    set: AssemblySet,
    values: ReadonlyMap<string, readonly number[]>,
    L: number,
    tolerance = ORACLE_MM
  ) {
    expectClosed(set, values, ['center', 'footA']);
    const P0 = worldPoint(set, values, 'base', v(0, 0));
    const R0 = worldPoint(set, values, 'slideBase', v(0, 0));
    const Q0 = worldPoint(set, values, 'top', v(0, 0));
    const Q1 = worldPoint(set, values, 'slideTop', v(0, 0));
    const h = Q0.y - P0.y;
    const s = R0.x - P0.x;
    // height² + span² = L², at the end pivots.
    expect(Math.abs(Math.hypot(h, s) - L)).toBeLessThanOrEqual(tolerance);
    // Both slides agree, and each end pivot is where its link ends.
    expect(
      Math.abs((values.get('slideB')?.[0] ?? NaN) - s)
    ).toBeLessThanOrEqual(tolerance);
    expect(
      Math.abs((values.get('slideT')?.[0] ?? NaN) - s)
    ).toBeLessThanOrEqual(tolerance);
    expectNear(worldPoint(set, values, 'linkA', v(L, 0)), Q1, tolerance);
    expectNear(worldPoint(set, values, 'linkB', v(L, 0)), Q0, tolerance);
    expectNear(Q1, v(P0.x + s, h), tolerance);
    // Both centre pivots meet at (s/2, h/2).
    expectNear(
      worldPoint(set, values, 'linkA', v(L / 2, 0)),
      v(s / 2, h / 2),
      tolerance
    );
    expectNear(
      worldPoint(set, values, 'linkB', v(L / 2, 0)),
      v(s / 2, h / 2),
      tolerance
    );
    // The top stays level.
    const topX = worldPoint(set, values, 'top', v(1, 0));
    expect(Math.abs(topX.y - Q0.y)).toBeLessThanOrEqual(tolerance);
    return { h, s };
  }

  it('groups both closures into one block with one degree of freedom', () => {
    const set = scissor(100, 40);
    const result = solveAssemblyLoops(set);
    if (!result.ok) throw new Error(result.diagnostic.message);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.closures).toEqual(['center', 'footA']);
    expect(result.blocks[0]?.joints).toHaveLength(7);
    expect(result.blocks[0]?.mobility).toBe(1);
    expect(result.closed).toBe(true);
    expectScissor(set, result.values, 100);
  });

  for (const L of [100, 7.5]) {
    it(`lifts from the base slide over its whole travel, raised or lowered (L = ${L})`, () => {
      // Driven from the base slide, flat (s = L) is a fold between two
      // assembly modes: the lift above the base and the lift below it.
      const branchWitness = new Map<number, number | null | undefined>();
      for (const branch of [1, -1] as const) {
        const start = scissor(L, branch * 20);
        // Span from 0.94 L down to 0.1 L: the lift opens from 20° to 84°.
        const spans = range(0, 42, 1).map(
          (i) =>
            L * Math.cos(20 * DEG) -
            (i * (L * Math.cos(20 * DEG) - 0.1 * L)) / 42
        );
        const { results } = sweep(start, 'slideB', spans);
        let witness: number | null | undefined;
        let last = 0;
        for (const { value, result } of results) {
          if (!result.ok) throw new Error(result.diagnostic.message);
          const { h, s } = expectScissor(start, result.values, L);
          expect(Math.abs(s - value)).toBeLessThanOrEqual(ORACLE_MM);
          // Oracle height from the span alone, on the starting side.
          expect(
            Math.abs(h - branch * Math.sqrt(L * L - value * value))
          ).toBeLessThanOrEqual(ORACLE_MM);
          expect(Math.abs(h)).toBeGreaterThan(last);
          last = Math.abs(h);
          witness ??= result.blocks[0]?.witness;
          expect(result.blocks[0]?.witness).toBe(witness);
        }
        expect(results).toHaveLength(42);
        branchWitness.set(branch, witness);
      }
      // The two modes carry opposite witnesses.
      expect(branchWitness.get(1)).not.toBeNull();
      expect(branchWitness.get(-1)).toBe(-(branchWitness.get(1) as number));
    });
  }

  it('drives the lift from its pin, raised or lowered', () => {
    for (const branch of [1, -1] as const) {
      const start = scissor(100, branch * 30);
      const { results } = sweep(
        start,
        'pinA',
        range(0, 50, 2).map((d) => branch * (30 + d))
      );
      const witnesses = new Set<number | null | undefined>();
      for (const { value, result } of results) {
        if (!result.ok) throw new Error(result.diagnostic.message);
        const { h, s } = expectScissor(start, result.values, 100);
        expect(Math.abs(h - 100 * Math.sin(value * DEG))).toBeLessThanOrEqual(
          ORACLE_MM
        );
        expect(Math.abs(s - 100 * Math.cos(value * DEG))).toBeLessThanOrEqual(
          ORACLE_MM
        );
        expect(Math.sign(h)).toBe(branch);
        witnesses.add(result.blocks[0]?.witness);
      }
      expect(results).toHaveLength(25);
      expect(witnesses.size).toBe(1);
    }
  });

  it('stops short of flat when the slide is pushed past the links’ reach', () => {
    const L = 100;
    const start = scissor(L, 30);
    // Span past L: h² = L² − s² < 0, out of reach. The lift folds flat at
    // s = L, a singular pose; it must stop on its own side, never flip.
    const { results } = sweep(start, 'slideB', [90, 95, 99, 110]);
    const last = results.at(-1);
    if (!last || last.result.ok) throw new Error('expected a stop');
    expect(last.result.diagnostic.code).toBe('loop:singular');
    const held = last.result.reached;
    if (!held) throw new Error('expected a held pose');
    const { h, s } = expectScissor(start, held, L);
    expect(h).toBeGreaterThan(0);
    expect(s).toBeLessThan(L);
    expect(s).toBeGreaterThan(99);
    // A typed request past reach takes the whole budget and still refuses.
    const typed = solveAssemblyLoops(start, {
      driver: { jointId: 'slideB', dof: 0, value: 120 },
      maxSteps: 64
    });
    if (typed.ok) throw new Error('expected a refusal');
    expect(['loop:singular', 'loop:budget']).toContain(typed.diagnostic.code);
    // Reversing from the stop recovers on the same side, without a new
    // gesture. Steps are short near the fold, so one sample asking for a
    // long way back moves part of it and says it ran out of steps (not
    // that it cannot pass); the next samples carry on.
    const heldSet = withValues(start, held);
    const back = solveAssemblyLoops(heldSet, {
      driver: { jointId: 'slideB', dof: 0, value: 80 }
    });
    if (back.ok) throw new Error('expected a partial step back');
    expect(back.diagnostic.code).toBe('loop:budget');
    const partial = back.reached;
    if (!partial) throw new Error('expected movement');
    expect(expectScissor(start, partial, L).s).toBeLessThan(s - 1);
    const { results: away } = sweep(
      withValues(start, partial),
      'slideB',
      [90, 85, 80]
    );
    const end = away.at(-1)?.result;
    if (!end?.ok) throw new Error('expected to recover');
    const after = expectScissor(start, end.values, L);
    expect(after.h).toBeGreaterThan(0);
    expect(Math.abs(after.h - Math.sqrt(L * L - 80 * 80))).toBeLessThanOrEqual(
      ORACLE_MM
    );
  });

  // Review regressions (scissor piece, gpt-6.2-sol).

  it('stops at zero span instead of jumping over it from the pin', () => {
    // At φ = 90° both links line up and two passive directions lose rank
    // together, so the passive determinant keeps its sign across it.
    const start = scissor(100, 89);
    const result = solveAssemblyLoops(start, {
      driver: { jointId: 'pinA', dof: 0, value: 91 }
    });
    if (result.ok) throw new Error('expected a stop before zero span');
    expect(result.diagnostic.code).toBe('loop:singular');
    const held = result.reached;
    if (held) {
      const { s } = expectScissor(start, held, 100);
      expect(s).toBeGreaterThan(0);
      expect(held.get('pinA')?.[0]).toBeLessThan(90);
    }
    // Typed, with the whole budget: refused, nothing changes.
    const typed = solveAssemblyLoops(start, {
      driver: { jointId: 'pinA', dof: 0, value: 91 },
      maxSteps: 64
    });
    expect(typed.ok).toBe(false);
  });

  it('refuses to drive a lift saved at zero span', () => {
    const start = scissor(100, 90);
    for (const [jointId, value] of [
      ['pinA', 80],
      ['slideB', 10]
    ] as const) {
      const result = solveAssemblyLoops(start, {
        driver: { jointId, dof: 0, value }
      });
      if (result.ok) throw new Error(`expected ${jointId} to be refused`);
      expect(result.reached).toBeNull();
      expect(['loop:driver-unavailable', 'loop:singular']).toContain(
        result.diagnostic.code
      );
    }
  });

  it('turns from the pin through flat, raised to lowered, on one branch', () => {
    // From the pin, flat is not a fold: the passive motion stays regular.
    const start = scissor(100, 5);
    const { results } = sweep(start, 'pinA', range(5, -5, -1));
    const witnesses = new Set<number | null | undefined>();
    for (const { value, result } of results) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      const { h } = expectScissor(start, result.values, 100);
      expect(Math.abs(h - 100 * Math.sin(value * DEG))).toBeLessThanOrEqual(
        ORACLE_MM
      );
      witnesses.add(result.blocks[0]?.witness);
    }
    expect(results).toHaveLength(10);
    expect(witnesses.size).toBe(1);
  });

  it('names a passive limit reached near flat rather than calling it a fold', () => {
    const base = scissor(100, 5);
    const set: AssemblySet = {
      ...base,
      joints: base.joints.map((j) =>
        j.id === 'slideT' ? { ...j, limits: [{ min: 0, max: 99.7 }] } : j
      )
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'slideB', dof: 0, value: 99.9 }
    });
    if (result.ok) throw new Error('expected the limit to stop it');
    expect(result.diagnostic.code).toBe('loop:over-constrained');
    expect(result.diagnostic.bound).toEqual({
      jointId: 'slideT',
      dof: 0,
      side: 'max'
    });
    const held = result.reached;
    if (!held) throw new Error('expected movement');
    // With a passive coordinate on its limit the corrector cannot polish
    // past the acceptance target, so the oracle is held to that (0.001 mm).
    const { h, s } = expectScissor(
      set,
      held,
      100,
      LOOP_CLOSURE_LINEAR_TOLERANCE_MM
    );
    expect(h).toBeGreaterThan(0);
    // The top slide rests on its limit; the base slide agrees with it to
    // the acceptance target.
    expect(held.get('slideT')?.[0]).toBeLessThanOrEqual(99.7);
    expect(Math.abs(s - 99.7)).toBeLessThanOrEqual(
      LOOP_CLOSURE_LINEAR_TOLERANCE_MM
    );
  });

  it('refuses to drive a lift seeded flat', () => {
    const start = scissor(100, 0);
    const result = solveAssemblyLoops(start, {
      driver: { jointId: 'slideB', dof: 0, value: 90 }
    });
    if (result.ok) throw new Error('expected a refusal');
    expect(['loop:driver-unavailable', 'loop:singular']).toContain(
      result.diagnostic.code
    );
    expect(result.reached).toBeNull();
  });

  it('closes a slightly open lift on its own side, in inches and metres', () => {
    for (const unit of ['inch', 'm'] as const) {
      const mmPerUnit = UNIT_TO_MM[unit];
      const L = 100 / mmPerUnit;
      const set = scissor(L, 35);
      // Open the top slide by 0.05 mm.
      const open = withValues(
        set,
        new Map([['slideT', [L * Math.cos(35 * DEG) + 0.05 / mmPerUnit]]])
      );
      const result = solveAssemblyLoops(open, {
        millimetresPerUnit: mmPerUnit,
        driver: { jointId: 'slideB', dof: 0, value: L * Math.cos(45 * DEG) }
      });
      if (!result.ok) throw new Error(result.diagnostic.message);
      expectClosed(open, result.values, ['center', 'footA'], mmPerUnit);
      const { h } = expectScissor(
        open,
        result.values,
        L,
        ORACLE_MM / mmPerUnit
      );
      expect(Math.abs(h - L * Math.sin(45 * DEG))).toBeLessThanOrEqual(
        ORACLE_MM / mmPerUnit
      );
    }
  });
});

describe('dependent, conflicting and locked loops (AS09 slice 3)', () => {
  /**
   * Slice 3 claims no redundancy: no `redundant` list, no `loop:redundant`
   * diagnostic. A closure whose equations repeat the rest's is listed as
   * dependent only.
   */
  function expectNoRedundancy(
    block: { diagnostic: { code: string } | null } | undefined
  ) {
    expect(block).toBeDefined();
    expect(block).not.toHaveProperty('redundant');
  }

  /**
   * A double parallelogram: three 40 mm cranks pivoted on ground at x = 0,
   * 30 and 60 mm (the third at `third.pivot` when given) carry one bar at
   * the same offsets. Every crank stands at θ; the bar translates without
   * turning. `third.length` changes the third crank (its pivot then moves
   * so that it still reaches the bar at θ).
   */
  function doubleParallelogram(
    thetaDeg: number,
    third: { length?: number; pivot?: Vector3 } = {}
  ): AssemblySet {
    const L3 = third.length ?? 40;
    const t = thetaDeg * DEG;
    const tip = v(60 + 40 * Math.cos(t), 40 * Math.sin(t));
    const pivot =
      third.pivot ?? v(tip.x - L3 * Math.cos(t), tip.y - L3 * Math.sin(t));
    return {
      components: [
        component('ground', true),
        component('c1'),
        component('c2'),
        component('c3'),
        component('bar')
      ],
      joints: [
        joint(
          'p1',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['c1', frame(v(0, 0))],
          [thetaDeg]
        ),
        joint(
          't1',
          'revolute',
          ['c1', frame(v(40, 0))],
          ['bar', frame(v(0, 0))],
          [-thetaDeg]
        ),
        joint(
          'p2',
          'revolute',
          ['ground', frame(v(30, 0))],
          ['c2', frame(v(0, 0))],
          [thetaDeg]
        ),
        joint(
          't2',
          'revolute',
          ['c2', frame(v(40, 0))],
          ['bar', frame(v(30, 0))],
          [-thetaDeg]
        ),
        joint(
          'p3',
          'revolute',
          ['ground', frame(pivot)],
          ['c3', frame(v(0, 0))],
          [thetaDeg]
        ),
        joint(
          't3',
          'revolute',
          ['c3', frame(v(L3, 0))],
          ['bar', frame(v(60, 0))],
          [-thetaDeg]
        )
      ],
      positions: [],
      studies: []
    };
  }

  /** The bar at crank angle θ: its origin, and a level x axis. */
  function expectBar(
    set: AssemblySet,
    values: ReadonlyMap<string, readonly number[]>,
    thetaDeg: number
  ) {
    expectClosed(set, values, ['t2', 't3']);
    const t = thetaDeg * DEG;
    const origin = worldPoint(set, values, 'bar', v(0, 0));
    expectNear(origin, v(40 * Math.cos(t), 40 * Math.sin(t)), ORACLE_MM);
    const along = worldPoint(set, values, 'bar', v(60, 0));
    expectNear(along, v(origin.x + 60, origin.y), ORACLE_MM);
    for (const id of ['p1', 'p2', 'p3'])
      expect(
        Math.abs((values.get(id)?.[0] ?? NaN) - thetaDeg)
      ).toBeLessThanOrEqual(1e-6);
  }

  it('calls a double parallelogram dependent: no exact repeat, and still drives it', () => {
    const set = doubleParallelogram(60);
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    const block = status.blocks[0];
    expect(block?.closed).toBe(true);
    expect(block?.mobility).toBe(1);
    expectNoRedundancy(block);
    expect(block?.dependent).toEqual(['t2', 't3']);
    expect(block?.diagnostic).toBeNull();
    // Reported, not refused: the crank still drives the whole bar.
    const { set: moved, results } = sweep(set, 'p1', range(60, 120, 10));
    expect(results).toHaveLength(6);
    for (const { value, result } of results) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      expectBar(set, result.values, value);
      expectNoRedundancy(result.blocks[0]);
    }
    expect(moved.joints.find((j) => j.id === 'p1')?.values[0]).toBeCloseTo(
      120,
      12
    );
  });

  it('calls a crank that only fits at this pose dependent, not redundant', () => {
    // A 30 mm third crank parallel to the others at 60°: its rows depend on
    // the rest there (the circles touch), but moving the bar opens it.
    const set = doubleParallelogram(60, { length: 30 });
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    const block = status.blocks[0];
    expect(block?.closed).toBe(true);
    expectNoRedundancy(block);
    expect(block?.dependent).toEqual(['t2', 't3']);
    expect(block?.diagnostic).toBeNull();
  });

  it('does not call a rigid extra crank redundant: the loop locks', () => {
    // The third crank's pivot moved 10 mm along ground: a five-bar with
    // no motion left once it closes.
    const set = doubleParallelogram(60, { pivot: v(70, 0) });
    const closed = solveAssemblyLoops(set);
    if (!closed.ok) throw new Error(closed.diagnostic.message);
    const block = closed.blocks[0];
    expect(block?.mobility).toBe(0);
    expectNoRedundancy(block);
    expect(block?.dependent).toEqual([]);
    expectClosed(set, closed.values, ['t2', 't3']);
    const driven = solveAssemblyLoops(withValues(set, closed.values), {
      driver: { jointId: 'p1', dof: 0, value: 70 }
    });
    if (driven.ok) throw new Error('expected a refusal');
    expect(driven.diagnostic.code).toBe('loop:locked');
    expect(driven.reached).toBeNull();
  });

  it('lists two coincident pins as dependent, claiming no redundancy (issue #2811)', () => {
    // Six sliders X, Y, X, Y, X, Y close to ground through two coincident
    // pins held at 0°: either pin repeats the other. A saved document
    // cannot hold two joints on the same two parts, and slice 3 claims no
    // redundancy: both are listed as dependent, and the loop still drives.
    const along = (z: Vector3) => (origin: Vector3) =>
      frame(origin, z, z.x === 1 ? v(0, 1, 0) : v(1, 0, 0));
    const x = along(v(1, 0, 0));
    const y = along(v(0, 1, 0));
    const ids = ['ground', 'a', 'b', 'c', 'd', 'e', 'f'];
    const slides: [string, (o: Vector3) => AssemblyFrame, number][] = [
      ['x1', x, 10],
      ['y1', y, 20],
      ['x2', x, -10],
      ['y2', y, -20],
      ['x3', x, 0],
      ['y3', y, 0]
    ];
    const pin = (id: string): AssemblyJoint => ({
      ...joint(
        id,
        'revolute',
        ['f', frame(v(0, 0))],
        ['ground', frame(v(0, 0))],
        [0]
      ),
      limits: [{ min: 0, max: 0 }]
    });
    const set: AssemblySet = {
      components: ids.map((id, i) => component(id, i === 0)),
      joints: [
        ...slides.map(([id, f, value], i) =>
          joint(
            id,
            'slider',
            [ids[i] as string, f(v(0, 0))],
            [ids[i + 1] as string, f(v(0, 0))],
            [value]
          )
        ),
        pin('pinA'),
        pin('pinB')
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toEqual(['pinA', 'pinB']);
    const driven = solveAssemblyLoops(set, {
      driver: { jointId: 'x1', dof: 0, value: 10.1 }
    });
    if (!driven.ok) throw new Error(driven.diagnostic.message);
    expectClosed(set, driven.values, ['pinA', 'pinB']);
    expect(driven.values.get('x1')?.[0]).toBe(10.1);
    expectNoRedundancy(driven.blocks[0]);
    expect(driven.blocks[0]?.dependent).toEqual(['pinA', 'pinB']);
  });

  it('keeps a closed triangle locked, not redundant', () => {
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('b')],
      joints: [
        joint(
          'ga',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [60]
        ),
        joint(
          'ab',
          'revolute',
          ['a', frame(v(30, 0))],
          ['b', frame(v(0, 0))],
          [-120]
        ),
        joint(
          'bg',
          'revolute',
          ['b', frame(v(30, 0))],
          ['ground', frame(v(30, 0))],
          [60]
        )
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expect(status.blocks[0]?.mobility).toBe(0);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.diagnostic).toBeNull();
  });

  /** The Grashof crank-rocker's rocker travel (deg), from the oracle. */
  function rockerTravel(branch: 1 | -1) {
    let min = Infinity;
    let max = -Infinity;
    for (let theta = 0; theta < 360; theta += 0.25) {
      const o = fourBarOracle(20, 70, 50, 60, theta, branch);
      if (!o) throw new Error('Grashof crank out of reach');
      const rocker = angle(v(o.P.x - 60, o.P.y));
      min = Math.min(min, rocker);
      max = Math.max(max, rocker);
    }
    return { min, max };
  }

  /** The Grashof 20/70/50/60 mm four-bar at `theta` with a rocker limit. */
  function limitedRocker(
    theta: number,
    limit: { min: number; max: number },
    options: { rockerZ?: number } = {}
  ): AssemblySet {
    const start = fourBar(20, 70, 50, 60, theta, 1, options);
    return {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'rocker' ? { ...j, limits: [limit] } : j
      )
    };
  }

  it('names a rocker limit the loop would close past, without claiming a conflict', () => {
    const travel = rockerTravel(1);
    // A limit wholly above the rocker's travel.
    const set = limitedRocker(30, {
      min: travel.max + 10,
      max: travel.max + 20
    });
    for (const request of [
      {},
      { maxIterations: 0 },
      { driver: { jointId: 'crank', dof: 0, value: 45 } }
    ]) {
      const result = solveAssemblyLoops(set, request);
      if (result.ok) throw new Error('expected a refusal');
      // A local correction proves nothing about the rest of the travel.
      expect(result.diagnostic.code).toBe('loop:no-closure');
      expect(result.diagnostic.bound).toEqual({
        jointId: 'rocker',
        dof: 0,
        side: 'min'
      });
      expect(result.diagnostic.message).toMatch(
        /does not close from its saved values\. Past the lower limit of rocker it would close nearby/
      );
      expect(result.reached).toBeNull();
      expect(result.blocks[0]?.closed).toBe(false);
    }
  });

  it('does not call a reachable rocker range a conflict (review)', () => {
    // Review finding: rocker limited to 76–81° and seeded at a 30° crank.
    // The seed does not close within the limit, but a 0° crank puts the
    // rocker at about 78.46°, inside it: no conflict.
    const set = limitedRocker(30, { min: 76, max: 81 });
    const inside = fourBar(20, 70, 50, 60, 0, 1).set.joints.find(
      (j) => j.id === 'rocker'
    )?.values[0] as number;
    expect(inside).toBeGreaterThan(76);
    expect(inside).toBeLessThan(81);
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (status.ok) throw new Error('expected an open loop');
    expect(status.diagnostic.code).toBe('loop:no-closure');
    expect(status.diagnostic.message).toMatch(/would close nearby/);
    expect(status.diagnostic.message).not.toMatch(/cannot close/);
    // Seeded at that 0° pose, the same limits close.
    const closed = solveAssemblyLoops(limitedRocker(0, { min: 76, max: 81 }), {
      maxIterations: 0
    });
    expect(closed.ok).toBe(true);
  });

  it('names no limit when freeing it still leaves the loop open in 3D (review)', () => {
    // Review finding: the rocker pivot 5 mm out of plane, with a rocker
    // limit the planar retry would pass. Freed, it still leaves the 5 mm gap.
    const rocker = fourBar(20, 70, 50, 60, 30, 1).set.joints.find(
      (j) => j.id === 'rocker'
    )?.values[0] as number;
    const set = limitedRocker(
      30,
      { min: rocker + 5, max: rocker + 15 },
      { rockerZ: 5 }
    );
    for (const request of [{}, { maxIterations: 0 }]) {
      const result = solveAssemblyLoops(set, request);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.diagnostic.code).toBe('loop:no-closure');
      expect(result.diagnostic.bound).toBeUndefined();
      expect(result.diagnostic.message).toBe(
        'This loop does not close from its saved values.'
      );
    }
  });

  it('names both pins of a four-bar pinned where it does not close', () => {
    const start = fourBar(20, 70, 50, 60, 30, 1);
    const at60 = fourBar(20, 70, 50, 60, 60, 1).set.joints.find(
      (j) => j.id === 'rocker'
    )?.values[0] as number;
    const set: AssemblySet = {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'crank'
          ? { ...j, limits: [{ min: 30, max: 30 }] }
          : j.id === 'rocker'
            ? { ...j, values: [at60], limits: [{ min: at60, max: at60 }] }
            : j
      )
    };
    const result = solveAssemblyLoops(set);
    if (result.ok) throw new Error('expected a refusal');
    // The coupler and tie still move: no proof the pins conflict.
    expect(result.diagnostic.code).toBe('loop:no-closure');
    expect(result.diagnostic.bound).toBeUndefined();
    expect(result.diagnostic.message).toMatch(
      /Freeing any one of crank or rocker would let it close nearby/
    );
    // Pinning only the rocker there is no conflict: the crank finds it.
    const one: AssemblySet = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'crank' ? { ...j, limits: [null] } : j
      )
    };
    const closed = solveAssemblyLoops(one);
    if (!closed.ok) throw new Error(closed.diagnostic.message);
    expectClosed(one, closed.values, ['tie']);
  });

  it('calls a fully pinned triangle that does not close over-constrained, naming the pin', () => {
    // Every joint pinned, one 10° off: nothing can move, so the pins
    // conflict, and only freeing bg closes it.
    const pinnedAt = (id: string, value: number): AssemblyJoint => ({
      ...joint(
        id,
        'revolute',
        id === 'ga'
          ? ['ground', frame(v(0, 0))]
          : id === 'ab'
            ? ['a', frame(v(30, 0))]
            : ['b', frame(v(30, 0))],
        id === 'ga'
          ? ['a', frame(v(0, 0))]
          : id === 'ab'
            ? ['b', frame(v(0, 0))]
            : ['ground', frame(v(30, 0))],
        [value]
      ),
      limits: [{ min: value, max: value }]
    });
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('b')],
      joints: [pinnedAt('ga', 60), pinnedAt('ab', -120), pinnedAt('bg', 50)],
      positions: [],
      studies: []
    };
    for (const request of [{}, { maxIterations: 0 }]) {
      const result = solveAssemblyLoops(set, request);
      if (result.ok) throw new Error('expected a refusal');
      expect(result.diagnostic.code).toBe('loop:over-constrained');
      expect(result.diagnostic.bound).toEqual({
        jointId: 'bg',
        dof: 0,
        side: 'max'
      });
      expect(result.diagnostic.message).toMatch(
        /bg is fixed where the rest of the loop cannot meet it/
      );
    }
  });

  it('keeps a loop that no freed limit closes as no-closure', () => {
    // Out of plane by 5 mm: freeing the crank's limit closes nothing.
    const start = fourBar(20, 70, 50, 60, 40, 1, { rockerZ: 5 });
    const set: AssemblySet = {
      ...start.set,
      joints: start.set.joints.map((j) =>
        j.id === 'crank' ? { ...j, limits: [{ min: 30, max: 50 }] } : j
      )
    };
    const result = solveAssemblyLoops(set);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:no-closure');
    expect(result.diagnostic.bound).toBeUndefined();
  });

  it('does not call a crank 0.03 mm short of the parallelogram redundant (review)', () => {
    // Review finding: a 39.97 mm third crank, parallel at 60° and closed
    // there, holds the bar to a slightly different circle. Without it the
    // parallelogram reaches 120°; with it the gap there is about 0.015 mm.
    const set = doubleParallelogram(60, { length: 39.97 });
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toContain('t3');
    expect(status.blocks[0]?.diagnostic).toBeNull();
  });

  it('lists pins repeated on the same axis as dependent only (review)', () => {
    // Review finding: one free part on ground through three identical
    // revolutes at 60°. Each repeats the first.
    const pin = (id: string) =>
      joint(
        id,
        'revolute',
        ['ground', frame(v(0, 0))],
        ['a', frame(v(0, 0))],
        [60]
      );
    const set: AssemblySet = {
      components: [component('ground', true), component('a')],
      joints: [pin('j1'), pin('j2'), pin('j3')],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    const block = status.blocks[0];
    expect(block?.mobility).toBe(1);
    expectNoRedundancy(block);
    expect(block?.dependent).toEqual(['j2', 'j3']);
    const driven = solveAssemblyLoops(set, {
      driver: { jointId: 'j1', dof: 0, value: 75 }
    });
    if (!driven.ok) throw new Error(driven.diagnostic.message);
    for (const id of ['j1', 'j2', 'j3'])
      expect(
        Math.abs((driven.values.get(id)?.[0] ?? NaN) - 75)
      ).toBeLessThanOrEqual(1e-6);
    expectClosed(set, driven.values, ['j2', 'j3']);
  });

  /** Revolutes on one axis between ground and part `a`, with limits. */
  function coaxial(
    pins: [string, number, { min: number; max: number } | null][]
  ): AssemblySet {
    return {
      components: [component('ground', true), component('a')],
      joints: pins.map(([id, value, limit]) => ({
        ...joint(
          id,
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [value]
        ),
        limits: [limit]
      })),
      positions: [],
      studies: []
    };
  }

  it('claims no redundancy for a pin whose own limit may bind (re-check)', () => {
    // Re-check finding: j3's 0–4.1° limit binds once the others reach 5°;
    // the march stopped short of that endpoint. A limit on a closure's own
    // motions makes it dependent only.
    const set = coaxial([
      ['j1', 0, { min: 0, max: 5 }],
      ['j2', 0, { min: 0, max: 5 }],
      ['j3', 0, { min: 0, max: 4.1 }]
    ]);
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toEqual(['j2', 'j3']);
    expect(status.blocks[0]?.diagnostic).toBeNull();
    // The same proof at another pose of the same assembly: still none.
    const half = coaxial([
      ['j1', 90, null],
      ['j2', 90, null],
      ['j3', 90, { min: 0, max: 180 }]
    ]);
    for (const at of [90, 150]) {
      const shown = solveAssemblyLoops(half, {
        maxIterations: 0,
        values: new Map([
          ['j1', [at]],
          ['j2', [at]],
          ['j3', [at]]
        ])
      });
      if (!shown.ok) throw new Error(shown.diagnostic.message);
      expectNoRedundancy(shown.blocks[0]);
      expect(shown.blocks[0]?.dependent).toEqual(['j2', 'j3']);
    }
  });

  it('keeps a limited pin dependent with a part built or left out (re-check)', () => {
    // Re-check finding: j2 (±20°) reaches part a through part m. With m
    // built, j2 keeps j3 (±30°) from binding; with m stale, j3 limits the
    // part to ±30°. A proof kept from the first solve must not carry over.
    const pin = (
      id: string,
      parent: string,
      limit: { min: number; max: number } | null
    ): AssemblyJoint => ({
      ...joint(
        id,
        'revolute',
        [parent, frame(v(0, 0))],
        ['a', frame(v(0, 0))],
        [0]
      ),
      limits: [limit]
    });
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('m')],
      joints: [
        pin('j1', 'ground', null),
        joint(
          'jm',
          'rigid',
          ['ground', frame(v(0, 0))],
          ['m', frame(v(0, 0))],
          []
        ),
        pin('j2', 'm', { min: -20, max: 20 }),
        pin('j3', 'ground', { min: -30, max: 30 }),
        pin('j4', 'ground', null)
      ],
      positions: [],
      studies: []
    };
    for (const staleComponents of [undefined, new Set(['m'])]) {
      const status = solveAssemblyLoops(set, {
        maxIterations: 0,
        ...(staleComponents ? { staleComponents } : {})
      });
      if (!status.ok) throw new Error(status.diagnostic.message);
      const block = status.blocks.find((b) => b.closures.includes('j3'));
      expectNoRedundancy(block);
      expect(block?.dependent).toContain('j3');
    }
  });

  it('does not call a slider tilted inside the planar tolerance redundant (re-check)', () => {
    // Re-check finding: two closing sliders at the origin, one along X and
    // one along (1, 0, 9e-7), both inside the planar qualification. Over
    // 2,100 mm of slide the tilted one opens by about 0.0019 mm in 3D.
    const tilt = 9e-7;
    const norm = Math.hypot(1, tilt);
    const along = (z: Vector3) => (origin: Vector3) =>
      frame(origin, z, v(0, 1, 0));
    const xAxis = along(v(1, 0, 0));
    const tilted = along(v(1 / norm, 0, tilt / norm));
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('b')],
      joints: [
        joint(
          's',
          'slider',
          ['ground', xAxis(v(0, 0))],
          ['a', xAxis(v(0, 0))],
          [0]
        ),
        {
          ...joint(
            'pin',
            'revolute',
            ['a', frame(v(10000, 0))],
            ['b', frame(v(10000, 0))],
            [0]
          ),
          limits: [{ min: 0, max: 0 }]
        },
        joint(
          'c1',
          'slider',
          ['b', xAxis(v(0, 0))],
          ['ground', xAxis(v(0, 0))],
          [0]
        ),
        joint(
          'c2',
          'slider',
          ['b', tilted(v(0, 0))],
          ['ground', tilted(v(0, 0))],
          [0]
        )
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toContain('c2');
  });

  /**
   * The tilted-slider block: a tree slider s ground→a, a pinned revolute
   * a→b at `lever` mm, and closing sliders c1, c2 b→ground tilted out of
   * the plane by `tilts` rad.
   */
  function tiltedSliders(
    lever: number,
    tilts: [number, number],
    limits: {
      s?: { min: number; max: number };
      c1?: { min: number; max: number };
    } = {}
  ): AssemblySet {
    const along = (tilt: number) => {
      const n = Math.hypot(1, tilt);
      return (origin: Vector3) =>
        frame(origin, v(1 / n, 0, tilt / n), v(0, 1, 0));
    };
    const xAxis = along(0);
    const slider = (
      id: string,
      tilt: number,
      limit: { min: number; max: number } | undefined
    ): AssemblyJoint => ({
      ...joint(
        id,
        'slider',
        ['b', along(tilt)(v(0, 0))],
        ['ground', along(tilt)(v(0, 0))],
        [0]
      ),
      limits: [limit ?? null]
    });
    return {
      components: [component('ground', true), component('a'), component('b')],
      joints: [
        {
          ...joint(
            's',
            'slider',
            ['ground', xAxis(v(0, 0))],
            ['a', xAxis(v(0, 0))],
            [0]
          ),
          limits: [limits.s ?? null]
        },
        {
          ...joint(
            'pin',
            'revolute',
            ['a', frame(v(lever, 0))],
            ['b', frame(v(lever, 0))],
            [0]
          ),
          limits: [{ min: 0, max: 0 }]
        },
        slider('c1', tilts[0], limits.c1),
        slider('c2', tilts[1], undefined)
      ],
      positions: [],
      studies: []
    };
  }

  it('keeps a tilted closure dependent where the rest leaves 3D closure (re-check 2)', () => {
    // Re-check 2 finding: at a 40 m lever, c1 tilted 4e-7 rad leaves its 3D
    // tolerance on the first forward step, and the march used to stop there
    // and pass. At 1,500 mm of slide c1 still closes (0.0006 mm) while c2,
    // tilted 9e-7 rad, opens 0.00135 mm. The proof now fails there.
    const set = tiltedSliders(40000, [4e-7, 9e-7], {
      s: { min: -1, max: 10000 },
      c1: { min: -10000, max: 1 }
    });
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toContain('c2');
  });

  it('keeps a tilted slider dependent in every set of left-out parts (re-check 2)', () => {
    // Re-check 2 finding: the scope ["dummy\u0000m"] and ["dummy", "m"]
    // shared the travel proof's cache key. With part m built, a pinned slider jl from m to a
    // holds the block still, so c2 is trivially implied; with m left out
    // the block slides and c2's tilt opens it.
    const base = tiltedSliders(10000, [0, 9e-7]);
    const set: AssemblySet = {
      ...base,
      components: [...base.components, component('m')],
      joints: [
        ...base.joints,
        joint(
          'jm',
          'rigid',
          ['ground', frame(v(0, 0))],
          ['m', frame(v(0, 0))],
          []
        ),
        {
          ...joint(
            'jl',
            'slider',
            ['m', frame(v(0, 0), v(1, 0, 0), v(0, 1, 0))],
            ['a', frame(v(0, 0), v(1, 0, 0), v(0, 1, 0))],
            [0]
          ),
          limits: [{ min: 0, max: 0 }]
        }
      ]
    };
    const c2 = (staleComponents: ReadonlySet<string>, on = set) => {
      const status = solveAssemblyLoops(on, {
        maxIterations: 0,
        staleComponents
      });
      if (!status.ok) throw new Error(status.diagnostic.message);
      const block = status.blocks.find((b) => b.closures.includes('c2'));
      return {
        noted: block?.diagnostic?.code === 'loop:redundant',
        dependent: block?.dependent.includes('c2')
      };
    };
    // No proof is kept between solves any more: with part m holding the
    // block still or left out, c2 is dependent only.
    for (const stale of [['dummy\u0000m'], ['dummy', 'm'], ['m']])
      expect(c2(new Set(stale))).toEqual({ noted: false, dependent: true });
    expect(c2(new Set(['dummy', 'm']), structuredClone(set))).toEqual({
      noted: false,
      dependent: true
    });
  });

  it('lists pins of zero width at one pose as dependent only (re-check 2)', () => {
    // Re-check 2 finding: three coaxial pins, the tree pin free and both
    // closing pins pinned at 0. Either pin alone holds part a; listed as
    // dependent, with no claim.
    const set = coaxial([
      ['j1', 0, null],
      ['j2', 0, { min: 0, max: 0 }],
      ['j3', 0, { min: 0, max: 0 }]
    ]);
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expect(status.blocks[0]?.mobility).toBe(0);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toEqual(['j2', 'j3']);
    expectClosed(set, status.values, ['j2', 'j3']);
  });

  it('does not call pins redundant that a locked pose only splits (re-check 3)', () => {
    // Re-check 3 finding: the same three pins, j3's parent frame turned
    // 1.5e-5 rad about the axis, the free pin seeded halfway. Each pin then
    // misses by 7.5e-6 rad, inside the 1e-5 rad acceptance, so the pose is
    // accepted; but without j3 the rest settles on j2's pose, where j3
    // misses by 1.5e-5 rad. Nothing moves, so the march took no step and
    // checked nothing.
    const e = 1.5e-5;
    const set = coaxial([
      ['j1', e / 2 / DEG, null],
      ['j2', 0, { min: 0, max: 0 }],
      ['j3', 0, { min: 0, max: 0 }]
    ]);
    const j3 = set.joints[2] as AssemblyJoint;
    set.joints[2] = {
      ...j3,
      parent: {
        ...j3.parent,
        frame: frame(v(0, 0), v(0, 0, 1), v(Math.cos(e), Math.sin(e), 0))
      }
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toEqual(['j2', 'j3']);
  });

  it('keeps a pin dependent that a locked pose fits below the polish (re-check 4)', () => {
    // Re-check 4 finding: a free pin j1 and a pin j2 fixed at 0 at the
    // origin, and a free pin j3 200,000 mm out whose parent pivot is turned
    // 9e-9 rad. Seeded at 9e-9 rad, j2 misses by less than the corrector's
    // polish, so the rest was not moved, and j3 fitted it. Where j2 holds
    // the part exactly, j3 misses by 0.0018 mm.
    const e = 9e-9;
    const r = 200000;
    const set: AssemblySet = {
      components: [component('ground', true), component('a')],
      joints: [
        joint(
          'j1',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [e / DEG]
        ),
        {
          ...joint(
            'j2',
            'revolute',
            ['ground', frame(v(0, 0))],
            ['a', frame(v(0, 0))],
            [0]
          ),
          limits: [{ min: 0, max: 0 }]
        },
        joint(
          'j3',
          'revolute',
          ['ground', frame(v(r * Math.cos(e), r * Math.sin(e)))],
          ['a', frame(v(r, 0))],
          [e / DEG]
        )
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toContain('j3');
  });

  it('lists a slider repeated on the same axis as dependent only', () => {
    // A pin on ground turns part a; part b slides along a's X axis, on s1
    // and again on s2, and b is pinned to ground at (100, 0).
    const along = (origin: Vector3) => frame(origin, v(1, 0, 0), v(0, 1, 0));
    const slide = (id: string) =>
      joint(id, 'slider', ['a', along(v(0, 0))], ['b', along(v(0, 0))], [100]);
    const set: AssemblySet = {
      components: [component('ground', true), component('a'), component('b')],
      joints: [
        joint(
          'r1',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['a', frame(v(0, 0))],
          [0]
        ),
        slide('s1'),
        joint(
          'r2',
          'revolute',
          ['b', frame(v(0, 0))],
          ['ground', frame(v(100, 0))],
          [0]
        ),
        slide('s2')
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    const block = status.blocks.find((b) => b.closures.includes('s2'));
    expect(block?.closed).toBe(true);
    expectNoRedundancy(block);
    expect(block?.dependent).toEqual(['s2']);
  });

  it('claims no redundancy for a pin 1e-6 mm off another axis', () => {
    // Inside every tolerance, and still not the same axis.
    const set = coaxial([
      ['j1', 0, null],
      ['j2', 0, null]
    ]);
    const j2 = set.joints[1] as AssemblyJoint;
    set.joints[1] = {
      ...j2,
      parent: { ...j2.parent, frame: frame(v(1e-6, 0)) },
      child: { ...j2.child, frame: frame(v(1e-6, 0)) }
    };
    const status = solveAssemblyLoops(set, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closed).toBe(true);
    expectNoRedundancy(status.blocks[0]);
  });

  it('keeps a dyad between two moving parts out of redundancy', () => {
    // A four-bar with a second, generic rocker from ground to the coupler
    // (a dyad): it adds as many equations as motions and moves the same
    // single degree of freedom, but repeats nothing.
    const base = fourBar(20, 70, 50, 60, 30, 1);
    const o = fourBarOracle(20, 70, 50, 60, 30, 1);
    if (!o) throw new Error('out of reach');
    // The coupler's point 35 mm along it, and a pivot 40 mm below.
    const couplerDeg = angle(v(o.P.x - o.A.x, o.P.y - o.A.y));
    const Q = v(
      o.A.x + 35 * Math.cos(couplerDeg * DEG),
      o.A.y + 35 * Math.sin(couplerDeg * DEG)
    );
    const G = v(Q.x + 10, Q.y - 40);
    const len = Math.hypot(Q.x - G.x, Q.y - G.y);
    const armDeg = angle(v(Q.x - G.x, Q.y - G.y));
    const set: AssemblySet = {
      ...base.set,
      components: [...base.set.components, component('arm')],
      joints: [
        ...base.set.joints,
        joint(
          'armPivot',
          'revolute',
          ['ground', frame(G)],
          ['arm', frame(v(0, 0))],
          [armDeg]
        ),
        joint(
          'armTip',
          'revolute',
          ['arm', frame(v(len, 0))],
          ['coupler', frame(v(35, 0))],
          [couplerDeg - armDeg]
        )
      ]
    };
    const status = solveAssemblyLoops(set);
    if (!status.ok) throw new Error(status.diagnostic.message);
    expectNoRedundancy(status.blocks[0]);
    expect(status.blocks[0]?.dependent).toEqual([]);
  });
});

describe('driving a loop from its closing joint (AS09 slice 3)', () => {
  it('drives a four-bar from its closing pin against the diagonal oracle, stopping at both extremes', () => {
    // Strict Grashof crank-rocker. The tie angle γ (coupler to rocker) sets
    // the diagonal: |AD|² = b² + c² − 2bc cos γ = a² + d² − 2ad cos θ. The
    // tie runs between the crank at 0° (|AD| = d − a) and 180° (a + d).
    const [a, b, c, d] = [20, 70, 50, 60];
    const crankFor = (tie: number) =>
      Math.acos(
        (a * a + d * d - b * b - c * c + 2 * b * c * Math.cos(tie * DEG)) /
          (2 * a * d)
      ) / DEG;
    const extreme = (diagonal: number) =>
      Math.acos((b * b + c * c - diagonal ** 2) / (2 * b * c)) / DEG;
    const { set: start } = fourBar(a, b, c, d, 40, 1);
    const tie0 = start.joints[3]?.values[0] as number;
    for (const [sense, bound] of [
      [1, extreme(a + d)],
      [-1, extreme(d - a)]
    ] as const) {
      const targets = range(0, 60, 2).map((s) => tie0 + sense * s);
      const { results } = sweep(start, 'tie', targets);
      let witness: number | null | undefined;
      for (const { value, result } of results) {
        if (!result.ok) {
          // The extreme: the last closed pose, on the near side of it.
          expect(result.diagnostic.code).toBe('loop:singular');
          const held = result.reached?.get('tie')?.[0] ?? NaN;
          expect(sense * (bound - held)).toBeGreaterThanOrEqual(0);
          expect(sense * (bound - held)).toBeLessThan(0.05);
          expect(sense * (value - bound)).toBeGreaterThan(0);
          break;
        }
        const theta = result.values.get('crank')?.[0] ?? NaN;
        // Driven value and joint points, independently of the residual.
        expect(Math.abs(theta - crankFor(value))).toBeLessThanOrEqual(1e-6);
        const oracle = fourBarOracle(a, b, c, d, theta, 1);
        if (!oracle) throw new Error('out of reach');
        expectNear(
          worldPoint(start, result.values, 'coupler', v(b, 0)),
          oracle.P,
          ORACLE_MM
        );
        expectNear(
          worldPoint(start, result.values, 'rocker', v(c, 0)),
          oracle.P,
          ORACLE_MM
        );
        expectClosed(start, result.values, ['tie']);
        witness ??= result.blocks[0]?.witness;
        expect(result.blocks[0]?.witness).toBe(witness);
      }
      const last = results[results.length - 1];
      expect(last?.result.ok).toBe(false);
    }
  });

  it('drives a slider-crank from its closing slide against s² + r² − 2rs cos θ = l²', () => {
    // The slide closes the loop here: it is listed last. It runs between
    // l − r = 50 and l + r = 110 mm, where the crank stands at 180° and 0°.
    const [r, l] = [30, 80];
    const theta0 = 40;
    const t = theta0 * DEG;
    const s0 = r * Math.cos(t) + Math.sqrt(l * l - (r * Math.sin(t)) ** 2);
    const rodDeg = angle(v(s0 - r * Math.cos(t), -r * Math.sin(t)));
    const along = (origin: Vector3) => frame(origin, v(1, 0, 0), v(0, 1, 0));
    const start: AssemblySet = {
      components: [
        component('ground', true),
        component('crank'),
        component('rod'),
        component('block')
      ],
      joints: [
        joint(
          'crank',
          'revolute',
          ['ground', frame(v(0, 0))],
          ['crank', frame(v(0, 0))],
          [theta0]
        ),
        joint(
          'rod',
          'revolute',
          ['crank', frame(v(r, 0))],
          ['rod', frame(v(0, 0))],
          [rodDeg - theta0]
        ),
        joint(
          'pin',
          'revolute',
          ['rod', frame(v(l, 0))],
          ['block', frame(v(0, 0))],
          [-rodDeg]
        ),
        joint(
          'slide',
          'slider',
          ['ground', along(v(0, 0))],
          ['block', along(v(0, 0))],
          [s0]
        )
      ],
      positions: [],
      studies: []
    };
    const status = solveAssemblyLoops(start, { maxIterations: 0 });
    if (!status.ok) throw new Error(status.diagnostic.message);
    expect(status.blocks[0]?.closures).toEqual(['slide']);
    for (const [sense, bound] of [
      [1, l + r],
      [-1, l - r]
    ] as const) {
      const targets = range(0, 70, 4).map((s) => s0 + sense * s);
      const { results } = sweep(start, 'slide', targets);
      for (const { value, result } of results) {
        if (!result.ok) {
          expect(result.diagnostic.code).toBe('loop:singular');
          const held = result.reached?.get('slide')?.[0] ?? NaN;
          expect(sense * (bound - held)).toBeGreaterThanOrEqual(0);
          expect(sense * (bound - held)).toBeLessThan(0.05);
          break;
        }
        const theta = result.values.get('crank')?.[0] ?? NaN;
        expect(
          Math.abs(
            theta -
              Math.acos((value ** 2 + r * r - l * l) / (2 * r * value)) / DEG
          )
        ).toBeLessThanOrEqual(1e-6);
        expectNear(
          worldPoint(start, result.values, 'rod', v(l, 0)),
          v(value, 0),
          ORACLE_MM
        );
        expectClosed(start, result.values, ['slide']);
      }
      expect(results[results.length - 1]?.result.ok).toBe(false);
    }
  });

  it('refuses a typed closing value past its reach and keeps nothing', () => {
    const { set } = fourBar(20, 70, 50, 60, 40, 1);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'tie', dof: 0, value: 120 },
      maxSteps: 64
    });
    if (result.ok) throw new Error('expected a stop');
    expect(result.diagnostic.code).toBe('loop:singular');
    expect(result.diagnostic.driver).toEqual({ jointId: 'tie', dof: 0 });
    // The farthest closed pose is offered, never applied by the solver.
    expect(set.joints[3]?.values[0]).toBeCloseTo(41.5516495, 6);
    expectClosed(set, result.reached ?? new Map(), ['tie']);
  });
});

describe('coupled loops (AS09 slice 4)', () => {
  // A strict Grashof crank-rocker, as above, and a wheel on the ground
  // beside it: an open-chain joint the couplings tie to the loop.
  const [a, b, c, d] = [20, 70, 50, 60];
  const crankFor = (tie: number) =>
    Math.acos(
      (a * a + d * d - b * b - c * c + 2 * b * c * Math.cos(tie * DEG)) /
        (2 * a * d)
    ) / DEG;
  const valueOf = (
    values: ReadonlyMap<string, readonly number[]>,
    id: string
  ): number => values.get(id)?.[0] ?? NaN;

  /** The four-bar at `seed` (40°) with the wheel coupled `driver → driven`, holding the pose. */
  function coupled(
    driver: string,
    driven: string,
    ratio: number,
    wheel = 10,
    seed = 40
  ): AssemblySet {
    const { set } = fourBar(a, b, c, d, seed, 1);
    const withWheel: AssemblySet = {
      ...set,
      components: [...set.components, component('wheel')],
      joints: [
        ...set.joints,
        joint(
          'wheel',
          'revolute',
          ['ground', frame(v(-50, 0))],
          ['wheel', frame(v(0, 0))],
          [wheel]
        )
      ]
    };
    const at = (id: string) =>
      withWheel.joints.find((j) => j.id === id)?.values[0] ?? NaN;
    return {
      ...withWheel,
      couplings: [
        {
          id: 'gear',
          name: 'Gear',
          driver: { jointId: driver, dof: 0 },
          driven: { jointId: driven, dof: 0 },
          ratio,
          offset: at(driven) - ratio * at(driver)
        }
      ]
    };
  }

  /** The coupler tip where the circle-intersection oracle puts it. */
  function expectOnOracle(
    set: AssemblySet,
    values: ReadonlyMap<string, readonly number[]>
  ) {
    const oracle = fourBarOracle(a, b, c, d, valueOf(values, 'crank'), 1);
    if (!oracle) throw new Error('out of reach');
    expectNear(
      worldPoint(set, values, 'coupler', v(b, 0)),
      oracle.P,
      ORACLE_MM
    );
    expectNear(worldPoint(set, values, 'rocker', v(c, 0)), oracle.P, ORACLE_MM);
    expectClosed(set, values, ['tie']);
  }

  it('drives the loop from an open-chain joint at a negative ratio, and the joint from the loop', () => {
    // crank = −2 × wheel + 60: turning the wheel back turns the crank on.
    const start = coupled('wheel', 'crank', -2);
    const forest = solveAssemblyLoops(start);
    expect(forest.ok && forest.closed).toBe(true);
    expect(forest.blocks[0]?.followers).toEqual(['wheel']);
    expect(forest.blocks[0]?.mobility).toBe(1);
    const wheelTargets = range(10, -5, -1);
    const { results } = sweep(start, 'wheel', wheelTargets);
    expect(results).toHaveLength(wheelTargets.length);
    for (const { value, result } of results) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      expect(valueOf(result.values, 'wheel')).toBeCloseTo(value, 9);
      expect(
        Math.abs(valueOf(result.values, 'crank') - (60 - 2 * value))
      ).toBeLessThanOrEqual(1e-9);
      expectOnOracle(start, result.values);
    }
    // The crank as driver: the wheel follows at the inverse ratio.
    const back = sweep(start, 'crank', range(40, 20, -2));
    for (const { value, result } of back.results) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      expect(valueOf(result.values, 'crank')).toBeCloseTo(value, 9);
      expect(
        Math.abs(valueOf(result.values, 'wheel') - (60 - value) / 2)
      ).toBeLessThanOrEqual(1e-9);
      expectOnOracle(start, result.values);
    }
  });

  it('drives a coupled loop from its closing joint', () => {
    const start = coupled('wheel', 'crank', -2);
    const tie0 = valueOf(
      new Map(start.joints.map((j) => [j.id, j.values])),
      'tie'
    );
    // The tie runs from 34.05° (crank at 0°) to 81.79° (crank at 180°).
    for (const [sense, span] of [
      [1, 10],
      [-1, 6]
    ] as const) {
      const { results } = sweep(
        start,
        'tie',
        range(0, span, 2).map((s) => tie0 + sense * s)
      );
      expect(results).toHaveLength(span / 2);
      for (const { value, result } of results) {
        if (!result.ok) throw new Error(result.diagnostic.message);
        const theta = valueOf(result.values, 'crank');
        expect(Math.abs(theta - crankFor(value))).toBeLessThanOrEqual(1e-6);
        expect(
          Math.abs(valueOf(result.values, 'wheel') - (60 - theta) / 2)
        ).toBeLessThanOrEqual(1e-9);
        expectOnOracle(start, result.values);
      }
    }
  });

  it('stops where a coupled mate reaches its limit, naming it on its own side', () => {
    // wheel = −rocker + offset: the rocker's travel moves the wheel the
    // other way, so the bound is the wheel's own limit, on its own side.
    const free = coupled('rocker', 'wheel', -1);
    const plain = fourBar(a, b, c, d, 40, 1).set;
    const end = solveAssemblyLoops(plain, {
      driver: { jointId: 'crank', dof: 0, value: 60 },
      maxSteps: 64
    });
    if (!end.ok) throw new Error(end.diagnostic.message);
    const rocker0 = valueOf(
      new Map(plain.joints.map((j) => [j.id, j.values])),
      'rocker'
    );
    const rocker60 = valueOf(end.values, 'rocker');
    const offset = free.couplings?.[0]?.offset ?? NaN;
    const wheelAt = (rocker: number) => -rocker + offset;
    const stop = wheelAt((rocker0 + rocker60) / 2);
    const side = stop < 10 ? 'min' : 'max';
    const limited: AssemblySet = {
      ...free,
      joints: free.joints.map((j) =>
        j.id === 'wheel'
          ? {
              ...j,
              limits: [
                side === 'min'
                  ? { min: stop, max: 1000 }
                  : { min: -1000, max: stop }
              ]
            }
          : j
      )
    };
    const { results } = sweep(limited, 'crank', range(40, 60, 2));
    const last = results[results.length - 1];
    if (!last || last.result.ok) throw new Error('expected a stop');
    expect(last.result.diagnostic.code).toBe('loop:over-constrained');
    expect(last.result.diagnostic.bound).toEqual({
      jointId: 'wheel',
      dof: 0,
      side
    });
    expect(last.result.diagnostic.message).toMatch(/wheel is at its limit/);
    const reached =
      last.result.reached ??
      last.before.joints.reduce(
        (map, j) => map.set(j.id, j.values),
        new Map<string, readonly number[]>()
      );
    // Held on the near side of the limit, the relation exact.
    expect(
      side === 'min'
        ? valueOf(reached, 'wheel') >= stop - 1e-9
        : valueOf(reached, 'wheel') <= stop + 1e-9
    ).toBe(true);
    expect(
      Math.abs(valueOf(reached, 'wheel') - wheelAt(valueOf(reached, 'rocker')))
    ).toBeLessThanOrEqual(1e-9);
    expectOnOracle(limited, reached);
  });

  it('refuses coupled limits that leave no position, naming the joints', () => {
    const start = coupled('wheel', 'crank', 1, 210);
    // crank = wheel − 170: the wheel's 200…220 allows the crank 30…50 only.
    const set: AssemblySet = {
      ...start,
      joints: start.joints.map((j) =>
        j.id === 'crank'
          ? { ...j, limits: [{ min: 0, max: 25 }] }
          : j.id === 'wheel'
            ? { ...j, limits: [{ min: 200, max: 220 }] }
            : j
      )
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 20 }
    });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('coupling:limits');
    expect(result.diagnostic.message).toMatch(
      /wheel and crank|crank and wheel/
    );
    expect(result.reached).toBeNull();
    expect(result.blocks[0]?.closed).toBe(false);
  });

  it('moves a parallelogram whose coupling repeats what its loop already holds', () => {
    // a = c and b = d: the rocker stays parallel to the crank, so coupling
    // them 1:1 removes no motion (an affine relation the loop implies).
    const branches = ([1, -1] as const).map((branch) =>
      fourBar(30, 60, 30, 60, 40, branch)
    );
    const parallel = branches.find(
      (f) =>
        Math.abs(
          (f.set.joints.find((j) => j.id === 'rocker')?.values[0] ?? NaN) - 40
        ) < 1e-9
    );
    if (!parallel) throw new Error('no parallelogram branch');
    const set: AssemblySet = {
      ...parallel.set,
      couplings: [
        {
          id: 'twin',
          name: 'Twin',
          driver: { jointId: 'crank', dof: 0 },
          driven: { jointId: 'rocker', dof: 0 },
          ratio: 1,
          offset: 0
        }
      ]
    };
    const { results } = sweep(set, 'crank', range(40, 70, 5));
    expect(results).toHaveLength(6);
    for (const { value, result } of results) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      expect(valueOf(result.values, 'rocker')).toBeCloseTo(value, 9);
      expect(result.blocks[0]?.mobility).toBe(1);
      expectClosed(set, result.values, ['tie']);
      const tip = v(
        30 * Math.cos(value * DEG) + 60,
        30 * Math.sin(value * DEG)
      );
      expectNear(
        worldPoint(set, result.values, 'rocker', v(30, 0)),
        tip,
        ORACLE_MM
      );
    }
  });

  it('locks a four-bar whose coupling removes its one motion', () => {
    const { set: plain } = fourBar(a, b, c, d, 40, 1);
    const rocker0 =
      plain.joints.find((j) => j.id === 'rocker')?.values[0] ?? NaN;
    const set: AssemblySet = {
      ...plain,
      couplings: [
        {
          id: 'twin',
          name: 'Twin',
          driver: { jointId: 'crank', dof: 0 },
          driven: { jointId: 'rocker', dof: 0 },
          ratio: 1,
          offset: rocker0 - 40
        }
      ]
    };
    const status = solveAssemblyLoops(set);
    expect(status.ok && status.closed).toBe(true);
    expect(status.blocks[0]?.mobility).toBe(0);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 45 }
    });
    expect(result.ok ? null : result.diagnostic.code).toBe('loop:locked');
  });

  // Review regressions (slice 4 review, gpt-6.2-sol).

  it('does not solve loops that share a coupled joint', () => {
    // A cylindrical joint whose turn is coupled to loop A's crank and whose
    // slide is coupled to loop B's crank (1° per mm): two blocks that each
    // write the whole joint. Neither is solved (re-check finding).
    const { set: a } = fourBar(20, 70, 50, 60, 40, 1);
    const shift = (frameOn: AssemblyFrame) => ({
      ...frameOn,
      origin: v(frameOn.origin.x, frameOn.origin.y + 200)
    });
    const second = a.joints.map((j) => ({
      ...j,
      id: `${j.id}2`,
      name: `${j.id}2`,
      parent: {
        componentId:
          j.parent.componentId === 'ground'
            ? 'ground'
            : `${j.parent.componentId}2`,
        frame:
          j.parent.componentId === 'ground'
            ? shift(j.parent.frame)
            : j.parent.frame
      },
      child: { ...j.child, componentId: `${j.child.componentId}2` }
    }));
    const set: AssemblySet = {
      ...a,
      components: [
        ...a.components,
        ...a.components
          .filter((c) => c.id !== 'ground')
          .map((c) => component(`${c.id}2`)),
        component('slide')
      ],
      joints: [
        ...a.joints,
        ...second,
        joint(
          'cyl',
          'cylindrical',
          ['ground', frame(v(-50, 0))],
          ['slide', frame(v(0, 0))],
          [10, 0]
        )
      ],
      couplings: [
        {
          id: 'turn',
          name: 'Turn',
          driver: { jointId: 'cyl', dof: 0 },
          driven: { jointId: 'crank', dof: 0 },
          ratio: 1,
          offset: 30
        },
        {
          id: 'slide',
          name: 'Slide',
          driver: { jointId: 'cyl', dof: 1 },
          driven: { jointId: 'crank2', dof: 0 },
          ratio: 1,
          offset: 40
        }
      ]
    };
    const status = solveAssemblyLoops(set);
    expect(status.blocks.map((b) => b.followerMotions)).toEqual([
      [{ jointId: 'cyl', dof: 0 }],
      [{ jointId: 'cyl', dof: 1 }]
    ]);
    expect(status.blocks.map((b) => b.diagnostic?.code)).toEqual([
      'loop:unsupported',
      'loop:unsupported'
    ]);
    expect(status.blocks[0]?.diagnostic?.message).toMatch(
      /cyl is coupled to more than one loop/
    );
    for (const driver of [
      { jointId: 'cyl', dof: 1, value: 5 },
      { jointId: 'crank', dof: 0, value: 60 }
    ]) {
      const result = solveAssemblyLoops(set, { driver, maxSteps: 1 });
      expect(result.ok ? null : result.diagnostic.code).toBe(
        'loop:unsupported'
      );
    }
  });

  it('accepts a pose only if it closes for every choice of lead in every group', () => {
    // Re-check finding: the crank leads a 1:1 follower and a lossy one, the
    // rocker another lossy one (offsets 8192, so their values cannot hold
    // the loop's). Led from both lossy followers, as preview or save may,
    // a pose accepted with one lead per index opened by 1.2e-5 rad.
    const { set: base } = fourBar(a, b, c, d, 40, 1);
    const extra = ['f1', 'f2', 'f3'];
    const at = (id: string) =>
      base.joints.find((j) => j.id === id)?.values[0] ?? NaN;
    const couple = (
      id: string,
      from: string,
      ratio: number,
      offset?: number
    ) => ({
      id,
      name: id,
      driver: { jointId: from, dof: 0 },
      driven: { jointId: id, dof: 0 },
      ratio,
      offset: offset ?? 0
    });
    const set: AssemblySet = {
      ...base,
      components: [...base.components, ...extra.map((id) => component(id))],
      joints: [
        ...base.joints,
        ...extra.map((id, i) =>
          joint(
            id,
            'revolute',
            ['ground', frame(v(-50, 30 * i))],
            [id, frame(v(0, 0))],
            [0]
          )
        )
      ],
      couplings: [
        couple('f1', 'crank', 1),
        couple('f2', 'crank', 1.3642539898818037e-9, 8192),
        couple('f3', 'rocker', 1.2808457681559677e-9, 8192)
      ]
    };
    // Settle the followers as the tree solve would from the crank and rocker.
    const settled = solveAssembly(set).values;
    const seeded = withValues(set, settled);
    expect(at('crank')).toBe(40);
    const leads = [
      [],
      ...['crank', 'f1', 'f2'].flatMap((x) =>
        ['rocker', 'f3'].map((y) => [
          { jointId: x, dof: 0 },
          { jointId: y, dof: 0 }
        ])
      )
    ];
    // Ratios this far apart are outside the qualified envelope now: not
    // solved at all. Whatever is accepted must close for every lead.
    expect(solveAssemblyLoops(seeded).blocks[0]?.diagnostic?.code).toBe(
      'loop:unsupported'
    );
    for (const value of [41, 45, 50]) {
      const result = solveAssemblyLoops(seeded, {
        driver: { jointId: 'crank', dof: 0, value }
      });
      if (!result.ok || !result.closed) continue;
      for (const drivers of leads)
        for (const gap of assemblyLoopClosureGaps(
          seeded,
          result.values,
          ['tie'],
          undefined,
          drivers
        ).values()) {
          expect(gap.linear).toBeLessThanOrEqual(
            LOOP_CLOSURE_LINEAR_TOLERANCE_MM
          );
          expect(gap.angular).toBeLessThanOrEqual(
            LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
          );
        }
    }
  });

  it('leaves a coupled group its limits hold unsolved, not refused as apart', () => {
    // Re-checks: crank = wheel − 999960, the wheel pinned at 1e6 and the
    // crank at 40.00001°. The limits meet within AS08's slack, which the
    // tree solve accepts, clamping each member to its own limit; no single
    // lead value reproduces that, so the loop is not solved (never
    // `coupling:limits`, never a false `loop:no-closure`).
    const { set: base } = fourBar(a, b, c, d, 40.00001, 1);
    const set: AssemblySet = {
      ...base,
      components: [...base.components, component('wheel')],
      joints: [
        ...base.joints.map((j) =>
          j.id === 'crank'
            ? { ...j, limits: [{ min: 40.00001, max: 40.00001 }] }
            : j
        ),
        {
          ...joint(
            'wheel',
            'revolute',
            ['ground', frame(v(-50, 0))],
            ['wheel', frame(v(0, 0))],
            [1e6]
          ),
          limits: [{ min: 1e6, max: 1e6 }]
        }
      ],
      couplings: [
        {
          id: 'gear',
          name: 'Gear',
          driver: { jointId: 'wheel', dof: 0 },
          driven: { jointId: 'crank', dof: 0 },
          ratio: 1,
          offset: -999960
        }
      ]
    };
    expect(couplingLimitsConflict(set)).toBeNull();
    const result = solveAssemblyLoops(set);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:unsupported');
    expect(result.diagnostic.message).toMatch(/held by their limits/);
  });

  it('never accepts a pose another member of the group would rebuild open', () => {
    // wheel = 1e-9 × crank + 9e8: the wheel's value cannot hold the crank's
    // (9e8 has a 1.2e-7 step), so led from the wheel, as an edit of it is
    // shown and saved, the crank comes back elsewhere. Never solved.
    const start = coupled('crank', 'wheel', 1e-9, 9e8);
    const set: AssemblySet = {
      ...start,
      couplings: start.couplings?.map((c) => ({ ...c, offset: 9e8 })),
      joints: start.joints.map((j) =>
        j.id === 'crank' ? { ...j, limits: [{ min: 0, max: 45 }] } : j
      )
    };
    for (const driver of [
      { jointId: 'wheel', dof: 0, value: 9e8 + 1.2e-7 },
      { jointId: 'crank', dof: 0, value: 44 }
    ]) {
      const result = solveAssemblyLoops(set, { driver });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reached).toBeNull();
    }
  });

  it('drives the same coupling the same way whichever way it is stored', () => {
    // rocker = 0.001 × wheel + c, and wheel = 1000 × rocker + c′.
    const forward = coupled('wheel', 'rocker', 0.001);
    const k = forward.couplings?.[0];
    if (!k) throw new Error('no coupling');
    const reversed: AssemblySet = {
      ...forward,
      couplings: [
        {
          ...k,
          driver: k.driven,
          driven: k.driver,
          ratio: 1000,
          offset: -k.offset * 1000
        }
      ]
    };
    const results = [forward, reversed].map((set) =>
      solveAssemblyLoops(set, {
        driver: { jointId: 'crank', dof: 0, value: 50 }
      })
    );
    for (const [index, result] of results.entries()) {
      if (!result.ok) throw new Error(result.diagnostic.message);
      expectOnOracle(index === 0 ? forward : reversed, result.values);
    }
    const [one, two] = results;
    if (!one?.ok || !two?.ok) throw new Error('refused');
    for (const id of ['crank', 'coupler', 'rocker', 'tie'])
      expect(
        Math.abs(valueOf(one.values, id) - valueOf(two.values, id))
      ).toBeLessThan(1e-9);
  });

  it('leaves a pinned coupled group unsolved rather than open', () => {
    // crank = −2 × wheel + 60, the wheel pinned at 10°. An older file's
    // crank at 60° settles to 40° in the tree solve; the loop is not solved
    // (never a false `loop:no-closure` from the unsettled 60°).
    const start = coupled('wheel', 'crank', -2);
    const set: AssemblySet = {
      ...start,
      joints: start.joints.map((j) =>
        j.id === 'wheel'
          ? { ...j, limits: [{ min: 10, max: 10 }] }
          : j.id === 'crank'
            ? { ...j, values: [60] }
            : j
      )
    };
    const result = solveAssemblyLoops(set, { maxIterations: 0 });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:unsupported');
    expect(result.diagnostic.message).toMatch(/held by their limits/);
  });

  it('leaves coupling ratios outside the qualified envelope unsolved', () => {
    // Re-check findings: a wheel at 2e7 × the crank, and a crank at
    // 40 + 1e-9 × a wheel limited to [0, 1e-7] (a range that collapses to
    // one crank value). Further than 1e3 apart (scaled units), rounding of
    // one member moves another past tolerance: not solved.
    const fast = coupled('crank', 'wheel', 2e7, 8e8);
    const slow = coupled('wheel', 'crank', 1e-9, 0);
    const slowLimited: AssemblySet = {
      ...slow,
      joints: slow.joints.map((j) =>
        j.id === 'wheel' ? { ...j, limits: [{ min: 0, max: 1e-7 }] } : j
      )
    };
    for (const set of [fast, slowLimited]) {
      const result = solveAssemblyLoops(set, {
        driver: { jointId: 'crank', dof: 0, value: 41 }
      });
      if (result.ok) throw new Error('expected a refusal');
      expect(result.diagnostic.code).toBe('loop:unsupported');
      expect(result.diagnostic.message).toMatch(/ratios are too far apart/);
    }
  });

  it('never accepts a pose whose values the document could not store', () => {
    // wheel = 1000 × crank + (1e9 − 45000): at the crank's 45° the wheel
    // reaches the 1e9 magnitude bound a document stores.
    const set = coupled('crank', 'wheel', 1000, 1e9 - 5000);
    expect(set.couplings?.[0]?.offset).toBe(1e9 - 45000);
    const near = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 44 },
      maxSteps: 64
    });
    if (!near.ok) throw new Error(near.diagnostic.message);
    expect(valueOf(near.values, 'wheel')).toBeCloseTo(1e9 - 1000, 3);
    const past = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 51 },
      maxSteps: 64
    });
    if (past.ok) throw new Error('expected a refusal');
    for (const values of [past.reached].filter((v) => v !== null))
      expect(Math.abs(valueOf(values, 'wheel'))).toBeLessThanOrEqual(1e9);
  });

  it('never accepts a pose some lead would save past the magnitude bound', () => {
    // Re-check: crank = 0.0012 × wheel − 1199959.998. At the crank's
    // 40.002° the wheel is 1e9, but led from the crank (as saving that
    // drive rebuilds it) the wheel comes back a rounding past 1e9, which
    // the document refuses. Whatever pose is handed over saves from either
    // lead.
    const start = coupled('wheel', 'crank', 0.0012, 1199999.998 / 0.0012);
    const set: AssemblySet = {
      ...start,
      couplings: start.couplings?.map((k) => ({ ...k, offset: -1199959.998 }))
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 40.002 }
    });
    const handed = result.ok ? result.values : result.reached;
    if (!handed) return;
    for (const lead of ['wheel', 'crank']) {
      const saved = coupledJointValues(set, handed, [
        { jointId: lead, dof: 0 }
      ]);
      for (const id of ['wheel', 'crank'])
        expect(Math.abs(saved.get(id)?.[0] ?? NaN)).toBeLessThanOrEqual(
          MAX_ASSEMBLY_MAGNITUDE
        );
    }
  });

  it('never accepts a coupled pose whose uncoupled motion would save past the bound', () => {
    // Re-check: the rocker coupled 1:1 to the wheel, the crank unlimited
    // at 999999999° and driven to 1e9°. Rounding left the crank a step
    // past 1e9, which no limit clamps and the document refuses.
    const set = coupled('rocker', 'wheel', 1, 10, 999999999);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 1e9 }
    });
    const handed = result.ok ? result.values : result.reached;
    if (!handed) return;
    for (const lead of ['rocker', 'wheel']) {
      const saved = coupledJointValues(set, handed, [
        { jointId: lead, dof: 0 }
      ]);
      for (const id of ['crank', 'coupler', 'rocker', 'tie', 'wheel'])
        expect(Math.abs(saved.get(id)?.[0] ?? NaN)).toBeLessThanOrEqual(
          MAX_ASSEMBLY_MAGNITUDE
        );
    }
  });

  it('still drives an uncoupled loop to a limit at the magnitude bound', () => {
    // Re-check: the crank limited to [999999990°, 1e9°] reaches its upper
    // limit, as on main; saving clamps it to exactly 1e9.
    const { set: base } = fourBar(a, b, c, d, 999999999, 1);
    const set: AssemblySet = {
      ...base,
      joints: base.joints.map((j) =>
        j.id === 'crank' ? { ...j, limits: [{ min: 999999990, max: 1e9 }] } : j
      )
    };
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'crank', dof: 0, value: 1e9 }
    });
    if (!result.ok) throw new Error(result.diagnostic.message);
    expect(valueOf(result.values, 'crank')).toBeCloseTo(1e9, 3);
  });

  it('leaves a coupled group whose range collapses in radians unsolved', () => {
    // Re-check: wheel = crank, the wheel limited to [60.00001°,
    // 60.00001000000001°]. The ends differ in degrees but not in radians;
    // counted as a motion, the crank stayed put while the wheel moved.
    const start = coupled('crank', 'wheel', 1, 60.00001, 60.00001);
    expect(start.couplings?.[0]?.offset).toBe(0);
    const set: AssemblySet = {
      ...start,
      joints: start.joints.map((j) =>
        j.id === 'wheel'
          ? { ...j, limits: [{ min: 60.00001, max: 60.00001000000001 }] }
          : j
      )
    };
    for (const driver of [
      undefined,
      { jointId: 'wheel', dof: 0, value: 60.00001000000001 }
    ]) {
      const result = solveAssemblyLoops(set, driver ? { driver } : {});
      if (result.ok) throw new Error('expected a refusal');
      expect(result.diagnostic.code).toBe('loop:unsupported');
      expect(result.diagnostic.message).toMatch(/held by their limits/);
    }
  });

  it('does not solve a loop coupled through a part that is not built (#2875)', () => {
    // The tree solve drops a coupling to a stale part; saving settles every
    // coupling, so a solved pose would save open. Not solved instead.
    const set = coupled('wheel', 'crank', 1);
    const result = solveAssemblyLoops(set, {
      driver: { jointId: 'tie', dof: 0, value: 60 },
      staleComponents: new Set(['wheel'])
    });
    if (result.ok) throw new Error('expected a refusal');
    expect(result.diagnostic.code).toBe('loop:unsupported');
    expect(result.diagnostic.message).toMatch(
      /Gear couples it to a part that is not built/
    );
    expect(result.reached).toBeNull();
  });
});

describe('motion studies of loops (AS09 slice 4)', () => {
  const grashof = [20, 70, 50, 60] as const;
  const triple = [40, 30, 45, 60] as const;
  const context = { millimetresPerUnit: 1 };

  /** A study keying one motion: `keys` are [time, value] pairs. */
  function study(
    jointId: string,
    keys: [number, number][],
    durationS = 2
  ): AssemblyMotionStudy {
    return {
      id: 'study',
      name: 'Study',
      durationS,
      playback: 'ping-pong',
      tracks: [
        {
          jointId,
          dof: 0,
          keys: keys.map(([t, value]) => ({ t, value, easing: 'linear' }))
        }
      ]
    };
  }

  const crankAt = (values: ReadonlyMap<string, readonly number[]>) =>
    values.get('crank')?.[0] ?? NaN;

  it('closes the loop at every study time along the keyed crank', () => {
    const { set } = fourBar(...grashof, 40, 1);
    const turning = study('crank', [
      [0, 40],
      [1.5, 400],
      [2, 300]
    ]);
    for (const t of [0, 0.01, 0.4, 0.75, 1.5, 1.73, 2]) {
      const frame = assemblyLoopStudyFrame(set, turning, t, context);
      expect(frame.stops).toEqual([]);
      const theta = crankAt(frame.values);
      // The crank keeps its keyed value, unwrapped past a full turn.
      expect(theta).toBeCloseTo(
        t <= 1.5 ? 40 + (360 * t) / 1.5 : 400 - (100 * (t - 1.5)) / 0.5,
        6
      );
      expectClosed(set, frame.values, ['tie']);
      const oracle = fourBarOracle(...grashof, theta, 1);
      if (!oracle) throw new Error('out of reach');
      expectNear(
        worldPoint(set, frame.values, 'coupler', v(grashof[1], 0)),
        oracle.P,
        ORACLE_MM
      );
    }
  });

  it('shows the same pose at a time however the times are asked', () => {
    // A scrub, playback with dropped frames, ping-pong backwards and a
    // reopened document all ask for the same times in different orders;
    // each order starts with no checkpoints of its own.
    const { set } = fourBar(...grashof, 40, 1);
    const keyed = study('crank', [
      [0.25, 40],
      [1, 330],
      [1.6, 100],
      [2, 760]
    ]);
    const times = [0, 0.1, 0.25, 0.37, 0.9, 1, 1.31, 1.6, 1.77, 1.99, 2];
    const at = (
      order: number[],
      s: AssemblySet = set,
      k: AssemblyMotionStudy = keyed
    ) => {
      const shown = new Map<number, Map<string, number[]>>();
      for (const t of order)
        shown.set(t, assemblyLoopStudyFrame(s, k, t, context).values);
      return times.map((t) => shown.get(t));
    };
    const forward = at(times);
    const clone = () => structuredClone(keyed);
    expect(at([...times].reverse(), set, clone())).toEqual(forward);
    expect(
      at([1.99, 0.37, 2, 0, 1.31, 0.1, 1, 1.77, 0.25, 1.6, 0.9], set, clone())
    ).toEqual(forward);
    const reopened = JSON.parse(JSON.stringify(set)) as AssemblySet;
    expect(at(times, reopened, clone())).toEqual(forward);
    for (const values of forward) {
      if (!values) throw new Error('missing frame');
      expectClosed(set, values, ['tie']);
    }
  });

  it('holds a loop at its last closed pose where it cannot follow the keys', () => {
    // Non-Grashof: the crank stops at its reach bound on the way to 120°.
    const { set } = fourBar(...triple, 0, 1);
    const keyed = study('crank', [
      [0, 0],
      [1, 120],
      [2, 0]
    ]);
    const early = assemblyLoopStudyFrame(set, keyed, 0.2, context);
    expect(early.stops).toEqual([]);
    const late = [1, 1.5, 2].map((t) =>
      assemblyLoopStudyFrame(set, keyed, t, context)
    );
    for (const frame of late) {
      expect(frame.stops).toHaveLength(1);
      expect(frame.stops[0]?.diagnostic.code).toBe('loop:singular');
      expectClosed(set, frame.values, ['tie']);
    }
    // Every later time holds the first stop's pose: never the keys' open one.
    const held = late.map((frame) => crankAt(frame.values));
    expect(held[0]).toBeLessThan(120);
    expect(held[1]).toBe(held[2]);
    expect(late[1]?.stops[0]?.atS).toBe(late[2]?.stops[0]?.atS);
  });

  it('starts from the saved pose closed, never shows it open at a stop', () => {
    // Re-check: the rocker pinned where it is saved, the coupler saved 5°
    // off. The seed closes at the saved crank, but the loop is locked, so
    // the first key (20°) stops it. It holds the closed seed, not the
    // open saved values.
    const { set: base } = fourBar(...triple, 0, 1);
    const set: AssemblySet = {
      ...base,
      joints: base.joints.map((j) =>
        j.id === 'rocker'
          ? {
              ...j,
              limits: [{ min: j.values[0] ?? 0, max: j.values[0] ?? 0 }]
            }
          : j.id === 'coupler'
            ? { ...j, values: [(j.values[0] ?? 0) + 5] }
            : j
      )
    };
    const keyed = study('crank', [
      [0, 20],
      [2, 40]
    ]);
    for (const t of [0, 0.5, 2]) {
      const frame = assemblyLoopStudyFrame(set, keyed, t, context);
      expect(frame.stops).toHaveLength(1);
      expectClosed(set, frame.values, ['tie']);
    }
  });

  it('keeps the study’s own values, with the stop, when the saved pose does not close', () => {
    // Re-check: the crank saved at 100°, past the loop's reach, the rest
    // where 0° closes it. No closed pose exists to hold, so the loop keeps
    // the study's own values (as before loops were solved), not the saved
    // open pose, and every time lists the stop at 0.
    const { set: base } = fourBar(...triple, 0, 1);
    const set: AssemblySet = {
      ...base,
      joints: base.joints.map((j) =>
        j.id === 'crank' ? { ...j, values: [100] } : j
      )
    };
    const keyed = study('crank', [
      [0, 0],
      [2, 0]
    ]);
    for (const t of [0, 1, 2]) {
      const frame = assemblyLoopStudyFrame(set, keyed, t, context);
      expect(frame.stops.map((s) => [s.atS, s.diagnostic.code])).toEqual([
        [0, 'loop:no-closure']
      ]);
      expect([...frame.values]).toEqual([...motionStudyValues(set, keyed, t)]);
      expect(crankAt(frame.values)).toBe(0);
    }
  });

  it('leaves a loop keyed on two of its motions to the study’s own values', () => {
    const { set } = fourBar(...grashof, 40, 1);
    const two = study('crank', [
      [0, 40],
      [2, 80]
    ]);
    two.tracks.push({
      jointId: 'rocker',
      dof: 0,
      keys: [{ t: 0, value: 10, easing: 'linear' }]
    });
    const frame = assemblyLoopStudyFrame(set, two, 1, context);
    expect(frame.stops).toEqual([]);
    expect(crankAt(frame.values)).toBe(60);
    expect(frame.values.get('rocker')).toEqual([10]);
    expect(frame.values.get('coupler')).toEqual(
      set.joints.find((j) => j.id === 'coupler')?.values
    );
  });
});
