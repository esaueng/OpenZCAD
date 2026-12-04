import { describe, expect, it } from 'vitest';
import worker from '../apps/web/worker/index';
import {
  D1R2PersistenceService,
  projectLiveAccessExistsSql
} from '@openzcad/cloudflare-adapters';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectComment } from '@openzcad/shared';
import { hashProjectInvitationToken } from '../apps/web/worker/sharing';
import {
  createProjectComment,
  listProjectComments,
  MAX_PLAINTEXT_LINK_COMMENTS,
  parseLinkCommentRequest,
  ProjectCommentRequestError
} from '../apps/web/worker/projectComments';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const token = (seed: string) => seed.repeat(43).slice(0, 43);

function database() {
  const document = createProjectDocument('Bracket', toUserId('user_owner'));
  const db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    document.ownerUserId,
    'owner@example.com',
    '2026-11-16T00:00:00.000Z'
  );
  db.prepare(
    `INSERT INTO projects (id, user_id, name, document_json, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    document.projectId,
    document.ownerUserId,
    document.name,
    JSON.stringify(document),
    '2026-11-16T00:00:00.000Z'
  );
  const env = {
    ENVIRONMENT: 'development' as const,
    AUTH_MODE: 'development' as const,
    ARTIFACTS: {} as R2Bucket,
    PROJECT_SHARING_ENABLED: 'true',
    DB: sqliteD1(db)
  };
  return { db, document, env, service: new D1R2PersistenceService(env) };
}

async function link(
  service: D1R2PersistenceService,
  document: ReturnType<typeof database>['document'],
  id: string,
  seed: string,
  comments: boolean
) {
  return service.createProjectShareLink(
    document.ownerUserId,
    document.projectId,
    {
      shareLinkId: id,
      mode: 'tweak',
      tokenHash: await hashProjectInvitationToken(token(seed)),
      createdAt: Math.floor(Date.now() / 1000),
      ...(comments ? { comments } : {})
    }
  );
}

const anchor = { point: [1, 2, 3], documentVersion: 1 };

describe('L08 commenter links (migration 0059)', () => {
  it('marks a commenter link everywhere the owner and the visitor read it', async () => {
    const { document, service } = database();
    expect(await link(service, document, 'share_c', 'c', true)).toMatchObject({
      comments: true
    });
    expect(
      await link(service, document, 'share_p', 'p', false)
    ).not.toHaveProperty('comments');
    const listed = await service.listProjectShareLinks(
      document.ownerUserId,
      document.projectId
    );
    expect(
      Object.fromEntries(
        listed.map((entry) => [entry.shareLinkId, entry.comments ?? false])
      )
    ).toEqual({ share_c: true, share_p: false });
    const shared = await service.loadSharedProjectByTokenHash(
      await hashProjectInvitationToken(token('c'))
    );
    expect(shared?.comments).toBe(true);
  });

  it('lets a commenter link’s visitor read and write, signed and without an account', async () => {
    const { db, document, env, service } = database();
    await link(service, document, 'share_c', 'c', true);
    await link(service, document, 'share_p', 'p', false);
    // As the browser sends it: the token in its header, not the URL.
    const visit = (seed: string, init?: RequestInit) =>
      worker.fetch(
        new Request('https://example.com/api/share/comments', {
          ...init,
          headers: { 'x-openzcad-share-token': token(seed) }
        }),
        env
      );
    const posted = await visit('c', {
      method: 'POST',
      body: JSON.stringify({ name: '  Sam  ', anchor, text: 'Chamfer this?' })
    });
    expect(posted.status).toBe(201);
    const { comment } = (await posted.json()) as { comment: ProjectComment };
    expect(comment).toMatchObject({
      authorUserId: null,
      authorName: 'Sam (via link)',
      text: 'Chamfer this?'
    });
    expect(
      db
        .prepare('SELECT author_user_id, share_link_id FROM project_comments')
        .get()
    ).toEqual({ author_user_id: null, share_link_id: 'share_c' });
    // Members see it with the rest of the project's comments.
    expect(
      (await listProjectComments(env.DB, document.projectId)).map(
        (entry) => entry.authorName
      )
    ).toEqual(['Sam (via link)']);
    const read = await visit('c');
    expect(read.status).toBe(200);
    expect(
      ((await read.json()) as { comments: ProjectComment[] }).comments
    ).toHaveLength(1);

    // A view-or-tweak link, an unknown token and a revoked link: one 404.
    expect((await visit('p')).status).toBe(404);
    expect((await visit('x')).status).toBe(404);
    expect(
      (
        await visit('p', {
          method: 'POST',
          body: JSON.stringify({ name: 'Eve', anchor, text: 'Spam' })
        })
      ).status
    ).toBe(404);
    await service.revokeProjectShareLink(
      document.ownerUserId,
      document.projectId,
      'share_c',
      Math.floor(Date.now() / 1000) + 1
    );
    expect((await visit('c')).status).toBe(404);
    // The comment outlives the link; its source is kept until the link row goes.
    expect(await listProjectComments(env.DB, document.projectId)).toHaveLength(
      1
    );
  });

  it('reserves capacity for members and other commenter links', async () => {
    const { db, document, env, service } = database();
    await link(service, document, 'share_c', 'c', true);
    await link(service, document, 'share_d', 'd', true);
    const insert = db.prepare(
      `INSERT INTO project_comments
         (id, project_id, author_name, body_text, anchor_json, created_at, share_link_id)
       VALUES (?, ?, 'Visitor', 'Existing comment', ?, '2026-11-16', 'share_c')`
    );
    for (let i = 0; i < MAX_PLAINTEXT_LINK_COMMENTS; i++) {
      insert.run(`cmt_${i}`, document.projectId, JSON.stringify(anchor));
    }
    const post = (seed: string) =>
      worker.fetch(
        new Request('https://example.com/api/share/comments', {
          method: 'POST',
          headers: { 'x-openzcad-share-token': token(seed) },
          body: JSON.stringify({
            name: 'Visitor',
            anchor,
            text: 'Another comment'
          })
        }),
        env
      );
    expect((await post('c')).status).toBe(409);
    expect((await post('d')).status).toBe(201);
    await createProjectComment(
      env.DB,
      document.projectId,
      {
        userId: document.ownerUserId,
        role: 'owner',
        name: 'Owner',
        liveAccess: (need) =>
          projectLiveAccessExistsSql(
            env,
            document.projectId,
            document.ownerUserId,
            need
          )
      },
      {
        anchor: { point: [1, 2, 3], documentVersion: 1 },
        text: 'Member comment'
      }
    );
    const response = await worker.fetch(
      new Request('https://example.com/api/share/comments', {
        headers: { 'x-openzcad-share-token': token('c') }
      }),
      env
    );
    const result = (await response.json()) as { comments: ProjectComment[] };
    expect(result.comments).toHaveLength(MAX_PLAINTEXT_LINK_COMMENTS + 2);
    expect(
      result.comments.every((comment) => comment.authorUserId === null)
    ).toBe(true);
  });

  it('does not spend a shared link budget on visitor reads', async () => {
    const { document, env, service } = database();
    await link(service, document, 'share_c', 'c', true);
    const reads = new Map<string, number>();
    const limited = {
      ...env,
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      AUTH_OTP_PEPPER: 'comment-limit-test',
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
        new Request('https://example.com/api/share/comments', {
          headers: {
            'x-openzcad-share-token': token('c'),
            'cf-connecting-ip': address
          }
        }),
        limited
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

  it('charges the shared write budget only for a validated plaintext comment', async () => {
    const { db, document, env, service } = database();
    await link(service, document, 'share_c', 'c', true);
    let revokeDuringDebit = false;
    const limited = {
      ...env,
      ENVIRONMENT: 'beta' as const,
      AUTH_MODE: 'email-code' as const,
      AUTH_OTP_PEPPER: 'comment-limit-test',
      DB: sqliteD1(db, {
        onStatement(sql, bindings) {
          if (
            revokeDuringDebit &&
            sql.includes('INSERT INTO auth_rate_limits') &&
            bindings[0] === 'plain-share-comment-link-writes:share_c'
          ) {
            db.prepare(
              "UPDATE project_share_links SET revoked_at = unixepoch() WHERE id = 'share_c'"
            ).run();
          }
        }
      })
    };
    const post = (body: string) =>
      worker.fetch(
        new Request('https://example.com/api/share/comments', {
          method: 'POST',
          headers: {
            'x-openzcad-share-token': token('c'),
            'cf-connecting-ip': '203.0.113.1'
          },
          body
        }),
        limited
      );
    const bucket = db.prepare(
      'SELECT request_count FROM auth_rate_limits WHERE bucket LIKE ?'
    );
    const valid = { name: 'Visitor', anchor, text: 'Comment' };
    expect((await post('{')).status).toBe(400);
    expect(bucket.get('plain-share-comment-writes:%')).toMatchObject({
      request_count: 1
    });
    expect(
      (
        await post(
          JSON.stringify({
            name: 'Visitor',
            parentId: 'missing',
            text: 'Reply'
          })
        )
      ).status
    ).toBe(404);
    expect(
      bucket.get('plain-share-comment-link-writes:share_c')
    ).toBeUndefined();
    expect((await post(JSON.stringify(valid))).status).toBe(201);
    expect(bucket.get('plain-share-comment-link-writes:share_c')).toMatchObject(
      { request_count: 1 }
    );

    revokeDuringDebit = true;
    expect((await post(JSON.stringify(valid))).status).toBe(404);
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM project_comments').get()
    ).toEqual({ count: 1 });
  });

  it('serves no comments for a trashed or encrypted project', async () => {
    const { db, document, env, service } = database();
    await link(service, document, 'share_c', 'c', true);
    const visit = () =>
      worker.fetch(
        new Request('https://example.com/api/share/comments', {
          headers: { 'x-openzcad-share-token': token('c') }
        }),
        env
      );
    expect((await visit()).status).toBe(200);
    db.prepare(`UPDATE projects SET status = 'deleted' WHERE id = ?`).run(
      document.projectId
    );
    expect((await visit()).status).toBe(404);
    db.prepare(
      `UPDATE projects SET status = 'active', storage_format = 2 WHERE id = ?`
    ).run(document.projectId);
    expect((await visit()).status).toBe(404);
  });

  it('answers the opaque 404 before migration 0059', async () => {
    const { db, document, env } = database();
    // A database with 0058 applied but not 0059.
    db.exec('ALTER TABLE project_comments DROP COLUMN share_link_id');
    db.exec('ALTER TABLE project_share_links DROP COLUMN allow_comments');
    db.prepare(
      `INSERT INTO project_share_links
         (id, project_id, mode, token_hash, created_by_user_id, created_at)
       VALUES ('share_c', ?, 'tweak', ?, ?, ?)`
    ).run(
      document.projectId,
      await hashProjectInvitationToken(token('c')),
      document.ownerUserId,
      Math.floor(Date.now() / 1000)
    );
    const response = await worker.fetch(
      new Request('https://example.com/api/share/comments', {
        headers: { 'x-openzcad-share-token': token('c') }
      }),
      env
    );
    expect(response.status).toBe(404);
  });

  it('needs a name of 1 to 60 characters', () => {
    expect(
      parseLinkCommentRequest({ name: 'Sam', parentId: 'cmt_x', text: 'Hi' })
    ).toEqual({ name: 'Sam', input: { parentId: 'cmt_x', text: 'Hi' } });
    for (const name of [undefined, '   ', 'x'.repeat(61), 42])
      expect(() =>
        parseLinkCommentRequest({ name, anchor, text: 'Hi' })
      ).toThrow(ProjectCommentRequestError);
  });
});
