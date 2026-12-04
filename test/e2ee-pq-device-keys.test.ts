import { describe, expect, it, vi } from 'vitest';
import {
  exportPublicKey,
  generateEncryptionKeyPair,
  generateRecoveryKey,
  generateSigningKeyPair,
  importEncryptionPublicKey,
  fromBase64Url,
  publicKeyHash
} from '@openzcad/crypto';
import {
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  mlDsa65PublicKey,
  mlKem768PublicKey,
  openSealedKeyV2,
  pqPublicKeyHash,
  sealKeyV2,
  signHybrid,
  verifyHybrid,
  verifyPqKeyAnnouncement,
  verifyPqPublicKeyRecord,
  decodePqKeyAnnouncement,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import {
  setUpEncryption,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from '../apps/web/src/lib/e2ee/accountKeys';
import {
  createE2eeApi,
  E2eeApiError,
  type E2eePqKeyAnnouncementRequest
} from '../apps/web/src/lib/e2ee/e2eeApi';
import {
  memoryDeviceStore,
  type StoredDevice
} from '../apps/web/src/lib/e2ee/deviceStore';
import {
  createKeychainDeviceKeys,
  keychainDeviceStore,
  type KeychainHost
} from '../apps/web/src/lib/e2ee/keychainDeviceKeys';
import {
  ensurePqDeviceKeys,
  getOrCreatePqDeviceKeys,
  hybridDeviceSigningKey,
  loadPqDeviceKeys,
  openPqDevicePrivateKeys,
  openPqDeviceSeeds,
  pqKeysUsableOn,
  storedPqDeviceRecipient,
  PqDeviceKeysError,
  type PqDeviceContext
} from '../apps/web/src/lib/e2ee/pqDeviceKeys';
import { memoryPqKeyStore } from '../apps/web/src/lib/e2ee/pqKeyStore';
import {
  announcePqDeviceKeysInPassing,
  resetPqAnnouncementsForTesting
} from '../apps/web/src/lib/e2ee/pqAnnouncement';
import { newServer } from './support/e2ee-documents';
import { mlDsa65 } from '../packages/crypto/src/ml-dsa';
import { mlKem768 } from '../packages/crypto/src/ml-kem';

const USER = 'user_alice';
const T0 = 1_760_000_000_000;

async function browserDevice(id = 'dev_browser'): Promise<StoredDevice> {
  const signing = await generateSigningKeyPair(false);
  const unlock = await generateEncryptionKeyPair(false);
  return {
    userId: USER,
    deviceId: id,
    label: id,
    signing,
    unlock,
    signingPublicKey: await exportPublicKey(signing.publicKey),
    unlockPublicKey: await exportPublicKey(unlock.publicKey),
    createdAt: T0,
    approval: null
  };
}

function context(overrides: Partial<PqDeviceContext> = {}): PqDeviceContext {
  return {
    userId: USER,
    store: memoryDeviceStore(),
    pqKeys: memoryPqKeyStore(),
    api: {},
    now: () => T0,
    ...overrides
  };
}

/** A Keychain host whose PQ seeds are kept per key id, as PR #2585's is. */
function fakeKeychain() {
  const pq = new Map<
    string,
    {
      mlKem: Uint8Array;
      mlDsa: Uint8Array;
      mlKemSeed: Uint8Array;
      mlDsaSeed: Uint8Array;
    }
  >();
  let next = 0;
  const calls = {
    createPq: 0,
    decapsulate: [] as string[],
    signPq: [] as { keyId: string; context: string }[]
  };
  const signing = new Map<string, CryptoKey>();
  const unlock = new Map<string, CryptoKey>();
  const host: KeychainHost = {
    create: async () => {
      const s = await generateSigningKeyPair(false);
      const u = await generateEncryptionKeyPair(false);
      const keyId = `dk_${(++next).toString(16).padStart(32, '0')}`;
      signing.set(keyId, s.privateKey);
      unlock.set(keyId, u.privateKey);
      return {
        keyId,
        signingPublicKey: await exportPublicKey(s.publicKey),
        unlockPublicKey: await exportPublicKey(u.publicKey)
      };
    },
    sign: async (keyId, message) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          signing.get(keyId)!,
          new Uint8Array(message)
        )
      ),
    derive: async (keyId, peer) =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'ECDH', public: await importEncryptionPublicKey(peer) },
          unlock.get(keyId)!,
          256
        )
      ),
    remove: async (keyId) => {
      pq.delete(keyId);
    },
    createPq: async (keyId) => {
      calls.createPq++;
      let keys = pq.get(keyId);
      if (!keys) {
        const kem = await generateMlKem768KeyPair();
        const dsa = await generateMlDsa65KeyPair();
        keys = {
          mlKem: kem.publicKey,
          mlDsa: dsa.publicKey,
          mlKemSeed: kem.seed,
          mlDsaSeed: dsa.seed
        };
        pq.set(keyId, keys);
      }
      return { mlKemPublicKey: keys.mlKem, mlDsaPublicKey: keys.mlDsa };
    },
    pqPublicKeys: async (keyId) => {
      const keys = pq.get(keyId);
      return keys
        ? { mlKemPublicKey: keys.mlKem, mlDsaPublicKey: keys.mlDsa }
        : null;
    },
    // The seeds stay here, as in the Keychain: the WebView gets results.
    decapsulate: async (keyId, ciphertext) => {
      calls.decapsulate.push(keyId);
      return mlKem768.decapsulate(ciphertext, pq.get(keyId)!.mlKemSeed);
    },
    signPq: async (keyId, message, context) => {
      calls.signPq.push({ keyId, context: new TextDecoder().decode(context) });
      return mlDsa65.sign(
        pq.get(keyId)!.mlDsaSeed,
        message,
        context,
        crypto.getRandomValues(new Uint8Array(32))
      );
    }
  };
  return { host, calls, pq };
}

