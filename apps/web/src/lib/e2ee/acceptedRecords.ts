/**
 * The exact account record of each kind this device last accepted: opened
 * under the account key it held as current, or wrote itself (#2618). After
 * a rotation replaces the account key, a record sealed under the replaced
 * key is carried over to the new one only when it is exactly this one, by
 * digest: content this device already trusted. Any other record under a
 * replaced key may come from a removed device, or from a K₁ recovered from
 * a Seal 1 copy, whatever its sequence, and vouches for nothing.
 *
 * Kept apart from the record code and free of the crypto package, so a
 * read that cannot open the record (keys locked) never touches it, and
 * account erasure can forget it cheaply.
 */
import { realmStorageName } from '../deploymentRealm';

export type AcceptedRecordKind =
  'settings' | 'share-link-names' | 'invitation-tombstones';

export interface AcceptedRecords {
  /** The digest of the record this device last accepted, or null. */
  read(): string | null;
  write(digest: string): void;
}

const PREFIX = realmStorageName('openzcad.e2ee.acceptedRecord.v1');
/** This visit's copy, for a browser that refuses device storage. */
const visit = new Map<string, string>();

const storageKey = (kind: AcceptedRecordKind, userId: string) =>
  `${PREFIX}:${kind}:${userId}`;

export function acceptedRecords(
  kind: AcceptedRecordKind,
  userId: string
): AcceptedRecords {
  const key = storageKey(kind, userId);
  return {
    read() {
      try {
        const stored = globalThis.localStorage?.getItem(key);
        if (stored) return stored;
      } catch {
        // This visit's copy below.
      }
      return visit.get(key) ?? null;
    },
    write(digest) {
      visit.set(key, digest);
      try {
        globalThis.localStorage?.setItem(key, digest);
      } catch {
        // This visit's copy still holds it.
      }
    }
  };
}

/** Sign-out or erasure: this device forgets which record it accepted. */
export function forgetAcceptedRecord(
  kind: AcceptedRecordKind,
  userId: string
): void {
  const key = storageKey(kind, userId);
  visit.delete(key);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Nothing kept.
  }
}

/** SHA-256 (hex) of a stored record as the Worker returns it (base64url). */
export async function recordDigest(record: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(record)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}
