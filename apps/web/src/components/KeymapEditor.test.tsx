import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeymapOverrides } from '@openzcad/shared';
import { setActiveKeymapOverrides } from '../lib/keymap';
import { KeymapEditor } from './KeymapEditor';
import { ShortcutsOverlay } from './ShortcutsOverlay';

function Harness({ onChange }: { onChange(next: KeymapOverrides): void }) {
  const [overrides, setOverrides] = useState<KeymapOverrides>({});
  return (
    <KeymapEditor
      overrides={overrides}
      onChange={(next) => {
        onChange(next);
        setOverrides(next);
      }}
    />
  );
}

function row(commandId: string): HTMLElement {
  return document.querySelector(
    `[data-keymap-command="${commandId}"]`
  ) as HTMLElement;
}

afterEach(() => setActiveKeymapOverrides({}));

describe('KeymapEditor', () => {
  it('adds a key, removes the default and resets', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Toggle the grid'
    });
    fireEvent.click(add);
    expect(add).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(add, { key: 'h', code: 'KeyH' });
    expect(onChange).toHaveBeenLastCalledWith({ 'view-grid': ['G', 'H'] });

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove G from Toggle the grid' })
    );
    expect(onChange).toHaveBeenLastCalledWith({ 'view-grid': ['H'] });
    expect(within(row('view-grid')).getByText('H')).toBeInTheDocument();
    expect(screen.getByText('1 customized')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Reset Toggle the grid' })
    );
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(within(row('view-grid')).getByText('G')).toBeInTheDocument();
  });

  it('moves focus to the next key, then to Add key, after a removal', () => {
    // 13 November review I9: removing a key sent focus to <body>.
    render(<Harness onChange={vi.fn()} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Toggle the grid'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'h', code: 'KeyH' });

    const removeG = screen.getByRole('button', {
      name: 'Remove G from Toggle the grid'
    });
    removeG.focus();
    fireEvent.click(removeG);
    expect(
      screen.getByRole('button', { name: 'Remove H from Toggle the grid' })
    ).toHaveFocus();

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove H from Toggle the grid' })
    );
    expect(
      screen.getByRole('button', { name: 'Add a shortcut for Toggle the grid' })
    ).toHaveFocus();
  });

  it('refuses a taken key, names the command holding it, and moves it on Replace', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Toggle the grid'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'f', code: 'KeyF' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'F is used by Fit view.'
    );
    expect(onChange).not.toHaveBeenCalled();
    // Still listening: the refusal is not the end of the capture.
    expect(add).toHaveAttribute('aria-pressed', 'true');

    // One change for both commands, so neither is saved half moved.
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Replace: use it for Toggle the grid'
      })
    );
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({
      'view-fit': [],
      'view-grid': ['G', 'F']
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(add).toHaveAttribute('aria-pressed', 'false');
    expect(within(row('view-fit')).getByText('Unassigned')).toBeInTheDocument();
  });

  it('names every command Replace takes the key from', () => {
    // M is Measure in View and Move in Build; Front view answers in both, so
    // Replace takes it from each. Only the first was named.
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Front view'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'm', code: 'KeyM' });
    expect(within(row('view-front')).getByRole('alert')).toHaveTextContent(
      'M is used by Measure and Move.'
    );
    fireEvent.click(
      within(row('view-front')).getByRole('button', { name: /^Replace/ })
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      'view-measure': [],
      'tool-transform': [],
      'view-front': ['1', 'M']
    });
  });

  it('names every command holding a default that Reset would take back', () => {
    const onChange = vi.fn();
    render(
      <KeymapEditor
        overrides={{
          'view-fit': ['J'],
          'view-measure': ['M', 'F'],
          'tool-transform': ['F']
        }}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset Fit view' }));
    expect(within(row('view-fit')).getByRole('alert')).toHaveTextContent(
      'F is used by Measure and Move.'
    );
    fireEvent.click(
      within(row('view-fit')).getByRole('button', { name: /^Replace/ })
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ 'tool-transform': [] });
  });

  it('keeps the focus on the row when Replace is pressed from the keyboard', async () => {
    // Replace goes with the refusal it answers, and focus fell to <body>.
    const user = userEvent.setup();
    render(<Harness onChange={vi.fn()} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Toggle the grid'
    });
    add.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('f');
    await user.tab({ shift: true });
    // The grid's own G sits between them.
    const replace = within(row('view-grid')).getByRole('button', {
      name: /^Replace/
    });
    while (document.activeElement !== replace) await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    expect(within(row('view-grid')).getByText('F')).toBeInTheDocument();
    expect(add).toHaveFocus();
    expect(add).toHaveAttribute('aria-pressed', 'false');
  });

  it('refuses a key the command already has', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Toggle the grid'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'g', code: 'KeyG' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'G is already a shortcut for Toggle the grid.'
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(within(row('view-grid')).getAllByText('G')).toHaveLength(1);
  });

  it('keeps Escape for cancelling and lets Settings stay open', () => {
    const onChange = vi.fn();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    render(<Harness onChange={onChange} />);
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Fit view'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'Escape', code: 'Escape' });
    window.removeEventListener('keydown', outside);
    expect(add).toHaveAttribute('aria-pressed', 'false');
    expect(onChange).not.toHaveBeenCalled();
    // Settings closes on a window Escape; the capture keeps it.
    expect(outside).not.toHaveBeenCalled();
  });

  it('refuses a reset whose default another command holds and names it', () => {
    // #2149: Reset fell silently to Unassigned and lost its Reset button.
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove F from Fit view' })
    );
    const add = screen.getByRole('button', {
      name: 'Add a shortcut for Front view'
    });
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: 'f', code: 'KeyF' });
    expect(onChange).toHaveBeenLastCalledWith({
      'view-fit': [],
      'view-front': ['1', 'F']
    });
    onChange.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Fit view' }));
    expect(within(row('view-fit')).getByRole('alert')).toHaveTextContent(
      'F is used by Front view.'
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(
      within(row('view-fit')).getByRole('button', { name: 'Reset Fit view' })
    ).toBeInTheDocument();
    expect(within(row('view-front')).getByText('F')).toBeInTheDocument();

    // Once the user frees F, the same Reset restores it.
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove F from Front view' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset Fit view' }));
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(within(row('view-fit')).getByText('F')).toBeInTheDocument();
    expect(within(row('view-fit')).queryByRole('alert')).toBeNull();
  });

  it('keeps custom keys when Reset cannot restore a displaced default', () => {
    const onChange = vi.fn();
    render(
      <KeymapEditor
        overrides={{ 'view-fit': ['J'], 'view-front': ['1', 'F'] }}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset Fit view' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(within(row('view-fit')).getByText('J')).toBeInTheDocument();
    expect(within(row('view-fit')).getByRole('alert')).toHaveTextContent(
      'F is used by Front view.'
    );
    // Replace finishes the reset: the default comes back from its holder.
    fireEvent.click(
      within(row('view-fit')).getByRole('button', { name: /^Replace/ })
    );
    expect(onChange).toHaveBeenCalledWith({});
  });

  it('asks before it resets every shortcut at once', async () => {
    const onChange = vi.fn();
    render(
      <KeymapEditor
        overrides={{ 'view-grid': ['H'], 'tool-fillet': ['J'] }}
        onChange={onChange}
      />
    );
    expect(screen.getByText('2 customized')).toBeInTheDocument();
    const reset = screen.getByRole('button', { name: 'Reset all shortcuts' });
    fireEvent.click(reset);
    const dialog = screen.getByRole('alertdialog', {
      name: 'Reset 2 custom shortcuts?'
    });
    expect(
      within(dialog).getByRole('button', { name: 'Cancel' })
    ).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(reset);
    fireEvent.click(screen.getByRole('button', { name: 'Reset shortcuts' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({}));
  });

  it('resets at once where destructive actions are not confirmed', async () => {
    const onChange = vi.fn();
    render(
      <KeymapEditor
        overrides={{ 'view-grid': ['H'] }}
        confirmDestructive={false}
        onChange={onChange}
      />
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Reset all shortcuts' })
    );
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('filters the commands by name or by the key they answer to', () => {
    const outside = vi.fn();
    render(<Harness onChange={vi.fn()} />);
    const filter = screen.getByRole('searchbox', { name: 'Filter commands' });
    const shown = () =>
      [...document.querySelectorAll('[data-keymap-command]')].map((element) =>
        element.getAttribute('data-keymap-command')
      );
    const all = shown().length;

    fireEvent.change(filter, { target: { value: 'fit v' } });
    expect(shown()).toEqual(['view-fit']);
    expect(screen.getByText('1 command')).toBeInTheDocument();

    fireEvent.change(filter, { target: { value: 'ctrl+k' } });
    expect(shown()).toEqual(['command-palette']);

    fireEvent.change(filter, { target: { value: 'nothing here' } });
    expect(shown()).toEqual([]);
    expect(
      screen.getByText('No command matches “nothing here”.')
    ).toBeInTheDocument();

    // Escape clears the filter first; Settings closes on the next one.
    window.addEventListener('keydown', outside);
    fireEvent.keyDown(filter, { key: 'Escape' });
    window.removeEventListener('keydown', outside);
    expect(shown()).toHaveLength(all);
    expect(outside).not.toHaveBeenCalled();
  });

  it('shows saved shortcuts as assigned and newly conflicting defaults as unassigned', () => {
    render(
      <KeymapEditor
        overrides={{ 'view-grid': ['5'], 'tool-extrude': ['6'] }}
        onChange={vi.fn()}
      />
    );
    expect(within(row('view-grid')).getByText('5')).toBeInTheDocument();
    expect(within(row('tool-extrude')).getByText('6')).toBeInTheDocument();
    expect(
      within(row('view-back')).getByText('Unassigned')
    ).toBeInTheDocument();
    expect(
      within(row('view-bottom')).getByText('Unassigned')
    ).toBeInTheDocument();
    expect(within(row('view-back')).queryByText('5')).not.toBeInTheDocument();
  });

  it('shows a remap in the shortcut overlay', () => {
    act(() => setActiveKeymapOverrides({ 'view-grid': ['H'] }));
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const grid = screen.getByText('Toggle the grid').closest('.shortcut-row');
    expect(grid).not.toBeNull();
    expect(within(grid as HTMLElement).getByText('H')).toBeInTheDocument();
  });
});