describe('per-device post-quantum keys', () => {
  it('makes a browser device’s keys once and keeps the seeds sealed', async () => {
    const ctx = context();
    const device = await browserDevice();
    const record = await getOrCreatePqDeviceKeys(ctx, device);
    expect(record.secret.kind).toBe('sealed');
    if (record.secret.kind !== 'sealed') throw new Error('sealed');
    expect(record.secret.key.extractable).toBe(false);
    expect(record.signingKeyHash).toBe(
      [...(await publicKeyHash(device.signingPublicKey))]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    );
    // The stored bytes are neither seed.
    const seeds = await openPqDeviceSeeds(record);
    expect(await mlKem768PublicKey(seeds.mlKemSeed)).toEqual(
      record.mlKemPublicKey
    );
    expect(await mlDsa65PublicKey(seeds.mlDsaSeed)).toEqual(
      record.mlDsaPublicKey
    );
    // Idempotent: the same record on every later call.
    expect(await getOrCreatePqDeviceKeys(ctx, device)).toBe(record);
    expect(await loadPqDeviceKeys(ctx, device)).toBe(record);
  });

  it('replaces keys made for another device and refuses tampered seeds', async () => {
    const ctx = context();
    const first = await getOrCreatePqDeviceKeys(ctx, await browserDevice());
    const replacement = await browserDevice('dev_new');
    expect(await loadPqDeviceKeys(ctx, replacement)).toBeNull();
    const second = await getOrCreatePqDeviceKeys(ctx, replacement);
    expect(second.deviceId).toBe('dev_new');
    expect(second.mlKemPublicKey).not.toEqual(first.mlKemPublicKey);
    if (second.secret.kind !== 'sealed') throw new Error('sealed');
    const sealed = second.secret.sealed.slice();
    sealed[0] = sealed[0]! ^ 1;
    await expect(
      openPqDeviceSeeds({ ...second, secret: { ...second.secret, sealed } })
    ).rejects.toThrow(PqDeviceKeysError);
    // Bound to its device: the same ciphertext under another device id.
    await expect(
      openPqDeviceSeeds({ ...second, deviceId: 'dev_other' })
    ).rejects.toThrow(PqDeviceKeysError);
  });

  async function keychainSetup(host: KeychainHost) {
    const store = keychainDeviceStore(memoryDeviceStore(), host);
    const pairs = await createKeychainDeviceKeys(host)();
    const device: StoredDevice = {
      userId: USER,
      deviceId: 'dev_mac',
      label: 'Mac',
      ...pairs,
      signingPublicKey: await exportPublicKey(pairs.signing.publicKey),
      unlockPublicKey: await exportPublicKey(pairs.unlock.publicKey),
      createdAt: T0,
      approval: null
    };
    await store.saveDevice(device);
    const loaded = (await store.loadDevice(USER))!;
    // Listed and certified (what the announcement checks first).
    const account = {
      userId: USER,
      generation: 1,
      device: loaded,
      deviceStatus: 'certified',
      list: {
        identityKeyHash: new Uint8Array(32),
        devices: [
          { deviceId: loaded.deviceId, signingKey: loaded.signingPublicKey }
        ]
      }
    } as unknown as AccountView;
    return { store, loaded, account };
  }

  it('asks the Keychain for a desktop device’s keys, keeps no seed in the WebView and announces them', async () => {
    const keychain = fakeKeychain();
    const { store, loaded, account } = await keychainSetup(keychain.host);
    const publish = vi.fn(async () => ({}));
    const ctx = context({
      store,
      keychainHost: keychain.host,
      api: { publishPqKeyAnnouncement: publish }
    });
    expect(pqKeysUsableOn(loaded, ctx)).toBe(true);
    const record = await getOrCreatePqDeviceKeys(ctx, loaded);
    expect(record.secret).toEqual({
      kind: 'keychain',
      keychainKeyId: expect.stringMatching(/^dk_/) as unknown
    });
    expect(JSON.stringify(record.secret)).not.toMatch(/seed/);
    expect(keychain.calls.createPq).toBe(1);
    await expect(openPqDeviceSeeds(record)).rejects.toThrow(/Keychain/);
    const outcome = await ensurePqDeviceKeys(ctx, account, {
      switched: false
    });
    expect(outcome.kind).toBe('announced');
    expect(publish).toHaveBeenCalledTimes(1);
    // The stored record is reused, not made again.
    expect(keychain.calls.createPq).toBe(1);
  });

  it('replaces a cached Keychain record whose keys the host no longer holds, and announces the held ones (#2637 review 2)', async () => {
    const keychain = fakeKeychain();
    const { store, loaded, account } = await keychainSetup(keychain.host);
    const publish = vi.fn(async () => ({}));
    const ctx = context({
      store,
      keychainHost: keychain.host,
      api: { publishPqKeyAnnouncement: publish }
    });
    const first = await getOrCreatePqDeviceKeys(ctx, loaded);
    expect(
      (await ensurePqDeviceKeys(ctx, account, { switched: false })).kind
    ).toBe('announced');
    // The Keychain item goes; IndexedDB keeps the record.
    const keyId = (first.secret as { keychainKeyId: string }).keychainKeyId;
    keychain.pq.delete(keyId);
    const second = await getOrCreatePqDeviceKeys(ctx, loaded);
    expect(keychain.calls.createPq).toBe(2);
    const held = (await keychain.host.pqPublicKeys!(keyId))!;
    expect(second.mlKemPublicKey).toEqual(held.mlKemPublicKey);
    expect(second.mlDsaPublicKey).toEqual(held.mlDsaPublicKey);
    expect(second.mlKemPublicKey).not.toEqual(first.mlKemPublicKey);
    expect(await ctx.pqKeys!.loadKeys(USER)).toEqual(second);
    // Announced again, under the keys the host can open.
    expect(
      (await ensurePqDeviceKeys(ctx, account, { switched: false })).kind
    ).toBe('announced');
    expect(publish).toHaveBeenCalledTimes(2);
    // Held keys are reused, not made again.
    await getOrCreatePqDeviceKeys(ctx, loaded);
    expect(keychain.calls.createPq).toBe(2);
  });

  it('fails closed on a Keychain-backed device whose host lacks the post-quantum commands: no keys it could not reopen, no announcement (#2619 review 3)', async () => {
    // Certified with PQ keys this page could not reopen, the device would
    // lose K₂ after the switch.
    const keychain = fakeKeychain();
    const old: KeychainHost = { ...keychain.host };
    delete old.createPq;
    delete old.decapsulate;
    delete old.signPq;
    delete old.pqPublicKeys;
    const { store, loaded, account } = await keychainSetup(old);
    const publish = vi.fn(async () => ({}));
    const ctx = context({
      store,
      keychainHost: old,
      api: { publishPqKeyAnnouncement: publish }
    });
    expect(pqKeysUsableOn(loaded, ctx)).toBe(false);
    await expect(getOrCreatePqDeviceKeys(ctx, loaded)).rejects.toThrow(
      /Keychain/
    );
    expect(await ctx.pqKeys!.loadKeys(USER)).toBeNull();
    expect(await ensurePqDeviceKeys(ctx, account, { switched: false })).toEqual(
      { kind: 'skipped', reason: 'keychain' }
    );
    expect(publish).not.toHaveBeenCalled();
    expect(keychain.calls.createPq).toBe(0);
  });
});

