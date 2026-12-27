import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useContext } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureId, FeatureNode } from '@openzcad/shared';
import type { HistoryRowActions } from '../HistoryTimeline';
import { installTouchLongPress } from '../../lib/touchLongPress';
import { HistoryRevealContext } from '../historyReveal';
import {
  CompactHistoryList,
  type CompactHistoryListProps
} from './CompactHistoryList';
import { SWIPE_ACTION_PX } from './rowGestures';
import { SheetHeadActionHost } from './sheetHeadAction';

function feature(
  index: number,
  metadata: Record<string, unknown> = {}
): FeatureNode {
  return {
    id: `node-${index}`,
    kind: 'feature',
    name: `Step number ${index} with a long name`,
    featureId: `feature-${index}` as FeatureId,
    featureKind: 'extrude',
    data: { featureKind: 'extrude' },
    metadata
  } as unknown as FeatureNode;
}

function list(overrides: Partial<CompactHistoryListProps> = {}) {
  const props = {
    features: [feature(1), feature(2), feature(3)],
    representations: {},
    selectedFeatureNodeId: null,
    parameterValues: {},
    units: 'mm' as const,
    onFeatureContextMenu:
      vi.fn<
        (
          at: { clientX: number; clientY: number },
          feature: FeatureNode,
          row?: HistoryRowActions
        ) => void
      >(),
    onToggleFeatureSuppression: vi.fn(),
    onRollbackAfterFeature: vi.fn(),
    onResumeHistory: vi.fn(),
    onReorderFeature: vi.fn(),
    onRenameFeature: vi.fn(),
    onDeleteFeatures: vi.fn(),
    onEditStep: vi.fn()
  };
  const view = render(<CompactHistoryList {...props} {...overrides} />);
  return { ...view, props };
}

const row = (container: HTMLElement, index: number) =>
  container.querySelectorAll<HTMLElement>('.compact-row')[index]!;

/** Drags a finger across the row's face by `dx`. */
function swipe(face: Element, dx: number) {
  fireEvent.pointerDown(face, {
    pointerId: 1,
    button: 0,
    clientX: 200,
    clientY: 20
  });
  fireEvent.pointerMove(face, {
    pointerId: 1,
    clientX: 200 + dx / 2,
    clientY: 21
  });
  fireEvent.pointerMove(face, { pointerId: 1, clientX: 200 + dx, clientY: 21 });
  fireEvent.pointerUp(face, { pointerId: 1, clientX: 200 + dx, clientY: 21 });
}

