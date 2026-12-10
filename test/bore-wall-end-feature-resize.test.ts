import { describe, expect, it } from 'vitest';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { resizeThroughHole } from '../packages/kernel-adapter/src/exact-direct-edit-ops';
import {
  measureFaceGeometry,
  requireThroughHole
} from '../packages/kernel-adapter/src/exact-measure';

// #2794: widening one wall of a bore that ends on a bead, a conical step down
// to a narrower bore, or a round on a shoulder's concave corner ran the
// cutter past the wall's end by its overtravel, and the full-depth fallback
// (or, beside a cone, the only cut) widened the whole hole: the bead, the
// cone, the round and the far wall were all cut away. The wall now stops
// exactly at its rim and every other face is left as it was.
const STOCK = { radius: 13, height: 16 };
const BORE = 10.9;
const WIDER = 12.5;

const at = (z: number) =>
  new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1]);

const cylinder = (
  kernel: RemusKernel,
  diameter: number,
  z0: number,
  z1: number
) =>
  kernel.copyAndTransformSolid(
    kernel.makeCylinder(diameter / 2, z1 - z0),
    at(z0)
  );

const stock = (kernel: RemusKernel) =>
  kernel.makeCylinder(STOCK.radius, STOCK.height);

/** Ø10.9 through bore with an R1 bead fused round it at Z=4 (walls Z=0–3, 5–16). */
function beadedBore(kernel: RemusKernel) {
  const bored = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  return kernel.fuse(
    bored,
    kernel.copyAndTransformSolid(kernel.makeTorus(BORE / 2, 1, 64), at(4))
  );
}

/** Ø7.5 to Z=4, a cone out to Ø10.9 at Z=5, then Ø10.9 to the top. */
function conicalStep(kernel: RemusKernel) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, 7.5, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, BORE, 5, 17));
  return kernel.cut(
    solid,
    kernel.copyAndTransformSolid(kernel.makeCone(7.5 / 2, BORE / 2, 1), at(4))
  );
}

/** #2785's part: Ø7.5 outlet, Ø10.9 recess to Z=4, R0.6 shoulder round. */
function roundedShoulder(kernel: RemusKernel) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, 7.5, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, BORE, 4, 17));
  const corner = Array.from(kernel.getSolidEdges(solid)).filter((edge) => {
    const points = kernel.tessellateEdge(edge, 1e-3);
    return (
      Math.abs(kernel.edgeLength(edge) - Math.PI * BORE) < 1e-6 &&
      Math.abs(points[2]! - 4) < 1e-9
    );
  });
  expect(corner).toHaveLength(1);
  return kernel.fillet(solid, Uint32Array.from(corner), 0.6);
}

/** Ø10.9 through bore with an R1 groove cut round it at Z=4. */
function groovedBore(kernel: RemusKernel) {
  const bored = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  return kernel.cut(
    bored,
    kernel.copyAndTransformSolid(kernel.makeTorus(BORE / 2, 1, 64), at(4))
  );
}

/**
 * The same solid with the circle of `diameter` at `z` split into two
 * semicircular edges, as a boolean or a STEP file can leave it: the surfaces
 * are untouched.
 */
function splitRim(
  kernel: RemusKernel,
  solid: number,
  z: number,
  diameter = BORE
) {
  interface Circle {
    center: number[];
    radius: number;
    u_axis: number[];
    v_axis: number[];
  }
  interface Use {
    edge: number;
    forward: boolean;
  }
  const arena = JSON.parse(
    new TextDecoder().decode(kernel.serializeSolids(Uint32Array.of(solid)))
  ) as {
    vertices: { point: number[] }[];
    edges: {
      start: number;
      end: number;
      curve: { Circle?: Circle } | string;
      trim: [number, number];
    }[];
    wires: { edges: Use[] }[];
    boundary_authority: {
      loops: { coedges: number[] }[];
      coedges: Use[];
    };
  };
  const index = arena.edges.findIndex((edge) => {
    const circle =
      typeof edge.curve === 'string' ? undefined : edge.curve.Circle;
    return (
      circle !== undefined &&
      Math.abs(circle.center[2]! - z) < 1e-9 &&
      Math.abs(circle.radius - diameter / 2) < 1e-9
    );
  });
  expect(index).toBeGreaterThanOrEqual(0);
  const edge = arena.edges[index]!;
  const circle = (edge.curve as { Circle: Circle }).Circle;
  const [low, high] = edge.trim;
  const mid = (low + high) / 2;
  const vertex = arena.vertices.length;
  arena.vertices.push({
    ...arena.vertices[edge.start]!,
    point: circle.center.map(
      (value, axis) =>
        value +
        circle.radius *
          (circle.u_axis[axis]! * Math.cos(mid) +
            circle.v_axis[axis]! * Math.sin(mid))
    )
  });
  const second = arena.edges.length;
  arena.edges[index] = { ...edge, end: vertex, trim: [low, mid] };
  arena.edges.push({ ...edge, start: vertex, trim: [mid, high] });
  const split = (use: Use, next: Use): Use[] =>
    use.forward ? [use, next] : [next, use];
  for (const wire of arena.wires)
    wire.edges = wire.edges.flatMap((use) =>
      use.edge === index ? split(use, { ...use, edge: second }) : [use]
    );
  const authority = arena.boundary_authority;
  for (const loop of authority.loops)
    loop.coedges = loop.coedges.flatMap((coedge) => {
      const use = authority.coedges[coedge]!;
      if (use.edge !== index) return [coedge];
      const added = authority.coedges.length;
      authority.coedges.push({ ...use, edge: second });
      return use.forward ? [coedge, added] : [added, coedge];
    });
  // The arena keeps signed zeros as floats; JSON would write them as 0.
  const text = JSON.stringify(arena, (_key, value: unknown) =>
    Object.is(value, -0) ? '__negative_zero__' : value
  ).replaceAll('"__negative_zero__"', '-0.0');
  const [copy] = kernel.deserializeSolids(new TextEncoder().encode(text));
  expect(kernel.validateSolid(copy!)).toBe(0);
  expect(
    Array.from(kernel.getSolidEdges(copy!)).filter(
      (candidate) =>
        Math.abs(kernel.edgeLength(candidate) - (Math.PI * diameter) / 2) < 1e-6
    )
  ).toHaveLength(2);
  return copy!;
}

