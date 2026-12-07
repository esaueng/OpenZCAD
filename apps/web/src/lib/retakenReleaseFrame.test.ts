import { describe, expect, it, vi } from 'vitest';
import {
  isSameRelease,
  releaseCheckCandidate,
  RetakenReleaseFrame,
  type ReleaseIdentity
} from './retakenReleaseFrame';

interface Frame {
  radius: number;
}

const frames = () => new RetakenReleaseFrame<Frame>((frame) => frame.radius);

describe('RetakenReleaseFrame', () => {
  it('keeps the let-go frame on screen when the retake begins', () => {
    const kept = frames();
    const letGo = { radius: 12 };
    kept.published({ radius: 11 });
    kept.published(letGo);
    kept.begin(12);
    expect(kept.holds(12)).toBe(true);
    expect(kept.frameFor(12)).toBe(letGo);
    expect(kept.frameFor(11)).toBeNull();
  });

  it('still has the let-go frame after the retake drags on to another value', () => {
    // An abandoned retake lands its release at the let-go value: the frame
    // of the value the hand reached is not the one to show then.
    const kept = frames();
    const letGo = { radius: 12 };
    kept.published(letGo);
    kept.begin(12);
    kept.published({ radius: 14 });
    kept.published({ radius: 15 });
    expect(kept.frameFor(12)).toBe(letGo);
  });

  it('takes the let-go frame from the retake when the release had none', () => {
    // Let go before its first exact frame landed: the screen still showed an
    // earlier value, and the retake asked for the let-go one.
    const kept = frames();
    kept.published({ radius: 11 });
    kept.begin(12);
    expect(kept.frameFor(12)).toBeNull();
    const built = { radius: 12 };
    kept.published(built);
    kept.published({ radius: 13 });
    expect(kept.frameFor(12)).toBe(built);
  });

  it('forgets the frame once the preview is cleared', () => {
    const kept = frames();
    kept.published({ radius: 12 });
    kept.begin(12);
    kept.published(null);
    expect(kept.frameFor(12)).toBeNull();
    // Nothing is shown at the next retake either.
    kept.begin(12);
    expect(kept.frameFor(12)).toBeNull();
  });

  it('holds nothing once the retake ends', () => {
    const kept = frames();
    kept.published({ radius: 12 });
    kept.begin(12);
    kept.end();
    expect(kept.holds(12)).toBe(false);
    expect(kept.frameFor(12)).toBeNull();
    // Publishes outside a retake are only remembered as shown.
    kept.published({ radius: 12 });
    expect(kept.frameFor(12)).toBeNull();
  });
});

