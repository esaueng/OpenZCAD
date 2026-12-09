import { describe, expect, it } from 'vitest';
import {
  nextSectionStepAt,
  sectionStepIds,
  sectionStepOffLine,
  sectionStepPositionError,
  sectionStepsOffLineWarning
} from './sectionSteps';

describe('nextSectionStepAt', () => {
  it('puts a step half-way along the rest of the run, rounded', () => {
    expect(nextSectionStepAt([], [0, 13], 1)).toBe(6.5);
    expect(nextSectionStepAt([{ at: 15, depth: 5 }], [0, 40], 1)).toBe(27.5);
  });

  it('never generates a step on top of the last one (#2229)', () => {
    // Half-way from 39.96 to 40 rounds to the end: exactly half-way instead.
    const steps = [
      { at: 15, depth: 5 },
      { at: 39.96, depth: 5 }
    ];
    const at = nextSectionStepAt(steps, [0, 40], 1)!;
    expect(at).toBeGreaterThan(39.96);
    expect(at).toBeLessThan(40);
    // A step at the end of the run leaves no room for another.
    expect(
      nextSectionStepAt([...steps, { at: 40, depth: 5 }], [0, 40], 1)
    ).toBeNull();
    // Nor does one typed past it.
    expect(nextSectionStepAt([{ at: 45, depth: 5 }], [0, 40], 1)).toBeNull();
  });

  it('leaves no step within the length tolerance of the last (review of #2462)', () => {
    // Half-way from 39.999999 to 40 is 5e-7 from each: one position.
    expect(nextSectionStepAt([{ at: 39.999999, depth: 5 }], [0, 40], 1)).toBe(
      null
    );
    // Rounding that lands within it of an end goes exactly half-way.
    const at = nextSectionStepAt([{ at: 39.99999, depth: 5 }], [0, 40], 5)!;
    expect(at).toBe((39.99999 + 40) / 2);
  });

  it('rounds in the stored unit: a metre part keeps a fine position', () => {
    expect(nextSectionStepAt([], [0, 0.013], 4)).toBe(0.0065);
  });
});

describe('sectionStepPositionError', () => {
  const steps = [
    { at: 15, depth: 5 },
    { at: 26, depth: 2 }
  ];
  it('names the step already at a position (#2227)', () => {
    expect(
      sectionStepPositionError(steps, 1, 15, (value) => `${value} mm`, [0, 40])
    ).toBe(
      'Each step needs its own position along the line: step 1 is already at 15 mm.'
    );
    expect(sectionStepPositionError(steps, 1, 20, String, [0, 40])).toBeNull();
    // A step left where it is is no clash with itself.
    expect(sectionStepPositionError(steps, 0, 15, String, [0, 40])).toBeNull();
  });

  it('counts a position a float off another as that position (review of #2462)', () => {
    // 7.62 mm typed against a stored 0.3 in, converted back unrounded.
    const inch = [
      { at: 0.3, depth: -0.1 },
      { at: 0.5, depth: -0.2 }
    ];
    expect(7.62 / 25.4).not.toBe(0.3);
    expect(
      sectionStepPositionError(inch, 1, 7.62 / 25.4, String, [0, 1])
    ).toMatch(/step 1 is already at/);
    expect(sectionStepPositionError(inch, 1, 0.31, String, [0, 1])).toBeNull();
  });
});

