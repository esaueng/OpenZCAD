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
  const onStageCovered = vi.fn(
    (_options?: { since?: number; giveBack?: boolean }) => withdraw
  );
  return { slot: panels({ onStageCovered }), onStageCovered, withdraw };
}

/** The calls that asked for room, and those that gave it back. */
function calls(spy: ReturnType<typeof asking>['onStageCovered']) {
  const all = spy.mock.calls.map((call) => call[0] ?? {});
  return {
    covering: all.filter((options) => !options.giveBack),
    givingBack: all.filter((options) => options.giveBack)
  };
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
    await waitFor(() =>
      expect(calls(second.onStageCovered).covering).toHaveLength(2)
    );
    rerender(
      <CompactPanelSheet
        panels={{ ...second.slot, open: null }}
        segments={false}
      />
    );
    expect(second.withdraw).toHaveBeenCalledTimes(2);
  });

  // The iPhone simulator review: closed, or turned upright, the side sheet
  // left the model where it had been slid beside it, and upright the
  // narrower stage carried it off the screen.
  it('asks for its room back once closed or turned upright, as it settles', async () => {
    const screen = held(true);
    const first = asking();
    const { unmount } = render(
      <CompactPanelSheet panels={first.slot} segments={false} />
    );
    await waitFor(() => expect(first.onStageCovered).toHaveBeenCalledTimes(1));
    const since = calls(first.onStageCovered).covering[0]!.since;
    unmount();
    // Not at once: the stage it leaves is measured once the sheet has gone.
    expect(calls(first.onStageCovered).givingBack).toHaveLength(0);
    await waitFor(() =>
      expect(calls(first.onStageCovered).givingBack).toEqual([
        { since, giveBack: true }
      ])
    );

    const second = asking();
    render(<CompactPanelSheet panels={second.slot} segments={false} />);
    await waitFor(() => expect(second.onStageCovered).toHaveBeenCalledTimes(1));
    screen.turn(false);
    await waitFor(() =>
      expect(calls(second.onStageCovered).givingBack).toHaveLength(1)
    );
    await settle();
    expect(calls(second.onStageCovered).givingBack).toHaveLength(1);
  });

  // The iPhone 17 Pro Max simulator review: History reopened 80 ms after
  // closing, the first sheet's give-back ran over the second, and the
  // model stayed beside the sheet once it closed again.
  it('drops the room still owed back when a side sheet stands again', async () => {
    held(true);
    const withdraws: ReturnType<typeof vi.fn>[] = [];
    const onStageCovered = vi.fn(
      (_options?: { since?: number; giveBack?: boolean }) => {
        const withdraw = vi.fn();
        withdraws.push(withdraw);
        return withdraw;
      }
    );
    const slot = panels({ onStageCovered });
    const first = render(<CompactPanelSheet panels={slot} segments={false} />);
    await waitFor(() => expect(onStageCovered).toHaveBeenCalledTimes(1));
    // Closed, and opened again before the closing sheet settled: the room
    // is never asked back, and only the new sheet asks for room.
    first.unmount();
    const second = render(<CompactPanelSheet panels={slot} segments={false} />);
    await settle();
    expect(calls(onStageCovered).givingBack).toHaveLength(0);
    expect(calls(onStageCovered).covering).toHaveLength(2);

    // Closed once it had asked back, before the viewer gave it: taken
    // back as the next sheet stands.
    second.unmount();
    await waitFor(() =>
      expect(calls(onStageCovered).givingBack).toHaveLength(1)
    );
    const owed = withdraws[onStageCovered.mock.calls.length - 1]!;
    expect(owed).not.toHaveBeenCalled();
    const third = render(<CompactPanelSheet panels={slot} segments={false} />);
    expect(owed).toHaveBeenCalledTimes(1);

    // Closed for good: the room is asked back once, for the last sheet.
    await waitFor(() => expect(calls(onStageCovered).covering).toHaveLength(3));
    const since = calls(onStageCovered).covering[2]!.since;
    third.unmount();
    await waitFor(() =>
      expect(calls(onStageCovered).givingBack).toHaveLength(2)
    );
    expect(calls(onStageCovered).givingBack[1]).toEqual({
      since,
      giveBack: true
    });
  });

  it('gives nothing back for a request it never made', async () => {
    const screen = held(true);
    const { slot, onStageCovered } = asking();
    const { unmount } = render(
      <CompactPanelSheet panels={slot} segments={false} />
    );
    // Turned upright before it settled: it never asked, so never took.
    screen.turn(false);
    await settle();
    unmount();
    await settle();
    expect(onStageCovered).not.toHaveBeenCalled();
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
