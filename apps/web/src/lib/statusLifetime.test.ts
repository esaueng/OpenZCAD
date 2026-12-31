import { describe, expect, it } from 'vitest';
import {
  clearCardStep,
  clearCommandEnd,
  COMMAND_END,
  SELECTION_COUNT,
  nextStatusEntry,
  statusMuted,
  statusEntryTone,
  advanceStatusClock,
  retireStatus,
  withdrawStatus,
  STATUS_CLOCK_STEP_MS,
  statusExpiresAt,
  STATUS_LIFETIME_MS,
  STATUS_SETTLE_MS
} from './statusLifetime';

describe('status lifetime', () => {
  it('gives an informational message a lifetime and a mode message none', () => {
    expect(statusExpiresAt({ at: 1000, sticky: false })).toBe(
      1000 + STATUS_LIFETIME_MS
    );
    expect(statusExpiresAt({ at: 1000, sticky: true })).toBeNull();
  });

  it('retires a settled message at once and leaves a fresh or sticky one', () => {
    const settled = { text: 'Add box', at: 1000, sticky: false };
    expect(retireStatus(settled, 1000 + STATUS_SETTLE_MS)).toEqual({
      ...settled,
      at: 0
    });
    const fresh = { text: 'Face selected', at: 1000, sticky: false };
    expect(retireStatus(fresh, 1000 + STATUS_SETTLE_MS - 1)).toBe(fresh);
    const mode = { text: 'Sketching on the XY plane', at: 1000, sticky: true };
    expect(retireStatus(mode, 10_000)).toBe(mode);
  });

  it('retires a refusal set sticky, as a cleared pick or Escape asks', () => {
    // Re-check of #2546: a face set's Offset refused with a sticky warning
    // and armed nothing; Escape cleared the picks, and the obsolete
    // refusal stayed with no close until another status came.
    const refused = {
      text: 'These faces cannot be offset together.',
      at: 1000,
      sticky: true,
      refusal: true
    };
    expect(retireStatus(refused, 1000 + STATUS_SETTLE_MS)).toEqual({
      ...refused,
      at: 0
    });
    expect(withdrawStatus(refused, refused.text)).toEqual({
      ...refused,
      at: 0
    });
    // A sticky mode line that is no refusal stays, as before.
    const repair = {
      text: 'Datum repair: pick the vertex that replaces Corner 2.',
      at: 1000,
      sticky: true
    };
    expect(retireStatus(repair, 10_000)).toBe(repair);
    expect(withdrawStatus(repair, repair.text)).toBe(repair);
  });

  it('keeps a refusal one when its words are written again unmarked', () => {
    // Re-check of #2546: a validated run said its refusal, marked, and the
    // caller's onFailure wrote the same words again without the mark: the
    // refusal expired with no Why?.
    const refused = {
      text: 'That pick cannot carry this plane.',
      at: 1000,
      sticky: false,
      refusal: true
    };
    const again = { text: refused.text, at: 1001, sticky: false };
    expect(nextStatusEntry(refused, again)).toEqual({
      ...again,
      refusal: true
    });
    // Other words, or the same ones later, are their own message.
    const other = {
      text: 'Projected 2 linked edges.',
      at: 1001,
      sticky: false
    };
    expect(nextStatusEntry(refused, other)).toBe(other);
    const later = { ...again, at: 1000 + STATUS_SETTLE_MS };
    expect(nextStatusEntry(refused, later)).toBe(later);
    // A write that says what it is keeps its own say.
    const said = { ...again, refusal: false };
    expect(nextStatusEntry(refused, said)).toBe(said);
  });

  it('mutes behind a card only the refusal that card shows', () => {
    // Re-check of #2546: a failed offset left on its card muted a later
    // duplicate-name refusal from Parameters, and its Why?.
    const card = {
      cardUp: true,
      cardShowsError: true,
      pickUp: false,
      stateUp: false
    };
    expect(
      statusMuted({ ...card, entry: { refusal: true, onCard: true } })
    ).toBe(true);
    expect(statusMuted({ ...card, entry: { refusal: true } })).toBe(false);
    // A card with no error mutes only what is not a refusal.
    expect(
      statusMuted({
        ...card,
        cardShowsError: false,
        entry: { refusal: true, onCard: true }
      })
    ).toBe(false);
    expect(statusMuted({ ...card, entry: {} })).toBe(true);
    expect(
      statusMuted({
        cardUp: false,
        cardShowsError: false,
        pickUp: false,
        stateUp: false,
        entry: {}
      })
    ).toBe(false);
  });

  it('mutes a bare count of the selection only while the pick is named', () => {
    const stage = { cardUp: false, cardShowsError: false, stateUp: false };
    expect(
      statusMuted({ ...stage, pickUp: true, entry: SELECTION_COUNT })
    ).toBe(true);
    expect(
      statusMuted({ ...stage, pickUp: false, entry: SELECTION_COUNT })
    ).toBe(false);
    // A cut's line or a rebuild's phase would go with it, and its own words.
    expect(
      statusMuted({
        ...stage,
        pickUp: true,
        stateUp: true,
        entry: SELECTION_COUNT
      })
    ).toBe(false);
    // Any other message still shows over a pick.
    expect(statusMuted({ ...stage, pickUp: true, entry: {} })).toBe(false);
    expect(
      statusMuted({ ...stage, pickUp: true, entry: { refusal: true } })
    ).toBe(false);
  });

  it('counts a stalled page as one late step, not the length of the stall', () => {
    expect(advanceStatusClock(1000, STATUS_CLOCK_STEP_MS)).toBe(
      1000 + STATUS_CLOCK_STEP_MS
    );
    // A step that ran a little late still counts in full.
    expect(advanceStatusClock(1000, 400)).toBe(1400);
    // The viewer's first frame held the main thread for nine seconds: the
    // message could not be drawn, so it did not age by nine seconds.
    expect(advanceStatusClock(1000, 9000)).toBe(
      1000 + 2 * STATUS_CLOCK_STEP_MS
    );
    // A clock that went backwards takes nothing away.
    expect(advanceStatusClock(1000, -50)).toBe(1000);
  });
});

