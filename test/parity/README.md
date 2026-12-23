# Kernel parity harness

Two suites, run separately. The second also replays the saved projects under
[Golden references](#golden-references).

## 1. Scenario harness (`parity.test.ts`) — part of the root vitest run

The acceptance benchmark for the Remus kernel: real modeling sessions
(the workspace demos plus stress scenarios) replayed headless through the
exact kernel adapter, held to a per-body acceptance bar — zero sync warnings,
watertight/manifold meshes (edge-use census on body meshes and exported STL),
baseline-pinned volume and exact face count (the mesh-fallback tell), and
deterministic command-log replay.

```bash
# Run (part of the normal root vitest suite / CI)
pnpm exec vitest run test/parity

# Rerecord baselines after an intentional geometry change
OPENZCAD_WRITE_PARITY_BASELINES=1 pnpm exec vitest run test/parity

# Run against a local remus build without touching the lockfile
REMUS_WASM_PKG=/abs/path/to/remus/crates/wasm/pkg pnpm exec vitest run test/parity
```

Known kernel defects are **pinned**, not skipped: `expectedBuildFailure` /
`expectedWarnings` entries in `scenarios.ts` assert the exact current failure,
so a kernel fix flips the harness red until the pin is removed and baselines
are rerecorded. Per-scenario wall-clock lands in `last-run-timings.json`
(untracked) — vitest's forks pool swallows stdout.

## 2. STEP + geometry parity corpus (`corpus.spec.ts`) — its own CI job

Categorized STEP files and imported-body modeling scenarios are measured through
Remus against recorded baselines and independent construction arithmetic.

```bash
pnpm test:parity-corpus
```

This serial Vitest project keeps slow import/export/reimport geometry separate
from the fast suites. Corpus suites use `*.spec.ts`; the root suite collects
`*.test.ts`. See [`corpus/README.md`](./corpus/README.md).

[`corpus-pins.ts`](./corpus-pins.ts) records remaining deviations from analytic
expectations. The reference kernel and its measurements have been removed;
the existing Remus baseline values and tolerances are unchanged.

## Golden references

`golden-references.spec.ts` rebuilds a committed set of saved projects
(`golden-references/projects/*.json`) with the installed kernel and compares
each with its pinned result in `golden-references/expected.json`. It runs with
suite 2, so every Remus update runs it inside the required `checks / validate`
check.

A saved project names faces and edges by a hash of their geometry, and some
also by lineage. If a kernel change moves a hash that nothing else backs up,
that face is lost in projects users already have. New projects cannot show
this: they are saved and replayed by the same kernel. These documents were
saved by an older one, and are never regenerated.

For each project the suite compares:

- every rebuild warning and every reference repair the build proposes;
- how each stored reference resolves (lineage, hash fallback, bare hash) and
  the face or edge it lands on, measured in the kernel: surface or curve type,
  area or length, centroid and carrier, never the hash. A reference that
  silently lands on another face fails as `MOVED`;
- the face and edge hashes of the plain bodies, those built before the first
  feature that holds a reference: each must still be found as often as it was,
  and one the table does not hold fails too, so coverage cannot shrink unseen;
- the volume of each final body, to 1e-6 relative, and the position of each
  datum point.

A project that stores lineage references is replayed a second time without
them, as an older project would have been saved.

When a rebuild proposes reference repairs, the suite stores them with the
command the app uses and rebuilds the repaired document on a fresh kernel. It
must give the same warnings, landings and volumes, find every repaired
reference by its lineage, and propose nothing more.

### When it fails

A `LOST` or `MOVED` reference is a compatibility break in projects that
already exist. It is not a stale baseline, and turning a kernel update green
by re-blessing it needs the maintainer's decision. The kernel change needs a
fix, an opt-in, or a migration that carries the old references over.

Warnings are compared word for word, because users read them and they carry no
stable id. When only the wording of a warning changed, and no reference is
`LOST` or `MOVED`, re-blessing that project in the same pull request is
routine.

```bash
# Rewrite the pins of the projects named.
OPENZCAD_REBLESS_GOLDEN_REFERENCES=<project>[,<project>] \
  pnpm test:parity-corpus golden-references
```

Re-blessing never writes a project, and only the named entries of
`expected.json` change; if another run changed one of them meanwhile, nothing
is written. Both this and adding a project are refused when `CI` is set.
`OPENZCAD_WRITE_PARITY_BASELINES` does not
re-bless these pins, so rerecording the STEP corpus cannot accept a loss.

### Adding a project

Either write a recipe in `golden-references/authoring.ts`, or put a saved
document in `projects/<name>.json` (the project document alone, without derived
data and without anything that identifies its owner). Then:

```bash
OPENZCAD_ADD_GOLDEN_PROJECTS=1 pnpm test:parity-corpus golden-references
```

This runs the recipes that have no file and pins the projects that have no
result. It refuses to overwrite a file, and leaves every existing pin alone.
Check in the new `expected.json` entry that each reference landed on the face
you meant. The entry also holds a digest of the document, so an edited or
regenerated project fails until it is restored from Git. To cover a new case,
or a newer document schema, add a project under a new name.

## Shared

`scenarios.ts` holds both `PARITY_SCENARIOS` (suite 1) and
`IMPORT_MODELING_SCENARIOS` (suite 2). `mesh-probe.ts` is the watertightness
oracle used by suite 1. `baselines.json` belongs to suite 1; `baselines/`
belongs to suite 2.
