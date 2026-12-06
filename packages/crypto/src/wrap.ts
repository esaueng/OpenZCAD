import {
  ByteReader,
  ByteWriter,
  asBytes,
  concatBytes,
  copyBytes,
  equalBytes,
  isUint,
  label,
  snapshotBytes,
  utf8,
  type Bytes
} from './bytes';
import { E2eeError } from './errors';
import {
  ecdhDeriveBits,
  isAgreementPrivateKey,
  type AgreementPrivateKey
} from './external-keys';
import { PROJECT_ENVELOPE_KINDS } from './header';
import {
  P256_PUBLIC_KEY_BYTES,
  exportPublicKey,
  toEncryptionPublicKey
} from './keys';
import {
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KEY_BYTES,
  aesGcmDecrypt,
  aesGcmEncrypt,
  deriveAesGcmKey,
  hkdfBaseKey,
  importHkdfInput,
  isOperationStop,
  primitivesFor,
  systemRandom,
  type GuardOptions,
  type KeyMaterial,
  type Primitives,
  type RandomSource
} from './primitives';

/**
 * Private-key wrap: AES-256-GCM with a random IV under an HKDF-SHA256 KEK,
 * context in the AAD. PKCS #8 keys are not a multiple of 8 bytes, so AES-KW
 * cannot take them.
 */
export const WRAP_VERSION_GCM = 1;
/**
 * Symmetric-key wrap: AES-256-KW (RFC 3394), no nonce, under a KEK derived
 * with HKDF-SHA256 from the parent key and the canonical context, so a wrap
 * opens only for the context it was made for.
 */
export const WRAP_VERSION_KW = 2;
/** Public-key seal: ephemeral ECDH P-256, HKDF-SHA256, AES-256-GCM. */
export const SEAL_VERSION_1 = 1;

export const UNLOCK_METHODS = Object.freeze([
  'device',
  'passkey-prf',
  'recovery-key',
  'device-approval'
] as const);
export type UnlockMethod = (typeof UNLOCK_METHODS)[number];
/** Only these open the identity key; device keys and the account key never do. */
export const IDENTITY_UNLOCK_METHODS = Object.freeze([
  'passkey-prf',
  'recovery-key'
] as const);
export type IdentityUnlockMethod = (typeof IDENTITY_UNLOCK_METHODS)[number];

/**
 * Private keys travel as PKCS #8 bytes under AES-GCM; every other purpose
 * wraps a 32-byte symmetric key with AES-KW.
 */
const PRIVATE_KEY_PURPOSES: readonly WrapPurpose[] = [
  'identity-key',
  'encryption-private-key',
  'unlock-target-key'
];

const isPrivateKeyPurpose = (purpose: WrapPurpose): boolean =>
  PRIVATE_KEY_PURPOSES.includes(purpose);

/**
 * What a wrapped key is for and whose it is. Every field is bound into the
 * AAD, so a wrap moved to another user, project, epoch or envelope fails.
 */
