/**
 * Issue #3309: a refused cylinder resize names a way out that exists for
 * the face it was asked of. A tee imported from STEP has no feature in
 * History that sizes its walls, so "change the size on the original shape
 * in History" pointed at nothing; a wall a feature made keeps that advice.
 *
 * The Remus causes and kernel sentences below are the pinned kernel's own,
 * taken from resizing each wall of a STEP-imported pipe tee: the outer walls
 * refuse with `wall_boundary_curve`, the bores with `partial_reversed_wall`.
 */
import { describe, expect, it } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  directEditBody,
  importStepBody
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type DirectEditOperation,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { directEditVerdict } from './directEditVerdict';
import {
  CHANGE_IN_SOURCE_FILE,
  plainRefusal,
  plainRefusalSentence,
  type RefusalClassification
} from './refusalLanguage';
import {
  featureWarningsWithSources,
  refusalFaceSource,
  withFeatureRefusalSource,
  withRefusalSource
} from './refusalSource';

const user = toUserId('user_refusal_source');
const IN_HISTORY = 'Change the size on the original shape in History instead.';
const BOUNDARY =
  "This wall meets another curved face along a curve, such as where a tee's branch joins its run. Resizing can't follow that curve yet.";
const SUPPORT =
  "This part of the wall ends on curved faces instead of flat ones, which resizing can't follow yet. A wall stored as two half faces ends this way.";
const PARTIAL =
  "This hole's wall doesn't end in full circles, which resizing can't follow yet.";
const CURVED =
  "This face meets a curved surface that resizing and moving faces can't follow yet.";

const BOUNDARY_TEXT =
  'offset: move-face does not support face Id(1) (cylinder): partial-wall boundaries must be lines and circles';
const SUPPORT_TEXT =
  'offset: move-face does not support face Id(3) (cylinder): partial-wall supports must be planar';
const PARTIAL_TEXT =
  'offset: move-face does not support face Id(2) (cylinder): partial-cylinder resize currently requires an outward wall with radial planar sides';

const typed = (
  reason: string,
  extra: Partial<RefusalClassification> = {}
): RefusalClassification => ({
  category: 'unsupported',
  code: 'unsupported_move_face',
  reason,
  ...extra
});

describe('a refused cylinder resize, by its face source', () => {
  const causes: ReadonlyArray<[string, string, RefusalClassification]> = [
    ['outer wall at a saddle', BOUNDARY, typed('wall_boundary_curve')],
    ['half of a split wall', SUPPORT, typed('wall_support_surface')],
    ['bore', PARTIAL, typed('partial_reversed_wall')],
    [
      'wall beside a sphere',
      CURVED,
      typed('unsupported_neighbor', { neighborSurfaceType: 'sphere' })
    ]
  ];

  it.each(causes)(
    'names the import, not History, for an imported %s',
    (_label, cause, record) => {
      const { message } = plainRefusal(BOUNDARY_TEXT, {
        ...record,
        source: 'imported'
      });
      expect(message).toBe(`${cause} ${CHANGE_IN_SOURCE_FILE}`);
      expect(message).not.toMatch(/History instead/);
    }
  );

  it.each(causes)(
    'keeps the History route for a %s a feature made, or of unknown source',
    (_label, cause, record) => {
      expect(
        plainRefusal(BOUNDARY_TEXT, { ...record, source: 'feature' }).message
      ).toBe(`${cause} ${IN_HISTORY}`);
      expect(plainRefusal(BOUNDARY_TEXT, record).message).toBe(
        `${cause} ${IN_HISTORY}`
      );
    }
  );

  it('keeps the kernel words behind the sentence', () => {
    expect(
      plainRefusal(BOUNDARY_TEXT, {
        ...typed('wall_boundary_curve'),
        source: 'imported'
      })
    ).toEqual({
      message: `${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`,
      detail: BOUNDARY_TEXT,
      category: 'unsupported',
      code: 'unsupported_move_face'
    });
  });

  it('names the cause, and no way out, for the untyped kernel sentences', () => {
    expect(plainRefusal(BOUNDARY_TEXT).message).toBe(BOUNDARY);
    expect(plainRefusal(SUPPORT_TEXT).message).toBe(SUPPORT);
    // Unchanged: the older untyped row keeps its sentence.
    expect(plainRefusal(PARTIAL_TEXT).message).toBe(`${PARTIAL} ${IN_HISTORY}`);
  });

  it('read with the document unit, as the history card reads it', () => {
    expect(
      plainRefusalSentence(
        `Feature "Resize Cylinder": ${PARTIAL_TEXT}`,
        { ...typed('partial_reversed_wall'), source: 'imported' },
        'mm',
        'Resize Cylinder'
      )
    ).toBe(`${PARTIAL} ${CHANGE_IN_SOURCE_FILE}`);
  });
});

/** A face of `producer`'s body, as a resize stores its pick. */
function resizeOf(
  producer: FeatureId,
  hash = 101,
  lineageName = 'import.step.face.a29b6f79'
): Extract<DirectEditOperation, { kind: 'resize-cylindrical-face' }> {
  return {
    kind: 'resize-cylindrical-face',
    faceHash: hash,
    faceReference: {
      kind: 'face',
      producingFeatureId: producer,
      lineageName,
      currentHash: hash,
      witnessVersion: 1,
      witness: { surfaceType: 'cylinder', perimeter: 1, centroid: [0, 0, 0] }
    },
    sourceRadius: 10,
    sourceAxisStart: { x: 0, y: 0, z: 0 },
    sourceAxisEnd: { x: 0, y: 0, z: 60 },
    concavity: 'boss',
    radius: 11
  } as Extract<DirectEditOperation, { kind: 'resize-cylindrical-face' }>;
}