describe('RetakenReleaseFrame: a release let go before its first frame', () => {
  it('waits at the let-go value for its check and shows what the check built', () => {
    // The check is that value's rebuild already, and the worker runs it
    // first: asking for the value again waited for the check, then for a
    // second rebuild of the same value.
    const kept = frames();
    kept.published({ radius: 11 });
    const session = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(true);
    const checked = { radius: 12 };
    expect(kept.checked(session, checked, 12)).toBe('present');
    expect(kept.frameFor(12)).toBe(checked);
    // Shown from here on rather than rebuilt.
    expect(kept.awaitCheck(12)).toBe(false);
  });

  it('keeps the check for the let-go value when it answers with the hand elsewhere', () => {
    // Retaken, dragged across the start (its committed frame) and out to
    // 14, whose frame lands only after the check: abandoning the retake
    // then lands at 12, which must be drawn at 12.
    const kept = frames();
    kept.published({ radius: 11 });
    const session = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(true);
    kept.published({ radius: 10 });
    expect(kept.awaitCheck(14)).toBe(false);
    const checked = { radius: 12 };
    expect(kept.checked(session, checked, 14)).toBeNull();
    kept.published({ radius: 14 });
    expect(kept.landing(12)).toBe(checked);
    // Back at 12 the hand finds it without a rebuild.
    expect(kept.frameFor(12)).toBe(checked);
  });

  it('does not show the check to a hand that waited and moved on', () => {
    const kept = frames();
    const session = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(true);
    // At the start value: no frame is asked for, the hand is just there.
    expect(kept.checked(session, { radius: 12 }, 10)).toBeNull();
    expect(kept.frameFor(12)).toEqual({ radius: 12 });
  });

  it('asks for the let-go value when its check builds nothing to show', () => {
    const kept = frames();
    const session = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(true);
    expect(kept.checked(session, null, 12)).toBe('request');
    expect(kept.frameFor(12)).toBeNull();
    // The check has answered: the hand asks for frames as usual.
    expect(kept.awaitCheck(12)).toBe(false);
  });

  it('never shows the check of a drag drawn without exact frames', () => {
    // A projected drag asks for no exact frame; the check must not appear
    // over its projection.
    const kept = frames();
    const session = kept.begin(12);
    expect(kept.checked(session, { radius: 12 }, 12)).toBeNull();
    expect(kept.frameFor(12)).toBeNull();
    expect(kept.landing(12)).toBeNull();
  });

  it('keeps a frame the release already had over its check', () => {
    const kept = frames();
    const letGo = { radius: 12 };
    kept.published(letGo);
    const session = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(false);
    expect(kept.checked(session, { radius: 12 }, 12)).toBeNull();
    expect(kept.frameFor(12)).toBe(letGo);
  });

  it("keeps the check's frame through a cleared preview", () => {
    // The hand passed back to the starting size with nothing shown, which
    // clears the preview: the release still lands at its let-go value, and
    // its check is that value's rebuild.
    const kept = frames();
    const session = kept.begin(12);
    kept.awaitCheck(14);
    const built = { radius: 12 };
    expect(kept.checked(session, built, 14)).toBeNull();
    kept.published(null);
    expect(kept.landing(12)).toBe(built);
    expect(kept.frameFor(12)).toBe(built);
  });

  it('shows a check that answered before the drag drew exactly once it does', () => {
    const kept = frames();
    const session = kept.begin(12);
    const built = { radius: 12 };
    expect(kept.checked(session, built, null)).toBeNull();
    expect(kept.drawsExactly()).toBe(false);
    expect(kept.landing(12)).toBeNull();
    expect(kept.exactFrameFor(12)).toBe(built);
    expect(kept.drawsExactly()).toBe(true);
    expect(kept.landing(12)).toBe(built);
  });

  it('ignores a check that answers after its retake ended', () => {
    const kept = frames();
    const earlier = kept.begin(12);
    kept.awaitCheck(12);
    kept.end();
    expect(kept.checked(earlier, { radius: 12 }, 12)).toBeNull();
    expect(kept.frameFor(12)).toBeNull();
    // Nor does it answer for the next retake of the same value.
    const next = kept.begin(12);
    expect(kept.awaitCheck(12)).toBe(true);
    expect(kept.checked(earlier, { radius: 12 }, 12)).toBeNull();
    expect(kept.awaitCheck(12)).toBe(true);
    const checked = { radius: 12 };
    expect(kept.checked(next, checked, 12)).toBe('present');
    expect(kept.frameFor(12)).toBe(checked);
  });
});

