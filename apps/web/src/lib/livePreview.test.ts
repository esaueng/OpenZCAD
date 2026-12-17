import { describe, expect, it, vi } from 'vitest';
import {
  borrowPreviewResult,
  GEOMETRY_PREVIEW_SCHEDULING,
  LivePreview
} from './livePreview';

interface Doc {
  value: number;
}

/** A derive() whose completion the test controls. */
function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePreview(overrides: {
  derive: (document: Doc) => Promise<string>;
  now?: () => number;
  slowFrameMs?: number;
}) {
  const published: (Doc | null)[] = [];
  const built: number[] = [];
  const preview = new LivePreview<Doc, string>({
    build: (value) => {
      built.push(value);
      return value === 0 ? null : { value };
    },
    derive: overrides.derive,
    publish: (preview) => published.push(preview?.document ?? null),
    ...(overrides.now ? { now: overrides.now } : {}),
    ...(overrides.slowFrameMs === undefined
      ? {}
      : { slowFrameMs: overrides.slowFrameMs })
  });
  return { preview, published, built };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('coalescing', () => {
  it('lets a new rest check finish while a borrowed release is pending and ignores its late failure', async () => {
    const release = deferred();
    const published: string[] = [];
    const failure = vi.fn();
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: ({ value }, signal) =>
        value === 1
          ? borrowPreviewResult(release.promise, signal)
          : Promise.resolve('second'),
      publish: (result) => {
        if (result) published.push(result.derived);
      },
      onFailure: failure
    });
    preview.request(1);
    preview.clear();
    preview.request(2);
    await settle();
    expect(published).toEqual(['second']);
    release.reject(new Error('first refused'));
    await expect(release.promise).rejects.toThrow('first refused');
    await settle();
    expect(failure).not.toHaveBeenCalled();
    expect(published).toEqual(['second']);
  });

  it('rejects an aborted intermediate frame even when its derive ignores cancellation', async () => {
    const first = deferred();
    const published: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (document) =>
        document.value === 1 ? first.promise : Promise.resolve('new geometry'),
      publish: (result) => {
        if (result) published.push(result.document.value);
      },
      cancelSuperseded: true,
      publishIntermediate: true
    });
    preview.request(1);
    preview.request(2);
    first.resolve('aborted geometry');
    await settle();
    expect(published).toEqual([2]);
    preview.clear();
  });
  it('aborts superseded geometry frames and publishes only the latest value', async () => {
    const signals: AbortSignal[] = [];
    const published: number[] = [];
    const failure = vi.fn();
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (document, signal) => {
        signals.push(signal);
        return document.value === 1
          ? new Promise((_resolve, reject) => {
              signal.addEventListener(
                'abort',
                () => reject(new Error('Cancelled preview.')),
                { once: true }
              );
            })
          : Promise.resolve('geometry');
      },
      publish: (result) => {
        if (result) published.push(result.document.value);
      },
      onFailure: failure,
      cancelSuperseded: true,
      publishIntermediate: true
    });
    preview.request(1);
    preview.request(2);
    preview.request(3);
    await settle();
    expect(signals[0]!.aborted).toBe(true);
    expect(published).toEqual([3]);
    expect(failure).not.toHaveBeenCalled();
    expect(preview.degraded).toBe(false);
    preview.clear();
  });

  it('hands a live matching frame to a release without publishing it into the next gesture', async () => {
    const frame = deferred();
    const signals: AbortSignal[] = [];
    const publish = vi.fn();
    let current = false;
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (doc, signal) => {
        signals.push(signal);
        return doc.value === 1 ? frame.promise : Promise.resolve('next');
      },
      publish,
      isCurrent: () => current
    });
    preview.request(1);
    expect(preview.takeRequested(1)).toBeNull();
    current = true;
    expect(preview.takeRequested(2)).toBeNull();
    const released = preview.takeRequested(1);
    expect(released?.document.value).toBe(1);
    expect(preview.takeRequested(1)).toBeNull();
    preview.stop();
    preview.request(2);
    expect(signals[0]?.aborted).toBe(false);
    frame.resolve('released');
    await expect(released!.result).resolves.toBe('released');
    await settle();
    expect(publish.mock.calls).toEqual([
      [{ document: { value: 2 }, derived: 'next' }]
    ]);
  });

  it('lets a retaken release cancel its display and start the next pointer value', async () => {
    const publish = vi.fn();
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (doc, signal) =>
        doc.value === 1
          ? new Promise((_resolve, reject) => {
              signal.addEventListener(
                'abort',
                () => reject(new Error('cancelled')),
                { once: true }
              );
            })
          : Promise.resolve('next'),
      publish
    });
    preview.request(1);
    const release = preview.takeRequested(1)!;
    release.cancel();
    preview.request(2);
    await expect(release.result).rejects.toThrow('cancelled');
    await settle();
    expect(publish.mock.calls).toEqual([
      [{ document: { value: 2 }, derived: 'next' }]
    ]);
  });

  it('cancels a released display when its project or selection clears', async () => {
    const frame = deferred();
    let signal: AbortSignal | undefined;
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (_doc, abortSignal) => {
        signal = abortSignal;
        return frame.promise;
      },
      publish: vi.fn()
    });
    preview.request(1);
    const released = preview.takeRequested(1);
    expect(released).not.toBeNull();
    preview.clear();
    expect(signal?.aborted).toBe(true);
    frame.resolve('obsolete');
    await settle();
  });

  it('takes the queued release value before the old pointer frame settles', async () => {
    const old = deferred();
    const latest = deferred();
    const signals: AbortSignal[] = [];
    const publish = vi.fn();
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (doc, signal) => {
        signals.push(signal);
        return doc.value === 1 ? old.promise : latest.promise;
      },
      publish,
      publishIntermediate: true
    });
    preview.request(1);
    preview.request(2);
    const release = preview.takeRequested(2)!;
    expect(release.document.value).toBe(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    old.resolve('obsolete');
    await settle();
    preview.clear();
    expect(signals[1]!.aborted).toBe(true);
    latest.resolve('released');
    await expect(release.result).resolves.toBe('released');
    expect(publish).not.toHaveBeenCalledWith(
      expect.objectContaining({ derived: 'obsolete' })
    );
  });

  it('aborts an in-flight geometry frame on release without publishing a late result', async () => {
    const frame = deferred();
    let signal: AbortSignal | undefined;
    const publish = vi.fn();
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (_document, abortSignal) => {
        signal = abortSignal;
        return frame.promise;
      },
      publish,
      cancelSuperseded: true
    });
    preview.request(1);
    preview.stop();
    expect(signal!.aborted).toBe(true);
    frame.resolve('late geometry');
    await settle();
    expect(publish).not.toHaveBeenCalled();
  });
  it('keeps only the newest value requested during a rebuild', async () => {
    const first = deferred();
    let call = 0;
    const { preview, published, built } = makePreview({
      derive: () => {
        call += 1;
        return call === 1 ? first.promise : Promise.resolve('derived');
      }
    });

    preview.request(1);
    // Three more arrive while the first rebuild is still running.
    preview.request(2);
    preview.request(3);
    preview.request(4);
    first.resolve('derived');
    await settle();

    // 1 was built and superseded; only 4 survived the wait. 2 and 3 never ran.
    expect(built).toEqual([1, 4]);
    expect(published.map((doc) => doc?.value)).toEqual([4]);
  });

  it('runs one rebuild at a time', async () => {
    let concurrent = 0;
    let peak = 0;
    const { preview } = makePreview({
      derive: async () => {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        await settle();
        concurrent -= 1;
        return 'derived';
      }
    });

    preview.request(1);
    preview.request(2);
    preview.request(3);
    await settle();
    await settle();
    await settle();

    expect(peak).toBe(1);
  });

  it('ignores a result that lands after the gesture was cleared', async () => {
    const pending = deferred();
    const { preview, published } = makePreview({
      derive: () => pending.promise
    });

    preview.request(5);
    preview.clear();
    // The rebuild finishes after the drag already ended.
    pending.resolve('derived');
    await settle();

    // Only the clear itself published, and it published null.
    expect(published).toEqual([null]);
  });
});

