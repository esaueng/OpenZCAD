#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * Replays a saved `.openzcad` project headlessly and prints a JSON report.
 *
 *   pnpm replay:project <file.openzcad> [--edit edit.json | --edit '{...}']
 *     [--export-arena [out.arena]] [--preview 30,28,27]
 *
 * A thin wrapper: the replay itself (`test/support/replay-project.ts`) needs
 * the workspace aliases only Vitest resolves, so this runs
 * `test/replay-project.run.test.ts` with the request in its environment,
 * sends Vitest's own output to stderr and prints the report on stdout.
 * `REMUS_WASM_PKG` / `REMUS_WASM_IO_PKG` select a local kernel build as for
 * any Vitest run.
 *
 * Projects and arena files are user data. `--export-arena` without a path
 * writes a fresh `replay-output/body-<time>-<random>.arena` (a gitignored
 * directory). An export only ever creates a new file: a path that exists
 * (the project, a link to it, or any other file) is refused. See
 * "Replaying a saved project" in test/direct-edit-corpus/README.md.
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const HARNESS = 'test/replay-project.run.test.ts';
const OUTPUT = join(root, 'replay-output');

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(
    'Usage: pnpm replay:project <file.openzcad> [--edit edit.json] ' +
      '[--export-arena [out.arena]] [--preview 30,28,27]\n'
  );
  process.exit(2);
}

function parse(argv) {
  const options = {};
  let projectPath;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === '--edit') {
      if (!next) usage('--edit needs a file or inline JSON.');
      const text = next.trim().startsWith('{')
        ? next
        : readFileSync(resolve(next), 'utf8');
      options.edit = JSON.parse(text);
      index += 1;
    } else if (arg === '--export-arena') {
      if (next && !next.startsWith('--')) {
        options.exportArena = resolve(next);
        index += 1;
      } else {
        mkdirSync(OUTPUT, { recursive: true });
        // A fresh, uniquely named file there; the report gives its path.
        options.exportArena = { directory: OUTPUT };
      }
    } else if (arg === '--preview') {
      if (!next) usage('--preview needs comma-separated values.');
      options.previewRadii = next.split(',').map((value) => {
        const number = Number(value);
        if (!Number.isFinite(number)) usage(`Not a number: ${value}`);
        return number;
      });
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      usage();
    } else if (arg.startsWith('--')) {
      usage(`Unknown option ${arg}`);
    } else if (projectPath === undefined) {
      projectPath = resolve(arg);
    } else {
      usage(`Unexpected argument ${arg}`);
    }
  }
  if (!projectPath) usage('Give the .openzcad file to replay.');
  return { projectPath, ...options };
}

const request = parse(process.argv.slice(2));
const scratch = mkdtempSync(join(tmpdir(), 'openzcad-replay-'));
const reportPath = join(scratch, 'report.json');
let exitCode = 1;
try {
  const vitest = spawnSync(
    process.execPath,
    [
      join(root, 'node_modules/vitest/vitest.mjs'),
      'run',
      HARNESS,
      '--disableConsoleIntercept'
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        OPENZCAD_UNIT_FILES: JSON.stringify({ root: [HARNESS] }),
        OPENZCAD_REPLAY_REQUEST: JSON.stringify(request),
        OPENZCAD_REPLAY_REPORT: reportPath
      },
      // Vitest's output goes to stderr; stdout carries only the report.
      stdio: ['ignore', process.stderr, process.stderr]
    }
  );
  let result = null;
  try {
    result = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    process.stderr.write('The replay wrote no report; see the output above.\n');
  }
  if (result?.error) {
    process.stderr.write(`Replay failed: ${result.error}\n`);
  } else if (result) {
    process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
    exitCode = vitest.status ?? 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(exitCode);
