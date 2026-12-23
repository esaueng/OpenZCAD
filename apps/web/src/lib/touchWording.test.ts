import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { shownProjectName } from './demoDefinitions';
import { statusLead, tapWording, touchWording } from './touchWording';

describe('tapWording (U12)', () => {
  it('says tap where a prompt says click, keeping its case and ending', () => {
    expect(tapWording('Diameter: click where the dimension goes.')).toBe(
      'Diameter: tap where the dimension goes.'
    );
    expect(
      tapWording('Click on a side of the line to place the section.')
    ).toBe('Tap on a side of the line to place the section.');
    expect(tapWording('Clicking the first point closes it.')).toBe(
      'Tapping the first point closes it.'
    );
    expect(tapWording('Two clicks; it was clicked; double-click it.')).toBe(
      'Two taps; it was tapped; double-tap it.'
    );
  });

  it('leaves words that only contain "click" alone', () => {
    expect(tapWording('A clicker and clickable rows.')).toBe(
      'A clicker and clickable rows.'
    );
    expect(tapWording('Drag across a view.')).toBe('Drag across a view.');
  });
});

describe('touchWording', () => {
  it.each([
    [
      'Pick a plane or a flat face to sketch on · Esc cancels',
      'Pick a plane or a flat face to sketch on'
    ],
    ['Click a face to reach · Esc cancels.', 'Tap a face to reach.'],
    [
      'Top face selected · pick the second target · Enter keeps · Esc clears',
      'Top face selected · pick the second target'
    ],
    [
      'Measure · pick geometry · Shift+Click totals edges · Esc exits',
      'Measure · pick geometry'
    ],
    [
      'Parameter preview · Press Enter to apply; Escape to cancel',
      'Parameter preview'
    ],
    ['Distance 12 mm · Enter keeps it.', 'Distance 12 mm.'],
    ['Enter keeps the reading', 'Keep the reading'],
    [
      'Enter keeps the reading · click to start over · Esc clears',
      'Tap to start over'
    ],
    ['Measure · pick geometry · M exits', 'Measure · pick geometry'],
    ['Enter creates · Esc cancels', 'Create'],
    ['Clear picks (Esc)', 'Clear picks'],
    ['Saved revision 3 (Ctrl+S)', 'Saved revision 3'],
    ['', '']
  ])('%s', (typed, expected) => {
    expect(touchWording(typed)).toBe(expected);
  });

  it('keeps a message that only contains a key name', () => {
    for (const text of [
      'Added Space frame.',
      'Renamed Enter plate to Tab plate.',
      'Deleted Option A.',
      'Shift the body 5 mm (A).'.replace(' (A)', '')
    ])
      expect(touchWording(text)).toBe(text);
  });
});

describe('statusLead', () => {
  it.each([
    ['Added box.', 'Added box.'],
    ['Demo ready · Try Tweak to change a value', 'Demo ready'],
    [
      'Sketching on the XY plane · Finish sketch when done.',
      'Sketching on the XY plane'
    ],
    [
      'Section view on: XY plane · drag it',
      'Section view on: XY plane · drag it'
    ],
    // One clause has nothing to leave out, however long.
    [
      'Sketching on the selected face of Mounting Bracket',
      'Sketching on the selected face of Mounting Bracket'
    ]
  ])('shows %j as %j, and keeps the rest', (text, lead) => {
    const shown = statusLead(text);
    expect(shown.lead).toBe(lead);
    expect(shown.lead + shown.rest).toBe(text);
  });

  it('never cuts inside the project’s own name', () => {
    const text = 'Exported complete project Fixture plate · rev 2.';
    expect(statusLead(text, 'Fixture plate · rev 2')).toEqual({
      lead: text,
      rest: ''
    });
    // The advice after it is still what gives way.
    expect(
      statusLead(
        `${text.slice(0, -1)} · Saved to Files`,
        'Fixture plate · rev 2'
      )
    ).toEqual({ lead: text.slice(0, -1), rest: ' · Saved to Files' });
  });

  it('names the sample that opened, whose stored name has a separator in it', () => {
    // "Demo · Scissors ready — explore its parts…" was cut inside the name:
    // the notice said only "Demo" (v-iphone-6).
    const status = `${shownProjectName('Demo · Scissors')} ready · Explore its parts and pivot in Assemble`;
    expect(statusLead(status).lead).toBe('Scissors ready');
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
    expect(app).toContain(
      '`${shownProjectName(definition.name)} ready · Explore its parts and pivot in Assemble`'
    );
  });
});
