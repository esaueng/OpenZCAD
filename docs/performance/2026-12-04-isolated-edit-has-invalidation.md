# 100-feature isolated edit: `:has()` invalidation scope (W01)

ROADMAP W01, delivery-order pick 2: take the 100-feature isolated edit under
100 ms on the RX 6600. On 2026-11-15 that machine measured Apply → the
revision-matched frame at 121 / 132 ms (median / p95). The worker answered
in 46 ms, so about 21 ms had to come off the main thread
([baseline record](2026-11-15-active1-baselines.md)).

This change removes about 79 ms of main-thread time per edit on the
measuring laptop. Geometry and visible output are unchanged. **The RX 6600
confirmation is owner-run and still pending.**

## Host

All numbers below come from one laptop, not the RX 6600 host:

- 13th Gen Intel Core i5-13400 (16 threads), 15 GB RAM
- Intel UHD Graphics 730 iGPU through ANGLE Vulkan (Mesa)
- Linux 7.0, headless Chromium 156.0.8078.4, Node 22.23.5
- Remus 2026.1.190

Sibling agent sessions share the machine. Every measurement held the shared
heavy-job lock (`~/.cache/openzcad-heavy.lock`), so no other build, test or
browser ran at the same time. The probe's host snapshots record a 1-minute
load of 0.4–1.6 and no cargo, rustc or Playwright process outside the run.
The absolute times are this host's: the same probe on the 2026-11-15 Ryzen 5
5600 host measured 121 ms before this change, against 198 ms here.

## Finding

A Chromium timeline of the `w01-history` probe showed most of the time
between the worker reply and the frame as forced style and layout. Two
synchronous reads paid for it: `useRovingToolbar`'s `checkVisibility` in the
install window, and `TopBar`'s `fitProjectName`. The viewer's install
effect itself took about 1.5 ms. The trace was collected with the new
`CAD_PERF_BROWSER_TIMELINE` option.

In-page experiments on the idle 100-feature workspace narrowed it down:

- Inserting one empty `<span>` anywhere under `.viewer-area` (the command
  rail, the History list, the viewer shell) cost about 108 ms of **style
  recalc**. The layout after it was below 0.1 ms.
- The same insertion in the top bar, outside the viewer area, cost 0.1 ms.
- The cost tracked how many elements the viewer area held. Hiding the panel
  dock (about 2,400 elements) brought it to 31 ms.
- With every `:has()` rule disabled, it fell to 0 ms.

An edit inserts and removes elements on every commit: the rail swaps its
verbs and the edit card closes. Each forced read therefore restyled the
whole viewer area.

### Cause

Chromium keeps one invalidation set for every `:has()` that is not in a
selector's subject (`.a:has(.b) .c`). When an inserted or removed element
may change an ancestor's `:has()` state, Chromium restyles the descendants
that set names. A subject with no class, id, attribute or tag of its own
turns that set into the whole subtree, for every such `:has()` at once.
Examples are `.a:has(.b) *` and `.a:has(.b) > :not(.c)`. Other `:has()`
arguments in the stylesheets can be affected by any element, so every
insertion under the viewer then restyled all of it.

Three desktop rules (13 selector parts) had such subjects:

| Rule                                                         | Subject                                                                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| The stepped-aside workspace toast (`quiet-stage.css`)        | `.workspace-toast-pill *`                                                                                                              |
| The section line beside the keypad note (`edit-control.css`) | `> :not(.workspace-status-summary)`                                                                                                    |
| The on-state lists (`on-state.css`)                          | `:not(input, …)`, `:not(.view-mode-rail-swatch)`, `::after` and others. Each list held `.sharing-link-mode-option:has(input:checked)`. |

Rewriting those 13 parts in the page took the insertion cost from 107 ms to
17 ms. On this host it took Apply → frame from 198 to 121 ms, measured as 9
interleaved edits per state.

## Change

Each subject is now named, with the same cascade result for the markup that
exists:

- **Workspace toast.** The stepped-aside rule lists the card's children by
  class: body, note, Undo, Why?, reason and close. It no longer reaches every
  descendant with `*`. `pointer-events` inherits, and of the card's
  descendants only the body and the Undo declare their own value, so their
  descendants still resolve to `none`.
- **Section line.** The keypad rule lists the section line's parts in both
  layouts: the desktop card, and the bare parts a phone draws.
- **Share-link option.** The chosen option now wears `.is-checked`, set by
  `ShareLinkModePicker` from the same value that checks its radio. The
  on-state and modal rules use `label.sharing-link-mode-option.is-checked`.
  The `label` keeps the specificity `:has(input:checked)` had, (0,2,1), so
  no competing rule changes winner. No `:has()` is left in the on-state
  lists.

## Results

Three rounds of the `w01-history` probe (`CAD_PERF_BROWSER_HISTORY=100`,
`CAD_PERF_BROWSER_ISOLATE=1`) ran with 30 edits per build per round,
alternating base and candidate. Both used production-renderer builds
(`VITE_E2E=1 VITE_E2E_FULL_RENDER=1`) with ANGLE Vulkan on the UHD 730. The
base build is `main` at `081382897`; the candidate is that commit plus this
change.

Times are milliseconds, given as median / p95 per run:

