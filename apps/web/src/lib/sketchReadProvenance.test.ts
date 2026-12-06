import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toSketchConstraintId,
  toUserId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  featureReadsStaleSketch,
  featureSketchReads,
  featureStaleSketchReads,
  staleSketchEntities
} from './sketchReadProvenance';

/**
 * A sketch with a construction line standing for a linked projection of a
 * Block edge (the build's projection state is what marks it broken), a
 * rectangle drawn on its own, and a free line, with no constraints yet.
 */
function sketched() {
  const block = addPrimitiveFeature(
    createProjectDocument('Provenance', toUserId('user_provenance')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    }
  );
  const added = addSketchFeature(block, {
    name: 'Outline',
    planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
    objects: [
      {
        objectKind: 'line',
        x1: -10,
        y1: 5,
        x2: 10,
        y2: 5,
        construction: true
      },
      {
        objectKind: 'rectangle',
        width: 4,
        height: 4,
        centerX: 40,
        centerY: 40
      },
      { objectKind: 'line', x1: 0, y1: 0, x2: 8, y2: 0 }
    ]
  });
  const document = structuredClone(added.document);
  const sketch = findSketch(document, added.sketchId)!;
  const [projection, rectangle, line] = sketch.objectIds as string[] as [
    string,
    string,
    string
  ];
  return { document, sketchId: added.sketchId, projection, rectangle, line };
}

/** The document as a build that could not re-find the projection left it. */
function broken(document: ProjectDocument, objectId: string): ProjectDocument {
  return {
    ...document,
    derived: {
      ...document.derived,
      sketchProjections: {
        [objectId]: { status: 'broken', reason: 'The edge is gone.' }
      }
    }
  };
}

const featureNamed = (document: ProjectDocument, name: string): FeatureNode =>
  listFeaturesInOrder(document).find((feature) => feature.name === name)!;

/** A region saved before entity provenance: it names no entity it reads. */
const UNNAMED_REGION = {
  regionFingerprint: 1,
  samplePoint: { x: 40, y: 40 },
  sourceArea: 16
};

describe('stale sketch entities (#2255)', () => {
  it('is empty while every projection resolves', () => {
    const { document, sketchId } = sketched();
    expect(
      staleSketchEntities(document, findSketch(document, sketchId)!).size
    ).toBe(0);
  });

  it('is the broken projection alone when nothing is tied to it', () => {
    const { document, sketchId, projection } = sketched();
    const stale = broken(document, projection);
    expect([
      ...staleSketchEntities(stale, findSketch(stale, sketchId)!)
    ]).toEqual([projection]);
  });

  it('reaches every entity a relation ties to the broken projection', () => {
    // The line is parallel to the projection, and the rectangle is held to
    // the line: both are placed against the retained edge.
    const { document, sketchId, projection, rectangle, line } = sketched();
    const sketch = findSketch(document, sketchId)!;
    sketch.constraints = [
      {
        constraintId: toSketchConstraintId('scon_parallel'),
        data: {
          constraintKind: 'parallel',
          a: projection as never,
          b: line as never
        }
      },
      {
        constraintId: toSketchConstraintId('scon_equal'),
        data: {
          constraintKind: 'equal',
          a: line as never,
          b: rectangle as never
        }
      },
      // A one-entity relation ties nothing to anything.
      {
        constraintId: toSketchConstraintId('scon_h'),
        data: { constraintKind: 'horizontal', objectId: rectangle as never }
      }
    ];
    const stale = broken(document, projection);
    expect(
      [...staleSketchEntities(stale, findSketch(stale, sketchId)!)].sort()
    ).toEqual([projection, rectangle, line].sort());
  });
});