/**
 * The conical step with its cone split into two half-cones along two straight
 * generators, as a STEP file often leaves a cone: each half carries half of
 * each rim, and only the pair runs the full revolution.
 */
function splitConicalStep(kernel: RemusKernel) {
  interface Use {
    edge: number;
    forward: boolean;
  }
  const solid = splitRim(
    kernel,
    splitRim(kernel, conicalStep(kernel), 5),
    4,
    7.5
  );
  const arena = JSON.parse(
    new TextDecoder().decode(kernel.serializeSolids(Uint32Array.of(solid)))
  ) as {
    vertices: { point: number[] }[];
    edges: Record<string, unknown>[];
    faces: { surface: Record<string, unknown>; outer_wire: number }[];
    wires: { edges: Use[] }[];
    shells: { faces: number[] }[];
    boundary_authority: {
      faces: { outer_loop: number }[];
      loops: { coedges: number[] }[];
      coedges: Use[];
    };
  };
  const edgeOf = (use: Use) =>
    arena.edges[use.edge] as {
      start: number;
      end: number;
      curve: { Circle?: { center: number[] } } | string;
    };
  const face = arena.faces.findIndex((value) => 'Cone' in value.surface);
  expect(face).toBeGreaterThanOrEqual(0);
  const wire = arena.faces[face]!.outer_wire;
  const authority = arena.boundary_authority;
  const loop = authority.faces[face]!.outer_loop;
  const arcs = (z: number) =>
    arena.wires[wire]!.edges.filter((use) => {
      const curve = edgeOf(use).curve;
      return (
        typeof curve !== 'string' &&
        curve.Circle !== undefined &&
        Math.abs(curve.Circle.center[2]! - z) < 1e-9
      );
    });
  const upper = arcs(5);
  const lower = arcs(4);
  expect(upper).toHaveLength(2);
  expect(lower).toHaveLength(2);
  const first = (use: Use) => edgeOf(use)[use.forward ? 'start' : 'end'];
  const last = (use: Use) => edgeOf(use)[use.forward ? 'end' : 'start'];
  const bearing = (vertex: number) => {
    const [x, y] = arena.vertices[vertex]!.point as [number, number];
    return Math.atan2(y, x);
  };
  const aligned = (a: number, b: number) =>
    Math.abs(Math.sin(bearing(a) - bearing(b))) < 1e-9 &&
    Math.cos(bearing(a) - bearing(b)) > 0;
  // One straight generator per split point, shared by both halves.
  const generators = new Map<number, number>();
  const generator = (from: number, to: number): Use => {
    const known = generators.get(from) ?? generators.get(to);
    if (known !== undefined) return { edge: known, forward: false };
    const edge =
      arena.edges.push({
        start: from,
        end: to,
        curve: 'Line',
        tolerance: 1e-7,
        trim: null
      }) - 1;
    generators.set(from, edge);
    generators.set(to, edge);
    return { edge, forward: true };
  };
  upper.forEach((top, index) => {
    const bottom = lower.find(
      (use) => aligned(last(top), first(use)) && aligned(first(top), last(use))
    );
    expect(bottom).toBeDefined();
    const uses = [
      top,
      generator(last(top), first(bottom!)),
      bottom!,
      generator(last(bottom!), first(top))
    ];
    const target = index === 0 ? wire : arena.wires.length;
    const targetLoop = index === 0 ? loop : authority.loops.length;
    arena.wires[target] = { ...arena.wires[wire]!, edges: uses };
    authority.loops[targetLoop] = {
      ...authority.loops[loop]!,
      coedges: uses.map(
        (use) =>
          authority.coedges.push({
            ...use,
            periodic_winding: [0, 0]
          } as Use) - 1
      )
    };
    if (index !== 0) {
      arena.shells[0]!.faces.push(
        arena.faces.push({ ...arena.faces[face]!, outer_wire: target }) - 1
      );
      authority.faces.push({
        ...authority.faces[face]!,
        outer_loop: targetLoop
      });
    }
  });
  // Drop the coedges no loop uses any more (the old cone's seam).
  const kept: Use[] = [];
  for (const each of authority.loops)
    each.coedges = each.coedges.map(
      (coedge) => kept.push(authority.coedges[coedge]!) - 1
    );
  authority.coedges = kept;
  const text = JSON.stringify(arena, (_key, value: unknown) =>
    Object.is(value, -0) ? '__negative_zero__' : value
  ).replaceAll('"__negative_zero__"', '-0.0');
  const [copy] = kernel.deserializeSolids(new TextEncoder().encode(text));
  expect(kernel.validateSolid(copy!)).toBe(0);
  expect(
    Array.from(kernel.getSolidFaces(copy!)).filter(
      (candidate) =>
        measureFaceGeometry(kernel, candidate)?.surfaceType === 'cone'
    )
  ).toHaveLength(2);
  return copy!;
}

