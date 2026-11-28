import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { enterSkipsExactEntry } from '../lib/exactEntryShortcut';
import { SectionHidesEditNotice } from './SectionHidesEditNotice';

describe('SectionHidesEditNotice', () => {
  // Enter on Turn off section is the button's: the workspace's key handler
  // read it as the armed pick's value entry and opened the keypad instead.
  it('keeps Enter on Turn off section to the button', () => {
    const onTurnOff = vi.fn();
    render(<SectionHidesEditNotice onTurnOff={onTurnOff} />);
    const turnOff = screen.getByRole('button', { name: 'Turn off section' });
    expect(enterSkipsExactEntry(turnOff)).toBe(true);
    fireEvent.click(turnOff);
    expect(onTurnOff).toHaveBeenCalledOnce();
  });
});
