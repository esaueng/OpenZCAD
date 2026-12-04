/**
 * Schema objects installed by 0010_document_storage_accounting.sql.
 *
 * The readiness probe checks the schema itself instead of trusting deployment
 * order. A migration ledger can say that a file ran while a database restored
 * from another source still lacks the objects the Worker is about to use.
 */
interface DocumentStorageAccountingSchema {
  projects_document_bytes: number;
  revisions_document_bytes: number;
  revisions_bytes_index: number;
}

interface ProjectObjectStorageSchema {
  cleanup_claims_ready: number;
  project_columns: number;
  revision_pointer: number;
  document_objects_table: number;
  storage_assets_table: number;
  document_objects_index: number;
  storage_assets_index: number;
  pointer_indexes: number;
  quota_triggers: number;
  revision_owner_trigger: number;
}

interface DesktopAuthSchema {
  tables: number;
  indexes: number;
  user_code_hash: number;
  /** Migration 0073: App Attest tables and the key column on each row. */
  app_attest_tables: number;
  app_attest_columns: number;
}

interface AccountErasureSchema {
  table_ready: number;
  trigger_count: number;
}

interface ProjectMeasurementSchema {
  table_ready: number;
  columns_ready: number;
  cascade_ready: number;
  erasure_triggers: number;
}

interface ArtifactUploadAccountingSchema {
  cleanup_claims_ready: number;
  usage_table: number;
  parts_table: number;
  session_columns: number;
  indexes: number;
  triggers: number;
}

const CLEANUP_CLAIMS_READINESS_SQL = `(
  (SELECT COUNT(*) FROM pragma_table_info('artifact_mesh_discards')
   WHERE name IN ('artifact_id', 'project_id', 'object_key', 'claimed_at')) = 4
  AND (SELECT COUNT(*) FROM pragma_table_info('project_copy_cleanup_claims')
       WHERE name IN ('project_id', 'claimed_at')) = 2
  AND (SELECT COUNT(*) FROM pragma_table_info('project_copy_source_archives')
       WHERE name IN ('project_id', 'kind', 'checksum_sha256', 'logical_bytes', 'artifact_id')) = 5
  AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('artifact_mesh_discards')
              WHERE "table" = 'projects' AND "from" = 'project_id' AND on_delete = 'CASCADE')
  AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('project_copy_cleanup_claims')
              WHERE "table" = 'projects' AND "from" = 'project_id' AND on_delete = 'CASCADE')
  AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('project_copy_source_archives')
              WHERE "table" = 'projects' AND "from" = 'project_id' AND on_delete = 'CASCADE')
  AND EXISTS (SELECT 1 FROM pragma_foreign_key_list('project_copy_source_archives')
              WHERE "table" = 'artifacts' AND "from" = 'artifact_id' AND on_delete = 'CASCADE')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'index'
              AND name = 'idx_project_copy_source_archive_artifact')
) AS cleanup_claims_ready`;

/** Whether durable upload accounting and the current upload protocol are installed. */
export async function isArtifactUploadAccountingReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) return false;
  try {
    const schema = await db
      .prepare(
        `SELECT
          ${CLEANUP_CLAIMS_READINESS_SQL},
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'artifact_account_usage'
          ) AS usage_table,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'artifact_upload_parts'
          ) AS parts_table,
          (
            SELECT COUNT(*) FROM pragma_table_info('upload_sessions')
            WHERE name IN (
              'owner_user_id', 'reserved_bytes', 'reservation_state',
              'multipart_upload_id', 'completion_started_at', 'single_part',
              'upload_protocol_version'
            )
          ) AS session_columns,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'index' AND name IN (
              'idx_artifact_upload_parts_session',
              'idx_upload_sessions_owner_expiry'
            )
          ) AS indexes,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'trigger' AND name IN (
              'artifact_upload_session_before_insert',
              'artifact_upload_session_after_insert',
              'artifact_upload_metadata_before_update',
              'artifact_upload_session_before_delete',
              'artifact_upload_session_after_delete',
              'artifact_usage_before_artifact_insert',
              'artifact_usage_after_artifact_insert',
              'artifact_usage_after_artifact_delete',
              'artifact_usage_before_artifact_accounting_update',
              'artifact_upload_part_before_insert',
              'artifact_upload_part_after_insert',
              'artifact_upload_part_before_update',
              'artifact_upload_part_after_update_bytes',
              'artifact_upload_part_after_delete',
              'artifact_upload_protocol_before_insert'
            )
          ) AS triggers`
      )
      .first<ArtifactUploadAccountingSchema>();
    return (
      schema?.cleanup_claims_ready === 1 &&
      schema.usage_table === 1 &&
      schema.parts_table === 1 &&
      schema.session_columns === 7 &&
      schema.indexes === 2 &&
      schema.triggers === 15
    );
  } catch {
    return false;
  }
}

