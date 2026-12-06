import type { Server } from './e2ee-documents';

export const shareExpiryKinds = ['authority', 'delegation'] as const;

/** Advance only the database's millisecond clock, leaving request time alone. */
export function shareExpiryClock(
  srv: Server,
  shareId: string,
  kind: (typeof shareExpiryKinds)[number]
) {
  const { expiry } = srv.db
    .prepare(
      kind === 'authority'
        ? 'SELECT authority_expires_at AS expiry FROM e2ee_share_links WHERE share_id = ?'
        : `SELECT d.expires_at AS expiry FROM e2ee_share_links l
           JOIN projects p ON p.id = l.project_id
           JOIN e2ee_share_delegations d ON d.user_id = p.user_id
           WHERE l.share_id = ?`
    )
    .get(shareId) as { expiry: number };
  // Isolate the two deadlines even when normal issuance caps the authority
  // at the delegation's expiry.
  if (kind === 'delegation') {
    srv.db
      .prepare(
        `UPDATE e2ee_share_links
       SET authority_expires_at = ?, authority_sequence = authority_sequence + 1
       WHERE share_id = ?`
      )
      .run(expiry + 60_000, shareId);
  }
  let now = expiry - 1;
  srv.db.function('unixepoch', (_modifier) => now / 1000);
  return {
    expire: () => {
      now = expiry;
    }
  };
}
