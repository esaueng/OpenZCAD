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
 * project. CI refuses both. `OPENZCAD_WRITE_PARITY_BASELINES` does neither, so rerecording the
 * STEP corpus cannot accept a lost reference by the way. See `README.md`.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { withoutDerivedProjection } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type { DerivedState, ProjectDocument } from '@openzcad/shared';
import { afterAll, describe, expect, it } from 'vitest';

import { RECIPES } from './golden-references/authoring';
import {
  failureText,
  pinProblems,
  replayProblems
} from './golden-references/compare';
import {
  readPins,
  updatePins,
  writerModes,
  type Pin,
  type Pins
} from './golden-references/pins';
import {
  applyRepairs,
  documentDigest,
  expectedAfterRepairs,
  hashOnlyVariant,
  openStoredProject,
  replayProject,
  type ReferenceResult,
  type ReplayResult
} from './golden-references/replay';

const HERE = join(dirname(fileURLToPath(import.meta.url)), 'golden-references');
const PROJECTS = join(HERE, 'projects');
const PINS = join(HERE, 'expected.json');

const { add: ADD, rebless: REBLESS } = writerModes(process.env);

const pins = readPins(PINS);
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

const check = (title: string, expected: ReplayResult, actual: ReplayResult) => {
  const problems = replayProblems(expected, actual);
  if (problems.length > 0) expect.fail(failureText(title, problems));
};

/** What differs once the app has stored the repairs `derived` proposes. */
async function problemsAfterRepairs(
  document: ProjectDocument,
  derived: DerivedState,
  expected: ReplayResult
): Promise<string[]> {
  const repaired = applyRepairs(document, derived);
  const { result } = await replayProject(repaired);
  return replayProblems(
    expectedAfterRepairs(document, repaired, expected),
    result
  );
}

/** Holds a project to its pins, then once more with its repairs applied. */
async function checkReplay(
  title: string,
  document: ProjectDocument,
  expected: ReplayResult
): Promise<void> {
  const { result, derived } = await replayProject(document);
  check(title, expected, result);
  if (result.repairs.length === 0) return;
  const problems = await problemsAfterRepairs(document, derived, expected);
  if (problems.length > 0)
    expect.fail(failureText(`${title}, with its repairs applied`, problems));
}

const bareHashResult = (pin: Pin): ReplayResult => ({
  ...pin.hashOnly!,
  hashes: pin.saved.hashes
});

