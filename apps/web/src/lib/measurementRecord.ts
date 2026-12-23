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

/**
 * How `updatedAt` ends, in place of `Z`, on an empty list whose display
 * changed since the account last took it. The same instant, so the date
 * still says when the list changed, and any reader of the format takes it.
 */
export const DISPLAY_CHANGED = '+00:00';

/**
 * The `updatedAt` of a record edited from `previous`. The newer list wins
 * whole, so a display change on a list that was empty and stays empty keeps
 * its date and can never outrank a list kept elsewhere. Any other change is
 * dated now, or as the list it replaces when that one is dated later.
 */
export function measurementEditedAt(
  previous: Pick<StoredMeasurementRecord, 'measurements' | 'updatedAt'>,
  measurements: readonly Measurement[]
): string {
  const listChangedAt = Date.parse(previous.updatedAt);
  return previous.measurements.length || measurements.length
    ? new Date(Math.max(Date.now(), listChangedAt)).toISOString()
    : new Date(listChangedAt).toISOString().replace('Z', DISPLAY_CHANGED);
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
