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
 * - Two edits that refuse in the same words keep their own records, and
 *   their rows their own React keys.
 * - A second drag folded into the resize before it carries that feature
 *   through the held preview and the rest check, as release and Save do.
 * - A saved warning is read for its refusal, never for its step's name.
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
import { DiagnosticsPanel } from '../components/modelPanels/DiagnosticsPanel';
import { useRefusalHarvest } from '../hooks/useRefusalHarvest';
import { directEditVerdict } from './directEditVerdict';
import { splitRefusal } from './featureValidation';
import {
  cylinderRadiusCommand,
  cylinderRadiusPreviewCandidate
} from './interaction/cylinderRadiusCommand';
import { offsetPreviewRejection } from './interaction/offsetPreview';
import { KERNEL_BUILD } from './kernelBuild';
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

/** History's card for `featureId`'s step, as its text. */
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

  it('reads the refusal after the name, never the name (a step named in the kernel’s words)', () => {
    // A step a person named in the kernel's own words, failing for a reason
    // that has nothing to do with resizing.
    const name = 'QA partial-wall supports must be planar';
    const built = scene();
    const edit = resize(built.document, built.tee, name);
    const unrelated = `Feature "${name}": The exact kernel failed.`;
    const document = {
      ...edit.document,
      derived: { ...edit.document.derived, warnings: [unrelated] }
    };
    expect(documentResizeRecords(document, [unrelated])).toEqual([]);
    const [row] = workspaceDiagnostics(
      document,
      undefined,
      [unrelated],
      undefined
    );
    expect(row?.featureName).toBe(name);
    expect(row?.category).toBeUndefined();
    expect(row?.message).not.toContain(SUPPORT);
    expect(row?.message).not.toContain(CHANGE_IN_SOURCE_FILE);
    // History reads the same body, so the two say the same thing.
    const card = historyCard(document, edit.featureId);
    expect(card).toContain(row!.message);
    expect(card).not.toContain(SUPPORT);

    // The same step refused for that cause is still read, from its body.
    const refused = `Feature "${name}": ${SUPPORT_TEXT}`;
    const resaved = {
      ...edit.document,
      derived: { ...edit.document.derived, warnings: [refused] }
    };
    const [typed] = workspaceDiagnostics(
      resaved,
      undefined,
      [refused],
      undefined
    );
    expect(typed?.message).toBe(`${SUPPORT} ${CHANGE_IN_SOURCE_FILE}`);
    expect(historyCard(resaved, edit.featureId)).toContain(
      `${SUPPORT} ${CHANGE_IN_SOURCE_FILE}`
    );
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

describe('the same refusal twice, as Diagnostics rows', () => {
  it('keys each row apart, so clearing both leaves no stale row', () => {
    const built = scene();
    const first = resize(built.document, built.tee);
    const second = resize(first.document, built.rod);
    const records = [first, second].map((edit) =>
      refusal(edit.featureId, 'wall_boundary_curve', BOUNDARY_TEXT)
    );
    const unrelated = 'Sketch 1 is open.';
    const rows = workspaceDiagnostics(
      second.document,
      undefined,
      [...records.map((record) => record.message), unrelated],
      records
    );
    const keys = rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(rows.length);
    // The first occurrence keeps the warning itself as its key.
    expect(keys[0]).toBe(records[0]!.message);
    expect(keys[2]).toBe(unrelated);

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container, rerender } = render(
        <DiagnosticsPanel warnings={rows} />
      );
      expect(container.querySelectorAll('.diagnostic-row')).toHaveLength(3);
      // Both refusals cleared; the unrelated warning remains.
      rerender(
        <DiagnosticsPanel
          warnings={workspaceDiagnostics(
            second.document,
            undefined,
            [unrelated],
            []
          )}
        />
      );
      const left = container.querySelectorAll('.diagnostic-row');
      expect(left).toHaveLength(1);
      expect(left[0]).toHaveTextContent(unrelated);
      // No duplicate-key complaint from React along the way.
      expect(
        errors.mock.calls.some((call) =>
          call.some((part) => String(part).includes('same key'))
        )
      ).toBe(false);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('a second drag folded into a resize of an imported wall', () => {
  // The held preview runs for every wall. The rest check is scheduled only
  // for a hole (Phase 2 leaves that as it is), so for an outer wall the
  // capture Save reproduces is the release check's rebuild of the same
  // candidate document; for a hole it is the rest check's. Both rebuild
  // through `syncCandidate`, which is what is exercised here.
  it.each(['hole', 'boss'] as const)(
    'carries the amended feature through the held %s drag, as release and Save read it',
    async (concavity) => {
      const built = scene();
      const operation = {
        ...(built.tee.operation as Extract<
          DirectEditOperation,
          { kind: 'resize-cylindrical-face' }
        >),
        concavity
      };
      const prior = resize(built.document, {
        bodyId: built.tee.bodyId,
        operation
      });
      const base = prior.document;
      // The wall the first drag left, held again: same face, at its size.
      const plan = cylinderRadiusCommand(
        base,
        {
          bodyId: built.tee.bodyId,
          hash: 101,
          reference: operation.faceReference,
          radius: 11,
          axisStart: [0, 0, 0],
          axisEnd: [0, 0, 60],
          concavity
        },
        12,
        KERNEL_BUILD.packageVersion
      );
      expect(plan?.edit).toBe('cylindrical-face');
      expect(plan?.command.amends).toBe(prior.featureId);
      // The candidate App's held preview and rest check build.
      const candidate = cylinderRadiusPreviewCandidate(base, plan!, 12, {
        selectionKey: 'held',
        bodyId: built.tee.bodyId
      });
      expect(candidate.amends).toBe(prior.featureId);
      // One history row: the fold rewrote the resize, it added none.
      expect(candidate.document.featureOrder).toEqual(base.featureOrder);

      const warning = refusal(
        prior.featureId,
        'wall_boundary_curve',
        BOUNDARY_TEXT
      );
      const derived = {
        ...requireExactDerivedState(base.derived),
        warnings: [warning.message],
        featureWarnings: [warning]
      };
      // As App's derive for the held preview and the rest check calls it.
      const held = offsetPreviewRejection({
        ...candidate,
        derived,
        documentMoved: false
      });
      const released = directEditVerdict({
        command: candidate.command,
        targetBodyId: built.tee.bodyId,
        derived,
        base,
        documentMoved: false
      });
      expect(held?.message).toBe(`${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`);
      expect(held).toEqual(released);
      // Without the amended feature the held check fell back to the label,
      // which knows no source: an outer wall got the History way out release
      // never offered, and a hole (whose label is not the step's name) no
      // refusal of its own at all.
      const { amends: _amends, ...unamended } = candidate;
      expect(
        offsetPreviewRejection({
          ...unamended,
          derived,
          documentMoved: false
        })?.message
      ).toBe(
        concavity === 'boss'
          ? `${BOUNDARY} ${IN_HISTORY}`
          : 'Direct edit did not produce the selected body.'
      );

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
        await result.current.syncCandidate(candidate.document);
      });
      expect(result.current.captureFor('operation', held)).not.toBeNull();
      expect(result.current.captureFor('operation', released)).not.toBeNull();
    }
  );
});
