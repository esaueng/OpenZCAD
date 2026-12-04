import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareCloudflareVersionArtifact } from '../scripts/prepare-cloudflare-version-artifact.mjs';
import {
  cloudflareAssetDigest,
  createCloudflareUploadConfig,
  establishCloudflareUploadBoundary,
  parseJsonc
} from '../tools/cloudflare-uploader/boundary.mjs';

const temporaryRoots: string[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'openzcad-cloudflare-artifact-'));
  temporaryRoots.push(root);
  const output = join(root, 'artifact');
  const worker = join(output, 'worker');
  const assets = join(root, 'dist');
  mkdirSync(worker, { recursive: true });
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(worker, 'index.js'), 'export default { fetch() {} };\n');
  writeFileSync(join(worker, 'index.js.map'), '{}\n');
  writeFileSync(join(worker, 'README.md'), 'Wrangler dry-run output.\n');
  const wasm = Buffer.from('pinned wasm');
  mkdirSync(join(assets, 'assets'));
  writeFileSync(join(assets, 'assets/module.wasm'), wasm);
  writeFileSync(join(assets, 'index.html'), '<!doctype html>\n');
  const config = join(root, 'wrangler.jsonc');
  writeFileSync(
    config,
    `{
      // The upload copy must not retain this executable hook.
      "name": "openzcad-beta",
      "main": "./apps/web/worker/index.ts",
      "build": { "command": "pnpm build" },
      "assets": { "directory": "./apps/web/dist", "binding": "ASSETS" }
    }\n`
  );
  const commit = 'a'.repeat(40);
  const manifest = join(root, 'remus-checksums.json');
  const manifestData = {
    commit: 'b'.repeat(40),
    files: { 'remus-wasm/module.wasm': 'blob' },
    sha256: {
      'remus-wasm/module.wasm': createHash('sha256').update(wasm).digest('hex')
    }
  };
  const manifestBytes = `${JSON.stringify(manifestData, null, 2)}\n`;
  writeFileSync(manifest, manifestBytes);
  const metadata = {
    format: 'openzcad-build-metadata',
    commit,
    remus: {
      version: 'test',
      commit: manifestData.commit,
      artifacts: {
        commit: manifestData.commit,
        files: 1,
        manifestSha256: createHash('sha256')
          .update(manifestBytes)
          .digest('hex'),
        modules: {
          'remus-wasm/module.wasm': ['assets/module.wasm']
        },
        output: { files: 0, sha256: '' }
      }
    }
  };
  writeFileSync(
    join(assets, 'build-meta.json'),
    `${JSON.stringify(metadata)}\n`
  );
  metadata.remus.artifacts.output = cloudflareAssetDigest(assets);
  writeFileSync(
    join(assets, 'build-meta.json'),
    `${JSON.stringify(metadata)}\n`
  );
  return { root, output, worker, assets, config, commit, manifest };
}

