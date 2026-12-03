import type { ArtifactRecord } from '@openzcad/shared';
import { ArtifactStorageError, type ArtifactBody } from './index';

/** The exact STEP reader and import-source resolver use this same limit. */
export const MAX_STEP_SOURCE_BYTES = 128 * 1024 * 1024;
export const STEP_SOURCE_GZIP_ENCODING = 'gzip-v1';

/**
 * Why an upload's compression marker cannot be accepted, or null when it can
 * (including when there is no marker). The marker is set by the client, and
 * every reader later trusts it to decode the stored object, so it is checked
 * where it enters: when the upload session is opened, and again when the
 * stored object's size is known at finalize.
 */
export function stepSourceArchiveMetadataProblem(
  kind: string,
  metadata: Record<string, unknown> | undefined,
  storedBytes?: number
): string | null {
  const marker = metadata?.stepSourceEncoding;
  if (marker === undefined) return null;
  if (kind !== 'step-import')
    return 'Only a STEP import may declare a source encoding.';
  if (marker !== STEP_SOURCE_GZIP_ENCODING)
    return `"stepSourceEncoding" must be "${STEP_SOURCE_GZIP_ENCODING}".`;
  const length = metadata?.logicalBytes;
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > MAX_STEP_SOURCE_BYTES
  )
    return `"logicalBytes" must be a whole number from 1 to ${MAX_STEP_SOURCE_BYTES}.`;
  // A compressed archive is only kept when it is smaller than its source.
  if (storedBytes !== undefined && !(storedBytes < length))
    return 'A compressed STEP archive must be smaller than its source.';
  return null;
}

/** A STEP archive may be smaller on disk than the file it serves. */
export function compressedStepSourceLength(
  artifact: Pick<ArtifactRecord, 'kind' | 'metadata'>
): number | undefined {
  const marker = artifact.metadata?.stepSourceEncoding;
  if (artifact.kind !== 'step-import' || marker === undefined) return;
  const length = artifact.metadata?.logicalBytes;
  if (
    marker !== STEP_SOURCE_GZIP_ENCODING ||
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > MAX_STEP_SOURCE_BYTES
  ) {
    // Refused at ingress, so only a damaged record reaches here; a storage
    // refusal, not a crash, for every reader.
    throw new ArtifactStorageError('Invalid STEP archive encoding or length.');
  }
  return length;
}

export function artifactLogicalBytes(
  artifact: ArtifactRecord
): number | undefined {
  return compressedStepSourceLength(artifact) ?? artifact.bytes;
}

export function gunzipStepSource(
  body: ArtifactBody,
  length: number
): ReadableStream<Uint8Array<ArrayBuffer>> {
  if (
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > MAX_STEP_SOURCE_BYTES
  )
    throw new Error('Invalid compressed STEP source length.');
  let decoded = 0;
  const stream = body instanceof ArrayBuffer ? new Response(body).body! : body;
  // Bound each native inflate call even if the object or backup arrives in
  // one chunk, so a highly compressible input cannot queue the whole output.
  const input = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        const block = 16 * 1024;
        for (let offset = 0; offset < chunk.byteLength; offset += block) {
          controller.enqueue(
            new Uint8Array(chunk.subarray(offset, offset + block))
          );
        }
      }
    })
  );
  return input.pipeThrough(new DecompressionStream('gzip')).pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        decoded += chunk.byteLength;
        if (decoded > length)
          throw new Error(
            'Compressed STEP source exceeds its declared length.'
          );
        controller.enqueue(chunk);
      },
      flush() {
        if (decoded !== length)
          throw new Error(
            'Compressed STEP source does not match its declared length.'
          );
      }
    })
  );
}

/** Decode at the download boundary so clients and direct downloads see STEP. */
export function logicalArtifactDownload(
  artifact: ArtifactRecord,
  body: ArtifactBody
) {
  const length = compressedStepSourceLength(artifact);
  return {
    contentType: artifact.contentType,
    bytes:
      length ??
      (body instanceof ArrayBuffer ? body.byteLength : artifact.bytes),
    body: length === undefined ? body : gunzipStepSource(body, length)
  };
}

/** Use gzip only when it saves bytes and the runtime can read it back. */
export async function compressStepSource(
  body: Blob,
  signal?: AbortSignal
): Promise<Blob> {
  if (
    body.size === 0 ||
    body.size > MAX_STEP_SOURCE_BYTES ||
    typeof CompressionStream !== 'function' ||
    typeof DecompressionStream !== 'function'
  )
    return body;
  const zipped = await new Response(
    body
      .stream()
      .pipeThrough(new CompressionStream('gzip'), signal ? { signal } : {})
  ).blob();
  return zipped.size < body.size ? zipped : body;
}
