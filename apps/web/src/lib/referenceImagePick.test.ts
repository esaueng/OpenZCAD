import { describe, expect, it } from 'vitest';
import {
  NO_INSETS,
  pictureMarkerPosition,
  picturePointAt
} from './referenceImagePick';

describe('two-point scale picks (I05, #2339)', () => {
  const border = { left: 1, top: 1, right: 1, bottom: 1 };

  it('maps a click through the content box, not the border box', () => {
    // 240 × 480 source shown 294 × 588 inside a 1 px border.
    const box = { left: 0, top: 0, width: 296, height: 590 };
    expect(picturePointAt(box, border, 148, 148, 240, 480)).toEqual({
      x: 120,
      y: 120
    });
    expect(picturePointAt(box, border, 148, 442, 240, 480)).toEqual({
      x: 120,
      y: 360
    });
  });

  it('gives the same source pixel at any shown width', () => {
    for (const shown of [294, 180]) {
      const scale = shown / 240;
      const box = {
        left: 10,
        top: 5,
        width: shown + 2,
        height: 480 * scale + 2
      };
      const point = picturePointAt(
        box,
        border,
        10 + 1 + 60 * scale,
        5 + 1 + 400 * scale,
        240,
        480
      );
      expect(point!.x).toBeCloseTo(60, 9);
      expect(point!.y).toBeCloseTo(400, 9);
    }
  });

  it('is unchanged for an unbordered picture', () => {
    const box = { left: 0, top: 0, width: 200, height: 100 };
    expect(picturePointAt(box, NO_INSETS, 10, 50, 400, 200)).toEqual({
      x: 20,
      y: 100
    });
  });

  it('clamps a click on the border to the edge and refuses an empty box', () => {
    const box = { left: 0, top: 0, width: 296, height: 590 };
    expect(picturePointAt(box, border, 0, 590, 240, 480)).toEqual({
      x: 0,
      y: 480
    });
    expect(
      picturePointAt({ ...box, width: 2 }, border, 1, 1, 240, 480)
    ).toBeNull();
  });

  it('draws a marker on the picked pixel inside the border', () => {
    expect(pictureMarkerPosition({ x: 60, y: 480 }, border, 240, 480)).toEqual({
      left: 'calc(1px + 25% - 0.5px)',
      top: 'calc(1px + 100% - 2px)'
    });
  });
});
