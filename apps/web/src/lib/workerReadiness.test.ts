import { describe, expect, it } from 'vitest';
import {
  kernelFetchSpans,
  measureWorkerReadiness,
  WorkerReadinessTimeline
} from './workerReadiness';

function clock(start = 1_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    }
  };
}

describe('worker readiness timeline', () => {
  it('splits the first ready into boot, waiting, kernel, session, build and geometry', () => {
    const time = clock(1_100);
    const timeline = new WorkerReadinessTimeline(time.now, {
      start: 1_000,
      end: 1_100
    });
    time.advance(40);
    timeline.end('waiting');
    timeline.begin('kernel');
    time.advance(500);
    timeline.end('kernel');
    timeline.begin('session');
    time.advance(20);
    timeline.end('session');
    timeline.begin('build');
    timeline.begin('geometry');
    time.advance(90);
    timeline.end('geometry');
    time.advance(30);
    timeline.end('build');
    time.advance(5);
    expect(timeline.take()).toEqual({
      spans: [
        { name: 'boot', start: 1_000, end: 1_100 },
        { name: 'waiting', start: 1_100, end: 1_140 },
        { name: 'kernel', start: 1_140, end: 1_640 },
        { name: 'session', start: 1_640, end: 1_660 },
        { name: 'build', start: 1_660, end: 1_780 },
        { name: 'geometry', start: 1_660, end: 1_750 }
      ],
      postedAt: 1_785
    });
  });

  it('is taken once, and records nothing after', () => {
    const time = clock();
    const timeline = new WorkerReadinessTimeline(time.now);
    timeline.begin('build');
    timeline.end('build');
    expect(timeline.take()?.spans).toHaveLength(1);
    expect(timeline.done).toBe(true);
    timeline.begin('kernel');
    timeline.end('kernel');
    expect(timeline.take()).toBeUndefined();
  });

  it('describes the build that produced the ready, not one it superseded', () => {
    const time = clock();
    const timeline = new WorkerReadinessTimeline(time.now);
    timeline.begin('build');
    time.advance(300);
    // Superseded: begun again before it ended.
    timeline.begin('build');
    time.advance(50);
    timeline.end('build');
    time.advance(10);
    // A later end does not move a closed span.
    timeline.end('build');
    expect(timeline.take()?.spans).toEqual([
      { name: 'build', start: 1_300, end: 1_350 }
    ]);
  });

  it('leaves out a span still open when the ready is posted', () => {
    const time = clock();
    const timeline = new WorkerReadinessTimeline(time.now);
    timeline.begin('kernel');
    timeline.end('session');
    expect(timeline.take()?.spans).toEqual([]);
  });
});

describe('kernel fetch spans', () => {
  it('splits the kernel load into its scripts and its core binary', () => {
    const entries = [
      // Before the load: the worker's own boot.
      {
        name: 'https://app/assets/geometryWorker-a.js',
        startTime: 5,
        responseEnd: 30
      },
      { name: 'https://app/assets/exact-b.js', startTime: 80, responseEnd: 95 },
      {
        name: 'https://app/assets/exact-c.js?v=1',
        startTime: 96,
        responseEnd: 140
      },
      { name: 'https://app/assets/src-d.js', startTime: 97, responseEnd: 120 },
      {
        name: 'https://app/assets/remus_wasm_bg-e.wasm',
        startTime: 300,
        responseEnd: 360
      },
      // The translators are their own load.
      {
        name: 'https://app/assets/remus_wasm_io_bg-f.wasm',
        startTime: 400,
        responseEnd: 420
      },
      {
        name: 'https://app/assets/font.woff2',
        startTime: 100,
        responseEnd: 110
      }
    ];
    expect(kernelFetchSpans(entries, 80)).toEqual({
      scripts: { start: 80, end: 140 },
      wasm: { start: 300, end: 360 }
    });
    expect(kernelFetchSpans(entries, 500)).toEqual({});
  });

  it('records a span timed elsewhere, until the ready takes them', () => {
    const timeline = new WorkerReadinessTimeline(() => 0);
    timeline.record('kernelWasm', 10, 20);
    // Malformed: ends before it starts.
    timeline.record('kernelScripts', 30, 20);
    const taken = timeline.take();
    expect(taken?.spans).toEqual([{ name: 'kernelWasm', start: 10, end: 20 }]);
    timeline.record('kernelScripts', 1, 2);
    expect(timeline.take()).toBeUndefined();
  });
});

describe('measureWorkerReadiness', () => {
  it('records each span and the delivery on the receiving timeline', () => {
    const recorded: [string, number, number][] = [];
    measureWorkerReadiness(
      {
        spans: [
          { name: 'kernel', start: 10_200, end: 10_700 },
          { name: 'build', start: 10_720, end: 10_900 }
        ],
        postedAt: 10_910
      },
      12_400,
      10_000,
      (name, start, end) => recorded.push([name, start, end])
    );
    expect(recorded).toEqual([
      ['oz:worker.kernel', 200, 700],
      ['oz:worker.build', 720, 900],
      // Posted at 910, read at 2 400: the main thread was busy for 1.49 s.
      ['oz:worker.delivery', 910, 2_400]
    ]);
  });

  it('clamps rounded cross-thread times and skips malformed spans', () => {
    const recorded: [string, number, number][] = [];
    measureWorkerReadiness(
      {
        spans: [
          { name: 'boot', start: 9_999.6, end: 10_050 },
          { name: 'session', start: Number.NaN, end: 10_100 },
          // Not a span this build knows.
          { name: 'other' as 'boot', start: 10_000, end: 10_010 }
        ],
        // A rounded worker origin can stamp the post after the receipt.
        postedAt: 10_300.4
      },
      10_300,
      10_000,
      (name, start, end) => recorded.push([name, start, end])
    );
    expect(recorded.map(([name]) => name)).toEqual([
      'oz:worker.boot',
      'oz:worker.delivery'
    ]);
    expect(recorded[0]!.slice(1)).toEqual([0, 50]);
    // Never a negative interval.
    const [, start, end] = recorded[1]!;
    expect(start).toBeCloseTo(300.4, 6);
    expect(end).toBe(start);
  });

  it('ignores a message without readiness', () => {
    const recorded: unknown[] = [];
    measureWorkerReadiness(undefined, 0, 0, (...args) => recorded.push(args));
    expect(recorded).toEqual([]);
  });

  it('lands as User Timing measures by default', () => {
    performance.clearMeasures('oz:worker.kernel');
    const origin = performance.timeOrigin;
    measureWorkerReadiness(
      {
        spans: [{ name: 'kernel', start: origin + 1, end: origin + 5 }],
        postedAt: origin + 6
      },
      origin + 8
    );
    const [entry] = performance.getEntriesByName('oz:worker.kernel');
    expect(entry?.startTime).toBeCloseTo(1, 5);
    expect(entry?.duration).toBeCloseTo(4, 5);
    performance.clearMeasures('oz:worker.kernel');
    performance.clearMeasures('oz:worker.delivery');
  });
});
