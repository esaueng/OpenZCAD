import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { foldEvidence, readFragments } from '../scripts/roadmap-evidence.mjs';
import { UPLOAD_CLEANUP_CRON } from '../scripts/validate-deployment-config.mjs';
import { CI_CHECKS_PATH } from './ci-workflow';
import { MAX_SOURCE_IMPORT_BYTES } from '@openzcad/shared';

it('runs the locked deployment CLI from the repository root without registry or cached packages', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'openzcad-wrangler-'));
  const webWrangler = JSON.parse(
    readFileSync('apps/web/node_modules/wrangler/package.json', 'utf8')
  ) as { version: string };
  try {
    const version = execFileSync(
      process.platform === 'win32' ? process.execPath : 'npm',
      [
        ...(process.platform === 'win32'
          ? [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')]
          : []),
        'exec',
        '--offline',
        '--yes=false',
        '--cache',
        join(scratch, 'npm'),
        '--',
        'wrangler',
        '--version'
      ],
      {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          npm_config_update_notifier: 'false',
          WRANGLER_LOG_PATH: join(scratch, 'wrangler.log')
        }
      }
    );
    expect(version.trim()).toBe(webWrangler.version);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 20_000);

interface PackageJson {
  scripts?: Record<string, string>;
}

function packageJson(path: string): PackageJson {
  return JSON.parse(readFileSync(path, 'utf8')) as PackageJson;
}

function cleanupCrons(path: string): string[] {
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'));
  if (parsed.error) throw new Error(`Could not parse ${path}.`);
  return (
    (parsed.config as { triggers?: { crons?: string[] } }).triggers?.crons ?? []
  );
}

/**
 * Reads the `Cache-Control` each rule in the asset `_headers` file sets, keyed
 * by the URL pattern the rule matches. Rules are an unindented path followed by
 * indented `Name: value` lines; blank and `#` lines carry nothing.
 */
function cacheControlByRule(path: string): Map<string, string> {
  const cacheControl = new Map<string, string>();
  let rule: string | null = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      rule = line.trim();
      continue;
    }
    const header = line.trim().match(/^cache-control:\s*(.+)$/i);
    if (rule && header) cacheControl.set(rule, header[1]!.trim());
  }
  return cacheControl;
}

