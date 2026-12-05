/**
 * The live agent bridge's channel (roadmap L21, slice B2): an end-to-end
 * encrypted pipe between the local MCP shim (`openzcad-mcp --live`) and
 * the app tab, relayed by a server that sees only ciphertext. The
 * protocol is specified in `docs/plans/l21-agent-channel-protocol.md`.
 *
 * Three handshake messages (shim `hello`, tab `reply`, shim `finish`)
 * run a hybrid ephemeral ECDH P-256 + ML-KEM-768 exchange, combined as
 * Seal 2 combines them (L20), whose key schedule also mixes in a 256-bit
 * pairing secret the server never sees and the hash of the transcript.
 * Each side proves it holds the same keys before the other accepts it.
 * Frames then use direction-separated AES-256-GCM keys with strict
 * sequence numbers; any refusal ends the session.
 *
 * Built only from WebCrypto (P-256, HKDF-SHA256, AES-256-GCM, SHA-256) and
 * the package's ML-KEM-768, so it runs in browsers and in Node. Every key
 * lives in memory: AES keys are non-extractable `CryptoKey`s, secret bytes
 * are wiped once used, and no object here serializes key material.
 */

import {
  ByteReader,
  ByteWriter,
  concatBytes,
  copyBytes,
  equalBytes,
  fromBase64Url,
  label,
  snapshotBytes,
  toBase64Url,
  type Bytes
} from './bytes';
import { formatComparisonCode } from './codes';
import { E2eeError, isE2eeError, type E2eeErrorCode } from './errors';
import { ecdhDeriveBits } from './external-keys';
import {
  P256_PUBLIC_KEY_BYTES,
  exportPublicKey,
  generateEncryptionKeyPair,
  importEncryptionPublicKey,
  isP256Key
} from './keys';
import {
  ML_KEM_768_CIPHERTEXT_BYTES,
  ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  ML_KEM_768_SEED_BYTES,
  isCanonicalMlKem768PublicKey,
  mlKem768
} from './ml-kem';
import {
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  aesGcmDecrypt,
  aesGcmEncrypt,
  deriveAesGcmKey,
  importHkdfInput,
  isOperationStop,
  sha256,
  subtle,
  systemRandom,
  type RandomSource
} from './primitives';

// --- Constants ---------------------------------------------------------------

/** The protocol version every handshake message and frame starts with. */
export const AGENT_CHANNEL_VERSION = 1;
/** The pairing secret carried in the connect link's fragment. */
export const AGENT_CHANNEL_SECRET_BYTES = 32;
/** The relay slot id carried beside it. */
export const AGENT_CHANNEL_SLOT_ID_BYTES = 16;
/** The largest payload one frame carries: 4 MiB. */
export const AGENT_CHANNEL_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

const TYPE_HELLO = 0x01;
const TYPE_REPLY = 0x02;
const TYPE_FINISH = 0x03;
const TYPE_DATA = 0x10;
const TYPE_CLOSE = 0x11;

const ROLE_BYTE = { shim: 0x01, tab: 0x02 } as const;

/** version ‖ type ‖ role, at the start of every message. */
const PREFIX_BYTES = 3;
const CONFIRM_BYTES = 32;
const HELLO_BYTES =
  PREFIX_BYTES + P256_PUBLIC_KEY_BYTES + ML_KEM_768_PUBLIC_KEY_BYTES;
const REPLY_BODY_BYTES =
  PREFIX_BYTES + P256_PUBLIC_KEY_BYTES + ML_KEM_768_CIPHERTEXT_BYTES;
const REPLY_BYTES = REPLY_BODY_BYTES + CONFIRM_BYTES;
const FINISH_BYTES = PREFIX_BYTES + CONFIRM_BYTES;
/** version ‖ type ‖ role ‖ u64 sequence number. */
const FRAME_HEADER_BYTES = PREFIX_BYTES + 8;

/** The longest frame on the wire: header, the largest payload and the tag. */
export const AGENT_CHANNEL_MAX_FRAME_BYTES =
  FRAME_HEADER_BYTES + AGENT_CHANNEL_MAX_PAYLOAD_BYTES + GCM_TAG_BYTES;

const LABEL_TRANSCRIPT = label('v1 agent channel transcript');
const LABEL_COMPARISON = label('v1 agent channel comparison');
const LABEL_FRAME = label('v1 agent channel frame');
const LABEL_FALLBACK_SECRET = label('v1 agent channel fallback secret');

const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;

// --- Errors ------------------------------------------------------------------

/**
 * Why the channel refused a message. Every refusal of a received message
 * ends the session; see the protocol specification for each.
 */
