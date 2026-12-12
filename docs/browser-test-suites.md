# Browser test suites

Routine PRs run tagged cases from [the core file list](../test/e2e/pr-critical.json)
on three runners. Those cover startup, desktop and touch input, modeling,
assembly, drawing, import/export, history, local recovery, cloud sync and
encrypted sharing. Every changed browser spec also runs in its entirety,
including untagged cases. The sharder deduplicates the two lists.

If the plan requires full unit coverage (including kernel bumps, dependency
updates and unknown inputs) or a shared browser helper changes, PRs keep the seven-runner smoke suite across
all files tagged `@ci-smoke`. A browser spec deletion, `ci:full` or a manual
CI dispatch runs the full browser suite on seven runners. Daily qualification
runs every case independently. See [CI qualification](ci-qualification.md).

Add a focused regression to its relevant spec. Use the smoke tag for a
representative journey and reserve the core list for common workflows or
high-consequence failures. A new smoke tag alone joins broad PR coverage.

## Running a suite

- `pnpm test:e2e`: full suite locally; smoke suite when `CI` is set.
- `OPENZCAD_E2E_SUITE=smoke pnpm test:e2e`: smoke suite locally.
- `pnpm test:e2e:full`: explicitly full, including when `CI` is set.
- `OPENZCAD_E2E_SUITE=full`: opt a sharded CI/manual run into the full suite.

Performance probes, documentation and look-development captures (`OZ_PERF`,
`OZ_CAPTURE`, `OZ_LOOKDEV`, `H02_SESSION_PROBE=1`) keep their full selection
by default, so a focused untagged probe is not filtered away. Unknown suite names fail immediately.
Both suites retain the existing timeouts, retries and two-worker CI budget.

## Viewport frame timing (iPad proxy)

`test/e2e/perf-frame-timing.spec.ts` (`OZ_PERF=1`, weighted 0, never in CI)
measures how smoothly the viewport orbits heavy curved parts on an
iPad-class **proxy**: desktop Chromium with an iPad Pro-sized touch viewport
(1366 × 1024, device pixel ratio 2, coarse pointer, so the touch render
budget applies), CDP CPU throttling of the page's main thread (×1, ×4, ×6),
and a one-finger orbit sent through Chromium's touch input domain. On
Windows it runs WebGL on the machine's GPU through ANGLE D3D11 (headless
Chromium otherwise falls back to SwiftShader). It does not model Safari,
an iPad GPU, thermal throttling or 120 Hz ProMotion; treat its numbers as
relative, build against build.

```bash
VITE_E2E=1 OZ_PERF=1 pnpm --filter @openzcad/web build
pnpm --filter @openzcad/web preview --host 127.0.0.1 --port 24651
OZ_PERF=1 OZ_PERF_LABEL=main PLAYWRIGHT_PORT=24651   pnpm exec playwright test test/e2e/perf-frame-timing.spec.ts --workers=1
node scripts/frame-timing-report.mjs --compare   before=artifacts/perf/pre-r1,artifacts/perf/pre-r2   after=artifacts/perf/main-r1,artifacts/perf/main-r2
```

Each scene (`test/fixtures/frame-timing-scenes.ts`) and rate writes a JSON
file and a screenshot to `artifacts/perf/<label>` (git-ignored), plus
`summary.{json,md}`: requestAnimationFrame intervals (p50/p95/p99), refreshes
dropped at 60 Hz, the viewer's own CPU time per frame (`oz:viewer.frame`),
GPU time per frame from `EXT_disjoint_timer_query_webgl2` where available,
and the body install (`oz:viewer.bodies`, which includes building the
curved-outline candidates; an `oz:viewer.silhouettes` mark is recorded too
if a build emits one). Knobs: `OZ_PERF_THROTTLE`, `OZ_PERF_SECONDS`,
`OZ_PERF_SCENES`, `OZ_PERF_PORTRAIT=1`, `OZ_PERF_GPU_TIMER=0`,
`OZ_PERF_SOFTWARE_GL=1`. Other agents' builds share the machine, so run
each build several times, interleaved, and report the spread.

On a real iPad: Settings → Advanced → Frame rate overlay shows the live
frame interval while orbiting. For a timeline, connect the iPad to a Mac,
enable Web Inspector (Settings → Apps → Safari → Advanced) and record
Safari's Timelines on the open project; the `oz:viewer.bodies` measure
appears under User Timing, and the rendering frames show per-frame cost.

## Active 1 edit-speed baselines

