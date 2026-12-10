import { describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  createProjectDocument,
  addReferenceImage,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ArtifactId,
  type FeatureId,
  type ProjectDocument,
  type ReferenceImage,
  type ReferenceImageId
} from '@openzcad/shared';
import {
  referenceImageDatumLabel,
  referenceImageDatumNote,
  referenceImageDatumState,
  referenceImageDisplays,
  referenceImageFrame,
  referenceImageInsertPlane,
  referenceImagePlaneMissing,
  referenceImagesOnShiftedDatum
} from './referenceImageDisplay';

function image(extra: Partial<ReferenceImage> = {}): ReferenceImage {
  return {
    imageId: 'rimg_one' as ReferenceImageId,
    name: 'Plan',
    contentType: 'image/png',
    source: {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: 'b'.repeat(64),
      logicalBytes: 10
    },
    artifactId: 'artifact_one' as ArtifactId,
    pixelWidth: 300,
    pixelHeight: 100,
    plane: { type: 'canonical', plane: 'XY', offset: 0 },
    center: { u: 0, v: 0 },
    rotationDeg: 0,
    width: 60,
    opacity: 0.5,
    ...extra
  };
}

function withImage(placed: ReferenceImage): ProjectDocument {
  return addReferenceImage(createProjectDocument('Images', toUserId('test')), {
    image: placed
  });
}

const close = (vector: { x: number; y: number; z: number }) => ({
  x: Math.round(vector.x * 1e9) / 1e9 + 0,
  y: Math.round(vector.y * 1e9) / 1e9 + 0,
  z: Math.round(vector.z * 1e9) / 1e9 + 0
});

