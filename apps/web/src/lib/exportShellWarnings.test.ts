import { describe, expect, it } from 'vitest';
import { exportShellClause, exportShellNote } from './exportShellWarnings';

const TWIN =
  '"Twin Cubes" was written to the STEP file with an outer surface in separate parts that share no edge, where an exact STEP solid is expected to hold one connected shell. Some programs may repair or reject it.';
const SCAN =
  '"Scan" was written to the STEP file with an outer surface in separate parts that share no edge, where an exact STEP solid is expected to hold one connected shell. Some programs may repair or reject it.';

describe('what an exact export says about a shell in separate parts', () => {
  it('says nothing for an export without one', () => {
    expect(exportShellNote([])).toBeNull();
    expect(exportShellClause([])).toBeNull();
  });

  it('says the sentence, which names the body, and counts it on the card', () => {
    expect(exportShellNote([TWIN])).toBe(TWIN);
    expect(exportShellClause([TWIN])).toBe(
      '1 body with a shell in separate parts'
    );
  });

  it('says every body', () => {
    expect(exportShellNote([TWIN, SCAN])).toBe(`${TWIN} ${SCAN}`);
    expect(exportShellClause([TWIN, SCAN])).toBe(
      '2 bodies with a shell in separate parts'
    );
  });
});