describe('beta deployment safety', () => {
  it('applies remote D1 migrations before publishing the Worker', () => {
    const command = packageJson('apps/web/package.json').scripts?.[
      'deploy:beta'
    ];

    expect(command).toBeDefined();
    expect(command).toContain(
      'node ../../scripts/apply-beta-migrations.mjs && wrangler deploy'
    );
    expect(command).toContain('wrangler deploy');
    expect(command).toContain('verify-beta-deployment.mjs');
    expect(command!.indexOf('apply-beta-migrations.mjs')).toBeLessThan(
      command!.indexOf('wrangler deploy')
    );
    expect(command!.indexOf('wrangler deploy')).toBeLessThan(
      command!.indexOf('verify-beta-deployment.mjs')
    );
  });

  it('fails production health when measurement or erasure is unavailable', () => {
    const workflow = readFileSync(
      '.github/workflows/production-health.yml',
      'utf8'
    );

    for (const field of [
      'artifactUploadAccountingReady',
      'documentStorageAccountingReady',
      'projectObjectStorageReady',
      'projectMeasurementStorageReady',
      'accountErasureReady',
      'projectErasureReady',
      'projectMeasurementSyncEnabled'
    ]) {
      expect(workflow).toContain(`.${field} == true`);
    }
    expect(workflow).toContain('/api/health?cb=');
  });

  it('runs the same expired-upload cleanup schedule everywhere', () => {
    for (const path of [
      'apps/web/wrangler.jsonc',
      'wrangler.selfhost.example.jsonc',
      'wrangler.jsonc',
      'wrangler.stable.jsonc'
    ]) {
      expect(cleanupCrons(path), path).toEqual([UPLOAD_CLEANUP_CRON]);
    }
  });

  it('keeps the root release command delegated to the guarded web script', () => {
    expect(packageJson('package.json').scripts?.['deploy:beta']).toBe(
      'pnpm --filter @openzcad/web deploy:beta'
    );
    expect(
      packageJson('apps/web/package.json').scripts?.['predeploy:beta']
    ).toContain('--target official');
  });

  it('keeps self-hosting on an explicit local configuration', () => {
    const scripts = packageJson('package.json').scripts;

    expect(scripts?.['selfhost:check']).toContain(
      '--config wrangler.selfhost.jsonc --target selfhost'
    );
    expect(scripts?.['deploy:selfhost']).toContain(
      'wrangler d1 migrations apply DB --remote --config ../../wrangler.selfhost.jsonc'
    );
    expect(scripts?.['deploy:selfhost']).toContain(
      'wrangler deploy --config ../../wrangler.selfhost.jsonc'
    );
  });

  it('opens all collaboration capabilities to authenticated beta accounts', () => {
    const config = readFileSync('wrangler.jsonc', 'utf8');

    expect(config).toContain('"PROJECT_SHARING_ENABLED": "true"');
    expect(config).toContain('"PROJECT_EDIT_LEASES_ENFORCED": "true"');
    expect(config).toContain('"PROJECT_PERSONAL_SYNC_ENABLED": "true"');
  });

  it('caches only fingerprinted assets beyond a revalidation', () => {
    // Vite emits every fingerprinted file into /assets/, so only that prefix
    // may carry a lifetime: any other URL is stable across builds and would
    // strand clients on a superseded file. index.html is the one that matters,
    // since it names the hashed bundles a client should be loading.
    const rules = cacheControlByRule('apps/web/public/_headers');

    expect(rules.get('/assets/*')).toBe('public, max-age=31536000, immutable');
    for (const [rule, value] of rules) {
      if (rule === '/assets/*') continue;
      expect(value).not.toMatch(/immutable|max-age=[1-9]/i);
    }
  });

  it('keeps the edge from injecting scripts into the HTML pages', () => {
    // A zone with Cloudflare Web Analytics automatic setup injects its beacon
    // into every HTML response the proxy may transform, and the CSP refuses
    // it (#1633). no-transform is the documented way to stop the injection
    // without widening script-src. `/` also covers every app route, since the
    // Worker answers them with the shell fetched as `/`.
    const rules = cacheControlByRule('apps/web/public/_headers');
    for (const page of ['/', '/privacy']) {
      const directives = (rules.get(page) ?? '')
        .split(',')
        .map((directive) => directive.trim().toLowerCase());
      expect(directives, page).toContain('no-transform');
      // Stable URLs still revalidate on every load (see the rule above).
      expect(directives, page).toEqual(
        expect.arrayContaining(['max-age=0', 'must-revalidate'])
      );
    }
    expect(readFileSync('apps/web/worker/assetFallback.ts', 'utf8')).toContain(
      "new URL('/', url)"
    );
  });

  it('ships baseline security headers on every served path', () => {
    const text = readFileSync('apps/web/public/_headers', 'utf8');
    const lines = text.split('\n');
    const catchAll = lines.findIndex((line) => line.trim() === '/*');
    expect(catchAll).toBeGreaterThanOrEqual(0);
    const ruleLines = lines
      .slice(catchAll + 1)
      .filter((line) => /^\s+\S/.test(line));
    const headers = new Map(
      ruleLines.map((line) => {
        const [name, ...value] = line.trim().split(':');
        return [name!.toLowerCase(), value.join(':').trim()];
      })
    );

    const csp = headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    // The page holds decrypted models, unlocked account keys and, on a share
    // link, the share key in its fragment (ADR-024): no third-party script
    // runs in it but Turnstile on the sign-in form. Analytics injected by the
    // edge (Cloudflare Web Analytics) is refused rather than allowlisted.
    const directive = (name: string) =>
      (
        csp
          .split(';')
          .map((part) => part.trim().split(/\s+/))
          .find(([key]) => key === name) ?? []
      ).slice(1);
    expect(directive('script-src')).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
      'https://challenges.cloudflare.com'
    ]);
    expect(directive('connect-src')).toEqual([
      "'self'",
      'https://glimpse.esau.app/t/event',
      'https://challenges.cloudflare.com'
    ]);
    expect(csp).not.toContain('cloudflareinsights');
    // Directives that would override script-src for elements or handlers.
    for (const name of ['script-src-elem', 'script-src-attr'])
      expect(
        csp.split(';').map((part) => part.trim().split(/\s+/)[0])
      ).not.toContain(name);
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('referrer-policy')).toBe(
      'strict-origin-when-cross-origin'
    );
  });

  it('uses the onboarded noreply sender for authentication and project invitations', () => {
    const config = readFileSync('wrangler.jsonc', 'utf8');

    expect(config).toContain('"AUTH_EMAIL_FROM": "noreply@beta.zcad.app"');
    expect(config).toContain(
      '"PROJECT_INVITATION_EMAIL_FROM": "noreply@beta.zcad.app"'
    );
    expect(config).toContain('"PUBLIC_APP_ORIGIN": "https://beta.zcad.app"');
    expect(config).toMatch(
      /"allowed_sender_addresses":\s*\[\s*"noreply@beta\.zcad\.app"\s*\]/
    );
  });
});

