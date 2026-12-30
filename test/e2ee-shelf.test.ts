import { afterEach, expect, it, vi } from 'vitest';
import type { E2eeProjectEnvelopeRecord } from '@openzcad/shared';
import { shelfVerifier } from '../apps/web/src/lib/e2ee/shelfReads';
import {
  SHELF_PATH,
  type ShelfItem
} from '../apps/web/src/lib/e2ee/shelfProtocol';
import { commitProjectGroup } from '../apps/web/src/lib/e2ee/projectGroups';
import { memoryProjectAuthorityStore } from '../apps/web/src/lib/e2ee/projectAuthorityStore';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import { verifyShelfEntries } from '../apps/web/src/lib/e2ee/progressiveShelf';
import { isRateLimitError } from '../apps/web/src/lib/rateLimit';
import { createEncryptedProjectStore } from '../apps/web/src/lib/e2ee/encryptedProjectStore';
import {
  OWNER,
  OTHER,
  makeAccount,
  newServer,
  device,
  createEncrypted
} from './support/e2ee-documents';

afterEach(() => forgetAllProjectKeys());

async function fixture(count = 2) {
  const owner = await makeAccount(OWNER, ['laptop']);
  const srv = newServer([owner, await makeAccount(OTHER, ['other'])]);
  const d = device(srv, owner, 'laptop');
  for (let i = 0; i < count; i++) await createEncrypted(d, 'Card ' + i);
  const records = (
    (await (await d.fetcher('/api/projects')).json()) as {
      encryptedProjectInfo: E2eeProjectEnvelopeRecord[];
    }
  ).encryptedProjectInfo;
  const ctx = { groups: d.groups, pins: d.pins, blobReferences: d.references };
  const individual = createEncryptedProjectStore(ctx);
  const verify = (current = () => {}) =>
    shelfVerifier(
      records,
      ctx,
      () => ({ lists: async () => [] }),
      current,
      individual.info.verify
    );
  forgetAllProjectKeys();
  return { srv, d, records, verify, ctx };
}

const pathFor = (items: unknown) =>
  SHELF_PATH + '?items=' + encodeURIComponent(JSON.stringify(items));

it('matches the individual reads and omits inaccessible, removed, disabled and deleted member projects', async () => {
  const { srv, d, records } = await fixture();
  const id = records[0]!.projectId;
  const epoch = records[0]!.keyEpoch;
  const api = d.groups.api;
  const { items } = await api.shelf!(records);
  expect(items).toHaveLength(2);
  expect(items.find((item) => item.projectId === id)).toEqual({
    projectId: id,
    keyEpoch: epoch,
    group: await api.group(id),
    leaves: await api.leaves(id),
    authority: await api.authority!(id),
    keys: await api.keys(id, { keyEpoch: epoch, purpose: 'project-key' }),
    archives: await api.archives(id, { keyEpoch: epoch })
  });
  const path = pathFor([
    ...records.map((r) => [r.projectId, r.keyEpoch]),
    ['missing', 0]
  ]);
  const read = async (user: string) => {
    const response = await srv.call('GET', path, { user });
    expect(response.status).toBe(200);
    return ((await response.json()) as { items: ShelfItem[] }).items.map(
      (item) => item.projectId
    );
  };
  // Leave matching private rows in place so only the access check can
  // distinguish a former member from a current one.
  srv.db
    .prepare(
      `INSERT INTO e2ee_project_keys SELECT ?, project_id,key_epoch,purpose,
    account_key_generation,account_key_sequence,wrapped,created_at FROM e2ee_project_keys WHERE user_id=?`
    )
    .run(OTHER, OWNER);
  srv.db
    .prepare(
      `INSERT INTO e2ee_project_authority SELECT ?, project_id,sequence,
    account_key_generation,account_key_sequence,signer_device_id,record,record_mac,signature,updated_at
    FROM e2ee_project_authority WHERE user_id=?`
    )
    .run(OTHER, OWNER);
  expect(await read(OTHER)).toEqual([]);
  const add = () =>
    srv.db
      .prepare("INSERT INTO project_members VALUES (?,?,'viewer',?,0,0)")
      .run(id, OTHER, OWNER);
  add();
  expect(await read(OTHER)).toEqual([id]);
  srv.db.prepare('DELETE FROM project_members WHERE project_id=?').run(id);
  expect(await read(OTHER)).toEqual([]);
  add();
  srv.db
    .prepare(
      'INSERT INTO user_settings(user_id,settings_json,updated_at) VALUES (?,?,?)'
    )
    .run(
      OWNER,
      JSON.stringify({ collaboration: { enabled: false } }),
      '2026-12-29'
    );
  expect(await read(OTHER)).toEqual([]);
  srv.db.prepare('DELETE FROM user_settings WHERE user_id=?').run(OWNER);
  srv.db
    .prepare(
      "UPDATE projects SET status='deleted', deleted_at='2026-12-29' WHERE id=?"
    )
    .run(id);
  expect(await read(OTHER)).toEqual([]);
  expect(await read(OWNER)).toContain(id);
});

