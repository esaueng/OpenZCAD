import { gzipSync } from 'node:zlib';
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAppVersion } from './app-version.mjs';
import {
  evaluateKernelWasm,
  evaluateRawBudget,
  KERNEL_WASM_ASSET_PATTERN,
  LAZY_ENTRY_PATTERNS,
  launcherMarkerLeaks,
  MLS_WASM_ASSET_PATTERN,
  TRANSLATOR_WASM_ASSET_PATTERN,
  KERNEL_WASM_POLICY,
  kernelPolicyToolchain,
  measureKernelWasm
} from './bundle-size-policy.mjs';

// `--dist=<dir>` points the report at another build output; the script's own
// tests use it to check a synthetic dist. It is an explicit argument rather
// than an environment variable so `pnpm build` always checks the output it
// just produced.
const DIST_ARG = process.argv.find((arg) => arg.startsWith('--dist='));
const DIST = DIST_ARG
  ? resolve(DIST_ARG.slice('--dist='.length))
  : fileURLToPath(new URL('../apps/web/dist/', import.meta.url));
const REPORTED_EXTENSIONS = new Set(['.css', '.js', '.mjs', '.wasm']);
const CHECK = process.argv.includes('--check');
// 2026-08-19: raised from 500 KiB with the index entry chunk at 511,809
// bytes — 99.96% of the old budget — so that a one-line fix no longer trips
// the gate. The tripwire against runaway growth stays; the next raise should
// come with an actual split of the entry chunk, not another bump.
//
// 2026-08-22: that split happened — settings, the sharing and export dialogs,
// the inspector forms and the demo builders now load on the gesture that needs
// them — taking the entry chunk from 517,965 bytes to 395,469. The 12 KiB of
// slack borrowed above is given back rather than banked as new room to grow
// into: a budget only reports something when its edge is somewhere the code
// can actually reach.
//
// 2026-10-18: raised to 1 MiB at the maintainer's direction. First-load time
// is not the priority for this app; speed once loaded and not loading again
// are. Splitting UI out of the entry chunk to stay under a tight edge trades
// the other way: each split is a fetch the first time a tool opens, and a
// deploy mid-session can leave it pointing at a chunk that no longer exists
// (see `staleChunk.ts`). Main had grown back to within ~100 bytes of the old
// 500 KiB edge, failing the queue on 81 bytes. 1 MiB stays a tripwire for a
// runaway (an accidental large dependency, the kernel in the launcher)
// rather than a reason to split UI; the kernel WASM keeps its own policy.
//
// 2026-11-13: main was down to about 29 KiB of headroom, and feature PRs were
// spending it fast. Instead of a raise, code that only a particular gesture
// reaches now loads on it: the assembly player (View), the AI patch
// preflight, the direct-edit attempt log, the refusal reproduction export
// and the library folder sync engine. Entry chunk 1,019,300 → 994,564 bytes.
//
// 2026-11-14: raised by 8 KiB at the maintainer's direction. Main had grown
// back to 1,048,537 bytes, 39 under the edge, and naming a new project for
// its first import (lib/importProjectName, itself loaded on the import) adds
// about 580 bytes of wiring that must live in App. The tripwire stays a
// tripwire: the next raise should again come with a split.
//
// 2026-11-16: raised by 16 KiB at the maintainer's direction for F06
// configurations. Main stood at 1,059,408 bytes with exact export of any
// row (the export dialog asks the kernel what a configuration that is not
// shown writes); the Tweak link, per-instance rows and per-view rows add
// a few more KB of App wiring. Export diagnostics now loads on its gesture
// beside it. The tripwire stays a tripwire.
//
// 2026-11-17: raised by 24 KiB at the maintainer's direction for the R01,
// M06 and M12 modeling features. Main stood at 1,073,121 bytes, 31 under the
// edge; datum points and coordinate systems add about 4.8 KB of in-place tool
// and App wiring, and the rib and wrap tools follow with a few KB each. The
// remaining large entry code is the in-place tool system, which App reads
// synchronously. The tripwire stays a tripwire.
//
// 2026-11-19: raised by 24 KiB at the maintainer's direction. Main stood at
// 1,097,106 bytes, 622 under the edge, after the multi-face offset slices
// already moved their face-set ordering and reproduction recording into
// lazy modules to fit. The tripwire stays a tripwire.
//
// 2026-12-01: raised by 8 KiB at the maintainer's direction. Main stood at
// 1,122,040 bytes, 264 under the edge; keeping a dragged library card inside
// its shelf and shrinking it over a drop target (useTileReorder, which the
// start screen runs at first paint) adds about 930. The tripwire stays a
// tripwire.
//
// 2026-12-05: raised by 8 KiB at the maintainer's direction. Main stood at
// 1,129,077 bytes, 1,419 under the edge; the L21 live agent bridge's App
// wiring (the host a connected agent reaches the open workspace through,
// which reads App's state on every render) adds about 1,960. The session,
// pipe and workspace themselves load only when an agent connects. The
// tripwire stays a tripwire.
//
// 2026-12-05: raised by 8 KiB at the maintainer's direction. Main stood at
// 1,138,287 bytes, 401 under the edge; S06's sketch-start wiring (#2750),
// with its logic lazy-loaded in `sketchStart`, adds about 1.2 KB. The
// tripwire stays a tripwire.
//
// 2026-12-04: no raise. Main stood at 1,128,721 bytes, 1,775 under the edge,
// with feature PRs queued behind it. Gesture-only code now loads on its
// gesture instead: the Convert units dialog's check, commit and Convert a
// copy, the account branch of Duplicate and Branch (a device copy still
// loads nothing, so it works offline), Settings' Sign out after its guard
// and Delete cloud data, the account-copy check and restore after an
// unreadable copy, Redraw project cards and the interaction log export.
// Entry chunk 1,128,721 → 1,120,449 bytes then; on main fa78cd83c,
// 1,139,545 → 1,131,381.
//
// 2026-12-07: raised by 8 KiB at the maintainer's direction. Main stood at
// 1,146,812 bytes, 68 under the edge, after a day of severity-1 fixes that
// each added a few hundred bytes of App wiring. Three reviewed fixes waited
// on it: the startup session deadline (#2408, about 430), recovery copies
// read from recorded provenance (#2148, about 880) and the history-ordered
// stale trace (#2829, about 170). Moving gesture-only code out of the entry
// chunk to pay this back is #2861. The tripwire stays a tripwire.
//
// 2026-12-07, later: lowered by the same 8 KiB at the maintainer's direction,
// back to 1,146,880. The three fixes landed, and #2870 then moved file
// import, Library rename, Export project and the drawing assistant's Preview
// and Apply onto their gestures: entry chunk 1,146,784 → 1,137,712 bytes.
// Main stands at about 1,140,690 (Vite's rounded figure), some 6 KB under
// the edge. The riskier moves that remain are listed in #2861.
//
// 2026-12-11: raised by 8 KiB at the maintainer's direction, so the
// direct-edit release queue (about 2.3 KB of App wiring) and its long-check
// card (about 1.2 KB after the card itself loads lazily) can land. Main
// stood at 1,146,768 bytes, 112 under the edge; the two together measured
// 1,150,283; the checkpoint and offset-merge fixes beside them add a few
// hundred bytes more. Paying it back is still #2861.
//
// 2026-12-22: no raise. The UI polish took the entry chunk to 1,160,459
// bytes, 5,387 over the edge. The library drew none of the workspace's own
// frame (the top bar, the panel docks, the readout, the View rail) yet loaded
// it, so that frame and the seed of an in-place edit now load beside the
// viewport, under the opening screen that already waits for it
// (`components/WorkspaceChrome`): 1,106,463 bytes. The next thing the entry
// holds that only a workspace runs is the in-place command hook.
const DEFAULT_RAW_BUDGET = (1024 + 104) * 1024;
const APPROVED_LAZY_ASSETS = [
  {
    // 2026-11-28: 24 KiB above the default at the maintainer's direction,
    // for this chunk alone. It stood at 1,110,476 bytes on main; the boolean
    // result acceptance gate of #2461 (about 15.7 KB, run synchronously on
    // every cut) takes it to 1,126,182. The launcher entry chunk and every
    // other chunk keep the default.
    //
    // 2026-12-03: raised by 8 KiB at the maintainer's direction. The
    // geometry worker's copy stood at 1,146,252 bytes on main, 628 under the
    // edge; reusing a device-stored STEP translation (W01, #2603) adds about
    // 2.5 KB to its build loop. The tripwire stays a tripwire.
    //
    // 2026-12-05: raised by 8 KiB at the maintainer's direction. The
    // largest copy stood at 1,153,568 bytes on main, 1,504 under the edge,
    // after the I01 curve projection and M10 reference Align landed; the M11
    // multi-tool Split builder (#2729) takes it to 1,157,094. The tripwire
    // stays a tripwire.
    //
    // 2026-12-06: raised by 8 KiB at the maintainer's direction. Keeping a
    // stepped bore's shoulder when one wall is resized (M05, #2135) adds the
    // shoulder and pocket-ceiling recognition and the staged exact cuts the
    // kernel accepts there, taking the largest copy to 1,164,013 bytes, 749
    // over the edge. The tripwire stays a tripwire.
    //
    // 2026-12-21: raised by 8 KiB at the maintainer's direction. Reading
    // imported features and replaying their edits (#3330) takes the largest
    // copy to 1,177,474 bytes. Other chunk limits stay unchanged.
    //
    // 2026-12-22: raised by 16 KiB at the maintainer's direction. The
    // largest copy stood at 1,179,046 bytes on main, 602 under the edge.
    // Three reviewed fixes each pass it on their own: the pointed Loft end
    // (#3036) measured 1,180,737, the enlarged unit export (#3040) 1,179,926
    // and the oblique sphere contact (#3043) 1,179,763; together they add
    // about 3.3 KB. Other chunk limits stay unchanged.
    pattern: /^assets\/exact-[A-Za-z0-9_-]{8}\.js$/,
    maxBytes: (1024 + 144) * 1024,
    reason: 'Exact geometry adapter, loaded behind its lazy boundary'
  },
  {
    pattern: /^assets\/three-.*\.js$/,
    maxBytes: 600 * 1024,
    reason: '3D engine, loaded only for a workspace or non-empty thumbnail'
  },
  {
    pattern: /^assets\/pdf\.worker\.min-.*\.js$/,
    maxBytes: 1_300 * 1024,
    reason: 'PDF parsing worker, loaded only for PDF attachments'
  },
  {
    pattern: KERNEL_WASM_ASSET_PATTERN,
    reviewBytes: KERNEL_WASM_POLICY.rawReviewBytes,
    maxBytes: KERNEL_WASM_POLICY.rawHardBytes,
    maxGzipBytes: KERNEL_WASM_POLICY.gzipHardBytes,
    reviewBrotliBytes: KERNEL_WASM_POLICY.brotliReviewBytes,
    reason: 'Exact geometry kernel, loaded only for non-empty geometry'
  },
  {
    // 2026-11-17: raised from 4 MiB to 4.5 MiB at the maintainer's
    // direction. Remus 2026.1.147 is 4,227,738 bytes: the STEP product
    // structure reader (I02) and the exact IGES B-rep reader and writer (I06)
    // took it 32 KiB past 4 MiB. It is still fetched only around an import
    // or export, never at start-up.
    // 2026-12-15: raised from 4.5 MiB to 4.75 MiB at the maintainer's
    // direction. Remus 2db76e4 (v2026.2.17) is 4,741,243 bytes: the kernel
    // fixes it links in (remus#2377, #2380, #2383) took it 22.1 KiB past
    // 4.5 MiB.
    // 2026-12-22: raised from 4.75 MiB to 5 MiB at the maintainer's
    // direction. Remus 86c5a12 (v2026.3.41) is 5,118,078 bytes. The torus
    // band measurement (remus#2854) had already taken it past 4.75 MiB at
    // v2026.3.35; the cylinder measurement (remus#2865) and the STEP
    // face-bound limits (remus#2882) are most of the rest.
    // 2026-12-23: raised from 5 MiB to 5.5 MiB at the maintainer's
    // direction. Remus a12a519 (v2026.3.51) is 5,276,106 bytes, 32.4 KiB past
    // 5 MiB. Two thirds of the growth since v2026.3.41 came with v2026.3.50:
    // cuts through a cone's apex (remus#2927), rounds joined at cap corners
    // (remus#2948) and exact face measurement (remus#2934, #2938, #2946).
    // 2026-12-27: raised from 5.5 MiB to 6 MiB at the maintainer's
    // direction. Remus 05e5bd2 (v2026.3.62) is 6,138,260 bytes. Reading more
    // real STEP files and reporting what an import leaves out (remus#3027)
    // is 572,028 bytes of the 862,154 since v2026.3.51.
    // 2027-01-01: raised from 6 MiB to 6.5 MiB at the maintainer's
    // direction. Remus cea32ee (v2026.3.67) is 6,326,984 bytes, 35,528 over
    // the old limit. It reads a STEP solid that has a placed sketch, wire or
    // point beside it and reports what it leaves out (remus#3047).
    pattern: TRANSLATOR_WASM_ASSET_PATTERN,
    maxBytes: 6.5 * 1024 * 1024,
    reason:
      'Remus file-format translators, loaded only around an import or export'
  },
  {
    pattern: /^assets\/sqlite3-.*\.wasm$/,
    maxBytes: 1024 * 1024,
    reason: 'SQLite parser, loaded only in a one-shot Shapr3D import worker'
  },
  {
    // 1,047,287 bytes at mls-rs 0.56.0, within 1.3 kB of the default budget;
    // a version bump is a reviewed change of its own (ADR-024).
    pattern: MLS_WASM_ASSET_PATTERN,
    maxBytes: 1.5 * 1024 * 1024,
    reason:
      'MLS group-key layer, loaded only in its Worker for an encrypted project'
  }
];

