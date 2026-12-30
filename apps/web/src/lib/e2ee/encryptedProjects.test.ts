import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  accountKeyCommitment,
  encryptContentBlob,
  encryptProjectEnvelope,
  encodeEncryptedDocumentBody,
  EnvelopeKey,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  nextDeviceListEntry,
  signDeviceListEntry,
  toHex,
  verifyDeviceList,
  type DeviceListEntry,
  type ProjectInfoBody,
  type ProjectEnvelopeHeaderInit
} from '@openzcad/crypto';
import type { AccountView } from './accountKeys';
import type { E2eeDecoder } from './decodeWorker';
import type { StoredDevice } from './deviceStore';
import type { EnvelopeOpener } from './encryptedProjectStore';
import type { E2eeProjectEnvelopeRecord } from '@openzcad/shared';

beforeEach(() => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const keys = await import('./unlockedKeys');
  const accountKeys = await import('./accountKeys');
  const bridge = await import('../desktopBridge');
  const userId = 'page_owner';
  const fetcher = vi
    .spyOn(bridge, 'desktopFetch')
    .mockImplementation(async (path) => {
      if (path !== '/api/session') throw new Error('Unexpected request');
      return new Response(JSON.stringify({ userId, email: null }));
    });
  const identity = await generateSigningKeyPair(false);
  const signing = await generateSigningKeyPair(false);
  const unlock = await generateEncryptionKeyPair(false);
  let encryption = await generateEncryptionKeyPair(false);
  const accountKey = generateSymmetricKey();
  const signingPublicKey = await exportPublicKey(signing.publicKey);
  const unlockPublicKey = await exportPublicKey(unlock.publicKey);
  const entry: DeviceListEntry = {
    userId,
    sequence: 0,
    previousEntryHash: null,
    previousIdentityKeyHash: null,
    issuedAt: 1_700_000_000_000,
    encryptionKey: await exportPublicKey(encryption.publicKey),
    accountKeyCommitment: await accountKeyCommitment(accountKey),
    devices: [
      {
        deviceId: 'browser',
        label: 'Browser',
        signingKey: signingPublicKey,
        unlockKey: unlockPublicKey,
        addedAt: 1_700_000_000_000
      }
    ],
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'recovery',
        publicKey: await exportPublicKey(
          (await generateEncryptionKeyPair(false)).publicKey
        ),
        addedAt: 1_700_000_000_000
      }
    ],
    revoked: []
  };
  const chain = [await signDeviceListEntry(identity.privateKey, entry)];
  const list = await verifyDeviceList(identity.publicKey, chain);
  let account: AccountView = {
    userId,
    generation: 1,
    createdAt: '2026-01-01T00:00:00Z',
    list,
    persistedPin: list.pin,
    fingerprint: '',
    wraps: [],
    approvedDevices: [],
    device: {
      userId,
      deviceId: 'browser',
      label: 'Browser',
      signing,
      unlock,
      signingPublicKey,
      unlockPublicKey,
      createdAt: 1_700_000_000_000,
      approval: null
    },
    deviceStatus: 'certified',
    unlocked: true,
    unlockError: null,
    previous: []
  };
  const remember = (key: Uint8Array) =>
    keys.rememberUnlockedAccount(userId, {
      generation: account.generation,
      commitment: toHex(account.list.head.accountKeyCommitment),
      accountKey: key.slice(),
      encryptionPrivateKey: encryption.privateKey
    });
  remember(accountKey);
  const load = vi
    .spyOn(accountKeys, 'loadEncryption')
    .mockImplementation(async () => ({ kind: 'ready', account }));
  const page = await import('./encryptedProjects');
  const events = await import('./encryptionStateEvents');
  return {
    page,
    events,
    load,
    fetcher,
    userId,
    accountKey,
    lock() {
      keys.lockAccount(userId);
      account = { ...account, unlocked: false };
      events.encryptionStateChanged(userId);
    },
    async enrollElsewhere() {
      const sibling = await generateSigningKeyPair(false);
      const siblingUnlock = await generateEncryptionKeyPair(false);
      const next = nextDeviceListEntry(account.list, {
        issuedAt: entry.issuedAt + 1,
        addDevices: [
          {
            deviceId: 'sibling',
            label: 'Sibling',
            signingKey: await exportPublicKey(sibling.publicKey),
            unlockKey: await exportPublicKey(siblingUnlock.publicKey),
            addedAt: entry.issuedAt + 1
          }
        ]
      });
      chain.push(await signDeviceListEntry(identity.privateKey, next));
      account = {
        ...account,
        list: await verifyDeviceList(identity.publicKey, chain, {
          pin: account.list.pin
        })
      };
      // A different browser changed authority: no local Settings event.
    },
    async rotate() {
      const nextKey = generateSymmetricKey();
      encryption = await generateEncryptionKeyPair(false);
      const next = nextDeviceListEntry(account.list, {
        issuedAt: entry.issuedAt + 1,
        encryptionKey: await exportPublicKey(encryption.publicKey),
        accountKeyCommitment: await accountKeyCommitment(nextKey)
      });
      chain.push(await signDeviceListEntry(identity.privateKey, next));
      account = {
        ...account,
        list: await verifyDeviceList(identity.publicKey, chain)
      };
      remember(nextKey);
      events.encryptionStateChanged(userId);
      return nextKey;
    }
  };
}

