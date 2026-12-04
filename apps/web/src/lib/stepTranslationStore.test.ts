import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { StepTranslationKey } from '@openzcad/kernel-adapter/exact';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_STEP_TRANSLATIONS,
  MAX_STEP_TRANSLATION_DOCUMENT_BYTES,
  STEP_TRANSLATION_DATABASE_NAME,
  createStepTranslationStore,
  listStepTranslations,
  stepTranslationIdentity,
  stepTranslationQuotaHeadroom,
  type StorageEstimateLike,
  type StepTranslationStoreEvent
} from './stepTranslationStore';
import { visitLocalProjectData } from './localProjectStore';

const FORMAT = 'step-translation/1;maxInputBytes=134217728;maxEntities=2000000';
const IDENTITY = stepTranslationIdentity({
  format: FORMAT,
  remusVersion: '2026.1.170',
  remusCommit: 'a'.repeat(40)
})!;

function key(
  index: number,
  reader: StepTranslationKey['reader'] = 'flat'
): StepTranslationKey {
  return {
    checksumSha256: index.toString(16).padStart(64, '0'),
    logicalBytes: 1000 + index,
    reader
  };
}

/** A compressible document, like a real arena (JSON text). */
function document(seed: number, bytes = 64 * 1024): Uint8Array {
  const text = JSON.stringify({
    seed,
    solids: Array.from({ length: bytes / 32 }, (_, i) => ({ i, x: seed }))
  }).slice(0, bytes);
  return new TextEncoder().encode(text);
}

/** Incompressible bytes, for exact byte accounting in the bound tests. */
function noise(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  for (let offset = 0; offset < bytes; offset += 65536) {
    crypto.getRandomValues(out.subarray(offset, offset + 65536));
  }
  return out;
}

const REPORT = '{"solidCount":1,"sheetCount":0,"diagnostics":[]}';

function store(identity = IDENTITY, events: StepTranslationStoreEvent[] = []) {
  let clock = 0;
  return createStepTranslationStore({
    identity,
    now: () => (clock += 1),
    report: (event) => events.push(event)
  });
}

/** Rewrites one stored entry's payload behind the store's back. */
async function damage(
  mutate: (payload: Uint8Array) => Uint8Array
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open(STEP_TRANSLATION_DATABASE_NAME);
    opening.onerror = () => reject(opening.error ?? new Error('open failed'));
    opening.onsuccess = () => {
      const database = opening.result;
      const transaction = database.transaction('translations', 'readwrite');
      const entries = transaction.objectStore('translations');
      const cursor = entries.openCursor();
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        const value = current.value as { payload: Uint8Array };
        current.update({ ...value, payload: mutate(value.payload) });
        current.continue();
      };
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('write failed'));
    };
  });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('stepTranslationIdentity', () => {
  it('requires the format, version and commit, and refuses local overlays', () => {
    expect(IDENTITY).toBe(
      JSON.stringify([FORMAT, '2026.1.170', 'a'.repeat(40)])
    );
    expect(
      stepTranslationIdentity({
        format: FORMAT,
        remusVersion: 'unknown',
        remusCommit: 'a'.repeat(40)
      })
    ).toBeNull();
    expect(
      stepTranslationIdentity({
        format: FORMAT,
        remusVersion: '2026.1.170',
        remusCommit: undefined
      })
    ).toBeNull();
    expect(
      stepTranslationIdentity({
        format: FORMAT,
        remusVersion: '2026.1.170+local',
        remusCommit: 'a'.repeat(40)
      })
    ).toBeNull();
  });
});

