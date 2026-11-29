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

import { readFileSync, writeFileSync } from 'node:fs';

import {
  CommandManager,
  commandFactories,
  type AnyCommand
} from '@openzcad/command-system';
import { normalizeDocument } from '@openzcad/document-core';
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
  createdFeatureId,
  directEditRejection
} from '../../apps/web/src/lib/directEdit';
import { validatedFeatureRejection } from '../../apps/web/src/lib/featureValidation';
import { planFaceOffset } from '../../apps/web/src/lib/interaction/faceOffsetPlan';
import {
  backupFileBytes,
  parseProjectBackup
} from '../../apps/web/src/lib/projectBackup';
import { resolveFaceByFingerprint } from '../../packages/kernel-adapter/src/exact-direct-edit-ops';
import { blendCarrierSnapshot } from '../../packages/kernel-adapter/src/exact-measure';
import { RemusKernel } from '../../packages/kernel-adapter/src/remus-runtime';
import { liveBodySolid } from './exact-adapter-access';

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

export interface ReplayEditReport {
  spec: ReplayEditSpec;
  bodyId: string;
  /** The picked face, as the rebuilt body publishes it. */
  face: { hash: number; surfaceType: string } & Partial<
    Record<'radius' | 'blendRadius', number>
  >;
  /** The command the app's route produced (`feature.direct-edit`, ...). */
  command: { kind: string; label: string };
  outcome: 'built' | 'refused';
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
  /** Writes the pre-edit target body's arena document here. */
  exportArena?: string;
  /** Values for the prepared live-drag path, in order (needs `edit`). */
  previewRadii?: readonly number[];
}

// ------------------------------------------------------------- loading

interface LoadedProject {
  document: ProjectDocument;
  sources: Map<string, Uint8Array>;
}

/** Reads an `.openzcad` backup with the app's own parser and checks. */
export async function loadProject(path: string): Promise<LoadedProject> {
  const backup = await parseProjectBackup(readFileSync(path, 'utf8'));
  const sources = new Map<string, Uint8Array>();
  for (const source of backup.sources ?? [])
    sources.set(source.sha256, backupFileBytes(source));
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
    volume: body.volume,
    faces: census(body)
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

function editCommand(
  document: ProjectDocument,
  bodyId: BodyId,
  face: FaceTopology,
  spec: ReplayEditSpec,
  live: ReturnType<typeof liveBodySolid>
): AnyCommand {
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
      return commandFactories.directEditBody({
        name: 'Resize cylindrical face',
        targetBodyId: bodyId,
        operation: {
          kind: 'resize-cylindrical-face',
          ...identity,
          sourceRadius: g.radius,
          sourceAxisStart: g.axisStart,
          sourceAxisEnd: g.axisEnd,
          concavity,
          radius: spec.value
        }
      });
    }
    case 'resize-blend': {
      const carrier = blendCarrierSnapshot(g);
      if (!carrier)
        throw new Error('The picked face is not a recognized analytic blend.');
      return commandFactories.directEditBody({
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
      });
    }
    case 'offset-face': {
      // The app's own planner: a primitive's cap becomes a dimension edit,
      // anything else a direct `offset-face`.
      const plan = planFaceOffset({
        document,
        bodyId,
        face,
        faceHash: face.hash,
        offset: spec.value
      });
      if (!plan) throw new Error('The app would not offset this face.');
      return plan.command;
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
  if (options.previewRadii?.length && !options.edit)
    throw new Error('Previews need an edit to say which face to drag.');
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
  try {
    const t0 = performance.now();
    const before = await adapter.syncDocument(document);
    const report: ReplayReport = {
      rebuildMs: Math.round(performance.now() - t0),
      bodies: bodyReports(before),
      warnings: [...before.warnings]
    };
    const wantsBody =
      options.edit !== undefined || options.exportArena !== undefined;
    if (!wantsBody) return report;

    const bodyId = targetBody(document, before, options.edit?.bodyId);
    // Read the handles now: the edit's sync retires them.
    const live = liveBodySolid(adapter, bodyId);
    const arena =
      live && (options.exportArena || options.previewRadii?.length)
        ? live.kernel.serializeSolids(Uint32Array.of(live.solid)).slice()
        : null;
    if (options.exportArena) {
      if (!arena)
        throw new Error(`Body ${bodyId} has no single exact solid to export.`);
      writeFileSync(options.exportArena, arena);
      report.arena = { path: options.exportArena, bytes: arena.length };
    }
    if (!options.edit) return report;

    const spec = options.edit;
    const body = before.bodyRepresentations[bodyId]!;
    const face = resolveReplayFace(body, spec.face);
    const command = editCommand(document, bodyId, face, spec, live);
    const label = command.label;
    const featureId = createdFeatureId(command);
    const manager = new CommandManager(document);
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
    const bodyPresent = after.bodyRepresentations[bodyId] !== undefined;
    const rejection =
      directEditRejection({
        label,
        warnings: after.warnings,
        ...(after.featureWarnings
          ? { featureWarnings: after.featureWarnings }
          : {}),
        ...(featureId ? { featureId } : {}),
        bodyPresent,
        documentMoved: false
      }) ?? null;
    const own = (after.featureWarnings ?? []).filter((warning) =>
      featureId
        ? warning.featureId === featureId
        : warning.featureName === label
    );
    const refusing = own.find(
      (warning) => warning.kind === 'build-failed' || warning.kind === 'refusal'
    );
    const worded = rejection
      ? (validatedFeatureRejection({
          featureName: label,
          ...(featureId ? { featureId } : {}),
          warnings: after.warnings,
          ...(after.featureWarnings
            ? { featureWarnings: after.featureWarnings }
            : {}),
          bodyPresent,
          documentMoved: false
        })?.message ?? rejection)
      : null;
    report.edit = {
      spec,
      bodyId,
      face: {
        hash: face.hash,
        surfaceType: face.geometry!.surfaceType,
        ...(face.geometry?.radius !== undefined
          ? { radius: face.geometry.radius }
          : {}),
        ...(face.geometry?.blendRadius !== undefined
          ? { blendRadius: face.geometry.blendRadius }
          : {})
      },
      command: { kind: command.kind, label },
      outcome: rejection ? 'refused' : 'built',
      message: worded,
      kernelRefusal: refusalRecord(refusing?.kernelRefusal),
      featureWarnings: own.map(({ kind, message }) => ({ kind, message })),
      ms,
      volumeAfter: after.bodyRepresentations[bodyId]?.volume ?? null
    };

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
    adapter.dispose();
  }
}
