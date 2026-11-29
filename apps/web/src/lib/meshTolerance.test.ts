import { describe, expect, it } from 'vitest';
import { meshExportUnitsSentence } from './meshExportUnits';
import {
  exceedsTolerance,
  formatDeviation,
  formatDeviationOver,
  MESH_DEFLECTION_MIN,
  meshToleranceOverrunClause,
  meshToleranceOverrunNote,
  tighterMeshDeflection
} from './meshTolerance';

describe('mesh tolerance (#2080)', () => {
  it('compares the measured value, not its rounding', () => {
    // The issue's two checks: Standard and Fine, both over.
    expect(exceedsTolerance(0.099, 0.08)).toBe(true);
    expect(exceedsTolerance(0.027, 0.02)).toBe(true);
    // Rounds to 0.080, still over.
    expect(exceedsTolerance(0.0804, 0.08)).toBe(true);
    // The limit itself, and anything below it, meets it.
    expect(exceedsTolerance(0.08, 0.08)).toBe(false);
    expect(exceedsTolerance(0.0712, 0.08)).toBe(false);
    expect(exceedsTolerance(0, 0.08)).toBe(false);
  });

  it('formats a deviation as the dialog always has', () => {
    expect(formatDeviation(0)).toBe('0');
    expect(formatDeviation(0.0712)).toBe('0.071');
    expect(formatDeviation(0.0049)).toBe('0.0049');
    expect(formatDeviationOver(0.0991, 0.08)).toBe('0.099');
    expect(formatDeviationOver(0.0804, 0.08)).toBe('0.0804');
    expect(formatDeviationOver(0.08000004, 0.08)).toBe('0.08000004');
  });

  it('tightens the mesh deviation in proportion to the overrun', () => {
    // 0.08 × 0.9 × 0.08 / 0.0991 = 0.05812…
    expect(tighterMeshDeflection(0.08, 0.08, 0.0991)).toBe(0.0581);
    // Fine at 0.027 of 0.02: 0.02 × 0.9 × 0.02 / 0.027 = 0.01333…
    expect(tighterMeshDeflection(0.02, 0.02, 0.027)).toBe(0.0133);
    // A hair over still tightens by a fifth, so a retry is never wasted.
    expect(tighterMeshDeflection(0.08, 0.08, 0.0804)).toBe(0.064);
  });

  it('stops once the mesh fits or nothing tighter is left', () => {
    expect(tighterMeshDeflection(0.08, 0.08, 0.0712)).toBeNull();
    expect(tighterMeshDeflection(0.08, 0.08, 0.08)).toBeNull();
    expect(tighterMeshDeflection(MESH_DEFLECTION_MIN, 0.08, 0.099)).toBeNull();
    expect(tighterMeshDeflection(0.0011, 0.001, 0.5)).toBe(MESH_DEFLECTION_MIN);
  });

  it('says what an accepted overrun was in the export summary', () => {
    const overrun = { measured: 0.0991, limit: 0.08 };
    expect(meshToleranceOverrunNote(overrun)).toBe(
      'Its measured deviation, 0.099 mm, exceeds the 0.08 mm allowed; you accepted it before exporting.'
    );
    expect(meshToleranceOverrunClause(overrun)).toBe(
      'deviation 0.099 mm over the 0.08 mm allowed'
    );
    expect(meshToleranceOverrunClause({ measured: 0.0804, limit: 0.08 })).toBe(
      'deviation 0.0804 mm over the 0.08 mm allowed'
    );
  });

  it('drops "ready for slicing" only when asked to', () => {
    expect(meshExportUnitsSentence('Housing', ['3mf'], 'mm')).toBe(
      'Exports Housing in millimeters, ready for slicing.'
    );
    expect(
      meshExportUnitsSentence('Housing', ['3mf'], 'mm', {
        readyForSlicing: true
      })
    ).toBe('Exports Housing in millimeters, ready for slicing.');
    expect(
      meshExportUnitsSentence('Housing', ['3mf'], 'mm', {
        readyForSlicing: false
      })
    ).toBe('Exports Housing in millimeters.');
    // Other units never claimed it, and still say what they said.
    expect(
      meshExportUnitsSentence('Housing', ['3mf'], 'inch', {
        readyForSlicing: false
      })
    ).toBe('Exports Housing in inches, declared in the package.');
  });
});
