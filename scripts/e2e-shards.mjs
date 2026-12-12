import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  browserSpecsFromChanges,
  changedBrowserSpecs
} from './ci-selection.mjs';

/**
 * Balanced Playwright shards for CI.
 *
 * Playwright's own `--shard=k/n` cuts the alphabetically ordered test list
 * into `n` equal *counts*, so a shard's wall time is decided by which file
 * names happen to sort next to each other. Here the slow specs cluster under
 * `c` and `g` (cloud-sync, command-contract, cylinder-preview, growing-holder),
 * so shard 1 of 4 ran 19.7 minutes while the others ran 6 to 8 — and that one
 * shard was the whole `ci` wall clock.
 *
 * This script instead assigns whole spec files to shards by recorded seconds
 * (longest-processing-time first, into the lightest shard), reading the
 * weights for the selected suite. Full runs assign every `*.spec.ts` once;
 * CI smoke runs assign files containing `@ci-smoke`, and Playwright filters
 * the cases by that tag. A file with no recorded weight gets
 * `DEFAULT_WEIGHT_SECONDS`. Refresh weights from the `e2e-report-*`
 * artifacts a `ci` run uploads:
 *
 *   node scripts/e2e-shards.mjs --suite smoke --update path/to/e2e-report-*.json
 *
 * Reports from several runs are welcome: each file takes its median.
 * Print the file filters for one shard (what the workflow passes to
 * `playwright test`):
 *
 *   node scripts/e2e-shards.mjs 3/7
 */

export const SPEC_DIR = 'test/e2e';
export const WEIGHTS_PATH = 'test/e2e/shard-weights.json';
export const SMOKE_WEIGHTS_PATH = 'test/e2e/smoke-shard-weights.json';
export const SMOKE_TAG = '@ci-smoke';
/** Mirrors `testMatch` in `playwright.config.ts`; the test keeps them equal. */
export const SPEC_PATTERN = /\.spec\.ts$/;
/**
 * Spec paths the filters can carry literally: Playwright reads a positional
 * argument as a regular expression and the workflow splits the script's
 * output on whitespace, so a name with a space, a bracket or another
 * metacharacter would select nothing or something else. Such a spec is
 * refused outright rather than silently left out of every shard.
 */
export const SAFE_SPEC_PATH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/**
 * Browser shards in `.github/workflows/checks.yml` (broad PR and manual runs); `test/e2e-shards.test.ts` keeps them equal. `--update`
 * previews the balance at this count.
 */
export const CI_SHARDS = 7;
/** Seconds assumed for a spec with no recorded weight. */
export const DEFAULT_WEIGHT_SECONDS = 60;

/**
 * Every spec under the directory, as `/`-separated paths relative to it,
 * sorted. Playwright collects `testDir` recursively, so a spec in a
 * subdirectory has to be found here too or no shard would ever run it.
 *
 * @returns {string[]}
 */
export function listSpecs(dir = SPEC_DIR) {
  const specs = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && SPEC_PATTERN.test(entry.name)) {
        specs.push(relative(dir, path).split(sep).join('/'));
      }
    }
  };
  visit(dir);
  return specs.sort((a, b) => a.localeCompare(b));
}

/** CI trades the extended regression matrix for explicitly tagged journeys. */
export function resolveSuite(env = process.env) {
  const probe =
    env.OZ_PERF ||
    env.OZ_CAPTURE ||
    env.OZ_LOOKDEV ||
    env.H02_SESSION_PROBE === '1';
  const suite = env.OPENZCAD_E2E_SUITE ?? (env.CI && !probe ? 'smoke' : 'full');
  if (suite !== 'smoke' && suite !== 'full') {
    throw new Error(`Unknown browser suite "${suite}"; use smoke or full.`);
  }
  return suite;
}

function changedSpecs(env, specs) {
  if (env.CI_BROWSER_PATHS === undefined)
    return changedBrowserSpecs(env.CI_BASE_SHA, specs);
  // An empty or missing job output must never silently drop regressions.
  const paths = JSON.parse(env.CI_BROWSER_PATHS);
  if (!Array.isArray(paths)) throw new Error('Invalid browser inventory.');
  const names = browserSpecsFromChanges(paths, specs);
  if (names.length !== paths.length)
    throw new Error('Invalid browser inventory.');
  return names;
}

