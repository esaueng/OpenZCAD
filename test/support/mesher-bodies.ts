/**
 * Builds the exact bodies OpenFEA's mesher is qualified on (roadmap L16; see
 * docs/mesher-bodies.md): the recipes of `mesher-body-recipes.ts`, built by
 * the kernel adapter the app runs, checked, and written as the kernel's arena
 * documents beside one `bodies.json` that describes them.
 *
 * A body that fails a check is reported and never written.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { setTextFontProvider } from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type {
  BodyId,
  BodyRepresentation,
  DerivedState,
  ProjectDocument,
  UnitSystem
} from '@openzcad/shared';

import { FontLibrary } from '../../packages/geometry/src/text/loader';
import { nodeFontDataSource } from '../../packages/geometry/src/text/nodeFontSource';
import { diagnoseImportedSolid } from '../../packages/kernel-adapter/src/exact-lineage-builders';
import { faceFingerprint } from '../../packages/kernel-adapter/src/exact-witnesses';
import { classifyImportedSolid } from '../../packages/kernel-adapter/src/imported-step-validation';
import { exactIntegralVolume } from '../../packages/kernel-adapter/src/solid-volume';
import { liveBodySolid, type LiveBodySolid } from './exact-adapter-access';

/** A volume known without the kernel, in the document's unit cubed. */
export interface KnownVolume {
  value: number;
  /** Relative; for a surface the kernel approximates, with its reason. */
  tolerance?: number;
}

export interface BodyRecipe {
  /** The property of the body a mesher has to cope with. */
  purpose: string;
  /**
   * The document's live bodies in order; absent is one body with the
   * recipe's own name.
   */
  names?: readonly string[];
  /** Of a one-body recipe, where a closed formula exists. */
  volume?: KnownVolume | ((document: ProjectDocument) => KnownVolume);
  /**
   * Advisories that say nothing about the shape; any other warning fails the
   * body.
   */
  advisories?: RegExp;
  build(
    adapter: ExactKernelAdapter
  ): ProjectDocument | Promise<ProjectDocument>;
}

/** One face, in the kernel's face order. */
export interface BodyFaceEntry {
  type: string;
  /** Exact, in the document's unit squared. */
  area: number;
  /** Area centre of the display triangles: approximate on a curved face. */
  center: [number, number, number];
  /** OpenZCAD's name for the face; null when it has none. */
  name: string | null;
}

/** A body's entry in `bodies.json`. */
export interface BodyEntry {
  name: string;
  units: UnitSystem;
  /** min x, y, z, then max x, y, z. */
  box: number[];
  volume: number;
  faces: BodyFaceEntry[];
}

export interface BuiltBody {
  entry: BodyEntry;
  arena: Uint8Array;
  /** Relative difference from the closed formula; null without one. */
  volumeError: number | null;
}

export interface BodyReport {
  name: string;
  purpose: string;
  faces: number;
  bytes: number;
  volumeError: number | null;
}

export interface MesherBodiesReport {
  written: BodyReport[];
  failed: { name: string; reason: string }[];
}

export interface MesherBodiesOptions {
  /** A new or empty folder outside every OpenZCAD checkout. */
  directory: string;
  /** Recipe names; absent builds all of them. */
  only?: readonly string[];
}

/** Where a formula and the kernel's exact integration should agree. */
const VOLUME_TOLERANCE = 1e-9;

// ------------------------------------------------------------ repeatability

/**
 * Runs `work` with `crypto.randomUUID` counting from `seed`. Document ids are
 * random, and a face's name can hold the id of the feature or sketch curve
 * that made it, so without this no two runs write the same `bodies.json`.
 */
async function withRepeatableIds<T>(
  seed: string,
  work: () => Promise<T>
): Promise<T> {
  let count = 0;
  const own = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true,
    value: () => {
      count += 1;
      const hex = createHash('sha256').update(`${seed}/${count}`).digest('hex');
      return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        `4${hex.slice(13, 16)}`,
        `8${hex.slice(17, 20)}`,
        hex.slice(20, 32)
      ].join('-');
    }
  });
  try {
    return await work();
  } finally {
    if (own) Object.defineProperty(crypto, 'randomUUID', own);
    else Reflect.deleteProperty(crypto, 'randomUUID');
  }
}

// ------------------------------------------------------------------- checks

