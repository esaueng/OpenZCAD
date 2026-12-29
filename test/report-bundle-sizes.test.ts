import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateRawBudget } from '../scripts/bundle-size-policy.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/report-bundle-sizes.mjs', import.meta.url)
);

const DEFAULT_BYTES = 1_000_000;
const APPROVED = [
  {
    pattern: /^assets\/below-.*\.js$/,
    maxBytes: 600_000,
    reason: 'Listed below the default'
  },
  {
    pattern: /^assets\/above-.*\.js$/,
    maxBytes: 1_500_000,
    reason: 'Listed above the default'
  }
];
const budgets = { defaultBytes: DEFAULT_BYTES, approvedAssets: APPROVED };

describe('raw asset budget (#2863, #2475)', () => {
  it('fails a listed asset over a limit below the default', () => {
    expect(
      evaluateRawBudget(
        { file: 'assets/below-abc.js', bytes: 600_001 },
        budgets
      )
    ).toEqual({
      file: 'assets/below-abc.js',
      bytes: 600_001,
      budgetBytes: 600_000,
      reason: 'Listed below the default'
    });
  });

  it('passes a listed asset at or under a limit below the default', () => {
    expect(
      evaluateRawBudget(
        { file: 'assets/below-abc.js', bytes: 600_000 },
        budgets
      )
    ).toBeNull();
  });

  it('holds a listed asset above the default to its own limit', () => {
    expect(
      evaluateRawBudget(
        { file: 'assets/above-abc.js', bytes: 1_500_000 },
        budgets
      )
    ).toBeNull();
    expect(
      evaluateRawBudget(
        { file: 'assets/above-abc.js', bytes: 1_500_001 },
        budgets
      )?.budgetBytes
    ).toBe(1_500_000);
  });

  it('keeps the default for unlisted assets', () => {
    expect(
      evaluateRawBudget(
        { file: 'assets/index-abc.js', bytes: DEFAULT_BYTES },
        budgets
      )
    ).toBeNull();
    expect(
      evaluateRawBudget(
        { file: 'assets/index-abc.js', bytes: DEFAULT_BYTES + 1 },
        budgets
      )
    ).toEqual({
      file: 'assets/index-abc.js',
      bytes: DEFAULT_BYTES + 1,
      budgetBytes: DEFAULT_BYTES,
      reason: 'No approved large-asset exception'
    });
  });
});

/**
 * Runs the real `report-bundle-sizes.mjs --check` against a synthetic dist,
 * so the script's own approved list and wiring are what is under test.
 */
describe('report-bundle-sizes --check', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function runCheck(assets: Record<string, number>) {
    const dist = mkdtempSync(join(tmpdir(), 'oz-bundle-'));
    dirs.push(dist);
    mkdirSync(join(dist, 'assets'));
    for (const [file, bytes] of Object.entries(assets)) {
      writeFileSync(join(dist, file), Buffer.alloc(bytes, 0x20));
    }
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html></html>');
    writeFileSync(
      join(dist, 'build-meta.json'),
      JSON.stringify({
        format: 'openzcad-build-metadata',
        formatVersion: 2,
        version: '2026.1.0',
        commit: 'a'.repeat(40),
        remus: { commit: 'b'.repeat(40) }
      })
    );
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.GITHUB_ACTIONS;
    delete env.OPENZCAD_BUNDLE_REPORT_PATH;
    delete env.OPENZCAD_BUNDLE_GITHUB_SUMMARY;
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--check', `--dist=${dist}`],
      { env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
    if (result.error) {
      throw result.error;
    }
    if (result.stdout.trim() === '') {
      throw new Error(
        `report-bundle-sizes produced no report (exit ${result.status}): ${result.stderr}`
      );
    }
    const report = JSON.parse(result.stdout) as {
      budgets: {
        defaultRawBytes: number;
        approvedLazyAssets: { pattern: string; maxBytes: number }[];
      };
      failures: { file: string; budgetBytes?: number }[];
    };
    return { status: result.status, report };
  }

  function threeLimit(report: ReturnType<typeof runCheck>['report']) {
    const entry = report.budgets.approvedLazyAssets.find(({ pattern }) =>
      new RegExp(pattern).test('assets/three-Abc12345.js')
    );
    if (!entry) {
      throw new Error('three-*.js has no listed limit');
    }
    return entry.maxBytes;
  }

  it('fails a geometry worker emitted as two files, and passes one', () => {
    const split = runCheck({
      'assets/geometryWorker-Abc12345.js': 1,
      'assets/geometryWorker-Def67890-aBcDeFgHiJkL.js': 1
    });
    expect(split.report.failures).toEqual([
      expect.objectContaining({
        reason: 'The geometry worker must be emitted as one file'
      })
    ]);
    expect(split.status).toBe(1);

    const one = runCheck({
      'assets/geometryWorker-Def67890-aBcDeFgHiJkL.js': 1
    });
    expect(one.report.failures).toEqual([]);
    expect(one.status).toBe(0);
  });

  it('fails three-*.js over its listed limit while under the default', () => {
    const probe = runCheck({});
    const limit = threeLimit(probe.report);
    expect(limit).toBeLessThan(probe.report.budgets.defaultRawBytes);

    const { status, report } = runCheck({
      'assets/three-Abc12345.js': limit + 1
    });
    expect(report.failures).toEqual([
      expect.objectContaining({
        file: 'assets/three-Abc12345.js',
        budgetBytes: limit
      })
    ]);
    expect(status).toBe(1);
  });

  it('passes three-*.js at its listed limit and an unlisted chunk at the default', () => {
    const probe = runCheck({});
    const { status, report } = runCheck({
      'assets/three-Abc12345.js': threeLimit(probe.report),
      'assets/index-Abc12345.js': probe.report.budgets.defaultRawBytes
    });
    expect(report.failures).toEqual([]);
    expect(status).toBe(0);
  });

  it('fails an unlisted chunk one byte over the default', () => {
    const probe = runCheck({});
    const { status, report } = runCheck({
      'assets/index-Abc12345.js': probe.report.budgets.defaultRawBytes + 1
    });
    expect(report.failures).toEqual([
      expect.objectContaining({
        file: 'assets/index-Abc12345.js',
        budgetBytes: probe.report.budgets.defaultRawBytes
      })
    ]);
    expect(status).toBe(1);
  });
});