export type WrapContext =
  | {
      /** The account key, under an unlock method (or sealed to a new device). */
      readonly purpose: 'account-key';
      readonly userId: string;
      readonly method: UnlockMethod;
      /** Device id, passkey credential id or recovery-key id. */
      readonly unlockId: string;
    }
  | {
      /**
       * The identity private key (PKCS #8), sealed to the certified public
       * key of the recovery key or of a passkey only; never to a device.
       */
      readonly purpose: 'identity-key';
      readonly userId: string;
      readonly method: IdentityUnlockMethod;
      readonly unlockId: string;
    }
  | {
      /**
       * The identity's 32-byte ML-DSA-65 seed (ADR-024, Per-account switch
       * and the PQ floor), sealed with Seal 2 only, to the recovery-key or a
       * passkey target only; Seal 1 and the symmetric wraps refuse it.
       */
      readonly purpose: 'identity-pq-key';
      readonly userId: string;
      readonly method: IdentityUnlockMethod;
      readonly unlockId: string;
    }
  | {
      /**
       * The private half (PKCS #8) of an unlock method's ECDH target, under
       * that method's secret: the recovery key or a passkey PRF output. The
       * identity key hash binds the target to the identity it was made for,
       * so a server cannot pair a genuine target with an identity of its own.
       */
      readonly purpose: 'unlock-target-key';
      readonly userId: string;
      readonly method: IdentityUnlockMethod;
      readonly unlockId: string;
      /** Lowercase hex `publicKeyHash` of the identity public key. */
      readonly identityKeyHash: string;
    }
  | {
      /**
       * Version 2 (ADR-024, Anti-downgrade): a migrated target's private
       * halves, its ML-KEM-768 seed and its ECDH PKCS #8 key
       * (`wrapUnlockTargetKeyV2`), under the method's secret. Beyond
       * version 1 it binds the account's PQ floor entry and the identity's
       * ML-DSA key, so a target opens only with the floor it was made after.
       */
      readonly purpose: 'unlock-target-key';
      readonly version: 2;
      readonly userId: string;
      readonly method: IdentityUnlockMethod;
      readonly unlockId: string;
      /** Lowercase hex `publicKeyHash` of the identity public key. */
      readonly identityKeyHash: string;
      /**
       * Lowercase hex SHA-256 hash of the identity's ML-DSA-65 public key,
       * as the floor entry certifies it.
       */
      readonly identityMlDsaKeyHash: string;
      /** Lowercase hex `deviceListEntryHash` of the PQ floor entry. */
      readonly floorEntryHash: string;
    }
  | {
      /** The encryption private key (PKCS #8) under the account key. */
      readonly purpose: 'encryption-private-key';
      readonly userId: string;
      /** Names the certified key, for example its key hash in hex. */
      readonly keyId: string;
    }
  | {
      /** A project key, sealed to a member or under their account key. */
      readonly purpose: 'project-key';
      readonly userId: string;
      readonly projectId: string;
      readonly keyEpoch: number;
    }
  | {
      /** A project envelope's version key under the project key. */
      readonly purpose: 'version-key';
      readonly projectId: string;
      readonly keyEpoch: number;
      readonly kind: (typeof PROJECT_ENVELOPE_KINDS)[number];
      /** Names the envelope, for example its document version. */
      readonly versionId: string;
    }
  | {
      /**
       * The project's dedupe secret, re-wrapped under each epoch's project
       * key so dedupe hashes survive key rotation.
       */
      readonly purpose: 'dedupe-secret';
      readonly projectId: string;
      readonly keyEpoch: number;
    }
  | {
      /** A share-link key under the project key. It never encrypts content. */
      readonly purpose: 'share-key';
      readonly projectId: string;
      readonly keyEpoch: number;
      readonly shareId: string;
    }
  | {
      /**
       * A share snapshot's version key under the share key, for link
       * visitors; members open the same key through its `version-key` wrap.
       */
      readonly purpose: 'share-version-key';
      readonly projectId: string;
      /** The snapshot header's key epoch, as its member wrap binds it. */
      readonly keyEpoch: number;
      readonly shareId: string;
      readonly versionId: string;
    }
  | {
      /**
       * A link visitor's comment's version key under the link's share key
       * (L08, plan decision 2). Members open it with the share key too.
       */
      readonly purpose: 'share-comment-key';
      readonly projectId: string;
      readonly shareId: string;
      /** The comment's id, which its envelope header names. */
      readonly versionId: string;
    }
  | {
      /**
       * An MLS epoch's rejoin PSK, `MLS-Exporter("openzcad rejoin psk",
       * project id, 32)`, under the user's current account key, so a device
       * that lost its MLS state can rejoin by external Commit.
       */
      readonly purpose: 'rejoin-psk';
      readonly userId: string;
      readonly projectId: string;
      /**
       * The key epoch of the MLS epoch the PSK was exported in: the
       * monotonic project-key generation (decision D10), group key epoch
       * base plus MLS epoch, not the MLS epoch itself. MLS epochs restart
       * at 0 after a group reset, so without it a server could present one
       * group generation's wrap as another's.
       */
      readonly keyEpoch: number;
    }
  | {
      /**
       * An earlier epoch's project key, under a later epoch's project key:
       * the previous keys a key archive carries.
       */
      readonly purpose: 'archived-project-key';
      readonly projectId: string;
      /** The key epoch of the archived key. */
      readonly archivedEpoch: number;
      /** The key epoch of the project key it is wrapped under. */
      readonly underEpoch: number;
    }
  | {
      /**
       * A replaced account key under its successor, so project keys and
       * rejoin PSKs wrapped under the old account key stay reachable after
       * a rotation. Each rotation writes one, so the newest account key
       * opens every older one by walking back; an older key opens none of
       * the newer ones.
       */
      readonly purpose: 'previous-account-key';
      readonly userId: string;
      /**
       * The identity generation the wrapped key belongs to. Key sequences
       * restart for each identity, so without it a server could present one
       * generation's wrap as another's.
       */
      readonly generation: number;
      /**
       * Which account key is wrapped: the device-list sequence, within its
       * identity's list, of the entry that first committed to it (0 for an
       * identity's first key; see `accountKeySequence`).
       */
      readonly keySequence: number;
    };

