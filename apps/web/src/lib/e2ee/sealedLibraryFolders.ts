import {
  accountKeyCommitment,
  fromBase64Url,
  isE2eeError,
  openLibraryFolders,
  readLibraryFoldersHeader,
  sealLibraryFolders,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import { parseFolderSet } from '../libraryFolderSync';
import {
  canonicalFolderJson,
  decodePlaintextFolders,
  type FolderRecordCodec
} from '../libraryFolderCloudSync';

/**
 * The Worker's cap on the sequence of the first record sealed under a new
 * account key (`SEALED_SEQUENCE_RESET_CEILING` in
 * `worker/sealedRecordSequence.ts`).
 */
export const SEALED_SEQUENCE_RESET_CEILING = 0x7fffffff;

/**
 * Library folders sealed under the account key (format 2, ADR-024 amendment
 * 2026-10-30), for an account whose projects are encrypted. Loaded only by
 * such an account, so the crypto stays out of the shelf's chunk.
 */
export interface SequencePins {
  read(): number;
  write(sequence: number): void;
}

export function sealedFolderCodec(options: {
  accountKey: Uint8Array;
  userId: string;
  pins: SequencePins;
}): FolderRecordCodec {
  const { accountKey, userId, pins } = options;
  const ownCommitment = accountKeyCommitment(accountKey).then(toHex);
  // The highest sequence the account's copy carried, opened here or not:
  // the Worker stores a sealed record only past the stored one's sequence,
  // so a record replacing one this device cannot open (never opened on a
  // fresh device) seals past it. It is not pinned: an unopened record
  // proves nothing to this device. A record under another key above the
  // Worker's restart ceiling is not counted: it can only be forged (no
  // device counts that high), and the Worker starts the floor again for
  // the first record under a new key, which is how a rotation recovers
  // from one.
  let seen = 0;
  return {
    format: 2,
    async decode(snapshot) {
      // Migrate legacy plaintext only before this device has accepted sealed
      // state. Storage cannot re-enable that migration after authentication.
      if (snapshot.format === 1)
        return pins.read() > 0
          ? { kind: 'replace' }
          : decodePlaintextFolders(snapshot.record);
      if (snapshot.format !== 2 || snapshot.record === null)
        return { kind: 'unsupported' };
      let sealed: Uint8Array;
      let header: ReturnType<typeof readLibraryFoldersHeader>;
      try {
        sealed = fromBase64Url(snapshot.record);
        header = readLibraryFoldersHeader(sealed);
      } catch {
        return { kind: 'unsupported' };
      }
      const own = toHex(header.commitment) === (await ownCommitment);
      if (own || header.sequence <= SEALED_SEQUENCE_RESET_CEILING)
        seen = Math.max(seen, header.sequence);
      // Sealed under an account key this device no longer holds (a device
      // removal rotated it), or older than a copy already opened here.
      if (!own) return { kind: 'replace' };
      const pinned = pins.read();
      if (header.sequence < pinned) return { kind: 'replace' };
      let plaintext: Uint8Array;
      try {
        ({ plaintext } = await openLibraryFolders(accountKey, userId, sealed));
      } catch (error) {
        if (isE2eeError(error)) return { kind: 'unsupported' };
        throw error;
      }
      let set: ReturnType<typeof parseFolderSet>;
      try {
        set = parseFolderSet(JSON.parse(new TextDecoder().decode(plaintext)));
      } catch {
        set = null;
      }
      if (!set) return { kind: 'unsupported' };
      pins.write(Math.max(pinned, header.sequence));
      return { kind: 'set', set };
    },
    async encode(set) {
      const sequence = Math.max(pins.read(), seen) + 1;
      const sealed = await sealLibraryFolders(
        accountKey,
        userId,
        sequence,
        new TextEncoder().encode(canonicalFolderJson(set))
      );
      return {
        record: toBase64Url(sealed),
        commit: () => {
          if (pins.read() < sequence) pins.write(sequence);
        }
      };
    }
  };
}
