/**
 * An E2EE write whose request was let in just before its session expired
 * writes nothing once its statement runs after the expiry: the statement
 * that gates each write (and every statement chained on it) judges the
 * session by the database's clock as it executes, not at admission.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { signShareDelegation } from '@openzcad/crypto';
import { commitProjectGroup } from '../apps/web/src/lib/e2ee/projectGroups';
import {
  createShareLink,
  issueShareAuthorities,
  publishShareSnapshots,
  renewShareDelegation,
  revokeShareLinks
} from '../apps/web/src/lib/e2ee/shareLinks';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import {
  OTHER,
  OWNER,
  makeAccount,
  reload,
  rows,
  type Account,
  type Device,
  type DeviceOptions,
  type Server
} from './support/e2ee-documents';
import { sharedProject } from './support/e2ee-members';
import { expireOwnerSessions, racingDb, withDb } from './support/e2ee-races';

let owner: Account;
let other: Account;

beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop']);
  other = await makeAccount(OTHER, ['other_laptop']);
});

afterEach(() => {
  forgetAllProjectKeys();
});

const accounts = () => [owner, other];
const republish: DeviceOptions['onVersionWritten'] = (d, projectId, head) =>
  publishShareSnapshots(d.shareLinks, projectId, head);

async function sharedWithLink() {
  const shared = await sharedProject(accounts(), owner, other, 'editor');
  const laptop = reload(shared.srv, shared.laptop, {
    members: [other],
    onVersionWritten: republish
  });
  await renewShareDelegation(laptop.shareLinks, (value) =>
    signShareDelegation(owner.identityPrivateKey, value)
  );
  const link = await createShareLink(
    laptop.shareLinks,
    shared.projectId,
    'view'
  );
  return { ...shared, laptop, link };
}

/** The statuses the Worker answered `d` with, by method and path. */
function answers(d: Device): [string, string, number][] {
  const seen: [string, string, number][] = [];
  d.answer = async (path, init, response) => {
    seen.push([init?.method ?? 'GET', path, response.status]);
    return response;
  };
  return seen;
}

/** Runs `write` with the owner's sessions expiring as `marker` is prepared. */
function expiringAt<T>(srv: Server, marker: string, write: () => Promise<T>) {
  return withDb(
    srv,
    racingDb(srv, marker, () => expireOwnerSessions(srv)),
    write
  ).catch((error: unknown) => error);
}

