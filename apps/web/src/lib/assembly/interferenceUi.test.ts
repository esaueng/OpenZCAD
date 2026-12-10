import { describe, expect, it } from 'vitest';
import type { BodyClashVerdict } from '@openzcad/shared';
import {
  checkedPartName,
  describeInterference,
  describeInterferenceSummary,
  describeNotFinal,
  describeSweepSummary,
  describeSweepUnknown,
  INTERFERENCE_PROVISIONAL_HEADLINE,
  INTERFERENCE_UNBUILT_HEADLINE,
  SWEEP_PROVISIONAL_STATUS,
  SWEEP_UNBUILT_STATUS
} from './interferenceUi';

const clear = (
  patch: Partial<Extract<BodyClashVerdict, { kind: 'clear' }>>
): BodyClashVerdict => ({
  kind: 'clear',
  touching: false,
  distance: null,
  closest: null,
  atLeast: null,
  ...patch
});

describe('a result that is not final (AS04)', () => {
  it('says nothing of a final result', () => {
    expect(describeNotFinal('check', {})).toBeNull();
    expect(describeNotFinal('sweep', null)).toBeNull();
    expect(describeNotFinal('check', undefined, null)).toBeNull();
  });

  it('says a part was still loading unless a failed feature alone stands behind it', () => {
    expect(describeNotFinal('check', { provisional: true })?.headline).toBe(
      INTERFERENCE_PROVISIONAL_HEADLINE
    );
    expect(describeNotFinal('sweep', { provisional: true })?.status).toBe(
      SWEEP_PROVISIONAL_STATUS
    );
    expect(
      describeNotFinal('check', { provisional: true, unbuilt: true })?.headline
    ).toBe(INTERFERENCE_UNBUILT_HEADLINE);
    expect(
      describeNotFinal('sweep', { provisional: true, unbuilt: true })?.status
    ).toBe(SWEEP_UNBUILT_STATUS);
  });

  it('is not final when the view drew a stand-in or a refused row, whatever the check built', () => {
    expect(describeNotFinal('check', {}, 'loading')?.headline).toBe(
      INTERFERENCE_PROVISIONAL_HEADLINE
    );
    // A refused row is nothing a second check settles: it asks for a fix.
    expect(describeNotFinal('check', {}, 'unbuilt')?.headline).toBe(
      INTERFERENCE_UNBUILT_HEADLINE
    );
    expect(describeNotFinal('sweep', {}, 'unbuilt')?.status).toBe(
      SWEEP_UNBUILT_STATUS
    );
    // Anything still loading leads: checking again may settle it.
    expect(
      describeNotFinal('check', { provisional: true, unbuilt: true }, 'loading')
        ?.headline
    ).toBe(INTERFERENCE_PROVISIONAL_HEADLINE);
    expect(
      describeNotFinal('check', { provisional: true }, 'unbuilt')?.headline
    ).toBe(INTERFERENCE_PROVISIONAL_HEADLINE);
    expect(
      describeNotFinal('check', { provisional: true, unbuilt: true }, 'unbuilt')
        ?.headline
    ).toBe(INTERFERENCE_UNBUILT_HEADLINE);
  });
});

