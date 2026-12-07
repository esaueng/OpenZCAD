import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useContext, useRef, useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  chamferEdges,
  createProjectDocument,
  directEditBody,
  filletEdges,
  listFeaturesInOrder,
  setParameter
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type {
  BodyRepresentation,
  FeatureId,
  FeatureNode,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';
import {
  blockedFailures,
  failedFeatureIds,
  type BlockedFailure
} from '../../lib/featureRepair';
import { HistoryRevealContext } from '../historyReveal';
import {
  HistoryFindToggle,
  HistoryPanel,
  HistoryRepairChip,
  historyCount,
  useHistoryRepair
} from './HistoryPanel';
import { historySettledFor } from './ModelPanel';
import { useHistoryFind, type HistorySettled } from './panelViews';

function feature(index: number): FeatureNode {
  return {
    id: `node-${index}`,
    kind: 'feature',
    name: `Feature ${index}`,
    featureId: `feature-${index}` as FeatureId,
    featureKind: 'extrude',
    data: { featureKind: 'extrude' }
  } as unknown as FeatureNode;
}

function Harness({
  features = [feature(1), feature(2)],
  representations = {},
  ...overrides
}: Partial<Omit<ComponentProps<typeof HistoryPanel>, 'find' | 'repair'>> & {
  blockedFailures?: ReadonlyMap<FeatureId, BlockedFailure>;
}) {
  const find = useHistoryFind();
  const held = useRef<HistorySettled | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const repair = useHistoryRepair({
    features,
    representations,
    failedFeatureIds: overrides.failedFeatureIds,
    blockedFailures: overrides.blockedFailures,
    geometryPending: overrides.geometryPending,
    previewPending: overrides.previewPending,
    document: overrides.document,
    // Held as the workspace holds it (`HistoryFrame`).
    settled: historySettledFor(
      held,
      overrides.document?.projectId,
      overrides.document?.version ?? 0,
      overrides.document
    ).repair
  });
  const select = (id: string) => {
    overrides.onSelectFeature?.(id);
    setSelected((current) => (current === id ? null : id));
  };
  return (
    <>
      <HistoryRepairChip
        repair={repair}
        selectedFeatureNodeId={selected}
        onSelectFeature={select}
      />
      <HistoryFindToggle find={find} />
      <HistoryPanel
        features={features}
        representations={representations}
        selectedFeatureNodeId={selected}
        hiddenBodyIds={new Set()}
        hiddenSketchIds={new Set()}
        parameterValues={{}}
        units="mm"
        onToggleBodyVisibility={vi.fn()}
        onToggleSketchVisibility={vi.fn()}
        onFeatureContextMenu={vi.fn()}
        onToggleFeatureSuppression={vi.fn()}
        onRollbackAfterFeature={vi.fn()}
        onResumeHistory={vi.fn()}
        onReorderFeature={vi.fn()}
        {...overrides}
        onSelectFeature={select}
        find={find}
        repair={repair}
      />
    </>
  );
}

describe('HistoryPanel', () => {
  it('lists the timeline with the details below it', () => {
    render(<Harness historyDetails={<p>Selected step details</p>} />);
    expect(screen.getByText('Feature 1')).toBeInTheDocument();
    expect(screen.getByText('Feature 2')).toBeInTheDocument();
    expect(screen.getByText('Selected step details')).toBeInTheDocument();
  });

  it('marks no row preparing for an uncommitted live preview (#1598)', () => {
    const { container, rerender } = render(
      <Harness geometryPending geometryPendingShown previewPending />
    );
    // A held face preview cannot change history: no spinner joins the
    // rows' tails, so no value is cut short for it.
    expect(container.querySelectorAll('.history-row-spinner')).toHaveLength(0);
    rerender(<Harness geometryPending geometryPendingShown />);
    // Committed geometry still being analysed says so on every row.
    expect(
      container.querySelectorAll('.history-row-spinner').length
    ).toBeGreaterThan(0);
  });

  it('opens Find from the header toggle and hands focus back on Escape', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const toggle = screen.getByRole('button', { name: 'Find a step' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.activeElement).toBe(
      screen.getByRole('searchbox', { name: 'Find a step' })
    );
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox', { name: 'Find a step' })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  // Review of the drag-chrome follow-up: held for the project alone, a
  // verdict settled before an undo made while History was closed flagged
  // the healthy step again through the next live preview.
  // Re-check: a document replaced at the same version (a same-version
  // conflict's cloud copy) starts afresh when its model differs, while a
  // new document of the same model (a draft display mesh refined, a save's
  // echo) keeps the verdict.
  it("keeps History's settled verdict for its revision and model alone", () => {
    const holder: { current: HistorySettled | null } = { current: null };
    const step = 'feature-2' as FeatureId;
    const base = createProjectDocument('Bracket', toUserId('owner'));
    const model = (width: string, version = 4): ProjectDocument => ({
      ...setParameter(base, {
        name: 'width',
        expression: width,
        quantity: 'length'
      }),
      version
    });
    const committed = model('40 mm');
    const hold = (
      projectId: string,
      version: number,
      document: ProjectDocument = committed
    ) => {
      const held = historySettledFor(holder, projectId, version, document);
      held.repair.current = {
        needsRepair: new Set([step]),
        blocked: new Map()
      };
      held.rows.current = new Map([[step, 'root']]);
      return held;
    };
    const empty = (held: HistorySettled) => {
      expect(held.repair.current).toBeNull();
      expect(held.rows.current.size).toBe(0);
    };
    const held = hold('project-a', 4);
    expect(historySettledFor(holder, 'project-a', 4, committed)).toBe(held);
    // The same model with a new body map: a refined draft display mesh.
    const refined: ProjectDocument = {
      ...committed,
      derived: { ...committed.derived, bodyRepresentations: {} }
    };
    expect(historySettledFor(holder, 'project-a', 4, refined)).toBe(held);
    expect(historySettledFor(holder, 'project-a', 4, committed)).toBe(held);
    expect(held.repair.current).not.toBeNull();
    // Another model at the same version: a same-version cloud copy.
    empty(historySettledFor(holder, 'project-a', 4, model('50 mm')));
    hold('project-a', 4);
    empty(historySettledFor(holder, 'project-a', 5, committed));
    hold('project-a', 5);
    empty(historySettledFor(holder, 'project-b', 5, committed));
    expect(holder.current?.projectId).toBe('project-b');
  });

  it('counts features', () => {
    expect(historyCount([])).toBe(0);
    expect(historyCount([feature(1), feature(2), feature(3)])).toBe(3);
  });

  describe('repair chip', () => {
    /**
     * Block → Fillet → Chamfer → Last on one body, and Other → Other chamfer
     * on another. Every body is built, so only the reported failures fail.
     */
    function history() {
      let document: ProjectDocument = addPrimitiveFeature(
        createProjectDocument('Repair chip', toUserId('user_chip')),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 10 }
        }
      );
      let body = document.bodyOrder.at(-1)!;
      for (const name of ['Fillet', 'Chamfer', 'Last']) {
        const modify = name === 'Fillet' ? filletEdges : chamferEdges;
        ({ document, bodyId: body } = modify(document, {
          name,
          targetBodyId: body,
          edgeHashes: [1],
          size: 1
        }));
      }
      document = addPrimitiveFeature(document, {
        name: 'Other',
        primitiveKind: 'box',
        dimensions: { width: 5, height: 5, depth: 5 }
      });
      ({ document } = chamferEdges(document, {
        name: 'Other chamfer',
        targetBodyId: document.bodyOrder.at(-1)!,
        edgeHashes: [1],
        size: 1
      }));
      const features = listFeaturesInOrder(document);
      const representations = Object.fromEntries(
        features
          .filter((node) => node.bodyId)
          .map((node) => [node.bodyId!, {} as BodyRepresentation])
      );
      const id = (name: string) =>
        features.find((node) => node.name === name)!.featureId;
      return { document, features, representations, id };
    }

    it('is absent while nothing needs repair', () => {
      const { document, features, representations } = history();
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={new Set()}
        />
      );
      expect(
        screen.queryByRole('button', { name: /need(s)? repair/ })
      ).toBeNull();
    });

    it('counts the failed steps, names those built on them, and visits first failures first', async () => {
      const user = userEvent.setup();
      const { document, features, representations, id } = history();
      const onSelectFeature = vi.fn<(nodeId: string) => void>();
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          // Other chamfer fails on its own branch: a first failure too.
          failedFeatureIds={
            new Set([id('Chamfer'), id('Fillet'), id('Other chamfer')])
          }
          onSelectFeature={onSelectFeature}
        />
      );
      const chip = screen.getByRole('button', {
        name: '3 steps need repair. Show Fillet'
      });
      // Last built, on Fillet's input: named, not counted.
      expect(chip).toHaveAttribute(
        'title',
        '3 steps need repair. 1 later step built on a failed step. Show Fillet.'
      );
      expect(chip).toHaveTextContent('3need repair');
      const node = (name: string) =>
        features.find((feature) => feature.name === name)!.id;
      await user.click(chip);
      // Fillet and Other chamfer are first failures; Chamfer failed after
      // Fillet, so it comes last although it is earlier in the history.
      await user.click(
        screen.getByRole('button', { name: /^3 steps need repair\. Show/ })
      );
      await user.click(
        screen.getByRole('button', { name: /^3 steps need repair\. Show/ })
      );
      expect(onSelectFeature.mock.calls.map(([nodeId]) => nodeId)).toEqual([
        node('Fillet'),
        node('Other chamfer'),
        node('Chamfer')
      ]);
      // And wraps.
      expect(
        screen.getByRole('button', { name: '3 steps need repair. Show Fillet' })
      ).toBeInTheDocument();
    });

    it('says nothing is broken while geometry is pending with nothing settled', () => {
      const { document, features, representations, id } = history();
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={new Set([id('Fillet')])}
          geometryPending
        />
      );
      expect(
        screen.queryByRole('button', { name: /need(s)? repair/ })
      ).toBeNull();
    });

    // Beta recording, 2026-12: a face drag's preview left geometry pending
    // for seconds, and the chip went with it until the commit.
    it("keeps the last settled count while a live preview's analysis is pending", () => {
      const { document, features, representations, id } = history();
      const shown = (
        failed: ReadonlySet<FeatureId>,
        geometryPending: boolean,
        previewPending = geometryPending
      ) => (
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={failed}
          geometryPending={geometryPending}
          previewPending={previewPending}
        />
      );
      const { rerender } = render(shown(new Set([id('Fillet')]), false));
      const chip = { name: /^1 step needs repair\./ };
      expect(screen.getByRole('button', chip)).toBeInTheDocument();
      rerender(shown(new Set(), true));
      expect(screen.getByRole('button', chip)).toBeInTheDocument();
      // Other pending analysis (a step just added) holds nothing.
      rerender(shown(new Set(), true, false));
      expect(
        screen.queryByRole('button', { name: /need(s)? repair/ })
      ).toBeNull();
      // The new result decides.
      rerender(shown(new Set(), false));
      expect(
        screen.queryByRole('button', { name: /need(s)? repair/ })
      ).toBeNull();
    });

    it('clears a find filter that hides the step it shows', async () => {
      const user = userEvent.setup();
      const { document, features, representations, id } = history();
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(
        (callback) => {
          frames.push(callback);
          return frames.length;
        }
      );
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={new Set([id('Fillet')])}
        />
      );
      await user.click(screen.getByRole('button', { name: 'Find a step' }));
      await user.type(
        screen.getByRole('searchbox', { name: 'Find a step' }),
        'Other'
      );
      expect(screen.queryByText('Fillet')).toBeNull();
      await user.click(
        screen.getByRole('button', { name: '1 step needs repair. Show Fillet' })
      );
      expect(
        screen.queryByRole('searchbox', { name: 'Find a step' })
      ).toBeNull();
      expect(screen.getByText('Fillet')).toBeInTheDocument();
      const scroll = vi.fn();
      (
        screen.getByText('Fillet').closest('.feature-row') as HTMLElement
      ).scrollIntoView = scroll;
      act(() => frames.splice(0).forEach((frame) => frame(0)));
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      vi.restoreAllMocks();
    });
  });

  describe('failures an earlier failure blocks', () => {
    const STALE =
      'A selected face no longer exists. Re-select the face(s) and re-create this feature.';

    /**
     * Block, then in-place face offsets on it: Root is refused, Stale 1 and
     * Stale 2 lose their picks to it, and Own fails for a reason of its own.
     */
    function history() {
      let document = addPrimitiveFeature(
        createProjectDocument('Blocked', toUserId('user_history')),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 10 }
        }
      );
      const block = document.bodyOrder[0]!;
      for (const name of ['Root', 'Stale 1', 'Own', 'Stale 2']) {
        document = directEditBody(document, {
          name,
          targetBodyId: block,
          operation: {
            kind: 'offset-face',
            faceHash: 1234,
            sourceSurfaceType: 'plane',
            sourceArea: 100,
            sourceCenter: { x: 0, y: 0, z: 0 },
            sourceNormal: { x: 0, y: 0, z: 1 },
            offset: -1
          }
        }).document;
      }
      const features = listFeaturesInOrder(document);
      const node = (name: string) =>
        features.find((feature) => feature.name === name)!;
      const warn = (
        name: string,
        reason: string,
        kind: FeatureWarning['kind'] = 'build-failed'
      ): FeatureWarning => ({
        featureId: node(name).featureId,
        featureName: name,
        message: `Feature "${name}": ${reason}`,
        kind
      });
      const warnings = [
        warn('Root', 'The offset would drag a rounded boss.', 'refusal'),
        warn('Stale 1', STALE),
        warn('Own', 'The offset collapses a neighbouring face.'),
        warn('Stale 2', STALE)
      ];
      return {
        document,
        features,
        node,
        representations: { [block]: {} as BodyRepresentation },
        failed: failedFeatureIds(warnings),
        blocked: blockedFailures(document, warnings)
      };
    }

    it('says which step blocks a lost pick, goes to it, and keeps an independent failure its own', async () => {
      const user = userEvent.setup();
      const { document, features, node, representations, failed, blocked } =
        history();
      const onSelectFeature = vi.fn<(nodeId: string) => void>();
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={failed}
          blockedFailures={blocked}
          onSelectFeature={onSelectFeature}
        />
      );
      const row = (name: string) =>
        screen.getByText(name).closest('.feature-row') as HTMLElement;
      // Block is #1, so Root is #2.
      for (const name of ['Stale 1', 'Stale 2']) {
        expect(row(name)).toHaveClass('is-failure-downstream');
        expect(
          row(name).querySelector('.feature-row-main')
        ).toHaveAccessibleName(
          new RegExp(`^${name} needs repair\\s?, blocked by Root \\(#2\\)$`)
        );
        expect(row(name).querySelector('.feature-row-main')).toHaveAttribute(
          'title',
          expect.stringContaining(', blocked by Root (#2): ')
        );
      }
      const badges = screen.getAllByRole('button', {
        name: 'Blocked by Root (#2). Show it'
      });
      expect(badges).toHaveLength(2);
      expect(badges[0]).toHaveTextContent('blocked by #2');
      expect(badges[0]).toHaveClass('history-row-blocked');
      // Own failed for its own reason: no badge, the usual wording.
      expect(row('Own').querySelector('.history-row-blocked')).toBeNull();
      expect(
        row('Own').querySelector('.feature-row-main')
      ).toHaveAccessibleName(/^Own needs repair\s?, after an earlier failure$/);
      expect(row('Root').querySelector('.history-row-blocked')).toBeNull();

      await user.click(badges[1]!);
      expect(onSelectFeature).toHaveBeenLastCalledWith(node('Root').id);

      // The chip leads with the root, then the failure of its own, and
      // leaves the blocked picks for last.
      const chip = screen.getByRole('button', {
        name: /^4 steps need repair\. Show /
      });
      expect(chip).toHaveAttribute(
        'title',
        expect.stringContaining(
          '4 steps need repair. 2 are blocked by an earlier failed step: fix that first.'
        )
      );
      onSelectFeature.mockClear();
      for (let press = 0; press < 4; press += 1) {
        await user.click(
          screen.getByRole('button', { name: /^4 steps need repair\. Show/ })
        );
      }
      expect(onSelectFeature.mock.calls.map(([nodeId]) => nodeId)).toEqual([
        node('Own').id,
        node('Stale 1').id,
        node('Stale 2').id,
        node('Root').id
      ]);
    });

    it('clears a find filter that hides the blocking step, from the badge or the details', async () => {
      const user = userEvent.setup();
      const { document, features, node, representations, failed, blocked } =
        history();
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(
        (callback) => {
          frames.push(callback);
          return frames.length;
        }
      );
      // The details' Show button, as FeatureHistoryPanel draws it: it
      // selects through the workspace and reveals through the list.
      function Details() {
        const reveal = useContext(HistoryRevealContext);
        return (
          <button type="button" onClick={() => reveal?.(node('Root').id)}>
            Show Root (#2)
          </button>
        );
      }
      render(
        <Harness
          document={document}
          features={features}
          representations={representations}
          failedFeatureIds={failed}
          blockedFailures={blocked}
          historyDetails={<Details />}
        />
      );
      const rootRow = () =>
        screen.getByText('Root').closest('.feature-row') as HTMLElement;
      const hideRoot = async () => {
        await user.click(screen.getByRole('button', { name: 'Find a step' }));
        await user.type(
          screen.getByRole('searchbox', { name: 'Find a step' }),
          'Stale'
        );
        expect(screen.queryByText('Root')).toBeNull();
        act(() => frames.splice(0).forEach((frame) => frame(0)));
      };
      const expectRevealed = () => {
        expect(
          screen.queryByRole('searchbox', { name: 'Find a step' })
        ).toBeNull();
        const scroll = vi.fn();
        rootRow().scrollIntoView = scroll;
        act(() => frames.splice(0).forEach((frame) => frame(0)));
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      };

      await hideRoot();
      await user.click(
        screen.getAllByRole('button', {
          name: 'Blocked by Root (#2). Show it'
        })[0]!
      );
      expectRevealed();
      expect(rootRow()).toHaveClass('selected');

      await hideRoot();
      await user.click(screen.getByRole('button', { name: 'Show Root (#2)' }));
      expectRevealed();
      vi.restoreAllMocks();
    });
  });
});
