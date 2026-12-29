import { PROJECT_DOCUMENT_SCHEMA_VERSION } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  assertStorableDocument,
  createProjectDocument,
  duplicateProjectDocument,
  normalizeDocument,
  normalizedReferenceImageRotation,
  UnstorableDocumentError
} from '@openzcad/document-core';
import {
  calibratedReferenceImageWidth,
  isAcceptableReferenceImageArtifact,
  MAX_REFERENCE_IMAGE_BYTES,
  referenceImageError,
  referenceImageHeaderSize,
  referenceImageHeight,
  referenceImageSetError,
  referenceImagesWithHistory,
  sniffReferenceImageType,
  toUserId,
  type ArtifactId,
  type ProjectDocument,
  type ReferenceImage,
  type ReferenceImageId
} from '@openzcad/shared';
import { sharedProjectSnapshotDocument } from '@openzcad/persistence';
import {
  canonicalProjectContentKey,
  geometryContentKey
} from '../apps/web/src/worker/exactRebuildCache';
import {
  parseCreateUploadSessionRequest,
  parseSaveProjectDocumentRequest
} from '../apps/web/worker/validation';
import { createProjectDiagnosticBundle } from '../apps/web/src/lib/projectDiagnostics';
import { cacheCopyPictures } from '../apps/web/src/lib/copySourceCache';
import { importSourceChecksums } from '../apps/web/src/lib/sourceBlobClaims';
import {
  archiveLocalOnlyImportSources,
  listLocalOnlyImportSources
} from '../apps/web/src/lib/importArchival';
import { applyAccountSourceArchives } from '../apps/web/src/lib/accountImportSources';
import { publishCopyPictures } from '../apps/web/src/lib/cloudProjectCopy';
import * as webGlimpse from '../apps/web/src/lib/glimpseContract';
import * as workerGlimpse from '../apps/web/worker/glimpseContract';

const imageId = 'rimg_one' as ReferenceImageId;
const checksum = 'a'.repeat(64);

function image(extra: Partial<ReferenceImage> = {}): ReferenceImage {
  return {
    imageId,
    name: 'Bracket drawing',
    contentType: 'image/png',
    source: {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: checksum,
      logicalBytes: 1234
    },
    artifactId: 'artifact_one' as ArtifactId,
    pixelWidth: 400,
    pixelHeight: 200,
    plane: { type: 'canonical', plane: 'XY', offset: 0 },
    center: { u: 0, v: 0 },
    rotationDeg: 0,
    width: 100,
    opacity: 0.6,
    ...extra
  };
}

function boxDocument(): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument('Bracket', toUserId('test')),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 6 }
    }
  );
}

