import { describe, expect, it } from 'vitest';
import {
  toBodyId,
  toFeatureId,
  type EdgeTopology,
  type EdgeTopologyReferenceV5
} from '@openzcad/shared';
import {
  closedCircleLoopFrom,
  closedCircleLoopSelections,
  edgeRunFrom,
  edgeRunSelections,
  splitCurveFrom,
  wholeEdgeFrom,
  wholeEdgeSelections
} from './edgeChain';

/** An edge from a polyline given as [x, y, z] points. */
function edge(topologyId: string, points: number[][]): EdgeTopology {
  return { topologyId, hash: 0, points: points.flat() };
}

/**
 * A quarter arc from `from` to `to` about `centre`, sampled coarsely so that a
 * walk reading directions off the polyline sees chords rather than tangents.
 *
 * The kernel does not sample this coarsely — a display arc arrives with 28
 * points — but coarse sampling is what tells a chord-read direction apart from
 * one read off `EdgeCurve.circle`, which is what the tests below need.
 */
function arc(
  topologyId: string,
  centre: [number, number],
  radius: number,
  startDeg: number,
  endDeg: number,
  segments = 6
): EdgeTopology {
  const points: number[][] = [];
  for (let step = 0; step <= segments; step += 1) {
    const angle =
      ((startDeg + ((endDeg - startDeg) * step) / segments) * Math.PI) / 180;
    points.push([
      centre[0] + radius * Math.cos(angle),
      centre[1] + radius * Math.sin(angle),
      0
    ]);
  }
  return edge(topologyId, points);
}

describe('a run of one', () => {
  it('returns the seed when nothing continues from it', () => {
    const edges = [edge('a', [[0, 0, 0], [10, 0, 0]])];
    expect(edgeRunFrom(edges, 'a')).toEqual(['a']);
  });

  it('returns nothing for an edge that is not there', () => {
    expect(edgeRunFrom([], 'missing')).toEqual([]);
  });

  it('keeps an edge whose polyline is too short to have a direction', () => {
    // Degenerate geometry should not make the edge unselectable.
    const edges = [edge('a', [[1, 2, 3]])];
    expect(edgeRunFrom(edges, 'a')).toEqual(['a']);
  });

  it('does not expose an invisible periodic seam as an edge run', () => {
    const seam = edge('seam', [[0, 0, 0], [0, 0, 10]]);
    seam.displayRole = 'seam';
    expect(edgeRunFrom([seam], 'seam')).toEqual([]);
  });
});

describe('walking a smooth run', () => {
  it('follows collinear edges in both directions from the seed', () => {
    const edges = [
      edge('left', [[0, 0, 0], [10, 0, 0]]),
      edge('middle', [[10, 0, 0], [20, 0, 0]]),
      edge('right', [[20, 0, 0], [30, 0, 0]])
    ];
    expect(edgeRunFrom(edges, 'middle')).toEqual([
      'left',
      'middle',
      'right'
    ]);
  });

  it('follows an edge stored back to front', () => {
    // Edge direction is the kernel's choice; a rim does not agree to it.
    const edges = [
      edge('a', [[0, 0, 0], [10, 0, 0]]),
      edge('b', [[20, 0, 0], [10, 0, 0]])
    ];
    expect(edgeRunFrom(edges, 'a')).toEqual(['a', 'b']);
  });

  it('stops at a sharp corner', () => {
    const edges = [
      edge('along-x', [[0, 0, 0], [10, 0, 0]]),
      edge('along-y', [[10, 0, 0], [10, 10, 0]])
    ];
    expect(edgeRunFrom(edges, 'along-x')).toEqual(['along-x']);
  });

  it('ignores an edge that passes nearby without meeting', () => {
    const edges = [
      edge('a', [[0, 0, 0], [10, 0, 0]]),
      edge('gapped', [[10.5, 0, 0], [20, 0, 0]])
    ];
    expect(edgeRunFrom(edges, 'a')).toEqual(['a']);
  });
});

