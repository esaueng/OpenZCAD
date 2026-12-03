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
  options: { failLoads?: boolean } = {}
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
  store: StepTranslationStore | undefined
): Promise<{ derived: ProjectDocument['derived']; sourceReads: number }> {
  let sourceReads = 0;
  const adapter = await createExactKernelAdapter({
    resolveSourceBytes: () => {
      sourceReads += 1;
      return Promise.resolve(SOURCE);
    },
    ...(store ? { stepTranslations: store } : {})
  });
  try {
    return { derived: await adapter.syncDocument(document), sourceReads };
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

  it('forgets a held translation that refuses to adopt and reads the source next time', async () => {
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
      stepTranslations: store
    });
    try {
      const first = await adapter.syncDocument(bracketDocument());
      expect(store.discards).toHaveLength(1);
      expect(
        (first.featureWarnings ?? []).map((warning) => warning.message)
      ).toEqual([expect.stringContaining('could not be restored')]);
      // The next build does not ask the store again for that key.
      const loads = store.loads.length;
      const second = await adapter.syncDocument({
        ...bracketDocument(),
        version: 2
      });
      expect(store.loads.length).toBe(loads);
      expect(sourceReads).toBe(1);
      expect(second.featureWarnings ?? []).toEqual([]);
    } finally {
      adapter.dispose();
    }
  });
});

describe('STEP inspection with the translation store', () => {
  const source = {
    checksumSha256: CHECKSUM,
    logicalBytes: SOURCE.byteLength
  };
  const bytes = () => SOURCE.slice().buffer;

  it('saves its translation before it returns, and the next inspection adopts it', async () => {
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
