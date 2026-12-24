import { describe, expect, it } from 'vitest';
import { thumbnailHasBakedGround } from './thumbnailGround';

const webp = (header: string, flags = '\0') =>
  `data:image/webp;base64,${btoa(`RIFF\0\0\0\0WEBP${header}\x0a\0\0\0${flags}${'\0'.repeat(30)}`)}`;
const png = (colourType: number) =>
  `data:image/png;base64,${btoa(
    `\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01\0\0\0\x01\0\b${String.fromCharCode(colourType)}${'\0'.repeat(20)}`
  )}`;

describe('thumbnailHasBakedGround', () => {
  it('finds the opaque cards drawn before cards had no ground', () => {
    expect(thumbnailHasBakedGround(webp('VP8 '))).toBe(true);
    // What Chrome writes for an opaque canvas: a colour profile, no alpha.
    expect(thumbnailHasBakedGround(webp('VP8X', '\x20'))).toBe(true);
    expect(thumbnailHasBakedGround(png(2))).toBe(true);
  });

  it('leaves transparent, empty and unknown sources alone', () => {
    expect(thumbnailHasBakedGround(webp('VP8X', '\x30'))).toBe(false);
    expect(thumbnailHasBakedGround(webp('VP8L'))).toBe(false);
    expect(thumbnailHasBakedGround(png(6))).toBe(false);
    expect(thumbnailHasBakedGround(null)).toBe(false);
    expect(thumbnailHasBakedGround('data:image/png;base64,AAAA')).toBe(false);
    expect(thumbnailHasBakedGround('blob:https://example.test/1')).toBe(false);
  });
});
