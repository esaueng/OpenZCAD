import { describe, expect, it } from 'vitest';
import type { InteractionState } from './machine';
import { cardHeldByNewerRelease } from './releaseCardOwner';

const face = (topologyId: string, phase = 'armed'): InteractionState =>
  ({
    mode: 'face',
    op: 'offset-face',
    phase,
    target: { bodyId: 'body_1', topologyId }
  }) as unknown as InteractionState;

describe('cardHeldByNewerRelease', () => {
  const first = { interaction: face('face:4') };
  const second = { interaction: face('face:4') };
  const elsewhere = { interaction: face('face:9') };

  it('keeps an older refusal off the card a later release on the same face holds', () => {
    expect(
      cardHeldByNewerRelease(second, first, face('face:4', 'validating'))
    ).toBe(true);
  });

  it('keeps it off a drag that took that later release back', () => {
    // The retaken release is still the newest made; its drag is under way.
    expect(
      cardHeldByNewerRelease(second, first, face('face:4', 'dragging'))
    ).toBe(true);
  });

  it('lets a refusal land on its face picked again, past a release on another face', () => {
    expect(cardHeldByNewerRelease(elsewhere, first, face('face:4'))).toBe(
      false
    );
  });

  it('lets the newest release own its own refusal', () => {
    expect(cardHeldByNewerRelease(second, second, face('face:4'))).toBe(false);
    expect(cardHeldByNewerRelease(null, first, face('face:4'))).toBe(false);
  });
});
