import type { PreparedReferenceImage } from './referenceImageInsert';

/** Where a picture no document names yet is held. */
export interface PictureSlot {
  current: PreparedReferenceImage | null;
}

/**
 * Hands the duty to release `prepared`'s stored bytes to a held picture that
 * is the same file and so still reads them. False when none is.
 */
export function handOnRelease(
  prepared: PreparedReferenceImage,
  held: readonly PictureSlot[]
): boolean {
  const checksum = prepared.image.source.checksumSha256;
  for (const slot of held) {
    const heir = slot.current;
    if (heir?.image.source.checksumSha256 !== checksum) continue;
    if (prepared.bytesCreated && !heir.bytesCreated)
      slot.current = { ...heir, bytesCreated: true };
    return true;
  }
  return false;
}

/**
 * Keeps the picture of an Image another tool took over from for as long as
 * its notice offers Undo. Its bytes used to go with the command, so Undo and
 * Done added an image whose file was no longer stored: blank for good.
 */
export function keepDroppedPicture(
  placing: PictureSlot,
  dropped: PictureSlot,
  release: (prepared: PreparedReferenceImage) => void
): {
  /** Undo: the command places it again, and has the duty to release it. */
  restore(): void;
  /** The notice went unused. */
  letGo(): void;
} | null {
  const picture = placing.current;
  if (!picture) return null;
  const earlier = dropped.current;
  placing.current = null;
  dropped.current = picture;
  if (earlier) release(earlier);
  /** Taken once, and not after a later drop has replaced it. */
  const take = () => {
    const kept = dropped.current;
    if (kept?.image.imageId !== picture.image.imageId) return null;
    dropped.current = null;
    return kept;
  };
  return {
    restore() {
      const kept = take();
      if (!kept) return;
      const other = placing.current;
      placing.current = kept;
      if (other) release(other);
    },
    letGo() {
      const kept = take();
      if (kept) release(kept);
    }
  };
}