export type WrapPurpose = WrapContext['purpose'];

/**
 * The only contexts a key may be sealed to a public key under. Every unlock
 * method is a public-key target (ADR-024, Unlock and devices): the account
 * key is sealed to each certified device unlock key, recovery-key target and
 * passkey target, and to a device being approved; the identity key only to
 * the recovery-key and passkey targets (the context schema refuses any other
 * method); a project key to a member. The encryption private key, version,
 * share and dedupe keys and unlock-target keys are never sealed.
 */
export type SealContext =
  | Extract<WrapContext, { purpose: 'account-key' }>
  | Extract<WrapContext, { purpose: 'identity-key' }>
  | Extract<WrapContext, { purpose: 'project-key' }>;

/** Seal 2 carries account-scoped keys only. */
export type SealV2Context = Extract<
  WrapContext,
  { purpose: 'account-key' | 'identity-key' | 'identity-pq-key' }
>;

const SEAL_PURPOSES: readonly WrapPurpose[] = [
  'account-key',
  'identity-key',
  'project-key'
];

/** Purposes only Seal 2 carries: never Seal 1, never a symmetric wrap. */
const SEAL_V2_ONLY_PURPOSES: readonly WrapPurpose[] = ['identity-pq-key'];
const SEAL_V2_PURPOSES: readonly WrapPurpose[] = [
  'account-key',
  'identity-key',
  ...SEAL_V2_ONLY_PURPOSES
];

/** @internal Seal 1's purposes. */
export function checkSealContext(context: WrapContext): void {
  if (SEAL_V2_ONLY_PURPOSES.includes(context?.purpose)) {
    throw new E2eeError(
      'invalid-argument',
      `An ${context.purpose} is sealed only with Seal 2`
    );
  }
  if (!SEAL_PURPOSES.includes(context?.purpose)) {
    throw new E2eeError(
      'invalid-argument',
      'Only an account key, an identity key or a project key may be sealed'
    );
  }
}

/** @internal Seal 2's purposes (`seal-v2.ts`). */
export function checkSealV2Context(context: WrapContext): void {
  if (!SEAL_V2_PURPOSES.includes(context?.purpose)) {
    throw new E2eeError(
      'invalid-argument',
      'Only an account key, an identity key or an identity PQ key may use Seal 2'
    );
  }
}

/** Refuses a seal-only purpose in a symmetric wrap. */
function checkWrapContext(context: WrapContext): void {
  if (SEAL_V2_ONLY_PURPOSES.includes(context.purpose)) {
    throw new E2eeError(
      'invalid-argument',
      `An ${context.purpose} is only ever sealed, never wrapped`
    );
  }
}

/**
 * `string`: 1..256 UTF-8 bytes; `uint`: a u32; `hash`: 64 lowercase hex
 * digits (a SHA-256 hash), encoded as a string; `{ exactly }`: that u32;
 * an array: one of its strings.
 */
type FieldRule =
  'string' | 'uint' | 'hash' | { readonly exactly: number } | readonly string[];

const CONTEXT_FIELDS: Record<WrapPurpose, Record<string, FieldRule>> = {
  'account-key': {
    userId: 'string',
    method: UNLOCK_METHODS,
    unlockId: 'string'
  },
  'identity-key': {
    userId: 'string',
    method: IDENTITY_UNLOCK_METHODS,
    unlockId: 'string'
  },
  'encryption-private-key': { userId: 'string', keyId: 'string' },
  'identity-pq-key': {
    userId: 'string',
    method: IDENTITY_UNLOCK_METHODS,
    unlockId: 'string'
  },
  'unlock-target-key': {
    userId: 'string',
    method: IDENTITY_UNLOCK_METHODS,
    unlockId: 'string',
    identityKeyHash: 'string'
  },
  'project-key': { userId: 'string', projectId: 'string', keyEpoch: 'uint' },
  'version-key': {
    projectId: 'string',
    keyEpoch: 'uint',
    kind: PROJECT_ENVELOPE_KINDS,
    versionId: 'string'
  },
  'share-key': { projectId: 'string', keyEpoch: 'uint', shareId: 'string' },
  'dedupe-secret': { projectId: 'string', keyEpoch: 'uint' },
  'share-version-key': {
    projectId: 'string',
    keyEpoch: 'uint',
    shareId: 'string',
    versionId: 'string'
  },
  'share-comment-key': {
    projectId: 'string',
    shareId: 'string',
    versionId: 'string'
  },
  'rejoin-psk': { userId: 'string', projectId: 'string', keyEpoch: 'uint' },
  'archived-project-key': {
    projectId: 'string',
    archivedEpoch: 'uint',
    underEpoch: 'uint'
  },
  'previous-account-key': {
    userId: 'string',
    generation: 'uint',
    keySequence: 'uint'
  }
};