function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return collect(path);
    }
    return REPORTED_EXTENSIONS.has(extname(entry.name)) ? [path] : [];
  });
}

const rows = collect(DIST)
  .map((path) => {
    const contents = readFileSync(path);
    const file = relative(DIST, path).replaceAll('\\', '/');
    if (KERNEL_WASM_ASSET_PATTERN.test(file)) {
      const measurement = measureKernelWasm(contents);
      return {
        file,
        bytes: measurement.rawBytes,
        gzipBytes: measurement.gzipBytes,
        brotliBytes: measurement.brotliBytes
      };
    }
    return {
      file,
      bytes: contents.byteLength,
      gzipBytes: gzipSync(contents).byteLength
    };
  })
  .sort(
    (left, right) =>
      right.bytes - left.bytes || left.file.localeCompare(right.file)
  );

const totals = rows.reduce(
  (sum, row) => ({
    bytes: sum.bytes + row.bytes,
    gzipBytes: sum.gzipBytes + row.gzipBytes
  }),
  { bytes: 0, gzipBytes: 0 }
);

const failures = rows.flatMap((row) => {
  if (KERNEL_WASM_ASSET_PATTERN.test(row.file)) {
    return evaluateKernelWasm({
      rawBytes: row.bytes,
      gzipBytes: row.gzipBytes,
      brotliBytes: row.brotliBytes
    }).failures.map((failure) => ({ file: row.file, ...failure }));
  }
  // A listed asset is held to its own limit even below the default (#2863).
  const failure = evaluateRawBudget(row, {
    defaultBytes: DEFAULT_RAW_BUDGET,
    approvedAssets: APPROVED_LAZY_ASSETS
  });
  return failure ? [failure] : [];
});

