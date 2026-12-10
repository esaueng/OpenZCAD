import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  assemblySweepGroundedRefusal,
  createProjectDocument,
  planAssemblySweep
} from '@openzcad/document-core';
import {
  IDENTITY_PLACEMENT,
  toUserId,
  type AssemblyFrame,
  type BodyId
} from '@openzcad/shared';

/**
 * #2373: a joint grounded at both ends moves nothing, so a sweep of any of
 * its ranges is refused with that reason, before and when it is planned.
 * Graph only: no kernel, every body taken as live.
 */
const frame = (x: number): AssemblyFrame => ({
  origin: { x, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
});

const live = () => true;

/** Three boxes; a planar joint with finite limits from Base to Plate. */
function rig() {
  const manager = new CommandManager(
    createProjectDocument('Planar', toUserId('user_sweep_grounded'))
  );
  for (const name of ['Base', 'Plate', 'Arm'])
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
        componentId: ['c_base', 'c_plate', 'c_arm'][index]!,
        name: ['Base', 'Plate', 'Arm'][index]!,
        bodyId,
        grounded: index === 0,
        placement: {
          ...IDENTITY_PLACEMENT,
          translation: { x: index * 40, y: 0, z: 0 }
        }
      }))
    })
  );
  manager.execute(
    commandFactories.addAssemblyJoint({
      joint: {
        id: 'j_planar',
        name: 'Planar 1',
        kind: 'planar',
        parent: { componentId: 'c_base', frame: frame(0) },
        child: { componentId: 'c_plate', frame: frame(0) },
        values: [0, 0, 0],
        limits: [
          { min: -5.5, max: 7.25 },
          { min: -12, max: 14 },
          { min: -95, max: 110 }
        ]
      }
    })
  );
  const ground = (componentId: string, grounded: boolean) =>
    manager.execute(
      commandFactories.updateAssemblyComponent({ componentId, grounded })
    );
  return { manager, ground };
}

const planar = (dof: number) =>
  ({ kind: 'joint', jointId: 'j_planar', dof }) as const;

describe('Through motion of a joint grounded at both ends (#2373)', () => {
  it('refuses every range while both ends are grounded, and sweeps again once one is released', () => {
    const { manager, ground } = rig();
    ground('c_plate', true);
    const reason =
      'Both ends of Planar 1 are grounded, so it cannot move. Unfix one of its parts to sweep it.';
    for (const dof of [0, 1, 2]) {
      const set = manager.document.assembly!;
      expect(assemblySweepGroundedRefusal(set, planar(dof))).toBe(reason);
      // The planner names the grounding, not "moves no part".
      expect(planAssemblySweep(manager.document, planar(dof), live)).toEqual({
        ok: false,
        reason
      });
    }

    ground('c_base', false);
    for (const dof of [0, 1, 2]) {
      expect(
        assemblySweepGroundedRefusal(manager.document.assembly!, planar(dof))
      ).toBeNull();
      const planned = planAssemblySweep(manager.document, planar(dof), live);
      expect(planned.ok).toBe(true);
      if (planned.ok)
        expect(planned.plan.pairs).toContainEqual(['c_base', 'c_plate']);
    }
  });

  it('never refuses a joint with a free end, a study, or a joint it does not know', () => {
    const { manager } = rig();
    const set = manager.document.assembly!;
    expect(assemblySweepGroundedRefusal(set, planar(2))).toBeNull();
    expect(
      assemblySweepGroundedRefusal(set, { kind: 'study', studyId: 'none' })
    ).toBeNull();
    expect(
      assemblySweepGroundedRefusal(set, {
        kind: 'joint',
        jointId: 'gone',
        dof: 0
      })
    ).toBeNull();
  });
});
