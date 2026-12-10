import { describe, expect, it } from 'vitest';
import type { MeshQualityReport } from '@openzcad/kernel-adapter/exact';
import { toBodyId } from '@openzcad/shared';
import { meshExportUnitsSentence } from './meshExportUnits';
import {
  clickedMeshExportUnits,
  exceedsTolerance,
  formatDeviation,
  formatDeviationOver,
  MESH_DEFLECTION_MIN,
  meshToleranceOverrunClause,
  meshToleranceOverrunNote,
  tighterMeshDeflection,
  worstMeshCheck
} from './meshTolerance';

function report(
  maxDeviation: number,
  triangleCount: number,
  open = 0,
  sampled = false
): MeshQualityReport {
  return {
    watertight: open === 0,
    triangleCount,
    maxDeviation,
    sampled,
    bodies: [
      {
        bodyId: toBodyId('body_a'),
        boundaryEdges: open,
        nonManifoldEdges: 0,
        watertight: open === 0,
        triangleCount,
        maxDeviation,
        sampledTriangles: triangleCount,
        totalTriangles: triangleCount
      }
    ]
  };
}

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

  /**
   * Review round 1: a glTF in millimetres beside an STL in centimetres is
   * two meshes; the package is held to the worse of them.
   */
  it('folds every unit of a package into its worst check', () => {
    const { result, worstUnits } = worstMeshCheck([
      { units: 'mm', result: report(0.00922, 12) },
      { units: 'cm', result: report(0.01052, 14, 0, true) }
    ]);
    expect(worstUnits).toBe('cm');
    expect(result.maxDeviation).toBe(0.01052);
    expect(result.triangleCount).toBe(14);
    expect(result.sampled).toBe(true);
    expect(result.watertight).toBe(true);
    expect(exceedsTolerance(result.maxDeviation, 0.01)).toBe(true);
  });

  /**
   * #2367 review: the overlap pairs of every unit stand, each at its
   * gravest. A 3MF in centimetres that could not settle a pair is not
   * hidden behind a millimetre glTF that measured a worse deviation.
   */
  it('keeps every unit’s overlap pairs, each at its gravest', () => {
    const a = toBodyId('body_a');
    const b = toBodyId('body_b');
    const c = toBodyId('body_c');
    const { result, worstUnits } = worstMeshCheck([
      {
        units: 'cm',
        result: {
          ...report(0.02, 12),
          overlaps: [
            { a, b, kind: 'unknown', volume: null },
            { a, b: c, kind: 'overlap', volume: 12 }
          ]
        }
      },
      {
        units: 'mm',
        result: {
          ...report(0.05, 12),
          overlaps: [{ a, b: c, kind: 'overlap', volume: null }]
        }
      }
    ]);
    expect(worstUnits).toBe('mm');
    expect(result.overlaps).toEqual([
      { a, b, kind: 'unknown', volume: null },
      { a, b: c, kind: 'overlap', volume: 12 }
    ]);
    // No unit looked: nothing is claimed either way.
    expect(
      worstMeshCheck([{ units: 'mm', result: report(0.05, 12) }]).result
    ).not.toHaveProperty('overlaps');
  });

  it('calls a body open if any unit meshes it open', () => {
    const { result, worstUnits } = worstMeshCheck([
      { units: 'mm', result: report(0.05, 12, 3) },
      { units: 'cm', result: report(0.02, 12) }
    ]);
    expect(worstUnits).toBe('mm');
    expect(result.watertight).toBe(false);
    const flipped = worstMeshCheck([
      { units: 'cm', result: report(0.05, 12) },
      { units: 'mm', result: report(0.02, 12, 3) }
    ]);
    expect(flipped.worstUnits).toBe('cm');
    expect(flipped.result.watertight).toBe(false);
    expect(flipped.result.bodies[0]).toMatchObject({
      watertight: false,
      boundaryEdges: 3
    });
  });

  it('names the worst files of a package in the export summary', () => {
    const overrun = {
      measured: 0.01052,
      limit: 0.01,
      units: 'cm' as const,
      where: 'STL (binary) in centimeters'
    };
    expect(meshToleranceOverrunNote(overrun)).toBe(
      'Its measured deviation, 0.011 mm (STL (binary) in centimeters), exceeds the 0.01 mm allowed; you accepted it before exporting.'
    );
    expect(meshToleranceOverrunClause(overrun)).toBe(
      'deviation 0.011 mm (STL (binary) in centimeters) over the 0.01 mm allowed'
    );
  });

  /**
   * Review round 1: the unit is fixed at the click. An accepted overrun
   * writes in the unit it was approved in, whatever the preference reads by
   * the time the export's target has solved.
   */
  it('writes in the unit fixed at the click', () => {
    expect(
      clickedMeshExportUnits(
        { measured: 0.0991, limit: 0.08, units: 'cm' },
        'inch'
      )
    ).toBe('cm');
    expect(clickedMeshExportUnits(undefined, 'inch')).toBe('inch');
  });
});