/**
 * Later versions of a purpose's context, chosen by its `version` field: a
 * context without one is version 1, encoded exactly as before.
 */
const VERSIONED_CONTEXT_FIELDS: Partial<
  Record<WrapPurpose, Record<string, FieldRule>>
> = {
  'unlock-target-key': {
    version: { exactly: 2 },
    userId: 'string',
    method: IDENTITY_UNLOCK_METHODS,
    unlockId: 'string',
    identityKeyHash: 'hash',
    identityMlDsaKeyHash: 'hash',
    floorEntryHash: 'hash'
  }
};

/** @internal Whether a context is `unlock-target-key` version 2. */
export function isUnlockTargetKeyV2(context: WrapContext): boolean {
  return (
    context?.purpose === 'unlock-target-key' &&
    Object.hasOwn(context, 'version')
  );
}

const MAX_CONTEXT_STRING = 256;
const HEX_HASH = /^[0-9a-f]{64}$/;

/**
 * Canonical bytes of a context: fields sorted by name, each as
 * `u8 name length, name, u8 type (1 string, 2 uint), value` where a string
 * is `u16 length, UTF-8` and a uint is a u64.
 */
export function encodeWrapContext(context: WrapContext): Bytes {
  const purpose = (context as { purpose?: unknown } | null)?.purpose;
  const known =
    typeof purpose === 'string' && Object.hasOwn(CONTEXT_FIELDS, purpose);
  if (!known) throw new E2eeError('invalid-argument', 'Unknown wrap purpose');
  const record = context as unknown as Record<string, unknown>;
  const versioned = Object.hasOwn(record, 'version')
    ? VERSIONED_CONTEXT_FIELDS[purpose as WrapPurpose]
    : undefined;
  const fields = versioned ?? CONTEXT_FIELDS[purpose as WrapPurpose];
  const names = Object.keys(record).sort();
  const expected = ['purpose', ...Object.keys(fields)].sort();
  if (
    names.length !== expected.length ||
    names.some((name, i) => name !== expected[i])
  ) {
    throw new E2eeError(
      'invalid-argument',
      `A ${context.purpose} context has exactly: ${expected.join(', ')}`
    );
  }
  const writer = new ByteWriter();
  for (const name of names) {
    const value = record[name];
    const rule = name === 'purpose' ? 'string' : fields[name]!;
    writer.u8(name.length).bytes(utf8(name));
    if (rule === 'uint' || (typeof rule === 'object' && 'exactly' in rule)) {
      if (!isUint(value, 0xffffffff)) {
        throw new E2eeError('invalid-argument', `${name} must be a u32`);
      }
      if (rule !== 'uint' && value !== rule.exactly) {
        throw new E2eeError(
          'invalid-argument',
          `A ${context.purpose} context's ${name} must be ${rule.exactly}`
        );
      }
      writer.u8(2).u64(value);
      continue;
    }
    const text = typeof value === 'string' ? utf8(value) : null;
    if (
      text === null ||
      text.byteLength === 0 ||
      text.byteLength > MAX_CONTEXT_STRING ||
      (Array.isArray(rule) && !rule.includes(value)) ||
      (rule === 'hash' && !HEX_HASH.test(value as string))
    ) {
      throw new E2eeError(
        'invalid-argument',
        `${name} is not a valid ${context.purpose} field`
      );
    }
    writer.u8(1).u16(text.byteLength).bytes(text);
  }
  // An archive only ever carries older keys forward under a newer one.
  if (
    context.purpose === 'archived-project-key' &&
    context.archivedEpoch >= context.underEpoch
  ) {
    throw new E2eeError(
      'invalid-argument',
      'An archived project key is wrapped under a later epoch'
    );
  }
  return writer.finish();
}

/** @internal */
export const MAX_PRIVATE_KEY_BYTES = 4096;

/**
 * The 64-byte ML-KEM-768 seed an `unlock-target-key` version 2 wrap
 * carries before its PKCS #8 key; `ML_KEM_768_SEED_BYTES`, repeated here so
 * this module never imports the ML-KEM implementation.
 */
const UNLOCK_TARGET_V2_SEED_BYTES = 64;

/**
 * Smallest and largest secret a purpose wraps: a PKCS#8 key (after a
 * 64-byte ML-KEM seed for `unlock-target-key` version 2) or 32 bytes (a
 * symmetric key, or the ML-DSA-65 seed of `identity-pq-key`).
 */
