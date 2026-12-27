import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParameterNode } from '@openzcad/shared';
import { installTouchLongPress } from '../../lib/touchLongPress';
import { ParametersPanel } from '../modelPanels/ParametersPanel';
import { ParameterSwipeList, ParameterSwipeRow } from './ParameterSwipeRow';

function parameter(name: string, expression: string): ParameterNode {
  return {
    id: `node_${name}`,
    kind: 'parameter',
    parameterId: `parameter_${name}`,
    name,
    expression,
    value: Number(expression)
  } as unknown as ParameterNode;
}

function renderList(
  overrides: Partial<ComponentProps<typeof ParametersPanel>> = {}
) {
  const props = {
    parameters: [parameter('w', '60'), parameter('h', 'w / 3')],
    parameterValues: { w: 60, h: 20 },
    onSetParameter: vi.fn(),
    onViewActivityLog: vi.fn(),
    onDeleteParameter: vi.fn(),
    onRenameParameter: vi.fn().mockReturnValue(null),
    onExposeParameter: vi.fn(),
    onDescribeParameter: vi.fn(),
    exposedParameterNames: new Set(['h']),
    bodies: [],
    ...overrides
  };
  const view = render(
    <ParameterSwipeList>
      <ParametersPanel {...props} rowFrame={ParameterSwipeRow} />
    </ParameterSwipeList>
  );
  return { ...view, props };
}

const face = (container: HTMLElement, index: number) =>
  container.querySelectorAll<HTMLElement>('.param-swipe-face')[index]!;
const actionsOf = (container: HTMLElement, index: number) =>
  container
    .querySelectorAll<HTMLElement>('.param-swipe')
    [index]!.querySelector<HTMLElement>('.compact-row-actions')!;

/** Drags a finger across the row's face by `dx`. */
function swipe(target: Element, dx: number) {
  fireEvent.pointerDown(target, {
    pointerId: 1,
    button: 0,
    clientX: 300,
    clientY: 20
  });
  fireEvent.pointerMove(target, {
    pointerId: 1,
    clientX: 300 + dx / 2,
    clientY: 21
  });
  fireEvent.pointerMove(target, {
    pointerId: 1,
    clientX: 300 + dx,
    clientY: 21
  });
  fireEvent.pointerUp(target, { pointerId: 1, clientX: 300 + dx, clientY: 21 });
}