it('bounds inputs and omits oversized records without dropping other cards', async () => {
  const { srv, d, records, verify } = await fixture();
  for (const path of [
    SHELF_PATH,
    SHELF_PATH + '?items=invalid',
    ...[
      [],
      {},
      [null],
      [['', 0]],
      [['x', -1]],
      [['x', 0.5]],
      [['x', 2 ** 32]],
      [
        ['x', 0],
        ['x', 1]
      ],
      Array.from({ length: 33 }, (_, i) => ['p' + i, 0])
    ].map(pathFor)
  ])
    expect((await srv.call('GET', path)).status).toBe(400);
  const id = records[0]!.projectId;
  srv.db
    .prepare('UPDATE e2ee_project_groups SET group_info=? WHERE project_id=?')
    .run('a'.repeat(65536), id);
  expect(
    (await d.groups.api.shelf!(records)).items.map((i) => i.projectId)
  ).toEqual([records[1]!.projectId]);
  expect((await d.groups.api.group(id)).group.groupInfo.length).toBe(65536);
  const reads: string[] = [];
  d.before = async (path) => {
    reads.push(path);
  };
  expect((await verify()(records[0]!)).name).toMatch(/^Card /);
  expect(reads).toContain(`/api/e2ee/projects/${id}/mls/group-info`);
});

it.each(['project', 'epoch', 'signature'] as const)(
  'rejects a substituted archive (%s) through either transport',
  async (change) => {
    const { d, records, verify, ctx } = await fixture();
    const record = records[0]!;
    const swapped = await d.groups.api.archives(records[1]!.projectId, {
      keyEpoch: record.keyEpoch
    });
    const tamper = (payload: ShelfItem['archives']) => {
      const original = payload.archives[0]!;
      if (change === 'project') return swapped;
      return {
        ...payload,
        archives: [
          {
            ...original,
            ...(change === 'epoch'
              ? { keyEpoch: record.keyEpoch + 1 }
              : { signature: 'AAAA' })
          }
        ]
      };
    };
    d.answer = async (path, _, response) => {
      if (path.startsWith(SHELF_PATH)) {
        const data = (await response.json()) as { items: ShelfItem[] };
        return Response.json({
          ...data,
          items: data.items.map((item) => ({
            ...item,
            archives: tamper(item.archives)
          }))
        });
      }
      if (path.includes('/keys/archives'))
        return Response.json(
          tamper((await response.json()) as ShelfItem['archives'])
        );
      return response;
    };
    for (const read of [verify(), createEncryptedProjectStore(ctx).info.verify])
      await expect(read(record)).rejects.toMatchObject({ reason: 'authority' });
  }
);

it('refuses earlier info after a durable pin advances', async () => {
  const { d, records, verify } = await fixture();
  const record = records[0]!;
  await d.store.info.update(
    record.projectId,
    (body) => body && { ...body, name: 'New' }
  );
  await expect(verify()(record)).rejects.toMatchObject({
    code: 'E2EE_INFO_ROLLBACK'
  });
});

