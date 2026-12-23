/**
 * How the stored projects were made. A recipe runs ONCE, for a key that has
 * no file yet; the file it wrote is the fixture from then on, saved by the
 * kernel of its day. Never delete a file to make its recipe run again: that
 * replaces the references an older kernel saved with the current kernel's,
 * which is exactly the loss the suite exists to catch.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  addDatumPoint,
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  extrudeSketch,
  filletEdges,
  findSketch,
  holeBody,
  importStepBody,
  patternBody,
  resolveParamValue,
  revolveSketch,
  thickenFace,
  transformBody,
  wrapBody,
  type HoleInput
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type FaceTopology,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData,
  type SketchProfileReference
} from '@openzcad/shared';

import { faceSketchAttachment } from '../../../apps/web/src/lib/faceSketchAttachment';
import { REPO_ROOT } from '../corpus/manifest';

/** Rebuilds a document in progress, so a recipe can pick faces and edges. */
export type Sync = (document: ProjectDocument) => Promise<DerivedState>;
type Recipe = (sync: Sync) => Promise<ProjectDocument>;

const start = (name: string) =>
  createProjectDocument(name, toUserId('user_golden_references'));
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;

function only<T>(matches: T[], what: string): T {
  if (matches.length !== 1)
    throw new Error(`Expected one ${what}, found ${matches.length}.`);
  return matches[0]!;
}

async function topologyOf(sync: Sync, document: ProjectDocument) {
  const derived = await sync(document);
  if (derived.warnings.length > 0) throw new Error(derived.warnings.join('\n'));
  return derived.bodyRepresentations[last(document)]!.topology!;
}

async function pickFace(
  sync: Sync,
  document: ProjectDocument,
  what: string,
  matches: (face: FaceTopology) => boolean
): Promise<FaceTopology> {
  const { faces } = await topologyOf(sync, document);
  return only(faces.filter(matches), what);
}

const planeAt =
  (axis: 'x' | 'y' | 'z', direction: 1 | -1, at: number, area?: number) =>
  ({ geometry }: FaceTopology): boolean =>
    geometry?.surfaceType === 'plane' &&
    near(geometry.normal?.[axis] ?? 0, direction) &&
    near(geometry.center[axis], at) &&
    (area === undefined || near(geometry.area, area));

/** A face pick as the app stores it: its hash, and its name when it has one. */
const facePick = (face: FaceTopology) => ({
  faceHash: face.hash,
  ...(face.reference ? { faceReference: face.reference } : {})
});

/** An edge pick as the app stores it. */
function edgePick(edges: EdgeTopology[]) {
  const references = edges.flatMap((edge) => edge.reference ?? []);
  return {
    edgeHashes: edges.map((edge) => edge.hash),
    ...(references.length === edges.length
      ? { edgeReferences: references }
      : {})
  };
}

/** Both ends of an edge, from its display polyline. */
function endsOf(edge: EdgeTopology): [number[], number[]] {
  const points = Array.from(edge.points);
  return [points.slice(0, 3), points.slice(-3)];
}

const simpleHole = (
  name: string,
  targetBodyId: BodyId,
  face: FaceTopology,
  hole: Pick<HoleInput, 'diameter' | 'position'> & Partial<HoleInput>
): HoleInput => ({
  name,
  targetBodyId,
  ...facePick(face),
  style: 'simple',
  depthMode: hole.depth === undefined ? 'through' : 'blind',
  ...hole
});

// ---------------------------------------------------------------- revolves

type Profile = readonly (readonly [number, number])[];

const PROFILES = {
  /** A triangle that meets the axis at one corner. */
  corner: [
    [2, 0],
    [6, 0],
    [0, 8]
  ],
  /** A square with one side on the axis. */
  edge: [
    [0, 0],
    [5, 0],
    [5, 5],
    [0, 5]
  ],
  /** The same square, a rounding error away from the axis. */
  near: [
    [4e-8, 0],
    [5, 0],
    [5, 5],
    [4e-8, 5]
  ],
  /** A post with one shoulder. */
  stepped: [
    [0, 0],
    [6, 0],
    [6, 3],
    [3, 3],
    [3, 6],
    [0, 6]
  ]
} as const satisfies Record<string, Profile>;

