import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViewerSettings } from '@openzcad/viewport';
import { setActiveKeymapOverrides } from '../lib/keymap';
import { ViewModeBar } from './ViewModeBar';

function renderBar(
  orbitMode: ViewerSettings['orbitMode'],
  onToggleOrbitMode?: () => void,
  extra: Partial<ComponentProps<typeof ViewModeBar>> = {}
) {
  const noop = () => undefined;
  render(
    <ViewModeBar
      settings={{
        showGrid: true,
        displayMode: 'shaded-edges',
        ...(orbitMode ? { orbitMode } : {})
      }}
      projection="perspective"
      measuring={false}
      onMeasure={noop}
      onFit={noop}
      onToggleGrid={noop}
      onView={noop}
      onDisplayMode={noop}
      onToggleXray={noop}
      onToggleProjection={noop}
      {...(onToggleOrbitMode ? { onToggleOrbitMode } : {})}
      {...extra}
    />
  );
}

afterEach(() => setActiveKeymapOverrides({}));

describe('Orbit mode on the View mode bar', () => {
  it('reads pressed in turntable mode, names the mode and its key, and toggles', () => {
    const onToggleOrbitMode = vi.fn();
    renderBar('turntable', onToggleOrbitMode);
    const button = screen.getByRole('button', { name: /^Turntable orbit/ });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe(
      'Turntable orbit (Shift+O) — now: Turntable'
    );
    fireEvent.click(button);
    expect(onToggleOrbitMode).toHaveBeenCalledTimes(1);
  });

  it('reads free when the view carries no orbit mode', () => {
    renderBar(undefined, vi.fn());
    const button = screen.getByRole('button', { name: /^Turntable orbit/ });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-label')).toMatch(/now: Free$/);
  });

  it('names a remapped key', () => {
    act(() => setActiveKeymapOverrides({ 'view-orbit-mode': ['Shift+T'] }));
    renderBar('free', vi.fn());
    expect(
      screen.getByRole('button', { name: /^Turntable orbit/ })
    ).toHaveAccessibleName('Turntable orbit (Shift+T) — now: Free');
  });

  it('draws no orbit button without a handler', () => {
    renderBar('free');
    expect(
      screen.queryByRole('button', { name: /^Turntable orbit/ })
    ).toBeNull();
  });
});

describe('the View mode bar’s order (I52)', () => {
  it('keeps Build’s instrument order, Section and the Display menu included', () => {
    const onToggleSection = vi.fn();
    renderBar('free', vi.fn(), { onToggleSection });
    const names = screen
      .getByRole('toolbar', { name: 'View tools' })
      // Its "…" is drawn only where the window is too short for these.
      .querySelectorAll('button:not([hidden])');
    expect(
      [...names].map((button) => button.getAttribute('aria-label'))
    ).toEqual([
      'Measure',
      'Fit view (F)',
      'Toggle grid (G)',
      'Orthographic projection (P) — now: Perspective',
      'Turntable orbit (Shift+O) — now: Free',
      'Section view — now: Off',
      'Display mode (W) — now: Shaded + edges',
      'Standard views'
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Section view/ }));
    expect(onToggleSection).toHaveBeenCalledTimes(1);
  });

  it('greys Section with nothing to cut', () => {
    const onToggleSection = vi.fn();
    renderBar('free', undefined, { onToggleSection, nothingToSection: true });
    const section = screen.getByRole('button', { name: /^Section view/ });
    expect(section).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(section);
    expect(onToggleSection).not.toHaveBeenCalled();
  });

  it('reaches X-ray from the Display menu', () => {
    const onToggleXray = vi.fn();
    renderBar('free', undefined, { onToggleXray });
    fireEvent.click(screen.getByRole('button', { name: /^Display mode/ }));
    fireEvent.click(screen.getByRole('button', { name: /^X-ray/ }));
    expect(onToggleXray).toHaveBeenCalledTimes(1);
  });
});

describe('Standard views on the View mode bar', () => {
  it('hands the keyboard to its button when a shortcut closes it', () => {
    renderBar('free');
    const trigger = screen.getByRole('button', { name: 'Standard views' });
    fireEvent.click(trigger);
    const top = screen.getByRole('button', { name: 'Top view (2)' });
    top.focus();
    fireEvent.keyDown(top, { key: 'g' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();

    // Elsewhere it stays.
    fireEvent.click(trigger);
    const fit = screen.getByRole('button', { name: /^Fit view/ });
    fit.focus();
    fireEvent.keyDown(fit, { key: 'g' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(fit).toHaveFocus();
  });
});

describe('Undo and Redo on the View mode bar', () => {
  // The desktop had them in Build alone, so an edit made in Tweak or
  // Assemble could be taken back only by those who knew the key.
  it('leads the bar with the pair, greyed with the reason when spent', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    renderBar('turntable', undefined, {
      history: { canUndo: true, canRedo: false, onUndo, onRedo }
    });
    const names = screen
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'));
    expect(names.slice(0, 2)).toEqual(['Undo', 'Redo']);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledOnce();
    const redo = screen.getByRole('button', { name: 'Redo' });
    expect(redo).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(redo);
    expect(onRedo).not.toHaveBeenCalled();
    fireEvent.focus(redo);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Nothing to redo');
  });

  it('leaves them out where the history cannot be stepped', () => {
    renderBar('turntable');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});
