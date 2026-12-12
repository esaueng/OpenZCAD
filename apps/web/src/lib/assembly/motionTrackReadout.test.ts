import { describe, expect, it } from 'vitest';
import {
  emptyAssemblySet,
  type AssemblyDofLimit,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblyMotionStudy,
  type AssemblySet
} from '@openzcad/shared';
import { trackReadouts } from './motionTrackReadout';

const FRAME: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function joint(
  id: string,
  kind: AssemblyJointKind,
  child: string,
  limit: AssemblyDofLimit | null
): AssemblyJoint {
  return {
    id,
    name: id,
    kind,
    parent: { componentId: 'base', frame: FRAME },
    child: { componentId: child, frame: FRAME },
    values: [0],
    limits: [limit]
  };
}

function assembly(joints: AssemblyJoint[]): AssemblySet {
  return {
    ...emptyAssemblySet(),
    components: ['base', ...joints.map((j) => j.child.componentId)].map(
      (id, index) => ({
        id,
        name: id,
        bodyId: `body_${id}` as AssemblySet['components'][number]['bodyId'],
        grounded: index === 0,
        placement: {
          translation: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 }
        }
      })
    ),
    joints
  };
}

/** One linear track per joint from 0 at 0 s to `end` at 2 s. */
function study(ends: Record<string, number>): AssemblyMotionStudy {
  return {
    id: 'study_1',
    name: 'Motion 1',
    durationS: 2,
    playback: 'loop',
    tracks: Object.entries(ends).map(([jointId, end]) => ({
      jointId,
      dof: 0,
      keys: [
        { t: 0, value: 0, easing: 'linear' },
        { t: 2, value: end, easing: 'linear' }
      ]
    }))
  };
}

describe('trackReadouts (#2155)', () => {
  it.each([
    { kind: 'slider' as const, end: 60, at: 0.5, value: 15 },
    { kind: 'revolute' as const, end: -90, at: 0.5, value: -22.5 }
  ])(
    'reads one value when the $kind joint reaches what its keys ask for',
    ({ kind, end, at, value }) => {
      const set = assembly([joint('j', kind, 'part', { min: -30, max: 20 })]);
      expect(trackReadouts(set, study({ j: end }), at)).toEqual([
        { requested: value, solved: value, limit: null }
      ]);
    }
  );

  it.each([
    // The issue's slider: keyed 0–60 mm, then its maximum tightened to 20.
    {
      kind: 'slider' as const,
      limit: { min: 0, max: 20 },
      end: 60,
      requested: 30,
      solved: 20,
      side: 'max'
    },
    {
      kind: 'revolute' as const,
      limit: { min: -30, max: 180 },
      end: -90,
      requested: -45,
      solved: -30,
      side: 'min'
    }
  ])(
    'reads the solved $kind value and the $side limit when the keys ask past it',
    ({ kind, limit, end, requested, solved, side }) => {
      const set = assembly([joint('j', kind, 'part', limit)]);
      const keyed = study({ j: end });
      expect(trackReadouts(set, keyed, 1)).toEqual([
        { requested, solved, limit: side }
      ]);
      // The keys are read as authored, never rewritten to the limit.
      expect(keyed.tracks[0]?.keys.map((k) => k.value)).toEqual([0, end]);
      // At the limit exactly, nothing holds it short.
      expect(
        trackReadouts(set, keyed, (2 * limit[side as 'min' | 'max']) / end)
      ).toEqual([{ requested: solved, solved, limit: null }]);
    }
  );

  /** Turn A leads Turn B at B = −A / 2; B is limited to ±20°. */
  function coupledPair(): AssemblySet {
    return {
      ...assembly([
        joint('turn_a', 'revolute', 'a', null),
        joint('turn_b', 'revolute', 'b', { min: -20, max: 20 })
      ]),
      couplings: [
        {
          id: 'mesh',
          name: 'Gear ratio',
          driver: { jointId: 'turn_a', dof: 0 },
          driven: { jointId: 'turn_b', dof: 0 },
          ratio: -0.5,
          offset: 0
        }
      ]
    };
  }

  it("reads a coupled lead held by its follower's limit as held, not its own", () => {
    expect(trackReadouts(coupledPair(), study({ turn_a: 80 }), 2)).toEqual([
      { requested: 80, solved: 40, limit: 'held' }
    ]);
  });

  it('reads no hold through a coupling to a stale part, as the viewport solves it', () => {
    // B's part is not built: the coupling ties nothing and A turns freely.
    expect(
      trackReadouts(
        coupledPair(),
        study({ turn_a: 80 }),
        2,
        undefined,
        new Set(['b'])
      )
    ).toEqual([{ requested: 80, solved: 80, limit: null }]);
  });

  it('reads the pose it is given: a loop held short of its keys reads held, not the limit it never reaches', () => {
    // Keyed 0° → 120°, maximum 110°; the loop's reach holds it at 95°.
    const set = assembly([
      joint('crank', 'revolute', 'part', { min: -180, max: 110 })
    ]);
    const keyed = study({ crank: 120 });
    expect(
      trackReadouts(set, keyed, 2, {
        overrides: new Map([['crank', [95]]]),
        drivers: [{ jointId: 'crank', dof: 0 }]
      })
    ).toEqual([{ requested: 120, solved: 95, limit: 'held' }]);
    // Without a loop, the same keys stop at the maximum.
    expect(trackReadouts(set, keyed, 2)).toEqual([
      { requested: 120, solved: 110, limit: 'max' }
    ]);
  });

  it('reads the keys alone for a track whose joint is gone', () => {
    const set = assembly([]);
    expect(trackReadouts(set, study({ gone: 60 }), 1)).toEqual([
      { requested: 30, solved: 30, limit: null }
    ]);
  });
});
