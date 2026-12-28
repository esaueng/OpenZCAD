// Build one analytic shell directly. At 4 × 4 there can be 64 blind
// holes and 16 stepped feet. No cascade of booleans or mesh conversion.
// Each profile runs counterclockwise from above. Adjacent faces share the
// very same edge curves, including the quarter circles on the tapers.
type Point = [number, number, number];
type Corner = { p: Point; center?: Point };
type Ring = { corners: Corner[]; edges: string[] };
const up: Point = [0, 0, 1];
const right: Point = [1, 0, 0];
const flag = (yes: boolean) => (yes ? '.T.' : '.F.');
const real = (n: number) => (Number.isInteger(n) ? n + '.' : String(n));
const coords = (p: Point) => '(' + p.map(real).join(',') + ')';

class Shell {
  private entities: string[] = [];
  private faces: string[] = [];
  private vertices = new Map<string, string>();
  private entity(s: string) {
    const id = '#' + (this.entities.length + 1);
    this.entities.push(id + '=' + s + ';');
    return id;
  }
  private point(p: Point) {
    return this.entity("CARTESIAN_POINT(''," + coords(p) + ')');
  }
  private direction(p: Point) {
    return this.entity("DIRECTION(''," + coords(p) + ')');
  }
  private axis(p: Point, normal = up, x = right) {
    return this.entity(
      "AXIS2_PLACEMENT_3D(''," +
        [this.point(p), this.direction(normal), this.direction(x)].join(',') +
        ')'
    );
  }
  private vertex(p: Point) {
    const key = coords(p);
    let v = this.vertices.get(key);
    if (!v) {
      v = this.entity("VERTEX_POINT(''," + this.point(p) + ')');
      this.vertices.set(key, v);
    }
    return v;
  }
  private edge(a: Point, b: Point, center?: Point) {
    let curve;
    if (center) {
      const r = Math.hypot(a[0] - center[0], a[1] - center[1]);
      curve = this.entity(
        "CIRCLE(''," + this.axis(center) + ',' + real(r) + ')'
      );
    } else {
      const dir = this.direction([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const vector = this.entity("VECTOR(''," + dir + ',1.)');
      curve = this.entity("LINE(''," + this.point(a) + ',' + vector + ')');
    }
    return this.entity(
      "EDGE_CURVE(''," +
        [this.vertex(a), this.vertex(b), curve].join(',') +
        ',.T.)'
    );
  }
  // Use a negative edge reference internally for a reversed traversal.
  private bound(edges: string[], outer: boolean, reverse: boolean) {
    const oriented = (reverse ? [...edges].reverse() : edges).map((e) =>
      this.entity(
        "ORIENTED_EDGE('',*,*," +
          e.replace('-', '') +
          ',' +
          flag(e.startsWith('-') === reverse) +
          ')'
      )
    );
    const loop = this.entity("EDGE_LOOP('',(" + oriented.join(',') + '))');
    return this.entity(
      (outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND') + "(''," + loop + ',.T.)'
    );
  }
  private face(bounds: string[], surface: string, reverse: boolean) {
    this.faces.push(
      this.entity(
        "ADVANCED_FACE('',(" +
          bounds.join(',') +
          '),' +
          surface +
          ',' +
          flag(!reverse) +
          ')'
      )
    );
  }
  cap(ring: Ring, holes: Ring[], down = false) {
    const plane = this.entity(
      "PLANE(''," + this.axis(ring.corners[0]!.p) + ')'
    );
    this.face(
      [
        this.bound(ring.edges, true, down),
        ...holes.map((h) => this.bound(h.edges, false, !down))
      ],
      plane,
      down
    );
  }
  // A circle has no straight runs. Use four arcs to keep the same
  // orientation and stitching rules for sockets and rounded rectangles.
  ring(x: number, y: number, z: number, w: number, d: number, r: number): Ring {
    const a = w / 2 - r,
      b = d / 2 - r;
    const corners: Corner[] = [];
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1]
    ] as const) {
      const cx = x + (dx - dy) * a,
        cy = y + (dx + dy) * b;
      corners.push({ p: [cx + dx * r, cy + dy * r, z], center: [cx, cy, z] });
      if (a || b) corners.push({ p: [cx - dy * r, cy + dx * r, z] });
    }
    return {
      corners,
      edges: corners.map(({ p, center }, i) =>
        this.edge(p, corners[(i + 1) % corners.length]!.p, center)
      )
    };
  }
  walls(low: Ring, high: Ring, inward = false) {
    const sides = low.corners.map(({ p }, i) =>
      this.edge(p, high.corners[i]!.p)
    );
    low.corners.forEach(({ p, center }, i) => {
      const j = (i + 1) % sides.length;
      const top = high.corners[i]!.p;
      let surface;
      if (center) {
        const r = Math.hypot(p[0] - center[0], p[1] - center[1]);
        const dr = Math.hypot(top[0] - center[0], top[1] - center[1]) - r;
        const args = "(''," + this.axis(center) + ',' + real(r);
        surface = this.entity(
          dr === 0
            ? 'CYLINDRICAL_SURFACE' + args + ')'
            : 'CONICAL_SURFACE' +
                args +
                ',' +
                Math.atan2(dr, top[2] - p[2]) +
                ')'
        );
      } else {
        const next = low.corners[j]!.p;
        const dx = next[0] - p[0],
          dy = next[1] - p[1],
          dz = top[2] - p[2];
        const normal: Point = [
          dy * dz,
          -dx * dz,
          dx * (top[1] - p[1]) - dy * (top[0] - p[0])
        ];
        surface = this.entity(
          "PLANE(''," + this.axis(p, normal, [dx, dy, 0]) + ')'
        );
      }
      const loop = [
        low.edges[i]!,
        sides[j]!,
        '-' + high.edges[i]!,
        '-' + sides[i]!
      ];
      this.face([this.bound(loop, true, inward)], surface, inward);
    });
  }
  step() {
    const shell = this.entity(
      "CLOSED_SHELL('',(" + this.faces.join(',') + '))'
    );
    const solid = this.entity("MANIFOLD_SOLID_BREP('Bin'," + shell + ')');
    const length = this.entity(
      '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))'
    );
    const angle = this.entity(
      '(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))'
    );
    const steradian = this.entity(
      '(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())'
    );
    const context = this.entity(
      '(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((' +
        [length, angle, steradian].join(',') +
        "))REPRESENTATION_CONTEXT('','3D'))"
    );
    const rep = this.entity(
      "ADVANCED_BREP_SHAPE_REPRESENTATION('',(" +
        this.axis([0, 0, 0]) +
        ',' +
        solid +
        '),' +
        context +
        ')'
    );
    const app = this.entity("APPLICATION_CONTEXT('automotive design')");
    const pc = this.entity("PRODUCT_CONTEXT(''," + app + ",'mechanical')");
    const product = this.entity("PRODUCT('Bin','Bin','',(" + pc + '))');
    const version = this.entity(
      "PRODUCT_DEFINITION_FORMATION('',''," + product + ')'
    );
    const dc = this.entity(
      "PRODUCT_DEFINITION_CONTEXT('part definition'," + app + ",'design')"
    );
    const definition = this.entity(
      "PRODUCT_DEFINITION('design',''," + version + ',' + dc + ')'
    );
    const shape = this.entity(
      "PRODUCT_DEFINITION_SHAPE('',''," + definition + ')'
    );
    this.entity('SHAPE_DEFINITION_REPRESENTATION(' + shape + ',' + rep + ')');
    return [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('Gridfinity bin'),'2;1');",
      "FILE_NAME('bin.step','2000-01-01T00:00:00',(''),(''),'OpenZCAD','OpenZCAD','');",
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
      'ENDSEC;',
      'DATA;',
      ...this.entities,
      'ENDSEC;',
      'END-ISO-10303-21;'
    ].join('\n');
  }
}

