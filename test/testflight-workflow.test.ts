import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// TestFlight builds sign in to zcad.app, which serves `stable`, so the
// workflow ships only stable's current tip, and the release script exports
// only once zcad.app serves that commit. These tests run both guards,
// verbatim, against scratch repositories.

const WORKFLOW = readFileSync('.github/workflows/testflight.yml', 'utf8');
const GUARD = "Require stable's current tip";

/** The dedented `run: |` scripts of every step called `name`. */
function stepScripts(name: string): string[] {
  const lines = WORKFLOW.split('\n');
  const scripts: string[] = [];
  lines.forEach((line, start) => {
    if (line.trim() !== `- name: ${name}`) return;
    const run = lines.findIndex(
      (candidate, index) => index > start && candidate.trim() === 'run: |'
    );
    const runIndent = lines[run]!.search(/\S/);
    const body: string[] = [];
    for (const bodyLine of lines.slice(run + 1)) {
      if (bodyLine.trim() !== '' && bodyLine.search(/\S/) <= runIndent) break;
      body.push(bodyLine);
    }
    const indent = Math.min(
      ...body.filter((text) => text.trim()).map((text) => text.search(/\S/))
    );
    scripts.push(body.map((text) => text.slice(indent)).join('\n'));
  });
  return scripts;
}

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** An origin with main two commits ahead of stable, and a clone of it. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'testflight-wf-'));
  dirs.push(dir);
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, ...args], {
      env: gitEnv,
      encoding: 'utf8'
    }).trim();
  execFileSync('git', ['init', '--quiet', '--bare', origin], { env: gitEnv });
  execFileSync('git', ['clone', '--quiet', origin, work], {
    env: gitEnv,
    stdio: 'ignore'
  });
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'one');
  const stable = git(work, 'rev-parse', 'HEAD');
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'two');
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'three');
  const main = git(work, 'rev-parse', 'HEAD');
  git(
    work,
    'push',
    '--quiet',
    'origin',
    `${main}:refs/heads/main`,
    `${stable}:refs/heads/stable`
  );
  return { origin, work, stable, main, git };
}

function guard(cwd: string, ref: string) {
  return spawnSync('bash', ['-e', '-c', stepScripts(GUARD)[0]!], {
    cwd,
    env: { ...gitEnv, GITHUB_REF: ref },
    encoding: 'utf8'
  });
}

/** The release script's pre-export guard, from its `if` to the closing `fi`. */
function exportGuard(): string {
  const lines = readFileSync('scripts/testflight-ios.sh', 'utf8').split('\n');
  const start = lines.indexOf('if [ "${REQUIRE_STABLE_TIP:-0}" = 1 ]; then');
  expect(start, 'export guard').toBeGreaterThan(-1);
  const end = lines.indexOf('fi', start);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start, end + 1).join('\n');
}

/** A directory holding a `curl` that runs `command`, then serves the file URL. */
function fakeCurl(cwd: string, command: string): string {
  const bin = join(cwd, '..', 'bin');
  mkdirSync(bin, { recursive: true });
  const curl = join(bin, 'curl');
  writeFileSync(
    curl,
    `#!/bin/sh\n${command}\nfor arg; do url="$arg"; done\ncat "\${url#file://}"\n`
  );
  chmodSync(curl, 0o755);
  return bin;
}

/** Runs the export guard with zcad.app reporting `served` (or nothing). */
function exportCheck(
  cwd: string,
  served: string | null,
  duringLookup?: string
) {
  const meta = join(cwd, '..', 'build-meta.json');
  if (served === null) rmSync(meta, { force: true });
  else writeFileSync(meta, JSON.stringify({ commit: served }));
  return spawnSync('bash', ['-c', `set -euo pipefail\n${exportGuard()}`], {
    cwd,
    env: {
      ...gitEnv,
      // A stand-in curl runs `duringLookup` while the request is in flight.
      PATH: duringLookup
        ? `${fakeCurl(cwd, duringLookup)}:${process.env.PATH}`
        : process.env.PATH,
      REQUIRE_STABLE_TIP: '1',
      PRODUCTION_BUILD_META_URL: `file://${meta}`
    },
    encoding: 'utf8'
  });
}

