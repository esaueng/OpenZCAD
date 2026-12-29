import { asBytes, copyBytes, equalBytes, utf8, type Bytes } from './bytes';
import { E2eeError } from './errors';
import { hkdfBaseKey, subtle } from './primitives';

/**
 * Per-project assistant consent (ADR-024 Phase 6, slice 6-1; plan default
 * M6: per user, per project). The record says whether this account lets the
 * assistant read one encrypted project, which consent copy it was shown,
 * and which provider route it named. It is canonical JSON MAC'd with
 * HMAC-SHA-256 under a key the account key derives by HKDF-SHA-256 (empty
 * salt) with its own info label — the pattern of the project-preferences
 * record (`account-records.ts`), with a label of its own so a MAC for one
 * kind never verifies as the other. The Worker stores it and keeps a live
 * row for its own gate, but cannot forge it: browsers trust only a record
 * whose MAC verifies and whose sequence is not below the one they pinned.
 */

/** HKDF info for the assistant-consent MAC key. A storage-format constant. */
export const ASSISTANT_CONSENT_MAC_INFO =
  'OpenZCAD E2EE v1 assistant consent mac';

export const ASSISTANT_CONSENT_VERSION_1 = 1;
export const ASSISTANT_CONSENT_MAC_BYTES = 32;
/** Longest encoded consent record accepted (ids ≤ 128, route ≤ 256). */
export const MAX_ASSISTANT_CONSENT_BYTES = 1024;
/** Longest provider route string a record may name. */
export const MAX_ASSISTANT_CONSENT_ROUTE_LENGTH = 256;

export interface AssistantConsent {
  readonly userId: string;
  readonly projectId: string;
  /** False records a revocation ("Stop"). */
  readonly allowed: boolean;
  /** Which consent copy the user was shown; a new copy asks again. */
  readonly copyVersion: number;
  /**
   * The provider route the copy named (who receives the data). Empty only
   * on a revocation. A different route asks again.
   */
  readonly route: string;
  /** Strictly increases with every write, per user and project. */
  readonly sequence: number;
  /** Version 2 consent namespace, independent of MLS generations. */
  readonly consentGeneration?: string;
  readonly previousConsentGeneration?: string;
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[\x21-\x7e]+$/.test(value)
  );
}

function validRoute(value: unknown, allowed: boolean): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ASSISTANT_CONSENT_ROUTE_LENGTH &&
    (value.length > 0 || !allowed) &&
    /^[\x20-\x7e]*$/.test(value)
  );
}

function validInteger(value: unknown, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= max
  );
}

/**
 * One kind of per-project consent record: its `kind` field, its MAC key's
 * HKDF info label and the words its errors use. The assistant's and the
 * live local agent's (`live-agent-consent.ts`) share the format and differ
 * in both the field and the label, so neither ever opens as the other.
 */
export interface ConsentRecordKind {
  readonly kind: string;
  readonly macInfo: string;
  /** "An assistant consent record", for messages. */
  readonly noun: string;
  /** "Not an assistant consent record". */
  readonly mismatch: string;
  /** What the MAC failure says. */
  readonly failure: string;
  /** What a MAC with no account key says. */
  readonly keyless: string;
}

export interface ConsentRecordFunctions {
  encode(record: AssistantConsent): Bytes;
  decode(bytes: Uint8Array): AssistantConsent;
  mac(accountKey: Uint8Array, record: Uint8Array): Promise<Bytes>;
  open(
    accountKey: Uint8Array,
    record: Uint8Array,
    mac: Uint8Array
  ): Promise<AssistantConsent>;
}