/** Keep the runner's file filters and Playwright's smoke tag in agreement. */
export function suiteSpecs(suite, dir = SPEC_DIR, env = process.env) {
  if (suite !== 'smoke' && suite !== 'full') {
    throw new Error(`Unknown browser suite "${suite}"; use smoke or full.`);
  }
  const specs = listSpecs(dir);
  if (suite === 'full') return specs;
  const tagged = specs.filter((spec) =>
    readFileSync(join(dir, spec), 'utf8').includes(SMOKE_TAG)
  );
  let selected = tagged;
  if (env.OPENZCAD_PR_CRITICAL === 'true') {
    if (!env.CI_BASE_SHA && !env.CI_BROWSER_PATHS)
      throw new Error('Critical PR selection requires a base or inventory.');
    selected = JSON.parse(readFileSync(join(dir, 'pr-critical.json'), 'utf8'));
    if (
      !Array.isArray(selected) ||
      !selected.length ||
      new Set(selected).size !== selected.length ||
      selected.some((spec) => !tagged.includes(spec))
    )
      throw new Error('Expected unique tagged files in pr-critical.json.');
  }
  return [...new Set([...selected, ...changedSpecs(env, specs)])].sort();
}

/** Changed regression files run every case, including cases without a smoke tag. */
export function smokeGrep(env = process.env) {
  const changed = changedSpecs(env, listSpecs());
  const patterns = changed.map((name) =>
    name
      .split('/')
      .at(-1)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  return new RegExp([SMOKE_TAG, ...patterns].join('|'));
}

/** @param {string} value like `3/6` */
export function parseShard(value) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(String(value ?? ''));
  if (!match) throw new Error(`Expected a shard like 3/6, got "${value}".`);
  const shard = Number(match[1]);
  const total = Number(match[2]);
  if (shard > total) throw new Error(`Shard ${shard} exceeds total ${total}.`);
  return { shard, total };
}

/**
 * Longest-processing-time-first assignment: heaviest file into the lightest
 * shard. Ties break on name and then on shard index so the output is a pure
 * function of the inputs.
 *
 * @param {string[]} specs
 * @param {Record<string, number>} weights seconds per spec basename
 * @param {number} total
 * @returns {{ files: string[]; seconds: number }[]}
 */
export function partitionSpecs(specs, weights, total) {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`Shard total must be a positive integer, got ${total}.`);
  }
  const seconds = (spec) => {
    const weight = weights[spec];
    return typeof weight === 'number' && Number.isFinite(weight) && weight >= 0
      ? weight
      : DEFAULT_WEIGHT_SECONDS;
  };
  const ordered = [...specs].sort(
    (a, b) => seconds(b) - seconds(a) || a.localeCompare(b)
  );
  const shards = Array.from({ length: total }, () => ({
    files: [],
    seconds: 0
  }));
  for (const spec of ordered) {
    let lightest = shards[0];
    for (const shard of shards) {
      if (shard.seconds < lightest.seconds) lightest = shard;
    }
    lightest.files.push(spec);
    lightest.seconds += seconds(spec);
  }
  for (const shard of shards) shard.files.sort((a, b) => a.localeCompare(b));
  return shards;
}

/**
 * The `playwright test` file filters for one shard. Playwright treats each
 * positional argument as a case-insensitive regular expression over the
 * file path, so each filter is the escaped, end-anchored path with its
 * directory: a bare `cloud-sync.spec.ts` would also select
 * `import-cloud-sync.spec.ts`, and an unescaped `foo.spec.ts` would also
 * select a `fooXspecYts.spec.ts`.
 */
export function shardFilters(shard, total, specs, weights) {
  const unsafe = specs.filter((spec) => !SAFE_SPEC_PATH.test(spec));
  if (unsafe.length > 0) {
    throw new Error(
      `Spec paths must match ${SAFE_SPEC_PATH} to be passed to playwright test literally: ${unsafe.join(', ')}`
    );
  }
  const partition = partitionSpecs(specs, weights, total);
  return partition[shard - 1].files.map((spec) => specFilter(spec));
}

