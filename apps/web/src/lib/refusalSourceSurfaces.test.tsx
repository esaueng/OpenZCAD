/**
 * Issue #3309, review of #3314: every surface that shows a refused resize
 * of an imported wall names the way out that exists for it.
 *
 * - A held drag's preview and rest check word the refusal as release does,
 *   and keep the diagnostic whole, so Save reproduction still matches the
 *   rest check's capture.
 * - A reopened project's saved warnings arrive without a record; History
 *   and Diagnostics read the resize's record back from its words and the
 *   stored edit, where one edit is unambiguously named.
 * - Two edits that refuse in the same words keep their own records.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  importStepBody
} from '@openzcad/document-core';
import {
  requireExactDerivedState,
  toUserId,
  type BodyId,
  type DirectEditOperation,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { FeatureHistoryPanel } from '../components/FeatureHistoryPanel';
import { useRefusalHarvest } from '../hooks/useRefusalHarvest';
import { directEditVerdict } from './directEditVerdict';
import { splitRefusal } from './featureValidation';
import { offsetPreviewRejection } from './interaction/offsetPreview';
import { CHANGE_IN_SOURCE_FILE } from './refusalLanguage';
import { documentResizeRecords } from './refusalSource';
import { workspaceDiagnostics } from './workspaceDiagnostics';

const user = toUserId('user_refusal_surfaces');
const NAME = 'Resize Cylinder';
const IN_HISTORY = 'Change the size on the original shape in History instead.';
const BOUNDARY =
  "This wall meets another curved face along a curve, such as where a tee's branch joins its run. Resizing can't follow that curve yet.";
const SUPPORT =
  "This part of the wall ends on curved faces instead of flat ones, which resizing can't follow yet. A wall stored as two half faces ends this way.";
const PARTIAL =
  "This hole's wall doesn't end in full circles, which resizing can't follow yet.";

const BOUNDARY_TEXT =
  'offset: move-face does not support face Id(1) (cylinder): partial-wall boundaries must be lines and circles';
const SUPPORT_TEXT =
  'offset: move-face does not support face Id(3) (cylinder): partial-wall supports must be planar';
const PARTIAL_TEXT =
  'offset: move-face does not support face Id(2) (cylinder): partial-cylinder resize currently requires an outward wall with radial planar sides';

/** The pinned kernel's words for each cause, with the cause's own sentence. */
const CAUSES: ReadonlyArray<[string, string, string]> = [
  ['partial_reversed_wall', PARTIAL_TEXT, PARTIAL],
  ['wall_boundary_curve', BOUNDARY_TEXT, BOUNDARY],
  ['wall_support_surface', SUPPORT_TEXT, SUPPORT]
];

function resizeOf(
  producer: FeatureId,
  lineageName: string,
  hash = 101
): DirectEditOperation {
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
  } as DirectEditOperation;
}

/** An imported tee and a cylinder a feature made, in one document. */
function scene() {
  const imported = importStepBody(createProjectDocument('Tee', user, 'mm'), {
    name: 'Tee',
    artifactId: 'artifact_tee',
    sourceName: 'tee.step',
    stepText: 'ISO-10303-21;'
  });
  const teeFeature = imported.document.featureOrder.at(-1)!;
  const document = addPrimitiveFeature(imported.document, {
    name: 'Cylinder',
    primitiveKind: 'cylinder',
    dimensions: { radius: 10, height: 60 }
  });
  return {
    document,
    tee: {
      bodyId: imported.bodyId,
      operation: resizeOf(teeFeature, 'import.step.face.a29b6f79')
    },
    rod: {
      bodyId: document.bodyOrder.at(-1)!,
      operation: resizeOf(
        document.featureOrder.at(-1)!,
        'primitive.cylinder.face.side',
        7
      )
    }
  };
}

/** A resize of `target`'s wall, and the document it leaves. */
function resize(
  base: ProjectDocument,
  target: { bodyId: BodyId; operation: DirectEditOperation },
  name = NAME
) {
  const command = commandFactories.directEditBody({
    name,
    targetBodyId: target.bodyId,
    operation: target.operation
  });
  const featureId = (command.payload as { ids: { featureId: FeatureId } }).ids
    .featureId;
  return { command, featureId, document: command.apply(base) };
}

function refusal(
  featureId: FeatureId,
  reason: string,
  text: string,
  name = NAME
): FeatureWarning {
  return {
    featureId,
    featureName: name,
    message: `Feature "${name}": ${text}`,
    kind: 'build-failed',
    kernelRefusal: {
      family: 'direct-edit',
      category: 'unsupported',
      code: 'unsupported_move_face',
      reason
    }
  };
}

describe('a held resize of an imported wall', () => {
  it('is worded as release words it, and its Save reproduction matches the rest check', async () => {
    const { document: base, tee } = scene();
    const edit = resize(base, tee);
    const warning = refusal(
      edit.featureId,
      'wall_boundary_curve',
      BOUNDARY_TEXT
    );
    const derived = {
      ...requireExactDerivedState(base.derived),
      warnings: [warning.message],
      featureWarnings: [warning]
    };
    // The drag's preview and rest check judge the candidate they built.
    const held = offsetPreviewRejection({
      label: NAME,
      bodyId: tee.bodyId,
      command: edit.command,
      document: edit.document,
      derived,
      documentMoved: false
    });
    const released = directEditVerdict({
      command: edit.command,
      targetBodyId: tee.bodyId,
      derived,
      base,
      documentMoved: false
    });
    expect(held?.message).toBe(`${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`);
    expect(held?.message).toBe(released?.message);
    expect(held?.detail).toBe(BOUNDARY_TEXT);
    // Without its candidate the check cannot know the source.
    expect(
      offsetPreviewRejection({
        label: NAME,
        bodyId: tee.bodyId,
        command: edit.command,
        derived,
        documentMoved: false
      })?.message
    ).toBe(`${BOUNDARY} ${IN_HISTORY}`);

    // The rest check's rebuild is the one the harvester captures.
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document: base,
        currentDocument: () => base,
        warnings: [],
        rebuild: vi.fn(async () => derived),
        track: vi.fn()
      })
    );
    await act(async () => {
      await result.current.syncCandidate(edit.document);
    });
    // Reported whole, the refusal finds its capture; split again from its
    // sentence, it lost the kernel words the capture is matched on.
    expect(result.current.captureFor('operation', held)).not.toBeNull();
    expect(
      result.current.captureFor('operation', {
        ...splitRefusal(held!.message),
        ...(held?.culprit ? { culprit: held.culprit } : {})
      })
    ).toBeNull();
  });
});

