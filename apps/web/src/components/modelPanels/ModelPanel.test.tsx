import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useRef } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  type BodyId,
  type BodyRepresentation,
  type FeatureNode,
  type FeatureId,
  type ParameterNode,
  type ProjectCheckpoint
} from '@openzcad/shared';
import {
  createProjectDocument,
  createSavedRevision,
  setParameter
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import {
  loadLocalSaveState,
  saveLocalSaveStates
} from '../../lib/localProjectStore';
import type { PanelId } from '../../lib/panelLayout';
import type { PatchSource } from './modelPanelProps';
import { geometryContentKey } from '../../worker/exactRebuildCache';
import type * as ExactRebuildCacheModule from '../../worker/exactRebuildCache';
import {
  historySettledFor,
  ModelPanel,
  type ModelPanelProps
} from './ModelPanel';
import { PINNED_HINT, TEMPORARY_HINT, type PanelControls } from './PanelFrame';
import { HistoryTextHost } from './HistoryTextHost';
import {
  useHistoryFind,
  useHistoryText,
  useObjectsView,
  type HistorySettled
} from './panelViews';

// Counts the content keys History's held verdict works out (see
// `historySettledFor`), and otherwise computes them as before.
vi.mock('../../worker/exactRebuildCache', async (importOriginal) => {
  const actual = await importOriginal<typeof ExactRebuildCacheModule>();
  return { ...actual, geometryContentKey: vi.fn(actual.geometryContentKey) };
});

function feature(
  index: number,
  overrides: Partial<FeatureNode> = {}
): FeatureNode {
  return {
    id: `node-${index}`,
    kind: 'feature',
    name: `Feature ${index}`,
    featureId: `feature-${index}` as FeatureId,
    featureKind: 'extrude',
    data: { featureKind: 'extrude' },
    ...overrides
  } as unknown as FeatureNode;
}

/** A document at `version` whose geometry content reads `width`. */
function widthRevision(
  base: ProjectDocument,
  width: string,
  version: number
): ProjectDocument {
  return {
    ...setParameter(base, {
      name: 'width',
      expression: width,
      quantity: 'length'
    }),
    version
  };
}

function controls(overrides: Partial<PanelControls> = {}): PanelControls {
  return {
    placement: 'docked',
    status: 'docked',
    onPin: vi.fn(),
    onUnpin: vi.fn(),
    onClose: vi.fn(),
    onUse: vi.fn(),
    ...overrides
  };
}

type PanelSource = Omit<ModelPanelProps, 'id' | 'controls' | 'views'>;

function source(overrides: Partial<PanelSource> = {}): PanelSource {
  return {
    parameters: [],
    parameterValues: {},
    features: [feature(1), feature(2), feature(3)],
    representations: {},
    selectedFeatureNodeId: null,
    selectedSketchProfileId: null,
    selectedBodyIds: [],
    hiddenBodyIds: new Set(),
    hiddenSketchIds: new Set(),
    warnings: [],
    checkpoints: [],
    documentVersion: 1,
    restorableCheckpointIds: new Set(),
    onSelectFeature: vi.fn(),
    onSelectBody: vi.fn(),
    onToggleBodyVisibility: vi.fn(),
    onToggleSketchVisibility: vi.fn(),
    onFeatureContextMenu: vi.fn(),
    onToggleFeatureSuppression: vi.fn(),
    onRollbackAfterFeature: vi.fn(),
    onResumeHistory: vi.fn(),
    units: 'mm',
    onSetParameter: vi.fn(),
    onViewActivityLog: vi.fn(),
    onDeleteParameter: vi.fn(),
    onRenameParameter: vi.fn().mockReturnValue(null),
    onExposeParameter: vi.fn(),
    onDescribeParameter: vi.fn(),
    exposedParameterNames: new Set(),
    onReorderFeature: vi.fn(),
    onRestoreCheckpoint: vi.fn(),
    onBranchCheckpoint: vi.fn(),
    ...overrides
  };
}

/** Panels side by side, as a docked column draws them. */
function Panels({
  ids,
  props,
  frame
}: {
  ids: readonly PanelId[];
  props: PanelSource;
  frame: PanelControls;
}) {
  const views = {
    objects: useObjectsView(),
    historyFind: useHistoryFind(),
    historyText: useHistoryText(),
    historySettled: useRef<HistorySettled | null>(null)
  };
  return (
    <>
      {ids.map((id) => (
        <ModelPanel
          key={id}
          id={id}
          controls={frame}
          views={views}
          {...props}
        />
      ))}
      <HistoryTextHost view={views.historyText} document={props.document} />
    </>
  );
}

function renderPanels(
  ids: readonly PanelId[],
  overrides: Partial<PanelSource> = {},
  frame: PanelControls = controls()
) {
  const props = source(overrides);
  const result = render(<Panels ids={ids} props={props} frame={frame} />);
  return {
    ...result,
    props,
    frame,
    rerender: (next: Partial<PanelSource>) =>
      result.rerender(
        <Panels ids={ids} props={{ ...props, ...next }} frame={frame} />
      )
  };
}

describe('ModelPanel', () => {
  it('hides local saves during navigation and reads late saved points when the view resumes', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const original = createProjectDocument(
      'Leaving project',
      toUserId('owner')
    );
    const saved = createSavedRevision(original, 'Before navigation');
    const sidebar = renderPanels(['revisions'], {
      projectId: original.projectId,
      checkpoints: original.checkpoints
    });
    try {
      await act(async () => {
        await saveLocalSaveStates([saved]);
      });
      await screen.findByRole('button', { name: 'Restore Before navigation' });
      sidebar.rerender({ projectId: undefined });
      expect(screen.queryByText('Before navigation')).not.toBeInTheDocument();
      await act(async () => {
        await saveLocalSaveStates([
          createSavedRevision(original, 'Completed after navigation')
        ]);
      });
      expect(
        screen.queryByText('Completed after navigation')
      ).not.toBeInTheDocument();
      sidebar.rerender({});
      await screen.findByRole('button', { name: 'Restore Before navigation' });
      await screen.findByRole('button', {
        name: 'Restore Completed after navigation'
      });
      expect(sidebar.props.checkpoints).toEqual(original.checkpoints);
    } finally {
      sidebar.unmount();
    }
  });

  it('shows device-only saved states after commit and reopen without adding them to the document', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const original = createProjectDocument(
      'Private local state',
      toUserId('owner')
    );
    const saved = createSavedRevision(original, 'Device-only milestone');
    const point = saved.checkpoints.at(-1)!;
    const first = renderPanels(['revisions'], {
      projectId: original.projectId,
      checkpoints: original.checkpoints,
      documentVersion: point.documentVersion
    });
    try {
      expect(
        screen.queryByText('Device-only milestone')
      ).not.toBeInTheDocument();
      await act(async () => {
        await saveLocalSaveStates([saved]);
      });
      const restore = await screen.findByRole('button', {
        name: 'Restore Device-only milestone'
      });
      // Its details, opened from the row, say where it is stored.
      await userEvent.click(
        screen.getByRole('button', { name: 'Device-only milestone' })
      );
      expect(restore.closest('.revision-row')).toHaveTextContent(
        /Stored on this device/
      );
      await userEvent.click(restore);
      expect(first.props.onRestoreCheckpoint).toHaveBeenCalledExactlyOnceWith(
        point
      );
      expect(first.props.checkpoints).toEqual(original.checkpoints);
      expect(
        (await loadLocalSaveState(original.projectId, point.checkpointId))
          ?.nodes
      ).toEqual(original.nodes);
      first.unmount();
      const reopened = renderPanels(['revisions'], first.props);
      try {
        await screen.findByRole('button', {
          name: 'Restore Device-only milestone'
        });
        const other = createProjectDocument('Other project', toUserId('owner'));
        reopened.rerender({
          projectId: other.projectId,
          checkpoints: other.checkpoints
        });
        expect(
          screen.queryByText('Device-only milestone')
        ).not.toBeInTheDocument();
        await act(async () => {
          await saveLocalSaveStates([
            createSavedRevision(other, 'Other device state')
          ]);
        });
        await screen.findByRole('button', {
          name: 'Restore Other device state'
        });
        expect(
          screen.queryByText('Device-only milestone')
        ).not.toBeInTheDocument();
      } finally {
        reopened.unmount();
      }
    } finally {
      first.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the consumed-source disclosure inside a list item', async () => {
    const body = {
      bodyId: 'body-1',
      name: 'Original',
      consumed: true
    } as unknown as BodyRepresentation;
    renderPanels(['bodies'], { representations: { 'body-1': body } });
    const list = screen.getByRole('list', { name: 'Objects' });
    expect(
      [...list.children].every(
        (child) => child.getAttribute('role') === 'listitem'
      )
    ).toBe(true);
    const disclosure = screen.getByRole('button', { name: '1 source body' });
    await userEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('button', { name: 'Original' })
    ).toBeInTheDocument();
  });
  /**
   * U11: a Boolean's edit lists its consumed inputs as rows to pick back.
   * The committed model has them consumed, so a row action (a visibility
   * parameter's hide, isolate, rename, colour, drag) must not reach them:
   * hiding one wrote its toggle parameter, undoably, past Escape.
   */
  it('offers only the pick on rows a command lists to pick from', async () => {
    const block = {
      bodyId: 'body-block',
      name: 'Block',
      consumed: false
    } as unknown as BodyRepresentation;
    const spare = {
      bodyId: 'body-spare',
      name: 'Spare',
      consumed: false
    } as unknown as BodyRepresentation;
    const { props } = renderPanels(['bodies'], {
      representations: { [block.bodyId]: block, [spare.bodyId]: spare },
      onIsolateBody: vi.fn(),
      onRenameBody: vi.fn(),
      onPreviewBodyAppearance: vi.fn(),
      onCommitBodyAppearance: vi.fn(),
      pickOnlyBodyIds: new Set([block.bodyId])
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    const row = (name: string) =>
      within(
        list
          .getAllByRole('listitem')
          .find((item) => within(item).queryByRole('button', { name }))!
      );
    expect(row('Block').getAllByRole('button')).toHaveLength(1);
    expect(
      row('Block').queryByRole('button', { name: /Hide body/ })
    ).toBeNull();
    expect(
      row('Block').getByRole('button', { name: 'Block' })
    ).not.toHaveAttribute('aria-keyshortcuts');
    // A live row keeps its actions.
    expect(
      row('Spare').getByRole('button', { name: 'Hide body Spare' })
    ).toBeVisible();
    expect(
      row('Spare').getByRole('button', { name: 'Isolate body Spare' })
    ).toBeVisible();
    // The pick still goes through.
    await userEvent.click(row('Block').getByRole('button', { name: 'Block' }));
    expect(props.onSelectBody).toHaveBeenCalledExactlyOnceWith(
      block.bodyId,
      false
    );
    expect(props.onToggleBodyVisibility).not.toHaveBeenCalled();
  });

  // Follow-up to #2780: closing and reopening History while a live preview
  // was pending (a refused drag frame held on screen) remounted the panel
  // and emptied the warnings it held, so they stayed blank until the
  // preview ended.
  it("keeps History's settled warnings through a remount during a live preview", () => {
    const failing = feature(2);
    failing.bodyId = 'body-missing' as FeatureNode['bodyId'];
    const frame = controls();
    const settled = source({ features: [feature(1), failing, feature(3)] });
    const previewing = {
      ...settled,
      geometryPending: true,
      geometryPendingShown: false,
      previewPending: true
    };
    const chip = { name: /^1 step needs repair\./ };
    const flagged = () =>
      screen.getByText('Feature 2').closest('.feature-row') as HTMLElement;
    const { rerender } = render(
      <Panels ids={['history']} props={settled} frame={frame} />
    );
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    rerender(<Panels ids={['history']} props={previewing} frame={frame} />);
    // History closed and opened again while the preview is still up.
    rerender(<Panels ids={[]} props={previewing} frame={frame} />);
    expect(screen.queryByRole('button', chip)).toBeNull();
    rerender(<Panels ids={['history']} props={previewing} frame={frame} />);
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    // The settled result decides once the preview ends: here the step built.
    rerender(
      <Panels
        ids={['history']}
        props={{ ...settled, features: [feature(1), feature(2), feature(3)] }}
        frame={frame}
      />
    );
    expect(
      screen.queryByRole('button', { name: /need(s)? repair/ })
    ).toBeNull();
    expect(flagged()).not.toHaveTextContent(/repair/);
  });

  // Review of the follow-up: the held warnings were scoped to the project
  // alone, and only History writes them. Fixed while History was closed (an
  // undo), a step kept its old warning through the next live preview.
  it("drops History's settled warnings for a revision rebuilt while it was closed", () => {
    const failing = feature(2);
    failing.bodyId = 'body-missing' as FeatureNode['bodyId'];
    const frame = controls();
    const broken = source({
      features: [feature(1), failing, feature(3)],
      documentVersion: 4
    });
    const chip = { name: /^1 step needs repair\./ };
    const flagged = () =>
      screen.getByText('Feature 2').closest('.feature-row') as HTMLElement;
    const { rerender } = render(
      <Panels ids={['history']} props={broken} frame={frame} />
    );
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    rerender(<Panels ids={[]} props={broken} frame={frame} />);
    // Undone while History is closed: the rebuild of the new revision
    // settles healthy, then a face drag's preview starts on it.
    const healthy = source({ documentVersion: 5 });
    rerender(<Panels ids={[]} props={healthy} frame={frame} />);
    const previewing = {
      ...healthy,
      geometryPending: true,
      geometryPendingShown: false,
      previewPending: true
    };
    rerender(<Panels ids={[]} props={previewing} frame={frame} />);
    rerender(<Panels ids={['history']} props={previewing} frame={frame} />);
    expect(
      screen.queryByRole('button', { name: /need(s)? repair/ })
    ).toBeNull();
    expect(flagged()).not.toHaveTextContent(/repair/);
  });

  // Re-check of the follow-up: keyed by version alone, the held warnings
  // outlived a document replaced at the same version. Taking the cloud copy
  // of a same-version conflict, one that repairs the step, while History
  // was closed brought the old warning back through the next live preview.
  it("drops History's settled warnings for a same-version replacement rebuilt while it was closed", () => {
    const failing = feature(2);
    failing.bodyId = 'body-missing' as FeatureNode['bodyId'];
    const frame = controls();
    const base = createProjectDocument('Bracket', toUserId('owner'));
    const broken = source({
      features: [feature(1), failing, feature(3)],
      documentVersion: 4,
      document: widthRevision(base, '40 mm', 4),
      representations: {}
    });
    const pending = {
      geometryPending: true,
      geometryPendingShown: false,
      previewPending: true
    };
    const chip = { name: /^1 step needs repair\./ };
    const flagged = () =>
      screen.getByText('Feature 2').closest('.feature-row') as HTMLElement;
    const { rerender } = render(
      <Panels ids={['history']} props={broken} frame={frame} />
    );
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    // A save's echo keeps the revision and its rebuild: through a remount
    // during a live preview its warning stays (#2780).
    const echo = { ...broken, ...pending };
    rerender(<Panels ids={[]} props={echo} frame={frame} />);
    rerender(<Panels ids={['history']} props={echo} frame={frame} />);
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    // History closed; the cloud copy taken at the same version, and its
    // rebuild settles healthy. A face drag's preview then starts on it.
    rerender(<Panels ids={[]} props={broken} frame={frame} />);
    const cloud = source({
      documentVersion: 4,
      document: widthRevision(base, '50 mm', 4),
      representations: {}
    });
    rerender(<Panels ids={[]} props={cloud} frame={frame} />);
    const previewing = { ...cloud, ...pending };
    rerender(<Panels ids={[]} props={previewing} frame={frame} />);
    rerender(<Panels ids={['history']} props={previewing} frame={frame} />);
    expect(
      screen.queryByRole('button', { name: /need(s)? repair/ })
    ).toBeNull();
    expect(flagged()).not.toHaveTextContent(/repair/);
  });

  // Re-check of the follow-up: keyed by the body map's identity, the held
  // warnings were dropped when a committed face offset's draft display mesh
  // was refined during the next face drag. The refinement installs a new
  // body map at the same version for the same model, so the chip went blank
  // while the preview was still pending, and stayed blank through a remount.
  it("keeps History's settled warnings when a draft display mesh is refined during a live preview", () => {
    const failing = feature(2);
    failing.bodyId = 'body-missing' as FeatureNode['bodyId'];
    const frame = controls();
    const committed = widthRevision(
      createProjectDocument('Bracket', toUserId('owner')),
      '40 mm',
      4
    );
    const settled = source({
      features: [feature(1), failing, feature(3)],
      documentVersion: 4,
      document: committed,
      representations: committed.derived.bodyRepresentations
    });
    const previewing = {
      ...settled,
      geometryPending: true,
      geometryPendingShown: false,
      previewPending: true
    };
    const chip = { name: /^1 step needs repair\./ };
    const flagged = () =>
      screen.getByText('Feature 2').closest('.feature-row') as HTMLElement;
    const { rerender } = render(
      <Panels ids={['history']} props={settled} frame={frame} />
    );
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    rerender(<Panels ids={['history']} props={previewing} frame={frame} />);
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    // The drag goes quiet and the worker's full-quality display of the
    // committed draft lands (`display-refined`): the same revision and
    // model, a new document and body map.
    const refinedDocument: ProjectDocument = {
      ...committed,
      derived: { ...committed.derived, bodyRepresentations: {} }
    };
    const refined = {
      ...previewing,
      document: refinedDocument,
      representations: refinedDocument.derived.bodyRepresentations
    };
    rerender(<Panels ids={['history']} props={refined} frame={frame} />);
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    // History closed and opened again while the preview is still up.
    rerender(<Panels ids={[]} props={refined} frame={frame} />);
    rerender(<Panels ids={['history']} props={refined} frame={frame} />);
    expect(screen.getByRole('button', chip)).toBeInTheDocument();
    expect(flagged()).toHaveTextContent(/needs repair/);
    // The settled result decides once the preview ends: here the step built.
    rerender(
      <Panels
        ids={['history']}
        props={{
          ...settled,
          document: refinedDocument,
          representations: refinedDocument.derived.bodyRepresentations,
          features: [feature(1), feature(2), feature(3)]
        }}
        frame={frame}
      />
    );
    expect(
      screen.queryByRole('button', { name: /need(s)? repair/ })
    ).toBeNull();
    expect(flagged()).not.toHaveTextContent(/repair/);
  });

  // Re-check of the refinement fix: the first same-version refinement
  // worked out two full content keys on the UI thread, about 120 ms for a
  // 20,000-node sketch import, in the middle of the face drag it protects.
  // Documents that share every authored field are the same model unhashed.
  it("keeps History's settled verdict through a refinement without hashing the model", () => {
    const keyed = vi.mocked(geometryContentKey);
    const base = createProjectDocument('Bracket', toUserId('owner'));
    const committed = widthRevision(base, '40 mm', 4);
    const holder: { current: HistorySettled | null } = { current: null };
    const settled = historySettledFor(
      holder,
      committed.projectId,
      4,
      committed
    );
    keyed.mockClear();
    // `display-refined`, committed through `attachDerivedState`: the same
    // authored document with a new body map.
    const refined: ProjectDocument = {
      ...committed,
      derived: { ...committed.derived, bodyRepresentations: {} }
    };
    expect(historySettledFor(holder, committed.projectId, 4, refined)).toBe(
      settled
    );
    // And refined again, from the document it now holds.
    const again: ProjectDocument = {
      ...refined,
      derived: { ...refined.derived }
    };
    expect(historySettledFor(holder, committed.projectId, 4, again)).toBe(
      settled
    );
    expect(keyed).not.toHaveBeenCalled();
    // A copy rebuilt from elsewhere (a save's echo) is compared by content,
    // and keeps the verdict when it is the same model.
    const echo = structuredClone(again);
    expect(historySettledFor(holder, committed.projectId, 4, echo)).toBe(
      settled
    );
    expect(keyed).toHaveBeenCalled();
    // A same-version replacement with other content starts afresh.
    const cloud = widthRevision(base, '50 mm', 4);
    expect(historySettledFor(holder, committed.projectId, 4, cloud)).not.toBe(
      settled
    );
  });

  // Re-check of the fast path: equal field counts are not equal fields. A
  // copy that drops an own `undefined` field and adds another shares every
  // remaining value, and was taken for the same model without hashing.
  it('hashes a same-version copy whose own fields differ, even at the same count', () => {
    const keyed = vi.mocked(geometryContentKey);
    const base = createProjectDocument('Bracket', toUserId('owner'));
    const committed = widthRevision(base, '40 mm', 4);
    const {
      printClearance: _clearance,
      editHistory: _history,
      ...rest
    } = committed;
    const held = { ...rest, editHistory: undefined } as ProjectDocument;
    const swapped = { ...rest, printClearance: 0.2 } as ProjectDocument;
    expect(Object.keys(swapped)).toHaveLength(Object.keys(held).length);
    const holder: { current: HistorySettled | null } = { current: null };
    historySettledFor(holder, committed.projectId, 4, held);
    keyed.mockClear();
    historySettledFor(holder, committed.projectId, 4, swapped);
    expect(keyed).toHaveBeenCalled();
  });

  it('says Objects details are preparing in its header, not above its rows (#1598)', () => {
    const { container, rerender } = renderPanels(['bodies'], {
      geometryPending: true,
      geometryPendingShown: true
    });
    const status = screen.getByText('Preparing…');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveAccessibleName('Preparing model details…');
    // The header's fixed row: nothing joins the list, so no row moves.
    expect(status.closest('.model-panel-header')).not.toBeNull();
    expect(container.querySelector('.feature-list [role="status"]')).toBeNull();
    rerender({ geometryPending: true, geometryPendingShown: false });
    expect(screen.queryByText('Preparing…')).toBeNull();
    rerender({ geometryPending: false, geometryPendingShown: false });
    expect(screen.queryByText('Preparing…')).toBeNull();
  });

  it('gives the empty Objects message list-item semantics', () => {
    renderPanels(['bodies']);
    expect(
      screen.getByText(
        'No objects yet. Create a body or sketch to get started.'
      )
    ).toHaveAttribute('role', 'listitem');
  });

  it('lists bodies and sketches once, counts both types, and filters without changing selection', async () => {
    const body = {
      bodyId: 'body-1',
      name: 'Plate',
      consumed: false
    } as unknown as BodyRepresentation;
    const sketch = feature(1, {
      name: 'Outline',
      featureKind: 'sketch',
      data: { featureKind: 'sketch', sketchId: 'sketch-1' }
    } as Partial<FeatureNode>);
    const { props } = renderPanels(['bodies'], {
      features: [
        sketch,
        feature(2, { bodyId: body.bodyId }),
        feature(3, { bodyId: body.bodyId })
      ],
      representations: { [body.bodyId]: body },
      selectedBodyIds: [body.bodyId]
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    expect(screen.getByRole('heading', { name: 'Objects 2' })).toBeVisible();
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    expect(list.getByRole('button', { name: 'Plate' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    const filter = screen.getByRole('combobox', {
      name: 'Filter objects by type'
    });
    await userEvent.selectOptions(filter, 'sketches');
    expect(
      list.queryByRole('button', { name: 'Plate' })
    ).not.toBeInTheDocument();
    await userEvent.click(list.getByRole('button', { name: 'Outline' }));
    expect(props.onSelectFeature).toHaveBeenCalledExactlyOnceWith(sketch.id);
    await userEvent.selectOptions(filter, 'bodies');
    expect(
      list.queryByRole('button', { name: 'Outline' })
    ).not.toBeInTheDocument();
    expect(list.getByRole('button', { name: 'Plate' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await userEvent.click(list.getByRole('button', { name: 'Plate' }));
    expect(props.onSelectBody).toHaveBeenCalledExactlyOnceWith(
      body.bodyId,
      false
    );
    await userEvent.selectOptions(filter, 'all');
    expect(list.getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows sketches without body geometry and uses their own visibility and selected state', async () => {
    const sketch = feature(1, {
      name: 'Profile',
      featureKind: 'sketch',
      data: { featureKind: 'sketch', sketchId: 'sketch-1' }
    } as Partial<FeatureNode>);
    const sidebar = renderPanels(['bodies'], {
      features: [sketch],
      selectedFeatureNodeId: sketch.id,
      hiddenSketchIds: new Set(['sketch-1'])
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    expect(list.getByRole('button', { name: 'Profile' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(list.queryByText(/No objects yet/)).not.toBeInTheDocument();
    await userEvent.click(
      list.getByRole('button', { name: 'Show sketch Profile' })
    );
    expect(
      sidebar.props.onToggleSketchVisibility
    ).toHaveBeenCalledExactlyOnceWith('sketch-1');
    expect(sidebar.props.onToggleBodyVisibility).not.toHaveBeenCalled();
    sidebar.rerender({ hiddenSketchIds: new Set() });
    await userEvent.click(
      list.getByRole('button', { name: 'Hide sketch Profile' })
    );
    expect(sidebar.props.onToggleSketchVisibility).toHaveBeenCalledTimes(2);
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Filter objects by type' }),
      'bodies'
    );
    expect(
      list.getByText('No bodies yet. Create a primitive or extrude a sketch.')
    ).toHaveAttribute('role', 'listitem');
  });

  it('finds objects by name without changing selection or the full list (ZC-126)', async () => {
    const sketches = ['Base profile', 'Rib outline', 'Base pocket'].map(
      (name, index) =>
        feature(index + 1, {
          name,
          featureKind: 'sketch',
          data: { featureKind: 'sketch', sketchId: `sketch-${index + 1}` }
        } as Partial<FeatureNode>)
    );
    renderPanels(['bodies'], {
      features: sketches,
      selectedSketchProfileId: 'sketch-2'
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    const field = screen.getByRole('searchbox', {
      name: 'Find an object by name'
    });
    const names = () =>
      list
        .getAllByRole('button', { pressed: undefined })
        .filter((button) => button.classList.contains('body-row-main'))
        .map((button) => button.textContent);
    expect(names()).toEqual(['Base profile', 'Rib outline', 'Base pocket']);
    await userEvent.type(field, 'base');
    expect(names()).toEqual(['Base profile', 'Base pocket']);
    await userEvent.clear(field);
    await userEvent.type(field, 'nothing');
    expect(list.getByText('No objects match “nothing”.')).toBeInTheDocument();
    // Escape clears the search and restores exactly the same rows, with the
    // selection untouched.
    await userEvent.type(field, '{Escape}');
    expect(field).toHaveValue('');
    expect(names()).toEqual(['Base profile', 'Rib outline', 'Base pocket']);
    expect(list.getByRole('button', { name: 'Rib outline' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('keeps its search and Find field through a move that remounts it', async () => {
    const sketches = ['Base profile', 'Rib outline'].map((name, index) =>
      feature(index + 1, {
        name,
        featureKind: 'sketch',
        data: { featureKind: 'sketch', sketchId: `sketch-${index + 1}` }
      } as Partial<FeatureNode>)
    );
    const props = source({ features: sketches });
    // A move between the dock and the phone lane draws the panel under a
    // different parent; only its hoisted view state carries across.
    function Moving({ inLane }: { inLane: boolean }) {
      const views = {
        objects: useObjectsView(),
        historyFind: useHistoryFind(),
        historyText: useHistoryText(),
        historySettled: useRef<HistorySettled | null>(null)
      };
      const panels = (['bodies', 'history'] as const).map((id) => (
        <ModelPanel
          key={id}
          id={id}
          controls={controls()}
          views={views}
          {...props}
        />
      ));
      return inLane ? <section>{panels}</section> : <div>{panels}</div>;
    }
    const { rerender } = render(<Moving inLane={false} />);
    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Find an object by name' }),
      'rib'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Find a step' }));
    rerender(<Moving inLane />);
    expect(
      screen.getByRole('searchbox', { name: 'Find an object by name' })
    ).toHaveValue('rib');
    expect(
      screen.getByRole('searchbox', { name: 'Find a step' })
    ).toBeInTheDocument();
  });

  it('keeps every body in the parameter toggle editor while an object search is active', async () => {
    // Objects and Parameters open side by side, each with its own state.
    const bodies = ['Plate', 'Spacer'].map(
      (name, index) =>
        ({
          bodyId: `body-${index + 1}`,
          name,
          consumed: false
        }) as unknown as BodyRepresentation
    );
    renderPanels(['bodies', 'parameters'], {
      features: [
        feature(1, { bodyId: 'body-1' as BodyId }),
        feature(2, { bodyId: 'body-2' as BodyId })
      ],
      representations: { 'body-1': bodies[0]!, 'body-2': bodies[1]! },
      onConfigureToggle: vi.fn()
    });
    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Find an object by name' }),
      'plate'
    );
    fireEvent.change(screen.getByLabelText('New parameter type'), {
      target: { value: 'toggle' }
    });
    const editor = within(
      screen.getByRole('group', { name: 'Show these bodies when on' })
    );
    expect(editor.getByLabelText('Plate')).toBeInTheDocument();
    expect(editor.getByLabelText('Spacer')).toBeInTheDocument();
  });

  it('tracks viewport sketch selection independently of the selected history feature', () => {
    const sketches = [1, 2].map((index) =>
      feature(index, {
        name: `Profile ${index}`,
        featureKind: 'sketch',
        data: { featureKind: 'sketch', sketchId: `sketch-${index}` }
      } as Partial<FeatureNode>)
    );
    const sidebar = renderPanels(['bodies'], {
      features: sketches,
      selectedSketchProfileId: 'sketch-2'
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    expect(list.getByRole('button', { name: 'Profile 1' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    const selected = list.getByRole('button', { name: 'Profile 2' });
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(selected.closest('.object-row')).toHaveClass('selected');
    sidebar.rerender({ selectedSketchProfileId: null });
    expect(selected).toHaveAttribute('aria-pressed', 'false');
    expect(selected.closest('.object-row')).not.toHaveClass('selected');
  });

  it('keeps source bodies out of the sketch filter and restores their disclosure state', async () => {
    renderPanels(['bodies'], {
      representations: {
        source: {
          bodyId: 'source',
          name: 'Source',
          consumed: true
        } as unknown as BodyRepresentation
      }
    });
    await userEvent.click(
      screen.getByRole('button', { name: '1 source body' })
    );
    const filter = screen.getByRole('combobox', {
      name: 'Filter objects by type'
    });
    await userEvent.selectOptions(filter, 'sketches');
    expect(
      screen.queryByRole('button', { name: 'Source' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '1 source body' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('No sketches yet. Start a sketch on a plane or face.')
    ).toBeInTheDocument();
    await userEvent.selectOptions(filter, 'all');
    expect(screen.getByRole('button', { name: 'Source' })).toBeInTheDocument();
  });
  it('heads each panel with its title and count, as a region named after it', () => {
    renderPanels(['history', 'parameters', 'revisions', 'diagnostics']);
    const history = screen.getByRole('region', { name: 'History' });
    expect(
      within(history).getByRole('heading', { name: 'History 3' })
    ).toBeVisible();
    // No count reads as no number at all, not "0".
    expect(screen.getByRole('heading', { name: 'Parameters' })).toBeVisible();
    // Revisions and Diagnostics open empty from the rail and say so.
    expect(
      within(screen.getByRole('region', { name: 'Revisions' })).getByText(
        /No save points yet/
      )
    ).toBeVisible();
    expect(screen.getByText('No warnings in this model.')).toBeVisible();
  });

  it('opens the history as text from the History header (L15)', async () => {
    const user = userEvent.setup();
    const document = createProjectDocument('Text', toUserId('owner'));
    renderPanels(['history'], { document });
    const region = within(screen.getByRole('region', { name: 'History' }));
    const toggle = region.getByRole('button', { name: 'History as text' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    const dialog = await screen.findByRole('dialog', {
      name: 'History as text'
    });
    expect(
      within(dialog).getByLabelText<HTMLTextAreaElement>(/History text/).value
    ).toMatch(/^openzcad history 1/);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByRole('dialog', { name: 'History as text' })
    ).toBeNull();
  });

  it('keeps History as text open with its edit when the History panel remounts', async () => {
    const user = userEvent.setup();
    const document = createProjectDocument('Text', toUserId('owner'));
    const props = source({ document });
    const onApply = vi.fn(async () => false);
    // The dock and the phone lane each mount their own History panel, so
    // crossing the phone breakpoint unmounts one and mounts the other.
    function Workspace({ phone }: { phone: boolean }) {
      const views = {
        objects: useObjectsView(),
        historyFind: useHistoryFind(),
        historyText: useHistoryText(),
        historySettled: useRef<HistorySettled | null>(null)
      };
      const panel = (
        <ModelPanel
          id="history"
          controls={controls()}
          views={views}
          {...props}
        />
      );
      return (
        <>
          {phone ? (
            <section key="lane">{panel}</section>
          ) : (
            <div key="dock">{panel}</div>
          )}
          <HistoryTextHost
            view={views.historyText}
            document={document}
            onApply={onApply}
          />
        </>
      );
    }
    const { rerender } = render(<Workspace phone={false} />);
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>(/History text/);
    await user.type(field, '# kept');
    const edited = field.value;
    expect(edited).toMatch(/# kept$/);

    for (const phone of [true, false]) {
      rerender(<Workspace phone={phone} />);
      const dialog = screen.getByRole('dialog', { name: 'History as text' });
      expect(
        within(dialog).getByLabelText<HTMLTextAreaElement>(/History text/).value
      ).toBe(edited);
      expect(
        within(dialog).getByRole('button', { name: 'Revert' })
      ).toBeEnabled();
      // The modal leaves the panel behind it inert.
      expect(
        screen.getByRole('button', { name: 'History as text', hidden: true })
      ).toHaveAttribute('aria-pressed', 'true');
    }

    // Closed and opened again, the edit is still there to apply.
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByRole('dialog', { name: 'History as text' })
    ).toBeNull();
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    expect(
      (await screen.findByLabelText<HTMLTextAreaElement>(/History text/)).value
    ).toBe(edited);
  });

  /**
   * The workspace's History panel in the dock or, at phone width, the lane,
   * with History as text drawn once beside them, as App draws it.
   */
  function TextWorkspace({
    phone,
    document,
    onApply
  }: {
    phone: boolean;
    document: ProjectDocument;
    onApply(proposal: CadPatchProposal, source: PatchSource): Promise<boolean>;
  }) {
    const views = {
      objects: useObjectsView(),
      historyFind: useHistoryFind(),
      historyText: useHistoryText(),
      historySettled: useRef<HistorySettled | null>(null)
    };
    const panel = (
      <ModelPanel
        id="history"
        controls={controls()}
        views={views}
        {...source({ document })}
      />
    );
    return (
      <>
        {phone ? (
          <section key="lane">{panel}</section>
        ) : (
          <div key="dock">{panel}</div>
        )}
        <HistoryTextHost
          view={views.historyText}
          document={document}
          onApply={onApply}
        />
      </>
    );
  }

  function widthDocument(width: string) {
    return setParameter(createProjectDocument('Text', toUserId('owner')), {
      name: 'width',
      expression: width,
      quantity: 'length'
    });
  }

  it('shows an Apply still running when History as text is opened again', async () => {
    const user = userEvent.setup();
    const document = widthDocument('40 mm');
    let finish!: (applied: boolean) => void;
    const onApply = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    render(
      <TextWorkspace phone={false} document={document} onApply={onApply} />
    );
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>(/History text/);
    const edited = field.value.replace('`40 mm`', '`45 mm`');
    fireEvent.change(field, { target: { value: edited } });
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledTimes(1);

    // Escape during the slow exact check, then open the text again.
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'History as text' })
    ).toBeNull();
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    const reopened =
      await screen.findByLabelText<HTMLTextAreaElement>(/History text/);
    // Still applying: the text cannot take edits the commit would then
    // clear, and Apply cannot start twice.
    expect(reopened.value).toBe(edited);
    expect(reopened).toHaveAttribute('readonly');
    const dialog = screen.getByRole('dialog', { name: 'History as text' });
    expect(
      within(dialog).getByRole('button', { name: 'Apply' })
    ).toBeDisabled();
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Checking against exact geometry…'
    );

    await act(async () => finish(true));
    expect(reopened).not.toHaveAttribute('readonly');
  });

  it('refuses a kept History as text edit once another copy of the model is adopted', async () => {
    const user = userEvent.setup();
    const document = widthDocument('40 mm');
    const onApply = vi.fn(async () => true);
    const { rerender } = render(
      <TextWorkspace phone={false} document={document} onApply={onApply} />
    );
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    const field =
      await screen.findByLabelText<HTMLTextAreaElement>(/History text/);
    const edited = `${field.value}# kept\n`;
    fireEvent.change(field, { target: { value: edited } });
    await user.click(screen.getByRole('button', { name: 'Close' }));

    // A sync conflict resolved by taking the cloud copy: same project and
    // version number, another value for the parameter.
    const cloud = {
      ...widthDocument('55 mm'),
      projectId: document.projectId,
      version: document.version
    };
    rerender(
      <TextWorkspace phone={false} document={cloud} onApply={onApply} />
    );
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'History as text'
    });
    expect(
      within(dialog).getByLabelText<HTMLTextAreaElement>(/History text/).value
    ).toBe(edited);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'The model changed since this draft was started'
    );
    expect(
      within(dialog).getByRole('button', { name: 'Apply' })
    ).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('returns focus to the History as text toggle of the layout now shown', async () => {
    const user = userEvent.setup();
    const document = widthDocument('40 mm');
    const onApply = vi.fn(async () => false);
    const { rerender } = render(
      <TextWorkspace phone={false} document={document} onApply={onApply} />
    );
    await user.click(screen.getByRole('button', { name: 'History as text' }));
    await screen.findByLabelText(/History text/);
    // The desktop toggle that opened the dialog unmounts with the dock.
    rerender(<TextWorkspace phone document={document} onApply={onApply} />);
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'History as text' })
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'History as text' })
    ).toHaveFocus();
  });

  it('offers no history text without a document', () => {
    renderPanels(['history']);
    expect(
      screen.queryByRole('button', { name: 'History as text' })
    ).toBeNull();
  });

  it('offers Pin and Close in the header, and no Pop out or fold', async () => {
    const user = userEvent.setup();
    const frame = controls();
    renderPanels(['history'], {}, frame);
    const region = within(screen.getByRole('region', { name: 'History' }));
    const pin = region.getByRole('button', { name: 'Pin History' });
    // Docked is pinned: the toggle reads pressed and unpins.
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    await user.click(pin);
    expect(frame.onUnpin).toHaveBeenCalledTimes(1);
    expect(frame.onPin).not.toHaveBeenCalled();
    await user.click(region.getByRole('button', { name: 'Close History' }));
    expect(frame.onClose).toHaveBeenCalledTimes(1);
    expect(region.queryByRole('button', { name: /pop out|float/i })).toBeNull();
    // An open panel is fully open: nothing in the header folds it.
    expect(region.queryByRole('button', { expanded: false })).toBeNull();
    expect(region.queryByRole('button', { expanded: true })).toBeNull();
    // The rows are there without any disclosure.
    expect(region.getByText('Feature 2')).toBeVisible();
  });

  it('never unpins a docked panel shown in the phone lane', async () => {
    const frame = controls({ placement: 'phone' });
    renderPanels(['history'], {}, frame);
    const region = within(screen.getByRole('region', { name: 'History' }));
    expect(region.queryByRole('button', { name: 'Pin History' })).toBeNull();
    // U13 owner decision 7: no sentence on the stage.
    expect(region.queryByText('Panels share this space.')).toBeNull();
    expect(frame.onPin).not.toHaveBeenCalled();
    expect(frame.onUnpin).not.toHaveBeenCalled();
  });

  it('says it is temporary once, on its one Pin, with no footer', async () => {
    const user = userEvent.setup();
    const frame = controls({ placement: 'unpinned', status: 'unpinned' });
    renderPanels(['parameters'], {}, frame);
    const section = screen.getByRole('region', { name: 'Parameters' });
    const region = within(section);
    // The notice and its second Pin stood taller than a one-row panel.
    expect(section.querySelector('footer')).toBeNull();
    expect(region.queryByText(/Temporary panel/)).toBeNull();
    expect(region.getAllByRole('button', { name: /^Pin/ })).toHaveLength(1);
    const pin = region.getByRole('button', { name: 'Pin Parameters' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    await user.hover(pin);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Pin Parameters');
    expect(tooltip).toHaveTextContent(TEMPORARY_HINT);
    expect(pin).toHaveAccessibleDescription(new RegExp(TEMPORARY_HINT));
    await user.click(pin);
    expect(frame.onPin).toHaveBeenCalledTimes(1);
    expect(frame.onUnpin).not.toHaveBeenCalled();
  });

  it('says a docked panel is pinned on the same button', async () => {
    const user = userEvent.setup();
    const frame = controls({ placement: 'docked', status: 'docked' });
    renderPanels(['parameters'], {}, frame);
    const region = within(screen.getByRole('region', { name: 'Parameters' }));
    const pin = region.getByRole('button', { name: 'Pin Parameters' });
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    await user.hover(pin);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Unpin Parameters');
    expect(tooltip).toHaveTextContent(PINNED_HINT);
  });

  it('keeps the footer to the unpinned panel', () => {
    renderPanels(['bodies'], {}, controls({ placement: 'phone' }));
    expect(screen.queryByText(/Unpinned —/)).toBeNull();
  });

  it('counts a press or focus inside it as a use', async () => {
    const user = userEvent.setup();
    const frame = controls();
    renderPanels(['history'], {}, frame);
    await user.click(screen.getByText('Feature 2'));
    expect(frame.onUse).toHaveBeenCalled();
  });

  it('returns focus to the Find toggle when Escape closes the field', async () => {
    const user = userEvent.setup();
    renderPanels(['history']);
    const toggle = screen.getByRole('button', { name: 'Find a step' });
    await user.click(toggle);
    const field = screen.getByRole('searchbox', { name: 'Find a step' });
    expect(document.activeElement).toBe(field);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox', { name: 'Find a step' })).toBeNull();
    // The field unmounted with focus in it, which dropped focus on the body.
    expect(document.activeElement).toBe(toggle);
  });

  it("shows the time of today's save points and the date of older ones", () => {
    const today = new Date();
    today.setHours(9, 5, 0, 0);
    const older = new Date(2025, 0, 15, 9, 5);
    const checkpoint = (
      id: string,
      createdAt: Date,
      documentVersion: number
    ): ProjectCheckpoint =>
      ({
        checkpointId: id,
        revisionId: `rev-${id}`,
        documentVersion,
        createdAt: createdAt.toISOString(),
        reason: 'Manual save'
      }) as ProjectCheckpoint;
    const { container } = renderPanels(['revisions'], {
      checkpoints: [checkpoint('a', older, 1), checkpoint('b', today, 2)]
    });
    const times = [...container.querySelectorAll('.revision-time')].map(
      (time) => time.textContent
    );
    // Newest first. Two same-day "Manual save" rows used to read the same.
    expect(times).toEqual([
      today.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: false
      }),
      older.toLocaleDateString()
    ]);
  });

  it('clears a parameter refusal once another parameter change goes through', async () => {
    const user = userEvent.setup();
    const parameter = (name: string, expression: string) =>
      ({
        id: `node_${name}`,
        kind: 'parameter',
        parameterId: `parameter_${name}`,
        name,
        expression,
        value: Number(expression)
      }) as unknown as ParameterNode;
    const onSetParameter = vi.fn(async (name: string) =>
      name === 'w' ? 'Changing w would break Fillet 1.' : null
    );
    const { rerender } = renderPanels(['parameters'], {
      parameters: [parameter('w', '60'), parameter('h', '20')],
      parameterValues: { w: 60, h: 20 },
      onSetParameter
    });
    const width = screen.getByLabelText('Expression for w');
    await user.clear(width);
    await user.type(width, '70{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Changing w would break Fillet 1. No change applied.'
      )
    );
    const height = screen.getByLabelText('Expression for h');
    await user.clear(height);
    await user.type(height, '24{Enter}');
    rerender({
      parameters: [parameter('w', '60'), parameter('h', '24')],
      parameterValues: { w: 60, h: 24 }
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