export const REQUIRED_ERASURE_TRIGGERS = [
  'block_erasing_access_event_write',
  'block_erasing_ai_lease_insert',
  'block_erasing_ai_usage_insert',
  'block_erasing_ai_usage_update',
  'block_erasing_artifact_write',
  'block_erasing_browser_session_insert',
  'block_erasing_credential_insert',
  'block_erasing_credential_update',
  'block_erasing_desktop_access_insert',
  'block_erasing_desktop_attempt_update',
  'block_erasing_desktop_refresh_insert',
  'block_erasing_document_object_write',
  'block_erasing_invitation_write',
  'block_erasing_measurement_insert',
  'block_erasing_measurement_update',
  'block_erasing_member_update',
  'block_erasing_member_write',
  'block_erasing_project_adoption_insert',
  'block_erasing_project_adoption_update',
  'block_erasing_project_insert',
  'block_erasing_project_update',
  'block_erasing_revision_write',
  'block_erasing_settings_insert',
  'block_erasing_settings_update',
  'block_erasing_share_link_insert',
  'block_erasing_storage_asset_write',
  'block_erasing_upload_insert',
  'block_erasing_upload_update',
  'block_erasing_workspace_session_insert',
  'block_erasing_workspace_session_update'
] as const;

/** Whether migrations through 0016 installed the erasure fence and write guards. */
export async function isAccountErasureReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) {
    return false;
  }
  try {
    const schema = await db
      .prepare(
        `SELECT
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'account_erasure_requests'
          ) AS table_ready,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'trigger' AND name LIKE 'block_erasing_%'
              AND name IN (${REQUIRED_ERASURE_TRIGGERS.map((name) => `'${name}'`).join(', ')})
          ) AS trigger_count`
      )
      .first<AccountErasureSchema>();
    return (
      schema?.table_ready === 1 &&
      schema.trigger_count === REQUIRED_ERASURE_TRIGGERS.length
    );
  } catch {
    return false;
  }
}

/** Whether migration 0015 installed isolated, erasure-fenced measurement storage. */
export async function isProjectMeasurementStorageReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) {
    return false;
  }
  try {
    const schema = await db
      .prepare(
        `SELECT
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'project_measurements'
          ) AS table_ready,
          (
            SELECT COUNT(*) FROM pragma_table_info('project_measurements')
            WHERE (name = 'project_id' AND upper(type) = 'TEXT' AND pk = 1)
               OR (name = 'record_version' AND upper(type) = 'INTEGER' AND "notnull" = 1)
               OR (name = 'revision' AND upper(type) = 'INTEGER' AND "notnull" = 1)
               OR (name = 'payload_json' AND upper(type) = 'TEXT' AND "notnull" = 1)
               OR (name = 'updated_at' AND upper(type) = 'TEXT' AND "notnull" = 1)
          ) AS columns_ready,
          EXISTS (
            SELECT 1 FROM pragma_foreign_key_list('project_measurements')
            WHERE "table" = 'projects'
              AND "from" = 'project_id'
              AND "to" = 'id'
              AND upper(on_delete) = 'CASCADE'
          ) AS cascade_ready,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'trigger' AND name IN (
              'block_erasing_measurement_insert',
              'block_erasing_measurement_update'
            )
          ) AS erasure_triggers`
      )
      .first<ProjectMeasurementSchema>();
    return (
      schema?.table_ready === 1 &&
      schema.columns_ready === 5 &&
      schema.cascade_ready === 1 &&
      schema.erasure_triggers === 2
    );
  } catch {
    return false;
  }
}

const desktopAuthReadiness = new WeakMap<D1Database, Promise<boolean>>();