describe('the Seal 2 recipient over stored keys', () => {
  it('opens this device’s Seal 2 and zeroes the seed it opened once wiped', async () => {
    const device = await browserDevice();
    const ctx = context();
    const record = await getOrCreatePqDeviceKeys(ctx, device);
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    const sealContext = {
      purpose: 'account-key',
      userId: USER,
      method: 'device',
      unlockId: device.deviceId
    } as const;
    const sealed = await sealKeyV2(
      {
        ecdhPublicKey: device.unlockPublicKey,
        mlKemPublicKey: record.mlKemPublicKey
      },
      accountKey,
      sealContext
    );
    const stored = storedPqDeviceRecipient(ctx);
    const recipient = (await stored.recipient(device))!;
    const seed = recipient.mlKemSeed as Uint8Array;
    expect(seed.some((byte) => byte !== 0)).toBe(true);
    expect(await openSealedKeyV2(recipient, sealed, sealContext)).toEqual(
      accountKey
    );
    stored.wipe();
    expect(seed.every((byte) => byte === 0)).toBe(true);
    // Another device's view has no keys here: nothing is opened.
    expect(await stored.recipient(await browserDevice('dev_other'))).toBeNull();
  });
});

async function keychainDevice(keychain: ReturnType<typeof fakeKeychain>) {
  const store = keychainDeviceStore(memoryDeviceStore(), keychain.host);
  const pairs = await createKeychainDeviceKeys(keychain.host)();
  await store.saveDevice({
    userId: USER,
    deviceId: 'dev_mac',
    label: 'Mac',
    ...pairs,
    signingPublicKey: await exportPublicKey(pairs.signing.publicKey),
    unlockPublicKey: await exportPublicKey(pairs.unlock.publicKey),
    createdAt: T0,
    approval: null
  });
  const ctx = context({ store, keychainHost: keychain.host });
  const device = (await store.loadDevice(USER))!;
  const record = await getOrCreatePqDeviceKeys(ctx, device);
  return { ctx, device, record };
}

