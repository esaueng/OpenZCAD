import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { StatusActivityLog } from '../components/StatusActivityLog';
import {
  filterActivityLog,
  getActivityLogSnapshot,
  resetActivityLogForTests
} from './activityLog';
import {
  exportOutcomeTone,
  exportStatusTone,
  type ExportOutcomeCaveats
} from './exportOutcomeTone';
import { stepPmiOmissionNote } from './pmi/stepPmiDisclosure';
import { statusEntryTone } from './statusLifetime';

/**
 * #2444: an AP242 export whose PMI was left out or written unchecked is
 * logged as a warning, from the tone its activity card takes. The status
 * line used to be left to read its own text, which names no failure, so
 * Settings › Activity log filed both as Info.
 */
const NONE: ExportOutcomeCaveats = {
  substituted: false,
  pmiNote: null,
  shellNote: null,
  meshesLeftOut: 0,
  heldOut: 0,
  stale: 0,
  overLimit: false
};

/** What the export handler does with its outcome: one tone, both places. */
function logExport(said: string, caveats: ExportOutcomeCaveats) {
  const tone = exportOutcomeTone(caveats);
  render(
    <StatusActivityLog
      status={said}
      tone={statusEntryTone({ text: said, tone: exportStatusTone(tone) })}
    />
  );
  return tone;
}

const warnings = () =>
  filterActivityLog(getActivityLogSnapshot().entries, {
    levels: new Set(['warning'])
  }).map((entry) => entry.message);

describe('exportOutcomeTone', () => {
  beforeEach(() => resetActivityLogForTests());

  it.each([
    [
      'a frame naming a deleted datum',
      'Position | 0.1 | A — its primary datum A is not declared on the model'
    ],
    [
      'Cylindricity on a freeform face',
      'face type not verified: Cylindricity on a freeform face'
    ]
  ])('logs an AP242 export with %s as a warning', (_case, warning) => {
    const pmiNote = stepPmiOmissionNote([warning]);
    expect(pmiNote).not.toBeNull();
    const said = `Exported 1 body to block.step. ${pmiNote}`;
    // The text alone reads as a success: the log's own guess was Info.
    expect(statusEntryTone({ text: said })).toBe('ready');

    expect(logExport(said, { ...NONE, pmiNote })).toBe('warning');
    expect(warnings()).toEqual([said]);
  });

  it('logs a plain export as Info', () => {
    const said = 'Exported 1 body to block.step.';
    expect(logExport(said, NONE)).toBe('ok');
    expect(warnings()).toEqual([]);
    expect(
      getActivityLogSnapshot().entries.map((entry) => entry.level)
    ).toEqual(['ready']);
  });

  it('logs a clean export of a project named for an error as Info', () => {
    const said = 'Exported 1 body to Error-Check.step.';
    // The text alone reads as a failure; the card says it succeeded.
    expect(statusEntryTone({ text: said })).toBe('warning');
    expect(logExport(said, NONE)).toBe('ok');
    expect(warnings()).toEqual([]);
  });

  it.each([
    ['substituted', { substituted: true }],
    ['shellNote', { shellNote: 'Body 1 has a shell in separate parts.' }],
    ['meshesLeftOut', { meshesLeftOut: 1 }],
    ['heldOut', { heldOut: 1 }],
    ['stale', { stale: 1 }],
    ['overLimit', { overLimit: true }]
  ] as const)('warns for %s as the card did', (_name, caveat) => {
    expect(exportOutcomeTone({ ...NONE, ...caveat })).toBe('warning');
  });
});