describe('Cloudflare version artifact', () => {
  afterEach(() => {
    for (const root of temporaryRoots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies only the prebuilt entry and verified assets', () => {
    const paths = fixture();
    const result = prepareCloudflareVersionArtifact({
      workerDirectory: paths.worker,
      assetsDirectory: paths.assets,
      outputDirectory: paths.output
    });
    expect(readFileSync(result.worker, 'utf8')).toContain('export default');
    expect(
      readFileSync(join(result.assets, 'build-meta.json'), 'utf8')
    ).toContain('openzcad-build-metadata');
  });

  it('rebuilds the upload config from the trusted checkout', () => {
    const paths = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: paths.worker,
      assetsDirectory: paths.assets,
      outputDirectory: paths.output
    });
    const output = establishCloudflareUploadBoundary({
      artifactDirectory: paths.output,
      configPath: paths.config,
      manifestPath: paths.manifest,
      expectedCommit: paths.commit
    });
    const config = JSON.parse(readFileSync(output, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(config).not.toHaveProperty('build');
    expect(config).toMatchObject({
      name: 'openzcad-beta',
      main: './worker/index.js',
      no_bundle: true,
      assets: { directory: './assets', binding: 'ASSETS' },
      dependencies_instrumentation: { enabled: false }
    });
  });

  it('refuses config keys that can make Wrangler read the process environment', () => {
    const config = parseJsonc<Record<string, unknown>>(`{
      // A lower-trust artifact must never control module discovery.
      "name": "openzcad-beta",
      "assets": { "directory": "./dist", },
      "base_dir": "/proc/self",
      "rules": [{ "type": "Text", "globs": ["environ"] }]
    }`);
    expect(() => createCloudflareUploadConfig(config)).toThrow(
      'unreviewed keys: base_dir, rules'
    );
  });

  it('does not write an upload config when the trusted config is refused', () => {
    const paths = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: paths.worker,
      assetsDirectory: paths.assets,
      outputDirectory: paths.output
    });
    writeFileSync(
      paths.config,
      `{
        "name": "openzcad-beta",
        "assets": { "directory": "./dist" },
        "base_dir": "/proc/self",
        "rules": [{ "type": "Text", "globs": ["environ"] }]
      }\n`
    );
    const output = join(paths.output, 'wrangler.upload.json');
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: paths.output,
        configPath: paths.config,
        manifestPath: paths.manifest,
        expectedCommit: paths.commit
      })
    ).toThrow('unreviewed keys: base_dir, rules');
    expect(existsSync(output)).toBe(false);
  });

  it('refuses extra artifact data and post-build asset changes', () => {
    const poisoned = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: poisoned.worker,
      assetsDirectory: poisoned.assets,
      outputDirectory: poisoned.output
    });
    writeFileSync(join(poisoned.output, 'wrangler.upload.json'), '{}\n');
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: poisoned.output,
        configPath: poisoned.config,
        manifestPath: poisoned.manifest,
        expectedCommit: poisoned.commit
      })
    ).toThrow('unexpected top-level data');

    const changed = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: changed.worker,
      assetsDirectory: changed.assets,
      outputDirectory: changed.output
    });
    writeFileSync(join(changed.output, 'assets/index.html'), 'changed\n');
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: changed.output,
        configPath: changed.config,
        manifestPath: changed.manifest,
        expectedCommit: changed.commit
      })
    ).toThrow('changed after the verified build');
  });

  it('refuses executable filesystem aliases in the artifact inputs', () => {
    const paths = fixture();
    symlinkSync(join(paths.worker, 'index.js'), join(paths.worker, 'alias.js'));
    expect(() =>
      prepareCloudflareVersionArtifact({
        workerDirectory: paths.worker,
        assetsDirectory: paths.assets,
        outputDirectory: paths.output
      })
    ).toThrow('must not be a symlink');
  });

  it('refuses aliases and extra modules at the trusted upload boundary', () => {
    const assetAlias = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: assetAlias.worker,
      assetsDirectory: assetAlias.assets,
      outputDirectory: assetAlias.output
    });
    symlinkSync(
      '/proc/self/environ',
      join(assetAlias.output, 'assets/leak.txt')
    );
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: assetAlias.output,
        configPath: assetAlias.config,
        manifestPath: assetAlias.manifest,
        expectedCommit: assetAlias.commit
      })
    ).toThrow('must not be a symlink');

    const workerAlias = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: workerAlias.worker,
      assetsDirectory: workerAlias.assets,
      outputDirectory: workerAlias.output
    });
    rmSync(join(workerAlias.output, 'worker'), { recursive: true });
    symlinkSync('/proc/self', join(workerAlias.output, 'worker'), 'dir');
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: workerAlias.output,
        configPath: workerAlias.config,
        manifestPath: workerAlias.manifest,
        expectedCommit: workerAlias.commit
      })
    ).toThrow('must not be a symlink');

    const extraModule = fixture();
    prepareCloudflareVersionArtifact({
      workerDirectory: extraModule.worker,
      assetsDirectory: extraModule.assets,
      outputDirectory: extraModule.output
    });
    writeFileSync(join(extraModule.output, 'worker/environ.txt'), 'unexpected');
    expect(() =>
      establishCloudflareUploadBoundary({
        artifactDirectory: extraModule.output,
        configPath: extraModule.config,
        manifestPath: extraModule.manifest,
        expectedCommit: extraModule.commit
      })
    ).toThrow('unexpected Worker files');
  });
});
