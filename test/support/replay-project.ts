/**
 * Headless replay of a saved OpenZCAD project, for kernel edit failures.
 *
 * Loads an `.openzcad` backup, rebuilds it through the exact kernel adapter
 * the app runs, optionally applies one direct edit the way the app commits
 * it (`CommandManager.execute`, so an edit made while History is rolled back
 * lands at the rollback marker), and reports the kernel's typed refusal and
 * the sentence the app would show. It can also write the pre-edit body as an
 * exact Remus arena document for the kernel team's native replay
 * (`cargo run -p remus-io --example replay_edit -- body.arena edit.json` in
 * esaueng/remus) and step the live-drag preview path value by value.
 *
 * Projects and arena files are user data: see "Replaying a saved project" in
 * `test/direct-edit-corpus/README.md`. Nothing here logs; the report goes to
 * the caller.
 */

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CommandManager,
  commandFactories,
  type AnyCommand
} from '@openzcad/command-system';
import { normalizeDocument } from '@openzcad/document-core';
import { setTextFontProvider } from '@openzcad/geometry';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type {
  BodyId,
  BodyRepresentation,
  DerivedState,
  FaceTopology,
  FeatureWarning,
  ProjectDocument,
  Vector3
} from '@openzcad/shared';

import {
  affectedFeatureTargets,
  type AffectedFeatureTarget
} from '../../apps/web/src/lib/affectedFeatureTargets';
import { createdFeatureId } from '../../apps/web/src/lib/directEdit';
import { directEditVerdict } from '../../apps/web/src/lib/directEditVerdict';
import {
  isUnchangedCylinderRadius,
  isValidCylinderRadius
} from '../../apps/web/src/lib/interaction/cylinderRadius';
import {
  CYLINDER_RADIUS_TOO_SMALL,
  cylinderRadiusCommand
} from '../../apps/web/src/lib/interaction/cylinderRadiusCommand';
import { planFaceOffset } from '../../apps/web/src/lib/interaction/faceOffsetPlan';
import { sampledShoulderMove } from '../../apps/web/src/lib/interaction/sampledShoulderMove';
import {
  backupSourceBytes,
  parseProjectBackup
} from '../../apps/web/src/lib/projectBackup';
import { documentFontFaces } from '../../apps/web/src/lib/textFonts';
import { FontLibrary } from '../../packages/geometry/src/text/loader';
import { nodeFontDataSource } from '../../packages/geometry/src/text/nodeFontSource';
import { resolveFaceByFingerprint } from '../../packages/kernel-adapter/src/exact-direct-edit-ops';
import { blendCarrierSnapshot } from '../../packages/kernel-adapter/src/exact-measure';
import { RemusKernel } from '../../packages/kernel-adapter/src/remus-runtime';
import { liveBodySolid } from './exact-adapter-access';
import { requireExactBody } from '@openzcad/shared';

// ------------------------------------------------------------- edit spec

export type ReplayEditOp = 'resize-cylinder' | 'offset-face' | 'resize-blend';

/**
 * Which face to edit, by geometry rather than by hash: every given field
 * must match, and exactly one face may remain.
 */
export interface ReplayFaceSelector {
  /** `plane`, `cylinder`, `torus`, ... as the body's face census names it. */
  surfaceType: string;
  /** Cylinder radius, or a blend's rolling-ball radius. */
  radius?: number;
  /** Outward unit normal of a planar face (sign matters). */
  normal?: Vector3;
  /** The face's published `center` (mean of its vertices). */
  center?: Vector3;
  /** Of the faces left, the one whose `center` is nearest this point. */
  nearest?: Vector3;
}

export interface ReplayEditSpec {
  op: ReplayEditOp;
  /** Required when the document has more than one live body. */
  bodyId?: string;
  face: ReplayFaceSelector;
  /**
   * `resize-cylinder`: the new radius. `resize-blend`: the new blend
   * radius (zero removes the band). `offset-face`: the signed offset along
   * the face's outward normal.
   */
  value: number;
  /** `resize-cylinder` only; inferred from the solid when absent. */
  concavity?: 'hole' | 'boss';
}

// ------------------------------------------------------------- report

export interface ReplayBodyReport {
  id: string;
  name: string;
  /** Replaced by a later feature (a boolean's input, a fillet's source). */
  consumed: boolean;
  volume: number;
  /** Face count by surface type. */
  faces: Record<string, number>;
}

export interface ReplayRefusal {
  family?: string;
  operation?: string;
  category: string;
  code: string;
  reason?: string;
  /** Present only when the pinned kernel sends one. */
  refusalKind?: string;
  /** Present only when the pinned kernel sends one. */
  cause?: string;
  limit?: number;
  builds?: number;
  neighborSurfaceType?: string;
}

export type ReplayEditRoute =
  'primitive-dimension' | 'extrude-distance' | 'gear-width' | 'direct-edit';