it('uses the individual routes on an older Worker and drops late pages', async () => {
  const { d, records, verify, ctx } = await fixture();
  const calls: string[] = [];
  d.before = async (path) => {
    calls.push(path);
  };
  d.answer = async (path, _, response) =>
    path.startsWith(SHELF_PATH)
      ? new Response(null, { status: 404 })
      : response;
  expect((await verify()(records[0]!)).name).toMatch(/^Card /);
  const fallback = calls.filter((path) => !path.startsWith(SHELF_PATH));
  expect(calls).toHaveLength(fallback.length + 1);
  calls.length = 0;
  forgetAllProjectKeys();
  await createEncryptedProjectStore({
    ...ctx,
    groups: { ...ctx.groups }
  }).info.verify(records[0]!);
  expect(fallback).toEqual(calls);
  let current = true;
  d.answer = async (path, _, response) => {
    if (path.startsWith(SHELF_PATH)) current = false;
    return response;
  };
  calls.length = 0;
  const read = verify(() => {
    if (!current) throw new Error('ended');
  });
  await expect(read(records[0]!)).rejects.toThrow('ended');
  await expect(read(records[1]!)).rejects.toThrow('ended');
  expect(calls).toHaveLength(1);
});

it('names a card whose page is malformed for one page more than individual reads', async () => {
  const { d, records, ctx } = await fixture();
  const record = records[0]!;
  const calls: string[] = [];
  let spoil: (item: ShelfItem) => unknown = (item) => item;
  d.answer = async (path, _, response) => {
    calls.push(path);
    if (!path.startsWith(SHELF_PATH)) return response;
    const data = (await response.json()) as { items: ShelfItem[] };
    return Response.json({ ...data, items: data.items.map(spoil) });
  };
  // Each pass is a page load of its own: no key, archive or history cached.
  const cold = async (batched: boolean) => {
    forgetAllProjectKeys();
    calls.length = 0;
    const view = { ...ctx, groups: { ...ctx.groups } };
    const individually = createEncryptedProjectStore(view).info.verify;
    const read = batched
      ? shelfVerifier(
          records,
          view,
          () => ({ lists: async () => [] }),
          () => {},
          individually
        )
      : individually;
    expect((await read(record)).name).toMatch(/^Card /);
    return calls.length;
  };
  const direct = await cold(false);
  expect(await cold(true)).toBe(1);
  const fields = ['authority', 'group', 'leaves', 'keys', 'archives'] as const;
  const spoiled: (typeof spoil)[] = [
    (item) => ({ ...item, authority: null, keys: null, archives: {} }),
    ...fields.flatMap((field) =>
      [undefined, null, {}, [], 'x', 7, { [field]: {} }].map(
        (value) => (item: ShelfItem) => ({ ...item, [field]: value })
      )
    ),
    // Well formed, and refused only by the checks themselves.
    (item) => ({
      ...item,
      archives: {
        ...item.archives,
        archives: [{ ...item.archives.archives[0]!, signature: 'AAAA' }]
      }
    }),
    (item) => ({
      ...item,
      authority: {
        authority: { ...item.authority.authority!, signature: 'AAAA' }
      }
    })
  ];
  for (spoil of spoiled)
    expect(await cold(true), String(spoil)).toBeLessThanOrEqual(direct + 1);
});