describe('a filleted rim', () => {
  /**
   * The top rim of a box whose four vertical edges have been filleted: four
   * straight runs joined by four quarter arcs, alternating all the way round.
   */
  const rim: EdgeTopology[] = [
    edge('side-s', [[3, 0, 0], [17, 0, 0]]),
    arc('corner-se', [17, 3], 3, -90, 0),
    edge('side-e', [[20, 3, 0], [20, 17, 0]]),
    arc('corner-ne', [17, 17], 3, 0, 90),
    edge('side-n', [[17, 20, 0], [3, 20, 0]]),
    arc('corner-nw', [3, 17], 3, 90, 180),
    edge('side-w', [[0, 17, 0], [0, 3, 0]]),
    arc('corner-sw', [3, 3], 3, 180, 270)
  ];

  it('selects the whole rim from any one of its edges', () => {
    for (const seed of rim) {
      const chain = edgeRunFrom(rim, seed.topologyId);
      expect(chain).toHaveLength(rim.length);
      expect(new Set(chain).size).toBe(rim.length);
      expect(chain).toContain(seed.topologyId);
    }
  });

  it('orders the run so consecutive entries touch', () => {
    const chain = edgeRunFrom(rim, 'side-s');
    const order = chain.map((id) => rim.findIndex((e) => e.topologyId === id));
    // Consecutive around the ring, in one direction or the other.
    const steps = order
      .slice(1)
      .map((value, index) => (value - order[index]! + 8) % 8);
    expect(new Set(steps).size).toBe(1);
  });

  // A test that used to sit here asserted the run on a rim whose arcs were a
  // single chord, "the rim the kernel actually emits". The kernel does not
  // emit that: at the app's real display deflection a quarter arc arrives with
  // 28 points, and it is 28 across three decades of radius because the
  // deflection is size-relative. Deleted rather than relaxed — it was the only
  // thing pinning the 50 degree default and it pinned it for a reason that was
  // never true. What 50 is really holding together is measured against the
  // kernel in `test/edge-chain-characterization.test.ts`.

  it('does not run off the rim onto the wall below it', () => {
    // A vertical edge shares the corner but turns 90 degrees out of the rim.
    const withWall = [
      ...rim,
      edge('wall-se', [[20, 3, 0], [20, 3, -10]])
    ];
    expect(edgeRunFrom(withWall, 'side-s')).not.toContain('wall-se');
  });
});

describe('incidence by vertex identity', () => {
  /** The same edge, with the kernel's vertices attached. */
  function withVertices(
    entry: EdgeTopology,
    vertexIds: [number, number]
  ): EdgeTopology {
    return { ...entry, vertexIds };
  }

  it('refuses two edges that touch in space but name different vertices', () => {
    // Two solids that merely touch. Coincident to the last bit, and still not
    // one run: the kernel considers them separate topology, and the vertex
    // numbering says so.
    const edges = [
      withVertices(edge('left', [[0, 0, 0], [10, 0, 0]]), [0, 1]),
      withVertices(edge('right', [[10, 0, 0], [20, 0, 0]]), [2, 3])
    ];
    expect(edgeRunFrom(edges, 'left')).toEqual(['left']);
  });

  it('joins two edges that name one vertex however far apart their polylines start', () => {
    // The converse, and the reason identity is not a tighter tolerance: a
    // sampler is free to start a polyline away from the edge's own vertex, and
    // the walk must not care.
    const edges = [
      withVertices(edge('left', [[0, 0, 0], [10, 0, 0]]), [0, 1]),
      withVertices(edge('right', [[10.5, 0, 0], [20, 0, 0]]), [1, 2])
    ];
    expect(edgeRunFrom(edges, 'left')).toEqual(['left', 'right']);
  });

  it('answers the same at 1x, 1000x and 0.001x', () => {
    // Nothing in the topological path has a length in it. The geometric
    // fallback is relative to the body, so it does not either.
    for (const scale of [1, 1000, 0.001]) {
      const geometry = [
        edge('left', [[0, 0, 0], [10 * scale, 0, 0]]),
        edge('middle', [[10 * scale, 0, 0], [20 * scale, 0, 0]]),
        edge('corner', [[20 * scale, 0, 0], [20 * scale, 10 * scale, 0]])
      ];
      expect(edgeRunFrom(geometry, 'left'), `${scale}x geometric`).toEqual([
        'left',
        'middle'
      ]);
      const topological = [
        withVertices(geometry[0]!, [0, 1]),
        withVertices(geometry[1]!, [1, 2]),
        withVertices(geometry[2]!, [2, 3])
      ];
      expect(edgeRunFrom(topological, 'left'), `${scale}x topological`).toEqual([
        'left',
        'middle'
      ]);
    }
  });

  it('keeps a closed edge a run of one', () => {
    // A bore rim names one vertex twice. It leaves that vertex and comes back
    // to it, so a run through it has nowhere to go, and the payload cannot say
    // which way it leaves anyway.
    const rim = withVertices(
      arc('bore-rim', [0, 0], 3, 0, 360, 12),
      [0, 0]
    );
    const stem = withVertices(edge('stem', [[3, 0, 0], [3, 0, -10]]), [0, 1]);
    expect(edgeRunFrom([rim, stem], 'bore-rim')).toEqual(['bore-rim']);
    expect(edgeRunFrom([rim, stem], 'stem')).toEqual(['stem']);
  });

  it('falls back to welding for an edge with no vertices of its own', () => {
    // A payload written before `vertexIds` existed, or one edge of it the
    // kernel refused. The rest of the body still walks topologically; this one
    // is reached the old way.
    const edges = [
      withVertices(edge('left', [[0, 0, 0], [10, 0, 0]]), [0, 1]),
      edge('middle', [[10, 0, 0], [20, 0, 0]]),
      withVertices(edge('right', [[20, 0, 0], [30, 0, 0]]), [2, 3])
    ];
    expect(edgeRunFrom(edges, 'left')).toEqual(['left', 'middle', 'right']);
  });
});