export interface ReplayEditReport {
  spec: ReplayEditSpec;
  bodyId: string;
  /** The picked face, as the rebuilt body publishes it. */
  face: { hash: number; surfaceType: string } & Partial<
    Record<'radius' | 'blendRadius', number>
  >;
  /** The command the app's route produced (`feature.direct-edit`, ...). */
  command: { kind: string; label: string };
  /**
   * Which of the app's routes the edit took: `primitive-dimension` (a
   * source primitive's parameter), `extrude-distance`, `gear-width`, or
   * `direct-edit` (a local exact edit of the body).
   */
  route: ReplayEditRoute;
  /**
   * `unchanged` is a value the app treats as no edit (it closes the handle
   * quietly and commits nothing).
   */
  outcome: 'built' | 'refused' | 'unchanged';
  /**
   * Who refused: the app's own check before any rebuild (`app-preflight`;
   * the kernel never saw the edit), or the rebuild (`rebuild`). Null when
   * nothing refused.
   */
  refusedBy: 'app-preflight' | 'rebuild' | null;
  /** The sentence the app shows for a refusal; null when it built. */
  message: string | null;
  kernelRefusal: ReplayRefusal | null;
  /** Every warning attributed to the edit, as the rebuild reported them. */
  featureWarnings: Array<{ kind: string; message: string }>;
  ms: number;
  volumeAfter: number | null;
}

export interface ReplayPreviewRow {
  value: number;
  outcome: 'built' | 'refused';
  ms: number;
  /** Relaxed validation of the preview solid; null when refused. */
  valid: boolean | null;
  volume: number | null;
  error?: string;
}

export interface ReplayPreviewReport {
  /** Previews run on a fresh kernel holding only the exported body. */
  kernel: 'arena-copy';
  prepareMs: number;
  prepareError?: string;
  rows: ReplayPreviewRow[];
}

export interface ReplayReport {
  /** The pinned kernel package version the app's version gates read. */
  kernelVersion: string;
  rebuildMs: number;
  bodies: ReplayBodyReport[];
  /** Rebuild warnings, verbatim. */
  warnings: string[];
  edit?: ReplayEditReport;
  arena?: { path: string; bytes: number };
  preview?: ReplayPreviewReport;
}

export interface ReplayOptions {
  projectPath: string;
  edit?: ReplayEditSpec;
  /**
   * Writes the pre-edit target body's arena document to this new file, or
   * to a fresh, uniquely named file in `{ directory }`, once the edit (when
   * given) has been validated and its face picked. An export only ever
   * creates a file: any existing entry at the path refuses it.
   */
  exportArena?: string | { directory: string };
  /** Values for the prepared live-drag path, in order (needs `edit`). */
  previewRadii?: readonly number[];
}

// ------------------------------------------------------------- validation

const EDIT_OPS: readonly ReplayEditOp[] = [
  'resize-cylinder',
  'offset-face',
  'resize-blend'
];
/** The surface types a rebuilt body's face census names. */
const SURFACE_TYPES = [
  'plane',
  'cylinder',
  'cone',
  'sphere',
  'torus',
  'bspline'
];
const SPEC_KEYS = ['op', 'bodyId', 'face', 'value', 'concavity'];
const SELECTOR_KEYS = ['surfaceType', 'radius', 'normal', 'center', 'nearest'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(
      `Edit spec: "${field}" must be a finite number, got ${JSON.stringify(value)}.`
    );
  return value;
}

function vector(value: unknown, field: string): Vector3 {
  if (!isRecord(value))
    throw new Error(
      `Edit spec: "${field}" must be an {x, y, z} vector, got ${JSON.stringify(value)}.`
    );
  const extra = Object.keys(value).filter(
    (key) => !['x', 'y', 'z'].includes(key)
  );
  if (extra.length)
    throw new Error(
      `Edit spec: "${field}" has unknown keys ${extra.join(', ')}.`
    );
  return {
    x: finite(value.x, `${field}.x`),
    y: finite(value.y, `${field}.y`),
    z: finite(value.z, `${field}.z`)
  };
}

function unknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string
): void {
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length)
    throw new Error(
      `Edit spec: unknown ${field} key(s) ${extra.join(', ')}; allowed: ${allowed.join(', ')}.`
    );
}

/**
 * Checks a whole edit spec before anything is loaded or written: a known
 * `op` and surface type, finite numbers, complete vectors, and only the
 * fields each op reads. A malformed selector must fail here rather than
 * rank faces by NaN and pick one.
 */
