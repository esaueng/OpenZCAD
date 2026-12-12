import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// These inputs have dedicated guards in the critical unit manifest. Unknown
// scripts and workflows still require the complete projects.
const criticalPolicyInputs = new Set([
  '.github/workflows/dependency-audit.yml',
  'scripts/dependency-audit-selection.mjs',
  'scripts/install-cargo-audit.sh'
]);

/** Only additions may avoid a complete run; malformed/removal edits fail closed. */
export function additiveUnitManifest(previous, current) {
  try {
    const before = JSON.parse(previous);
    const after = JSON.parse(current);
    let additions = 0;
    for (const value of [before, after]) {
      if (Object.keys(value).sort().join(',') !== 'root,web') return false;
      for (const project of ['root', 'web']) {
        const files = value[project];
        const pattern =
          project === 'root'
            ? /^(?:test\/|packages\/[^/]+\/src\/)[A-Za-z0-9._/-]+\.test\.ts$/
            : /^(?:src|worker)\/[A-Za-z0-9._/-]+\.test\.tsx?$/;
        if (
          !Array.isArray(files) ||
          !files.length ||
          new Set(files).size !== files.length ||
          files.some(
            (file) =>
              typeof file !== 'string' ||
              !pattern.test(file) ||
              file.split('/').includes('..')
          )
        )
          return false;
      }
    }
    for (const project of ['root', 'web']) {
      if (before[project].some((file) => !after[project].includes(file)))
        return false;
      additions += after[project].length - before[project].length;
    }
    return additions > 0;
  } catch {
    return false;
  }
}

export function changedPaths(base, cwd = process.cwd()) {
  if (!/^[0-9a-f]{40}$/.test(base ?? ''))
    throw new Error('CI selection requires an exact base commit.');
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], {
      cwd,
      stdio: 'pipe'
    });
  } catch {
    execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', base], {
      cwd,
      stdio: 'inherit'
    });
  }
  return execFileSync(
    'git',
    ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD'],
    {
      cwd,
      encoding: 'utf8'
    }
  )
    .split('\0')
    .filter(Boolean);
}

