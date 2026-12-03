/**
 * W01: how many times one large STEP import runs the Remus translator, and
 * how long that takes, from the import through a reopen — without and with
 * the device-local translation store (`apps/web/src/lib/stepTranslationStore.ts`).
 *
 * Opt-in; see docs/step-translation-cache.md. Each phase is the code the app
 * runs, minus its worker and transfer boundaries:
 *
 * - inspection: `discoverStepLayout`, as the import's inspection worker runs
 *   it (structure reader first);
 * - validation: a fresh adapter's `syncDocument`, as the disposable import
 *   rebuild worker runs it, then waiting for its writes as that worker does;
 * - geometry: a second fresh adapter, as the workspace geometry worker;
 * - reopen: a third fresh adapter, as the geometry worker after a reload
 *   whose kernel session was not kept (over `MAX_KERNEL_SESSION_BYTES`).
 *
 * The store runs on fake-indexeddb in this process: its compression, digest
 * and structured-clone costs are real, a browser's disk I/O is not included.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createProjectDocument, importStepBody } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  createExactKernelAdapter,
  discoverStepLayout,
  STEP_TRANSLATION_FORMAT
} from '@openzcad/kernel-adapter/exact';
import {
  loadRemusTranslators,
  remusTranslators
} from '../../packages/kernel-adapter/src/remus-runtime';

const RUN = process.env.STEP_TRANSLATION_PERF_RUN === '1';
const ROOT = resolve(__dirname, '..', '..');
const TARGET_MB = Number(process.env.STEP_TRANSLATION_PERF_MB ?? '40');
/** A local file to measure instead of the synthetic one; never committed. */
const LOCAL_FILE = process.env.STEP_TRANSLATION_PERF_FILE;
const OUT = process.env.STEP_TRANSLATION_PERF_OUT;
const LAYOUT = process.env.STEP_TRANSLATION_PERF_BODIES ?? 'one';

