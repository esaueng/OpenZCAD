/**
 * The pinned results in `expected.json`: their shape, and the only code that
 * may rewrite them. Replaying never writes.
 */
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import type { ReplayResult } from './replay';

export interface Pin {
  /** Digest of the stored document these results belong to. */
  document: string;
  /** The kernel that produced these results. */
  kernel: string;
  saved: ReplayResult;
  /**
   * The document without lineage references, when it stores any. Its plain
   * bodies are the saved document's, so `saved.hashes` holds for both.
   */
  hashOnly: Omit<ReplayResult, 'hashes'> | null;
}
export type Pins = Record<string, Pin>;

export interface WriterModes {
  /** Record projects and pins that do not exist yet. */
  add: boolean;
  /** Projects whose pins to rewrite. */
  rebless: string[];
}

/** The writer modes the environment asks for; CI may not ask for any. */
export function writerModes(
  env: Readonly<Record<string, string | undefined>>
): WriterModes {
  const add = env.OPENZCAD_ADD_GOLDEN_PROJECTS === '1';
  const rebless = (env.OPENZCAD_REBLESS_GOLDEN_REFERENCES ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  if (env.CI && (add || rebless.length > 0))
    throw new Error(
      'Golden references are read-only in CI: OPENZCAD_ADD_GOLDEN_PROJECTS and OPENZCAD_REBLESS_GOLDEN_REFERENCES would make a kernel update accept the references it loses. Unset them, record the change locally and commit it.'
    );
  return { add, rebless };
}

export const readPins = (path: string): Pins =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Pins) : {};

/** The pins, one short array per line so a diff shows what moved. */
const printPins = (pins: Pins) =>
  `${JSON.stringify(
    Object.fromEntries(
      Object.entries(pins).sort(([a], [b]) => (a < b ? -1 : 1))
    ),
    null,
    2
  ).replace(/\[[-\d.e,\s]+\]/g, (list) =>
    list.replace(/\s+/g, ' ').replace('[ ', '[').replace(' ]', ']')
  )}\n`;

const LOCK_ATTEMPTS = 100;
const LOCK_DELAY_MS = 50;

/** Takes the table's lock file; another run holds it for milliseconds. */
async function lock(path: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1)
    try {
      closeSync(openSync(path, 'wx'));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (attempt === LOCK_ATTEMPTS)
        throw new Error(
          `Another run is writing the golden references. If none is, delete ${path}.`,
          { cause: error }
        );
      await sleep(LOCK_DELAY_MS);
    }
}

/**
 * Writes the entries of `changes` into the table as it is on disk now, and
 * leaves every other entry as another run may have left it. `before` is the
 * table this run started from: an entry that has changed since is a conflict,
 * and then nothing is written.
 */
export async function updatePins(
  path: string,
  before: Pins,
  changes: Pins
): Promise<void> {
  if (Object.keys(changes).length === 0) return;
  const lockPath = `${path}.lock`;
  const nextPath = `${path}.next`;
  await lock(lockPath);
  try {
    const current = readPins(path);
    const conflicts = Object.keys(changes).filter(
      (key) => JSON.stringify(current[key]) !== JSON.stringify(before[key])
    );
    if (conflicts.length > 0)
      throw new Error(
        `Another run changed the pins of ${conflicts.join(', ')} meanwhile. Nothing was written; look at that change, then run this again.`
      );
    writeFileSync(nextPath, printPins({ ...current, ...changes }));
    renameSync(nextPath, path);
  } finally {
    rmSync(nextPath, { force: true });
    rmSync(lockPath, { force: true });
  }
}
