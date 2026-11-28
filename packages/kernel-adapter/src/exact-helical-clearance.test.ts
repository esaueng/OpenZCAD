import { describe, expect, it } from 'vitest';
import {
  helicalCoilOverlap,
  type HelicalClearanceKernel
} from './exact-helical-clearance';

type Triple = readonly [number, number, number];
type Curve = (t: number) => Triple;
const TAU = 2 * Math.PI;
const X: Triple = [1, 0, 0];
const Z: Triple = [0, 0, 1];
const O: Triple = [0, 0, 0];

/**
 * One edge's curve as the kernel gives it: its exact NURBS form. The edge
 * covers the whole knot domain unless `span` says which part.
 */
interface Nurbs {
  degree: number;
  knots: number[];
  controlPoints: Triple[];
  weights: number[];
  span?: readonly [number, number];
}

const domainOf = (curve: Nurbs): [number, number] => [
  curve.knots[curve.degree]!,
  curve.knots[curve.controlPoints.length]!
];

/** The curve's point at the knot parameter `t`, by de Boor's construction. */
function evaluate(curve: Nurbs, t: number): Triple {
  const { degree, knots, controlPoints, weights } = curve;
  let span = controlPoints.length - 1;
  while (
    span > degree &&
    (knots[span]! > t || knots[span]! === knots[span + 1]!)
  )
    span -= 1;
  const local = Array.from({ length: degree + 1 }, (_unused, index) => {
    const pole = span - degree + index;
    const w = weights[pole]!;
    const [x, y, z] = controlPoints[pole]!;
    return [x * w, y * w, z * w, w];
  });
  for (let round = 1; round <= degree; round += 1) {
    for (let index = degree; index >= round; index -= 1) {
      const knot = span - degree + index;
      const alpha =
        (t - knots[knot]!) / (knots[knot + degree - round + 1]! - knots[knot]!);
      local[index] = local[index]!.map(
        (value, part) => (1 - alpha) * local[index - 1]![part]! + alpha * value
      );
    }
  }
  const [x, y, z, w] = local[degree]!;
  return [x! / w!, y! / w!, z! / w!];
}

/** The curve over [0, 1], for a measure taken from its points. */
const along =
  (curve: Nurbs): Curve =>
  (t) => {
    const [from, to] = curve.span ?? domainOf(curve);
    return evaluate(curve, from + (to - from) * t);
  };

/** A face whose edges are the given curves. */
function faceOf(...edges: Nurbs[]): HelicalClearanceKernel {
  return {
    getFaceEdges: () => Uint32Array.from(edges.map((_edge, index) => index)),
    getEdgeParamSpan: (edge: number) =>
      Float64Array.from(edges[edge]!.span ?? domainOf(edges[edge]!)),
    evaluateEdgeCurve: (edge: number, t: number) =>
      Float64Array.from(evaluate(edges[edge]!, t)),
    getNurbsCurveData: (edge: number) => {
      const { degree, knots, controlPoints, weights } = edges[edge]!;
      return JSON.stringify({
        degree,
        knots,
        controlPoints,
        weights,
        distinctKnots: [...new Set(knots)],
        domain: domainOf(edges[edge]!)
      });
    }
  };
}

/**
 * Bézier pieces of one degree, each beginning where the last ended, as one
 * curve with a knot of full multiplicity at every join.
 */
function chain(
  degree: number,
  pieces: { points: Triple[]; weights?: number[] }[]
): Nurbs {
  const knots = Array.from({ length: degree + 1 }, () => 0);
  const controlPoints: Triple[] = [];
  const weights: number[] = [];
  pieces.forEach((piece, index) => {
    const skip = index === 0 ? 0 : 1;
    controlPoints.push(...piece.points.slice(skip));
    weights.push(...(piece.weights ?? piece.points.map(() => 1)).slice(skip));
    for (let copy = 0; copy < degree; copy += 1) knots.push(index + 1);
  });
  knots.push(pieces.length);
  return { degree, knots, controlPoints, weights };
}

/**
 * The arc `centre + u·cos a + v·sin a` for `a` from `from` to `to`, exact,
 * as rational quadratic pieces of a quarter turn at most. `u` and `v` need
 * be neither unit nor square to one another: an ellipse is such an arc.
 */
function arc(
  centre: Triple,
  u: Triple,
  v: Triple,
  from: number,
  to: number
): Nurbs {
  const count = Math.max(1, Math.ceil(Math.abs(to - from) / (TAU / 4) - 1e-9));
  const at = (angle: number, reach = 1): Triple => [
    centre[0] + reach * (u[0] * Math.cos(angle) + v[0] * Math.sin(angle)),
    centre[1] + reach * (u[1] * Math.cos(angle) + v[1] * Math.sin(angle)),
    centre[2] + reach * (u[2] * Math.cos(angle) + v[2] * Math.sin(angle))
  ];
  return chain(
    2,
    Array.from({ length: count }, (_unused, index) => {
      const a0 = from + ((to - from) * index) / count;
      const a1 = from + ((to - from) * (index + 1)) / count;
      const half = Math.cos((a1 - a0) / 2);
      return {
        points: [at(a0), at((a0 + a1) / 2, 1 / half), at(a1)],
        weights: [1, half, 1]
      };
    })
  );
}