function secretBounds(context: WrapContext): [min: number, max: number] {
  if (isUnlockTargetKeyV2(context)) {
    return [UNLOCK_TARGET_V2_SEED_BYTES + 1, MAX_PRIVATE_KEY_BYTES];
  }
  return PRIVATE_KEY_PURPOSES.includes(context.purpose)
    ? [1, MAX_PRIVATE_KEY_BYTES]
    : [KEY_BYTES, KEY_BYTES];
}

/** @internal */
export function checkSecretLength(
  secret: Uint8Array,
  context: WrapContext
): void {
  const [min, max] = secretBounds(context);
  if (secret.byteLength < min || secret.byteLength > max) {
    throw new E2eeError(
      'invalid-argument',
      min === max
        ? 'Wrapped keys must be 32 bytes'
        : `Private key bytes must be ${min}..${MAX_PRIVATE_KEY_BYTES} bytes`
    );
  }
}

/**
 * Refuses a GCM record whose ciphertext cannot hold a secret of this
 * purpose before WebCrypto decrypts it, so an oversized record from the
 * server costs nothing to reject.
 */
export function checkCiphertextLength(
  length: number,
  context: WrapContext,
  what: string
): void {
  const [min, max] = secretBounds(context);
  if (length < GCM_TAG_BYTES + min) {
    throw new E2eeError('malformed', `${what} is truncated`);
  }
  if (length > GCM_TAG_BYTES + max) {
    throw new E2eeError(
      'malformed',
      `${what} is longer than any ${context.purpose} secret`
    );
  }
}

async function gcmKek(
  kek: KeyMaterial,
  purpose: WrapPurpose,
  p: Primitives
): Promise<CryptoKey> {
  return deriveAesGcmKey(
    await hkdfBaseKey(kek, 'Wrapping key', p),
    new Uint8Array(),
    label(`v1 wrap ${purpose}`),
    p
  );
}

async function kwKek(
  kek: KeyMaterial,
  context: WrapContext,
  encodedContext: Uint8Array,
  p: Primitives
): Promise<CryptoKey> {
  return p.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: concatBytes(label(`v1 kw ${context.purpose}`), encodedContext)
    },
    await hkdfBaseKey(kek, 'Wrapping key', p),
    { name: 'AES-KW', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  );
}

/**
 * Copies of a parent key and a context, taken before the first await: a
 * caller that clears its key buffer or edits the context while a call is
 * pending must not get a wrap made from something else.
 */
function snapshotKek(kek: KeyMaterial): KeyMaterial {
  // Raw parent keys are 32 bytes; any other is passed through for the KEK
  // derivation to refuse, never copied.
  return kek instanceof Uint8Array && kek.byteLength === KEY_BYTES
    ? copyBytes(kek)
    : kek;
}

/** Largest wrapped or sealed record any purpose produces. */
const MAX_WRAP_RECORD_BYTES =
  1 + GCM_IV_BYTES + GCM_TAG_BYTES + MAX_PRIVATE_KEY_BYTES;
/** @internal */
export const MAX_SEAL_RECORD_BYTES =
  1 +
  P256_PUBLIC_KEY_BYTES +
  GCM_IV_BYTES +
  GCM_TAG_BYTES +
  MAX_PRIVATE_KEY_BYTES;

/** @internal */
export function snapshotContext<C extends WrapContext>(context: C): C {
  return context !== null && typeof context === 'object'
    ? { ...context }
    : context;
}

/** @internal Tests inject the IV source; production uses `wrapKey`. */
export async function wrapKeyWith(
  kek: KeyMaterial,
  secret: Uint8Array,
  context: WrapContext,
  random: RandomSource,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  kek = snapshotKek(kek);
  context = snapshotContext(context);
  const encodedContext = encodeWrapContext(context);
  checkWrapContext(context);
  // This call's own copy of the secret, wiped however it ends.
  secret = snapshotBytes(secret, 'Secret', MAX_PRIVATE_KEY_BYTES);
  try {
    checkSecretLength(secret, context);
    if (!isPrivateKeyPurpose(context.purpose)) {
      const toWrap = await p.subtle.importKey(
        'raw',
        asBytes(secret),
        'AES-GCM',
        true,
        ['encrypt']
      );
      const wrapped = await p.subtle.wrapKey(
        'raw',
        toWrap,
        await kwKek(kek, context, encodedContext, p),
        'AES-KW'
      );
      return concatBytes(
        Uint8Array.of(WRAP_VERSION_KW),
        new Uint8Array(wrapped)
      );
    }
    const iv = random(GCM_IV_BYTES);
    const version = Uint8Array.of(WRAP_VERSION_GCM);
    const ciphertext = await aesGcmEncrypt(
      await gcmKek(kek, context.purpose, p),
      iv,
      concatBytes(version, encodedContext),
      secret,
      p
    );
    return concatBytes(version, iv, ciphertext);
  } finally {
    secret.fill(0);
  }
}

