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
deleted and read as a miss. A save of a key already stored, or already
being saved, is skipped before encoding. Every operation is best effort and
never rejects.

The cache shares the origin's storage quota with the project database and
the source blob store, and it is always disposable while they never are:

- A write leaves `max(256 MiB, 20% of quota)` free by
  `navigator.storage.estimate()`. It evicts its own least recently used
  entries to stay out of that headroom, and when that is not enough it
  skips the write and shrinks the cache out of the headroom. Without an
  estimate it stores as before. The estimate is approximate (a deleted
  record can count until the engine compacts), which errs toward skipping.
- A project save (`saveLocalProject`, which autosave uses) or a source blob
  write (`putSourceBlobIfAbsent`) that still fails with a quota error deletes
  the whole cache database and runs once more
  (`stepTranslationEviction.ts`). The failed transaction wrote nothing.

Permanently deleting a project also deletes the translations of each source
its deletion released (`forgetStepTranslations`, called by
`sourceBlobCleanup.ts`). A source another project, save state, open link or
running import still uses keeps both its bytes and its translations.

The source bytes are already stored unencrypted in this device's blob store
(an encrypted project's source is decrypted into it before a rebuild reads
it), so their translation is stored the same way.

## Who reads and writes

- **Inspection** reads the entry (structure first, flat only when structure
  is not held) and, on a miss, **begins** saving the translation it ran
  before it returns, without waiting for it: its 120 s time limit covers the
  inspection only, so a slow or failing write can never fail the import.
  The client keeps the worker alive after the answer until it reports its
  writes settled, on a separate 30 s budget
  (`STEP_INSPECTION_WRITE_BUDGET_MS`), and the import run waits for that
  (`stepInspectionWritesSettled`) just before validating, so the validation
  finds the entry when it could be written. The import run passes the stored
  source's checksum and length; an embedded (storage-denied) import has no
  reference and keeps nothing.
- **Every adapter** (`ExactKernelAdapterOptions.stepTranslations`): the
  source prefetch asks the store before reading a reference-form import's
  source, **only for a source the resolver would serve right now**
  (`sourceAvailable`, below). A hit skips both the source read and the
  translator, and is held for that build only (keyed by the build's own
  source map). One load serves every body of a multi-body import. A
  translation the build had to run is held for the rest of that build too,
  so a cold multi-body import over the 64 MiB in-memory budget translates
  once rather than once per body, and is saved write-behind once per key.
- **Validation** waits for its writes before answering, since the main
  thread terminates it on the result, for at most 30 s.

### Never ahead of the source

A translation is derived from source bytes, so it must never make a body
buildable that reading its source could not: a project whose source is gone
or forbidden must fail the same way warm or cold. `sourceAvailable`
(`confirmExactSourceAvailable` in `exactSourceResolver.ts`) answers whether
`resolveExactSourceBytes` would serve the source, without reading it:

- a local source blob is present: yes. The blob store is content-addressed
  and hashes every write, so presence is enough and the bytes are not read
  or re-hashed;
- a device-only (`artifact_local_`) source that is not here: no;
- otherwise the account archive decides. `GET /api/artifacts/:id` runs the
  same access check as the download (project read, and the encrypted
  project's plaintext refusal), and its recorded size must equal the
  reference's length. It does not transfer the file, so it cannot see the
  stored object's SHA-256, or an object missing under a row that remains;
  those still fail only on a download. Any denial, error or timeout (15 s)
  is no, and the rebuild reads the source as it would without a store.

An adapter without `sourceAvailable` never reads the store in a rebuild.
Both app adapters that have a store (the geometry worker and the
validation worker) pass it. The local blob store is itself device-wide and
serves any project on this device by checksum, as before, so the cache
reaches exactly what the resolver reaches; a shared link's sources are
preloaded into that store before it opens, and an account-only source is
checked under the current session.

### When a held translation refuses

A miss, a mismatched key or a store that fails translates exactly as before.
A held translation that refuses to adopt is discarded and not offered again
by that adapter. In the inspection it is replaced by a fresh translation on
the spot. In a rebuild, whose prefetch skipped the source, the import builder
returns a pending step: the build loop awaits the source read between
features (as it awaits a pattern's workers), and the same build translates
it, so the build succeeds as a miss would have. If the source cannot be read
then, the body fails as a miss does, and a recoverable miss is reported as
waiting on its source, so nothing from that feature on is checkpointed.
Entries are saved only after they adopted under the identical translator
build and are digest-checked on read, so that path needs the kernel to
refuse its own verified output; the in-memory `ImportedStepCache` has the
same exposure.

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
file still pays the structure attempt. Caching that refusal under the same
identity key is a possible follow-up; it needs a negative entry in the store. Its wall times fell from 529 s to
316 s over the four phases (25 bodies, one per solid); the remaining time is
measurement of the bodies, not translation. The real file is private and was
measured locally only; nothing derived from it is committed.