describe(
  'E2EE writes judge the session as they land',
  { timeout: 120_000 },
  () => {
    it('stores no share-authority statement after the session expired', async () => {
      const { srv, laptop, projectId } = await sharedWithLink();
      const stored = () =>
        rows(srv, 'SELECT authority, authority_sequence FROM e2ee_share_links');
      const before = stored();
      const seen = answers(laptop);
      await expiringAt(srv, 'SET authority = ?', () =>
        issueShareAuthorities(laptop.shareLinks, projectId, { force: true })
      );
      expect(seen).toContainEqual([
        'PUT',
        expect.stringMatching(/\/authority$/),
        401
      ]);
      expect(stored()).toEqual(before);
    });

    it('stores no share snapshot after the session expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      const stored = () =>
        rows(srv, 'SELECT snapshot_hash, updated_at FROM e2ee_share_snapshots');
      const before = stored();
      const seen = answers(laptop);
      await expiringAt(srv, 'INSERT INTO e2ee_share_snapshots', () =>
        publishShareSnapshots(laptop.shareLinks, projectId, undefined, {
          republish: [link.shareId]
        })
      );
      expect(seen).toContainEqual([
        'PUT',
        expect.stringMatching(/\/snapshot$/),
        401
      ]);
      expect(stored()).toEqual(before);
    });

    it('lands no MLS Commit after the session expired', async () => {
      const { srv, laptop, projectId } = await sharedProject(
        accounts(),
        owner,
        other,
        'editor'
      );
      const stored = () => ({
        commits: rows(srv, 'SELECT epoch FROM e2ee_mls_commits'),
        group: rows(srv, 'SELECT epoch, group_info FROM e2ee_project_groups')
      });
      const before = stored();
      const refused = await expiringAt(
        srv,
        'INSERT INTO e2ee_mls_commits',
        () => commitProjectGroup(laptop.groups, projectId)
      );
      expect(refused).toMatchObject({ status: 401 });
      expect(stored()).toEqual(before);
    });

    it('stores no share key after the session expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      // A Commit moves the key epoch: the link's key is wrapped again.
      await commitProjectGroup(laptop.groups, projectId);
      const keys = () =>
        rows(
          srv,
          'SELECT key_epoch FROM e2ee_share_keys WHERE share_id = ? ORDER BY key_epoch',
          link.shareId
        );
      const before = keys();
      const seen = answers(laptop);
      await expiringAt(srv, 'INSERT INTO e2ee_share_keys', () =>
        publishShareSnapshots(laptop.shareLinks, projectId, undefined, {
          republish: [link.shareId]
        })
      );
      expect(seen).toContainEqual([
        'POST',
        expect.stringMatching(/\/keys$/),
        401
      ]);
      expect(keys()).toEqual(before);
    });

    it('stores no share delegation after the session expired', async () => {
      const { srv, laptop } = await sharedProject(
        accounts(),
        owner,
        other,
        'editor'
      );
      const refused = await expiringAt(
        srv,
        'INSERT INTO e2ee_share_delegations',
        () =>
          renewShareDelegation(laptop.shareLinks, (value) =>
            signShareDelegation(owner.identityPrivateKey, value)
          )
      );
      expect(refused).toMatchObject({ status: 401 });
      expect(rows(srv, 'SELECT * FROM e2ee_share_delegations')).toEqual([]);
    });

    it('registers no share link after the session expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      const seen = answers(laptop);
      const refused = await expiringAt(
        srv,
        'INSERT INTO e2ee_share_links',
        () => createShareLink(laptop.shareLinks, projectId, 'view')
      );
      expect(refused).toBeInstanceOf(Error);
      expect(seen).toContainEqual([
        'POST',
        expect.stringMatching(/\/share-links$/),
        401
      ]);
      expect(rows(srv, 'SELECT share_id FROM e2ee_share_links')).toEqual([
        { share_id: link.shareId }
      ]);
    });

    it('forgets no share link after the session expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      const seen = answers(laptop);
      await expiringAt(srv, 'SET revoked_at = ?', () =>
        revokeShareLinks(laptop.shareLinks, projectId, [link.shareId])
      );
      expect(seen).toContainEqual([
        'DELETE',
        expect.stringContaining(`/share-links/${link.shareId}`),
        401
      ]);
      expect(
        rows(
          srv,
          'SELECT revoked_at FROM e2ee_share_links WHERE share_id = ?',
          link.shareId
        )
      ).toEqual([{ revoked_at: null }]);
    });

    it('serves no stored share key to a session that expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await commitProjectGroup(laptop.groups, projectId);
      // The owner's device stores the link's key for the new epoch; keep
      // that signed request to send again.
      let sent: { path: string; body: string } | null = null;
      laptop.before = async (path, init) => {
        if (init.method === 'POST' && path.endsWith('/keys')) {
          sent = { path, body: init.body as string };
        }
      };
      await publishShareSnapshots(laptop.shareLinks, projectId, undefined, {
        republish: [link.shareId]
      });
      laptop.before = undefined;
      const request = sent as { path: string; body: string } | null;
      expect(request).not.toBeNull();
      // Again, but its session expires before the insert (which also finds
      // the wrap stored): the fallback serves no stored ciphertext.
      const response = (await expiringAt(
        srv,
        'INSERT INTO e2ee_share_keys',
        () =>
          laptop.fetcher(request!.path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: request!.body
          })
      )) as Response;
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('wrapped');
    });

    it('cleans up after no forget once the session expired', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      // Another request's forget lands between this one's checks and its
      // update, as the session expires: what that forget left behind (a
      // comment here) is not cleaned up under the expired session.
      const leftover = () =>
        rows(srv, 'SELECT comment_id FROM e2ee_share_comments');
      const seen = answers(laptop);
      await withDb(
        srv,
        racingDb(srv, 'SET revoked_at = ?', () => {
          srv.db
            .prepare(
              `UPDATE e2ee_share_links
               SET revoked_at = ?, authority = NULL, authority_signature = NULL,
                   authority_sequence = NULL, authority_expires_at = NULL
               WHERE share_id = ?`
            )
            .run(new Date().toISOString(), link.shareId);
          srv.db
            .prepare(
              `INSERT INTO e2ee_share_comments
                 (project_id, share_id, comment_id, envelope,
                  wrapped_version_key, created_at)
               VALUES (?, ?, 'lcm_left', 'AAAA', ?, ?)`
            )
            .run(
              projectId,
              link.shareId,
              'A'.repeat(55),
              new Date().toISOString()
            );
          expireOwnerSessions(srv);
        }),
        () => revokeShareLinks(laptop.shareLinks, projectId, [link.shareId])
      ).catch((error: unknown) => error);
      expect(seen).toContainEqual([
        'DELETE',
        expect.stringContaining(`/share-links/${link.shareId}`),
        401
      ]);
      expect(leftover()).toEqual([{ comment_id: 'lcm_left' }]);
    });
  }
);
