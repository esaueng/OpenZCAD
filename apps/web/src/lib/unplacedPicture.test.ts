import { describe, expect, it, vi } from 'vitest';
import type { PreparedReferenceImage } from './referenceImageInsert';
import {
  handOnRelease,
  keepDroppedPicture,
  type PictureSlot
} from './unplacedPicture';

const picture = (imageId: string, checksumSha256: string, created = true) =>
  ({
    image: { imageId, source: { checksumSha256 } },
    bytesCreated: created
  }) as unknown as PreparedReferenceImage;

function slots(placing: PreparedReferenceImage | null) {
  const placed: PictureSlot = { current: placing };
  const dropped: PictureSlot = { current: null };
  const discarded: string[] = [];
  /** As the workspace releases: handed on where the file is still read. */
  const release = vi.fn((prepared: PreparedReferenceImage) => {
    if (!handOnRelease(prepared, [placed, dropped]))
      discarded.push(prepared.image.source.checksumSha256);
  });
  return { placed, dropped, release, discarded };
}

describe('a dropped Image’s picture', () => {
  it('keeps its bytes while the notice offers Undo, and gives them back', () => {
    const a = picture('one', 'a');
    const { placed, dropped, release, discarded } = slots(a);
    const kept = keepDroppedPicture(placed, dropped, release)!;
    expect(placed.current).toBeNull();
    expect(discarded).toEqual([]);
    kept.restore();
    expect(placed.current).toBe(a);
    // The notice goes with the press; the picture is the command's again.
    kept.letGo();
    expect(release).not.toHaveBeenCalled();
    expect(placed.current).toBe(a);
  });

  it('lets them go once the notice goes unused', () => {
    const { placed, dropped, release, discarded } = slots(picture('one', 'a'));
    const kept = keepDroppedPicture(placed, dropped, release)!;
    kept.letGo();
    kept.letGo();
    expect(discarded).toEqual(['a']);
    kept.restore();
    expect(placed.current).toBeNull();
  });

  it('releases the picture Undo takes the place of', () => {
    const { placed, dropped, release, discarded } = slots(picture('one', 'a'));
    const kept = keepDroppedPicture(placed, dropped, release)!;
    placed.current = picture('two', 'b');
    kept.restore();
    expect(placed.current?.image.imageId).toBe('one');
    expect(discarded).toEqual(['b']);
  });

  it('keeps the bytes of a file dropped twice for the second notice', () => {
    const { placed, dropped, release, discarded } = slots(picture('one', 'a'));
    const first = keepDroppedPicture(placed, dropped, release)!;
    // The same file again finds its bytes stored, so it did not create them.
    placed.current = picture('two', 'a', false);
    const second = keepDroppedPicture(placed, dropped, release)!;
    first.letGo();
    expect(discarded).toEqual([]);
    second.restore();
    expect(placed.current).toMatchObject({
      image: { imageId: 'two' },
      bytesCreated: true
    });
  });

  it('has nothing to keep for a command without one', () => {
    const { placed, dropped, release } = slots(null);
    expect(keepDroppedPicture(placed, dropped, release)).toBeNull();
  });
});