const ACCOUNT_KEY_CONTEXT = {
  purpose: 'account-key',
  userId: USER,
  method: 'device',
  unlockId: 'dev_mac'
} as const;

describe('a desktop device’s post-quantum keys through the Keychain host', () => {
  it('opens a Seal 2 account key with the host decapsulating', async () => {
    const keychain = fakeKeychain();
    const { ctx, device, record } = await keychainDevice(keychain);
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    const sealed = await sealKeyV2(
      {
        ecdhPublicKey: device.unlockPublicKey,
        mlKemPublicKey: record.mlKemPublicKey
      },
      accountKey,
      ACCOUNT_KEY_CONTEXT
    );
    const stored = storedPqDeviceRecipient(ctx);
    const recipient = await stored.recipient(device);
    expect(recipient).not.toBeNull();
    // Only handles cross into the WebView, never a seed.
    expect(recipient!.mlKemSeed).not.toBeInstanceOf(Uint8Array);
    expect(
      await openSealedKeyV2(recipient!, sealed, ACCOUNT_KEY_CONTEXT)
    ).toEqual(accountKey);
    expect(keychain.calls.decapsulate).toEqual([
      (record.secret as { keychainKeyId: string }).keychainKeyId
    ]);
    stored.wipe(); // Nothing was opened here: a no-op for handles.
  });

  it('signs a hybrid statement with the host’s ML-DSA key', async () => {
    const keychain = fakeKeychain();
    const { ctx, device, record } = await keychainDevice(keychain);
    const keys = await openPqDevicePrivateKeys(ctx, device, record);
    expect(keys.mlDsa).not.toBeInstanceOf(Uint8Array);
    const statement = new TextEncoder().encode('grant');
    const signature = await signHybrid(
      'device approval grant',
      statement,
      hybridDeviceSigningKey(device, keys)
    );
    keys.wipe();
    expect(
      await verifyHybrid('device approval grant', statement, signature, {
        ecdsaPublicKey: device.signingPublicKey,
        mlDsaPublicKey: record.mlDsaPublicKey
      })
    ).toBe(true);
    expect(keychain.calls.signPq).toEqual([
      {
        keyId: (record.secret as { keychainKeyId: string }).keychainKeyId,
        context: 'OpenZCAD E2EE hybrid'
      }
    ]);
  });

  it('falls back on a host too old to use its keys, and refuses another key id', async () => {
    const keychain = fakeKeychain();
    const { ctx, device, record } = await keychainDevice(keychain);
    const old = { ...keychain.host };
    delete old.decapsulate;
    delete old.signPq;
    const oldCtx = { ...ctx, keychainHost: old };
    // No recipient: the device unlocks by recovery key or passkey.
    expect(await storedPqDeviceRecipient(oldCtx).recipient(device)).toBeNull();
    await expect(
      openPqDevicePrivateKeys(oldCtx, device, record)
    ).rejects.toThrow(/Update the OpenZCAD app/);
    const foreign = {
      ...record,
      secret: { kind: 'keychain', keychainKeyId: `dk_${'e'.repeat(32)}` }
    } as const;
    await expect(openPqDevicePrivateKeys(ctx, device, foreign)).rejects.toThrow(
      PqDeviceKeysError
    );
    expect(keychain.calls.decapsulate).toEqual([]);
    expect(keychain.calls.signPq).toEqual([]);
  });

  it('refuses Keychain keys that are gone or differ from the stored record', async () => {
    const keychain = fakeKeychain();
    const { ctx, device, record } = await keychainDevice(keychain);
    const keyId = (record.secret as { keychainKeyId: string }).keychainKeyId;
    // The host now reports other keys under the same id.
    const replaced = (await generateMlKem768KeyPair()).publicKey;
    keychain.pq.set(keyId, { ...keychain.pq.get(keyId)!, mlKem: replaced });
    await expect(openPqDevicePrivateKeys(ctx, device, record)).rejects.toThrow(
      /no longer in the Keychain/
    );
    await expect(
      storedPqDeviceRecipient(ctx).recipient(device)
    ).rejects.toThrow(PqDeviceKeysError);
    // Or none at all.
    keychain.pq.delete(keyId);
    await expect(openPqDevicePrivateKeys(ctx, device, record)).rejects.toThrow(
      /no longer in the Keychain/
    );
    expect(keychain.calls.decapsulate).toEqual([]);
    expect(keychain.calls.signPq).toEqual([]);
  });

  it('opens a browser device’s seeds and wipes them when done', async () => {
    const ctx = context();
    const device = await browserDevice();
    const record = await getOrCreatePqDeviceKeys(ctx, device);
    const keys = await openPqDevicePrivateKeys(ctx, device, record);
    const mlKem = keys.mlKem as Uint8Array;
    const mlDsa = keys.mlDsa as Uint8Array;
    expect(await mlKem768PublicKey(mlKem)).toEqual(record.mlKemPublicKey);
    expect(await mlDsa65PublicKey(mlDsa)).toEqual(record.mlDsaPublicKey);
    keys.wipe();
    expect(mlKem.every((byte) => byte === 0)).toBe(true);
    expect(mlDsa.every((byte) => byte === 0)).toBe(true);
  });
});

