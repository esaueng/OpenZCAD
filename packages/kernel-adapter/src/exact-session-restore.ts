/**
 * Matching a restored session against the projection it was captured with
 * (`exact-session-snapshot.ts`), and the tables a capture stores for that
 * match. Only a reopen that restores a session or an idle capture needs
 * them, so the adapter loads this on demand and it stays out of the exact
 * chunk.
 */
import {
  isExactBody,
  isFeatureRollbackSuppressed,
  type FeatureNode,
  nowIso,
  type BodyId,
  type BodyTopology,
  type DerivedState,
  type GeometryBodyRepresentation,
  type GeometryReadyState
} from '@openzcad/shared';
import type { ExactBuildResult } from './exact-types';
import type {
  BodyMeasurementTopology,
  PersistedBodyMeasurement,
  PersistedHistorySession
} from './exact-session-snapshot';
import {
  denseEvery,
  isObject,
  isShape,
  measurementsDigest,
  signatureValue,
  MEASUREMENT_TOPOLOGY_KEYS
} from './exact-session-values';

/**
 * Relative agreement required of floating-point measurements (volumes, face
 * and edge measurements, witness positions). The restored topology is the
 * captured one bit for bit, but the kernel's measurement routines are not
 * bit-stable across its cache state: a restored, a replayed and the original
 * session can disagree in the last unit in the last place. Anything beyond
 * this is a different model.
 */
export const PROJECTION_RELATIVE_TOLERANCE = 1e-9;

/**
 * Whether two `projectionSignature`s describe the same model: the same
 * structure, every string, boolean, integer (hashes, ids, counts), lineage
 * name and reference exactly equal, and fractional numbers within
 * {@link PROJECTION_RELATIVE_TOLERANCE}.
 */
export function projectionMatches(stored: string, current: string): boolean {
  if (stored === current) return true;
  let a: unknown;
  let b: unknown;
  try {
    a = JSON.parse(stored);
    b = JSON.parse(current);
  } catch {
    return false;
  }
  return valuesMatch(a, b);
}

/**
 * {@link projectionMatches} on parsed signature values, fractional numbers
 * within `tolerance` (relative, and absolute below one).
 */
function valuesMatch(
  a: unknown,
  b: unknown,
  tolerance = PROJECTION_RELATIVE_TOLERANCE
): boolean {
  const stack: [unknown, unknown][] = [[a, b]];
  while (stack.length > 0) {
    const [left, right] = stack.pop()!;
    if (typeof left === 'number' && typeof right === 'number') {
      if (left === right) continue;
      if (Number.isInteger(left) && Number.isInteger(right)) return false;
      const scale = Math.max(1, Math.abs(left), Math.abs(right));
      if (Math.abs(left - right) > tolerance * scale) return false;
      continue;
    }
    if (left === null || right === null || typeof left !== 'object') {
      if (left !== right) return false;
      continue;
    }
    if (
      typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)
    )
      return false;
    if (Array.isArray(left)) {
      const other = right as unknown[];
      if (left.length !== other.length) return false;
      for (let index = 0; index < left.length; index += 1)
        stack.push([left[index], other[index]]);
      continue;
    }
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const keys = Object.keys(leftRecord);
    if (keys.length !== Object.keys(rightRecord).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(rightRecord, key)) return false;
      stack.push([leftRecord[key], rightRecord[key]]);
    }
  }
  return true;
}

/** A signature body without its measurements: volume and analysis fields. */
function withoutMeasurements(body: unknown): unknown {
  if (!isObject(body)) return body;
  const { volume: _volume, ...rest } = body;
  if (isObject(rest.topology)) {
    const topology: Record<string, unknown> = { ...rest.topology };
    for (const key of MEASUREMENT_TOPOLOGY_KEYS) delete topology[key];
    rest.topology = topology;
  }
  return rest;
}

/**
 * The projection a session was captured with, read body by body, so a
 * restore can show each body as soon as it is measured: a body is shown
 * only when its display geometry and exact topology are the captured
 * body's ({@link geometryMatches}), and a stored measurement is served only
 * when it says what the captured body said ({@link measurementMatches}).
 * The same {@link PROJECTION_RELATIVE_TOLERANCE} applies as to the whole.
 * The complete projection is still matched at the end.
 */
export class CapturedProjection {
  private readonly bodies: Record<string, unknown> | null;