const warnings = rows.flatMap((row) => {
  if (!KERNEL_WASM_ASSET_PATTERN.test(row.file)) {
    return [];
  }
  return evaluateKernelWasm({
    rawBytes: row.bytes,
    gzipBytes: row.gzipBytes,
    brotliBytes: row.brotliBytes
  }).warnings.map((warning) => ({ file: row.file, ...warning }));
});

const indexHtml = readFileSync(join(DIST, 'index.html'), 'utf8');
const initialAssets = Array.from(
  indexHtml.matchAll(/(?:src|href)="\/?(assets\/[^"]+)"/g),
  (match) => match[1]
);
for (const file of initialAssets) {
  if (LAZY_ENTRY_PATTERNS.some((pattern) => pattern.test(file))) {
    failures.push({
      file,
      reason: 'Lazy workspace asset is referenced by the launcher HTML'
    });
  }
}
for (const { file, library } of launcherMarkerLeaks(
  initialAssets
    .filter((file) => extname(file) === '.js')
    .map((file) => ({
      file,
      contents: readFileSync(join(DIST, file), 'utf8')
    }))
)) {
  failures.push({
    file,
    reason: `Launcher chunk contains a lazy library: ${library}`
  });
}

// A second file means something the worker loads imports it back, which also
// blinds the browser tests that patch the worker's file (font and translator
// recovery).
const geometryWorkers = rows.filter(({ file }) =>
  /^assets\/geometryWorker-[\w-]+\.js$/.test(file)
);
if (geometryWorkers.length > 1) {
  failures.push({
    file: geometryWorkers.map(({ file }) => file).join(', '),
    reason: 'The geometry worker must be emitted as one file'
  });
}