describe('the run as selections', () => {
  const bodyId = toBodyId('body-1');

  function reference(lineageName: string): EdgeTopologyReferenceV5 {
    return {
      kind: 'edge',
      producingFeatureId: toFeatureId('feature-1'),
      lineageName,
      currentHash: 0,
      witnessVersion: 1,
      witness: {
        curveType: 'LINE',
        length: 10,
        closed: false,
        endpoints: [
          [0, 0, 0],
          [10_000_000, 0, 0]
        ],
        midpoint: [5_000_000, 0, 0]
      }
    };
  }

  /** Three collinear edges, published the way a referenced body publishes
   *  them: hash and v5 reference alongside the polyline. */
  function referencedRun(): EdgeTopology[] {
    return [
      {
        ...edge('left', [[0, 0, 0], [10, 0, 0]]),
        hash: 11,
        reference: reference('edge.left')
      },
      {
        ...edge('middle', [[10, 0, 0], [20, 0, 0]]),
        hash: 12,
        reference: reference('edge.middle')
      },
      {
        ...edge('right', [[20, 0, 0], [30, 0, 0]]),
        hash: 13,
        reference: reference('edge.right')
      }
    ];
  }

  it('carries hash and reference for every edge of the run', () => {
    // The reference is what lets a chain-selected fillet or chamfer survive an
    // upstream parameter edit: a closed edge's ADR-011 hash embeds its
    // circumference, so persisting the run hash-only fails closed on the first
    // radius change. This mapping once dropped `reference`, and the create
    // form's all-or-nothing guard turned that into zero persisted references.
    const run = referencedRun();
    const selections = edgeRunSelections(run, 'middle', bodyId);
    expect(selections.map((selection) => selection.topologyId)).toEqual([
      'left',
      'middle',
      'right'
    ]);
    selections.forEach((selection, index) => {
      expect(selection.bodyId).toBe(bodyId);
      expect(selection.kind).toBe('edge');
      expect(selection.hash).toBe(run[index]!.hash);
      expect(selection.reference).toBe(run[index]!.reference);
    });
    // The exact guard the create form applies: references are persisted only
    // when every selected edge carries one. A full run must pass it.
    const references = selections.flatMap((selection) =>
      selection.reference?.kind === 'edge' ? [selection.reference] : []
    );
    expect(references).toHaveLength(selections.length);
  });

  it('omits the reference key for an edge the kernel could not prove', () => {
    const run = referencedRun();
    delete run[1]!.reference;
    const selections = edgeRunSelections(run, 'left', bodyId);
    expect(selections.map((selection) => 'reference' in selection)).toEqual([
      true,
      false,
      true
    ]);
  });
});

