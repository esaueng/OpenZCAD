#!/usr/bin/env node
/**
 * Workers Builds policy for `openzcad-beta`: which pushes build at all (build
 * watch paths) and which branch pushes publish a Preview (the commit trailer
 * gate). The dashboard settings are copied from here; `docs/previews.md`
 * says where each one goes.
 *
 *   node scripts/workers-builds.mjs watch-paths
 *     Print the include and exclude lists as JSON for the dashboard or API.
 *
 *   node scripts/workers-builds.mjs preview -- '<command>'
 *     The Preview command. Runs <command>, one quoted argument, through the
 *     shell only when the
 *     pushed head commit carries a `Preview: yes` trailer; otherwise it says
 *     so and exits 0 before anything is installed or built.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * Cloudflare evaluates every file of a push: excludes drop a file first, then
 * a remaining file that matches an include starts a build. A wildcard sits at
 * the start or end of a rule and matches any characters, '/' included.
 *
 * Exclude only what no Vite build or Worker deploy reads. The web build also
 * reads outside apps/web (packages, scripts/app-version.mjs, the lockfile,
 * remus-checksums.json, patches, the root Wrangler and TypeScript configs),
 * so everything not listed here still builds.
 *
 * apps/desktop is excluded around its version manifests: every Vite build
 * refuses a version copy that disagrees with the root (scripts/app-version.mjs
 * APP_VERSION_FILES), so a change to one must still build. An exclude cannot
 * be re-included, hence the list of desktop subpaths instead of one rule.
 */
export const BUILD_WATCH_PATHS = Object.freeze({
  include: Object.freeze(['*']),
  exclude: Object.freeze([
    'docs/*',
    'apps/desktop/device-keys/*',
    'apps/desktop/e2e/*',
    'apps/desktop/glib-regression/*',
    'apps/desktop/src-tauri/build.rs',
    'apps/desktop/src-tauri/capabilities/*',
    'apps/desktop/src-tauri/icons/*',
    'apps/desktop/src-tauri/src/*',
    'apps/desktop/src-tauri/tauri.e2e.conf.json',
    'apps/desktop/src-tauri/vendor/*',
    'test/*',
    'spikes/*',
    'samples/*',
    '.github/*',
    '*.test.ts',
    '*.test.tsx',
    '*.spec.ts',
    'playwright*',
    'vitest*',
    'apps/web/vitest.config.ts',
    'apps/web/vitest.full.config.ts',
    'eslint.config.mjs',
    'AGENTS.md',
    'CLAUDE.md',
    'CONTRIBUTING.md',
    'PLAN.md',
    'README.md',
    'ROADMAP.md',
    'SECURITY.md',
    'TODO.md',
    'architecture.md',
    'design-qa.md'
  ])
});

/** Cloudflare always builds a push with no files, 3000+ files or 20+ commits. */
export const WATCH_PATH_BYPASS = Object.freeze({ maxFiles: 3000, maxCommits: 20 });

/** The trailer that asks a branch push for a Preview, and the values that count. */
export const PREVIEW_TRAILER = 'Preview';
const PREVIEW_YES = new Set(['yes', 'true', '1', 'build']);

export function matchesWatchPath(rule, path) {
  if (rule === '*') return true;
  const start = rule.startsWith('*');
  const end = rule.endsWith('*');
  const core = rule.slice(start ? 1 : 0, end ? -1 : undefined);
  if (start && end) return path.includes(core);
  if (start) return path.endsWith(core);
  if (end) return path.startsWith(core);
  return path === core;
}

/** Whether one file, on its own, would start a build. */
export function pathTriggersBuild(path, rules = BUILD_WATCH_PATHS) {
  return (
    !rules.exclude.some((rule) => matchesWatchPath(rule, path)) &&
    rules.include.some((rule) => matchesWatchPath(rule, path))
  );
}

/** Whether a push of `files` across `commits` commits would start a build. */
export function pushTriggersBuild(files, { commits = 1, rules = BUILD_WATCH_PATHS } = {}) {
  if (
    files.length === 0 ||
    files.length >= WATCH_PATH_BYPASS.maxFiles ||
    commits >= WATCH_PATH_BYPASS.maxCommits
  ) {
    return true;
  }
  return files.some((path) => pathTriggersBuild(path, rules));
}

/**
 * Whether a commit message asks for a Preview. Only a trailer counts: a
 * `Preview: yes` line in the last paragraph, as `git interpret-trailers`
 * reads it, so prose that merely mentions the word does not.
 */
export function previewRequested(trailerValues) {
  return trailerValues.some((value) => PREVIEW_YES.has(value.trim().toLowerCase()));
}

function headPreviewTrailers(cwd) {
  const out = execFileSync(
    'git',
    ['log', '-1', `--format=%(trailers:key=${PREVIEW_TRAILER},valueonly,separator=%x00)`, 'HEAD'],
    { cwd, encoding: 'utf8' }
  );
  return out.split('\0').map((value) => value.trim()).filter(Boolean);
}

/**
 * The Preview command gate. Returns the exit code: the command's own when it
 * runs, 0 when the head commit did not ask for a Preview.
 */
export function runPreviewGate(command, { cwd = process.cwd(), env = process.env, log = console } = {}) {
  // One argument, run as written: joining several would re-split them as
  // shell words, and an unquoted `&&` in the Preview command would already
  // have run the build outside the gate.
  if (command.length !== 1 || !command[0].trim()) {
    throw new Error("preview needs exactly one quoted command after --, e.g. -- 'pnpm install && pnpm build'");
  }
  const branch = env.WORKERS_CI_BRANCH ?? 'this branch';
  const commit = (env.WORKERS_CI_COMMIT_SHA ?? 'HEAD').slice(0, 12);
  if (!previewRequested(headPreviewTrailers(cwd))) {
    log.log(
      `No Preview for ${branch} at ${commit}: its head commit has no "${PREVIEW_TRAILER}: yes" trailer. ` +
        'Nothing was installed or built. Push a commit with that trailer (an empty commit works) to publish one.'
    );
    return 0;
  }
  log.log(`Building the Preview for ${branch} at ${commit}: ${command[0]}`);
  const result = spawnSync(command[0], { cwd, env, shell: true, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === 'watch-paths' && rest.length === 0) {
    process.stdout.write(`${JSON.stringify(BUILD_WATCH_PATHS, null, 2)}\n`);
    return 0;
  }
  if (mode === 'preview' && rest[0] === '--') return runPreviewGate(rest.slice(1));
  throw new Error("Usage: workers-builds.mjs watch-paths | preview -- '<command>'");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