const metadata = JSON.parse(
  readFileSync(join(DIST, 'build-meta.json'), 'utf8')
);
if (
  metadata.format !== 'openzcad-build-metadata' ||
  metadata.formatVersion !== 2 ||
  !isAppVersion(metadata.version) ||
  !/^[0-9a-f]{40}$/i.test(metadata.commit) ||
  !/^[0-9a-f]{40}$/i.test(metadata.remus?.commit)
) {
  failures.push({
    file: 'build-meta.json',
    reason: 'Build provenance is missing or malformed'
  });
}

/**
 * How close each approved large asset is to its own ceiling.
 *
 * This REPORTS and does not gate — the pass/fail decision above is untouched.
 * It exists because a budget with a hard edge and no visible approach tells
 * you nothing until the day it fails, and that day lands on whoever happens
 * to push next rather than on whoever spent the headroom. The kernel has a
 * lower review threshold so approaching the hard edge is visible first.
 *
 * Growth is NOT uniform, which is why the raw number is more useful than any
 * rate: measured across one day of pin bumps, defect-fix kernel PRs cost
 * roughly 2 KB each while feature PRs cost two orders of magnitude more. An
 * extrapolated "days remaining" from a mixed sample is misleading in both
 * directions, so none is computed here.
 *
 * An asset over its ceiling already appears in `failures`; this array is
 * about the ones that are fine today.
 */