/**
 * Wraps a key under a long-lived parent secret: a version or share key
 * under the project key, a share snapshot's version key under the share
 * key, a project key or the encryption private key under the account key,
 * the account key under an unlock secret, or the identity key under the
 * recovery key or a passkey. Project data adds a rejoin PSK and a replaced
 * account key under the account key, and an earlier epoch's project key
 * under a later one.
 *
 * Symmetric keys use AES-KW (`u8 2 | 40 bytes`), which takes no nonce; the
 * context is bound by deriving the KEK from it. Private keys use AES-GCM
 * with a fresh random IV (`u8 1 | 12-byte IV | ciphertext+tag`) and the
 * context in the AAD. Each purpose derives its own KEK.
 */
export async function wrapKey(
  kek: KeyMaterial,
  secret: Uint8Array,
  context: WrapContext,
  options?: GuardOptions
): Promise<Bytes> {
  return wrapKeyWith(kek, secret, context, systemRandom, options);
}

/** @internal */
export function readVersion(
  bytes: Uint8Array,
  expected: number,
  what: string
): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new E2eeError('malformed', `${what} is empty`);
  }
  if (bytes[0] !== expected) {
    throw new E2eeError(
      'unsupported-version',
      `${what} version ${bytes[0]} is not supported`
    );
  }
}

/**
 * Options of `unwrapKey`: the caller's operation guard (`GuardOptions`),
 * checked as the unwrap starts and around every primitive it runs, so an
 * operation that ends meanwhile derives, unwraps and decrypts nothing more.
 */
export type UnwrapKeyOptions = GuardOptions;

/** A known wrap format used for the wrong purpose is malformed, not new. */
function readWrapVersion(bytes: Uint8Array, expected: number): void {
  const other =
    expected === WRAP_VERSION_KW ? WRAP_VERSION_GCM : WRAP_VERSION_KW;
  if (bytes instanceof Uint8Array && bytes[0] === other) {
    throw new E2eeError(
      'malformed',
      'Wrapped key uses the other wrap format for this purpose'
    );
  }
  readVersion(bytes, expected, 'Wrapped key');
}

const KW_WRAPPED_BYTES = 1 + KEY_BYTES + 8;

export async function unwrapKey(
  kek: KeyMaterial,
  wrapped: Uint8Array,
  context: WrapContext,
  options: UnwrapKeyOptions = {}
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  const own = snapshotKek(kek);
  try {
    return await unwrapWithOwnKek(own, wrapped, context, p);
  } finally {
    // The raw parent key's copy is this call's own: wiped however it ends,
    // a stop by the guard included.
    if (own !== kek && own instanceof Uint8Array) own.fill(0);
  }
}