`scripts/measure-active1-baselines.mjs` re-runs the H02 first-edit-after-reload,
W01 interaction and large pattern-preview baselines on a quiet host, and with
`--check` compares their medians with `scripts/active1-budgets.mjs`. It uses
`perf-holder-reload`, `perf-cad-edit`, `perf-pattern-preview` (the Grid pattern
card on the ×50 bar) and the Node probe `test/perf/pattern-preview.bench.ts`.
`OZ_PERF_ANGLE=vulkan` (or `gl`) makes those browser probes render on the
machine's GPU, and each sample records its WebGL renderer and the host's load
and memory. See the [baseline record](performance/2026-11-15-active1-baselines.md).

For overlapping linear patterns, set `OZ_PERF_LINEAR_COPIES=13` or
`OZ_PERF_LINEAR_COPIES=25` when running `perf-pattern-preview`. The probe times
count and spacing edits from keypad input through the matching exact preview.
See the [workload and measurements](performance/2026-11-20-parallel-linear-intersections.md).

Measure a History sketch edit upstream of a Boolean cut with
`OZ_PERF=1 OZ_PERF_ANGLE=gl pnpm exec playwright test upstream-sketch-edit --grep "measures Apply" --repeat-each 3 --workers=1`.
The probe times the Apply click through committed geometry on a plate with
30 independent boxes. It checks the cut volume after each of three width edits
and records whether the worker reused the validated result. Each run attaches
`sketch-history-performance.json`. Set `OZ_SKETCH_HISTORY_OUT` to append JSONL.

## Sharding and timing

All PR matrices feed the same required E2E completion gate. Empty shards
fail. Merge candidates run five tagged save/history canaries against the
combined tree unless the plan requires full browser coverage.

To inspect a routine PR locally, set `CI_BASE_SHA` to the exact base commit,
`OPENZCAD_PR_CRITICAL=true` and `OPENZCAD_E2E_SUITE=smoke`. Run
`node scripts/e2e-shards.mjs 1/3` for each shard and pass the printed filters
to Playwright with the same environment. The file list is applied by the
sharder, while Playwright applies the case filter.

Full measurements live in `test/e2e/shard-weights.json`; smoke measurements
live in `test/e2e/smoke-shard-weights.json`. Initial smoke weights sum the
selected cases from a successful hosted full-suite run. Refresh them from
completed reports; pass the reports of several runs and each file takes its
median across them:

```bash
node scripts/e2e-shards.mjs --suite smoke --update /path/to/e2e-report-*.json
node scripts/e2e-shards.mjs --suite full --update /path/to/full-report-*.json
```

Reports name their suite in `config.metadata.e2eSuite`. Updating weights from
the other suite is refused, so short smoke timings cannot corrupt the full
suite's balancing. Older reports without suite metadata count as full runs.

Newly affected specs can run without timing estimates, using the conservative
60-second default and emitting a warning. Committed smoke specs still require
complete timing entries. Inventory, exact-once assignment, nonempty shards and
stale/invalid weight checks remain enforced. Refresh timing
weights from successful reports for the current kernel rather than mixing
older kernel performance into the balance.

CI records a trace on the first retry and screenshots on failure. The v8 callee
retains passing timing/bundle reports for seven days and failures for fourteen,
including browser failure contexts. Daily qualification keeps every full-suite
case, coverage, its single attempt and seven-day artifact retention. Privacy
receipts and CodeQL caches have their own retention policies.

## STEP download timing

Use the public Remus fixture `crates/io/tests/data/shapr3d_hammer_holder.step`.
The probe opens an empty project, imports the SHA-256-pinned part and downloads
four STEP files. It times each File menu click through dispatch of the download
and checks the full STEP DATA section against the baseline digest. The first
export includes any outstanding geometry worker work. Report its timing
separately from the three repeat exports.

```bash
OZ_PERF=1 OZ_PERF_ANGLE=gl STEP_PERF_FILE=/path/to/shapr3d_hammer_holder.step \
  pnpm exec playwright test perf-step-export.spec.ts --repeat-each=3 --workers=1
```

## Face-preview main-thread timing

