import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BodyRepresentation, ParameterNode } from '@openzcad/shared';
import { ParametersPanel, parameterCount } from './ParametersPanel';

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

function renderPanel(
  overrides: Partial<ComponentProps<typeof ParametersPanel>> = {}
) {
  const props: ComponentProps<typeof ParametersPanel> = {
    parameters: [],
    parameterValues: {},
    onSetParameter: vi.fn(),
    onViewActivityLog: vi.fn(),
    onDeleteParameter: vi.fn(),
    onRenameParameter: vi.fn().mockReturnValue(null),
    onExposeParameter: vi.fn(),
    onDescribeParameter: vi.fn(),
    exposedParameterNames: new Set(),
    bodies: [],
    ...overrides
  };
  return render(<ParametersPanel {...props} />);
}

describe('ParametersPanel', () => {
  it('offers a new parameter and a hint while there are none', () => {
    const { container } = renderPanel();
    expect(container.querySelector('.param-list')).not.toBeNull();
    expect(screen.getByLabelText('New parameter name')).toBeInTheDocument();
    expect(screen.getByText(/and use it in any feature field/)).toHaveClass(
      'sidebar-hint'
    );
    expect(parameterCount([])).toBe(0);
  });

  it('lists each parameter with its expression and drops the hint', () => {
    const parameters = [parameter('w', '60'), parameter('h', '20')];
    renderPanel({ parameters, parameterValues: { w: 60, h: 20 } });
    expect(screen.getByLabelText('Expression for w')).toHaveValue('60');
    expect(screen.getByLabelText('Expression for h')).toHaveValue('20');
    expect(screen.queryByText(/and use it in any feature field/)).toBeNull();
    expect(parameterCount(parameters)).toBe(2);
  });

  describe('under a finger', () => {
    const media = window.matchMedia;
    beforeEach(() => {
      window.matchMedia = ((query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
      window.matchMedia = media;
    });

    it('keeps the Tweak toggle and Delete in one menu at the row’s end', () => {
      const onExposeParameter = vi.fn();
      const onDeleteParameter = vi.fn();
      renderPanel({
        parameters: [parameter('w', '60')],
        parameterValues: { w: 60 },
        exposedParameterNames: new Set(['w']),
        onExposeParameter,
        onDeleteParameter
      });
      expect(
        screen.queryByRole('button', { name: 'Delete parameter w' })
      ).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Hide w in Tweak mode' })
      ).toBeNull();
      // The name still renames; the menu is a button of its own.
      expect(
        screen.getByRole('button', { name: 'Rename parameter w' })
      ).toBeInTheDocument();
      const more = screen.getByRole('button', {
        name: 'More actions for parameter w'
      });
      fireEvent.click(more);
      expect(more).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Hide from Tweak' })
      );
      expect(onExposeParameter).toHaveBeenCalledWith('w', false);
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.click(more);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      expect(onDeleteParameter).toHaveBeenCalledWith('w');
    });
  });

  it('opens a row’s actions on a right-click, but not over its field', () => {
    const onDeleteParameter = vi.fn();
    const onExposeParameter = vi.fn();
    renderPanel({
      parameters: [
        { name: 'w', expression: '30', parameterId: 'p1' }
      ] as unknown as ParameterNode[],
      parameterValues: { w: 30 },
      onDeleteParameter,
      onExposeParameter
    });
    // The field keeps the browser's own menu: Paste is there.
    fireEvent.contextMenu(screen.getByLabelText('Expression for w'));
    expect(screen.queryByRole('menu')).toBeNull();

    const name = screen.getByRole('button', { name: 'Rename parameter w' });
    expect(fireEvent.contextMenu(name)).toBe(false);
    const menu = within(screen.getByRole('menu', { name: 'w' }));
    expect(
      menu.getAllByRole('menuitem').map((item) => item.textContent)
    ).toEqual(expect.arrayContaining(['Rename', 'Show in Tweak', 'Delete']));
    fireEvent.click(menu.getByRole('menuitem', { name: 'Show in Tweak' }));
    expect(onExposeParameter).toHaveBeenCalledWith('w', true);
    fireEvent.contextMenu(name);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(onDeleteParameter).toHaveBeenCalledWith('w');
  });

  it('offers the bodies it is given to a new toggle parameter', () => {
    renderPanel({
      bodies: [
        { bodyId: 'body-1', name: 'Plate', consumed: false }
      ] as unknown as BodyRepresentation[],
      onConfigureToggle: vi.fn()
    });
    fireEvent.click(screen.getByRole('radio', { name: 'On/off' }));
    const editor = within(
      screen.getByRole('group', { name: 'Show these bodies when on' })
    );
    expect(editor.getByLabelText('Plate')).toBeInTheDocument();
    // Said, not drawn as a field with nothing to press.
    expect(editor.getByText(/^It starts on\. Off hides/)).toBeInTheDocument();
    expect(screen.queryByText('Starts', { exact: true })).toBeNull();
  });

  describe('the print clearance (L09)', () => {
    const unset = { stored: undefined, value: null, error: null };

    it('is shown only when the workspace passes one, read-only without a setter', () => {
      renderPanel();
      expect(screen.queryByLabelText('Print clearance')).toBeNull();
      renderPanel({ printClearance: unset });
      expect(screen.getByLabelText('Print clearance')).toHaveAttribute(
        'readonly'
      );
      expect(
        screen.queryByRole('button', { name: 'Set print clearance' })
      ).toBeNull();
    });

    it('sets a length, an expression, or clears it', async () => {
      const onSet = vi.fn().mockReturnValue(null);
      const { rerender } = renderPanel({
        printClearance: unset,
        onSetPrintClearance: onSet,
        units: 'inch'
      });
      const input = screen.getByLabelText('Print clearance');
      expect(input).toHaveAttribute('placeholder', 'none');
      // The unit stands beside the field, as a parameter's does.
      expect(input.closest('form')).toHaveTextContent(/^Print clearancein/);
      // Nothing typed and nothing stored: nothing to set or clear.
      expect(
        screen.queryByRole('button', { name: /print clearance$/ })
      ).toBeNull();
      fireEvent.change(input, { target: { value: '0.008' } });
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Set print clearance' })
        );
      });
      expect(onSet).toHaveBeenLastCalledWith(0.008);
      fireEvent.change(input, { target: { value: ' 0.2 mm ' } });
      await act(async () => {
        fireEvent.submit(input.closest('form')!);
      });
      expect(onSet).toHaveBeenLastCalledWith('0.2 mm');
      rerender(
        <ParametersPanel
          parameters={[]}
          parameterValues={{}}
          onSetParameter={vi.fn()}
          onViewActivityLog={vi.fn()}
          onDeleteParameter={vi.fn()}
          onRenameParameter={vi.fn()}
          onExposeParameter={vi.fn()}
          onDescribeParameter={vi.fn()}
          exposedParameterNames={new Set()}
          bodies={[]}
          units="inch"
          printClearance={{ stored: '0.2 mm', value: 0.2 / 25.4, error: null }}
          onSetPrintClearance={onSet}
        />
      );
      expect(screen.getByLabelText('Print clearance')).toHaveValue('0.2 mm');
      expect(
        screen.getByText(/0\.0079 in radial gap for printed threads and gears/)
      ).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Clear print clearance' })
        );
      });
      expect(onSet).toHaveBeenLastCalledWith(null);
    });

    it('says why a value was refused, and why a stored one does not resolve', async () => {
      renderPanel({
        printClearance: unset,
        onSetPrintClearance: () => 'Expected a length.'
      });
      const input = screen.getByLabelText('Print clearance');
      fireEvent.change(input, { target: { value: '5 deg' } });
      await act(async () => {
        fireEvent.submit(input.closest('form')!);
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Expected a length. Not changed.'
      );
      expect(input).toHaveValue('5 deg');
      expect(input).toHaveAttribute('aria-invalid', 'true');
    });

    it('shows a stored clearance that no longer resolves', () => {
      renderPanel({
        printClearance: {
          stored: 'gap',
          value: null,
          error: 'Print clearance: must be zero or more.'
        }
      });
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Print clearance: must be zero or more.'
      );
    });
  });
});