/** Real blob encryption/decoding; only HTTP and the Worker transport are local. */
async function blobFixture() {
  const f = await fixture();
  const registry = await import('./blobReferences');
  const worker = await import('./decodeWorker');
  const jobs = await import('./decodeJobs');
  const plaintext = new TextEncoder().encode('Private encrypted QA source');
  const encrypted = await encryptContentBlob(
    EnvelopeKey.generate(),
    'import-source',
    plaintext,
    { compression: 'none' }
  );
  const envelope = new Blob([encrypted.envelope]);
  const download = vi.fn(async () => envelope);
  const projectId = 'blob_project';
  const blobId = encrypted.reference.blobId;
  const realFetch = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (path, init) => {
    if (path === `/api/e2ee/projects/${projectId}/blobs/${blobId}`) {
      return new Response(await download());
    }
    return realFetch(path, init);
  });
  const decode = vi.fn<E2eeDecoder['decodeContentBlob']>((job) =>
    jobs.decodeContentBlobJob({ type: 'content-blob', ...job })
  );
  const realDecoder = worker.createE2eeDecoder;
  vi.spyOn(worker, 'createE2eeDecoder').mockImplementation(() => ({
    ...realDecoder(),
    decodeContentBlob: decode
  }));
  return {
    ...f,
    registry,
    plaintext,
    envelope,
    download,
    decode,
    jobs,
    projectId,
    blobId,
    async source() {
      const sharing = await f.page.encryptedShareLinks();
      sharing.ctx.blobReferences!.remember(projectId, encrypted.reference);
      return registry.encryptedBlobSource(blobId)!;
    }
  };
}

it('refreshes sharing, invitations and project clients after Settings rotates account keys without reloading', async () => {
  const f = await fixture();
  const oldShare = await f.page.encryptedShareLinks();
  const oldStore = await f.page.encryptedProjectStore();
  const oldInvitations = await f.page.encryptedInvitations();
  expect((await oldShare.ctx.groups.account.currentAccountKey()).key).toEqual(
    f.accountKey
  );
  f.events.encryptionStateChanged('another_account');
  expect(await f.page.encryptedShareLinks()).toBe(oldShare);
  const nextKey = await f.rotate();
  // A retired account view must fail before it can use the rotated key.
  await expect(oldShare.ctx.groups.account.currentAccountKey()).rejects.toThrow(
    'The account session ended.'
  );
  const nextShare = await f.page.encryptedShareLinks();
  expect((await nextShare.ctx.groups.account.currentAccountKey()).key).toEqual(
    nextKey
  );
  expect(await f.page.encryptedProjectStore()).not.toBe(oldStore);
  expect(await f.page.encryptedInvitations()).not.toBe(oldInvitations);
  expect(await f.page.encryptedShareLinks()).toBe(nextShare);
  expect(f.load).toHaveBeenCalledTimes(2);
});

