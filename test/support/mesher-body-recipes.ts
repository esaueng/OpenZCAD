/**
 * The bodies `pnpm build:mesher-bodies` makes (see docs/mesher-bodies.md),
 * each with the property of it that a finite-element mesher has to cope with
 * and, where one exists, its volume in closed form.
 *
 * OpenFEA qualifies its mesher on these by name. Add a body for a new case
 * instead of changing the shape behind an existing name.
 */

import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  draftBody,
  extrudeSketch,
  filletEdges,
  findSketch,
  gearBody,
  getLatestSketchId,
  helicalSweepProfile,
  holeBody,
  listFeaturesInOrder,
  loftSections,
  mirrorBody,
  patternBody,
  resolveParamValue,
  revolveSketch,
  ribBody,
  sheetMetalBody,
  shellBody,
  threadBody,
  transformBody,
  type EdgeModifierInput,
  type HoleInput,
  type PatternInput
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type EdgeTopology,
  type FaceTopology,
  type PlaneId,
  type PrimitiveKind,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData,
  type SketchProfileReference,
  type UnitSystem
} from '@openzcad/shared';

import {
  buildDemoDocument,
  DEMO_DEFINITIONS
} from '../../apps/web/src/lib/demos';
import { filletedCornerDocument } from '../fixtures/chamfer-fillet-corner';
import { roundedBlockDocument } from '../fixtures/chamfer-rounded-block';
import {
  curvedChainDocument,
  ROUNDED_BLOCK_VOLUME
} from '../fixtures/curved-chamfer-chain';
import { loftedHollowDuct } from '../fixtures/lofted-hollow-duct';
import { nativeDetail } from '../fixtures/native-detail';
import { roundedCornerBox } from '../fixtures/rounded-corner-box';
import { circle, stackedLoft } from '../fixtures/stacked-loft';
import { elbowPath, roundProfile, sweptAlong } from '../fixtures/swept-elbow';
import { twoFilletCylinder } from '../fixtures/two-fillet-cylinder';
import type { BodyRecipe, KnownVolume } from './mesher-bodies';

const user = toUserId('user_mesher_bodies');
const { PI } = Math;
const TAN30 = Math.tan(PI / 6);

type Vec = [number, number, number];

/** A thread's notes on printing it upright: about a printer, not the shape. */
const PRINT_ADVISORIES =
  /^Feature "\w+": (Printed upright, a 30° flank overhangs|The crest flat is [\d.]+ mm wide, under a)/;

// ------------------------------------------------------------ closed forms

/** Cross section a round of radius `r` takes off (or fills into) a corner. */
const roundSection = (r: number) => (1 - PI / 4) * r * r;
/** Distance of that section's centroid from either side of the corner. */
const roundInset = (r: number) => (r * (10 - 3 * PI)) / (3 * (4 - PI));

/** A box `w` × `d` × `h` with its vertical edges and its bottom outline round. */
function roundedBoxVolume(
  w: number,
  d: number,
  h: number,
  corner: number,
  bottom: number
): number {
  const outline = 2 * (w + d) - 8 * corner;
  return (
    (w * d - 4 * roundSection(corner)) * h -
    roundSection(bottom) * (outline + 2 * PI * (corner - roundInset(bottom)))
  );
}

/**
 * What an ISO 68-1 groove of `length` that runs out through both ends cuts
 * from radius `from` to `to`: at each radius the groove takes the same part
 * `width / pitch` of the turn, whatever the length.
 */
function grooveVolume(
  pitch: number,
  length: number,
  from: number,
  to: number,
  /** The groove's axial width at radius r, as `at0 + slope · r`. */
  at0: number,
  slope: number
): number {
  const antiderivative = (r: number) =>
    2 * PI * ((at0 * r * r) / 2 + (slope * r ** 3) / 3);
  return (length / pitch) * (antiderivative(to) - antiderivative(from));
}

// ---------------------------------------------------------------- building

function closedRegions(document: ProjectDocument, sketchId: SketchId) {
  const objects = findSketch(document, sketchId)!.objectIds.map((id) => {
    const node = document.nodes[id];
    if (node?.kind !== 'sketch-object') throw new Error('Not an object.');
    return { id, data: node.data };
  });
  const { profiles } = computeSketchProfileAnalysis(objects, (value) =>
    resolveParamValue(value, {}, 'dimension')
  );
  if (!profiles.length) throw new Error('The sketch bounds no region.');
  return profiles;
}

/** What the last sketch of a document encloses, measured without the kernel. */
const sketchedArea = (document: ProjectDocument) =>
  closedRegions(document, getLatestSketchId(document)!).reduce(
    (sum, { area }) => sum + area,
    0
  );

/** A part under construction: its document and the body made last. */
class Part {
  constructor(
    readonly adapter: ExactKernelAdapter,
    public document: ProjectDocument
  ) {}

  static start(adapter: ExactKernelAdapter, units: UnitSystem = 'mm'): Part {
    return new Part(adapter, createProjectDocument('Mesher body', user, units));
  }

  static box(
    adapter: ExactKernelAdapter,
    [width, height, depth]: Vec,
    units: UnitSystem = 'mm'
  ): Part {
    const part = Part.start(adapter, units);
    part.add('box', { width, height, depth });
    return part;
  }

  get body(): BodyId {
    return this.document.bodyOrder.at(-1)!;
  }

  get featureId() {
    return listFeaturesInOrder(this.document).at(-1)!.featureId;
  }

