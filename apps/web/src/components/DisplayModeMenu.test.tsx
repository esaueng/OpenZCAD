import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DisplayMode } from '@openzcad/viewport';
import { DisplayModeMenu, isWorkspaceShortcutKey } from './DisplayModeMenu';
import { analysisRuntime } from '../lib/analysis/analysisRuntime';

function renderMenu(displayMode: DisplayMode = 'shaded-edges', xray = false) {
  const onDisplayMode = vi.fn();
  const onToggleXray = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <DisplayModeMenu
      variant="rail"
      settings={{ displayMode, xray }}
      onDisplayMode={onDisplayMode}
      onToggleXray={onToggleXray}
      onOpenChange={onOpenChange}
    />
  );
  const trigger = screen.getByRole('button', { name: /^Display mode/ });
  const menu = () => within(screen.getByRole('group', { name: 'Display' }));
  return { trigger, menu, onDisplayMode, onToggleXray, onOpenChange };
}

describe('the Display menu (I52)', () => {
  afterEach(() => analysisRuntime.reset());

  it('switches an M09 analysis on and off, one at a time, and names it', () => {
    const { trigger, menu } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.click(menu().getByRole('button', { name: 'Draft analysis' }));
    expect(analysisRuntime.get().request).toEqual({
      kind: 'draft',
      pull: { x: 0, y: 0, z: 1 },
      minimumDegrees: 1
    });
    // The menu closes on a choice; the button says what is on.
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAccessibleName(
      'Display mode (W) — now: Shaded + edges · Draft analysis'
    );
    fireEvent.click(trigger);
    const draft = menu().getByRole('button', { name: 'Draft analysis' });
    expect(draft).toHaveAttribute('aria-pressed', 'true');
    // Another analysis replaces it: one at a time.
    fireEvent.click(menu().getByRole('button', { name: 'Zebra analysis' }));
    expect(analysisRuntime.get().request).toEqual({
      kind: 'zebra',
      stripes: 12
    });
    fireEvent.click(trigger);
    fireEvent.click(menu().getByRole('button', { name: 'Zebra analysis' }));
    expect(analysisRuntime.get().request).toBeNull();
  });

  it('lists the three modes, X-ray and the analyses, marking what is on', () => {
    const { trigger, menu, onOpenChange } = renderMenu('shaded', true);
    expect(trigger).toHaveAccessibleName(
      'Display mode (W) — now: Shaded · X-ray'
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    const items = menu().getAllByRole('button');
    expect(items.map((item) => item.textContent)).toEqual([
      'Shaded + edges',
      'Shaded',
      'Wireframe',
      expect.stringMatching(/^X-ray/),
      'Draft',
      'Curvature',
      'Zebra',
      'Thickness'
    ]);
    expect(items.map((item) => item.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
      'true',
      'false',
      'false',
      'false',
      'false'
    ]);
    expect(menu().getByRole('button', { name: 'X-ray (Shift+X)' })).toBe(
      items[3]
    );
  });

  it('shows the model in the mode picked, closes, and hands the keyboard back', () => {
    const { trigger, menu, onDisplayMode } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.click(menu().getByRole('button', { name: 'Wireframe' }));
    expect(onDisplayMode).toHaveBeenCalledWith('wireframe');
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('switches X-ray and stays open, so a mode can be picked under it', () => {
    const { trigger, menu, onToggleXray } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.click(menu().getByRole('button', { name: /^X-ray/ }));
    expect(onToggleXray).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'Display' })).toBeDefined();
  });

  it('closes on Escape, on a press outside, and on a shortcut', () => {
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();

    fireEvent.click(trigger);
    // S arms Sketch: the menu steps aside rather than stand over it.
    fireEvent.keyDown(trigger, { key: 's' });
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
  });

  it('hands the keyboard to its button when a shortcut closes it', () => {
    const { trigger, menu } = renderMenu();
    fireEvent.click(trigger);
    // Tab put the keyboard on an item, which leaves with the menu.
    const item = menu().getByRole('button', { name: 'Wireframe' });
    item.focus();
    fireEvent.keyDown(item, { key: 'g' });
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('leaves the keyboard where it is outside the menu', () => {
    const { trigger, menu } = renderMenu();
    const outside = document.createElement('button');
    document.body.append(outside);
    onTestFinished(() => outside.remove());

    // A shortcut pressed from elsewhere, with the menu open.
    fireEvent.click(trigger);
    outside.focus();
    fireEvent.keyDown(outside, { key: 'g' });
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(outside).toHaveFocus();

    // A press elsewhere closes it, and what was pressed has the keyboard.
    fireEvent.click(trigger);
    menu().getByRole('button', { name: 'Wireframe' }).focus();
    fireEvent.pointerDown(outside);
    outside.focus();
    expect(screen.queryByRole('group', { name: 'Display' })).toBeNull();
    expect(outside).toHaveFocus();
  });
});

describe('isWorkspaceShortcutKey', () => {
  const press = (init: KeyboardEventInit, target?: EventTarget) => {
    const event = new KeyboardEvent('keydown', init);
    if (target) Object.defineProperty(event, 'target', { value: target });
    return isWorkspaceShortcutKey(event);
  };

  it('takes a bare printable key and nothing typed into a field', () => {
    expect(press({ key: 's' })).toBe(true);
    expect(press({ key: '1' })).toBe(true);
    expect(press({ key: 's', ctrlKey: true })).toBe(false);
    expect(press({ key: 'Tab' })).toBe(false);
    expect(press({ key: ' ' })).toBe(false);
    expect(press({ key: 's' }, document.createElement('input'))).toBe(false);
  });
});