// --- Announcing, against the Worker ------------------------------------------

function ready(state: EncryptionState): AccountView {
  if (state.kind !== 'ready') throw new Error(`Not ready: ${state.kind}`);
  return state.account;
}

async function certifiedAccount() {
  const srv = newServer([]);
  srv.db
    .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
    .run(USER, 'alice@example.com', '2026-10-24T00:00:00.000Z');
  const ctx: E2eeContext = {
    userId: USER,
    api: createE2eeApi((path, init = {}) =>
      srv.call(init.method ?? 'GET', path, {
        user: USER,
        ...(typeof init.body === 'string'
          ? { body: JSON.parse(init.body) as unknown }
          : {})
      })
    ),
    store: memoryDeviceStore(),
    pqKeys: memoryPqKeyStore(),
    now: () => T0
  };
  const recovery = await generateRecoveryKey();
  const account = ready(
    await setUpEncryption(ctx, {
      recoverySecret: recovery.secret,
      label: 'Laptop'
    })
  );
  return { srv, ctx, account };
}

describe('announcing a device’s post-quantum keys (stage a)', () => {
  it('signs an announcement the switch can verify, once per identity', async () => {
    const { ctx, account } = await certifiedAccount();
    const sent: E2eePqKeyAnnouncementRequest[] = [];
    const pqCtx = {
      ...ctx,
      api: {
        publishPqKeyAnnouncement: async (
          request: E2eePqKeyAnnouncementRequest
        ) => {
          sent.push(request);
          return { stored: true };
        }
      }
    };
    const [one, two] = await Promise.all([
      ensurePqDeviceKeys(pqCtx, account, { switched: false }),
      ensurePqDeviceKeys(pqCtx, account, { switched: false })
    ]);
    expect(one.kind).toBe('announced');
    expect(two.kind).toBe('announced');
    expect(sent).toHaveLength(1);
    // Safe on every start: nothing is sent again.
    expect(
      (await ensurePqDeviceKeys(pqCtx, account, { switched: false })).kind
    ).toBe('announced');
    expect(sent).toHaveLength(1);

    const request = sent[0]!;
    expect(request.generation).toBe(account.generation);
    const list = { ...account.list, floor: null } as VerifiedPqDeviceList;
    const announcement = await verifyPqKeyAnnouncement(
      {
        statement: fromBase64Url(request.statement),
        signature: fromBase64Url(request.signature)
      },
      list
    );
    expect(announcement).toEqual(
      decodePqKeyAnnouncement(fromBase64Url(request.statement))
    );
    const record = (await loadPqDeviceKeys(ctx, account.device!))!;
    expect(record.announcedFor).not.toBeNull();
    expect(
      await verifyPqPublicKeyRecord(fromBase64Url(request.mlKemKey), {
        algorithm: 'ML-KEM-768',
        keyHash: announcement.mlKemKeyHash
      })
    ).toEqual(record.mlKemPublicKey);
    expect(announcement.mlDsaKeyHash).toEqual(
      await pqPublicKeyHash('ML-DSA-65', record.mlDsaPublicKey)
    );
  });

  it('waits for a Worker with the route, and announces nothing for a switched account or an uncertified device', async () => {
    const { ctx, account } = await certifiedAccount();
    // A Worker without the route (an older deployment answering 404, as a
    // stub here so the shipped Worker's own route never changes the
    // case): try again on a later start.
    const outcome = await ensurePqDeviceKeys(
      {
        ...ctx,
        api: {
          publishPqKeyAnnouncement: async () => {
            throw new E2eeApiError(404, 'Not found');
          }
        }
      },
      account,
      { switched: false }
    );
    expect(outcome.kind).toBe('unavailable');
    if (outcome.kind !== 'unavailable') throw new Error('unavailable');
    expect(outcome.record.announcedFor).toBeNull();
    const published: unknown[] = [];
    const counting = {
      ...ctx,
      api: {
        publishPqKeyAnnouncement: async (request: unknown) => {
          published.push(request);
          return { stored: true };
        }
      }
    };
    expect(
      await ensurePqDeviceKeys(counting, account, { switched: true })
    ).toEqual({ kind: 'skipped', reason: 'switched' });
    expect(
      await ensurePqDeviceKeys(
        counting,
        { ...account, deviceStatus: 'approved' },
        { switched: false }
      )
    ).toEqual({ kind: 'skipped', reason: 'not-certified' });
    expect(published).toEqual([]);
    const refusing = (error: E2eeApiError) => ({
      ...ctx,
      api: {
        publishPqKeyAnnouncement: async () => {
          throw error;
        }
      }
    });
    // Switched meanwhile (409 E2EE_PQ_SWITCHED): nothing left to announce.
    expect(
      await ensurePqDeviceKeys(
        refusing(new E2eeApiError(409, 'switched', 'E2EE_PQ_SWITCHED')),
        account,
        { switched: false }
      )
    ).toEqual({ kind: 'skipped', reason: 'switched' });
    // The database not migrated yet (503 E2EE_UNAVAILABLE): later.
    expect(
      (
        await ensurePqDeviceKeys(
          refusing(new E2eeApiError(503, 'not yet', 'E2EE_UNAVAILABLE')),
          account,
          { switched: false }
        )
      ).kind
    ).toBe('unavailable');
    // Any other refusal surfaces.
    await expect(
      ensurePqDeviceKeys(
        {
          ...ctx,
          api: {
            publishPqKeyAnnouncement: async () => {
              throw new E2eeApiError(409, 'conflict');
            }
          }
        },
        account,
        { switched: false }
      )
    ).rejects.toThrow('conflict');
  });
});

describe('announcing in passing at load', () => {
  it('loads nothing and sends nothing while the switch is closed, and announces once a session when open', async () => {
    resetPqAnnouncementsForTesting();
    const { ctx, account } = await certifiedAccount();
    const publish = vi.fn(async () => ({ stored: true }));
    let open = false;
    const config = vi.fn(async () => ({
      ...(await ctx.api.config()),
      pqSwitchEnabled: open
    }));
    const page = {
      ...ctx,
      api: { ...ctx.api, config, publishPqKeyAnnouncement: publish }
    };

    announcePqDeviceKeysInPassing(page, account);
    await vi.waitFor(() => expect(config).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(publish).not.toHaveBeenCalled();
    expect(await loadPqDeviceKeys(ctx, account.device!)).toBeNull();

    // A new page session with the switch open.
    resetPqAnnouncementsForTesting();
    open = true;
    announcePqDeviceKeysInPassing(page, account);
    announcePqDeviceKeysInPassing(page, account);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(config).toHaveBeenCalledTimes(2);
    // A locked or uncertified view starts nothing.
    announcePqDeviceKeysInPassing(
      { ...page, userId: 'other' },
      { ...account, unlocked: false }
    );
    expect(config).toHaveBeenCalledTimes(2);
  });
});
