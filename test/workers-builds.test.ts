import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_VERSION_FILES } from '../scripts/app-version.mjs';
import {
  BUILD_WATCH_PATHS,
  matchesWatchPath,
  pathTriggersBuild,
  previewRequested,
  pushTriggersBuild,
  runPreviewGate
} from '../scripts/workers-builds.mjs';

const repoRoot = join(import.meta.dirname, '..');
const trackedFiles = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

const isTestFile = (path: string) => /\.(test|spec)\.(ts|tsx|mjs)$/.test(path);

/**
 * Files a Vite build or the Worker deploy reads: the web app and Worker, the
 * shared packages it aliases, the build scripts, and the root manifests and
 * configs. Every one must keep starting a build.
 */
function mustBuild(path: string): boolean {
  if (isTestFile(path)) return false;
  if (/^apps\/web\//.test(path)) return !/^apps\/web\/vitest(\.full)?\.config\.ts$/.test(path);
  return (
    /^packages\/[^/]+\//.test(path) ||
    /^scripts\//.test(path) ||
    /^patches\//.test(path) ||
    /^types\//.test(path) ||
    /^wrangler[^/]*\.jsonc$/.test(path) ||
    /^tsconfig[^/]*\.json$/.test(path) ||
    [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'remus-checksums.json',
      'turbo.json'
    ].includes(path)
  );
}

describe('Workers Builds watch paths', () => {
  it('matches wildcards only at the ends of a rule, across directories', () => {
    expect(matchesWatchPath('*', 'anything/at/all.ts')).toBe(true);
    expect(matchesWatchPath('docs/*', 'docs/guides/deep/page.md')).toBe(true);
    expect(matchesWatchPath('docs/*', 'apps/web/docs/page.md')).toBe(false);
    expect(matchesWatchPath('*.test.ts', 'packages/geometry/src/a/b.test.ts')).toBe(true);
    expect(matchesWatchPath('*.test.ts', 'packages/geometry/src/a/b.ts')).toBe(false);
    expect(matchesWatchPath('README.md', 'packages/geometry/README.md')).toBe(false);
    expect(matchesWatchPath('*fixtures*', 'test/fixtures/a.step')).toBe(true);
  });

  it('keeps building every tracked file the web build or Worker deploy reads', () => {
    const required = trackedFiles.filter(mustBuild);
    expect(required.length).toBeGreaterThan(500);
    expect(required.filter((path) => !pathTriggersBuild(path))).toEqual([]);
  });

  it('keeps building static assets, whatever they are named', () => {
    // Vite copies apps/web/public verbatim, so a test-like name is still shipped.
    const assets = trackedFiles.filter((path) => path.startsWith('apps/web/public/'));
    expect(assets.length).toBeGreaterThan(0);
    for (const path of [
      ...assets,
      'apps/web/public/diagnostics.test.mjs',
      'apps/web/public/fixtures/sample.spec.js',
      'apps/web/public/docs/help.md'
    ]) {
      expect(pathTriggersBuild(path), path).toBe(true);
    }
  });

  it('keeps building the desktop version manifests the build cross-checks', () => {
    for (const { path } of APP_VERSION_FILES) expect(pathTriggersBuild(path)).toBe(true);
  });

  it('skips docs, desktop source, tests and tooling', () => {
    for (const path of [
      'docs/previews.md',
      'ROADMAP.md',
      'AGENTS.md',
      'apps/desktop/src-tauri/src/lib.rs',
      'apps/desktop/e2e/cad-smoke.mjs',
      'test/e2e/compact-shell.spec.ts',
      'apps/web/src/lib/desktopBridge.test.ts',
      'packages/geometry/src/text/registry.test.ts',
      '.github/workflows/ci.yml',
      'playwright.config.ts',
      'vitest.config.ts',
      'eslint.config.mjs'
    ]) {
      expect(pathTriggersBuild(path), path).toBe(false);
    }
  });

  it('builds a push only when one of its files survives the excludes', () => {
    expect(pushTriggersBuild(['docs/previews.md', 'test/e2e/a.spec.ts'])).toBe(false);
    expect(pushTriggersBuild(['docs/previews.md', 'apps/web/worker/index.ts'])).toBe(true);
    expect(pushTriggersBuild(['pnpm-lock.yaml'])).toBe(true);
  });

  it('builds the pushes Cloudflare never filters', () => {
    expect(pushTriggersBuild([])).toBe(true);
    expect(pushTriggersBuild(['docs/previews.md'], { commits: 20 })).toBe(true);
    expect(pushTriggersBuild(Array.from({ length: 3000 }, (_, i) => `docs/${i}.md`))).toBe(true);
  });

  it('lists only rules Cloudflare accepts', () => {
    for (const rule of [...BUILD_WATCH_PATHS.include, ...BUILD_WATCH_PATHS.exclude]) {
      expect(rule.slice(1, -1), rule).not.toContain('*');
      expect(rule.startsWith('/'), rule).toBe(false);
    }
  });
});

describe('Preview trailer gate', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function repoWithHead(message: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'workers-builds-'));
    dirs.push(dir);
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: dir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'test',
          GIT_AUTHOR_EMAIL: 'test@example.invalid',
          GIT_COMMITTER_NAME: 'test',
          GIT_COMMITTER_EMAIL: 'test@example.invalid',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1'
        }
      });
    git('init', '--quiet');
    git('commit', '--quiet', '--allow-empty', '--no-verify', '-m', message);
    return dir;
  }

  it('accepts only an affirmative Preview trailer', () => {
    expect(previewRequested(['yes'])).toBe(true);
    expect(previewRequested([' True '])).toBe(true);
    expect(previewRequested(['no'])).toBe(false);
    expect(previewRequested([])).toBe(false);
  });

  it('runs the command when the head commit asks for a Preview', () => {
    const dir = repoWithHead('feat(web): thing\n\nBody.\n\nPreview: yes\n');
    const lines: string[] = [];
    const status = runPreviewGate(['node -e "require(\'fs\').writeFileSync(\'ran\', \'1\')"'], {
      cwd: dir,
      log: { log: (line: string) => lines.push(line) }
    });
    expect(status).toBe(0);
    expect(() => execFileSync('test', ['-f', join(dir, 'ran')])).not.toThrow();
    expect(lines.join('\n')).toMatch(/Building the Preview/);
  });

  it('passes on the command’s failure', () => {
    const dir = repoWithHead('fix: x\n\nPreview: yes\n');
    expect(runPreviewGate(['exit 3'], { cwd: dir, log: { log: () => {} } })).toBe(3);
  });

  it('skips without running anything when the trailer is absent or only in prose', () => {
    for (const message of [
      'fix(web): thing\n\nNo trailer here.\n',
      'fix(web): thing\n\nPreview: yes is mentioned mid-paragraph\nand continues as prose.\n'
    ]) {
      const dir = repoWithHead(message);
      const marker = join(dir, 'ran');
      const lines: string[] = [];
      const status = runPreviewGate([`node -e "require('fs').writeFileSync('ran', '1')"`], {
        cwd: dir,
        log: { log: (line: string) => lines.push(line) }
      });
      expect(status).toBe(0);
      expect(() => execFileSync('test', ['-f', marker])).toThrow();
      expect(lines.join('\n')).toMatch(/No Preview/);
    }
  });

  it('refuses anything but one quoted command', () => {
    expect(() => runPreviewGate([])).toThrow(/one quoted command/);
    expect(() => runPreviewGate(['pnpm', 'build'])).toThrow(/one quoted command/);
  });
});
