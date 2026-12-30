/** One authenticated, account-read-limited GET. No migration lease access. */
import {
  isE2eeMlsProposalStorageReady,
  isE2eeCommitSignatureStorageReady,
  isE2eeProjectAuthorityStorageReady,
  isE2eeDeviceRemovalStorageReady,
  projectSharingPreferenceEnabledSql
} from '@openzcad/cloudflare-adapters';
import type {
  E2eeProjectAuthorityRecord,
  E2eeProjectKeyWrap,
  E2eeKeyArchiveRecord
} from '@openzcad/shared';
import { decodeRevocationCutoffs, fromBase64Url } from '@openzcad/crypto';
import {
  SHELF_PAGE,
  type ShelfItem,
  type ShelfQuery
} from '../src/lib/e2ee/shelfProtocol';
import {
  groupRecord,
  idField,
  invalid,
  json,
  uintField,
  type GroupRow
} from './e2eeProjects';

function queries(url: URL): ShelfQuery[] {
  const raw = url.searchParams.get('items');
  if (
    !raw ||
    raw.length > 8192 ||
    url.searchParams.getAll('items').length !== 1
  )
    invalid('Invalid shelf query');
  let items: unknown;
  try {
    items = JSON.parse(raw);
  } catch {
    invalid('Invalid shelf query');
  }
  if (!Array.isArray(items) || !items.length || items.length > SHELF_PAGE)
    invalid('Invalid shelf page size');
  const seen = new Set<string>();
  return items.map((item: unknown) => {
    if (!Array.isArray(item) || item.length !== 2)
      invalid('Invalid shelf item');
    const projectId = idField(item[0], 'projectId');
    if (seen.has(projectId)) invalid('Duplicate shelf project');
    seen.add(projectId);
    return { projectId, keyEpoch: uintField(item[1], 'keyEpoch', 0xffffffff) };
  });
}

interface Row extends GroupRow, ShelfQuery {
  authority: string;
  leaves: string;
  archive: string;
  wrap: string;
  pending: number;
  rotated: number;
}

// As in ownRotationDue, only a signed commit of this account counts.
// Decode the account's statements once per page. Defer exceptionally large
// histories to the ordinary routes instead of returning a partial decision.
async function rotationTargets(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      `SELECT CASE WHEN length(CAST(statement AS BLOB)) <= 65536 THEN statement END AS statement
     FROM e2ee_revocation_cutoffs WHERE user_id = ? LIMIT 17`
    )
    .bind(userId)
    .all<{ statement: string | null }>();
  if (!results || results.length > 16) return null;
  const targets = new Map<string, number>();
  for (const { statement } of results) {
    if (!statement) return null;
    for (const { projectId, cutoffEpoch } of decodeRevocationCutoffs(
      fromBase64Url(statement)
    ).cutoffs)
      targets.set(
        projectId,
        Math.max(targets.get(projectId) ?? 0, cutoffEpoch)
      );
  }
  return targets;
}

