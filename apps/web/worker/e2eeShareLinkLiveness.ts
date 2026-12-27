import { projectSharingPreferenceEnabledSql } from '@openzcad/cloudflare-adapters';

// Signed and lease timestamps are integer milliseconds. Round the database
// clock's fractional seconds back to milliseconds before the exclusive
// comparison.
export const NOW_MS = "ROUND(unixepoch('subsec') * 1000)";

/** A signed link (l) under the project owner's current delegation (d). */
export const SHARE_LINK_UNEXPIRED = `l.authority_expires_at > ${NOW_MS}
  AND d.expires_at > ${NOW_MS}`;

/** The common anonymous access predicate over link l, project p and delegation d. */
export const ANONYMOUS_SHARE_LINK_LIVE = `l.revoked_at IS NULL
  AND l.authority IS NOT NULL AND ${SHARE_LINK_UNEXPIRED}
  AND p.storage_format = 2 AND p.status <> 'deleted'
  AND ${projectSharingPreferenceEnabledSql('p')}`;
