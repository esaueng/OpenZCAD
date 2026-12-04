/**
 * Fixtures for an account that switches to post-quantum keys (ADR-024 stage
 * b): an identity pair, one or more devices with their PQ keys, a recovery
 * target, and the raw requests a switching browser sends the Worker (PQ key
 * announcements, the floor and later version 4 entries, contacts records).
 * The Worker stores what it cannot open, so seals here are placeholders of
 * the right version and size; signatures and key records are real.
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  accountKeyCommitment,
  contactsEntryHash,
  decodeDeviceListEntry,
  deviceListEntryHash,
  encodeContactsEntry,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  publicKeyHash,
  sealContactsEntries,
  sealedContactsRecordHash,
  signContactsEntry,
  signDeviceListEntry,
  toBase64Url,
  toHex,
  type Bytes,
  type ContactsEntry,
  type DeviceListEntry,
  type ListedDevice,
  type SealedContactsHead,
  type SignedContactsEntry,
  type SignedDeviceListEntry,
  type UnlockTarget
} from '@openzcad/crypto';
import {
  encodePqPublicKeyRecord,
  generateMlDsa65KeyPair,
  generateMlKem768KeyPair,
  pqPublicKeyHash,
  sealContactsEntriesHybrid,
  signPqDeviceListEntry,
  signPqKeyAnnouncement,
  type HybridSigningKey,
  type MlDsa65KeyPair,
  type MlKem768KeyPair,
  type PqDeviceListEntry,
  type PqFloorFields
} from '@openzcad/crypto/post-quantum';
import type { Server } from './e2ee-documents';

const NOW = '2026-12-01T00:00:00.000Z';
const ADDED_AT = 1_760_000_000_000;

type SigningPair = Awaited<ReturnType<typeof generateSigningKeyPair>>;

export interface PqDevice {
  readonly id: string;
  readonly signing: SigningPair;
  readonly signingRaw: Bytes;
  readonly unlockRaw: Bytes;
  readonly mlDsa: MlDsa65KeyPair;
  readonly mlKem: MlKem768KeyPair;
}

export interface PqAccount {
  readonly userId: string;
  readonly generation: 1;
  readonly identity: SigningPair;
  readonly identityRaw: Bytes;
  readonly identityMlDsa: MlDsa65KeyPair;
  /** Both identity halves, for hybrid signatures. */
  readonly hybrid: HybridSigningKey;
  readonly devices: Map<string, PqDevice>;
  /** The recovery target's ML-KEM key, migrated at the floor. */
  readonly recoveryMlKem: MlKem768KeyPair;
  /** The signed chain as stored, oldest first. */
  readonly chain: SignedDeviceListEntry[];
  /** Each entry's decoded value. */
  readonly entries: (DeviceListEntry | PqDeviceListEntry)[];
}

/** A device's keys, classical and post-quantum. */
export async function pqDevice(id: string): Promise<PqDevice> {
  const signing = await generateSigningKeyPair(false);
  return {
    id,
    signing,
    signingRaw: await exportPublicKey(signing.publicKey),
    unlockRaw: await exportPublicKey(
      (await generateEncryptionKeyPair()).publicKey
    ),
    mlDsa: await generateMlDsa65KeyPair(),
    mlKem: await generateMlKem768KeyPair()
  };
}

const ecdhPublic = async () =>
  exportPublicKey((await generateEncryptionKeyPair()).publicKey);

/**
 * A classical account (genesis only, version 1) seeded straight into `db`,
 * with a users row: `deviceIds` certified, recovery target `rk_1`.
 */