const headroom = rows.flatMap((row) => {
  const exception = APPROVED_LAZY_ASSETS.find(({ pattern }) =>
    pattern.test(row.file)
  );
  if (!exception) {
    return [];
  }
  return [
    {
      file: row.file,
      bytes: row.bytes,
      gzipBytes: row.gzipBytes,
      ...(row.brotliBytes === undefined
        ? {}
        : { brotliBytes: row.brotliBytes }),
      ...(exception.reviewBytes === undefined
        ? {}
        : {
            reviewBytes: exception.reviewBytes,
            reviewRemainingBytes: exception.reviewBytes - row.bytes
          }),
      maxBytes: exception.maxBytes,
      remainingBytes: exception.maxBytes - row.bytes,
      usedPercent: Number(((row.bytes / exception.maxBytes) * 100).toFixed(2)),
      ...(exception.maxGzipBytes === undefined
        ? {}
        : {
            maxGzipBytes: exception.maxGzipBytes,
            gzipRemainingBytes: exception.maxGzipBytes - row.gzipBytes
          }),
      ...(exception.reviewBrotliBytes === undefined
        ? {}
        : {
            reviewBrotliBytes: exception.reviewBrotliBytes,
            brotliReviewRemainingBytes:
              exception.reviewBrotliBytes - row.brotliBytes
          })
    }
  ];
});

