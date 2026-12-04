/**
 * Persisted history sessions: reopening a project without replaying its
 * feature history.
 *
 * Remus can serialize a whole kernel session (`kernel.snapshot()`) and restore
 * it into a fresh kernel with identical handles and journal
 * (`RemusKernel.fromSnapshot`). The adapter pairs those bytes with the JS half
 * of the same state: the build result of the history's last feature, the
 * per-feature digests the history cache matches checkpoints by, the boolean
 * probe signature and the hash-only edge selections the build recorded. A
 * reopened project seeds the history kernel from them as one checkpoint at
 * its last feature, and the ordinary prefix-restore path takes over.
 *
 * Correctness over speed: a session is only seeded when every digest, the
 * probe signature, the parameter scope, the project and the kernel build
 * identity agree. The sync it serves publishes each body's display geometry
 * only once that body matches its part of the {@link projectionSignature}
 * recorded when the session was captured ({@link CapturedProjection}), and
 * completes only once its whole projection does ({@link projectionMatches}).
 * Any refusal, throw or mismatch drops the restored kernel, withdraws what
 * was shown and replays the history as before.
 *
 * Measurements (volume, imported-feature recognition, the opening and the
 * planar distance proofs) are stored with the session
 * ({@link PersistedBodyMeasurement}), so a matching restore does not compute
 * them again. A stored measurement is used only when its digest, its
 * analysis inputs and the captured projection all agree with it; anything
 * else is ignored and measured afresh.
 */
import type { BodyTopology, DerivedState } from '@openzcad/shared';
import type { ExactBuildResult } from './exact-types';
import type { EdgeSelectionMemoryState } from './exact-edge-selection-transport';
import type { PrimitiveReuseState } from './exact-primitive-cache';
import { RemusKernel } from './remus-runtime';

/**
 * Bumped whenever the JS half of a persisted session changes shape. 2: edge
 * selection records carry their faces' provenance, which an older record
 * lacks, so its session replays and records again instead of refusing carries.
 * 3: the build result lists, per sketch it reached, the bodies its linked
 * projections can follow (`sketchProjectionBodies`); an older record has no
 * list, and restored as complete it would publish none, so its session
 * replays the sketches instead.
 */
export const PERSISTED_HISTORY_SESSION_FORMAT = 3;

export interface PersistedHistorySession {
  format: typeof PERSISTED_HISTORY_SESSION_FORMAT;
  /** `RemusKernel.snapshotBuildId()` of the kernel that wrote the bytes. */
  kernelBuildId: string;
  projectId: string;
  /** `historyScopeDigest` of the document the session was built for. */
  scopeKey: string;
  /** One history digest per feature, in feature order. */
  digests: string[];
  /** Boolean-probe signature of the last feature's build. */
  lineageProbeKey: string;
  /** Every hash-only edge pick resolved as stored (see the checkpoint entry). */
  carryNeutral: boolean;
  /** The build result after the last feature (structured-clonable). */
  build: ExactBuildResult;
  /** Hash-only edge selections this project's build recorded. */
  edgeSelections: EdgeSelectionMemoryState;
  /** `kernel.snapshot()` bytes. */
  kernelBytes: Uint8Array;
  /** `RemusKernel.snapshotDigest(kernelBytes)`; detects storage damage early. */
  kernelDigest: string;
  /** {@link projectionSignature} of the projection this session published. */
  projectionSignature: string;
  /**
   * The captured kernel's accumulated replay work (see
   * `MAX_HISTORY_REPLAY_WORK`): its arena still holds what those replays
   * retired, so a restore carries the count on instead of starting at zero.
   */
  replayWork: number;
  /**
   * The captured kernel's independent-reuse tables (primitive results and
   * prepared transforms/intersections), whose handles the snapshot keeps.
   * Restored with it, the first edit after a reopen reuses them as the
   * capturing session would have, instead of replaying them because the
   * restored kernel had none. Absent in records written before it existed.
   */
  reuse?: PrimitiveReuseState;
  /**
   * {@link reuseStateDigest} of `reuse`, checked before any entry is adopted,
   * as `kernelDigest` is for the kernel bytes: a damaged table is dropped
   * (the edit replays) rather than trusted. Present exactly when `reuse` is.
   */
  reuseDigest?: string;
  /**
   * The measurements the captured projection published, per body, so a
   * matching restore serves them instead of measuring again. Absent in
   * records written before it existed, and dropped from a session that
   * would otherwise exceed its storage bound; either way the restore
   * measures. Never part of the structural check: damage here costs only
   * the measurements, never the restore.
   */
  measurements?: PersistedBodyMeasurement[];
  /** {@link measurementsDigest} of `measurements`; present exactly with it. */
  measurementsDigest?: string;
  /**
   * {@link referenceMeshesDigest} of the build's mesh references. Those
   * meshes are shown as stored, live outside the kernel bytes and are not
   * in the projection signature, so a session whose build holds one is
   * restored only when this digest holds.
   */
  referenceMeshDigest?: string;
}

