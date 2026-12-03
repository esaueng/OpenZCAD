import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STEP_TRANSLATION_DATABASE_NAME,
  isQuotaExceededError,
  releaseStepTranslations,
  withQuotaRelief
} from './stepTranslationEviction';
import { createStepTranslationStore } from './stepTranslationStore';

const KEY = {
  checksumSha256: 'a'.repeat(64),
  logicalBytes: 1000,
  reader: 'flat' as const
};

async function cacheNames(): Promise<(string | undefined)[]> {
  return (await indexedDB.databases()).map((entry) => entry.name);
}

function quotaError(): DOMException {
  return new DOMException('The quota has been exceeded.', 'QuotaExceededError');
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  // A cached translation that a durable write may have to make room past.
  await createStepTranslationStore({ identity: 'identity' }).save(KEY, {
    document: new TextEncoder().encode('x'.repeat(4096)),
    report: '{}'
  });
  expect(await cacheNames()).toContain(STEP_TRANSLATION_DATABASE_NAME);
});

describe('making room for project data', () => {
  it('recognises quota errors, including Safari’s legacy code', () => {
    expect(isQuotaExceededError(quotaError())).toBe(true);
    expect(isQuotaExceededError({ name: 'QuotaExceededError' })).toBe(true);
    expect(isQuotaExceededError(new Error('disk on fire'))).toBe(false);
  });

  it('drops the translation cache and retries a write that ran out of quota, once', async () => {
    const write = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(quotaError())
      .mockResolvedValueOnce('saved');
    await expect(withQuotaRelief(write)).resolves.toBe('saved');
    expect(write).toHaveBeenCalledTimes(2);
    expect(await cacheNames()).not.toContain(STEP_TRANSLATION_DATABASE_NAME);
  });

  it('reports a write that is still out of quota after the cache went', async () => {
    const second = quotaError();
    const write = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(quotaError())
      .mockRejectedValueOnce(second);
    await expect(withQuotaRelief(write)).rejects.toBe(second);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('leaves the cache alone for any other failure', async () => {
    const failure = new Error('blocked');
    const write = vi.fn<() => Promise<void>>().mockRejectedValue(failure);
    await expect(withQuotaRelief(write)).rejects.toBe(failure);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await cacheNames()).toContain(STEP_TRANSLATION_DATABASE_NAME);
  });

  it('resolves, never rejects, without IndexedDB', async () => {
    const saved = globalThis.indexedDB;
    // @ts-expect-error simulating a browser without IndexedDB
    delete globalThis.indexedDB;
    try {
      await expect(releaseStepTranslations()).resolves.toBe(false);
    } finally {
      globalThis.indexedDB = saved;
    }
  });
});