/**
 * A Ø10.9 bore over a Ø14 counterbore whose ceiling at Z=4 is partitioned
 * into two coplanar faces: a small one between half the rim, two radial
 * lines and an R6 arc, and the rest. Only the larger face reaches the
 * counterbore's wall. Built by editing the arena, as nothing else here can.
 */
function partitionedCeiling(kernel: RemusKernel) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, 14, -1, 4));
  interface Use {
    edge: number;
    forward: boolean;
  }
  interface Circle {
    center: number[];
    radius: number;
    u_axis: number[];
    v_axis: number[];
  }
  type Edge = {
    start: number;
    end: number;
    curve: { Circle?: Circle } | string;
    trim?: [number, number];
    tolerance?: number | null;
  };
  const arena = JSON.parse(
    new TextDecoder().decode(kernel.serializeSolids(Uint32Array.of(solid)))
  ) as {
    vertices: { point: number[]; tolerance?: number }[];
    edges: Edge[];
    wires: { edges: Use[]; closed: boolean }[];
    faces: {
      outer_wire: number;
      inner_wires: number[];
      surface: { Plane?: { d: number }; Cylinder?: { radius: number } };
    }[];
    shells: { faces: number[] }[];
    boundary_authority: {
      faces: { outer_loop: number; inner_loops: number[] }[];
      loops: { coedges: number[]; closed: boolean }[];
      coedges: Use[];
    };
  };
  const circleOf = (edge: Edge) =>
    typeof edge.curve === 'string' ? undefined : edge.curve.Circle;
  const rim = arena.edges.findIndex((edge) => {
    const circle = circleOf(edge);
    return (
      circle !== undefined &&
      Math.abs(circle.center[2]! - 4) < 1e-9 &&
      Math.abs(circle.radius - BORE / 2) < 1e-9
    );
  });
  const ceiling = arena.faces.findIndex(
    (face) =>
      face.surface.Plane && Math.abs(Math.abs(face.surface.Plane.d) - 4) < 1e-9
  );
  const bore = arena.faces.findIndex(
    (face) =>
      face.surface.Cylinder &&
      Math.abs(face.surface.Cylinder.radius - BORE / 2) < 1e-9
  );
  expect([rim, ceiling, bore].every((index) => index >= 0)).toBe(true);
  const hole = arena.faces[ceiling]!.inner_wires.find((wire) =>
    arena.wires[wire]!.edges.some((use) => use.edge === rim)
  )!;
  const boreWire = arena.faces[bore]!.outer_wire;
  const edge = arena.edges[rim]!;
  const circle = circleOf(edge)!;
  const at = (radius: number, angle: number) =>
    circle.center.map(
      (value, axis) =>
        value +
        radius *
          (circle.u_axis[axis]! * Math.cos(angle) +
            circle.v_axis[axis]! * Math.sin(angle))
    );
  const vertex = (point: number[]) =>
    arena.vertices.push({ point, tolerance: 1e-7 }) - 1;
  const addEdge = (value: Edge) => arena.edges.push(value) - 1;
  const [low] = edge.trim!;
  const middle = vertex(at(circle.radius, low + Math.PI));
  const outerStart = vertex(at(6, low));
  const outerEnd = vertex(at(6, low + Math.PI));
  arena.edges[rim] = { ...edge, end: middle, trim: [low, low + Math.PI] };
  const rimB = addEdge({
    ...edge,
    start: middle,
    trim: [low + Math.PI, low + 2 * Math.PI]
  });
  const line = (start: number, end: number) =>
    addEdge({ start, end, curve: 'Line', tolerance: 1e-7 });
  const out = line(edge.start, outerStart);
  const arc = addEdge({
    start: outerStart,
    end: outerEnd,
    curve: { Circle: { ...circle, radius: 6 } },
    tolerance: 1e-7,
    trim: [low, low + Math.PI]
  });
  const back = line(outerEnd, middle);
  const authority = arena.boundary_authority;
  const setLoop = (index: number, uses: [number, boolean][]) => {
    const edges = uses.map(([edge, forward]) => ({ edge, forward }));
    const coedges = edges.map(
      (use) =>
        authority.coedges.push({ ...use, periodic_winding: [0, 0] } as Use) - 1
    );
    if (index < 0) {
      arena.wires.push({ edges, closed: true });
      return authority.loops.push({ coedges, closed: true }) - 1;
    }
    arena.wires[index] = { edges, closed: true };
    authority.loops[index] = { coedges, closed: true };
    return index;
  };
  const boreSeam = arena.wires[boreWire]!.edges.filter(
    (use) => use.edge !== rim
  );
  setLoop(hole, [
    [rimB, false],
    [back, false],
    [arc, false],
    [out, false]
  ]);
  setLoop(boreWire, [
    [rim, true],
    [rimB, true],
    ...boreSeam.map((use): [number, boolean] => [use.edge, use.forward])
  ]);
  const small = setLoop(-1, [
    [out, true],
    [arc, true],
    [back, true],
    [rim, false]
  ]);
  arena.faces.push({
    ...arena.faces[ceiling]!,
    outer_wire: small,
    inner_wires: []
  });
  authority.faces.push({ outer_loop: small, inner_loops: [] });
  arena.shells[0]!.faces.push(arena.faces.length - 1);
  // Drop the coedges no loop uses any more.
  const kept: Use[] = [];
  for (const loop of authority.loops)
    loop.coedges = loop.coedges.map(
      (index) => kept.push(authority.coedges[index]!) - 1
    );
  authority.coedges = kept;
  const text = JSON.stringify(arena, (_key, value: unknown) =>
    Object.is(value, -0) ? '__negative_zero__' : value
  ).replaceAll('"__negative_zero__"', '-0.0');
  const [copy] = kernel.deserializeSolids(new TextEncoder().encode(text));
  expect(kernel.validateSolid(copy!)).toBe(0);
  expect(
    Array.from(kernel.getSolidFaces(copy!)).filter((face) => {
      const g = measureFaceGeometry(kernel, face);
      return g?.surfaceType === 'plane' && Math.abs(g.center.z - 4) < 1e-9;
    })
  ).toHaveLength(2);
  return copy!;
}

