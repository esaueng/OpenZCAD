import type { Measurement, MeasurementDisplayOptions } from './measurements';

/**
 * Measurements that outlive the session that took them.
 *
 * They live beside the project document rather than inside it. Document
 * equality and the exact-rebuild cache both describe authored model content;
 * folding observations into either would manufacture divergence and replay
 * geometry for a view-only action.
 */

/** Bumped only when a stored record can no longer be read safely. */
export const MEASUREMENT_RECORD_VERSION = 1;

/** Bounds a future sync payload and rejects unbounded local records. */
export const MEASUREMENT_RECORD_MAX_ITEMS = 200;

export interface StoredMeasurementRecord {
  projectId: string;
  version: number;
  /** When the list was last changed (`measurementEditedAt`): the newer wins. */
  updatedAt: string;
  measurements: Measurement[];
  display: MeasurementDisplayOptions;
}

/** Dates the empty list of a device that never held one: older than any. */
export const NEVER_HELD_UPDATED_AT = new Date(0).toISOString();

/** The latest time a `Date` can hold. */
const MAX_DATE_MS = 8.64e15;

/**
 * The `updatedAt` of a record edited from `previous`. The newer list wins
 * whole, so an edit is dated later than the list it was made from, also when
 * this clock is behind it. A display change on a list that was empty and
 * stays empty keeps the date: it can never outrank a list kept elsewhere.
 */
export function measurementEditedAt(
  previous: Pick<StoredMeasurementRecord, 'measurements' | 'updatedAt'>,
  measurements: readonly Measurement[]
): string {
  return previous.measurements.length || measurements.length
    ? new Date(
        Math.min(
          Math.max(Date.now(), Date.parse(previous.updatedAt) + 1),
          MAX_DATE_MS
        )
      ).toISOString()
    : previous.updatedAt;
}

/**
 * What a device that holds `held` holds after a write of `record`: that very
 * record, or a list that outranks it. The stored list never goes back to an
 * older one, whichever tab writes last.
 *
 * Without `known`, `record` is a list edited in this tab. A list dated ahead
 * of the clock does not outrank it: the edit is dated after that one.
 *
 * With `known`, `record` is anything else (a display change on an empty list,
 * an answer of the account), made from or compared with the `known` record. It
 * also replaces that one.
 */
export function measurementRecordAfterWrite(
  held: StoredMeasurementRecord | undefined,
  record: StoredMeasurementRecord,
  known?: StoredMeasurementRecord
): StoredMeasurementRecord {
  if (!held) return record;
  const heldAt = Date.parse(held.updatedAt);
  const at = Date.parse(record.updatedAt);
  if (heldAt < at) return record;
  if (known)
    return heldAt === Date.parse(known.updatedAt) &&
      (!held.measurements.length || known.measurements.length)
      ? record
      : held;
  if (heldAt === at) return record;
  return heldAt > Date.now()
    ? { ...record, updatedAt: measurementEditedAt(held, record.measurements) }
    : held;
}

function stableJsonObjectOrder(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0
    )
  );
}

/**
 * Content identity shared by local persistence and cloud reconciliation.
 * Property insertion order is not content and must not make a server echo
 * look like a new device edit.
 */
export function measurementRecordContentKey(
  record: StoredMeasurementRecord
): string {
  return JSON.stringify(
    {
      projectId: record.projectId,
      version: record.version,
      measurements: record.measurements,
      display: record.display
    },
    stableJsonObjectOrder
  );
}

/**
 * What actually gets written for one measurement.
 *
 * `annotation` is derived world-space geometry and most of the bytes. The next
 * refresh rebuilds it from the targets; the numeric result remains as the
 * receipt when those targets no longer resolve.
 */
export function persistableMeasurement(measurement: Measurement): Measurement {
  const { annotation: _annotation, ...rest } = measurement;
  return rest;
}

export function buildMeasurementRecord(
  projectId: string,
  measurements: readonly Measurement[],
  display: MeasurementDisplayOptions,
  updatedAt: string
): StoredMeasurementRecord {
  return {
    projectId,
    version: MEASUREMENT_RECORD_VERSION,
    updatedAt,
    measurements: measurements
      .slice(0, MEASUREMENT_RECORD_MAX_ITEMS)
      .map(persistableMeasurement),
    display
  };
}
