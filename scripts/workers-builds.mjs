#!/usr/bin/env node
/**
 * Workers Builds watch paths for the beta Worker. See docs/previews.md for
 * the dashboard settings and the retired branch build command.
 *
 *   node scripts/workers-builds.mjs watch-paths
 *     Print the include and exclude lists as JSON for the dashboard or API.
 */
import console from 'node:console';
import process from 'node:process';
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
export const WATCH_PATH_BYPASS = Object.freeze({
  maxFiles: 3000,
  maxCommits: 20
});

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
export function pushTriggersBuild(
  files,
  { commits = 1, rules = BUILD_WATCH_PATHS } = {}
) {
  if (
    files.length === 0 ||
    files.length >= WATCH_PATH_BYPASS.maxFiles ||
    commits >= WATCH_PATH_BYPASS.maxCommits
  ) {
    return true;
  }
  return files.some((path) => pathTriggersBuild(path, rules));
}

function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === 'watch-paths' && rest.length === 0) {
    process.stdout.write(`${JSON.stringify(BUILD_WATCH_PATHS, null, 2)}\n`);
    return 0;
  }
  if (mode === 'preview' && rest[0] === '--') {
    // Compatibility for older dashboard commands, while the owner disables
    // the trigger. The dashboard must also stop calling branch code directly.
    process.stdout.write('Worker Preview branch builds are disabled.\n');
    return 0;
  }
  throw new Error('Usage: workers-builds.mjs watch-paths');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