function importedTee(): {
  document: ProjectDocument;
  bodyId: BodyId;
  featureId: FeatureId;
} {
  const { document, bodyId } = importStepBody(
    createProjectDocument('Tee', user, 'mm'),
    {
      name: 'Tee',
      artifactId: 'artifact_tee',
      sourceName: 'tee.step',
      stepText: 'ISO-10303-21;'
    }
  );
  const featureId = document.featureOrder.at(-1)!;
  return { document, bodyId, featureId };
}

function primitiveCylinder() {
  const document = addPrimitiveFeature(createProjectDocument('Rod', user), {
    name: 'Cylinder',
    primitiveKind: 'cylinder',
    dimensions: { radius: 10, height: 60 }
  });
  return {
    document,
    bodyId: document.bodyOrder.at(-1)!,
    featureId: document.featureOrder.at(-1)!
  };
}

describe('refusalFaceSource', () => {
  it('reads an imported file as the face source', () => {
    const tee = importedTee();
    expect(refusalFaceSource(tee.document, resizeOf(tee.featureId))).toBe(
      'imported'
    );
  });

  it('reads a feature as the source of a face a feature made', () => {
    const rod = primitiveCylinder();
    expect(
      refusalFaceSource(
        rod.document,
        resizeOf(rod.featureId, 7, 'primitive.cylinder.face.side')
      )
    ).toBe('feature');
  });

  it('says nothing without a reference the document can follow', () => {
    const tee = importedTee();
    const { faceReference: _dropped, ...bare } = resizeOf(tee.featureId);
    expect(refusalFaceSource(tee.document, bare)).toBeUndefined();
    expect(
      refusalFaceSource(tee.document, resizeOf('feat_gone' as FeatureId))
    ).toBeUndefined();
    expect(refusalFaceSource(tee.document, undefined)).toBeUndefined();
  });

  it('leaves records other than a refused face move as they are', () => {
    const tee = importedTee();
    const other = { category: 'unsupported', code: 'shell_refused' };
    expect(
      withRefusalSource(other, tee.document, resizeOf(tee.featureId))
    ).toBe(other);
    expect(
      withRefusalSource('unsupported', tee.document, resizeOf(tee.featureId))
    ).toBe('unsupported');
  });
});

describe('a refused resize of an imported tee, end to end', () => {
  const record = typed('wall_boundary_curve');
  const message = `Feature "Resize Cylinder": ${BOUNDARY_TEXT}`;

  function refused(base: ProjectDocument, bodyId: BodyId, producer: FeatureId) {
    const command = commandFactories.directEditBody({
      name: 'Resize Cylinder',
      targetBodyId: bodyId,
      operation: resizeOf(producer)
    });
    const featureId = (command.payload as { ids: { featureId: FeatureId } }).ids
      .featureId;
    const warning: FeatureWarning = {
      featureId,
      featureName: 'Resize Cylinder',
      message,
      kind: 'build-failed',
      kernelRefusal: {
        family: 'direct-edit',
        category: 'unsupported',
        code: 'unsupported_move_face',
        reason: 'wall_boundary_curve'
      }
    };
    return { command, warning };
  }

  it('says so at the drag, and in History, Diagnostics and the reproduction match', () => {
    const tee = importedTee();
    const { command, warning } = refused(
      tee.document,
      tee.bodyId,
      tee.featureId
    );
    const verdict = directEditVerdict({
      command,
      targetBodyId: tee.bodyId,
      derived: {
        ...tee.document.derived,
        warnings: [message],
        featureWarnings: [warning]
      },
      base: tee.document,
      documentMoved: false
    });
    expect(verdict?.message).toBe(`${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`);

    // The failed step stays in History, recoverable: its card, Diagnostics
    // and the Save reproduction match read the stored feature the same way.
    const committed = directEditBody(tee.document, {
      name: 'Resize Cylinder',
      targetBodyId: tee.bodyId,
      operation: resizeOf(tee.featureId),
      ids: { featureId: warning.featureId }
    } as Parameters<typeof directEditBody>[1]).document;
    const fromHistory = plainRefusal(
      BOUNDARY_TEXT,
      withFeatureRefusalSource(record, committed, warning.featureId)
    );
    expect(fromHistory.message).toBe(verdict?.message);
    const [sourced] = featureWarningsWithSources(committed, [warning]);
    expect(
      plainRefusal(
        BOUNDARY_TEXT,
        sourced!.kernelRefusal as RefusalClassification
      ).message
    ).toBe(verdict?.message);
  });

  it('keeps the History route for a wall a feature made', () => {
    const rod = primitiveCylinder();
    const { command, warning } = refused(
      rod.document,
      rod.bodyId,
      rod.featureId
    );
    const verdict = directEditVerdict({
      command,
      targetBodyId: rod.bodyId,
      derived: {
        ...rod.document.derived,
        warnings: [message],
        featureWarnings: [warning]
      },
      base: rod.document,
      documentMoved: false
    });
    expect(verdict?.message).toBe(`${BOUNDARY} ${IN_HISTORY}`);
  });

  it('returns the same records when none is a refused face move', () => {
    const tee = importedTee();
    const records: FeatureWarning[] = [
      {
        featureId: tee.featureId,
        featureName: 'Tee',
        message: 'Feature "Tee": advisory.',
        kind: 'advisory'
      }
    ];
    expect(featureWarningsWithSources(tee.document, records)).toBe(records);
  });
});