export type AgentChannelRefusal =
  /** Wrong length or layout. */
  | 'malformed'
  /** A version byte this build does not speak. */
  | 'unsupported-version'
  /** A message type that does not belong at this point of the protocol. */
  | 'unexpected-message'
  /** A message that claims to come from the receiver's own role. */
  | 'wrong-role'
  /** Key confirmation failed: another pairing secret, slot or transcript. */
  | 'pairing-failed'
  /** A frame that does not decrypt under the session key: altered bytes. */
  | 'tampered'
  /** A sequence number already received. */
  | 'replayed'
  /** A sequence number ahead of the next one expected: a frame is missing. */
  | 'reordered'
  /** Larger than `AGENT_CHANNEL_MAX_PAYLOAD_BYTES` allows. */
  | 'oversized'
  /** The transport ended without the peer's authenticated close frame. */
  | 'truncated'
  /** The session or handshake already ended. */
  | 'closed';

const REFUSAL_CODES: Readonly<Record<AgentChannelRefusal, E2eeErrorCode>> = {
  malformed: 'malformed',
  'unsupported-version': 'unsupported-version',
  'unexpected-message': 'context-mismatch',
  'wrong-role': 'context-mismatch',
  'pairing-failed': 'authentication-failed',
  tampered: 'authentication-failed',
  replayed: 'context-mismatch',
  reordered: 'context-mismatch',
  oversized: 'limit-exceeded',
  truncated: 'aborted',
  closed: 'aborted'
};

/**
 * A refused channel message: an `E2eeError` (its `code` is the closest
 * generic code) with the channel's own `refusal`.
 */
export class AgentChannelError extends E2eeError {
  readonly refusal: AgentChannelRefusal;

  constructor(
    refusal: AgentChannelRefusal,
    message: string,
    options?: ErrorOptions
  ) {
    super(REFUSAL_CODES[refusal], message, options);
    this.refusal = refusal;
  }
}

export function isAgentChannelError(
  error: unknown,
  refusal?: AgentChannelRefusal
): error is AgentChannelError {
  return (
    error instanceof AgentChannelError &&
    (refusal === undefined || error.refusal === refusal)
  );
}

function refuse(
  refusal: AgentChannelRefusal,
  message: string,
  cause?: unknown
): never {
  throw new AgentChannelError(
    refusal,
    message,
    cause === undefined ? undefined : { cause }
  );
}

/**
 * A helper's `malformed` (a public key that is not a point, say) becomes
 * the channel's own refusal; anything else passes through unchanged.
 */
function asChannelError(error: unknown): unknown {
  if (error instanceof AgentChannelError || isOperationStop(error)) {
    return error;
  }
  if (isE2eeError(error, 'malformed')) {
    return new AgentChannelError('malformed', error.message, { cause: error });
  }
  return error;
}

// --- Pairing -----------------------------------------------------------------

export type AgentChannelRole = keyof typeof ROLE_BYTE;

/**
 * What the shim hands the tab out of band (the connect link's fragment):
 * the relay slot and the pairing secret. The relay learns the slot id from
 * the shim and the tab, never the secret.
 */
export interface AgentChannelPairing {
  /** 16 random bytes naming the relay slot. */
  readonly slotId: Uint8Array;
  /** 32 random bytes; the server must never see them. */
  readonly secret: Uint8Array;
}

/** A fresh slot id and pairing secret, for the shim. */
export function generateAgentChannelPairing(): AgentChannelPairing {
  return {
    slotId: systemRandom(AGENT_CHANNEL_SLOT_ID_BYTES),
    secret: systemRandom(AGENT_CHANNEL_SECRET_BYTES)
  };
}

/**
 * The pairing for the fallback connect-code path, derived from the slot id
 * alone: `secret = SHA-256(L("v1 agent channel fallback secret") ‖ slot)`.
 *
 * On that path the user carries a short connect code (the slot id) from
 * the agent's chat to the app, so the code passes through the agent's model
 * provider anyway; a secret beside it would not stay secret. The derived
 * secret is public, and key confirmation then proves nothing about who the
 * peer is: **only the comparison code authenticates such a session**, and
 * each end must hold all tool traffic until the user has confirmed the code
 * on that end (protocol note, "Fallback pairing"). It differs from every
 * random pairing's secret, so a fallback session never verifies against a
 * connect link's handshake on the same slot.
 */
export async function deriveAgentChannelFallbackPairing(
  slotId: Uint8Array
): Promise<AgentChannelPairing> {
  const slot = snapshotBytes(slotId, 'Slot id', AGENT_CHANNEL_SLOT_ID_BYTES);
  if (slot.byteLength !== AGENT_CHANNEL_SLOT_ID_BYTES) {
    throw new E2eeError(
      'invalid-argument',
      `A slot id is ${AGENT_CHANNEL_SLOT_ID_BYTES} bytes`
    );
  }
  return {
    slotId: slot,
    secret: await sha256(concatBytes(LABEL_FALLBACK_SECRET, slot))
  };
}

