import { describe, expect, it } from 'vitest';
import { readAssistantProgress } from './progress';

const written = (message: string) => {
  const whole = JSON.stringify({ replyKind: 'message', message });
  // Still arriving: the string and the object are not closed.
  return whole.slice(0, -2);
};

describe('a reply as it arrives', () => {
  it('is one line until it holds a table', () => {
    expect(readAssistantProgress(written('The plate\nis 80 mm'))).toEqual({
      stage: 'answering',
      text: 'The plate is 80 mm'
    });
  });

  it('never shows a table’s pipes as text on the way in', () => {
    const whole =
      'The sizes:\n| Part | Width |\n|---|---:|\n| Plate | 80 |\nAll in mm.';
    for (let length = 1; length <= whole.length; length += 1) {
      const { text, withTable } = readAssistantProgress(
        written(whole.slice(0, length))
      );
      if (withTable === undefined) expect(text).not.toContain('|');
      else expect(withTable).toContain('| Part | Width |\n|---|-');
    }
    expect(readAssistantProgress(written(whole)).withTable).toBe(whole);
  });

  it('never shows the rule under a header with no opening pipe', () => {
    const whole = 'The sizes:\nPart | Width\n--- | ---:\nPlate | 80';
    for (let length = 1; length <= whole.length; length += 1) {
      const { text, withTable } = readAssistantProgress(
        written(whole.slice(0, length))
      );
      if (withTable === undefined) expect(text).not.toContain('-');
      else expect(withTable).toContain('Part | Width\n--- | -');
    }
    expect(readAssistantProgress(written(whole)).withTable).toBe(whole);
  });
});
