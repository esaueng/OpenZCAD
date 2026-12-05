import { describe, expect, it } from 'vitest';
import {
  extrudeHandlesWhilePicking,
  sectionPickTarget
} from './sectionPickTarget';

// Seen from above, a 40 mm box on the origin: the camera 100 above it, so
// its top is 60 along the ray and the XY ghost plane, at Z 0, is 100.
const top = { kind: 'face', distance: 60 };

describe('sectionPickTarget', () => {
  it('takes a ghost plane through a face, but not through a face on its own plane', () => {
    expect(
      sectionPickTarget({ ghost: 100, face: top, sketch: null, datum: null })
    ).toBe('ghost');
    expect(
      sectionPickTarget({
        ghost: 100,
        face: { kind: 'face', distance: 100 },
        sketch: null,
        datum: null
      })
    ).toBe('face');
    expect(
      sectionPickTarget({ ghost: 100, face: null, sketch: null, datum: null })
    ).toBe('ghost');
  });

  it('takes a sketch profile on the box top over the ghost plane behind it', () => {
    expect(
      sectionPickTarget({ ghost: 100, face: top, sketch: 60, datum: null })
    ).toBe('sketch');
  });

  it('takes a datum plane in front of the face over the ghost plane behind it', () => {
    expect(
      sectionPickTarget({ ghost: 100, face: top, sketch: null, datum: 40 })
    ).toBe('datum');
  });

  it('takes a sketch or a datum on the ghost plane itself over the ghost', () => {
    expect(
      sectionPickTarget({ ghost: 100, face: null, sketch: 100, datum: null })
    ).toBe('sketch');
    expect(
      sectionPickTarget({
        ghost: 100,
        face: null,
        sketch: null,
        datum: 100 * (1 + 1e-7)
      })
    ).toBe('datum');
  });

  it('takes a ghost plane 0.04 mm in front of a datum from near or far', () => {
    for (const ghost of [100, 500]) {
      expect(
        sectionPickTarget({
          ghost,
          face: null,
          sketch: null,
          datum: ghost + 0.04
        })
      ).toBe('ghost');
    }
  });

  it('takes a ghost plane in front of a sketch or a datum', () => {
    expect(
      sectionPickTarget({ ghost: 50, face: top, sketch: 60, datum: null })
    ).toBe('ghost');
    expect(
      sectionPickTarget({ ghost: 50, face: null, sketch: null, datum: 80 })
    ).toBe('ghost');
  });

  it('weighs a sketch and a datum by distance, and neither behind the face', () => {
    expect(
      sectionPickTarget({ ghost: null, face: top, sketch: 60, datum: 40 })
    ).toBe('datum');
    expect(
      sectionPickTarget({ ghost: null, face: top, sketch: 30, datum: 40 })
    ).toBe('sketch');
    expect(
      sectionPickTarget({ ghost: null, face: top, sketch: 80, datum: 70 })
    ).toBe('face');
    expect(
      sectionPickTarget({ ghost: null, face: null, sketch: null, datum: null })
    ).toBe('face');
  });
});

describe('extrudeHandlesWhilePicking', () => {
  // A selected profile's arrow and its command's handles, as App passes them.
  const region = { sketchId: 'sketch_1', regionFingerprint: 'r1' };
  const command = [{ id: 'distance' }];

  it('stands the arrow and the command handles down while a pick is armed', () => {
    expect(extrudeHandlesWhilePicking({ region, command }, true)).toEqual({
      region: null,
      command: undefined
    });
  });

  it('passes both through otherwise', () => {
    const handles = { region, command };
    expect(extrudeHandlesWhilePicking(handles, false)).toBe(handles);
  });
});
