import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { requireExactDerivedState, toUserId } from '@openzcad/shared';
import { HARVESTER_WAIT_MS, useRefusalHarvest } from './useRefusalHarvest';

// The harvester's chunk request stalls: it neither arrives nor fails.
vi.mock('../lib/refusalHarvest', () => new Promise(() => {}));

describe('refusal harvester chunk that stalls', () => {
  it('holds one edit check for at most the wait, then stops waiting for it', async () => {
    const document = createProjectDocument('Private', toUserId('local'));
    const rebuild = vi.fn(async () => requireExactDerivedState(document.derived));
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track: vi.fn()
      })
    );
    let started = performance.now();
    await expect(result.current.syncCandidate(document)).resolves.toBe(
      document.derived
    );
    expect(performance.now() - started).toBeGreaterThanOrEqual(
      HARVESTER_WAIT_MS - 50
    );
    started = performance.now();
    await expect(
      result.current.syncParameterCandidate('height', document)
    ).resolves.toBe(document.derived);
    expect(performance.now() - started).toBeLessThan(HARVESTER_WAIT_MS / 2);
    expect(rebuild).toHaveBeenCalledTimes(2);
    expect(result.current.held).toBeNull();
  });

  it("gives a display the worker's answer without the harvester's wait", async () => {
    // A retaken radius release shows its check's geometry as its let-go
    // frame: an Escape before the harvester let the check go drew the
    // committed wall beside the handle at the let-go radius.
    const document = createProjectDocument('Private', toUserId('local'));
    const rebuild = vi.fn(async () =>
      requireExactDerivedState(document.derived)
    );
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track: vi.fn()
      })
    );
    const started = performance.now();
    const observed = result.current.syncCandidate(document);
    await expect(result.current.rebuiltOf(observed)).resolves.toBe(
      document.derived
    );
    expect(performance.now() - started).toBeLessThan(HARVESTER_WAIT_MS / 2);
    // The check itself still waits for the harvester.
    let settled = false;
    void observed.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await expect(observed).resolves.toBe(document.derived);
    expect(rebuild).toHaveBeenCalledTimes(1);
    // A promise it did not return answers for itself.
    const other = Promise.resolve(document.derived);
    expect(result.current.rebuiltOf(other)).toBe(other);
  });
});
