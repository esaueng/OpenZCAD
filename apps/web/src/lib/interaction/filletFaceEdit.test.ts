import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  directEditBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toBodyId,
  toEntityId,
  toFeatureId,
  toUserId,
  type BodyRepresentation,
  type FaceGeometry,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import {
  blendPullPlacement,
  blendRadialDirection,
  canRemoveImportedBlendFace,
  editableFilletFeature,
  importedBlendSnapshot,
  directBlendSnapshot,
  revisableBlendResize,
  importedBlendEditNotice,
  IMPORTED_BLEND_EDITABLE_NOTICE,
  IMPORTED_BLEND_READ_ONLY_NOTICE,
  newBlendFaceSelections,
  resolveFilletBlendFace,
  resolveImportedBlendFace
} from './filletFaceEdit';

const point = (x: number, y: number, z: number) => ({ x, y, z });
const featureId = toFeatureId('feature_fillet');
const evolutionLineage =
  'modifier.fillet.face.band-between.primitive.box.face.x-max|primitive.box.face.z-max';

function blendFace(
  topologyId: string,
  center = point(0, 0, 0),
  hash = topologyId.length,
  surfaceType = 'cylinder',
  lineageName = evolutionLineage
): FaceTopology {
  return {
    topologyId,
    hash,
    triangleStart: 0,
    triangleCount: 2,
    reference: {
      kind: 'face',
      producingFeatureId: featureId,
      lineageName,
      currentHash: hash,
      witnessVersion: 1,
      witness: {
        surfaceType,
        perimeter: 20,
        centroid: [center.x, center.y, center.z],
        analytic: {
          kind: 'cylinder',
          radius: 2,
          axis: [0, 0, 1],
          axisFoot: [0, 0, 0]
        },
        closure: { u: 'closed', v: 'open' }
      }
    },
    geometry: {
      surfaceType,
      area: 10,
      center,
      featureType: 'blend',
      blendRadius: 2,
      ...(surfaceType === 'cylinder'
        ? {
            radius: 2,
            axisStart: point(0, 0, -5),
            axisEnd: point(0, 0, 5)
          }
        : {})
    }
  };
}