it.each(['batched', 'individual'] as const)(
  'keeps refusing an older authority after a %s read verified a newer one and then failed',
  async (transport) => {
    const { d, records, ctx } = await fixture(1);
    const record = records[0]!;
    const { projectId } = record;
    const earlier = await d.groups.api.authority!(projectId);
    await commitProjectGroup(d.groups, projectId);
    const later = await d.groups.api.authority!(projectId);
    expect(later.authority!.sequence).toBeGreaterThan(
      earlier.authority!.sequence
    );
    const authorityStore = memoryProjectAuthorityStore();
    const pinned = async () =>
      (await authorityStore.read(OWNER, projectId)).accepted?.authority
        .sequence;
    const unsigned = (archives: ShelfItem['archives']) => ({
      ...archives,
      archives: [{ ...archives.archives[0]!, signature: 'AAAA' }]
    });
    let newest = false;
    d.answer = async (path, _, response) => {
      if (path.startsWith(SHELF_PATH)) {
        const data = (await response.json()) as { items: ShelfItem[] };
        return Response.json({
          ...data,
          items: data.items.map((item) => ({
            ...item,
            authority: later,
            archives: unsigned(item.archives)
          }))
        });
      }
      if (path.endsWith('/authority'))
        return Response.json(newest ? later : earlier);
      return newest && path.includes('/keys/archives')
        ? Response.json(
            unsigned((await response.json()) as ShelfItem['archives'])
          )
        : response;
    };
    // A page load: nothing remembered but the durable authority pin.
    const load = (batched: boolean) => {
      forgetAllProjectKeys();
      const view = { ...ctx, groups: { ...ctx.groups, authorityStore } };
      const individually = createEncryptedProjectStore(view).info.verify;
      return batched
        ? shelfVerifier(
            records,
            view,
            () => ({ lists: async () => [] }),
            () => {},
            individually
          )
        : individually;
    };
    expect((await load(false)(record)).name).toBe('Card 0');
    expect(await pinned()).toBe(earlier.authority!.sequence);
    newest = transport === 'individual';
    await expect(load(transport === 'batched')(record)).rejects.toThrow();
    // Both of its signatures verified, so the pin moved, and stays.
    expect(await pinned()).toBe(later.authority!.sequence);
    newest = false;
    await expect(load(false)(record)).rejects.toThrow();
    expect(await pinned()).toBe(later.authority!.sequence);
  }
);

it('replays a long verified history once, not on every pass', async () => {
  const { d, records } = await fixture(1);
  const projectId = records[0]!.projectId;
  for (let i = 0; i < 3; i++) await commitProjectGroup(d.groups, projectId);
  await d.store.info.update(
    projectId,
    (body) => body && { ...body, name: 'Moved on' }
  );
  const listed = (
    (await (await d.fetcher('/api/projects')).json()) as {
      encryptedProjectInfo: E2eeProjectEnvelopeRecord[];
    }
  ).encryptedProjectInfo;
  expect(listed[0]!.keyEpoch).toBe(3);
  const groups = { ...d.groups };
  const ctx = { groups, pins: d.pins, blobReferences: d.references };
  const individual = createEncryptedProjectStore(ctx).info.verify;
  const calls: string[] = [];
  d.before = async (path) => {
    calls.push(path);
  };
  const pass = async () => {
    calls.length = 0;
    const verify = shelfVerifier(
      listed,
      ctx,
      () => ({ lists: async () => [] }),
      () => {},
      individual
    );
    expect((await verify(listed[0]!)).name).toBe('Moved on');
    return calls.filter((path) => !path.startsWith(SHELF_PATH));
  };
  expect((await pass()).some((path) => path.includes('/archives'))).toBe(true);
  expect(await pass()).toEqual([]);
});

it('stops on a limited page and keeps cards already published', async () => {
  const { d, records, verify } = await fixture(6);
  let pages = 0;
  d.answer = async (path, _, response) =>
    path.startsWith(SHELF_PATH) && ++pages === 2
      ? new Response(null, { status: 429 })
      : response;
  const publish = vi.fn();
  await expect(
    verifyShelfEntries(records, verify(), publish, () => true, isRateLimitError)
  ).rejects.toMatchObject({ status: 429 });
  expect(publish).toHaveBeenCalledTimes(4);
  expect(pages).toBe(2);
});

it.each(['account', 'epoch', 'project'])(
  'discards a mismatched batch %s before verification',
  async (field) => {
    const { d, records, verify } = await fixture();
    const calls: string[] = [];
    d.answer = async (path, _, response) => {
      calls.push(path);
      if (!path.startsWith(SHELF_PATH)) return response;
      const data = (await response.json()) as {
        userId: string;
        items: ShelfItem[];
      };
      const item = data.items.find(
        (entry) => entry.projectId === records[0]!.projectId
      )!;
      return Response.json({
        userId: field === 'account' ? OTHER : data.userId,
        items: [
          {
            ...item,
            projectId: field === 'project' ? 'other' : item.projectId,
            keyEpoch: field === 'epoch' ? item.keyEpoch + 1 : item.keyEpoch
          }
        ]
      });
    };
    expect((await verify()(records[0]!)).name).toMatch(/^Card /);
    expect(calls).toContain(
      `/api/e2ee/projects/${records[0]!.projectId}/authority`
    );
  }
);