describe('failure and invalid input', () => {
  it('skips a frame whose rebuild rejects, without stopping', async () => {
    let call = 0;
    const { preview, published } = makePreview({
      derive: () => {
        call += 1;
        return call === 1
          ? Promise.reject(new Error('invalid radius'))
          : Promise.resolve('derived');
      }
    });

    preview.request(1);
    await settle();
    preview.request(2);
    await settle();

    expect(published.map((doc) => doc?.value)).toEqual([2]);
  });

  it('reports only a failure for the value that is still current', async () => {
    const first = deferred();
    const failures: { error: unknown; value: number }[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (document) =>
        document.value === 1
          ? first.promise
          : Promise.reject(new Error('current value is invalid')),
      publish: () => undefined,
      onFailure: (failure) => failures.push(failure)
    });

    preview.request(1);
    preview.request(2);
    first.reject(new Error('superseded value is invalid'));
    await settle();

    expect(failures).toHaveLength(1);
    expect(failures[0]?.value).toBe(2);
    expect(failures[0]?.error).toEqual(new Error('current value is invalid'));
  });

  it('reports a synchronous candidate-build failure without wedging', async () => {
    const failures: { error: unknown; value: number }[] = [];
    const built: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => {
        built.push(value);
        if (value === 1) {
          throw new Error('candidate cannot be built');
        }
        return { value };
      },
      derive: () => Promise.resolve('derived'),
      publish: () => undefined,
      onFailure: (failure) => failures.push(failure)
    });

    preview.request(1);
    await settle();
    preview.request(2);
    await settle();

    expect(built).toEqual([1, 2]);
    expect(failures.map((failure) => failure.value)).toEqual([1]);
  });

  it('ignores non-positive values', async () => {
    const { preview, built } = makePreview({
      derive: () => Promise.resolve('derived')
    });

    preview.request(0);
    preview.request(-3);
    await settle();

    expect(built).toEqual([]);
  });

  it('supports signed operations through an explicit value policy', async () => {
    const built: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => {
        built.push(value);
        return { value };
      },
      derive: () => Promise.resolve('derived'),
      publish: () => undefined,
      acceptValue: (value) => Math.abs(value) >= 0.1
    });

    preview.request(-8);
    await settle();
    preview.request(0);
    await settle();

    expect(built).toEqual([-8]);
  });

  it('publishes nothing when the value cannot build a document', async () => {
    const published: unknown[] = [];
    let derived = 0;
    const preview = new LivePreview<Doc, string>({
      // Stands in for a selection that cannot express this edit at all.
      build: () => null,
      derive: () => {
        derived += 1;
        return Promise.resolve('derived');
      },
      publish: (value) => published.push(value)
    });

    preview.request(5);
    await settle();

    expect(published).toEqual([]);
    expect(derived).toBe(0);
  });
});

