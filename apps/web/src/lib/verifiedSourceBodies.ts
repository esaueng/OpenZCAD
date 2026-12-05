/**
 * Source bodies the restore worker decoded and checked against their
 * checksum, keyed by the body itself. `saveImportedProject` stores a handed
 * over body only when this records it under the source's own checksum, so a
 * body from anywhere else (or under another checksum) is never written into
 * the shared source record; that source is decoded again instead.
 */
const verified = new WeakMap<Blob, string>();

/** Records `body` as the worker's verified bytes for `sha256`. */
export function recordVerifiedSourceBody(sha256: string, body: Blob): void {
  verified.set(body, sha256);
}

/** Whether `body` holds the worker-verified bytes of `sha256`. */
export function isVerifiedSourceBody(body: Blob, sha256: string): boolean {
  return verified.get(body) === sha256;
}
