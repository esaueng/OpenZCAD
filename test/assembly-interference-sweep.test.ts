import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  assemblyInterferenceOperands,
  assemblySweepOverrides,
  assemblySweepPoses,
  assemblySweepRefinements,
  attachDerivedState,
  coverSweepRestPairs,
  createProjectDocument,
  planAssemblySweep,
  runAssemblySweep,
  sortSweptPairs,
  summarizeAssemblySweep,
  summarizeInterference,
  summarizeSweptPairs,
  SWEEP_JOINT_STEPS,
  SWEEP_REFINEMENTS,
  sweepMovedJoints,
  type AssemblySweepCheck
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  IDENTITY_PLACEMENT,
  limitHeldValue,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type AssemblyFrame,
  type BodyClashVerdict,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * AS04 interference through motion (no schema change): the exact pairwise
 * clash query at positions along a joint's sweep or a motion study, for the
 * pairs that move against each other, with each overlap's start and end
 * located by halving the gap where a verdict turns.
 */
const owner = toUserId('user_sweep');

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

const check: AssemblySweepCheck = (document, components, positions, sweep) =>
  adapter.assemblyInterferenceSweep(document, components, positions, sweep);

/** A frame at `x` whose z axis (a slider's travel) is world +X. */
const along = (x: number): AssemblyFrame => ({
  origin: { x, y: 0, z: 0 },
  zAxis: { x: 1, y: 0, z: 0 },
  xAxis: { x: 0, y: 1, z: 0 }
});

/**
 * Three 10 mm cubes: a grounded block at the origin, a pin starting 40 mm
 * to its left on a slider along +X (0 to 80 mm), and a grounded post far
 * away. The pin passes through the block between 30 and 50 mm of travel,
 * fully inside it at 40.
 */
async function rig(
  limits: { min: number; max: number } | null = { min: 0, max: 80 },
  /** Where the block, the pin and the post start. */
  at = [
    { x: 0, y: 0, z: 0 },
    { x: -40, y: 0, z: 0 },
    { x: 0, y: 200, z: 0 }
  ]
) {
  const manager = new CommandManager(createProjectDocument('Slide', owner));
  for (const name of ['Block', 'Pin', 'Post'])
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
  const ids = [...manager.document.bodyOrder] as BodyId[];
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: ids.map((bodyId, index) => ({
        componentId: ['c_block', 'c_pin', 'c_post'][index]!,
        name: ['Block', 'Pin', 'Post'][index]!,
        bodyId,
        grounded: index !== 1,
        placement: { ...IDENTITY_PLACEMENT, translation: at[index]! }
      }))
    })
  );
  manager.execute(
    commandFactories.addAssemblyJoint({
      joint: {
        id: 'j_slide',
        name: 'Slide',
        kind: 'slider',
        parent: { componentId: 'c_block', frame: along(-40) },
        child: { componentId: 'c_pin', frame: along(0) },
        values: [0],
        limits: [limits]
      }
    })
  );
  return manager;
}

async function synced(document: ProjectDocument) {
  return attachDerivedState(document, await adapter.syncDocument(document));
}

const clear: BodyClashVerdict = {
  kind: 'clear',
  touching: false,
  distance: null,
  closest: null,
  atLeast: null
};
const hit: BodyClashVerdict = {
  kind: 'interference',
  volume: 1,
  proof: 'intersect',
  point: null,
  bounds: null,
  complete: true
};
const unknown: BodyClashVerdict = {
  kind: 'unknown',
  reason: 'x',
  message: 'x'
};
/** One position checking pair a·b. */
const at = (value: number, verdict: BodyClashVerdict) => ({
  at: value,
  pairs: [{ a: 'a', b: 'b', verdict }]
});