describe('I05 reference-image section (schema v32)', () => {
  it('uses the current schema additively and never adds a section without images', () => {
    const document = boxDocument();
    expect(document.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(document.referenceImages).toBeUndefined();
    const saved = JSON.parse(JSON.stringify(document)) as ProjectDocument;
    // An older document opens exactly as written: no empty section appears.
    const older = { ...saved, schemaVersion: 30 } as unknown as ProjectDocument;
    const opened = normalizeDocument(older);
    expect(opened.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect('referenceImages' in opened).toBe(false);
    expect(opened.nodes).toEqual(saved.nodes);
  });

  it('inserts, edits, deletes, undoes and replays images without the pixels', () => {
    const document = boxDocument();
    const manager = new CommandManager(document);
    manager.execute(commandFactories.addReferenceImage({ image: image() }));
    expect(manager.document.referenceImages?.images).toEqual([image()]);
    manager.execute(
      commandFactories.updateReferenceImage({
        imageId,
        center: { u: 5, v: -3 },
        rotationDeg: 270,
        width: 80,
        opacity: 0.3,
        plane: { type: 'canonical', plane: 'YZ', offset: 4 }
      })
    );
    const edited = manager.document.referenceImages!.images[0]!;
    expect(edited).toMatchObject({
      center: { u: 5, v: -3 },
      // Stored in (−180, 180] so equal turns store equal angles.
      rotationDeg: -90,
      width: 80,
      opacity: 0.3,
      plane: { type: 'canonical', plane: 'YZ', offset: 4 }
    });
    // The command log and the undo entry carry the reference, never bytes.
    expect(JSON.stringify(manager.document.commandLog)).not.toMatch(
      /base64|data:image/
    );
    // Undo, redo and replay reproduce the same placement.
    expect(
      replayCommands(document, manager.document.commandLog).referenceImages
    ).toEqual(manager.document.referenceImages);
    expect(manager.undoIsReferenceImageOnly).toBe(true);
    manager.undo();
    expect(manager.document.referenceImages?.images[0]?.width).toBe(100);
    manager.redo();
    expect(manager.document.referenceImages?.images[0]?.width).toBe(80);
    manager.execute(commandFactories.deleteReferenceImage({ imageId }));
    // An empty section is stored as absent, never as an empty list.
    expect('referenceImages' in manager.document).toBe(false);
    // The deleted image still owns its bytes while undo can restore it.
    expect([...referenceImagesWithHistory(manager.document)]).not.toHaveLength(
      0
    );
    expect(importSourceChecksums(manager.document).has(checksum)).toBe(true);
    manager.undo();
    expect(manager.document.referenceImages?.images).toHaveLength(1);
  });

  it('records no edit for an update that changes nothing', () => {
    const manager = new CommandManager(boxDocument());
    manager.execute(commandFactories.addReferenceImage({ image: image() }));
    const version = manager.document.version;
    manager.execute(
      commandFactories.updateReferenceImage({ imageId, width: 100 })
    );
    expect(manager.document.version).toBe(version);
  });

  it('refuses a duplicate id and an unknown image', () => {
    const manager = new CommandManager(boxDocument());
    manager.execute(commandFactories.addReferenceImage({ image: image() }));
    expect(() =>
      manager.execute(commandFactories.addReferenceImage({ image: image() }))
    ).toThrow(/already exists/);
    expect(() =>
      manager.execute(
        commandFactories.updateReferenceImage({
          imageId: 'rimg_missing' as ReferenceImageId,
          width: 3
        })
      )
    ).toThrow(/not found/);
  });

  it('validates the section on load and in the browser before any account write', () => {
    for (const bad of [
      image({ width: 0 }),
      image({ opacity: 0 }),
      image({ opacity: 1.5 }),
      image({ pixelWidth: 0 }),
      image({ contentType: 'image/gif' as 'image/png' }),
      image({ name: '  ' }),
      image({ imageId: 'img_wrong' as ReferenceImageId }),
      image({ center: { u: Number.NaN, v: 0 } }),
      image({
        plane: { type: 'canonical', plane: 'XW' as 'XY', offset: 0 }
      }),
      image({
        source: {
          ...image().source,
          logicalBytes: MAX_REFERENCE_IMAGE_BYTES + 1
        }
      })
    ]) {
      expect(referenceImageError(bad)).not.toBeNull();
      const document = {
        ...boxDocument(),
        referenceImages: { images: [bad] }
      } as ProjectDocument;
      expect(() => normalizeDocument(document)).toThrow();
      const wire = JSON.parse(JSON.stringify(document)) as ProjectDocument;
      expect(() => assertStorableDocument(wire)).toThrow(
        UnstorableDocumentError
      );
      expect(() => assertStorableDocument(wire)).toThrow(/referenceImages/);
      // ADR-024 Phase 1: the account stores section contents unread.
      expect(
        parseSaveProjectDocumentRequest(
          { projectId: wire.projectId, expectedVersion: 0, document: wire },
          wire.projectId
        ).document
      ).toBe(wire);
    }
    expect(referenceImageSetError({ images: [] })).toMatch(/absent/);
    expect(referenceImageSetError({ images: [image(), image()] })).toMatch(
      /twice/
    );
    expect(referenceImageSetError({ images: [image()] })).toBeNull();
    // Every plane a sketch can use is accepted.
    for (const plane of [
      { type: 'datum', datumFeatureId: 'feature_datum' },
      {
        type: 'frame',
        frame: {
          origin: { x: 0, y: 0, z: 5 },
          xAxis: { x: 1, y: 0, z: 0 },
          yAxis: { x: 0, y: 1, z: 0 },
          zAxis: { x: 0, y: 0, z: 1 }
        }
      },
      { type: 'canonical', plane: 'XZ', offset: -2, basisRevision: 2 }
    ] as ReferenceImage['plane'][]) {
      expect(referenceImageError(image({ plane }))).toBeNull();
    }
  });

  it('drops an undo history whose image snapshot is malformed', () => {
    const manager = new CommandManager(boxDocument());
    manager.execute(commandFactories.addReferenceImage({ image: image() }));
    manager.execute(
      commandFactories.updateReferenceImage({ imageId, width: 40 })
    );
    const saved = JSON.parse(
      JSON.stringify(manager.document)
    ) as ProjectDocument;
    const change = saved
      .editHistory!.entries.at(-1)!
      .changes.find((entry) => entry.field === 'referenceImages')!;
    (change as { before?: unknown }).before = {
      images: [image({ width: -1 })]
    };
    const opened = normalizeDocument(saved);
    expect(opened.editHistory).toBeUndefined();
    expect(opened.referenceImages).toEqual(manager.document.referenceImages);
  });

  it('stays out of the geometry key, share links and diagnostics', () => {
    const document = boxDocument();
    const placed = new CommandManager(document);
    placed.execute(commandFactories.addReferenceImage({ image: image() }));
    // An image edit keeps every cached build and the ready geometry.
    expect(geometryContentKey(placed.document)).toBe(
      geometryContentKey({ ...placed.document, referenceImages: undefined })
    );
    expect(canonicalProjectContentKey(placed.document)).not.toBe(
      canonicalProjectContentKey({
        ...placed.document,
        referenceImages: undefined
      })
    );
    expect(
      'referenceImages' in sharedProjectSnapshotDocument(placed.document)
    ).toBe(false);
    const bundle = createProjectDiagnosticBundle(
      placed.document,
      { remusVersion: '0', remusCommit: '0' },
      '2026-10-20T00:00:00.000Z'
    );
    expect('referenceImages' in bundle.document).toBe(false);
    // Nor do its commands: names, checksums and artifact ids identify the
    // user's pictures.
    expect(
      bundle.document.commandLog.some((command) =>
        command.kind.startsWith('reference-image.')
      )
    ).toBe(false);
    expect(JSON.stringify(bundle)).not.toContain(checksum);
    expect(JSON.stringify(bundle)).not.toContain('Bracket drawing');
    // Images are never features or bodies: nothing the build reads changes.
    expect(placed.document.featureOrder).toEqual(document.featureOrder);
    expect(placed.document.bodyOrder).toEqual(document.bodyOrder);
  });

  it('lists every image command in both analytics operation allowlists', () => {
    const kinds = [
      'reference-image.add',
      'reference-image.update',
      'reference-image.delete'
    ];
    for (const contract of [webGlimpse, workerGlimpse])
      expect(contract.EXPANDED.feature_operation).toEqual(
        expect.arrayContaining(kinds)
      );
  });

  it('accepts only PNG and JPEG reference-image uploads', () => {
    const request = (contentType: string) => ({
      projectId: 'project_one',
      fileName: 'drawing.png',
      contentType,
      kind: 'reference-image'
    });
    expect(parseCreateUploadSessionRequest(request('image/png')).kind).toBe(
      'reference-image'
    );
    expect(
      parseCreateUploadSessionRequest(request('image/jpeg')).contentType
    ).toBe('image/jpeg');
    expect(() =>
      parseCreateUploadSessionRequest(request('image/svg+xml'))
    ).toThrow(/Reference image contentType/);
    expect(isAcceptableReferenceImageArtifact('image/png', 10)).toBe(true);
    expect(isAcceptableReferenceImageArtifact('image/png', 0)).toBe(false);
    expect(
      isAcceptableReferenceImageArtifact(
        'image/jpeg',
        MAX_REFERENCE_IMAGE_BYTES + 1
      )
    ).toBe(false);
    expect(isAcceptableReferenceImageArtifact('text/html', 10)).toBe(false);
  });
});

describe('reference-image measures', () => {
  it('scales by two points and a known distance', () => {
    // 100 px apart on a 400 px picture, known to be 25 mm: 100 mm wide.
    expect(
      calibratedReferenceImageWidth(
        { pixelWidth: 400 },
        { x: 10, y: 10 },
        { x: 70, y: 90 },
        25
      )
    ).toBeCloseTo(100, 12);
    expect(
      calibratedReferenceImageWidth(
        { pixelWidth: 400 },
        { x: 10, y: 10 },
        { x: 10, y: 10 },
        25
      )
    ).toBeNull();
    expect(
      calibratedReferenceImageWidth(
        { pixelWidth: 400 },
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        -5
      )
    ).toBeNull();
    expect(referenceImageHeight(image({ width: 80 }))).toBe(40);
  });

  it('normalizes turns and recognizes PNG and JPEG by content', () => {
    expect(normalizedReferenceImageRotation(180)).toBe(180);
    expect(normalizedReferenceImageRotation(-180)).toBe(180);
    expect(normalizedReferenceImageRotation(370)).toBe(10);
    expect(normalizedReferenceImageRotation(-190)).toBe(170);
    expect(
      sniffReferenceImageType(
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
      )
    ).toBe('image/png');
    expect(sniffReferenceImageType(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe(
      'image/jpeg'
    );
    expect(
      sniffReferenceImageType(new TextEncoder().encode('<svg></svg>'))
    ).toBeNull();
  });

  it('reads the declared pixel size from PNG and JPEG headers without decoding', () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    png.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    png.set([0, 0, 0x40, 0, 0, 0, 0x20, 0], 16);
    expect(referenceImageHeaderSize(png)).toEqual({
      width: 16_384,
      height: 8_192
    });
    // A truncated or out-of-order PNG declares nothing.
    expect(referenceImageHeaderSize(png.slice(0, 20))).toBeNull();
    const notIhdr = png.slice();
    notIhdr[12] = 0x69;
    expect(referenceImageHeaderSize(notIhdr)).toBeNull();
    // JPEG: SOI, an APP0 segment to skip, fill bytes, then a progressive
    // start-of-frame (SOF2) giving height 300 and width 500.
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xff,
      0xc2, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0xf4, 0x03
    ]);
    expect(referenceImageHeaderSize(jpeg)).toEqual({ width: 500, height: 300 });
    // A Huffman table (0xC4) is not a frame header; scan data before a frame
    // header, a broken marker or a truncated segment declares nothing.
    expect(
      referenceImageHeaderSize(
        new Uint8Array([0xff, 0xd8, 0xff, 0xc4, 0x00, 0x02, 0xff, 0xda])
      )
    ).toBeNull();
    expect(
      referenceImageHeaderSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))
    ).toBeNull();
    expect(
      referenceImageHeaderSize(
        new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0x12])
      )
    ).toBeNull();
    expect(
      referenceImageHeaderSize(new TextEncoder().encode('<svg></svg>'))
    ).toBeNull();
  });
});

