# STEP translation cache (W01)

A large STEP import used to run the Remus translator (`RemusIo.importStep*`)
once per consumer of the same bytes:

| Consumer   | Where                                                                                                                                                             | Before                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Inspection | `apps/web/src/worker/stepImportWorker.ts` → `discoverStepLayout`                                                                                                  | translates                     |
| Validation | `importRebuildWorker.ts` (disposable adapter, `syncDocument`)                                                                                                     | translates again               |
| Workspace  | `geometryWorker.ts` (its own adapter; `ImportedStepCache` is per adapter)                                                                                         | translates again               |
| Reopen     | `geometryWorker.ts` after a reload; a kernel session over `MAX_KERNEL_SESSION_BYTES` (48 MiB) is not kept, and an `ImportedStepCache` does not survive the worker | translates again, every reopen |

Translation is the expensive half of an import. On a real 71.4 MB, 25-solid
AP242 file (Node, installed `remus-wasm`) translation took 41.8 s and
produced a 49.9 MB arena document, while restoring that document
(`deserializeSolids`) took 0.55 s.

## What is cached

A _translation_ is exactly what the translator returns for one file and
reader: the arena document and its raw JSON report
(`StepTranslation` in `packages/kernel-adapter/src/kernel-step-import.ts`).
Adopting it into a kernel (`adoptStepTranslation`,
`adoptStepStructureTranslation`) is the same code a fresh translation runs,
so a hit builds exactly what translating builds; the adapter test compares
`bodyRepresentations` of a hit and a miss for equality.

It is keyed by:

- the source's SHA-256 and byte length (`ImportedSourceReference`);
- the reader that numbers the solids (`structure` for I02 imports, `flat`);
- the translator build: `STEP_TRANSLATION_FORMAT` (format version plus the
  hostile-input budgets, so a tighter budget never serves a cached success)
  and the paired Remus package version and commit the bundle was built
  against. A `+local` Remus overlay, or an unknown identity (Vitest, a
  non-Vite runtime), neither stores nor reads.

## Where it lives

`apps/web/src/lib/stepTranslationStore.ts`: its own IndexedDB database
(`openzcad-step-translations`), never the project database, so backups,
data downloads, account sync and sharing never see it. Like the kernel
session store it is derived state only. Bounds: 128 MiB decoded document,
64 MiB stored per entry, 16 entries / 256 MiB stored in all, least recently
used first out. Documents are gzip-compressed with `CompressionStream` when
that saves at least 10% (measured 49.9 MB → 15.9 MB: 2.1 s to compress,
0.36 s to decompress, 0.11 s to digest). Each entry carries SHA-256 digests
of its document and report; a damaged, truncated or undecodable entry is
deleted and read as a miss. Every operation is best effort and never
rejects.

The source bytes are already stored unencrypted in this device's blob store
(an encrypted project's source is decrypted into it before a rebuild reads
it), so their translation is stored the same way.

## Who reads and writes

- **Inspection** reads the entry (structure first, flat only when structure
  is not held) and, on a miss, saves the translation it ran **before it
  returns**, so the validation that starts next finds it. The import run
  passes the stored source's checksum and length; an embedded
  (storage-denied) import has no reference and keeps nothing.
- **Every adapter** (`ExactKernelAdapterOptions.stepTranslations`): the
  source prefetch asks the store before reading a reference-form import's
  source. A hit skips both the source read and the translator, and is held
  for that build only (keyed by the build's own source map). One load serves
  every body of a multi-body import. A translation the build had to run is
  saved write-behind.
- **Validation** waits for its writes before answering, since the main
  thread terminates it on the result.

A miss, a mismatched key or a store that fails translates exactly as before.
A held translation that refuses to adopt is discarded and not asked for
again by that adapter. In the inspection it is replaced by a fresh
translation on the spot. In a rebuild, whose source was deliberately not
read, that one build reports the import as not restored and the next build
reads and translates the source. Entries are saved only after they adopted
under the identical translator build and are digest-checked on read, so that
path needs the kernel to refuse its own verified output; the in-memory
`ImportedStepCache` has the same exposure.

No contract changes: the document schema, import outcomes and refusals,
budgets, and rebuild results are unchanged.

## Measuring

```bash
STEP_TRANSLATION_PERF_RUN=1 pnpm exec vitest run --config test/perf/step-translation.config.ts
```

`test/perf/step-translation.bench.ts` runs inspection, validation, workspace
and reopen as the app does (minus worker boundaries) without and with the
store, on a synthetic STEP tiled from `samples/parametric-bracket.step`
(`STEP_TRANSLATION_PERF_MB`, default 40). `STEP_TRANSLATION_PERF_BODIES=each`
lays out one body per solid as an ordinary import does (slow for the
synthetic file's hundreds of tiled solids); `STEP_TRANSLATION_PERF_FILE`
measures a local file instead, which the output does not name;
`STEP_TRANSLATION_PERF_OUT` writes the JSON. The store runs on
fake-indexeddb, so compression and digest costs are real and browser disk
I/O is not included.

### Results (Node 24, Windows, `remus-wasm` 2026.1.183)

Translator runs and translator time per phase; wall time includes the
rest of each sync (measurement, meshing). Timings vary with machine load.

| Phase      | Synthetic 46 MB, before | after            | Real 71 MB / 25 solids, before | after             |
| ---------- | ----------------------- | ---------------- | ------------------------------ | ----------------- |
| Inspection | 1 (6.0 s)               | 1 (6.0 s), saves | 2 (58.8 s)                     | 2 (41.4 s), saves |
| Validation | 1 (5.6 s)               | 0, hit           | 1 (57.6 s)                     | 0, hit            |
| Workspace  | 1 (5.6 s)               | 0, hit           | 1 (45.1 s)                     | 0, hit            |
| Reopen     | 1 (5.7 s)               | 0, hit           | 1 (43.0 s)                     | 0, hit            |
| **Total**  | **4 (22.9 s)**          | **1 (6.0 s)**    | **5 (204.5 s)**                | **2 (41.4 s)**    |

The real file's structure reader refuses it, so inspection translates twice
(structure, then flat); refusals are not cached, so a re-import of the same
file still pays the structure attempt. Its wall times fell from 529 s to
316 s over the four phases (25 bodies, one per solid); the remaining time is
measurement of the bodies, not translation. The real file is private and was
measured locally only; nothing derived from it is committed.