describe('AS04 interference through motion', () => {
  it('refuses to sweep a joint whose source no longer resolves', async () => {
    const manager = await rig();
    expect(
      planAssemblySweep(
        manager.document,
        { kind: 'joint', jointId: 'j_slide', dof: 0 },
        (id) => id !== manager.document.bodyOrder[0]
      )
    ).toEqual({ ok: false, reason: 'Slide has a stale source.' });
  });

  it('plans only the pairs that move against each other, and stores nothing', async () => {
    const manager = await rig();
    const document = manager.document;
    expect(document.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    const planned = planAssemblySweep(
      document,
      { kind: 'joint', jointId: 'j_slide', dof: 0 },
      () => true
    );
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const { plan } = planned;
    expect(plan.unit).toBe('mm');
    expect([plan.from, plan.to]).toEqual([0, 80]);
    expect(plan.positions).toHaveLength(SWEEP_JOINT_STEPS + 1);
    expect(plan.positions.at(-1)).toBe(80);
    // Block and post never move against each other.
    expect(plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(plan.rest).toEqual([['c_block', 'c_post']]);
    // The pin's pose at 25 mm of travel: 15 mm left of the block.
    const pose = assemblySweepPoses(document.assembly!, plan.source, 25);
    expect(pose.get('c_pin')![12]).toBeCloseTo(-15, 9);
    expect(
      assemblySweepOverrides(document.assembly!, plan.source, 25).overrides.get(
        'j_slide'
      )
    ).toEqual([25]);
  });

  it('refuses what has no range or no relative motion, by name', async () => {
    const unlimited = (await rig(null)).document;
    expect(
      planAssemblySweep(unlimited, {
        kind: 'joint',
        jointId: 'j_slide',
        dof: 0
      })
    ).toEqual({
      ok: false,
      reason: 'Set limits on Slide to give it a range to sweep.'
    });
    expect(
      planAssemblySweep(unlimited, { kind: 'study', studyId: 'nope' })
    ).toEqual({
      ok: false,
      reason: 'That motion study is not in the assembly.'
    });
  });

  it('finds where the pin passes through the block, its worst overlap and the gap either side', async () => {
    const manager = await rig();
    const document = await synced(manager.document);
    const planned = planAssemblySweep(
      document,
      { kind: 'joint', jointId: 'j_slide', dof: 0 },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    const report = await runAssemblySweep(document, planned.plan, check);
    expect(report.missing).toEqual([]);
    expect(report.rest).toEqual([['c_block', 'c_post']]);
    expect(report.step).toBeCloseTo(80 / SWEEP_JOINT_STEPS, 12);
    expect(report.resolution).toBeCloseTo(
      80 / SWEEP_JOINT_STEPS / 2 ** SWEEP_REFINEMENTS,
      12
    );
    // Refinement added positions beyond the even ones.
    expect(report.checked).toBeGreaterThan(SWEEP_JOINT_STEPS + 1);
    const [first, second] = sortSweptPairs(report.pairs);
    expect([first!.a, first!.b]).toEqual(['c_block', 'c_pin']);
    expect(first!.overlaps).toHaveLength(1);
    const { from, to } = first!.overlaps[0]!;
    // Exactly at 30 and 50 the faces only touch: the overlap is open.
    expect(from).toBeGreaterThan(30);
    expect(from - 30).toBeLessThanOrEqual(report.resolution + 1e-9);
    expect(to).toBeLessThan(50);
    expect(50 - to).toBeLessThanOrEqual(report.resolution + 1e-9);
    const worst = first!.worst!;
    expect(worst.verdict.kind).toBe('interference');
    if (worst.verdict.kind === 'interference') {
      expect(worst.verdict.volume).toBeCloseTo(1000, 6);
      expect(worst.at).toBeCloseTo(40, 9);
    }
    expect(first!.unknownAt).toEqual([]);
    // Just outside the overlap the certified gap is under one resolution.
    expect(first!.closest!.distance).toBeLessThanOrEqual(report.resolution);
    // The pin never reaches the post.
    expect([second!.a, second!.b]).toEqual(['c_pin', 'c_post']);
    expect(second!.overlaps).toEqual([]);
    expect(second!.touches).toBe(false);
  }, 240_000);

  it('sweeps a motion study over its timeline in seconds', async () => {
    const manager = await rig();
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'st_pass',
          name: 'Pass through',
          durationS: 2,
          playback: 'once',
          tracks: [
            {
              jointId: 'j_slide',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 80, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const document = await synced(manager.document);
    const planned = planAssemblySweep(
      document,
      { kind: 'study', studyId: 'st_pass' },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.unit).toBe('s');
    expect(planned.plan.positions).toHaveLength(25);
    const report = await runAssemblySweep(document, planned.plan, check);
    const block = report.pairs.find(
      (pair) => pair.a === 'c_block' && pair.b === 'c_pin'
    )!;
    // 30 to 50 mm of travel is 0.75 to 1.25 s.
    expect(block.overlaps).toHaveLength(1);
    expect(block.overlaps[0]!.from).toBeGreaterThan(0.75);
    expect(block.overlaps[0]!.from - 0.75).toBeLessThanOrEqual(
      report.resolution + 1e-9
    );
    expect(block.overlaps[0]!.to).toBeLessThan(1.25);
  }, 240_000);

  it('halves every gap where a verdict turns, narrowing across an unknown position', () => {
    expect(
      assemblySweepRefinements([
        at(0, clear),
        at(1, hit),
        at(2, hit),
        at(3, unknown),
        at(4, clear),
        at(5, clear)
      ])
    ).toEqual([
      { at: 0.5, pairs: [['a', 'b']] },
      // 2 overlaps, 4 does not: 3 decided nothing, so both halves narrow.
      { at: 2.5, pairs: [['a', 'b']] },
      { at: 3.5, pairs: [['a', 'b']] }
    ]);
  });

  it('says how near each turn is known, and leaves out pairs with a part that has no geometry', () => {
    const plan = {
      source: { kind: 'joint' as const, jointId: 'j', dof: 0 },
      unit: 'mm' as const,
      from: 0,
      to: 4,
      positions: [0, 1, 2, 3, 4],
      components: [],
      missing: [],
      pairs: [
        ['a', 'b'],
        ['a', 'gone']
      ] as [string, string][],
      held: [],
      rest: []
    };
    const report = summarizeAssemblySweep(
      plan,
      [at(0, clear), at(1, hit), at(2, hit), at(3, unknown), at(4, clear)],
      ['gone']
    );
    expect(report.missing).toEqual(['gone']);
    expect(report.pairs.map((pair) => `${pair.a}·${pair.b}`)).toEqual(['a·b']);
    expect(report.pairs[0]!.overlaps).toEqual([
      { from: 1, to: 2, fromWithin: 1, toWithin: 2 }
    ]);
    expect(report.pairs[0]!.unknownAt).toEqual([3]);
    expect(report.pairs[0]!.checked).toBe(5);
    expect(summarizeSweptPairs(report)).toEqual({
      overlapping: 1,
      unknown: 1,
      unknownEverywhere: 0,
      onlyUnknown: { positions: 1, checked: 5 },
      touching: 0,
      clear: 0,
      missing: 1,
      unchecked: 0
    });
  });

  it('counts a pair unknown at every sample apart from the clear ones (#2183)', () => {
    // The issue's sweep: 37 samples, the gear pair unknown at each of them,
    // the two other moving pairs clear throughout.
    const positions = Array.from({ length: 37 }, (_, index) => index);
    const plan = {
      source: { kind: 'joint' as const, jointId: 'j', dof: 0 },
      unit: 'mm' as const,
      from: 0,
      to: 36,
      positions,
      components: [],
      missing: [],
      pairs: [
        ['pinion', 'rack'],
        ['plate', 'rack'],
        ['pinion', 'plate']
      ] as [string, string][],
      held: [],
      rest: []
    };
    const report = summarizeAssemblySweep(
      plan,
      positions.map((value) => ({
        at: value,
        pairs: [
          { a: 'pinion', b: 'rack', verdict: unknown },
          { a: 'plate', b: 'rack', verdict: clear },
          { a: 'pinion', b: 'plate', verdict: clear }
        ]
      }))
    );
    expect(report.checked).toBe(37);
    const gears = report.pairs[0]!;
    expect(gears.unknownAt).toHaveLength(37);
    expect(gears.overlaps).toEqual([]);
    expect(summarizeSweptPairs(report)).toEqual({
      overlapping: 0,
      unknown: 1,
      unknownEverywhere: 1,
      onlyUnknown: { positions: 37, checked: 37 },
      touching: 0,
      clear: 2,
      missing: 0,
      unchecked: 0
    });
    // The control: the same sweep with every pair decided is all clear.
    const control = summarizeAssemblySweep(
      plan,
      positions.map((value) => ({
        at: value,
        pairs: plan.pairs.map(([a, b]) => ({ a, b, verdict: clear }))
      }))
    );
    expect(summarizeSweptPairs(control)).toMatchObject({
      overlapping: 0,
      unknown: 0,
      onlyUnknown: null,
      clear: 3
    });
  });

  it('reads a planned position with no verdict as unknown, never as clear', () => {
    const plan = {
      source: { kind: 'joint' as const, jointId: 'j', dof: 0 },
      unit: 'mm' as const,
      from: 0,
      to: 2,
      positions: [0, 1, 2],
      components: [],
      missing: [],
      pairs: [['a', 'b']] as [string, string][],
      held: [],
      rest: []
    };
    // Position 1 came back without the pair; position 2 never came back.
    const report = summarizeAssemblySweep(plan, [
      at(0, clear),
      { at: 1, pairs: [] }
    ]);
    expect(report.pairs[0]!.unknownAt).toEqual([1, 2]);
    expect(report.pairs[0]!.checked).toBe(3);
    expect(summarizeSweptPairs(report)).toMatchObject({ unknown: 1, clear: 0 });
  });

  it('finds the clash at a study playhead that the rest-pose check is clear of (#2154)', async () => {
    // Two 20 × 12 × 10 carriers on parallel sliders, 60 mm apart at rest.
    // One 2 s study drives them +30 and −30 mm: they coincide at 1.00 s.
    const manager = new CommandManager(createProjectDocument('Pass', owner));
    for (const name of ['Base', 'Left', 'Right'])
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions:
            name === 'Base'
              ? { width: 10, height: 10, depth: 10 }
              : { width: 20, height: 12, depth: 10 }
        })
      );
    const ids = [...manager.document.bodyOrder] as BodyId[];
    const start = [
      { x: 0, y: 0, z: -50 },
      { x: 0, y: 0, z: 0 },
      { x: 60, y: 0, z: 0 }
    ];
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: ids.map((bodyId, index) => ({
          componentId: ['c_base', 'c_left', 'c_right'][index]!,
          name: ['Base', 'Left', 'Right'][index]!,
          bodyId,
          grounded: index === 0,
          placement: { ...IDENTITY_PLACEMENT, translation: start[index]! }
        }))
      })
    );
    for (const [id, child, x] of [
      ['j_left', 'c_left', 0],
      ['j_right', 'c_right', 60]
    ] as const)
      manager.execute(
        commandFactories.addAssemblyJoint({
          joint: {
            id,
            name: id,
            kind: 'slider',
            // In the base's own frame, 50 mm above it: world z = 0.
            parent: {
              componentId: 'c_base',
              frame: { ...along(x), origin: { x, y: 0, z: 50 } }
            },
            child: { componentId: child, frame: along(0) },
            values: [0],
            limits: [{ min: -60, max: 60 }]
          }
        })
      );
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'st_cross',
          name: 'Cross',
          durationS: 2,
          playback: 'once',
          tracks: [
            {
              jointId: 'j_left',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 60, easing: 'linear' }
              ]
            },
            {
              jointId: 'j_right',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: -60, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const document = await synced(manager.document);

    // The static check reads the saved values: clear, 40 mm apart, and it
    // stays so whatever position a study or "Show" poses the view at.
    const { operands } = assemblyInterferenceOperands(document, () => true);
    const rest = await adapter.assemblyInterference(document, operands);
    expect(summarizeInterference(rest)).toMatchObject({
      interfering: 0,
      unknown: 0,
      clear: 3
    });
    expect(
      rest.pairs.find((p) => p.a === 'c_left' && p.b === 'c_right')!.verdict
    ).toMatchObject({ kind: 'clear', distance: 40 });

    // The sweep of the study finds the whole-volume clash at its playhead.
    const planned = planAssemblySweep(
      document,
      { kind: 'study', studyId: 'st_cross' },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    const report = await runAssemblySweep(document, planned.plan, check);
    const carriers = report.pairs.find(
      (pair) => pair.a === 'c_left' && pair.b === 'c_right'
    )!;
    expect(carriers.overlaps).toHaveLength(1);
    expect(carriers.worst!.at).toBeCloseTo(1, 9);
    const worst = carriers.worst!.verdict;
    expect(worst.kind).toBe('interference');
    if (worst.kind === 'interference')
      expect(worst.volume).toBeCloseTo(2400, 6);
    // "Show at 1 s" poses both joints there, as overrides the model never
    // stores: the document the static check reads is unchanged.
    const shown = assemblySweepOverrides(
      document.assembly!,
      planned.plan.source,
      carriers.worst!.at
    ).overrides;
    expect([shown.get('j_left'), shown.get('j_right')]).toEqual([[30], [-30]]);
    expect(document.assembly!.joints.map((joint) => joint.values)).toEqual([
      [0],
      [0]
    ]);
  }, 240_000);

  it('checks a pair a study holds away from its rest pose, though it never moves along the study', async () => {
    // Two 20 × 12 × 10 carriers on parallel sliders, 60 mm apart at rest.
    // The study keys both to the same place for its whole length, so their
    // relative pose never changes along it; a pin far away does the moving.
    const manager = new CommandManager(createProjectDocument('Held', owner));
    for (const name of ['Base', 'Left', 'Right', 'Pin'])
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions:
            name === 'Base' || name === 'Pin'
              ? { width: 10, height: 10, depth: 10 }
              : { width: 20, height: 12, depth: 10 }
        })
      );
    const ids = [...manager.document.bodyOrder] as BodyId[];
    const start = [
      { x: 0, y: 0, z: -50 },
      { x: 0, y: 0, z: 0 },
      { x: 60, y: 0, z: 0 },
      { x: 0, y: 300, z: 0 }
    ];
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: ids.map((bodyId, index) => ({
          componentId: ['c_base', 'c_left', 'c_right', 'c_pin'][index]!,
          name: ['Base', 'Left', 'Right', 'Pin'][index]!,
          bodyId,
          grounded: index === 0,
          placement: { ...IDENTITY_PLACEMENT, translation: start[index]! }
        }))
      })
    );
    for (const [id, child, x, y] of [
      ['j_left', 'c_left', 0, 0],
      ['j_right', 'c_right', 60, 0],
      ['j_pin', 'c_pin', 0, 300]
    ] as const)
      manager.execute(
        commandFactories.addAssemblyJoint({
          joint: {
            id,
            name: id,
            kind: 'slider',
            // In the base's own frame, 50 mm above it: world z = 0.
            parent: {
              componentId: 'c_base',
              frame: { ...along(x), origin: { x, y, z: 50 } }
            },
            child: { componentId: child, frame: along(0) },
            values: [0],
            limits: [{ min: -60, max: 60 }]
          }
        })
      );
    const held = (jointId: string, value: number) => ({
      jointId,
      dof: 0,
      keys: [
        { t: 0, value, easing: 'linear' as const },
        { t: 2, value, easing: 'linear' as const }
      ]
    });
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'st_held',
          name: 'Held',
          durationS: 2,
          playback: 'once',
          tracks: [
            held('j_left', 30),
            held('j_right', -30),
            {
              jointId: 'j_pin',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 20, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const document = await synced(manager.document);

    // At rest the carriers are 40 mm apart, and the static check says so.
    const { operands } = assemblyInterferenceOperands(document, () => true);
    const rest = await adapter.assemblyInterference(document, operands);
    expect(
      rest.pairs.find((p) => p.a === 'c_left' && p.b === 'c_right')!.verdict
    ).toMatchObject({ kind: 'clear', distance: 40 });

    const planned = planAssemblySweep(
      document,
      { kind: 'study', studyId: 'st_held' },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    const { plan } = planned;
    // Only the pin moves against the others along the study.
    expect(plan.pairs).toEqual([
      ['c_base', 'c_pin'],
      ['c_left', 'c_pin'],
      ['c_right', 'c_pin']
    ]);
    // The study holds every other pair somewhere the static check did not
    // look: none of them is left to it.
    expect(plan.held).toEqual([
      ['c_base', 'c_left'],
      ['c_base', 'c_right'],
      ['c_left', 'c_right']
    ]);
    expect(plan.rest).toEqual([]);

    const asked: number[] = [];
    const report = await runAssemblySweep(
      document,
      plan,
      (doc, components, positions, sweep) => {
        for (const position of positions)
          if (
            position.pairs.some(([a, b]) => a === 'c_left' && b === 'c_right')
          )
            asked.push(position.at);
        return check(doc, components, positions, sweep);
      }
    );
    // One exact check decides a pose held for the whole study.
    expect(asked).toEqual([0]);
    const carriers = report.pairs.find(
      (pair) => pair.a === 'c_left' && pair.b === 'c_right'
    )!;
    expect(carriers.held).toBe(true);
    expect(carriers.overlaps).toEqual([
      { from: 0, to: 2, fromWithin: 0, toWithin: 0 }
    ]);
    expect(carriers.unknownAt).toEqual([]);
    expect(carriers.checked).toBe(plan.positions.length);
    expect(carriers.worst!.at).toBe(0);
    const worst = carriers.worst!.verdict;
    expect(worst.kind).toBe('interference');
    if (worst.kind === 'interference')
      expect(worst.volume).toBeCloseTo(2400, 6);
    expect(summarizeSweptPairs(report).overlapping).toBe(1);
    expect(report.rest).toEqual([]);
    // A moving pair is not marked held.
    expect(
      report.pairs.find((pair) => pair.a === 'c_left' && pair.b === 'c_pin')!
        .held
    ).toBe(false);
  }, 240_000);

  it('sweeps a study that only holds parts away from rest, and leaves a pair at its rest pose to the static check', async () => {
    const manager = await rig();
    const study = (value: number) =>
      commandFactories.setAssemblyStudy({
        study: {
          id: 'st_hold',
          name: 'Hold',
          durationS: 1,
          playback: 'once',
          tracks: [
            {
              jointId: 'j_slide',
              dof: 0,
              keys: [
                { t: 0, value, easing: 'linear' },
                { t: 1, value, easing: 'linear' }
              ]
            }
          ]
        }
      });
    // Held at 40 mm, the pin sits inside the block for the whole study.
    manager.execute(study(40));
    const planned = planAssemblySweep(
      manager.document,
      { kind: 'study', studyId: 'st_hold' },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toEqual([]);
    expect(planned.plan.held).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(planned.plan.rest).toEqual([['c_block', 'c_post']]);
    // Held where the parts rest, nothing differs from the static check.
    manager.execute(study(0));
    expect(
      planAssemblySweep(
        manager.document,
        { kind: 'study', studyId: 'st_hold' },
        () => true
      )
    ).toEqual({
      ok: false,
      reason: 'This motion moves no part relative to another.'
    });
  });

  it('applies the one verdict of a held pair to every position, unknown included', () => {
    const plan = {
      source: { kind: 'study' as const, studyId: 's' },
      unit: 's' as const,
      from: 0,
      to: 2,
      positions: [0, 1, 2],
      components: [],
      missing: [],
      pairs: [['a', 'b']] as [string, string][],
      held: [
        ['a', 'c'],
        ['b', 'c']
      ] as [string, string][],
      rest: []
    };
    const report = summarizeAssemblySweep(plan, [
      {
        at: 0,
        pairs: [
          { a: 'a', b: 'b', verdict: clear },
          { a: 'a', b: 'c', verdict: unknown }
        ]
      },
      at(1, clear),
      at(2, clear)
    ]);
    expect(report.pairs.map((pair) => [pair.a, pair.b, pair.held])).toEqual([
      ['a', 'b', false],
      ['a', 'c', true],
      ['b', 'c', true]
    ]);
    // Undecided where it was checked: undecided for the whole motion.
    expect(report.pairs[1]!.unknownAt).toEqual([0, 1, 2]);
    // Never answered: unknown throughout, never clear.
    expect(report.pairs[2]!.unknownAt).toEqual([0, 1, 2]);
    expect(report.pairs[2]!.unknownReasons).toEqual([
      'the check returned no result for this position'
    ]);
    expect(summarizeSweptPairs(report)).toMatchObject({
      unknown: 2,
      unknownEverywhere: 2,
      clear: 1
    });
  });

  it('counts the one position a held-only sweep checked, not every position its verdict stands for (#3057)', () => {
    const plan = {
      source: { kind: 'study' as const, studyId: 's' },
      unit: 's' as const,
      from: 0,
      to: 1,
      positions: [0, 0.25, 0.5, 0.75, 1],
      components: [],
      missing: [],
      pairs: [] as [string, string][],
      held: [['a', 'b']] as [string, string][],
      rest: []
    };
    // The sweep asks the held pair at the first position only.
    const report = summarizeAssemblySweep(plan, [at(0, hit)]);
    expect(report.checked).toBe(1);
    expect(report.heldOnly).toBe(true);
    // The verdict still stands for the whole motion.
    expect(report.pairs[0]!.held).toBe(true);
    expect(report.pairs[0]!.overlaps).toEqual([
      { from: 0, to: 1, fromWithin: 0, toWithin: 0 }
    ]);
    expect(report.pairs[0]!.checked).toBe(plan.positions.length);

    // Undecided there: undecided for the whole motion, and said to be held.
    const undecided = summarizeAssemblySweep(plan, [at(0, unknown)]);
    expect(undecided.checked).toBe(1);
    expect(undecided.pairs[0]!.unknownAt).toEqual(plan.positions);
    expect(summarizeSweptPairs(undecided).onlyUnknown).toEqual({
      positions: plan.positions.length,
      checked: plan.positions.length,
      once: 'held'
    });

    // Beside a moving pair the motion was sampled at every position.
    const mixed = summarizeAssemblySweep(
      { ...plan, pairs: [['a', 'c']], held: [['a', 'b']] },
      [
        {
          at: 0,
          pairs: [
            { a: 'a', b: 'c', verdict: clear },
            { a: 'a', b: 'b', verdict: clear }
          ]
        },
        ...[0.25, 0.5, 0.75, 1].map((value) => ({
          at: value,
          pairs: [{ a: 'a', b: 'c', verdict: clear }]
        }))
      ]
    );
    expect(mixed.checked).toBe(plan.positions.length);
    expect(mixed.heldOnly).toBeUndefined();

    // A held pair with a part that has no geometry was not checked: the
    // sweep never says it checked the pose once and the result stands.
    const unchecked = summarizeAssemblySweep(plan, [at(0, unknown)], ['b']);
    expect(unchecked.pairs).toEqual([]);
    expect(unchecked.missing).toEqual(['b']);
    expect(unchecked.heldOnly).toBeUndefined();
  });

  it('counts a refinement the check does not answer as unknown, and never asks the same position twice', async () => {
    const document = (await rig()).document;
    const planned = planAssemblySweep(
      document,
      { kind: 'joint', jointId: 'j_slide', dof: 0 },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    const rounds: number[][] = [];
    // The even positions are answered (the pin is in the block between 30
    // and 50 mm); every refinement comes back without the pair, or without
    // the position at all.
    const report = await runAssemblySweep(
      document,
      planned.plan,
      async (_document, _components, positions) => {
        rounds.push(positions.map((position) => position.at));
        if (rounds.length > 1)
          return {
            positions: positions
              .filter((_position, index) => index % 2 === 0)
              .map((position) => ({ at: position.at, pairs: [] })),
            missing: []
          };
        return {
          positions: positions.map((position) => ({
            at: position.at,
            pairs: position.pairs.map(([a, b]) => ({
              a,
              b,
              verdict:
                a === 'c_block' && position.at > 30 && position.at < 50
                  ? hit
                  : clear
            }))
          })),
          missing: []
        };
      }
    );
    expect(rounds).toHaveLength(1 + SWEEP_REFINEMENTS);
    const refined = rounds.slice(1).flat();
    expect(refined.length).toBeGreaterThan(0);
    expect(new Set(refined).size).toBe(refined.length);
    const pair = report.pairs.find(
      (entry) => entry.a === 'c_block' && entry.b === 'c_pin'
    )!;
    // Every position asked and not answered is listed, never dropped.
    expect(pair.unknownAt).toEqual([...refined].sort((p, q) => p - q));
    expect(pair.checked).toBe(planned.plan.positions.length + refined.length);
    expect(pair.unknownReasons).toEqual([
      'the check returned no result for this position'
    ]);
    expect(summarizeSweptPairs(report)).toMatchObject({
      overlapping: 1,
      unknown: 1,
      unknownEverywhere: 0
    });
    // The pair the refinements never named is untouched by them.
    expect(
      report.pairs.find((entry) => entry.a === 'c_pin' && entry.b === 'c_post')!
        .unknownAt
    ).toEqual([]);
  });

  it('keeps the reason a position could not be checked, for the details (#2388)', () => {
    const plan = {
      source: { kind: 'joint' as const, jointId: 'j', dof: 0 },
      unit: 'mm' as const,
      from: 0,
      to: 2,
      positions: [0, 1, 2],
      components: [],
      missing: [],
      pairs: [['plate', 'stop']] as [string, string][],
      held: [],
      rest: []
    };
    const unbuilt: BodyClashVerdict = {
      kind: 'unknown',
      reason: 'configuration_unavailable',
      message: 'the Wide configuration of Plate could not be built'
    };
    const report = summarizeAssemblySweep(plan, [
      { at: 0, pairs: [{ a: 'plate', b: 'stop', verdict: unbuilt }] },
      { at: 1, pairs: [{ a: 'plate', b: 'stop', verdict: unbuilt }] }
    ]);
    expect(report.pairs[0]!.unknownAt).toEqual([0, 1, 2]);
    // Each distinct reason once, in the order the positions give them.
    expect(report.pairs[0]!.unknownReasons).toEqual([
      'the Wide configuration of Plate could not be built',
      'the check returned no result for this position'
    ]);
  });

  it('sweeps a coupled joint only as far as its mate allows, as Animate does', async () => {
    const document = (await rig(null)).document;
    const set = document.assembly!;
    const coupled: ProjectDocument = {
      ...document,
      assembly: {
        ...set,
        components: set.components.map((c) =>
          c.id === 'c_post' ? { ...c, grounded: false } : c
        ),
        joints: [
          { ...set.joints[0]!, limits: [{ min: 30, max: 32 }] },
          {
            id: 'j_turn',
            name: 'Turn',
            kind: 'revolute',
            parent: { componentId: 'c_block', frame: along(0) },
            child: { componentId: 'c_post', frame: along(0) },
            values: [0],
            limits: [null]
          }
        ],
        couplings: [
          {
            id: 'cp',
            name: 'Turn drives slide',
            driver: { jointId: 'j_turn', dof: 0 },
            driven: { jointId: 'j_slide', dof: 0 },
            ratio: 1,
            offset: 0
          }
        ]
      }
    };
    const planned = planAssemblySweep(
      coupled,
      { kind: 'joint', jointId: 'j_turn', dof: 0 },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect([planned.plan.from, planned.plan.to]).toEqual([30, 32]);
    // Showing a joint position overrides that joint alone.
    expect([
      ...assemblySweepOverrides(
        coupled.assembly!,
        planned.plan.source,
        31
      ).overrides.keys()
    ]).toEqual(['j_turn']);
  });
});

describe('AS04 sweep: a coupled group moves as the solver leads it', () => {
  /**
   * The rig with the post on a revolute that drives the slide, and a study
   * keying both: the turn first, then the slide.
   */
  async function coupledStudy(turn: [number, number], slide: [number, number]) {
    const document = (await rig(null)).document;
    const set = document.assembly!;
    const keys = ([a, b]: [number, number]) => [
      { t: 0, value: a, easing: 'linear' as const },
      { t: 1, value: b, easing: 'linear' as const }
    ];
    return {
      ...document,
      assembly: {
        ...set,
        components: set.components.map((c) =>
          c.id === 'c_post' ? { ...c, grounded: false } : c
        ),
        joints: [
          set.joints[0]!,
          {
            id: 'j_turn',
            name: 'Turn',
            kind: 'revolute' as const,
            parent: { componentId: 'c_block', frame: along(0) },
            child: { componentId: 'c_post', frame: along(0) },
            values: [0],
            limits: [null]
          }
        ],
        couplings: [
          {
            id: 'cp',
            name: 'Turn drives slide',
            driver: { jointId: 'j_turn', dof: 0 },
            driven: { jointId: 'j_slide', dof: 0 },
            ratio: 1,
            offset: 0
          }
        ],
        studies: [
          {
            id: 'st_both',
            name: 'Both',
            durationS: 1,
            playback: 'once' as const,
            tracks: [
              { jointId: 'j_turn', dof: 0, keys: keys(turn) },
              { jointId: 'j_slide', dof: 0, keys: keys(slide) }
            ]
          }
        ]
      }
    } satisfies ProjectDocument;
  }
  const source = { kind: 'study' as const, studyId: 'st_both' };

  it('plans a group as static when only a track the solver does not follow varies', async () => {
    // The turn's track leads the group and holds 0, so the solver keeps the
    // slide at 0 too, whatever its own track asks.
    const document = await coupledStudy([0, 0], [0, 40]);
    const set = document.assembly;
    expect(sweepMovedJoints(set, source)).toEqual(new Set());
    const start = assemblySweepPoses(set, source, 0);
    const end = assemblySweepPoses(set, source, 1);
    expect(end).toEqual(start);
    const planned = planAssemblySweep(document, source, () => true);
    // Nothing moves and nothing is held away from rest: no sweep to run.
    expect(planned.ok).toBe(false);
  });

  it('sweeps the whole group when the track the solver follows varies', async () => {
    const document = await coupledStudy([0, 40], [0, 0]);
    const set = document.assembly;
    expect(sweepMovedJoints(set, source)).toEqual(
      new Set(['j_turn', 'j_slide'])
    );
    const planned = planAssemblySweep(document, source, () => true);
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_block', 'c_post'],
      ['c_pin', 'c_post']
    ]);
  });
});

