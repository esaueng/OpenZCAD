---
row: W01
---

A large STEP import runs the Remus translator once per source on a device
instead of once each for inspection, validation, the geometry worker and
every reopen whose kernel session is not kept: translations live in a
bounded, digest-checked, gzip-compressed device store
(`openzcad-step-translations`, never project data, keyed by checksum, byte
length, reader and translator build), and a miss or damaged entry translates
as before; a rebuild uses an entry only for a source the resolver would
serve, and the cache yields its space to project saves. Measured by `test/perf/step-translation.bench.ts`
(docs/step-translation-cache.md): on a synthetic 46 MB STEP, translations per import plus one reopen fell from 4 to 1 (about 5.6 s saved per later consumer), and on a 71 MB, 25-solid AP242 file measured locally from 5 to 2 (structure attempt and flat read, both in inspection), translator time from 204.5 s to 41.4 s, with validation, workspace and reopen each skipping 43–58 s
(`step-translation-cache.test.ts`, `stepTranslationStore.test.ts`).
