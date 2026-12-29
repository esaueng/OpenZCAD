/**
 * Fetching a copy's source bytes onto this device. Apart from the claims
 * (`sourceBlobClaims.ts`), which the source cleanup reads: the geometry
 * worker loads that cleanup when storage is full, and the import of the
 * source resolver here would lead it back into the worker's own file and
 * split that in two.
 */
import {
  documentNodesWithHistory,
  importedSourceReferenceOf
} from '@openzcad/shared';
import type { ProjectDocument, ReferenceImage } from '@openzcad/shared';

/**
 * Preserve rebuild bytes — and reference-image pictures — before a copy drops
 * cloud artifact identities.
 *
 * `verified` carries the content already checked across calls: a duplicate
 * prepares every inherited save state, and those usually share one import,
 * which would otherwise be reloaded and hashed once per save.
 */
export async function cacheCopySources(
  document: ProjectDocument,
  load: (checksum: string) => Promise<Uint8Array | null>,
  hash: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>,
  verified: Set<string> = new Set()
): Promise<void> {
  const seen = verified;
  for (const node of documentNodesWithHistory(document)) {
    if (
      node.kind !== 'feature' ||
      (node.data.featureKind !== 'imported-mesh' &&
        node.data.featureKind !== 'imported-step')
    )
      continue;
    const ref = importedSourceReferenceOf(node.data);
    if (!ref) continue;
    const key = `${node.data.featureKind}:${ref.checksumSha256}:${ref.logicalBytes}`;
    if (seen.has(key)) continue;
    let bytes = await load(ref.checksumSha256);
    if (!bytes) {
      const { resolveExactSourceBytes } = await import('./exactSourceResolver');
      bytes = await resolveExactSourceBytes(ref, node.data);
    }
    if (
      bytes.byteLength !== ref.logicalBytes ||
      (await hash(bytes as Uint8Array<ArrayBuffer>)) !== ref.checksumSha256
    )
      throw new Error(
        `The source file for "${node.data.sourceName}" failed its integrity check. The copy was not created.`
      );
    seen.add(key);
  }
  await cacheCopyPictures(document, load, hash, verified);
}

/**
 * I05 pictures: a copy re-archives them from this device into its own
 * project, so their bytes must be here before the copy drops the source
 * project's artifact ids. The account copy carries imports across itself and
 * needs only this half. Only the images the copy keeps: a duplicate drops
 * the undo history, so a picture deleted before copying is never needed and
 * must not block the copy when this device cannot fetch it.
 */
export async function cacheCopyPictures(
  document: ProjectDocument,
  load: (checksum: string) => Promise<Uint8Array | null>,
  hash: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>,
  verified: Set<string> = new Set()
): Promise<void> {
  // One picture may be placed several times, each record with its own
  // artifact: any record that can produce the bytes will do, so a
  // device-only first record never refuses a copy a later one can serve.
  const byContent = new Map<string, ReferenceImage[]>();
  for (const image of document.referenceImages?.images ?? []) {
    const key = `${image.source.checksumSha256}:${image.source.logicalBytes}`;
    byContent.set(key, [...(byContent.get(key) ?? []), image]);
  }
  for (const [content, images] of byContent) {
    const key = `picture:${content}`;
    if (verified.has(key)) continue;
    const [first] = images as [ReferenceImage, ...ReferenceImage[]];
    const ref = first.source;
    let bytes = await load(ref.checksumSha256);
    let failure: unknown = null;
    for (const image of images) {
      if (bytes) break;
      const { resolveExactSourceBytes } = await import('./exactSourceResolver');
      bytes = await resolveExactSourceBytes(ref, {
        artifactId: image.artifactId,
        sourceName: image.name
      }).catch((error: unknown) => {
        failure = error;
        return null;
      });
    }
    if (!bytes) {
      throw failure instanceof Error
        ? failure
        : new Error(
            `The picture for image "${first.name}" is not available. The copy was not created.`
          );
    }
    if (
      bytes.byteLength !== ref.logicalBytes ||
      (await hash(bytes as Uint8Array<ArrayBuffer>)) !== ref.checksumSha256
    )
      throw new Error(
        `The picture for image "${first.name}" failed its integrity check. The copy was not created.`
      );
    verified.add(key);
  }
}
