import { describe, expect, it } from 'vitest';
import { sheetSide } from './stageRect';

const rect = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom
});

describe('sheetSide', () => {
  const ipad = rect(0, 0, 1194, 834);

  it('reads an iPad’s inspector and a landscape phone’s sheet as a side', () => {
    expect(sheetSide(rect(798, 76, 1182, 802), ipad)).toBe('right');
    expect(sheetSide(rect(12, 76, 396, 802), ipad)).toBe('left');
    expect(sheetSide(rect(452, 52, 852, 328), rect(0, 0, 852, 328))).toBe(
      'right'
    );
    // Half the screen: it starts exactly at the middle.
    expect(sheetSide(rect(368, 52, 736, 349), rect(0, 0, 736, 349))).toBe(
      'right'
    );
  });

  it('reads an iPad’s short page, hanging from the top, as a side', () => {
    // A picked face's page. Read as one along the foot, it had the model
    // lifted over its top, off the screen.
    expect(sheetSide(rect(798, 76, 1182, 507), ipad)).toBe('right');
    expect(sheetSide(rect(12, 76, 396, 240), ipad)).toBe('left');
  });

  it('reads one along the foot as none, centred or across', () => {
    expect(sheetSide(rect(453, 738, 741, 802), ipad)).toBeNull();
    expect(sheetSide(rect(0, 436, 393, 760), rect(0, 0, 393, 760))).toBeNull();
    expect(
      sheetSide(rect(452, 264, 852, 328), rect(0, 0, 852, 328))
    ).toBeNull();
  });

  it('reads one over the whole stage as none', () => {
    expect(sheetSide(rect(0, 111, 393, 760), rect(0, 0, 393, 760))).toBeNull();
    expect(sheetSide(rect(1200, 0, 1500, 834), ipad)).toBeNull();
  });
});
