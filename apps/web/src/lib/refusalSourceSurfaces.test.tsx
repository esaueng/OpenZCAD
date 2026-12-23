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
 * - A saved warning is read for its refusal, never for its step's name:
 *   not even a name holding `": `, which a lead is never cut at.
 * - Attribution is indexed: one read of the document, not one per warning.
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
import { documentResizeRecords, documentWarningLeads } from './refusalSource';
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

describe('a saved warning whose step name holds `": `', () => {
  // The step's name holds the writer's own delimiter, and the kernel's words
  // after it; the refusal is about something else entirely.
  const name = 'QA "note": partial-wall supports must be planar';
  const warning = `Feature "${name}": The exact kernel failed.`;

  function saved(
    document: ProjectDocument,
    warnings: string[]
  ): ProjectDocument {
    return { ...document, derived: { ...document.derived, warnings } };
  }

  it('is read after the whole name, for a resize step and any other step', () => {
    const built = scene();
    const edit = resize(built.document, built.tee, name);
    const other = addPrimitiveFeature(built.document, {
      name,
      primitiveKind: 'box',
      dimensions: { width: 10, depth: 10, height: 10 }
    });
    for (const document of [edit.document, other]) {
      const reopened = saved(document, [warning]);
      expect(documentResizeRecords(reopened, [warning])).toEqual([]);
      const [row] = workspaceDiagnostics(
        reopened,
        undefined,
        [warning],
        undefined
      );
      expect(row?.featureName).toBe(name);
      expect(row?.category).toBeUndefined();
      expect(row?.message).not.toContain(SUPPORT);
      expect(row?.message).not.toContain('partial-wall');
      expect(row?.message).not.toContain(CHANGE_IN_SOURCE_FILE);
    }
    // History reads the same body, so the two say the same thing.
    const reopened = saved(edit.document, [warning]);
    const [row] = workspaceDiagnostics(
      reopened,
      undefined,
      [warning],
      undefined
    );
    const card = historyCard(reopened, edit.featureId);
    expect(card).toContain(row!.message);
    expect(card).not.toContain(SUPPORT);

    // The same step refused for that cause is read, from its body alone.
    const refused = `Feature "${name}": ${SUPPORT_TEXT}`;
    const [typed] = workspaceDiagnostics(
      saved(edit.document, [refused]),
      undefined,
      [refused],
      undefined
    );
    expect(typed).toMatchObject({
      featureName: name,
      message: `${SUPPORT} ${CHANGE_IN_SOURCE_FILE}`,
      detail: SUPPORT_TEXT
    });
  });

  it('guesses nothing when another step’s name fits the same lead', () => {
    const built = scene();
    const edit = resize(built.document, built.tee, name);
    // `QA "note` fits too: its lead would leave the rest of the first name,
    // kernel words and all, as the refusal.
    const shorter = resize(edit.document, built.rod, 'QA "note');
    for (const text of [warning, `Feature "${name}": ${SUPPORT_TEXT}`]) {
      const reopened = saved(shorter.document, [text]);
      expect(documentWarningLeads(reopened, [text]).get(text)).toEqual({
        name: null
      });
      expect(documentResizeRecords(reopened, [text])).toEqual([]);
      const [row] = workspaceDiagnostics(
        reopened,
        undefined,
        [text],
        undefined
      );
      // Neither name is pinned on it, and nothing in it is read as a cause:
      // it is listed as it was saved.
      expect(row).toEqual({ key: text, featureName: null, message: text });
      expect(historyCard(reopened, edit.featureId)).not.toContain(SUPPORT);
    }
  });

  it('keeps the record for each listing of a repeated warning', () => {
    const built = scene();
    const edit = resize(built.document, built.tee, name);
    const refused = `Feature "${name}": ${BOUNDARY_TEXT}`;
    const reopened = saved(edit.document, [refused, refused]);
    const records = documentResizeRecords(reopened, [refused, refused]);
    expect(records.map((record) => record.featureId)).toEqual([
      edit.featureId,
      edit.featureId
    ]);
    const rows = workspaceDiagnostics(
      reopened,
      undefined,
      [refused, refused],
      undefined
    );
    expect(rows.map((row) => row.message)).toEqual([
      `${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`,
      `${BOUNDARY} ${CHANGE_IN_SOURCE_FILE}`
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(2);
  });
});

describe('saved warnings in a long history', () => {
  /**
   * `count` resize edits of the tee's wall and `count` other steps, every
   * feature's name counted as it is read, and the document's nodes counted
   * as they are listed. Counts, not times: a scan of the features for each
   * warning shows as reads that grow with the warnings, on any machine.
   */
  function long(count: number) {
    const built = scene();
    const edit = resize(built.document, built.tee);
    const nodes = Object.values(edit.document.nodes);
    const resizeNode = nodes.find(
      (node) =>
        node.kind === 'feature' && node.data.featureKind === 'direct-edit'
    )!;
    const otherNode = nodes.find(
      (node) => node.kind === 'feature' && node.data.featureKind === 'primitive'
    )!;
    const reads = { names: 0, listings: 0 };
    // A copy reads its name through a counter; `id` gives a new step its
    // own ids, and the document's own steps keep theirs.
    const counted = <T extends object>(node: T, name: string, id?: string) => {
      const copy = id ? { ...node, id, featureId: `feat_${id}` } : { ...node };
      Object.defineProperty(copy, 'name', {
        enumerable: true,
        get: () => {
          reads.names += 1;
          return name;
        }
      });
      return copy;
    };
    const many: Record<string, unknown> = {};
    for (const node of nodes) {
      many[node.id] = node.kind === 'feature' ? counted(node, node.name) : node;
    }
    for (let i = 0; i < count; i += 1) {
      many[`node_edit_${i}`] = counted(
        resizeNode,
        `Edit ${i}`,
        `node_edit_${i}`
      );
      many[`node_other_${i}`] = counted(
        otherNode,
        `Other ${i}`,
        `node_other_${i}`
      );
    }
    const listed = new Proxy(many, {
      ownKeys(target) {
        reads.listings += 1;
        return Reflect.ownKeys(target);
      }
    });
    const document = {
      ...edit.document,
      nodes: listed
    } as unknown as ProjectDocument;
    const features = Object.keys(many).filter(
      (id) => (many[id] as { kind: string }).kind === 'feature'
    ).length;
    reads.names = 0;
    reads.listings = 0;
    return { document, reads, features };
  }

  it.each([20, 200])(
    'reads each name once, not once per warning (%i edits)',
    (count) => {
      const { document, reads, features } = long(count);
      const unrelated = Array.from(
        { length: count },
        (_, i) => `Feature "Other ${i}": The exact kernel failed.`
      );
      const refused = Array.from(
        { length: count },
        (_, i) => `Feature "Edit ${i}": ${SUPPORT_TEXT}`
      );
      const warnings = [...unrelated, ...refused, refused[0]!];
      const records = documentResizeRecords(document, warnings);
      // Every resize refusal, the repeated one twice, and nothing else.
      expect(records).toHaveLength(count + 1);
      expect(records.every((record) => record.kernelRefusal?.reason)).toBe(
        true
      );
      expect(records.at(-1)?.featureId).toBe(records[0]?.featureId);
      // The roster once, and each record's own name: no per-warning scan.
      expect(reads.names).toBeLessThanOrEqual(features + records.length);
      // The nodes listed a fixed number of times (the names, the feature
      // index), however many warnings there are.
      expect(reads.listings).toBeLessThanOrEqual(2);
    }
  );
});