function regionReferences(
  document: ProjectDocument,
  sketchId: SketchId
): SketchProfileReference[] {
  const objects = findSketch(document, sketchId)!.objectIds.map((id) => {
    const node = document.nodes[id];
    if (node?.kind !== 'sketch-object') throw new Error('Expected an object.');
    return { id, data: node.data };
  });
  return computeSketchProfileAnalysis(objects, (value) =>
    resolveParamValue(value, {}, 'dimension')
  ).profiles.map((profile) => ({
    profileId: profile.profileId,
    regionFingerprint: profile.regionFingerprint,
    samplePoint: profile.samplePoint,
    sourceArea: profile.area,
    sourceEntityIds: profile.sourceEntityIds,
    ...(profile.sourceBoundaryLoops
      ? { sourceBoundaryLoops: profile.sourceBoundaryLoops }
      : {})
  }));
}

type ProfileSource = 'entities' | 'region';

/**
 * A revolve of a line loop drawn on XZ, about the sketch's vertical axis. The
 * profile is stored as the sketch entities, or as the picked region. The
 * solid hangs below z = 0: this plane's vertical runs along -z.
 */
function revolve(
  name: string,
  profile: Profile,
  angleDeg: number,
  source: ProfileSource = 'entities'
): ProjectDocument {
  const { document, sketchId } = addSketchFeature(start(name), {
    name: 'Profile',
    plane: 'XZ',
    offset: 0,
    objects: profile.map(([x1, y1], index): SketchObjectData => {
      const [x2, y2] = profile[(index + 1) % profile.length]!;
      return { objectKind: 'line', x1, y1, x2, y2 };
    })
  });
  return revolveSketch(document, {
    name: 'Revolve',
    sketchId,
    axis: 'vertical',
    angleDeg,
    profile:
      source === 'region'
        ? only(regionReferences(document, sketchId), 'region')
        : {
            all: true,
            sourceEntityIds: [...findSketch(document, sketchId)!.objectIds]
          }
  }).document;
}

/**
 * A revolve that stores no profile, as projects did before regions could be
 * picked: it turns the sketch's one rectangle, on its own code path.
 */
function revolveRectangle(
  name: string,
  [inner, outer]: readonly [number, number],
  height: number,
  angleDeg?: number
): ProjectDocument {
  const { document, sketchId } = addSketchFeature(start(name), {
    name: 'Profile',
    plane: 'XZ',
    offset: 0,
    objects: [
      {
        objectKind: 'rectangle',
        width: outer - inner,
        height,
        centerX: (inner + outer) / 2,
        centerY: height / 2
      }
    ]
  });
  return revolveSketch(document, {
    name: 'Revolve',
    sketchId,
    axis: 'vertical',
    ...(angleDeg === undefined ? {} : { angleDeg })
  }).document;
}

/** One of a wedge's two flat sides: the start of the turn, or its end. */
const side =
  (which: 'start' | 'end') =>
  ({ geometry }: FaceTopology): boolean =>
    geometry?.surfaceType === 'plane' &&
    near(geometry.normal?.z ?? 0, 0) &&
    near(geometry.normal?.y ?? 0, 1) === (which === 'start');

/** Thickens one face of `document`'s last body into a second body. */
async function thickened(
  sync: Sync,
  document: ProjectDocument,
  what: string,
  matches: (face: FaceTopology) => boolean
): Promise<ProjectDocument> {
  return thickenFace(document, {
    name: 'Thicken',
    targetBodyId: last(document),
    ...facePick(await pickFace(sync, document, what, matches)),
    thickness: 0.3
  }).document;
}

/** A blind hole in the lower cap of a wedge, placed from its vertex mean. */
async function capHole(
  sync: Sync,
  document: ProjectDocument,
  at: number,
  position: { u: number; v: number }
): Promise<ProjectDocument> {
  const cap = await pickFace(sync, document, 'cap', planeAt('z', -1, at));
  return holeBody(
    document,
    simpleHole('Hole', last(document), cap, {
      diameter: 0.4,
      depth: 0.7,
      position
    })
  ).document;
}