describe('directions read from the exact curve', () => {
  const circle = (radius: number) => ({
    type: 'CIRCLE',
    circle: {
      center: { x: 0, y: 0, z: 0 },
      axis: { x: 0, y: 0, z: 1 },
      radius
    }
  });

  /** A quarter arc sampled so that its end chord is 11.25 degrees off. */
  const coarse: EdgeTopology = {
    ...arc('arc', [0, 0], 3, -90, 0, 4),
    curve: circle(3)
  };
  const tangentLine = edge('line', [[3, 0, 0], [3, 10, 0]]);

  it('holds a tangent join that the sampled chord would break', () => {
    // At a 5 degree cone the chord's 11.25 degrees is a corner and the true
    // tangent is a straight line. The exact circle is what the walk uses.
    expect(
      edgeRunFrom([coarse, tangentLine], 'arc', { tangentToleranceDeg: 5 })
    ).toEqual(['arc', 'line']);
    const withoutCurve = { ...coarse, curve: undefined };
    expect(
      edgeRunFrom([withoutCurve, tangentLine], 'arc', {
        tangentToleranceDeg: 5
      })
    ).toEqual(['arc']);
  });

  it('ignores a circle that does not describe the edge it is attached to', () => {
    // `EdgeCurve.circle.axis` is unoriented by contract, so the tangent it
    // yields is a line and the polyline picks the direction. A record that
    // disagrees with the polyline outright is not describing this end, and the
    // chord is used instead of a confidently wrong answer.
    const mismatched: EdgeTopology = {
      ...coarse,
      curve: {
        type: 'CIRCLE',
        circle: {
          center: { x: 0, y: 0, z: 0 },
          axis: { x: 0, y: 1, z: 0 },
          radius: 3
        }
      }
    };
    expect(
      edgeRunFrom([mismatched, tangentLine], 'arc', { tangentToleranceDeg: 5 })
    ).toEqual(['arc']);
  });

  it('takes the same run whichever way the unoriented axis points', () => {
    const flipped: EdgeTopology = {
      ...coarse,
      curve: {
        type: 'CIRCLE',
        circle: {
          center: { x: 0, y: 0, z: 0 },
          axis: { x: 0, y: 0, z: -1 },
          radius: 3
        }
      }
    };
    expect(
      edgeRunFrom([flipped, tangentLine], 'arc', { tangentToleranceDeg: 5 })
    ).toEqual(['arc', 'line']);
  });
});

describe('the run index', () => {
  /** `edges` with every read of an edge's polyline counted. */
  function counted(edges: EdgeTopology[]) {
    const reads = { points: 0 };
    const wrapped = edges.map((source) => {
      const copy = { ...source };
      Object.defineProperty(copy, 'points', {
        get() {
          reads.points += 1;
          return source.points;
        }
      });
      return copy;
    });
    return { edges: wrapped, reads };
  }

  it('is built once per edge array, not once per hovered edge', () => {
    // Hover walks the run under every newly hovered edge inside the render
    // frame; re-reading every polyline each time cost a 20k-edge import
    // around 5 ms a hover change.
    const { edges, reads } = counted([
      edge('left', [[0, 0, 0], [10, 0, 0]]),
      edge('middle', [[10, 0, 0], [20, 0, 0]]),
      edge('right', [[20, 0, 0], [30, 0, 0]]),
      edge('up', [[30, 0, 0], [30, 10, 0]])
    ]);
    expect(edgeRunFrom(edges, 'middle')).toEqual(['left', 'middle', 'right']);
    const firstWalk = reads.points;
    expect(firstWalk).toBeGreaterThanOrEqual(edges.length);

    expect(edgeRunFrom(edges, 'left')).toEqual(['left', 'middle', 'right']);
    expect(edgeRunFrom(edges, 'up')).toEqual(['up']);
    // A wider cone walks the same index round the corner.
    expect(edgeRunFrom(edges, 'right', { tangentToleranceDeg: 95 })).toEqual([
      'left',
      'middle',
      'right',
      'up'
    ]);
    expect(reads.points).toBe(firstWalk);
  });

  it('indexes a rebuilt body afresh', () => {
    const before = [
      edge('a', [[0, 0, 0], [10, 0, 0]]),
      edge('b', [[10, 0, 0], [20, 0, 0]])
    ];
    expect(edgeRunFrom(before, 'a')).toEqual(['a', 'b']);
    // A rebuild hands over a new array; the same ids may now meet at a corner.
    const after = [
      edge('a', [[0, 0, 0], [10, 0, 0]]),
      edge('b', [[10, 0, 0], [10, 10, 0]])
    ];
    expect(edgeRunFrom(after, 'a')).toEqual(['a']);
  });

  it('keeps an explicit weld tolerance apart from the derived one', () => {
    const edges = [
      edge('a', [[0, 0, 0], [10, 0, 0]]),
      edge('gapped', [[10.5, 0, 0], [20, 0, 0]])
    ];
    expect(edgeRunFrom(edges, 'a')).toEqual(['a']);
    expect(edgeRunFrom(edges, 'a', { weldTolerance: 1 })).toEqual([
      'a',
      'gapped'
    ]);
    expect(edgeRunFrom(edges, 'a')).toEqual(['a']);
  });
});

