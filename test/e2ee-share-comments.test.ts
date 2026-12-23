/**
 * L08 commenter links on end-to-end encrypted projects (plan decisions 2
 * and 3a): the owner's comment grant beside a link, visitors' unsigned
 * `share-comment` envelopes under the link's share key, members reading
 * them with the share keys they hold, and the owner hiding one. The
 * account stores ciphertext only, and the grant never enters the document's
 * link set, so older builds still open the project.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  exportPublicKey,
  generateSigningKeyPair,
  publicKeyHash,
  shareKeyHash,
  signShareCommentGrant,
  signShareDelegation,
  toBase64Url
} from '@openzcad/crypto';
import { createE2eeShareLinksApi } from '@openzcad/shared';
import worker from '../apps/web/worker/index';
import { handleEncryptedLinkComments } from '../apps/web/worker/e2eeShareComments';
import { deleteAccountData } from '../apps/web/worker/accountDeletion';
import { shareLinkTokenHash } from '../apps/web/worker/e2eeShareLinks';
import {
  decodeContentBlobJob,
  decodeProjectEnvelopeJob
} from '../apps/web/src/lib/e2ee/decodeJobs';
import {
  listLinkComments,
  postLinkComment,
  sealShareComment,
  type LinkCommentsAccess
} from '../apps/web/src/lib/e2ee/shareComments';
import {
  loadEncryptedSharedProject,
  type SharedSnapshotLoaderDeps
} from '../apps/web/src/lib/e2ee/sharedSnapshotLoader';
import {
  allowShareLinkComments,
  allowShareLinkCommentsById,
  commentingShareLinks,
  createShareLink,
  listShareLinkComments,
  publishShareSnapshots,
  renewShareDelegation,
  revokeShareLinks
} from '../apps/web/src/lib/e2ee/shareLinks';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import { shareLinkFromHash } from '../apps/web/src/lib/projectShareLink';
import {
  createEncryptedComments,
  createEncryptedCommentsApi
} from '../apps/web/src/lib/e2ee/encryptedComments';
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
import {
  shareExpiryClock,
  shareExpiryKinds
} from './support/e2ee-share-expiry';

const THIRD = 'user_third';
let owner: Account;
let other: Account;
let third: Account;

beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop']);
  other = await makeAccount(OTHER, ['other_laptop']);
  third = await makeAccount(THIRD, ['third_laptop']);
});

afterEach(() => {
  forgetAllProjectKeys();
});

const accounts = () => [owner, other, third];
const othersOf = (account: Account) =>
  accounts().filter((candidate) => candidate !== account);
const republish: DeviceOptions['onVersionWritten'] = (d, projectId, head) =>
  publishShareSnapshots(d.shareLinks, projectId, head);
const page = (srv: Server, d: Device) =>
  reload(srv, d, { members: othersOf(d.account), onVersionWritten: republish });

/** The visitor's network: anonymous requests, the token in a header. */
function visitorFetch(srv: Server): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const path =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.pathname
          : input.url;
    expect(path).toMatch(/^\/api\/e2ee\/share(\/blobs\/[^/]+|\/comments)?$/);
    expect(new Headers(init?.headers).get('x-openzcad-share-token')).toMatch(
      /^[A-Za-z0-9_-]{43}$/
    );
    expect(init?.credentials).toBe('omit');
    return worker.fetch(
      new Request(`https://example.com${path}`, init),
      srv.env
    );
  };
}

function visitorDeps(srv: Server): SharedSnapshotLoaderDeps {
  return {
    fetch: visitorFetch(srv),
    decodeProjectEnvelope: (job) =>
      decodeProjectEnvelopeJob({ type: 'project-envelope', ...job }),
    decodeContentBlob: (job) =>
      decodeContentBlobJob({ type: 'content-blob', ...job }),
    loadSourceBlob: async () => null,
    putSourceBlob: async () => undefined,
    idleMs: 5_000
  };
}

async function openLink(srv: Server, url: string) {
  return loadEncryptedSharedProject(
    shareLinkFromHash(new URL(url).hash)!,
    () => true,
    visitorDeps(srv)
  );
}

