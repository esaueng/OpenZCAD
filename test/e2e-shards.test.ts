import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { CI_CHECKS_PATH } from './ci-workflow';
import {
  CI_SHARDS,
  DEFAULT_WEIGHT_SECONDS,
  listSpecs,
  mergeWeights,
  parseShard,
  partitionSpecs,
  readWeights,
  validateWeights,
  resolveSuite,
  shardFilters,
  SPEC_DIR,
  SPEC_PATTERN,
  smokeGrep,
  SMOKE_TAG,
  SMOKE_WEIGHTS_PATH,
  specFilter,
  suiteSpecs,
  weightsFromReports
} from '../scripts/e2e-shards.mjs';

/**
 * The CI matrix passes each shard's file list to `playwright test`, so the
 * assignment is a gate: a selected spec left out of every shard never runs,
 * and one assigned twice wastes a runner. Test both the full and smoke plans.
 * `CI_SHARDS` mirrors `.github/workflows/checks.yml`.
 */
describe('balanced e2e shards', () => {
  const specs = listSpecs();
  const weights = readWeights();

  it('matches the browser shard matrix in the CI checks', () => {
    // Broad PRs and manual runs retain the full runner count.
    expect(readFileSync(CI_CHECKS_PATH, 'utf8')).toContain(
      `shard: [${Array.from({ length: CI_SHARDS }, (_, i) => i + 1).join(', ')}]\n`
    );
  });

  it('uses smoke coverage in CI and preserves explicit full runs and probes', () => {
    expect(resolveSuite({})).toBe('full');
    expect(resolveSuite({ CI: 'true' })).toBe('smoke');
    expect(resolveSuite({ CI: 'true', OPENZCAD_E2E_SUITE: 'full' })).toBe(
      'full'
    );
    for (const env of [
      { OZ_PERF: '1' },
      { OZ_CAPTURE: '1' },
      { OZ_LOOKDEV: '1' },
      { H02_SESSION_PROBE: '1' }
    ]) {
      expect(resolveSuite({ CI: 'true', ...env })).toBe('full');
    }
    expect(() =>
      resolveSuite({ CI: 'true', OPENZCAD_E2E_SUITE: 'typo' })
    ).toThrow('Unknown browser suite');
  });

  it('runs only tagged files in smoke shards, with every file assigned once', () => {
    // This contract describes the static manifest, without a PR's changed
    // regressions. v7 also passes CI_BASE_SHA to these unit-test workers.
    const smoke = suiteSpecs('smoke', SPEC_DIR, {});
    const smokeWeights = readWeights(SMOKE_WEIGHTS_PATH);
    expect(smoke.length).toBeGreaterThan(CI_SHARDS);
    expect(smoke.length).toBeLessThan(specs.length);
    validateWeights(smokeWeights, smoke);
    expect(Object.keys(smokeWeights).sort()).toEqual(smoke);
    const plans = partitionSpecs(smoke, smokeWeights, CI_SHARDS);
    expect(plans.every((plan) => plan.files.length > 0)).toBe(true);
    expect(plans.flatMap((plan) => plan.files).sort()).toEqual(smoke);
    for (const spec of smoke) {
      expect(readFileSync(`${SPEC_DIR}/${spec}`, 'utf8')).toContain(
        `tag: '${SMOKE_TAG}'`
      );
    }
    expect(suiteSpecs('full')).toEqual(specs);
  });

  it('keeps the critical PR list tagged, balanced and limited to core journeys', () => {
    const critical = JSON.parse(
      readFileSync(join(SPEC_DIR, 'pr-critical.json'), 'utf8')
    ) as string[];
    const smoke = suiteSpecs('smoke', SPEC_DIR, {});
    expect(critical).toEqual(
      expect.arrayContaining([
        'modeling.spec.ts',
        'local-save-departure.spec.ts',
        'save-state-history.spec.ts',
        'feature-history.spec.ts',
        'cloud-sync.spec.ts',
        'encrypted-sharing.spec.ts',
        'import-formats.spec.ts',
        'export-package.spec.ts',
        'tablet-layout.spec.ts'
      ])
    );
    expect(new Set(critical).size).toBe(critical.length);
    expect(critical.filter((name) => !smoke.includes(name))).toEqual([]);
    const weights = readWeights(SMOKE_WEIGHTS_PATH);
    const plans = partitionSpecs(critical, weights, 3);
    expect(plans.flatMap((plan) => plan.files).sort()).toEqual(
      [...critical].sort()
    );
    expect(plans.every((plan) => plan.seconds > 0)).toBe(true);
    expect(critical.length).toBeLessThan(smoke.length / 3);
    expect(() =>
      suiteSpecs('smoke', SPEC_DIR, { OPENZCAD_PR_CRITICAL: 'true' })
    ).toThrow('requires a base');
  });

  it('uses the plan inventory for both shard assignment and case filtering without fetching Git history', () => {
    const env = {
      CI_BASE_SHA: 'unavailable',
      OPENZCAD_PR_CRITICAL: 'true',
      CI_BROWSER_PATHS: JSON.stringify(['test/e2e/encrypted-room.spec.ts'])
    };
    const files = suiteSpecs('smoke', SPEC_DIR, env);
    expect(files).toContain('encrypted-room.spec.ts');
    expect(smokeGrep(env).test('encrypted-room.spec.ts untagged case')).toBe(
      true
    );
    expect(smokeGrep(env).test('unrelated.spec.ts untagged case')).toBe(false);
    for (const invalid of [
      '',
      '{}',
      '["other.ts"]',
      '["test/e2e/missing.spec.ts"]'
    ])
      expect(() =>
        suiteSpecs('smoke', SPEC_DIR, { ...env, CI_BROWSER_PATHS: invalid })
      ).toThrow();
  });

  it('runs unmeasured specs exactly once and refuses stale or invalid timing entries', () => {
    const specs = ['new.spec.ts', 'known.spec.ts'];
    const warnings: string[] = [];
    const weights = validateWeights({ 'known.spec.ts': 10 }, specs, (message) =>
      warnings.push(message)
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('new.spec.ts');
    const plan = partitionSpecs(specs, weights, 2);
    expect(plan.flatMap((shard) => shard.files).sort()).toEqual(
      [...specs].sort()
    );
    expect(
      plan.find((shard) => shard.files.includes('new.spec.ts'))?.seconds
    ).toBe(DEFAULT_WEIGHT_SECONDS);
    expect(() => validateWeights({ 'deleted.spec.ts': 1 }, specs)).toThrow(
      'Stale'
    );
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => validateWeights({ 'known.spec.ts': value }, specs)).toThrow(
        'Invalid'
      );
  });

  it('adds changed untagged regressions without changing the static smoke contract', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-changed-specs-'));
    const specDir = join(dir, SPEC_DIR);
    mkdirSync(specDir, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=example-user',
          '-c',
          'user.email=example-user@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          `core.hooksPath=${join(dir, 'no-hooks')}`,
          ...args
        ],
        { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      ).trim();
    const select = (suite: string, env: Record<string, string>) => {
      // A separate process gives changedPaths a real fixture checkout without
      // changing the Vitest worker's working directory or mocking Git.
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { suiteSpecs } from ${JSON.stringify(new URL('../scripts/e2e-shards.mjs', import.meta.url).href)};
           console.log(JSON.stringify(suiteSpecs(process.argv[1], undefined, JSON.parse(process.argv[2]))));`,
          suite,
          JSON.stringify(env)
        ],
        { cwd: dir, encoding: 'utf8' }
      );
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as string[];
    };
    try {
      writeFileSync(join(specDir, 'tagged.spec.ts'), `tag: '${SMOKE_TAG}'`);
      writeFileSync(join(specDir, 'untagged.spec.ts'), '// regression');
      writeFileSync(join(specDir, 'extended.spec.ts'), `tag: '${SMOKE_TAG}'`);
      writeFileSync(
        join(specDir, 'pr-critical.json'),
        JSON.stringify(['tagged.spec.ts'])
      );
      git('init', '--quiet');
      git('add', '.');
      git('commit', '--quiet', '-m', 'Synthetic browser baseline');
      const base = git('rev-parse', 'HEAD');
      writeFileSync(
        join(specDir, 'untagged.spec.ts'),
        '// repaired regression'
      );
      writeFileSync(join(specDir, 'new.spec.ts'), '// new regression');
      git('add', '.');
      git('commit', '--quiet', '-m', 'Synthetic changed regressions');
      const env = { CI_BASE_SHA: base };
      const focused = { ...env, OPENZCAD_PR_CRITICAL: 'true' };
      expect(select('smoke', focused)).toEqual([
        'new.spec.ts',
        'tagged.spec.ts',
        'untagged.spec.ts'
      ]);
      expect(select('full', focused)).toEqual([
        'extended.spec.ts',
        'new.spec.ts',
        'tagged.spec.ts',
        'untagged.spec.ts'
      ]);
      expect(select('smoke', env)).toEqual([
        'extended.spec.ts',
        'new.spec.ts',
        'tagged.spec.ts',
        'untagged.spec.ts'
      ]);
      expect(select('smoke', {})).toEqual([
        'extended.spec.ts',
        'tagged.spec.ts'
      ]);

      rmSync(join(specDir, 'untagged.spec.ts'));
      git('add', '-u');
      git('commit', '--quiet', '-m', 'Synthetic regression deletion');
      // Deletions select the full browser project. The static contract still
      // runs in the same workers and must not try to select the deleted file.
      expect(select('full', env)).toEqual([
        'extended.spec.ts',
        'new.spec.ts',
        'tagged.spec.ts'
      ]);
      expect(select('smoke', {})).toEqual([
        'extended.spec.ts',
        'tagged.spec.ts'
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never overwrites full-suite weights with smoke measurements or vice versa', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-suite-report-'));
    try {
      for (const [target, reported] of [
        ['full', 'smoke'],
        ['smoke', 'full']
      ]) {
        const report = join(dir, `${reported}.json`);
        writeFileSync(
          report,
          JSON.stringify({
            config: { metadata: { e2eSuite: reported } },
            suites: []
          })
        );
        const result = spawnSync(
          process.execPath,
          ['scripts/e2e-shards.mjs', '--suite', target!, '--update', report],
          { encoding: 'utf8' }
        );
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(
          `Cannot update ${target} weights from a ${reported} report.`
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps smoke weight updates independent of an ambient PR comparison', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-static-weights-'));
    try {
      mkdirSync(join(dir, SPEC_DIR), { recursive: true });
      writeFileSync(
        join(dir, SPEC_DIR, 'tagged.spec.ts'),
        `tag: '${SMOKE_TAG}'`
      );
      writeFileSync(join(dir, SPEC_DIR, 'untagged.spec.ts'), '// regression');
      writeFileSync(join(dir, SMOKE_WEIGHTS_PATH), '{"tagged.spec.ts": 5}');
      const report = join(dir, 'report.json');
      writeFileSync(
        report,
        JSON.stringify({
          config: { metadata: { e2eSuite: 'smoke' } },
          suites: []
        })
      );
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL('../scripts/e2e-shards.mjs', import.meta.url)),
          '--suite',
          'smoke',
          '--update',
          report
        ],
        {
          cwd: dir,
          env: { ...process.env, CI_BASE_SHA: 'unavailable-pr-comparison' },
          encoding: 'utf8'
        }
      );
      expect(result.status, result.stderr).toBe(0);
      expect(readWeights(join(dir, SMOKE_WEIGHTS_PATH))).toEqual({
        'tagged.spec.ts': 5
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('assigns every spec file on disk to exactly one CI shard', () => {
    const assigned = Array.from({ length: CI_SHARDS }, (_, index) =>
      shardFilters(index + 1, CI_SHARDS, specs, weights)
    ).flat();
    expect(assigned.length).toBeGreaterThan(0);
    expect([...assigned].sort()).toEqual(
      specs.map((spec) => specFilter(spec)).sort()
    );
    expect(new Set(assigned).size).toBe(assigned.length);
  });

  it('emits filters Playwright resolves to one file each', () => {
    // Positional arguments become case-insensitive regular expressions over
    // the absolute path; the directory prefix keeps `cloud-sync.spec.ts` from
    // also selecting `import-cloud-sync.spec.ts`, and escaping keeps the dots
    // literal so `foo.spec.ts` cannot also select `fooXspecYts.spec.ts`.
    const paths = specs.map((spec) => `/repo/${SPEC_DIR}/${spec}`);
    for (const filter of shardFilters(1, 1, specs, weights)) {
      const matcher = new RegExp(filter, 'i');
      expect(paths.filter((path) => matcher.test(path))).toHaveLength(1);
    }
    const foo = new RegExp(specFilter('foo.spec.ts'), 'i');
    expect(foo.test(`/repo/${SPEC_DIR}/foo.spec.ts`)).toBe(true);
    expect(foo.test(`/repo/${SPEC_DIR}/fooXspecYts.spec.ts`)).toBe(false);
    expect(foo.test(`/repo/${SPEC_DIR}/foo.spec.ts.bak`)).toBe(false);
  });

  it('discovers exactly what Playwright is configured to collect', () => {
    // Playwright's default testMatch also takes `*.test.ts` and `*.spec.tsx`;
    // such a file would run locally yet land in no CI shard. The config pins
    // the pattern to what this script discovers, so the two cannot drift.
    expect(readFileSync('playwright.config.ts', 'utf8')).toMatch(
      /testMatch:\s*'\*\*\/\*\.spec\.ts'/
    );
    expect(SPEC_PATTERN.test('a.spec.ts')).toBe(true);
    for (const name of ['a.test.ts', 'a.spec.tsx', 'a.spec.js', 'a.spec.mts']) {
      expect(SPEC_PATTERN.test(name)).toBe(false);
    }
  });

  it('refuses a spec name the filters could not carry literally', () => {
    // Playwright reads each positional filter as a regular expression and the
    // workflow splits the script's output on whitespace, so such a name would
    // select nothing or the wrong file; refusing it keeps the shard red
    // instead of silently skipping the spec.
    for (const name of ['name[1].spec.ts', 'two words.spec.ts', '-x.spec.ts']) {
      expect(() => shardFilters(1, 1, ['ok.spec.ts', name], {})).toThrow(name);
    }
    expect(shardFilters(1, 1, ['a-b_c.1/d.spec.ts'], {})).toEqual([
      `${SPEC_DIR}/a-b_c\\.1/d\\.spec\\.ts$`
    ]);
  });

  it('finds specs in subdirectories, as Playwright collects testDir', () => {
    // A nested spec that only Playwright's recursive collection saw would be
    // in no shard's file list, and `e2e` would go green without running it.
    const dir = mkdtempSync(join(tmpdir(), 'e2e-shards-'));
    try {
      mkdirSync(join(dir, 'nested', 'deeper'), { recursive: true });
      writeFileSync(join(dir, 'b.spec.ts'), '');
      writeFileSync(join(dir, 'a.spec.ts'), '');
      writeFileSync(join(dir, 'helper.ts'), '');
      writeFileSync(join(dir, 'nested', 'c.spec.ts'), '');
      writeFileSync(join(dir, 'nested', 'deeper', 'd.spec.ts'), '');
      expect(listSpecs(dir)).toEqual([
        'a.spec.ts',
        'b.spec.ts',
        'nested/c.spec.ts',
        'nested/deeper/d.spec.ts'
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the recorded weights in step with the spec directory', () => {
    // A weight for a deleted spec is a stale entry that only misleads the
    // next rebalance; a missing weight is allowed and gets the default.
    expect(
      Object.keys(weights).filter((file) => !specs.includes(file))
    ).toEqual([]);
    for (const value of Object.values(weights)) {
      expect(Number.isFinite(value) && value >= 0).toBe(true);
    }
    expect(readFileSync('test/e2e/shard-weights.json', 'utf8')).toBe(
      `${JSON.stringify(weights, null, 2)}\n`
    );
  });

  it('balances by longest-processing-time first, deterministically', () => {
    const plan = partitionSpecs(
      ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts', 'e.spec.ts'],
      { 'a.spec.ts': 10, 'b.spec.ts': 8, 'c.spec.ts': 7, 'd.spec.ts': 3 },
      2
    );
    // e has no weight, so it counts DEFAULT_WEIGHT_SECONDS, goes first and
    // fills one shard on its own; everything else lands in the other.
    expect(plan).toEqual([
      { files: ['e.spec.ts'], seconds: DEFAULT_WEIGHT_SECONDS },
      {
        files: ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'd.spec.ts'],
        seconds: 28
      }
    ]);
    expect(partitionSpecs(['x.spec.ts'], {}, 3).map((s) => s.files)).toEqual([
      ['x.spec.ts'],
      [],
      []
    ]);
  });

  it('parses shard arguments and refuses impossible ones', () => {
    expect(parseShard('3/6')).toEqual({ shard: 3, total: 6 });
    expect(() => parseShard('0/6')).toThrow();
    expect(() => parseShard('7/6')).toThrow();
    expect(() => parseShard('3')).toThrow();
  });

  it('sums every attempt per file within a report and takes the median across reports', () => {
    const report = {
      suites: [
        {
          file: 'slow.spec.ts',
          specs: [
            {
              file: 'slow.spec.ts',
              tests: [{ results: [{ duration: 90_000 }, { duration: 30_000 }] }]
            }
          ],
          suites: [
            {
              specs: [{ tests: [{ results: [{ duration: 1_500 }] }] }]
            }
          ]
        },
        {
          file: 'nested\\fast.spec.ts',
          specs: [{ tests: [{ results: [{ duration: 2_000 }] }] }]
        }
      ]
    };
    expect(weightsFromReports([report])).toEqual({
      'nested/fast.spec.ts': 2,
      'slow.spec.ts': 122
    });
    // The same file in several runs' reports is a sample each, not a sum.
    const run = (seconds: number) => ({
      suites: [
        {
          file: 'slow.spec.ts',
          specs: [{ tests: [{ results: [{ duration: seconds * 1000 }] }] }]
        }
      ]
    });
    expect(weightsFromReports([report, report])).toEqual({
      'nested/fast.spec.ts': 2,
      'slow.spec.ts': 122
    });
    expect(weightsFromReports([run(10), run(90), run(30)])).toEqual({
      'slow.spec.ts': 30
    });
    expect(weightsFromReports([run(10), run(40)])).toEqual({
      'slow.spec.ts': 25
    });
  });

  it('merges measurements without keeping deleted specs', () => {
    expect(
      mergeWeights(
        { 'kept.spec.ts': 5, 'gone.spec.ts': 9, 'stale.spec.ts': 1 },
        { 'kept.spec.ts': 7, 'new.spec.ts': 2 },
        ['kept.spec.ts', 'new.spec.ts', 'unmeasured.spec.ts', 'stale.spec.ts']
      )
    ).toEqual({ 'kept.spec.ts': 7, 'new.spec.ts': 2, 'stale.spec.ts': 1 });
  });
});