export async function seedClassicalAccount(
  db: DatabaseSync,
  userId: string,
  deviceIds: readonly string[] = ['dev_a'],
  /** `passkey`: one un-migrated passkey `pk_1`; `passkeys`: `pk_1..pk_n`. */
  options: { passkey?: boolean; passkeys?: number } = {}
): Promise<PqAccount> {
  const passkeys = options.passkeys ?? (options.passkey ? 1 : 0);
  const identity = await generateSigningKeyPair(false);
  const identityRaw = await exportPublicKey(identity.publicKey);
  const identityMlDsa = await generateMlDsa65KeyPair();
  const devices = new Map<string, PqDevice>();
  const listed: ListedDevice[] = [];
  for (const id of deviceIds) {
    const made = await pqDevice(id);
    devices.set(id, made);
    listed.push({
      deviceId: id,
      label: id,
      signingKey: made.signingRaw,
      unlockKey: made.unlockRaw,
      addedAt: ADDED_AT
    });
  }
  const genesis: DeviceListEntry = {
    userId,
    sequence: 0,
    previousEntryHash: null,
    issuedAt: ADDED_AT,
    previousIdentityKeyHash: null,
    encryptionKey: await ecdhPublic(),
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    devices: listed,
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'rk_1',
        publicKey: await ecdhPublic(),
        addedAt: ADDED_AT
      },
      // Passkeys the switch leaves un-migrated (no ML-KEM key).
      ...(await Promise.all(
        Array.from({ length: passkeys }, async (_, index) => ({
          kind: 'passkey' as const,
          targetId: `pk_${index + 1}`,
          publicKey: await ecdhPublic(),
          addedAt: ADDED_AT
        }))
      ))
    ],
    revoked: []
  };
  const signed = await signDeviceListEntry(identity.privateKey, genesis);
  db.prepare(
    'INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, NULL, ?)'
  ).run(userId, NOW);
  db.prepare(
    `INSERT INTO e2ee_identities (user_id, generation, identity_key, created_at)
     VALUES (?, 1, ?, ?)`
  ).run(userId, toBase64Url(identityRaw), NOW);
  db.prepare(
    `INSERT INTO e2ee_device_list_entries
       (user_id, generation, sequence, entry, signature, entry_hash, created_at)
     VALUES (?, 1, 0, ?, ?, ?, ?)`
  ).run(
    userId,
    toBase64Url(signed.entry),
    toBase64Url(signed.signature),
    toHex(await deviceListEntryHash(signed.entry)),
    NOW
  );
  return {
    userId,
    generation: 1,
    identity,
    identityRaw,
    identityMlDsa,
    hybrid: {
      ecdsaPrivateKey: identity.privateKey,
      mlDsaSeed: identityMlDsa.seed
    },
    devices,
    recoveryMlKem: await generateMlKem768KeyPair(),
    chain: [signed],
    entries: [genesis]
  };
}

/** base64url of a key record. */
export const mlDsaRecord = (pair: MlDsa65KeyPair) =>
  toBase64Url(encodePqPublicKeyRecord('ML-DSA-65', pair.publicKey));
export const mlKemRecord = (pair: MlKem768KeyPair) =>
  toBase64Url(encodePqPublicKeyRecord('ML-KEM-768', pair.publicKey));

/** The request body of a device's PQ key announcement. */
export async function announcementBody(
  account: PqAccount,
  deviceId: string,
  overrides: { issuedAt?: number } = {}
): Promise<Record<string, unknown>> {
  const dev = account.devices.get(deviceId)!;
  const signed = await signPqKeyAnnouncement(dev.signing.privateKey, {
    userId: account.userId,
    identityKeyHash: await publicKeyHash(account.identityRaw),
    deviceId,
    signingKeyHash: await publicKeyHash(dev.signingRaw),
    mlDsaKeyHash: await pqPublicKeyHash('ML-DSA-65', dev.mlDsa.publicKey),
    mlKemKeyHash: await pqPublicKeyHash('ML-KEM-768', dev.mlKem.publicKey),
    issuedAt: overrides.issuedAt ?? ADDED_AT + 5
  });
  return {
    generation: account.generation,
    statement: toBase64Url(signed.statement),
    signature: toBase64Url(signed.signature),
    mlDsaKey: mlDsaRecord(dev.mlDsa),
    mlKemKey: mlKemRecord(dev.mlKem)
  };
}

/** Announces every device's PQ keys through the Worker. */
export async function announceAll(
  srv: Server,
  account: PqAccount
): Promise<void> {
  for (const id of account.devices.keys()) {
    const response = await srv.call('POST', '/api/e2ee/pq-key-announcements', {
      user: account.userId,
      body: await announcementBody(account, id)
    });
    if (response.status !== 201) {
      throw new Error(`announce ${id}: ${await response.text()}`);
    }
  }
}

/** A placeholder Seal 2 record of the size a 32-byte key seals to. */
export function seal2Placeholder(): string {
  const bytes = new Uint8Array(1 + 65 + 1088 + 12 + 32 + 16);
  bytes[0] = 2;
  bytes[1] = 4;
  return toBase64Url(bytes);
}

