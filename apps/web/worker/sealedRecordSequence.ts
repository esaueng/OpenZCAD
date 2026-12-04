import {
  ACCOUNT_SETTINGS_RECORD,
  fromBase64Url,
  readLibraryFoldersHeader,
  readSealedRecordHeader
} from '@openzcad/crypto';

/**
 * The authenticated sequence an account-key-sealed record carries in its
 * cleartext header, or null for bytes that are not such a record. The
 * Worker cannot open the record, but it can keep the sequence moving
 * forward: a session alone can replay an older, authentic record, and a
 * fresh device (one with no sequence pinned yet) would accept it as
 * current. Share-link names keep the same rule (`shareLinkNames.ts`).
 */
export function sealedSettingsSequence(record: string): number | null {
  try {
    return readSealedRecordHeader(
      ACCOUNT_SETTINGS_RECORD,
      fromBase64Url(record)
    ).sequence;
  } catch {
    return null;
  }
}

/** `sealedSettingsSequence` for a format 2 library folder set. */
export function sealedFolderSetSequence(record: string): number | null {
  try {
    return readLibraryFoldersHeader(fromBase64Url(record)).sequence;
  } catch {
    return null;
  }
}