| Build     | Round | Apply → frame | Request → worker reply | Worker reply → installed | Installed → frame |
| --------- | ----: | ------------: | ---------------------: | -----------------------: | ----------------: |
| base      |     1 | 198.7 / 214.8 |            29.6 / 34.5 |            124.4 / 135.5 |       43.5 / 47.7 |
| candidate |     1 | 120.4 / 144.4 |            29.4 / 38.4 |              45.7 / 56.7 |       44.1 / 49.5 |
| base      |     2 | 197.8 / 216.4 |            29.1 / 36.7 |            123.1 / 130.5 |       43.1 / 47.3 |
| candidate |     2 | 119.5 / 128.1 |            29.6 / 36.1 |              44.6 / 48.1 |       43.5 / 48.5 |
| base      |     3 | 197.6 / 211.9 |            29.3 / 33.9 |            123.8 / 133.9 |       43.3 / 46.1 |
| candidate |     3 | 117.9 / 130.1 |            28.3 / 33.9 |              44.2 / 50.6 |       43.4 / 46.7 |

The 90 edits per build, pooled:

| Metric                          |          Base |     Candidate |       Change |
| ------------------------------- | ------------: | ------------: | -----------: |
| Apply → revision-matched frame  | 198.3 / 214.8 | 119.3 / 135.9 | −79.0 median |
| Request → worker reply          |   29.5 / 36.6 |   29.2 / 36.1 |         none |
| Worker reply → bodies installed | 124.0 / 133.9 |   44.7 / 50.6 | −79.3 median |
| Bodies installed → frame        |   43.3 / 47.3 |   43.8 / 48.7 |         none |

The worker's time did not change, and the whole gain is in the window from
the worker's reply to the installed bodies. A fourth, earlier
three-round campaign used the probe before its ids were made deterministic.
It measured 198.5 / 216.1 → 118.9 / 127.5 ms.

On this host, all 90 candidate edits are still above 100 ms. The host's
base was 77 ms slower than the RX 6600's, so its absolute times do not
answer the RX 6600 question.

### Equivalence

The probe now records `geometryDigest`: a SHA-256 over every body's
topology face and edge hashes, its triangle ranges, its bounds and its mesh
buffers, the comparison `perf-project-open.spec.ts` uses. It reads the
geometry of the sync whose frame the last timed edit was matched to. An
adopted validation carries that geometry in its own reply, and no
projection follows it. The probe records which source it read and the
edited box's width in it, and fails unless that width is the last edit's.

The probe also counts ids instead of drawing them at random, both in the
document it builds and in the page, and keys bodies by their place in the
document. Two runs therefore build the same model.

Four 5-edit runs (base and candidate, twice each) read the adopted
validation reply of revision 115, with the edited box at 12.4 mm. All four
produced the same digest, `3166dcc6a155…`, over 100 bodies.

The six timed runs above used an earlier version of the digest. That
version read only projection deltas, so it covered the model before the
edits. Review caught this, and those runs' digests are not used as evidence.

The visible output is covered by markup and stylesheet tests:

- `WorkspaceReadout.test.tsx` renders an outcome with Undo and close, a
  refusal with its reason open, and a section line with its note, on a
  desktop and on a phone. Every part of the card, and every part of the
  section line except the summary, must match the lists the two rules
  name.
- `ShareLinkModePicker.test.tsx` checks that `.is-checked` follows the
  checked radio, including when only View can be chosen.
- `primitivesContracts.test.ts` keeps the on-state lists as before, with
  the class in place of the `:has()`.

## Regression coverage

`test/has-invalidation-scope.test.ts` scans every stylesheet under
`apps/web/src`. It fails when a complex selector has a `:has()` outside its
last compound and that compound (or any alternative of an `:is()` or
`:where()` in it) carries no tag, class, id or attribute outside `:not()`.
It also fails on a nested style rule, whose selector it would not combine
with its parent's. The check was mutation-tested. Each of these fails it:

- restoring `.workspace-toast-pill *`
- restoring the `:has()` in an on-state list
- writing the old toast rule as a nested rule

Four rules apply only under phone media queries and remain on an
allowlist: the sketch rail's viewer-bar rules below 600 px, and the short
viewer bar on coarse pointers below 520 px. Each entry names its media
query, so a rule moved out of it no longer matches and fails. An entry that
stops matching fails as stale. Naming their subjects means listing the
rail's markup, which is follow-up work.

## Reproduce

Build the production renderer twice (base and candidate), serve each with
`vite preview`, and alternate runs with this command:

```bash
OZ_PERF=1 OZ_PERF_ANGLE=vulkan PLAYWRIGHT_PORT=<port> \
CAD_PERF_BROWSER_SAMPLES=30 CAD_PERF_BROWSER_HISTORY=100 \
CAD_PERF_BROWSER_ISOLATE=1 CAD_PERF_BROWSER_OUT=<file>.json \
pnpm exec playwright test perf-cad-edit --workers=1 --reporter=line
```

The builds use `VITE_E2E=1 VITE_E2E_FULL_RENDER=1 pnpm --filter
@openzcad/web build`. Add `CAD_PERF_BROWSER_TIMELINE=<trace>.json` for a
Chromium timeline of the timed edits. `CAD_PERF_BROWSER_TIMELINE_CATEGORIES`
replaces the trace categories.

**Owner-run, pending.** On the RX 6600 host, run:

```bash
node scripts/measure-active1-baselines.mjs --only w01-history --check
```

It reruns the 100 ms budget there. Until that runs, W01's target is not
confirmed met.

## What remains

A candidate trace taken after the change still shows two forced style and
layout passes between the worker reply and the frame. Each is about 33 ms
on this host while tracing, which inflates times:

- `useRovingToolbar`'s `checkVisibility` in the install window
- `TopBar`'s `fitProjectName` measure

They now pay for other invalidations an edit makes. Candidates:

- the `title`, `aria-disabled` and `draggable` writes on all 101 History
  grips when `reorderBusy` flips, about 15 ms of style per flip here, and a
  re-render of every row
- the stage's custom-property writes on `.viewer-area`, which still reach
  everything outside the model panels

Changing the grips would change what they announce while an edit builds.
That is out of this slice.