  /** A primitive, moved to `at` after turning; returns its body. */
  add(
    kind: PrimitiveKind,
    dimensions: Record<string, number>,
    at: Vec = [0, 0, 0],
    turn: Vec = [0, 0, 0]
  ): BodyId {
    this.document = addPrimitiveFeature(this.document, {
      name: kind,
      primitiveKind: kind,
      dimensions
    });
    const id = this.body;
    if ([...at, ...turn].some((value) => value !== 0))
      this.document = transformBody(this.document, {
        name: 'Place',
        targetBodyId: id,
        translation: { x: at[0], y: at[1], z: at[2] },
        rotationDeg: { x: turn[0], y: turn[1], z: turn[2] }
      }).document;
    return id;
  }

  combine(operation: 'union' | 'subtract', targetBodyIds: BodyId[]): void {
    this.document = booleanBodies(this.document, {
      name: operation,
      operation,
      targetBodyIds
    }).document;
  }

  /** Adds or cuts one primitive at the body made last. */
  with(
    operation: 'union' | 'subtract',
    kind: PrimitiveKind,
    dimensions: Record<string, number>,
    at?: Vec,
    turn?: Vec
  ): void {
    const base = this.body;
    this.combine(operation, [base, this.add(kind, dimensions, at, turn)]);
  }

  sketch(plane: PlaneId, offset: number, objects: SketchObjectData[]) {
    const { document, sketchId } = addSketchFeature(this.document, {
      name: 'Sketch',
      planeRef: { type: 'canonical', plane, offset },
      objects
    });
    this.document = document;
    const entityIds = [...findSketch(document, sketchId)!.objectIds];
    const all: SketchProfileReference = {
      all: true,
      sourceEntityIds: entityIds
    };
    return { sketchId, entityIds, all };
  }

  /** The closed regions of a sketch, as a feature refers to them. */
  regions(sketchId: SketchId) {
    return closedRegions(this.document, sketchId).map(
      (region): SketchProfileReference => ({
        profileId: region.profileId,
        regionFingerprint: region.regionFingerprint,
        samplePoint: region.samplePoint,
        sourceArea: region.area,
        sourceEntityIds: region.sourceEntityIds
      })
    );
  }

  /** A sketch with one closed region, as a sweep or loft takes it. */
  section(plane: PlaneId, offset: number, objects: SketchObjectData[]) {
    const { sketchId } = this.sketch(plane, offset, objects);
    const regions = this.regions(sketchId);
    if (regions.length !== 1) throw new Error('Expected one closed region.');
    return { sketchId, profile: regions[0]! };
  }

  extrude(
    plane: PlaneId,
    offset: number,
    objects: SketchObjectData[],
    distance: number,
    operation?: 'add'
  ): void {
    const base = operation ? this.body : undefined;
    const { sketchId, all } = this.sketch(plane, offset, objects);
    this.document = extrudeSketch(this.document, {
      name: 'Extrude',
      sketchId,
      distance,
      profiles: [all],
      ...(operation ? { operation, targetBodyId: base! } : {})
    }).document;
  }

  private async topology() {
    const derived = await this.adapter.syncDocument(this.document);
    if (derived.warnings.length) throw new Error(derived.warnings.join(' | '));
    return derived.bodyRepresentations[this.body]!.topology!;
  }

  /** The planar face that lies farthest along its own outward `normal`. */
  async planeFacing(normal: Vec): Promise<FaceTopology> {
    const along = (point: { x: number; y: number; z: number }) =>
      point.x * normal[0] + point.y * normal[1] + point.z * normal[2];
    const [face] = (await this.topology()).faces
      .filter(
        ({ geometry }) =>
          geometry?.surfaceType === 'plane' &&
          geometry.normal &&
          along(geometry.normal) > 1 - 1e-9
      )
      .sort((a, b) => along(b.geometry!.center) - along(a.geometry!.center));
    if (!face) throw new Error(`No planar face looks along ${normal.join()}.`);
    return face;
  }

  async cylinderOfRadius(radius: number): Promise<FaceTopology> {
    const faces = (await this.topology()).faces.filter(
      ({ geometry }) =>
        geometry?.surfaceType === 'cylinder' &&
        Math.abs((geometry.radius ?? 0) - radius) < 1e-9 * radius
    );
    if (faces.length !== 1)
      throw new Error(`Expected one cylinder of radius ${radius}.`);
    return faces[0]!;
  }

  /** Exactly `count` edges, all of whose drawn points satisfy `where`. */
  async edges(
    count: number,
    where: (x: number, y: number, z: number) => boolean
  ): Promise<EdgeTopology[]> {
    const edges = (await this.topology()).edges.filter(
      ({ displayRole, points }) => {
        if (displayRole === 'seam') return false;
        for (let at = 0; at < points.length; at += 3)
          if (!where(points[at]!, points[at + 1]!, points[at + 2]!))
            return false;
        return true;
      }
    );
    if (edges.length !== count)
      throw new Error(`Expected ${count} edges, found ${edges.length}.`);
    return edges;
  }

  fillet(
    edges: EdgeTopology[],
    size: number,
    more: Partial<EdgeModifierInput> = {}
  ): void {
    this.document = filletEdges(this.document, {
      ...this.modified(edges, size),
      ...more
    }).document;
  }

  chamfer(edges: EdgeTopology[], size: number): void {
    this.document = chamferEdges(
      this.document,
      this.modified(edges, size)
    ).document;
  }