async function sharedWithLink() {
  const shared = await sharedProject(accounts(), owner, other, 'editor');
  const laptop = page(shared.srv, shared.laptop);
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

const PIN = {
  point: [1, 2, 3] as [number, number, number],
  documentVersion: 1
};
/** A link visitor's name with a space, so it can never match ciphertext. */
const VISITOR = 'Ada Lovelace';

describe('comment request transport limits', () => {
  it('retains valid encrypted comments with split UTF-8 and ignored Unicode fields', async () => {
    const { srv, laptop, projectId, link } = await sharedWithLink();
    await allowShareLinkComments(laptop.shareLinks, projectId, {
      shareId: link.shareId,
      shareKey: link.fragment.shareKey
    });
    const access = (await openLink(srv, link.url))!.comments!;
    const baseFetch = visitorFetch(srv);
    const api = createE2eeShareLinksApi(async (input, init) => {
      if (init?.method !== 'POST') return baseFetch(input, init);
      if (typeof init.body !== 'string')
        throw new Error('Expected a JSON request body.');
      const text = JSON.stringify({
        ...JSON.parse(init.body),
        padding: '漢'.repeat(40_000)
      });
      const bytes = new TextEncoder().encode(text);
      expect(text.length).toBeLessThan(100_000);
      expect(bytes.length).toBeGreaterThan(100_000);
      let offset = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (offset === bytes.length) controller.close();
            else {
              const end = Math.min(bytes.length, offset + 997);
              controller.enqueue(bytes.slice(offset, end));
              offset = end;
            }
          }
        },
        { highWaterMark: 0 }
      );
      return baseFetch(input, { ...init, body, duplex: 'half' } as RequestInit);
    });
    await postLinkComment(api as never, access, 'Visitor', {
      anchor: PIN,
      text: 'Still encrypted'
    });
    expect(
      (await listLinkComments(api as never, access)).map((c) => c.text)
    ).toEqual(['Still encrypted']);
  });

  it.each([
    ['visitor path', undefined],
    ['visitor path', '1'],
    ['visitor header', undefined],
    ['visitor header', '1'],
    ['owner grant', undefined],
    ['owner grant', '1']
  ])(
    'bounds streamed comment bodies before EOF: %s, length %s',
    async (route, length) => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const grants = rows(srv, 'SELECT * FROM e2ee_share_comment_grants');
      const state = { chunks: 0, cancelled: false };
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (state.chunks === 10) controller.close();
            else {
              state.chunks++;
              controller.enqueue(new Uint8Array(25_001).fill(32));
            }
          },
          cancel() {
            state.cancelled = true;
          }
        },
        { highWaterMark: 0 }
      );
      const grant = route === 'owner grant';
      const path = grant
        ? `/api/e2ee/projects/${projectId}/share-links/${link.shareId}/comment-grant`
        : route === 'visitor header'
          ? '/api/e2ee/share/comments'
          : `/api/e2ee/share/${link.fragment.token}/comments`;
      const response = await worker.fetch(
        new Request(`https://example.com${path}`, {
          method: grant ? 'PUT' : 'POST',
          headers: {
            'content-type': 'application/json',
            ...(grant ? { 'x-openzcad-development-user': owner.userId } : {}),
            ...(route === 'visitor header'
              ? { 'x-openzcad-share-token': link.fragment.token }
              : {}),
            ...(length ? { 'content-length': length } : {})
          },
          body,
          duplex: 'half'
        } as RequestInit),
        srv.env
      );
      if (route === 'visitor path') {
        expect(response.status).toBe(404);
        expect(state.chunks).toBe(0);
      } else {
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({
          code: 'E2EE_REQUEST_TOO_LARGE'
        });
        expect(state.cancelled).toBe(true);
        expect(state.chunks).toBeLessThan(10);
      }
      expect(body.locked).toBe(false);
      expect(rows(srv, 'SELECT * FROM e2ee_share_comments')).toHaveLength(0);
      expect(rows(srv, 'SELECT * FROM e2ee_share_comment_grants')).toEqual(
        grants
      );
    }
  );
});

