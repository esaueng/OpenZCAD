/**
 * "Reset cloud settings" (#2667 question 9) against the Worker's sequence
 * rules, over the boundary values (review of #2701): a reset always lands
 * above every record an honest device sealed, at or below the ceiling;
 * ordinary saves after it never reach the next reset's value; and no
 * honest record is ever treated as a forgery.
 */
import { describe, expect, it } from 'vitest';
import {
  SETTINGS_RESET_BAND,
  SETTINGS_RESET_SEQUENCE_CEILING,
  settingsResetSequence
} from '../apps/web/src/lib/e2ee/sealedSettings';
import {
  SEALED_SEQUENCE_RESET_CEILING,
  SEALED_SEQUENCE_STEP,
  SEALED_SETTINGS_RESET_BAND,
  sealedResetAllowed,
  sealedResettableSuccessorAllowed
} from '../apps/web/worker/sealedRecordSequence';

const KEY = 'aa'.repeat(32);
const at = (sequence: number) => ({ commitment: KEY, sequence });
const BAND = SETTINGS_RESET_BAND;
const CEILING = SETTINGS_RESET_SEQUENCE_CEILING;

/** Boundary values of the honest range: band edges, the ceiling, zero. */
const honest = [
  ...new Set(
    [0, 1, 2, BAND - 2, BAND - 1, BAND, BAND + 1, 2 * BAND - 1]
      .concat([126 * BAND - 1, 126 * BAND, 126 * BAND + 1, 127 * BAND - 1])
      .concat([127 * BAND, 127 * BAND + 1, CEILING - 1, CEILING])
  )
];

describe('the reset sequence and the Worker rules', () => {
  it('agree on the ceiling and the band', () => {
    expect(SEALED_SEQUENCE_RESET_CEILING).toBe(CEILING);
    expect(SEALED_SETTINGS_RESET_BAND).toBe(BAND);
  });

  it('reset above every honest record and pin, at or below the ceiling, or report none left', () => {
    for (const stored of honest) {
      for (const pin of honest) {
        const reset = settingsResetSequence(pin, stored, false);
        const highest = Math.max(pin, stored);
        if (reset === null) {
          // Only once the top band is reached: after 127 resets.
          expect(Math.floor(highest / BAND)).toBe(Math.floor(CEILING / BAND));
          continue;
        }
        expect(reset).toBeGreaterThan(highest);
        expect(reset).toBeLessThanOrEqual(CEILING);
        expect(reset % BAND).toBe(0);
        // The Worker takes it over the stored record.
        expect(sealedResetAllowed(at(reset), KEY)).toBe(true);
        // Every save the Worker takes after it stays below the next
        // reset, which another device, pinned anywhere at or below, makes
        // above all of them.
        const last = reset + BAND - 1;
        expect(
          sealedResettableSuccessorAllowed(at(reset), at(reset + 1), KEY)
        ).toBe(true);
        if (last <= CEILING) {
          expect(
            sealedResettableSuccessorAllowed(
              at(last - SEALED_SEQUENCE_STEP),
              at(last),
              KEY
            )
          ).toBe(true);
        }
        expect(
          sealedResettableSuccessorAllowed(at(last), at(last + 1), KEY)
        ).toBe(false);
        for (const otherPin of [0, highest, reset, Math.min(last, CEILING)]) {
          const next = settingsResetSequence(
            otherPin,
            Math.min(last, CEILING),
            false
          );
          if (next !== null)
            expect(next).toBeGreaterThan(Math.min(last, CEILING));
        }
      }
    }
  });

  it('never lets an ordinary save reach the ceiling a reset could not follow', () => {
    for (const stored of honest) {
      for (const step of [1, SEALED_SEQUENCE_STEP]) {
        const next = stored + step;
        if (sealedResettableSuccessorAllowed(at(stored), at(next), KEY)) {
          expect(next).toBeLessThanOrEqual(CEILING);
          expect(Math.floor(next / BAND)).toBe(Math.floor(stored / BAND));
        }
      }
    }
    // The case the review found: a record one below the ceiling. A reset
    // never lands there, and nothing after it passes the ceiling.
    expect(settingsResetSequence(0, CEILING - 1, false)).toBeNull();
    expect(
      sealedResettableSuccessorAllowed(at(CEILING), at(CEILING + 1), KEY)
    ).toBe(false);
  });

  it('sets aside only a record proven forged, from the pin alone', () => {
    for (const pin of honest) {
      for (const stored of [CEILING + 1, 0xfffffffe, 0xffffffff, ...honest]) {
        const reset = settingsResetSequence(pin, stored, true);
        const expected = (Math.floor(pin / BAND) + 1) * BAND;
        expect(reset).toBe(expected <= CEILING ? expected : null);
      }
    }
    // An honest record is never forged by these rules: the same stored
    // value counts when it is not proven forged.
    expect(settingsResetSequence(0, 5 * BAND + 3, false)).toBe(6 * BAND);
    expect(settingsResetSequence(0, 5 * BAND + 3, true)).toBe(BAND);
  });
});
