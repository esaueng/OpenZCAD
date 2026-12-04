/**
 * Values and encodings a persisted history session shares between its
 * capture (`exact-session-snapshot.ts`) and its restore matching
 * (`exact-session-restore.ts`, loaded on demand). It imports nothing at
 * runtime, so sharing it with that lazy module moves no other code out of
 * the exact chunk.
 */
import type { BodyTopology } from '@openzcad/shared';
import type { PersistedBodyMeasurement } from './exact-session-snapshot';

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
 * The digest a session stores beside its measurements, made as
 * `reuseStateDigest` is: storage damage drops them all.
 */
export function measurementsDigest(
  measurements: readonly PersistedBodyMeasurement[]
): string | null {
  return structuredDigest(measurements);
}

export function structuredDigest(value: unknown): string | null {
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

/**
 * A stored session's record is damaged: a structural check, a digest or
 * the captured projection disagrees with it, or its kernel bytes are not
 * this kernel's. Only this refuses the record for good (`rejected`); any
 * other failure of a restore (memory, the kernel, a superseded job) says
 * nothing about it, and the record stays for the next reopen.
 */
export class StoredSessionDamage extends Error {}

/** A dense array (no holes) whose every item passes `check`. */
export function denseEvery(value: unknown, check: (item: unknown) => boolean) {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1)
    if (!(index in value) || !check(value[index])) return false;
  return true;
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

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

/** The `projectionSignature` encoding of one value. */
export function signatureReplacer(key: string, entry: unknown): unknown {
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

/** `value` as its `projectionSignature` reads back, parsed. */
export function signatureValue(value: unknown): unknown {
  const text = JSON.stringify({ value }, signatureReplacer);
  return (JSON.parse(text) as { value?: unknown }).value;
}

export const isHandleList = (value: unknown): value is number[] =>
  denseEvery(value, (item) => Number.isSafeInteger(item));
/**
 * A shape as a build stores it: handle list, and (when present) lineage
 * whose reference tables are maps and whose diagnostics are a list, as the
 * reuse copy reads them.
 */
/**
 * Native vertex evidence as a build stores it, to the depth the build copy
 * reads it: per solid, a map of references with witness positions, and a
 * map of withheld reasons.
 */
const isNativeVertexState = (value: unknown) =>
  isObject(value) &&
  value.bySolid instanceof Map &&
  [...value.bySolid.values()].every(
    (references) =>
      references instanceof Map &&
      [...references.values()].every(
        (reference) =>
          isObject(reference) &&
          isObject(reference.witness) &&
          Array.isArray(reference.witness.position)
      )
  ) &&
  value.withheldBySolid instanceof Map &&
  [...value.withheldBySolid.values()].every(
    (reasons) => reasons instanceof Map
  );
export const isShape = (value: unknown) =>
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
    isNativeVertexState(value.nativeVertices)) &&
  (value.referenceMesh === undefined ||
    (isObject(value.referenceMesh) &&
      value.referenceMesh.vertices instanceof Float64Array &&
      value.referenceMesh.indices instanceof Uint32Array));