describe("RetakenReleaseFrame: following a release's rebuilds", () => {
  /** A release's rebuilds (`DirectEditRebuilds`), told by hand. */
  function channel() {
    const listeners = new Set<{
      rebuilt(derived: string): void;
      failed(): void;
    }>();
    return {
      listeners,
      subscribe(listener: { rebuilt(derived: string): void; failed(): void }) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      rebuilt(derived: string) {
        for (const listener of [...listeners]) listener.rebuilt(derived);
      },
      failed() {
        for (const listener of [...listeners]) listener.failed();
      }
    };
  }

  it('hears every rebuild, a failure included, until the retake ends', () => {
    const kept = frames();
    const rebuilds = channel();
    const session = kept.begin(12);
    const heard: (string | null)[] = [];
    kept.follow(session, rebuilds, (derived) => {
      heard.push(derived);
      return true;
    });
    rebuilds.failed();
    rebuilds.rebuilt('retried');
    expect(heard).toEqual([null, 'retried']);
    kept.end();
    expect(rebuilds.listeners.size).toBe(0);
    rebuilds.rebuilt('late');
    expect(heard).toEqual([null, 'retried']);
  });

  it('stops when the answer says the release is gone, or a new retake begins', () => {
    const kept = frames();
    const rebuilds = channel();
    let held = true;
    const answer = vi.fn(() => held);
    kept.follow(kept.begin(12), rebuilds, answer);
    held = false;
    rebuilds.rebuilt('landed');
    expect(rebuilds.listeners.size).toBe(0);
    rebuilds.rebuilt('again');
    expect(answer).toHaveBeenCalledTimes(1);

    const replaced = vi.fn(() => true);
    kept.follow(kept.begin(12), rebuilds, replaced);
    kept.begin(12);
    expect(rebuilds.listeners.size).toBe(0);
    rebuilds.rebuilt('next');
    expect(replaced).not.toHaveBeenCalled();
  });

  it('follows nothing for a retake that is not the one under way', () => {
    const kept = frames();
    const rebuilds = channel();
    const stale = kept.begin(12);
    kept.begin(12);
    kept.follow(stale, rebuilds, () => true);
    expect(rebuilds.listeners.size).toBe(0);
    kept.end();
    kept.follow(stale, rebuilds, () => true);
    expect(rebuilds.listeners.size).toBe(0);
  });
});

describe('RetakenReleaseFrame: landing an abandoned retake', () => {
  it('goes back to what the release showed when no let-go frame exists yet', () => {
    // Abandoned while the check still runs: the retake's frame further out
    // is not the release's, and the committed wall is not either.
    const kept = frames();
    const shownAtRelease = { radius: 11 };
    kept.published(shownAtRelease);
    kept.begin(12);
    kept.awaitCheck(12);
    kept.awaitCheck(14);
    kept.published({ radius: 14 });
    expect(kept.frameFor(12)).toBeNull();
    expect(kept.landing(12)).toBe(shownAtRelease);
  });

  it('prefers the let-go frame and lands nothing once the preview was cleared', () => {
    const kept = frames();
    kept.published({ radius: 11 });
    kept.begin(12);
    const letGo = { radius: 12 };
    kept.published(letGo);
    kept.published({ radius: 14 });
    expect(kept.landing(12)).toBe(letGo);
    expect(kept.landing(14)).toBeNull();
    kept.published(null);
    expect(kept.landing(12)).toBeNull();
  });
});

describe('releaseCheckCandidate', () => {
  interface Candidate extends ReleaseIdentity {
    radius: number;
  }
  const wallA: ReleaseIdentity = {
    selectionKey: 'resize-cylinder-radius:body-a:face-1:false',
    baseProjectId: 'project-1',
    baseVersion: 4
  };

  it('stamps the rebuilt candidate with the release, not the live selection', () => {
    const candidate = releaseCheckCandidate<Candidate>(
      wallA,
      { ...wallA },
      () => ({ radius: 12 })
    );
    expect(candidate).toEqual({ ...wallA, radius: 12 });
  });

  it('builds nothing once the selection moved to another wall', () => {
    // Cylinder A's check answering after the selection moved to cylinder B
    // but before the retake heard of it: A's rebuild is no frame of B.
    let built = false;
    const candidate = releaseCheckCandidate<Candidate>(
      wallA,
      {
        ...wallA,
        selectionKey: 'resize-cylinder-radius:body-b:face-1:false'
      },
      () => {
        built = true;
        return { radius: 12 };
      }
    );
    expect(candidate).toBeNull();
    expect(built).toBe(false);
  });

  it('builds nothing once the document or project moved on', () => {
    const build = () => ({ radius: 12 });
    expect(
      releaseCheckCandidate<Candidate>(
        wallA,
        { ...wallA, baseVersion: 5 },
        build
      )
    ).toBeNull();
    expect(
      releaseCheckCandidate<Candidate>(
        wallA,
        { ...wallA, baseProjectId: 'project-2' },
        build
      )
    ).toBeNull();
    expect(releaseCheckCandidate<Candidate>(wallA, null, build)).toBeNull();
    expect(isSameRelease(wallA, { ...wallA })).toBe(true);
  });
});