const SLOT_TEXT = Math.ceil((AGENT_CHANNEL_SLOT_ID_BYTES * 4) / 3);
const SECRET_TEXT = Math.ceil((AGENT_CHANNEL_SECRET_BYTES * 4) / 3);

/**
 * The connect link's fragment: `<slot>.<secret>`, each unpadded base64url.
 * Put it after the `#`, so browsers never send it to the server.
 */
export function formatAgentChannelFragment(
  pairing: AgentChannelPairing
): string {
  const { slotId, secret } = snapshotPairing(pairing);
  try {
    return `${toBase64Url(slotId)}.${toBase64Url(secret)}`;
  } finally {
    secret.fill(0);
  }
}

/**
 * Reads a connect link's fragment (with or without its `#`). Only the
 * canonical encoding is accepted, so one pairing has one text form.
 */
export function parseAgentChannelFragment(
  fragment: string
): AgentChannelPairing {
  if (typeof fragment !== 'string') {
    throw new E2eeError('invalid-argument', 'A fragment is a string');
  }
  const text = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (text.length !== SLOT_TEXT + 1 + SECRET_TEXT || text[SLOT_TEXT] !== '.') {
    refuse('malformed', 'Not an agent connect fragment');
  }
  const slotText = text.slice(0, SLOT_TEXT);
  const secretText = text.slice(SLOT_TEXT + 1);
  let slotId: Bytes;
  let secret: Bytes;
  try {
    slotId = fromBase64Url(slotText, AGENT_CHANNEL_SLOT_ID_BYTES);
    secret = fromBase64Url(secretText, AGENT_CHANNEL_SECRET_BYTES);
  } catch (cause) {
    refuse('malformed', 'Not an agent connect fragment', cause);
  }
  if (
    toBase64Url(slotId) !== slotText ||
    toBase64Url(secret) !== secretText ||
    isAllZero(secret)
  ) {
    secret.fill(0);
    refuse('malformed', 'Not an agent connect fragment');
  }
  return { slotId, secret };
}

function isAllZero(bytes: Uint8Array): boolean {
  let any = 0;
  for (const byte of bytes) any |= byte;
  return any === 0;
}

/** Private copies of the caller's slot id and secret, both checked. */
function snapshotPairing(pairing: AgentChannelPairing): {
  slotId: Bytes;
  secret: Bytes;
} {
  const slotId = snapshotBytes(
    pairing?.slotId,
    'Slot id',
    AGENT_CHANNEL_SLOT_ID_BYTES
  );
  const secret = snapshotBytes(
    pairing?.secret,
    'Pairing secret',
    AGENT_CHANNEL_SECRET_BYTES
  );
  if (
    slotId.byteLength !== AGENT_CHANNEL_SLOT_ID_BYTES ||
    secret.byteLength !== AGENT_CHANNEL_SECRET_BYTES ||
    isAllZero(secret)
  ) {
    secret.fill(0);
    throw new E2eeError(
      'invalid-argument',
      `A pairing is a ${AGENT_CHANNEL_SLOT_ID_BYTES}-byte slot id and a nonzero ${AGENT_CHANNEL_SECRET_BYTES}-byte secret`
    );
  }
  return { slotId, secret };
}

// --- Messages ----------------------------------------------------------------

function prefix(type: number, role: AgentChannelRole): ByteWriter {
  return new ByteWriter()
    .u8(AGENT_CHANNEL_VERSION)
    .u8(type)
    .u8(ROLE_BYTE[role]);
}

/**
 * A private copy of a received handshake message, checked in this order:
 * version, type and sender role, then the exact length of that type (so a
 * newer version's message reads as `unsupported-version`).
 */
function readMessage(
  value: unknown,
  type: number,
  from: AgentChannelRole,
  length: number,
  what: string
): Bytes {
  if (!(value instanceof Uint8Array)) {
    throw new E2eeError('invalid-argument', `${what} must be a Uint8Array`);
  }
  checkPrefix(value, type, from, what);
  if (value.byteLength !== length) {
    refuse('malformed', `${what} has the wrong length`);
  }
  return copyBytes(value);
}

function checkPrefix(
  bytes: Uint8Array,
  type: number,
  from: AgentChannelRole,
  what: string
): void {
  if (bytes.byteLength < PREFIX_BYTES)
    refuse('malformed', `${what} is truncated`);
  if (bytes[0] !== AGENT_CHANNEL_VERSION) {
    refuse('unsupported-version', `${what} has version ${bytes[0]}`);
  }
  if (bytes[1] !== type) {
    refuse(
      'unexpected-message',
      `Expected ${what}, got message type ${bytes[1]}`
    );
  }
  if (bytes[2] !== ROLE_BYTE[from]) {
    refuse('wrong-role', `${what} must come from the ${from}`);
  }
}

