import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type {
  BodyRepresentation,
  FeatureId,
  FeatureNode,
  ModelPmiAnnotation,
  ModelPmiId
} from '@openzcad/shared';
import { DEFAULT_BODY_COLOR, toUserId } from '@openzcad/shared';
import { createProjectDocument } from '@openzcad/document-core';
import {
  earlierBodyVersionIds,
  modelBodies,
  ObjectsPanel,
  objectCount
} from './ObjectsPanel';
import { useObjectsView } from './panelViews';
import { CompactCommandRowContext } from '../compact/compactSlots';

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

function sketch(index: number, name: string): FeatureNode {
  return feature(index, {
    name,
    featureKind: 'sketch',
    data: { featureKind: 'sketch', sketchId: `sketch-${index}` }
  } as Partial<FeatureNode>);
}

function body(id: string, name: string, consumed = false): BodyRepresentation {
  return { bodyId: id, name, consumed } as unknown as BodyRepresentation;
}

type PanelProps = Omit<ComponentProps<typeof ObjectsPanel>, 'view'>;

function Harness(props: PanelProps) {
  return <ObjectsPanel {...props} view={useObjectsView()} />;
}

function emptyPanelProps(): PanelProps {
  return {
    features: [],
    representations: {},
    parameterValues: {},
    selectedFeatureNodeId: null,
    selectedSketchProfileId: null,
    selectedBodyIds: [],
    hiddenBodyIds: new Set(),
    hiddenSketchIds: new Set(),
    onSelectFeature: vi.fn(),
    onSelectBody: vi.fn(),
    onToggleBodyVisibility: vi.fn(),
    onToggleSketchVisibility: vi.fn()
  };
}

function renderPanel(overrides: Partial<PanelProps> = {}) {
  const props: PanelProps = {
    features: [],
    representations: {},
    parameterValues: {},
    selectedFeatureNodeId: null,
    selectedSketchProfileId: null,
    selectedBodyIds: [],
    hiddenBodyIds: new Set(),
    hiddenSketchIds: new Set(),
    onSelectFeature: vi.fn(),
    onSelectBody: vi.fn(),
    onToggleBodyVisibility: vi.fn(),
    onToggleSketchVisibility: vi.fn(),
    ...overrides
  };
  return { ...render(<Harness {...props} />), props };
}