describe('status tone', () => {
  it('takes the outcome’s own tone over words in the names it carries', () => {
    // Review of #2438: a success naming a feature "Error Check" stood over
    // a full compact sheet as a warning.
    expect(
      statusEntryTone({ text: 'Duplicated Error Check.', tone: 'ready' })
    ).toBe('ready');
    expect(
      statusEntryTone({
        text: 'Projected 2 linked edges. Left out: Edge 3.',
        tone: 'warning'
      })
    ).toBe('warning');
  });

  it('reads a status set without a tone from its text, as before', () => {
    expect(statusEntryTone({ text: 'Duplicated Error Check.' })).toBe(
      'warning'
    );
    expect(
      statusEntryTone({ text: 'Cannot reorder: “A” would run first.' })
    ).toBe('warning');
    expect(statusEntryTone({ text: 'Operation was not applied.' })).toBe(
      'warning'
    );
    expect(statusEntryTone({ text: 'Added box.' })).toBe('ready');
  });
});

describe('withdrawStatus', () => {
  it('takes a message off at once, only while the bar still shows it', () => {
    const shown = {
      text: 'Union: Block and Peg aren’t built.',
      at: 1000,
      sticky: false
    };
    expect(withdrawStatus(shown, shown.text)).toEqual({ ...shown, at: 0 });
    // A newer message stands.
    expect(withdrawStatus(shown, 'Something else.')).toBe(shown);
    // A mode line is never withdrawn, and a retired one is left as it is.
    const mode = { ...shown, sticky: true };
    expect(withdrawStatus(mode, mode.text)).toBe(mode);
    const retired = { ...shown, at: 0 };
    expect(withdrawStatus(retired, retired.text)).toBe(retired);
  });

  it('gives a refusal the warning tone whatever its words', () => {
    expect(statusEntryTone({ text: 'Start the line on a view.' })).toBe(
      'ready'
    );
    expect(
      statusEntryTone({ text: 'Start the line on a view.', refusal: true })
    ).toBe('warning');
  });
});

describe('clearCommandEnd', () => {
  const entry = (text: string, extra = {}) => ({
    text,
    at: 1000,
    sticky: false,
    ...extra
  });

  it('takes off the message of a command put away with nothing done', () => {
    expect(
      clearCommandEnd(entry('Box canceled; nothing was added.', COMMAND_END)).at
    ).toBe(0);
  });

  it('goes by the mark, not by the words', () => {
    // A project's own name reads like a canceled command.
    for (const text of [
      'Opened Order canceled. Account copy needs repair; saved on this device.',
      'Account restore canceled. Your work remains saved on this device.',
      'Added box.',
      ''
    ]) {
      const current = entry(text);
      expect(clearCommandEnd(current)).toBe(current);
    }
  });
});

describe('clearCardStep', () => {
  const step = {
    text: 'Make it move · choose what moves and how.',
    at: 1000,
    sticky: false,
    cardStep: 'motion' as const
  };

  it('takes off a card’s first step and nothing said since', () => {
    expect(clearCardStep(step, null).at).toBe(0);
    const added = { text: 'Added Joint 1.', at: 1000, sticky: false };
    expect(clearCardStep(added, null)).toBe(added);
  });

  it('takes it off when another card takes the place of its own', () => {
    expect(clearCardStep(step, 'joint').at).toBe(0);
    expect(clearCardStep(step, 'motion')).toBe(step);
  });
});
