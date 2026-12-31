import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { publicModels } from './publicModels';
import { startModelPhotos, startModelPhotoSize } from './startModelPhotos';

/** Width and height from a WebP header, lossy, lossless or extended. */
function webpSize(file: Buffer) {
  const kind = file.toString('latin1', 12, 16);
  if (kind === 'VP8 ') {
    return {
      width: file.readUInt16LE(26) & 0x3fff,
      height: file.readUInt16LE(28) & 0x3fff
    };
  }
  if (kind === 'VP8L') {
    const bits = file.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return {
    width: file.readUIntLE(24, 3) + 1,
    height: file.readUIntLE(27, 3) + 1
  };
}

describe('the first run’s Model library photos', () => {
  it.each(startModelPhotos)('$slug is a model the library lists', (photo) => {
    const model = publicModels.find((entry) => entry.slug === photo.slug);
    expect(model?.name).toBe(photo.name);
    // Printables pictures are photographs; the rest are renders.
    expect(model?.category).toBe('Printables');
  });

  it.each(startModelPhotos)('$slug has a photo of the stated size', (photo) => {
    const file = readFileSync(
      resolve(import.meta.dirname, `../../public/models/${photo.slug}.webp`)
    );
    expect(webpSize(file)).toEqual(startModelPhotoSize);
  });
});
