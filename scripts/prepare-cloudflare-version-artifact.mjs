import console from 'node:console';
import { cpSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';

function assertDataTree(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`${path} must not be a symlink.`);
  if (stat.isFile()) return;
  if (!stat.isDirectory())
    throw new Error(`${path} is not a regular file or directory.`);
  for (const entry of readdirSync(path)) assertDataTree(join(path, entry));
}

/**
 * Copies the already verified web assets beside Wrangler's dry-run bundle.
 * The protected job creates its upload config from a fresh checkout instead
 * of accepting configuration from this lower-trust artifact.
 */
export function prepareCloudflareVersionArtifact({
  workerDirectory,
  assetsDirectory,
  outputDirectory
}) {
  const output = resolve(outputDirectory);
  const worker = resolve(workerDirectory);
  if (worker !== join(output, 'worker')) {
    throw new Error('Worker output must be the artifact worker directory.');
  }
  assertDataTree(worker);
  if (!lstatSync(join(worker, 'index.js')).isFile()) {
    throw new Error('Wrangler dry-run did not produce worker/index.js.');
  }
  assertDataTree(assetsDirectory);

  const assetsOutput = join(output, 'assets');
  mkdirSync(output, { recursive: true });
  cpSync(assetsDirectory, assetsOutput, {
    recursive: true,
    errorOnExist: true,
    force: false
  });
  return {
    worker: join(worker, 'index.js'),
    assets: assetsOutput
  };
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (
  process.argv[1] &&
  basename(process.argv[1]) === 'prepare-cloudflare-version-artifact.mjs'
) {
  const workerDirectory = argument('--worker');
  const assetsDirectory = argument('--assets');
  const outputDirectory = argument('--out');
  if (!workerDirectory || !assetsDirectory || !outputDirectory) {
    throw new Error(
      'Usage: node scripts/prepare-cloudflare-version-artifact.mjs --worker <dir> --assets <dir> --out <dir>'
    );
  }
  prepareCloudflareVersionArtifact({
    workerDirectory,
    assetsDirectory,
    outputDirectory
  });
  console.log(
    `Prepared inert Cloudflare version artifact at ${outputDirectory}.`
  );
}