/** Tiles the bracket sample's DATA section, renumbering each copy. */
function syntheticStep(targetBytes: number): Uint8Array {
  const cache = join(
    tmpdir(),
    `openzcad-step-translation-${Math.round(targetBytes / 1e6)}mb.step`
  );
  if (existsSync(cache)) return new Uint8Array(readFileSync(cache));
  const seed = readFileSync(
    join(ROOT, 'samples/parametric-bracket.step'),
    'utf8'
  );
  const dataStart = seed.indexOf('\nDATA;');
  const dataEnd = seed.lastIndexOf('ENDSEC;');
  const header = seed.slice(0, dataStart + '\nDATA;\n'.length);
  const data = seed.slice(dataStart + '\nDATA;\n'.length, dataEnd);
  let stride = 0;
  for (const match of data.matchAll(/#(\d+)/g))
    stride = Math.max(stride, Number(match[1]) + 1);
  const copies = Math.max(
    1,
    Math.ceil((targetBytes - header.length) / data.length)
  );
  const parts = [header];
  for (let copy = 0; copy < copies; copy += 1)
    parts.push(
      data.replace(/#(\d+)/g, (_, id) => `#${Number(id) + copy * stride}`)
    );
  parts.push('ENDSEC;\nEND-ISO-10303-21;\n');
  const text = parts.join('');
  mkdirSync(tmpdir(), { recursive: true });
  writeFileSync(cache, text);
  return new TextEncoder().encode(text);
}

interface Phase {
  phase:
    'inspection' | 'inspection writes' | 'validation' | 'geometry' | 'reopen';
  translations: number;
  translateMs: number;
  wallMs: number;
  storeHits: number;
  storeSaves: number;
}

/** Times every translator run, so phases report translation time apart. */
function instrumentTranslator() {
  const io = remusTranslators();
  const totals = { count: 0, ms: 0 };
  for (const name of ['importStepWithReport', 'importStepStructure'] as const) {
    const original = io[name].bind(io) as (...args: unknown[]) => unknown;
    (io as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      const start = performance.now();
      try {
        return original(...args);
      } finally {
        totals.count += 1;
        totals.ms += performance.now() - start;
      }
    };
  }
  return totals;
}

describe.skipIf(!RUN)(
  'W01 STEP translation count per import and reopen',
  () => {
    it('measures before and after the device translation store', async () => {
      await loadRemusTranslators();
      const webRequire = createRequire(join(ROOT, 'apps/web/package.json'));
      await import(
        pathToFileURL(webRequire.resolve('fake-indexeddb/auto')).href
      );
      const { createStepTranslationStore, stepTranslationIdentity } =
        await import('../../apps/web/src/lib/stepTranslationStore');
      const bytes = LOCAL_FILE
        ? new Uint8Array(readFileSync(LOCAL_FILE))
        : syntheticStep(TARGET_MB * 1e6);
      const checksumSha256 = createHash('sha256').update(bytes).digest('hex');
      const source = { checksumSha256, logicalBytes: bytes.byteLength };
      const totals = instrumentTranslator();
      const remus = JSON.parse(
        readFileSync(
          join(
            ROOT,
            'packages/kernel-adapter/node_modules/remus-wasm/package.json'
          ),
          'utf8'
        )
      ) as { version: string };

      const run = async (withStore: boolean): Promise<Phase[]> => {
        // A fresh database per mode, so "after" starts from an empty device.
        const { IDBFactory } = (await import(
          pathToFileURL(webRequire.resolve('fake-indexeddb')).href
        )) as { IDBFactory: new () => IDBFactory };
        globalThis.indexedDB = new IDBFactory();
        const events = { hits: 0, saves: 0 };
        const store = withStore
          ? createStepTranslationStore({
              identity: stepTranslationIdentity({
                format: STEP_TRANSLATION_FORMAT,
                remusVersion: remus.version,
                remusCommit: 'bench'
              })!,
              report: (event) => {
                if (event.kind === 'hit') events.hits += 1;
                if (event.kind === 'saved') events.saves += 1;
              }
            })
          : undefined;
        const phases: Phase[] = [];
        const measure = async (
          phase: Phase['phase'],
          work: () => Promise<void>
        ) => {
          const before = { ...totals, ...events };
          const start = performance.now();
          await work();
          phases.push({
            phase,
            translations: totals.count - before.count,
            translateMs: Math.round(totals.ms - before.ms),
            wallMs: Math.round(performance.now() - start),
            storeHits: events.hits - before.hits,
            storeSaves: events.saves - before.saves
          });
        };
        let layout!: Awaited<ReturnType<typeof discoverStepLayout>>;
        await measure('inspection', async () => {
          layout = await discoverStepLayout(bytes.slice().buffer, true, {
            ...(store ? { source, translations: store } : {})
          });
        });
        // The inspection answers without waiting for its write; the import
        // run then waits for it (bounded) before validating, as here.
        await measure('inspection writes', async () => {
          await store?.settled();
        });
        // `each`: one body per accepted solid, as an ordinary import lays
        // them out. `one` (default): every solid in one body, which keeps the
        // synthetic file's hundreds of tiled brackets from turning each sync
        // into a meshing benchmark; the translation count is the same.
        const bodies =
          LAYOUT === 'each'
            ? layout.solidIndices.map((solidIndex) => [solidIndex])
            : [undefined];
        let document: ProjectDocument = createProjectDocument(
          'STEP translation bench',
          toUserId('user_step_translation_bench')
        );
        for (const [index, solidIndices] of bodies.entries()) {
          document = importStepBody(document, {
            name: `Body ${index + 1}`,
            artifactId: 'artifact_local_bench',
            sourceName: 'bench.step',
            stepSourceRef: {
              marker: 'openzcad-source-ref',
              version: 1,
              hashAlgorithm: 'sha256',
              ...source
            },
            ...(solidIndices ? { solidIndices } : {}),
            ...(layout.structure ? { stepReader: 'structure' as const } : {})
          }).document;
        }
        const rebuild = async (settle: boolean) => {
          const adapter = await createExactKernelAdapter({
            resolveSourceBytes: () => Promise.resolve(bytes),
            // The source is in this device's blob store, as after an import.
            ...(store
              ? {
                  stepTranslations: store,
                  sourceAvailable: () => Promise.resolve(true)
                }
              : {})
          });
          try {
            const derived = await adapter.syncDocument(document);
            expect(Object.keys(derived.bodyRepresentations)).toHaveLength(
              bodies.length
            );
          } finally {
            adapter.dispose();
          }
          if (settle) await store?.settled();
        };
        await measure('validation', () => rebuild(true));
        await measure('geometry', () => rebuild(true));
        await measure('reopen', () => rebuild(false));
        return phases;
      };

      const before = await run(false);
      const after = await run(true);
      const result = {
        source: LOCAL_FILE
          ? 'local file (not recorded)'
          : `synthetic ${TARGET_MB} MB`,
        bytes: bytes.byteLength,
        bodies: LAYOUT,
        remusVersion: remus.version,
        node: process.version,
        before,
        after
      };
      console.log(JSON.stringify(result, null, 2));
      if (OUT) writeFileSync(OUT, JSON.stringify(result, null, 2));
      const count = (phases: Phase[]) =>
        phases.reduce((sum, phase) => sum + phase.translations, 0);
      expect(count(after)).toBeLessThan(count(before));
      expect(after.slice(1).every((phase) => phase.translations === 0)).toBe(
        true
      );
    });
  }
);
