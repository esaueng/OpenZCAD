import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  modelBuildFingerprint,
  modelContentHash
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * AS04: what names the model a geometry result is of. A result is out of
 * date when this changes, whatever the document version does.
 */
function box(width: number): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument('Hash', toUserId('user_hash')),
    {
      name: 'Box',
      bodyName: 'Box',
      primitiveKind: 'box',
      dimensions: { width, height: 10, depth: 10 }
    }
  );
}

/** The same model as `document`, with one of the box's dimensions changed. */
function resized(document: ProjectDocument): ProjectDocument {
  const [key, node] = Object.entries(document.nodes).find(
    ([, entry]) =>
      entry.kind === 'feature' && entry.data.featureKind === 'primitive'
  )!;
  if (node.kind !== 'feature' || node.data.featureKind !== 'primitive')
    throw new Error('no primitive');
  return {
    ...document,
    nodes: {
      ...document.nodes,
      [key]: {
        ...node,
        data: {
          ...node.data,
          dimensions: { ...node.data.dimensions, width: 45 }
        }
      }
    }
  };
}

describe('model content hash', () => {
  it('changes with the model, at the same document version', () => {
    const document = box(20);
    const edited = resized(document);
    expect(edited.version).toBe(document.version);
    expect(modelContentHash(edited)).not.toBe(modelContentHash(document));
    // The same content hashes the same, copied or not.
    expect(modelContentHash(structuredClone(document))).toBe(
      modelContentHash(document)
    );
  });

  it('leaves out the version, the history records and derived state', () => {
    const document = box(20);
    expect(
      modelContentHash({
        ...document,
        version: document.version + 7,
        commandLog: [],
        revisions: [],
        checkpoints: [],
        derived: { ...document.derived, meshes: {} }
      } as ProjectDocument)
    ).toBe(modelContentHash(document));
  });

  it('reads a nested field named like one it leaves out', () => {
    const document = box(20);
    const withNested = (version: number): ProjectDocument =>
      ({
        ...document,
        version,
        assets: { nested: { version } }
      }) as unknown as ProjectDocument;
    expect(modelContentHash(withNested(1))).not.toBe(
      modelContentHash(withNested(2))
    );
  });
});

describe('modelBuildFingerprint', () => {
  /** `document` as a build showed its box: `body` over a plain body. */
  const built = (
    document: ProjectDocument,
    body: Partial<BodyRepresentation>
  ): ProjectDocument => {
    const bodyId = document.bodyOrder[0]!;
    return {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [bodyId]: {
            bodyId,
            name: 'Box',
            consumed: false,
            faceCount: 6,
            volume: 1000,
            mesh: {
              kind: 'mesh',
              vertices: new Float32Array(3),
              indices: new Uint32Array(3)
            },
            ...body
          } as BodyRepresentation
        }
      }
    };
  };

  it('tells two builds of one model apart, which the content hash cannot', () => {
    const document = box(10);
    // The same model, rebuilt once a font it waited on has landed.
    const before = built(document, { faceCount: 6, volume: 1000 });
    const after = built(document, { faceCount: 48, volume: 940 });
    expect(modelContentHash(before)).toBe(modelContentHash(after));
    expect(modelBuildFingerprint(before)).not.toBe(
      modelBuildFingerprint(after)
    );
    expect(modelBuildFingerprint(built(document, { consumed: true }))).not.toBe(
      modelBuildFingerprint(before)
    );
  });

  it('ignores what a refinement of the same solids fills in later', () => {
    const document = box(10);
    const coarse = built(document, {});
    const refined = built(document, {
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2])
      }
    });
    expect(modelBuildFingerprint(refined)).toBe(modelBuildFingerprint(coarse));
  });
});