async function unwrapWithOwnKek(
  kek: KeyMaterial,
  wrapped: Uint8Array,
  context: WrapContext,
  p: Primitives
): Promise<Bytes> {
  context = snapshotContext(context);
  const encodedContext = encodeWrapContext(context);
  checkWrapContext(context);
  wrapped = snapshotBytes(
    wrapped,
    'Wrapped key',
    MAX_WRAP_RECORD_BYTES,
    'malformed'
  );
  if (!isPrivateKeyPurpose(context.purpose)) {
    readWrapVersion(wrapped, WRAP_VERSION_KW);
    if (wrapped.byteLength !== KW_WRAPPED_BYTES) {
      throw new E2eeError('malformed', 'An AES-KW wrap is 41 bytes');
    }
    const kwKey = await kwKek(kek, context, encodedContext, p);
    let key: CryptoKey;
    try {
      key = await p.subtle.unwrapKey(
        'raw',
        asBytes(wrapped.subarray(1)),
        kwKey,
        'AES-KW',
        'AES-GCM',
        true,
        ['encrypt']
      );
    } catch (cause) {
      if (isOperationStop(cause)) throw cause;
      throw new E2eeError(
        'authentication-failed',
        'Wrapped key failed authentication: wrong key, wrong context or altered bytes',
        { cause }
      );
    }
    // Not every engine enforces RFC 3394's integrity check: Playwright's
    // Windows WebKit build returns a zeroed key for a wrong KEK or a
    // tampered wrap instead of throwing. AES-KW is deterministic, so wrap
    // the result again under the same KEK and require the exact input.
    let rewrapped: Bytes;
    try {
      rewrapped = new Uint8Array(
        await p.subtle.wrapKey('raw', key, kwKey, 'AES-KW')
      );
    } catch (cause) {
      if (isOperationStop(cause)) throw cause;
      throw new E2eeError(
        'authentication-failed',
        'Wrapped key failed authentication: wrong key, wrong context or altered bytes',
        { cause }
      );
    }
    if (!equalBytes(rewrapped, wrapped.subarray(1))) {
      throw new E2eeError(
        'authentication-failed',
        'Wrapped key failed authentication: wrong key, wrong context or altered bytes'
      );
    }
    return new Uint8Array(await p.subtle.exportKey('raw', key));
  }
  readWrapVersion(wrapped, WRAP_VERSION_GCM);
  const reader = new ByteReader(wrapped, 'Wrapped key');
  const version = reader.bytes(1);
  const iv = reader.bytes(GCM_IV_BYTES);
  checkCiphertextLength(reader.remaining, context, 'Wrapped key');
  const gcmKey = await gcmKek(kek, context.purpose, p);
  const secret = await aesGcmDecrypt(
    gcmKey,
    iv,
    concatBytes(version, encodedContext),
    reader.bytes(reader.remaining),
    'Wrapped key',
    p
  );
  checkSecretLength(secret, context);
  return secret;
}

export interface ShareSnapshotKeyContext {
  readonly projectId: string;
  readonly keyEpoch: number;
  readonly shareId: string;
  readonly versionId: string;
}

export interface ShareSnapshotKeyWraps {
  /** Under the project key (`version-key`), for members. */
  readonly forMembers: Bytes;
  /** Under the share key (`share-version-key`), for link visitors. */
  readonly forLinkVisitors: Bytes;
}

/**
 * Wraps a share snapshot's fresh version key twice with AES-KW: under the
 * project key for members and under the share key for link visitors. The
 * share key itself never encrypts content.
 */
export async function wrapShareSnapshotKey(
  projectKey: KeyMaterial,
  shareKey: KeyMaterial,
  versionKey: Uint8Array,
  context: ShareSnapshotKeyContext
): Promise<ShareSnapshotKeyWraps> {
  // One copy of every input for both wraps, so members and link visitors
  // open the same key under the context the call began with.
  versionKey = snapshotBytes(versionKey, 'Version key', KEY_BYTES);
  projectKey = snapshotKek(projectKey);
  shareKey = snapshotKek(shareKey);
  context = { ...context };
  const forMembers = await wrapKey(projectKey, versionKey, {
    purpose: 'version-key',
    projectId: context.projectId,
    keyEpoch: context.keyEpoch,
    kind: 'share-snapshot',
    versionId: context.versionId
  });
  const forLinkVisitors = await wrapKey(shareKey, versionKey, {
    purpose: 'share-version-key',
    projectId: context.projectId,
    keyEpoch: context.keyEpoch,
    shareId: context.shareId,
    versionId: context.versionId
  });
  return { forMembers, forLinkVisitors };
}

async function sealKek(
  privateKey: AgreementPrivateKey,
  peer: { readonly key: CryptoKey; readonly raw: Bytes },
  ephemeralRaw: Uint8Array,
  recipientRaw: Uint8Array,
  purpose: WrapPurpose,
  p: Primitives
): Promise<CryptoKey> {
  const shared = await ecdhDeriveBits(privateKey, peer.key, peer.raw, p);
  try {
    return await deriveAesGcmKey(
      await importHkdfInput(shared, p),
      concatBytes(ephemeralRaw, recipientRaw),
      label(`v1 seal ${purpose}`),
      p
    );
  } finally {
    shared.fill(0);
  }
}

/** @internal Tests inject the ephemeral pair and IV; production uses `sealKey`. */
export async function sealKeyWith(
  recipientPublicKey: Uint8Array | CryptoKey,
  secret: Uint8Array,
  context: SealContext,
  ephemeral: CryptoKeyPair,
  random: RandomSource,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  context = snapshotContext(context);
  const aadContext = encodeWrapContext(context);
  checkSealContext(context);
  // This call's own copy of the secret, wiped however it ends.
  secret = snapshotBytes(secret, 'Secret', MAX_PRIVATE_KEY_BYTES);
  try {
    checkSecretLength(secret, context);
    const recipient = await toEncryptionPublicKey(recipientPublicKey, p);
    const ephemeralRaw = await exportPublicKey(ephemeral.publicKey, p);
    const version = Uint8Array.of(SEAL_VERSION_1);
    const iv = random(GCM_IV_BYTES);
    const ciphertext = await aesGcmEncrypt(
      await sealKek(
        ephemeral.privateKey,
        recipient,
        ephemeralRaw,
        recipient.raw,
        context.purpose,
        p
      ),
      iv,
      concatBytes(version, ephemeralRaw, aadContext),
      secret,
      p
    );
    return concatBytes(version, ephemeralRaw, iv, ciphertext);
  } finally {
    secret.fill(0);
  }
}