export function selectCI(
  paths,
  {
    event = 'pull_request',
    labels = [],
    deleted = false,
    deletedPaths,
    manifestAdditions = false
  } = {}
) {
  const broad =
    /^(?:\.github\/|scripts\/|test\/support\/|test\/setup|test\/unit-global|test\/unit-ci-files|test\/e2e\/fixtures\/|test\/parity\/|packages\/(?:crypto|mls)\/|packages\/kernel-adapter\/package\.json$|(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|vitest.*|playwright.*|tsconfig.*|eslint.*|turbo\.json)$)|(?:^|\/)package\.json$/;
  const known =
    /^(?:apps\/web\/(?:src|worker)\/|packages\/[^/]+\/src\/|test\/|docs\/|public\/)|\.(?:md|css|svg|png|jpg|webp)$/;
  const docMarkdown = /^docs\/.*\.md$/;
  const deletedList = Array.isArray(deletedPaths)
    ? deletedPaths
    : deleted
      ? paths
      : [];
  // Folding roadmap evidence deletes docs/**/*.md files; keep non-doc deletions
  // fail-closed while avoiding full-suite runs for documentation cleanup.
  const hasNonDocDeletion = deletedList.some((p) => !docMarkdown.test(p));
  const explicitFull =
    event === 'schedule' ||
    event === 'workflow_dispatch' ||
    labels.includes('ci:full');
  // Queue candidates run the complete unit projects: affected-file
  // discovery follows imports only, so a test that reads a source file as
  // text is invisible to it, and a gap in pull-request selection must not
  // reach main (#2822). Browser coverage for the queue is unchanged.
  const unitFull =
    explicitFull ||
    event === 'merge_group' ||
    labels.includes('kernel-bump') ||
    hasNonDocDeletion ||
    !paths.length ||
    paths.some((p) => {
      if (p === 'test/unit-ci-files.json' && manifestAdditions) return false;
      if (criticalPolicyInputs.has(p)) return false;
      // Assets loaded through fetch/readFile are outside Vitest's import graph.
      if (/^packages\/[^/]+\/src\//.test(p) && !/\.tsx?$/.test(p)) return true;
      return broad.test(p) || !known.test(p);
    });
  // Extended browser coverage has its own qualification lane. Removing a
  // browser regression still requires the full remaining matrix.
  const browserFull =
    explicitFull ||
    (deletedList.length > 0 &&
      paths.some((p) => p.startsWith('test/e2e/') && p.endsWith('.spec.ts')));
  return {
    unit: unitFull ? 'full' : 'smoke',
    e2e: browserFull ? 'full' : 'smoke'
  };
}

const seal2Directories = [
  'tools/seal2-check/',
  'apps/desktop/device-keys/',
  'packages/crypto/'
];
const seal2Files = new Set([
  'apps/web/worker/e2eePqAccountKeys.ts',
  'test/seal2-interop.test.ts',
  'docs/adrs/ADR-024-end-to-end-encrypted-projects.md',
  '.github/workflows/ci.yml',
  '.github/workflows/checks.yml',
  'scripts/ci-selection.mjs',
  'package.json',
  'pnpm-lock.yaml'
]);

// Missing comparison history must still run the native readers.
export function selectSeal2(paths) {
  return (
    paths.length === 0 ||
    paths.some(
      (path) =>
        seal2Files.has(path) ||
        seal2Directories.some((directory) => path.startsWith(directory))
    )
  );
}

export function changedBrowserSpecs(base, all, cwd = process.cwd()) {
  if (!base) return [];
  return browserSpecsFromChanges(changedPaths(base, cwd), all);
}

export function browserSpecsFromChanges(paths, all) {
  const changed = paths.filter(
    (p) => p.startsWith('test/e2e/') && p.endsWith('.spec.ts')
  );
  const names = changed.map((p) => p.slice('test/e2e/'.length));
  for (const name of names) {
    if (!all.includes(name))
      throw new Error(`Changed browser spec is missing: ${name}`);
  }
  return names;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  let base = event.pull_request?.base.sha ?? event.merge_group?.base_sha;
  let paths = [];
  let unavailable = false;
  if (base) {
    try {
      paths = changedPaths(base);
    } catch {
      unavailable = true;
      base = undefined;
      process.stderr.write(
        'CI change inventory unavailable; run complete projects.\n'
      );
    }
  }
  let manifestAdditions = false;
  if (base && paths.includes('test/unit-ci-files.json')) {
    try {
      manifestAdditions = additiveUnitManifest(
        execFileSync('git', ['show', `${base}:test/unit-ci-files.json`], {
          encoding: 'utf8'
        }),
        readFileSync('test/unit-ci-files.json', 'utf8')
      );
    } catch {
      // A missing baseline must never authorize a narrower selection.
    }
  }
  const deletedPaths = paths.filter((p) => !existsSync(p));
  const plan = unavailable
    ? { unit: 'full', e2e: 'full' }
    : selectCI(paths, {
        event: process.env.GITHUB_EVENT_NAME,
        labels: event.pull_request?.labels?.map((l) => l.name) ?? [],
        deleted: deletedPaths.length > 0,
        deletedPaths,
        manifestAdditions
      });
  // A helper can affect any tagged journey. Only spec edits can be added
  // individually to a focused run. Compute this inventory once for all shards.
  const browserInputs = paths.filter((path) => path.startsWith('test/e2e/'));
  // Browser fixtures also import shared harnesses from the wider test tree.
  const shared = paths.some(
    (path) =>
      path.startsWith('test/') &&
      !/^test\/e2e\/.*\.spec\.ts$/.test(path) &&
      !/\.test\.tsx?$/.test(path)
  );
  const changed =
    plan.e2e === 'full'
      ? []
      : browserInputs.filter((path) => path.endsWith('.spec.ts'));
  const output = `base=${base ?? ''}\nunit=${plan.unit}\ne2e=${plan.e2e}\nseal2=${selectSeal2(paths)}\nshared=${shared}\nbrowser_paths=${JSON.stringify(changed)}\n`;
  process.stdout.write(output);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, output);
}
