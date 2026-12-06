import { beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  assertDocumentContentSchema,
  createProjectDocument,
  extrudeSketch,
  listFeaturesInOrder,
  patternBody,
  updateFeature,
  type PatternInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { assertPatternContentSchema } from '../packages/document-core/src/document-content-schema';
import {
  layeredPatternArm,
  uniformPatternArm
} from '../packages/kernel-adapter/src/exact-feature-builders';
import {
  requireExactBody, PROJECT_DOCUMENT_SCHEMA_VERSION,
  isPatternCopyLabel,
  patternInstanceLabel,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * M02 (schema v163): a circular pattern's copies turned with the ring
 * (`orientation` absent or `'rotated'`) or moved round it keeping the
 * original's orientation (`'uniform'`), and a grid pattern's third
 * direction (`axis3`, `count3`, `spacing3`, `spacingMode3`), whose layers
 * past the first are labelled `c-r-k` so no `c-r` label changes.
 */

const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;
const lastFeature = (document: ProjectDocument): FeatureId =>
  listFeaturesInOrder(document).at(-1)!.featureId;

/**
 * A `width` × `height` × `depth` block standing on z = 0, its footprint
 * centred at (`x`, `y`): a sketch extruded into a body of its own, so its
 * place is known in world coordinates.
 */
function block(
  size: { width: number; height: number; depth: number },
  at: { x: number; y: number } = { x: 0, y: 0 },
  document = createProjectDocument('M02', toUserId('user_m02'))
): ProjectDocument {
  const sketched = addSketchFeature(document, {
    name: 'Block sketch',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects: [
      {
        objectKind: 'rectangle',
        width: size.width,
        height: size.height,
        centerX: at.x,
        centerY: at.y
      }
    ]
  });
  return extrudeSketch(sketched.document, {
    name: 'Block',
    sketchId: sketched.sketchId,
    distance: size.depth,
    operation: 'new-body'
  }).document;
}

function ring(
  document: ProjectDocument,
  extra: Partial<PatternInput> = {}
): ProjectDocument {
  return patternBody(document, {
    name: 'Ring',
    targetBodyId: last(document),
    patternKind: 'circular',
    count: 4,
    axis: 'z',
    angleDeg: 360,
    ...extra
  }).document;
}

function stack(
  document: ProjectDocument,
  extra: Partial<PatternInput> = {}
): ProjectDocument {
  return patternBody(document, {
    name: 'Stack',
    targetBodyId: last(document),
    patternKind: 'grid',
    count: 2,
    axis: 'x',
    spacing: 20,
    axis2: 'y',
    count2: 2,
    spacing2: 20,
    axis3: 'z',
    count3: 2,
    spacing3: 20,
    ...extra
  }).document;
}

const cube = { width: 10, height: 10, depth: 10 };

describe('M02 orientation and third direction: labels', () => {
  it('keeps every two-direction label and adds -k past the first layer', () => {
    // A 3 × 2 grid: the same labels with or without a third direction.
    const flat = Array.from({ length: 6 }, (_unused, index) =>
      patternInstanceLabel('grid', index, 2)
    );
    expect(flat).toEqual(['0-0', '0-1', '1-0', '1-1', '2-0', '2-1']);
    const layered = Array.from({ length: 12 }, (_unused, index) =>
      patternInstanceLabel('grid', index, 2, 3)
    );
    expect(layered.slice(0, 6)).toEqual(flat);
    expect(layered.slice(6)).toEqual(flat.map((label) => `${label}-1`));
    expect(isPatternCopyLabel('grid', '1-1-1')).toBe(true);
    expect(isPatternCopyLabel('grid', '0-0-1')).toBe(true);
    // Layer 0 has no suffix, so `-0` names nothing.
    expect(isPatternCopyLabel('grid', '1-1-0')).toBe(false);
    expect(isPatternCopyLabel('linear', '1-1-1')).toBe(false);
  });

  it('places layers along the third direction and uniform copies by translation', () => {
    const base = {
      total: 2,
      label: (index: number) => `0-${index}`,
      matrix: (index: number) =>
        Float64Array.from([
          1,
          0,
          0,
          0,
          0,
          1,
          0,
          5 * index,
          0,
          0,
          1,
          0,
          0,
          0,
          0,
          1
        ])
    };
    const arm = layeredPatternArm(base, {
      direction: { x: 0, y: 0, z: 1 },
      spacing: 7,
      count: 3
    });
    expect(arm.total).toBe(6);
    expect(Array.from({ length: 6 }, (_u, i) => arm.label(i))).toEqual([
      '0-0',
      '0-1',
      '0-0-1',
      '0-1-1',
      '0-0-2',
      '0-1-2'
    ]);
    const fifth = arm.matrix(5);
    expect([fifth[3], fifth[7], fifth[11]]).toEqual([0, 5, 14]);
    // A quarter turn about Z carries (20, 0, 0) to (0, 20, 0): the uniform
    // copy is that move and no turn.
    const turn = Float64Array.from([
      0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
    ]);
    const uniform = uniformPatternArm(
      {
        total: 2,
        label: String,
        matrix: (i) =>
          i === 0
            ? Float64Array.from([
                1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
              ])
            : turn
      },
      { x: 20, y: 0, z: 3 }
    );
    const moved = Array.from(uniform.matrix(1));
    expect(moved[0]).toBeCloseTo(1, 12);
    expect(moved[5]).toBeCloseTo(1, 12);
    expect(moved[10]).toBeCloseTo(1, 12);
    expect(moved[1]).toBeCloseTo(0, 12);
    expect(moved[3]).toBeCloseTo(-20, 12);
    expect(moved[7]).toBeCloseTo(20, 12);
    expect(moved[11]).toBeCloseTo(0, 12);
  });
});

describe('M02 orientation and third direction: document contract', () => {
  const cubeDocument = block(cube);
  it(`stores both at schema v163 (now v${PROJECT_DOCUMENT_SCHEMA_VERSION})`, () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(163);
    const uniform = ring(block(cube, { x: 20, y: 0 }), {
      orientation: 'uniform'
    });
    expect(listFeaturesInOrder(uniform).at(-1)!.data).toMatchObject({
      patternKind: 'circular',
      orientation: 'uniform'
    });
    const layered = stack(block(cube), { spacingMode3: 'total' });
    expect(listFeaturesInOrder(layered).at(-1)!.data).toMatchObject({
      patternKind: 'grid',
      axis3: 'z',
      count3: 2,
      spacing3: 20,
      spacingMode3: 'total'
    });
  });

  it.each([
    [
      'an orientation on a linear pattern',
      () =>
        patternBody(cubeDocument, {
          name: 'Row',
          targetBodyId: last(cubeDocument),
          patternKind: 'linear',
          count: 3,
          axis: 'x',
          spacing: 20,
          orientation: 'uniform'
        }),
      /Only a circular pattern turns or keeps the orientation of its copies/
    ],
    [
      'an unknown orientation',
      () => ring(block(cube), { orientation: 'sideways' as never }),
      /"sideways" is not a circular pattern orientation/
    ],
    [
      'a third direction on a linear pattern',
      () =>
        patternBody(cubeDocument, {
          name: 'Row',
          targetBodyId: last(cubeDocument),
          patternKind: 'linear',
          count: 3,
          axis: 'x',
          spacing: 20,
          axis3: 'z',
          count3: 2,
          spacing3: 20
        }),
      /Only a grid pattern repeats along a third direction/
    ],
    [
      'a third count without its axis',
      () => stack(block(cube), { axis3: undefined }),
      /third count and spacing go with its third axis/
    ],
    [
      'a third axis without its spacing',
      () => stack(block(cube), { spacing3: undefined }),
      /third direction needs its count and spacing/
    ],
    [
      'a third count of one',
      () => stack(block(cube), { count3: 1 }),
      /third count is a whole number of at least 2/
    ],
    [
      'a third axis in the plane of the other two',
      () => stack(block(cube), { axis3: 'y' }),
      /third direction must leave the plane of the other two/
    ],
    [
      'an unknown third spacing mode',
      () => stack(block(cube), { spacingMode3: 'even' as never }),
      /"even" is not a pattern spacing mode/
    ]
  ])('refuses %s', (_label, make, message) => {
    expect(make).toThrow(message);
  });

  it('refuses either field, and a third-layer skip, on a v162 document', () => {
    const older = (document: ProjectDocument) =>
      ({ ...document, schemaVersion: 162 }) as unknown as ProjectDocument;
    expect(() =>
      ring(older(block(cube, { x: 20, y: 0 })), { orientation: 'uniform' })
    ).toThrow(/require project schema v163/);
    expect(() => stack(older(block(cube)))).toThrow(
      /require project schema v163/
    );
    expect(() =>
      patternBody(older(cubeDocument), {
        name: 'Grid',
        targetBodyId: last(cubeDocument),
        patternKind: 'grid',
        count: 2,
        axis: 'x',
        spacing: 20,
        skippedInstances: ['1-1-1']
      })
    ).toThrow(/require project schema v163/);
  });

  it('refuses an orientation on another kind when a document loads', () => {
    const patterned = ring(block(cube, { x: 20, y: 0 }), {
      orientation: 'uniform'
    });
    expect(() => assertDocumentContentSchema(patterned)).not.toThrow();
    const loaded = structuredClone(patterned);
    const node = listFeaturesInOrder(loaded).at(-1) as unknown as {
      data: { patternKind: string };
    };
    node.data.patternKind = 'linear';
    expect(() => assertDocumentContentSchema(loaded)).toThrow(
      /Only a circular pattern turns or keeps the orientation/
    );
  });

  it('gates only what is a pattern’s (review)', () => {
    // A points pattern's sketch point id may read like a layer label.
    expect(() =>
      assertPatternContentSchema(
        {
          featureKind: 'pattern',
          patternKind: 'points',
          skippedInstances: ['1-2-3']
        },
        162
      )
    ).not.toThrow();
    // A sweep's own orientation, in a patch that does not name its kind.
    expect(() =>
      assertPatternContentSchema({ orientation: 'parallel' }, 162, true)
    ).not.toThrow();
    expect(() =>
      assertPatternContentSchema({ orientation: 'uniform' }, 162, true)
    ).toThrow(/require project schema v163/);
  });

  it('takes a patch that changes one third-direction field (review)', () => {
    const layered = stack(cubeDocument);
    const deeper = updateFeature(layered, {
      featureId: lastFeature(layered),
      data: { featureKind: 'pattern', patternKind: 'grid', count3: 3 }
    });
    expect(listFeaturesInOrder(deeper).at(-1)!.data).toMatchObject({
      axis3: 'z',
      count3: 3,
      spacing3: 20
    });
  });

  it('refuses a layer skip added by a kind-less patch on a v162 document', () => {
    const flat = patternBody(cubeDocument, {
      name: 'Grid',
      targetBodyId: last(cubeDocument),
      patternKind: 'grid',
      count: 2,
      axis: 'x',
      spacing: 20
    }).document;
    const older = { ...flat, schemaVersion: 162 } as unknown as ProjectDocument;
    expect(() =>
      updateFeature(older, {
        featureId: lastFeature(older),
        data: { skippedInstances: ['1-1-1'] }
      })
    ).toThrow(/require project schema v163/);
  });

  it('clears the orientation and the third direction', () => {
    const uniform = ring(block(cube, { x: 20, y: 0 }), {
      orientation: 'uniform'
    });
    const turned = updateFeature(uniform, {
      featureId: lastFeature(uniform),
      data: { featureKind: 'pattern' },
      clearData: ['orientation']
    });
    expect(listFeaturesInOrder(turned).at(-1)!.data).not.toHaveProperty(
      'orientation'
    );
    const layered = stack(block(cube), { spacingMode3: 'total' });
    const flat = updateFeature(layered, {
      featureId: lastFeature(layered),
      data: { featureKind: 'pattern' },
      clearData: ['axis3', 'count3', 'spacing3', 'spacingMode3']
    });
    const data = listFeaturesInOrder(flat).at(-1)!.data;
    for (const key of ['axis3', 'count3', 'spacing3', 'spacingMode3']) {
      expect(data).not.toHaveProperty(key);
    }
  });
});

describe('M02 orientation and third direction: exact build', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  const bodyOf = (derived: DerivedState, document: ProjectDocument) =>
    derived.bodyRepresentations[last(document)]!;

  /** Instance labels named on the body's faces by the pattern. */
  function instanceLabels(derived: DerivedState, bodyId: BodyId): Set<string> {
    const labels = new Set<string>();
    for (const face of derived.bodyRepresentations[bodyId]!.topology!.faces) {
      const match = /instance\.([0-9-]+)/.exec(
        face.reference?.lineageName ?? ''
      );
      if (match) labels.add(match[1]!);
    }
    return labels;
  }

  it('turns a 10 × 2 bar with the ring, or moves it round square', async () => {
    // A 10 × 2 × 3 bar centred 20 along X, four copies round Z: turned, the
    // copies at ±Y lie along Y; uniform, every copy lies along X.
    const bar = block({ width: 10, height: 2, depth: 3 }, { x: 20, y: 0 });
    const turned = ring(bar);
    const uniform = ring(bar, { orientation: 'uniform' });
    const rotated = ring(bar, { orientation: 'rotated' });
    const a = bodyOf(await adapter.syncDocument(turned), turned);
    const b = bodyOf(await adapter.syncDocument(uniform), uniform);
    const c = bodyOf(await adapter.syncDocument(rotated), rotated);
    for (const body of [a, b, c]) expect(requireExactBody(body).volume).toBeCloseTo(4 * 60, 6);
    expect(a.bbox.min.x).toBeCloseTo(-25, 6);
    expect(a.bbox.max.y).toBeCloseTo(25, 6);
    expect(a.bbox.min.y).toBeCloseTo(-25, 6);
    // 'rotated' is the default, stored or absent.
    expect(c.bbox).toEqual(a.bbox);
    expect(b.bbox.min.x).toBeCloseTo(-25, 6);
    expect(b.bbox.max.x).toBeCloseTo(25, 6);
    expect(b.bbox.min.y).toBeCloseTo(-21, 6);
    expect(b.bbox.max.y).toBeCloseTo(21, 6);
    expect(b.bbox.max.z - b.bbox.min.z).toBeCloseTo(3, 6);
  }, 120_000);

  it('names each uniform copy and keeps names across a skip', async () => {
    const bar = block({ width: 10, height: 2, depth: 3 }, { x: 20, y: 0 });
    const uniform = ring(bar, { orientation: 'uniform' });
    const derived = await adapter.syncDocument(uniform);
    expect(derived.warnings).toEqual([]);
    const names = instanceLabels(derived, last(uniform));
    for (const label of ['1', '2', '3']) expect(names).toContain(label);
    const skipped = updateFeature(uniform, {
      featureId: lastFeature(uniform),
      data: { featureKind: 'pattern', skippedInstances: ['2'] }
    });
    const after = await adapter.syncDocument(skipped);
    const body = bodyOf(after, skipped);
    expect(requireExactBody(body).volume).toBeCloseTo(3 * 60, 6);
    // Copy 2 stood at −X, so the body now reaches only copy 1's and 3's
    // −5; copies 1 and 3 keep their names.
    expect(body.bbox.min.x).toBeCloseTo(-5, 6);
    const kept = instanceLabels(after, last(skipped));
    expect(kept).toContain('1');
    expect(kept).toContain('3');
    expect(kept).not.toContain('2');
  }, 120_000);

  it('keeps a pocket square round a plate when uniform', async () => {
    // A 20 × 4 pocket 4 deep at (30, 0) on a 100 × 100 × 10 plate centred on
    // the Z axis, repeated four times round it. Turned, two pockets lie
    // along Y; uniform, all four lie along X, so eight long walls face ±Y.
    const plate = block({ width: 100, height: 100, depth: 10 });
    const sketched = addSketchFeature(plate, {
      name: 'Pocket sketch',
      planeRef: { type: 'canonical', plane: 'XY', offset: 10 },
      objects: [
        {
          objectKind: 'rectangle',
          width: 20,
          height: 4,
          centerX: 30,
          centerY: 0
        }
      ]
    });
    const pocketed = extrudeSketch(sketched.document, {
      name: 'Pocket',
      sketchId: sketched.sketchId,
      distance: -4,
      operation: 'cut',
      targetBodyId: last(plate)
    }).document;
    const pocket = lastFeature(pocketed);
    const longWalls = (derived: DerivedState, document: ProjectDocument) => {
      const faces = bodyOf(derived, document).topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          Math.abs(face.geometry.area - 20 * 4) < 1e-6
      );
      return {
        facingY: faces.filter(
          (face) => Math.abs(Math.abs(face.geometry!.normal!.y) - 1) < 1e-9
        ).length,
        facingX: faces.filter(
          (face) => Math.abs(Math.abs(face.geometry!.normal!.x) - 1) < 1e-9
        ).length
      };
    };
    const expected = 100 * 100 * 10 - 4 * 20 * 4 * 4;
    const turned = ring(pocketed, { sourceFeatureIds: [pocket] });
    const t = await adapter.syncDocument(turned);
    expect(t.warnings).toEqual([]);
    expect(requireExactBody(bodyOf(t, turned)).volume).toBeCloseTo(expected, 6);
    expect(longWalls(t, turned)).toEqual({ facingY: 4, facingX: 4 });
    const uniform = ring(pocketed, {
      sourceFeatureIds: [pocket],
      orientation: 'uniform'
    });
    const u = await adapter.syncDocument(uniform);
    expect(u.warnings).toEqual([]);
    expect(requireExactBody(bodyOf(u, uniform)).volume).toBeCloseTo(expected, 6);
    expect(longWalls(u, uniform)).toEqual({ facingY: 8, facingX: 0 });
    // Each uniform pocket's floor stands where the ring carries the
    // original's centre: (30, 0), (0, 30), (−30, 0), (0, −30), 6 up.
    const floors = bodyOf(u, uniform)
      .topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          Math.abs(face.geometry.area - 20 * 4) < 1e-6 &&
          Math.abs((face.geometry.normal?.z ?? 0) - 1) < 1e-9
      )
      .map((face) => {
        const at = face.geometry!.centroid ?? face.geometry!.center;
        return [
          Math.round(at.x * 1e6) / 1e6 + 0,
          Math.round(at.y * 1e6) / 1e6 + 0,
          at.z
        ];
      })
      .sort((p, q) => p[0]! - q[0]! || p[1]! - q[1]!);
    expect(floors.map(([x, y]) => [x, y])).toEqual([
      [-30, 0],
      [0, -30],
      [0, 30],
      [30, 0]
    ]);
    for (const floor of floors) expect(floor[2]).toBeCloseTo(6, 6);
    // Each copy's faces are named after the pocket's, by copy.
    const names = instanceLabels(u, last(uniform));
    for (const label of ['1', '2', '3']) expect(names).toContain(label);
  }, 180_000);

  it('stacks a grid in layers along a third direction', async () => {
    const original = block(cube);
    const layered = stack(original);
    const derived = await adapter.syncDocument(layered);
    expect(derived.warnings).toEqual([]);
    const body = bodyOf(derived, layered);
    // 2 × 2 × 2 cubes of 10, 20 apart.
    expect(requireExactBody(body).volume).toBeCloseTo(8 * 1000, 6);
    expect(body.bbox.max.x - body.bbox.min.x).toBeCloseTo(30, 6);
    expect(body.bbox.max.y - body.bbox.min.y).toBeCloseTo(30, 6);
    expect(body.bbox.min.z).toBeCloseTo(0, 6);
    expect(body.bbox.max.z).toBeCloseTo(30, 6);
    const names = instanceLabels(derived, last(layered));
    for (const label of ['0-1', '1-0', '1-1', '0-0-1', '1-1-1']) {
      expect(names).toContain(label);
    }
  }, 120_000);

  it('shares a total depth out between layers', async () => {
    const layered = stack(block(cube), {
      count3: 3,
      spacing3: 40,
      spacingMode3: 'total'
    });
    const derived = await adapter.syncDocument(layered);
    expect(derived.warnings).toEqual([]);
    const body = bodyOf(derived, layered);
    // Three layers 20 apart: the last starts 40 up.
    expect(requireExactBody(body).volume).toBeCloseTo(12 * 1000, 6);
    expect(body.bbox.max.z).toBeCloseTo(50, 6);
  }, 120_000);

  it('keeps a first-layer skip when the third direction comes and goes', async () => {
    const cubeDocument = block(cube);
    const flat = patternBody(cubeDocument, {
      name: 'Grid',
      targetBodyId: last(cubeDocument),
      patternKind: 'grid',
      count: 2,
      axis: 'x',
      spacing: 20,
      axis2: 'y',
      count2: 2,
      spacing2: 20,
      skippedInstances: ['1-1']
    }).document;
    const flatBody = bodyOf(await adapter.syncDocument(flat), flat);
    expect(requireExactBody(flatBody).volume).toBeCloseTo(3000, 6);
    // Adding the layers: "1-1" still names the copy at (20, 20, 0), and
    // "1-1-1" its twin a layer up.
    const layered = updateFeature(flat, {
      featureId: lastFeature(flat),
      data: {
        featureKind: 'pattern',
        axis3: 'z',
        count3: 2,
        spacing3: 20,
        skippedInstances: ['1-1', '1-1-1']
      }
    });
    const derived = await adapter.syncDocument(layered);
    expect(derived.warnings).toEqual([]);
    const body = bodyOf(derived, layered);
    expect(requireExactBody(body).volume).toBeCloseTo(6000, 6);
    const names = instanceLabels(derived, last(layered));
    expect(names).toContain('0-1-1');
    expect(names).not.toContain('1-1');
    expect(names).not.toContain('1-1-1');
    // Back to one layer: the layer's skip is ignored, said as an advisory.
    const back = updateFeature(layered, {
      featureId: lastFeature(layered),
      data: { featureKind: 'pattern' },
      clearData: ['axis3', 'count3', 'spacing3']
    });
    const backDerived = await adapter.syncDocument(back);
    expect(requireExactBody(bodyOf(backDerived, back)).volume).toBeCloseTo(3000, 6);
    expect(backDerived.warnings).toEqual([
      'Feature "Grid": Skipped copy 1-1-1 is not in this pattern any more, so it was ignored.'
    ]);
  }, 180_000);
});
