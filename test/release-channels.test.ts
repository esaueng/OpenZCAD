import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import {
  OFFICIAL,
  OFFICIAL_STABLE,
  validateDeploymentConfig
} from '../scripts/validate-deployment-config.mjs';
import { gitAt, planPromotion, promote } from '../scripts/promote-stable.mjs';
import { migrationTarget } from '../scripts/apply-beta-migrations.mjs';
import { verificationOrigin } from '../scripts/verify-beta-deployment.mjs';

const stableTurnstileSecret = 'TURNSTILE_STABLE_SECRET_KEY';

interface RateLimit {
  name: string;
  namespace_id: string;
  simple: unknown;
}
interface Config {
  name?: string;
  send_email?: unknown;
  vars: Record<string, string>;
  ratelimits: RateLimit[];
  services?: { binding: string; service: string }[];
  d1_databases: {
    binding: string;
    database_name: string;
    database_id: string;
  }[];
  r2_buckets: { binding: string; bucket_name: string }[];
  previews?: Record<string, unknown>;
  [key: string]: unknown;
}

function read(path: string): Config {
  return ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8'))
    .config as Config;
}

const options = {
  target: 'stable' as const,
  originUrl: 'https://github.com/esaueng/OpenZCAD.git',
  configOnly: true,
  betaConfig: read('wrangler.jsonc')
};