export function validateReplayEditSpec(spec: unknown): ReplayEditSpec {
  if (!isRecord(spec)) throw new Error('Edit spec: must be a JSON object.');
  unknownKeys(spec, SPEC_KEYS, 'edit');
  const op = spec.op;
  if (typeof op !== 'string' || !EDIT_OPS.includes(op as ReplayEditOp))
    throw new Error(
      `Edit spec: "op" must be one of ${EDIT_OPS.join(', ')}, got ${JSON.stringify(op)}.`
    );
  if (spec.bodyId !== undefined && typeof spec.bodyId !== 'string')
    throw new Error('Edit spec: "bodyId" must be a string.');
  const value = finite(spec.value, 'value');
  if (spec.concavity !== undefined) {
    if (op !== 'resize-cylinder')
      throw new Error(
        'Edit spec: "concavity" applies to resize-cylinder only.'
      );
    if (spec.concavity !== 'hole' && spec.concavity !== 'boss')
      throw new Error('Edit spec: "concavity" must be "hole" or "boss".');
  }
  const face = spec.face;
  if (!isRecord(face))
    throw new Error('Edit spec: "face" must be a face selector object.');
  unknownKeys(face, SELECTOR_KEYS, 'face');
  if (
    typeof face.surfaceType !== 'string' ||
    !SURFACE_TYPES.includes(face.surfaceType)
  )
    throw new Error(
      `Edit spec: "face.surfaceType" must be one of ${SURFACE_TYPES.join(', ')}, got ${JSON.stringify(face.surfaceType)}.`
    );
  const selector: ReplayFaceSelector = { surfaceType: face.surfaceType };
  if (face.radius !== undefined)
    selector.radius = finite(face.radius, 'face.radius');
  if (face.normal !== undefined)
    selector.normal = vector(face.normal, 'face.normal');
  if (face.center !== undefined)
    selector.center = vector(face.center, 'face.center');
  if (face.nearest !== undefined)
    selector.nearest = vector(face.nearest, 'face.nearest');
  if (op === 'resize-cylinder' && selector.surfaceType !== 'cylinder')
    throw new Error('Edit spec: resize-cylinder needs a cylinder face.');
  if (op === 'offset-face' && selector.surfaceType !== 'plane')
    throw new Error('Edit spec: offset-face needs a plane face.');
  return {
    op: op as ReplayEditOp,
    ...(spec.bodyId !== undefined ? { bodyId: spec.bodyId } : {}),
    face: selector,
    value,
    ...(spec.concavity !== undefined ? { concavity: spec.concavity } : {})
  };
}

/** The real path `path` names, following symlinks (its directory's, when absent). */
function canonicalPath(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  try {
    return join(realpathSync(dirname(absolute)), basename(absolute));
  } catch {
    return absolute;
  }
}

/** Whether two existing paths are one file (a hard link shares dev + ino). */
function sameFile(a: string, b: string): boolean {
  try {
    const left = statSync(a, { bigint: true });
    const right = statSync(b, { bigint: true });
    return left.dev === right.dev && left.ino === right.ino;
  } catch {
    return false;
  }
}

/** The refusal for an export path something already occupies. */
function existsMessage(path: string, detail = ''): string {
  return `${path} already exists${detail}; choose a new path or delete the old arena.`;
}

/**
 * An early, friendlier refusal of an arena path that already exists, and
 * of one that is the project itself. Not the safety decision: paths can
 * alias in ways no path check sees, and can change before the write, so
 * `writeArenaFile`'s exclusive create is what guarantees an export never
 * replaces anything.
 */
function checkExportPath(options: ReplayOptions): void {
  if (typeof options.exportArena !== 'string') return;
  const target = canonicalPath(options.exportArena);
  if (
    target === canonicalPath(options.projectPath) ||
    sameFile(target, options.projectPath)
  )
    throw new Error(
      existsMessage(options.exportArena, ' (it is the project being replayed)')
    );
  if (existsSync(target)) throw new Error(existsMessage(options.exportArena));
}

/** A fresh arena file name: a timestamp and a random suffix. */
function freshArenaName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `body-${stamp}-${randomBytes(4).toString('hex')}.arena`;
}

// ------------------------------------------------------------- kernel

/**
 * The pinned `remus-wasm` package version, as the app's build reads it
 * (`OZ_REMUS_VERSION` in apps/web/vite.config.ts), or the local overlay's
 * when `REMUS_WASM_PKG` points the run at one. The app's kernel version
 * gates (`supportsBlendGroupEdits`, ...) read this.
 */
export function pinnedKernelVersion(): string {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const overlay = process.env.REMUS_WASM_PKG;
  const path = overlay
    ? join(resolve(root, overlay), 'package.json')
    : join(
        root,
        'packages/kernel-adapter/node_modules/remus-wasm/package.json'
      );
  const version = (
    JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
  ).version;
  if (typeof version !== 'string')
    throw new Error(`No kernel version in ${path}.`);
  return version;
}