// --- Key schedule ------------------------------------------------------------

interface DirectionKeys {
  readonly key: CryptoKey;
  readonly iv: Bytes;
}

interface ChannelKeys {
  readonly shimConfirm: Bytes;
  readonly tabConfirm: Bytes;
  readonly shimToTab: DirectionKeys;
  readonly tabToShim: DirectionKeys;
  readonly comparisonHash: Bytes;
}

/** `info` for one output: its label, then the transcript hash. */
function info(purpose: string, transcript: Uint8Array): Bytes {
  return concatBytes(label(`v1 agent channel ${purpose}`), transcript);
}

async function hkdfBits(
  base: CryptoKey,
  transcript: Uint8Array,
  purpose: string,
  bytes: number
): Promise<Bytes> {
  return new Uint8Array(
    await subtle().deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: copyBytes(transcript),
        info: info(purpose, transcript)
      },
      base,
      bytes * 8
    )
  );
}

/**
 * The key schedule: HKDF-SHA256 with IKM = ECDH secret ‖ ML-KEM secret ‖
 * pairing secret, salt = transcript hash and, for each output, info =
 * its label ‖ transcript hash. The transcript hash covers the slot id and
 * every byte of `hello` and of the reply before its confirmation tag.
 */
async function channelKeys(
  ecdhSecret: Uint8Array,
  mlKemSecret: Uint8Array,
  pairingSecret: Uint8Array,
  slotId: Uint8Array,
  hello: Uint8Array,
  replyBody: Uint8Array
): Promise<ChannelKeys> {
  const transcript = await sha256(
    concatBytes(LABEL_TRANSCRIPT, slotId, hello, replyBody)
  );
  const ikm = concatBytes(ecdhSecret, mlKemSecret, pairingSecret);
  let base: CryptoKey;
  try {
    base = await importHkdfInput(ikm);
  } finally {
    ikm.fill(0);
  }
  const [
    shimConfirm,
    tabConfirm,
    shimToTabKey,
    tabToShimKey,
    shimToTabIv,
    tabToShimIv,
    comparisonHash
  ] = await Promise.all([
    hkdfBits(base, transcript, 'shim confirm', CONFIRM_BYTES),
    hkdfBits(base, transcript, 'tab confirm', CONFIRM_BYTES),
    deriveAesGcmKey(base, transcript, info('shim to tab key', transcript)),
    deriveAesGcmKey(base, transcript, info('tab to shim key', transcript)),
    hkdfBits(base, transcript, 'shim to tab iv', GCM_IV_BYTES),
    hkdfBits(base, transcript, 'tab to shim iv', GCM_IV_BYTES),
    sha256(concatBytes(LABEL_COMPARISON, transcript))
  ]);
  return {
    shimConfirm,
    tabConfirm,
    shimToTab: { key: shimToTabKey, iv: shimToTabIv },
    tabToShim: { key: tabToShimKey, iv: tabToShimIv },
    comparisonHash
  };
}

function wipeKeys(keys: ChannelKeys | undefined): void {
  keys?.shimConfirm.fill(0);
  keys?.tabConfirm.fill(0);
}

async function importPeerEcdh(raw: Bytes): Promise<CryptoKey> {
  try {
    return await importEncryptionPublicKey(raw);
  } catch (error) {
    throw asChannelError(error);
  }
}

function checkEphemeral(ephemeral: CryptoKeyPair): void {
  if (
    !isP256Key(ephemeral?.privateKey, 'ECDH', 'private') ||
    !isP256Key(ephemeral?.publicKey, 'ECDH', 'public')
  ) {
    throw new E2eeError(
      'invalid-argument',
      'An ephemeral key is a P-256 ECDH key pair'
    );
  }
}

// --- Handshake: shim ---------------------------------------------------------

/** The shim's side of a handshake after `hello`. */
export interface AgentChannelShimHandshake {
  /**
   * Checks the tab's `reply` and its key confirmation, and returns the
   * `finish` message to send and the session. Once only: a second call,
   * or any call after a refusal, is refused as `closed`.
   */
  finish(reply: Uint8Array): Promise<{
    readonly finish: Bytes;
    readonly session: AgentChannelSession;
  }>;
}

export interface AgentChannelShimStart {
  /** The first handshake message, for the tab. */
  readonly hello: Bytes;
  readonly handshake: AgentChannelShimHandshake;
}

/**
 * @internal Tests inject the ephemeral ECDH pair and the randomness (the
 * 64-byte ML-KEM-768 seed); production uses `startAgentChannelShim`.
 */