const scaled = (vector: Triple, by: number): Triple => [
  vector[0] * by,
  vector[1] * by,
  vector[2] * by
];

/** A circle of `radius` about `centre` in the plane of the unit `u` and `v`. */
const circle = (centre: Triple, radius: number, u: Triple, v: Triple): Nurbs =>
  arc(centre, scaled(u, radius), scaled(v, radius), 0, TAU);

const segment = (from: Triple, to: Triple): Nurbs =>
  chain(1, [{ points: [from, to] }]);

/** The straight sides of the polygon through `points`, each `[r, z]`, in the XZ plane. */
function polygon(points: readonly (readonly [number, number])[]): Nurbs[] {
  return points.map((from, index) => {
    const to = points[(index + 1) % points.length]!;
    return segment([from[0], 0, from[1]], [to[0], 0, to[1]]);
  });
}

/** The parabola `c0 + c1·s + c2·s²`, exact, cut at the values of `s` given. */
function parabola(
  c0: Triple,
  c1: Triple,
  c2: Triple,
  breaks: readonly number[]
): Nurbs {
  const polar = (a: number, b: number): Triple => [
    c0[0] + (c1[0] * (a + b)) / 2 + c2[0] * a * b,
    c0[1] + (c1[1] * (a + b)) / 2 + c2[1] * a * b,
    c0[2] + (c1[2] * (a + b)) / 2 + c2[2] * a * b
  ];
  return chain(
    2,
    breaks.slice(1).map((to, index) => {
      const from = breaks[index]!;
      return { points: [polar(from, from), polar(from, to), polar(to, to)] };
    })
  );
}

/**
 * A curve no spline holds exactly (a helix), as cubic pieces through its
 * points and along its tangents: near enough for a profile that clears, or
 * fails to, by a tenth of its size.
 */
function fitted(curve: Curve, count: number): Nurbs {
  const tangent = (t: number): Triple => {
    const ahead = curve(t + 1e-6);
    const behind = curve(t - 1e-6);
    return [
      (ahead[0] - behind[0]) / 2e-6,
      (ahead[1] - behind[1]) / 2e-6,
      (ahead[2] - behind[2]) / 2e-6
    ];
  };
  return chain(
    3,
    Array.from({ length: count }, (_unused, index) => {
      const t0 = index / count;
      const t1 = (index + 1) / count;
      const [p0, p1, d0, d1] = [curve(t0), curve(t1), tangent(t0), tangent(t1)];
      const third = 1 / (3 * count);
      return {
        points: [
          p0,
          [p0[0] + d0[0] * third, p0[1] + d0[1] * third, p0[2] + d0[2] * third],
          [p1[0] - d1[0] * third, p1[1] - d1[1] * third, p1[2] - d1[2] * third],
          p1
        ]
      };
    })
  );
}

/** Whether a sweep of the profile about world Z is refused, at one turn unless told. */
const refused = (
  kernel: HelicalClearanceKernel,
  pitch: number,
  turns = 1,
  origin: Triple = O,
  axis: Triple = Z
) => helicalCoilOverlap(kernel, 0, origin, axis, pitch, turns) !== null;

/** The steps the check took to answer. */
function workOf(
  kernel: HelicalClearanceKernel,
  pitch: number
): { refused: boolean; work: number } {
  const stats = { work: 0 };
  const answer = helicalCoilOverlap(kernel, 0, O, Z, pitch, 1, { stats });
  return { refused: answer !== null, work: stats.work };
}

/** The Ø3 mm wire 12 mm out, in the plane through the axis. */
const wire = faceOf(circle([12, 0, 0], 1.5, X, Z));