it('keeps a fresh store usable after repeated encryption-settings rechecks', async () => {
  const f = await fixture();
  await f.page.encryptedShareLinks();
  f.events.encryptionStateChanged(f.userId);
  f.events.encryptionStateChanged(f.userId);
  const current = await f.page.encryptedShareLinks();
  expect((await current.ctx.groups.account.currentAccountKey()).key).toEqual(
    f.accountKey
  );
  expect(f.load).toHaveBeenCalledTimes(2);
});

it('rechecks a new sibling against signed authority and retires captured clients once', async () => {
  const f = await fixture();
  const oldShare = await f.page.encryptedShareLinks();
  const changed = vi.fn();
  const stop = f.events.subscribeEncryptionState(f.userId, changed);
  await f.enrollElsewhere();
  await Promise.all([
    oldShare.ctx.groups.onDeviceListChanged!(),
    oldShare.ctx.groups.onDeviceListChanged!()
  ]);
  expect(changed).toHaveBeenCalledOnce();
  await expect(oldShare.ctx.groups.account.currentAccountKey()).rejects.toThrow(
    'The account session ended.'
  );
  const current = await f.page.encryptedShareLinks();
  expect(current).not.toBe(oldShare);
  expect(
    current.ctx.groups.account.list.devices.map((d) => d.deviceId)
  ).toEqual(['browser', 'sibling']);
  expect(f.load).toHaveBeenCalledTimes(3);
  stop();
});

it('does not reconnect or accept changed authority when a recheck is unchanged or refused', async () => {
  const f = await fixture();
  const sharing = await f.page.encryptedShareLinks();
  const changed = vi.fn();
  const stop = f.events.subscribeEncryptionState(f.userId, changed);
  await sharing.ctx.groups.onDeviceListChanged!();
  expect(await f.page.encryptedShareLinks()).toBe(sharing);
  expect(changed).not.toHaveBeenCalled();
  f.load.mockRejectedValueOnce(
    new Error('The device-list pin refused a fork.')
  );
  await expect(sharing.ctx.groups.onDeviceListChanged!()).rejects.toThrow(
    'pin refused a fork'
  );
  expect(changed).not.toHaveBeenCalled();
  expect(await f.page.encryptedShareLinks()).toBe(sharing);
  expect(
    sharing.ctx.groups.account.list.devices.map((d) => d.deviceId)
  ).toEqual(['browser']);
  stop();
});

it('refuses cached sharing clients once Settings reports the account locked', async () => {
  const f = await fixture();
  await f.page.encryptedShareLinks();
  f.lock();
  await expect(f.page.encryptedShareLinks()).rejects.toMatchObject({
    code: 'E2EE_KEYS_LOCKED'
  });
});

