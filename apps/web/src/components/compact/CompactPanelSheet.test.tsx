import { act, render, waitFor } from '@testing-library/react';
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

/**
 * A screen held landscape or not, that can be turned: `turn` changes the
 * side-sheet media and tells its listeners, as a rotation does.
 */
function held(landscape: boolean) {
  let matches = landscape;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return matches && query === COMPACT_SIDE_SHEET_MEDIA;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        listeners.delete(listener)
    }))
  );
  return {
    turn(next: boolean) {
      matches = next;
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    }
  };
}

/** A slot whose requests hand back a withdraw spy. */
function asking() {
  const withdraw = vi.fn();
  const onStageCovered = vi.fn((_options?: { since?: number }) => withdraw);
  return { slot: panels({ onStageCovered }), onStageCovered, withdraw };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CompactPanelSheet', () => {
  // Owner design review N11: held landscape, a panel rose at the stage's
  // side over a model framed on the whole stage, and the cube stepped left
  // onto it.
  it('asks for the model clear of the side sheet once it has risen', async () => {
    held(true);
    const { slot, onStageCovered } = asking();
    const before = performance.now();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    // Not at once: the sheet is still rising.
    expect(onStageCovered).not.toHaveBeenCalled();
    await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
    // Stamped with when the sheet opened, not when it settled: a view the
    // user asks for while it rises wins (review of #2712).
    const since = onStageCovered.mock.calls[0]![0]!.since!;
    expect(since).toBeGreaterThanOrEqual(before);
    expect(since).toBeLessThan(performance.now() - 200);
  });

  it('leaves the camera alone across the foot, upright', async () => {
    held(false);
    const { slot, onStageCovered } = asking();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    await settle();
    expect(onStageCovered).not.toHaveBeenCalled();
  });

  it('asks once, not again as the panel changes', async () => {
    held(true);
    const { slot, onStageCovered, withdraw } = asking();
    const { rerender } = render(
      <CompactPanelSheet panels={slot} segments={false} />
    );
    await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
    rerender(
      <CompactPanelSheet
        panels={{ ...slot, open: 'history' }}
        segments={false}
      />
    );
    await settle();
    expect(onStageCovered).toHaveBeenCalledTimes(1);
    expect(withdraw).not.toHaveBeenCalled();
  });

  // Review of #2712: turned upright while the side sheet still rose, the
  // request fired anyway and the viewer reframed above the foot sheet.
  it('never asks when turned upright before the sheet settles', async () => {
    const screen = held(true);
    const { slot, onStageCovered } = asking();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    screen.turn(false);
    await settle();
    expect(onStageCovered).not.toHaveBeenCalled();
  });

  // A request the viewer still holds (an orbit delays it) is taken back
  // when the sheet stops standing over the stage, so it never runs later.
  it('takes the request back as it closes or is turned upright', async () => {
    const screen = held(true);
    const first = asking();
    const { unmount } = render(
      <CompactPanelSheet panels={first.slot} segments={false} />
    );
    await waitFor(() => expect(first.onStageCovered).toHaveBeenCalledTimes(1));
    unmount();
    expect(first.withdraw).toHaveBeenCalledTimes(1);

    const second = asking();
    const { rerender } = render(
      <CompactPanelSheet panels={second.slot} segments={false} />
    );
    await waitFor(() => expect(second.onStageCovered).toHaveBeenCalledTimes(1));
    screen.turn(false);
    expect(second.withdraw).toHaveBeenCalledTimes(1);

    // Closed while still shown (the sheet sinking): taken back too.
    screen.turn(true);
    await waitFor(() => expect(second.onStageCovered).toHaveBeenCalledTimes(2));
    rerender(
      <CompactPanelSheet
        panels={{ ...second.slot, open: null }}
        segments={false}
      />
    );
    expect(second.withdraw).toHaveBeenCalledTimes(2);
  });

  // Opened upright, then turned: the sheet now stands at the stage's side.
  it('asks once when turned to landscape with the sheet open', async () => {
    const screen = held(false);
    const { slot, onStageCovered } = asking();
    render(<CompactPanelSheet panels={slot} segments={false} />);
    await settle();
    expect(onStageCovered).not.toHaveBeenCalled();
    screen.turn(true);
    await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
    await settle();
    expect(onStageCovered).toHaveBeenCalledTimes(1);
  });
});