export function gridfinityStep(dimensions: Record<string, number>) {
  const n = dimensions.wide!,
    m = dimensions.deep!,
    cols = dimensions.columns!,
    rows = dimensions.rows!;
  const w = n * 42 - 0.5,
    d = m * 42 - 0.5,
    h = dimensions.high! * 7;
  const s = new Shell();
  const bottom = s.ring(0, 0, 4.75, w, d, 3.75);
  const rim = s.ring(0, 0, h, w, d, 3.75);
  s.walls(bottom, rim);
  const feet: Ring[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < m; j++) {
      const x = 42 * (i - (n - 1) / 2),
        y = 42 * (j - (m - 1) / 2);
      // The centres of the four corner arcs remain 34 mm apart. A
      // 0.05 mm relief at the shoulder keeps the ledge a real planar face.
      const foot = (z: number, r: number) =>
        s.ring(x, y, z, 34 + 2 * r, 34 + 2 * r, r);
      const base = foot(0, 0.8),
        lower = foot(0.8, 1.6),
        upper = foot(2.6, 1.6),
        shoulder = foot(4.75, 3.7);
      s.walls(base, lower);
      s.walls(lower, upper);
      s.walls(upper, shoulder);
      feet.push(shoulder);
      const sockets: Ring[] = [];
      if (dimensions.magnets)
        for (const dx of [-13, 13])
          for (const dy of [-13, 13]) {
            const socket = (z: number) =>
              s.ring(x + dx, y + dy, z, 6.5, 6.5, 3.25);
            const opening = socket(0),
              end = socket(2.4);
            sockets.push(opening);
            s.walls(opening, end, true);
            s.cap(end, [], true);
          }
      s.cap(base, sockets, true);
    }
  s.cap(bottom, feet, true);
  const openings: Ring[] = [];
  const wall = 1.6,
    pitchX = (w - wall) / cols,
    pitchY = (d - wall) / rows;
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++) {
      const pocket = (z: number) =>
        s.ring(
          pitchX * (i - (cols - 1) / 2),
          pitchY * (j - (rows - 1) / 2),
          z,
          pitchX - wall,
          pitchY - wall,
          2.15
        );
      const floor = pocket(7),
        lip = pocket(h);
      s.cap(floor, []);
      s.walls(floor, lip, true);
      openings.push(lip);
    }
  s.cap(rim, openings);
  return s.step();
}