export async function startAgentChannelShimWith(
  pairing: AgentChannelPairing,
  ephemeral: CryptoKeyPair,
  random: RandomSource
): Promise<AgentChannelShimStart> {
  checkEphemeral(ephemeral);
  const { slotId, secret } = snapshotPairing(pairing);
  let seed: Bytes | undefined;
  try {
    seed = copyBytes(random(ML_KEM_768_SEED_BYTES));
    if (seed.byteLength !== ML_KEM_768_SEED_BYTES) {
      throw new E2eeError('invalid-argument', 'The random source is broken');
    }
    const ecdhPublic = await exportPublicKey(ephemeral.publicKey);
    const { publicKey: mlKemPublic } = await mlKem768.keygen(seed);
    const hello = prefix(TYPE_HELLO, 'shim')
      .bytes(ecdhPublic)
      .bytes(mlKemPublic)
      .finish();
    const state = {
      slotId,
      secret,
      seed,
      privateKey: ephemeral.privateKey,
      hello: copyBytes(hello)
    };
    let used = false;
    return {
      hello,
      handshake: {
        async finish(reply) {
          if (used) refuse('closed', 'This handshake already ended');
          used = true;
          try {
            return await shimFinish(state, reply);
          } finally {
            state.seed.fill(0);
            state.secret.fill(0);
          }
        }
      }
    };
  } catch (error) {
    seed?.fill(0);
    secret.fill(0);
    throw error;
  }
}

/** Starts the shim's side: send `hello`, then `finish` with the reply. */
export async function startAgentChannelShim(
  pairing: AgentChannelPairing
): Promise<AgentChannelShimStart> {
  return startAgentChannelShimWith(
    pairing,
    await generateEncryptionKeyPair(false),
    systemRandom
  );
}

async function shimFinish(
  state: {
    readonly slotId: Bytes;
    readonly secret: Bytes;
    readonly seed: Bytes;
    readonly privateKey: CryptoKey;
    readonly hello: Bytes;
  },
  value: Uint8Array
): Promise<{ finish: Bytes; session: AgentChannelSession }> {
  const reply = readMessage(value, TYPE_REPLY, 'tab', REPLY_BYTES, 'Reply');
  const reader = new ByteReader(reply, 'Reply');
  reader.bytes(PREFIX_BYTES);
  const tabEcdh = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
  const ciphertext = copyBytes(reader.bytes(ML_KEM_768_CIPHERTEXT_BYTES));
  const confirm = copyBytes(reader.bytes(CONFIRM_BYTES));
  reader.end();
  const peer = await importPeerEcdh(tabEcdh);
  let ecdhSecret: Bytes | undefined;
  let mlKemSecret: Bytes | undefined;
  let keys: ChannelKeys | undefined;
  try {
    ecdhSecret = await ecdhDeriveBits(state.privateKey, peer, tabEcdh);
    // A ciphertext that does not decapsulate yields ML-KEM's implicit
    // rejection secret, so it fails the confirmation below.
    mlKemSecret = await mlKem768.decapsulate(ciphertext, state.seed);
    keys = await channelKeys(
      ecdhSecret,
      mlKemSecret,
      state.secret,
      state.slotId,
      state.hello,
      reply.subarray(0, REPLY_BODY_BYTES)
    );
    if (!equalBytes(keys.tabConfirm, confirm)) {
      refuse(
        'pairing-failed',
        'The tab did not confirm this pairing: another secret, slot or transcript'
      );
    }
    const finish = prefix(TYPE_FINISH, 'shim').bytes(keys.shimConfirm).finish();
    return { finish, session: new Session('shim', keys) };
  } finally {
    ecdhSecret?.fill(0);
    mlKemSecret?.fill(0);
    wipeKeys(keys);
  }
}

// --- Handshake: tab ----------------------------------------------------------

/** The tab's side of a handshake after its `reply`. */
export interface AgentChannelTabHandshake {
  /**
   * Checks the shim's `finish` (its key confirmation) and returns the
   * session. Once only: a second call, or any call after a refusal, is
   * refused as `closed`.
   */
  confirm(finish: Uint8Array): Promise<AgentChannelSession>;
}

export interface AgentChannelTabAccept {
  /** The second handshake message, for the shim. */
  readonly reply: Bytes;
  readonly handshake: AgentChannelTabHandshake;
}

/**
 * @internal Tests inject the ephemeral ECDH pair and the randomness (the
 * 32-byte ML-KEM-768 encapsulation randomness); production uses
 * `acceptAgentChannelTab`.
 */