describe('CompactHistoryList', () => {
  it('draws a full-width row per step with its name whole', () => {
    const { container } = list();
    const rows = container.querySelectorAll('.compact-row');
    expect(rows).toHaveLength(3);
    // The whole name, wrapped by CSS rather than cut short in the markup.
    expect(
      within(rows[0] as HTMLElement).getByText('Step number 1 with a long name')
    ).toHaveClass('compact-row-name');
  });

  it('says what a Boolean added or cut, not a sentence a phone cuts off', () => {
    // "Base plate Body + W…" lost the operand that tells the row from the
    // next one (v-system-4).
    const union = {
      ...feature(1),
      featureKind: 'boolean',
      data: {
        featureKind: 'boolean',
        operation: 'union',
        targetBodyIds: ['base', 'wall']
      }
    } as unknown as FeatureNode;
    const { container } = list({
      features: [union],
      representations: {
        base: { name: 'Base plate Body' },
        wall: { name: 'Wall plate Body' }
      } as unknown as CompactHistoryListProps['representations']
    });
    expect(container.querySelector('.compact-row-value')).toHaveTextContent(
      /^\+ Wall plate$/
    );
  });

  it('opens a step’s edit on a tap', () => {
    const { container, props } = list();
    fireEvent.click(row(container, 1).querySelector('.compact-row-main')!);
    expect(props.onEditStep).toHaveBeenCalledWith(props.features[1]);
  });

  it('uncovers Suppress and Delete on a swipe left, without opening the step', () => {
    const { container, props } = list();
    const target = row(container, 1);
    const face = target.querySelector('.compact-row-face')!;
    swipe(face, -2 * SWIPE_ACTION_PX);
    expect(face).toHaveStyle({
      transform: `translateX(${-2 * SWIPE_ACTION_PX}px)`
    });
    // The click the lift makes is not a tap on the step.
    fireEvent.click(target.querySelector('.compact-row-main')!);
    expect(props.onEditStep).not.toHaveBeenCalled();
    fireEvent.click(
      within(target).getByRole('button', {
        name: 'Suppress Step number 2 with a long name'
      })
    );
    expect(props.onToggleFeatureSuppression).toHaveBeenCalledWith(
      props.features[1]
    );
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    fireEvent.click(
      within(target).getByRole('button', {
        name: 'Delete Step number 2 with a long name'
      })
    );
    expect(props.onDeleteFeatures).toHaveBeenCalledWith(['feature-2']);
  });

  it('rolls back on a swipe right, and offers no roll back on the last step', () => {
    const { container, props } = list();
    swipe(row(container, 0).querySelector('.compact-row-face')!, 120);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Roll back to Step number 1 with a long name'
      })
    );
    expect(props.onRollbackAfterFeature).toHaveBeenCalledWith(
      'feature-1',
      'Step number 1 with a long name'
    );
    expect(
      within(row(container, 2)).queryByRole('button', { name: /^Roll back/ })
    ).toBeNull();
  });

  it('runs a revealed action when the finger lifts, with or without the click', () => {
    const { container, props } = list();
    const target = row(container, 1);
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    const remove = within(target).getByRole('button', {
      name: 'Delete Step number 2 with a long name'
    });
    const finger = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 11,
      clientX: 360,
      clientY: 20
    };
    fireEvent.pointerDown(remove, finger);
    fireEvent.pointerUp(remove, { ...finger, clientX: 363 });
    // Chromium on Linux sends no click for a tap that stops a fling: the
    // lift alone deletes, through the same handler that asks first.
    expect(props.onDeleteFeatures).toHaveBeenCalledTimes(1);
    expect(props.onDeleteFeatures).toHaveBeenCalledWith(['feature-2']);
    expect(target.querySelector('.compact-row-face')).not.toHaveAttribute(
      'style'
    );
    // Where the click does come, it lands on the step slid back under the
    // finger: it opens nothing and deletes nothing twice.
    fireEvent.click(target.querySelector('.compact-row-main')!, {
      clientX: 363,
      clientY: 20
    });
    expect(props.onEditStep).not.toHaveBeenCalled();
    expect(props.onDeleteFeatures).toHaveBeenCalledTimes(1);

    // A click that never came eats nothing: the next tap opens its step.
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    const suppress = within(target).getByRole('button', {
      name: 'Suppress Step number 2 with a long name'
    });
    fireEvent.pointerDown(suppress, finger);
    fireEvent.pointerUp(suppress, finger);
    expect(props.onToggleFeatureSuppression).toHaveBeenCalledWith(
      props.features[1]
    );
    const next = row(container, 2).querySelector('.compact-row-main')!;
    fireEvent.pointerDown(next, { ...finger, pointerId: 12 });
    fireEvent.pointerUp(next, { ...finger, pointerId: 12 });
    fireEvent.click(next);
    expect(props.onEditStep).toHaveBeenCalledWith(props.features[2]);
  });

  it('swallows the click after a run on release outside the list too, until the next press', () => {
    const outside = vi.fn();
    const { container, props } = list();
    const prompt = document.createElement('button');
    prompt.addEventListener('click', outside);
    document.body.append(prompt);
    try {
      swipe(row(container, 0).querySelector('.compact-row-face')!, 120);
      const rollBack = screen.getByRole('button', {
        name: 'Roll back to Step number 1 with a long name'
      });
      const finger = {
        pointerType: 'touch',
        isPrimary: true,
        pointerId: 14,
        clientX: 30,
        clientY: 20
      };
      fireEvent.pointerDown(rollBack, finger);
      fireEvent.pointerUp(rollBack, finger);
      expect(props.onRollbackAfterFeature).toHaveBeenCalledTimes(1);
      // A prompt the action opened under the finger is not answered by the
      // same tap's click.
      fireEvent.click(prompt, { clientX: 30, clientY: 20 });
      expect(outside).not.toHaveBeenCalled();
      // The next press is a tap of its own.
      fireEvent.pointerDown(prompt, { ...finger, pointerId: 15 });
      fireEvent.click(prompt);
      expect(outside).toHaveBeenCalledTimes(1);
    } finally {
      prompt.remove();
    }
  });

  it('runs a revealed action a screen reader clicks, with no press before it', () => {
    const { container, props } = list();
    const target = row(container, 1);
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    fireEvent.click(
      within(target).getByRole('button', {
        name: 'Suppress Step number 2 with a long name'
      })
    );
    expect(props.onToggleFeatureSuppression).toHaveBeenCalledTimes(1);
  });

  it('runs a revealed action a mouse clicks once, on its click', () => {
    const { container, props } = list();
    const target = row(container, 1);
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    const remove = within(target).getByRole('button', {
      name: 'Delete Step number 2 with a long name'
    });
    const mouse = {
      pointerType: 'mouse',
      isPrimary: true,
      pointerId: 1,
      button: 0,
      clientX: 360,
      clientY: 20
    };
    fireEvent.pointerDown(remove, mouse);
    fireEvent.pointerUp(remove, mouse);
    expect(props.onDeleteFeatures).not.toHaveBeenCalled();
    fireEvent.click(remove);
    expect(props.onDeleteFeatures).toHaveBeenCalledTimes(1);
  });

  it('runs nothing when the finger slides off a revealed action, or on a covered one', () => {
    const { container, props } = list();
    const target = row(container, 1);
    const remove = within(target).getByRole('button', {
      name: 'Delete Step number 2 with a long name',
      hidden: true
    });
    const finger = {
      pointerType: 'touch',
      isPrimary: true,
      pointerId: 16,
      clientX: 360,
      clientY: 20
    };
    // Still under the row's face: the press is not on the action.
    fireEvent.pointerDown(remove, finger);
    fireEvent.pointerUp(remove, finger);
    expect(props.onDeleteFeatures).not.toHaveBeenCalled();
    swipe(target.querySelector('.compact-row-face')!, -2 * SWIPE_ACTION_PX);
    fireEvent.pointerDown(remove, finger);
    fireEvent.pointerUp(remove, { ...finger, clientY: 60 });
    expect(props.onDeleteFeatures).not.toHaveBeenCalled();
  });

  it('snaps a short swipe closed', () => {
    const { container } = list();
    const face = row(container, 0).querySelector('.compact-row-face')!;
    swipe(face, -20);
    expect(face).not.toHaveAttribute('style');
  });

  it('opens the row’s whole menu from More and a long press, with its actions', () => {
    const { container, props } = list();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Step number 2 with a long name'
      })
    );
    expect(props.onFeatureContextMenu).toHaveBeenCalledTimes(1);
    const [, feature, actions] = props.onFeatureContextMenu.mock.calls[0]!;
    if (!actions) throw new Error('the row’s actions');
    expect(feature).toBe(props.features[1]);
    expect(actions.endOfHistory).toBeNull();
    actions.rollBack();
    expect(props.onRollbackAfterFeature).toHaveBeenCalledWith(
      'feature-2',
      'Step number 2 with a long name'
    );
    // A long press reaches the row as a context menu.
    fireEvent.contextMenu(
      row(container, 2).querySelector('.compact-row-main')!
    );
    expect(props.onFeatureContextMenu.mock.calls[1]![2]?.endOfHistory).toBe(
      'last'
    );
  });

  it('renames in place from the menu’s Rename', () => {
    const { container, props } = list();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Step number 1 with a long name'
      })
    );
    const actions = props.onFeatureContextMenu.mock.calls[0]![2];
    act(() => {
      actions?.rename?.();
    });
    const field = screen.getByRole('textbox', {
      name: 'Rename Step number 1 with a long name'
    });
    fireEvent.change(field, { target: { value: 'Base plate' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(props.onRenameFeature).toHaveBeenCalledWith(
      'feature-1',
      'Base plate'
    );
    expect(container.querySelector('.compact-row-rename')).toBeNull();
  });

  it('moves a step up and down from its menu, never off the list', () => {
    const { props } = list();
    const menuOf = (name: string) => {
      fireEvent.click(
        screen.getByRole('button', { name: `More actions for ${name}` })
      );
      return props.onFeatureContextMenu.mock.lastCall![2]!.move!;
    };
    menuOf('Step number 1 with a long name').step(1);
    expect(props.onReorderFeature).toHaveBeenLastCalledWith('feature-1', 1);
    menuOf('Step number 2 with a long name').step(-1);
    expect(props.onReorderFeature).toHaveBeenLastCalledWith('feature-2', 0);
    props.onReorderFeature.mockClear();
    menuOf('Step number 1 with a long name').step(-1);
    menuOf('Step number 3 with a long name').step(1);
    expect(props.onReorderFeature).not.toHaveBeenCalled();
    // No grip: the row's menu and its hold are its reorder.
    expect(screen.queryByRole('button', { name: /^Reorder / })).toBeNull();
  });

  it('moves the step from where it is when Move is chosen', () => {
    const { props, rerender } = list();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Step number 3 with a long name'
      })
    );
    const move = props.onFeatureContextMenu.mock.lastCall![2]!.move!;
    // An undo under the open menu put the step first.
    rerender(
      <CompactHistoryList
        {...props}
        features={[feature(3), feature(1), feature(2)]}
      />
    );
    move.step(-1);
    expect(props.onReorderFeature).not.toHaveBeenCalled();
    move.step(1);
    expect(props.onReorderFeature).toHaveBeenCalledWith('feature-3', 1);
  });

  it('hands a move from an open menu to the workspace as it is now', () => {
    const { props, rerender } = list();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'More actions for Step number 2 with a long name'
      })
    );
    const move = props.onFeatureContextMenu.mock.lastCall![2]!.move!;
    // An undo under the open menu: the workspace's reorder now plans
    // against the document after it.
    const live = vi.fn();
    rerender(
      <CompactHistoryList
        {...props}
        features={[feature(2), feature(1), feature(3)]}
        onReorderFeature={live}
      />
    );
    move.step(1);
    expect(live).toHaveBeenCalledWith('feature-2', 1);
    expect(props.onReorderFeature).not.toHaveBeenCalled();
  });

  describe('a finger held on a row', () => {
    let timers: (() => void)[] = [];
    let uninstall: () => void = () => undefined;
    beforeEach(() => {
      timers = [];
      uninstall = installTouchLongPress(document, {
        now: () => 0,
        setTimeout: (callback) => timers.push(callback),
        clearTimeout: () => undefined
      });
    });
    afterEach(() => uninstall());

    const finger = { pointerId: 7, pointerType: 'touch', isPrimary: true };
    /** Lays the rows out 52px apart, as the sheet draws them. */
    const layOut = (container: HTMLElement) =>
      container.querySelectorAll('.compact-row').forEach((element, index) => {
        element.getBoundingClientRect = () =>
          ({ top: index * 52, height: 52, bottom: index * 52 + 52 }) as DOMRect;
      });
    const hold = (face: Element, y: number) => {
      fireEvent.pointerDown(face, {
        ...finger,
        button: 0,
        clientX: 100,
        clientY: y
      });
      act(() => timers.shift()?.());
    };

    it('opens its menu, and moved on drags the row to a new place', () => {
      const { container, props } = list();
      layOut(container);
      const dismissed = vi.fn();
      window.addEventListener('openzcad:dismiss-action-sheet', dismissed);
      const face = row(container, 0).querySelector('.compact-row-face')!;
      hold(face, 26);
      expect(props.onFeatureContextMenu).toHaveBeenCalledTimes(1);
      // A wobble within the slop keeps the menu.
      fireEvent.pointerMove(face, { ...finger, clientX: 104, clientY: 30 });
      expect(dismissed).not.toHaveBeenCalled();
      fireEvent.pointerMove(face, { ...finger, clientX: 100, clientY: 90 });
      expect(dismissed).toHaveBeenCalledTimes(1);
      expect(row(container, 0)).toHaveClass('is-dragging');
      fireEvent.pointerMove(face, { ...finger, clientX: 100, clientY: 140 });
      fireEvent.pointerUp(face, { ...finger, clientX: 100, clientY: 140 });
      expect(row(container, 0)).not.toHaveClass('is-dragging');
      // Past the third row's middle: the first step goes last.
      expect(props.onReorderFeature).toHaveBeenCalledWith('feature-1', 2);
      window.removeEventListener('openzcad:dismiss-action-sheet', dismissed);
    });

    it('lifts on the browser’s own long press too, as Android makes one', () => {
      const { container, props } = list();
      layOut(container);
      const face = row(container, 0).querySelector('.compact-row-face')!;
      fireEvent.pointerDown(face, {
        ...finger,
        button: 0,
        clientX: 100,
        clientY: 26
      });
      // The native menu event, before our own hold's timer.
      fireEvent.contextMenu(face, { clientX: 100, clientY: 26 });
      expect(props.onFeatureContextMenu).toHaveBeenCalledTimes(1);
      fireEvent.pointerMove(face, { ...finger, clientX: 100, clientY: 90 });
      fireEvent.pointerMove(face, { ...finger, clientX: 100, clientY: 140 });
      fireEvent.pointerUp(face, { ...finger, clientX: 100, clientY: 140 });
      expect(props.onReorderFeature).toHaveBeenCalledWith('feature-1', 2);
    });

    it('does not lift a row under a mouse’s context menu', () => {
      const { container, props } = list();
      layOut(container);
      const face = row(container, 0).querySelector('.compact-row-face')!;
      const mouse = { pointerId: 9, pointerType: 'mouse', isPrimary: true };
      fireEvent.pointerDown(face, {
        ...mouse,
        button: 0,
        clientX: 100,
        clientY: 26
      });
      fireEvent.contextMenu(face, { clientX: 100, clientY: 26 });
      fireEvent.pointerMove(face, { ...mouse, clientX: 100, clientY: 140 });
      fireEvent.pointerUp(face, { ...mouse, clientX: 100, clientY: 140 });
      expect(row(container, 0)).not.toHaveClass('is-dragging');
      expect(props.onReorderFeature).not.toHaveBeenCalled();
    });

    it('keeps the menu, and the order, when it lifts where it held', () => {
      const { container, props } = list();
      layOut(container);
      const face = row(container, 1).querySelector('.compact-row-face')!;
      hold(face, 78);
      fireEvent.pointerUp(face, { ...finger, clientX: 100, clientY: 78 });
      expect(props.onFeatureContextMenu).toHaveBeenCalledTimes(1);
      expect(props.onReorderFeature).not.toHaveBeenCalled();
    });

    it('drags nothing while a rebuild holds the order', () => {
      const { container, props } = list({ reorderBusy: true });
      layOut(container);
      const face = row(container, 0).querySelector('.compact-row-face')!;
      hold(face, 26);
      fireEvent.pointerMove(face, { ...finger, clientX: 100, clientY: 140 });
      fireEvent.pointerUp(face, { ...finger, clientX: 100, clientY: 140 });
      expect(row(container, 0)).not.toHaveClass('is-dragging');
      expect(props.onReorderFeature).not.toHaveBeenCalled();
    });

    it('lets a swipe begun before the hold stay a swipe', () => {
      const { container, props } = list();
      layOut(container);
      const face = row(container, 1).querySelector('.compact-row-face')!;
      fireEvent.pointerDown(face, {
        ...finger,
        button: 0,
        clientX: 200,
        clientY: 78
      });
      fireEvent.pointerMove(face, { ...finger, clientX: 140, clientY: 79 });
      fireEvent.pointerUp(face, { ...finger, clientX: 40, clientY: 79 });
      expect(props.onReorderFeature).not.toHaveBeenCalled();
      expect(row(container, 1)).not.toHaveClass('is-dragging');
    });
  });

  it('marks suppressed and rolled-back steps and offers Resume full history', () => {
    const { container, props } = list({
      features: [
        feature(1),
        feature(2, { suppressed: true }),
        feature(3, { rollbackSuppressed: true })
      ]
    });
    expect(row(container, 1)).toHaveClass('is-suppressed');
    expect(row(container, 2)).toHaveClass('is-paused');
    // Its swipe action reads Resume; put away, it is hidden from the
    // accessibility tree, and the row's menu offers it instead.
    expect(
      within(row(container, 1)).getByRole('button', {
        name: 'Resume Step number 2 with a long name',
        hidden: true
      })
    ).toHaveAttribute('tabindex', '-1');
    fireEvent.click(
      screen.getByRole('button', { name: 'Resume full history' })
    );
    expect(props.onResumeHistory).toHaveBeenCalledTimes(1);
  });

  it('keeps History as text in reach, in the sheet head rather than a row over the list', () => {
    const toggle = vi.fn();
    const head = document.createElement('span');
    document.body.append(head);
    const props = {
      features: [feature(1)],
      representations: {},
      selectedFeatureNodeId: null,
      parameterValues: {},
      units: 'mm' as const,
      onFeatureContextMenu: vi.fn(),
      onToggleFeatureSuppression: vi.fn(),
      onRollbackAfterFeature: vi.fn(),
      onResumeHistory: vi.fn(),
      onReorderFeature: vi.fn(),
      onEditStep: vi.fn()
    };
    const { container } = render(
      <SheetHeadActionHost.Provider value={head}>
        <CompactHistoryList {...props} historyText={{ open: false, toggle }} />
      </SheetHeadActionHost.Provider>
    );
    const button = screen.getByRole('button', { name: 'History as text' });
    // In the page's head beside Close (owner design review N10): the list
    // starts with its first step, not a 44px row holding one button.
    expect(head).toContainElement(button);
    expect(container).not.toContainElement(button);
    expect(
      container.querySelector('.compact-panel-list')?.firstElementChild
    ).toHaveClass('compact-rows');
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
    head.remove();
  });

  it('reopens a refused edit of a step from its row, as the regular History does', () => {
    const onReopen = vi.fn();
    const { container, props } = list({
      pendingHistoryStep: {
        title: 'Extrude',
        message: 'The depth must be above zero.',
        onReopen
      },
      editingHistoryFeatureId: 'feature-2'
    });
    const refused = within(row(container, 1)).getByRole('button', {
      name: 'Extrude, edit not applied. Reopen it'
    });
    expect(refused).toHaveTextContent('edit not applied');
    fireEvent.click(refused);
    expect(onReopen).toHaveBeenCalledTimes(1);
    // The row itself still opens the step; no other row carries the refusal.
    expect(props.onEditStep).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.compact-row-refused')).toHaveLength(1);
    expect(container.querySelector('.compact-row-marker.is-pending')).toBe(
      null
    );
  });

  it('says which step blocks a lost pick and shows it, as the regular History does', () => {
    const root = feature(1);
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    const onSelectFeature = vi.fn<(nodeId: string) => void>();
    const { container, props } = list({
      features: [root, feature(2), feature(3), feature(4)],
      failedFeatureIds: new Set([
        'feature-1',
        'feature-3',
        'feature-4'
      ] as FeatureId[]),
      // Step 3 lost its pick to step 1; step 4 failed for its own reason.
      blockedFailures: new Map([
        ['feature-3' as FeatureId, { root, position: 1 }]
      ]),
      onSelectFeature,
      historyDetails: <p>Details</p>
    });
    const blocked = row(container, 2);
    const badge = within(blocked).getByRole('button', {
      name: `Blocked by ${root.name} (#1). Show it`
    });
    expect(badge).toHaveTextContent('blocked by #1');
    expect(badge).toHaveClass('compact-row-blocked');
    expect(badge).toHaveAttribute(
      'title',
      `Blocked by ${root.name} (#1). Its pick was made on the model that step built: repair that step first.`
    );
    expect(
      within(blocked).getByRole('button', { name: /^Step number 3/ })
    ).toHaveAccessibleName(
      /needs repair\s?, blocked by Step number 1 with a long name \(#1\)$/
    );
    // The root and a failure of its own carry no badge.
    expect(container.querySelectorAll('.compact-row-blocked')).toHaveLength(1);

    const scroll = vi.fn();
    row(container, 0).scrollIntoView = scroll;
    fireEvent.click(badge);
    // It selects the root and scrolls to it, staying in the sheet: the
    // blocked step's own edit does not open.
    expect(onSelectFeature).toHaveBeenCalledWith(root.id);
    expect(props.onEditStep).not.toHaveBeenCalled();
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    raf.mockRestore();
  });

  it('scrolls to the row a History details Show button names', () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    function Details() {
      const reveal = useContext(HistoryRevealContext);
      return (
        <button type="button" onClick={() => reveal?.('node-1')}>
          Show step 1
        </button>
      );
    }
    const { container } = list({ historyDetails: <Details /> });
    const scroll = vi.fn();
    row(container, 0).scrollIntoView = scroll;
    fireEvent.click(screen.getByRole('button', { name: 'Show step 1' }));
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    raf.mockRestore();
  });

  it('trails the list with a new step that was not built, which reopens it', () => {
    const onReopen = vi.fn();
    const { container } = list({
      pendingHistoryStep: {
        title: 'Fillet',
        message: 'The radius is too large for these edges.',
        onReopen
      },
      editingHistoryFeatureId: null
    });
    const pending = screen.getByRole('button', {
      name: 'Fillet, not built. Reopen it'
    });
    expect(container.querySelector('.compact-rows')?.lastElementChild).toBe(
      pending.closest('li')
    );
    fireEvent.click(pending);
    expect(onReopen).toHaveBeenCalledTimes(1);
  });

  it('shows a step still being made as not built, with nothing to reopen', () => {
    list({
      features: [],
      pendingHistoryStep: { title: 'Box', message: 'Not built yet.' }
    });
    expect(screen.getByRole('status')).toHaveTextContent('Boxnot built');
    expect(screen.queryByText('No steps yet')).toBeNull();
  });
});

describe('CompactHistoryList over a previewed version (#2431)', () => {
  it('tags the steps the previewed version does not have', () => {
    const { container } = list({
      previewedVersion: {
        featureIds: new Set(['feature-1']),
        bodyIds: new Set(),
        imageIds: new Set(),
        version: {}
      }
    });
    expect(row(container, 0)).not.toHaveClass('is-live-only');
    expect(row(container, 0).querySelector('.compact-row-tag')).toBeNull();
    for (const index of [1, 2]) {
      const marked = row(container, index);
      expect(marked).toHaveClass('is-live-only');
      expect(marked.querySelector('.compact-row-tag')).toHaveTextContent(
        'not in version'
      );
      expect(marked.querySelector('.compact-row-main')).toHaveTextContent(
        'not in the previewed version'
      );
    }
    expect(screen.getByRole('note')).toHaveTextContent(
      'Listing the project, not the previewed version · 2 steps not in it'
    );
  });

  it('adds no note while no version is previewed', () => {
    list();
    expect(screen.queryByRole('note')).toBeNull();
  });
});
