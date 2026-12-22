import { useRef } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RequestClearStage } from '../../lib/autoCamera';
import { useStageRoom } from './useStageRoom';

/** The compact chrome's part in it: a sheet standing, or not. */
function Chrome({
  request,
  stands = true,
  asks = true,
  turns = false,
  tablet = false
}: {
  request: RequestClearStage;
  stands?: boolean;
  asks?: boolean;
  turns?: boolean;
  tablet?: boolean;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  useStageRoom({ root, request, stands, asks, turns, tablet });
  return (
    <div ref={root}>
      <section className="compact-sheet" />
    </div>
  );
}

/** A viewer whose requests each hand back a withdraw spy of their own. */
function viewer() {
  const withdraws: ReturnType<typeof vi.fn>[] = [];
  const request = vi.fn((_options?: Parameters<RequestClearStage>[0]) => {
    const withdraw = vi.fn();
    withdraws.push(withdraw);
    return withdraw;
  });
  const all = () => request.mock.calls.map((call) => call[0] ?? {});
  return {
    request,
    withdraws,
    covering: () => all().filter((options) => !options.giveBack),
    givingBack: () => all().filter((options) => options.giveBack)
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

/** The window as a turn or a Split View divider leaves it. */
function resizeTo(width: number, height: number) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useStageRoom', () => {
  // Owner design review N11: held landscape, a panel rose at the stage's
  // side over a model framed on the whole stage. The UI review: a command's
  // options, More and a plane prompt did the same, each asking for itself or
  // not at all.
  it('asks for the model clear of the sheet once it has risen', async () => {
    const { request } = viewer();
    const before = performance.now();
    render(<Chrome request={request} />);
    // Not at once: the sheet is still rising.
    expect(request).not.toHaveBeenCalled();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    // Stamped with when the sheet opened, not when it settled: a view the
    // user asks for while it rises wins (review of #2712).
    const since = request.mock.calls[0]![0]!.since!;
    expect(since).toBeGreaterThanOrEqual(before);
    expect(since).toBeLessThan(performance.now() - 200);
  });

  it('asks nothing with no sheet up, or for one the camera leaves alone', async () => {
    const { request } = viewer();
    render(<Chrome request={request} stands={false} />);
    render(<Chrome request={request} asks={false} />);
    await settle();
    expect(request).not.toHaveBeenCalled();
  });

  it('asks once, not again as what the sheet holds changes', async () => {
    const { request, withdraws } = viewer();
    const { rerender } = render(<Chrome request={request} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    rerender(<Chrome request={request} />);
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(withdraws[0]).not.toHaveBeenCalled();
  });

  // Joints' short page left the model in view; the card its Add opened in
  // the same sheet covered the part it said to tap, and nothing asked again.
  it('asks again as the sheet grows taller, not as it shrinks', async () => {
    let height = 300;
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          resized = run;
        }
        observe() {}
        disconnect() {}
      }
    );
    const box = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, 0, 390, height));
    try {
      const { covering, request } = viewer();
      render(<Chrome request={request} />);
      await waitFor(() => expect(covering()).toHaveLength(1));
      height = 430;
      resized();
      await waitFor(() => expect(covering()).toHaveLength(2));
      expect(covering()[1]!.since!).toBeGreaterThan(covering()[0]!.since!);
      height = 300;
      resized();
      // Pulled up by its grabber and let go, it stands where it was.
      height = 460;
      resized();
      height = 430;
      await settle();
      expect(covering()).toHaveLength(2);
    } finally {
      box.mockRestore();
    }
  });

  // Review of #2712: put away while it still rose, the request fired anyway
  // and the viewer reframed for a sheet that was not there.
  it('never asks when the sheet goes before it settles', async () => {
    const { request, covering } = viewer();
    const { rerender } = render(<Chrome request={request} />);
    rerender(<Chrome request={request} stands={false} />);
    await settle();
    expect(covering()).toHaveLength(0);
  });

  // A request the viewer still holds (an orbit delays it) is taken back
  // when the sheet stops standing over the stage, so it never runs later.
  it('takes the request back as the sheet goes', async () => {
    const { request, withdraws } = viewer();
    const { rerender } = render(<Chrome request={request} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    rerender(<Chrome request={request} stands={false} />);
    expect(withdraws[0]).toHaveBeenCalledTimes(1);
  });

  // The iPhone simulator review and the UI review: closed, the sheet left
  // the model where it had been slid clear of it, small in the top half of
  // an upright phone's stage.
  it('asks for its room back once closed, as it settles', async () => {
    const { request, covering, givingBack } = viewer();
    const { rerender } = render(<Chrome request={request} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const since = covering()[0]!.since!;
    rerender(<Chrome request={request} stands={false} />);
    // Not at once: the stage it leaves is measured once the sheet has gone.
    expect(givingBack()).toHaveLength(0);
    await waitFor(() => expect(givingBack()).toHaveLength(1));
    expect(givingBack()[0]!.since).toBeLessThanOrEqual(since);
    await settle();
    expect(givingBack()).toHaveLength(1);
  });

  // A tool's keypad lifts the handle clear of itself (the viewer's own
  // move) without this asking for room: it is given back all the same.
  it('asks back too for a sheet that asked for nothing', async () => {
    const { request, covering, givingBack } = viewer();
    const { rerender } = render(<Chrome request={request} asks={false} />);
    await settle();
    rerender(<Chrome request={request} stands={false} asks={false} />);
    await waitFor(() => expect(givingBack()).toHaveLength(1));
    expect(covering()).toHaveLength(0);
  });

  // The iPhone 17 Pro Max simulator review: History reopened 80 ms after
  // closing, the first sheet's give-back ran over the second, and the
  // model stayed beside the sheet once it closed again.
  it('drops the room still owed back when a sheet stands again', async () => {
    const { request, withdraws, covering, givingBack } = viewer();
    const { rerender } = render(<Chrome request={request} />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    // Closed, and opened again before the closing sheet settled: the room
    // is never asked back, and only the new sheet asks for room.
    rerender(<Chrome request={request} stands={false} />);
    rerender(<Chrome request={request} />);
    await settle();
    expect(givingBack()).toHaveLength(0);
    expect(covering()).toHaveLength(2);

    // Closed once it had asked back, before the viewer gave it: taken
    // back as the next sheet stands.
    rerender(<Chrome request={request} stands={false} />);
    await waitFor(() => expect(givingBack()).toHaveLength(1));
    const owed = withdraws.at(-1)!;
    expect(owed).not.toHaveBeenCalled();
    rerender(<Chrome request={request} />);
    expect(owed).toHaveBeenCalledTimes(1);

    // Closed for good: the room is asked back once, for the last sheet.
    await waitFor(() => expect(covering()).toHaveLength(3));
    rerender(<Chrome request={request} stands={false} />);
    await waitFor(() => expect(givingBack()).toHaveLength(2));
  });

  it('owes nothing to a stage that has gone with it', async () => {
    const { request } = viewer();
    const { unmount } = render(<Chrome request={request} />);
    unmount();
    await settle();
    expect(request).not.toHaveBeenCalled();
  });

  // Stamped with the turn, so an orbit or a zoom made before it stands and
  // one made after it wins; it still looks for a model the turn cropped or
  // left off the screen.
  it('asks as a phone is turned, with or without a sheet', async () => {
    resizeTo(393, 852);
    const { request } = viewer();
    render(<Chrome request={request} stands={false} turns />);
    const before = performance.now();
    // The keyboard: still upright.
    resizeTo(393, 500);
    await settle();
    expect(request).not.toHaveBeenCalled();
    resizeTo(852, 393);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const asked = request.mock.calls[0]![0]!;
    expect(asked.rescue).toBe(true);
    expect(asked.since).toBeGreaterThanOrEqual(before);
  });

  it('asks as an iPad’s window changes width, not only as it turns', async () => {
    resizeTo(1194, 834);
    const { request } = viewer();
    render(<Chrome request={request} stands={false} turns tablet />);
    resizeTo(1194, 500);
    await settle();
    expect(request).not.toHaveBeenCalled();
    resizeTo(850, 834);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  });

  it('leaves a turned drawing alone', async () => {
    resizeTo(393, 852);
    const { request } = viewer();
    render(<Chrome request={request} stands={false} />);
    resizeTo(852, 393);
    await settle();
    expect(request).not.toHaveBeenCalled();
  });
});
