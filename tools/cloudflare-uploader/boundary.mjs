import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const SAFE_CONFIG_KEYS = [
  'assets',
  'compatibility_date',
  'compatibility_flags',
  'd1_databases',
  'durable_objects',
  'migrations',
  'name',
  'observability',
  'preview_urls',
  'r2_buckets',
  'ratelimits',
  'routes',
  'send_email',
  'services',
  'triggers',
  'vars',
  'workers_dev'
];
const OMITTED_CONFIG_KEYS = ['$schema', 'build', 'main', 'previews'];
const WORKER_FILES = ['README.md', 'index.js', 'index.js.map'];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function withoutJsonComments(source) {
  let output = '';
  let string = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (string) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') string = false;
      continue;
    }
    if (char === '"') {
      string = true;
      output += char;
    } else if (char === '/' && next === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index += 1;
      if (index < source.length) output += '\n';
    } else if (char === '/' && next === '*') {
      index += 2;
      while (
        index < source.length &&
        !(source[index] === '*' && source[index + 1] === '/')
      ) {
        if (source[index] === '\n') output += '\n';
        index += 1;
      }
      if (index >= source.length)
        throw new Error('Unterminated JSONC comment.');
      index += 1;
    } else {
      output += char;
    }
  }
  if (string) throw new Error('Unterminated JSONC string.');
  return output;
}

function withoutTrailingCommas(source) {
  let output = '';
  let string = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (string) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') string = false;
      continue;
    }
    if (char === '"') string = true;
    if (char === ',') {
      let next = index + 1;
      while (/\s/.test(source[next] ?? '')) next += 1;
      if (source[next] === '}' || source[next] === ']') continue;
    }
    output += char;
  }
  return output;
}

export function parseJsonc(source, label = 'JSONC input') {
  try {
    return JSON.parse(withoutTrailingCommas(withoutJsonComments(source)));
  } catch (error) {
    throw new Error(`${label} is not valid JSONC: ${error.message}`, {
      cause: error
    });
  }
}

export function createCloudflareUploadConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('Cloudflare configuration must be an object.');
  const accepted = new Set([...SAFE_CONFIG_KEYS, ...OMITTED_CONFIG_KEYS]);
  const unexpected = Object.keys(config).filter((key) => !accepted.has(key));
  if (unexpected.length > 0)
    throw new Error(
      `Cloudflare upload configuration has unreviewed keys: ${unexpected.sort().join(', ')}.`
    );
  if (config.name !== 'openzcad-beta')
    throw new Error(
      'Cloudflare upload configuration must target openzcad-beta.'
    );
  if (!config.assets || typeof config.assets !== 'object')
    throw new Error('Cloudflare upload configuration has no assets block.');

  const upload = {};
  for (const key of SAFE_CONFIG_KEYS)
    if (Object.hasOwn(config, key))
      upload[key] = JSON.parse(JSON.stringify(config[key]));
  upload.main = './worker/index.js';
  upload.no_bundle = true;
  upload.assets = { ...upload.assets, directory: './assets' };
  upload.dependencies_instrumentation = { enabled: false };
  return upload;
}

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
      if (stat.isFile()) return [path];
      throw new Error(
        `${join(root, path)} is not a regular file or directory.`
      );
    })
    .sort();
}

function metadataDigest(metadata) {
  const copy = JSON.parse(JSON.stringify(metadata));
  if (copy?.remus?.artifacts) delete copy.remus.artifacts.output;
  return sha256(JSON.stringify(copy));
}

export function cloudflareAssetDigest(assetsDirectory) {
  const assets = resolve(assetsDirectory);
  const files = dataFiles(assets).filter((file) => file !== 'build-meta.json');
  const hash = createHash('sha256');
  for (const file of files)
    hash.update(`${file}\t${sha256(readFileSync(join(assets, file)))}\n`);
  const metadata = JSON.parse(
    readFileSync(join(assets, 'build-meta.json'), 'utf8')
  );
  hash.update(`build-meta.json\t${metadataDigest(metadata)}\n`);
  return { files: files.length, sha256: hash.digest('hex') };
}