describe('a circle split into arcs', () => {
  /** An arc sampled finely, as the kernel samples a display arc. */
  function fineArc(
    topologyId: string,
    radius: number,
    startDeg: number,
    endDeg: number,
    vertexIds?: [number, number],
    exact = false
  ): EdgeTopology {
    const sampled = arc(topologyId, [3, -2], radius, startDeg, endDeg, 32);
    return {
      ...sampled,
      ...(vertexIds ? { vertexIds } : {}),
      ...(exact
        ? {
            curve: {
              type: 'CIRCLE',
              circle: {
                center: { x: 3, y: -2, z: 0 },
                axis: { x: 0, y: 0, z: -1 },
                radius
              }
            }
          }
        : {})
    };
  }

  it('takes both halves of a circle a STEP exporter split in two', () => {
    // The reported bottle: one round rim, two half-circle edges, and a click
    // that lit and selected only half of it.
    const edges = [
      fineArc('upper', 10, 0, 180, [1, 2], true),
      fineArc('lower', 10, 180, 360, [2, 1], true)
    ];
    expect(closedCircleLoopFrom(edges, 'upper').sort()).toEqual([
      'lower',
      'upper'
    ]);
    expect(closedCircleLoopFrom(edges, 'lower').sort()).toEqual([
      'lower',
      'upper'
    ]);
  });

  it('recognises the circle from the samples when the halves are splines', () => {
    // No `curve.circle`: an exporter that writes circles as B-splines.
    const edges = [
      fineArc('a', 4, 30, 150),
      fineArc('b', 4, 150, 270),
      fineArc('c', 4, 270, 390)
    ];
    expect(closedCircleLoopFrom(edges, 'b')).toHaveLength(3);
  });

  it('keeps a single arc when the pieces do not go all the way round', () => {
    const edges = [
      fineArc('a', 10, 0, 120, [1, 2]),
      fineArc('b', 10, 120, 240, [2, 3])
    ];
    expect(closedCircleLoopFrom(edges, 'a')).toEqual(['a']);
  });

  it('keeps a single edge of a smooth loop that is not one circle', () => {
    // A rounded-rectangle rim is a closed tangent run, but a click on one of
    // its lines must not take its corner arcs.
    const r = 2;
    const edges = [
      edge('bottom', [
        [2, 0, 0],
        [8, 0, 0]
      ]),
      arc('br', [8, 2], r, -90, 0, 16),
      edge('right', [
        [10, 2, 0],
        [10, 8, 0]
      ]),
      arc('tr', [8, 8], r, 0, 90, 16),
      edge('top', [
        [8, 10, 0],
        [2, 10, 0]
      ]),
      arc('tl', [2, 8], r, 90, 180, 16),
      edge('left', [
        [0, 8, 0],
        [0, 2, 0]
      ]),
      arc('bl', [2, 2], r, 180, 270, 16)
    ];
    expect(edgeRunFrom(edges, 'br')).toHaveLength(8);
    expect(closedCircleLoopFrom(edges, 'br')).toEqual(['br']);
    expect(closedCircleLoopFrom(edges, 'bottom')).toEqual(['bottom']);
  });

  it('does not join a neighbouring circle of another radius', () => {
    const edges = [
      fineArc('a', 10, 0, 180, [1, 2]),
      fineArc('b', 10.5, 180, 360, [2, 1])
    ];
    expect(closedCircleLoopFrom(edges, 'a')).toEqual(['a']);
  });

  it('publishes every identity of every piece', () => {
    const selections = closedCircleLoopSelections(
      [
        { ...fineArc('upper', 10, 0, 180, [1, 2], true), hash: 7 },
        { ...fineArc('lower', 10, 180, 360, [2, 1], true), hash: 8 }
      ],
      'upper',
      toBodyId('body-1')
    );
    expect(
      selections.map(({ topologyId, hash, kind }) => ({
        topologyId,
        hash,
        kind
      }))
    ).toEqual([
      { topologyId: 'upper', hash: 7, kind: 'edge' },
      { topologyId: 'lower', hash: 8, kind: 'edge' }
    ]);
  });
});

