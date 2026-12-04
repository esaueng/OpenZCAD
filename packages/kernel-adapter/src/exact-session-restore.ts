/**
 * Matching a restored session against the projection it was captured with
 * (`exact-session-snapshot.ts`). Only a reopen that restores a session needs
 * it, so the adapter loads it on demand and it stays out of the exact chunk.
 */
import type {
  PersistedBodyMeasurement,
  PersistedHistorySession
} from './exact-session-snapshot';
import {
  denseEvery,
  isObject,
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