/** A placeholder Seal 1 record. */
export function seal1Placeholder(): string {
  const bytes = new Uint8Array(1 + 65 + 12 + 32 + 16);
  bytes[0] = 1;
  bytes[1] = 4;
  return toBase64Url(bytes);
}

/** A placeholder AES-KW wrap (`previous-account-key`, account history). */
function aesKwPlaceholder(): string {
  const bytes = new Uint8Array(41);
  bytes[0] = 2;
  return toBase64Url(bytes);
}

export interface NextEntryOptions {
  /** Present for the floor: what only the floor carries. */
  readonly floor?: PqFloorFields | null;
  /** Rotates the account key (the floor always does). */
  readonly rotate?: boolean;
  /** Devices added, with their PQ keys. */
  readonly addDevices?: readonly string[];
  /** Devices revoked. */
  readonly revokeDevices?: readonly string[];
  /** Devices listed without PQ keys (pending) in this entry. */
  readonly pending?: readonly string[];
}

/** The next version 4 entry after the account's current head. */
export async function nextPqEntry(
  account: PqAccount,
  options: NextEntryOptions = {}
): Promise<PqDeviceListEntry> {
  const head = account.entries.at(-1)!;
  const headHash = await deviceListEntryHash(account.chain.at(-1)!.entry);
  const revoke = new Set(options.revokeDevices ?? []);
  const pending = new Set(options.pending ?? []);
  for (const id of options.addDevices ?? []) {
    account.devices.set(id, await pqDevice(id));
  }
  const listed = [
    ...head.devices.filter((d) => !revoke.has(d.deviceId)),
    ...(options.addDevices ?? []).map((id) => {
      const made = account.devices.get(id)!;
      return {
        deviceId: id,
        label: id,
        signingKey: made.signingRaw,
        unlockKey: made.unlockRaw,
        addedAt: ADDED_AT + 50
      };
    })
  ];
  const devices = await Promise.all(
    listed.map(async (d) => {
      const made = account.devices.get(d.deviceId)!;
      return {
        deviceId: d.deviceId,
        label: d.label,
        signingKey: d.signingKey,
        unlockKey: d.unlockKey,
        addedAt: d.addedAt,
        pq: pending.has(d.deviceId)
          ? null
          : {
              mlDsaKeyHash: await pqPublicKeyHash(
                'ML-DSA-65',
                made.mlDsa.publicKey
              ),
              mlKemKeyHash: await pqPublicKeyHash(
                'ML-KEM-768',
                made.mlKem.publicKey
              )
            }
      };
    })
  );
  const targets = await Promise.all(
    head.unlockTargets.map(async (t: UnlockTarget) => ({
      kind: t.kind,
      targetId: t.targetId,
      publicKey: t.publicKey,
      addedAt: t.addedAt,
      mlKemKeyHash:
        t.kind === 'recovery-key'
          ? await pqPublicKeyHash('ML-KEM-768', account.recoveryMlKem.publicKey)
          : null
    }))
  );
  const rotate = options.rotate ?? options.floor !== undefined;
  return {
    userId: account.userId,
    sequence: head.sequence + 1,
    previousEntryHash: headHash,
    issuedAt: head.issuedAt + 1000,
    previousIdentityKeyHash: null,
    encryptionKey: rotate ? await ecdhPublic() : head.encryptionKey,
    accountKeyCommitment: rotate
      ? await accountKeyCommitment(generateSymmetricKey())
      : head.accountKeyCommitment,
    identityMlDsaKeyHash: await pqPublicKeyHash(
      'ML-DSA-65',
      account.identityMlDsa.publicKey
    ),
    devices,
    unlockTargets: targets,
    revoked: [...revoke].map((id) => ({ kind: 'device' as const, id })),
    floor: options.floor ?? null
  };
}

/**
 * The next classical (version 1) entry, revoking `deviceId` and rotating
 * the account key, unsigned. Pass it to `seedClassicalEntry` to store it
 * as a pre-floor entry, or sign it to try it after the floor.
 */