describe('reference-image archives', () => {
  const local = 'artifact_local_one' as ArtifactId;

  function placedLocally(): CommandManager {
    const manager = new CommandManager(boxDocument());
    manager.execute(
      commandFactories.addReferenceImage({
        image: image({ artifactId: local })
      })
    );
    manager.execute(
      commandFactories.updateReferenceImage({ imageId, width: 40 })
    );
    return manager;
  }

  it('lists a device-only picture and archives it into every copy of its record', async () => {
    const manager = placedLocally();
    expect(listLocalOnlyImportSources(manager.document)).toEqual([
      {
        featureId: null,
        sourceName: 'Bracket drawing',
        checksumSha256: checksum,
        logicalBytes: 1234,
        kind: 'reference-image',
        contentType: 'image/png'
      }
    ]);
    const uploads: { kind: string; contentType: string; fileName: string }[] =
      [];
    const result = await archiveLocalOnlyImportSources({
      document: manager.document,
      loadSourceBytes: async (sum) =>
        sum === checksum ? new Uint8Array(1234) : null,
      archive: async (input) => {
        uploads.push(input);
        return 'artifact_cloud';
      },
      applyArtifactId(featureId, artifactId, source) {
        manager.archiveSource(featureId, artifactId, source);
        return true;
      }
    });
    expect(result).toEqual({
      archived: ['Bracket drawing'],
      missing: [],
      failed: []
    });
    expect(uploads).toEqual([
      expect.objectContaining({
        kind: 'reference-image',
        contentType: 'image/png',
        fileName: 'Bracket drawing.png'
      })
    ]);
    // The section, its undo snapshots and its insert command all name the
    // archive, so undo can never bring back a device-only id.
    expect(listLocalOnlyImportSources(manager.document)).toEqual([]);
    expect(JSON.stringify(manager.document)).not.toContain(local);
    expect(manager.document.referenceImages!.images[0]!.artifactId).toBe(
      'artifact_cloud'
    );
    manager.undo();
    manager.undo();
    manager.redo();
    expect(manager.document.referenceImages!.images[0]!.artifactId).toBe(
      'artifact_cloud'
    );
    // And it never touched the image's placement.
    manager.redo();
    expect(manager.document.referenceImages!.images[0]!.width).toBe(40);
  });

  it('carries an archive acknowledged during a save into edits made meanwhile', () => {
    const before = placedLocally();
    const acknowledged = new CommandManager(before.document);
    acknowledged.archiveSource(null, 'artifact_cloud', {
      kind: 'reference-image',
      checksumSha256: checksum,
      logicalBytes: 1234
    });
    before.execute(
      commandFactories.updateReferenceImage({ imageId, opacity: 0.9 })
    );
    const merged = applyAccountSourceArchives(
      before.document,
      acknowledged.document
    );
    expect(merged.referenceImages!.images[0]).toMatchObject({
      artifactId: 'artifact_cloud',
      opacity: 0.9
    });
  });

  it("publishes an account copy's pictures into the copy before it is reported made", async () => {
    const source = new CommandManager(boxDocument());
    source.execute(
      commandFactories.addReferenceImage({
        image: image({ artifactId: 'artifact_source' as ArtifactId })
      })
    );
    const copy = {
      ...duplicateProjectDocument(
        source.document,
        'Bracket (copy)',
        toUserId('test')
      ),
      version: 3
    };
    const archived: { kind: string; contentType: string }[] = [];
    const saves: { document: ProjectDocument; expectedVersion: number }[] = [];
    const published = await publishCopyPictures(copy, 3, {
      loadSourceBytes: async () => new Uint8Array(1234),
      archive: async (input) => {
        archived.push(input);
        return 'artifact_copy';
      },
      save: async (document, expectedVersion) => {
        saves.push({ document, expectedVersion });
        return { version: 4, updatedAt: '2026-10-20T00:00:00.000Z' };
      }
    });
    expect(archived).toEqual([
      expect.objectContaining({
        kind: 'reference-image',
        contentType: 'image/png'
      })
    ]);
    // Stored over the version the account created, with no device-local id
    // and no derived projection.
    expect(saves).toHaveLength(1);
    expect(saves[0]!.expectedVersion).toBe(3);
    expect(JSON.stringify(saves[0]!.document)).not.toContain('artifact_local_');
    expect(saves[0]!.document.derived.bodyRepresentations).toEqual({});
    expect(published.document.version).toBe(4);
    expect(published.document.referenceImages!.images[0]!.artifactId).toBe(
      'artifact_copy'
    );
    expect(published.result.archived).toEqual(['Bracket drawing']);
    // A copy without pictures is left alone; a missing picture is reported
    // and keeps its local id for the copy's next save.
    const plain = duplicateProjectDocument(boxDocument(), 'Box', toUserId('t'));
    const untouched = await publishCopyPictures(plain, 1, {
      loadSourceBytes: async () => null,
      archive: async () => 'never',
      save: async () => {
        throw new Error('not saved');
      }
    });
    expect(untouched.document).toBe(plain);
    const missing = await publishCopyPictures(copy, 3, {
      loadSourceBytes: async () => null,
      archive: async () => 'never',
      save: async () => {
        throw new Error('not saved');
      }
    });
    expect(missing.result.missing).toEqual(['Bracket drawing']);
    expect(missing.document).toBe(copy);
  });

  it('gives a duplicate its own device-local picture id, cached first', async () => {
    const source = new CommandManager(boxDocument());
    source.execute(
      commandFactories.addReferenceImage({
        image: image({ artifactId: 'artifact_source' as ArtifactId })
      })
    );
    const copy = duplicateProjectDocument(
      source.document,
      'Bracket (copy)',
      toUserId('test')
    );
    // The copy never depends on the source project's artifact.
    expect(JSON.stringify(copy)).not.toContain('artifact_source');
    expect(copy.referenceImages!.images[0]!.artifactId).toBe(
      `artifact_local_${checksum}`
    );
    expect(listLocalOnlyImportSources(copy)).toHaveLength(1);
    // Its bytes are made local before the copy is built; a damaged picture
    // refuses the copy rather than leaving it a placeholder.
    const loaded: string[] = [];
    await cacheCopyPictures(
      source.document,
      async (sum) => {
        loaded.push(sum);
        return new Uint8Array(1234);
      },
      async () => checksum
    );
    expect(loaded).toEqual([checksum]);
    await expect(
      cacheCopyPictures(
        source.document,
        async () => new Uint8Array(1234),
        async () => 'b'.repeat(64)
      )
    ).rejects.toThrow(/failed its integrity check/);
    // A picture deleted before copying lives only in undo history, which a
    // copy drops: it is not fetched, and cannot block the copy.
    source.execute(commandFactories.deleteReferenceImage({ imageId }));
    const fetched: string[] = [];
    await cacheCopyPictures(
      source.document,
      async (sum) => {
        fetched.push(sum);
        return null;
      },
      async () => checksum
    );
    expect(fetched).toEqual([]);
    expect(
      duplicateProjectDocument(source.document, 'Copy', toUserId('test'))
        .referenceImages
    ).toBeUndefined();
  });
});