describe('interference wording (AS04)', () => {
  it('says which exact boolean measured an overlap, and in the document unit', () => {
    const text = describeInterference(
      {
        kind: 'interference',
        volume: 13.37395622,
        proof: 'difference',
        point: { x: 1, y: 2, z: 3 },
        bounds: null,
        complete: true
      },
      'inch'
    );
    expect(text).toEqual({
      tone: 'interference',
      value: '13.37 in³',
      detail:
        '13.37 in³ shared, measured by an exact difference. Inside both at (1, 2, 3) in.'
    });
  });

  describe('an interior witness in a thin overlap (#2293)', () => {
    // Two 10 × 8 × 6 mm boxes, the second at X = 9.9996: a 0.0004 mm
    // overlap whose strictly interior X interval is (9.9996, 10).
    const thin = (at: { x: number; y: number; z: number }) =>
      describeInterference(
        {
          kind: 'interference',
          volume: 0.0192,
          proof: 'intersect',
          point: at,
          bounds: null,
          complete: true
        },
        'mm'
      ).detail;
    /** The coordinates the sentence claims are inside both parts. */
    const claimed = (detail: string) => {
      const match = /Inside both at \(([^)]*)\)/.exec(detail);
      expect(match).not.toBeNull();
      return match![1]!.split(', ').map(Number);
    };

    it('never rounds the axis-aligned witness onto the first part face', () => {
      const x = (9.9996 + 10) / 2;
      const detail = thin({ x, y: 34, z: 3 });
      expect(detail).not.toContain('Inside both at (10, 34, 3) mm');
      const [shownX, shownY, shownZ] = claimed(detail);
      expect(shownX).toBe(x);
      expect(shownX).toBeGreaterThan(9.9996);
      expect(shownX).toBeLessThan(10);
      expect([shownY, shownZ]).toEqual([34, 3]);
      // The readable copy stays, marked as approximate.
      expect(detail).toContain(', about (10, 34, 3) mm.');
    });

    it('prints a rotated witness as the point that was classified', () => {
      // The rotated and translated pair: three decimals put the point at
      // local X ≈ 10.00001285, outside the first box.
      const at = {
        x: 93.79712845123409,
        y: -36.00094213577218,
        z: 39.40187120931664
      };
      const detail = thin(at);
      expect(claimed(detail)).toEqual([at.x, at.y, at.z]);
      expect(detail).toContain('about (93.797, -36.001, 39.402) mm.');
    });

    it('keeps the plain wording where three decimals are the point', () => {
      expect(thin({ x: 5, y: 34, z: 3 })).toBe(
        '0.0192 mm³ shared, measured by an exact intersection. Inside both at (5, 34, 3) mm.'
      );
      expect(thin({ x: 9.875, y: 34.25, z: -3.125 })).toContain(
        'Inside both at (9.875, 34.25, -3.125) mm.'
      );
    });

    it('keeps a fourth decimal in the claim and rounds only the copy', () => {
      expect(thin({ x: 9.9998, y: 34.25, z: -3.125 })).toContain(
        'Inside both at (9.9998, 34.25, -3.125) mm, about (10, 34.25, -3.125) mm.'
      );
    });
  });

  it('marks an incomplete volume as a lower bound and an unmeasured one as unmeasured', () => {
    const base = {
      kind: 'interference' as const,
      point: null,
      bounds: null
    };
    expect(
      describeInterference(
        { ...base, volume: 4, proof: 'intersect', complete: false },
        'mm'
      ).value
    ).toBe('≥ 4 mm³');
    const unmeasured = describeInterference(
      { ...base, volume: null, proof: 'point', complete: false },
      'mm'
    );
    expect(unmeasured.value).toBe('Overlap');
    expect(unmeasured.detail).toMatch(/could not measure/);
  });

  it('separates contact, certified gaps and unmeasured clearance', () => {
    expect(
      describeInterference(clear({ touching: true, distance: 0 }), 'mm').value
    ).toBe('Touching');
    expect(
      describeInterference(
        clear({
          distance: 2,
          atLeast: 2,
          closest: [
            { x: 10, y: 0, z: 0 },
            { x: 12, y: 0, z: 0 }
          ]
        }),
        'mm'
      )
    ).toEqual({
      tone: 'clear',
      value: '2 mm gap',
      detail:
        'Certified minimum distance 2 mm, between (10, 0, 0) mm and (12, 0, 0) mm.'
    });
    expect(describeInterference(clear({ atLeast: 17 }), 'mm').detail).toBe(
      'No shared volume; at least 17 mm apart.'
    );
    expect(describeInterference(clear({ touching: null }), 'mm').detail).toBe(
      'No shared volume. Whether the parts touch is not certified on these surfaces.'
    );
  });
});