/** Builds a recipe and checks every body of it. Throws on the first failure. */
export async function buildRecipe(
  name: string,
  recipe: BodyRecipe
): Promise<BuiltBody[]> {
  // A fresh kernel for each recipe: no body depends on what was built before.
  const adapter = await createExactKernelAdapter();
  try {
    return await withRepeatableIds(name, async () => {
      const document = await recipe.build(adapter);
      const derived = await adapter.syncDocument(document);
      const allowed = (derived.featureWarnings ?? [])
        .filter(
          ({ kind, message }) =>
            kind === 'advisory' && recipe.advisories?.test(message)
        )
        .map(({ message }) => message);
      const warnings = [
        ...new Set([
          ...derived.warnings,
          ...(derived.featureWarnings ?? []).map(({ message }) => message)
        ])
      ].filter((message) => !allowed.includes(message));
      if (warnings.length) throw new Error(`Warnings: ${warnings.join(' | ')}`);

      const names = recipe.names ?? [name];
      const live = liveBodies(document, derived);
      if (live.length !== names.length)
        throw new Error(
          `The document has ${live.length} live bodies, expected ${names.length}.`
        );
      const volume =
        typeof recipe.volume === 'function'
          ? recipe.volume(document)
          : recipe.volume;
      return live.map((id, index) =>
        captureBody(names[index]!, document.units, derived, id, {
          solid: liveBodySolid(adapter, id),
          ...(volume ? { volume } : {})
        })
      );
    });
  } finally {
    adapter.dispose();
  }
}

function liveBodies(
  document: ProjectDocument,
  derived: DerivedState
): BodyId[] {
  return document.bodyOrder.filter(
    (id) => derived.bodyRepresentations[id]?.consumed !== true
  );
}

function captureBody(
  name: string,
  units: UnitSystem,
  derived: DerivedState,
  id: BodyId,
  built: { solid: LiveBodySolid | null; volume?: KnownVolume }
): BuiltBody {
  const body = derived.bodyRepresentations[id];
  if (!body) throw new Error(`${name}: the app shows no body.`);
  if (!built.solid) throw new Error(`${name}: not exactly one solid.`);
  const { kernel, solid } = built.solid;

  // The app's own bar for a solid it did not build: closed, every edge used
  // twice, and no error of the kernel's validator (the relaxed one for a body
  // with a void, whose Euler number the strict one does not expect).
  const verdict = classifyImportedSolid(
    diagnoseImportedSolid(kernel, solid, 1)
  );
  if (verdict.kind !== 'solid')
    throw new Error(`${name}: invalid shape: ${verdict.reason}`);

  const box = Array.from(kernel.boundingBox(solid));
  const deflection =
    1e-4 * Math.max(...[0, 1, 2].map((axis) => box[axis + 3]! - box[axis]!));
  const faces = Array.from(kernel.getSolidFaces(solid));
  const shown = body.topology?.faces ?? [];
  if (shown.length !== faces.length)
    throw new Error(
      `${name}: the kernel has ${faces.length} faces, the app shows ${shown.length}.`
    );
  const entry: BodyEntry = {
    name,
    units,
    box,
    // Integrated over the exact faces. `kernel.volume`, which the app shows,
    // falls back to a mesh on some bodies (`revolved-dome`: 0.02 % low).
    volume: exactIntegralVolume(kernel, solid) ?? Number.NaN,
    faces: faces.map((face, index) => {
      // Names and centres come from the app's list, so its order must be the
      // kernel's, face by face.
      if (shown[index]!.hash !== faceFingerprint(kernel, face))
        throw new Error(
          `${name}: face ${index} is another face in the app than in the kernel.`
        );
      return {
        type: kernel.getSurfaceType(face),
        area: kernel.faceArea(face, deflection),
        center: displayCentre(body, index),
        name: shown[index]!.reference?.lineageName ?? null
      };
    })
  };

  const values = [
    ...box,
    entry.volume,
    ...entry.faces.flatMap((face) => [face.area, ...face.center])
  ];
  if (!values.every(Number.isFinite) || !(entry.volume > 0))
    throw new Error(`${name}: a measurement is not a finite number.`);

  let volumeError: number | null = null;
  if (built.volume) {
    const { value, tolerance = VOLUME_TOLERANCE } = built.volume;
    volumeError = Math.abs(entry.volume / value - 1);
    if (!(volumeError <= tolerance))
      throw new Error(
        `${name}: volume ${entry.volume}, expected ${value} (relative error ${volumeError.toExponential(1)}, allowed ${tolerance}).`
      );
  }
  return {
    entry,
    arena: kernel.serializeSolids(Uint32Array.of(solid)),
    volumeError
  };
}