/** The record functions of one consent kind. */
export function consentRecordFunctions(
  spec: ConsentRecordKind
): ConsentRecordFunctions {
  /** The canonical bytes: fixed key order, no whitespace. */
  function encode(record: AssistantConsent): Bytes {
    if (
      !validId(record?.userId) ||
      !validId(record.projectId) ||
      typeof record.allowed !== 'boolean' ||
      !validInteger(record.copyVersion, 0xffff) ||
      !validRoute(record.route, record.allowed) ||
      !validInteger(record.sequence, 0xffffffff) ||
      (record.consentGeneration !== undefined &&
        (typeof record.consentGeneration !== 'string' ||
          typeof record.previousConsentGeneration !== 'string' ||
          !/^[a-f0-9]{32}$/.test(record.consentGeneration) ||
          !/^(legacy|[a-f0-9]{32})$/.test(record.previousConsentGeneration))) ||
      (record.consentGeneration === undefined &&
        record.previousConsentGeneration !== undefined)
    ) {
      throw new E2eeError(
        'invalid-argument',
        `${spec.noun} needs a user and project id, a boolean, a copy version, a route when allowed and a sequence from 1`
      );
    }
    return utf8(
      JSON.stringify({
        v: record.consentGeneration ? 2 : ASSISTANT_CONSENT_VERSION_1,
        kind: spec.kind,
        userId: record.userId,
        projectId: record.projectId,
        allowed: record.allowed,
        copyVersion: record.copyVersion,
        route: record.route,
        sequence: record.sequence,
        ...(record.consentGeneration
          ? {
              consentGeneration: record.consentGeneration,
              previousConsentGeneration: record.previousConsentGeneration
            }
          : {})
      })
    );
  }

  /**
   * Parses canonical bytes. Anything that does not re-encode to exactly the
   * same bytes is refused, so two encodings of one record cannot both carry
   * a valid MAC.
   */
  function decode(bytes: Uint8Array): AssistantConsent {
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength === 0 ||
      bytes.byteLength > MAX_ASSISTANT_CONSENT_BYTES
    ) {
      throw new E2eeError('malformed', `${spec.noun} is malformed`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      );
    } catch {
      throw new E2eeError('malformed', `${spec.noun} is not JSON`);
    }
    const value = parsed as Record<string, unknown> | null;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new E2eeError('malformed', `${spec.noun} is malformed`);
    }
    if (value.v !== ASSISTANT_CONSENT_VERSION_1 && value.v !== 2) {
      throw new E2eeError(
        'unsupported-version',
        `${spec.noun} has a version this build does not know`
      );
    }
    if (value.kind !== spec.kind) {
      throw new E2eeError('context-mismatch', spec.mismatch);
    }
    let record: AssistantConsent;
    try {
      record = {
        userId: value.userId as string,
        projectId: value.projectId as string,
        allowed: value.allowed as boolean,
        copyVersion: value.copyVersion as number,
        route: value.route as string,
        sequence: value.sequence as number,
        ...(value.v === 2
          ? {
              consentGeneration: value.consentGeneration as string,
              previousConsentGeneration:
                value.previousConsentGeneration as string
            }
          : {})
      };
      if (!equalBytes(encode(record), bytes)) throw new Error();
    } catch {
      throw new E2eeError('malformed', `${spec.noun} is not in canonical form`);
    }
    return record;
  }

  async function macKey(accountKey: Uint8Array): Promise<CryptoKey> {
    return subtle().deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new Uint8Array(),
        info: utf8(spec.macInfo)
      },
      await hkdfBaseKey(accountKey, 'An account key'),
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign', 'verify']
    );
  }

  /** HMAC-SHA-256 of the canonical record under the account key's MAC key. */
  async function mac(
    accountKey: Uint8Array,
    record: Uint8Array
  ): Promise<Bytes> {
    const bytes = asBytes(record);
    decode(bytes);
    // Copied before the first await: a page zeroes its cached account key
    // in place on a lock or a rotation, and a MAC derived from it afterwards
    // would be one under zeros that any server could forge (#2618).
    const owned = copyBytes(accountKey);
    try {
      if (owned.byteLength === 0 || owned.every((byte) => byte === 0)) {
        throw new E2eeError('invalid-argument', spec.keyless);
      }
      const key = await macKey(owned);
      return new Uint8Array(await subtle().sign('HMAC', key, bytes));
    } finally {
      owned.fill(0);
    }
  }

  /**
   * The record, once its MAC verifies under this account key and it
   * decodes. Throws `authentication-failed` for a wrong key or altered bytes.
   */
  async function open(
    accountKey: Uint8Array,
    record: Uint8Array,
    macBytes: Uint8Array
  ): Promise<AssistantConsent> {
    const bytes = asBytes(record);
    const decoded = decode(bytes);
    if (
      !(macBytes instanceof Uint8Array) ||
      macBytes.byteLength !== ASSISTANT_CONSENT_MAC_BYTES
    ) {
      throw new E2eeError('malformed', 'A record MAC is 32 bytes');
    }
    const key = await macKey(accountKey);
    if (!(await subtle().verify('HMAC', key, asBytes(macBytes), bytes))) {
      throw new E2eeError('authentication-failed', spec.failure);
    }
    return decoded;
  }

  return { encode, decode, mac, open };
}

const assistant = consentRecordFunctions({
  kind: 'assistant-consent',
  macInfo: ASSISTANT_CONSENT_MAC_INFO,
  noun: 'An assistant consent record',
  mismatch: 'Not an assistant consent record',
  failure:
    'The assistant consent record failed authentication: wrong key or altered bytes',
  keyless: 'An assistant consent needs an account key'
});

/** The canonical bytes: fixed key order, no whitespace. */
export const encodeAssistantConsent = assistant.encode;
/** Parses canonical bytes; anything not canonical is refused. */
export const decodeAssistantConsent = assistant.decode;
/** HMAC-SHA-256 of the canonical record under the account key's MAC key. */
export const macAssistantConsent = assistant.mac;
/**
 * The record, once its MAC verifies under this account key and it decodes.
 * Throws `authentication-failed` for a wrong key or altered bytes.
 */
export const openAssistantConsent = assistant.open;
