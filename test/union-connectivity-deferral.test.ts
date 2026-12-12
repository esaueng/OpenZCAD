import { describe, expect, it, vi } from 'vitest';
import {
  analyzeUnionConnectivity,
  deferredUnionConnectivity,
  type UnionSolid
} from '../packages/kernel-adapter/src/union-connectivity';

function box(
  solid: number,
  min: [number, number, number],
  max: [number, number, number]
): UnionSolid<number> {
  return {
    solid,
    bounds: {
      min: { x: min[0], y: min[1], z: min[2] },
      max: { x: max[0], y: max[1], z: max[2] }
    }
  };
}

/** The union gate's verdict as it was decided before the deferral. */
function eagerVerdict(
  solids: readonly UnionSolid<number>[],
  distance: (left: number, right: number) => number | null,
  overlap: (left: number, right: number) => boolean,
  accepted: boolean
) {
  const connectivity = analyzeUnionConnectivity(solids, distance, overlap);
  return {
    connectivity,
    disconnected:
      !connectivity.connected && !(connectivity.uncertain && accepted)
  };
}

/** Deterministic xorshift, so a failing case can be replayed by its seed. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

describe('deferred union connectivity', () => {
  const touching = [
    box(1, [0, 0, 0], [10, 10, 10]),
    box(2, [10, 0, 0], [20, 10, 10]),
    box(3, [20, 0, 0], [30, 10, 10])
  ];

  it('never queries a separated pair when adjacent contacts prove connectivity', () => {
    const distance = (a: number, b: number) => (b - a > 1 ? NaN : null);
    const overlap = () => true;
    const expected = eagerVerdict(touching, distance, overlap, false);
    expect(
      deferredUnionConnectivity(touching, distance, overlap).resolve(
        () => false
      )
    ).toEqual(expected);
  });

  it('rejects an invalid gap when adjacent contacts remain unknown despite an accepted fuse', () => {
    const distance = (a: number, b: number) => (b - a > 1 ? NaN : null);
    const overlap = () => false;
    expect(() => eagerVerdict(touching, distance, overlap, true)).toThrow(
      'invalid solid distance'
    );
    expect(() =>
      deferredUnionConnectivity(touching, distance, overlap).resolve(() => true)
    ).toThrow('invalid solid distance');
  });

  it('runs no overlap proof when the accepted fuse already settles it', () => {
    const overlap = vi.fn(() => true);
    const distance = vi.fn(() => null);
    const mutual = [
      touching[0]!,
      touching[1]!,
      box(3, [5, 0, 0], [15, 10, 10])
    ];
    const gate = deferredUnionConnectivity(mutual, distance, overlap);
    expect(distance).toHaveBeenCalledTimes(3);
    const accepted = vi.fn(() => true);
    expect(gate.resolve(accepted)).toMatchObject({
      disconnected: false,
      connectivity: { connected: false, uncertain: true }
    });
    expect(overlap).not.toHaveBeenCalled();
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it('runs no overlap proof and asks nothing when distance connects', () => {
    const overlap = vi.fn(() => false);
    const accepted = vi.fn(() => false);
    expect(
      deferredUnionConnectivity(touching, () => 0, overlap).resolve(accepted)
    ).toMatchObject({ disconnected: false, connectivity: { connected: true } });
    expect(overlap).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
  });

  it('checks the two adjacent contacts before a refused fuse', () => {
    const overlap = vi.fn(() => true);
    const distance = vi.fn(() => null);
    const verdict = deferredUnionConnectivity(
      touching,
      distance,
      overlap
    ).resolve(() => false);
    expect(verdict).toMatchObject({
      disconnected: false,
      connectivity: { connected: true }
    });
    expect(overlap).toHaveBeenCalledTimes(2);
    // Both contacts connect the chain, so the end pair stays unqueried.
    expect(distance).toHaveBeenCalledTimes(2);
    expect(distance).not.toHaveBeenCalledWith(1, 3);
  });

  it('still reports a refused fuse of unproven contact as disconnected', () => {
    const verdict = deferredUnionConnectivity(
      touching,
      () => null,
      () => false
    ).resolve(() => false);
    expect(verdict).toEqual(
      eagerVerdict(
        touching,
        () => null,
        () => false,
        false
      )
    );
    expect(verdict.disconnected).toBe(true);
  });

  it('refuses a malformed distance before any fuse would run', () => {
    expect(() =>
      deferredUnionConnectivity(
        touching,
        () => Number.NaN,
        () => true
      )
    ).toThrow('invalid solid distance');
  });

  it('decides every random arrangement exactly as the eager gate', () => {
    // Boxes on a coarse grid touch, overlap or stand apart; distances are
    // drawn independently of them (unknown, zero, a hair, a real gap), so
    // the kernel answers need not agree with the boxes or with each other.
    for (let seed = 1; seed <= 4000; seed += 1) {
      const next = random(seed);
      const count = 2 + Math.floor(next() * 4);
      const solids = Array.from({ length: count }, (_, index) => {
        const min = [0, 1, 2].map(() => Math.floor(next() * 4) * 5) as [
          number,
          number,
          number
        ];
        const size = [0, 1, 2].map(() => 5 + Math.floor(next() * 2) * 5);
        return box(index, min, [
          min[0] + size[0]!,
          min[1] + size[1]!,
          min[2] + size[2]!
        ]);
      });
      const distances = new Map<string, number | null>();
      const overlaps = new Map<string, boolean>();
      for (let left = 0; left < count; left += 1)
        for (let right = left + 1; right < count; right += 1) {
          const draw = next();
          distances.set(
            `${left}:${right}`,
            draw < 0.4 ? null : draw < 0.6 ? 0 : draw < 0.7 ? 1e-18 : next() * 6
          );
          overlaps.set(`${left}:${right}`, next() < 0.5);
        }
      const distance = (left: number, right: number) =>
        distances.get(`${left}:${right}`)!;
      const overlap = (left: number, right: number) =>
        overlaps.get(`${left}:${right}`)!;
      for (const accepted of [true, false]) {
        const deferred = deferredUnionConnectivity(
          solids,
          distance,
          overlap
        ).resolve(() => accepted);
        const eager = eagerVerdict(solids, distance, overlap, accepted);
        expect(deferred.disconnected, `seed ${seed}`).toBe(eager.disconnected);
        // The warning is written from the analysis only when it is raised.
        if (eager.disconnected)
          expect(deferred.connectivity, `seed ${seed}`).toEqual(
            eager.connectivity
          );
      }
    }
  });
});