/**
 * Whether migrations 0012, 0013 and 0073 installed every native-auth table,
 * lookup index and column. Without 0073 no native client signs in, so the
 * iPhone and iPad app can never be issued a token unbound to App Attest.
 */
export async function isDesktopAuthReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) return false;
  let readiness = desktopAuthReadiness.get(db);
  if (!readiness) {
    // Allow concurrent callers to share the probe. Retry during a rollout
    // until all required schema objects are present.
    readiness = probeDesktopAuthReadiness(db).then((ready) => {
      if (!ready) desktopAuthReadiness.delete(db);
      return ready;
    });
    desktopAuthReadiness.set(db, readiness);
  }
  return readiness;
}

async function probeDesktopAuthReadiness(db: D1Database): Promise<boolean> {
  try {
    const schema = await db
      .prepare(
        `SELECT
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'table' AND name IN (
              'desktop_auth_attempts',
              'desktop_refresh_tokens',
              'desktop_access_tokens'
            )
          ) AS tables,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'index' AND name IN (
              'idx_desktop_auth_attempts_expires',
              'idx_desktop_refresh_tokens_session',
              'idx_desktop_refresh_tokens_user',
              'idx_desktop_refresh_tokens_expires',
              'idx_desktop_access_tokens_session',
              'idx_desktop_access_tokens_expires'
            )
          ) AS indexes,
          EXISTS (
            SELECT 1 FROM pragma_table_info('desktop_auth_attempts')
            WHERE name = 'user_code_hash'
          ) AS user_code_hash,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE (type = 'table' AND name IN (
                'ios_app_attest_challenges',
                'ios_app_attest_keys'
              ))
              OR (type = 'index'
                AND name = 'idx_ios_app_attest_challenges_expires')
          ) AS app_attest_tables,
          (
            (SELECT COUNT(*) FROM pragma_table_info('desktop_auth_attempts')
             WHERE name = 'app_attest_key_id')
            + (SELECT COUNT(*) FROM pragma_table_info('desktop_access_tokens')
               WHERE name = 'app_attest_key_id')
            + (SELECT COUNT(*) FROM pragma_table_info('desktop_refresh_tokens')
               WHERE name = 'app_attest_key_id')
          ) AS app_attest_columns`
      )
      .first<DesktopAuthSchema>();
    return (
      schema?.tables === 3 &&
      schema.indexes === 6 &&
      schema.user_code_hash === 1 &&
      schema.app_attest_tables === 3 &&
      schema.app_attest_columns === 3
    );
  } catch {
    return false;
  }
}

/**
 * Whether D1 can satisfy every storage-accounting query added by migration
 * 0010. Missing bindings and query failures deliberately return false: a
 * rollout gate must never become enabled because readiness was indeterminate.
 */
export async function isDocumentStorageAccountingReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) {
    return false;
  }

  try {
    const schema = await db
      .prepare(
        `SELECT
          EXISTS (
            SELECT 1
            FROM pragma_table_info('projects')
            WHERE name = 'document_bytes'
              AND upper(type) = 'INTEGER'
              AND "notnull" = 1
          ) AS projects_document_bytes,
          EXISTS (
            SELECT 1
            FROM pragma_table_info('revisions')
            WHERE name = 'document_bytes'
              AND upper(type) = 'INTEGER'
              AND "notnull" = 1
          ) AS revisions_document_bytes,
          (
            EXISTS (
              SELECT 1
              FROM sqlite_schema
              WHERE type = 'index'
                AND name = 'idx_revisions_project_bytes'
                AND tbl_name = 'revisions'
            )
            AND EXISTS (
              SELECT 1
              FROM pragma_index_info('idx_revisions_project_bytes')
              WHERE seqno = 0 AND name = 'project_id'
            )
            AND EXISTS (
              SELECT 1
              FROM pragma_index_info('idx_revisions_project_bytes')
              WHERE seqno = 1 AND name = 'document_bytes'
            )
            AND (
              SELECT COUNT(*)
              FROM pragma_index_info('idx_revisions_project_bytes')
            ) = 2
          ) AS revisions_bytes_index`
      )
      .first<DocumentStorageAccountingSchema>();

    return (
      schema?.projects_document_bytes === 1 &&
      schema.revisions_document_bytes === 1 &&
      schema.revisions_bytes_index === 1
    );
  } catch {
    return false;
  }
}