const report = {
  budgets: {
    defaultRawBytes: DEFAULT_RAW_BUDGET,
    approvedLazyAssets: APPROVED_LAZY_ASSETS.map(
      ({
        pattern,
        reviewBytes,
        maxBytes,
        maxGzipBytes,
        reviewBrotliBytes,
        reason
      }) => ({
        pattern: pattern.source,
        ...(reviewBytes === undefined ? {} : { reviewBytes }),
        maxBytes,
        ...(maxGzipBytes === undefined ? {} : { maxGzipBytes }),
        ...(reviewBrotliBytes === undefined ? {} : { reviewBrotliBytes }),
        reason
      })
    )
  },
  kernelMeasurementToolchain: kernelPolicyToolchain(),
  headroom,
  initialAssets,
  provenance: {
    commit: metadata.commit,
    remus: metadata.remus
  },
  rows,
  totals,
  warnings,
  failures
};
const reportJson = `${JSON.stringify(report, null, 2)}\n`;

process.stdout.write(reportJson);

if (process.env.OPENZCAD_BUNDLE_REPORT_PATH) {
  writeFileSync(process.env.OPENZCAD_BUNDLE_REPORT_PATH, reportJson);
}

function annotationEscape(value) {
  return String(value)
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

if (process.env.GITHUB_ACTIONS === 'true') {
  for (const warning of warnings) {
    process.stderr.write(
      `::warning title=Kernel WASM size review::${annotationEscape(`${warning.file}: ${warning.metric} ${warning.bytes} reached review threshold ${warning.budgetBytes}`)}\n`
    );
  }
  for (const failure of failures) {
    process.stderr.write(
      `::error title=Bundle size budget exceeded::${annotationEscape(`${failure.file}: ${failure.metric ?? 'raw bytes'} ${failure.bytes ?? 'unknown'} exceeded ${failure.budgetBytes ?? 'its policy'}`)}\n`
    );
  }
}

if (
  process.env.OPENZCAD_BUNDLE_GITHUB_SUMMARY === '1' &&
  process.env.GITHUB_STEP_SUMMARY
) {
  const kernel = headroom.find(({ file }) =>
    KERNEL_WASM_ASSET_PATTERN.test(file)
  );
  if (kernel) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Kernel WASM size\n\n| Raw | Gzip | Brotli q${KERNEL_WASM_POLICY.brotliQuality} | Raw review | Raw hard | Gzip hard |\n| ---: | ---: | ---: | ---: | ---: | ---: |\n| ${kernel.bytes} B | ${kernel.gzipBytes} B | ${kernel.brotliBytes} B | ${kernel.reviewBytes} B | ${kernel.maxBytes} B | ${kernel.maxGzipBytes} B |\n\nWarnings: ${warnings.length}; failures: ${failures.length}.\n\n`
    );
  }
}

if (CHECK && failures.length > 0) {
  process.exitCode = 1;
}