/**
 * The same counterbore with its ceiling split by a full R6 ring into an
 * inner annulus on the bore's rim and an outer one on the counterbore's
 * wall, so only a search across the ring finds the pocket. Both faces lie
 * on Z=4 exactly unless `shift` raises the outer face's plane; the ring is
 * lifted by `lift`. Either offset stays inside the edges' declared tolerance.
 */
function ringedCeiling(kernel: RemusKernel, lift: number, shift = 0) {
  let solid = kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17));
  solid = kernel.cut(solid, cylinder(kernel, 14, -1, 4));
  interface Use {
    edge: number;
    forward: boolean;
    periodic_winding?: number[];
  }
  interface Circle {
    center: number[];
    radius: number;
  }
  type Edge = {
    start: number;
    end: number;
    curve: { Circle?: Circle } | string;
    tolerance?: number | null;
  };
  const arena = JSON.parse(
    new TextDecoder().decode(kernel.serializeSolids(Uint32Array.of(solid)))
  ) as {
    vertices: { point: number[]; tolerance?: number }[];
    edges: Edge[];
    wires: { edges: Use[]; closed: boolean }[];
    faces: {
      outer_wire: number;
      inner_wires: number[];
      surface: { Plane?: { d: number; normal?: number[] } };
    }[];
    shells: { faces: number[] }[];
    boundary_authority: {
      faces: { outer_loop: number; inner_loops: number[] }[];
      loops: { coedges: number[]; closed: boolean }[];
      coedges: Use[];
    };
  };
  const authority = arena.boundary_authority;
  const ceiling = arena.faces.findIndex(
    (face) =>
      face.surface.Plane && Math.abs(Math.abs(face.surface.Plane.d) - 4) < 1e-9
  );
  expect(ceiling).toBeGreaterThanOrEqual(0);
  const outer = authority.faces[ceiling]!.outer_loop;
  const uses = authority.loops[outer]!.coedges.map(
    (index) => authority.coedges[index]!
  );
  const tolerance = Math.max(1e-7, 5 * lift, 5 * shift);
  const vertices = new Map<number, number>();
  const ringVertex = (index: number, center: number[]) => {
    if (!vertices.has(index)) {
      const point = arena.vertices[index]!.point.map(
        (value, axis) =>
          center[axis]! +
          ((value - center[axis]!) * 6) / 7 +
          (axis === 2 ? lift : 0)
      );
      vertices.set(index, arena.vertices.push({ point, tolerance }) - 1);
    }
    return vertices.get(index)!;
  };
  const ring = uses.map((use) => {
    const edge = arena.edges[use.edge]!;
    const circle =
      typeof edge.curve === 'string' ? undefined : edge.curve.Circle;
    expect(circle?.radius).toBeCloseTo(7, 9);
    return (
      arena.edges.push({
        ...edge,
        start: ringVertex(edge.start, circle!.center),
        end: ringVertex(edge.end, circle!.center),
        curve: {
          Circle: {
            ...circle!,
            center: circle!.center.map((value, axis) =>
              axis === 2 ? value + lift : value
            ),
            radius: 6
          }
        },
        tolerance
      }) - 1
    );
  });
  const addLoop = (loop: Use[]) => {
    const coedges = loop.map((use) => authority.coedges.push(use) - 1);
    arena.wires.push({
      edges: loop.map(({ edge, forward }) => ({ edge, forward })),
      closed: true
    });
    return authority.loops.push({ coedges, closed: true }) - 1;
  };
  const inside = addLoop(
    uses.map((use, index) => ({ ...use, edge: ring[index]! }))
  );
  const around = addLoop(
    uses
      .map((use, index) => ({
        ...use,
        edge: ring[index]!,
        forward: !use.forward,
        periodic_winding: use.periodic_winding?.map((value) => 0 - value)
      }))
      .reverse()
  );
  const face = arena.faces[ceiling]!;
  const holes = authority.faces[ceiling]!.inner_loops;
  arena.faces.push({
    ...face,
    outer_wire: inside,
    inner_wires: face.inner_wires
  });
  authority.faces.push({ outer_loop: inside, inner_loops: holes });
  face.inner_wires = [around];
  authority.faces[ceiling]!.inner_loops = [around];
  arena.shells[0]!.faces.push(arena.faces.length - 1);
  // After the inner face copies the surface, so only the outer plane moves.
  if (shift !== 0) {
    const plane = face.surface.Plane!;
    const normal = plane.normal!;
    face.surface = { Plane: { ...plane, d: plane.d + shift * normal[2]! } };
    for (const use of uses) {
      const edge = arena.edges[use.edge]!;
      edge.tolerance = tolerance;
      for (const index of [edge.start, edge.end])
        arena.vertices[index]!.tolerance = tolerance;
    }
  }
  const text = JSON.stringify(arena, (_key, value: unknown) =>
    Object.is(value, -0) ? '__negative_zero__' : value
  ).replaceAll('"__negative_zero__"', '-0.0');
  const [copy] = kernel.deserializeSolids(new TextEncoder().encode(text));
  expect(kernel.validateSolid(copy!)).toBe(0);
  expect(
    Array.from(kernel.getSolidFaces(copy!)).filter(
      (candidate) => kernel.getSurfaceType(candidate) === 'plane'
    )
  ).toHaveLength(
    Array.from(kernel.getSolidFaces(solid)).filter(
      (candidate) => kernel.getSurfaceType(candidate) === 'plane'
    ).length + 1
  );
  return copy!;
}