describe('stable channel configuration', () => {
  it('validates the shipped stable config, and only for its own target', () => {
    const stable = read('wrangler.stable.jsonc');
    expect(validateDeploymentConfig(stable, options)).toEqual([]);
    expect(
      validateDeploymentConfig(stable, { ...options, target: 'official' })
    ).toContain('Worker name changed from the official deployment value');
    expect(validateDeploymentConfig(read('wrangler.jsonc'), options)).toContain(
      'Worker name changed from the official deployment value'
    );
  });

  it('matches beta except for the differences a channel needs', () => {
    const beta = read('wrangler.jsonc');
    const stable = read('wrangler.stable.jsonc');
    expect(beta.vars.ACCOUNT_READ_LIMIT_PER_MINUTE).toBe('3000');
    const strip = (config: Config) => {
      const copy = structuredClone(config);
      for (const key of [
        'name',
        'secrets',
        'routes',
        'previews',
        'services',
        'd1_databases',
        'r2_buckets',
        'ratelimits',
        'send_email'
      ])
        delete copy[key];
      for (const key of [
        'GLIMPSE_BASIC_ENABLED',
        'GLIMPSE_USAGE_ENABLED',
        'PUBLIC_APP_ORIGIN',
        'TURNSTILE_SITE_KEY',
        'TURNSTILE_USE_STABLE_SECRET',
        'AUTH_EMAIL_FROM',
        'PROJECT_INVITATION_EMAIL_FROM'
      ])
        delete copy.vars[key];
      return copy;
    };
    expect(strip(stable)).toEqual(strip(beta));
    const limits = (config: Config) =>
      config.ratelimits.map(({ name, simple }) => ({ name, simple }));
    expect(
      beta.ratelimits.find(({ name }) => name === 'ACCOUNT_READ_LIMITER')
        ?.simple
    ).toEqual({ limit: 3000, period: 60 });
    expect(limits(stable)).toEqual(limits(beta));
  });

  it('pairs the stable widget with its required verification secret', () => {
    const beta = read('wrangler.jsonc');
    const stable = read('wrangler.stable.jsonc');
    expect(stable.vars.TURNSTILE_SITE_KEY).not.toBe(
      beta.vars.TURNSTILE_SITE_KEY
    );
    expect(stable.secrets).toEqual({ required: [stableTurnstileSecret] });

    stable.vars.TURNSTILE_SITE_KEY = beta.vars.TURNSTILE_SITE_KEY!;
    delete stable.vars.TURNSTILE_USE_STABLE_SECRET;
    delete stable.secrets;
    expect(validateDeploymentConfig(stable, options)).toEqual([
      'Turnstile site key changed from the official deployment value',
      'stable must enable vars.TURNSTILE_USE_STABLE_SECRET',
      `stable must declare ${stableTurnstileSecret} as required`
    ]);
    beta.vars.TURNSTILE_USE_STABLE_SECRET = 'true';
    expect(
      validateDeploymentConfig(beta, { ...options, target: 'official' })
    ).toContain('vars.TURNSTILE_USE_STABLE_SECRET belongs to stable');
  });

  it('mails sign-in codes and invitations from each channel’s own domain', () => {
    const beta = read('wrangler.jsonc');
    const stable = read('wrangler.stable.jsonc');
    for (const [config, sender] of [
      [beta, 'noreply@beta.zcad.app'],
      [stable, 'noreply@zcad.app']
    ] as const) {
      expect(config.vars.AUTH_EMAIL_FROM).toBe(sender);
      expect(config.vars.PROJECT_INVITATION_EMAIL_FROM).toBe(sender);
      expect(config.send_email).toEqual([
        { name: 'EMAIL', allowed_sender_addresses: [sender] }
      ]);
    }
    const crossed = read('wrangler.stable.jsonc');
    crossed.vars.AUTH_EMAIL_FROM = 'noreply@beta.zcad.app';
    expect(validateDeploymentConfig(crossed, options)).toContain(
      'authentication sender changed from the official deployment value'
    );
  });

  it('uses separate data, rate-limit budgets and analytics entrypoints', () => {
    const beta = read('wrangler.jsonc');
    const stable = read('wrangler.stable.jsonc');
    const ids = (config: Config) =>
      new Set(config.ratelimits.map(({ namespace_id }) => namespace_id));
    const betaIds = ids(beta);
    for (const id of ids(stable)) expect(betaIds.has(id), id).toBe(false);
    expect(stable.d1_databases[0]!.database_id).not.toBe(OFFICIAL.databaseId);
    expect(stable.r2_buckets[0]!.bucket_name).not.toBe(OFFICIAL.bucketName);
    // Printed parts go to the same shop from either channel.
    const shop = {
      binding: 'ESAULABS',
      service: 'esaulabs',
      entrypoint: 'ZcadParts'
    };
    expect(beta.services).toEqual([
      { binding: 'GLIMPSE', service: 'glimpse', entrypoint: 'OpenZCADIngest' },
      shop
    ]);
    expect(stable.services).toEqual([
      {
        binding: 'GLIMPSE',
        service: 'glimpse',
        entrypoint: 'OpenZCADStableIngest'
      },
      shop
    ]);
    expect(stable.vars.GLIMPSE_BASIC_ENABLED).toBe('true');
    expect(stable.vars.GLIMPSE_USAGE_ENABLED).toBe('true');
  });

  it('refuses beta resources, Previews and a foreign origin on stable', () => {
    const stable = read('wrangler.stable.jsonc');
    stable.d1_databases[0]!.database_id = OFFICIAL.databaseId;
    stable.d1_databases[0]!.database_name = OFFICIAL.databaseName;
    stable.previews = {};
    stable.vars.PUBLIC_APP_ORIGIN = 'https://beta.zcad.app';
    expect(validateDeploymentConfig(stable, options)).toEqual(
      expect.arrayContaining([
        'D1 database ID changed from the official deployment value',
        `public origin must be one of ${OFFICIAL_STABLE.publicOrigins.join(', ')}`,
        'stable must not define previews; Previews belong to beta',
        'stable references a beta resource'
      ])
    );
  });

  it('refuses beta analytics and rate-limit budgets on stable', () => {
    const beta = read('wrangler.jsonc');
    const stable = read('wrangler.stable.jsonc');
    stable.services = beta.services;
    stable.ratelimits = beta.ratelimits;
    stable.vars.GLIMPSE_BASIC_ENABLED = 'true';
    stable.vars.GLIMPSE_USAGE_ENABLED = 'true';
    const errors = validateDeploymentConfig(stable, options);
    expect(errors).toEqual(
      expect.arrayContaining([
        'GLIMPSE must use the stable entrypoint',
        `stable rate limit ${beta.ratelimits[0]!.name} shares beta namespace ${beta.ratelimits[0]!.namespace_id}`
      ])
    );
    beta.services = read('wrangler.stable.jsonc').services;
    expect(
      validateDeploymentConfig(beta, { ...options, target: 'official' })
    ).toContain('GLIMPSE must use the beta entrypoint');
    const { betaConfig: _beta, ...withoutBeta } = options;
    expect(
      validateDeploymentConfig(read('wrangler.stable.jsonc'), withoutBeta)
    ).toEqual([
      'stable validation needs the beta config (wrangler.jsonc) to compare rate-limit namespaces'
    ]);
  });

  it('lets the print shop be bound only through its private entrypoint', () => {
    for (const [path, target] of [
      ['wrangler.jsonc', 'official'],
      ['wrangler.stable.jsonc', 'stable']
    ] as const) {
      const config = read(path);
      const errors = () =>
        validateDeploymentConfig(config, { ...options, target });
      expect(errors()).toEqual([]);
      const [glimpse, shop] = config.services!;
      config.services = [glimpse!, { ...shop!, service: 'esaulabs-copy' }];
      expect(errors()).toContain(
        'ESAULABS must use the esaulabs ZcadParts entrypoint'
      );
      config.services = [glimpse!];
      expect(errors()).toContain(
        'ESAULABS must use the esaulabs ZcadParts entrypoint'
      );
    }
  });

  it('deploys stable from the stable branch only', () => {
    const stable = read('wrangler.stable.jsonc');
    expect(
      validateDeploymentConfig(stable, {
        target: 'stable',
        originUrl: 'https://github.com/esaueng/OpenZCAD.git',
        betaConfig: read('wrangler.jsonc'),
        environment: {
          GITHUB_ACTIONS: 'true',
          GITHUB_REPOSITORY: 'esaueng/OpenZCAD',
          GITHUB_REF: 'refs/heads/main'
        }
      })
    ).toContain(
      'official deployment is not allowed from GitHub ref refs/heads/main'
    );
  });

  it('keeps self-hosting and dev configs off stable resources', () => {
    const dev = read('apps/web/wrangler.jsonc');
    dev.d1_databases[0]!.database_id = OFFICIAL_STABLE.databaseId;
    expect(validateDeploymentConfig(dev, { target: 'dev' })).toContain(
      'Development configuration references an official resource.'
    );
    const selfhost = read('wrangler.selfhost.example.jsonc');
    selfhost.vars.TURNSTILE_SITE_KEY = OFFICIAL_STABLE.turnstileSiteKey;
    expect(
      validateDeploymentConfig(selfhost, { target: 'selfhost' })
    ).toContain(
      `self-hosting configuration still references ${OFFICIAL_STABLE.turnstileSiteKey}`
    );
  });

  it('deploys stable with its own migrations, config and origin', () => {
    const { scripts } = JSON.parse(
      readFileSync('apps/web/package.json', 'utf8')
    ) as { scripts: Record<string, string> };
    const command = scripts['deploy:stable']!;
    expect(scripts['predeploy:stable']).toContain(
      '--config ../../wrangler.stable.jsonc --target stable'
    );
    expect(command).toContain(
      'apply-beta-migrations.mjs --database openzcad-stable --config ../../wrangler.stable.jsonc && wrangler deploy --config ../../wrangler.stable.jsonc'
    );
    expect(command).toContain('--origin https://zcad.app');
    expect(command).not.toMatch(
      /openzcad-beta\b|--config \.\.\/\.\.\/wrangler\.jsonc/
    );
  });
});