it('revokes a captured encrypted source and its registry entry when Settings locks', async () => {
  const f = await blobFixture();
  const source = await f.source();
  expect(await source.read()).toEqual(f.plaintext);
  f.lock();
  expect(f.registry.encryptedBlobSource(f.blobId)).toBeNull();
  expect(f.registry.pageBlobReferences.get(f.projectId, f.blobId)).toBeNull();
  await expect(source.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  expect(f.download).toHaveBeenCalledOnce();
});

it('refuses a download that finishes after locking before submitting it for decoding', async () => {
  const f = await blobFixture();
  const source = await f.source();
  let finish!: (body: Blob) => void;
  f.download.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = source.read();
  const refused = expect(pending).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  await vi.waitFor(() => expect(f.download).toHaveBeenCalledOnce());
  f.lock();
  finish(f.envelope);
  await refused;
  expect(f.decode).not.toHaveBeenCalled();
});

it('wipes and refuses decoded chunks that finish after locking', async () => {
  const f = await blobFixture();
  const source = await f.source();
  let finish!: () => void;
  let chunks: Uint8Array[] | undefined;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.decode.mockImplementationOnce(async (job) => {
    const result = await f.jobs.decodeContentBlobJob({
      type: 'content-blob',
      ...job
    });
    if ('chunks' in result) chunks = result.chunks;
    await gate;
    return result;
  });
  const refused = expect(source.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  await vi.waitFor(() => expect(chunks).toBeDefined());
  expect(chunks![0]).toEqual(f.plaintext);
  f.lock();
  finish();
  await refused;
  expect(chunks!.every((chunk) => chunk.every((byte) => byte === 0))).toBe(
    true
  );
});

it('refuses plaintext if locking lands between decoder completion and reader return', async () => {
  const f = await blobFixture();
  const source = await f.source();
  f.decode.mockImplementationOnce(async (job) => {
    const result = await f.jobs.decodeContentBlobJob({
      type: 'content-blob',
      ...job
    });
    queueMicrotask(() => queueMicrotask(f.lock));
    return result;
  });
  await expect(source.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
});

it('preserves unlocked blob reads through rechecks and rotation using a fresh reader', async () => {
  const f = await blobFixture();
  const oldSource = await f.source();
  const oldSharing = await f.page.encryptedShareLinks();
  expect(await oldSource.read()).toEqual(f.plaintext);
  for (const change of [
    async () => f.events.encryptionStateChanged(f.userId),
    () => f.rotate()
  ]) {
    await change();
    const fresh = f.registry.encryptedBlobSource(f.blobId);
    expect(fresh).not.toBeNull();
    const concurrent = f.registry.encryptedBlobSource(f.blobId)!;
    expect(await Promise.all([fresh!.read(), concurrent.read()])).toEqual([
      f.plaintext,
      f.plaintext
    ]);
    expect(
      oldSharing.ctx.blobReferences!.get(f.projectId, f.blobId)
    ).toBeNull();
  }
  await expect(oldSource.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
});

it('revokes a lazy source if Settings locks before any client reopens', async () => {
  const f = await blobFixture();
  await f.source();
  f.events.encryptionStateChanged(f.userId);
  const lazy = f.registry.encryptedBlobSource(f.blobId)!;
  expect(lazy).not.toBeNull();
  f.lock();
  expect(f.registry.encryptedBlobSource(f.blobId)).toBeNull();
  expect(f.registry.pageBlobReferences.get(f.projectId, f.blobId)).toBeNull();
  await expect(lazy.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  expect(f.download).not.toHaveBeenCalled();
});

it('keeps concurrent blob lookups encrypted while the fresh account view is opening', async () => {
  const f = await blobFixture();
  await f.source();
  f.events.encryptionStateChanged(f.userId);
  const realLoad = f.load.getMockImplementation()!;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.load.mockImplementationOnce(async (ctx) => {
    const state = await realLoad(ctx);
    await gate;
    return state;
  });
  const first = f.registry.encryptedBlobSource(f.blobId)!.read();
  try {
    await vi.waitFor(() => expect(f.load).toHaveBeenCalledTimes(2));
    const concurrent = f.registry.encryptedBlobSource(f.blobId);
    expect(concurrent).not.toBeNull();
    const second = concurrent!.read();
    finish();
    expect(await Promise.all([first, second])).toEqual([
      f.plaintext,
      f.plaintext
    ]);
    expect(f.load).toHaveBeenCalledTimes(2);
  } finally {
    finish();
    await first.catch(() => undefined);
  }
});

it('keeps lazy encrypted blob access retryable after a transient account fetch failure', async () => {
  const f = await blobFixture();
  await f.source();
  f.events.encryptionStateChanged(f.userId);
  f.load.mockRejectedValueOnce(new Error('Temporary account fetch failure'));
  const attempted = f.registry.encryptedBlobSource(f.blobId)!;
  await expect(attempted.read()).rejects.toThrow(
    'Temporary account fetch failure'
  );
  const retry = f.registry.encryptedBlobSource(f.blobId);
  expect(retry).not.toBeNull();
  expect(await retry!.read()).toEqual(f.plaintext);
  expect(f.load).toHaveBeenCalledTimes(3);
  expect(f.download).toHaveBeenCalledOnce();
});

it('clears retryable lazy file access when locking after a failed reopen', async () => {
  const f = await blobFixture();
  await f.source();
  f.events.encryptionStateChanged(f.userId);
  f.load.mockRejectedValueOnce(new Error('Temporary account fetch failure'));
  await expect(
    f.registry.encryptedBlobSource(f.blobId)!.read()
  ).rejects.toThrow('Temporary account fetch failure');
  const retry = f.registry.encryptedBlobSource(f.blobId)!;
  expect(retry).not.toBeNull();
  f.lock();
  expect(f.registry.encryptedBlobSource(f.blobId)).toBeNull();
  expect(f.registry.pageBlobReferences.get(f.projectId, f.blobId)).toBeNull();
  await expect(retry.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  expect(f.load).toHaveBeenCalledTimes(2);
  expect(f.download).not.toHaveBeenCalled();
});

it('refuses a lazy source if locking lands during its session check', async () => {
  const f = await blobFixture();
  await f.source();
  f.events.encryptionStateChanged(f.userId);
  const lazy = f.registry.encryptedBlobSource(f.blobId)!;
  let finish!: (response: Response) => void;
  f.fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const refused = expect(lazy.read()).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  f.lock();
  finish(new Response(JSON.stringify({ userId: f.userId, email: null })));
  await refused;
  expect(f.load).toHaveBeenCalledOnce();
  expect(f.download).not.toHaveBeenCalled();
});

it('refuses a no-blob project envelope decoded after Settings locks', async () => {
  const f = await fixture();
  const stores = await import('./encryptedProjectStore');
  const realStore = stores.createEncryptedProjectStore;
  let open!: EnvelopeOpener;
  vi.spyOn(stores, 'createEncryptedProjectStore').mockImplementation((ctx) => {
    open = ctx.open!;
    return realStore(ctx);
  });
  const worker = await import('./decodeWorker');
  const jobs = await import('./decodeJobs');
  const decode = vi.fn<E2eeDecoder['decodeProjectEnvelope']>((job) =>
    jobs.decodeProjectEnvelopeJob({ type: 'project-envelope', ...job })
  );
  const realDecoder = worker.createE2eeDecoder;
  vi.spyOn(worker, 'createE2eeDecoder').mockImplementation(() => ({
    ...realDecoder(),
    decodeProjectEnvelope: decode
  }));
  await f.page.encryptedProjectStore();
  const header: ProjectEnvelopeHeaderInit = {
    kind: 'document',
    projectId: 'private_project',
    documentVersion: 1,
    previousVersionHash: null,
    epochBindingHash: new Uint8Array(32).fill(1),
    schemaVersion: 1,
    keyEpoch: 1
  };
  const document = {
    projectId: header.projectId,
    name: 'Private no-blob document'
  };
  const key = EnvelopeKey.generate();
  const job = {
    kind: 'document' as const,
    versionKey: key.bytes,
    envelope: await encryptProjectEnvelope(
      key,
      header,
      encodeEncryptedDocumentBody(
        {
          document,
          blobs: [],
          revisionVersionHashes: new Map()
        },
        header
      )
    )
  };
  expect((await open(job)).value).toMatchObject({ document, blobs: [] });
  let finish!: () => void;
  let decoded = false;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  decode.mockImplementationOnce(async (input) => {
    const result = await jobs.decodeProjectEnvelopeJob({
      type: 'project-envelope',
      ...input
    });
    decoded = true;
    await gate;
    return result;
  });
  const refused = expect(open(job)).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  await vi.waitFor(() => expect(decoded).toBe(true));
  f.lock();
  finish();
  await refused;
});

it('does not let a superseded opening install a reader or access fresh references', async () => {
  const f = await blobFixture();
  const realLoad = f.load.getMockImplementation()!;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.load.mockImplementationOnce(async (ctx) => {
    const state = await realLoad(ctx);
    await gate;
    return state;
  });
  const pending = f.page.encryptedShareLinks();
  const refused = expect(pending).rejects.toMatchObject({
    name: 'KeySessionEndedError'
  });
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce());
  f.events.encryptionStateChanged(f.userId);
  const fresh = await f.source();
  finish();
  await refused;
  expect(await fresh.read()).toEqual(f.plaintext);
  expect(await f.registry.encryptedBlobSource(f.blobId)!.read()).toEqual(
    f.plaintext
  );
});

it('does not let a superseded opening failure overwrite fresh verification status', async () => {
  const f = await fixture();
  const status = await import('./encryptionStatus');
  const failure = vi.spyOn(status, 'reportEncryptedFailure');
  let reject!: (error: Error) => void;
  f.load.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      })
  );
  const oldOpening = f.page.encryptedShareLinks();
  const refused = expect(oldOpening).rejects.toThrow('Old opening failed');
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce());
  f.events.encryptionStateChanged(f.userId);
  const fresh = await f.page.encryptedShareLinks();
  reject(new Error('Old opening failed'));
  await refused;
  expect(await f.page.encryptedShareLinks()).toBe(fresh);
  expect(failure).not.toHaveBeenCalled();
});

it.each([false, true])(
  'retries progressive shelf verification after an unlocked recheck (old verifier fails=%s)',
  async (failOld) => {
    const f = await fixture();
    const stores = await import('./encryptedProjectStore');
    const real = stores.createEncryptedProjectStore;
    const verify = vi.fn(
      async () => ({ name: 'Fresh project name' }) as ProjectInfoBody
    );
    verify.mockImplementationOnce(async () => {
      f.events.encryptionStateChanged(f.userId);
      if (failOld) throw new Error('Retired verifier failed');
      return { name: 'Retired result' } as ProjectInfoBody;
    });
    vi.spyOn(stores, 'createEncryptedProjectStore').mockImplementation(
      (ctx) => {
        const store = real(ctx);
        vi.spyOn(store.info, 'verify').mockImplementation(verify);
        return store;
      }
    );
    const record = { projectId: 'shelf_project' } as E2eeProjectEnvelopeRecord;
    const onEntry = vi.fn();
    const result = await f.page.encryptedProjectShelf([record], {
      isCurrent: () => true,
      onEntry
    });
    expect(result.get(record.projectId)).toEqual({
      name: 'Fresh project name'
    });
    expect(onEntry).toHaveBeenCalledExactlyOnceWith(record.projectId, {
      name: 'Fresh project name'
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(f.load).toHaveBeenCalledTimes(2);
  }
);

/** A shelf listing whose store is still loading the account. */
async function openingShelf() {
  const f = await fixture();
  const stores = await import('./encryptedProjectStore');
  const real = stores.createEncryptedProjectStore;
  vi.spyOn(stores, 'createEncryptedProjectStore').mockImplementation((ctx) => {
    const store = real(ctx);
    vi.spyOn(store.info, 'verify').mockImplementation(
      async () => ({ name: 'Fresh project name' }) as ProjectInfoBody
    );
    return store;
  });
  const realLoad = f.load.getMockImplementation()!;
  let settle!: (error?: Error) => void;
  const gate = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  f.load.mockImplementationOnce(async (ctx) => {
    await gate;
    // As the real load does once its context is no longer current.
    if (ctx.isCurrent?.() === false) throw new Error('Superseded load');
    return realLoad(ctx);
  });
  const record = { projectId: 'shelf_project' } as E2eeProjectEnvelopeRecord;
  const onEntry = vi.fn();
  const listing = f.page.encryptedProjectShelf([record], {
    isCurrent: () => true,
    onEntry
  });
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledOnce());
  return { ...f, settle, listing, onEntry, projectId: record.projectId };
}

// After a reload, Settings loads the account beside the shelf's listing. Its
// load finishing first retired the store the listing was still opening, and
// every encrypted project kept its placeholder name until the next listing.
it('names the shelf when a settings load retires the store it is opening', async () => {
  const f = await openingShelf();
  f.events.encryptionStateChanged(f.userId);
  f.settle();
  expect((await f.listing).get(f.projectId)).toEqual({
    name: 'Fresh project name'
  });
  expect(f.onEntry).toHaveBeenCalledOnce();
  expect(f.load).toHaveBeenCalledTimes(2);
});

it.each<[string, (f: Awaited<ReturnType<typeof openingShelf>>) => unknown]>([
  [
    'the account locked',
    (f) => {
      f.lock();
      f.settle();
    }
  ],
  [
    'the key session ended',
    async (f) => {
      (await import('./keySession')).announceKeySessionChange();
      f.settle();
    }
  ],
  ['its own load failed', (f) => f.settle(new Error('Offline'))],
  [
    'the account met its rate limit',
    async (f) => {
      const { ApiError } = await import('../api');
      f.events.encryptionStateChanged(f.userId);
      f.settle(new ApiError(429, 'API request limit reached.'));
    }
  ],
  [
    'another account signed in',
    (f) => {
      f.fetcher.mockImplementation(
        async () =>
          new Response(JSON.stringify({ userId: 'other', email: null }))
      );
      f.events.encryptionStateChanged(f.userId);
      f.settle();
    }
  ]
])('does not reopen the shelf it was opening when %s', async (_, end) => {
  const f = await openingShelf();
  const refused = expect(f.listing).rejects.toBeInstanceOf(Error);
  await end(f);
  await refused;
  expect(f.onEntry).not.toHaveBeenCalled();
  expect(f.load).toHaveBeenCalledOnce();
});

// The reopening asks who is signed in first. Another account can sign in and
// open its own store before that answer arrives.
it("leaves another account's store open when the shelf's reopening is answered late", async () => {
  const f = await openingShelf();
  const session = (userId: string) =>
    new Response(JSON.stringify({ userId, email: null }));
  let answer: ((response: Response) => void) | undefined;
  f.fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      })
  );
  const listed = f.listing.catch(() => null);
  f.events.encryptionStateChanged(f.userId);
  f.settle();
  await vi.waitFor(() => expect(answer).toBeDefined());

  const keySession = await import('./keySession');
  keySession.announceKeySessionChange();
  keySession.allowKeySession(keySession.getKeySessionRevision());
  f.fetcher.mockImplementation(async () => session('other'));
  // Still loading their account when the late answer arrives.
  f.load.mockImplementationOnce(() => new Promise(() => undefined));
  void f.page.encryptedProjectStore();
  await vi.waitFor(() => expect(f.load).toHaveBeenCalledTimes(2));
  const theirContext = f.load.mock.calls[1]![0];
  expect(theirContext).toMatchObject({ userId: 'other' });
  expect(theirContext.isCurrent!()).toBe(true);

  answer!(session(f.userId));
  await listed;
  expect(theirContext.isCurrent!()).toBe(true);
  expect(f.load).toHaveBeenCalledTimes(2);
  expect(f.onEntry).not.toHaveBeenCalled();
});