describe('interference summaries (AS04)', () => {
  const none = { interfering: 0, unknown: 0, missing: 0 };

  it('claims no overlap only when every pair was decided, and names the pose (#2154)', () => {
    expect(describeInterferenceSummary(none)).toEqual({
      headline: 'No parts overlap at the rest position.',
      status: 'Interference: no parts overlap at the rest position.'
    });
    expect(
      describeInterferenceSummary({ ...none, unknown: 2, missing: 1 }).headline
    ).toBe(
      '2 pairs could not be checked exactly and 1 part had no geometry to check; no overlap found among the other pairs at the rest position.'
    );
    expect(
      describeInterferenceSummary({ interfering: 2, unknown: 1, missing: 0 })
    ).toEqual({
      headline:
        '2 pairs overlap at the rest position; 1 pair could not be checked exactly.',
      status:
        'Interference: 2 pairs of parts overlap at the rest position; 1 pair could not be checked exactly.'
    });
  });

  const swept = {
    overlapping: 0,
    unknown: 0,
    unknownEverywhere: 0,
    onlyUnknown: null,
    missing: 0,
    unchecked: 0
  };

  it('never calls a sweep clear while a pair left at rest was not checked', () => {
    expect(
      describeSweepSummary({ ...swept, unchecked: 1 }, 25, 'Hold')
    ).toEqual({
      headline:
        '1 pair the motion leaves at rest was not checked; no overlap found among the other pairs at the 25 positions checked.',
      status:
        'Interference through motion: 1 pair the motion leaves at rest was not checked; no overlap found among the other pairs at 25 positions checked along Hold.'
    });
    expect(
      describeSweepSummary(
        { ...swept, overlapping: 1, unchecked: 3, missing: 1 },
        25,
        'Hold'
      ).headline
    ).toBe(
      '1 pair overlaps along the motion; 1 part had no geometry to check and 3 pairs the motion leaves at rest were not checked.'
    );
  });

  it('counts an undecided pair in the sweep summary beside the positions (#2183)', () => {
    // The issue's rack and pinion: 37 samples, one pair unknown at each.
    expect(
      describeSweepSummary(
        {
          ...swept,
          unknown: 1,
          unknownEverywhere: 1,
          onlyUnknown: { positions: 37, checked: 37 }
        },
        37,
        'Rack slide (−32.4 mm to 43.0 mm)'
      )
    ).toEqual({
      headline:
        '1 pair could not be checked exactly at any of its 37 positions; no overlap found among the other pairs at the 37 positions checked.',
      status:
        'Interference through motion: 1 pair could not be checked exactly at any of its 37 positions; no overlap found among the other pairs at 37 positions checked along Rack slide (−32.4 mm to 43.0 mm).'
    });
    // The all-clear control keeps its own wording.
    expect(describeSweepSummary(swept, 37, 'Rack slide')).toEqual({
      headline: 'No overlap at the 37 positions checked.',
      status:
        'Interference through motion: no overlap at 37 positions checked along Rack slide.'
    });
  });

  it('leads with what was not decided, so a one-line toast keeps it', () => {
    // The preview's broken row: two pairs Unknown at all 25 positions.
    const broken = describeSweepSummary(
      { ...swept, unknown: 2, unknownEverywhere: 2 },
      25,
      'Slide (0.0 mm to 80.0 mm)'
    );
    expect(broken).toEqual({
      headline:
        '2 pairs could not be checked exactly at any position; no overlap found among the other pairs at the 25 positions checked.',
      status:
        'Interference through motion: 2 pairs could not be checked exactly at any position; no overlap found among the other pairs at 25 positions checked along Slide (0.0 mm to 80.0 mm).'
    });
    // Cut short anywhere after its first clause, neither line reads as a
    // clearance.
    for (const line of [broken.headline, broken.status]) {
      const lead = line.slice(0, line.indexOf(';'));
      expect(lead).toMatch(/could not be checked/);
      expect(lead).not.toMatch(/no overlap/i);
    }
    const rest = describeInterferenceSummary({ ...none, unknown: 1 });
    expect(rest.status).toMatch(
      /^Interference: 1 pair could not be checked exactly; /
    );
    expect(rest.headline).toMatch(/^1 pair could not be checked exactly; /);
  });

  it('says how much of a sweep was undecided, with overlaps and missing parts', () => {
    expect(
      describeSweepSummary(
        {
          ...swept,
          unknown: 1,
          onlyUnknown: { positions: 3, checked: 41 }
        },
        45,
        'Slide'
      ).headline
    ).toBe(
      '1 pair could not be checked exactly at 3 of its 41 positions; no overlap found among the other pairs at the 45 positions checked.'
    );
    expect(
      describeSweepSummary(
        { ...swept, unknown: 2, unknownEverywhere: 1, missing: 1 },
        37,
        'Slide'
      ).headline
    ).toBe(
      '2 pairs could not be checked exactly at some positions and 1 part had no geometry to check; no overlap found among the other pairs at the 37 positions checked.'
    );
    expect(
      describeSweepSummary(
        { ...swept, overlapping: 1, unknown: 2, unknownEverywhere: 2 },
        37,
        'Slide'
      )
    ).toEqual({
      headline:
        '1 pair overlaps along the motion; 2 pairs could not be checked exactly at any position.',
      status:
        'Interference through motion: 1 pair of parts overlaps along Slide; 2 pairs could not be checked exactly at any position.'
    });
  });

  it('says a sweep of held pairs alone was checked once, not at sampled positions (#3057)', () => {
    expect(describeSweepSummary(swept, 1, 'Hold', true)).toEqual({
      headline: 'No overlap where the motion holds the parts, checked once.',
      status:
        'Interference through motion: no overlap where Hold holds the parts, checked once.'
    });
    expect(
      describeSweepSummary({ ...swept, unchecked: 1 }, 1, 'Hold', true)
    ).toEqual({
      headline:
        '1 pair the motion leaves at rest was not checked; no overlap found among the other pairs where the motion holds them, checked once.',
      status:
        'Interference through motion: 1 pair the motion leaves at rest was not checked; no overlap found among the other pairs where Hold holds them, checked once.'
    });
    // A pair checked once is never said to be undecided at 25 positions.
    const held = {
      ...swept,
      unknown: 1,
      unknownEverywhere: 1,
      onlyUnknown: { positions: 25, checked: 25, once: 'held' as const }
    };
    expect(describeSweepSummary(held, 1, 'Hold', true).headline).toBe(
      '1 pair could not be checked exactly where the motion holds it; no overlap found among the other pairs where the motion holds them, checked once.'
    );
    expect(
      describeSweepSummary(
        {
          ...held,
          onlyUnknown: { positions: 25, checked: 25, once: 'rest' as const }
        },
        25,
        'Slide'
      ).headline
    ).toBe(
      '1 pair could not be checked exactly where the motion leaves it at rest; no overlap found among the other pairs at the 25 positions checked.'
    );
  });

  it('names a part with the configuration it was checked in (#2388)', () => {
    expect(checkedPartName('Plate', { rowName: 'Wide' })).toBe('Plate (Wide)');
    expect(checkedPartName('Plate', undefined)).toBe('Plate');
  });

  it("says why a swept pair is undecided, in the check's own words (#2388)", () => {
    expect(
      describeSweepUnknown(['0 mm', '5 mm'], false, [
        'the Wide configuration of Plate could not be built'
      ])
    ).toBe(
      'Not checked exactly at 0 mm, 5 mm: the Wide configuration of Plate could not be built. Not reported as clear there.'
    );
    // Each reason once, without doubling a full stop the kernel wrote.
    expect(
      describeSweepUnknown(['0 mm'], true, [
        'the bodies could not be intersected exactly.',
        'the check returned no result for this position'
      ])
    ).toBe(
      'Not checked exactly at 0 mm, …: the bodies could not be intersected exactly; the check returned no result for this position. Not reported as clear there.'
    );
    expect(describeSweepUnknown(['0 mm'], false, [])).toBe(
      'Not checked exactly at 0 mm; not reported as clear there.'
    );
  });
});