/**
 * The topology fields a body's analysis jobs write after its display
 * geometry is measured (see `prepareShapeMeasurement`). Everything else a
 * projection says about a body is display geometry and exact topology,
 * which a restore measures in any case.
 */
export const MEASUREMENT_TOPOLOGY_KEYS = [
  'recognizedPlanarEmboss',
  'recognizedImportedFeatures',
  'recognizedOpening',
  'opposingPlanarFacePairs'
] as const satisfies readonly (keyof BodyTopology)[];

export type BodyMeasurementTopology = Pick<
  BodyTopology,
  (typeof MEASUREMENT_TOPOLOGY_KEYS)[number]
>;

/**
 * One body's measurements as the captured projection published them: its
 * volume and the topology fields its analysis wrote.
 */
export interface PersistedBodyMeasurement {
  bodyId: string;
  /**
   * The analysis inputs they were measured with (`measurementInputKey` in
   * the adapter): solid handles, strictness, recognition, opening and proof
   * options and the document's millimetre. A restore that would measure the
   * body with any other input measures it.
   */
  inputKey: string;
  volume: number;
  topology: BodyMeasurementTopology;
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
 * A type-tagged, injective encoding of a structured-clonable value: a map,
 * a set, an array, a typed array, a plain object and a primitive each get
 * their own tag, so no value of one type encodes like another (a plain
 * object shaped like an encoded map included). Maps keep their order.
 */
function canonicalJson(value: unknown): string {
  const encode = (item: unknown): unknown => {
    if (item instanceof Map)
      return [
        'M',
        [...item].map(([key, entry]) => [encode(key), encode(entry)])
      ];
    if (item instanceof Set) return ['S', [...item].map(encode)];
    if (Array.isArray(item)) return ['A', item.map(encode)];
    if (ArrayBuffer.isView(item))
      return [
        'B',
        item.constructor.name,
        Array.from(item as unknown as ArrayLike<number>)
      ];
    if (item !== null && typeof item === 'object')
      return [
        'O',
        Object.keys(item).map((key) => [
          key,
          encode((item as Record<string, unknown>)[key])
        ])
      ];
    return ['P', item === undefined ? null : item, typeof item];
  };
  return JSON.stringify(encode(value));
}

/**
 * The digest a session stores beside its reuse tables: two independent
 * 53-bit string hashes of their canonical JSON. It detects storage damage,
 * as `kernelDigest` does for the kernel bytes; like those bytes, the tables
 * live only in this device's own local store.
 */
export function reuseStateDigest(state: PrimitiveReuseState): string | null {
  return structuredDigest(state);
}

/**
 * The digest a session stores beside its measurements, made as
 * {@link reuseStateDigest} is: storage damage drops them all.
 */
export function measurementsDigest(
  measurements: readonly PersistedBodyMeasurement[]
): string | null {
  return structuredDigest(measurements);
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

function structuredDigest(value: unknown): string | null {
  let text: string;
  try {
    text = canonicalJson(value);
  } catch {
    return null;
  }
  const hash = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      h1 = Math.imul(h1 ^ code, 2654435761);
      h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 =
      Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
      Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 =
      Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
      Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  return `${text.length.toString(36)}-${hash(0)}-${hash(0x9e3779b9)}`;
}

/** A dense array (no holes) whose every item passes `check`. */
function denseEvery(value: unknown, check: (item: unknown) => boolean) {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1)
    if (!(index in value) || !check(value[index])) return false;
  return true;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';
const isHandleList = (value: unknown): value is number[] =>
  denseEvery(value, (item) => Number.isSafeInteger(item));
const isStringList = (value: unknown) =>
  denseEvery(value, (item) => typeof item === 'string');
/**
 * A shape as a build stores it: handle list, and (when present) lineage
 * whose reference tables are maps and whose diagnostics are a list, as the
 * reuse copy reads them.
 */
const isShape = (value: unknown) =>
  isObject(value) &&
  isHandleList(value.solids) &&
  (value.rectangularStock === undefined ||
    (value.solids.length === 1 &&
      value.rectangularStock === value.solids[0])) &&
  (value.lineage === undefined ||
    (isObject(value.lineage) &&
      value.lineage.faceReferences instanceof Map &&
      value.lineage.edgeReferences instanceof Map &&
      Array.isArray(value.lineage.diagnostics))) &&
  (value.nativeVertices === undefined ||
    (isObject(value.nativeVertices) &&
      value.nativeVertices.bySolid instanceof Map &&
      value.nativeVertices.withheldBySolid instanceof Map)) &&
  (value.referenceMesh === undefined ||
    (isObject(value.referenceMesh) &&
      value.referenceMesh.vertices instanceof Float64Array &&
      value.referenceMesh.indices instanceof Uint32Array));

/**
 * Shape checks on stored reuse tables; any doubt refuses the session. Each
 * prepared entry may only mark consumed, mesh or partial-revolve the bodies
 * it names as operands or results, as a recorded build does.
 */
function isReuseState(value: unknown): value is PrimitiveReuseState {
  if (!isObject(value)) return false;
  const keyed = (
    entries: unknown,
    check: (entry: Record<string, unknown>) => boolean
  ) =>
    denseEvery(
      entries,
      (item) =>
        Array.isArray(item) &&
        item.length === 2 &&
        typeof item[0] === 'string' &&
        isObject(item[1]) &&
        Number.isSafeInteger(item[1].index) &&
        (item[1].index as number) >= 0 &&
        typeof item[1].digest === 'string' &&
        check(item[1])
    );
  return (
    keyed(value.primitives, (entry) => isShape(entry.shape)) &&
    keyed(value.prepared, (entry) => {
      const { inputs, shapes, consumed, mesh, partialRevolve } = entry;
      if (
        !denseEvery(
          inputs,
          (input) =>
            isObject(input) &&
            typeof input.bodyId === 'string' &&
            isShape(input.shape) &&
            typeof input.consumed === 'boolean' &&
            typeof input.mesh === 'boolean' &&
            typeof input.partialRevolve === 'boolean'
        ) ||
        !(shapes instanceof Map) ||
        ![...shapes].every(
          ([bodyId, shape]) => typeof bodyId === 'string' && isShape(shape)
        ) ||
        !isStringList(consumed) ||
        !isStringList(mesh) ||
        !isStringList(partialRevolve)
      )
        return false;
      const operands = new Set(
        (inputs as { bodyId: string }[]).map((input) => input.bodyId)
      );
      const named = new Set([
        ...operands,
        ...(shapes as Map<string, unknown>).keys()
      ]);
      return (
        (consumed as string[]).every((id) => operands.has(id)) &&
        [...(mesh as string[]), ...(partialRevolve as string[])].every((id) =>
          named.has(id)
        )
      );
    })
  );
}

interface SnapshotKernelStatics {
  fromSnapshot(bytes: Uint8Array): RemusKernel;
  snapshotDigest(bytes: Uint8Array): string;
  snapshotBuildId(): string;
}

interface SnapshotKernelInstance {
  snapshot(): Uint8Array;
}

/** The snapshot bindings, when the pinned kernel has them. */
export function kernelSnapshotSupport(): SnapshotKernelStatics | null {
  const statics = RemusKernel as unknown as Partial<SnapshotKernelStatics>;
  const prototype =
    RemusKernel.prototype as unknown as Partial<SnapshotKernelInstance>;
  return typeof statics.fromSnapshot === 'function' &&
    typeof statics.snapshotDigest === 'function' &&
    typeof statics.snapshotBuildId === 'function' &&
    typeof prototype.snapshot === 'function'
    ? (statics as SnapshotKernelStatics)
    : null;
}

/** The identity stamped into and required of snapshots, or null. */
export function kernelSnapshotBuildId(): string | null {
  try {
    return kernelSnapshotSupport()?.snapshotBuildId() ?? null;
  } catch {
    return null;
  }
}

/** `kernel.snapshot()`; throws `snapshot:<code>: …` on a refusal. */
export function snapshotKernel(kernel: RemusKernel): Uint8Array {
  return (kernel as unknown as SnapshotKernelInstance).snapshot();
}

/**
 * Restores a session's kernel, all or nothing. The stored digest is checked
 * first, so storage damage is refused before the decode allocates anything.
 */
export function restoreKernelSnapshot(
  session: PersistedHistorySession
): RemusKernel {
  const support = kernelSnapshotSupport();
  if (!support)
    throw new Error('snapshot:unsupported: kernel has no snapshots');
  if (support.snapshotBuildId() !== session.kernelBuildId)
    throw new Error('snapshot:build_mismatch: stored by another kernel build');
  if (support.snapshotDigest(session.kernelBytes) !== session.kernelDigest)
    throw new Error('snapshot:corrupt: stored digest disagrees');
  return support.fromSnapshot(session.kernelBytes);
}

/**
 * Structural checks on a value read back from storage, before any of it is
 * trusted: a record written by an older format, or damaged into another
 * shape, is refused rather than half-used.
 */
export function isPersistedHistorySession(
  value: unknown
): value is PersistedHistorySession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Partial<PersistedHistorySession>;
  const build = session.build as Partial<ExactBuildResult> | undefined;
  return (
    session.format === PERSISTED_HISTORY_SESSION_FORMAT &&
    typeof session.kernelBuildId === 'string' &&
    typeof session.projectId === 'string' &&
    typeof session.scopeKey === 'string' &&
    Array.isArray(session.digests) &&
    session.digests.every((digest) => typeof digest === 'string') &&
    typeof session.lineageProbeKey === 'string' &&
    typeof session.carryNeutral === 'boolean' &&
    session.kernelBytes instanceof Uint8Array &&
    typeof session.kernelDigest === 'string' &&
    typeof session.projectionSignature === 'string' &&
    typeof session.replayWork === 'number' &&
    Number.isSafeInteger(session.replayWork) &&
    session.replayWork >= 0 &&
    Array.isArray(session.edgeSelections) &&
    !!build &&
    build.shapes instanceof Map &&
    build.sketchBases instanceof Map &&
    build.datumFrames instanceof Map &&
    build.datumAxes instanceof Map &&
    build.consumed instanceof Set &&
    build.importedStepDiagnostics instanceof Map &&
    build.meshBodies instanceof Set &&
    build.partialRevolveBodies instanceof Set &&
    Array.isArray(build.warnings) &&
    Array.isArray(build.featureWarnings) &&
    Array.isArray(build.referenceRepairs) &&
    (session.reuse === undefined
      ? session.reuseDigest === undefined
      : typeof session.reuseDigest === 'string' &&
        isReuseState(session.reuse)) &&
    (session.referenceMeshDigest === undefined ||
      typeof session.referenceMeshDigest === 'string')
  );
}

/**
 * Projection fields that describe how a body was drawn or labelled rather
 * than what the exact model is: display meshes and the per-face triangle
 * ranges and sampled edge polylines cut from them (a held display deflection
 * or a draft display changes those without changing the model), bounds
 * tightened from that mesh, display metadata the document supplies, the
 * worker session's projection revision and lazily integrated mass properties.
 * The raw outer bound is also excluded: it is fresh projection metadata and
 * must not change the signature of a previously captured session.
 */
const PRESENTATION_KEYS = new Set([
  'mesh',
  'bbox',
  'solidBounds',
  'triangleStart',
  'triangleCount',
  'points',
  'name',
  'color',
  'opacity',
  'displayQuality',
  'projectionRevision',
  'massProperties',
  'updatedAt'
]);

/**
 * Deterministic text of everything a projection says about the exact model:
 * bodies, volumes, face and edge identities (hashes, topology ids, lineage
 * references and their witnesses), measured face/edge geometry, recognition
 * results, warnings and feature warnings. Two projections of the same model
 * state agree here; a restored session that disagrees with the projection it
 * was captured with is never published.
 */
export function projectionSignature(
  derived: Pick<
    DerivedState,
    'bodyRepresentations' | 'warnings' | 'featureWarnings'
  >
): string {
  return JSON.stringify(
    {
      bodies: derived.bodyRepresentations,
      warnings: derived.warnings,
      featureWarnings: derived.featureWarnings ?? []
    },
    signatureReplacer
  );
}

/** The {@link projectionSignature} encoding of one value. */
function signatureReplacer(key: string, entry: unknown): unknown {
  if (PRESENTATION_KEYS.has(key)) return undefined;
  if (ArrayBuffer.isView(entry)) return undefined;
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const record = entry as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(record).sort()) {
      if (record[name] !== undefined) sorted[name] = record[name];
    }
    return sorted;
  }
  // JSON has no NaN or Infinity; keep them distinct from null.
  if (typeof entry === 'number' && !Number.isFinite(entry))
    return `#${String(entry)}`;
  return entry;
}