describe('a reopened project’s saved resize refusal', () => {
  /** The committed edit with only its saved warning, as reopening has it. */
  function reopened(
    target: 'tee' | 'rod',
    text: string,
    names: readonly string[] = [NAME]
  ) {
    const built = scene();
    let document = built.document;
    let featureId: FeatureId | undefined;
    for (const name of names) {
      const edit = resize(document, built[target], name);
      document = edit.document;
      featureId ??= edit.featureId;
    }
    const message = `Feature "${NAME}": ${text}`;
    document = {
      ...document,
      derived: { ...document.derived, warnings: [message] }
    };
    return { document, featureId: featureId!, message };
  }

  function historyCard(document: ProjectDocument, featureId: FeatureId) {
    const node = Object.values(document.nodes).find(
      (entry) => entry.kind === 'feature' && entry.featureId === featureId
    )!;
    const view = render(
      <FeatureHistoryPanel
        document={document}
        selectedId={node.id}
        failure={null}
        onSelect={vi.fn()}
        onDismissFailure={vi.fn()}
      />
    );
    const text =
      screen.getByRole('region', { name: 'History details' }).textContent ?? '';
    view.unmount();
    return text;
  }

  it.each(CAUSES)(
    'names the import for an imported wall (%s), in Diagnostics and History',
    (_reason, text, cause) => {
      const { document, featureId, message } = reopened('tee', text);
      const [row] = workspaceDiagnostics(
        document,
        undefined,
        [message],
        undefined
      );
      expect(row).toMatchObject({
        featureName: NAME,
        message: `${cause} ${CHANGE_IN_SOURCE_FILE}`,
        detail: text
      });
      expect(historyCard(document, featureId)).toContain(
        `${cause} ${CHANGE_IN_SOURCE_FILE}`
      );
    }
  );

  it.each(CAUSES)(
    'keeps the History route for a wall a feature made (%s)',
    (_reason, text, cause) => {
      const { document, featureId, message } = reopened('rod', text);
      const [row] = workspaceDiagnostics(
        document,
        undefined,
        [message],
        undefined
      );
      expect(row?.message).toBe(`${cause} ${IN_HISTORY}`);
      expect(historyCard(document, featureId)).toContain(
        `${cause} ${IN_HISTORY}`
      );
    }
  );

  it('guesses nothing when two steps share the name', () => {
    const { document, message } = reopened('tee', BOUNDARY_TEXT, [NAME, NAME]);
    expect(documentResizeRecords(document, [message])).toEqual([]);
    const [row] = workspaceDiagnostics(
      document,
      undefined,
      [message],
      undefined
    );
    // The untyped wording: the cause, and no way out.
    expect(row?.message).toBe(BOUNDARY);
  });

  it('guesses nothing when the stored pick has no source to follow', () => {
    const built = scene();
    const { faceReference: _dropped, ...bare } = built.tee.operation as Extract<
      DirectEditOperation,
      { kind: 'resize-cylindrical-face' }
    >;
    const edit = resize(built.document, {
      bodyId: built.tee.bodyId,
      operation: bare
    });
    const message = `Feature "${NAME}": ${PARTIAL_TEXT}`;
    expect(documentResizeRecords(edit.document, [message])).toEqual([]);
    expect(
      workspaceDiagnostics(edit.document, undefined, [message], undefined)[0]
        ?.message
    ).toBe(`${PARTIAL} ${IN_HISTORY}`);
  });

  it('reads no other warning', () => {
    const { document } = reopened('tee', BOUNDARY_TEXT);
    expect(
      documentResizeRecords(document, [
        `Feature "${NAME}": The exact kernel failed.`
      ])
    ).toEqual([]);
  });
});

describe('the same refusal from an imported and a parametric edit', () => {
  function both(order: 'imported-first' | 'feature-first') {
    const built = scene();
    const first = resize(
      built.document,
      order === 'imported-first' ? built.tee : built.rod
    );
    const second = resize(
      first.document,
      order === 'imported-first' ? built.rod : built.tee
    );
    const records = [first, second].map((edit) =>
      refusal(edit.featureId, 'wall_boundary_curve', BOUNDARY_TEXT)
    );
    // One sentence, twice: the same name and the same kernel words.
    expect(records[0]!.message).toBe(records[1]!.message);
    return workspaceDiagnostics(
      second.document,
      undefined,
      records.map((record) => record.message),
      records
    ).map((row) => row.message);
  }

  it('gives each occurrence its own record, in order', () => {
    expect(both('imported-first')).toEqual([
      `${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`,
      `${BOUNDARY} ${IN_HISTORY}`
    ]);
    expect(both('feature-first')).toEqual([
      `${BOUNDARY} ${IN_HISTORY}`,
      `${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`
    ]);
  });
});