export async function nextClassicalRevocation(
  account: PqAccount,
  deviceId: string
): Promise<DeviceListEntry> {
  const head = account.entries.at(-1)!;
  return {
    userId: account.userId,
    sequence: head.sequence + 1,
    previousEntryHash: await deviceListEntryHash(account.chain.at(-1)!.entry),
    issuedAt: head.issuedAt + 1000,
    previousIdentityKeyHash: null,
    encryptionKey: await ecdhPublic(),
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    devices: head.devices
      .filter((d) => d.deviceId !== deviceId)
      .map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        signingKey: d.signingKey,
        unlockKey: d.unlockKey,
        addedAt: d.addedAt
      })),
    unlockTargets: head.unlockTargets.map((t) => ({
      kind: t.kind,
      targetId: t.targetId,
      publicKey: t.publicKey,
      addedAt: t.addedAt
    })),
    revoked: [{ kind: 'device', id: deviceId }]
  };
}

/**
 * The next classical (version 1) entry, adding device `deviceId` (made
 * here, as `addDevices` makes one) without rotating the account key,
 * unsigned.
 */
export async function nextClassicalAddition(
  account: PqAccount,
  deviceId: string
): Promise<DeviceListEntry> {
  const head = account.entries.at(-1)!;
  const made = await pqDevice(deviceId);
  account.devices.set(deviceId, made);
  return {
    userId: account.userId,
    sequence: head.sequence + 1,
    previousEntryHash: await deviceListEntryHash(account.chain.at(-1)!.entry),
    issuedAt: head.issuedAt + 1000,
    previousIdentityKeyHash: null,
    encryptionKey: head.encryptionKey,
    accountKeyCommitment: head.accountKeyCommitment,
    devices: [
      ...head.devices.map((d) => ({
        deviceId: d.deviceId,
        label: d.label,
        signingKey: d.signingKey,
        unlockKey: d.unlockKey,
        addedAt: d.addedAt
      })),
      {
        deviceId,
        label: deviceId,
        signingKey: made.signingRaw,
        unlockKey: made.unlockRaw,
        addedAt: ADDED_AT + 50
      }
    ],
    unlockTargets: head.unlockTargets.map((t) => ({
      kind: t.kind,
      targetId: t.targetId,
      publicKey: t.publicKey,
      addedAt: t.addedAt
    })),
    revoked: []
  };
}

/** Stores a classical entry straight into `db`, as an older build did. */
export async function seedClassicalEntry(
  db: DatabaseSync,
  account: PqAccount,
  entry: DeviceListEntry
): Promise<SignedDeviceListEntry> {
  const signed = await signDeviceListEntry(account.identity.privateKey, entry);
  db.prepare(
    `INSERT INTO e2ee_device_list_entries
       (user_id, generation, sequence, entry, signature, entry_hash, created_at)
     VALUES (?, 1, ?, ?, ?, ?, ?)`
  ).run(
    account.userId,
    entry.sequence,
    toBase64Url(signed.entry),
    toBase64Url(signed.signature),
    toHex(await deviceListEntryHash(signed.entry)),
    NOW
  );
  account.chain.push(signed);
  account.entries.push(entry);
  return signed;
}

/** The account-key sequence a rotation by `entry` replaces. */
function replacedKeySequence(account: PqAccount): number {
  const head = account.entries.at(-1)!;
  let first = account.entries.length - 1;
  while (
    first > 0 &&
    toHex(account.entries[first - 1]!.accountKeyCommitment) ===
      toHex(head.accountKeyCommitment)
  ) {
    first -= 1;
  }
  return account.entries[first]!.sequence;
}

/**
 * The request body that appends `entry` (hybrid signed by the identity
 * pair): Seal 2 account-key wraps for every device and target with PQ
 * keys and the encryption key on a rotation; for each target migrated at
 * the floor, the identity and its ML-DSA seed re-sealed and its target key
 * re-wrapped.
 */