it('drops a shelf page returned after a key session change', async () => {
  const f = await fixture();
  const { announceKeySessionChange } = await import('./keySession');
  const realFetch = f.fetcher.getMockImplementation()!;
  const pageRead = vi.fn(() => {
    announceKeySessionChange();
    return Response.json({ userId: f.userId, items: [] });
  });
  f.fetcher.mockImplementation(async (path, init) =>
    typeof path === 'string' && path.startsWith('/api/e2ee/projects/shelf?')
      ? pageRead()
      : realFetch(path, init)
  );
  const onEntry = vi.fn();
  const result = await f.page.encryptedProjectShelf(
    [{ projectId: 'shelf_project', keyEpoch: 0 } as E2eeProjectEnvelopeRecord],
    { isCurrent: () => true, onEntry }
  );
  expect(pageRead).toHaveBeenCalledOnce();
  expect(result.size).toBe(0);
  expect(onEntry).not.toHaveBeenCalled();
  expect(
    f.fetcher.mock.calls
      .map(([path]) => path)
      .filter(
        (path) => typeof path === 'string' && path.includes('/shelf_project/')
      )
  ).toEqual([]);
});

it('does not retry or publish progressive shelf data after locking', async () => {
  const f = await fixture();
  const stores = await import('./encryptedProjectStore');
  const real = stores.createEncryptedProjectStore;
  const verify = vi.fn(async () => {
    f.lock();
    return { name: 'Private project name' } as ProjectInfoBody;
  });
  vi.spyOn(stores, 'createEncryptedProjectStore').mockImplementation((ctx) => {
    const store = real(ctx);
    vi.spyOn(store.info, 'verify').mockImplementation(verify);
    return store;
  });
  const onEntry = vi.fn();
  const result = await f.page.encryptedProjectShelf(
    [{ projectId: 'shelf_project' } as E2eeProjectEnvelopeRecord],
    { isCurrent: () => true, onEntry }
  );
  expect(result.size).toBe(0);
  expect(onEntry).not.toHaveBeenCalled();
  expect(verify).toHaveBeenCalledOnce();
  expect(f.load).toHaveBeenCalledOnce();
});