/** Area centre of the triangles the app draws for a face, to 9 digits. */
function displayCentre(
  body: Pick<BodyRepresentation, 'mesh' | 'topology'>,
  index: number
): [number, number, number] {
  const { vertices, indices } = body.mesh;
  const face = body.topology!.faces[index]!;
  const sum = [0, 0, 0];
  let total = 0;
  for (let t = 0; t < face.triangleCount; t += 1) {
    const [a, b, c] = [0, 1, 2].map((corner) => {
      const at = 3 * indices[3 * (face.triangleStart + t) + corner]!;
      return [vertices[at]!, vertices[at + 1]!, vertices[at + 2]!] as const;
    }) as [Point, Point, Point];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const area =
      Math.hypot(
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0]
      ) / 2;
    total += area;
    for (const axis of [0, 1, 2] as const)
      sum[axis]! += (area * (a[axis] + b[axis] + c[axis])) / 3;
  }
  return sum.map((value) => Number((value / total).toPrecision(9))) as [
    number,
    number,
    number
  ];
}

type Point = readonly [number, number, number];

// ------------------------------------------------------------------- output

/**
 * The folder to write to, resolved. Refuses one inside any OpenZCAD checkout
 * (the bodies are megabytes and never belong in this repository), and one
 * that already holds something, so that no body of an earlier run stays
 * beside an index that does not name it.
 */
export function outputDirectory(directory: string): string {
  const target = resolve(directory);
  let ancestor = target;
  const missing: string[] = [];
  while (!existsSync(ancestor)) {
    missing.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  ancestor = realpathSync(ancestor);
  const real = join(ancestor, ...missing);
  for (let at = ancestor; ; at = dirname(at)) {
    if (isCheckout(at))
      throw new Error(
        `${directory} is inside the OpenZCAD repository; choose a folder outside it.`
      );
    if (dirname(at) === at) break;
  }
  if (existsSync(real) && readdirSync(real).length > 0)
    throw new Error(`${directory} is not empty; choose a new or empty folder.`);
  return real;
}

/**
 * Creates the empty index of a folder that `outputDirectory` accepted, and
 * with it claims the folder: of two runs that both found it empty, only one
 * gets past this.
 */
export function claimIndex(directory: string): string {
  mkdirSync(directory, { recursive: true });
  const index = join(directory, 'bodies.json');
  try {
    writeFileSync(index, '', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error(
      `${directory} is in use by another run; choose another folder.`,
      { cause: error }
    );
  }
  return index;
}

function isCheckout(directory: string): boolean {
  try {
    const manifest = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8')
    ) as { name?: unknown };
    return manifest.name === 'openzcad';
  } catch {
    return false;
  }
}

/** One line for each body, sorted by name, so that a changed body is one line. */
export function bodiesJson(entries: readonly BodyEntry[]): string {
  const sorted = [...entries].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  return `[\n${sorted.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`;
}

/** Builds the recipes and writes every body that passes its checks. */
export async function writeMesherBodies(
  recipes: Readonly<Record<string, BodyRecipe>>,
  options: MesherBodiesOptions
): Promise<MesherBodiesReport> {
  const names = options.only ?? Object.keys(recipes);
  const unknown = names.filter((name) => !Object.hasOwn(recipes, name));
  if (unknown.length)
    throw new Error(
      `No such body: ${unknown.join(', ')}. Known: ${Object.keys(recipes).join(', ')}.`
    );
  const directory = outputDirectory(options.directory);
  const index = claimIndex(directory);

  const report: MesherBodiesReport = { written: [], failed: [] };
  const entries: BodyEntry[] = [];
  const fonts = new FontLibrary(nodeFontDataSource());
  await fonts.load('open-sans', 'bold');
  setTextFontProvider((family, style) => fonts.peek(family, style));
  try {
    for (const name of new Set(names)) {
      const recipe = recipes[name]!;
      let bodies: BuiltBody[];
      try {
        bodies = await buildRecipe(name, recipe);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        report.failed.push({ name, reason });
        continue;
      }
      for (const { entry, arena, volumeError } of bodies) {
        writeFileSync(join(directory, `${entry.name}.arena.json`), arena, {
          flag: 'wx'
        });
        entries.push(entry);
        report.written.push({
          name: entry.name,
          purpose: recipe.purpose,
          faces: entry.faces.length,
          bytes: arena.length,
          volumeError
        });
      }
    }
  } finally {
    setTextFontProvider(null);
  }
  writeFileSync(index, bodiesJson(entries));
  return report;
}
