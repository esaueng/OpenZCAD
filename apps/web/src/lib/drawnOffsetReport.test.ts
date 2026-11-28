import { describe, expect, it } from 'vitest';
import {
  drawnBoundsReporter,
  drawnOffsetReporter,
  type DrawnBounds
} from './drawnOffsetReport';

function recorder() {
  const reports: (number | null)[] = [];
  return { reports, report: drawnOffsetReporter((v) => reports.push(v)) };
}

describe('drawnOffsetReporter', () => {
  it('reports each drawn offset once, as it changes', () => {
    const { reports, report } = recorder();
    report(1);
    report(1);
    report(3);
    expect(reports).toEqual([1, 3]);
  });

  it('keeps the last drawn mesh when a deformation is rejected', () => {
    // Pulled to +3 past the cut, then pushed past zero width in one move:
    // the viewer keeps drawing +3 and reports nothing new, so the note
    // stays for as long as that clipped mesh is on screen.
    const { reports, report } = recorder();
    report(3);
    expect(reports).toEqual([3]);
  });

  it('reports the part restored after a refused release', () => {
    // The release queues the displacement, the host refuses it, and the
    // viewer restores the original mesh: nothing is drawn moved any more.
    const { reports, report } = recorder();
    report(2);
    report(null);
    expect(reports).toEqual([2, null]);
    // A restore with nothing drawn says nothing.
    report(null);
    expect(reports).toEqual([2, null]);
  });

  it('treats a zero or unreadable offset as the part itself', () => {
    const { reports, report } = recorder();
    report(0);
    report(Number.NaN);
    expect(reports).toEqual([]);
    report(2);
    report(0);
    expect(reports).toEqual([2, null]);
  });
});

describe('drawnBoundsReporter', () => {
  const box = (radius: number): DrawnBounds => ({
    min: { x: -radius, y: -radius, z: 0 },
    max: { x: radius, y: radius, z: 10 }
  });

  it('reports each drawn box once, as it changes, and null once restored', () => {
    const reports: (DrawnBounds | null)[] = [];
    const report = drawnBoundsReporter((bounds) => reports.push(bounds));
    report(box(12));
    report(box(12));
    report(box(14));
    report(null);
    report(null);
    expect(reports).toEqual([box(12), box(14), null]);
  });

  it('treats a box that is not finite as nothing moved', () => {
    const reports: (DrawnBounds | null)[] = [];
    const report = drawnBoundsReporter((bounds) => reports.push(bounds));
    report(box(12));
    report({ ...box(12), max: { x: Infinity, y: 0, z: 0 } });
    expect(reports).toEqual([box(12), null]);
  });
});