// A shelf of encrypted thumbnails asked `/api/session` once per read, which
// spent the account's read budget until the session read itself was refused
// and the page showed the account as signed out.
it('shares one session read across concurrent and back-to-back encrypted reads', async () => {
  const f = await fixture();
  const sessionReads = () =>
    f.fetcher.mock.calls.filter(([path]) => path === '/api/session').length;
  await Promise.all([
    f.page.encryptedProjectStore(),
    f.page.encryptedProjectStore(),
    f.page.encryptedInvitations()
  ]);
  await f.page.encryptedProjectStore();
  expect(sessionReads()).toBe(1);
  // A key-session change (sign-out, another account) asks the server again.
  const keySession = await import('./keySession');
  keySession.announceKeySessionChange();
  await f.page.encryptedProjectStore().catch(() => undefined);
  expect(sessionReads()).toBe(2);
});

it('never reuses a failed session read', async () => {
  const f = await fixture();
  const realFetch = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementationOnce(
    async () => new Response('API request limit reached.', { status: 429 })
  );
  await expect(f.page.encryptedProjectStore()).rejects.toMatchObject({
    status: 429
  });
  f.fetcher.mockImplementation(realFetch);
  await expect(f.page.encryptedProjectStore()).resolves.toBeDefined();
  expect(
    f.fetcher.mock.calls.filter(([path]) => path === '/api/session')
  ).toHaveLength(2);
});

it('gives the page’s invitations a writer that stops with their device and session', async () => {
  const { page, userId } = await fixture();
  const stores = await import('./deviceStore');
  const devices = stores.memoryDeviceStore();
  vi.spyOn(stores, 'indexedDbDeviceStore').mockReturnValue(devices);
  let held: string | null = 'browser';
  vi.spyOn(devices, 'loadDevice').mockImplementation(async () =>
    held === null ? null : ({ userId, deviceId: held } as StoredDevice)
  );
  const { store, rememberEmail } = await page.encryptedInvitations();
  const entry = {
    projectId: 'proj_a',
    invitationId: 'inv_a',
    email: 'guest@example.com'
  };
  await rememberEmail!(entry);
  expect(await store.emails(userId)).toEqual([entry]);
  await store.forgetEmails(userId);
  held = null;
  await rememberEmail!(entry);
  held = 'browser';
  const { announceKeySessionChange } = await import('./keySession');
  announceKeySessionChange();
  await rememberEmail!(entry);
  expect(await store.emails(userId)).toEqual([]);
});
