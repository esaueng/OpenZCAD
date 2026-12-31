import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShortcutsOverlay } from './ShortcutsOverlay';
import { WORKSPACE_TOUR_STEPS } from '../lib/workspaceTour';

describe('ShortcutsOverlay', () => {
  it('offers a modeling workflow and returns to the workspace tour', () => {
    const onTour = vi.fn();
    render(<ShortcutsOverlay onClose={vi.fn()} onTour={onTour} />);
    expect(
      screen.getByRole('heading', { name: 'Modeling guide' })
    ).toBeVisible();
    // The steps the button opens, not a separate list of its own (I17).
    const steps = Array.from(
      document.querySelectorAll('.shortcuts-guide > li strong')
    ).map((title) => title.textContent);
    expect(steps).toEqual(WORKSPACE_TOUR_STEPS.map((step) => `${step.title}:`));
    fireEvent.click(
      screen.getByRole('button', { name: 'Open modeling guide' })
    );
    expect(onTour).toHaveBeenCalledOnce();
  });
  it('is named by the title it shows', () => {
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Help & controls' });
    expect(
      within(dialog).getByRole('heading', { name: 'Help & controls' })
    ).toBeInTheDocument();
  });

  it('writes keys as the workspace does, and the mode key as a step (I21, I24)', () => {
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Help & controls' });
    const keys = Array.from(dialog.querySelectorAll('kbd')).map(
      (kbd) => kbd.textContent ?? ''
    );
    // happy-dom is not a Mac: "Ctrl+…", as tooltips and menus write it.
    expect(keys).toContain('Ctrl+Shift+M');
    expect(keys.some((key) => key.includes('Ctrl/Cmd'))).toBe(false);
    expect(keys.some((key) => key.includes(' + '))).toBe(false);
    expect(within(dialog).getByText('Next workspace mode')).toBeVisible();
  });

  it('leads with gestures on a touch-only device, keys folded', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('hover: none'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    })) as unknown as typeof window.matchMedia;
    try {
      render(<ShortcutsOverlay onClose={vi.fn()} />);
      const list = screen.getByRole('region', { name: 'Controls list' });
      const headings = Array.from(list.querySelectorAll('h3')).map(
        (heading) => heading.textContent
      );
      expect(headings.slice(0, 2)).toEqual([
        'Modeling guide',
        'Touch gestures'
      ]);
      const fold = within(list)
        .getByText('Keyboard and mouse')
        .closest('details')!;
      expect(fold.open).toBe(false);
      expect(within(fold).getByText('Next workspace mode')).toBeInTheDocument();
      expect(
        Array.from(list.querySelectorAll('kbd')).filter(
          (key) => !fold.contains(key)
        )
      ).toHaveLength(8);
    } finally {
      window.matchMedia = original;
    }
  });

  it('opens on its list, with a ring only once focus comes back to it', () => {
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const list = screen.getByRole('region', { name: 'Controls list' });
    expect(list).toHaveFocus();
    expect(list).toHaveAttribute('data-opened');
    act(() => screen.getByRole('button', { name: /close/i }).focus());
    act(() => list.focus());
    expect(list).not.toHaveAttribute('data-opened');
  });

  it('marks that more lies below until only its own padding is left', () => {
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const list = screen.getByRole('region', { name: 'Controls list' });
    const dialog = screen.getByRole('dialog', { name: 'Help & controls' });
    list.style.paddingBottom = '16px';
    Object.defineProperty(list, 'clientHeight', { value: 400 });
    Object.defineProperty(list, 'scrollHeight', { value: 1000 });
    fireEvent.scroll(list);
    expect(dialog).toHaveAttribute('data-more');
    list.scrollTop = 585;
    fireEvent.scroll(list);
    expect(dialog).not.toHaveAttribute('data-more');
  });

  it('marks that more lies below when a folded part opens at the end', () => {
    // Opening it lengthens the list without resizing its box or scrolling.
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const list = screen.getByRole('region', { name: 'Controls list' });
    const dialog = screen.getByRole('dialog', { name: 'Help & controls' });
    let height = 400;
    Object.defineProperty(list, 'clientHeight', { value: 400 });
    Object.defineProperty(list, 'scrollHeight', { get: () => height });
    fireEvent.scroll(list);
    expect(dialog).not.toHaveAttribute('data-more');
    height = 1000;
    act(() => void list.firstElementChild!.dispatchEvent(new Event('toggle')));
    expect(dialog).toHaveAttribute('data-more');
  });

  it('lets the keyboard reach and scroll the whole list', () => {
    // Close was the only tab stop, so the half of the reference below the
    // fold could not be scrolled into view without a mouse.
    render(<ShortcutsOverlay onClose={vi.fn()} />);
    const list = screen.getByRole('region', { name: 'Controls list' });
    expect(list).toHaveClass('shortcuts-grid');
    expect(list.tabIndex).toBe(0);
    expect(
      within(list).getByRole('heading', { name: 'Context & direct modeling' })
    ).toBeInTheDocument();
  });
});
