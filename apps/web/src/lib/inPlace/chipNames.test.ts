import { describe, expect, it, vi } from 'vitest';
import {
  commandChipName,
  commandChipText,
  createChipEntryButton,
  nameCommandChip,
  prepareCommandChip,
  spokenChipText,
  spokenValueName
} from './chipNames';

describe('command chip names', () => {
  it('speaks glyph labels as words', () => {
    expect(spokenValueName('⌀')).toBe('Diameter');
    expect(spokenValueName('R')).toBe('Radius');
    expect(spokenValueName('×')).toBe('Scale');
    expect(spokenValueName('Counterbore ⌀')).toBe('Counterbore diameter');
    expect(spokenValueName('Depth')).toBe('Depth');
  });

  it('writes every chip as name, value, unit', () => {
    const text = (
      label: string,
      value: string,
      unit: string,
      vector?: string
    ) => commandChipText(label, vector, value, unit, 'mm');
    expect(text('Radius', '2', 'length')).toBe('Radius 2 mm');
    expect(text('Count', '3', 'count')).toBe('Count 3');
    expect(text('X', '0', 'count', 'Direction')).toBe('Direction X 0');
    expect(text('X', '4', 'length', 'Point')).toBe('X 4 mm');
    expect(text('×', '1.5', 'count')).toBe('Scale 1.5');
    expect(text('Angle', '45', 'angle')).toBe('45°');
    // The keypad's word for the value, in every tool alike.
    expect(text('R', '2', 'length')).toBe('Radius 2 mm');
    expect(text('⌀', '6', 'length')).toBe('⌀ 6 mm');
    expect(text('Draft', '3', 'angle')).toBe('Draft 3°');
  });

  it('names the value and its unit', () => {
    expect(commandChipName('⌀', '6', 'length', 'mm')).toBe('Diameter 6 mm');
    expect(commandChipName('Angle', '270', 'angle', 'mm')).toBe(
      'Angle 270 degrees'
    );
    expect(commandChipName('Count', '4', 'count', 'mm')).toBe('Count 4');
    expect(commandChipName('×', '1.5', 'number', 'in')).toBe('Scale 1.5');
    expect(commandChipName('U · along −Y', '0', 'length', 'in')).toBe(
      'U · along −Y 0 in'
    );
  });
});

describe('command chip controls', () => {
  it('opens from the keyboard without the press reaching the workspace', () => {
    const chip = document.createElement('div');
    document.body.appendChild(chip);
    const open = vi.fn();
    const workspace = vi.fn();
    window.addEventListener('keydown', workspace);
    try {
      prepareCommandChip(chip, open);
      expect(chip).toHaveAttribute('role', 'button');
      expect(chip.tabIndex).toBe(0);
      for (const key of ['Enter', ' ']) {
        chip.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        );
      }
      chip.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', bubbles: true })
      );
      chip.click();
      expect(open).toHaveBeenCalledTimes(3);
      // Only the unrelated key reaches the workspace's shortcuts.
      expect(workspace).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', workspace);
      chip.remove();
    }
  });

  it('hands a click to what lies under it when that takes it (#2123)', () => {
    const chip = document.createElement('div');
    const open = vi.fn();
    let pointUnder = true;
    const passClick = vi.fn(() => pointUnder);
    prepareCommandChip(chip, open, passClick);
    const pointerClick = () =>
      chip.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    // A sketch point under the chip is picked; the keypad stays shut.
    pointerClick();
    expect(passClick).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    // A click with no pointer behind it (assistive activation) opens it.
    chip.click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(passClick).toHaveBeenCalledTimes(1);
    // Nothing under it: the chip opens its keypad as before.
    pointUnder = false;
    pointerClick();
    expect(open).toHaveBeenCalledTimes(2);
    // The keyboard always opens the keypad.
    chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(open).toHaveBeenCalledTimes(3);
    expect(passClick).toHaveBeenCalledTimes(2);
  });

  it('keeps the accessible name in step with the value', () => {
    const chip = document.createElement('div');
    nameCommandChip(chip, 'Radius 2 mm');
    expect(chip).toHaveAttribute('aria-label', 'Radius 2 mm');
    nameCommandChip(chip, undefined);
    expect(chip).not.toHaveAttribute('aria-label');
  });
});

describe('drag chip names', () => {
  it('speaks the offset chip text as words', () => {
    expect(spokenChipText('R 2 mm')).toBe('Radius 2 mm');
    expect(spokenChipText('Total 30.5 mm')).toBe('Total 30.5 mm');
    expect(spokenChipText('-4 mm')).toBe('Value -4 mm');
    expect(spokenChipText('12°')).toBe('Value 12°');
    expect(spokenChipText('Pick a face')).toBe('Pick a face');
  });
});

describe('drag chip entry button', () => {
  it('is a real button whose activation reaches the chip, not the workspace', () => {
    const chip = document.createElement('div');
    const entry = createChipEntryButton();
    chip.append(entry);
    document.body.appendChild(chip);
    const opened = vi.fn();
    const workspace = vi.fn();
    chip.addEventListener('click', opened);
    window.addEventListener('keydown', workspace);
    try {
      expect(entry.type).toBe('button');
      entry.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
      expect(workspace).not.toHaveBeenCalled();
      // Marked as a keyboard opening, so the keypad hands focus back.
      expect(entry).toHaveAttribute('data-keypad-return-focus');
      entry.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(entry).not.toHaveAttribute('data-keypad-return-focus');
      entry.click();
      expect(opened).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('keydown', workspace);
      chip.remove();
    }
  });
});
