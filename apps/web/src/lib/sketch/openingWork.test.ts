import { describe, expect, it } from 'vitest';
import { SketchOpeningWork } from './openingWork';

/** Resolves to whether `wait` settled within `ms`. */
async function settlesWithin(wait: Promise<void>, ms: number) {
  let settled = false;
  void wait.then(() => (settled = true));
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
  return settled;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const A = 3;
const B = 4;

describe('SketchOpeningWork (#2998)', () => {
  it('lets sketch B finish while a solve started in sketch A still runs', async () => {
    const work = new SketchOpeningWork();
    // A slow Solve in A; the user opens B from History and clicks Finish.
    work.setSolving(true, A);
    expect(work.busy(B)).toBe(false);
    expect(await settlesWithin(work.settle(B), 60)).toBe(true);
    // A's solve still runs and still holds the solving bar and A.
    expect(work.busy(A)).toBe(true);
    expect(work.anySolving()).toBe(true);
    work.setSolving(false, A);
    expect(work.anySolving()).toBe(false);
  });

  it('does not hold B for an edit A is still committing', async () => {
    const work = new SketchOpeningWork();
    const rebuild = deferred<boolean>();
    void work.track(rebuild.promise, A);
    expect(work.busy(B)).toBe(false);
    expect(await settlesWithin(work.settle(B), 30)).toBe(true);
    expect(work.busy(A)).toBe(true);
    rebuild.resolve(true);
    await work.settle(A);
    expect(work.busy(A)).toBe(false);
  });

  it('still waits, with no cap, for the finishing sketch’s own solve', async () => {
    const work = new SketchOpeningWork();
    work.setSolving(true, A);
    work.setSolving(true, B);
    const finish = work.settle(B);
    expect(await settlesWithin(finish, 120)).toBe(false);
    // A ending does not release B's Finish.
    work.setSolving(false, A);
    expect(await settlesWithin(finish, 60)).toBe(false);
    work.setSolving(false, B);
    expect(await settlesWithin(finish, 80)).toBe(true);
  });

  it('waits for the finishing sketch’s own commit, refused or saved', async () => {
    const work = new SketchOpeningWork();
    const rebuild = deferred<boolean>();
    let refusalSeen = false;
    // The caller's own handler records the refusal; Finish must see it.
    work.track(rebuild.promise, B).catch(() => (refusalSeen = true));
    const finish = work.settle(B);
    expect(await settlesWithin(finish, 30)).toBe(false);
    rebuild.reject(new Error('Edit not saved'));
    await finish;
    expect(refusalSeen).toBe(true);
    expect(work.busy(B)).toBe(false);
  });

  it('counts solves per opening, so an older one ending keeps a newer one', () => {
    const work = new SketchOpeningWork();
    work.setSolving(true, B);
    work.setSolving(true, B);
    work.setSolving(false, B);
    expect(work.busy(B)).toBe(true);
    work.setSolving(false, B);
    expect(work.busy(B)).toBe(false);
    // An unmatched end never goes below zero and never touches another
    // opening's count.
    work.setSolving(true, A);
    work.setSolving(false, B);
    expect(work.busy(B)).toBe(false);
    expect(work.busy(A)).toBe(true);
    work.setSolving(true, B);
    expect(work.busy(B)).toBe(true);
  });

  it('settles at once when the opening has nothing running', async () => {
    const work = new SketchOpeningWork();
    let settled = false;
    void work.settle(B).then(() => (settled = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(true);
  });
});