describe(
  'commenter links on encrypted projects (L08)',
  { timeout: 120_000 },
  () => {
    it('lets a granted link’s visitor comment under its share key, read by members as via link', async () => {
      const { srv, laptop, member, projectId, link } = await sharedWithLink();

      // Without a grant, the link opens read-only and takes no comments.
      const plain = await openLink(srv, link.url);
      expect(plain!.comments).toBeNull();
      const visitorApi = createE2eeShareLinksApi(visitorFetch(srv));
      expect(await visitorApi.linkComments!(link.fragment.token)).toBeNull();

      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const opened = await openLink(srv, link.url);
      expect(opened!.comments).not.toBeNull();
      const access: LinkCommentsAccess = opened!.comments!;
      const threadId = await postLinkComment(
        visitorApi as never,
        access,
        VISITOR,
        { anchor: PIN, text: 'Secret note about the bore' }
      );
      await postLinkComment(visitorApi as never, access, VISITOR, {
        parentId: threadId,
        text: 'Secret follow-up'
      });

      const seen = await listLinkComments(visitorApi as never, access);
      expect(seen.map((c) => [c.authorName, c.text, c.parentId])).toEqual([
        [`${VISITOR} (via link)`, 'Secret note about the bore', null],
        [`${VISITOR} (via link)`, 'Secret follow-up', threadId]
      ]);
      expect(seen[0]!.anchor).toEqual(PIN);

      // A member opens them with the share key it holds, after checking the
      // grant against the owner's devices.
      const editor = page(srv, member);
      const read = await listShareLinkComments(editor.shareLinks, projectId);
      expect(read.leftOut).toBe(0);
      expect(read.comments.map((c) => c.text)).toEqual([
        'Secret note about the bore',
        'Secret follow-up'
      ]);
      expect(read.comments.every((c) => c.authorUserId === null)).toBe(true);

      // A member replies to the visitor's thread in their own signed log,
      // and the merged view hangs the reply under it.
      const editorComments = createEncryptedComments({
        userId: member.account.userId,
        kit: editor.store.replaced,
        pins: editor.pins,
        api: createEncryptedCommentsApi((path, init) =>
          editor.fetcher(path, init)
        )
      });
      await editorComments.create(projectId, 'Editor', {
        parentId: threadId,
        text: 'Member reply'
      });
      const merged = await editorComments.list(projectId, read.comments);
      expect(
        merged.comments.find((c) => c.text === 'Member reply')
      ).toMatchObject({
        parentId: threadId,
        authorUserId: member.account.userId
      });

      // The account holds ciphertext only. Each probe has a space, which
      // base64url ciphertext, ids and timestamps never contain, so a short
      // plaintext cannot match random ciphertext by chance (`Ada` once did).
      const stored = JSON.stringify(
        rows(srv, 'SELECT * FROM e2ee_share_comments')
      );
      for (const plaintext of [
        'Secret note about the bore',
        'Secret follow-up',
        VISITOR
      ]) {
        expect(plaintext).toContain(' ');
        expect(stored).not.toContain(plaintext);
      }
      // And the grant is not a link-grant mode: the link stays a view link.
      expect(
        rows<{ mode: string }>(srv, 'SELECT mode FROM e2ee_share_links')
      ).toEqual([{ mode: 'view' }]);
    });

    it('keeps encrypted link reads independent by address', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const reads = new Map<string, number>();
      const env = {
        ...srv.env,
        ENVIRONMENT: 'beta' as const,
        AUTH_MODE: 'email-code' as const,
        AUTH_OTP_PEPPER: 'encrypted-comment-limit-test',
        SHARE_LINK_LIMITER: {
          async limit({ key }: { key: string }) {
            const count = (reads.get(key) ?? 0) + 1;
            reads.set(key, count);
            return { success: count <= 60 };
          }
        }
      };
      const visit = (address: string) =>
        worker.fetch(
          new Request('https://example.com/api/e2ee/share/comments', {
            headers: {
              'x-openzcad-share-token': link.fragment.token,
              'cf-connecting-ip': address
            }
          }),
          env
        );
      for (let i = 0; i < 60; i++) {
        const response = await visit('203.0.113.1');
        expect(response.status).toBe(200);
        await response.body?.cancel();
      }
      expect((await visit('203.0.113.1')).status).toBe(429);
      const other = await visit('203.0.113.2');
      expect(other.status).toBe(200);
      expect(await other.json()).toEqual({ comments: [] });
    });

    it('charges the shared write budget only for a validated encrypted comment', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const access = (await openLink(srv, link.url))!.comments!;
      const env = {
        ...srv.env,
        ENVIRONMENT: 'beta' as const,
        AUTH_MODE: 'email-code' as const,
        AUTH_OTP_PEPPER: 'encrypted-comment-limit-test'
      };
      const sealed = await sealShareComment({
        projectId,
        shareId: link.shareId,
        shareKey: access.shareKey,
        keyEpoch: access.keyEpoch,
        epochBindingHash: access.epochBindingHash,
        schemaVersion: access.schemaVersion,
        authorName: 'Visitor',
        comment: { anchor: PIN, text: 'Comment' },
        now: Date.now()
      });
      const post = (body: string) =>
        worker.fetch(
          new Request('https://example.com/api/e2ee/share/comments', {
            method: 'POST',
            headers: {
              'x-openzcad-share-token': access.token,
              'cf-connecting-ip': '203.0.113.1'
            },
            body
          }),
          env
        );
      const bucket = srv.db.prepare(
        'SELECT request_count FROM auth_rate_limits WHERE bucket LIKE ?'
      );
      const sharedKey = `encrypted-share-comment-link-writes:${projectId}:${link.shareId}`;
      expect((await post('{')).status).toBe(400);
      expect(bucket.get('encrypted-share-comment-writes:%')).toMatchObject({
        request_count: 1
      });
      expect(
        (await post(JSON.stringify({ ...sealed, wrappedVersionKey: '' })))
          .status
      ).toBe(400);
      expect(bucket.get(sharedKey)).toBeUndefined();
      expect((await post(JSON.stringify(sealed))).status).toBe(201);
      expect(bucket.get(sharedKey)).toMatchObject({ request_count: 1 });
    });

    it('streams stored link comments in bounded D1 pages and fences their byte quota', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const access = (await openLink(srv, link.url))!.comments!;
      const insert = srv.db.prepare(
        `INSERT INTO e2ee_share_comments
          (project_id, share_id, comment_id, envelope, wrapped_version_key, created_at)
         VALUES (?, ?, ?, ?, ?, '2026-11-17')`
      );
      const envelope = 'a'.repeat(90_000);
      for (let i = 0; i < 24; i++) {
        insert.run(
          projectId,
          link.shareId,
          `fixture_${i}`,
          envelope,
          'b'.repeat(55)
        );
      }
      const visitorApi = createE2eeShareLinksApi(visitorFetch(srv));
      const result = await visitorApi.linkComments!(access.token);
      expect(result?.comments).toHaveLength(24);
      const pages = srv.results.filter(({ sql }) =>
        sql.includes('SELECT live.ok AS live, c.rowid')
      );
      expect(pages.length).toBeGreaterThan(1);
      expect(pages.every(({ bytes }) => bytes < 1024 * 1024)).toBe(true);
      await expect(
        postLinkComment(visitorApi as never, access, 'Visitor', {
          anchor: PIN,
          text: 'An additional comment'
        })
      ).rejects.toMatchObject({ status: 409, code: 'COMMENT_LIMIT' });
      expect(
        rows(srv, 'SELECT comment_id FROM e2ee_share_comments')
      ).toHaveLength(24);

      srv.db
        .prepare(
          "DELETE FROM e2ee_share_comments WHERE comment_id = 'fixture_0'"
        )
        .run();
      const seal = (text: string) =>
        sealShareComment({
          projectId,
          shareId: link.shareId,
          shareKey: access.shareKey,
          keyEpoch: access.keyEpoch,
          epochBindingHash: access.epochBindingHash,
          schemaVersion: access.schemaVersion,
          authorName: 'Visitor',
          comment: { anchor: PIN, text },
          now: Date.now()
        });
      const created = await seal('A comment that fits');
      const firstParty = await visitorApi.postLinkComment!(
        access.token,
        created
      );
      expect(firstParty.comments.map((comment) => comment.commentId)).toEqual([
        created.commentId
      ]);
      const legacy = await worker.fetch(
        new Request('https://example.com/api/e2ee/share/comments', {
          method: 'POST',
          headers: { 'x-openzcad-share-token': access.token },
          body: JSON.stringify(await seal('Another comment that fits'))
        }),
        srv.env
      );
      expect(legacy.status).toBe(201);
      const legacyResult = (await legacy.json()) as {
        comments: { commentId: string }[];
      };
      expect(legacyResult.comments.map(({ commentId }) => commentId)).toContain(
        created.commentId
      );
    });

    it('pages the existing member logs and atomically refuses growth above the project byte budget', async () => {
      const { srv, member, projectId } = await sharedProject(
        accounts(),
        owner,
        other,
        'editor'
      );
      srv.db
        .prepare(
          'INSERT INTO users (id, email, created_at) VALUES (?, NULL, ?)'
        )
        .run('user_retired_fixture', '2026-11-17');
      const insert = srv.db.prepare(
        `INSERT INTO e2ee_project_comment_logs
          (project_id, user_id, sequence, key_epoch, envelope,
           wrapped_version_key, signature, signer_device_id, updated_at)
         VALUES (?, ?, 1, 0, ?, ?, ?, 'fixture-device', '2026-11-17')`
      );
      for (const userId of [OWNER, THIRD, 'user_retired_fixture']) {
        insert.run(
          projectId,
          userId,
          'a'.repeat(1_400_000),
          'b'.repeat(55),
          'c'.repeat(98)
        );
      }
      const editor = page(srv, member);
      const api = createEncryptedCommentsApi((path, init) =>
        editor.fetcher(path, init)
      );
      const logs = await api.logs(projectId);
      expect(logs.logs.map((log) => log.userId)).toEqual(
        [OWNER, 'user_retired_fixture', THIRD].sort()
      );
      const pages = srv.results.filter(({ sql }) =>
        sql.includes('ORDER BY user_id LIMIT 2')
      );
      expect(pages).toHaveLength(2);
      expect(pages.every(({ bytes }) => bytes < 3 * 1024 * 1024)).toBe(true);

      // Use a separately sealed, valid first log as input to the save path.
      // The stored fixture envelopes are opaque to this API.
      const isolated = createEncryptedComments({
        userId: member.account.userId,
        kit: editor.store.replaced,
        pins: editor.pins,
        api: {
          ...api,
          async logs() {
            return { logs: [] };
          }
        }
      });
      await expect(
        isolated.create(projectId, 'Editor', {
          anchor: PIN,
          text: 'A comment over the aggregate limit'
        })
      ).rejects.toMatchObject({ status: 409, code: 'COMMENT_LIMIT' });
      expect(
        rows(srv, 'SELECT user_id FROM e2ee_project_comment_logs')
      ).toHaveLength(3);
      srv.db
        .prepare('DELETE FROM e2ee_project_comment_logs WHERE user_id = ?')
        .run('user_retired_fixture');
      await isolated.create(projectId, 'Editor', {
        anchor: PIN,
        text: 'A comment that fits'
      });
      expect((await api.logs(projectId)).logs).toHaveLength(3);
    });

    it('takes a grant only from the owner, for a live link, signed by a certified owner device', async () => {
      const { srv, laptop, member, projectId, link } = await sharedWithLink();
      // An editor cannot grant comments.
      const editor = page(srv, member);
      await expect(
        allowShareLinkComments(editor.shareLinks, projectId, {
          shareId: link.shareId,
          shareKey: link.fragment.shareKey
        })
      ).rejects.toBeTruthy();
      // A grant for another share key is refused.
      await expect(
        allowShareLinkComments(laptop.shareLinks, projectId, {
          shareId: link.shareId,
          shareKey: new Uint8Array(32).fill(7)
        })
      ).rejects.toMatchObject({ status: 400 });
      expect(rows(srv, 'SELECT * FROM e2ee_share_comment_grants')).toEqual([]);
    });

    it('drops a grant no current owner device signed, until the owner signs again', async () => {
      const { srv, laptop, member, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const opened = await openLink(srv, link.url);
      const visitorApi = createE2eeShareLinksApi(visitorFetch(srv));
      await postLinkComment(visitorApi as never, opened!.comments!, 'Ada', {
        anchor: PIN,
        text: 'Before the device went'
      });
      // The grant's signer is no longer one of the owner's devices (removed):
      // stand in for that with a grant by a key the owner never listed.
      const gone = await generateSigningKeyPair(false);
      const goneRaw = await exportPublicKey(gone.publicKey);
      const stale = await signShareCommentGrant(gone.privateKey, {
        projectId,
        shareId: link.shareId,
        shareKeyHash: await shareKeyHash(link.fragment.shareKey),
        issuedAt: Date.now(),
        signerKeyHash: await publicKeyHash(goneRaw)
      });
      srv.db
        .prepare(
          'UPDATE e2ee_share_comment_grants SET grant_statement = ?, grant_signature = ? WHERE share_id = ?'
        )
        .run(
          toBase64Url(stale.statement),
          toBase64Url(stale.signature),
          link.shareId
        );
      const editor = page(srv, member);
      expect([
        ...(await commentingShareLinks(editor.shareLinks, projectId))
      ]).toEqual([]);
      expect(
        (await listShareLinkComments(editor.shareLinks, projectId)).leftOut
      ).toBe(1);

      // The owner allows comments again: the new grant replaces the old one.
      await allowShareLinkCommentsById(
        laptop.shareLinks,
        projectId,
        link.shareId
      );
      expect([
        ...(await commentingShareLinks(editor.shareLinks, projectId))
      ]).toEqual([link.shareId]);
      expect(
        (
          await listShareLinkComments(editor.shareLinks, projectId)
        ).comments.map((c) => c.text)
      ).toEqual(['Before the device went']);
    });

    it('lets the owner hide a comment, and ends with the link', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: link.shareId,
        shareKey: link.fragment.shareKey
      });
      const opened = await openLink(srv, link.url);
      const visitorApi = createE2eeShareLinksApi(visitorFetch(srv));
      const access: LinkCommentsAccess = opened!.comments!;
      const hidden = await postLinkComment(
        visitorApi as never,
        access,
        'Spam',
        {
          anchor: PIN,
          text: 'Buy now'
        }
      );
      await postLinkComment(visitorApi as never, access, 'Ada', {
        anchor: PIN,
        text: 'Keep me'
      });
      await laptop.shareLinks.api.hideShareComment!(projectId, hidden);
      expect(
        (
          await listShareLinkComments(laptop.shareLinks, projectId)
        ).comments.map((c) => c.text)
      ).toEqual(['Keep me']);

      // A visitor's write refuses an envelope of another kind or project.
      const bogus = await worker.fetch(
        new Request('https://example.com/api/e2ee/share/comments', {
          method: 'POST',
          headers: {
            'x-openzcad-share-token': link.fragment.token,
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            commentId: 'lcm_x',
            envelope: 'AAAA',
            wrappedVersionKey: 'AAAA'
          })
        }),
        srv.env
      );
      expect(bogus.status).toBe(400);

      // A post let in just before the link's comments end (a forget that
      // finishes meanwhile) inserts nothing: the insert checks again.
      const sealed = await sealShareComment({
        projectId,
        shareId: link.shareId,
        shareKey: link.fragment.shareKey,
        keyEpoch: access.keyEpoch,
        epochBindingHash: access.epochBindingHash,
        schemaVersion: access.schemaVersion,
        authorName: 'Late',
        comment: { anchor: PIN, text: 'Racing the forget' },
        now: Date.now()
      });
      const db = srv.env.DB as D1Database;
      const racing = new Proxy(db, {
        get(target, key, receiver) {
          if (key !== 'prepare')
            return Reflect.get(target, key, receiver) as unknown;
          return (sql: string) => {
            if (sql.includes('INSERT INTO e2ee_share_comments')) {
              srv.db
                .prepare(
                  'DELETE FROM e2ee_share_comment_grants WHERE share_id = ?'
                )
                .run(link.shareId);
            }
            return target.prepare(sql);
          };
        }
      });
      const before = rows(
        srv,
        'SELECT comment_id FROM e2ee_share_comments'
      ).length;
      const raced = await handleEncryptedLinkComments(
        new Request(
          `https://example.com/api/e2ee/share/${link.fragment.token}/comments`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(sealed)
          }
        ),
        `/api/e2ee/share/${link.fragment.token}/comments`,
        racing,
        true,
        shareLinkTokenHash
      );
      expect(raced.status).toBe(404);
      expect(
        rows(srv, 'SELECT comment_id FROM e2ee_share_comments')
      ).toHaveLength(before);

      // Revoked, the link takes no more comments and serves none.
      await revokeShareLinks(laptop.shareLinks, projectId, [link.shareId]);
      expect(await visitorApi.linkComments!(link.fragment.token)).toBeNull();
      await expect(
        postLinkComment(visitorApi as never, access, 'Ada', {
          anchor: PIN,
          text: 'Too late'
        })
      ).rejects.toMatchObject({ status: 404 });
    });
  }
);