/**
 * A Ø1000 × 4000.006 stock whose Ø10.9 through bore opens onto an 80 mm
 * square floor at Z=4000, ringed by four ramps rising 0.006 mm to the top.
 * The ramps are within the long wall's rim tolerance of the floor's plane,
 * and the top's outer rim is merged into one full circle by an arena edit,
 * so a search that climbs them would take the stock's own wall for a pocket.
 */
function shallowDepression(kernel: RemusKernel) {
  const square = (half: number, z: number) =>
    kernel.makePlanarFaceFromWire(
      kernel.makePolygonWire(
        Float64Array.of(
          -half,
          -half,
          z,
          half,
          -half,
          z,
          half,
          half,
          z,
          -half,
          half,
          z
        )
      )
    );
  const cutter = kernel.loft(
    Uint32Array.of(square(40, 4000), square(440, 4000.012))
  );
  const plate = kernel.cut(kernel.makeCylinder(500, 4000.006), cutter);
  const bored = kernel.cut(plate, cylinder(kernel, BORE, -1, 4001));
  interface Use {
    edge: number;
  }
  const arena = JSON.parse(
    new TextDecoder().decode(kernel.serializeSolids(Uint32Array.of(bored)))
  ) as {
    edges: {
      start: number;
      end: number;
      curve: { Circle?: { center: number[]; radius: number } } | string;
      trim: [number, number];
    }[];
    wires: { edges: Use[] }[];
    boundary_authority: { loops: { coedges: number[] }[]; coedges: Use[] };
  };
  const arcs = arena.edges.flatMap((edge, index) => {
    const circle =
      typeof edge.curve === 'string' ? undefined : edge.curve.Circle;
    return circle &&
      Math.abs(circle.radius - 500) < 1e-9 &&
      Math.abs(circle.center[2]! - 4000.006) < 1e-9
      ? [index]
      : [];
  });
  expect(arcs).toHaveLength(4);
  // Keep the last arc: it starts the top face's outer loop.
  const kept = arcs[arcs.length - 1]!;
  const dropped = arcs.slice(0, -1);
  const whole = arena.edges[kept]!;
  whole.end = whole.start;
  whole.trim = [whole.trim[0], whole.trim[0] + 2 * Math.PI];
  const keep = (use: Use) => !dropped.includes(use.edge);
  for (const wire of arena.wires) wire.edges = wire.edges.filter(keep);
  const authority = arena.boundary_authority;
  const coedges: Use[] = [];
  for (const loop of authority.loops)
    loop.coedges = loop.coedges
      .map((index) => authority.coedges[index]!)
      .filter(keep)
      .map((use) => coedges.push(use) - 1);
  authority.coedges = coedges;
  const text = JSON.stringify(arena, (_key, value: unknown) =>
    Object.is(value, -0) ? '__negative_zero__' : value
  ).replaceAll('"__negative_zero__"', '-0.0');
  const [solid] = kernel.deserializeSolids(new TextEncoder().encode(text));
  expect(kernel.validateSolid(solid!)).toBe(0);
  return solid!;
}

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** Every face's class, size and placement, and its area, to 1e-6. */
function facesOf(kernel: RemusKernel, solid: number): string[] {
  return Array.from(kernel.getSolidFaces(solid))
    .map((face) => {
      const g = measureFaceGeometry(kernel, face)!;
      const span =
        g.axisStart && g.axisEnd
          ? [g.axisStart.z, g.axisEnd.z].sort((a, b) => a - b).map(round)
          : [];
      return [
        g.surfaceType,
        g.diameter === undefined ? '' : round(g.diameter),
        round(g.center.z),
        span.join('–'),
        round(kernel.faceArea(face, 1e-4))
      ].join(' ');
    })
    .sort();
}