describe('fillet face editing', () => {
  it('revises only the selected band owner at the end of history', () => {
    const base = addPrimitiveFeature(
      createProjectDocument('Blend edits', toUserId('test')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      }
    );
    const bodyId = base.bodyOrder[0]!;
    const operation = {
      kind: 'resize-blend' as const,
      faceHash: 1,
      surfaceClass: 'cylinder' as const,
      recordedRadius: 4,
      recordedCenter: point(0, 0, 0),
      recordedAxis: point(1, 0, 0),
      newRadius: 1.5
    };
    const edited = directEditBody(base, {
      name: 'Resize blend',
      targetBodyId: bodyId,
      operation
    }).document;
    const owner = listFeaturesInOrder(edited).at(-1)!.featureId;
    const reference = {
      producingFeatureId: owner,
      lineageName: 'direct-edit.resize-blend.band'
    };
    const body = {
      topology: { faces: [blendFace('first-band')], edges: [] }
    } as unknown as BodyRepresentation;
    edited.derived.bodyRepresentations[bodyId] = body;
    expect(revisableBlendResize(edited, bodyId, owner, reference)).toBeNull();
    body.topology!.faces.push(blendFace('second-band'));
    expect(revisableBlendResize(edited, bodyId, owner, reference)).toEqual({
      featureId: owner,
      operation
    });
    expect(
      revisableBlendResize(edited, 'another-body', owner, reference)
    ).toBeNull();
    expect(
      revisableBlendResize(edited, bodyId, undefined, reference)
    ).toBeNull();
    expect(
      revisableBlendResize(edited, bodyId, 'stale-owner', reference)
    ).toBeNull();
    expect(revisableBlendResize(edited, bodyId, owner, undefined)).toBeNull();
    expect(
      revisableBlendResize(edited, bodyId, owner, {
        ...reference,
        lineageName: 'direct-edit.resize-blend.band.construction'
      })
    ).toBeNull();
    const later = addPrimitiveFeature(edited, {
      name: 'Later',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    expect(revisableBlendResize(later, bodyId, owner, reference)).toBeNull();
  });
  it('uses a measured native band as a local edit only on the blend-group kernel', () => {
    const face = blendFace('hash-only');
    delete face.reference;
    const native = { source: 'fillet' } as Pick<BodyRepresentation, 'source'>;
    expect(directBlendSnapshot(native, face, '2026.1.124')).toBeNull();
    expect(directBlendSnapshot(native, face, 'unknown')).toBeNull();
    expect(directBlendSnapshot(native, face, '2026.1.125+local')).toMatchObject(
      { radius: 2, surfaceClass: 'cylinder' }
    );
    expect(
      directBlendSnapshot({ source: 'imported-step' }, face, '2026.1.124')
    ).toMatchObject({ radius: 2 });
    face.geometry!.featureType = undefined;
    expect(directBlendSnapshot(native, face, '2026.1.125')).toBeNull();
  });
  it('captures and re-resolves an imported analytic blend without using its hash', () => {
    const source = blendFace('source', point(0, 0, 0), 10);
    const resized = {
      ...blendFace('resized', point(0, 0, 0), 99),
      geometry: {
        ...blendFace('resized').geometry!,
        blendRadius: 3,
        radius: 3
      }
    };
    expect(importedBlendSnapshot(source)).toMatchObject({
      surfaceClass: 'cylinder',
      radius: 2,
      center: point(0, 0, 0),
      axis: point(0, 0, 1)
    });
    expect(resolveImportedBlendFace([resized], source)?.hash).toBe(99);
    expect(
      resolveImportedBlendFace([resized, { ...resized, hash: 100 }], source)
    ).toBeNull();
  });

  it('uses the exact carrier when one direct edit produces several bands', () => {
    const source = blendFace('source', point(0, 0, 0), 10);
    const first = {
      ...blendFace(
        'direct-edit.resize-blend.band.import.step.face.a',
        point(0, 0, 0),
        99
      ),
      reference: {
        ...blendFace('first-reference', point(0, 0, 0)).reference!,
        producingFeatureId: toFeatureId('direct-edit-feature'),
        lineageName: 'direct-edit.resize-blend.band.import.step.face.a'
      },
      geometry: {
        ...blendFace('first', point(0, 0, 0)).geometry!,
        blendRadius: 3,
        radius: 3
      }
    };
    const second = {
      ...blendFace(
        'direct-edit.resize-blend.band.import.step.face.b',
        point(100, 0, 0),
        100
      ),
      reference: {
        ...blendFace('second-reference', point(100, 0, 0)).reference!,
        producingFeatureId: toFeatureId('direct-edit-feature'),
        lineageName: 'direct-edit.resize-blend.band.import.step.face.b'
      },
      geometry: {
        ...blendFace('second', point(100, 0, 0)).geometry!,
        blendRadius: 3,
        radius: 3,
        axisStart: point(100, 0, -5),
        axisEnd: point(100, 0, 5)
      }
    };
    expect(
      resolveImportedBlendFace(
        [first, second],
        source,
        toFeatureId('direct-edit-feature')
      )
    ).toBe(first);
  });

  it('retains a single authoritative band when its cylinder axis moves', () => {
    const source = blendFace('source', point(0, 0, 0), 10);
    const moved = {
      ...blendFace('moved', point(10, 0, 0), 99),
      reference: {
        ...blendFace('moved-reference', point(10, 0, 0)).reference!,
        producingFeatureId: toFeatureId('direct-edit-feature'),
        lineageName: 'direct-edit.resize-blend.band.import.step.face.a'
      },
      geometry: {
        ...blendFace('moved-geometry', point(10, 0, 0)).geometry!,
        blendRadius: 3,
        radius: 3,
        axisStart: point(10, 0, -5),
        axisEnd: point(10, 0, 5)
      }
    };
    expect(
      resolveImportedBlendFace(
        [moved],
        source,
        toFeatureId('direct-edit-feature')
      )
    ).toBe(moved);
  });

  it('refuses ambiguous shifted bands and malformed direct-edit names', () => {
    const source = blendFace('source', point(0, 0, 0), 10);
    const shifted = (x: number, lineageName: string): FaceTopology => ({
      ...blendFace(`shifted-${x}`, point(x, 0, 0), x),
      reference: {
        ...blendFace(`shifted-reference-${x}`, point(x, 0, 0)).reference!,
        producingFeatureId: toFeatureId('direct-edit-feature'),
        lineageName
      },
      geometry: {
        ...blendFace(`shifted-geometry-${x}`, point(x, 0, 0)).geometry!,
        blendRadius: 3,
        radius: 3,
        axisStart: point(x, 0, -5),
        axisEnd: point(x, 0, 5)
      }
    });
    expect(
      resolveImportedBlendFace(
        [
          shifted(10, 'direct-edit.resize-blend.band.a'),
          shifted(20, 'direct-edit.resize-blend.band.b')
        ],
        source,
        toFeatureId('direct-edit-feature')
      )
    ).toBeNull();
    expect(
      resolveImportedBlendFace(
        [shifted(10, 'direct-edit.resize-blend.bandX.a')],
        source,
        toFeatureId('direct-edit-feature')
      )
    ).toBeNull();
  });

  it('arms only a blend whose lineage resolves to a fillet feature', () => {
    const base = addPrimitiveFeature(
      createProjectDocument('Fillet edit', toUserId('user_fillet_edit')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const result = filletEdges(base, {
      name: 'Corner fillet',
      targetBodyId: base.bodyOrder[0]!,
      edgeHashes: [1],
      size: 2,
      ids: {
        featureId,
        featureNodeId: toEntityId('node_feature_fillet'),
        bodyId: toBodyId('body_fillet'),
        bodyNodeId: toEntityId('node_body_fillet')
      }
    });
    const face = blendFace('blend');
    expect(
      editableFilletFeature(result.document, face, [face])?.featureId
    ).toBe(featureId);
    face.geometry!.featureType = undefined;
    expect(editableFilletFeature(result.document, face, [face])).toBeNull();
  });

  it('rejects fallback and duplicate lineage instead of arming an edit', () => {
    const base = addPrimitiveFeature(
      createProjectDocument('Fillet lineage', toUserId('user_fillet_lineage')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const result = filletEdges(base, {
      name: 'Corner fillet',
      targetBodyId: base.bodyOrder[0]!,
      edgeHashes: [1],
      size: 2,
      ids: {
        featureId,
        featureNodeId: toEntityId('node_feature_fillet_lineage'),
        bodyId: toBodyId('body_fillet_lineage'),
        bodyNodeId: toEntityId('node_body_fillet_lineage')
      }
    });
    const fallback = blendFace(
      'fallback',
      point(0, 0, 0),
      1,
      'torus',
      'modifier.cylinder.face.blend.start'
    );
    expect(
      editableFilletFeature(result.document, fallback, [fallback])
    ).toBeNull();

    const selected = blendFace('selected', point(-5, 0, 0), 2);
    const duplicate = blendFace('duplicate', point(50, 0, 0), 3);
    expect(
      editableFilletFeature(result.document, selected, [selected, duplicate])
    ).toBeNull();
  });

  it('derives cylinder and torus minor-radius directions analytically', () => {
    const cylinder: FaceGeometry = {
      surfaceType: 'cylinder',
      area: 10,
      center: point(0, 0, 0),
      axisStart: point(0, 0, -2),
      axisEnd: point(0, 0, 2)
    };
    expect(
      blendRadialDirection(cylinder, point(4, 0, 1), point(0, 1, 0))
    ).toEqual(point(1, 0, 0));

    const torus: FaceGeometry = {
      surfaceType: 'torus',
      area: 10,
      center: point(0, 0, 0),
      torusCenter: point(0, 0, 0),
      axis: point(0, 0, 1),
      majorRadius: 5
    };
    expect(blendRadialDirection(torus, point(5, 0, 2), point(1, 0, 0))).toEqual(
      point(0, 0, 1)
    );
  });

  describe('the picked fillet arrow', () => {
    /** A face strip swept over `angles` (radians) by `at`, two rows deep. */
    function strip(
      at: (angle: number, row: number) => { x: number; y: number; z: number },
      from: number,
      to: number
    ) {
      const steps = 6;
      const vertices: number[] = [];
      const indices: number[] = [];
      for (let i = 0; i <= steps; i += 1) {
        for (const row of [0, 1]) {
          const p = at(from + ((to - from) * i) / steps, row);
          vertices.push(p.x, p.y, p.z);
        }
      }
      for (let i = 0; i < steps; i += 1) {
        const a = i * 2;
        indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
      return {
        mesh: { vertices, indices },
        face: { triangleStart: 0, triangleCount: steps * 2 }
      };
    }
    const close = (
      actual: { x: number; y: number; z: number },
      expected: { x: number; y: number; z: number }
    ) => {
      expect(actual.x).toBeCloseTo(expected.x, 9);
      expect(actual.y).toBeCloseTo(expected.y, 9);
      expect(actual.z).toBeCloseTo(expected.z, 9);
    };
    const r2 = Math.SQRT1_2;

    it('stands off an outside corner and is pulled away from the body to grow', () => {
      // R2 round on the box edge x = y = 10 along z; the body is x, y < 10.
      const cylinder: FaceGeometry = {
        surfaceType: 'cylinder',
        area: 10,
        center: point(8, 8, 2),
        axisStart: point(8, 8, 0),
        axisEnd: point(8, 8, 4),
        featureType: 'blend',
        blendRadius: 2
      };
      const { mesh, face } = strip(
        (angle, row) =>
          point(8 + 2 * Math.cos(angle), 8 + 2 * Math.sin(angle), row * 4),
        0,
        Math.PI / 2
      );
      // Picked well off the arc's middle: the old frame leaned with the pick.
      const angle = Math.PI / 6;
      const pick = point(8 + 2 * Math.cos(angle), 8 + 2 * Math.sin(angle), 1);
      const normal = point(Math.cos(angle), Math.sin(angle), 0);
      const pull = blendPullPlacement(cylinder, mesh, face, pick, normal)!;
      close(pull.origin, point(10, 10, 1));
      close(pull.direction, point(r2, r2, 0));
      expect(pull.travel).toBeCloseTo(-(Math.SQRT2 - 1), 9);
      expect(pull.reach).toBe(1);
      // The arc's middle sits r(√2 − 1) in from the corner, against the pull.
      close(
        {
          x: pull.origin.x + pull.direction.x * pull.travel * 2,
          y: pull.origin.y + pull.direction.y * pull.travel * 2,
          z: pull.origin.z
        },
        point(8 + 2 * r2, 8 + 2 * r2, 1)
      );
    });

    it('still pulls outward after a shrink moved the arc past the old pick', () => {
      // R10 shrunk to R2 on the box edge x = y = 10: the re-arm after the
      // commit carries the R10 pick and normal over to the R2 arc, whose
      // centre (8, 8) now lies past that pick. Read against the radial
      // under it, the normal turned inward and the arrow pointed into the
      // part.
      const cylinder: FaceGeometry = {
        surfaceType: 'cylinder',
        area: 10,
        center: point(8, 8, 2),
        axisStart: point(8, 8, 0),
        axisEnd: point(8, 8, 4),
        featureType: 'blend',
        blendRadius: 2
      };
      const { mesh, face } = strip(
        (angle, row) =>
          point(8 + 2 * Math.cos(angle), 8 + 2 * Math.sin(angle), row * 4),
        0,
        Math.PI / 2
      );
      const angle = Math.PI / 6;
      const stalePick = point(10 * Math.cos(angle), 10 * Math.sin(angle), 1);
      const staleNormal = point(Math.cos(angle), Math.sin(angle), 0);
      const pull = blendPullPlacement(
        cylinder,
        mesh,
        face,
        stalePick,
        staleNormal
      )!;
      close(pull.origin, point(10, 10, 1));
      close(pull.direction, point(r2, r2, 0));
      expect(pull.reach).toBe(1);
      // And from an old pick whose radial lies opposite the arc, where an
      // unwrap about the pick would split the arc across the half turn.
      const opposite = blendPullPlacement(
        cylinder,
        mesh,
        face,
        point(7, 7, 1),
        point(r2, r2, 0)
      )!;
      close(opposite.origin, point(10, 10, 1));
      close(opposite.direction, point(r2, r2, 0));
      // And from an old pick that lands on the new axis itself: R10 picked
      // at 45° and shrunk to 10 − √50 puts it there, naming no radial.
      const onAxis = blendPullPlacement(
        cylinder,
        mesh,
        face,
        point(8, 8, 1),
        point(r2, r2, 0)
      )!;
      close(onAxis.origin, point(10, 10, 1));
      close(onAxis.direction, point(r2, r2, 0));
    });

    it('pulls out of an inside corner, into the air, to grow', () => {
      // R2 round in the inside corner of walls x = 0 and y = 0; the air is
      // x, y > 0 and the arc's centre stands in it.
      const cylinder: FaceGeometry = {
        surfaceType: 'cylinder',
        area: 10,
        center: point(2, 2, 2),
        axisStart: point(2, 2, 0),
        axisEnd: point(2, 2, 4),
        featureType: 'blend',
        blendRadius: 2
      };
      const { mesh, face } = strip(
        (angle, row) =>
          point(2 + 2 * Math.cos(angle), 2 + 2 * Math.sin(angle), row * 4),
        Math.PI,
        1.5 * Math.PI
      );
      const angle = 1.1 * Math.PI;
      const pick = point(2 + 2 * Math.cos(angle), 2 + 2 * Math.sin(angle), 3);
      // Out of the material, toward the arc's centre.
      const normal = point(-Math.cos(angle), -Math.sin(angle), 0);
      const pull = blendPullPlacement(cylinder, mesh, face, pick, normal)!;
      close(pull.origin, point(0, 0, 3));
      close(pull.direction, point(r2, r2, 0));
      expect(pull.travel).toBeCloseTo(Math.SQRT2 - 1, 9);
      expect(pull.reach).toBe(1);
    });

    it('stands off a round rim along its meridian', () => {
      // R2 round on the top rim of a radius-10 boss whose top is z = 5.
      const torus: FaceGeometry = {
        surfaceType: 'torus',
        area: 10,
        center: point(0, 0, 3),
        torusCenter: point(0, 0, 3),
        axis: point(0, 0, 1),
        majorRadius: 8,
        minorRadius: 2,
        featureType: 'blend',
        blendRadius: 2
      };
      // Rows at two ring angles, neither the pick's.
      const { mesh, face } = strip(
        (angle, row) => {
          const ring = 0.4 + row * 0.5;
          const reach = 8 + 2 * Math.cos(angle);
          return point(
            reach * Math.cos(ring),
            reach * Math.sin(ring),
            3 + 2 * Math.sin(angle)
          );
        },
        0,
        Math.PI / 2
      );
      const pick = point(8 + 2 * Math.cos(0.3), 0, 3 + 2 * Math.sin(0.3));
      const normal = point(Math.cos(0.3), 0, Math.sin(0.3));
      const pull = blendPullPlacement(torus, mesh, face, pick, normal)!;
      close(pull.origin, point(10, 0, 5));
      close(pull.direction, point(r2, 0, r2));
      expect(pull.travel).toBeCloseTo(-(Math.SQRT2 - 1), 9);
      // A pick on the torus's own axis names no meridian, and guessing one
      // could put the arrow on the far side of the ring: radial frame.
      expect(
        blendPullPlacement(torus, mesh, face, point(0, 0, 5), normal)
      ).toBeNull();
    });

    it('keeps the radial frame where the arc cannot be spanned', () => {
      const cylinder: FaceGeometry = {
        surfaceType: 'cylinder',
        area: 10,
        center: point(0, 0, 2),
        axisStart: point(0, 0, 0),
        axisEnd: point(0, 0, 4),
        featureType: 'blend',
        blendRadius: 2
      };
      const pick = point(2, 0, 1);
      const normal = point(1, 0, 0);
      const nearlyFlat = strip(
        (angle, row) => point(2 * Math.cos(angle), 2 * Math.sin(angle), row),
        -1.47,
        1.47
      );
      expect(
        blendPullPlacement(
          cylinder,
          nearlyFlat.mesh,
          nearlyFlat.face,
          pick,
          normal
        )
      ).toBeNull();
      expect(
        blendPullPlacement(
          cylinder,
          { vertices: [], indices: [] },
          { triangleStart: 0, triangleCount: 0 },
          pick,
          normal
        )
      ).toBeNull();
      expect(
        blendPullPlacement(
          { ...cylinder, surfaceType: 'bspline' },
          nearlyFlat.mesh,
          nearlyFlat.face,
          pick,
          normal
        )
      ).toBeNull();
    });
  });

  it('reselects only by exact evolution identity without using hash or geometry', () => {
    const source = blendFace('source', point(0, 0, 10), 101);
    const moved = blendFace('moved', point(500, 0, -200), 999);
    const other = blendFace(
      'other',
      point(0, 0, 11),
      888,
      'cylinder',
      `${evolutionLineage}.other`
    );
    expect(resolveFilletBlendFace([other, moved], source)).toBe(moved);
  });

  it('fails closed when one evolution identity appears on multiple faces', () => {
    const source = blendFace('source', point(0, 0, 0), 101);
    const left = blendFace('left', point(-1, 0, 0), 202);
    const farAway = blendFace('far-away', point(100, 0, 0), 303);
    expect(resolveFilletBlendFace([left, farAway], source)).toBeNull();
  });

  it('diffs only genuinely new preview blend hashes across all bodies', () => {
    const existing = blendFace('existing', point(0, 0, 0), 40);
    const created = blendFace('created', point(1, 0, 0), 41);
    const base = createProjectDocument(
      'Blend diff',
      toUserId('user_blend_diff')
    );
    const baseBody = {
      bodyId: toBodyId('body_base'),
      consumed: false,
      topology: { faces: [existing], edges: [], vertices: [] }
    } as unknown as BodyRepresentation;
    base.derived.bodyRepresentations[baseBody.bodyId] = baseBody;
    const previewBody = {
      ...baseBody,
      bodyId: toBodyId('body_preview'),
      topology: { faces: [existing, created], edges: [], vertices: [] }
    } as BodyRepresentation;
    const derived = {
      ...base.derived,
      bodyRepresentations: { [previewBody.bodyId]: previewBody }
    } satisfies ProjectDocument['derived'];

    expect(newBlendFaceSelections(base, derived)).toEqual([
      expect.objectContaining({ bodyId: previewBody.bodyId, hash: 41 })
    ]);
  });

  it('shows imported removal only when every remaining face is planar', () => {
    const selected = blendFace('selected');
    const plane = {
      ...blendFace('plane'),
      geometry: {
        surfaceType: 'plane',
        area: 10,
        center: point(0, 0, 0)
      }
    };
    const body = {
      source: 'imported-step',
      topology: { faces: [selected, plane], edges: [], vertices: [] }
    } as unknown as BodyRepresentation;
    expect(canRemoveImportedBlendFace(body, selected)).toBe(true);
    body.topology!.faces.push(blendFace('other-blend'));
    expect(canRemoveImportedBlendFace(body, selected)).toBe(false);
  });

  it('explains the validated imported removal path without claiming history', () => {
    const selected = blendFace('selected');
    const plane = {
      ...blendFace('plane'),
      geometry: {
        surfaceType: 'plane',
        area: 10,
        center: point(0, 0, 0)
      }
    };
    const body = {
      source: 'imported-step',
      topology: { faces: [selected, plane], edges: [], vertices: [] }
    } as unknown as BodyRepresentation;

    expect(importedBlendEditNotice(body, selected)).toBe(
      IMPORTED_BLEND_EDITABLE_NOTICE
    );
    expect(importedBlendEditNotice(body, selected)).toMatch(/exact kernel/i);
  });

  it('fails closed with a recovery path when imported removal is unproven', () => {
    const analytic = blendFace('selected');
    const {
      axisStart: _axisStart,
      axisEnd: _axisEnd,
      ...nonAnalytic
    } = analytic.geometry!;
    const selected = { ...analytic, geometry: nonAnalytic };
    const body = {
      source: 'imported-step',
      topology: {
        faces: [selected, blendFace('other-blend')],
        edges: [],
        vertices: []
      }
    } as unknown as BodyRepresentation;

    expect(importedBlendEditNotice(body, selected)).toBe(
      IMPORTED_BLEND_READ_ONLY_NOTICE
    );
    expect(importedBlendEditNotice(body, selected)).toMatch(
      /recreate it as a native Fillet/i
    );
  });
});