/**
 * Seals a key to someone's ECDH public key: a project key to a member, the
 * account key to a certified unlock target or a device being approved, or
 * the identity key to the recovery-key or a passkey target. Output: `u8
 * version, 65-byte ephemeral public key, 12-byte IV, ciphertext+tag`.
 */
export async function sealKey(
  recipientPublicKey: Uint8Array | CryptoKey,
  secret: Uint8Array,
  context: SealContext,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  context = snapshotContext(context);
  checkSealContext(context);
  // Copy caller bytes before the first await (see `snapshotBytes`).
  const recipient =
    recipientPublicKey instanceof Uint8Array
      ? snapshotBytes(
          recipientPublicKey,
          'Public key',
          P256_PUBLIC_KEY_BYTES,
          'malformed'
        )
      : recipientPublicKey;
  const secretBytes = snapshotBytes(secret, 'Secret', MAX_PRIVATE_KEY_BYTES);
  try {
    const ephemeral = await p.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits']
    );
    return await sealKeyWith(
      recipient,
      secretBytes,
      context,
      ephemeral,
      systemRandom,
      p
    );
  } finally {
    // Wiped even when the seal stops before it takes its own copy.
    secretBytes.fill(0);
  }
}

export interface SealRecipient {
  /** A `CryptoKey`, or a desktop device key the native host holds. */
  readonly privateKey: AgreementPrivateKey;
  /** Bound into the KDF, so a seal opens only for the key it named. */
  readonly publicKey: Uint8Array | CryptoKey;
}

export async function openSealedKey(
  recipient: SealRecipient,
  sealed: Uint8Array,
  context: SealContext,
  options?: GuardOptions
): Promise<Bytes> {
  const p = primitivesFor(options);
  p.check();
  context = snapshotContext(context);
  const aadContext = encodeWrapContext(context);
  checkSealContext(context);
  // The version comes before the size cap, so a later, larger format (Seal
  // 2) is `unsupported-version` at any length, not `malformed`.
  if (sealed instanceof Uint8Array && sealed.byteLength > 0) {
    readVersion(sealed, SEAL_VERSION_1, 'Sealed key');
  }
  sealed = snapshotBytes(
    sealed,
    'Sealed key',
    MAX_SEAL_RECORD_BYTES,
    'malformed'
  );
  readVersion(sealed, SEAL_VERSION_1, 'Sealed key');
  const reader = new ByteReader(sealed, 'Sealed key');
  const version = reader.bytes(1);
  const ephemeralRaw = reader.bytes(P256_PUBLIC_KEY_BYTES);
  const iv = reader.bytes(GCM_IV_BYTES);
  checkCiphertextLength(reader.remaining, context, 'Sealed key');
  // Read the recipient once: the object may change while keys import.
  const privateKey = recipient?.privateKey;
  const publicKey = recipient?.publicKey;
  if (!isAgreementPrivateKey(privateKey)) {
    throw new E2eeError(
      'invalid-argument',
      'Expected a P-256 ECDH private key'
    );
  }
  // Both start now, so each copies its raw bytes before anything is awaited.
  const [ephemeral, own] = await Promise.all([
    toEncryptionPublicKey(ephemeralRaw, p),
    toEncryptionPublicKey(publicKey, p)
  ]);
  let kek: CryptoKey;
  try {
    kek = await sealKek(
      privateKey,
      ephemeral,
      ephemeralRaw,
      own.raw,
      context.purpose,
      p
    );
  } catch (cause) {
    if (isOperationStop(cause)) throw cause;
    throw new E2eeError(
      'invalid-argument',
      'Recipient private key cannot derive ECDH secrets',
      {
        cause
      }
    );
  }
  const secret = await aesGcmDecrypt(
    kek,
    iv,
    concatBytes(version, ephemeralRaw, aadContext),
    reader.bytes(reader.remaining),
    'Sealed key',
    p
  );
  checkSecretLength(secret, context);
  return secret;
}
