import type { ProjectDocument } from '@openzcad/shared';
import { ProjectSharingError } from '@openzcad/persistence';

/**
 * How a link without history keeps its frozen model in D1 (migration 0065,
 * `project_share_links.frozen_document`): the document's JSON, gzipped,
 * as base64 text. One D1 value holds at most 2,000,000 bytes, so a model
 * that does not fit is refused rather than truncated.
 */
export const MAX_FROZEN_SHARE_STORED_CHARS = 1_900_000;

/**
 * Maximum UTF-8 JSON size before gzip. This allows roughly 23 times the
 * compressed D1 limit, preserving STEP models created under the old request
 * ceiling while bounding expansion even for highly compressible input.
 */
export const MAX_FROZEN_SHARE_DOCUMENT_BYTES = 32 * 1024 * 1024;

function snapshotTooLarge(): never {
  throw new ProjectSharingError(
    'SHARE_LINK_SNAPSHOT_TOO_LARGE',
    'This model is too large to share without its history.'
  );
}

export async function encodeFrozenShareDocument(
  document: ProjectDocument
): Promise<string> {
  const blob = new Blob([JSON.stringify(document)]);
  if (blob.size > MAX_FROZEN_SHARE_DOCUMENT_BYTES) snapshotTooLarge();
  const packed = new Uint8Array(
    await new Response(
      blob.stream().pipeThrough(new CompressionStream('gzip'))
    ).arrayBuffer()
  );
  if (Math.ceil(packed.byteLength / 3) * 4 > MAX_FROZEN_SHARE_STORED_CHARS)
    snapshotTooLarge();
  let binary = '';
  for (let offset = 0; offset < packed.byteLength; offset += 0x8000)
    binary += String.fromCharCode(...packed.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export async function decodeFrozenShareDocument(
  stored: string
): Promise<unknown> {
  if (stored.length > MAX_FROZEN_SHARE_STORED_CHARS) snapshotTooLarge();
  const binary = atob(stored);
  const packed = Uint8Array.from(binary, (character) =>
    character.charCodeAt(0)
  );
  // gzip already stores the input size in its trailer. Treat it only as
  // an early refusal: the counter also covers corrupt or multi-member data.
  if (
    packed.byteLength >= 4 &&
    new DataView(packed.buffer).getUint32(packed.byteLength - 4, true) >
      MAX_FROZEN_SHARE_DOCUMENT_BYTES
  ) {
    snapshotTooLarge();
  }
  let decodedBytes = 0;
  const bounded = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      decodedBytes += chunk.byteLength;
      if (decodedBytes > MAX_FROZEN_SHARE_DOCUMENT_BYTES) snapshotTooLarge();
      controller.enqueue(chunk);
    }
  });
  // Feed gzip in small chunks so an individual decompressor write cannot
  // expand a large chunk before the downstream counter sees it.
  let offset = 0;
  const compressed = new ReadableStream<BufferSource>({
    pull(controller) {
      if (offset === packed.byteLength) {
        controller.close();
        return;
      }
      const chunk = packed.subarray(offset, offset + 1024);
      offset += chunk.byteLength;
      controller.enqueue(chunk);
    }
  });
  const text = await new Response(
    compressed.pipeThrough(new DecompressionStream('gzip')).pipeThrough(bounded)
  ).text();
  return JSON.parse(text) as unknown;
}