export async function acceptAgentChannelTabWith(
  pairing: AgentChannelPairing,
  helloValue: Uint8Array,
  ephemeral: CryptoKeyPair,
  random: RandomSource
): Promise<AgentChannelTabAccept> {
  checkEphemeral(ephemeral);
  const hello = readMessage(
    helloValue,
    TYPE_HELLO,
    'shim',
    HELLO_BYTES,
    'Hello'
  );
  const reader = new ByteReader(hello, 'Hello');
  reader.bytes(PREFIX_BYTES);
  const shimEcdh = copyBytes(reader.bytes(P256_PUBLIC_KEY_BYTES));
  const mlKemPublic = copyBytes(reader.bytes(ML_KEM_768_PUBLIC_KEY_BYTES));
  reader.end();
  if (!isCanonicalMlKem768PublicKey(mlKemPublic)) {
    refuse('malformed', 'Hello carries an invalid ML-KEM-768 key');
  }
  const { slotId, secret } = snapshotPairing(pairing);
  let randomness: Bytes | undefined;
  let ecdhSecret: Bytes | undefined;
  let mlKemSecret: Bytes | undefined;
  let keys: ChannelKeys | undefined;
  try {
    randomness = copyBytes(random(ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES));
    if (randomness.byteLength !== ML_KEM_768_ENCAPSULATION_RANDOMNESS_BYTES) {
      throw new E2eeError('invalid-argument', 'The random source is broken');
    }
    const peer = await importPeerEcdh(shimEcdh);
    const tabEcdh = await exportPublicKey(ephemeral.publicKey);
    ecdhSecret = await ecdhDeriveBits(ephemeral.privateKey, peer, shimEcdh);
    const encapsulated = await mlKem768.encapsulate(mlKemPublic, randomness);
    mlKemSecret = encapsulated.sharedSecret;
    const replyBody = prefix(TYPE_REPLY, 'tab')
      .bytes(tabEcdh)
      .bytes(encapsulated.ciphertext)
      .finish();
    keys = await channelKeys(
      ecdhSecret,
      mlKemSecret,
      secret,
      slotId,
      hello,
      replyBody
    );
    const reply = concatBytes(replyBody, keys.tabConfirm);
    const accepted = keys;
    keys = undefined;
    let used = false;
    return {
      reply,
      handshake: {
        async confirm(value) {
          if (used) refuse('closed', 'This handshake already ended');
          used = true;
          try {
            const finish = readMessage(
              value,
              TYPE_FINISH,
              'shim',
              FINISH_BYTES,
              'Finish'
            );
            if (
              !equalBytes(finish.subarray(PREFIX_BYTES), accepted.shimConfirm)
            ) {
              refuse(
                'pairing-failed',
                'The shim did not confirm this pairing: another secret, slot or transcript'
              );
            }
            return new Session('tab', accepted);
          } finally {
            wipeKeys(accepted);
          }
        }
      }
    };
  } catch (error) {
    throw asChannelError(error);
  } finally {
    randomness?.fill(0);
    ecdhSecret?.fill(0);
    mlKemSecret?.fill(0);
    secret.fill(0);
    wipeKeys(keys);
  }
}

/** Answers a shim's `hello`: send `reply`, then `confirm` its `finish`. */
export async function acceptAgentChannelTab(
  pairing: AgentChannelPairing,
  hello: Uint8Array
): Promise<AgentChannelTabAccept> {
  return acceptAgentChannelTabWith(
    pairing,
    hello,
    await generateEncryptionKeyPair(false),
    systemRandom
  );
}

// --- Session -----------------------------------------------------------------

/** A received frame: a payload, or the peer's authenticated close. */
export type AgentChannelMessage =
  | { readonly kind: 'data'; readonly payload: Bytes }
  | { readonly kind: 'close' };

/**
 * An established channel. `seal` and `close` produce frames in call order
 * and `open` reads them in call order, so concurrent calls are safe. Any
 * refusal of a received frame ends the session for both directions.
 */
export interface AgentChannelSession {
  readonly role: AgentChannelRole;
  /**
   * The transcript-bound comparison code (40 digits): the same on both
   * ends only when both ran the handshake with each other. The fallback
   * pairing path has the user compare it.
   */
  readonly comparisonCode: string;
  /** The 32-byte hash behind `comparisonCode` (a fresh copy). */
  comparisonHash(): Bytes;
  /** True once a refusal, `transportEnded` or both closes ended it. */
  readonly ended: boolean;
  /**
   * Encrypts one payload (at most `AGENT_CHANNEL_MAX_PAYLOAD_BYTES`; a
   * larger one is refused as `oversized` and nothing is sent).
   */
  seal(payload: Uint8Array): Promise<Bytes>;
  /** The authenticated close frame; nothing can be sealed after it. */
  close(): Promise<Bytes>;
  /** Authenticates and decrypts the next frame from the peer. */
  open(frame: Uint8Array): Promise<AgentChannelMessage>;
  /**
   * Call when the transport closes. Sending stops at once (a seal in
   * flight is refused as `closed`). The check runs after every `open`
   * already called, and is refused as `truncated` (ending the session)
   * unless one of them was the peer's authenticated close.
   */
  transportEnded(): Promise<void>;
}

