import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompactPanelSheet } from './CompactPanelSheet';
import type { CompactPanels } from './compactSlots';
import { COMPACT_SIDE_SHEET_MEDIA } from './panelSheet';

function panels(overrides: Partial<CompactPanels> = {}): CompactPanels {
  return {
    open: 'bodies',
    available: ['history', 'bodies'],
    disabledReason: null,
    content: <p>Objects</p>,
    onOpen: vi.fn(),
    warningCount: 0,
    onStageCovered: vi.fn(),
    ...overrides
  };
}

/** A screen whose orientation media matches `landscape` or not. */
function held(landscape: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: landscape && query === COMPACT_SIDE_SHEET_MEDIA,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CompactPanelSheet', () => {
  // Owner design review N11: held landscape, a panel rose at the stage's
  // side over a model framed on the whole stage, and the cube stepped left
  // onto it.
  it('asks for the model clear of the side sheet once it has risen', async () => {
    held(true);
    const slot = panels();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    // Not at once: the sheet is still rising.
    expect(slot.onStageCovered).not.toHaveBeenCalled();
    await waitFor(() => expect(slot.onStageCovered).toHaveBeenCalledTimes(1));
  });

  it('leaves the camera alone across the foot, upright', async () => {
    held(false);
    const slot = panels();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(slot.onStageCovered).not.toHaveBeenCalled();
  });

  it('asks once, not again as the panel changes', async () => {
    held(true);
    const slot = panels();
    const { rerender } = render(
      <CompactPanelSheet panels={slot} segments={false} />
    );
    await waitFor(() => expect(slot.onStageCovered).toHaveBeenCalledTimes(1));
    rerender(
      <CompactPanelSheet
        panels={{ ...slot, open: 'history' }}
        segments={false}
      />
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(slot.onStageCovered).toHaveBeenCalledTimes(1);
  });
});