describe('TestFlight workflow', () => {
  it('guards both jobs with the same stable-tip check, and never main', () => {
    const scripts = stepScripts(GUARD);
    expect(scripts).toHaveLength(2);
    expect(scripts[1]).toBe(scripts[0]);
    expect(WORKFLOW).not.toMatch(/refs\/heads\/main|REQUIRE_MAIN_TIP/);
    expect(WORKFLOW).toContain("REQUIRE_STABLE_TIP: '1'");
    const release = readFileSync('scripts/testflight-ios.sh', 'utf8');
    expect(release).toContain('if [ "${REQUIRE_STABLE_TIP:-0}" = 1 ]; then');
    expect(release).toContain(
      `git ls-remote origin refs/heads/stable | awk '$2 == "refs/heads/stable" { print $1 }'`
    );
    expect(release).not.toMatch(/refs\/heads\/main|REQUIRE_MAIN_TIP/);
  });

  it("passes on stable's current tip", () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    const result = guard(repo.work, 'refs/heads/stable');
    expect(result.stderr + result.stdout).toBe('');
    expect(result.status).toBe(0);
  });

  it('refuses a run on main, even at a commit stable also points to', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    const result = guard(repo.work, 'refs/heads/main');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('Run the workflow on the stable branch');
  });

  it("refuses main's tip and an older stable commit", () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.main);
    expect(guard(repo.work, 'refs/heads/stable').status).not.toBe(0);

    // stable promoted past the checked-out commit (a re-run of an older run).
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    repo.git(
      repo.work,
      'push',
      '--quiet',
      'origin',
      `${repo.main}:refs/heads/stable`
    );
    const result = guard(repo.work, 'refs/heads/stable');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(`not stable's current tip (${repo.main})`);
  });

  it('refuses when origin has no stable branch, ignoring refs that only end in its name', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    repo.git(repo.origin, 'update-ref', '-d', 'refs/heads/stable');
    // `ls-remote origin refs/heads/stable` also lists this ref.
    repo.git(
      repo.origin,
      'update-ref',
      'refs/heads/x/refs/heads/stable',
      repo.stable
    );
    const result = guard(repo.work, 'refs/heads/stable');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("not stable's current tip (unknown)");
  });
  it('exports only when stable still points at HEAD and zcad.app serves it', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    const ok = exportCheck(repo.work, repo.stable);
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);

    // The stable deploy is still running (or failed): production is behind.
    const behind = exportCheck(repo.work, repo.main);
    expect(behind.status).not.toBe(0);
    expect(behind.stderr).toContain(
      `zcad.app serves "${repo.main}", not ${repo.stable}`
    );

    // Production unreachable or reporting no commit.
    const unknown = exportCheck(repo.work, null);
    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain('zcad.app serves an unknown commit');
  });

  it('refuses to export after stable is promoted during the build', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    repo.git(
      repo.work,
      'push',
      '--quiet',
      'origin',
      `${repo.main}:refs/heads/stable`
    );
    const result = exportCheck(repo.work, repo.stable);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      `stable moved to ${repo.main} during the build`
    );
  });
  it('refuses to export when stable is promoted during the production lookup', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    const result = exportCheck(
      repo.work,
      repo.stable,
      `git push --quiet origin ${repo.main}:refs/heads/stable`
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      `stable moved to ${repo.main} during the build`
    );
  });

  it('refuses a served commit that only matches once a trailing newline is dropped', () => {
    const repo = scratch();
    repo.git(repo.work, 'checkout', '--quiet', repo.stable);
    const result = exportCheck(repo.work, `${repo.stable}\n`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('zcad.app serves');
  });
});
