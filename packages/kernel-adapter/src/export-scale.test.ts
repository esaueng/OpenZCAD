import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ARENA_ENTITY_TOLERANCE,
  restateArenaTolerances,
  writeRestatingStamps
} from './export-scale';

const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(bytes)) as {
    vertices: { point: number[]; tolerance: number | null }[];
    edges: { start: number; tolerance: number | null; curve: unknown }[];
    faces: unknown[];
  };

/** `value` is `expected` plus at most the 1e-8 relative rounding headroom. */
function expectRestated(value: number | null | undefined, expected: number) {
  expect(value).toBeGreaterThanOrEqual(expected);
  expect(value! / expected - 1).toBeLessThanOrEqual(1.0000001e-8);
}

const ARENA = {
  version: 3,
  vertices: [
    { point: [0.02, 0.043, -0.013], tolerance: 1e-7 },
    { point: [0.03, 0.043, -0.016], tolerance: 2e-8 }
  ],
  edges: [
    { start: 0, end: 1, curve: 'Line', tolerance: 1e-7 },
    { start: 1, end: 0, curve: 'Line', tolerance: null },
    { start: 0, end: 1, curve: 'Line', tolerance: 3e-8 }
  ],
  faces: [{ outer_wire: 0, inner_wires: [], surface: 'Plane' }]
};

describe('restateArenaTolerances (#2307)', () => {
  it('restates every stamp in the enlarged unit and touches nothing else', () => {
    const out = decode(restateArenaTolerances(encode(ARENA), 10));
    expectRestated(out.vertices[0]!.tolerance, 1e-7 * 10);
    expectRestated(out.vertices[1]!.tolerance, 2e-8 * 10);
    expectRestated(out.edges[0]!.tolerance, 1e-7 * 10);
    expectRestated(out.edges[2]!.tolerance, 3e-8 * 10);
    // An unstamped edge stays unstamped: it takes its vertices' stamps.
    expect(out.edges[1]!.tolerance).toBeNull();
    expect(out.vertices.map((vertex) => vertex.point)).toEqual(
      ARENA.vertices.map((vertex) => vertex.point)
    );
    expect(out.edges.map((edge) => edge.curve)).toEqual(
      ARENA.edges.map((edge) => edge.curve)
    );
    expect(out.faces).toEqual(ARENA.faces);
  });

  it('clamps to the kernel maximum, which a metre-to-millimetre default stamp reaches', () => {
    const out = decode(restateArenaTolerances(encode(ARENA), 1000));
    expect(out.vertices[0]!.tolerance).toBe(MAX_ARENA_ENTITY_TOLERANCE);
    expect(out.edges[0]!.tolerance).toBe(MAX_ARENA_ENTITY_TOLERANCE);
    expectRestated(out.vertices[1]!.tolerance, 2e-8 * 1000);
    expect(MAX_ARENA_ENTITY_TOLERANCE).toBe(1000 * 1e-7);
  });

  it('refuses a stamp the kernel maximum would cut below what the model was built to', () => {
    const arena = {
      ...ARENA,
      vertices: [{ point: [0, 0, 0], tolerance: 1e-6 }]
    };
    expect(() => restateArenaTolerances(encode(arena), 1000)).toThrow(
      /kernel maximum/
    );
    expectRestated(
      decode(restateArenaTolerances(encode(arena), 10)).vertices[0]!.tolerance,
      1e-6 * 10
    );
  });

  it('refuses a scale that is not a positive number', () => {
    for (const scale of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => restateArenaTolerances(encode(ARENA), scale)).toThrow(
        /positive/
      );
    }
  });
});

describe('writeRestatingStamps (#2307)', () => {
  const arena = encode(ARENA);
  const refusal = new Error('refused');

  it('restates only what the writer refuses', () => {
    const accepts = vi.fn(() => 'file');
    expect(writeRestatingStamps(arena, 10, accepts)).toBe('file');
    expect(accepts.mock.calls).toEqual([[arena, false]]);
    const refusesPlain = vi.fn((_arena: Uint8Array, restated: boolean) => {
      if (!restated) throw refusal;
      return 'file';
    });
    expect(writeRestatingStamps(arena, 10, refusesPlain)).toBe('file');
    expect(refusesPlain.mock.calls).toEqual([
      [arena, false],
      [restateArenaTolerances(arena, 10), true]
    ]);
  });

  it('keeps the first refusal where restating cannot help', () => {
    const refuses = vi.fn((_arena: Uint8Array, restated: boolean): string => {
      throw restated ? new Error('restated') : refusal;
    });
    // Refused again; past the kernel maximum; not enlarged.
    for (const [scale, writes] of [
      [10, 2],
      [1e6, 1],
      [1, 1],
      [0.1, 1]
    ] as const) {
      refuses.mockClear();
      expect(() => writeRestatingStamps(arena, scale, refuses)).toThrow(
        refusal
      );
      expect(refuses).toHaveBeenCalledTimes(writes);
    }
  });
});
