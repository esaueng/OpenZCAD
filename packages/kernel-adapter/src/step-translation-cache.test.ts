import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProjectDocument, importStepBody } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { createExactKernelAdapter, discoverStepLayout } from './exact';
import { loadRemusTranslators, remusTranslators } from './remus-runtime';
import type {
  StepTranslation,
  StepTranslationKey,
  StepTranslationStore
} from './kernel-step-import';

/**
 * W01: a large STEP file is translated once per device, not once per
 * worker, validation, rebuild and reopen. These pin the adapter's side of
 * that contract with an in-memory store: a hit skips both the source read
 * and the translator and builds exactly what translating builds; a miss, a
 * key for another reader or length, and a store that fails all translate.
 */

const SOURCE = new Uint8Array(
  readFileSync(
    new URL('../../../samples/parametric-bracket.step', import.meta.url)
  )
);
const CHECKSUM = createHash('sha256').update(SOURCE).digest('hex');
const user = toUserId('user_step_translation');

beforeAll(async () => {
  await loadRemusTranslators();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function keyString(key: StepTranslationKey): string {
  return `${key.checksumSha256}:${key.logicalBytes}:${key.reader}`;
}

/** A store that keeps translations in a map and counts what it is asked. */
function memoryStore(
  options: { failLoads?: boolean; hangSaves?: boolean } = {}
): StepTranslationStore & {
  entries: Map<string, StepTranslation>;
  loads: StepTranslationKey[];
  saves: StepTranslationKey[];
  discards: StepTranslationKey[];
} {
  const entries = new Map<string, StepTranslation>();
  const loads: StepTranslationKey[] = [];
  const saves: StepTranslationKey[] = [];
  const discards: StepTranslationKey[] = [];
  return {
    entries,
    loads,
    saves,
    discards,
    load(key) {
      loads.push(key);
      if (options.failLoads)
        return Promise.reject(new Error('storage exploded'));
      return Promise.resolve(entries.get(keyString(key)));
    },
    save(key, translation) {
      saves.push(key);
      if (options.hangSaves) return new Promise<void>(() => undefined);
      entries.set(keyString(key), translation);
      return Promise.resolve();
    },
    discard(key) {
      discards.push(key);
      entries.delete(keyString(key));
      return Promise.resolve();
    }
  };
}

function bracketDocument(
  stepReader?: 'structure',
  logicalBytes = SOURCE.byteLength
): ProjectDocument {
  return importStepBody(createProjectDocument('Translations', user), {
    name: 'Bracket',
    artifactId: 'artifact_local_bracket',
    sourceName: 'bracket.step',
    stepSourceRef: {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: CHECKSUM,
      logicalBytes
    },
    ...(stepReader ? { stepReader } : {})
  }).document;
}

/** Counts every run of the translator's two STEP readers. */
function countTranslations(): () => number {
  const io = remusTranslators();
  const flat = vi.spyOn(io, 'importStepWithReport');
  const structure = vi.spyOn(io, 'importStepStructure');
  return () => flat.mock.calls.length + structure.mock.calls.length;
}

async function sync(
  document: ProjectDocument,
  store: StepTranslationStore | undefined,
  options: {
    /** What the host's source check answers; absent passes no check. */
    available?: boolean | undefined;
    /** Whether the source itself can be read. */
    readable?: boolean;
    importedStepCacheBytes?: number;
  } = { available: true }
): Promise<{
  derived: ProjectDocument['derived'];
  sourceReads: number;
  availabilityChecks: number;
}> {
  let sourceReads = 0;
  let availabilityChecks = 0;
  const { available, readable = true } = options;
  const adapter = await createExactKernelAdapter({
    resolveSourceBytes: () => {
      sourceReads += 1;
      return readable
        ? Promise.resolve(SOURCE)
        : Promise.reject(Object.assign(new Error('gone'), { permanent: true }));
    },
    ...(available === undefined
      ? {}
      : {
          sourceAvailable: () => {
            availabilityChecks += 1;
            return Promise.resolve(available);
          }
        }),
    ...(options.importedStepCacheBytes === undefined
      ? {}
      : { importedStepCacheBytes: options.importedStepCacheBytes }),
    ...(store ? { stepTranslations: store } : {})
  });
  try {
    return {
      derived: await adapter.syncDocument(document),
      sourceReads,
      availabilityChecks
    };
  } finally {
    adapter.dispose();
  }
}

describe('the device-local STEP translation store', () => {
  it('saves a translation the rebuild had to run (miss)', async () => {
    const store = memoryStore();
    const translations = countTranslations();
    const { derived, sourceReads } = await sync(bracketDocument(), store);
    expect(translations()).toBe(1);
    expect(sourceReads).toBe(1);
    expect(store.saves).toEqual([
      {
        checksumSha256: CHECKSUM,
        logicalBytes: SOURCE.byteLength,
        reader: 'flat'
      }
    ]);
    expect(derived.featureWarnings ?? []).toEqual([]);
  });

  it('adopts a held translation without reading or translating the source (hit), building the same result', async () => {
    const store = memoryStore();
    const document = bracketDocument();
    const fresh = await sync(document, store);
    // A second adapter stands for the geometry worker after validation, or
    // a reopen whose kernel session was too large to keep.
    const translations = countTranslations();
    const reused = await sync(document, store);
    expect(translations()).toBe(0);
    expect(reused.sourceReads).toBe(0);
    expect(store.saves).toHaveLength(1);
    expect(reused.derived.featureWarnings ?? []).toEqual([]);
    expect(reused.derived.bodyRepresentations).toEqual(
      fresh.derived.bodyRepresentations
    );
  });

  it('loads a source once for every body of a multi-body import', async () => {
    const store = memoryStore();
    await sync(bracketDocument(), store);
    const ref = {
      marker: 'openzcad-source-ref' as const,
      version: 1 as const,
      hashAlgorithm: 'sha256' as const,
      checksumSha256: CHECKSUM,
      logicalBytes: SOURCE.byteLength
    };
    let document = createProjectDocument('Three bodies', user);
    for (const name of ['One', 'Two', 'Three']) {
      document = importStepBody(document, {
        name,
        artifactId: 'artifact_local_bracket',
        sourceName: 'bracket.step',
        stepSourceRef: ref
      }).document;
    }
    const loads = store.loads.length;
    const translations = countTranslations();
    const { derived, sourceReads } = await sync(document, store);
    expect(store.loads.length - loads).toBe(1);
    expect(translations()).toBe(0);
    expect(sourceReads).toBe(0);
    expect(derived.featureWarnings ?? []).toEqual([]);
  });

  it('never adopts a translation kept for another reader or byte length', async () => {
    const store = memoryStore();
    await sync(bracketDocument(), store);
    const translations = countTranslations();
    // Same checksum, but the structure reader numbers solids differently.
    const structured = await sync(bracketDocument('structure'), store);
    expect(translations()).toBe(1);
    expect(structured.sourceReads).toBe(1);
    expect(store.loads.at(-1)?.reader).toBe('structure');
    // A reference whose length disagrees names other bytes.
    const resized = await sync(
      bracketDocument(undefined, SOURCE.byteLength + 1),
      store
    );
    expect(translations()).toBe(2);
    expect(resized.sourceReads).toBe(1);
  });

  it('translates when the store itself fails', async () => {
    const store = memoryStore({ failLoads: true });
    const translations = countTranslations();
    const { derived, sourceReads } = await sync(bracketDocument(), store);
    expect(translations()).toBe(1);
    expect(sourceReads).toBe(1);
    expect(derived.featureWarnings ?? []).toEqual([]);
  });

  it('replaces a held translation that refuses to adopt with the source, in the same build', async () => {
    const store = memoryStore();
    store.entries.set(
      keyString({
        checksumSha256: CHECKSUM,
        logicalBytes: SOURCE.byteLength,
        reader: 'flat'
      }),
      { document: new Uint8Array([1, 2, 3]), report: 'not json' }
    );
    let sourceReads = 0;
    const adapter = await createExactKernelAdapter({
      resolveSourceBytes: () => {
        sourceReads += 1;
        return Promise.resolve(SOURCE);
      },
      sourceAvailable: () => Promise.resolve(true),
      stepTranslations: store
    });
    try {
      const translations = countTranslations();
      // The store vouched for the entry, so the prefetch skipped the
      // source; the entry then refuses. The same build reads the source
      // and translates it rather than failing the body.
      const first = await adapter.syncDocument(bracketDocument());
      expect(first.featureWarnings ?? []).toEqual([]);
      expect(Object.keys(first.bodyRepresentations)).toHaveLength(1);
      expect(sourceReads).toBe(1);
      expect(translations()).toBe(1);
      expect(store.discards).toHaveLength(1);
      // Replaced by the good translation, for the next worker or reopen.
      expect(store.saves).toHaveLength(1);
      // This adapter does not ask the store again for that key.
      const loads = store.loads.length;
      const second = await adapter.syncDocument({
        ...bracketDocument(),
        version: 2
      });
      expect(store.loads.length).toBe(loads);
      expect(second.featureWarnings ?? []).toEqual([]);
    } finally {
      adapter.dispose();
    }
  });

  it('reports a refused translation whose source cannot be read as waiting, not as the document', async () => {
    const store = memoryStore();
    store.entries.set(
      keyString({
        checksumSha256: CHECKSUM,
        logicalBytes: SOURCE.byteLength,
        reader: 'flat'
      }),
      { document: new Uint8Array([1, 2, 3]), report: 'not json' }
    );
    let online = false;
    const adapter = await createExactKernelAdapter({
      // Not permanent: a cloud copy may still arrive.
      resolveSourceBytes: () =>
        online ? Promise.resolve(SOURCE) : Promise.reject(new Error('offline')),
      sourceAvailable: () => Promise.resolve(true),
      stepTranslations: store
    });
    try {
      const first = await adapter.syncDocument(bracketDocument());
      expect(
        (first.featureWarnings ?? []).map((warning) => warning.message)
      ).toEqual([expect.stringContaining('not available on this device')]);
      // Nothing of that build was kept as the document's result: once the
      // source can be read, the same document builds.
      online = true;
      const second = await adapter.syncDocument(bracketDocument());
      expect(second.featureWarnings ?? []).toEqual([]);
      expect(Object.keys(second.bodyRepresentations)).toHaveLength(1);
    } finally {
      adapter.dispose();
    }
  });
});

describe('a stored translation never outranks its source', () => {
  it('is not read for a source the resolver would not serve', async () => {
    const store = memoryStore();
    const document = bracketDocument();
    await sync(document, store);
    expect(store.entries.size).toBe(1);
    const loads = store.loads.length;
    const translations = countTranslations();
    // The source is gone (or forbidden): the build fails exactly as it does
    // with no store at all, warm entry or not.
    const gated = await sync(document, store, {
      available: false,
      readable: false
    });
    const uncached = await sync(document, undefined, {
      available: false,
      readable: false
    });
    expect(gated.availabilityChecks).toBe(1);
    expect(store.loads.length).toBe(loads);
    expect(translations()).toBe(0);
    expect(gated.sourceReads).toBe(1);
    expect(Object.keys(gated.derived.bodyRepresentations)).toEqual(
      Object.keys(uncached.derived.bodyRepresentations)
    );
    expect(
      (gated.derived.featureWarnings ?? []).map((warning) => warning.message)
    ).toEqual(
      (uncached.derived.featureWarnings ?? []).map((warning) => warning.message)
    );
  });

  it('is never read by a rebuild whose host cannot check the source', async () => {
    const store = memoryStore();
    const document = bracketDocument();
    await sync(document, store);
    const loads = store.loads.length;
    const unchecked = await sync(document, store, { available: undefined });
    expect(store.loads.length).toBe(loads);
    expect(unchecked.sourceReads).toBe(1);
    expect(unchecked.derived.featureWarnings ?? []).toEqual([]);
  });
});

describe('a cold multi-body import', () => {
  it('translates once and saves once, even over the in-memory budget', async () => {
    const store = memoryStore();
    const ref = {
      marker: 'openzcad-source-ref' as const,
      version: 1 as const,
      hashAlgorithm: 'sha256' as const,
      checksumSha256: CHECKSUM,
      logicalBytes: SOURCE.byteLength
    };
    let document = createProjectDocument('Three bodies', user);
    for (const name of ['One', 'Two', 'Three']) {
      document = importStepBody(document, {
        name,
        artifactId: 'artifact_local_bracket',
        sourceName: 'bracket.step',
        stepSourceRef: ref
      }).document;
    }
    const translations = countTranslations();
    // A zero budget stands for an arena larger than the in-memory cache.
    const { derived } = await sync(document, store, {
      available: true,
      importedStepCacheBytes: 0
    });
    expect(derived.featureWarnings ?? []).toEqual([]);
    expect(Object.keys(derived.bodyRepresentations)).toHaveLength(3);
    expect(translations()).toBe(1);
    expect(store.saves).toHaveLength(1);
  });

  it('builds every body from one read when a held translation refuses, over the in-memory budget', async () => {
    const store = memoryStore();
    store.entries.set(
      keyString({
        checksumSha256: CHECKSUM,
        logicalBytes: SOURCE.byteLength,
        reader: 'flat'
      }),
      { document: new Uint8Array([1, 2, 3]), report: 'not json' }
    );
    const ref = {
      marker: 'openzcad-source-ref' as const,
      version: 1 as const,
      hashAlgorithm: 'sha256' as const,
      checksumSha256: CHECKSUM,
      logicalBytes: SOURCE.byteLength
    };
    let document = createProjectDocument('Three bodies', user);
    for (const name of ['One', 'Two', 'Three']) {
      document = importStepBody(document, {
        name,
        artifactId: 'artifact_local_bracket',
        sourceName: 'bracket.step',
        stepSourceRef: ref
      }).document;
    }
    const translations = countTranslations();
    // The first body reads the source and translates it after the held
    // entry refuses. The arena is over the in-memory budget, so the later
    // bodies adopt that fresh translation; they used to find neither it
    // nor the source and report the source unavailable.
    const { derived, sourceReads } = await sync(document, store, {
      available: true,
      importedStepCacheBytes: 0
    });
    expect(derived.featureWarnings ?? []).toEqual([]);
    expect(Object.keys(derived.bodyRepresentations)).toHaveLength(3);
    expect(sourceReads).toBe(1);
    expect(translations()).toBe(1);
  });
});

describe('STEP inspection with the translation store', () => {
  const source = {
    checksumSha256: CHECKSUM,
    logicalBytes: SOURCE.byteLength
  };
  const bytes = () => SOURCE.slice().buffer;

  it('begins saving its translation before it returns, and the next inspection adopts it', async () => {
    const store = memoryStore();
    const translations = countTranslations();
    const first = await discoverStepLayout(bytes(), false, {
      source,
      translations: store
    });
    expect(translations()).toBe(1);
    expect(store.saves).toEqual([{ ...source, reader: 'flat' }]);
    const second = await discoverStepLayout(bytes(), false, {
      source,
      translations: store
    });
    expect(translations()).toBe(1);
    expect(second).toEqual(first);
  });

  it('keeps the structure reader’s translation under its own key', async () => {
    const store = memoryStore();
    const first = await discoverStepLayout(bytes(), true, {
      source,
      translations: store
    });
    expect(first.structure).toBeDefined();
    expect(store.saves).toEqual([{ ...source, reader: 'structure' }]);
    const translations = countTranslations();
    expect(
      await discoverStepLayout(bytes(), true, { source, translations: store })
    ).toEqual(first);
    expect(translations()).toBe(0);
  });

  it('translates over a held translation that refuses to adopt (corrupt entry)', async () => {
    const store = memoryStore();
    const reference = await discoverStepLayout(bytes(), false);
    store.entries.set(keyString({ ...source, reader: 'flat' }), {
      document: new Uint8Array([7, 7, 7]),
      report: '{"solidCount":1,"sheetCount":0,"diagnostics":[]}'
    });
    const translations = countTranslations();
    const layout = await discoverStepLayout(bytes(), false, {
      source,
      translations: store
    });
    expect(translations()).toBe(1);
    expect(layout).toEqual(reference);
    expect(store.discards).toEqual([{ ...source, reader: 'flat' }]);
    expect(store.saves).toEqual([{ ...source, reader: 'flat' }]);
  });

  it('answers without waiting for a write that never settles', async () => {
    const store = memoryStore({ hangSaves: true });
    const reference = await discoverStepLayout(bytes(), false);
    const layout = await discoverStepLayout(bytes(), false, {
      source,
      translations: store
    });
    expect(layout).toEqual(reference);
    expect(store.saves).toEqual([{ ...source, reader: 'flat' }]);
  });

  it('keeps nothing for bytes whose length disagrees with the reference', async () => {
    const store = memoryStore();
    await discoverStepLayout(bytes(), false, {
      source: { ...source, logicalBytes: source.logicalBytes + 1 },
      translations: store
    });
    expect(store.loads).toEqual([]);
    expect(store.saves).toEqual([]);
  });
});
