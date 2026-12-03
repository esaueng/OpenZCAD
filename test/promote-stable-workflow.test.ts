import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// The Promote stable workflow's `promote` job holds the production deploy
// key. It must run no repository code, so its checks live as inline shell in
// the workflow. These tests keep that job's shape and run its two steps,
// verbatim, against scratch repositories.

const WORKFLOW = readFileSync('.github/workflows/promote-stable.yml', 'utf8');

/** The text of a top-level job, from its key to the next job or the end. */
function job(name: string): string {
  const lines = WORKFLOW.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end]!)) end += 1;
  return lines.slice(start, end).join('\n');
}

/** The dedented `run: |` script of the step called `name`. */
function stepScript(name: string): string {
  const lines = WORKFLOW.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  expect(start, `step ${name}`).toBeGreaterThan(-1);
  const run = lines.findIndex(
    (line, index) => index > start && line.trim() === 'run: |'
  );
  const runIndent = lines[run]!.search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= runIndent) break;
    body.push(line);
  }
  const indent = Math.min(
    ...body.filter((line) => line.trim()).map((line) => line.search(/\S/))
  );
  return body.map((line) => line.slice(indent)).join('\n');
}

describe('Promote stable workflow: the privileged job', () => {
  const plan = job('plan');
  const promote = job('promote');

  it('runs from main, daily or by hand, never on untrusted events', () => {
    expect(WORKFLOW).toMatch(
      /^on:\n {2}schedule:\n {4}# .*\n {4}- cron: '0 10 \* \* \*'\n {2}workflow_dispatch:/m
    );
    expect(WORKFLOW).not.toMatch(
      /^ {2}(push|pull_request\w*|workflow_run|repository_dispatch|issue_comment):/m
    );
    expect(plan).toContain('if [[ "$REF" != refs/heads/main ]]');
    // Run the workflow code the run started at, not main as it is later.
    expect(plan).toContain('ref: ${{ github.sha }}');
    // Inputs reach the shell through env, never interpolated into a script.
    const inputLines = WORKFLOW.split('\n').filter((line) =>
      line.includes('${{ inputs.')
    );
    expect(inputLines.length).toBeGreaterThan(0);
    for (const line of inputLines) {
      expect(line).toMatch(
        /^\s+([A-Z_]+: \$\{\{ inputs\.\w+ \}\}|if: \$\{\{ !inputs\.dry_run \}\})$/
      );
    }
    expect(WORKFLOW).toMatch(/^permissions:\n {2}contents: read$/m);
  });

  it('keeps the key in the environment job, which runs no repository code', () => {
    expect(promote).toContain('needs: plan');
    expect(promote).toContain('environment: stable-release');
    // The pre-split environment may still hold the exposed key, and reruns
    // of pre-split runs still read it.
    expect(WORKFLOW).not.toContain('environment: stable-promotion');
    expect(promote).toContain('permissions: {}');
    // No action at all: no checkout, no setup, nothing fetched to run.
    expect(promote).not.toMatch(/^\s+(- )?uses:/m);
    expect(promote).not.toMatch(
      /\b(node|pnpm|npm|npx|yarn|corepack|bash|sh|python3?|make|source)\s|scripts\/|\.\/|actions\/checkout|setup-node/
    );
    // It never checks out a work tree or keeps a credential in git config.
    expect(promote).toContain('git init --quiet --bare --template= "$WORK"');
    expect(promote).not.toMatch(
      /extraheader|credential\.|insteadOf|--force|\+\$SHA|:\+/
    );
    // The secret appears once, in the push step, and nowhere else.
    expect(WORKFLOW.match(/secrets\./g)).toEqual(['secrets.']);
    expect(stepScript('Push stable')).not.toContain('secrets.');
    const pushStep = promote.slice(promote.indexOf('- name: Push stable'));
    expect(pushStep).toContain(
      'DEPLOY_KEY: ${{ secrets.STABLE_PROMOTION_DEPLOY_KEY }}'
    );
    expect(pushStep).toContain(
      "if: ${{ steps.verify.outputs.push == 'true' }}"
    );
    // Verification precedes the push, in the same job.
    expect(promote.indexOf('- name: Verify the target')).toBeLessThan(
      promote.indexOf('- name: Push stable')
    );
    const verify = stepScript('Verify the target');
    expect(verify).toContain(
      'git merge-base --is-ancestor "$sha" refs/promote/main'
    );
    expect(verify).toContain(
      '! git merge-base --is-ancestor "$current" "$sha"'
    );
    expect(verify).toContain('if [[ "$sha" != "$PLANNED" ]]');
    // The default target is the commit the run started at, not repo output.
    expect(promote).toContain('DEFAULT_SHA: ${{ github.sha }}');
  });

  it('gives the plan job no secret and no persisted token', () => {
    expect(plan).not.toContain('secrets.');
    expect(plan).not.toContain('environment:');
    expect(plan).toContain('persist-credentials: false');
    expect(plan).not.toMatch(/ssh-key|contents: write|id-token/);
    expect(plan).toContain('node scripts/promote-stable.mjs');
  });

  it('pins every action by full commit SHA', () => {
    const uses = [...WORKFLOW.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map(
      (match) => match[1]!
    );
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe('Promote stable workflow: verify and push, run against scratch repositories', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null'
  };

  /**
   * A bare "origin": main = base -> approved -> newer, stable = base, and a
   * side commit off base that never reached main.
   */
  function scratch() {
    const dir = mkdtempSync(join(tmpdir(), 'promote-stable-wf-'));
    dirs.push(dir);
    const origin = join(dir, 'origin.git');
    // Plumbing only: commit-tree and update-ref run no hooks.
    const run = (args: string[]) =>
      execFileSync('git', ['-C', origin, ...args], {
        env: gitEnv,
        encoding: 'utf8'
      }).trim();
    execFileSync('git', ['init', '--quiet', '--bare', origin], { env: gitEnv });
    const tree = run(['mktree']);
    const base = run(['commit-tree', tree, '-m', 'base']);
    const approved = run(['commit-tree', tree, '-p', base, '-m', 'approved']);
    const newer = run(['commit-tree', tree, '-p', approved, '-m', 'newer']);
    const side = run(['commit-tree', tree, '-p', base, '-m', 'side']);
    run(['update-ref', 'refs/heads/main', newer]);
    run(['update-ref', 'refs/heads/stable', base]);
    run(['update-ref', 'refs/heads/side', side]);
    return { dir, origin, run, base, approved, newer, side };
  }

  function promoteTo(
    repo: ReturnType<typeof scratch>,
    {
      requested = '',
      planned = '',
      defaultSha = repo.newer,
      deployKey = 'not a key: a local origin needs none'
    } = {}
  ) {
    const output = join(repo.dir, `output-${Math.random()}`);
    const summary = join(repo.dir, 'summary');
    writeFileSync(output, '');
    const work = join(repo.dir, 'work.git');
    const env = {
      ...gitEnv,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      ORIGIN: repo.origin,
      REQUESTED: requested,
      DEFAULT_SHA: defaultSha,
      PLANNED: planned,
      WORK: work
    };
    const verify = spawnSync('bash', ['-c', stepScript('Verify the target')], {
      env,
      encoding: 'utf8'
    });
    const outputs = Object.fromEntries(
      readFileSync(output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('=') as [string, string])
    );
    let pushed: ReturnType<typeof spawnSync> | undefined;
    if (verify.status === 0 && outputs.push === 'true') {
      pushed = spawnSync('bash', ['-c', stepScript('Push stable')], {
        env: {
          ...env,
          DEPLOY_KEY: deployKey,
          PUSH_URL: repo.origin,
          SHA: outputs.sha,
          SSH_DIR: join(repo.dir, 'ssh')
        },
        encoding: 'utf8'
      });
    }
    return {
      verify,
      outputs,
      pushed,
      stable: repo.run(['rev-parse', 'refs/heads/stable'])
    };
  }

  it('fast-forwards stable to the main the run started at', () => {
    const repo = scratch();
    const result = promoteTo(repo, { planned: repo.newer });
    expect(result.verify.status, result.verify.stdout).toBe(0);
    expect(result.outputs).toEqual({ sha: repo.newer, push: 'true' });
    expect(result.pushed?.status, String(result.pushed?.stderr)).toBe(0);
    expect(result.stable).toBe(repo.newer);
    // The key file is gone once the push step ends.
    expect(() => readFileSync(join(repo.dir, 'ssh', 'key'), 'utf8')).toThrow();
  });

  it('fast-forwards to a named short SHA on main', () => {
    const repo = scratch();
    const result = promoteTo(repo, {
      requested: repo.approved.slice(0, 10).toUpperCase(),
      planned: repo.approved
    });
    expect(result.verify.status, result.verify.stdout).toBe(0);
    expect(result.stable).toBe(repo.approved);
  });

  it('refuses a commit that is not on main', () => {
    const repo = scratch();
    const result = promoteTo(repo, {
      requested: repo.side,
      planned: repo.side
    });
    // Only main and stable are fetched, so a branch-only commit is unknown.
    expect(result.verify.status).toBe(1);
    expect(result.verify.stdout).toContain('is not a commit on main');
    expect(result.pushed).toBeUndefined();
    expect(result.stable).toBe(repo.base);

    // A commit the job does hold (stable's) but main does not contain.
    repo.run(['update-ref', 'refs/heads/stable', repo.side]);
    const offMain = promoteTo(repo, {
      requested: repo.side.slice(0, 7),
      planned: repo.side
    });
    expect(offMain.verify.status).toBe(1);
    expect(offMain.verify.stdout).toContain('is not on main');
    expect(offMain.stable).toBe(repo.side);
  });

  it('refuses anything but a fast-forward of stable', () => {
    const repo = scratch();
    // stable has moved past the requested commit's line.
    repo.run(['update-ref', 'refs/heads/stable', repo.side]);
    repo.run(['update-ref', 'refs/heads/main', repo.newer]);
    const result = promoteTo(repo, {
      requested: repo.approved,
      planned: repo.approved
    });
    expect(result.verify.status).toBe(1);
    expect(result.verify.stdout).toContain('only fast-forwards');
    expect(result.stable).toBe(repo.side);
  });

  it('refuses a rollback to an older commit on main', () => {
    const repo = scratch();
    repo.run(['update-ref', 'refs/heads/stable', repo.newer]);
    const result = promoteTo(repo, {
      requested: repo.approved,
      planned: repo.approved
    });
    expect(result.verify.status).toBe(1);
    expect(result.verify.stdout).toContain('only fast-forwards');
    expect(result.stable).toBe(repo.newer);
  });

  it('refuses when the plan job resolved a different commit', () => {
    const repo = scratch();
    const result = promoteTo(repo, { planned: repo.approved });
    expect(result.verify.status).toBe(1);
    expect(result.verify.stdout).toContain('refusing');
    const empty = promoteTo(repo, { planned: '' });
    expect(empty.verify.status).toBe(1);
    expect(repo.run(['rev-parse', 'refs/heads/stable'])).toBe(repo.base);
  });

  it('takes a commit SHA, never a ref or an option', () => {
    const repo = scratch();
    repo.run(['update-ref', 'refs/tags/release', repo.side]);
    for (const requested of [
      'main',
      'refs/heads/side',
      'release',
      '--upload-pack=x',
      'abc',
      `${repo.newer}^`
    ]) {
      const result = promoteTo(repo, { requested, planned: repo.newer });
      expect(result.verify.status, requested).toBe(1);
      expect(result.verify.stdout).toContain('is not a commit SHA');
    }
    expect(repo.run(['rev-parse', 'refs/heads/stable'])).toBe(repo.base);
  });

  it('ignores a tag named like the requested short SHA', () => {
    const repo = scratch();
    const short = repo.approved.slice(0, 12);
    // A tag called like the approved short SHA, pointing off main.
    repo.run(['update-ref', `refs/tags/${short}`, repo.side]);
    const result = promoteTo(repo, {
      requested: short,
      planned: repo.approved
    });
    expect(result.verify.status, result.verify.stdout).toBe(0);
    expect(result.stable).toBe(repo.approved);
  });

  it('pushes nothing when stable is already there', () => {
    const repo = scratch();
    repo.run(['update-ref', 'refs/heads/stable', repo.newer]);
    const result = promoteTo(repo, { planned: repo.newer });
    expect(result.verify.status).toBe(0);
    expect(result.outputs.push).toBe('false');
    expect(result.pushed).toBeUndefined();
  });

  it('creates stable on the first promotion', () => {
    const repo = scratch();
    repo.run(['update-ref', '-d', 'refs/heads/stable']);
    const result = promoteTo(repo, { planned: repo.newer });
    expect(result.verify.status, result.verify.stdout).toBe(0);
    expect(result.stable).toBe(repo.newer);
  });

  it('creates stable when only a ref ending in refs/heads/stable exists', () => {
    const repo = scratch();
    repo.run(['update-ref', '-d', 'refs/heads/stable']);
    repo.run(['update-ref', 'refs/heads/x/refs/heads/stable', repo.side]);
    const result = promoteTo(repo, { planned: repo.newer });
    expect(result.verify.status, result.verify.stderr).toBe(0);
    expect(result.stable).toBe(repo.newer);
  });

  it('still sees stable among thousands of refs ending in refs/heads/stable', () => {
    const repo = scratch();
    repo.run(['update-ref', 'refs/heads/stable', repo.newer]);
    // Enough ls-remote output that a pipeline with an early-exiting grep
    // could SIGPIPE and treat stable as missing.
    const lines = Array.from(
      { length: 3000 },
      (_, index) => `create refs/heads/z${index}/refs/heads/stable ${repo.side}`
    ).join('\n');
    execFileSync('git', ['-C', repo.origin, 'update-ref', '--stdin'], {
      env: gitEnv,
      input: `${lines}\n`
    });
    const result = promoteTo(repo, { planned: repo.newer });
    expect(result.verify.status, result.verify.stdout).toBe(0);
    expect(result.outputs).toEqual({ sha: repo.newer, push: 'false' });
    expect(result.pushed).toBeUndefined();
  });

  it('refuses to push with an empty deploy key', () => {
    const repo = scratch();
    const result = promoteTo(repo, { planned: repo.newer, deployKey: '' });
    expect(result.verify.status).toBe(0);
    expect(result.pushed?.status).toBe(1);
    expect(String(result.pushed?.stdout)).toContain(
      'No STABLE_PROMOTION_DEPLOY_KEY'
    );
    expect(result.stable).toBe(repo.base);
  });

  it('stops on an unreadable origin rather than treating stable as new', () => {
    const repo = scratch();
    const result = promoteTo(
      { ...repo, origin: join(repo.dir, 'missing.git') },
      { planned: repo.newer }
    );
    expect(result.verify.status).not.toBe(0);
    expect(result.pushed).toBeUndefined();
  });
});