/**
 * The process-wide text font provider the replays share. The provider is
 * one global, so concurrent replays use one library that only grows, and
 * the provider stays installed until the last replay that needs it ends:
 * a second replay can neither replace the first one's faces nor clear the
 * provider under it.
 */
let sharedFonts: { library: FontLibrary; users: number } | null = null;

/**
 * Installs the shared text font provider and loads every face the document
 * names, as the geometry worker does before each rebuild
 * (`preloadDocumentFonts`): without it every text profile rebuilds to
 * nothing. Fonts come from the bundled files rather than the network.
 * Returns the release.
 */
async function preloadFonts(document: ProjectDocument): Promise<() => void> {
  const faces = documentFontFaces(document);
  if (faces.length === 0) return () => undefined;
  if (!sharedFonts) {
    const library = new FontLibrary(nodeFontDataSource());
    setTextFontProvider((family, style) => library.peek(family, style));
    sharedFonts = { library, users: 0 };
  }
  const held = sharedFonts;
  held.users += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.users -= 1;
    if (held.users === 0 && sharedFonts === held) {
      sharedFonts = null;
      setTextFontProvider(null);
    }
  };
  await Promise.all(
    faces.map(({ family, style }) =>
      held.library.load(family, style).catch(() => undefined)
    )
  );
  return release;
}

// ------------------------------------------------------------- loading

interface LoadedProject {
  document: ProjectDocument;
  sources: Map<string, Uint8Array>;
}

/**
 * Creates `path` and writes the arena through the descriptor that created
 * it. The create is exclusive (`O_CREAT | O_EXCL`), so any existing entry
 * at the path, whichever view of the filesystem makes it the project or
 * another file, and a final symlink included, refuses the write without
 * touching it. The mode leaves permissions to the process umask.
 */
export function writeArenaFile(path: string, bytes: Uint8Array): void {
  let fd: number;
  try {
    fd = openSync(
      path,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o666
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(existsMessage(path), { cause: error });
    throw error;
  }
  let written = false;
  try {
    writeFileSync(fd, bytes);
    written = true;
  } finally {
    closeSync(fd);
    // A failed write (a full disk) leaves no partial arena behind. The file
    // is the one this call just created exclusively, so removing it touches
    // nothing that existed before.
    if (!written) rmSync(path, { force: true });
  }
}

/**
 * Writes the arena where `exportArena` says, returning the path written: a
 * fresh name in a `{ directory }` (retrying the vanishingly unlikely clash).
 */
function exportArenaFile(
  exportArena: string | { directory: string },
  bytes: Uint8Array
): string {
  if (typeof exportArena === 'string') {
    writeArenaFile(exportArena, bytes);
    return exportArena;
  }
  // Resolve the directory first, so a symlink followed by `..` names the
  // directory the filesystem walks to, not the one `join` would spell.
  const directory = realpathSync(exportArena.directory);
  for (let attempt = 0; ; attempt += 1) {
    const path = join(directory, freshArenaName());
    try {
      writeArenaFile(path, bytes);
      return path;
    } catch (error) {
      if (
        attempt >= 4 ||
        (error as { cause?: NodeJS.ErrnoException }).cause?.code !== 'EEXIST'
      )
        throw error;
    }
  }
}

/** Reads an `.openzcad` backup with the app's own parser and checks. */
export async function loadProject(path: string): Promise<LoadedProject> {
  const backup = await parseProjectBackup(readFileSync(path, 'utf8'));
  const sources = new Map<string, Uint8Array>();
  for (const source of backup.sources ?? [])
    sources.set(source.sha256, await backupSourceBytes(source));
  return { document: normalizeDocument(backup.document), sources };
}

function census(body: BodyRepresentation): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const face of body.topology?.faces ?? []) {
    const type = face.geometry?.surfaceType ?? 'unknown';
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
  );
}

function bodyReports(derived: DerivedState): ReplayBodyReport[] {
  return Object.entries(derived.bodyRepresentations).map(([id, body]) => ({
    id,
    name: body.name,
    consumed: body.consumed === true,
    volume: requireExactBody(body).volume,
    faces: census(requireExactBody(body))
  }));
}

// ------------------------------------------------------------- face pick

const NORMAL_ALIGNMENT = 1 - 1e-6;
const CENTER_TOLERANCE = 1e-4;
const TIE_TOLERANCE = 1e-6;

