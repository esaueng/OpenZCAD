import console from 'node:console';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { join, resolve, sep } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const FORMAT = 'openzcad-testflight-artifact';
const FORMAT_VERSION = 1;
const APP_VERSION = /^\d{4}\.\d+\.\d+$/;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function dataFiles(root, prefix = '') {
  return readdirSync(prefix ? join(root, prefix) : root, {
    withFileTypes: true
  })
    .flatMap((entry) => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = lstatSync(join(root, path));
      if (stat.isSymbolicLink())
        throw new Error(`${join(root, path)} must not be a symlink.`);
      if (stat.isDirectory()) return dataFiles(root, path);
      if (!stat.isFile())
        throw new Error(`${join(root, path)} must be a regular file.`);
      if ((stat.mode & 0o111) !== 0)
        throw new Error(`${join(root, path)} must not be executable.`);
      return [path];
    })
    .sort();
}

export function testflightTreeDigest(directory) {
  const root = resolve(directory);
  const files = dataFiles(root);
  const hash = createHash('sha256');
  for (const file of files)
    hash.update(`${file}\t${sha256(readFileSync(join(root, file)))}\n`);
  return { files: files.length, sha256: hash.digest('hex') };
}

function releaseMetadata(webDirectory, expectedCommit) {
  const metadata = JSON.parse(
    readFileSync(join(webDirectory, 'build-meta.json'), 'utf8')
  );
  if (
    metadata?.format !== 'openzcad-build-metadata' ||
    metadata.commit !== expectedCommit ||
    !APP_VERSION.test(metadata.version ?? '') ||
    metadata.remus?.local === true ||
    String(metadata.remus?.version ?? '').includes('+local')
  ) {
    throw new Error(
      'TestFlight Web resources are not the expected verified release build.'
    );
  }
  return metadata;
}

export function prepareTestflightArtifact({
  webDirectory,
  artifactDirectory,
  expectedCommit
}) {
  const web = resolve(webDirectory);
  const artifact = resolve(artifactDirectory);
  dataFiles(web);
  const metadata = releaseMetadata(web, expectedCommit);
  if (existsSync(artifact) && readdirSync(artifact).length > 0)
    throw new Error('TestFlight artifact output must be empty.');
  mkdirSync(artifact, { recursive: true });
  const artifactWeb = join(artifact, 'Web');
  cpSync(web, artifactWeb, {
    recursive: true,
    errorOnExist: true,
    force: false
  });
  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    commit: expectedCommit,
    version: metadata.version,
    web: testflightTreeDigest(artifactWeb)
  };
  writeFileSync(
    join(artifact, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  return manifest;
}

function readManifest(artifact, expectedCommit, expectedVersion) {
  dataFiles(artifact);
  if (readdirSync(artifact).sort().join('\n') !== 'Web\nmanifest.json')
    throw new Error('TestFlight artifact contains unexpected top-level data.');
  const manifest = JSON.parse(
    readFileSync(join(artifact, 'manifest.json'), 'utf8')
  );
  if (
    Object.keys(manifest).sort().join('\n') !==
      'commit\nformat\nformatVersion\nversion\nweb' ||
    manifest.format !== FORMAT ||
    manifest.formatVersion !== FORMAT_VERSION ||
    manifest.commit !== expectedCommit ||
    manifest.version !== expectedVersion ||
    !APP_VERSION.test(manifest.version ?? '')
  ) {
    throw new Error('TestFlight artifact manifest is invalid.');
  }
  const web = join(artifact, 'Web');
  const metadata = releaseMetadata(web, expectedCommit);
  const digest = testflightTreeDigest(web);
  if (
    metadata.version !== manifest.version ||
    digest.files !== manifest.web?.files ||
    digest.sha256 !== manifest.web?.sha256
  ) {
    throw new Error('TestFlight artifact does not match its manifest.');
  }
  return { manifest, web };
}

export function stageTestflightArtifact({
  artifactDirectory,
  repoRoot,
  expectedCommit,
  expectedVersion
}) {
  const artifact = resolve(artifactDirectory);
  const root = resolve(repoRoot);
  const destination = resolve(root, 'apps/ipad/Resources/Web');
  if (
    !destination.startsWith(`${root}${sep}`) ||
    !existsSync(join(root, 'apps/ipad/OpenZCAD.xcodeproj/project.pbxproj'))
  )
    throw new Error('TestFlight staging needs the expected iOS repository.');
  const { manifest, web } = readManifest(
    artifact,
    expectedCommit,
    expectedVersion
  );
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(resolve(destination, '..'), { recursive: true });
  cpSync(web, destination, {
    recursive: true,
    errorOnExist: true,
    force: false
  });
  const staged = testflightTreeDigest(destination);
  if (
    staged.files !== manifest.web.files ||
    staged.sha256 !== manifest.web.sha256
  ) {
    throw new Error('Staged TestFlight resources changed while copying.');
  }
  return { destination, version: manifest.version };
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const command = process.argv[2];
  const expectedCommit = argument('--commit');
  if (command === 'prepare') {
    const webDirectory = argument('--web');
    const artifactDirectory = argument('--out');
    if (!webDirectory || !artifactDirectory || !expectedCommit)
      throw new Error(
        'Usage: node scripts/testflight-artifact.mjs prepare --web <dir> --out <dir> --commit <sha>'
      );
    const manifest = prepareTestflightArtifact({
      webDirectory,
      artifactDirectory,
      expectedCommit
    });
    console.log(`Prepared TestFlight artifact ${manifest.version}.`);
  } else if (command === 'stage') {
    const artifactDirectory = argument('--artifact');
    const repoRoot = argument('--repo');
    const expectedVersion = argument('--version');
    if (!artifactDirectory || !repoRoot || !expectedCommit || !expectedVersion)
      throw new Error(
        'Usage: node scripts/testflight-artifact.mjs stage --artifact <dir> --repo <dir> --commit <sha> --version <version>'
      );
    const staged = stageTestflightArtifact({
      artifactDirectory,
      repoRoot,
      expectedCommit,
      expectedVersion
    });
    console.log(staged.version);
  } else {
    throw new Error('Expected the prepare or stage command.');
  }
}
