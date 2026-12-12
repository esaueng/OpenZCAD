import { describe, expect, it, vi } from 'vitest';
import { geometryYield } from './geometryYield';

describe('geometry worker task yields', () => {
  it('spends the work budget before scheduling and resets it after message delivery', async () => {
    let clock = 0;
    let turns = 0;
    const yieldControl = geometryYield(
      () => clock,
      async () => {
        turns += 1;
        clock += 50;
      },
      8
    );
    clock = 7;
    expect(yieldControl()).toBeUndefined();
    clock = 8;
    await yieldControl();
    expect(turns).toBe(1);
    clock += 7;
    expect(yieldControl()).toBeUndefined();
    clock += 1;
    await yieldControl();
    expect(turns).toBe(2);
  });

  it('breaks the nested timer chain on each turn of a long rebuild', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const timersAtDelivery: number[] = [];
    // Observe the real port before the worker registers its handler. A chain
    // of microtasks cannot deliver a message, regardless of its length.
    vi.stubGlobal(
      'MessageChannel',
      class extends MessageChannel {
        constructor() {
          super();
          this.port1.addEventListener(
            'message',
            () => {
              timersAtDelivery.push(timer.mock.calls.length);
            },
            { once: true }
          );
        }
      }
    );
    try {
      const yieldControl = geometryYield(() => 0, undefined, 0);
      for (let i = 0; i < 10; i++) {
        timer.mockClear();
        const pending = yieldControl();
        expect(timer).not.toHaveBeenCalled();
        await pending;
        expect(timersAtDelivery).toHaveLength(i + 1);
        expect(timersAtDelivery[i]).toBe(0);
        expect(timer).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 0);
      }
    } finally {
      timer.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('delivers tasks, which a resolved promise alone cannot deliver', async () => {
    let delivered = false;
    setTimeout(() => {
      delivered = true;
    }, 0);
    await Promise.resolve();
    expect(delivered).toBe(false);
    await geometryYield(() => 0, undefined, 0)();
    expect(delivered).toBe(true);
  });
});