describe('golden references', () => {
  const changes: Pins = {};
  afterAll(() => updatePins(PINS, pins, changes));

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

  it('fails on a repair that would break the project it is stored in', async () => {
    const key = 'imported-plate-hole';
    const document = hashOnlyVariant(
      openStoredProject(readFileSync(projectPath(key), 'utf8'))
    )!;
    const { derived } = await replayProject(document);
    const [repair] = derived.faceReferenceRepairs!;
    const broken: DerivedState = {
      ...derived,
      faceReferenceRepairs: [
        {
          ...repair!,
          faceReference: {
            ...repair!.faceReference,
            lineageName: `${repair!.faceReference.lineageName}.gone`
          }
        }
      ]
    };
    expect(
      await problemsAfterRepairs(document, broken, bareHashResult(pins[key]!))
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Hole .* LOST \(lineage-not-found\)/)
      ])
    );
    // A repair the app would not take is still proposed by the next rebuild.
    expect(
      await problemsAfterRepairs(
        document,
        { ...derived, faceReferenceRepairs: [] },
        bareHashResult(pins[key]!)
      )
    ).toEqual([expect.stringMatching(/^proposed repairs: expected none/)]);
  });

  it('fails on a table with entries missing or unknown', () => {
    const pin = pins['revolve-corner-60-thicken']!;
    const { saved } = pin;
    const [body] = Object.keys(saved.hashes);
    const against = (edit: (table: ReplayResult) => void) => {
      const table = structuredClone(saved);
      edit(table);
      return replayProblems(table, saved);
    };
    expect(against(() => undefined)).toEqual([]);
    expect(against((table) => (table.hashes = {}))).toEqual([
      expect.stringMatching(/its hashes are not pinned/)
    ]);
    const faces = saved.hashes[body!]!.faces.length;
    expect(against((table) => table.hashes[body!]!.faces.pop())).toEqual([
      expect.stringContaining(
        `1 of ${faces} faces answer to a hash that is not pinned`
      )
    ]);
    const [holder] = Object.keys(saved.references);
    expect(
      against((table) => table.references[holder!]!.on[0]!.point.pop())
    ).toEqual([expect.stringMatching(/^stored reference .* MOVED/)]);
    expect(
      against((table) => (table.hashes.Gone = { faces: [], edges: [] }))
    ).toEqual([expect.stringMatching(/body Gone: is gone/)]);

    const shaped = (edit: (copy: Record<string, unknown>) => void) => {
      const copy = structuredClone(pin) as unknown as Record<string, unknown>;
      edit(copy);
      return pinProblems(copy as unknown as Pin);
    };
    expect(shaped(() => undefined)).toEqual([]);
    expect(shaped((copy) => delete copy.hashOnly)).toHaveLength(1);
    expect(shaped((copy) => (copy.note = ''))).toHaveLength(1);
    expect(
      shaped((copy) => delete (copy.saved as Partial<ReplayResult>).hashes)
    ).toHaveLength(1);
  });

  it('fails on a datum that moved or is not pinned', () => {
    const { saved } = pins['grid-pattern-vertex-datum']!;
    const [datum] = Object.keys(saved.datums!);
    const moved = structuredClone(saved);
    moved.datums![datum!]![0] += 1e-3;
    expect(replayProblems(saved, moved)).toEqual([
      expect.stringMatching(/datum Cell corner .* MOVED/)
    ]);
    const short = structuredClone(saved);
    short.datums![datum!]!.pop();
    expect(replayProblems(short, saved)).toEqual([
      expect.stringMatching(/datum Cell corner .* MOVED/)
    ]);
    const { datums: _datums, ...rest } = saved;
    expect(replayProblems(rest, saved)).toEqual([
      expect.stringMatching(/datum Cell corner .* is not pinned/)
    ]);
    expect(replayProblems(saved, rest)).toEqual([
      expect.stringMatching(/datum Cell corner .* is gone/)
    ]);
  });

  it('refuses to write in CI', () => {
    const rebless = { OPENZCAD_REBLESS_GOLDEN_REFERENCES: 'a, b' };
    expect(writerModes(rebless)).toEqual({ add: false, rebless: ['a', 'b'] });
    expect(writerModes({ CI: 'true' })).toEqual({ add: false, rebless: [] });
    for (const mode of [rebless, { OPENZCAD_ADD_GOLDEN_PROJECTS: '1' }])
      expect(() => writerModes({ CI: 'true', ...mode })).toThrow(
        /read-only in CI/
      );
  });

  it('keeps what another run wrote to the table meanwhile', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'golden-references-'));
    try {
      const path = join(folder, 'expected.json');
      const pin = pins['revolve-corner-60-thicken']!;
      const by = (kernel: string): Pin => ({ ...pin, kernel });
      const start: Pins = { a: by('old'), b: by('old'), c: by('old') };
      writeFileSync(path, JSON.stringify(start));
      // Both runs read `start`; each re-blesses its own project.
      await Promise.all([
        updatePins(path, start, { a: by('first') }),
        updatePins(path, start, { b: by('second') })
      ]);
      const both = { a: by('first'), b: by('second'), c: by('old') };
      expect(readPins(path)).toEqual(both);
      await expect(
        updatePins(path, start, { a: by('third'), c: by('third') })
      ).rejects.toThrow(/Another run changed the pins of a meanwhile/);
      expect(readPins(path)).toEqual(both);
      expect(readdirSync(folder)).toEqual(['expected.json']);
    } finally {
      rmSync(folder, { recursive: true });
    }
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
        const { result: saved } = await replayProject(document);
        let hashOnly: Pin['hashOnly'] = null;
        if (variant) {
          const { hashes, ...rest } = (await replayProject(variant)).result;
          expect(hashes).toEqual(saved.hashes);
          hashOnly = rest;
        }
        pin = { document: digest, kernel: kernelVersion(), saved, hashOnly };
        changes[key] = pin;
      }
      if (!pin)
        expect.fail(
          `Stored project "${key}" has no pinned results; record them with OPENZCAD_ADD_GOLDEN_PROJECTS=1.`
        );
      expect(pinProblems(pin)).toEqual([]);
    });

    it('keeps every stored reference', async (context) => {
      if (!pin || !document) return context.skip('see the failure above');
      await checkReplay(key, document, pin.saved);
    });

    it('keeps every reference saved as a bare hash', async (context) => {
      if (!pin || !document) return context.skip('see the failure above');
      const variant = hashOnlyVariant(document);
      expect(variant === null).toBe(pin.hashOnly === null);
      if (!variant || !pin.hashOnly)
        return context.skip('stores no lineage to begin with');
      await checkReplay(
        `${key}, references without lineage`,
        variant,
        bareHashResult(pin)
      );
    });
  });
});