describe('a step off the cutting line (#2479)', () => {
  const steps = [
    { at: 7, depth: 5 },
    { at: 14, depth: 9 },
    { at: 21, depth: 20 }
  ];
  const mm = (value: number) => `${value} mm`;

  it('refuses a position past either end of the line, with the line’s run', () => {
    // A 24 mm-high Front view: step 3 typed at 25 mm.
    expect(sectionStepPositionError(steps, 2, 25, mm, [0, 24])).toBe(
      'Each step goes on the cutting line, which runs from 0 mm to 24 mm.'
    );
    expect(sectionStepPositionError(steps, 0, -1, mm, [0, 24])).toBe(
      'Each step goes on the cutting line, which runs from 0 mm to 24 mm.'
    );
    // On the line, either end included, it moves.
    expect(sectionStepPositionError(steps, 2, 23, mm, [0, 24])).toBeNull();
    expect(sectionStepPositionError(steps, 2, 24, mm, [0, 24])).toBeNull();
    // An end a float off (a value typed in another unit) is still the end.
    expect(
      sectionStepPositionError(steps, 2, 24 + 1e-9, mm, [0, 24])
    ).toBeNull();
    // With the source not drawn yet the run is unknown: nothing is taken,
    // so a position past the end cannot slip in before it draws (review).
    expect(sectionStepPositionError(steps, 2, 23, mm, null)).toBe(
      'Wait for the source view to finish drawing: a step goes on its cutting line.'
    );
  });

  it('still names a duplicate on the line', () => {
    expect(sectionStepPositionError(steps, 2, 14, mm, [0, 24])).toBe(
      'Each step needs its own position along the line: step 2 is already at 14 mm.'
    );
  });

  it('adds a step on the line after a saved one before its start (review)', () => {
    expect(nextSectionStepAt([{ at: -30, depth: 5 }], [0, 24], 1)).toBe(12);
  });

  it('names the saved steps off the line, and none on it', () => {
    expect(sectionStepOffLine(24.5, [0, 24])).toBe(true);
    expect(sectionStepOffLine(0, [0, 24])).toBe(false);
    expect(sectionStepsOffLineWarning(steps, [0, 24], mm)).toBeNull();
    expect(
      sectionStepsOffLineWarning(
        [...steps.slice(0, 2), { at: 25, depth: 20 }],
        [0, 24],
        mm
      )
    ).toBe(
      'Step 3 is off the cutting line (0 mm to 24 mm): move it onto the line or remove it.'
    );
    expect(
      sectionStepsOffLineWarning(
        [{ at: -2, depth: 1 }, ...steps.slice(1), { at: 30, depth: 2 }],
        [0, 24],
        mm
      )
    ).toBe(
      'Steps 1 and 4 are off the cutting line (0 mm to 24 mm): move them onto the line or remove them.'
    );
  });
});

describe('sectionStepIds', () => {
  const counter = () => {
    let next = 0;
    return () => `s${(next += 1)}`;
  };

  it('keeps each step its id across edits, and takes a removed one away (review of #2462)', () => {
    const newId = counter();
    const a = { at: 10, depth: 3 };
    const b = { at: 20, depth: 5 };
    const first = sectionStepIds(null, [a, b], newId);
    expect(first.ids).toEqual(['s1', 's2']);
    expect(sectionStepIds(first, first.steps, newId)).toBe(first);
    // A redo that deletes the first: the second keeps its id, as a copy too.
    expect(sectionStepIds(first, [b], newId).ids).toEqual(['s2']);
    expect(sectionStepIds(first, [{ ...b }], newId).ids).toEqual(['s2']);
    // A depth or a position typed: the step keeps its id, re-sorted too.
    expect(
      sectionStepIds(first, [{ at: 10, depth: 4 }, { ...b }], newId).ids
    ).toEqual(['s1', 's2']);
    expect(
      sectionStepIds(first, [{ ...b }, { at: 25, depth: 3 }], newId).ids
    ).toEqual(['s2', 's1']);
    // A step added: a new id, the others kept.
    expect(
      sectionStepIds(first, [a, b, { at: 30, depth: 5 }], newId).ids
    ).toEqual(['s1', 's2', 's3']);
    // A step removed and another changed at once: neither is guessed.
    expect(
      sectionStepIds(
        sectionStepIds(null, [a, b, { at: 30, depth: 5 }], newId),
        [{ at: 12, depth: 3 }],
        newId
      ).ids
    ).toEqual(['s7']);
  });
});
