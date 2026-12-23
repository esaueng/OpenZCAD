import {
  whileNotBeingDeleted,
  type ProjectLiveAccessPredicate
} from '@openzcad/cloudflare-adapters';
import { ProjectNotFoundError } from '@openzcad/persistence';
import {
  sessionEnded,
  sessionStillLive,
  withLiveSession,
  type SessionLiveCondition
} from './liveSession';
import type { StoredMeasurementRecord } from '../src/lib/measurementRecord';
import { parseStoredMeasurements } from '../src/lib/measurementStore';

/** Keeps a D1 row comfortably below the platform's per-row ceiling. */
export const MAX_PROJECT_MEASUREMENT_BYTES = 512 * 1024;

export interface ProjectMeasurementSnapshot {
  revision: number;
  record: StoredMeasurementRecord | null;
}

export interface SaveProjectMeasurementsInput {
  expectedRevision: number;
  record: StoredMeasurementRecord;
}

export class ProjectMeasurementRevisionConflictError extends Error {
  constructor(readonly currentRevision: number) {
    super(`Project measurements are at revision ${currentRevision}.`);
    this.name = 'ProjectMeasurementRevisionConflictError';
  }
}

function measurementJson(record: StoredMeasurementRecord): string {
  const payload = JSON.stringify(record);
  if (
    new TextEncoder().encode(payload).byteLength > MAX_PROJECT_MEASUREMENT_BYTES
  ) {
    throw new ProjectMeasurementRequestError(
      413,
      `Measurements exceed the ${MAX_PROJECT_MEASUREMENT_BYTES}-byte cloud limit.`
    );
  }
  return payload;
}

export class ProjectMeasurementRequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'ProjectMeasurementRequestError';
  }
}

function requestRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectMeasurementRequestError(
      400,
      'Request body must be a JSON object.'
    );
  }
  return value as Record<string, unknown>;
}

export function parseSaveProjectMeasurementsRequest(
  body: unknown,
  projectId: string
): SaveProjectMeasurementsInput {
  const input = requestRecord(body);
  if (
    typeof input.expectedRevision !== 'number' ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0
  ) {
    throw new ProjectMeasurementRequestError(
      400,
      '"expectedRevision" must be a non-negative integer.'
    );
  }
  const record = parseStoredMeasurements(input.record);
  if (!record || record.projectId !== projectId) {
    throw new ProjectMeasurementRequestError(
      400,
      'Measurements are malformed or belong to another project.'
    );
  }
  measurementJson(record);
  return { expectedRevision: input.expectedRevision, record };
}

export function parseDeleteProjectMeasurementsRequest(body: unknown): number {
  const input = requestRecord(body);
  if (
    typeof input.expectedRevision !== 'number' ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0
  ) {
    throw new ProjectMeasurementRequestError(
      400,
      '"expectedRevision" must be a non-negative integer.'
    );
  }
  return input.expectedRevision;
}

interface ProjectMeasurementRow {
  payload_json: string;
  revision: number;
}

/**
 * Every statement here carries `access`, the caller's live access to the
 * project (`projectLiveAccessExistsSql`): read access for a load, edit
 * access for a write. The route checks access before it reads the request
 * body, which the caller paces; a removal, a demotion or the owner's sharing
 * switch that lands meanwhile refuses the write in the same statement.
 */
async function currentRevision(
  db: D1Database,
  projectId: string,
  access: ProjectLiveAccessPredicate
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT revision FROM project_measurements WHERE project_id = ?
       AND ${access.sql}`
    )
    .bind(projectId, ...access.bindings)
    .first<{ revision: number }>();
  return row?.revision ?? 0;
}

/**
 * A refused write: the session that sent it ended (401), the access it
 * needed is gone (404, as a request begun now would get), or else another
 * write moved the revision on (409).
 */
async function refusedWrite(
  db: D1Database,
  projectId: string,
  access: ProjectLiveAccessPredicate,
  liveSession?: SessionLiveCondition | null
): Promise<Error> {
  if (!(await sessionStillLive(db, liveSession))) return sessionEnded();
  const live = await db
    .prepare(`SELECT ${access.sql} AS live`)
    .bind(...access.bindings)
    .first<{ live: number }>();
  if (live?.live !== 1) return new ProjectNotFoundError(projectId);
  return new ProjectMeasurementRevisionConflictError(
    await currentRevision(db, projectId, access)
  );
}

export async function loadProjectMeasurements(
  db: D1Database,
  projectId: string,
  access: ProjectLiveAccessPredicate
): Promise<ProjectMeasurementSnapshot> {
  const row = await db
    .prepare(
      `SELECT payload_json, revision
       FROM project_measurements
       WHERE project_id = ? AND ${access.sql}`
    )
    .bind(projectId, ...access.bindings)
    .first<ProjectMeasurementRow>();
  if (!row) {
    return { revision: 0, record: null };
  }
  const parsed = parseStoredMeasurements(
    JSON.parse(row.payload_json) as unknown
  );
  if (!parsed || parsed.projectId !== projectId) {
    throw new Error('Stored project measurements are malformed.');
  }
  return { revision: row.revision, record: parsed };
}

export async function saveProjectMeasurements(
  db: D1Database,
  projectId: string,
  access: ProjectLiveAccessPredicate,
  input: SaveProjectMeasurementsInput,
  /** The admitting session, which the write also requires (`liveSession`). */
  liveSession?: SessionLiveCondition | null
): Promise<ProjectMeasurementSnapshot> {
  const payload = measurementJson(input.record);
  const writable = whileNotBeingDeleted(access, projectId);
  const condition = withLiveSession(writable, liveSession);
  const nextRevision = input.expectedRevision + 1;
  const result =
    input.expectedRevision === 0
      ? await db
          .prepare(
            `INSERT INTO project_measurements
               (project_id, record_version, revision, payload_json, updated_at)
             SELECT ?, ?, 1, ?, ? WHERE ${condition.sql}
             ON CONFLICT(project_id) DO NOTHING`
          )
          .bind(
            projectId,
            input.record.version,
            payload,
            input.record.updatedAt,
            ...condition.bindings
          )
          .run()
      : await db
          .prepare(
            `UPDATE project_measurements
             SET record_version = ?, revision = ?, payload_json = ?, updated_at = ?
             WHERE project_id = ? AND revision = ? AND ${condition.sql}`
          )
          .bind(
            input.record.version,
            nextRevision,
            payload,
            input.record.updatedAt,
            projectId,
            input.expectedRevision,
            ...condition.bindings
          )
          .run();
  if (result.meta?.changes !== 1) {
    throw await refusedWrite(db, projectId, writable, liveSession);
  }
  return { revision: nextRevision, record: input.record };
}

export async function deleteProjectMeasurements(
  db: D1Database,
  projectId: string,
  access: ProjectLiveAccessPredicate,
  expectedRevision: number,
  /** The admitting session, which the delete also requires. */
  liveSession?: SessionLiveCondition | null
): Promise<void> {
  const condition = withLiveSession(access, liveSession);
  if (expectedRevision === 0) {
    const error = await refusedWrite(db, projectId, access, liveSession);
    if (
      error instanceof ProjectMeasurementRevisionConflictError &&
      error.currentRevision === 0
    ) {
      return;
    }
    throw error;
  }
  const result = await db
    .prepare(
      `DELETE FROM project_measurements
       WHERE project_id = ? AND revision = ? AND ${condition.sql}`
    )
    .bind(projectId, expectedRevision, ...condition.bindings)
    .run();
  if (result.meta?.changes !== 1) {
    throw await refusedWrite(db, projectId, access, liveSession);
  }
}