  constructor(signature: string) {
    let bodies: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(signature);
      if (isObject(parsed) && isObject(parsed.bodies)) bodies = parsed.bodies;
    } catch {
      bodies = null;
    }
    this.bodies = bodies;
  }

  private body(bodyId: string): Record<string, unknown> | null {
    const body =
      this.bodies && Object.hasOwn(this.bodies, bodyId)
        ? this.bodies[bodyId]
        : undefined;
    return isObject(body) ? body : null;
  }

  /**
   * Whether `body`, measured from the restored kernel, is the captured body
   * apart from its measurements (which may not be taken yet).
   */
  geometryMatches(bodyId: string, body: unknown): boolean {
    const stored = this.body(bodyId);
    return (
      stored !== null &&
      valuesMatch(
        withoutMeasurements(stored),
        withoutMeasurements(signatureValue(body))
      )
    );
  }

  /**
   * Whether a stored measurement says exactly what the captured body said:
   * every number the same double, no tolerance. A stored measurement is a
   * copy of the captured one, so anything else is not that measurement.
   */
  measurementMatches(
    bodyId: string,
    measurement: PersistedBodyMeasurement
  ): boolean {
    const stored = this.body(bodyId);
    if (!stored) return false;
    const topology = isObject(stored.topology) ? stored.topology : {};
    const measured = signatureValue(measurement.topology);
    if (!isObject(measured)) return false;
    return (
      valuesMatch(stored.volume, signatureValue(measurement.volume), 0) &&
      Object.keys(measured).every((key) =>
        (MEASUREMENT_TOPOLOGY_KEYS as readonly string[]).includes(key)
      ) &&
      MEASUREMENT_TOPOLOGY_KEYS.every((key) =>
        valuesMatch(topology[key], measured[key], 0)
      )
    );
  }
}

/**
 * A session's stored measurements by body, when their digest holds and
 * every record has the expected shape; otherwise none (the restore
 * measures). A body listed twice is dropped.
 */
export function readPersistedMeasurements(
  session: Pick<PersistedHistorySession, 'measurements' | 'measurementsDigest'>
): Map<string, PersistedBodyMeasurement> {
  const byBody = new Map<string, PersistedBodyMeasurement>();
  const { measurements, measurementsDigest: digest } = session;
  if (
    !Array.isArray(measurements) ||
    typeof digest !== 'string' ||
    !denseEvery(
      measurements,
      (item) =>
        isObject(item) &&
        typeof item.bodyId === 'string' &&
        typeof item.inputKey === 'string' &&
        typeof item.volume === 'number' &&
        isObject(item.topology) &&
        !Array.isArray(item.topology) &&
        Object.keys(item.topology).every((key) =>
          (MEASUREMENT_TOPOLOGY_KEYS as readonly string[]).includes(key)
        )
    ) ||
    measurementsDigest(measurements) !== digest
  )
    return byBody;
  const repeated = new Set<string>();
  for (const measurement of measurements) {
    if (byBody.has(measurement.bodyId)) repeated.add(measurement.bodyId);
    byBody.set(measurement.bodyId, measurement);
  }
  for (const bodyId of repeated) byBody.delete(bodyId);
  return byBody;
}

/** The measurement fields of a body's topology, cloned. */
export function measurementTopologyOf(
  topology: BodyTopology | undefined
): BodyMeasurementTopology {
  const picked: Record<string, unknown> = {};
  for (const key of MEASUREMENT_TOPOLOGY_KEYS) {
    if (topology?.[key] !== undefined)
      picked[key] = structuredClone(topology[key]);
  }
  return picked;
}

/**
 * Whether every shape a stored build lists, under a string body id, has
 * the structure a build stores (`isShape`: its solid handles, and when
 * present its lineage, native vertices and mesh reference, of the types
 * the restore reads them as), and whose mesh references are ones the
 * display can show. A stored session's structural check does not read
 * inside the shapes, so storage damage there is found here, before
 * anything reads them: the record is damaged, a rejected restore.
 */
export function buildShapesWellFormed(
  build: Pick<ExactBuildResult, 'shapes'>
): boolean {
  if (!(build.shapes instanceof Map)) return false;
  for (const [bodyId, shape] of build.shapes) {
    if (typeof bodyId !== 'string' || !isShape(shape)) return false;
    // A mesh reference is shown as stored: every coordinate must be one
    // the display can show, and every index a vertex it has.
    const mesh = shape.referenceMesh;
    if (!mesh) continue;
    for (const value of mesh.vertices)
      if (!Number.isFinite(value)) return false;
    const vertices = mesh.vertices.length / 3;
    if (!Number.isInteger(vertices)) return false;
    for (const index of mesh.indices) if (index >= vertices) return false;
  }
  return true;
}