describe('slow rebuilds degrade for the rest of the gesture', () => {
  it('stops previewing once a rebuild exceeds the budget', async () => {
    let clock = 0;
    const { preview, built } = makePreview({
      derive: () => {
        clock += 500; // one slow rebuild
        return Promise.resolve('derived');
      },
      now: () => clock,
      slowFrameMs: 400
    });

    preview.request(1);
    await settle();
    expect(preview.degraded).toBe(true);

    preview.request(2);
    await settle();
    expect(built).toEqual([1]);
  });

  it('re-arms on the next gesture', async () => {
    let clock = 0;
    let call = 0;
    const { preview, built } = makePreview({
      derive: () => {
        call += 1;
        clock += call === 1 ? 500 : 10;
        return Promise.resolve('derived');
      },
      now: () => clock,
      slowFrameMs: 400
    });

    preview.request(1);
    await settle();
    expect(preview.degraded).toBe(true);

    preview.clear();
    expect(preview.degraded).toBe(false);

    preview.request(2);
    await settle();
    expect(built).toEqual([1, 2]);
  });

  it('can keep coalescing until a simple edit reaches the latest value', async () => {
    let clock = 0;
    const first = deferred();
    let call = 0;
    const { preview, published, built } = (() => {
      const publishedDocuments: (Doc | null)[] = [];
      const builtValues: number[] = [];
      const instance = new LivePreview<Doc, string>({
        build: (value) => {
          builtValues.push(value);
          return { value };
        },
        derive: () => {
          call += 1;
          clock += 500;
          return call === 1 ? first.promise : Promise.resolve('derived');
        },
        publish: (value) => publishedDocuments.push(value?.document ?? null),
        now: () => clock,
        slowFrameMs: 400,
        continueAfterSlow: true
      });
      return {
        preview: instance,
        published: publishedDocuments,
        built: builtValues
      };
    })();

    preview.request(17);
    preview.request(18);
    first.resolve('derived');
    await settle();

    expect(preview.degraded).toBe(true);
    expect(built).toEqual([17, 18]);
    expect(published.map((document) => document?.value)).toEqual([18]);
  });
});

describe('degrading', () => {
  it('announces the moment it stops previewing, once', async () => {
    const degrades: number[] = [];
    let clock = 0;
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      // Every rebuild takes longer than the budget below.
      derive: () => {
        clock += 500;
        return Promise.resolve('derived');
      },
      publish: () => undefined,
      now: () => clock,
      slowFrameMs: 400,
      continueAfterSlow: true,
      onDegrade: () => degrades.push(clock)
    });

    preview.request(1);
    await settle();
    preview.request(2);
    await settle();

    // The handle keeps moving and the previewer keeps accepting values, but
    // the consumer is told exactly once that geometry stopped following.
    expect(preview.degraded).toBe(true);
    expect(degrades).toHaveLength(1);
  });

  it('says nothing while rebuilds keep up', async () => {
    const degrades: number[] = [];
    let clock = 0;
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () => {
        clock += 10;
        return Promise.resolve('derived');
      },
      publish: () => undefined,
      now: () => clock,
      slowFrameMs: 400,
      onDegrade: () => degrades.push(clock)
    });

    preview.request(1);
    await settle();

    expect(preview.degraded).toBe(false);
    expect(degrades).toEqual([]);
  });
});

describe('lagging', () => {
  it('is true while the newest request has not been published', async () => {
    const first = deferred();
    let call = 0;
    const { preview } = makePreview({
      derive: () => {
        call += 1;
        return call === 1 ? first.promise : Promise.resolve('derived');
      }
    });
    expect(preview.lagging).toBe(false);

    preview.request(1);
    expect(preview.lagging).toBe(true);
    first.resolve('derived');
    await settle();
    // The only requested value has landed: the geometry matches the hand.
    expect(preview.lagging).toBe(false);
  });

  it('stays true across superseded values until the newest lands', async () => {
    const first = deferred();
    const second = deferred();
    let call = 0;
    const { preview, published } = makePreview({
      derive: () => {
        call += 1;
        return call === 1
          ? first.promise
          : call === 2
            ? second.promise
            : Promise.resolve('derived');
      }
    });
    preview.request(1);
    preview.request(2);
    first.resolve('derived');
    await settle();
    // Value 1 was dropped as stale; value 2 is in flight, so still behind.
    expect(published).toEqual([]);
    expect(preview.lagging).toBe(true);
    second.resolve('derived');
    await settle();
    expect(published.map((doc) => doc?.value)).toEqual([2]);
    expect(preview.lagging).toBe(false);
  });

  it('turns true on the request itself after a slow gesture caught up', async () => {
    // A consumer reads `degraded && lagging` right after request() to put the
    // chip back into catching-up: the frame on screen still belongs to the
    // previous value, and only the next publish would otherwise say so.
    let clock = 0;
    const second = deferred();
    let call = 0;
    const published: number[] = [];
    const laggingAtDegrade: boolean[] = [];
    const preview: LivePreview<Doc, string> = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () => {
        call += 1;
        clock += 500;
        return call === 1 ? Promise.resolve('slow') : second.promise;
      },
      publish: (frame) => {
        if (frame) published.push(frame.document.value);
      },
      now: () => clock,
      slowFrameMs: 400,
      continueAfterSlow: true,
      onDegrade: () => laggingAtDegrade.push(preview.lagging)
    });
    preview.request(1.7);
    await settle();
    expect(published).toEqual([1.7]);
    expect(preview.degraded).toBe(true);
    expect(preview.lagging).toBe(false);
    // The slow frame is judged after it published: at that moment the frame
    // matched the hand, so a consumer must not latch "catching up" here.
    expect(laggingAtDegrade).toEqual([false]);

    expect(preview.request(3.6)).toBe(true);
    expect(preview.degraded && preview.lagging).toBe(true);
    await settle();
    // Still in flight: the 1.7 frame is what is shown, and nothing older or
    // newer has replaced it.
    expect(published).toEqual([1.7]);
    expect(preview.lagging).toBe(true);

    second.resolve('caught up');
    await settle();
    expect(published).toEqual([1.7, 3.6]);
    expect(preview.lagging).toBe(false);
  });

  it('clears when the gesture ends', () => {
    const { preview } = makePreview({ derive: () => deferred().promise });
    preview.request(1);
    expect(preview.lagging).toBe(true);
    preview.clear();
    expect(preview.lagging).toBe(false);
  });
});

