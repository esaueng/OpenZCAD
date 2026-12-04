import { describe, expect, it } from 'vitest';
import type { RebuildProgress } from '@openzcad/kernel-adapter/exact';
import {
  formatElapsed,
  rebuildProgressLabel,
  startupProgressDetail
} from './rebuildProgressLabel';

const measuring = (
  index: number,
  total: number,
  status: RebuildProgress['status'] = 'started'
): RebuildProgress => ({
  stage: 'measurement',
  name: `Body ${index}`,
  index,
  total,
  status
});

describe('rebuild progress status line', () => {
  it('shows the active step and its position', () => {
    expect(rebuildProgressLabel()).toBeNull();
    expect(
      rebuildProgressLabel({
        stage: 'feature',
        name: 'Opening',
        index: 6,
        total: 17,
        status: 'started'
      })
    ).toBe('Building: Opening (6/17)');
  });

  // Large-step plan cause 6: "Body 17 completed in 199.1s" read as the
  // body's own time. A body's measurement completes only after every later
  // body's first pass, so the step's duration is never shown; the figure
  // is the whole rebuild's, and says so.
  it('labels the rebuild time as a total, never as the step’s own', () => {
    const completed = {
      ...measuring(17, 25, 'completed'),
      durationMs: 199_100
    };
    expect(rebuildProgressLabel(completed)).toBe(
      'Measuring: Body 17 (17/25) done'
    );
    expect(rebuildProgressLabel(completed, 199_100)).toBe(
      'Measuring: Body 17 (17/25) done · 199.1s total'
    );
    expect(rebuildProgressLabel(measuring(1, 1), 0)).toBe(
      'Measuring: Body 1 (1/1) · 0.0s total'
    );
  });

  it('omits the count when the total is unknown and ignores a bad clock', () => {
    expect(
      rebuildProgressLabel({
        stage: 'sources',
        name: 'Loading imported sources',
        index: 0,
        total: 0,
        status: 'started'
      })
    ).toBe('Loading sources: Loading imported sources');
    expect(rebuildProgressLabel(measuring(2, 3), Number.NaN)).toBe(
      'Measuring: Body 2 (2/3)'
    );
    expect(rebuildProgressLabel(measuring(2, 3), -5)).toBe(
      'Measuring: Body 2 (2/3)'
    );
  });

  it('omits an out-of-range count, as the startup screen does', () => {
    expect(rebuildProgressLabel(measuring(4, 3))).toBe('Measuring: Body 4');
    expect(rebuildProgressLabel(measuring(0, 3))).toBe('Measuring: Body 0');
  });
});

describe('startup progress detail', () => {
  it('falls back when nothing is known', () => {
    expect(startupProgressDetail()).toBeNull();
  });

  it('names the stage before any count is known', () => {
    expect(
      startupProgressDetail({
        stage: 'sources',
        name: 'Loading imported sources',
        index: 0,
        total: 0,
        status: 'started'
      })
    ).toBe('Loading imported files');
    expect(
      startupProgressDetail({
        stage: 'history',
        name: 'Building history',
        index: 0,
        total: 0,
        status: 'started'
      })
    ).toBe('Building history');
  });

  it('counts features and bodies', () => {
    expect(
      startupProgressDetail({
        stage: 'feature',
        name: 'Import',
        index: 7,
        total: 25,
        status: 'started'
      })
    ).toBe('Building feature 7 of 25');
    expect(
      startupProgressDetail({
        stage: 'checkpoint',
        name: 'Import',
        index: 7,
        total: 25,
        status: 'started'
      })
    ).toBe('Building feature 7 of 25');
    expect(startupProgressDetail(measuring(7, 25))).toBe(
      'Measuring body 7 of 25'
    );
  });

  it('handles one, zero and unknown totals without a false count', () => {
    expect(startupProgressDetail(measuring(1, 1))).toBe('Measuring the body');
    expect(
      startupProgressDetail({
        stage: 'feature',
        name: 'Box',
        index: 1,
        total: 1,
        status: 'started'
      })
    ).toBe('Building the feature');
    expect(startupProgressDetail(measuring(0, 0))).toBe('Measuring bodies');
    expect(startupProgressDetail(measuring(3, 0))).toBe('Measuring bodies');
    expect(startupProgressDetail(measuring(4, 3))).toBe('Measuring bodies');
    expect(
      startupProgressDetail({
        stage: 'feature',
        name: 'Box',
        index: 0,
        total: 0,
        status: 'started'
      })
    ).toBe('Building history');
  });
});

describe('elapsed time', () => {
  it('counts whole seconds, then minutes', () => {
    expect(formatElapsed(-1)).toBe('0 s');
    expect(formatElapsed(999)).toBe('0 s');
    expect(formatElapsed(42_400)).toBe('42 s');
    expect(formatElapsed(60_000)).toBe('1 min');
    expect(formatElapsed(65_000)).toBe('1 min 5 s');
    expect(formatElapsed(100_900)).toBe('1 min 40 s');
  });
});