describe('the sketch entities a feature reads (#2255)', () => {
  it('names a profile’s source entities, and nothing of another sketch', () => {
    const { document, sketchId, rectangle } = sketched();
    const pad = extrudeSketch(document, {
      name: 'Pad',
      sketchId,
      distance: 2,
      profiles: [{ all: true, sourceEntityIds: [rectangle] }]
    });
    const other = addSketchFeature(pad.document, {
      name: 'Other',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [{ objectKind: 'circle', radius: 2, centerX: 0, centerY: 0 }]
    });
    const feature = featureNamed(other.document, 'Pad');
    expect([
      ...(featureSketchReads(
        feature,
        findSketch(other.document, sketchId)!
      ) as Set<string>)
    ]).toEqual([rectangle]);
    expect(
      featureSketchReads(feature, findSketch(other.document, other.sketchId)!)
    ).toBeNull();
  });

  it('reads the whole sketch when a reference names no entity', () => {
    const { document, sketchId } = sketched();
    const whole = extrudeSketch(document, {
      name: 'Whole',
      sketchId,
      distance: 2,
      profiles: [UNNAMED_REGION]
    });
    expect(
      featureSketchReads(
        featureNamed(whole.document, 'Whole'),
        findSketch(whole.document, sketchId)!
      )
    ).toBe('all');
  });

  it('reads the whole sketch through one reference beside a named one', () => {
    // A blank that reads its whole sketch, with a bend line it names in the
    // same sketch: naming the line does not narrow what the blank reads.
    const { document, sketchId, line, rectangle } = sketched();
    const sketch = findSketch(document, sketchId)!;
    const feature = (data: object) =>
      ({ data: { featureKind: 'sheet-metal', ...data } }) as FeatureNode;
    expect(
      featureSketchReads(
        feature({ sketchId, bends: [{ line: { sketchId, entityId: line } }] }),
        sketch
      )
    ).toBe('all');
    // Every reference names what it reads: only those entities are read.
    expect([
      ...(featureSketchReads(
        feature({
          profile: {
            sketchId,
            profile: { all: true, sourceEntityIds: [rectangle] }
          },
          path: { sketchId, entityIds: [line] }
        }),
        sketch
      ) as Set<string>)
    ]).toEqual([rectangle, line]);
    // A reference into another sketch reads nothing of this one.
    expect(
      featureSketchReads(
        feature({ path: { sketchId: 'sketch_other', entityIds: [line] } }),
        sketch
      )
    ).toBeNull();
  });

  it('never reads a custom feature’s input as a sketch, whatever its key (#2541)', () => {
    // A scripted feature on the Block whose input is keyed `sketchId`, its
    // expression text the Outline's id: a value the script reads, not a
    // reference to the sketch.
    const { document, sketchId, projection, rectangle, line } = sketched();
    const sketch = findSketch(document, sketchId)!;
    const feature = {
      data: {
        featureKind: 'custom-feature',
        targetBodyId: document.bodyOrder[0]!,
        script: {
          id: 'openzcad.test/round',
          version: '1.0.0',
          api: 1,
          source: '',
          digest: ''
        },
        inputs: { sketchId }
      }
    } as unknown as FeatureNode;
    expect(featureSketchReads(feature, sketch)).toBeNull();
    expect(
      featureReadsStaleSketch(
        document,
        feature,
        sketch,
        new Set([projection, rectangle, line])
      )
    ).toBe(false);
  });

  it('is stale only for a feature that reads a stale entity', () => {
    const { document, sketchId, projection, rectangle, line } = sketched();
    const pad = extrudeSketch(document, {
      name: 'Pad',
      sketchId,
      distance: 2,
      profiles: [{ all: true, sourceEntityIds: [rectangle] }]
    });
    const whole = extrudeSketch(pad.document, {
      name: 'Whole',
      sketchId,
      distance: 2,
      profiles: [UNNAMED_REGION]
    });
    const stale = broken(whole.document, projection);
    const sketch = findSketch(stale, sketchId)!;
    const reads = (name: string, entities: Set<string>) =>
      featureReadsStaleSketch(
        stale,
        featureNamed(stale, name),
        sketch,
        entities
      );
    // The broken projection is construction geometry: it bounds no profile.
    const alone = staleSketchEntities(stale, sketch);
    expect(reads('Pad', alone)).toBe(false);
    expect(reads('Whole', alone)).toBe(false);
    // Tied to the projection, the rectangle and the line are stale too.
    expect(reads('Pad', new Set([projection, rectangle]))).toBe(true);
    expect(reads('Whole', new Set([projection, line]))).toBe(true);
    expect(reads('Block', new Set([projection, line]))).toBe(false);
  });
});

describe('a sweep saved without a stored profile (#2445)', () => {
  /**
   * A sketch of a rectangle and then a circle standing for a broken linked
   * projection (the circle alone when it is `first`), and an Extrude of it
   * saved with no `profile` or `profiles`: the kernel builds that from the
   * sketch's first object.
   */
  function legacy(first: 'rectangle' | 'projection') {
    const rectangle = {
      objectKind: 'rectangle' as const,
      width: 4,
      height: 4,
      centerX: 40,
      centerY: 40
    };
    const circle = {
      objectKind: 'circle' as const,
      radius: 3,
      centerX: 0,
      centerY: 0,
      // Construction only where it is the first object: the kernel extrudes
      // it all the same, and a whole-sketch read would leave it out.
      construction: first === 'projection'
    };
    const added = addSketchFeature(
      createProjectDocument('Default profile', toUserId('user_provenance')),
      {
        name: 'Outline',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: first === 'rectangle' ? [rectangle, circle] : [circle]
      }
    );
    const sketch = findSketch(added.document, added.sketchId)!;
    const projection = sketch.objectIds.at(-1)!;
    const pad = extrudeSketch(added.document, {
      name: 'Pad',
      sketchId: added.sketchId,
      distance: 2
    });
    const document = broken(pad.document, projection);
    return {
      document,
      sketch: findSketch(document, added.sketchId)!,
      pad: featureNamed(document, 'Pad'),
      first: sketch.objectIds[0]!,
      projection
    };
  }

  it('reads the first object alone, as the kernel builds it', () => {
    const { sketch, pad, first } = legacy('rectangle');
    expect([...(featureSketchReads(pad, sketch) as Set<string>)]).toEqual([
      first
    ]);
  });

  it('is sound beside a later broken projection it does not read (a)', () => {
    const { document, sketch, pad } = legacy('rectangle');
    expect(
      featureStaleSketchReads(
        document,
        pad,
        sketch,
        staleSketchEntities(document, sketch)
      )
    ).toEqual([]);
  });

  it('reads a broken projection that is its first object, construction or not (b)', () => {
    const { document, sketch, pad, projection } = legacy('projection');
    expect(
      featureStaleSketchReads(
        document,
        pad,
        sketch,
        staleSketchEntities(document, sketch)
      )
    ).toEqual([projection]);
  });
});
