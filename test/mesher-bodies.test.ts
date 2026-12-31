import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  claimIndex,
  outputDirectory,
  writeMesherBodies,
  type BodyEntry,
  type BodyRecipe
} from './support/mesher-bodies';
import { MESHER_BODY_RECIPES } from './support/mesher-body-recipes';

/**
 * Keeps `pnpm build:mesher-bodies` working (docs/mesher-bodies.md) on a few
 * quick bodies. Only the command builds the full set.
 */

/** A shape by sketch, by shell and by fillet; a void; inches; three bodies. */
const QUICK = [
  'boss-root-fillet-inch',
  'cavity-two',
  'demo-scissors',
  'embossed-text',
  'thin-tray'
];

/** The bodies OpenFEA's list started with: it finds them by these names. */
const FIRST_NAMES = [
  'beam-cm',
  'beam-inch',
  'beam-m',
  'beam-mm',
  'cavity-ball',
  'cavity-box',
  'cavity-channel',
  'chamfer-4',
  'counterbore',
  'curved-chain',
  'demo-bracket',
  'demo-flange',
  'demo-heatsink',
  'demo-scissors',
  'demo-scissors-1',
  'demo-scissors-2',
  'filleted-corner',
  'loft-ruled',
  'loft-smooth',
  'lofted-duct',
  'plate-hole',
  'plate-hole-inch',
  'plate-hole-m',
  'rounded-block',
  'rounded-corner-box',
  'swept-elbow',
  'thick-pipe',
  'thin-tray',
  'threaded-rod',
  'two-fillet-cylinder',
  'validation-cantilever',
  'validation-plate'
];

const repository = fileURLToPath(new URL('../', import.meta.url));

let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'openzcad-mesher-bodies-test-'));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const readBodies = (directory: string) =>
  JSON.parse(
    readFileSync(join(directory, 'bodies.json'), 'utf8')
  ) as BodyEntry[];