const safeRelativePath = (path) =>
  typeof path === 'string' &&
  path.length > 0 &&
  !path.startsWith('/') &&
  !/^[a-z]:/i.test(path) &&
  !path.includes('\\') &&
  !path.split('/').some((part) => !part || part === '.' || part === '..');

function verifyReleaseAssets({ assets, manifestPath, expectedCommit }) {
  const metadata = JSON.parse(
    readFileSync(join(assets, 'build-meta.json'), 'utf8')
  );
  const manifestBytes = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const remus = metadata?.remus;
  const stamp = remus?.artifacts;
  if (
    metadata?.format !== 'openzcad-build-metadata' ||
    metadata.commit !== expectedCommit ||
    remus?.local === true ||
    String(remus?.version ?? '').includes('+local') ||
    remus?.commit !== manifest.commit ||
    stamp?.commit !== manifest.commit ||
    stamp?.files !== Object.keys(manifest.files ?? {}).length ||
    stamp?.manifestSha256 !== sha256(manifestBytes)
  ) {
    throw new Error(
      'Cloudflare artifact is not the expected verified release build.'
    );
  }

  const pinnedModules = Object.entries(manifest.sha256 ?? {})
    .filter(([path]) => path.endsWith('.wasm'))
    .sort(([left], [right]) => left.localeCompare(right));
  if (
    Object.keys(stamp.modules ?? {})
      .sort()
      .join('\n') !== pinnedModules.map(([path]) => path).join('\n')
  ) {
    throw new Error(
      'Cloudflare artifact has an invalid Remus module manifest.'
    );
  }
  for (const [module, expectedHash] of pinnedModules) {
    const paths = stamp.modules[module];
    if (!Array.isArray(paths) || paths.length === 0)
      throw new Error(`Cloudflare artifact does not contain ${module}.`);
    for (const path of paths) {
      if (!safeRelativePath(path) || !path.endsWith('.wasm'))
        throw new Error(
          `Cloudflare artifact records an unsafe path for ${module}.`
        );
      if (sha256(readFileSync(join(assets, path))) !== expectedHash)
        throw new Error(
          `Cloudflare artifact does not contain the pinned ${module}.`
        );
    }
  }

  const actual = cloudflareAssetDigest(assets);
  if (
    actual.files !== stamp.output?.files ||
    actual.sha256 !== stamp.output?.sha256
  ) {
    throw new Error(
      'Cloudflare artifact assets changed after the verified build.'
    );
  }
}

export function establishCloudflareUploadBoundary({
  artifactDirectory,
  configPath,
  manifestPath,
  expectedCommit
}) {
  const artifact = resolve(artifactDirectory);
  dataFiles(artifact);
  const topLevel = readdirSync(artifact).sort();
  if (topLevel.join('\n') !== 'assets\nworker')
    throw new Error('Cloudflare artifact contains unexpected top-level data.');
  const workerFiles = dataFiles(join(artifact, 'worker'));
  if (workerFiles.join('\n') !== WORKER_FILES.join('\n'))
    throw new Error('Cloudflare artifact contains unexpected Worker files.');

  const assets = join(artifact, 'assets');
  verifyReleaseAssets({ assets, manifestPath, expectedCommit });
  const source = parseJsonc(readFileSync(configPath, 'utf8'), configPath);
  const config = createCloudflareUploadConfig(source);
  const output = join(artifact, 'wrangler.upload.json');
  writeFileSync(output, `${JSON.stringify(config, null, 2)}\n`);
  return output;
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const artifactDirectory = argument('--artifact');
  const configPath = argument('--config');
  const manifestPath = argument('--manifest');
  const expectedCommit = argument('--commit');
  if (!artifactDirectory || !configPath || !manifestPath || !expectedCommit)
    throw new Error(
      'Usage: node boundary.mjs --artifact <dir> --config <path> --manifest <path> --commit <sha>'
    );
  establishCloudflareUploadBoundary({
    artifactDirectory,
    configPath,
    manifestPath,
    expectedCommit
  });
}