describe('a curve split where it crosses a seam', () => {
  /** An open edge through `points`, running between two kernel vertices. */
  function piece(
    topologyId: string,
    points: number[][],
    vertexIds: [number, number],
    displayRole: 'feature' | 'seam' = 'feature'
  ): EdgeTopology {
    return { ...edge(topologyId, points), vertexIds, displayRole };
  }

  /**
   * The front half of a branch pipe's saddle, cut in two at the main pipe's
   * seam (vertex 2), with that seam running off along the main pipe.
   */
  function saddle(): EdgeTopology[] {
    return [
      saddlePiece('left', 180, 270, [1, 2]),
      saddlePiece('right', 270, 360, [2, 3]),
      piece(
        'seam',
        [
          [-40, -8, 6],
          [0, -8, 6],
          [40, -8, 6]
        ],
        [4, 2],
        'seam'
      )
    ];
  }

  it('takes both halves of the line on a single click', () => {
    expect(splitCurveFrom(saddle(), 'left')).toEqual(['left', 'right']);
    expect(splitCurveFrom(saddle(), 'right')).toEqual(['left', 'right']);
    expect(wholeEdgeFrom(saddle(), 'right')).toEqual(['left', 'right']);
  });

  it('stops where a visible edge meets the vertex', () => {
    // The reported tee before its split seam was hidden: the line along the
    // main pipe is drawn, so the vertex is a real junction of three edges
    // and the click keeps to the one under the pointer.
    const edges = saddle().map((entry) =>
      entry.topologyId === 'seam'
        ? { ...entry, displayRole: 'feature' as const }
        : entry
    );
    expect(splitCurveFrom(edges, 'left')).toEqual(['left']);
  });

  it('keeps a corner even where only two edges meet', () => {
    const edges = [
      piece(
        'a',
        [
          [0, 0, 0],
          [5, 0, 0],
          [10, 0, 0]
        ],
        [1, 2]
      ),
      // 20 degrees off straight: inside the double-click cone, but a corner.
      piece(
        'b',
        [
          [10, 0, 0],
          [10 + 10 * Math.cos(Math.PI / 9), 10 * Math.sin(Math.PI / 9), 0]
        ],
        [2, 3]
      )
    ];
    expect(splitCurveFrom(edges, 'a')).toEqual(['a']);
    expect(edgeRunFrom(edges, 'a')).toEqual(['a', 'b']);
  });

  it('closes a curve cut into several pieces without walking round twice', () => {
    // A whole saddle in four pieces, as the kernel cuts a fused tee's.
    const quarter = (
      id: string,
      from: number,
      to: number,
      vertexIds: [number, number]
    ) => saddlePiece(id, from, to, vertexIds);
    const edges = [
      quarter('q1', 0, 90, [1, 2]),
      quarter('q2', 90, 180, [2, 3]),
      quarter('q3', 180, 270, [3, 4]),
      quarter('q4', 270, 360, [4, 1])
    ];
    const pieces = splitCurveFrom(edges, 'q2');
    expect([...pieces].sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
    expect(new Set(pieces).size).toBe(4);
  });

  it('joins nothing for edges that publish no vertices', () => {
    const edges = saddle().map(({ vertexIds: _vertexIds, ...rest }) => rest);
    expect(splitCurveFrom(edges, 'left')).toEqual(['left']);
  });

  it('answers a hidden seam with nothing and an unknown id with nothing', () => {
    expect(splitCurveFrom(saddle(), 'seam')).toEqual([]);
    expect(splitCurveFrom(saddle(), 'missing')).toEqual([]);
  });

  it('publishes every identity of every piece', () => {
    const edges = saddle().map((entry, index) => ({ ...entry, hash: 20 + index }));
    expect(
      wholeEdgeSelections(edges, 'left', toBodyId('body-1')).map(
        ({ topologyId, hash, kind }) => ({ topologyId, hash, kind })
      )
    ).toEqual([
      { topologyId: 'left', hash: 20, kind: 'edge' },
      { topologyId: 'right', hash: 21, kind: 'edge' }
    ]);
  });
});

/**
 * A stretch of the curve where an 8 mm branch pipe standing on the Z axis
 * meets a 10 mm main pipe lying along X: x = 8 cos t, y = 8 sin t,
 * z = sqrt(100 - y^2), finely sampled between two angles in degrees. Not
 * planar, so no stretch of it is a circle.
 */
function saddlePiece(
  topologyId: string,
  startDeg: number,
  endDeg: number,
  vertexIds: [number, number]
): EdgeTopology {
  const points: number[][] = [];
  const segments = 24;
  for (let step = 0; step <= segments; step += 1) {
    const angle =
      ((startDeg + ((endDeg - startDeg) * step) / segments) * Math.PI) / 180;
    const y = 8 * Math.sin(angle);
    points.push([8 * Math.cos(angle), y, Math.sqrt(100 - y * y)]);
  }
  return { ...edge(topologyId, points), vertexIds };
}
