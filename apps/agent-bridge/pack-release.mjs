import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { buildAppVersion } from '../../scripts/app-version.mjs';
import {
  installedPackageDirs,
  packageFiles,
  sha256,
  verifyRemusArtifacts
} from '../../scripts/remus-artifacts.mjs';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(appDir, '../..');
const entry = 'openzcad-mcp.mjs';
const outputArg = process.argv[2];
if (!outputArg)
  throw new Error(
    'Usage: node apps/agent-bridge/pack-release.mjs <output-dir>'
  );
const output = resolve(outputArg);

const { version } = buildAppVersion(repoRoot, { required: true });
assert.match(version, /^\d+\.\d+\.\d+$/, 'Expected a release app version');
const packageDirs = installedPackageDirs(repoRoot);
verifyRemusArtifacts({ repoRoot, packageDirs });
const dist = join(appDir, 'dist');
const files = packageFiles(dist);
const kernelFiles = [];
for (const [name, directory] of Object.entries(packageDirs)) {
  const metadata = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8')
  );
  const nodeEntry = metadata.exports['.'].node.replace(/^\.\//, '');
  const shipped = packageFiles(directory).filter(
    (file) =>
      file === nodeEntry ||
      file.endsWith('.wasm') ||
      file === 'LICENSE-APACHE' ||
      file === 'NOTICE'
  );
  for (const file of shipped) {
    const relative = `${name}/${file}`;
    assert.equal(
      sha256(readFileSync(join(dist, relative))),
      sha256(readFileSync(join(directory, file))),
      `Built ${relative} differs from the verified Remus package`
    );
    kernelFiles.push(relative);
  }
}
// The entry, the live chunk (all `--live` loads), the file-mode chunk
// (the exact kernel's importer) and the small chunks for its lazy imports.
const chunks = files.filter((file) => /^openzcad-mcp-[\w-]+\.mjs$/.test(file));
for (const chunk of ['openzcad-mcp-live.mjs', 'openzcad-mcp-file-mode.mjs'])
  assert.ok(chunks.includes(chunk), `Missing ${chunk}`);
for (const chunk of [entry, 'openzcad-mcp-live.mjs'])
  assert.doesNotMatch(
    readFileSync(join(dist, chunk), 'utf8'),
    /["']\.\/remus-wasm/,
    `${chunk} must not import the exact kernel`
  );
assert.deepEqual(
  files,
  [
    entry,
    ...chunks,
    'LICENSE',
    'NOTICE',
    'THIRD-PARTY-NOTICES.md',
    'DEPENDENCY-LICENSES.md',
    ...kernelFiles
  ].sort(),
  'Unexpected standalone bundle contents'
);

const run = (command, args, cwd) =>
  execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, TZ: 'UTC' }
  }).trim();

const name = `openzcad-mcp-${version}`;
const tarball = `${name}.tar.gz`;
const bundle = `${name}.mcpb`;
const checksums = `${name}.sha256`;
mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, '.pack-'));
try {
  const stage = join(work, name);
  cpSync(dist, stage, { recursive: true });
  const manifest = JSON.parse(
    readFileSync(join(appDir, 'manifest.template.json'), 'utf8')
  );
  manifest.version = version;
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(join(stage, 'manifest.json'), manifestText);

  // Keep archive bytes stable across retries of a release from the same commit.
  const timestamp = Number(
    run('git', ['show', '-s', '--format=%ct', 'HEAD'], repoRoot)
  );
  const bundleFiles = [...files, 'manifest.json'].sort();
  for (const file of bundleFiles) {
    const path = join(stage, file);
    chmodSync(path, file === entry ? 0o755 : 0o644);
    utimesSync(path, timestamp, timestamp);
  }

  run(
    'tar',
    [
      '--format=ustar',
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      '-czf',
      tarball,
      ...files.map((file) => `${name}/${file}`)
    ],
    work
  );
  run('zip', ['-q', '-X', join(work, bundle), ...bundleFiles], stage);

  const verifyTar = join(work, 'tar');
  const verifyBundle = join(work, 'mcpb');
  mkdirSync(verifyTar);
  mkdirSync(verifyBundle);
  run('tar', ['-xzf', join(work, tarball)], verifyTar);
  run('unzip', ['-q', join(work, bundle)], verifyBundle);
  for (const [directory, expected] of [
    [join(verifyTar, name), files],
    [verifyBundle, bundleFiles]
  ]) {
    assert.deepEqual(
      packageFiles(directory),
      expected,
      'Unexpected archive contents'
    );
    for (const file of files)
      assert.equal(
        sha256(readFileSync(join(directory, file))),
        sha256(readFileSync(join(dist, file))),
        `Archived ${file} differs from the build`
      );
    assert.equal(
      run(process.execPath, [entry, '--version'], directory),
      version
    );
  }
  assert.equal(
    readFileSync(join(verifyBundle, 'manifest.json'), 'utf8'),
    manifestText
  );

  writeFileSync(
    join(work, checksums),
    [tarball, bundle]
      .map((file) => `${sha256(readFileSync(join(work, file)))}  ${file}\n`)
      .join('')
  );
  for (const file of [tarball, bundle, checksums])
    renameSync(join(work, file), join(output, file));
  console.log(version);
} finally {
  rmSync(work, { recursive: true, force: true });
}
