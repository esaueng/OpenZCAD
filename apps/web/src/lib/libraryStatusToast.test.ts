import { describe, expect, it } from 'vitest';
import { libraryStatusToast } from './libraryStatusToast';

describe('libraryStatusToast', () => {
  it('raises a status nothing has announced', () => {
    expect(
      libraryStatusToast('Unpinned Hinge.', { at: 5 }, null, ['Hinge'])
    ).toEqual({ message: 'Unpinned Hinge.' });
  });

  it('stays quiet when a toast already said it', () => {
    const restated = { message: 'Archived Hinge.', at: 6, repeatsStatusAt: 5 };
    expect(
      libraryStatusToast('Archived Hinge.', { at: 5 }, restated, [])
    ).toBeNull();
    const same = { message: 'Could not rename Hinge.', at: 6 };
    expect(libraryStatusToast(same.message, { at: 5 }, same, [])).toBeNull();
    // The same words said again later are news again.
    expect(
      libraryStatusToast(same.message, { at: 9 }, same, [])
    ).not.toBeNull();
  });

  it('marks a failure, unless the source gave its tone', () => {
    expect(
      libraryStatusToast('Could not open Hinge.', { at: 1 }, null, [])?.tone
    ).toBe('warning');
    expect(
      libraryStatusToast(
        'Renamed A to Error Check.',
        { at: 1, tone: 'ready' },
        null,
        []
      )?.tone
    ).toBeUndefined();
  });

  it('shortens a long name so the sentence’s end stays in sight', () => {
    const name = 'A very long project name for the assembly line fixture';
    const message = libraryStatusToast(`Unpinned ${name}.`, { at: 1 }, null, [
      name
    ])!.message;
    expect(message.length).toBeLessThan(45);
    expect(message).toMatch(/fixture\.$/);
  });
});
