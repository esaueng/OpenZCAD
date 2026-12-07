import { describe, expect, it } from 'vitest';
import { RetakenReleaseFrame } from './retakenReleaseFrame';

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