function wallOf(
  kernel: RemusKernel,
  solid: number,
  diameter: number,
  from: number
) {
  const faces = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
    const g = measureFaceGeometry(kernel, face);
    return (
      g?.surfaceType === 'cylinder' &&
      Math.abs(g.diameter! - diameter) < 1e-6 &&
      Math.abs(Math.min(g.axisStart!.z, g.axisEnd!.z) - from) < 1e-6
    );
  });
  expect(faces).toHaveLength(1);
  return faces[0]!;
}

function resize(
  kernel: RemusKernel,
  solid: number,
  wall: { diameter: number; from: number },
  diameter: number
) {
  const face = wallOf(kernel, solid, wall.diameter, wall.from);
  const source = requireThroughHole(kernel, solid, face);
  return resizeThroughHole(
    kernel,
    solid,
    face,
    {
      kind: 'resize-through-hole',
      faceHash: 0,
      sourceDiameter: source.diameter,
      sourceAxisStart: source.axisStart,
      sourceAxisEnd: source.axisEnd,
      diameter
    },
    {}
  );
}

const ring = (outer: number, inner: number) =>
  Math.PI * ((outer / 2) ** 2 - (inner / 2) ** 2);

describe('widening a bore wall stops at a bead, cone or round at its end (#2794)', () => {
  it.each([
    // [case, part, wall [from, to], the face across its far end]
    ['the upper wall above a bead', beadedBore, [5, 16], 'torus'],
    ['the lower wall below a bead', beadedBore, [0, 3], 'torus'],
    [
      'the upper wall above a bead whose rim is split in two',
      (kernel: RemusKernel) => splitRim(kernel, beadedBore(kernel), 5),
      [5, 16],
      'torus'
    ],
    [
      'the upper wall above a bead whose far rim is split in two',
      (kernel: RemusKernel) => splitRim(kernel, beadedBore(kernel), 3),
      [5, 16],
      'torus'
    ],
    [
      'the wall above a conical step whose rim is split in two',
      (kernel: RemusKernel) => splitRim(kernel, conicalStep(kernel), 5),
      [5, 16],
      'cone'
    ],
    ['the wall above a conical step down', conicalStep, [5, 16], 'cone'],
    [
      'the recess wall above a rounded shoulder',
      roundedShoulder,
      [4.6, 16],
      'torus'
    ]
  ] as const)(
    'widens %s to Ø12.5 and leaves every other face',
    (_name, part, [from, to], across) => {
      const kernel = new RemusKernel();
      const solid = part(kernel);
      const before = facesOf(kernel, solid);
      expect(before.some((face) => face.startsWith(across))).toBe(true);
      const volume = kernel.volume(solid, 1e-5);

      const resized = resize(kernel, solid, { diameter: BORE, from }, WIDER);

      expect(resized.changed).toBe(true);
      expect(kernel.validateSolid(resized.solid)).toBe(0);
      const after = facesOf(kernel, resized.solid);
      const length = to - from;
      // The wall itself: Ø12.5, exactly over its old span.
      const wall = `cylinder ${WIDER} ${round((from + to) / 2)} ${from}–${to} ${round(
        Math.PI * WIDER * length
      )}`;
      expect(after).toContain(wall);
      // The mouth it opens onto loses the ring between the radii; a flat ledge
      // the same size closes the step at the wall's held end.
      const mouth = to === STOCK.height ? STOCK.height : 0;
      const ledge = to === STOCK.height ? from : to;
      const mouthBefore = before.find((face) =>
        face.startsWith(`plane  ${mouth} `)
      )!;
      const expected = [
        ...before.filter(
          (face) =>
            face !== mouthBefore &&
            // The old wall, by diameter and span (a split rim's extra vertex
            // moves its measured centre).
            !(
              face.startsWith(`cylinder ${BORE} `) &&
              face.includes(` ${from}–${to} `)
            )
        ),
        wall,
        `plane  ${mouth}  ${round(ring(2 * STOCK.radius, WIDER))}`,
        `plane  ${ledge}  ${round(ring(WIDER, BORE))}`
      ].sort();
      expect(after).toEqual(expected);
      // Exactly the ring over the wall's span is removed: nothing past its ends.
      expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
        volume - ring(WIDER, BORE) * length,
        6
      );
    }
  );

  it('stops at a conical step split into two half-cones as at a whole one', () => {
    // Each half-cone carries only half of each rim; the pair together is the
    // step. The cut keeps the cone, which the boolean merges back into one
    // face, and leaves exactly the part the unsplit step gives.
    const kernel = new RemusKernel();
    const solid = splitConicalStep(kernel);
    const volume = kernel.volume(solid, 1e-5);

    const resized = resize(kernel, solid, { diameter: BORE, from: 5 }, WIDER);

    expect(resized.held).toMatchObject({ start: true, end: false });
    expect(kernel.validateSolid(resized.solid)).toBe(0);
    const whole = resize(
      kernel,
      conicalStep(kernel),
      { diameter: BORE, from: 5 },
      WIDER
    );
    // Class, diameter, span and area; the split's extra vertices move a
    // face's measured centre.
    const sized = (faces: string[]) =>
      faces.map((face) =>
        face
          .split(' ')
          .filter((_, field) => field !== 2)
          .join(' ')
      );
    expect(sized(facesOf(kernel, resized.solid))).toEqual(
      sized(facesOf(kernel, whole.solid))
    );
    expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
      volume - ring(WIDER, BORE) * 11,
      6
    );
  });

  it('does not hold a wall end on a groove, which is not a step in', () => {
    // A groove's torus bulges out past the wall, so the material just past
    // the wall's end is not at the wall's radius: that end keeps main's cut.
    const kernel = new RemusKernel();
    const resized = resize(
      kernel,
      groovedBore(kernel),
      { diameter: BORE, from: 5 },
      WIDER
    );
    expect(resized.held).toMatchObject({ start: false, end: false });
  });

  it('stops at a conical step without cutting a coaxial bore past the open mouth', () => {
    // A cone across the held end is not a countersunk mouth: the cut must not
    // run the body's full depth through the open end into a collar beyond it.
    const kernel = new RemusKernel();
    const moved = (solid: number, x: number, z: number) =>
      kernel.copyAndTransformSolid(
        solid,
        new Float64Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1])
      );
    let solid = kernel.fuse(
      kernel.fuse(stock(kernel), moved(kernel.makeBox(5, 4, 8), 10, 14)),
      moved(kernel.makeCylinder(STOCK.radius, 4), 0, 20)
    );
    solid = kernel.cut(solid, cylinder(kernel, 7.5, -1, 25));
    solid = kernel.cut(solid, cylinder(kernel, BORE, 5, 17));
    solid = kernel.cut(
      solid,
      kernel.copyAndTransformSolid(kernel.makeCone(7.5 / 2, BORE / 2, 1), at(4))
    );
    const collar = `cylinder 7.5 22 20–24 ${round(Math.PI * 7.5 * 4)}`;
    expect(facesOf(kernel, solid)).toContain(collar);
    const volume = kernel.volume(solid, 1e-5);

    const resized = resize(kernel, solid, { diameter: BORE, from: 5 }, WIDER);

    expect(kernel.validateSolid(resized.solid)).toBe(0);
    const after = facesOf(kernel, resized.solid);
    expect(after).toContain(collar);
    expect(after).toContain(
      `cylinder ${WIDER} 10.5 5–16 ${round(Math.PI * WIDER * 11)}`
    );
    expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
      volume - ring(WIDER, BORE) * 11,
      6
    );
  });

  it('still holds a flat shoulder whose rim is split in two', () => {
    const kernel = new RemusKernel();
    let solid = kernel.cut(stock(kernel), cylinder(kernel, 7.5, -1, 17));
    solid = splitRim(
      kernel,
      kernel.cut(solid, cylinder(kernel, BORE, 4, 17)),
      4
    );
    const volume = kernel.volume(solid, 1e-5);
    const resized = resize(kernel, solid, { diameter: BORE, from: 4 }, WIDER);
    expect(resized.held).toMatchObject({ start: true, end: false });
    expect(kernel.validateSolid(resized.solid)).toBe(0);
    wallOf(kernel, resized.solid, WIDER, 4);
    expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
      volume - ring(WIDER, BORE) * 12,
      6
    );
  });

  it('holds a counterbore ceiling split into faces only one of which meets its wall', () => {
    const kernel = new RemusKernel();
    const solid = partitionedCeiling(kernel);
    const volume = kernel.volume(solid, 1e-5);
    const resized = resize(kernel, solid, { diameter: BORE, from: 4 }, 15);
    expect(resized.held).toMatchObject({ start: true, end: false, steps: [7] });
    expect(kernel.validateSolid(resized.solid)).toBe(0);
    wallOf(kernel, resized.solid, 15, 4);
    wallOf(kernel, resized.solid, 14, 0);
    expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
      volume - ring(15, BORE) * 12,
      6
    );
  });

  it.each([0, 1e-5])(
    'holds a ceiling split by a ring lifted %s mm inside its tolerance',
    (lift) => {
      // The ring's 0.00001 mm lift is inside its 0.00005 mm tolerance and
      // above the radius-scaled one; both faces lie on Z=4 exactly.
      const kernel = new RemusKernel();
      const solid = ringedCeiling(kernel, lift);
      const volume = kernel.volume(solid, 1e-5);
      const resized = resize(kernel, solid, { diameter: BORE, from: 4 }, 15);
      expect(resized.held).toMatchObject({
        start: true,
        end: false,
        steps: [7]
      });
      expect(kernel.validateSolid(resized.solid)).toBe(0);
      wallOf(kernel, resized.solid, 15, 4);
      wallOf(kernel, resized.solid, 14, 0);
      expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
        volume - ring(15, BORE) * 12,
        6
      );
    }
  );

  it('refuses rather than sink a ceiling whose outer plane sits just above its rings', () => {
    // Rings on Z=4 bound an outer face whose plane is 0.00001 mm higher,
    // inside the edges' 0.00005 mm tolerance. The step is held, and the cut
    // stopping at the rim is refused instead of overtravelling into the
    // counterbore.
    const kernel = new RemusKernel();
    const solid = ringedCeiling(kernel, 0, 1e-5);
    expect(() =>
      resize(kernel, solid, { diameter: BORE, from: 4 }, 15)
    ).toThrow(/could not be cut exactly where the hole steps/);
  });

  it('does not climb a shallow ramp to take the stock wall for a pocket', () => {
    const kernel = new RemusKernel();
    const solid = shallowDepression(kernel);
    const face = Array.from(kernel.getSolidFaces(solid)).find((candidate) => {
      const g = measureFaceGeometry(kernel, candidate);
      return (
        g?.surfaceType === 'cylinder' && Math.abs(g.diameter! - BORE) < 1e-6
      );
    })!;
    const source = requireThroughHole(kernel, solid, face);
    const resized = resizeThroughHole(
      kernel,
      solid,
      face,
      {
        kind: 'resize-through-hole',
        faceHash: 0,
        sourceDiameter: source.diameter,
        sourceAxisStart: source.axisStart,
        sourceAxisEnd: source.axisEnd,
        diameter: 160
      },
      {}
    );
    expect(resized.held).toMatchObject({ start: false, end: false, steps: [] });
    expect(kernel.validateSolid(resized.solid)).toBe(0);
  });

  it('does not hold a mouth whose split rim is only half a shoulder', () => {
    // A half-ring lip over one side of the mouth splits the rim: one arc
    // meets the lip's underside (a shoulder), the other the open top face.
    const kernel = new RemusKernel();
    const moved = (solid: number, x: number, y: number, z: number) =>
      kernel.copyAndTransformSolid(
        solid,
        new Float64Array([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1])
      );
    let lip = kernel.cut(
      moved(kernel.makeCylinder(STOCK.radius, 1), 0, 0, STOCK.height),
      moved(kernel.makeBox(14, 28, 3), -14, -14, STOCK.height - 1)
    );
    lip = kernel.cut(lip, cylinder(kernel, 7.5, 15, 18));
    const solid = kernel.fuse(
      kernel.cut(stock(kernel), cylinder(kernel, BORE, -1, 17)),
      lip
    );
    expect(kernel.validateSolid(solid)).toBe(0);
    const resized = resize(kernel, solid, { diameter: BORE, from: 0 }, WIDER);
    expect(resized.held).toMatchObject({ start: false, end: false });
    expect(kernel.validateSolid(resized.solid)).toBe(0);
  });

  // On a long bore the rim tolerance scales with the wall's length (0.04 mm
  // at 4 m), far coarser than the radial size of a shallow feature.
  const LONG = 4000;
  const longBore = (kernel: RemusKernel) =>
    kernel.cut(
      kernel.makeCylinder(STOCK.radius, LONG),
      cylinder(kernel, BORE, -1, LONG + 1)
    );
  it.each([
    [
      'an R0.1 bead',
      (kernel: RemusKernel) =>
        kernel.fuse(
          longBore(kernel),
          kernel.copyAndTransformSolid(
            kernel.makeTorus(BORE / 2, 0.1, 64),
            at(4)
          )
        ),
      BORE,
      4.1,
      true
    ],
    [
      'a 0.03 mm conical step down',
      (kernel: RemusKernel) => {
        let solid = kernel.makeCylinder(STOCK.radius, LONG);
        solid = kernel.cut(solid, cylinder(kernel, 10.84, -1, LONG + 1));
        solid = kernel.cut(solid, cylinder(kernel, BORE, 5, LONG + 1));
        return kernel.cut(
          solid,
          kernel.copyAndTransformSolid(
            kernel.makeCone(10.84 / 2, BORE / 2, 1),
            at(4)
          )
        );
      },
      BORE,
      5,
      true
    ],
    [
      'a 0.03 mm-deep groove',
      (kernel: RemusKernel) =>
        kernel.cut(
          longBore(kernel),
          kernel.copyAndTransformSolid(
            kernel.makeTorus(BORE / 2 - 1 + 0.03, 1, 64),
            at(4)
          )
        ),
      BORE,
      undefined,
      false
    ]
  ] as const)(
    'on a 4 m bore, an end at %s is held exactly when it is a step in',
    (_name, part, diameter, from, isHeld) => {
      const kernel = new RemusKernel();
      const solid = part(kernel);
      const wall =
        from ??
        Math.min(
          ...Array.from(kernel.getSolidFaces(solid)).flatMap((face) => {
            const g = measureFaceGeometry(kernel, face);
            return g?.surfaceType === 'cylinder' &&
              Math.abs(g.diameter! - diameter) < 1e-6 &&
              Math.max(g.axisStart!.z, g.axisEnd!.z) === LONG
              ? [Math.min(g.axisStart!.z, g.axisEnd!.z)]
              : [];
          })
        );
      const volume = kernel.volume(solid, 1e-5);
      const resized = resize(kernel, solid, { diameter, from: wall }, WIDER);
      expect(resized.held).toMatchObject({ start: isHeld, end: false });
      if (!isHeld) return;
      expect(kernel.validateSolid(resized.solid)).toBe(0);
      wallOf(kernel, resized.solid, WIDER, wall);
      expect(kernel.volume(resized.solid, 1e-5)).toBeCloseTo(
        volume - ring(WIDER, diameter) * (LONG - wall),
        3
      );
    }
  );
});