/**
 * A digest of every mesh reference in a build (body id, vertices and
 * indices, bit for bit, with their element types and counts), or null when
 * the build holds none. The element type is part of it: the same bytes read
 * back as other numbers are another mesh.
 */
export function referenceMeshesDigest(
  build: Pick<ExactBuildResult, 'shapes'>
): string | null {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  let length = 0;
  let found = false;
  const mix = (word: number) => {
    h1 = Math.imul(h1 ^ word, 2654435761);
    h2 = Math.imul(h2 ^ word, 1597334677);
    length += 1;
  };
  const words = (view: Float64Array | Uint32Array) => {
    mix(view instanceof Float64Array ? 1 : view instanceof Uint32Array ? 2 : 0);
    mix(view.length);
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const whole = bytes.byteLength >>> 2;
    const aligned =
      bytes.byteOffset % 4 === 0
        ? new Uint32Array(bytes.buffer, bytes.byteOffset, whole)
        : new Uint32Array(bytes.slice(0, whole * 4).buffer);
    mix(bytes.byteLength);
    for (let index = 0; index < aligned.length; index += 1)
      mix(aligned[index]!);
    for (let index = whole * 4; index < bytes.byteLength; index += 1)
      mix(bytes[index]!);
  };
  for (const [bodyId, shape] of build.shapes) {
    const mesh = shape.referenceMesh;
    if (!mesh) continue;
    found = true;
    for (let index = 0; index < bodyId.length; index += 1)
      mix(bodyId.charCodeAt(index));
    words(mesh.vertices);
    words(mesh.indices);
  }
  if (!found) return null;
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `m${length.toString(36)}-${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

/**
 * The measurements a complete projection published, for the bodies whose
 * analysis inputs the sync recorded, with their digest; or nothing.
 */
export function sessionMeasurements(
  derived: DerivedState,
  inputKeys: ReadonlyMap<BodyId, string> | undefined
): Pick<PersistedHistorySession, 'measurements' | 'measurementsDigest'> {
  if (!inputKeys) return {};
  const measurements: PersistedBodyMeasurement[] = [];
  for (const [bodyId, inputKey] of inputKeys) {
    const body = derived.bodyRepresentations[bodyId];
    // A captured projection is exact; a pending body has no measurement. A
    // body whose volume the kernel refused has none to serve either: the
    // restore asks the kernel again.
    if (
      !body ||
      !isExactBody(body) ||
      body.volumeUnavailable ||
      typeof body.volume !== 'number'
    )
      continue;
    measurements.push({
      bodyId,
      inputKey,
      volume: body.volume,
      topology: measurementTopologyOf(body.topology)
    });
  }
  const digest = measurementsDigest(measurements);
  return digest === null || measurements.length === 0
    ? {}
    : { measurements, measurementsDigest: digest };
}

/** The digest of a build's mesh references, when it holds any. */
export function referenceMeshTables(
  build: ExactBuildResult
): Pick<PersistedHistorySession, 'referenceMeshDigest'> {
  const digest = referenceMeshesDigest(build);
  return digest === null ? {} : { referenceMeshDigest: digest };
}

/**
 * How often a restored session republishes the display geometry measured
 * so far. The first body is shown at once; later ones are gathered so the
 * viewer is not handed a publication per small body.
 */
const RESTORE_PUBLICATION_INTERVAL_MS = 400;

/**
 * Display geometry of a restored session, shown body by body as each is
 * measured and found to be the captured body (`syncMeasuredDocument`, only
 * when asked with `progressiveRestore`); copies the analysis cannot change.
 */
export class RestorePublication {
  /** Whether any of it was shown. */
  private published = false;
  private publishedAt = Number.NEGATIVE_INFINITY;
  /** What the last publication showed: its bodies and warnings. */
  private publishedKey = '';
  private meshBytes = 0;
  private readonly shown = new Map<string, GeometryBodyRepresentation>();

  constructor(
    /** The build being restored; its warnings are read when published. */
    private readonly build: Pick<
      ExactBuildResult,
      'warnings' | 'featureWarnings'
    >,
    /** The sync's display geometry by body, in document body order. */
    private readonly geometry: Record<string, GeometryBodyRepresentation>,
    private readonly onGeometryReady: (geometry: GeometryReadyState) => void,
    /**
     * Display mesh shown body by body (`RESTORE_PUBLICATION_MESH_BYTES` in
     * the adapter); past it the rest waits for the end of the display pass.
     */
    private readonly meshBudget: number
  ) {}

  private key(): string {
    return JSON.stringify([
      this.shown.size,
      this.build.warnings,
      this.build.featureWarnings
    ]);
  }

  private publish(): void {
    const bodyRepresentations: Record<string, GeometryBodyRepresentation> = {};
    for (const bodyId of Object.keys(this.geometry)) {
      const body = this.shown.get(bodyId);
      if (body) bodyRepresentations[bodyId] = body;
    }
    this.onGeometryReady({
      bodyRepresentations,
      warnings: [...this.build.warnings],
      featureWarnings: structuredClone(this.build.featureWarnings),
      updatedAt: nowIso(),
      analysis: 'pending'
    });
    this.published = true;
    this.publishedAt = performance.now();
    this.publishedKey = this.key();
  }

  /** Adds a matched body, and shows what is gathered when it is due. */
  admit(bodyId: string): void {
    const body = structuredClone(this.geometry[bodyId]!);
    this.shown.set(bodyId, body);
    this.meshBytes +=
      body.mesh.vertices.byteLength + body.mesh.indices.byteLength;
    // The first body at once, whatever its size; later ones while the
    // stream can still send them as deltas.
    if (
      !this.published ||
      (this.meshBytes <= this.meshBudget &&
        performance.now() - this.publishedAt >= RESTORE_PUBLICATION_INTERVAL_MS)
    )
      this.publish();
  }

  /**
   * At the end of the display pass, shows what is not shown yet and says
   * whether it did. Past the stream's delta base and with nothing left to
   * analyse, it leaves the rest to the complete projection that follows at
   * once: one full send, not two. Nor is what was last shown sent again.
   */
  publishRest(analysisPending: boolean): boolean {
    if (
      (!analysisPending && this.meshBytes > this.meshBudget) ||
      this.key() === this.publishedKey
    )
      return false;
    this.publish();
    return true;
  }

  /**
   * Withdraws everything shown, after the sync failed (refused, threw or
   * was superseded): whatever comes next, the replay or a newer sync,
   * replaces an empty model rather than one that was never matched.
   */
  withdraw(): void {
    if (!this.published) return;
    try {
      this.onGeometryReady({
        bodyRepresentations: {},
        warnings: [],
        featureWarnings: [],
        updatedAt: nowIso(),
        analysis: 'pending'
      });
    } catch {
      // The listener's failure must not mask the sync's own.
    }
  }
}

/**
 * Whether `build`, the state after the whole history, differs from the state
 * at the rollback marker only by the features after it (`paused`, in order),
 * each rollback-paused: a paused feature runs no kernel work and passes no
 * body through, so it changes nothing but appending its "Suppressed" warning
 * (`messageOf`, the build loop's own wording) and that warning's
 * attribution. Each is checked to be exactly what the build loop records,
 * in order, at the end of the lists; anything else (another kind of tail, a
 * warning out of place) answers false. The caller drops those entries from
 * a copy to read the marker's state. `messageOf` is passed in, as is the
 * copy left to the caller, so this module imports nothing from the exact
 * chunk and stays a separate load.
 */
export function endsWithPausedTail(
  build: ExactBuildResult,
  paused: readonly FeatureNode[],
  messageOf: (feature: FeatureNode) => string
): boolean {
  const count = paused.length;
  const warnings = build.warnings;
  const attributed = build.featureWarnings;
  if (count === 0 || warnings.length < count || attributed.length < count)
    return false;
  return paused.every((feature, index) => {
    const message = messageOf(feature);
    const entry = attributed[attributed.length - count + index]!;
    return (
      isFeatureRollbackSuppressed(feature) &&
      warnings[warnings.length - count + index] === message &&
      Object.keys(entry).length === 4 &&
      entry.featureId === feature.featureId &&
      entry.featureName === feature.name &&
      entry.message === message &&
      entry.kind === 'suppressed'
    );
  });
}
