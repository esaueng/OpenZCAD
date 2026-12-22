/**
 * Golden references (design T9, `docs/design/persistent-references.md` §5.2):
 * every stored project under `golden-references/projects/` is rebuilt by the
 * installed kernel, and each face and edge reference it stores must resolve
 * the way, and to the geometry, it did when the project was saved. A kernel
 * update that loses or moves one fails here instead of in a user's project.
 *
 *   pnpm test:parity-corpus
 *   OPENZCAD_ADD_GOLDEN_PROJECTS=1 pnpm test:parity-corpus golden-references
 *   OPENZCAD_REBLESS_GOLDEN_REFERENCES=<project>[,<project>] pnpm ...
 *
 * Adding writes projects and pins that do not exist yet and never touches one
 * that does. Re-blessing rewrites the pins of the projects it names, never a
 * project. `OPENZCAD_WRITE_PARITY_BASELINES` does neither, so rerecording the
 * STEP corpus cannot accept a lost reference by the way. See `README.md`.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { withoutDerivedProjection } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import { afterAll, describe, expect, it } from 'vitest';

import { RECIPES } from './golden-references/authoring';
import { failureText, replayProblems } from './golden-references/compare';
import {
  documentDigest,
  hashOnlyVariant,
  openStoredProject,
  replayProject,
  type ReferenceResult,
  type ReplayResult
} from './golden-references/replay';

interface Pin {
  /** Digest of the stored document these results belong to. */
  document: string;
  /** The kernel that produced these results. */
  kernel: string;
  saved: ReplayResult;
  /** The document without lineage references, when it stores any. */
  hashOnly: ReplayResult | null;
}

const HERE = join(dirname(fileURLToPath(import.meta.url)), 'golden-references');
const PROJECTS = join(HERE, 'projects');
const PINS = join(HERE, 'expected.json');

const ADD = process.env.OPENZCAD_ADD_GOLDEN_PROJECTS === '1';
const REBLESS = (process.env.OPENZCAD_REBLESS_GOLDEN_REFERENCES ?? '')
  .split(',')
  .filter(Boolean);

const pins: Record<string, Pin> = existsSync(PINS)
  ? (JSON.parse(readFileSync(PINS, 'utf8')) as Record<string, Pin>)
  : {};
const stored = readdirSync(PROJECTS)
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.slice(0, -'.json'.length));
const keys = [
  ...new Set([...stored, ...Object.keys(pins), ...Object.keys(RECIPES)])
].sort();

const projectPath = (key: string) => join(PROJECTS, `${key}.json`);

/** Version of the installed kernel, or of the `REMUS_WASM_PKG` overlay. */
function kernelVersion(): string {
  const folder =
    process.env.REMUS_WASM_PKG ??
    join(HERE, '../../../packages/kernel-adapter/node_modules/remus-wasm');
  const { version } = JSON.parse(
    readFileSync(join(folder, 'package.json'), 'utf8')
  ) as { version: string };
  return version;
}

/** Runs a recipe and saves its document as the app stores one. */
async function addProject(key: string): Promise<void> {
  const adapter = await createExactKernelAdapter();
  let document: ProjectDocument;
  try {
    document = await RECIPES[key]!((draft) => adapter.syncDocument(draft));
  } finally {
    adapter.dispose();
  }
  // `wx`: an existing project is never overwritten.
  writeFileSync(
    projectPath(key),
    `${JSON.stringify(withoutDerivedProjection(document))}\n`,
    { flag: 'wx' }
  );
}

/** The pins, one short array per line so a diff shows what moved. */
const printPins = () =>
  `${JSON.stringify(
    Object.fromEntries(
      Object.entries(pins).sort(([a], [b]) => (a < b ? -1 : 1))
    ),
    null,
    2
  ).replace(/\[[-\d.e,\s]+\]/g, (list) =>
    list.replace(/\s+/g, ' ').replace('[ ', '[').replace(' ]', ']')
  )}\n`;

const check = (title: string, expected: ReplayResult, actual: ReplayResult) => {
  const problems = replayProblems(expected, actual);
  if (problems.length > 0) expect.fail(failureText(title, problems));
};

describe('golden references', () => {
  let changed = false;
  afterAll(() => {
    if (changed) writeFileSync(PINS, printPins());
  });

  it('re-blesses only projects that exist', () => {
    expect(REBLESS.filter((key) => !pins[key])).toEqual([]);
  });

  it('tells a lost or moved reference from a kept one', () => {
    const { saved } = pins['plate-bosses-sketch-on-cap']!;
    const [holder] = Object.keys(saved.references);
    const edited = (edit: (reference: ReferenceResult) => void) => {
      const copy = structuredClone(saved);
      edit(copy.references[holder!]!);
      return replayProblems(saved, copy);
    };
    expect(edited(() => undefined)).toEqual([]);
    // The other boss's cap: same area, same plane, 30 units along x.
    expect(edited(({ on }) => (on[0]!.point[0] += 30))).toEqual([
      expect.stringMatching(/Cap sketch .* MOVED to the plane face/)
    ]);
    expect(
      edited((reference) => {
        reference.how = 'lost: lineage-not-found';
        reference.on = [];
      })
    ).toEqual([
      expect.stringMatching(/Cap sketch .* LOST \(lineage-not-found\)/)
    ]);
  });

  describe.each(keys)('%s', (key) => {
    let document: ProjectDocument | undefined;
    let pin: Pin | undefined = pins[key];

    it('is stored as it was saved', async () => {
      if (ADD && !existsSync(projectPath(key))) {
        if (pin || !RECIPES[key])
          expect.fail(`"${key}" was deleted; restore it from Git.`);
        await addProject(key);
      }
      if (!existsSync(projectPath(key)))
        expect.fail(
          pin
            ? `Stored project "${key}" was deleted. Its references are what this suite protects; restore it from Git.`
            : `Recipe "${key}" has no stored project yet; add it with OPENZCAD_ADD_GOLDEN_PROJECTS=1.`
        );
      const text = readFileSync(projectPath(key), 'utf8');
      const digest = documentDigest(text);
      if (pin && pin.document !== digest)
        expect.fail(
          `Stored project "${key}" was edited or regenerated. A golden project keeps the references the kernel of its day saved; restore it from Git, and add a new project under a new name instead.`
        );
      document = openStoredProject(text);
      if (ADD ? !pin : REBLESS.includes(key)) {
        const variant = hashOnlyVariant(document);
        pin = pins[key] = {
          document: digest,
          kernel: kernelVersion(),
          saved: await replayProject(document),
          hashOnly: variant && {
            ...(await replayProject(variant)),
            hashes: {}
          }
        };
        changed = true;
      }
      if (!pin)
        expect.fail(
          `Stored project "${key}" has no pinned results; record them with OPENZCAD_ADD_GOLDEN_PROJECTS=1.`
        );
    });

    it('keeps every stored reference', async (context) => {
      if (!pin || !document) return context.skip('see the failure above');
      check(key, pin.saved, await replayProject(document));
    });

    it('keeps every reference saved as a bare hash', async (context) => {
      if (!pin || !document) return context.skip('see the failure above');
      const variant = hashOnlyVariant(document);
      expect(variant === null).toBe(pin.hashOnly === null);
      if (!variant || !pin.hashOnly)
        return context.skip('stores no lineage to begin with');
      check(
        `${key}, references without lineage`,
        pin.hashOnly,
        await replayProject(variant)
      );
    });
  });
});