/**
 * Guards that exist so a green check means what a human reads it to mean.
 * Both defend gates rather than product behaviour, so nothing else fails when
 * they regress — which is exactly why they need a test of their own.
 */
describe('CI gates cannot silently stop testing', () => {
  it('forbids test.only in CI so a shard cannot report green on one test', () => {
    // Playwright's focus is run-wide, not file-wide: one stray `test.only`
    // makes the shard holding it run that single test, the others run zero,
    // every shard exits 0, and the `e2e` aggregate prints green having
    // exercised one test of the whole suite.
    // Root Vitest is safe by default (`allowOnly` defaults to `!CI`).
    expect(readFileSync('playwright.config.ts', 'utf8')).toMatch(
      /forbidOnly:\s*!!process\.env\.CI/
    );
  });

  it('refuses a geometry kernel bump that rides along with another change', () => {
    // `remus-wasm` is a production dependency on a moving branch, so ANY
    // lockfile regeneration re-resolves it — it has landed on main four times
    // inside unrelated dependency PRs. `update-remus.yml` refuses a diff that
    // touches anything but the lockfile precisely so a kernel change gets its
    // own parity-tested review; without this guard, a Dependabot bump bypasses
    // that entirely and no commit message mentions the kernel.
    // The required preflight runs the guard before any application job; its
    // behaviour is exercised in test/kernel-pin-declaration.test.ts.
    const ci = readFileSync(CI_CHECKS_PATH, 'utf8');
    expect(ci).toContain(
      "      - name: Refuse an unannounced geometry kernel bump\n        if: github.event_name == 'pull_request' || github.event_name == 'merge_group'\n        run: node scripts/kernel-pin-declaration.mjs\n"
    );
    const guard = readFileSync('scripts/kernel-pin-declaration.mjs', 'utf8');
    expect(guard).toContain('automation/remus-');
    // The default checkout is shallow, so the guard has to fetch the one base
    // commit it compares against or it silently compares nothing.
    expect(guard).toContain(
      "['fetch', '--no-tags', '--depth=1', 'origin', base]"
    );
    // A guard that reads nothing and passes is the failure this repo already
    // names elsewhere, and the first CI run of the old guard passed in
    // silence. It has to refuse an empty baseline and say what it compared.
    expect(guard).toContain('Missing exact kernel comparison base.');
    expect(guard).toContain(
      'Expected exactly one paired Remus commit in the lockfile.'
    );
    expect(guard).toContain('console.log(\n    checkDeclaration(');
  });

  it('advances a squash-merged kernel pin only from its exact merged PR head', () => {
    // Remus squash-merges, so a pin taken from a PR branch is never an
    // ancestor of main once that PR lands, and the updater refused every
    // release after one (2026-11-04). The relaxation must stay this narrow: a
    // pin that is not the final head of a merged PR, or whose merge commit the
    // release does not contain, can be an upstream fix the release drops.
    const updater = readFileSync('.github/workflows/update-remus.yml', 'utf8');
    expect(updater).toContain(
      'Current Remus pin is not an ancestor of the latest paired package release.'
    );
    expect(updater).toContain('repos/esaueng/remus/commits/$old_sha/pulls');
    expect(updater).toContain(
      'select(.merged_at != null and .head.sha == \\"$old_sha\\")'
    );
    expect(updater).toContain('contains "$merge_sha" "$upstream_sha"');
  });

  it('keeps the kernel resolved to exactly one commit', () => {
    // Two different resolutions in one lockfile would mean two kernels in one
    // build, and the guard above compares a single SHA.
    const shas = new Set(
      Array.from(
        readFileSync('pnpm-lock.yaml', 'utf8').matchAll(
          /codeload\.github\.com\/esaueng\/remus\/tar\.gz\/([0-9a-f]{40})/g
        ),
        (match) => match[1]
      )
    );
    expect(shas.size).toBe(1);
  });
});

