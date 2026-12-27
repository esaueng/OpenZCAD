import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CompactActionSheet from './CompactActionSheet';

const MENU = {
  x: 10,
  y: 10,
  heading: 'Box 1',
  items: [
    { id: 'edit', label: 'Edit properties' },
    {
      id: 'duplicate',
      label: 'Duplicate',
      disabled: true,
      detail: 'Duplicate covers Move and Mirror steps only.'
    },
    { id: 'delete', label: 'Delete', danger: true, section: true }
  ]
};

describe('CompactActionSheet', () => {
  it('lists the menu’s items under its heading, with a reason on a disabled one', () => {
    render(
      <CompactActionSheet menu={MENU} onSelect={vi.fn()} onClose={vi.fn()} />
    );
    const sheet = screen.getByRole('menu', { name: 'Box 1' });
    expect(sheet).toHaveFocus();
    expect(screen.getByRole('menuitem', { name: /^Duplicate/ })).toBeDisabled();
    expect(
      screen.getByText('Duplicate covers Move and Mirror steps only.')
    ).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveClass(
      'is-danger'
    );
  });

  it('runs an item and closes', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <CompactActionSheet menu={MENU} onSelect={onSelect} onClose={onClose} />
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit properties' }));
    expect(onSelect).toHaveBeenCalledWith('edit');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Cancel, Escape and a tap outside, running nothing', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      <CompactActionSheet menu={MENU} onSelect={onSelect} onClose={onClose} />
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerDown(
      container.querySelector('.compact-action-sheet-scrim')!
    );
    // A press on the sheet itself is not outside it.
    fireEvent.pointerDown(container.querySelector('.compact-action-sheet')!);
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is a popover at its press on a tablet, kept inside the window', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.setAttribute('data-tablet', 'true');
    document.body.append(shell);
    const size = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 280, 400));
    const onClose = vi.fn();
    try {
      const at = (x: number, y: number) => {
        const { container, unmount } = render(
          <CompactActionSheet
            menu={{ ...MENU, x, y }}
            onSelect={vi.fn()}
            onClose={onClose}
          />
        );
        const menu = screen.getByRole('menu', { name: 'Box 1' });
        const place = [menu.style.left, menu.style.top];
        expect(
          container.querySelector('.compact-action-sheet-scrim')
        ).toHaveClass('is-popover');
        return { container, place, unmount };
      };
      const near = at(120, 90);
      expect(near.place).toEqual(['120px', '90px']);
      // A tap outside is its way out; a sheet's Cancel is not drawn.
      expect(screen.queryByRole('menuitem', { name: 'Cancel' })).toBeNull();
      fireEvent.pointerDown(
        near.container.querySelector('.compact-action-sheet-scrim')!
      );
      expect(onClose).toHaveBeenCalledTimes(1);
      near.unmount();
      const corner = at(window.innerWidth - 10, window.innerHeight - 10);
      expect(corner.place).toEqual([
        `${window.innerWidth - 288}px`,
        `${window.innerHeight - 408}px`
      ]);
    } finally {
      size.mockRestore();
      shell.remove();
    }
  });

  it('is deaf while it fades out', () => {
    const onClose = vi.fn();
    const { container } = render(
      <CompactActionSheet
        menu={MENU}
        closing
        onSelect={vi.fn()}
        onClose={onClose}
      />
    );
    expect(
      container.querySelector('.compact-action-sheet-scrim')
    ).toHaveAttribute('inert');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