describe('the STEP translation store', () => {
  it('misses, then returns exactly what was saved (hit), compressed at rest', async () => {
    const events: StepTranslationStoreEvent[] = [];
    const translations = store(IDENTITY, events);
    expect(await translations.load(key(1))).toBeUndefined();
    const saved = { document: document(1), report: REPORT };
    await translations.save(key(1), saved);
    const loaded = await translations.load(key(1));
    expect(loaded?.report).toBe(REPORT);
    expect(Array.from(loaded!.document)).toEqual(Array.from(saved.document));
    const [row] = await listStepTranslations();
    expect(row).toMatchObject({
      encoding: 'gzip',
      documentBytes: saved.document.byteLength,
      checksumSha256: key(1).checksumSha256,
      logicalBytes: key(1).logicalBytes,
      reader: 'flat'
    });
    expect(row!.storedBytes).toBeLessThan(saved.document.byteLength);
    expect(events.map((event) => event.kind)).toEqual(['miss', 'saved', 'hit']);
  });

  it('keys by reader and byte length as well as checksum', async () => {
    const translations = store();
    await translations.save(key(1), { document: document(1), report: REPORT });
    expect(await translations.load(key(1, 'structure'))).toBeUndefined();
    expect(
      await translations.load({ ...key(1), logicalBytes: 999 })
    ).toBeUndefined();
  });

  it('never returns another translator build’s entry (identity mismatch)', async () => {
    await store().save(key(1), { document: document(1), report: REPORT });
    const other = stepTranslationIdentity({
      format: FORMAT,
      remusVersion: '2026.1.171',
      remusCommit: 'b'.repeat(40)
    })!;
    expect(await store(other).load(key(1))).toBeUndefined();
    const otherFormat = stepTranslationIdentity({
      format: 'step-translation/1;maxInputBytes=1;maxEntities=1',
      remusVersion: '2026.1.170',
      remusCommit: 'a'.repeat(40)
    })!;
    expect(await store(otherFormat).load(key(1))).toBeUndefined();
    expect(await store().load(key(1))).toBeDefined();
  });

  it('deletes a damaged entry and reads it as a miss (corrupt entry)', async () => {
    const events: StepTranslationStoreEvent[] = [];
    const translations = store(IDENTITY, events);
    await translations.save(key(1), { document: document(1), report: REPORT });
    // A flipped byte inside the gzip stream.
    await damage((payload) => {
      const copy = payload.slice();
      copy[Math.floor(copy.length / 2)]! ^= 0xff;
      return copy;
    });
    expect(await translations.load(key(1))).toBeUndefined();
    expect(events.at(-2)).toMatchObject({
      kind: 'discarded',
      reason: 'damaged'
    });
    expect(await listStepTranslations()).toEqual([]);
  });

  it('deletes a truncated entry and reads it as a miss', async () => {
    const translations = store();
    await translations.save(key(1), { document: document(1), report: REPORT });
    await damage((payload) => payload.slice(0, payload.length - 9));
    expect(await translations.load(key(1))).toBeUndefined();
    expect(await listStepTranslations()).toEqual([]);
  });

  it('rejects a stored document whose digest disagrees, even when it decodes', async () => {
    const translations = store();
    const original = noise(4096);
    await translations.save(key(1), { document: original, report: REPORT });
    expect((await listStepTranslations())[0]!.encoding).toBe('none');
    await damage((payload) => {
      const copy = payload.slice();
      copy[0]! ^= 0x01;
      return copy;
    });
    expect(await translations.load(key(1))).toBeUndefined();
  });

  it('forgets an entry it is told refused to adopt', async () => {
    const translations = store();
    await translations.save(key(1), { document: document(1), report: REPORT });
    await translations.discard(key(1));
    expect(await translations.load(key(1))).toBeUndefined();
  });

  it('evicts the least recently used entries past the count bound', async () => {
    const translations = store();
    for (let index = 0; index < MAX_STEP_TRANSLATIONS; index += 1) {
      await translations.save(key(index), {
        document: document(index, 1024),
        report: REPORT
      });
    }
    // Reading the oldest makes it the most recently used.
    expect(await translations.load(key(0))).toBeDefined();
    await translations.save(key(99), {
      document: document(99, 1024),
      report: REPORT
    });
    const kept = (await listStepTranslations()).map((row) => row.logicalBytes);
    expect(kept).toHaveLength(MAX_STEP_TRANSLATIONS);
    expect(kept).toContain(key(0).logicalBytes);
    expect(kept).toContain(key(99).logicalBytes);
    expect(kept).not.toContain(key(1).logicalBytes);
  });

  it('evicts by stored bytes past the total bound, and refuses an entry over its own', async () => {
    let clock = 0;
    const events: StepTranslationStoreEvent[] = [];
    const translations = createStepTranslationStore({
      identity: IDENTITY,
      now: () => (clock += 1),
      report: (event) => events.push(event),
      limits: { totalBytes: 3 * 40_000, entryBytes: 50_000 }
    });
    // Incompressible, so each entry stores at its full size.
    for (let index = 0; index < 4; index += 1) {
      await translations.save(key(index), {
        document: noise(39_000),
        report: REPORT
      });
    }
    const rows = await listStepTranslations();
    expect(rows.map((row) => row.logicalBytes).sort()).toEqual(
      [1, 2, 3].map((index) => key(index).logicalBytes)
    );
    expect(
      rows.reduce((total, row) => total + row.storedBytes, 0)
    ).toBeLessThanOrEqual(3 * 40_000);
    await translations.save(key(9), {
      document: noise(60_000),
      report: REPORT
    });
    expect(events.at(-1)).toEqual({
      kind: 'refused',
      key: key(9),
      reason: 'too-large'
    });
    expect(await listStepTranslations()).toHaveLength(3);
  });

  it('stores nothing for an empty or oversized document', async () => {
    const events: StepTranslationStoreEvent[] = [];
    const translations = store(IDENTITY, events);
    await translations.save(key(1), {
      document: new Uint8Array(),
      report: REPORT
    });
    await translations.save(key(2), {
      document: new Uint8Array(MAX_STEP_TRANSLATION_DOCUMENT_BYTES + 1),
      report: REPORT
    });
    expect(await listStepTranslations()).toEqual([]);
    expect(events).toEqual([
      { kind: 'refused', key: key(1), reason: 'empty' },
      { kind: 'refused', key: key(2), reason: 'too-large' }
    ]);
  });

  it('saves one key once, however many callers translated it', async () => {
    const events: StepTranslationStoreEvent[] = [];
    const translations = store(IDENTITY, events);
    const translation = { document: document(1), report: REPORT };
    // Every body of a cold multi-body import, or two workers, at once.
    const first = translations.save(key(1), translation);
    const second = translations.save(key(1), translation);
    expect(second).toBe(first);
    await Promise.all([first, second]);
    // And once one is stored, a later save does not encode it again.
    await translations.save(key(1), translation);
    expect(events.map((event) => event.kind)).toEqual(['saved', 'refused']);
    expect(events.at(-1)).toEqual({
      kind: 'refused',
      key: key(1),
      reason: 'present'
    });
    expect(await listStepTranslations()).toHaveLength(1);
  });

  describe('beside project data in the origin quota', () => {
    const QUOTA = 2 * 1024 * 1024 * 1024;
    /** An estimate whose room for this write is exactly `room` bytes. */
    const near = (room: number): StorageEstimateLike => ({
      quota: QUOTA,
      usage: QUOTA - stepTranslationQuotaHeadroom(QUOTA) - room
    });

    async function filled(
      estimate: { current: StorageEstimateLike | undefined },
      events: StepTranslationStoreEvent[]
    ) {
      let clock = 0;
      const translations = createStepTranslationStore({
        identity: IDENTITY,
        now: () => (clock += 1),
        report: (event) => events.push(event),
        estimate: () => Promise.resolve(estimate.current)
      });
      for (let index = 0; index < 3; index += 1) {
        await translations.save(key(index), {
          document: noise(39_000),
          report: REPORT
        });
      }
      expect(await listStepTranslations()).toHaveLength(3);
      return translations;
    }

    it('evicts its own oldest entries to leave the headroom free', async () => {
      const estimate = {
        current: undefined as StorageEstimateLike | undefined
      };
      const events: StepTranslationStoreEvent[] = [];
      const translations = await filled(estimate, events);
      // Room for a little, not for a fourth entry on top of three.
      estimate.current = near(10_000);
      await translations.save(key(3), {
        document: noise(39_000),
        report: REPORT
      });
      expect(events.at(-1)).toMatchObject({ kind: 'saved', evicted: 1 });
      expect(
        (await listStepTranslations()).map((row) => row.logicalBytes).sort()
      ).toEqual([1, 2, 3].map((index) => key(index).logicalBytes));
    });

    it('skips the write, and gives back its space, when the origin is already inside the headroom', async () => {
      const estimate = {
        current: undefined as StorageEstimateLike | undefined
      };
      const events: StepTranslationStoreEvent[] = [];
      const translations = await filled(estimate, events);
      estimate.current = near(-1024 * 1024);
      await translations.save(key(3), {
        document: noise(39_000),
        report: REPORT
      });
      expect(events.at(-1)).toEqual({
        kind: 'refused',
        key: key(3),
        reason: 'quota',
        evicted: 3
      });
      expect(await listStepTranslations()).toEqual([]);
    });

    it('stores as before when the browser gives no estimate', async () => {
      const events: StepTranslationStoreEvent[] = [];
      const translations = createStepTranslationStore({
        identity: IDENTITY,
        report: (event) => events.push(event),
        estimate: () => Promise.reject(new Error('no estimate'))
      });
      await translations.save(key(1), {
        document: document(1),
        report: REPORT
      });
      expect(events.at(-1)).toMatchObject({ kind: 'saved' });
    });
  });

  it('settles writes begun so far', async () => {
    const translations = store();
    void translations.save(key(1), { document: document(1), report: REPORT });
    await translations.settled();
    expect(await listStepTranslations()).toHaveLength(1);
  });

  it('is a miss, never a rejection, without IndexedDB', async () => {
    const saved = globalThis.indexedDB;
    // @ts-expect-error simulating a browser without IndexedDB
    delete globalThis.indexedDB;
    try {
      const translations = store();
      await expect(translations.load(key(1))).resolves.toBeUndefined();
      await expect(
        translations.save(key(1), { document: document(1), report: REPORT })
      ).resolves.toBeUndefined();
      await expect(translations.discard(key(1))).resolves.toBeUndefined();
    } finally {
      globalThis.indexedDB = saved;
    }
  });

  it('lives outside the project database that backups, sync and sharing read', async () => {
    await store().save(key(1), { document: document(1), report: REPORT });
    const names = (await indexedDB.databases()).map((entry) => entry.name);
    expect(names).toContain(STEP_TRANSLATION_DATABASE_NAME);
    expect(STEP_TRANSLATION_DATABASE_NAME).not.toBe('openzcad-v2');
    const visited: unknown[] = [];
    await visitLocalProjectData((_store, _key, value) => {
      visited.push(value);
    });
    expect(JSON.stringify(visited)).not.toContain(key(1).checksumSha256);
  });
});