describe('AS04 sweep: a lead its own limit holds moves no group', () => {
  const source = { kind: 'study' as const, studyId: 'st_both' };
  /**
   * The block, the pin on its slide and the post on a turn that drives the
   * slide. The turn is limited to 0 to 10 and keyed from 20 to 30, so the
   * solver holds it, and the slide it drives, at 10 for the whole study.
   */
  async function clampedLead(
    turn: [number, number] = [20, 30],
    /** The turn's saved value: where the parts rest. */
    saved = 0,
    limit: { min: number; max: number } = { min: 0, max: 10 }
  ) {
    const document = (await rig(null)).document;
    const set = document.assembly!;
    const keys = ([a, b]: [number, number], end: number) => [
      { t: 0, value: a, easing: 'linear' as const },
      { t: end, value: b, easing: 'linear' as const }
    ];
    return {
      ...document,
      assembly: {
        ...set,
        components: set.components.map((c) =>
          c.id === 'c_post' ? { ...c, grounded: false } : c
        ),
        joints: [
          set.joints[0]!,
          {
            id: 'j_turn',
            name: 'Turn',
            kind: 'revolute' as const,
            parent: { componentId: 'c_block', frame: along(0) },
            child: { componentId: 'c_post', frame: along(0) },
            values: [saved],
            limits: [limit]
          }
        ],
        couplings: [
          {
            id: 'cp',
            name: 'Turn drives slide',
            driver: { jointId: 'j_turn', dof: 0 },
            driven: { jointId: 'j_slide', dof: 0 },
            ratio: 1,
            offset: 0
          }
        ],
        studies: [
          {
            id: 'st_both',
            name: 'Both',
            durationS: 15,
            playback: 'once' as const,
            tracks: [{ jointId: 'j_turn', dof: 0, keys: keys(turn, 15) }]
          }
        ]
      }
    } satisfies ProjectDocument;
  }

  it('plans the group as held, as the solver poses it', async () => {
    const document = await clampedLead();
    const set = document.assembly;
    // Every pose of the study is the one pose the limit allows.
    const start = assemblySweepPoses(set, source, 0);
    for (const at of [3.7, 7.5, 15])
      expect(assemblySweepPoses(set, source, at)).toEqual(start);
    expect(sweepMovedJoints(set, source)).toEqual(new Set());
    const planned = planAssemblySweep(document, source, () => true);
    if (!planned.ok) throw new Error(planned.reason);
    // Held at 10, away from the saved 0: checked once each, not swept.
    expect(planned.plan.pairs).toEqual([]);
    expect(planned.plan.held).toEqual([
      ['c_block', 'c_pin'],
      ['c_block', 'c_post'],
      ['c_pin', 'c_post']
    ]);
  });

  it('still sweeps a lead whose keys reach inside its limit', async () => {
    // 5 is inside 0 to 10: the turn runs from 5 up to its limit.
    const moving = await clampedLead([5, 30]);
    expect(sweepMovedJoints(moving.assembly, source)).toEqual(
      new Set(['j_turn', 'j_slide'])
    );
    // A key on the limit itself is not taken as beyond it.
    const onLimit = await clampedLead([10, 30]);
    expect(sweepMovedJoints(onLimit.assembly, source)).toEqual(
      new Set(['j_turn', 'j_slide'])
    );
    // Keys beyond opposite ends pass through the whole range.
    const across = await clampedLead([-20, 30]);
    expect(sweepMovedJoints(across.assembly, source)).toEqual(
      new Set(['j_turn', 'j_slide'])
    );
  });

  /** 34 parts: the three, a rider on its own slide, and 30 fixed ones. */
  function crowd(document: Awaited<ReturnType<typeof clampedLead>>) {
    const set = document.assembly;
    const block = set.components.find((c) => c.id === 'c_block')!;
    const fixed = Array.from({ length: 30 }, (_, index) => ({
      ...block,
      id: `c_fixed_${index}`,
      name: `Fixed ${index}`
    }));
    const crowded: ProjectDocument = {
      ...document,
      assembly: {
        ...set,
        components: [
          ...set.components,
          { ...block, id: 'c_rider', name: 'Rider', grounded: false },
          ...fixed
        ],
        joints: [
          ...set.joints,
          {
            id: 'j_ride',
            name: 'Ride',
            kind: 'slider' as const,
            parent: { componentId: 'c_block', frame: along(0) },
            child: { componentId: 'c_rider', frame: along(0) },
            values: [0],
            limits: [null]
          }
        ],
        studies: [
          {
            ...set.studies[0]!,
            tracks: [
              ...set.studies[0]!.tracks,
              {
                jointId: 'j_ride',
                dof: 0,
                keys: [
                  { t: 0, value: 0, easing: 'linear' as const },
                  { t: 15, value: 40, easing: 'linear' as const }
                ]
              }
            ]
          }
        ]
      }
    };
    expect(crowded.assembly!.components).toHaveLength(34);
    return crowded;
  }

  it('does not refuse a sweep whose moving pairs fit the budget for a group that stands still', async () => {
    // Saved at 10, where the limit holds the group: its pairs are at rest.
    const crowded = crowd(await clampedLead([20, 30], 10));
    const planned = planAssemblySweep(crowded, source, () => true);
    if (!planned.ok) throw new Error(planned.reason);
    // Only the rider moves against anything: 33 pairs at 121 positions.
    expect(planned.plan.positions).toHaveLength(121);
    expect(planned.plan.pairs).toHaveLength(33);
    expect(
      planned.plan.pairs.every(([a, b]) => a === 'c_rider' || b === 'c_rider')
    ).toBe(true);
    expect(planned.plan.pairs.length * planned.plan.positions.length).toBe(
      3993
    );
    expect(planned.plan.held).toEqual([]);
  });

  it('holds a lead whose limit has no width, wherever its keys lie', async () => {
    // 10 to 10 allows one value: keys from 5 to 15 run across it, and the
    // solver clamps every value between them to 10.
    const pinned = { min: 10, max: 10 };
    expect(limitHeldValue(pinned, [5, 15])).toBe(10);
    expect(limitHeldValue(pinned, [10, 30])).toBe(10);
    expect(limitHeldValue(pinned, [-5, 2])).toBe(10);
    // A limit with any width still lets keys across it move.
    expect(limitHeldValue({ min: 10, max: 10.5 }, [5, 15])).toBeNull();

    const document = await clampedLead([5, 15], 10, pinned);
    const set = document.assembly;
    const start = assemblySweepPoses(set, source, 0);
    for (const at of [3.7, 7.5, 15])
      expect(assemblySweepPoses(set, source, at)).toEqual(start);
    expect(sweepMovedJoints(set, source)).toEqual(new Set());

    // Taken as moving, the group's pairs at 121 positions pass the budget
    // and the whole sweep is refused for parts that never move.
    const planned = planAssemblySweep(crowd(document), source, () => true);
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toHaveLength(33);
    expect(
      planned.plan.pairs.every(([a, b]) => a === 'c_rider' || b === 'c_rider')
    ).toBe(true);
    expect(planned.plan.held).toEqual([]);
  });
});