describe('helicalCoilOverlap', () => {
  it('refuses a full turn that does not carry a round wire clear of itself', () => {
    for (const pitch of [0.1, 2.99, 2.997, -2.997, 2.999925, 3]) {
      expect(helicalCoilOverlap(wire, 0, O, Z, pitch, 1), String(pitch)).toBe(
        `helical sweep coils would overlap: one turn carries the profile ${String(Math.abs(pitch))} along the axis, onto itself`
      );
    }
    expect(refused(wire, 2.997, 6.25)).toBe(true);
  });

  it('refuses coils that only touch, to the model tolerance', () => {
    // Two turns meeting along a curve are not a solid, and a gap under the
    // tolerance (1e-6 mm at this size) is not one the kernel can keep.
    expect(refused(wire, 3 + 1e-9)).toBe(true);
    expect(refused(wire, 3 + 5e-7)).toBe(true);
    expect(refused(wire, 3 + 2e-6)).toBe(false);
  });

  it('builds a turn with clearance', () => {
    expect(refused(wire, 3.0001)).toBe(false);
    expect(refused(wire, 3.02)).toBe(false);
    expect(refused(wire, -3.02, 40)).toBe(false);
  });

  it('asks nothing of a sweep short of a full turn, however near', () => {
    // Until the profile comes back round there is nothing for it to meet;
    // 0.99999999 of a turn is not rounded up to one.
    expect(refused(wire, 2.99, 0.999)).toBe(false);
    expect(refused(wire, 2.997, 0.99999999)).toBe(false);
    expect(refused(wire, 0.1, 0.5)).toBe(false);
    expect(refused(wire, 2.997, 1)).toBe(true);
    expect(refused(wire, 2.997, Number.NaN)).toBe(false);
  });

  it('reads the same wire on an oblique axis (#2188)', () => {
    // The wire of #2188: Ø3 mm at (27.6, 0, −11.2), its plane holding the
    // axis through (18, 0, −4) along (0.6, 0, 0.8). Read from 48 points the
    // kernel made its height 2.9938 mm and built a 2.997 mm pitch.
    const origin: Triple = [18, 0, -4];
    const axis: Triple = [0.6, 0, 0.8];
    const oblique = faceOf(circle([27.6, 0, -11.2], 1.5, X, Z));
    for (const pitch of [2.99, 2.997, -2.997, 3]) {
      expect(refused(oblique, pitch, 1, origin, axis), String(pitch)).toBe(
        true
      );
    }
    expect(refused(oblique, 3.0001, 1, origin, axis)).toBe(false);
    expect(refused(oblique, -3.02, 2, origin, axis)).toBe(false);
  });

  it('finds the tallest point wherever the curves join', () => {
    // The wire as six 60° arcs. With a join 0.01 rad before the highest
    // point, that point lies on an arc a hair inside its end: a search
    // that looks for a peak between an edge's own samples never sees it,
    // and read 2.99985 mm where the wire is 3 mm tall.
    for (const lead of [0.01, 0, -0.01, 0.3, 1e-7]) {
      const arcs = Array.from({ length: 6 }, (_unused, index) => {
        const from = Math.PI / 2 - lead + (index * TAU) / 6;
        return arc(
          [12, 0, 0],
          scaled(X, 1.5),
          scaled(Z, 1.5),
          from,
          from + TAU / 6
        );
      });
      const drawn = faceOf(...arcs);
      expect(refused(drawn, 2.999925), String(lead)).toBe(true);
      expect(refused(drawn, 3), String(lead)).toBe(true);
      expect(refused(drawn, 3.0001), String(lead)).toBe(false);
    }
  });

  it('measures a slanted ellipse along the axis, not from its lowest point to its highest', () => {
    // Semi-axes 4 × 0.5 mm, the long one turned 0.75 rad from the radial
    // direction. It stands 5.501979 mm from lowest point to highest, but a
    // turn moves it straight along the axis, and the longest line along the
    // axis inside it (through its centre) is 1.357528 mm.
    const a = 4;
    const b = 0.5;
    const tilt = 0.75;
    const ellipse = faceOf(
      arc(
        [12, 0, 0],
        [a * Math.cos(tilt), 0, a * Math.sin(tilt)],
        [-b * Math.sin(tilt), 0, b * Math.cos(tilt)],
        0,
        TAU
      )
    );
    const height = 2 * Math.hypot(a * Math.sin(tilt), b * Math.cos(tilt));
    const chord = 2 / Math.hypot(Math.sin(tilt) / a, Math.cos(tilt) / b);
    expect(height).toBeCloseTo(5.501979, 6);
    expect(chord).toBeCloseTo(1.357528, 6);
    for (const pitch of [5.500979, -5.500979, 3, 1.5, chord + 1e-4]) {
      expect(refused(ellipse, pitch), String(pitch)).toBe(false);
    }
    for (const pitch of [chord + 5e-7, chord, chord - 1e-4, -1.3, 0.2]) {
      expect(refused(ellipse, pitch), String(pitch)).toBe(true);
    }
  });

  it('reads straight sides, and a profile that nests in its own copy', () => {
    const rectangle = faceOf(
      ...polygon([
        [11, 0],
        [13, 0],
        [13, 4],
        [11, 4]
      ])
    );
    for (const pitch of [0.5, 3.9, 4, 4 + 5e-7]) {
      expect(refused(rectangle, pitch), String(pitch)).toBe(true);
    }
    expect(refused(rectangle, 4.0001)).toBe(false);
    // A chevron 1 mm thick along the axis and 6 mm tall: each turn sits in
    // the one below like stacked angle iron.
    const chevron = faceOf(
      ...polygon([
        [8, 0],
        [12, 5],
        [16, 0],
        [16, -1],
        [12, 4],
        [8, -1]
      ])
    );
    for (const pitch of [0.9, 1, -1]) {
      expect(refused(chevron, pitch), String(pitch)).toBe(true);
    }
    for (const pitch of [1.0001, 3, 5.9, -1.0001]) {
      expect(refused(chevron, pitch), String(pitch)).toBe(false);
    }
  });

  it('reads curves of many spans, wherever their widest place falls', () => {
    // A lens between two parabolas, 1.5 mm through the middle, each cut
    // into spans so that the middle falls at no knot of either.
    const lens = faceOf(
      parabola([12, 0, 1], [2, 0, 0], [0, 0, -1], [-1, -0.62, -0.11, 0.07, 1]),
      parabola([12, 0, -0.5], [-2, 0, 0], [0, 0, 0.5], [-1, -0.3, 0.44, 0.9, 1])
    );
    for (const pitch of [1.5 - 1e-5, 1.5, 1.5 + 5e-7]) {
      expect(refused(lens, pitch), String(pitch)).toBe(true);
    }
    expect(refused(lens, 1.5001)).toBe(false);
  });

  it('is not misled by a hole', () => {
    // A tube section: the copy meets the outline whatever is cut from the
    // middle, and a hole brings no meeting of its own once the outline
    // clears.
    const outline = circle([12, 0, 0], 3, X, Z);
    const hole = circle([12, 0, 0], 2, X, Z);
    for (const tube of [faceOf(outline, hole), faceOf(hole, outline)]) {
      for (const pitch of [1, 4.5, 5.5, 6]) {
        expect(refused(tube, pitch), String(pitch)).toBe(true);
      }
      expect(refused(tube, 6.0001)).toBe(false);
    }
  });

  describe('a spline, bounded by its control points and never by samples', () => {
    /** The profile under `top`, down to a straight bottom edge at z = −1. */
    const under = (top: Nurbs): HelicalClearanceKernel => {
      const first = along(top)(0);
      const last = along(top)(1);
      return faceOf(
        top,
        segment(last, [last[0], 0, -1]),
        segment([last[0], 0, -1], [first[0], 0, -1]),
        segment([first[0], 0, -1], first)
      );
    };
    /** The highest the curve stands, from points on it. */
    const peakOf = (curve: Nurbs, from = 0, to = 1) => {
      let peak = -Infinity;
      for (let index = 0; index <= 200_000; index += 1) {
        const t = from + ((to - from) * index) / 200_000;
        peak = Math.max(peak, along(curve)(t)[2]);
      }
      return peak;
    };

    it('finds a peak narrower than any spacing of samples', () => {
      // A cubic of 25 control points, 100 mm long and 0.03 mm above z = 0
      // but for one peak 0.08 mm wide that stands 0.05 mm. Its twelve knots
      // there are crowded into 0.0008 of the parameter range, between two
      // of the 705 points a reading of eight pieces to a span looked at:
      // that reading made the curve flat, passed a 1.04 mm pitch, and the
      // kernel built the coil with its caps overlapping.
      const crowded = Array.from(
        { length: 12 },
        (_unused, index) => 0.4534 + (0.0008 * index) / 11
      );
      const knots = [
        ...[0, 0, 0, 0, 0.1, 0.2, 0.3, 0.4],
        ...crowded,
        ...[0.5, 0.6, 0.7, 0.8, 0.9, 1, 1, 1, 1]
      ];
      const controlPoints = Array.from({ length: 25 }, (_unused, index) => {
        const greville =
          (knots[index + 1]! + knots[index + 2]! + knots[index + 3]!) / 3;
        const inPeak =
          knots[index]! >= crowded[0]! && knots[index + 4]! <= crowded[11]!;
        return [10 + 100 * greville, 0, inPeak ? 0.05 : 0.03] as const;
      });
      const top: Nurbs = {
        degree: 3,
        knots,
        controlPoints,
        weights: controlPoints.map(() => 1)
      };
      expect(peakOf(top, 0.453, 0.455)).toBeCloseTo(0.05, 9);
      expect(peakOf(top, 0, 0.4534)).toBeCloseTo(0.03, 9);
      const spiked = under(top);
      // The bottom edge, a turn on, stands at pitch − 1: under the peak.
      for (const pitch of [1.02, 1.0301, 1.04, 1.0499, 1.05, 1.05 + 5e-7]) {
        expect(refused(spiked, pitch), String(pitch)).toBe(true);
      }
      expect(refused(spiked, 1.0501)).toBe(false);
      expect(refused(spiked, -1.0501)).toBe(false);
    });

    it('reads a spline with single knots as tall as it stands', () => {
      // Seven spans joined smoothly, no knot repeated: each piece is cut
      // from the curve where the kernel only names the knot.
      const heights = [0, 0.9, -0.4, 1.3, 0.2, 1.1, -0.3, 0.6, 0.1, 0];
      const top: Nurbs = {
        degree: 3,
        knots: [0, 0, 0, 0, 0.1, 0.25, 0.3, 0.55, 0.7, 0.85, 1, 1, 1, 1],
        controlPoints: heights.map(
          (z, index) => [10 + (4 * index) / 9, 0, z] as const
        ),
        weights: heights.map(() => 1)
      };
      const tall = 1 + peakOf(top);
      const humped = under(top);
      expect(refused(humped, tall - 1e-4)).toBe(true);
      expect(refused(humped, tall + 1e-4)).toBe(false);
      // The same curve rational: its weights pull it toward the control
      // points they favour, and the bound follows.
      const weighted: Nurbs = {
        ...top,
        weights: [1, 2, 0.5, 3, 1, 0.25, 1, 2, 1, 1]
      };
      const pulled = 1 + peakOf(weighted);
      expect(Math.abs(pulled - tall)).toBeGreaterThan(1e-2);
      expect(refused(under(weighted), pulled - 1e-4)).toBe(true);
      expect(refused(under(weighted), pulled + 1e-4)).toBe(false);
    });

    it('agrees with the peak of splines drawn at random, crowded knots and weights among them', () => {
      // Degree 2 to 4, up to 16 control points, a third of the knots
      // crowded into a thousandth of the range, half the weights uneven,
      // the axis sometimes named from 10 km off. The peak is read span by
      // span: read evenly along the whole curve it is missed in a crowded
      // span, as it was by the check.
      let seed = 12345;
      const random = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 2 ** 32;
      };
      let checked = 0;
      for (let drawn = 0; drawn < 60; drawn += 1) {
        const degree = 2 + Math.floor(random() * 3);
        const count = degree + 1 + Math.floor(random() * 12);
        const interior = Array.from({ length: count - degree - 1 }, () =>
          random() < 0.3 ? 0.5 + random() * 1e-3 : random()
        ).sort((a, b) => a - b);
        const top: Nurbs = {
          degree,
          knots: [
            ...Array.from({ length: degree + 1 }, () => 0),
            ...interior,
            ...Array.from({ length: degree + 1 }, () => 1)
          ],
          controlPoints: Array.from({ length: count }, (_unused, index) => [
            10 + (4 * index) / (count - 1),
            0,
            index === 0 || index === count - 1 ? 0 : random() * 2 - 0.5
          ]),
          weights: Array.from({ length: count }, () =>
            random() < 0.5 ? 1 : 0.2 + random() * 4
          )
        };
        let peak = -Infinity;
        let dip = Infinity;
        for (let span = degree; span < count; span += 1) {
          const from = top.knots[span]!;
          const to = top.knots[span + 1]!;
          if (!(to > from)) continue;
          for (let index = 0; index <= 2000; index += 1) {
            const z = evaluate(top, from + ((to - from) * index) / 2000)[2];
            peak = Math.max(peak, z);
            dip = Math.min(dip, z);
          }
        }
        const origin: Triple = [0, 0, random() < 0.3 ? 1e7 : 0];
        const pitch = (random() < 0.5 ? 1 : -1) * (1 + peak);
        // A top that dips through the bottom edge is no profile.
        if (dip < -0.9) continue;
        const name = `${String(drawn)}: ${JSON.stringify(top)}`;
        const profile = under(top);
        expect(
          refused(profile, pitch - Math.sign(pitch) * 1e-4, 1, origin),
          name
        ).toBe(true);
        expect(
          refused(profile, pitch + Math.sign(pitch) * 1e-4, 1, origin),
          name
        ).toBe(false);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(40);
    });

    it('reads only the part of a curve its edge covers', () => {
      // An arch z = 1 − s² drawn for s from −2 to 2, three spans, of which
      // the edge is the part from −0.5 to 0.5: 0.25 mm of arch on a
      // 1.75 mm block. The rest of the curve dips 3 mm below it.
      const arch: Nurbs = {
        ...parabola([12, 0, 1], [2, 0, 0], [0, 0, -1], [-2, -1, 1, 2]),
        span: [1.25, 1.75]
      };
      const capped = faceOf(
        arch,
        ...polygon([
          [13, 0.75],
          [13, -1],
          [11, -1],
          [11, 0.75]
        ]).slice(0, 3)
      );
      expect(refused(capped, 2 - 1e-4)).toBe(true);
      expect(refused(capped, 2 + 1e-4)).toBe(false);
      // Run the other way along the same span, it is the same edge.
      const backward = faceOf(
        { ...arch, span: [1.75, 1.25] },
        ...polygon([
          [13, 0.75],
          [13, -1],
          [11, -1],
          [11, 0.75]
        ]).slice(0, 3)
      );
      expect(refused(backward, 2 - 1e-4)).toBe(true);
      expect(refused(backward, 2 + 1e-4)).toBe(false);
    });
  });

  describe('a profile out of any plane through the axis', () => {
    /**
     * The longest line along `h` inside the curve's image in
     * `(r, h = z − pitch·φ/2π)`, by brute force: the image is an oval, cut
     * here by 400 lines of constant radius. `axis` is square to world X,
     * which the angle is read from.
     */
    function longestChord(curve: Curve, axis: Triple, pitch: number): number {
      const count = 20_000;
      const points = Array.from({ length: count + 1 }, (_unused, index) => {
        const p = curve(index / count);
        const z = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
        const radial: Triple = [
          p[0] - axis[0] * z,
          p[1] - axis[1] * z,
          p[2] - axis[2] * z
        ];
        const phi = Math.atan2(
          radial[1] * axis[2] - radial[2] * axis[1],
          radial[0]
        );
        return [Math.hypot(...radial), z - (pitch * phi) / TAU] as const;
      });
      let low = Infinity;
      let high = -Infinity;
      for (const [radius] of points) {
        low = Math.min(low, radius);
        high = Math.max(high, radius);
      }
      let longest = 0;
      for (let line = 1; line < 400; line += 1) {
        const r = low + ((high - low) * line) / 400;
        let bottom = Infinity;
        let top = -Infinity;
        for (let index = 0; index < count; index += 1) {
          const a = points[index]!;
          const b = points[index + 1]!;
          if (a[0] <= r === b[0] <= r) continue;
          const h = a[1] + ((b[1] - a[1]) * (r - a[0])) / (b[0] - a[0]);
          bottom = Math.min(bottom, h);
          top = Math.max(top, h);
        }
        longest = Math.max(longest, top - bottom);
      }
      return longest;
    }

    it('is measured by the screw, with the pitch and against it', () => {
      // A wire in the XZ plane wound about an axis leaning 30° out of that
      // plane. Its points stand at different angles about the axis, and a
      // turn carries each on by pitch × angle / 2π, so what a turn must
      // clear depends on the pitch and on its sign.
      const lean = Math.PI / 6;
      const axis: Triple = [0, Math.sin(lean), Math.cos(lean)];
      const round = circle([12, 0, 0], 1.5, X, Z);
      const curve = along(round);
      const leaning = faceOf(round);
      for (const pitch of [2.3, 2.45, 2.6, 2.75, 2.9]) {
        for (const signed of [pitch, -pitch]) {
          const chord = longestChord(curve, axis, signed);
          expect(Math.abs(chord - pitch)).toBeGreaterThan(1e-3);
          expect(refused(leaning, signed, 1, O, axis), String(signed)).toBe(
            chord > pitch
          );
        }
      }
      // The two directions do part company: 2.6 mm climbs clear one way
      // and not the other.
      expect(longestChord(curve, axis, 2.6)).toBeGreaterThan(2.6);
      expect(longestChord(curve, axis, -2.6)).toBeLessThan(2.6);
      expect(refused(leaning, 2.6, 1, O, axis)).toBe(true);
      expect(refused(leaning, -2.6, 1, O, axis)).toBe(false);
    });

    it('is followed round the axis past half a turn', () => {
      // A C-shaped strip, 300° of a ring, climbing as it goes round: its
      // angle runs on through ±180° without a jump back. Climbing `rise`
      // faster than the screw per radian, its image is `rise × 300°` tall.
      const sweep = (300 / 360) * TAU;
      const pitch = 6;
      const strip = (rise: number) => {
        const climb = pitch / TAU + rise;
        const at = (radius: number, angle: number): Triple => [
          radius * Math.cos(angle),
          radius * Math.sin(angle),
          4 + climb * angle
        ];
        const helix = (radius: number, from: number, to: number) =>
          fitted((t) => at(radius, from + (to - from) * t), 24);
        return faceOf(
          helix(10, 0, sweep),
          segment(at(10, sweep), at(9, sweep)),
          helix(9, sweep, 0),
          segment(at(9, 0), at(10, 0))
        );
      };
      // Read with a jump at ±180° the 0.9-pitch strip would seem to span
      // 1.08 pitches and be refused.
      expect(refused(strip((0.9 * pitch) / sweep), pitch)).toBe(false);
      expect(refused(strip((1.1 * pitch) / sweep), pitch)).toBe(true);
      // Square to the axis it has no height at all, and climbs clear.
      expect(refused(strip(-pitch / TAU), pitch)).toBe(false);
    });

    it('is read the same wherever it starts, however its curves are cut and ordered', () => {
      // 338° of a ring, climbing as it goes, begun at any angle: the 22°
      // left empty is found whichever edges run across ±180°.
      const sweep = (338 / 360) * TAU;
      const pitch = 6;
      const strip = (
        rise: number,
        start: number,
        cut: number,
        turn: number
      ) => {
        const climb = pitch / TAU + rise;
        const at = (radius: number, angle: number): Triple => [
          radius * Math.cos(start + angle),
          radius * Math.sin(start + angle),
          4 + climb * angle
        ];
        const helix = (radius: number, from: number, to: number) =>
          fitted(
            (t) => at(radius, from + (to - from) * t),
            Math.max(2, Math.ceil(Math.abs(to - from) / 0.25))
          );
        const edges = [
          helix(10, 0, cut * sweep),
          helix(10, cut * sweep, sweep),
          segment(at(10, sweep), at(9, sweep)),
          helix(9, sweep, cut * sweep),
          helix(9, cut * sweep, 0),
          segment(at(9, 0), at(10, 0))
        ];
        return faceOf(...edges.slice(turn), ...edges.slice(0, turn));
      };
      for (const start of [0, 1, 2.5, 3.1, 4.4, 5.9]) {
        for (const cut of [0.03, 0.5, 0.97]) {
          for (let turn = 0; turn < 6; turn += 1) {
            const name = `${String(start)} ${String(cut)} ${String(turn)}`;
            expect(
              refused(strip((0.9 * pitch) / sweep, start, cut, turn), pitch),
              name
            ).toBe(false);
            expect(
              refused(strip((1.1 * pitch) / sweep, start, cut, turn), pitch),
              name
            ).toBe(true);
          }
        }
      }
    });
  });

  it('takes its tolerance from the size of the profile, wherever the axis is taken from', () => {
    // A Ø3 mm wire clears itself by 0.05 mm at a 3.05 mm pitch whether the
    // axis is given a point beside it or one a thousand kilometres along.
    // A tolerance scaled by height above that point made the gap nothing.
    const far: Triple = [0, 0, 1e9];
    expect(refused(wire, 3.05, 1, far)).toBe(false);
    expect(refused(wire, 2.95, 1, far)).toBe(true);
    // Nor does it matter how far from the model's origin the profile sits.
    const distant = faceOf(circle([12, 0, 1e9], 1.5, X, Z));
    for (const origin of [O, far]) {
      expect(refused(distant, 3.05, 1, origin)).toBe(false);
      expect(refused(distant, 2.95, 1, origin)).toBe(true);
    }
  });

  describe('the work it may take', () => {
    /** A straight edge as a cubic of `spans` spans, its control points in line. */
    const straight = (from: Triple, to: Triple, spans: number): Nurbs => {
      const count = spans + 3;
      const interior = Array.from(
        { length: spans - 1 },
        (_unused, index) => (index + 1) / spans
      );
      return {
        degree: 3,
        knots: [0, 0, 0, 0, ...interior, 1, 1, 1, 1],
        controlPoints: Array.from({ length: count }, (_unused, index) => {
          const share = index / (count - 1);
          return [
            from[0] + (to[0] - from[0]) * share,
            from[1] + (to[1] - from[1]) * share,
            from[2] + (to[2] - from[2]) * share
          ] as const;
        }),
        weights: Array.from({ length: count }, () => 1)
      };
    };
    /** The polygon's sides, each drawn as ten spline edges of 64 spans. */
    const splined = (points: readonly (readonly [number, number])[]) =>
      faceOf(
        ...points.flatMap((from, index) => {
          const to = points[(index + 1) % points.length]!;
          return Array.from({ length: 10 }, (_unused, part) =>
            straight(
              [
                from[0] + ((to[0] - from[0]) * part) / 10,
                0,
                from[1] + ((to[1] - from[1]) * part) / 10
              ],
              [
                from[0] + ((to[0] - from[0]) * (part + 1)) / 10,
                0,
                from[1] + ((to[1] - from[1]) * (part + 1)) / 10
              ],
              64
            )
          );
        })
      );

    it('settles a wire in a bounded number of steps', () => {
      for (const pitch of [2.997, 3, 3 + 2e-6, 3.02]) {
        const { work } = workOf(wire, pitch);
        expect(work, String(pitch)).toBeGreaterThan(0);
        expect(work, String(pitch)).toBeLessThan(2000);
      }
    });

    it('settles a rectangle of 40 spline edges without pairing every piece with every other', () => {
      // 2560 spans in all. Paired piece against piece before any work was
      // counted, a clear turn of this profile took 95 million comparisons.
      const rectangle = splined([
        [11, 0],
        [13, 0],
        [13, 4],
        [11, 4]
      ]);
      for (const [pitch, expected] of [
        [4.0001, false],
        [4.5, false],
        [4, true],
        [3.9, true],
        [0.5, true]
      ] as const) {
        const { refused: answer, work } = workOf(rectangle, pitch);
        expect(answer, String(pitch)).toBe(expected);
        expect(work, String(pitch)).toBeGreaterThan(0);
        expect(work, String(pitch)).toBeLessThan(100_000);
      }
    });

    it('settles a nested profile of 60 spline edges, whose every side runs beside its copy', () => {
      const chevron = splined([
        [8, 0],
        [12, 5],
        [16, 0],
        [16, -1],
        [12, 4],
        [8, -1]
      ]);
      for (const [pitch, expected] of [
        [1.0001, false],
        [3, false],
        [1, true],
        [0.9, true]
      ] as const) {
        const { refused: answer, work } = workOf(chevron, pitch);
        expect(answer, String(pitch)).toBe(expected);
        expect(work, String(pitch)).toBeLessThan(400_000);
      }
    });

    it('refuses, and says so, when the work allowed runs out', () => {
      // A turn that clears, given too little to show it: refused, never
      // passed. The allowance covers the reading of the curves too, so
      // none of the check runs uncounted.
      const needed = workOf(wire, 3.0001);
      expect(needed.refused).toBe(false);
      for (const maxWork of [0, 1, 10, needed.work - 1]) {
        const stats = { work: 0 };
        expect(
          helicalCoilOverlap(wire, 0, O, Z, 3.0001, 1, { maxWork, stats }),
          String(maxWork)
        ).toBe(
          `helical sweep coils could not be checked: the profile was not shown clear of itself one turn on within ${String(maxWork)} steps`
        );
        expect(stats.work).toBeGreaterThan(maxWork);
      }
      expect(
        helicalCoilOverlap(wire, 0, O, Z, 3.0001, 1, { maxWork: needed.work })
      ).toBeNull();
    });
  });

  it('answers nothing for a profile it cannot read, leaving the kernel to refuse', () => {
    // Touching the axis, where the angle has no value.
    const onAxis = circle([1.5, 0, 0], 1.5, X, Z);
    expect(helicalCoilOverlap(faceOf(onAxis), 0, O, Z, 0.5, 1)).toBeNull();
    // Across it.
    const across = circle([1, 0, 0], 1.5, X, Z);
    expect(helicalCoilOverlap(faceOf(across), 0, O, Z, 0.5, 1)).toBeNull();
    // A side lying along it.
    const half = faceOf(
      arc([0, 0, 0], scaled(X, 2), scaled(Z, 2), -TAU / 4, TAU / 4),
      segment([0, 0, 2], [0, 0, -2])
    );
    expect(helicalCoilOverlap(half, 0, O, Z, 0.5, 1)).toBeNull();
    // Round the axis, which leaves no side of it empty.
    const round = circle([0, 0, 0], 5, X, [0, 1, 0]);
    expect(helicalCoilOverlap(faceOf(round), 0, O, Z, 0.5, 1)).toBeNull();
    expect(helicalCoilOverlap(faceOf(), 0, O, Z, 0.5, 1)).toBeNull();
    const broken: HelicalClearanceKernel = {
      ...wire,
      getFaceEdges: () => {
        throw new Error('invalid face handle');
      }
    };
    expect(helicalCoilOverlap(broken, 0, O, Z, 0.5, 1)).toBeNull();
    const torn: HelicalClearanceKernel = {
      ...wire,
      evaluateEdgeCurve: (edge, t) =>
        t > 1.9 && t < 2.1
          ? Float64Array.of(Number.NaN, 0, 0)
          : wire.evaluateEdgeCurve(edge, t)
    };
    expect(helicalCoilOverlap(torn, 0, O, Z, 2.997, 1)).toBeNull();
    // Curve data that is not the edge's: another arc between the same ends.
    const upper = arc([12, 0, 0], scaled(X, 1.5), scaled(Z, 1.5), 0, TAU / 2);
    const lower = arc([12, 0, 0], scaled(X, 1.5), scaled(Z, -1.5), 0, TAU / 2);
    const mismatched: HelicalClearanceKernel = {
      ...faceOf(upper, lower),
      getNurbsCurveData: () => faceOf(upper).getNurbsCurveData(0)
    };
    expect(helicalCoilOverlap(mismatched, 0, O, Z, 2.997, 1)).toBeNull();
    // A weight that is not positive: the control points no longer hold
    // the curve.
    const unweighted = circle([12, 0, 0], 1.5, X, Z);
    unweighted.weights[1] = -unweighted.weights[1]!;
    expect(
      helicalCoilOverlap(faceOf(unweighted), 0, O, Z, 2.997, 1)
    ).toBeNull();
  });
});