export async function shelfPage(db: D1Database, userId: string, url: URL) {
  const items = queries(url);
  if (
    !(await isE2eeProjectAuthorityStorageReady(db)) ||
    !(await isE2eeDeviceRemovalStorageReady(db)) ||
    !(await isE2eeMlsProposalStorageReady(db)) ||
    !(await isE2eeCommitSignatureStorageReady(db))
  )
    return json({ userId, items: [] });
  const targets = await rotationTargets(db, userId);
  if (!targets) return json({ userId, items: [] });
  // Same read predicate as requireEncryptedProjectAccess(allowDeleted):
  // encrypted only, owner even in trash, otherwise a current enabled member.
  // Point lookups only. Take one extra leaf/proposal to detect overflow,
  // and bound commit lookback by declining older, unresolved rotations.
  const { results } = await db
    .prepare(
      `WITH wanted AS (
       SELECT json_extract(value,'$.projectId') AS id,
              json_extract(value,'$.keyEpoch') AS epoch,
              json_extract(value,'$.target') AS target FROM json_each(?)
     )
     SELECT p.id AS projectId, w.epoch AS keyEpoch,
       g.group_id, g.generation, g.key_epoch_base, g.epoch, g.group_info,
       g.group_info_epoch, g.initial_group_info, g.updated_at,
       (SELECT count(*) FROM (SELECT 1 FROM e2ee_mls_proposals
         WHERE project_id=p.id AND key_epoch=g.key_epoch_base+g.epoch AND outcome IS NULL LIMIT 33)) AS pending,
       CASE WHEN w.target <= g.key_epoch_base THEN 1
            WHEN g.epoch > 64 THEN -1
            ELSE EXISTS (SELECT 1 FROM e2ee_mls_commits
              WHERE project_id=p.id AND sender_user_id=? AND kind='commit'
              AND sender_signature IS NOT NULL AND epoch >= w.target-g.key_epoch_base-1)
       END AS rotated,
       (SELECT json_group_array(json_object('userId',user_id,'deviceId',device_id,
          'leafKey',leaf_key,'certification',certification,'createdAt',created_at))
        FROM (SELECT * FROM (SELECT * FROM e2ee_project_leaves WHERE project_id=p.id LIMIT 9 OFFSET 0)
              ORDER BY created_at,leaf_key)) AS leaves,
       json_object('sequence',a.sequence,'accountKeyGeneration',a.account_key_generation,
          'accountKeySequence',a.account_key_sequence,'signerDeviceId',a.signer_device_id,
          'record',a.record,'recordMac',a.record_mac,'signature',a.signature) AS authority,
       json_object('keyEpoch',k.key_epoch,'purpose',k.purpose,'wrapped',k.wrapped,
          'accountKeyGeneration',k.account_key_generation,'accountKeySequence',k.account_key_sequence) AS wrap,
       json_object('keyEpoch',r.key_epoch,'envelope',r.envelope,'wrappedVersionKey',r.wrapped_version_key,
          'signature',r.signature,'signerDeviceId',r.signer_device_id) AS archive
     FROM wanted w CROSS JOIN projects p
     CROSS JOIN e2ee_project_groups g ON g.project_id=p.id
     CROSS JOIN e2ee_project_authority a ON a.project_id=p.id AND a.user_id=?
     CROSS JOIN e2ee_project_keys k ON k.project_id=p.id AND k.user_id=a.user_id
          AND k.key_epoch=w.epoch AND k.purpose='project-key'
     CROSS JOIN e2ee_key_archives r ON r.project_id=p.id AND r.key_epoch=w.epoch
     WHERE p.id=w.id AND p.storage_format=2 AND
       (p.user_id=a.user_id OR (p.status IS NOT 'deleted' AND ${projectSharingPreferenceEnabledSql('p')}
         AND EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id
           AND m.user_id=a.user_id AND m.role IN ('editor','viewer'))))
       AND length(CAST(a.record AS BLOB))+length(CAST(r.envelope AS BLOB))+
         length(CAST(g.group_info AS BLOB))+length(CAST(g.initial_group_info AS BLOB)) <= 65536`
    )
    .bind(
      JSON.stringify(
        items.map((item) => ({
          ...item,
          target: targets.get(item.projectId) ?? 0
        }))
      ),
      userId,
      userId
    )
    .all<Row>();
  const page: ShelfItem[] = [];
  for (const row of results ?? []) {
    const leaves = JSON.parse(row.leaves) as ShelfItem['leaves']['leaves'];
    if (leaves.length > 8 || row.pending > 32 || row.rotated < 0) continue;
    const item: ShelfItem = {
      projectId: row.projectId,
      keyEpoch: row.keyEpoch,
      group: {
        group: {
          ...groupRecord(row),
          pendingProposals: row.pending,
          ...(!row.rotated ? { rotationDue: true } : {})
        }
      },
      leaves: { leaves },
      authority: {
        authority: JSON.parse(row.authority) as E2eeProjectAuthorityRecord
      },
      keys: {
        wraps: [JSON.parse(row.wrap) as E2eeProjectKeyWrap],
        more: false
      },
      archives: {
        archives: [JSON.parse(row.archive) as E2eeKeyArchiveRecord],
        more: false
      }
    };
    if (new TextEncoder().encode(JSON.stringify(item)).length <= 65536)
      page.push(item);
  }
  return json({ userId, items: page });
}