  private modified(edges: EdgeTopology[], size: number): EdgeModifierInput {
    return {
      name: 'Edges',
      targetBodyId: this.body,
      edgeHashes: edges.map(({ hash }) => hash),
      ...(edges.every(({ reference }) => reference)
        ? { edgeReferences: edges.map(({ reference }) => reference!) }
        : {}),
      size
    };
  }

  /** A hole through (or into) the top face, at world `at` on it. */
  async hole(
    top: number,
    at: readonly (readonly [number, number])[],
    input: Partial<HoleInput> & Pick<HoleInput, 'diameter'>
  ): Promise<void> {
    const targetBodyId = this.body;
    const face = await this.planeFacing([0, 0, 1]);
    const { sketchId, entityIds } = this.sketch(
      'XY',
      top,
      at.map(([x, y]) => ({ objectKind: 'point', x, y }))
    );
    this.document = holeBody(this.document, {
      name: 'Hole',
      targetBodyId,
      faceHash: face.hash,
      ...(face.reference ? { faceReference: face.reference } : {}),
      style: 'simple',
      depthMode: 'through',
      position: { u: 0, v: 0 },
      points: { sketchId, pointIds: entityIds },
      ...input
    }).document;
  }

  async shell(openings: Vec[], thickness: number): Promise<void> {
    const faces: FaceTopology[] = [];
    for (const normal of openings) faces.push(await this.planeFacing(normal));
    this.document = shellBody(this.document, {
      name: 'Shell',
      targetBodyId: this.body,
      openingFaceHashes: faces.map(({ hash }) => hash),
      ...(faces.every(({ reference }) => reference)
        ? { openingFaceReferences: faces.map(({ reference }) => reference!) }
        : {}),
      thickness
    }).document;
  }