function gap(a: Vector3, b: Vector3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function faceRadius(face: FaceTopology): number | undefined {
  const geometry = face.geometry;
  return geometry?.featureType === 'blend'
    ? (geometry.blendRadius ?? geometry.radius)
    : geometry?.radius;
}

function describeFace(face: FaceTopology): string {
  const g = face.geometry;
  const parts = [`${g?.surfaceType ?? 'unknown'}`];
  const radius = faceRadius(face);
  if (radius !== undefined) parts.push(`radius ${radius}`);
  if (g?.featureType) parts.push(g.featureType);
  if (g?.normal)
    parts.push(`normal (${g.normal.x}, ${g.normal.y}, ${g.normal.z})`);
  if (g?.center)
    parts.push(`center (${g.center.x}, ${g.center.y}, ${g.center.z})`);
  return parts.join(', ');
}

/**
 * The one face of `body` the selector names. Fails with the candidates
 * listed when none or several match, so the spec can be tightened.
 */
export function resolveReplayFace(
  body: BodyRepresentation,
  selector: ReplayFaceSelector
): FaceTopology {
  const faces = body.topology?.faces ?? [];
  const typed = faces.filter(
    (face) => face.geometry?.surfaceType === selector.surfaceType
  );
  let matches = typed.filter((face) => {
    const g = face.geometry!;
    if (selector.radius !== undefined) {
      const radius = faceRadius(face);
      if (
        radius === undefined ||
        Math.abs(radius - selector.radius) >
          1e-6 * Math.max(1, Math.abs(selector.radius))
      )
        return false;
    }
    if (selector.normal) {
      const n = g.normal;
      if (
        !n ||
        n.x * selector.normal.x +
          n.y * selector.normal.y +
          n.z * selector.normal.z <=
          NORMAL_ALIGNMENT
      )
        return false;
    }
    if (selector.center && gap(g.center, selector.center) > CENTER_TOLERANCE)
      return false;
    return true;
  });
  if (selector.nearest && matches.length > 1) {
    const target = selector.nearest;
    const ranked = matches
      .map((face) => ({ face, d: gap(face.geometry!.center, target) }))
      .sort((a, b) => a.d - b.d);
    // Coordinates near the float limit overflow every distance; ranking
    // Infinity against Infinity would pick a face by list order.
    if (ranked.some((entry) => !Number.isFinite(entry.d)))
      throw new Error(
        `"nearest" ${JSON.stringify(target)} is too far out to rank faces by distance; give a point near the face.`
      );
    matches =
      ranked.length > 1 && ranked[1]!.d - ranked[0]!.d <= TIE_TOLERANCE
        ? ranked
            .filter((entry) => entry.d - ranked[0]!.d <= TIE_TOLERANCE)
            .map((entry) => entry.face)
        : [ranked[0]!.face];
  }
  if (matches.length === 1) return matches[0]!;
  const listed = (matches.length === 0 ? typed : matches)
    .slice(0, 20)
    .map((face) => `  - ${describeFace(face)}`)
    .join('\n');
  throw new Error(
    matches.length === 0
      ? `No ${selector.surfaceType} face of body ${body.bodyId} matches ${JSON.stringify(selector)}. ` +
          `${typed.length} ${selector.surfaceType} face(s):\n${listed}`
      : `${matches.length} faces of body ${body.bodyId} match ${JSON.stringify(selector)}; ` +
          `add radius, normal, center or nearest:\n${listed}`
  );
}

// ------------------------------------------------------------- commands

function targetBody(
  document: ProjectDocument,
  derived: DerivedState,
  spec?: string
): BodyId {
  if (spec) {
    if (!derived.bodyRepresentations[spec as BodyId])
      throw new Error(
        `Body ${spec} is not in the rebuilt document; bodies: ${Object.keys(derived.bodyRepresentations).join(', ')}.`
      );
    return spec as BodyId;
  }
  const live = document.bodyOrder.filter((id) => {
    const body = derived.bodyRepresentations[id];
    return body !== undefined && body.consumed !== true;
  });
  if (live.length !== 1)
    throw new Error(
      `The document has ${live.length} live bodies; name one with "bodyId": ${live.join(', ')}.`
    );
  return live[0]!;
}

/**
 * Whether the wall faces its material outward (a boss) or inward (a hole),
 * read by classifying a point just inside and just outside the wall at its
 * published centre. Throws when the two probes do not disagree.
 */
function inferConcavity(
  kernel: RemusKernel,
  solid: number,
  face: FaceTopology
): 'hole' | 'boss' {
  const g = face.geometry!;
  const start = g.axisStart!;
  const end = g.axisEnd!;
  const radius = g.radius!;
  const axis = { x: end.x - start.x, y: end.y - start.y, z: end.z - start.z };
  const length = Math.hypot(axis.x, axis.y, axis.z);
  const u = { x: axis.x / length, y: axis.y / length, z: axis.z / length };
  const along =
    (g.center.x - start.x) * u.x +
    (g.center.y - start.y) * u.y +
    (g.center.z - start.z) * u.z;
  const foot = {
    x: start.x + u.x * along,
    y: start.y + u.y * along,
    z: start.z + u.z * along
  };
  const radial = {
    x: g.center.x - foot.x,
    y: g.center.y - foot.y,
    z: g.center.z - foot.z
  };
  const radialLength = Math.hypot(radial.x, radial.y, radial.z);
  if (radialLength < 1e-9)
    throw new Error('Cannot infer concavity; give "concavity" in the edit.');
  const step = Math.max(1e-3 * radius, 1e-4);
  const probe = (r: number) =>
    kernel.classifyPoint(
      solid,
      foot.x + (radial.x / radialLength) * r,
      foot.y + (radial.y / radialLength) * r,
      foot.z + (radial.z / radialLength) * r,
      1e-7
    );
  const inner = probe(radius - step);
  const outer = probe(radius + step);
  if (inner === 'inside' && outer === 'outside') return 'boss';
  if (inner === 'outside' && outer === 'inside') return 'hole';
  throw new Error(
    `Cannot infer concavity (probes read ${inner} and ${outer}); give "concavity" in the edit.`
  );
}

/** The app's decision for an edit: the command, and any pre-kernel verdict. */
interface EditPlan {
  command: AnyCommand;
  route: ReplayEditRoute;
  /**
   * The features the app validates the rebuild by (`affectedFeatureTargets`
   * of the edited source feature); absent for a plain direct edit, judged
   * by its own label and body.
   */
  validationTargets?: AffectedFeatureTarget[];
  /** Set when the app stops before the rebuild. */
  preflight?:
    { outcome: 'refused'; message: string } | { outcome: 'unchanged' };
}

const vec3 = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

function editPlan(
  document: ProjectDocument,
  bodyId: BodyId,
  face: FaceTopology,
  spec: ReplayEditSpec,
  live: ReturnType<typeof liveBodySolid>,
  kernelVersion: string
): EditPlan {
  const g = face.geometry!;
  const identity = {
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {})
  };
  switch (spec.op) {
    case 'resize-cylinder': {
      if (g.radius === undefined || !g.axisStart || !g.axisEnd)
        throw new Error(
          'The picked face publishes no cylinder radius and axis.'
        );
      const concavity =
        spec.concavity ??
        (g.featureType === 'through-hole'
          ? 'hole'
          : live
            ? inferConcavity(live.kernel, live.solid, face)
            : (() => {
                throw new Error(
                  'No exact solid to infer concavity from; give "concavity".'
                );
              })());
      // The app's own decision (`buildCylinderRadiusCommand`): a through
      // hole, the source primitive's radius, or a local wall resize.
      const plan = cylinderRadiusCommand(
        document,
        {
          bodyId,
          hash: face.hash,
          ...(face.reference ? { reference: face.reference } : {}),
          radius: g.radius,
          axisStart: vec3(g.axisStart),
          axisEnd: vec3(g.axisEnd),
          concavity,
          ...(g.featureType ? { featureType: g.featureType } : {}),
          ...(g.diameter !== undefined ? { diameter: g.diameter } : {})
        },
        spec.value,
        kernelVersion
      );
      if (!plan) throw new Error('The app would not resize this wall.');
      const route: ReplayEditRoute =
        plan.edit === 'primitive-parameter'
          ? 'primitive-dimension'
          : 'direct-edit';
      // The commit's checks before the kernel (`handleCylinderRadiusCommit`).
      if (isUnchangedCylinderRadius(spec.value, g.radius, plan.edit))
        return {
          command: plan.command,
          route,
          preflight: { outcome: 'unchanged' }
        };
      if (!isValidCylinderRadius(spec.value, g.radius))
        return {
          command: plan.command,
          route,
          preflight: { outcome: 'refused', message: CYLINDER_RADIUS_TOO_SMALL }
        };
      // As `handleCylinderRadiusCommit` passes them.
      return {
        command: plan.command,
        route,
        ...(plan.sourceFeatureId
          ? {
              validationTargets: affectedFeatureTargets(
                document,
                plan.sourceFeatureId
              )
            }
          : {})
      };
    }
    case 'resize-blend': {
      const carrier = blendCarrierSnapshot(g);
      if (!carrier)
        throw new Error('The picked face is not a recognized analytic blend.');
      return {
        route: 'direct-edit',
        command: commandFactories.directEditBody({
          name: spec.value <= 1e-9 ? 'Remove Blend' : 'Resize Blend',
          targetBodyId: bodyId,
          operation: {
            kind: 'resize-blend',
            ...identity,
            surfaceClass: carrier.surfaceClass,
            recordedRadius: carrier.radius,
            recordedCenter: carrier.center,
            recordedAxis: carrier.axis,
            newRadius: spec.value
          }
        })
      };
    }
    case 'offset-face': {
      // The app's own planner (`buildOffsetEditPlan`): a primitive's cap
      // becomes a dimension edit, an extrude's far cap a distance edit,
      // anything else a direct `offset-face`.
      const sampledShoulder = sampledShoulderMove(
        document.derived.bodyRepresentations[bodyId]?.topology,
        face,
        spec.value,
        kernelVersion
      );
      const plan = planFaceOffset({
        document,
        bodyId,
        face,
        faceHash: face.hash,
        offset: spec.value,
        localOnly: sampledShoulder
      });
      if (!plan) throw new Error('The app would not offset this face.');
      // The app reports this sentence and never rebuilds
      // (`handleViewerOffsetCommit`).
      if (plan.kind !== 'direct-edit' && plan.preflightRejection)
        return {
          command: plan.command,
          route: plan.kind,
          preflight: { outcome: 'refused', message: plan.preflightRejection }
        };
      // As `buildOffsetEditPlan` hands them to the commit.
      const validationTargets =
        plan.kind === 'primitive-dimension'
          ? affectedFeatureTargets(
              plan.command.commands ? plan.command.apply(document) : document,
              plan.primitive.featureId
            )
          : plan.kind === 'extrude-distance' || plan.kind === 'gear-width'
            ? affectedFeatureTargets(document, plan.feature.featureId)
            : undefined;
      return {
        command: plan.command,
        route: plan.kind,
        ...(validationTargets ? { validationTargets } : {})
      };
    }
  }
}