/** The owner's Project sharing switch, as the settings route stores it. */
function setSharing(srv: Server, enabled: boolean) {
  srv.db
    .prepare(
      `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT (user_id) DO UPDATE SET settings_json = excluded.settings_json`
    )
    .run(
      OWNER,
      JSON.stringify({ collaboration: { enabled } }),
      new Date().toISOString()
    );
}

/** The visitor's read of comment rows, after the response size preflight. */
const commentRead = (sql: string) => sql.includes('c.wrapped_version_key');

describe(
  'encrypted commenter links end with the owner’s authority',
  { timeout: 120_000 },
  () => {
    async function commenting() {
      const shared = await sharedWithLink();
      await allowShareLinkComments(shared.laptop.shareLinks, shared.projectId, {
        shareId: shared.link.shareId,
        shareKey: shared.link.fragment.shareKey
      });
      const opened = await openLink(shared.srv, shared.link.url);
      const access: LinkCommentsAccess = opened!.comments!;
      const visitorApi = createE2eeShareLinksApi(visitorFetch(shared.srv));
      await postLinkComment(visitorApi as never, access, VISITOR, {
        anchor: PIN,
        text: 'Before the change'
      });
      const sealed = (text: string) =>
        sealShareComment({
          projectId: shared.projectId,
          shareId: shared.link.shareId,
          shareKey: shared.link.fragment.shareKey,
          keyEpoch: access.keyEpoch,
          epochBindingHash: access.epochBindingHash,
          schemaVersion: access.schemaVersion,
          authorName: 'Late',
          comment: { anchor: PIN, text },
          now: Date.now()
        });
      const post = async (db: D1Database, text: string, single = false) =>
        handleEncryptedLinkComments(
          new Request('https://example.com/api/e2ee/share/comments', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(single ? { prefer: 'return=representation' } : {})
            },
            body: JSON.stringify(await sealed(text))
          }),
          `/api/e2ee/share/${shared.link.fragment.token}/comments`,
          db,
          true,
          shareLinkTokenHash
        );
      const get = (db: D1Database) =>
        handleEncryptedLinkComments(
          new Request('https://example.com/api/e2ee/share/comments'),
          `/api/e2ee/share/${shared.link.fragment.token}/comments`,
          db,
          true,
          shareLinkTokenHash
        );
      const count = () =>
        rows(shared.srv, 'SELECT comment_id FROM e2ee_share_comments').length;
      return { ...shared, access, visitorApi, post, get, count };
    }

    describe.each(shareExpiryKinds)('%s expiry', (kind) => {
      it('takes no comment for a project whose deletion has begun (#3159)', async () => {
        const { srv, projectId, access, visitorApi } = await commenting();
        const post = () =>
          postLinkComment(visitorApi as never, access, VISITOR, {
            anchor: PIN,
            text: 'During the deletion'
          });
        const before = rows(srv, 'SELECT comment_id FROM e2ee_share_comments');
        srv.db
          .prepare(
            `INSERT INTO project_copy_cleanup_claims (project_id, claimed_at)
           VALUES (?, '2026-12-01T00:00:00.000Z')`
          )
          .run(projectId);
        await expect(post()).rejects.toMatchObject({ status: 404 });
        expect(rows(srv, 'SELECT comment_id FROM e2ee_share_comments')).toEqual(
          before
        );
        srv.db.prepare('DELETE FROM project_copy_cleanup_claims').run();
        await post();
      });

      it('fences comment reads at the response query', async () => {
        const { srv, link, get } = await commenting();
        const db = srv.env.DB as D1Database;
        const clock = shareExpiryClock(srv, link.shareId, kind);
        const allowed = await get(db);
        expect(allowed.status).toBe(200);
        expect(
          ((await allowed.json()) as { comments: unknown[] }).comments
        ).toHaveLength(1);
        const raced = await get(racingDb(srv, commentRead, clock.expire));
        const expired = await get(db);
        for (const response of [raced, expired]) {
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({
            error: 'Share link not found.'
          });
        }
      });

      it('fences comment writes at the insert', async () => {
        const { srv, link, post, count } = await commenting();
        const db = srv.env.DB as D1Database;
        const clock = shareExpiryClock(srv, link.shareId, kind);
        expect((await post(db, 'Just before expiry', true)).status).toBe(201);
        const raced = await post(
          racingDb(srv, 'INSERT INTO e2ee_share_comments', clock.expire),
          'Racing expiry',
          true
        );
        const expired = await post(db, 'After expiry', true);
        for (const response of [raced, expired]) {
          expect(response.status).toBe(404);
          expect(await response.json()).toEqual({
            error: 'Share link not found.'
          });
        }
        expect(count()).toBe(2);
      });
    });

    it('ends with the owner’s Project sharing switch, and resumes with it', async () => {
      const { srv, link, access, visitorApi, post, count } = await commenting();
      setSharing(srv, false);
      expect(await visitorApi.linkComments!(link.fragment.token)).toBeNull();
      await expect(
        postLinkComment(visitorApi as never, access, VISITOR, {
          anchor: PIN,
          text: 'After sharing went off'
        })
      ).rejects.toMatchObject({ status: 404 });
      expect(count()).toBe(1);

      // Turned back on, the link's own state decides again.
      setSharing(srv, true);
      expect(
        (await visitorApi.linkComments!(link.fragment.token))!.comments
      ).toHaveLength(1);

      // A post let in just before the switch goes off inserts nothing.
      const raced = await post(
        racingDb(srv, 'INSERT INTO e2ee_share_comments', () =>
          setSharing(srv, false)
        ),
        'Racing the switch'
      );
      expect(raced.status).toBe(404);
      expect(count()).toBe(1);
    });

    it('ends with a profile deletion of the owner, and a new identity does not revive it', async () => {
      const { srv, link, access, visitorApi, post, count } = await commenting();
      // A post let in just before the owner's profile goes inserts nothing.
      const raced = await post(
        racingDb(srv, 'INSERT INTO e2ee_share_comments', () => {
          srv.db
            .prepare('DELETE FROM e2ee_share_delegations WHERE user_id = ?')
            .run(OWNER);
        }),
        'Racing the deletion'
      );
      expect(raced.status).toBe(404);
      expect(count()).toBe(1);

      await deleteAccountData(
        { userId: OWNER as never, displayName: 'Owner', mode: 'development' },
        {
          scope: 'profile',
          confirmation: 'DELETE CLOUD PROFILE',
          acknowledgedEncryptedProjectCount: 1
        },
        srv.env,
        { deleteOwnedProjects: async () => [] } as never
      );
      // The link and its grant rows stay with the kept project...
      expect(rows(srv, 'SELECT 1 FROM e2ee_share_comment_grants')).toHaveLength(
        1
      );
      // ...but they serve and take no comments, like the snapshot route.
      expect(await visitorApi.linkComments!(link.fragment.token)).toBeNull();
      await expect(
        postLinkComment(visitorApi as never, access, VISITOR, {
          anchor: PIN,
          text: 'After the deletion'
        })
      ).rejects.toMatchObject({ status: 404 });
      expect(count()).toBe(1);
    });

    it('serves no comments under another identity than the link names', async () => {
      const { srv, link, visitorApi } = await commenting();
      expect(
        (await visitorApi.linkComments!(link.fragment.token))!.comments
      ).toHaveLength(1);
      // A fresh identity of the owner, with a delegation, as after setting
      // encryption up again: the link names the old one.
      const fresh = rows<{ identity_key: string }>(
        srv,
        'SELECT identity_key FROM e2ee_identities WHERE user_id = ?',
        OTHER
      )[0]!.identity_key;
      srv.db
        .prepare(
          'UPDATE e2ee_identities SET identity_key = ? WHERE user_id = ?'
        )
        .run(fresh, OWNER);
      expect(await visitorApi.linkComments!(link.fragment.token)).toBeNull();
    });

    it.each([
      ['the sharing switch', (srv: Server) => setSharing(srv, false)],
      [
        'a profile deletion',
        (srv: Server) => {
          srv.db
            .prepare('DELETE FROM e2ee_share_delegations WHERE user_id = ?')
            .run(OWNER);
          srv.db
            .prepare('DELETE FROM e2ee_identities WHERE user_id = ?')
            .run(OWNER);
        }
      ]
    ])('returns no comments to a read that %s overtakes', async (_, revoke) => {
      const { srv, get } = await commenting();
      // Let in, then revoked before its comments are read.
      const read = await get(racingDb(srv, commentRead, () => revoke(srv)));
      expect(read.status).toBe(404);
      expect(await read.json()).not.toHaveProperty('comments');
    });

    it('stops a comment stream if the link is revoked before its next page', async () => {
      const { srv, projectId, get } = await commenting();
      const copy = srv.db.prepare(
        `INSERT INTO e2ee_share_comments
           (project_id, share_id, comment_id, envelope, wrapped_version_key, created_at)
         SELECT project_id, share_id, ?, envelope, wrapped_version_key, created_at
         FROM e2ee_share_comments WHERE project_id = ? LIMIT 1`
      );
      for (let i = 0; i < 8; i++) copy.run(`page_fixture_${i}`, projectId);
      const read = await get(
        racingDb(srv, '(c.created_at, c.rowid) >', () => setSharing(srv, false))
      );
      expect(read.status).toBe(200);
      await expect(read.json()).rejects.toThrow(
        'Share link is no longer available'
      );
    });

    it.each([false, true])(
      'answers a post the sharing switch overtakes after its insert with no comments (single=%s)',
      async (single) => {
        const { srv, post } = await commenting();
        const posted = await post(
          racingDb(srv, commentRead, () => setSharing(srv, false)),
          'Landed just before the switch',
          single
        );
        expect(posted.status).toBe(404);
        const body = (await posted.json()) as Record<string, unknown>;
        expect(body).not.toHaveProperty('comments');
        expect(JSON.stringify(body)).not.toContain('wrapped');
      }
    );

    it('stores no grant once the session that sent it expired', async () => {
      const { srv, laptop, projectId } = await sharedWithLink();
      const second = await createShareLink(
        laptop.shareLinks,
        projectId,
        'view'
      );
      const refused = await withDb(
        srv,
        racingDb(srv, 'INSERT INTO e2ee_share_comment_grants', () =>
          expireOwnerSessions(srv)
        ),
        () =>
          allowShareLinkComments(laptop.shareLinks, projectId, {
            shareId: second.shareId,
            shareKey: second.fragment.shareKey
          })
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 401 });
      expect(rows(srv, 'SELECT * FROM e2ee_share_comment_grants')).toEqual([]);
    });

    it('keeps a comment whose hide outlived the owner’s session', async () => {
      const { srv, laptop, projectId, count } = await commenting();
      const [comment] = rows<{ comment_id: string }>(
        srv,
        'SELECT comment_id FROM e2ee_share_comments'
      );
      const refused = await withDb(
        srv,
        racingDb(srv, 'DELETE FROM e2ee_share_comments', () =>
          expireOwnerSessions(srv)
        ),
        () =>
          laptop.shareLinks.api.hideShareComment!(
            projectId,
            comment!.comment_id
          )
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 401 });
      expect(count()).toBe(1);
    });

    it('stores no grant once the session that sent it has signed out', async () => {
      const { srv, laptop, projectId } = await sharedWithLink();
      const second = await createShareLink(
        laptop.shareLinks,
        projectId,
        'view'
      );
      const refused = await withDb(
        srv,
        racingDb(srv, 'INSERT INTO e2ee_share_comment_grants', () => {
          srv.db
            .prepare('DELETE FROM auth_sessions WHERE user_id = ?')
            .run(OWNER);
        }),
        () =>
          allowShareLinkComments(laptop.shareLinks, projectId, {
            shareId: second.shareId,
            shareKey: second.fragment.shareKey
          })
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 401 });
      expect(rows(srv, 'SELECT * FROM e2ee_share_comment_grants')).toEqual([]);

      // Unraced, the same grant is stored.
      await allowShareLinkComments(laptop.shareLinks, projectId, {
        shareId: second.shareId,
        shareKey: second.fragment.shareKey
      });
      expect(
        rows(srv, 'SELECT share_id FROM e2ee_share_comment_grants')
      ).toEqual([{ share_id: second.shareId }]);
    });

    it('stores no grant once its signer’s device list moved', async () => {
      const { srv, laptop, projectId, link } = await sharedWithLink();
      const moved = await withDb(
        srv,
        racingDb(srv, 'INSERT INTO e2ee_share_comment_grants', () => {
          // A newer device-list head, as a device removal writes.
          const head = rows<Record<string, unknown>>(
            srv,
            `SELECT * FROM e2ee_device_list_entries WHERE user_id = ?
             ORDER BY generation DESC, sequence DESC LIMIT 1`,
            OWNER
          )[0]!;
          const columns = Object.keys(head);
          srv.db
            .prepare(
              `INSERT INTO e2ee_device_list_entries (${columns.join(', ')})
               VALUES (${columns.map(() => '?').join(', ')})`
            )
            .run(
              ...(columns.map((column) =>
                column === 'sequence' ? Number(head.sequence) + 1 : head[column]
              ) as never[])
            );
        }),
        () =>
          allowShareLinkComments(laptop.shareLinks, projectId, {
            shareId: link.shareId,
            shareKey: link.fragment.shareKey
          })
      ).catch((error: unknown) => error);
      expect(moved).toMatchObject({ status: 409 });
      expect(rows(srv, 'SELECT * FROM e2ee_share_comment_grants')).toEqual([]);
    });

    it('keeps a comment the owner’s signed-out session asked to hide', async () => {
      const { srv, laptop, projectId, count } = await commenting();
      const [comment] = rows<{ comment_id: string }>(
        srv,
        'SELECT comment_id FROM e2ee_share_comments'
      );
      const refused = await withDb(
        srv,
        racingDb(srv, 'DELETE FROM e2ee_share_comments', () => {
          srv.db
            .prepare('DELETE FROM auth_sessions WHERE user_id = ?')
            .run(OWNER);
        }),
        () =>
          laptop.shareLinks.api.hideShareComment!(
            projectId,
            comment!.comment_id
          )
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({ status: 401 });
      expect(count()).toBe(1);

      await laptop.shareLinks.api.hideShareComment!(
        projectId,
        comment!.comment_id
      );
      expect(count()).toBe(0);
    });
  }
);