  pattern(input: Omit<PatternInput, 'name' | 'targetBodyId'>): void {
    this.document = patternBody(this.document, {
      name: 'Pattern',
      targetBodyId: this.body,
      ...input
    }).document;
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The closed outline through `points`. */
const outline = (
  points: readonly (readonly [number, number])[]
): SketchObjectData[] =>
  points.map(([x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length]!;
    return { objectKind: 'line', x1, y1, x2, y2 };
  });

const rectangle = (
  width: number,
  height: number,
  centerX = 0,
  centerY = 0
): SketchObjectData => ({
  objectKind: 'rectangle',
  width,
  height,
  centerX,
  centerY
});

const lettering = (
  text: string,
  size: number,
  x: number,
  y: number
): SketchObjectData => ({
  objectKind: 'text',
  text,
  fontFamily: 'open-sans',
  fontStyle: 'bold',
  size,
  x,
  y
});

// ----------------------------------------------------------- the first set

const box = (size: Vec, purpose: string, units?: UnitSystem): BodyRecipe => ({
  purpose,
  volume: { value: size[0] * size[1] * size[2] },
  build: (adapter) => Part.box(adapter, size, units).document
});

const beam = (perMm: number, units: UnitSystem) =>
  box(
    [200 / perMm, 20 / perMm, 20 / perMm],
    `A beam in ${units}: bending against theory in every document unit`,
    units
  );

function plate(
  purpose: string,
  units: UnitSystem = 'mm',
  perMm = 1,
  [w, d, h, hole]: [number, number, number, number] = [200, 100, 4, 20]
): BodyRecipe {
  return {
    purpose,
    volume: { value: ((w * d - (PI * hole ** 2) / 4) * h) / perMm ** 3 },
    build: async (adapter) => {
      const part = Part.box(adapter, [w / perMm, d / perMm, h / perMm], units);
      const top = await part.planeFacing([0, 0, 1]);
      return holeBody(part.document, {
        name: 'Hole',
        targetBodyId: part.body,
        faceHash: top.hash,
        faceReference: top.reference!,
        style: 'simple',
        depthMode: 'through',
        diameter: hole / perMm,
        position: { u: 0, v: 0 }
      }).document;
    }
  };
}

const cavity = (
  purpose: string,
  size: Vec,
  tool: PrimitiveKind,
  dimensions: Record<string, number>,
  at: Vec,
  removed: number,
  turn?: Vec
): BodyRecipe => ({
  purpose,
  volume: { value: size[0] * size[1] * size[2] - removed },
  build: (adapter) => {
    const part = Part.box(adapter, size);
    part.with('subtract', tool, dimensions, at, turn);
    return part.document;
  }
});

/** The names the demo documents' bodies have in this set. */
const DEMO_BODIES: Record<string, string[]> = {
  scissors: ['demo-scissors', 'demo-scissors-1', 'demo-scissors-2']
};

/** What a 45° chamfer of size `d` takes off an outer rim of radius `r`. */
const rimChamfer = (r: number, d: number) =>
  ((d * d) / 2) * 2 * PI * (r - d / 3);

const DEMO_VOLUMES: Record<string, KnownVolume> = {
  // Base, wall, the boss in front of the wall, its bore, two mounting holes
  // and two rounds along the wall.
  bracket: {
    value:
      80 * 40 * 8 +
      80 * 8 * 31.5 +
      PI * (10 ** 2 * 10 - 4 ** 2 * 18 - 2 * 3 ** 2 * 8) -
      2 * roundSection(3) * 80
  },
  // Rim, hub above it, six bolt holes and three chamfered edges.
  flange: {
    value:
      PI *
        ((45 ** 2 - 12 ** 2) * 10 +
          (24 ** 2 - 12 ** 2) * 16 -
          6 * 3 ** 2 * 10) -
      2 * rimChamfer(45, 1.5) -
      rimChamfer(24, 1.5)
  },
  // Base with four round corners, and eight fins above it.
  heatsink: {
    value: (90 * 60 - 4 * roundSection(2.5)) * 6 + 8 * 3 * 60 * 21.5
  }
};

const M10_PITCH = 1.5;
const M10_ROOT = 5 - (5 / 8) * (Math.sqrt(3) / 2) * M10_PITCH;

const FIRST_SET: Record<string, BodyRecipe> = {
  'beam-mm': beam(1, 'mm'),
  'beam-cm': beam(10, 'cm'),
  'beam-m': beam(1000, 'm'),
  'beam-inch': beam(25.4, 'inch'),
  'validation-cantilever': box(
    [180, 24, 24],
    "The cantilever of OpenFEA's validation cases"
  ),
  'validation-plate': plate(
    "The plate with a hole of OpenFEA's validation cases",
    'mm',
    1,
    [120, 60, 6, 15]
  ),
  'thick-pipe': {
    purpose: 'Stresses of Lamé in a thick pipe',
    volume: { value: PI * (20 ** 2 - 10 ** 2) * 60 },
    build: (adapter) => {
      const part = Part.start(adapter);
      part.add('cylinder', { radius: 20, height: 60 });
      part.with(
        'subtract',
        'cylinder',
        { radius: 10, height: 80 },
        [0, 0, -10]
      );
      return part.document;
    }
  },
  'cavity-box': cavity(
    'A void that no face opens to the outside',
    [60, 40, 30],
    'box',
    { width: 30, height: 20, depth: 10 },
    [15, 10, 10],
    30 * 20 * 10
  ),
  'cavity-ball': cavity(
    'A void bounded by a sphere',
    [40, 40, 40],
    'sphere',
    { radius: 10 },
    [20, 20, 20],
    (4 / 3) * PI * 10 ** 3
  ),
  'cavity-channel': cavity(
    'A void bounded by a cylinder',
    [80, 30, 30],
    'cylinder',
    { radius: 6, height: 50 },
    [15, 15, 15],
    PI * 6 ** 2 * 50,
    [0, 90, 0]
  ),
  'plate-hole': plate('Stress concentration at a hole in a thin plate'),
  'plate-hole-m': plate('The same plate in metres', 'm', 1000),
  'plate-hole-inch': plate('The same plate in inches', 'inch', 25.4),
  'two-fillet-cylinder': {
    purpose: 'Tangent toroidal rounds on both rims',
    volume: {
      value:
        PI * 46 ** 2 * 33 -
        [3, 4].reduce(
          (sum, r) => sum + roundSection(r) * 2 * PI * (46 - roundInset(r)),
          0
        )
    },
    build: async (adapter) => (await twoFilletCylinder(adapter)).document
  },
  'rounded-corner-box': {
    purpose: 'Rounds that run tangent into flat walls',
    volume: { value: (40 * 30 - 4 * roundSection(5)) * 20 },
    build: async (adapter) =>
      (await roundedCornerBox((document) => adapter.syncDocument(document)))
        .document
  },
  'lofted-duct': {
    purpose: 'A thin wall between slanted faces, open at both ends',
    // 60 × 40 to 40 × 20 over a height of 40, one side upright. At any height
    // the 2 mm wall takes `x` off the width and `y` off the depth, which are
    // 50 and 30 on average.
    volume: () => {
      const x = 2 + Math.sqrt(5);
      const y = Math.sqrt(17);
      return { value: 40 * (50 * y + 30 * x - x * y) };
    },
    build: async (adapter) => (await loftedHollowDuct(adapter)).document
  },
  'loft-ruled': {
    purpose: 'An oblique cone wall as a free-form surface',
    volume: { value: ((PI * 60) / 3) * (25 ** 2 + 25 * 10 + 10 ** 2) },
    build: () => stackedLoft('ruled', [circle(25), circle(10, 12)]).document
  },
  'loft-smooth': {
    purpose: 'A loft through three sections, in many free-form patches',
    build: () =>
      stackedLoft('smooth', [circle(25), circle(10, 12), circle(18)]).document
  },
  'swept-elbow': {
    purpose: 'A bend made of 902 small flat facets',
    build: () => sweptAlong(roundProfile(5), elbowPath, 'smooth').document
  },
  'curved-chain': {
    purpose: 'One round along a block',
    volume: { value: ROUNDED_BLOCK_VOLUME },
    build: async (adapter) => (await curvedChainDocument(adapter)).document
  },
  'filleted-corner': {
    purpose: 'Two small rounds on a block',
    volume: { value: (36 * 41 - 2 * roundSection(1)) * 11.5 },
    build: async (adapter) => (await filletedCornerDocument(adapter)).document
  },
  'rounded-block': {
    purpose: 'Small rounds that meet in a corner and end on a large round',
    build: async (adapter) => (await roundedBlockDocument(adapter)).document
  },
  counterbore: {
    purpose: 'A blind counterbored hole',
    volume: { value: 30 * 24 * 18 - PI * (5 ** 2 * 3 + 3 ** 2 * 5) },
    build: async (adapter) =>
      (
        await nativeDetail(adapter, 'hole', {
          style: 'counterbore',
          depthMode: 'blind'
        })
      ).document
  },
  'chamfer-4': {
    purpose: 'Chamfers on the four upright edges',
    volume: { value: (30 * 24 - 4 * 2) * 18 },
    build: async (adapter) =>
      (await nativeDetail(adapter, 'chamfer', {}, 4)).document
  },
  'thin-tray': {
    purpose: 'Walls and floor 1.5 mm thick',
    volume: { value: 100 * 60 * 25 - 97 * 57 * 23.5 },
    build: async (adapter) => {
      const part = Part.box(adapter, [100, 60, 25]);
      await part.shell([[0, 0, 1]], 1.5);
      return part.document;
    }
  },
  'threaded-rod': {
    purpose: 'A modeled M10 thread',
    advisories: PRINT_ADVISORIES,
    volume: {
      value:
        PI * 5 ** 2 * 20 -
        grooveVolume(
          M10_PITCH,
          20,
          M10_ROOT,
          5,
          M10_PITCH / 4 - 2 * TAN30 * M10_ROOT,
          2 * TAN30
        ),
      tolerance: 1e-3
    },
    build: async (adapter) => {
      const part = Part.start(adapter);
      part.add('cylinder', { radius: 5, height: 20 });
      const wall = await part.cylinderOfRadius(5);
      return threadBody(part.document, {
        name: 'Thread',
        targetBodyId: part.body,
        faceHash: wall.hash,
        ...(wall.reference ? { faceReference: wall.reference } : {}),
        profile: 'iso-metric'
      }).document;
    }
  },
  ...Object.fromEntries(
    DEMO_DEFINITIONS.map((demo): [string, BodyRecipe] => [
      `demo-${demo.key}`,
      {
        purpose: `${demo.name}: ${demo.tagline}`,
        ...(DEMO_BODIES[demo.key] ? { names: DEMO_BODIES[demo.key]! } : {}),
        ...(DEMO_VOLUMES[demo.key] ? { volume: DEMO_VOLUMES[demo.key]! } : {}),
        build: (adapter) =>
          buildDemoDocument(demo, user, (document) =>
            adapter.syncDocument(document)
          )
      }
    ])
  )
};

// ---------------------------------------------------------- feature bodies

const TAP = { pitch: 1.5, bore: 4.25, major: 5, depth: 6 };

const COIL = { radius: 10, wire: 1.5, pitch: 6, turns: 3 };

const known = (value: number, tolerance?: number): KnownVolume => ({
  value,
  ...(tolerance === undefined ? {} : { tolerance })
});

const FEATURE_SET: Record<string, BodyRecipe> = {
  'revolved-dome': {
    purpose: 'A revolve that meets its axis: a sphere pole on a tangent wall',
    volume: known(PI * 10 ** 2 * 20 + (2 / 3) * PI * 10 ** 3),
    build: (adapter) => {
      const part = Part.start(adapter);
      const { sketchId } = part.sketch('XZ', 0, [
        { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { objectKind: 'line', x1: 10, y1: 0, x2: 10, y2: 20 },
        {
          objectKind: 'arc',
          centerX: 0,
          centerY: 20,
          radius: 10,
          startAngleDeg: 0,
          endAngleDeg: 90
        },
        { objectKind: 'line', x1: 0, y1: 30, x2: 0, y2: 0 }
      ]);
      return revolveSketch(part.document, {
        name: 'Revolve',
        sketchId,
        profile: part.regions(sketchId)[0]!,
        axis: 'vertical'
      }).document;
    }
  },
  'revolved-sector': {
    purpose: 'A 100° wedge whose two flat ends meet on the axis',
    volume: known(((100 / 360) * PI * 20 ** 2 * 30) / 3),
    build: (adapter) => {
      const part = Part.start(adapter);
      const { sketchId } = part.sketch(
        'XZ',
        0,
        outline([
          [0, 0],
          [20, 0],
          [0, 30]
        ])
      );
      return revolveSketch(part.document, {
        name: 'Revolve',
        sketchId,
        profile: part.regions(sketchId)[0]!,
        axis: 'vertical',
        angleDeg: 100,
        axisCorners: 'shared'
      }).document;
    }
  },
  'countersunk-plate-inch': {
    purpose: 'Four countersunk screw holes in inches',
    volume: known(
      (() => {
        const [r, R] = [0.1, 0.2];
        const sink = (R - r) / Math.tan((41 * PI) / 180);
        return (
          4 * 2 * 0.25 -
          4 *
            PI *
            (r * r * (0.25 - sink) + (sink / 3) * (R * R + R * r + r * r))
        );
      })()
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [4, 2, 0.25], 'inch');
      await part.hole(
        0.25,
        [
          [0.5, 0.5],
          [3.5, 0.5],
          [0.5, 1.5],
          [3.5, 1.5]
        ],
        {
          style: 'countersink',
          diameter: 0.2,
          countersinkDiameter: 0.4,
          countersinkAngleDeg: 82
        }
      );
      return part.document;
    }
  },
  'tapped-block': {
    purpose: 'A tapped M10 through hole: a modeled internal thread',
    advisories: PRINT_ADVISORIES,
    volume: known(
      20 * 20 * TAP.depth -
        PI * TAP.bore ** 2 * TAP.depth -
        grooveVolume(
          TAP.pitch,
          TAP.depth,
          TAP.bore,
          TAP.major,
          TAP.pitch / 8 + 2 * TAN30 * TAP.major,
          -2 * TAN30
        ),
      1e-3
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [20, 20, TAP.depth]);
      await part.hole(TAP.depth, [[10, 10]], {
        diameter: 2 * TAP.bore,
        standard: { system: 'iso', size: 'M10', kind: 'tap-drill' },
        tapped: {}
      });
      return part.document;
    }
  },
  'fillet-variable': {
    purpose: 'A round that grows from 2 to 6 mm along its edge',
    volume: known(
      60 * 40 * 20 - ((1 - PI / 4) * 60 * (2 ** 2 + 2 * 6 + 6 ** 2)) / 3,
      1e-6
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [60, 40, 20]);
      part.fillet(
        await part.edges(1, (_, y, z) => near(y, 0) && near(z, 20)),
        2,
        {
          endRadius: 6,
          radiusLaw: 'linear'
        }
      );
      return part.document;
    }
  },
  'fillet-face': {
    purpose:
      'Every edge of one face rounded: an eighth of a ball and a small flat ledge at each sharp corner',
    volume: known(
      40 * 30 * 15 -
        2 * (34 + 24) * roundSection(3) -
        4 * (3 ** 3 - (PI * 3 ** 3) / 6)
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [40, 30, 15]);
      part.fillet(await part.edges(4, (_x, _y, z) => near(z, 15)), 3);
      return part.document;
    }
  },
  'fillet-into-fillet': {
    purpose: 'A small round that runs around a corner over a larger round',
    volume: known(
      (() => {
        const [R, r] = [8, 2];
        const wall = 40 - 6 - R;
        const base = 40 - 6 - R;
        return (
          (40 * 6 + 34 * 6 + roundSection(R)) * 20 -
          roundSection(r) * (wall + base + (PI / 2) * (R + roundInset(r)))
        );
      })(),
      1e-6
    ),
    build: async (adapter) => {
      const part = Part.start(adapter);
      part.extrude(
        'XY',
        0,
        outline([
          [0, 0],
          [40, 0],
          [40, 6],
          [6, 6],
          [6, 40],
          [0, 40]
        ]),
        20
      );
      part.fillet(await part.edges(1, (x, y) => near(x, 6) && near(y, 6)), 8);
      part.fillet(
        await part.edges(
          3,
          (x, y, z) => near(z, 20) && x > 6 - 1e-6 && y > 6 - 1e-6
        ),
        2
      );
      return part.document;
    }
  },
  'boss-root-fillet-inch': {
    purpose: 'A bored boss with a round at its root, in inches',
    volume: known(
      2 * 2 * 0.3 +
        PI * 0.4 ** 2 * 0.8 +
        roundSection(0.15) * 2 * PI * (0.4 + roundInset(0.15)) -
        PI * 0.2 ** 2 * 1.1,
      1e-6
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [2, 2, 0.3], 'inch');
      part.extrude(
        'XY',
        0.3,
        [{ objectKind: 'circle', radius: 0.4, centerX: 1, centerY: 1 }],
        0.8,
        'add'
      );
      part.fillet(
        await part.edges(
          1,
          (x, y, z) => near(z, 0.3) && Math.hypot(x - 1, y - 1) < 0.41
        ),
        0.15
      );
      part.with(
        'subtract',
        'cylinder',
        { radius: 0.2, height: 2 },
        [1, 1, -0.5]
      );
      return part.document;
    }
  },
  'drafted-cup': {
    purpose: 'Molded walls with 4° of draft, 1.5 mm thick',
    volume: known(
      (() => {
        const slope = Math.tan((4 * PI) / 180);
        const t = 1.5;
        const inset = t / Math.cos((4 * PI) / 180);
        // Half sizes at the height z shrink by z·slope.
        const block = (a: number, b: number, from: number, to: number) => {
          const at = (z: number) => 4 * (a - z * slope) * (b - z * slope);
          return (
            ((to - from) / 6) * (at(from) + 4 * at((from + to) / 2) + at(to))
          );
        };
        return block(25, 20, 0, 30) - block(25 - inset, 20 - inset, 0, 30 - t);
      })(),
      1e-9
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [50, 40, 30]);
      const walls: FaceTopology[] = [];
      for (const normal of [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0]
      ] as Vec[])
        walls.push(await part.planeFacing(normal));
      part.document = draftBody(part.document, {
        name: 'Draft',
        targetBodyId: part.body,
        faceHashes: walls.map(({ hash }) => hash),
        faceReferences: walls.map(({ reference }) => reference!),
        pullDirection: { x: 0, y: 0, z: 1 },
        neutralPoint: { x: 0, y: 0, z: 0 },
        angleDeg: -4
      }).document;
      await part.shell([[0, 0, -1]], 1.5);
      return part.document;
    }
  },
  'ribbed-bracket': {
    purpose: 'A 2 mm rib across the inside corner of a bracket',
    volume: known((40 * 5 + 35 * 5) * 20 + (25 ** 2 / 2) * 2),
    build: (adapter) => {
      const part = Part.box(adapter, [40, 5, 20]);
      part.with('union', 'box', { width: 5, height: 40, depth: 20 });
      const targetBodyId = part.body;
      const { sketchId, entityIds } = part.sketch('XY', 10, [
        { objectKind: 'line', x1: 5, y1: 30, x2: 30, y2: 5 }
      ]);
      return ribBody(part.document, {
        name: 'Rib',
        targetBodyId,
        profile: { sketchId, entityIds },
        thickness: 2,
        thicknessSide: 'symmetric',
        direction: 'parallel'
      }).document;
    }
  },
  'perforated-plate': {
    purpose: 'A linear pattern: 28 holes with 2 mm between them',
    volume: known((80 * 50 - 28 * PI * 4 ** 2) * 3),
    build: async (adapter) => {
      const part = Part.box(adapter, [80, 50, 3]);
      await part.hole(3, [[10, 10]], { diameter: 8 });
      part.pattern({
        patternKind: 'grid',
        count: 7,
        axis: 'x',
        spacing: 10,
        count2: 4,
        axis2: 'y',
        spacing2: 10,
        sourceFeatureIds: [part.featureId]
      });
      return part.document;
    }
  },
  'mirrored-clevis': {
    purpose: 'Two halves mirrored into one body, with a bore through both lugs',
    volume: known(
      2 * (30 * 30 * 8 + (30 * 20 + (PI * 15 ** 2) / 2 - PI * 6 ** 2) * 8)
    ),
    build: (adapter) => {
      const part = Part.box(adapter, [30, 30, 8]);
      part.extrude(
        'YZ',
        10,
        [
          { objectKind: 'line', x1: 0, y1: 8, x2: 30, y2: 8 },
          { objectKind: 'line', x1: 30, y1: 8, x2: 30, y2: 28 },
          {
            objectKind: 'arc',
            centerX: 15,
            centerY: 28,
            radius: 15,
            startAngleDeg: 0,
            endAngleDeg: 180
          },
          { objectKind: 'line', x1: 0, y1: 28, x2: 0, y2: 8 }
        ],
        8,
        'add'
      );
      part.with(
        'subtract',
        'cylinder',
        { radius: 6, height: 40 },
        [-5, 15, 28],
        [0, 90, 0]
      );
      const half = part.body;
      part.document = mirrorBody(part.document, {
        name: 'Mirror',
        targetBodyId: half,
        plane: {
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 1, y: 0, z: 0 }
        }
      }).document;
      part.combine('union', [half, part.body]);
      return part.document;
    }
  },
  'shelled-filleted-box': {
    purpose: 'A thin shell of a rounded box: rounds inside and outside',
    volume: known(
      roundedBoxVolume(60, 40, 25, 8, 4) - roundedBoxVolume(56, 36, 23, 6, 2),
      1e-6
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [60, 40, 25]);
      const upright: EdgeTopology[] = [];
      for (const cornerX of [0, 60])
        for (const cornerY of [0, 40])
          upright.push(
            ...(await part.edges(
              1,
              (x, y) => near(x, cornerX) && near(y, cornerY)
            ))
          );
      part.fillet(upright, 8);
      part.fillet(await part.edges(8, (_x, _y, z) => near(z, 0)), 4);
      await part.shell([[0, 0, 1]], 2);
      return part.document;
    }
  },
  'shell-three-openings': {
    purpose: 'A shell open on three sides that share a corner',
    volume: known(40 ** 3 - 38 ** 3),
    build: async (adapter) => {
      const part = Part.box(adapter, [40, 40, 40]);
      await part.shell(
        [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1]
        ],
        2
      );
      return part.document;
    }
  },
  spring: {
    purpose: 'A coil spring: one long free-form face around a wire',
    volume: known(
      PI * COIL.wire ** 2 * 2 * PI * COIL.radius * COIL.turns,
      1e-5
    ),
    build: (adapter) => {
      const part = Part.start(adapter);
      const profile = part.section('XZ', 0, [
        {
          objectKind: 'circle',
          radius: COIL.wire,
          centerX: COIL.radius,
          centerY: 0
        }
      ]);
      return helicalSweepProfile(part.document, {
        name: 'Coil',
        profile,
        axisOrigin: { x: 0, y: 0, z: 0 },
        axisDirection: { x: 0, y: 0, z: 1 },
        radius: COIL.radius,
        pitch: COIL.pitch,
        turns: COIL.turns,
        construction: 'in-place'
      }).document;
    }
  },
  'loft-square-to-round': {
    purpose: 'A loft from a square to a circle',
    build: (adapter) => {
      const part = Part.start(adapter);
      const sections = [
        part.section('XY', 0, [rectangle(40, 40)]),
        part.section('XY', 50, [circle(12)])
      ];
      return loftSections(part.document, {
        name: 'Loft',
        sections,
        mode: 'ruled'
      }).document;
    }
  },
  'embossed-text': {
    purpose: 'Raised lettering: many short edges and small faces on a plate',
    volume: (document) => known(50 * 20 * 4 + sketchedArea(document), 1e-6),
    build: (adapter) => {
      const part = Part.box(adapter, [50, 20, 4]);
      part.extrude('XY', 4, [lettering('FEA 8', 10, 6, 6)], 1, 'add');
      return part.document;
    }
  },
  'thin-fin-block': {
    purpose: 'A 0.4 mm wall that stands on a thick block',
    volume: known(40 * 30 * 30 + 40 * 0.4 * 20),
    build: (adapter) => {
      const part = Part.box(adapter, [40, 30, 30]);
      part.with(
        'union',
        'box',
        { width: 40, height: 0.4, depth: 20 },
        [0, 14.8, 30]
      );
      return part.document;
    }
  },
  'tiny-details': {
    purpose: 'A 1 mm hole, a 0.3 mm chamfer and a 0.5 mm step on a 300 mm part',
    volume: known(
      300 * 200 * 20 - PI * 0.5 ** 2 * 20 - (0.3 ** 2 / 2) * 300 + 0.5 ** 3
    ),
    build: async (adapter) => {
      const part = Part.box(adapter, [300, 200, 20]);
      part.chamfer(
        await part.edges(1, (_, y, z) => near(y, 0) && near(z, 20)),
        0.3
      );
      part.with(
        'union',
        'box',
        { width: 0.5, height: 0.5, depth: 0.5 },
        [100, 100, 20]
      );
      part.with(
        'subtract',
        'cylinder',
        { radius: 0.5, height: 30 },
        [220, 60, -5]
      );
      return part.document;
    }
  },
  'cavity-two': {
    purpose: 'Two separate voids, 2 mm apart',
    volume: known(60 * 30 * 30 - 20 * 16 * 16 - (4 / 3) * PI * 9 ** 3),
    build: (adapter) => {
      const part = Part.box(adapter, [60, 30, 30]);
      part.with(
        'subtract',
        'box',
        { width: 20, height: 16, depth: 16 },
        [8, 7, 7]
      );
      part.with('subtract', 'sphere', { radius: 9 }, [39, 15, 15]);
      return part.document;
    }
  },
  'tangent-cylinder': {
    purpose: 'A cylinder whose wall runs tangent into two sides of a box',
    volume: known(40 * 20 * 15 + (PI * 10 ** 2 * 15) / 2),
    build: (adapter) => {
      const part = Part.box(adapter, [40, 20, 15]);
      part.with('union', 'cylinder', { radius: 10, height: 15 }, [40, 10, 0]);
      return part.document;
    }
  },
  'tangent-sphere': {
    purpose: 'A half ball that touches four sides of a box at one point each',
    volume: known(30 * 20 * 20 + (2 / 3) * PI * 10 ** 3),
    build: (adapter) => {
      const part = Part.box(adapter, [30, 20, 20]);
      part.with('union', 'sphere', { radius: 10 }, [30, 10, 10]);
      return part.document;
    }
  },
  'pipe-tee': {
    purpose: 'Two pipes that meet: saddle curves outside and inside',
    build: (adapter) => {
      const part = Part.start(adapter);
      part.add('cylinder', { radius: 15, height: 80 });
      const turn: Vec = [0, 90, 0];
      part.with(
        'union',
        'cylinder',
        { radius: 10, height: 40 },
        [0, 0, 40],
        turn
      );
      part.with(
        'subtract',
        'cylinder',
        { radius: 12, height: 100 },
        [0, 0, -10]
      );
      part.with(
        'subtract',
        'cylinder',
        { radius: 7, height: 50 },
        [0, 0, 40],
        turn
      );
      return part.document;
    }
  },
  'sharp-wedge': {
    purpose: 'Two faces that meet at 8°',
    volume: known(((60 * 60 * Math.tan((8 * PI) / 180)) / 2) * 20),
    build: (adapter) => {
      const part = Part.start(adapter);
      part.extrude(
        'XY',
        0,
        outline([
          [0, 0],
          [60, 0],
          [60, 60 * Math.tan((8 * PI) / 180)]
        ]),
        20
      );
      return part.document;
    }
  },
  'ring-torus': {
    purpose: 'One face that closes in both directions, with no sharp edge',
    volume: known(2 * PI ** 2 * 20 * 5 ** 2),
    build: (adapter) => {
      const part = Part.start(adapter);
      part.add('torus', { majorRadius: 20, minorRadius: 5 });
      return part.document;
    }
  },
  'spur-gear': {
    purpose: 'Involute teeth with root rounds',
    build: (adapter) => {
      const part = Part.start(adapter);
      part.document = gearBody(part.document, {
        name: 'Gear',
        gearType: 'external',
        sizing: 'module',
        pitch: 2,
        teeth: 18,
        faceWidth: 8,
        origin: { x: 0, y: 0, z: 0 },
        axis: { x: 0, y: 0, z: 1 }
      }).document;
      part.with('subtract', 'cylinder', { radius: 5, height: 20 }, [0, 0, -5]);
      return part.document;
    }
  },
  'sheet-bracket-inch': {
    purpose: 'Folded sheet metal, 1/16 inch thick',
    volume: known(
      (() => {
        const [t, bend] = [0.0625, 0.0625];
        const allowance = (PI / 2) * (bend + 0.44 * t);
        return 1.5 * t * (3 - allowance + (PI / 2) * (bend + t / 2));
      })(),
      1e-6
    ),
    build: (adapter) => {
      const part = Part.start(adapter, 'inch');
      const { sketchId, entityIds } = part.sketch('XY', 0, [
        rectangle(3, 1.5, 1.5, 0.75),
        {
          objectKind: 'line',
          x1: 1.5,
          y1: 0,
          x2: 1.5,
          y2: 1.5,
          construction: true
        }
      ]);
      return sheetMetalBody(part.document, {
        name: 'Sheet metal',
        sketchId,
        profiles: [{ all: true, sourceEntityIds: [entityIds[0]!] }],
        thickness: 0.0625,
        bendRadius: 0.0625,
        kFactor: 0.44,
        relief: { shape: 'none' },
        bends: [
          {
            id: 'bend',
            line: { sketchId, objectId: entityIds[1]! },
            angleDeg: 90,
            direction: 'up'
          }
        ]
      }).document;
    }
  }
};

export const MESHER_BODY_RECIPES: Readonly<Record<string, BodyRecipe>> = {
  ...FIRST_SET,
  ...FEATURE_SET
};