/** The regular expression Playwright should match one spec path with. */
export function specFilter(spec) {
  return `${SPEC_DIR}/${spec}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
}

/**
 * Seconds per spec file from Playwright JSON reports (`--reporter=json`),
 * summing every attempt within a report so a retried test counts what it
 * really cost. A file measured by several reports — the shards of several CI
 * runs — takes its median across them, so one slow run does not decide the
 * balance. The report names files relative to `testDir`, the same key
 * `listSpecs` uses.
 *
 * @param {unknown[]} reports parsed reports
 * @returns {Record<string, number>}
 */
export function weightsFromReports(reports) {
  const samples = {};
  let totals;
  const reportFile = (value) =>
    typeof value === 'string' ? value.split('\\').join('/') : undefined;
  const visit = (suite, inherited) => {
    if (!suite || typeof suite !== 'object') return;
    const file = reportFile(suite.file) ?? inherited;
    for (const spec of suite.specs ?? []) {
      const specFile = reportFile(spec.file) ?? file;
      if (!specFile) continue;
      for (const test of spec.tests ?? []) {
        for (const result of test.results ?? []) {
          const duration = Number(result.duration);
          if (Number.isFinite(duration)) {
            totals[specFile] = (totals[specFile] ?? 0) + duration / 1000;
          }
        }
      }
    }
    for (const child of suite.suites ?? []) visit(child, file);
  };
  for (const report of reports) {
    totals = {};
    for (const suite of report?.suites ?? []) visit(suite, undefined);
    for (const [file, seconds] of Object.entries(totals))
      (samples[file] ??= []).push(seconds);
  }
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  return Object.fromEntries(
    Object.keys(samples)
      .sort((a, b) => a.localeCompare(b))
      .map((file) => [file, Math.round(median(samples[file]))])
  );
}

/**
 * Merge fresh measurements into the checked-in weights: measured files take
 * the new value, unmeasured files keep theirs, and files no longer on disk
 * drop out so the list cannot rot.
 */
export function mergeWeights(current, measured, specs) {
  const next = {};
  for (const spec of [...specs].sort((a, b) => a.localeCompare(b))) {
    const value = measured[spec] ?? current[spec];
    if (typeof value === 'number') next[spec] = value;
  }
  return next;
}

export function readWeights(path = WEIGHTS_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Timing samples are optional; the independently discovered inventory is not. */
export function validateWeights(weights, specs, warn = console.warn) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights))
    throw new Error('Browser weights must be an object.');
  for (const [file, seconds] of Object.entries(weights)) {
    if (!specs.includes(file)) throw new Error(`Stale browser weight: ${file}`);
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0)
      throw new Error(`Invalid browser weight: ${file}`);
  }
  const missing = specs.filter((file) => !(file in weights));
  if (missing.length)
    warn(
      `Unmeasured browser specs use ${DEFAULT_WEIGHT_SECONDS}s: ${missing.join(', ')}`
    );
  return weights;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const suiteIndex = args.indexOf('--suite');
  const suite = resolveSuite(
    suiteIndex < 0
      ? process.env
      : { OPENZCAD_E2E_SUITE: args.splice(suiteIndex, 2)[1] ?? '' }
  );
  const weightsPath = suite === 'smoke' ? SMOKE_WEIGHTS_PATH : WEIGHTS_PATH;
  const [command, ...rest] = args;
  if (command === '--update') {
    if (rest.length === 0) {
      throw new Error('Pass at least one Playwright JSON report to --update.');
    }
    const reports = rest.map((path) => JSON.parse(readFileSync(path, 'utf8')));
    for (const report of reports) {
      // Reports before suite metadata existed are full-suite measurements.
      const reportedSuite = report?.config?.metadata?.e2eSuite ?? 'full';
      if (reportedSuite !== suite) {
        throw new Error(
          `Cannot update ${suite} weights from a ${reportedSuite} report.`
        );
      }
    }
    // Weight files describe the static suite. A PR's changed-file overlay
    // must not persist untagged regressions in the smoke manifest.
    const specs = suiteSpecs(suite, SPEC_DIR, {});
    const next = mergeWeights(
      readWeights(weightsPath),
      weightsFromReports(reports),
      specs
    );
    writeFileSync(weightsPath, `${JSON.stringify(next, null, 2)}\n`);
    for (const shard of partitionSpecs(specs, next, CI_SHARDS)) {
      console.error(`${Math.round(shard.seconds)}s ${shard.files.join(' ')}`);
    }
  } else {
    const { shard, total } = parseShard(command);
    const weights = validateWeights(
      readWeights(weightsPath),
      suiteSpecs(suite, SPEC_DIR, {})
    );
    const filters = shardFilters(shard, total, suiteSpecs(suite), weights);
    if (filters.length === 0) {
      throw new Error(`Shard ${shard}/${total} would run no spec files.`);
    }
    console.log(filters.join('\n'));
  }
}