describe('bounded progressive gestures', () => {
  it('reuses a still-live running frame when the pointer returns to its value', async () => {
    const first = deferred();
    const built: number[] = [];
    const published: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => {
        built.push(value);
        return { value };
      },
      derive: () => first.promise,
      publish: (frame) => {
        if (frame) published.push(frame.document.value);
      },
      publishIntermediate: true
    });
    preview.request(1);
    preview.request(2);
    preview.request(1);
    first.resolve('same exact frame');
    await settle();
    expect(built).toEqual([1]);
    expect(published).toEqual([1]);
    expect(preview.running).toBeNull();
    expect(preview.lagging).toBe(false);
  });

  it('never revives a cancelled frame when the pointer returns to its value', async () => {
    const first = deferred();
    const signals: AbortSignal[] = [];
    const published: string[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (_document, signal) => {
        signals.push(signal);
        return signals.length === 1
          ? first.promise
          : Promise.resolve('new geometry');
      },
      publish: (frame) => {
        if (frame) published.push(frame.derived);
      },
      publishIntermediate: true,
      cancelSuperseded: true
    });
    preview.request(1);
    preview.request(2);
    preview.request(1);
    first.resolve('aborted geometry');
    await settle();
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    expect(published).toEqual(['new geometry']);
    expect(preview.lagging).toBe(false);
  });

  it.each([false, true])(
    'returns to the displayed frame without rebuilding (cancelSuperseded=%s)',
    async (cancelSuperseded) => {
      const second = deferred();
      const built: number[] = [];
      const published: number[] = [];
      const laggingWhenDegraded: boolean[] = [];
      let clock = 0;
      let secondSignal: AbortSignal | undefined;
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          built.push(value);
          return { value };
        },
        derive: (document, signal) => {
          if (document.value === 2) {
            secondSignal = signal;
            return second.promise;
          }
          return Promise.resolve('first');
        },
        publish: (frame) => {
          if (frame) published.push(frame.document.value);
        },
        publishIntermediate: true,
        cancelSuperseded,
        now: () => clock,
        onDegrade: () => laggingWhenDegraded.push(preview.lagging)
      });
      preview.request(1);
      await settle();
      preview.request(2);
      preview.request(3);
      preview.request(1);
      expect(preview.lagging).toBe(false);
      expect(secondSignal?.aborted).toBe(cancelSuperseded);
      clock = 500;
      second.resolve('obsolete');
      await settle();
      expect(built).toEqual([1, 2]);
      expect(published).toEqual([1, 1]);
      expect(preview.lagging).toBe(false);
      expect(laggingWhenDegraded).toEqual(cancelSuperseded ? [] : [false]);
    }
  );

  it('reports a running frame refusal when the pointer returned to its value', async () => {
    const first = deferred();
    const failures: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () => first.promise,
      publish: () => undefined,
      onFailure: ({ value }) => failures.push(value),
      publishIntermediate: true
    });
    preview.request(1);
    preview.request(2);
    preview.request(1);
    first.reject(new Error('the current value cannot build'));
    await settle();
    expect(failures).toEqual([1]);
    expect(preview.running).toBeNull();
  });

  it('rebuilds a repeated value after its source document changes', async () => {
    let baseVersion = 1;
    const built: number[] = [];
    const published: number[] = [];
    const preview = new LivePreview<Doc & { baseVersion: number }, string>({
      build: (value) => {
        built.push(baseVersion);
        return { value, baseVersion };
      },
      derive: () => Promise.resolve('derived'),
      isCurrent: (document) => document.baseVersion === baseVersion,
      publish: (frame) => {
        if (frame) published.push(frame.document.baseVersion);
      },
      publishIntermediate: true
    });
    preview.request(1);
    await settle();
    baseVersion = 2;
    preview.request(1);
    await settle();
    expect(built).toEqual([1, 2]);
    expect(published).toEqual([1, 2]);
  });

  it('can retry the same value after a failed progressive frame', async () => {
    let calls = 0;
    const published: number[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () =>
        ++calls === 1
          ? Promise.reject(new Error('worker unavailable'))
          : Promise.resolve('derived'),
      publish: (frame) => {
        if (frame) published.push(frame.document.value);
      },
      publishIntermediate: true
    });
    preview.request(1);
    await settle();
    preview.request(1);
    await settle();
    expect(calls).toBe(2);
    expect(published).toEqual([1]);
    expect(preview.lagging).toBe(false);
  });

  it.each(['stop', 'clear'] as const)(
    'does not reuse completed geometry after %s',
    async (end) => {
      const derive = vi.fn(async () => 'derived');
      const preview = new LivePreview<Doc, string>({
        build: (value) => ({ value }),
        derive,
        publish: () => undefined,
        publishIntermediate: true
      });
      preview.request(1);
      await settle();
      preview[end]();
      preview.request(1);
      await settle();
      expect(derive).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps the minimum start interval when superseded derives reject immediately', async () => {
    vi.useFakeTimers();
    try {
      const starts: { at: number; value: number }[] = [];
      const publish = vi.fn();
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          starts.push({ at: Date.now(), value });
          return { value };
        },
        derive: (_document, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => reject(new Error('Cancelled preview.')),
              { once: true }
            );
          }),
        publish,
        cancelSuperseded: true,
        publishIntermediate: true,
        minIntervalMs: 100,
        slowFrameMs: 5,
        now: () => Date.now()
      });
      const begin = Date.now();
      preview.request(1);
      for (let value = 2; value <= 10; value += 1) {
        await vi.advanceTimersByTimeAsync(10);
        preview.request(value);
        await vi.advanceTimersByTimeAsync(0);
        expect(starts).toHaveLength(1);
      }
      await vi.advanceTimersByTimeAsync(9);
      preview.request(11);
      expect(starts).toEqual([{ at: begin, value: 1 }]);
      await vi.advanceTimersByTimeAsync(1);
      expect(starts).toEqual([
        { at: begin, value: 1 },
        { at: begin + 100, value: 11 }
      ]);
      for (let value = 12; value <= 20; value += 1) {
        await vi.advanceTimersByTimeAsync(10);
        preview.request(value);
        await vi.advanceTimersByTimeAsync(0);
        expect(starts).toHaveLength(2);
      }
      expect(preview.degraded).toBe(false);
      expect(publish).not.toHaveBeenCalled();
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a spacing function after each build, so one previewer can slow down', async () => {
    vi.useFakeTimers();
    try {
      const starts: number[] = [];
      let spacing = 32;
      const begin = Date.now();
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          starts.push(Date.now() - begin);
          return { value };
        },
        derive: async () => 'exact geometry',
        publish: () => {},
        publishIntermediate: true,
        minIntervalMs: () => spacing,
        now: () => Date.now()
      });
      preview.request(1);
      await vi.advanceTimersByTimeAsync(1);
      // A coarse rate from the next build on: the newest held value waits
      // it out.
      spacing = 250;
      preview.request(2);
      await vi.advanceTimersByTimeAsync(40);
      expect(starts).toEqual([0, 32]);
      preview.request(3);
      await vi.advanceTimersByTimeAsync(200);
      preview.request(4);
      await vi.advanceTimersByTimeAsync(10);
      expect(starts).toEqual([0, 32]);
      // A rest check must wait even in the gap between display frames.
      expect(preview.running).toBeNull();
      expect(preview.busy).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(starts).toEqual([0, 32, 282]);
      expect(preview.busy).toBe(false);
      preview.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it('advances during continuous input with one rebuild and one pending value', async () => {
    vi.useFakeTimers();
    try {
      const published: number[] = [];
      let running = 0;
      let peak = 0;
      let builds = 0;
      const preview = new LivePreview<Doc, string>({
        build: (value) => ({ value }),
        derive: async () => {
          builds += 1;
          peak = Math.max(peak, ++running);
          await new Promise((resolve) => setTimeout(resolve, 40));
          running -= 1;
          return 'derived';
        },
        publish: (value) => {
          if (value) published.push(value.document.value);
        },
        publishIntermediate: true,
        minIntervalMs: 100,
        now: () => Date.now()
      });
      for (let value = 1; value <= 50; value += 1) {
        preview.request(value);
        await vi.advanceTimersByTimeAsync(16);
      }
      expect(published.length).toBeGreaterThanOrEqual(7);
      expect(builds).toBeLessThanOrEqual(9);
      expect(peak).toBe(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(published.at(-1)).toBe(50);
      expect(preview.lagging).toBe(false);
      const idleBuilds = builds;
      preview.request(50);
      await vi.advanceTimersByTimeAsync(1000);
      expect(builds).toBe(idleBuilds);
    } finally {
      vi.useRealTimers();
    }
  });

  it('presents fast exact frames within 50 ms while coalescing input and yielding', async () => {
    vi.useFakeTimers();
    try {
      const started: { at: number; value: number }[] = [];
      const published: { at: number; value: number }[] = [];
      const begin = Date.now();
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          started.push({ at: Date.now() - begin, value });
          return { value };
        },
        derive: async () => {
          await new Promise((resolve) => setTimeout(resolve, 8));
          return 'exact geometry';
        },
        publish: (frame) => {
          if (frame)
            published.push({
              at: Date.now() - begin,
              value: frame.document.value
            });
        },
        ...GEOMETRY_PREVIEW_SCHEDULING,
        now: () => Date.now()
      });
      preview.request(1);
      await vi.advanceTimersByTimeAsync(8);
      preview.request(2);
      await vi.advanceTimersByTimeAsync(8);
      preview.request(3);
      await vi.advanceTimersByTimeAsync(33);
      // Two pointer values coalesce into one exact rebuild. The old 100 ms
      // floor left the display at 1 through this whole input-to-frame budget.
      expect(started).toEqual([
        { at: 0, value: 1 },
        { at: 32, value: 3 }
      ]);
      expect(published).toEqual([
        { at: 8, value: 1 },
        { at: 40, value: 3 }
      ]);
      expect(preview.lagging).toBe(false);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('finishes exact frames while pointer input outruns the worker', async () => {
    vi.useFakeTimers();
    try {
      const published: number[] = [];
      const signals: AbortSignal[] = [];
      let activeDerives = 0;
      let peakDerives = 0;
      const preview = new LivePreview<Doc, string>({
        build: (value) => ({ value }),
        derive: async (_document, signal) => {
          signals.push(signal);
          peakDerives = Math.max(peakDerives, ++activeDerives);
          await new Promise((resolve) => setTimeout(resolve, 100));
          activeDerives -= 1;
          return 'exact geometry';
        },
        publish: (frame) => {
          if (frame) published.push(frame.document.value);
        },
        ...GEOMETRY_PREVIEW_SCHEDULING,
        now: () => Date.now()
      });
      for (let value = 1; value <= 100; value += 1) {
        preview.request(value);
        await vi.advanceTimersByTimeAsync(8);
      }
      // The pointer has never rested for a worker frame. Completed exact
      // values must still become visible before the gesture finishes.
      expect(published.length).toBeGreaterThanOrEqual(7);
      expect(peakDerives).toBe(1);
      expect(signals.every((signal) => !signal.aborted)).toBe(true);
      preview.stop();
      expect(signals.at(-1)!.aborted).toBe(true);
      const shownBeforeRelease = [...published];
      await vi.runAllTimersAsync();
      expect(published).toEqual(shownBeforeRelease);
      expect(preview.running).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts geometry-only frames immediately even with a slow full-rebuild prediction', async () => {
    vi.useFakeTimers();
    try {
      const published: number[] = [];
      const preview = new LivePreview<Doc, string>({
        build: (value) => ({ value }),
        derive: async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return 'exact geometry';
        },
        publish: (frame) => {
          if (frame) published.push(frame.document.value);
        },
        ...GEOMETRY_PREVIEW_SCHEDULING,
        expectedFrameMs: () => 5000,
        now: () => Date.now()
      });
      preview.request(1);
      expect(preview.running?.value).toBe(1);
      for (let value = 2; value <= 20; value += 1) {
        await vi.advanceTimersByTimeAsync(8);
        preview.request(value);
      }
      expect(published).toEqual([1]);
      expect(preview.running?.value).toBeGreaterThan(1);
      preview.clear();
      await vi.runAllTimersAsync();
      expect(published).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('yields for presentation without doubling the worker rebuild time', async () => {
    vi.useFakeTimers();
    try {
      const starts: number[] = [];
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          starts.push(Date.now());
          return { value };
        },
        derive: async () => {
          await new Promise((resolve) => setTimeout(resolve, 80));
          return 'derived';
        },
        publish: () => undefined,
        publishIntermediate: true,
        minIntervalMs: 100,
        presentationTimeMs: () => 30,
        now: () => Date.now()
      });
      preview.request(1);
      preview.request(2);
      await vi.advanceTimersByTimeAsync(109);
      expect(starts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(starts[1]! - starts[0]!).toBe(110);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds the yield after slow work and starts only the newest pending value', async () => {
    vi.useFakeTimers();
    try {
      const starts: { at: number; value: number }[] = [];
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          starts.push({ at: Date.now(), value });
          return { value };
        },
        derive: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return 'derived';
        },
        publish: () => undefined,
        publishIntermediate: true,
        continueAfterSlow: true,
        minIntervalMs: 100,
        presentationTimeMs: () => 300,
        now: () => Date.now()
      });
      preview.request(1);
      await vi.advanceTimersByTimeAsync(1500);
      preview.request(2);
      await vi.advanceTimersByTimeAsync(31);
      preview.request(3);
      expect(starts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(starts[1]!.value).toBe(3);
      expect(starts[1]!.at - starts[0]!.at).toBe(1532);
      preview.stop();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects old generations even when a new gesture has already started', async () => {
    const first = deferred();
    const published: (number | null)[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (doc) =>
        doc.value === 1 ? first.promise : Promise.resolve('new'),
      publish: (value) => published.push(value?.document.value ?? null),
      publishIntermediate: true
    });
    preview.request(1);
    preview.clear();
    preview.request(2);
    first.resolve('old');
    await settle();
    expect(published).toEqual([null, 2]);
  });

  it('retains the displayed result on release but cancels pending previews', async () => {
    vi.useFakeTimers();
    try {
      const published: (number | null)[] = [];
      const built: number[] = [];
      const preview = new LivePreview<Doc, string>({
        build: (value) => {
          built.push(value);
          return { value };
        },
        derive: () => Promise.resolve('derived'),
        publish: (value) => published.push(value?.document.value ?? null),
        publishIntermediate: true,
        minIntervalMs: 100,
        now: () => Date.now()
      });
      preview.request(1);
      await vi.advanceTimersByTimeAsync(0);
      preview.request(2);
      preview.stop();
      await vi.advanceTimersByTimeAsync(500);
      expect(built).toEqual([1]);
      expect(published).toEqual([1]);
      preview.clear();
      expect(published).toEqual([1, null]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not replace the retained preview when an in-flight build finishes after release', async () => {
    const running = deferred();
    const published: (number | null)[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: (doc) =>
        doc.value === 1 ? Promise.resolve('first') : running.promise,
      publish: (value) => published.push(value?.document.value ?? null),
      publishIntermediate: true
    });
    preview.request(1);
    await settle();
    preview.request(2);
    preview.stop();
    running.resolve('late');
    await settle();
    expect(published).toEqual([1]);
    expect(preview.lagging).toBe(false);
    preview.clear();
    expect(published).toEqual([1, null]);
  });

  it('does not publish after its source document changes', async () => {
    const first = deferred();
    let current = true;
    const published: unknown[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () => first.promise,
      isCurrent: () => current,
      publish: (value) => published.push(value),
      publishIntermediate: true
    });
    preview.request(1);
    current = false;
    first.resolve('derived');
    await settle();
    expect(published).toEqual([]);
    preview.clear();
  });

  it('handles reversals by request order and keeps superseded failures silent', async () => {
    const first = deferred();
    const second = deferred();
    const values: number[] = [];
    const failures: unknown[] = [];
    let builds = 0;
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive: () =>
        ++builds === 1
          ? first.promise
          : builds === 2
            ? second.promise
            : Promise.resolve('derived'),
      publish: (value) => {
        if (value) values.push(value.document.value);
      },
      onFailure: (failure) => failures.push(failure),
      publishIntermediate: true
    });
    preview.request(20);
    preview.request(10);
    first.resolve('derived');
    await settle();
    expect(values).toEqual([20]);
    expect(preview.lagging).toBe(true);
    preview.request(5);
    second.reject(new Error('superseded refusal'));
    await settle();
    expect(values).toEqual([20, 5]);
    expect(failures).toEqual([]);
  });
});