describe('mesher bodies', { timeout: 60_000 }, () => {
  it('writes described bodies, the same bytes on every run', async () => {
    const [first, second] = [join(scratch, 'first'), join(scratch, 'second')];
    const report = await writeMesherBodies(MESHER_BODY_RECIPES, {
      directory: first,
      only: QUICK
    });
    expect(report.failed).toEqual([]);
    await writeMesherBodies(MESHER_BODY_RECIPES, {
      directory: second,
      // The order asked for must not show in the files.
      only: [...QUICK].reverse()
    });

    const files = readdirSync(first).sort();
    expect(readdirSync(second).sort()).toEqual(files);
    for (const file of files)
      expect(
        readFileSync(join(second, file)).equals(
          readFileSync(join(first, file))
        ),
        file
      ).toBe(true);

    const bodies = readBodies(first);
    const names = [...QUICK, 'demo-scissors-1', 'demo-scissors-2'].sort();
    expect(bodies.map(({ name }) => name)).toEqual(names);
    expect(files).toEqual(
      [...names.map((name) => `${name}.arena.json`), 'bodies.json'].sort()
    );

    const kernel = new RemusKernel();
    try {
      for (const body of bodies) {
        expect(Object.keys(body)).toEqual([
          'name',
          'units',
          'box',
          'volume',
          'faces'
        ]);
        expect(body.box).toHaveLength(6);
        // The document reads back as the one solid the index describes.
        const solids = kernel.deserializeSolids(
          readFileSync(join(first, `${body.name}.arena.json`))
        );
        expect(solids, body.name).toHaveLength(1);
        const faces = Array.from(kernel.getSolidFaces(solids[0]!));
        expect(body.faces.map(({ type }) => type)).toEqual(
          faces.map((face) => kernel.getSurfaceType(face))
        );
        for (const face of body.faces) {
          expect(Object.keys(face)).toEqual(['type', 'area', 'center', 'name']);
          expect(face.area).toBeGreaterThan(0);
          face.center.forEach((value, axis) => {
            expect(value).toBeGreaterThan(body.box[axis]! - 1e-3);
            expect(value).toBeLessThan(body.box[axis + 3]! + 1e-3);
          });
        }
      }
    } finally {
      kernel.free();
    }

    const boss = bodies.find(({ name }) => name === 'boss-root-fillet-inch')!;
    expect(boss.units).toBe('inch');
    const tray = bodies.find(({ name }) => name === 'thin-tray')!;
    expect(tray).toMatchObject({ units: 'mm', box: [0, 0, 0, 100, 60, 25] });
    expect(tray.volume).toBeCloseTo(100 * 60 * 25 - 97 * 57 * 23.5, 6);
    expect(tray.faces).toContainEqual({
      type: 'plane',
      area: 6000,
      center: [50, 30, 0],
      name: 'primitive.box.face.z-min'
    });
  });

  it('reports a body that fails a check and does not write it', async () => {
    const beam = MESHER_BODY_RECIPES['beam-mm']!;
    const twoBodies = MESHER_BODY_RECIPES['demo-scissors']!;
    const { names: _names, ...unnamed } = twoBodies;
    const recipes: Record<string, BodyRecipe> = {
      good: beam,
      'wrong-volume': { ...beam, volume: { value: 80_001 } },
      'several-bodies': unnamed,
      // The rod's print advisories, which its own recipe declares.
      'with-warning': (() => {
        const { advisories: _advisories, ...rod } =
          MESHER_BODY_RECIPES['threaded-rod']!;
        return rod;
      })(),
      throws: {
        purpose: 'A recipe that does not build',
        build: () => {
          throw new Error('No such edge.');
        }
      }
    };
    const directory = join(scratch, 'failing');
    const report = await writeMesherBodies(recipes, { directory });
    expect(report.written.map(({ name }) => name)).toEqual(['good']);
    expect(report.failed).toEqual([
      {
        name: 'wrong-volume',
        reason: expect.stringMatching(/expected 80001/) as string
      },
      {
        name: 'several-bodies',
        reason: expect.stringMatching(/3 live bodies, expected 1/) as string
      },
      {
        name: 'with-warning',
        reason: expect.stringMatching(/^Warnings: .*Printed upright/) as string
      },
      { name: 'throws', reason: 'No such edge.' }
    ]);
    expect(readdirSync(directory).sort()).toEqual([
      'bodies.json',
      'good.arena.json'
    ]);
    expect(readBodies(directory).map(({ name }) => name)).toEqual(['good']);
  });

  it('lets only one of two runs at once have a folder', () => {
    // Both runs look before either writes.
    const [first, second] = [1, 2].map(() =>
      outputDirectory(join(scratch, 'shared'))
    ) as [string, string];
    expect(claimIndex(first)).toBe(join(first, 'bodies.json'));
    expect(() => claimIndex(second)).toThrow(/in use by another run/);
  });

  it('refuses a folder in the repository, a used one and an unknown name', async () => {
    const inside = join(repository, 'test', 'no-such-folder', 'bodies');
    expect(() => outputDirectory(inside)).toThrow(/inside the OpenZCAD repo/);
    expect(() => outputDirectory(repository)).toThrow(/inside the OpenZCAD/);
    const link = join(scratch, 'link');
    symlinkSync(join(repository, 'test'), link, 'junction');
    expect(() => outputDirectory(join(link, 'bodies'))).toThrow(
      /inside the OpenZCAD/
    );

    const used = join(scratch, 'used');
    mkdirSync(used);
    expect(outputDirectory(used)).toBe(outputDirectory(join(used, '.')));
    writeFileSync(join(used, 'old.arena.json'), '');
    expect(() => outputDirectory(used)).toThrow(/is not empty/);

    await expect(
      writeMesherBodies(MESHER_BODY_RECIPES, {
        directory: join(scratch, 'unknown'),
        only: ['no-such-body']
      })
    ).rejects.toThrow(/No such body: no-such-body/);
    expect(readdirSync(scratch)).not.toContain('unknown');
  });

  it('keeps the names OpenFEA already uses, and every name once', () => {
    const names = Object.entries(MESHER_BODY_RECIPES).flatMap(
      ([name, recipe]) => recipe.names ?? [name]
    );
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(FIRST_NAMES));
  });
});
