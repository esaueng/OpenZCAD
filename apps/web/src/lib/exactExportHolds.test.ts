import { describe, expect, it } from 'vitest';
import {
  holdRow,
  holdShown,
  NO_EXACT_EXPORT_HOLDS,
  openedPalette
} from './exactExportHolds';

describe('the open STEP and IGES entry points (#2459)', () => {
  it('counts every opening and no closing', () => {
    // The desktop app's native menu holds the row on screen.
    let holds = holdShown(NO_EXACT_EXPORT_HOLDS, 1);
    expect(holds).toMatchObject({ shown: 1, openings: 1 });

    // The File menu opens over it, then closes.
    holds = holdShown(holds, 1);
    expect(holds).toMatchObject({ shown: 2, openings: 2 });
    holds = holdShown(holds, -1);
    expect(holds).toMatchObject({ shown: 1, openings: 2 });

    // A row's export selector, the active row's among them, opens and
    // closes: its opening is counted as the File menu's is.
    holds = holdRow(holds, 'narrow', 1);
    expect(holds.openings).toBe(3);
    expect([...holds.rows]).toEqual([['narrow', 1]]);
    holds = holdRow(holds, 'narrow', -1);
    expect(holds.openings).toBe(3);
    expect(holds.rows.size).toBe(0);

    // The palette opens; its closing changes nothing.
    holds = openedPalette(holds);
    expect(holds).toMatchObject({ shown: 1, openings: 4 });
  });

  it('keeps a row held while any of its selectors is open', () => {
    let holds = holdRow(NO_EXACT_EXPORT_HOLDS, 'narrow', 1);
    holds = holdRow(holds, 'narrow', 1);
    holds = holdRow(holds, 'narrow', -1);
    expect([...holds.rows]).toEqual([['narrow', 1]]);
    expect(holds.openings).toBe(2);
  });
});