function frameIv(base: Bytes, sequence: number): Bytes {
  const iv = copyBytes(base);
  const counter = new ByteWriter().u64(sequence).finish();
  for (let i = 0; i < counter.byteLength; i += 1) {
    iv[GCM_IV_BYTES - counter.byteLength + i]! ^= counter[i]!;
  }
  return iv;
}

class Session implements AgentChannelSession {
  readonly role: AgentChannelRole;
  readonly comparisonCode: string;
  readonly #comparisonHash: Bytes;
  readonly #peer: AgentChannelRole;
  #send: DirectionKeys | null;
  #receive: DirectionKeys | null;
  #sendSequence = 0;
  #receiveSequence = 0;
  #sendClosed = false;
  #receiveClosed = false;
  #transportGone = false;
  #failure: AgentChannelError | null = null;
  #sendQueue: Promise<unknown> = Promise.resolve();
  #receiveQueue: Promise<unknown> = Promise.resolve();

  constructor(role: AgentChannelRole, keys: ChannelKeys) {
    this.role = role;
    this.#peer = role === 'shim' ? 'tab' : 'shim';
    this.#comparisonHash = copyBytes(keys.comparisonHash);
    this.comparisonCode = formatComparisonCode(this.#comparisonHash);
    this.#send = role === 'shim' ? keys.shimToTab : keys.tabToShim;
    this.#receive = role === 'shim' ? keys.tabToShim : keys.shimToTab;
  }

  comparisonHash(): Bytes {
    return copyBytes(this.#comparisonHash);
  }

  get ended(): boolean {
    return this.#failure !== null || (this.#sendClosed && this.#receiveClosed);
  }

  seal(payload: Uint8Array): Promise<Bytes> {
    if (!(payload instanceof Uint8Array)) {
      return Promise.reject(
        new E2eeError('invalid-argument', 'A payload is a Uint8Array')
      );
    }
    if (payload.byteLength > AGENT_CHANNEL_MAX_PAYLOAD_BYTES) {
      return Promise.reject(
        new AgentChannelError(
          'oversized',
          `A frame carries at most ${AGENT_CHANNEL_MAX_PAYLOAD_BYTES} bytes`
        )
      );
    }
    // Copied now: a caller that edits its array later changes nothing.
    const own = copyBytes(payload);
    return this.#queueSend(() => this.#sealFrame(TYPE_DATA, own));
  }

  close(): Promise<Bytes> {
    return this.#queueSend(async () => {
      const frame = await this.#sealFrame(TYPE_CLOSE, new Uint8Array(0));
      this.#sendClosed = true;
      this.#dropKeysWhenEnded();
      return frame;
    });
  }

  open(frame: Uint8Array): Promise<AgentChannelMessage> {
    if (!(frame instanceof Uint8Array)) {
      return Promise.reject(
        new E2eeError('invalid-argument', 'A frame is a Uint8Array')
      );
    }
    // Copied now (bounded by the frame cap), so later edits change nothing.
    const own =
      frame.byteLength > AGENT_CHANNEL_MAX_FRAME_BYTES
        ? null
        : copyBytes(frame);
    const length = frame.byteLength;
    return this.#queueReceive(() => this.#openFrame(own, length));
  }