describe('deploy script flags', () => {
  it('migrates beta by default and stable only when both flags name it', () => {
    expect(migrationTarget([])).toEqual({
      database: 'openzcad-beta',
      config: '../../wrangler.jsonc'
    });
    expect(
      migrationTarget([
        '--database',
        'openzcad-stable',
        '--config',
        '../../wrangler.stable.jsonc'
      ])
    ).toEqual({
      database: 'openzcad-stable',
      config: '../../wrangler.stable.jsonc'
    });
  });

  it.each([
    [
      ['--database=openzcad-stable', '--config=../../wrangler.stable.jsonc'],
      /Unknown argument/
    ],
    [['--database'], /needs a value/],
    [['--database', '--config', 'x'], /needs a value/],
    [['--database', 'openzcad-stable'], /together, or neither/],
    [['--database', 'a', '--database', 'b', '--config', 'c'], /given twice/]
  ])('refuses %j instead of falling back to beta', (argv, message) => {
    expect(() => migrationTarget(argv)).toThrow(message);
  });

  it('verifies the named origin and refuses a malformed one', () => {
    expect(verificationOrigin([], {})).toBe('https://beta.zcad.app');
    expect(
      verificationOrigin(['--origin', 'https://stable.zcad.app'], {})
    ).toBe('https://stable.zcad.app');
    expect(() =>
      verificationOrigin(['--origin=https://stable.zcad.app'], {})
    ).toThrow(/Unknown argument/);
    expect(() =>
      verificationOrigin(['--origin', 'stable.zcad.app'], {})
    ).toThrow(/https origin/);
  });
});