export async function pqAppendBody(
  account: PqAccount,
  entry: PqDeviceListEntry,
  extra: Record<string, unknown> = {}
): Promise<{ body: Record<string, unknown>; signed: SignedDeviceListEntry }> {
  const signed = await signPqDeviceListEntry(account.hybrid, entry);
  const previous = account.entries.at(-1)!;
  const rotate =
    toHex(previous.accountKeyCommitment) !== toHex(entry.accountKeyCommitment);
  const isFloor = entry.floor !== null;
  const added = entry.devices.filter(
    (d) => !previous.devices.some((p) => p.deviceId === d.deviceId)
  );
  const wraps: { purpose: string; targetId: string; wrapped: string }[] = [];
  for (const d of rotate ? entry.devices : added) {
    if (d.pq) {
      wraps.push({
        purpose: 'account-key',
        targetId: d.deviceId,
        wrapped: seal2Placeholder()
      });
    }
  }
  for (const t of entry.unlockTargets) {
    if (!t.mlKemKeyHash) continue;
    if (rotate) {
      wraps.push({
        purpose: 'account-key',
        targetId: t.targetId,
        wrapped: seal2Placeholder()
      });
    }
    if (isFloor) {
      wraps.push(
        {
          purpose: 'identity-key',
          targetId: t.targetId,
          wrapped: seal2Placeholder()
        },
        // The identity's ML-DSA seed, sealed to the migrated target (0075).
        {
          purpose: 'identity-pq-key',
          targetId: t.targetId,
          wrapped: seal2Placeholder()
        },
        {
          purpose: 'unlock-target-key',
          targetId: t.targetId,
          wrapped: toBase64Url(new Uint8Array(120).fill(3))
        }
      );
    }
  }
  if (rotate) {
    wraps.push({
      purpose: 'encryption-key',
      targetId: 'current',
      wrapped: toBase64Url(new Uint8Array(200).fill(5))
    });
  }
  return {
    signed,
    body: {
      generation: account.generation,
      entry: toBase64Url(signed.entry),
      signature: toBase64Url(signed.signature),
      wraps,
      ...(rotate
        ? {
            history: {
              generation: account.generation,
              keySequence: replacedKeySequence(account),
              wrapped: aesKwPlaceholder()
            }
          }
        : {}),
      ...(isFloor
        ? {
            pqKeys: [
              mlDsaRecord(account.identityMlDsa),
              mlKemRecord(account.recoveryMlKem)
            ]
          }
        : {}),
      ...extra
    }
  };
}

/** Records a stored append in the fixture's chain. */
export function accepted(
  account: PqAccount,
  entry: PqDeviceListEntry,
  signed: SignedDeviceListEntry
): void {
  account.chain.push(signed);
  account.entries.push(entry);
}

/** Appends `entry` through the Worker; returns the response. */
export async function appendPq(
  srv: Server,
  account: PqAccount,
  entry: PqDeviceListEntry,
  extra: Record<string, unknown> = {}
): Promise<Response> {
  const { body, signed } = await pqAppendBody(account, entry, extra);
  const response = await srv.call('POST', '/api/e2ee/device-list', {
    user: account.userId,
    body
  });
  if (response.status === 200) accepted(account, entry, signed);
  return response;
}

/** The account's current account-key sequence, as the Worker counts it. */
export function keySequence(account: PqAccount): number {
  const head = account.entries.at(-1)!;
  let first = account.entries.length - 1;
  while (
    first > 0 &&
    toHex(account.entries[first - 1]!.accountKeyCommitment) ===
      toHex(head.accountKeyCommitment)
  ) {
    first -= 1;
  }
  return account.entries[first]!.sequence;
}

// --- Contacts ------------------------------------------------------------------

/** A sealed contacts chain the fixture appends to, entry by entry. */
export interface ContactsChain {
  readonly entries: ContactsEntry[];
  readonly records: SignedContactsEntry[];
  head: SealedContactsHead | null;
}

export function contactsChain(): ContactsChain {
  return { entries: [], records: [], head: null };
}

/** The next contacts entry: a `verify` of a fresh contact. */
export async function nextContact(
  account: PqAccount,
  chain: ContactsChain
): Promise<ContactsEntry> {
  const previous = chain.entries.at(-1);
  const contact = `user_contact_${chain.entries.length}`;
  return {
    userId: account.userId,
    sequence: chain.entries.length,
    previousEntryHash: previous ? await innerHash(previous) : null,
    issuedAt: ADDED_AT + 100 + chain.entries.length,
    action: 'verify',
    contactUserId: contact,
    identityKeyHash: new Uint8Array(32).fill(chain.entries.length + 1),
    deviceListHead: {
      sequence: 0,
      entryHash: new Uint8Array(32).fill(0x40 + chain.entries.length)
    }
  };
}

/** The inner `contactsEntryHash` of an entry. */
export async function innerHash(entry: ContactsEntry): Promise<Bytes> {
  return contactsEntryHash(encodeContactsEntry(entry));
}

/**
 * Seals and signs the next entry (classically or hybrid) as the record
 * after the chain's head; returns the POST body and the record's hash,
 * without changing the chain until `took` is called.
 */
