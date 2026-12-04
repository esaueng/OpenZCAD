import { describe, expect, it } from 'vitest';
import { motionFrameSchedule } from './frameSchedule';

describe('motion export frame schedule', () => {
  it('samples the complete study and gives each frame a positive delay', () => {
    const schedule = motionFrameSchedule(0.4, 10);
    expect(schedule.count).toBe(4);
    const frames = Array.from({ length: schedule.count }, (_, index) =>
      schedule.frame(index)
    );
    expect(frames.map(({ timeS }) => timeS)).toEqual([
      0,
      0.4 / 3,
      (2 * 0.4) / 3,
      0.4
    ]);
    expect(frames.map(({ delayCs }) => delayCs)).toEqual([10, 10, 10, 10]);
  });

  it('rounds fractional GIF delays without extending the study', () => {
    const schedule = motionFrameSchedule(1.03, 24);
    const frames = Array.from({ length: schedule.count }, (_, index) =>
      schedule.frame(index)
    );
    expect(frames.reduce((sum, { delayCs }) => sum + delayCs, 0)).toBe(103);
    expect(frames.reduce((sum, { holdMs }) => sum + holdMs, 0)).toBeCloseTo(
      1030
    );
    expect(new Set(frames.map(({ delayCs }) => delayCs))).toEqual(
      new Set([4, 5])
    );
  });

  it('uses the minimum two GIF frames and keeps both endpoint poses', () => {
    const schedule = motionFrameSchedule(0.01, 30);
    expect(schedule.count).toBe(2);
    expect(schedule.frame(0)).toMatchObject({ timeS: 0, delayCs: 2 });
    expect(schedule.frame(1)).toMatchObject({ timeS: 0.01, delayCs: 2 });
  });
});