describe('stable promotion', () => {
  const MAIN = 'a'.repeat(40);
  const OLD = 'b'.repeat(40);
  const OFF_MAIN = 'c'.repeat(40);

  function fakeGit({
    stable = OLD,
    onMain = [MAIN, OLD],
    ancestry = [[OLD, MAIN]] as [string, string][]
  } = {}) {
    const calls: string[][] = [];
    const git = vi.fn((args: string[], opts?: { allowFailure?: boolean }) => {
      calls.push(args);
      const [command] = args;
      if (command === 'fetch') return '';
      if (command === 'rev-parse' && args[1]!.startsWith('--disambiguate=')) {
        const prefix = args[1]!.slice('--disambiguate='.length);
        return [MAIN, OLD, OFF_MAIN]
          .filter((sha) => sha.startsWith(prefix))
          .join('\n');
      }
      if (command === 'cat-file') return 'commit';
      if (command === 'rev-parse') {
        const ref = args[2]!.replace('^{commit}', '');
        if (ref === 'refs/remotes/origin/stable') return stable;
        throw new Error(`unexpected rev-parse ${ref}`);
      }
      if (command === 'merge-base') {
        const [, , ancestor, descendant] = args;
        const ok =
          (descendant === 'refs/remotes/origin/main' &&
            onMain.includes(ancestor!)) ||
          ancestry.some(([a, d]) => a === ancestor && d === descendant);
        if (!ok && opts?.allowFailure) return null;
        return '';
      }
      if (command === 'log') return 'aaaaaaa feat: newer\nddddddd fix: older';
      if (command === 'diff') return 'apps/web/migrations/0058_new.sql';
      if (command === 'push') return '';
      throw new Error(`unexpected git ${args.join(' ')}`);
    });
    return { git, calls };
  }

  it('plans a fast-forward to a commit on main and lists its migrations', () => {
    const { git, calls } = fakeGit();
    const lines: string[] = [];
    const plan = promote(MAIN, { git, log: (line) => lines.push(line) });
    expect(plan.migrations).toEqual(['apps/web/migrations/0058_new.sql']);
    expect(lines.join('\n')).toContain('0058_new.sql');
    expect(lines.join('\n')).toContain('nothing pushed');
    // The script never pushes, in Actions or anywhere else: only the
    // workflow's promote job, which runs no repository code, moves stable.
    expect(calls.some(([command]) => command === 'push')).toBe(false);
  });

  it('refuses a commit that is not on main', () => {
    const { git } = fakeGit();
    expect(() => planPromotion(OFF_MAIN, { git })).toThrow(
      /not on origin\/main/
    );
  });

  it('refuses anything but a fast-forward', () => {
    const { git } = fakeGit({ ancestry: [] });
    expect(() => planPromotion(MAIN, { git })).toThrow(/only fast-forwards/);
  });

  it('reports stable already at the target without changing anything', () => {
    const same = fakeGit({ stable: MAIN });
    expect(promote(MAIN, { git: same.git, log: () => {} }).commits).toEqual([]);
    expect(same.calls.some(([command]) => command === 'push')).toBe(false);
  });

  it('hands the workflow the full SHA it resolved', () => {
    const dir = mkdtempSync(join(tmpdir(), 'promote-stable-output-'));
    try {
      const output = join(dir, 'output');
      promote(MAIN.slice(0, 7), {
        git: fakeGit().git,
        log: () => {},
        githubOutput: output
      });
      expect(readFileSync(output, 'utf8')).toBe(`sha=${MAIN}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('takes a commit SHA, never a ref or an option', () => {
    for (const target of ['origin/main', 'stable', '--upload-pack=x', 'abc']) {
      expect(() => planPromotion(target, { git: fakeGit().git })).toThrow(
        /not a commit SHA/
      );
    }
  });

  it('resolves a short SHA by object name, never by a ref that shadows it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'promote-stable-'));
    try {
      const git = gitAt(dir);
      const env = {
        ...process.env,
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid'
      };
      // Plumbing only: commit-tree and update-ref run no hooks.
      const run = (args: string[]) =>
        execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
      run(['init', '--quiet', '--initial-branch=main']);
      const tree = run(['mktree']);
      const approved = run(['commit-tree', tree, '-m', 'approved']);
      const newer = run(['commit-tree', tree, '-p', approved, '-m', 'newer']);
      run(['update-ref', 'refs/heads/main', newer]);
      run(['remote', 'add', 'origin', '.']);
      const short = approved.slice(0, 12);
      // A tag named like the approved short SHA, pointing at newer code;
      // `git rev-parse <short>` would pick it.
      run(['tag', short, newer]);
      run(['tag', 'origin/main', approved]);
      expect(run(['rev-parse', `${short}^{commit}`])).toBe(newer);

      const plan = planPromotion(short, { git });
      expect(plan.target).toBe(approved);
      expect(plan.current).toBeNull();
      expect(planPromotion(newer, { git }).target).toBe(newer);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires an explicit commit', () => {
    expect(() => planPromotion(undefined, { git: fakeGit().git })).toThrow(
      /Name the commit/
    );
  });
});