describe('the rebuild in flight', () => {
  it('stays readable until it settles, even after the gesture released', async () => {
    const running = deferred();
    const { preview, published } = makePreview({
      derive: () => running.promise
    });
    expect(preview.running).toBeNull();

    preview.request(5);
    const inFlight = preview.running;
    expect(inFlight?.value).toBe(5);
    expect(inFlight?.document).toEqual({ value: 5 });

    // Release invalidates the frame for publishing, not for a commit that
    // wants the same edit's result.
    preview.stop();
    expect(preview.running).toBe(inFlight);
    running.resolve('derived');
    await expect(inFlight!.result).resolves.toBe('derived');
    await settle();

    expect(preview.running).toBeNull();
    expect(published).toEqual([]);
  });

  it('is the newest started frame, not the newest requested value', async () => {
    const first = deferred();
    const { preview } = makePreview({ derive: () => first.promise });
    preview.request(1);
    preview.request(2);
    preview.request(3);
    // 2 and 3 are queued behind the frame for 1; only 1 has a rebuild.
    expect(preview.running?.value).toBe(1);
    preview.stop();
    first.resolve('derived');
    await settle();
    expect(preview.running).toBeNull();
  });
});

describe('slow gestures wait for the hand to rest', () => {
  function slowPreview(options: {
    expectedFrameMs?: () => number | undefined;
    frameMs: number;
    onDegrade?: () => void;
  }) {
    const starts: { at: number; value: number }[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => {
        starts.push({ at: Date.now(), value });
        return { value };
      },
      derive: async () => {
        await new Promise((resolve) => setTimeout(resolve, options.frameMs));
        return 'derived';
      },
      publish: () => undefined,
      publishIntermediate: true,
      continueAfterSlow: true,
      minIntervalMs: 100,
      slowFrameMs: 400,
      slowSettleMs: 300,
      now: () => Date.now(),
      ...(options.expectedFrameMs
        ? { expectedFrameMs: options.expectedFrameMs }
        : {}),
      ...(options.onDegrade ? { onDegrade: options.onDegrade } : {})
    });
    return { preview, starts };
  }

  it('starts no rebuild while a body known to be slow is still moving', async () => {
    vi.useFakeTimers();
    try {
      let degrades = 0;
      const { preview, starts } = slowPreview({
        expectedFrameMs: () => 12_000,
        frameMs: 12_000,
        onDegrade: () => {
          degrades += 1;
        }
      });
      for (let value = 1; value <= 20; value += 1) {
        preview.request(value);
        await vi.advanceTimersByTimeAsync(16);
      }
      // Told once, before any frame, that geometry will lag the hand.
      expect(preview.degraded).toBe(true);
      expect(degrades).toBe(1);
      // Released straight out of motion: nothing is rebuilding ahead of the
      // commit, so the release's own rebuild is the only one.
      preview.stop();
      expect(preview.running).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(starts).toEqual([]);
      preview.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it('previews the value the hand rests on, measured from its newest move', async () => {
    vi.useFakeTimers();
    try {
      const { preview, starts } = slowPreview({
        expectedFrameMs: () => 12_000,
        frameMs: 12_000
      });
      const begin = Date.now();
      preview.request(1);
      await vi.advanceTimersByTimeAsync(200);
      // A pause shorter than the settle is still motion.
      preview.request(2);
      await vi.advanceTimersByTimeAsync(299);
      expect(starts).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(starts).toEqual([{ at: begin + 500, value: 2 }]);
      expect(preview.degraded).toBe(true);
      expect(preview.running?.value).toBe(2);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps rebuilding at once after a slow frame it found on its own', async () => {
    // One slow frame is as often a cold kernel as a slow body: without a
    // prediction the gesture streams as before rather than making the hand
    // rest for frames that may well be fast.
    vi.useFakeTimers();
    try {
      const { preview, starts } = slowPreview({ frameMs: 2_000 });
      const begin = Date.now();
      preview.request(1);
      expect(starts).toEqual([{ at: begin, value: 1 }]);
      for (let value = 2; value <= 10; value += 1) {
        await vi.advanceTimersByTimeAsync(250);
        preview.request(value);
      }
      // The slow frame landed at 2000 while the hand kept moving; the newest
      // value (9, requested the same instant) started after the bounded
      // presentation yield, not after a rest.
      expect(preview.degraded).toBe(true);
      expect(starts).toEqual([
        { at: begin, value: 1 },
        { at: begin + 2_008, value: 9 }
      ]);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops making the hand rest once a predicted-slow body rebuilds in budget', async () => {
    vi.useFakeTimers();
    try {
      const { preview, starts } = slowPreview({
        expectedFrameMs: () => 12_000,
        frameMs: 50
      });
      const begin = Date.now();
      preview.request(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(starts).toEqual([{ at: begin + 300, value: 1 }]);
      await vi.advanceTimersByTimeAsync(50);
      // The prediction was stale: the next value streams without a rest.
      preview.request(2);
      await vi.advanceTimersByTimeAsync(50);
      expect(starts).toEqual([
        { at: begin + 300, value: 1 },
        { at: begin + 400, value: 2 }
      ]);
      // Still reported degraded once: the chip clears when it catches up.
      expect(preview.degraded).toBe(true);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts at once when the last measured frame was within budget', async () => {
    vi.useFakeTimers();
    try {
      let degrades = 0;
      const { preview, starts } = slowPreview({
        expectedFrameMs: () => 120,
        frameMs: 120,
        onDegrade: () => {
          degrades += 1;
        }
      });
      const begin = Date.now();
      preview.request(1);
      expect(starts).toEqual([{ at: begin, value: 1 }]);
      expect(degrades).toBe(0);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-arms with the next gesture and asks the prediction again', async () => {
    vi.useFakeTimers();
    try {
      let expected: number | undefined = 12_000;
      const { preview, starts } = slowPreview({
        expectedFrameMs: () => expected,
        frameMs: 50
      });
      preview.request(1);
      expect(preview.degraded).toBe(true);
      preview.clear();
      expect(preview.degraded).toBe(false);
      // The body got faster (or another body is armed): no settle.
      expected = 50;
      const begin = Date.now();
      preview.request(2);
      expect(starts).toEqual([{ at: begin, value: 2 }]);
      preview.clear();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('replace', () => {
  it('keeps the shown preview until the new value publishes', async () => {
    const second = deferred();
    const { preview, published } = makePreview({
      derive: (document) =>
        document.value === 1 ? Promise.resolve('one') : second.promise
    });
    preview.request(1);
    await settle();
    expect(published).toEqual([{ value: 1 }]);
    preview.replace(2);
    await settle();
    // No null in between: the first preview stays up while 2 rebuilds.
    expect(published).toEqual([{ value: 1 }]);
    second.resolve('two');
    await settle();
    expect(published).toEqual([{ value: 1 }, { value: 2 }]);
  });

  it('takes the old preview down when the new value builds nothing', async () => {
    const published: (Doc | null)[] = [];
    const preview = new LivePreview<Doc, string>({
      // Zero passes the policy but has nothing to build.
      acceptValue: () => true,
      build: (value) => (value === 0 ? null : { value }),
      derive: () => Promise.resolve('geometry'),
      publish: (result) => published.push(result?.document ?? null)
    });
    preview.request(1);
    await settle();
    preview.replace(0);
    await settle();
    expect(published).toEqual([{ value: 1 }, null]);
  });

  it('takes the old preview down when the new value is turned away', async () => {
    const { preview, published } = makePreview({
      derive: () => Promise.resolve('geometry')
    });
    preview.request(1);
    await settle();
    preview.replace(-1);
    expect(published).toEqual([{ value: 1 }, null]);
  });

  it('drops a late frame of the replaced value', async () => {
    const first = deferred();
    const { preview, published } = makePreview({
      derive: (document) =>
        document.value === 1 ? first.promise : Promise.resolve('two')
    });
    preview.request(1);
    preview.replace(2);
    first.resolve('one');
    await settle();
    await settle();
    expect(published).toEqual([{ value: 2 }]);
  });

  it('publishes nothing for a value without a preview when none was shown', async () => {
    const { preview, published } = makePreview({
      derive: () => Promise.resolve('geometry')
    });
    preview.replace(-1);
    await settle();
    expect(published).toEqual([]);
  });
});

describe('present', () => {
  /**
   * A drag that passes back through its starting size shows the committed
   * model there, which is never rebuilt. Clearing the gesture for it
   * published null: the viewport drew the committed mesh in its selected
   * style until the next value's rebuild landed, a 2–3 frame flash every
   * time the hand crossed its start (user recording, 2026-12).
   */
  function geometryPreview(
    derive: (document: Doc, signal: AbortSignal) => Promise<string>
  ) {
    const published: (Doc | null)[] = [];
    const preview = new LivePreview<Doc, string>({
      build: (value) => ({ value }),
      derive,
      publish: (result) => published.push(result?.document ?? null),
      ...GEOMETRY_PREVIEW_SCHEDULING,
      minIntervalMs: 0
    });
    return { preview, published };
  }

  it('never publishes an empty frame while the hand crosses its start', async () => {
    const frames = new Map<number, ReturnType<typeof deferred>>();
    const { preview, published } = geometryPreview((document) => {
      const frame = deferred();
      frames.set(document.value, frame);
      return frame.promise;
    });
    preview.request(55);
    frames.get(55)!.resolve('Ø55');
    await settle();
    expect(published).toEqual([{ value: 55 }]);
    // Ø85 is where the drag began: the committed model, not a rebuild.
    preview.present(85, { value: 85 }, 'committed');
    expect(published).toEqual([{ value: 55 }, { value: 85 }]);
    expect(preview.showing).toBe(true);
    expect(preview.lagging).toBe(false);
    preview.request(120);
    await settle();
    // The Ø120 rebuild is in flight: the start frame stays on screen.
    expect(preview.lagging).toBe(true);
    expect(published).toEqual([{ value: 55 }, { value: 85 }]);
    frames.get(120)!.resolve('Ø120');
    await settle();
    expect(published).toEqual([{ value: 55 }, { value: 85 }, { value: 120 }]);
    expect(published).not.toContain(null);
    preview.clear();
    expect(published.at(-1)).toBeNull();
  });

  it('drops the frame in flight for a value the hand has left', async () => {
    const signals: AbortSignal[] = [];
    const late = deferred();
    const { preview, published } = geometryPreview((document, signal) => {
      signals.push(signal);
      return document.value === 70 ? late.promise : Promise.resolve('next');
    });
    preview.request(70);
    await settle();
    preview.present(85, { value: 85 }, 'committed');
    expect(signals[0]!.aborted).toBe(true);
    // A derive that ignores the abort still never lands over the start.
    late.resolve('Ø70');
    await settle();
    await settle();
    expect(published).toEqual([{ value: 85 }]);
    // The next value rebuilds as usual once the dropped frame settles.
    preview.request(95);
    await settle();
    await settle();
    expect(published).toEqual([{ value: 85 }, { value: 95 }]);
  });

  it('answers the hand resting on the start again without a rebuild', async () => {
    const derive = vi.fn(() => Promise.resolve('geometry'));
    const { preview, published } = geometryPreview(derive);
    preview.present(85, { value: 85 }, 'committed');
    expect(preview.request(85)).toBe(true);
    await settle();
    expect(derive).not.toHaveBeenCalled();
    expect(published).toEqual([{ value: 85 }]);
  });
});
