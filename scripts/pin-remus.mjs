import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function pinRemus(manifest, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid Remus commit.');
  const next = {
    ...manifest,
    dependencies: { ...manifest.dependencies }
  };
  for (const [name, path] of [
    ['remus-wasm', '/crates/wasm/pkg'],
    ['remus-wasm-io', '/crates/wasm-io/pkg']
  ]) {
    if (typeof next.dependencies?.[name] !== 'string') {
      throw new Error(`Missing ${name} dependency.`);
    }
    next.dependencies[name] = `github:esaueng/remus#${sha}&path:${path}`;
  }
  return next;
}

const SHA = /^[0-9a-f]{40}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;
const TARBALL_PREFIX = 'https://codeload.github.com/esaueng/remus/tar.gz/';
const PACKAGE_PATHS = [
  ['remus-wasm', 'wasm'],
  ['remus-wasm-io', 'wasm-io']
];

/**
 * The paired immutable commit and package version recorded by pnpm.
 * @param {string} lockfile
 * @returns {{ sha: string, version: string }}
 */
export function remusLockfileState(lockfile) {
  const pins = new Set(
    [
      ...lockfile.matchAll(
        /codeload\.github\.com\/esaueng\/remus\/tar\.gz\/([0-9a-f]{40})/g
      )
    ].map((match) => match[1])
  );
  if (pins.size !== 1)
    throw new Error('Expected one paired Remus lockfile pin.');
  const sha = [...pins][0];
  if (!sha) throw new Error('Missing paired Remus lockfile pin.');
  const versions = new Set();
  for (const [name, path] of PACKAGE_PATHS) {
    const record =
      `  ${name}@${TARBALL_PREFIX}${sha}#path:/crates/${path}/pkg:\n` +
      `    resolution: {path: /crates/${path}/pkg, tarball: ${TARBALL_PREFIX}${sha}}\n`;
    const start = lockfile.indexOf(record);
    if (start < 0 || lockfile.indexOf(record, start + 1) >= 0) {
      throw new Error(`Expected one ${name} package record.`);
    }
    const version = /^[ ]{4}version: (\S+)\n/.exec(
      lockfile.slice(start + record.length)
    )?.[1];
    if (!version || !VERSION.test(version)) {
      throw new Error(`Invalid ${name} package version.`);
    }
    versions.add(version);
  }
  if (versions.size !== 1)
    throw new Error('Expected one paired Remus package version.');
  return { sha, version: [...versions][0] };
}

/**
 * Advances only the ten paired Remus references and their two package-version
 * fields. If the generated packages ever add dependencies, frozen install
 * fails and the update needs a reviewed lockfile change instead of silently
 * accepting unrelated resolver churn.
 * @param {string} lockfile
 * @param {string} sha
 * @param {string} version
 * @returns {string}
 */
export function pinRemusLockfile(lockfile, sha, version) {
  if (!SHA.test(sha)) throw new Error('Invalid Remus commit.');
  if (!VERSION.test(version)) throw new Error('Invalid Remus package version.');
  const current = remusLockfileState(lockfile);
  let replacements = 0;
  let next = lockfile.replace(
    /(github:esaueng\/remus#|https:\/\/codeload\.github\.com\/esaueng\/remus\/tar\.gz\/)([0-9a-f]{40})/g,
    (match, prefix, pin) => {
      if (pin !== current.sha)
        throw new Error('Split Remus reference in pnpm-lock.yaml.');
      replacements += 1;
      return `${prefix}${sha}`;
    }
  );
  if (replacements !== 10)
    throw new Error(
      `Expected ten Remus lockfile references, found ${replacements}.`
    );

  let versionReplacements = 0;
  for (const [name, path] of PACKAGE_PATHS) {
    const before =
      `  ${name}@${TARBALL_PREFIX}${sha}#path:/crates/${path}/pkg:\n` +
      `    resolution: {path: /crates/${path}/pkg, tarball: ${TARBALL_PREFIX}${sha}}\n` +
      `    version: ${current.version}`;
    const after = before.replace(
      `    version: ${current.version}`,
      `    version: ${version}`
    );
    if (
      !next.includes(before) ||
      next.indexOf(before) !== next.lastIndexOf(before)
    ) {
      throw new Error(`Expected one ${name} version field.`);
    }
    next = next.replace(before, after);
    versionReplacements += 1;
  }
  if (versionReplacements !== 2)
    throw new Error('Expected two Remus package-version fields.');
  return next;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const manifestPath = 'packages/kernel-adapter/package.json';
  const lockfilePath = 'pnpm-lock.yaml';
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const sha = process.argv[2] ?? '';
  const version = process.argv[3];
  writeFileSync(
    manifestPath,
    `${JSON.stringify(pinRemus(manifest, sha), null, 2)}\n`
  );
  if (version) {
    writeFileSync(
      lockfilePath,
      pinRemusLockfile(readFileSync(lockfilePath, 'utf8'), sha, version)
    );
  }
}
