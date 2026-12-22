/**
 * Whether a stored card was drawn before cards lost their own ground: an
 * opaque WebP or PNG, whose near-black stage is a slab on the light shelf.
 * Read from the image's first bytes, so no record needs a new field: a WebP's
 * extended header (`VP8X`) flags transparency and its plain one (`VP8 `) has
 * none, and a PNG says so in its colour type. Anything unread counts as current.
 */
export function thumbnailHasBakedGround(source: string | null): boolean {
  const match = /^data:image\/(webp|png);base64,([A-Za-z0-9+/]{36})/.exec(
    source ?? ''
  );
  if (!match) return false;
  const bytes = atob(match[2]!);
  if (match[1] === 'webp') {
    const format = bytes.slice(12, 16);
    return (
      format === 'VP8 ' ||
      (format === 'VP8X' && (bytes.charCodeAt(20) & 0x10) === 0)
    );
  }
  // IHDR's colour type: 2 is RGB, 6 is RGB with alpha.
  return bytes.charCodeAt(25) === 2;
}