describe('ParameterSwipeRow', () => {
  it('draws a parameter on one line, with no icons for its actions', () => {
    const { container } = renderList();
    expect(container.querySelector('.param-expose')).toBeNull();
    expect(container.querySelector('.row-delete')).toBeNull();
    // The computed value its own element, so the row can place it.
    expect(
      [...container.querySelectorAll('.param-value-text')].map(
        (element) => element.textContent
      )
    ).toEqual(['', '20']);
    const name = screen.getByRole('button', {
      name: 'More actions for parameter w'
    });
    expect(name).toHaveAttribute('aria-haspopup', 'menu');
    expect(name.querySelector('svg')).toBeNull();
  });

  it('opens the row’s menu from its name: Rename, Tweak and Delete', () => {
    const { props } = renderList();
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for parameter w' })
    );
    const menu = screen.getByRole('menu', { name: 'w' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['Rename', 'Show in Tweak', 'Delete', 'Cancel']);
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Show in Tweak' })
    );
    expect(props.onExposeParameter).toHaveBeenCalledWith('w', true);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for parameter h' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from Tweak' }));
    expect(props.onExposeParameter).toHaveBeenCalledWith('h', false);

    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for parameter h' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(props.onDeleteParameter).toHaveBeenCalledWith('h');
  });

  it('renames from the menu, with the caret in the name', () => {
    renderList();
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for parameter w' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(screen.getByLabelText('Rename parameter w')).toHaveFocus();
  });

  it('uncovers Tweak and Delete under a swipe left, one row at a time', () => {
    const { container, props } = renderList();
    expect(actionsOf(container, 0)).toHaveAttribute('aria-hidden', 'true');
    swipe(face(container, 0), -160);
    expect(actionsOf(container, 0)).not.toHaveAttribute('aria-hidden');
    const tweak = within(actionsOf(container, 0)).getByRole('button', {
      name: 'Show w in Tweak mode'
    });
    expect(tweak).toHaveAttribute('aria-pressed', 'false');
    expect(tweak).toHaveAttribute('tabindex', '0');

    // Opening the next row puts the first away.
    swipe(face(container, 1), -160);
    expect(actionsOf(container, 0)).toHaveAttribute('aria-hidden', 'true');
    const shown = within(actionsOf(container, 1)).getByRole('button', {
      name: 'Show h in Tweak mode'
    });
    expect(shown).toHaveAttribute('aria-pressed', 'true');
    expect(shown).toHaveClass('is-on');
    fireEvent.click(
      within(actionsOf(container, 1)).getByRole('button', {
        name: 'Delete parameter h'
      })
    );
    expect(props.onDeleteParameter).toHaveBeenCalledWith('h');
    expect(actionsOf(container, 1)).toHaveAttribute('aria-hidden', 'true');
  });

  it('runs a revealed action on a finger’s tap, not on a drag that comes back', () => {
    const { container, props } = renderList();
    swipe(face(container, 1), -160);
    const remove = within(actionsOf(container, 1)).getByRole('button', {
      name: 'Delete parameter h'
    });
    const finger = { pointerId: 5, pointerType: 'touch', isPrimary: true };
    const at = { clientX: 340, clientY: 30 };
    fireEvent.pointerDown(remove, { ...finger, button: 0, ...at });
    fireEvent.pointerMove(remove, { ...finger, clientX: 300, clientY: 30 });
    fireEvent.pointerMove(remove, { ...finger, ...at });
    fireEvent.pointerUp(remove, { ...finger, ...at });
    expect(props.onDeleteParameter).not.toHaveBeenCalled();
    // A tap is still a tap.
    fireEvent.pointerDown(remove, {
      ...finger,
      pointerId: 6,
      button: 0,
      ...at
    });
    fireEvent.pointerUp(remove, { ...finger, pointerId: 6, ...at });
    expect(props.onDeleteParameter).toHaveBeenCalledWith('h');
  });

  it('closes an open row on a press elsewhere, without also acting', () => {
    const { container } = renderList();
    swipe(face(container, 1), -160);
    const name = screen.getByRole('button', {
      name: 'More actions for parameter w'
    });
    fireEvent.pointerDown(name, { pointerId: 2, button: 0 });
    fireEvent.pointerUp(name, { pointerId: 2, button: 0 });
    fireEvent.click(name);
    expect(actionsOf(container, 1)).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('menu')).toBeNull();
    // The next tap is a tap.
    fireEvent.pointerDown(name, { pointerId: 3, button: 0 });
    fireEvent.click(name);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('closes again under a swipe right', () => {
    const { container } = renderList();
    swipe(face(container, 0), -160);
    swipe(face(container, 0), 160);
    expect(actionsOf(container, 0)).toHaveAttribute('aria-hidden', 'true');
  });

  it('has no swipe where the row has nothing to uncover', () => {
    const { container } = renderList({
      onExposeParameter: undefined,
      onDeleteParameter: undefined
    });
    expect(container.querySelector('.compact-row-actions')).toBeNull();
    swipe(face(container, 0), -160);
    expect(face(container, 0).style.transform).toBe('');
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

    it('opens the row’s menu, and its lift opens nothing more', () => {
      renderList();
      const name = screen.getByRole('button', {
        name: 'More actions for parameter h'
      });
      fireEvent.pointerDown(name, {
        ...finger,
        button: 0,
        clientX: 40,
        clientY: 20
      });
      act(() => timers.shift()?.());
      expect(screen.getByRole('menu', { name: 'h' })).toBeInTheDocument();
      fireEvent.pointerUp(name, { ...finger, clientX: 40, clientY: 20 });
      fireEvent.click(name);
      expect(screen.getAllByRole('menu')).toHaveLength(1);
    });

    it('leaves a hold in the field to the field', () => {
      renderList();
      const field = screen.getByLabelText('Expression for w');
      fireEvent.pointerDown(field, {
        ...finger,
        button: 0,
        clientX: 300,
        clientY: 20
      });
      act(() => timers.shift()?.());
      fireEvent.contextMenu(field);
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  it('keeps the type and the code name in the menu, off the row', async () => {
    const onSetParameterQuantity = vi.fn(async () => null);
    const { container } = renderList({
      parameters: [parameter('plate_t', '8')],
      parameterValues: { plate_t: 8 },
      parametersInUnits: new Set(['plate_t']),
      onSetParameterQuantity
    });
    expect(screen.queryByRole('combobox', { name: /^Type of/ })).toBeNull();
    expect(container.querySelector('.param-unit')).toHaveTextContent('mm');
    expect(screen.queryByText('plate_t')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for parameter plate_t' })
    );
    expect(
      screen.getByRole('menu', { name: 'Plate t · plate_t' })
    ).toBeVisible();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Type/ }));
    const types = screen.getByRole('menu', {
      name: 'Type of Plate t · plate_t'
    });
    fireEvent.click(within(types).getByRole('menuitem', { name: 'Length' }));
    expect(onSetParameterQuantity).toHaveBeenCalledWith('plate_t', 'length');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});