function refusalRecord(
  record: NonNullable<FeatureWarning['kernelRefusal']> | undefined
): ReplayRefusal | null {
  if (!record) return null;
  const loose = record as typeof record & {
    refusalKind?: unknown;
    cause?: unknown;
  };
  return {
    ...record,
    ...(typeof loose.refusalKind === 'string'
      ? { refusalKind: loose.refusalKind }
      : {}),
    ...(typeof loose.cause === 'string' ? { cause: loose.cause } : {})
  };
}

// ------------------------------------------------------------- previews

function runPreviews(
  arena: Uint8Array,
  faceHash: number,
  face: FaceTopology,
  spec: ReplayEditSpec,
  values: readonly number[]
): ReplayPreviewReport {
  const kernel = new RemusKernel();
  try {
    const [solid] = Array.from(kernel.deserializeSolids(arena));
    if (solid === undefined) throw new Error('The arena holds no solid.');
    const handle = resolveFaceByFingerprint(kernel, solid, faceHash);
    const started = performance.now();
    let prepared: number;
    try {
      prepared =
        spec.op === 'resize-cylinder'
          ? kernel.prepareResizeCylindricalFace(solid, handle)
          : spec.op === 'resize-blend'
            ? kernel.prepareResizeBlend(solid, handle, faceRadius(face)!)
            : kernel.prepareMoveFaces(solid, Uint32Array.of(handle));
    } catch (error) {
      return {
        kernel: 'arena-copy',
        prepareMs: Math.round(performance.now() - started),
        prepareError: String(error),
        rows: []
      };
    }
    const prepareMs = Math.round(performance.now() - started);
    const rows = values.map((value): ReplayPreviewRow => {
      const t = performance.now();
      try {
        const preview =
          spec.op === 'offset-face'
            ? kernel.moveFacesPrepared(prepared, value)
            : kernel.previewPreparedGroupEdit(prepared, value);
        const ms = Math.round(performance.now() - t);
        return {
          value,
          outcome: 'built',
          ms,
          valid: kernel.validateSolidRelaxed(preview) === 0,
          volume: kernel.volume(preview, 0.01)
        };
      } catch (error) {
        return {
          value,
          outcome: 'refused',
          ms: Math.round(performance.now() - t),
          valid: null,
          volume: null,
          error: String(error)
        };
      }
    });
    if (spec.op === 'offset-face') kernel.releasePreparedMove(prepared);
    else kernel.releasePreparedGroupEdit(prepared);
    return { kernel: 'arena-copy', prepareMs, rows };
  } finally {
    kernel.free();
  }
}