`test/e2e/perf-face-drag-trace.spec.ts` (`OZ_PERF=1`, never a CI timing gate)
measures pointer-to-preview and release-to-authoritative-frame latency. The
`width from 30` case shrinks a public filleted-union surrogate to 22.5 mm;
`long native history` stresses the same path after 25 features. A supplied
native backup can be selected through `OZ_FACE_DRAG_PROJECT`. Use
`OZ_FACE_DRAG_NEAR=x,y,z` to distinguish parallel faces in document coordinates.
For a quick release set `OZ_FACE_DRAG_IMMEDIATE_RELEASE=1`, the signed distance in
`OZ_FACE_DRAG_DISTANCE` and the sample count in `OZ_FACE_DRAG_MOVES`. This
sends mouse input from the host at `OZ_FACE_DRAG_INPUT_INTERVAL_MS` intervals
(default 16 ms), releases at the final sample and records both the displayed body's
bounds and the subsequent checked history revision. Set `OZ_FACE_DRAG_EXPECT_MAX_Z`
to read the framebuffer when the solid reaches the expected height. Its trace
event records the GPU completion time in `detail.gpuCompletedAt`. The JSON
reports `hostGestureMs`, `hostInputToGpuMs` and `hostInputToCommitMs` from
the first mouse move sent by the host. Model limitations,
the exact commands and measured diagnosis are in
[face-drag main-thread work](qa/2026-11-09/face-drag-main-thread.md).
`two committed face resizes` repeats the recording's R2 filleted-union shape:
two drags, each traced through its commit's successful save, with an
`afterRelease` frame summary. `OZ_FACE_DRAG_COMMIT_BUDGET_MS` turns its
post-release main-thread tasks, measured from a Chrome trace, into a local
budget; see
[face-commit hitches](qa/2026-11-11/face-commit-hitches.md).

On Linux, set `OZ_FACE_DRAG_ANGLE=gl` when the machine has a working hardware
OpenGL backend; the JSON records the actual WebGL renderer. Default headless
Chromium may use SwiftShader, whose GPU waits obscure main-thread comparisons.
Use one worker and serial, repeated runs. `OZ_FACE_DRAG_PROFILE` and
`OZ_FACE_DRAG_TIMELINE` save optional CPU profiles and Chrome timelines outside
the repo. The JSON includes raw frames/long tasks and separates motion from
settle/release; interval p99 and >25 ms counts exclude intentional idle frames.

## STEP import through the first modeled frame

Use the Remus fixture `crates/io/tests/data/shapr3d_hammer_holder.step`.
The probe checks the file digest, imports into an empty project, and requires
one body, zero warnings and the reference model's 329,644-triangle frame.
It records discovery-worker time and elapsed time from file selection through
that frame. Run the same fixture and renderer on both revisions.

```bash
OZ_PERF=1 OZ_PERF_ANGLE=gl STEP_PERF_FILE=/path/to/shapr3d_hammer_holder.step \
  pnpm exec playwright test perf-step-import.spec.ts --repeat-each=3 --workers=1
```

### STEP import, save and reopen with a repository fixture

Run the synthetic holder on the same renderer for both revisions. The probe
times model visibility and input readiness from selection and again from
reload. It also times the first local document write containing the imported
body through the IndexedDB transaction completion callback. That interval
includes any main-thread delay in delivering the event. It measures neither
a physical disk flush nor an account upload.

```bash
OZ_PERF=1 pnpm exec playwright test perf-step-workspace.spec.ts --repeat-each=3 --workers=1
```

### Project-card open benchmark

Use a saved `.openzcad` file with solid geometry and a snapshot that fits the
local session cache. Run serially from the repository root. Each repetition
imports into a fresh browser context, removes that context’s derived session,
times a cold project-card open, then times reopening after capture.

```bash
OPENZCAD_BUILD_COMMIT=$(git rev-parse HEAD) OZ_PERF=1 \
  OZ_PERF_PROJECT=/absolute/path/to/project.openzcad \
  pnpm exec playwright test perf-project-open --grep 'cold and cached' --workers=1 --repeat-each=3
```

The timer runs from the project-card click through receipt of the complete
exact worker result and ready status. The probe checks feature replay and
restore counts, body bounds, topology hashes, mesh buffers and warnings.
For a release-transition check, set `OZ_PERF_PROJECT_NEXT_ORIGIN` to a second
loopback preview (e.g. `http://127.0.0.1:4174`) built with a different
app commit, the same geometry code and the same `VITE_E2E=1
VITE_E2E_FULL_RENDER=1` flags. It loads the second build while retaining
the test context's IndexedDB. Keep private project files outside the checkout.

To time generation on the first import of a project with feature history, run
the cold-import case in fresh Chromium contexts. It reports the time from
selecting the file to the first exact model frame and to the first frame ready
for input. Compare median input-ready times across matching builds and check
the reported app and kernel commits, build digest, replay count and geometry
digest across runs. Set `OPENZCAD_BUILD_COMMIT` to require the expected app commit.

```bash
OPENZCAD_BUILD_COMMIT=$(git rev-parse HEAD) OZ_PERF=1 \
  OZ_PERF_PROJECT=/absolute/path/to/project.openzcad \
  pnpm exec playwright test perf-project-open --grep 'cold import' --workers=1 --repeat-each=3
```
