#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * Builds the exact bodies OpenFEA's mesher is qualified on into a new or
 * empty folder outside this repository (see docs/mesher-bodies.md).
 *
 *   pnpm build:mesher-bodies <folder> [--only name,name]
 *
 * A thin wrapper: the builder (`test/support/mesher-bodies.ts`) needs the
 * workspace aliases only Vitest resolves, so this runs
 * `test/mesher-bodies.run.test.ts` with the request in its environment, sends
 * Vitest's own output to stderr and prints the summary on stdout. Exits with
 * 1 when a body failed its checks; that body is not written.
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const HARNESS = 'test/mesher-bodies.run.test.ts';

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(
    'Usage: pnpm build:mesher-bodies <folder> [--only name,name]\n'
  );
  process.exit(2);
}

function parse(argv) {
  let directory;
  let only;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--only') {
      only = argv[index + 1]?.split(',').filter(Boolean);
      if (!only?.length) usage('--only needs comma-separated body names.');
      index += 1;
    } else if (arg.startsWith('-')) {
      usage(arg === '--help' || arg === '-h' ? '' : `Unknown option ${arg}`);
    } else if (directory === undefined) {
      directory = resolve(process.env.INIT_CWD ?? process.cwd(), arg);
    } else {
      usage(`Unexpected argument ${arg}`);
    }
  }
  if (!directory) usage('Give the folder to write to.');
  return { directory, ...(only ? { only } : {}) };
}

const request = parse(process.argv.slice(2));
const scratch = mkdtempSync(join(tmpdir(), 'openzcad-mesher-bodies-'));
const reportPath = join(scratch, 'report.json');
let exitCode = 1;
try {
  const vitest = spawnSync(
    process.execPath,
    [join(root, 'node_modules/vitest/vitest.mjs'), 'run', HARNESS],
    {
      cwd: root,
      env: {
        ...process.env,
        OPENZCAD_UNIT_FILES: JSON.stringify({ root: [HARNESS] }),
        OPENZCAD_MESHER_BODIES_REQUEST: JSON.stringify(request),
        OPENZCAD_MESHER_BODIES_REPORT: reportPath
      },
      stdio: ['ignore', process.stderr, process.stderr]
    }
  );
  let result = null;
  try {
    result = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    process.stderr.write(
      'The builder wrote no report; see the output above.\n'
    );
  }
  if (result?.error) {
    process.stderr.write(`${result.error}\n`);
  } else if (result) {
    const { written, failed } = result.report;
    for (const body of written) {
      const check =
        body.volumeError === null
          ? 'no formula'
          : `volume within ${body.volumeError.toExponential(1)}`;
      process.stdout.write(
        `${body.name}: ${body.faces} faces, ${body.bytes} bytes, ${check}. ${body.purpose}\n`
      );
    }
    const { commit } = JSON.parse(
      readFileSync(join(root, 'remus-checksums.json'), 'utf8')
    );
    const kernel = process.env.REMUS_WASM_PKG
      ? 'a local Remus build'
      : `Remus ${commit.slice(0, 9)}`;
    process.stdout.write(
      `${written.length} bodies in ${request.directory}, built with ${kernel}.\n`
    );
    for (const { name, reason } of failed)
      process.stderr.write(`FAILED ${name}, not written: ${reason}\n`);
    exitCode = failed.length ? 1 : (vitest.status ?? 1);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(exitCode);