export async function sealNext(
  account: PqAccount,
  chain: ContactsChain,
  signer: 'classical' | 'hybrid'
): Promise<{
  body: Record<string, unknown>;
  entry: ContactsEntry;
  record: SignedContactsEntry;
  recordHash: string;
  took(): Promise<void>;
}> {
  const entry = await nextContact(account, chain);
  const input = {
    userId: account.userId,
    accountKeySequence: keySequence(account),
    previous: chain.head,
    entries: [entry]
  };
  const accountKey = new Uint8Array(32).fill(9);
  const [record] =
    signer === 'hybrid'
      ? await sealContactsEntriesHybrid(account.hybrid, accountKey, input)
      : await sealContactsEntries(
          account.identity.privateKey,
          accountKey,
          input
        );
  const hash = await sealedContactsRecordHash(record!.entry);
  return {
    entry,
    record: record!,
    recordHash: toHex(hash),
    body: {
      generation: account.generation,
      entry: toBase64Url(record!.entry),
      signature: toBase64Url(record!.signature)
    },
    async took() {
      chain.entries.push(entry);
      chain.records.push(record!);
      chain.head = {
        sequence: entry.sequence,
        recordHash: hash,
        accountKeySequence: input.accountKeySequence
      };
    }
  };
}

/** Appends the next contacts record through the Worker. */
export async function appendContact(
  srv: Server,
  account: PqAccount,
  chain: ContactsChain,
  signer: 'classical' | 'hybrid'
): Promise<Response> {
  const next = await sealNext(account, chain, signer);
  const response = await srv.call('POST', '/api/e2ee/contacts', {
    user: account.userId,
    body: next.body
  });
  if (response.status === 201) await next.took();
  return response;
}

/**
 * Stores the next entry as an older build did: plaintext and classically
 * signed, its row hash the inner entry hash. The chain's sealed `head`
 * stays null, as a reseal starts the sealed chain from the first entry.
 */
export async function seedPlaintextContact(
  db: DatabaseSync,
  account: PqAccount,
  chain: ContactsChain
): Promise<string> {
  const entry = await nextContact(account, chain);
  const signed = await signContactsEntry(account.identity.privateKey, entry);
  const hash = toHex(await contactsEntryHash(signed.entry));
  db.prepare(
    `INSERT INTO e2ee_contact_entries
       (user_id, generation, sequence, entry, signature, entry_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    account.userId,
    account.generation,
    entry.sequence,
    toBase64Url(signed.entry),
    toBase64Url(signed.signature),
    hash,
    NOW
  );
  chain.entries.push(entry);
  chain.records.push(signed);
  return hash;
}

/** The PUT body that reseals every entry of a plaintext `chain`. */
export async function resealBody(
  account: PqAccount,
  chain: ContactsChain,
  replaces: string,
  signer: 'classical' | 'hybrid'
): Promise<Record<string, unknown>> {
  const input = {
    userId: account.userId,
    accountKeySequence: keySequence(account),
    previous: null,
    entries: chain.entries
  };
  const accountKey = new Uint8Array(32).fill(9);
  const records =
    signer === 'hybrid'
      ? await sealContactsEntriesHybrid(account.hybrid, accountKey, input)
      : await sealContactsEntries(
          account.identity.privateKey,
          accountKey,
          input
        );
  return {
    generation: account.generation,
    replaces,
    entries: records.map((record) => ({
      entry: toBase64Url(record.entry),
      signature: toBase64Url(record.signature)
    }))
  };
}

/** The floor fields naming the chain's current inner head. */
export async function floorFor(chain: ContactsChain): Promise<PqFloorFields> {
  const last = chain.entries.at(-1);
  return {
    contactsHead: last
      ? { sequence: last.sequence, entryHash: await innerHash(last) }
      : null,
    historicalWraps: []
  };
}

/** The decoded head entry of the stored chain (for assertions). */
export function storedHead(db: DatabaseSync, userId: string): DeviceListEntry {
  const row = db
    .prepare(
      `SELECT entry FROM e2ee_device_list_entries WHERE user_id = ?
       ORDER BY generation DESC, sequence DESC LIMIT 1`
    )
    .get(userId) as { entry: string };
  return decodeDeviceListEntry(
    Uint8Array.from(Buffer.from(row.entry, 'base64url'))
  );
}
