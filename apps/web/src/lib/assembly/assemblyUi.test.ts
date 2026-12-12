import { describe, expect, it } from 'vitest';
import {
  assemblyName,
  defaultLimit,
  formatAssemblyValue,
  formatSweepSpan,
  jointValueSummary,
  nextPositionName,
  sliderRange,
  sliderTrack,
  sliderTrackPosition,
  sliderTrackValue,
  suggestJointKind,
  sweepDof,
  sweepUnavailableReason,
  unitSymbol
} from './assemblyUi';
import { emptyAssemblySet } from '@openzcad/shared';

describe('assembly presentation helpers', () => {
  it('suggests a joint type from the two picks', () => {
    expect(suggestJointKind('circle', 'cylinder')).toBe('revolute');
    expect(suggestJointKind('cylinder', 'circle')).toBe('revolute');
    expect(suggestJointKind('plane', 'plane')).toBe('rigid');
    expect(suggestJointKind('line', 'plane')).toBe('slider');
    expect(suggestJointKind('vertex', 'line')).toBe('slider');
    expect(suggestJointKind('vertex', 'plane')).toBe('revolute');
    expect(suggestJointKind('circle', null)).toBe('revolute');
  });

  it('formats values in their stored units, one decimal, never -0.0', () => {
    expect(formatAssemblyValue(12, 'deg')).toBe('12.0°');
    expect(formatAssemblyValue(-4.46, 'mm')).toBe('-4.5 mm');
    expect(formatAssemblyValue(-0.01, 'deg')).toBe('0.0°');
    expect(jointValueSummary('cylindrical', [90, 5])).toBe('90.0° · 5.0 mm');
    expect(jointValueSummary('rigid', [])).toBe('Fixed');
  });

  it('never shows a positive sweep span as zero, and rounds a bound up (#2314)', () => {
    // A 1 s study: 1/24 s apart, each turn found to within 1/384 s.
    expect(formatSweepSpan(1 / 24, 's')).toBe('0.04 s');
    expect(formatSweepSpan(1 / 384, 's', 'mm', 'up')).toBe('0.003 s');
    expect(formatSweepSpan(1 / 384, 's')).toBe('0.003 s');
    expect(formatSweepSpan(0.0042, 's')).toBe('0.004 s');
    expect(formatSweepSpan(2 / 24 / 16, 's', 'mm', 'up')).toBe('0.006 s');
    // Exactly representable bounds stay as they are.
    expect(formatSweepSpan(0.01, 's', 'mm', 'up')).toBe('0.01 s');
    expect(formatSweepSpan(0.5, 's', 'mm', 'up')).toBe('0.5 s');
    expect(formatSweepSpan(10, 's')).toBe('10 s');
    expect(formatSweepSpan(0, 's', 'mm', 'up')).toBe('0 s');
    // A bound a hair above a step still goes up; a vanishing one stays
    // positive instead of asking toFixed for 102 decimals.
    expect(formatSweepSpan(1.1520000001 / 384, 's', 'mm', 'up')).toBe(
      '0.004 s'
    );
    expect(formatSweepSpan(1e-14 / 24, 's')).toBe('4e-16 s');
    expect(formatSweepSpan(1e-14 / 384, 's', 'mm', 'up')).toBe('3e-17 s');
    expect(formatSweepSpan(1e-100 / 384, 's', 'mm', 'up')).toBe('1e-100 s');
    expect(formatSweepSpan(1e-100 / 24, 's')).toBe('0 s');
    // The product's rounding error never takes a bound below its value.
    expect(formatSweepSpan(1.0000000000000048e-100, 's', 'mm', 'up')).toBe(
      '2e-100 s'
    );
    expect(formatSweepSpan(0.003000000000000001, 's', 'mm', 'up')).toBe(
      '0.004 s'
    );
    expect(formatSweepSpan(0.003, 's', 'mm', 'up')).toBe('0.003 s');
    expect(formatSweepSpan(0.07, 's', 'mm', 'up')).toBe('0.07 s');
    // Exactly, at either end of the range: a double above a decimal goes
    // up a step, the double of a decimal stays, and a large bound keeps
    // every digit.
    expect(formatSweepSpan(7.000000000000001e-24, 's', 'mm', 'up')).toBe(
      '8e-24 s'
    );
    expect(formatSweepSpan(1e-25, 's', 'mm', 'up')).toBe('1e-25 s');
    expect(formatSweepSpan(100000000000000.25, 's', 'mm', 'up')).toBe(
      '100000000000000.25 s'
    );
    expect(formatSweepSpan(1e21, 'deg', 'mm', 'up')).toBe(
      '1000000000000000000000.0°'
    );
    expect(
      formatSweepSpan(Number.MAX_VALUE, 's', 'mm', 'up').endsWith('.00 s')
    ).toBe(false);
    expect(formatSweepSpan(Number.MAX_VALUE, 's', 'mm', 'up')).not.toContain(
      'Infinity'
    );
    // Outside a sweep's own spans, still up and still whole: a negative
    // rounds toward zero, and an exponent keeps its digits.
    expect(formatSweepSpan(-0.016, 's', 'mm', 'up')).toBe('-0.01 s');
    expect(formatSweepSpan(-0.01, 's', 'mm', 'up')).toBe('-0.01 s');
    expect(formatSweepSpan(-1.234567890123456e30, 's', 'mm', 'up')).toBe(
      '-1234567890123456000000000000000 s'
    );
    expect(formatSweepSpan(1.234567890123456e30, 's')).toBe(
      '1.234567890123456e+30 s'
    );
    expect(formatSweepSpan(-0, 's', 'mm', 'up')).toBe('0 s');
    // Turns and lengths keep their decimals, a bound rounded up.
    expect(formatSweepSpan(10, 'deg')).toBe('10.0°');
    expect(formatSweepSpan(10 / 16, 'deg', 'mm', 'up')).toBe('0.7°');
    expect(formatSweepSpan(0.02, 'deg', 'mm', 'up')).toBe('0.02°');
    expect(formatSweepSpan(80 / 36 / 16, 'mm', 'mm', 'up')).toBe('0.2 mm');
    expect(formatSweepSpan(0.111, 'mm', 'inch', 'up')).toBe('0.12 in');
  });

  it('labels lengths in the document unit (review I56)', () => {
    expect(formatAssemblyValue(0.255, 'mm', 'inch')).toBe('0.26 in');
    expect(jointValueSummary('cylindrical', [90, 2], 'inch')).toBe(
      '90.0° · 2.00 in'
    );
    expect(formatAssemblyValue(1.5, 'mm', 'cm')).toBe('1.50 cm');
    expect(unitSymbol('mm', 'inch')).toBe('in');
    expect(unitSymbol('deg', 'inch')).toBe('°');
    // A new limit and the free slider span 4 in, not 100 in.
    expect(defaultLimit('mm', 0, 'inch')).toEqual({ min: 0, max: 4 });
    expect(sliderRange('mm', null, 0, 'inch')).toEqual({ min: -4, max: 4 });
  });

  it('plays the first value with a range, and says why when none has one', () => {
    expect(sweepDof({ kind: 'revolute', limits: [null] })).toBe(0);
    expect(sweepDof({ kind: 'slider', limits: [null] })).toBeNull();
    expect(sweepDof({ kind: 'slider', limits: [{ min: 0, max: 20 }] })).toBe(0);
    // Planar slides are unlimited; its turn still plays.
    expect(sweepDof({ kind: 'planar', limits: [null, null, null] })).toBe(2);
    expect(sweepUnavailableReason({ kind: 'rigid', limits: [] })).toMatch(
      /rigid/
    );
    expect(sweepUnavailableReason({ kind: 'slider', limits: [null] })).toMatch(
      /limits/
    );
    expect(sweepUnavailableReason({ kind: 'revolute', limits: [null] })).toBe(
      null
    );
  });

  it('starts limits and slider travel around the current value', () => {
    expect(defaultLimit('deg', 120)).toEqual({ min: -90, max: 120 });
    expect(defaultLimit('mm', -5)).toEqual({ min: -5, max: 100 });
    expect(sliderRange('deg', null, 0)).toEqual({ min: -180, max: 180 });
    expect(sliderRange('mm', { min: 2, max: 8 }, 4)).toEqual({
      min: 2,
      max: 8
    });
  });

  it('puts both slider ends on a step, each the exact limit (#2180)', () => {
    const gear = { min: -32.398223686155006, max: 43 };
    const track = sliderTrack(gear, 0.1);
    expect(track).toEqual({ min: -32.4, max: 43, step: 0.1 });
    // End and Home land on the track's ends: the exact limits.
    expect(sliderTrackValue(track.max, gear, track)).toBe(43);
    expect(sliderTrackValue(track.min, gear, track)).toBe(gear.min);
    // Steps between are kept as they are.
    expect(sliderTrackValue(-32.3, gear, track)).toBe(-32.3);
    expect(sliderTrackValue(42.9, gear, track)).toBe(42.9);
    // A limit already on the grid, even one floats miss (0.3 / 0.1), stays.
    expect(sliderTrack({ min: 0.3, max: 8 }, 0.1)).toEqual({
      min: 0.3,
      max: 8,
      step: 0.1
    });
    expect(sliderTrack({ min: -180, max: 180 }, 0.5)).toEqual({
      min: -180,
      max: 180,
      step: 0.5
    });
    // Both ends between steps, in degrees and inches.
    expect(sliderTrack({ min: -37.25, max: 123.2 }, 0.5)).toEqual({
      min: -37.5,
      max: 123.5,
      step: 0.5
    });
    expect(sliderTrack({ min: 0.123, max: 1.275 }, 0.01)).toEqual({
      min: 0.12,
      max: 1.28,
      step: 0.01
    });
    expect(sliderTrack({ min: -0.04, max: 0.04 }, 0.1)).toEqual({
      min: -0.1,
      max: 0.1,
      step: 0.1
    });
    // A span inside one step has no step between its ends: it runs
    // between the exact limits without a grid.
    expect(sliderTrack({ min: 0.06, max: 0.07 }, 0.1)).toEqual({
      min: 0.06,
      max: 0.07,
      step: 'any'
    });
    expect(sliderTrack({ min: 0, max: 0.1 }, 0.1)).toEqual({
      min: 0,
      max: 0.1,
      step: 'any'
    });
  });

  it('shows a value where End and Home still move it (#2180)', () => {
    const gear = { min: -32.398223686155006, max: 43.08 };
    const track = sliderTrack(gear, 0.1);
    expect(track).toEqual({ min: -32.4, max: 43.1, step: 0.1 });
    // A value at a limit sits at that end of the track.
    expect(sliderTrackPosition(43.08, gear, track)).toBe(43.1);
    expect(sliderTrackPosition(gear.min, gear, track)).toBe(-32.4);
    const turn = { min: -37.25, max: 123.2 };
    expect(sliderTrackPosition(123.2, turn, sliderTrack(turn, 0.5))).toBe(
      123.5
    );
    // Any other value shows as it is, but at least a step inside an end,
    // where a browser would not round it onto the end.
    expect(sliderTrackPosition(10.37, gear, track)).toBe(10.37);
    expect(sliderTrackPosition(43.06, gear, track)).toBe(43);
    expect(sliderTrackPosition(-32.39, gear, track)).toBe(-32.3);
    // Without a grid, the value as it is.
    const narrow = { min: 0.06, max: 0.07 };
    const free = sliderTrack(narrow, 0.1);
    expect(sliderTrackPosition(0.065, narrow, free)).toBe(0.065);
    expect(sliderTrackPosition(0.07, narrow, free)).toBe(0.07);
    expect(sliderTrackValue(0.07, narrow, free)).toBe(0.07);
  });

  it('lands on the exact limit through float noise and far from zero (#2180)', () => {
    // A browser reports End on a limit that is a rounding off 0.07 as 0.07.
    const noisy = { min: 0.06, max: 0.07000000000000002 };
    const free = sliderTrack(noisy, 0.1);
    expect(sliderTrackValue(0.07, noisy, free)).toBe(noisy.max);
    expect(sliderTrackValue(0.06000000000000001, noisy, free)).toBe(0.06);
    // A step back from an end is still a step, not the end.
    const gear = { min: -32.398223686155006, max: 43 };
    const track = sliderTrack(gear, 0.1);
    expect(sliderTrackValue(42.9, gear, track)).toBe(42.9);
    expect(sliderTrackValue(-32.3, gear, track)).toBe(-32.3);
    // Even on a long slide, where a billionth of the travel is two steps.
    const long = { min: 0, max: 200000 };
    const longTrack = sliderTrack(long, 0.0001);
    expect(sliderTrackValue(199999.9999, long, longTrack)).toBe(199999.9999);
    expect(sliderTrackValue(0.0001, long, longTrack)).toBe(0.0001);
    expect(sliderTrackValue(200000, long, longTrack)).toBe(200000);
    // Far from zero, a value near an end still shows a step inside it:
    // 100000000.9999 m on a 0.1 mm grid is 13 digits.
    const far = { min: 100000000, max: 100000001 };
    const farTrack = sliderTrack(far, 0.0001);
    expect(farTrack).toEqual({ ...far, step: 0.0001 });
    expect(sliderTrackPosition(100000000.99998, far, farTrack)).toBe(
      100000000.9999
    );
    expect(sliderTrackPosition(100000000.00002, far, farTrack)).toBe(
      100000000.0001
    );
  });

  it('names positions and trims stored names', () => {
    const set = emptyAssemblySet();
    expect(nextPositionName(set)).toBe('Position 1');
    set.positions.push({ id: 'p', name: 'Position 1', values: {} });
    expect(nextPositionName(set)).toBe('Position 2');
    expect(assemblyName('  Lid  ', 'Body')).toBe('Lid');
    expect(assemblyName('   ', 'Body')).toBe('Body');
    expect(assemblyName('x'.repeat(200), 'Body')).toHaveLength(120);
  });
});