/** Whether R2 storage and the atomic account quota guards are present. */
export async function isProjectObjectStorageReady(
  db: D1Database | undefined,
  bucket: R2Bucket | undefined
): Promise<boolean> {
  if (
    !db ||
    !bucket ||
    typeof bucket.put !== 'function' ||
    typeof bucket.get !== 'function' ||
    typeof bucket.delete !== 'function'
  ) {
    return false;
  }

  // One retry: a single failed D1 read here otherwise answered the project
  // route with a 503, which the client shows as "Account unavailable".
  const readSchema = () =>
    db
      .prepare(
        `SELECT
          ${CLEANUP_CLAIMS_READINESS_SQL},
          (
            SELECT COUNT(*)
            FROM pragma_table_info('projects')
            WHERE name IN (
              'document_object_id', 'last_revision_id', 'revision_count'
            )
          ) AS project_columns,
          EXISTS (
            SELECT 1 FROM pragma_table_info('revisions')
            WHERE name = 'document_object_id'
          ) AS revision_pointer,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'project_document_objects'
          ) AS document_objects_table,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'table' AND name = 'project_storage_assets'
          ) AS storage_assets_table,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'index'
              AND name = 'idx_project_document_objects_project_state'
          ) AS document_objects_index,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'index'
              AND name = 'idx_project_storage_assets_project'
          ) AS storage_assets_index,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'index' AND name IN (
              'idx_projects_document_object',
              'idx_revisions_document_object'
            )
          ) AS pointer_indexes,
          (
            SELECT COUNT(*) FROM sqlite_schema
            WHERE type = 'trigger' AND name IN (
              'project_account_count_before_insert',
              'project_account_owner_immutable',
              'project_account_d1_project_bytes_before_insert',
              'project_account_d1_project_bytes_before_update',
              'project_account_d1_revision_bytes_before_insert',
              'project_account_d1_revision_bytes_before_update',
              'project_account_revision_owner_immutable',
              'project_account_object_bytes_before_insert',
              'project_account_asset_bytes_before_insert',
              'project_account_object_bytes_immutable',
              'project_account_asset_bytes_immutable'
            )
          ) AS quota_triggers,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'trigger'
              AND name = 'project_revision_id_owner_before_insert'
              AND tbl_name = 'revisions'
          ) AS revision_owner_trigger`
      )
      .first<ProjectObjectStorageSchema>();
  try {
    const schema = await readSchema().catch(() => readSchema());

    return (
      schema?.cleanup_claims_ready === 1 &&
      schema.project_columns === 3 &&
      schema.revision_pointer === 1 &&
      schema.document_objects_table === 1 &&
      schema.storage_assets_table === 1 &&
      schema.document_objects_index === 1 &&
      schema.storage_assets_index === 1 &&
      schema.pointer_indexes === 2 &&
      schema.quota_triggers === 11 &&
      schema.revision_owner_trigger === 1
    );
  } catch {
    return false;
  }
}

/** D1-backed project writes require atomic account bounds and revision ownership. */
export async function isD1ProjectStorageReady(
  db: D1Database | undefined
): Promise<boolean> {
  if (!db) {
    return false;
  }
  try {
    const row = await db
      .prepare(
        `SELECT
          ${CLEANUP_CLAIMS_READINESS_SQL},
          (SELECT COUNT(*) FROM sqlite_schema
           WHERE type = 'trigger' AND name IN (
             'project_account_count_before_insert',
             'project_account_owner_immutable',
             'project_account_d1_project_bytes_before_insert',
             'project_account_d1_project_bytes_before_update',
             'project_account_d1_revision_bytes_before_insert',
             'project_account_d1_revision_bytes_before_update',
             'project_account_revision_owner_immutable'
           )) AS trigger_count,
          EXISTS (
            SELECT 1 FROM sqlite_schema
            WHERE type = 'trigger'
              AND name = 'project_revision_id_owner_before_insert'
              AND tbl_name = 'revisions'
          ) AS revision_owner_trigger`
      )
      .first<{
        trigger_count: number;
        revision_owner_trigger: number;
        cleanup_claims_ready: number;
      }>();
    return (
      row?.trigger_count === 7 &&
      row.revision_owner_trigger === 1 &&
      row.cleanup_claims_ready === 1
    );
  } catch {
    return false;
  }
}