/**
 * The repo's own orientation documents, checked against the code they
 * describe.
 *
 * The current orientation documents are `architecture.md` and `ROADMAP.md`;
 * `TODO.md` is only a pointer. The architecture and former TODO inventory had
 * drifted badly: the schema version was recorded as v6 and v8 while the
 * constant said 13, and `architecture.md` said sharing and lease enforcement
 * were disabled in checked-in configuration while the deployed `wrangler.jsonc`
 * enabled both. Nothing failed when they drifted, which is why they did.
 */
describe('documented facts match the code', () => {
  const read = (path: string) => readFileSync(path, 'utf8');

  it('names the schema version the code actually declares', () => {
    const declared = /PROJECT_DOCUMENT_SCHEMA_VERSION = (\d+)/.exec(
      read('packages/shared/src/index.ts')
    )?.[1];
    expect(declared).toBeDefined();

    for (const path of ['architecture.md', 'ROADMAP.md']) {
      // Implementation PRs record schema evidence in fragments; the standalone
      // fold PR updates the shared ledger later. Check that composed ledger.
      const documented =
        path === 'ROADMAP.md'
          ? foldEvidence(read(path), readFragments())
          : read(path);
      const claimed = Array.from(
        documented.matchAll(/schema[- ]v(\d+)/gi),
        (match) => match[1]
      );
      // A doc may mention older schema versions in historical context; what it
      // must not do is name a *current* version that is not the current one.
      expect(claimed, path).toContain(declared);
    }
  });

  it('does not claim sharing is disabled while the deployment enables it', () => {
    const config = read('wrangler.jsonc');
    const sharingEnabled = /"PROJECT_SHARING_ENABLED":\s*"true"/.test(config);
    const architecture = read('architecture.md');
    if (sharingEnabled) {
      expect(architecture).not.toMatch(
        /[Ss]haring and lease\s+enforcement remain disabled/
      );
    }
  });

  it('states the import ceiling the code enforces', () => {
    const megabytes = `${MAX_SOURCE_IMPORT_BYTES / (1024 * 1024)} MB`;
    // The refusal message used to say 250 MB against a 128 MB cap, so a file
    // was rejected by a sentence saying it was allowed.
    for (const path of ['README.md', 'architecture.md']) {
      expect(read(path), path).toContain(megabytes);
    }
  });
});