/** `value` as its {@link projectionSignature} reads back, parsed. */
function signatureValue(value: unknown): unknown {
  const text = JSON.stringify({ value }, signatureReplacer);
  return (JSON.parse(text) as { value?: unknown }).value;
}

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
 * Whether two {@link projectionSignature}s describe the same model: the same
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

/**
 * Accounted bytes of a structured-clonable value: typed array storage plus a
 * rough per-entry cost. Bounds what a persisted session may store; it is not
 * a measure of IndexedDB's own encoding.
 */
export function estimateStructuredBytes(value: unknown): number {
  const seen = new Set<object>();
  let bytes = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (typeof entry === 'string') {
      bytes += 8 + entry.length * 2;
      continue;
    }
    if (!entry || typeof entry !== 'object') {
      bytes += 8;
      continue;
    }
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (ArrayBuffer.isView(entry)) {
      bytes += entry.byteLength;
      continue;
    }
    if (entry instanceof ArrayBuffer) {
      bytes += entry.byteLength;
      continue;
    }
    bytes += 16;
    if (entry instanceof Map) {
      for (const [key, item] of entry) stack.push(key, item);
    } else if (entry instanceof Set) {
      for (const item of entry) stack.push(item);
    } else if (Array.isArray(entry)) {
      for (const item of entry) stack.push(item);
    } else {
      for (const [key, item] of Object.entries(entry)) stack.push(key, item);
    }
  }
  return bytes;
}
