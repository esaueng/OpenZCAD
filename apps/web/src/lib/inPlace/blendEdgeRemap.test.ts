import { describe, expect, it } from 'vitest';
import type { BodyId, EdgeTopology } from '@openzcad/shared';
import {
  blendInputPredecessor,
  edgePickOf,
  refreshedEdgePicks,
  remappedBlendEdge
} from './blendEdgeRemap';
import type { EdgePick } from './tools';

const target = 'body_input' as BodyId;

function line(
  hash: number,
  from: [number, number, number],
  to: [number, number, number]
): EdgeTopology {
  return {
    topologyId: `e${hash}`,
    hash,
    curve: { type: 'LINE' },
    points: [...from, ...to]
  };
}

// The top of a 60 × 26 × 44 box: the chamfered x-max edge is gone from the
// result, and the two edges meeting it are cut 5 mm and 2 mm short.
const INPUT = [
  line(1, [0, 0, 44], [60, 0, 44]),
  line(2, [60, 0, 44], [60, 26, 44]),
  line(3, [60, 26, 44], [0, 26, 44]),
  line(4, [60, 0, 0], [60, 0, 44]),
  line(5, [60, 26, 0], [60, 26, 44])
];

describe('remapped blend edge', () => {
  it('keeps an unblended edge found on the input', () => {
    const onInput = { bodyId: target, hash: 7, topologyId: 'e7' } as EdgePick;
    expect(remappedBlendEdge(onInput, target, 7, true)).toBe(onInput);
  });

  it('refuses an edge the blend reshaped instead of storing a pick the refresh drops', () => {
    // Regression: the result body's hash was stored on the input body, the
    // pick refresh found no such edge, removed it, and said a saved pick no
    // longer existed.
    expect(remappedBlendEdge(null, target, 99, true)).toBe('reshaped');
  });

  it('names the input edge a shortened edge was cut from (#2275)', () => {
    const predecessor = {
      bodyId: target,
      hash: 1,
      topologyId: 'e1'
    } as EdgePick;
    expect(remappedBlendEdge(null, target, 99, true, predecessor)).toBe(
      predecessor
    );
  });

  it('leaves the hash to the validated commit when the input topology is unknown', () => {
    expect(remappedBlendEdge(null, target, 99, false)).toEqual({
      bodyId: target,
      hash: 99,
      topologyId: ''
    });
    expect(remappedBlendEdge(null, target, undefined, false)).toBeNull();
  });
});

/** The input edge `clicked` lies along, `clicked` drawn on the result. */
const holder = (clicked: EdgeTopology, input = INPUT) =>
  blendInputPredecessor(clicked, [{ topology: { edges: [clicked] } }], {
    topology: { edges: input }
  });

describe('blend input predecessor', () => {
  it('maps an edge the blend shortened to the one input edge it lies along', () => {
    // Regression (#2275): the adjoining Top · Front edge, cut 5 mm short at
    // the chamfered corner, was refused as reshaped.
    expect(holder(line(90, [0, 0, 44], [55, 0, 44]), INPUT)).toBe(INPUT[0]);
    // Either direction, and shortened at the other end.
    expect(holder(line(91, [60, 0, 42], [60, 0, 0]), INPUT)).toBe(INPUT[3]);
  });

  it('refuses an edge the blend made', () => {
    // The chamfer's set-back edge on the top face, parallel to the edge it
    // replaced but not on it.
    expect(holder(line(92, [55, 0, 44], [55, 26, 44]), INPUT)).toBeNull();
    // Its cross edge, which leaves the input's lines.
    expect(holder(line(93, [60, 0, 42], [55, 0, 44]), INPUT)).toBeNull();
  });

  it('refuses an edge that only partly lies along an input edge', () => {
    expect(holder(line(94, [-5, 0, 44], [55, 0, 44]), INPUT)).toBeNull();
  });

  it('does not scale its tolerance with the length of a long edge', () => {
    // Review of #2275: a 0.01 mm chamfer on a 20 m edge sets its band edge
    // 0.01 mm off the line, inside a length-scaled 0.02 mm allowance, so the
    // band edge named the chamfered edge itself.
    const long = [line(7, [0, 0, 44], [20_000, 0, 44])];
    expect(holder(line(99, [0, 0.01, 44], [19_999.99, 0.01, 44]), long)).toBe(
      null
    );
    expect(holder(line(100, [0, 0, 44], [19_999.99, 0, 44]), long)).toBe(
      long[0]
    );
  });

  it('keeps ambiguity explicit', () => {
    const overlapping = [...INPUT, line(6, [10, 0, 44], [50, 0, 44])];
    expect(holder(line(95, [20, 0, 44], [40, 0, 44]), overlapping)).toBe(
      'ambiguous'
    );
  });

  it('reads the clicked edge from the drawn body first, and needs the input', () => {
    const shortened = line(98, [0, 0, 44], [55, 0, 44]);
    const made = { ...line(98, [55, 0, 44], [55, 26, 44]) };
    const input = { topology: { edges: INPUT } };
    expect(
      blendInputPredecessor(
        { hash: 98 },
        [{ topology: { edges: [shortened] } }, { topology: { edges: [made] } }],
        input
      )
    ).toBe(INPUT[0]);
    expect(
      blendInputPredecessor(
        { topologyId: 'e98' },
        [undefined, { topology: { edges: [shortened] } }],
        input
      )
    ).toBe(INPUT[0]);
    expect(
      blendInputPredecessor({ hash: 98 }, [{ topology: { edges: [] } }], input)
    ).toBeNull();
    expect(
      blendInputPredecessor(
        { hash: 98 },
        [{ topology: { edges: [shortened] } }],
        undefined
      )
    ).toBeNull();
  });

  it('refuses curved and degenerate edges', () => {
    expect(
      holder({
        ...line(96, [0, 0, 44], [55, 0, 44]),
        curve: { type: 'CIRCLE' }
      })
    ).toBeNull();
    expect(holder(line(97, [10, 0, 44], [10, 0, 44]), INPUT)).toBeNull();
  });
});

describe('edge picks follow the model (#2286)', () => {
  it('records both drawn ends of the edge', () => {
    expect(
      edgePickOf(target, line(1, [0, 0, 44], [60, 0, 44]), null)
    ).toMatchObject({
      start: { x: 0, y: 0, z: 44 },
      end: { x: 60, y: 0, z: 44 }
    });
  });

  it('re-places a pick whose near end alone moved', () => {
    // A two-point polyline's middle sample is its far end, so only the near
    // end says the edge grew: without it the pick, and the fillet station
    // placed from it, stayed where the edge was.
    const stored = edgePickOf(target, line(1, [0, 0, 44], [60, 0, 44]), null);
    const grown = line(1, [-20, 0, 44], [60, 0, 44]);
    const representations = {
      [target]: { topology: { edges: [grown] } }
    } as never;
    const pick = (bodyId: string) => edgePickOf(bodyId as BodyId, grown, null);
    const { edges, moved } = refreshedEdgePicks(
      [stored],
      representations,
      pick
    );
    expect(moved).toBe(true);
    expect(edges[0]?.start).toEqual({ x: -20, y: 0, z: 44 });
    const again = refreshedEdgePicks(edges, representations, pick);
    expect(again.moved).toBe(false);
    expect(again.edges[0]).toBe(edges[0]);
  });
});