describe('ObjectsPanel', () => {
  it('isolates result bodies and exposes Exit isolation without changing selection', async () => {
    const user = userEvent.setup();
    const plate = body('body-1', 'Plate');
    const source = body('body-0', 'Source', true);
    const onIsolateBody = vi.fn();
    const { props, rerender } = renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate, [source.bodyId]: source },
      selectedBodyIds: [plate.bodyId],
      onIsolateBody
    });
    const isolate = screen.getByRole('button', { name: 'Isolate body Plate' });
    expect(isolate).toHaveAttribute('aria-pressed', 'false');
    await user.click(isolate);
    expect(onIsolateBody).toHaveBeenCalledWith(plate.bodyId);
    expect(props.onSelectBody).not.toHaveBeenCalled();
    rerender(<Harness {...props} isolatedBodyId={plate.bodyId} />);
    const exit = screen.getByRole('button', {
      name: 'Exit isolation of Plate'
    });
    expect(exit).toHaveAttribute('aria-pressed', 'true');
    await user.click(exit);
    expect(onIsolateBody).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: /1 source body/ }));
    expect(
      screen.queryByRole('button', { name: 'Isolate body Source' })
    ).toBeNull();
  });

  it('opens a menu on a right-click with everything the row can do', async () => {
    const user = userEvent.setup();
    const plate = { ...body('body-1', 'Plate'), color: DEFAULT_BODY_COLOR };
    const { props } = renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate },
      onRenameBody: vi.fn(),
      onIsolateBody: vi.fn(),
      onPreviewBodyAppearance: vi.fn(),
      onCommitBodyAppearance: vi.fn()
    });
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Plate' }));
    const menu = screen.getByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(
          (item) =>
            item.querySelector('.context-menu-label')?.firstChild?.textContent
        )
    ).toEqual(['Rename', 'Color and opacity…', 'Isolate', 'Hide']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Hide' }));
    expect(props.onToggleBodyVisibility).toHaveBeenCalledWith(plate.bodyId);
    expect(props.onSelectBody).not.toHaveBeenCalled();
  });

  it('gives a finger one More button in place of the hover icons', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }));
    try {
      const plate = body('body-1', 'Plate');
      const onIsolateBody = vi.fn();
      renderPanel({
        features: [feature(1, { bodyId: plate.bodyId })],
        representations: { [plate.bodyId]: plate },
        onIsolateBody
      });
      expect(
        screen.queryByRole('button', { name: 'Isolate body Plate' })
      ).toBeNull();
      await user.click(
        screen.getByRole('button', { name: 'More actions for Plate' })
      );
      await user.click(screen.getByRole('menuitem', { name: 'Isolate' }));
      expect(onIsolateBody).toHaveBeenCalledWith(plate.bodyId);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('edits a body color from its row without changing selection; Escape returns focus', async () => {
    const user = userEvent.setup();
    const plate = { ...body('body-1', 'Plate'), color: DEFAULT_BODY_COLOR };
    const onPreviewBodyAppearance = vi.fn();
    const onCommitBodyAppearance = vi.fn();
    const { props } = renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate },
      onPreviewBodyAppearance,
      onCommitBodyAppearance
    });
    const swatch = screen.getByRole('button', {
      name: 'Change color of Plate'
    });
    await user.click(swatch);
    const editor = screen.getByRole('group', { name: 'Appearance of Plate' });
    const hex = within(editor).getByRole('textbox');
    expect(hex).toHaveFocus();
    expect(swatch).toHaveAttribute('aria-expanded', 'true');
    expect(props.onSelectBody).not.toHaveBeenCalled();
    fireEvent.change(hex, { target: { value: '#ff7452' } });
    expect(onPreviewBodyAppearance).toHaveBeenLastCalledWith({
      bodyId: plate.bodyId,
      color: '#ff7452'
    });
    expect(onCommitBodyAppearance).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(onCommitBodyAppearance).toHaveBeenCalledExactlyOnceWith(
      plate.bodyId,
      { color: '#ff7452' }
    );
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('group', { name: 'Appearance of Plate' })
    ).toBeNull();
    expect(onCommitBodyAppearance).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(swatch).toHaveFocus());
    // Tabbing out of it closes it: left open, it stood over the rows below.
    await user.click(swatch);
    act(() => screen.getByRole('button', { name: 'Plate' }).focus());
    expect(
      screen.queryByRole('group', { name: 'Appearance of Plate' })
    ).toBeNull();
    // Nothing follows it in the page: Tab from its last control goes back to
    // the row, and so does Shift+Tab from its first.
    // (Reset is off here, so the opacity is the last.)
    for (const [last, shift] of [
      ['Opacity of Plate', false],
      ['Close appearance of Plate', true]
    ] as const) {
      await user.click(swatch);
      act(() => screen.getByLabelText(last).focus());
      await user.tab({ shift });
      expect(
        screen.queryByRole('group', { name: 'Appearance of Plate' })
      ).toBeNull();
      await vi.waitFor(() => expect(swatch).toHaveFocus());
    }
    // Picking the body closes appearance so the next Escape clears selection.
    await user.click(swatch);
    await user.click(screen.getByRole('button', { name: 'Plate' }));
    expect(
      screen.queryByRole('group', { name: 'Appearance of Plate' })
    ).toBeNull();
    expect(props.onSelectBody).toHaveBeenCalledExactlyOnceWith(
      plate.bodyId,
      false
    );
  });

  it('previews opacity, commits once on release, and resets both properties', async () => {
    const user = userEvent.setup();
    const plate = { ...body('body-1', 'Plate'), color: '#4da3ff' };
    const onPreviewBodyAppearance = vi.fn();
    const onCommitBodyAppearance = vi.fn();
    renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate },
      onPreviewBodyAppearance,
      onCommitBodyAppearance
    });
    await user.click(
      screen.getByRole('button', { name: 'Change color of Plate' })
    );
    const opacity = screen.getByRole('slider', { name: 'Opacity of Plate' });
    fireEvent.change(opacity, { target: { value: '0.5' } });
    expect(onPreviewBodyAppearance).toHaveBeenLastCalledWith({
      bodyId: plate.bodyId,
      opacity: 0.5
    });
    expect(onCommitBodyAppearance).not.toHaveBeenCalled();
    fireEvent.pointerUp(opacity);
    fireEvent.blur(opacity);
    expect(onCommitBodyAppearance).toHaveBeenCalledExactlyOnceWith(
      plate.bodyId,
      { opacity: 0.5 }
    );
    await user.click(screen.getByRole('button', { name: 'Reset to default' }));
    expect(onCommitBodyAppearance).toHaveBeenLastCalledWith(plate.bodyId, {
      color: null,
      opacity: null
    });
    expect(screen.getByRole('textbox')).toHaveValue(DEFAULT_BODY_COLOR);
    expect(
      screen.getByRole('button', { name: 'Reset to default' })
    ).toBeDisabled();
  });

  it('keeps one editor open, cleans previews on filtering, and excludes source bodies', async () => {
    const user = userEvent.setup();
    const plate = { ...body('body-1', 'Plate'), color: '#4da3ff' };
    const lid = { ...body('body-2', 'Lid'), color: '#ff7452' };
    const source = {
      ...body('body-0', 'Source', true),
      color: DEFAULT_BODY_COLOR
    };
    const onPreviewBodyAppearance = vi.fn();
    renderPanel({
      features: [
        feature(1, { bodyId: plate.bodyId }),
        feature(2, { bodyId: lid.bodyId })
      ],
      representations: {
        [plate.bodyId]: plate,
        [lid.bodyId]: lid,
        [source.bodyId]: source
      },
      onPreviewBodyAppearance,
      onCommitBodyAppearance: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: 'Change color of Plate' })
    );
    await user.click(
      screen.getByRole('button', { name: 'Change color of Lid' })
    );
    expect(
      screen.queryByRole('group', { name: 'Appearance of Plate' })
    ).toBeNull();
    expect(
      screen.getByRole('group', { name: 'Appearance of Lid' })
    ).toBeVisible();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '#112233' }
    });
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'Plate' }
    });
    expect(onPreviewBodyAppearance).toHaveBeenLastCalledWith(null);
    expect(
      screen.queryByRole('group', { name: 'Appearance of Lid' })
    ).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: /1 source body/ }));
    expect(
      screen.queryByRole('button', { name: 'Change color of Source' })
    ).toBeNull();
  });

  it('shows swatches but prevents appearance edits when editing is unavailable', () => {
    const plate = { ...body('body-1', 'Plate'), color: '#4da3ff' };
    renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate }
    });
    expect(
      screen.getByRole('button', { name: 'Change color of Plate' })
    ).toBeDisabled();
  });

  it('renames a body in place: double-click or F2, Enter keeps, Escape cancels (ZC-127)', async () => {
    const user = userEvent.setup();
    const onRenameBody = vi.fn();
    const plate = body('body-1', 'Plate');
    const source = body('body-0', 'Source', true);
    renderPanel({
      features: [feature(1, { bodyId: plate.bodyId })],
      representations: { [plate.bodyId]: plate, [source.bodyId]: source },
      onRenameBody
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));

    await user.dblClick(list.getByRole('button', { name: 'Plate' }));
    const field = list.getByRole('textbox', { name: 'Rename body Plate' });
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, '  Base plate {Enter}');
    expect(onRenameBody).toHaveBeenCalledWith('body-1', 'Base plate');
    expect(list.queryByRole('textbox')).toBeNull();

    // F2 from the row; Escape keeps the old name and returns focus.
    const row = list.getByRole('button', { name: 'Plate' });
    row.focus();
    await user.keyboard('{F2}');
    await user.type(
      list.getByRole('textbox', { name: 'Rename body Plate' }),
      'Lid{Escape}'
    );
    expect(onRenameBody).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(list.getByRole('button', { name: 'Plate' })).toHaveFocus()
    );

    // The row's rename button opens the same field.
    await user.click(list.getByRole('button', { name: 'Rename body Plate' }));
    await user.keyboard('{Escape}');
    expect(onRenameBody).toHaveBeenCalledTimes(1);

    // An empty or unchanged name is no edit.
    await user.dblClick(list.getByRole('button', { name: 'Plate' }));
    await user.clear(list.getByRole('textbox'));
    await user.keyboard('{Enter}');
    await user.dblClick(list.getByRole('button', { name: 'Plate' }));
    await user.keyboard('{Enter}');
    expect(onRenameBody).toHaveBeenCalledTimes(1);

    // A consumed source body keeps the name it was combined with.
    await user.click(screen.getByRole('button', { name: /1 source body/ }));
    await user.dblClick(list.getByRole('button', { name: 'Source' }));
    expect(list.queryByRole('textbox')).toBeNull();
    expect(
      list.queryByRole('button', { name: 'Rename body Source' })
    ).toBeNull();
  });

  it('keeps a brief rebuild quiet without claiming the model is empty', () => {
    renderPanel({ geometryPending: true });
    expect(screen.queryByText('Preparing…')).toBeNull();
    expect(
      screen.queryByText(
        'No objects yet. Create a body or sketch to get started.'
      )
    ).toBeNull();
  });

  it('names a file coming into an empty project instead of how to start', () => {
    // Importing into an empty project said "Create a body or sketch" for
    // the whole run.
    renderPanel({ incoming: { verb: 'Importing', fileName: 'Fixture.step' } });
    expect(
      screen.getByText(
        'Importing Fixture.step. Its objects appear here once it’s built.'
      )
    ).toHaveAttribute('role', 'listitem');
    expect(screen.queryByText(/No objects yet/)).toBeNull();
  });

  it('says how to start when there are no objects', () => {
    renderPanel();
    expect(
      screen.getByText(
        'No objects yet. Create a body or sketch to get started.'
      )
    ).toHaveAttribute('role', 'listitem');
    expect(
      objectCount({ features: [], representations: {}, parameterValues: {} })
    ).toBe(0);
  });

  it('keeps an empty list to its first sentence on the phone', () => {
    const { rerender } = render(
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <Harness {...emptyPanelProps()} />
      </CompactCommandRowContext.Provider>
    );
    expect(screen.getByText('No objects yet.')).toHaveAttribute(
      'role',
      'listitem'
    );
    expect(screen.queryByText(/to get started/)).toBeNull();
    // A search that finds nothing says so in full.
    rerender(
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <Harness
          {...emptyPanelProps()}
          incoming={{ verb: 'Importing', fileName: 'Fixture.step' }}
        />
      </CompactCommandRowContext.Provider>
    );
    expect(
      screen.getByText(
        'Importing Fixture.step. Its objects appear here once it’s built.'
      )
    ).toBeVisible();
  });

  it('filters by type and name without touching selection', async () => {
    const user = userEvent.setup();
    const plate = body('body-1', 'Plate');
    const features = [
      sketch(1, 'Base outline'),
      feature(2, { bodyId: plate.bodyId })
    ];
    renderPanel({
      features,
      representations: { [plate.bodyId]: plate },
      selectedBodyIds: [plate.bodyId]
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    const filter = screen.getByRole('combobox', {
      name: 'Filter objects by type'
    });
    await user.selectOptions(filter, 'sketches');
    expect(list.queryByRole('button', { name: 'Plate' })).toBeNull();
    expect(
      list.getByRole('button', { name: 'Base outline' })
    ).toBeInTheDocument();
    await user.selectOptions(filter, 'planes');
    expect(
      list.getByText(
        'No planes yet. Use Plane to offset one from a plane or face.'
      )
    ).toBeInTheDocument();
    await user.selectOptions(filter, 'all');
    await user.type(
      screen.getByRole('searchbox', { name: 'Find an object by name' }),
      'pla'
    );
    expect(list.getByRole('button', { name: 'Plate' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(list.queryByRole('button', { name: 'Base outline' })).toBeNull();
  });

  it('counts live bodies, sketches and datums but keeps sources behind a disclosure', async () => {
    const user = userEvent.setup();
    const source = body('source', 'Source', true);
    const result = body('result', 'Result');
    const features = [
      feature(1, { bodyId: source.bodyId }),
      sketch(2, 'Profile'),
      feature(3, { bodyId: result.bodyId })
    ];
    const representations = {
      [result.bodyId]: result,
      [source.bodyId]: source
    };
    expect(
      modelBodies({ features, representations }).map((entry) => entry.name)
    ).toEqual(['Source', 'Result']);
    expect(
      objectCount({ features, representations, parameterValues: {} })
    ).toBe(2);
    renderPanel({ features, representations });
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '1 source body' }));
    expect(screen.getByRole('button', { name: 'Source' })).toBeInTheDocument();
  });

  it('counts a union rounded twice as two sources, not four', async () => {
    const user = userEvent.setup();
    const box = body('box', 'Box 1', true);
    const cylinder = body('cylinder', 'Cylinder 1', true);
    const union = body('union', 'Union 1', true);
    const rounded = body('rounded', 'Union 1', true);
    const final = body('final', 'Union 1');
    const features = [
      feature(1, { bodyId: box.bodyId }),
      feature(2, { bodyId: cylinder.bodyId }),
      feature(3, {
        bodyId: union.bodyId,
        data: {
          featureKind: 'boolean',
          operation: 'union',
          targetBodyIds: [box.bodyId, cylinder.bodyId]
        }
      }),
      feature(4, {
        bodyId: rounded.bodyId,
        data: { featureKind: 'fillet', targetBodyId: union.bodyId }
      } as Partial<FeatureNode>),
      feature(5, {
        bodyId: final.bodyId,
        data: { featureKind: 'fillet', targetBodyId: rounded.bodyId }
      } as Partial<FeatureNode>),
      // An in-place edit writes no body of its own.
      feature(6, {
        bodyId: final.bodyId,
        data: { featureKind: 'direct-edit', targetBodyId: final.bodyId }
      } as Partial<FeatureNode>)
    ];
    expect([...earlierBodyVersionIds(features)].sort()).toEqual(
      [rounded.bodyId, union.bodyId].sort()
    );
    renderPanel({
      features,
      representations: Object.fromEntries(
        [box, cylinder, union, rounded, final].map((entry) => [
          entry.bodyId,
          entry
        ])
      )
    });
    await user.click(screen.getByRole('button', { name: '2 source bodies' }));
    expect(screen.getByRole('button', { name: 'Box 1' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cylinder 1' })
    ).toBeInTheDocument();
    // Only the live result is a "Union 1" row.
    expect(screen.getAllByRole('button', { name: 'Union 1' })).toHaveLength(1);
  });
  it('keeps a body split into two halves as their source', async () => {
    const user = userEvent.setup();
    const box = body('box', 'Box 1', true);
    const front = body('front', 'Box 1 (front)');
    const back = body('back', 'Box 1 (back)');
    const rounded = body('rounded', 'Box 1 (front)');
    const features = [
      feature(1, { bodyId: box.bodyId }),
      feature(2, {
        bodyId: front.bodyId,
        data: {
          featureKind: 'split',
          targetBodyId: box.bodyId,
          secondBodyId: back.bodyId
        }
      } as Partial<FeatureNode>),
      // Rounding one half afterwards still makes that half an earlier state.
      feature(3, {
        bodyId: rounded.bodyId,
        data: { featureKind: 'fillet', targetBodyId: front.bodyId }
      } as Partial<FeatureNode>)
    ];
    expect([...earlierBodyVersionIds(features)]).toEqual([front.bodyId]);
    renderPanel({
      features,
      representations: Object.fromEntries(
        [box, { ...front, consumed: true }, back, rounded].map((entry) => [
          entry.bodyId,
          entry
        ])
      )
    });
    await user.click(screen.getByRole('button', { name: '1 source body' }));
    expect(screen.getByRole('button', { name: 'Box 1' })).toBeInTheDocument();
  });
});

describe('ObjectsPanel: Enter on a focused row', () => {
  /**
   * Stands in for the workspace's window key handler: Enter it is given is
   * Done (or a pick's value entry), and it prevents the key's default, which
   * cancels a focused button's own activation. It leaves a control that owns
   * Enter alone, as App.tsx does.
   */
  function workspaceEnter() {
    const reached: { repeat: boolean }[] = [];
    const listener = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      if (
        event.target instanceof Element &&
        event.target.closest('[data-own-enter]')
      )
        return;
      reached.push({ repeat: event.repeat });
      event.preventDefault();
    };
    window.addEventListener('keydown', listener);
    return {
      reached,
      dispose: () => window.removeEventListener('keydown', listener)
    };
  }

  /** Focus arriving by keyboard: a Tab press, then the focus it moves. */
  function tabTo(row: HTMLElement) {
    fireEvent.keyDown(document.body, { key: 'Tab' });
    row.focus();
    fireEvent.keyUp(document.body, { key: 'Tab' });
  }

  function renderTwoBodies() {
    const plate = body('body-1', 'Plate');
    const post = body('body-2', 'Post');
    const rendered = renderPanel({
      features: [
        feature(1, { bodyId: plate.bodyId }),
        feature(2, { bodyId: post.bodyId })
      ],
      representations: { [plate.bodyId]: plate, [post.bodyId]: post }
    });
    const list = within(screen.getByRole('list', { name: 'Objects' }));
    return { ...rendered, row: list.getByRole('button', { name: 'Post' }) };
  }

  it('picks a keyboard-focused row once, and the workspace never sees the press', () => {
    const workspace = workspaceEnter();
    try {
      const { props, row } = renderTwoBodies();
      tabTo(row);
      expect(row).toHaveAttribute('data-own-enter');
      const fresh = fireEvent.keyDown(row, { key: 'Enter' });
      expect(fresh).toBe(false);
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(props.onSelectBody).toHaveBeenCalledWith('body-2', false);
      expect(workspace.reached).toEqual([]);
      expect(row).toHaveFocus();

      // A held Enter: its repeats neither pick again (which would take a
      // command's pick back off) nor reach the workspace's Done.
      fireEvent.keyDown(row, { key: 'Enter', repeat: true });
      fireEvent.keyDown(document.body, { key: 'Enter', repeat: true });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(workspace.reached).toEqual([]);

      // Released: the next fresh press picks again.
      fireEvent.keyUp(row, { key: 'Enter' });
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(props.onSelectBody).toHaveBeenCalledTimes(2);
      expect(workspace.reached).toEqual([]);
    } finally {
      workspace.dispose();
    }
  });

  it('leaves Enter to the workspace after a pointer press focused the row', () => {
    const workspace = workspaceEnter();
    try {
      const { props, row } = renderTwoBodies();
      fireEvent.pointerDown(row);
      row.focus();
      fireEvent.pointerUp(row);
      fireEvent.click(row, { detail: 1 });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(row).not.toHaveAttribute('data-own-enter');
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(workspace.reached).toEqual([{ repeat: false }]);

      // Tabbing away and back is keyboard focus again: the row owns Enter.
      row.blur();
      tabTo(row);
      expect(row).toHaveAttribute('data-own-enter');
    } finally {
      workspace.dispose();
    }
  });

  it('leaves Enter to the workspace once a keyboard-focused row is clicked', () => {
    const workspace = workspaceEnter();
    try {
      const { props, row } = renderTwoBodies();
      tabTo(row);
      // The click is the pick; focus never moved, so no focus event says so.
      fireEvent.pointerDown(row);
      fireEvent.pointerUp(row);
      fireEvent.click(row, { detail: 1 });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(row).not.toHaveAttribute('data-own-enter');
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(workspace.reached).toEqual([{ repeat: false }]);
    } finally {
      workspace.dispose();
    }
  });

  it('keeps Enter on a keyboard-focused row after a mouse press there is abandoned off the list', () => {
    const workspace = workspaceEnter();
    try {
      const { props, row } = renderTwoBodies();
      tabTo(row);
      // Pressed on the row, dragged away, released outside: no click.
      fireEvent.pointerDown(row);
      fireEvent.pointerUp(document.body);
      expect(row).toHaveAttribute('data-own-enter');
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(workspace.reached).toEqual([]);
    } finally {
      workspace.dispose();
    }
  });

  it('does not read the next Tab focus as a mouse focus after a press released off the list', () => {
    const workspace = workspaceEnter();
    try {
      const { props, row } = renderTwoBodies();
      // A press on the list itself (no row under it), released outside.
      fireEvent.pointerDown(screen.getByRole('list', { name: 'Objects' }));
      fireEvent.pointerUp(document.body);
      tabTo(row);
      expect(row).toHaveAttribute('data-own-enter');
      fireEvent.keyDown(row, { key: 'Enter' });
      expect(props.onSelectBody).toHaveBeenCalledTimes(1);
      expect(workspace.reached).toEqual([]);
    } finally {
      workspace.dispose();
    }
  });

  it('leaves a modified Enter alone', () => {
    const { props, row } = renderTwoBodies();
    tabTo(row);
    expect(fireEvent.keyDown(row, { key: 'Enter', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(row, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(props.onSelectBody).not.toHaveBeenCalled();
  });
});

describe('ObjectsPanel over a previewed version (#2431)', () => {
  it('tags the bodies and sketches the previewed version does not have', () => {
    const box = body('body-1', 'Box');
    const cylinder = body('body-2', 'Cylinder');
    renderPanel({
      features: [
        feature(1, { bodyId: box.bodyId }),
        feature(2, { bodyId: cylinder.bodyId }),
        sketch(3, 'Sketch 01')
      ],
      representations: { [box.bodyId]: box, [cylinder.bodyId]: cylinder },
      previewedVersion: {
        featureIds: new Set(['feature-1']),
        bodyIds: new Set([box.bodyId]),
        imageIds: new Set(),
        version: {}
      }
    });
    const rowOf = (name: string) =>
      screen.getByText(name).closest('[role="listitem"]') as HTMLElement;
    expect(rowOf('Box')).not.toHaveClass('is-live-only');
    expect(within(rowOf('Box')).queryByText('not in version')).toBeNull();
    for (const name of ['Cylinder', 'Sketch 01']) {
      expect(rowOf(name)).toHaveClass('is-live-only');
      expect(within(rowOf(name)).getByText('not in version')).toHaveAttribute(
        'title',
        'Not in the version being previewed: added to the project since.'
      );
    }
    expect(screen.getByRole('note')).toHaveTextContent(
      'Listing the project, not the previewed version · 2 objects not in it'
    );
  });

  it('tags a PMI annotation the previewed version does not have (#3001)', async () => {
    const datum = (letter: string) =>
      ({
        pmiId: `pmi_${letter}` as ModelPmiId,
        kind: 'datum-feature',
        face: { bodyId: 'body-1', hash: 1 },
        anchor: { x: 0, y: 0, z: 0 },
        letter
      }) as unknown as ModelPmiAnnotation;
    const project = createProjectDocument('PMI', toUserId('user_3001'));
    const { container } = renderPanel({
      document: { ...project, pmi: { annotations: [datum('A'), datum('B')] } },
      onPmiCommand: () => true,
      previewedVersion: {
        featureIds: new Set(),
        bodyIds: new Set(),
        imageIds: new Set(),
        version: { pmi: { annotations: [datum('A')] } }
      }
    });
    await waitFor(() =>
      expect(container.querySelectorAll('.pmi-row')).toHaveLength(2)
    );
    const [kept, added] = [...container.querySelectorAll('.pmi-row')];
    expect(kept).not.toHaveClass('is-live-only');
    expect(added).toHaveClass('is-live-only');
    expect(
      within(added as HTMLElement).getByText('not in version')
    ).toBeTruthy();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Listing the project, not the previewed version · 1 object not in it'
    );
  });

  it('tags nothing while no version is previewed', () => {
    const box = body('body-1', 'Box');
    renderPanel({
      features: [feature(1, { bodyId: box.bodyId }), sketch(2, 'Sketch 01')],
      representations: { [box.bodyId]: box }
    });
    expect(screen.queryByText('not in version')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
});