describe('reference image placement', () => {
  it('lays an image on a principal plane at its offset, position and turn', () => {
    const document = withImage(
      image({
        plane: { type: 'canonical', plane: 'XY', offset: 7 },
        center: { u: 10, v: -4 },
        rotationDeg: 90
      })
    );
    const [shown] = referenceImageDisplays(document, new Set(), null);
    expect(close(shown!.frame.center)).toEqual({ x: 10, y: -4, z: 7 });
    // A quarter turn counter-clockwise about +Z: the width runs along +Y.
    expect(close(shown!.frame.xAxis)).toEqual({ x: 0, y: 1, z: 0 });
    expect(close(shown!.frame.yAxis)).toEqual({ x: -1, y: 0, z: 0 });
    expect(shown!.width).toBe(60);
    expect(shown!.height).toBe(20);
    expect(shown!.opacity).toBe(0.5);
  });

  it('faces the Front view on the front-facing XZ basis', () => {
    const document = withImage(
      image({
        plane: { type: 'canonical', plane: 'XZ', offset: 0, basisRevision: 2 }
      })
    );
    const [shown] = referenceImageDisplays(document, new Set(), null);
    // Width along +X, height up +Z, readable from the Front view.
    expect(close(shown!.frame.xAxis)).toEqual({ x: 1, y: 0, z: 0 });
    expect(close(shown!.frame.yAxis)).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('follows a datum plane, and draws nothing while it has not resolved', () => {
    const datumFeatureId = 'feature_datum' as FeatureId;
    const document = withImage(
      image({ plane: { type: 'datum', datumFeatureId } })
    );
    expect(referenceImageDisplays(document, new Set(), null)).toEqual([]);
    expect(
      referenceImagePlaneMissing(document, document.referenceImages!.images[0]!)
    ).toBe(true);
    const resolved: ProjectDocument = {
      ...document,
      derived: {
        ...document.derived,
        datumFrames: {
          [datumFeatureId]: {
            origin: { x: 0, y: 0, z: 12 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          }
        }
      }
    };
    const [shown] = referenceImageDisplays(resolved, new Set(), null);
    expect(shown!.frame.center.z).toBe(12);
  });

  it('keeps a face image on the frame it was placed on when the face is gone', () => {
    const document = withImage(
      image({
        plane: {
          type: 'face',
          bodyId: 'body_gone' as never,
          faceHash: 4,
          sourceArea: 100,
          sourceCenter: { x: 0, y: 0, z: 20 },
          sourceNormal: { x: 0, y: 0, z: 1 },
          frame: {
            origin: { x: 1, y: 2, z: 20 },
            xAxis: { x: 1, y: 0, z: 0 },
            yAxis: { x: 0, y: 1, z: 0 },
            zAxis: { x: 0, y: 0, z: 1 }
          }
        }
      })
    );
    const [shown] = referenceImageDisplays(document, new Set(), null);
    expect(shown!.frame.center).toEqual({ x: 1, y: 2, z: 20 });
  });

  it('skips hidden images, marks the selected one and shows a card draft', () => {
    const stored = image();
    const document = withImage(stored);
    expect(
      referenceImageDisplays(document, new Set([stored.imageId]), null)
    ).toEqual([]);
    const [selected] = referenceImageDisplays(
      document,
      new Set(),
      stored.imageId,
      { ...stored, width: 120, opacity: 0.9 }
    );
    expect(selected).toMatchObject({
      selected: true,
      width: 120,
      opacity: 0.9
    });
  });

  it('turns about the plane normal', () => {
    const frame = referenceImageFrame(
      {
        origin: { x: 0, y: 0, z: 0 },
        u: { x: 1, y: 0, z: 0 },
        v: { x: 0, y: 1, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      },
      { center: { u: 0, v: 0 }, rotationDeg: 45 }
    );
    expect(frame.xAxis.x).toBeCloseTo(Math.SQRT1_2);
    expect(frame.xAxis.y).toBeCloseTo(Math.SQRT1_2);
  });
});

describe('referenceImagesOnShiftedDatum', () => {
  // #2342: an oblique offset datum, tilted 45° about X, with one image on it
  // and one on Top. Its Plane card previews the offset 7 further out.
  const datumFeatureId = 'feature_datum' as FeatureId;
  const root = Math.SQRT1_2;
  const oblique: ProjectDocument = (() => {
    const onDatum = withImage(
      image({
        plane: { type: 'datum', datumFeatureId },
        center: { u: 5, v: 2 }
      })
    );
    const both = addReferenceImage(onDatum, {
      image: image({ imageId: 'rimg_two' as ReferenceImageId })
    });
    return {
      ...both,
      derived: {
        ...both.derived,
        datumFrames: {
          [datumFeatureId]: {
            origin: { x: 0, y: 0, z: 3 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: root, z: root },
            normal: { x: 0, y: -root, z: root }
          }
        }
      }
    };
  })();

  it('carries the datum’s images along its normal with the previewed offset', () => {
    const shown = referenceImageDisplays(oblique, new Set(), null);
    expect(shown.map((one) => one.datumFeatureId)).toEqual([
      datumFeatureId,
      undefined
    ]);
    const before = shown[0]!.frame.center;
    const moved = referenceImagesOnShiftedDatum(shown, datumFeatureId, 7);
    // Exactly where the plane ghost's origin moves: 7 along its normal.
    expect(close(moved[0]!.frame.center)).toEqual(
      close({
        x: before.x,
        y: before.y - 7 * root,
        z: before.z + 7 * root
      })
    );
    expect(moved[0]!.frame.xAxis).toEqual(shown[0]!.frame.xAxis);
    expect(moved[0]!.frame.normal).toEqual(shown[0]!.frame.normal);
    // The image on Top stays put.
    expect(moved[1]).toBe(shown[1]);
  });

  it('leaves the images alone at no shift or for another datum', () => {
    const shown = referenceImageDisplays(oblique, new Set(), null);
    expect(referenceImagesOnShiftedDatum(shown, datumFeatureId, 0)).toBe(shown);
    expect(
      referenceImagesOnShiftedDatum(shown, 'feature_other' as FeatureId, 7)
    ).toBe(shown);
  });
});

describe('referenceImageDatumState', () => {
  // #2343: the image's datum, by name and with why it draws nothing.
  function onDatum(metadataKey: string | null, built: boolean) {
    const added = addDatumPlane(
      createProjectDocument('Images', toUserId('test')),
      {
        name: 'Tilted datum',
        definition: {
          kind: 'offset',
          source: { type: 'canonical', plane: 'XY', offset: 0 },
          offset: 5
        }
      }
    );
    const document = structuredClone(added.document);
    const node = listFeaturesInOrder(document).find(
      (feature) => feature.featureId === added.featureId
    )!;
    if (metadataKey)
      document.nodes[node.id] = {
        ...node,
        metadata: { ...node.metadata, [metadataKey]: true }
      };
    if (built)
      document.derived = {
        ...document.derived,
        datumFrames: {
          [added.featureId]: {
            origin: { x: 0, y: 0, z: 5 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          }
        }
      };
    return {
      document,
      plane: { type: 'datum' as const, datumFeatureId: added.featureId }
    };
  }

  it('names a suppressed datum and says why the image is not drawn', () => {
    const { document, plane } = onDatum(FEATURE_SUPPRESSED_METADATA_KEY, false);
    const state = referenceImageDatumState(document, plane)!;
    expect(state).toEqual({ state: 'suppressed', datumName: 'Tilted datum' });
    expect(referenceImageDatumLabel(state)).toBe('Tilted datum (suppressed)');
    expect(referenceImageDatumNote(state)).toMatch(
      /^Tilted datum is suppressed, so the image isn’t drawn/
    );
  });

  it('tells a rolled-back, unresolved and deleted datum apart', () => {
    const rolled = onDatum(FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY, false);
    expect(
      referenceImageDatumLabel(
        referenceImageDatumState(rolled.document, rolled.plane)!
      )
    ).toBe('Tilted datum (rolled back)');
    const building = onDatum(null, false);
    expect(referenceImageDatumState(building.document, building.plane)).toEqual(
      { state: 'unresolved', datumName: 'Tilted datum' }
    );
    expect(
      referenceImageDatumState(building.document, {
        type: 'datum',
        datumFeatureId: 'feature_gone' as FeatureId
      })
    ).toEqual({ state: 'deleted' });
  });

  it('is null for a built datum or an image on another plane', () => {
    const built = onDatum(null, true);
    expect(referenceImageDatumState(built.document, built.plane)).toBeNull();
    expect(
      referenceImageDatumState(built.document, {
        type: 'canonical',
        plane: 'XY',
        offset: 0
      })
    ).toBeNull();
  });
});

describe('referenceImageInsertPlane', () => {
  it('uses Top with nothing selected and the face when it can carry an image', () => {
    expect(referenceImageInsertPlane(null)).toEqual({
      plane: { type: 'canonical', plane: 'XY', offset: 0 }
    });
    const face = {
      type: 'frame' as const,
      frame: {
        origin: { x: 0, y: 0, z: 9 },
        xAxis: { x: 1, y: 0, z: 0 },
        yAxis: { x: 0, y: 1, z: 0 },
        zAxis: { x: 0, y: 0, z: 1 }
      }
    };
    expect(referenceImageInsertPlane(face)).toEqual({ plane: face });
  });

  it('refuses a selected face it cannot lie on instead of falling back to Top', () => {
    expect(
      referenceImageInsertPlane({ reason: 'Pick an exact planar face.' })
    ).toEqual({
      refusal:
        'Pick an exact planar face. Clear the selection to place it on Top (XY).'
    });
  });
});