  transportEnded(): Promise<void> {
    // Nothing more can be sent from now on, and a seal in flight is not
    // released.
    this.#transportGone = true;
    // Queued behind the frames already handed to `open`: a close frame
    // still being authenticated when the socket closes is not a cut.
    return this.#queueReceive(async () => {
      if (this.#failure) return;
      if (!this.#receiveClosed) {
        const error = new AgentChannelError(
          'truncated',
          'The transport ended before the peer closed the channel'
        );
        this.#fail(error);
        throw error;
      }
      this.#sendClosed = true;
      this.#dropKeysWhenEnded();
    });
  }

  #queueSend<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#sendQueue.then(task);
    this.#sendQueue = result.catch(() => undefined);
    return result;
  }

  #queueReceive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#receiveQueue.then(task);
    this.#receiveQueue = result.catch(() => undefined);
    return result;
  }

  #checkOpen(direction: 'send' | 'receive'): void {
    if (this.#failure) {
      refuse('closed', 'The channel ended after a refusal', this.#failure);
    }
    if (direction === 'send' && this.#transportGone) {
      refuse('closed', 'The transport already ended');
    }
    if (direction === 'send' ? this.#sendClosed : this.#receiveClosed) {
      refuse(
        'closed',
        direction === 'send'
          ? 'This side already closed the channel'
          : 'The peer already closed the channel'
      );
    }
  }

  async #sealFrame(type: number, plaintext: Bytes): Promise<Bytes> {
    this.#checkOpen('send');
    const send = this.#send!;
    if (this.#sendSequence >= MAX_SEQUENCE) {
      refuse('closed', 'The channel ran out of sequence numbers');
    }
    const sequence = this.#sendSequence;
    this.#sendSequence += 1;
    const header = prefix(type, this.role).u64(sequence).finish();
    try {
      const sealed = await aesGcmEncrypt(
        send.key,
        frameIv(send.iv, sequence),
        concatBytes(LABEL_FRAME, header),
        plaintext
      );
      // A refusal or a transport end while this encrypted: its frame must
      // not reach the caller to be sent.
      if (this.#failure) {
        refuse('closed', 'The channel ended after a refusal', this.#failure);
      }
      if (this.#transportGone) {
        refuse('closed', 'The transport ended while this frame was sealed');
      }
      return concatBytes(header, sealed);
    } finally {
      plaintext.fill(0);
    }
  }

  async #openFrame(
    frame: Bytes | null,
    length: number
  ): Promise<AgentChannelMessage> {
    if (!this.#failure && this.#receiveClosed) {
      // Anything after the peer's close is a refusal like any other, so
      // it ends the session in both directions.
      const error = new AgentChannelError(
        'closed',
        'A frame arrived after the peer closed the channel'
      );
      this.#fail(error);
      throw error;
    }
    this.#checkOpen('receive');
    try {
      if (frame === null) {
        refuse(
          'oversized',
          `A ${length}-byte frame exceeds the ${AGENT_CHANNEL_MAX_FRAME_BYTES}-byte cap`
        );
      }
      if (frame.byteLength < PREFIX_BYTES)
        refuse('malformed', 'Frame is truncated');
      if (frame[0] !== AGENT_CHANNEL_VERSION) {
        refuse('unsupported-version', `Frame has version ${frame[0]}`);
      }
      const type = frame[1];
      if (type !== TYPE_DATA && type !== TYPE_CLOSE) {
        refuse('unexpected-message', `Message type ${type} is not a frame`);
      }
      if (frame[2] !== ROLE_BYTE[this.#peer]) {
        refuse(
          'wrong-role',
          `Frames reaching the ${this.role} come from the ${this.#peer}`
        );
      }
      if (frame.byteLength < FRAME_HEADER_BYTES + GCM_TAG_BYTES) {
        refuse('malformed', 'Frame is truncated');
      }
      const view = new DataView(
        frame.buffer,
        frame.byteOffset + PREFIX_BYTES,
        8
      );
      const high = view.getUint32(0);
      const sequence =
        high > 0x1fffff ? Infinity : high * 2 ** 32 + view.getUint32(4);
      if (sequence < this.#receiveSequence) {
        refuse('replayed', `Frame ${sequence} was already received`);
      }
      if (sequence > this.#receiveSequence) {
        refuse(
          'reordered',
          `Expected frame ${this.#receiveSequence}, got a later one`
        );
      }
      const receive = this.#receive!;
      const header = frame.subarray(0, FRAME_HEADER_BYTES);
      let plaintext: Bytes;
      try {
        plaintext = await aesGcmDecrypt(
          receive.key,
          frameIv(receive.iv, sequence),
          concatBytes(LABEL_FRAME, header),
          frame.subarray(FRAME_HEADER_BYTES),
          'Agent channel frame'
        );
      } catch (cause) {
        if (isOperationStop(cause)) throw cause;
        refuse('tampered', 'Frame failed authentication', cause);
      }
      // Another call may have ended the session while this one decrypted.
      this.#checkOpen('receive');
      this.#receiveSequence += 1;
      if (type === TYPE_CLOSE) {
        if (plaintext.byteLength !== 0) {
          plaintext.fill(0);
          refuse('malformed', 'A close frame carries no payload');
        }
        this.#receiveClosed = true;
        this.#dropKeysWhenEnded();
        return { kind: 'close' };
      }
      return { kind: 'data', payload: plaintext };
    } catch (error) {
      if (error instanceof AgentChannelError && error.refusal !== 'closed') {
        this.#fail(error);
      }
      throw error;
    }
  }

  #fail(error: AgentChannelError): void {
    this.#failure ??= error;
    this.#dropKeys();
  }

  #dropKeysWhenEnded(): void {
    if (this.ended) this.#dropKeys();
  }

  #dropKeys(): void {
    this.#send?.iv.fill(0);
    this.#receive?.iv.fill(0);
    this.#send = null;
    this.#receive = null;
  }
}

// Exported for the protocol specification's size table and the tests.
/** @internal */
export const AGENT_CHANNEL_MESSAGE_BYTES = {
  hello: HELLO_BYTES,
  reply: REPLY_BYTES,
  finish: FINISH_BYTES,
  frameHeader: FRAME_HEADER_BYTES
} as const;
