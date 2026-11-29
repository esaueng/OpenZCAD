import { describe, expect, it, vi } from 'vitest';
import type { UnitSystem } from '@openzcad/shared';
import { meshProducerAtClick, startMeshExportAtClick } from './meshExportClick';

/** A promise the test settles by hand: a sketch solve still pending. */
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * #2080 review round 2: the workspace's Export and Open in slicer handlers
 * read the export unit at the click. A preference changed while the target
 * is still solving must not reach the writer.
 */
describe('mesh export unit, fixed at the click (#2080)', () => {
  it('exports in the unit of the click when the preference changes during the solve', async () => {
    let preference: UnitSystem = 'cm';
    const solve = pending<string>();
    const write = vi.fn();
    const started = startMeshExportAtClick({
      overLimit: undefined,
      preferredUnits: () => preference,
      solve: () => solve.promise,
      write,
      fail: vi.fn()
    });
    preference = 'inch';
    solve.resolve('solved target');
    await started;
    expect(write).toHaveBeenCalledWith('solved target', 'cm');
  });

  it('exports an accepted overrun in the unit it was approved in', async () => {
    const write = vi.fn();
    await startMeshExportAtClick({
      overLimit: { measured: 0.0991, limit: 0.08, units: 'cm' },
      preferredUnits: () => 'inch',
      solve: () => Promise.resolve('solved'),
      write,
      fail: vi.fn()
    });
    expect(write).toHaveBeenCalledWith('solved', 'cm');
  });

  it('reports a solve that fails, and writes nothing', async () => {
    const write = vi.fn();
    const fail = vi.fn();
    await startMeshExportAtClick({
      overLimit: undefined,
      preferredUnits: () => 'mm',
      solve: () => Promise.reject(new Error('row cannot be built')),
      write,
      fail
    });
    expect(write).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith(new Error('row cannot be built'));
  });

  it('hands a slicer the 3MF in the unit of the click, whenever the job runs', async () => {
    let preference: UnitSystem = 'cm';
    const solve = pending<{ document: string }>();
    const write = vi.fn(
      async (
        solved: { document: string },
        units: UnitSystem,
        options: object
      ) => ({
        solved,
        units,
        options
      })
    );
    const produce = meshProducerAtClick({
      overLimit: undefined,
      preferredUnits: () => preference,
      solve: () => solve.promise,
      write
    });
    // The preference moves after the click, before and during the job.
    preference = 'm';
    const run = produce({ signal: 'job' });
    preference = 'inch';
    solve.resolve({ document: 'solved' });
    await expect(run).resolves.toEqual({
      solved: { document: 'solved' },
      units: 'cm',
      options: { signal: 'job' }
    });
  });
});