// ---------------------------------------------------------------- recipes

export const RECIPES: Record<string, Recipe> = {
  'revolve-corner-60-thicken': (sync) =>
    thickened(
      sync,
      revolve('Corner revolve 60', PROFILES.corner, 60),
      'start side',
      side('start')
    ),
  'revolve-corner-350-thicken': (sync) =>
    thickened(
      sync,
      revolve('Corner revolve 350', PROFILES.corner, 350),
      'end side',
      side('end')
    ),
  'revolve-edge-60-thicken': (sync) =>
    thickened(
      sync,
      revolve('Edge revolve 60', PROFILES.edge, 60),
      'cap',
      planeAt('z', -1, -5)
    ),
  'revolve-near-axis-60-thicken': (sync) =>
    thickened(
      sync,
      revolve('Near-axis revolve 60', PROFILES.near, 60),
      'cap',
      planeAt('z', -1, -5)
    ),
  'revolve-rectangle-60-thicken': (sync) =>
    thickened(
      sync,
      revolveRectangle('Rectangle revolve 60', [0, 5], 5, 60),
      'cap',
      planeAt('z', -1, -5)
    ),
  'revolve-stepped-60-hole': (sync) =>
    capHole(sync, revolve('Stepped revolve 60', PROFILES.stepped, 60), -6, {
      u: 0.7,
      v: 0.4
    }),
  'revolve-region-60-hole': (sync) =>
    capHole(
      sync,
      revolve('Region revolve 60', PROFILES.edge, 60, 'region'),
      -5,
      { u: 1, v: 0 }
    ),

  'revolve-stepped-180-pattern-hole': async (sync) => {
    let document = revolve('Patterned revolve 180', PROFILES.stepped, 180);
    document = patternBody(document, {
      name: 'Pattern',
      targetBodyId: last(document),
      patternKind: 'linear',
      count: 2,
      axis: 'z',
      spacing: 10
    }).document;
    // A quarter of the first instance's shoulder: the kernel splits the half
    // turn at 90 degrees. The annulus runs from radius 3 to 6.
    const shoulder = planeAt('z', -1, -3, (Math.PI * (36 - 9)) / 4);
    const face = await pickFace(
      sync,
      document,
      'shoulder',
      (candidate) => shoulder(candidate) && candidate.geometry!.center.x > 0
    );
    return holeBody(
      document,
      simpleHole('Hole', last(document), face, {
        diameter: 0.3,
        depth: 0.7,
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid'
      })
    ).document;
  },

  'revolve-edge-60-missed-cut-fillet': async (sync) => {
    let document = revolve('Missed cut 60', PROFILES.edge, 60);
    const wedge = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Tool',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
    const tool = last(document);
    document = transformBody(document, {
      name: 'Move tool',
      targetBodyId: tool,
      // Off every plane of the wedge, so the cut can lend it no name.
      translation: { x: 50, y: 3, z: 3 }
    }).document;
    document = booleanBodies(document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [wedge, tool]
    }).document;
    const { edges } = await topologyOf(sync, document);
    const rim = edges.filter((edge) => {
      const [from, to] = endsOf(edge);
      return (
        near(edge.length ?? 0, (5 * Math.PI) / 3) &&
        near(from[2]!, 0) &&
        near(to[2]!, 0)
      );
    });
    return filletEdges(document, {
      name: 'Fillet',
      targetBodyId: last(document),
      ...edgePick([only(rim, 'upper rim')]),
      size: 0.3
    }).document;
  },

  'revolve-full-hole-fillet': async (sync) => {
    let document = revolveRectangle('Bushing', [4, 9], 7);
    const top = await pickFace(sync, document, 'top', planeAt('z', 1, 0));
    document = holeBody(
      document,
      simpleHole('Hole', last(document), top, {
        diameter: 1,
        depth: 2,
        position: { u: 6.5, v: 0 },
        positionAnchor: 'centroid'
      })
    ).document;
    const { edges } = await topologyOf(sync, document);
    const rim = edges.filter(
      (edge) =>
        near(edge.length ?? 0, 18 * Math.PI) && near(endsOf(edge)[0][2]!, -7)
    );
    return filletEdges(document, {
      name: 'Fillet',
      targetBodyId: last(document),
      ...edgePick([only(rim, 'lower outer rim')]),
      size: 0.5
    }).document;
  },

  'bracket-union-fillet-holes': async (sync) => {
    let document = addPrimitiveFeature(start('Bracket'), {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 80, height: 40, depth: 8 }
    });
    const base = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Wall',
      primitiveKind: 'box',
      dimensions: { width: 8, height: 40, depth: 50 }
    });
    document = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [base, last(document)]
    }).document;
    const { edges } = await topologyOf(sync, document);
    const inside = edges.filter((edge) =>
      endsOf(edge).every((end) => near(end[0]!, 8) && near(end[2]!, 8))
    );
    document = filletEdges(document, {
      name: 'Inside corner',
      targetBodyId: last(document),
      ...edgePick([only(inside, 'inside corner')]),
      size: 5
    }).document;
    const floor = await pickFace(sync, document, 'floor', planeAt('z', 1, 8));
    document = holeBody(
      document,
      simpleHole('Floor hole', last(document), floor, {
        diameter: 6,
        position: { u: 10, v: 0 },
        positionAnchor: 'centroid'
      })
    ).document;
    const wall = await pickFace(sync, document, 'wall', planeAt('x', 1, 8));
    return holeBody(
      document,
      simpleHole('Wall hole', last(document), wall, {
        diameter: 5,
        position: { u: 0, v: 8 },
        positionAnchor: 'centroid'
      })
    ).document;
  },

  'plate-bosses-sketch-on-cap': async (sync) => {
    let document = addPrimitiveFeature(start('Two bosses'), {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 30, depth: 5 }
    });
    let union = last(document);
    for (const [name, x] of [
      ['Left boss', 15],
      ['Right boss', 45]
    ] as const) {
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'cylinder',
        dimensions: { radius: 6, height: 12 }
      });
      const boss = last(document);
      document = transformBody(document, {
        name: `Place ${name.toLowerCase()}`,
        targetBodyId: boss,
        translation: { x, y: 15, z: 0 }
      }).document;
      document = booleanBodies(document, {
        name: `Join ${name.toLowerCase()}`,
        operation: 'union',
        targetBodyIds: [union, boss]
      }).document;
      union = last(document);
    }
    const cap = await pickFace(
      sync,
      document,
      'left cap',
      (face) => planeAt('z', 1, 12)(face) && face.geometry!.centroid!.x < 30
    );
    const attachment = faceSketchAttachment({
      bodyId: union,
      pickedHash: cap.hash,
      face: cap
    });
    if (!attachment.ok || attachment.attachment !== 'associative')
      throw new Error('The cap sketch did not attach to its face.');
    const sketch = addSketchFeature(document, {
      name: 'Cap sketch',
      planeRef: attachment.planeRef,
      objects: [
        {
          objectKind: 'rectangle',
          width: 4,
          height: 3,
          centerX: 0,
          centerY: 0
        }
      ]
    });
    return extrudeSketch(sketch.document, {
      name: 'Key',
      sketchId: sketch.sketchId,
      distance: 6,
      operation: 'add',
      targetBodyId: union
    }).document;
  },

  'grid-pattern-instance-fillet': async (sync) => {
    let document = addPrimitiveFeature(start('Grid'), {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 8, depth: 4 }
    });
    document = patternBody(document, {
      name: 'Grid pattern',
      targetBodyId: last(document),
      patternKind: 'grid',
      count: 3,
      axis: 'x',
      spacing: 15,
      axis2: 'y',
      count2: 2,
      spacing2: 12
    }).document;
    // Not a hole: a hole fuses the instances first and drops their names, so
    // it cannot resolve the reference this pattern publishes (found here).
    const { edges } = await topologyOf(sync, document);
    const corner = edges.filter((edge) =>
      endsOf(edge).every((end) => near(end[0]!, 25) && near(end[1]!, 20))
    );
    return filletEdges(document, {
      name: 'Fillet',
      targetBodyId: last(document),
      ...edgePick([only(corner, 'corner of the second column, second row')]),
      size: 2
    }).document;
  },

  /** Design family F5: a datum on a corner that only the pattern made. */
  'grid-pattern-vertex-datum': async (sync) => {
    let document = addPrimitiveFeature(start('Grid datum'), {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 8, depth: 4 }
    });
    document = patternBody(document, {
      name: 'Grid pattern',
      targetBodyId: last(document),
      patternKind: 'grid',
      count: 3,
      axis: 'x',
      spacing: 15,
      axis2: 'y',
      count2: 3,
      spacing2: 12
    }).document;
    const { edges } = await topologyOf(sync, document);
    // The third column, second row starts at (30, 12).
    const edge = only(
      edges.filter((candidate) =>
        endsOf(candidate).every((end) => near(end[0]!, 30) && near(end[1]!, 12))
      ),
      'corner of the third column, second row'
    );
    if (!edge.reference) throw new Error('The corner has no lineage name.');
    return addDatumPoint(document, {
      name: 'Cell corner',
      definition: {
        kind: 'offset',
        from: {
          type: 'edge-vertex',
          bodyId: last(document),
          edgeReference: edge.reference,
          end: 1
        },
        offset: { x: 0, y: 0, z: 0 }
      }
    }).document;
  },

  'sphere-boss-seam-fillet': async (sync) => {
    let document = addPrimitiveFeature(start('Ball and boss'), {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 10 }
    });
    const ball = last(document);
    document = addPrimitiveFeature(document, {
      name: 'Boss',
      primitiveKind: 'cylinder',
      dimensions: { radius: 4, height: 18 }
    });
    document = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [ball, last(document)]
    }).document;
    const { edges } = await topologyOf(sync, document);
    const seam = edges.filter(
      (edge) =>
        edge.displayRole !== 'seam' &&
        endsOf(edge).every(
          (end) =>
            near(Math.hypot(end[0]!, end[1]!), 4) &&
            near(end[2]!, Math.sqrt(100 - 16))
        )
    );
    return filletEdges(document, {
      name: 'Seam fillet',
      targetBodyId: last(document),
      ...edgePick(seam),
      size: 1
    }).document;
  },

  'cylinder-wrap-hole': async (sync) => {
    const post = addPrimitiveFeature(start('Labelled post'), {
      name: 'Post',
      primitiveKind: 'cylinder',
      dimensions: { radius: 10, height: 20 }
    });
    const side = await pickFace(
      sync,
      post,
      'side',
      (face) => face.geometry?.surfaceType === 'cylinder'
    );
    const { document: sketched, sketchId } = addSketchFeature(post, {
      name: 'Label',
      plane: 'YZ',
      offset: 10,
      objects: [
        {
          objectKind: 'rectangle',
          width: 6,
          height: 4,
          centerX: 0,
          centerY: 10
        }
      ]
    });
    const document = wrapBody(sketched, {
      name: 'Wrap',
      targetBodyId: last(post),
      faceReference: side.reference!,
      sketchId,
      profiles: regionReferences(sketched, sketchId),
      depth: 1,
      mode: 'emboss'
    }).document;
    const top = await pickFace(sync, document, 'top', planeAt('z', 1, 20));
    return holeBody(
      document,
      simpleHole('Hole', last(document), top, {
        diameter: 4,
        depth: 5,
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid'
      })
    ).document;
  },

  'imported-plate-hole': async (sync) => {
    const stepText = readFileSync(
      join(REPO_ROOT, 'test/parity/corpus/modeling-base-plate.step'),
      'utf8'
    );
    const { document } = importStepBody(start('Imported plate'), {
      name: 'Imported plate',
      artifactId: 'artifact_golden_plate',
      sourceName: 'modeling-base-plate.step',
      stepText
    });
    const { faces } = await topologyOf(sync, document);
    const top = only(faces.filter(planeAt('z', 1, 10)), 'top');
    return holeBody(
      document,
      simpleHole('Hole', last(document), top, {
        diameter: 5,
        position: { u: 3, v: 2 },
        positionAnchor: 'centroid'
      })
    ).document;
  }
};