/** A fake check: `verdict(at, a, b)` for every pair asked at every position. */
const answering =
  (
    verdict: (at: number, a: string, b: string) => BodyClashVerdict,
    asked: { at: number; a: string; b: string }[] = []
  ): AssemblySweepCheck =>
  async (_document, _components, positions) => ({
    positions: positions.map((position) => ({
      at: position.at,
      pairs: position.pairs.map(([a, b]) => {
        asked.push({ at: position.at, a, b });
        return { a, b, verdict: verdict(position.at, a, b) };
      })
    })),
    missing: []
  });

/** A study of the rig's slide alone, through `keys` (seconds, value). */
const slideStudy = (durationS: number, keys: [number, number][]) =>
  commandFactories.setAssemblyStudy({
    study: {
      id: 'st_slide',
      name: 'Slide study',
      durationS,
      playback: 'once',
      tracks: [
        {
          jointId: 'j_slide',
          dof: 0,
          keys: keys.map(([t, value]) => ({ t, value, easing: 'linear' }))
        }
      ]
    }
  });

const slideStudySource = { kind: 'study' as const, studyId: 'st_slide' };

describe('AS04 sweep: held is read from the motion, and every pair is accounted for', () => {
  it('sweeps a pair its study moves, though every sample finds it where it started', async () => {
    // The pin goes into the block and back out between the first two of the
    // 25 samples (0 s and 1/24 s): every sampled pose is the rest pose.
    const manager = await rig();
    manager.execute(
      slideStudy(1, [
        [0, 0],
        [0.02, 40],
        [0.04, 0]
      ])
    );
    const planned = planAssemblySweep(
      manager.document,
      slideStudySource,
      () => true
    );
    // The keys move the pin, so its pairs are swept, never taken as held.
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(planned.plan.held).toEqual([]);
    expect(planned.plan.rest).toEqual([['c_block', 'c_post']]);
    const asked: { at: number; a: string; b: string }[] = [];
    const report = await runAssemblySweep(
      manager.document,
      planned.plan,
      answering(() => clear, asked)
    );
    // At every one of the positions, and reported as sampled, not as held.
    expect(
      asked.filter(({ a, b }) => a === 'c_block' && b === 'c_pin')
    ).toHaveLength(planned.plan.positions.length);
    expect(report.pairs.map((pair) => pair.held)).toEqual([false, false]);
  });

  it('sweeps a pair a study moves by less than a pose tolerance would see', async () => {
    // A pin 1,000,010 mm from the block, resting 5 mm out. The study moves
    // it 0.0008 mm, into what it hits at the study's end.
    const manager = await rig({ min: -10, max: 10 }, [
      { x: 0, y: 0, z: 0 },
      { x: 1_000_010, y: 0, z: 0 },
      { x: 0, y: 200, z: 0 }
    ]);
    const document: ProjectDocument = {
      ...manager.document,
      assembly: {
        ...manager.document.assembly!,
        joints: manager.document.assembly!.joints.map((joint) => ({
          ...joint,
          parent: { ...joint.parent, frame: along(1_000_010) },
          values: [5]
        })),
        studies: [
          {
            id: 'st_slide',
            name: 'Creep',
            durationS: 1,
            playback: 'once',
            tracks: [
              {
                jointId: 'j_slide',
                dof: 0,
                keys: [
                  { t: 0, value: 0, easing: 'linear' },
                  { t: 1, value: -0.0008, easing: 'linear' }
                ]
              }
            ]
          }
        ]
      }
    };
    const planned = planAssemblySweep(document, slideStudySource, () => true);
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(planned.plan.held).toEqual([]);
    // Clear everywhere but the last position: the first sample's verdict
    // must not stand in for it.
    const report = await runAssemblySweep(
      document,
      planned.plan,
      answering((at, a) => (at === 1 && a === 'c_block' ? hit : clear))
    );
    const pair = report.pairs.find(
      (p) => p.a === 'c_block' && p.b === 'c_pin'
    )!;
    expect(pair.held).toBe(false);
    expect(pair.overlaps).toHaveLength(1);
    expect(pair.overlaps[0]!.to).toBe(1);
    expect(summarizeSweptPairs(report).overlapping).toBe(1);
  });

  it('holds a pair only when the motion moves no joint between its parts, whatever the poses', async () => {
    const manager = await rig();
    // One value for the whole study: held, away from the rest value 0.
    manager.execute(
      slideStudy(1, [
        [0, 25],
        [1, 25]
      ])
    );
    const held = planAssemblySweep(
      manager.document,
      slideStudySource,
      () => true
    );
    if (!held.ok) throw new Error(held.reason);
    expect(held.plan.pairs).toEqual([]);
    expect(held.plan.held).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(held.plan.rest).toEqual([['c_block', 'c_post']]);
    // A limit clamps this track to one value, so every pose is the same.
    // Its keys still differ: it is swept, and nothing is read off the poses.
    const clamped = await rig({ min: 0, max: 0.5 });
    clamped.execute(
      slideStudy(1, [
        [0, 10],
        [1, 20]
      ])
    );
    const swept = planAssemblySweep(
      clamped.document,
      slideStudySource,
      () => true
    );
    if (!swept.ok) throw new Error(swept.reason);
    expect(swept.plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(swept.plan.held).toEqual([]);
  });

  it('stops asking, and returns no report, once nobody waits for the sweep', async () => {
    const document = (await rig()).document;
    const planned = planAssemblySweep(
      document,
      { kind: 'joint', jointId: 'j_slide', dof: 0 },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    let requests = 0;
    // An overlap from 30 to 50 mm would be refined over four more requests.
    const turning = answering((at, a) =>
      a === 'c_block' && at > 30 && at < 50 ? hit : clear
    );
    await expect(
      runAssemblySweep(
        document,
        planned.plan,
        (...args) => {
          requests += 1;
          return turning(...args);
        },
        () => true
      )
    ).rejects.toThrow('The sweep was abandoned.');
    expect(requests).toBe(1);
  });

  it('leaves two parts that ride one moving joint together to the rest check', async () => {
    const manager = await rig();
    const set = manager.document.assembly!;
    const document: ProjectDocument = {
      ...manager.document,
      assembly: {
        ...set,
        components: set.components.map((c) =>
          c.id === 'c_post' ? { ...c, grounded: false } : c
        ),
        joints: [
          ...set.joints,
          {
            id: 'j_ride',
            name: 'Ride',
            kind: 'rigid',
            parent: { componentId: 'c_pin', frame: along(0) },
            child: { componentId: 'c_post', frame: along(0) },
            values: [],
            limits: []
          }
        ]
      }
    };
    const planned = planAssemblySweep(
      document,
      { kind: 'joint', jointId: 'j_slide', dof: 0 },
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    // The post rides the pin: both move against the block, not each other.
    expect(planned.plan.pairs).toEqual([
      ['c_block', 'c_pin'],
      ['c_block', 'c_post']
    ]);
    expect(planned.plan.held).toEqual([]);
    expect(planned.plan.rest).toEqual([['c_pin', 'c_post']]);
  });

  it('never says no overlap while a pair left at rest has no current static result', async () => {
    // The block and the post are grounded and overlap (5 mm apart). The
    // study holds the pin clear of both, 10 mm from where it rests.
    const manager = await rig({ min: 0, max: 80 }, [
      { x: 0, y: 0, z: 0 },
      { x: -40, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 }
    ]);
    manager.execute(
      slideStudy(1, [
        [0, 10],
        [1, 10]
      ])
    );
    const planned = planAssemblySweep(
      manager.document,
      slideStudySource,
      () => true
    );
    if (!planned.ok) throw new Error(planned.reason);
    expect(planned.plan.pairs).toEqual([]);
    expect(planned.plan.held).toEqual([
      ['c_block', 'c_pin'],
      ['c_pin', 'c_post']
    ]);
    expect(planned.plan.rest).toEqual([['c_block', 'c_post']]);
    const report = await runAssemblySweep(
      manager.document,
      planned.plan,
      answering(() => clear)
    );
    // The sweep checked the pin's two pairs. The third is not its to call.
    expect(report.rest).toEqual([['c_block', 'c_post']]);
    expect(report.unchecked).toEqual([['c_block', 'c_post']]);
    expect(summarizeSweptPairs(report)).toMatchObject({
      overlapping: 0,
      unknown: 0,
      clear: 2,
      unchecked: 1
    });
    // No static result, or one without the pair: still not checked.
    expect(coverSweepRestPairs(report, null).unchecked).toHaveLength(1);
    expect(
      coverSweepRestPairs(report, { pairs: [], missing: ['c_post'] }).unchecked
    ).toHaveLength(1);

    // A current static result decides it, for the whole motion.
    const overlapping = coverSweepRestPairs(report, {
      pairs: [{ a: 'c_block', b: 'c_post', verdict: hit }],
      missing: []
    });
    expect(overlapping.unchecked).toEqual([]);
    expect(
      overlapping.pairs.find((p) => p.a === 'c_block' && p.b === 'c_post')
    ).toMatchObject({
      atRest: true,
      held: false,
      overlaps: [{ from: 0, to: 1, fromWithin: 0, toWithin: 0 }],
      unknownAt: []
    });
    expect(summarizeSweptPairs(overlapping)).toMatchObject({
      overlapping: 1,
      unchecked: 0
    });
    // Undecided at rest is undecided along the motion, never clear.
    const undecided = coverSweepRestPairs(report, {
      pairs: [{ a: 'c_post', b: 'c_block', verdict: unknown }],
      missing: []
    });
    expect(summarizeSweptPairs(undecided)).toMatchObject({
      unknown: 1,
      unknownEverywhere: 1,
      unchecked: 0
    });
    const allClear = coverSweepRestPairs(report, {
      pairs: [{ a: 'c_block', b: 'c_post', verdict: clear }],
      missing: []
    });
    expect(summarizeSweptPairs(allClear)).toMatchObject({
      overlapping: 0,
      unknown: 0,
      clear: 3,
      unchecked: 0
    });
    // The report it was made from is unchanged: covering is repeatable.
    expect(report.pairs).toHaveLength(2);
    expect(coverSweepRestPairs(allClear, null).unchecked).toHaveLength(1);
    // A rest check made while a part was still loading covers nothing.
    const provisional = coverSweepRestPairs(report, {
      pairs: [{ a: 'c_block', b: 'c_post', verdict: clear }],
      missing: [],
      provisional: true
    });
    expect(provisional.unchecked).toEqual([['c_block', 'c_post']]);
    expect(summarizeSweptPairs(provisional)).toMatchObject({ unchecked: 1 });
  });
});