// ------------------------------------------------------------- replay

export async function replayProject(
  options: ReplayOptions
): Promise<ReplayReport> {
  if (options.previewRadii?.length && options.edit === undefined)
    throw new Error('Previews need an edit to say which face to drag.');
  for (const value of options.previewRadii ?? [])
    finite(value, 'preview value');
  // Everything the caller gave is checked before anything is read or
  // written: a bad spec or export path must not cost a rebuild, or a file.
  // Only an absent edit means export-only: an edit given as `null` (or any
  // other value) is validated, and refused.
  const spec =
    options.edit !== undefined
      ? validateReplayEditSpec(options.edit)
      : undefined;
  checkExportPath(options);
  const kernelVersion = pinnedKernelVersion();
  const { document, sources } = await loadProject(options.projectPath);
  const adapter: ExactKernelAdapter = await createExactKernelAdapter({
    resolveSourceBytes: async (ref) => {
      const bytes = sources.get(ref.checksumSha256);
      if (!bytes)
        throw Object.assign(new Error('Source missing from the backup.'), {
          permanent: true
        });
      return bytes;
    }
  });
  const uninstallFonts = await preloadFonts(document);
  try {
    const t0 = performance.now();
    const before = await adapter.syncDocument(document);
    const report: ReplayReport = {
      kernelVersion,
      rebuildMs: Math.round(performance.now() - t0),
      bodies: bodyReports(before),
      warnings: [...before.warnings]
    };
    const wantsBody = spec !== undefined || options.exportArena !== undefined;
    if (!wantsBody) return report;

    // The document the app edits carries the rebuilt projection, which its
    // planners read (lineage, face topology).
    const base: ProjectDocument = { ...document, derived: before };
    const bodyId = targetBody(document, before, spec?.bodyId);
    // Read the handles now: the edit's sync retires them.
    const live = liveBodySolid(adapter, bodyId);
    const arena =
      live && (options.exportArena || options.previewRadii?.length)
        ? live.kernel.serializeSolids(Uint32Array.of(live.solid)).slice()
        : null;
    if (options.exportArena && !arena)
      throw new Error(`Body ${bodyId} has no single exact solid to export.`);

    // Pick the face and plan the edit before writing anything.
    const picked = spec
      ? (() => {
          const body = before.bodyRepresentations[bodyId]!;
          const face = resolveReplayFace(body, spec.face);
          return {
            face,
            plan: editPlan(base, bodyId, face, spec, live, kernelVersion)
          };
        })()
      : null;

    if (options.exportArena && arena) {
      checkExportPath(options);
      const path = exportArenaFile(options.exportArena, arena);
      report.arena = { path, bytes: arena.length };
    }
    if (!spec || !picked) return report;

    const { face, plan } = picked;
    const command = plan.command;
    const label = command.label;
    const faceReport: ReplayEditReport['face'] = {
      hash: face.hash,
      surfaceType: face.geometry!.surfaceType,
      ...(face.geometry?.radius !== undefined
        ? { radius: face.geometry.radius }
        : {}),
      ...(face.geometry?.blendRadius !== undefined
        ? { blendRadius: face.geometry.blendRadius }
        : {})
    };
    if (plan.preflight) {
      report.edit = {
        spec,
        bodyId,
        face: faceReport,
        command: { kind: command.kind, label },
        route: plan.route,
        outcome: plan.preflight.outcome,
        refusedBy:
          plan.preflight.outcome === 'refused' ? 'app-preflight' : null,
        message:
          plan.preflight.outcome === 'refused' ? plan.preflight.message : null,
        kernelRefusal: null,
        featureWarnings: [],
        ms: 0,
        volumeAfter: null
      };
    } else {
      const featureId = createdFeatureId(command);
      const manager = new CommandManager(base);
      manager.execute(command);
      const t1 = performance.now();
      // The app's edit check: lineage for the edited body, carry proposed.
      const after = await adapter.syncDocument(
        manager.document,
        undefined,
        undefined,
        undefined,
        { lineageDemand: [bodyId], proposeCarry: true }
      );
      const ms = Math.round(performance.now() - t1);
      // The app's commit judgement (`useDirectEditCommit`), with the same
      // validation targets: a downstream feature the edit breaks refuses
      // the edit even when the edited body itself is still published.
      const rejection = directEditVerdict({
        command,
        targetBodyId: bodyId,
        derived: after,
        base,
        documentMoved: false,
        ...(plan.validationTargets
          ? { validationTargets: plan.validationTargets }
          : {})
      });
      const own = (after.featureWarnings ?? []).filter((warning) =>
        featureId
          ? warning.featureId === featureId
          : warning.featureName === label
      );
      // The kernel record of the feature the refusal names, else the edit's.
      const named = rejection?.culprit
        ? (after.featureWarnings ?? []).filter(
            (warning) => warning.featureId === rejection.culprit!.featureId
          )
        : [];
      const refusing = [...named, ...own].find(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'refusal'
      );
      report.edit = {
        spec,
        bodyId,
        face: faceReport,
        command: { kind: command.kind, label },
        route: plan.route,
        outcome: rejection ? 'refused' : 'built',
        refusedBy: rejection ? 'rebuild' : null,
        message: rejection?.message ?? null,
        kernelRefusal: refusalRecord(refusing?.kernelRefusal),
        featureWarnings: [...new Set([...own, ...named])].map(
          ({ kind, message }) => ({ kind, message })
        ),
        ms,
        volumeAfter: after.bodyRepresentations[bodyId]?.volume ?? null
      };
    }

    if (options.previewRadii?.length) {
      if (!arena)
        throw new Error(`Body ${bodyId} has no single exact solid to preview.`);
      report.preview = runPreviews(
        arena,
        face.hash,
        face,
        spec,
        options.previewRadii
      );
    }
    return report;
  } finally {
    uninstallFonts();
    adapter.dispose();
  }
}
