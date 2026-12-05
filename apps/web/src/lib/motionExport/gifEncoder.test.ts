import { expect, it } from 'vitest';
import { GifEncoder } from './gifEncoder';

/** Independently decode the GIF image data, including code-width changes. */
function decodeIndices(data: number[], minimum: number): number[] {
  const clear = 1 << minimum;
  const end = clear + 1;
  let entries: number[][] = [];
  let bits = 0;
  let offset = 0;
  let previous: number[] | undefined;
  const pixels: number[] = [];
  const reset = () => {
    entries = Array.from({ length: end + 1 }, (_, index) => [index]);
    bits = minimum + 1;
    previous = undefined;
  };
  reset();
  while (offset + bits <= data.length * 8) {
    let code = 0;
    for (let i = 0; i < bits; i++, offset++)
      code |= ((data[offset >> 3]! >> (offset & 7)) & 1) << i;
    if (code === end) return pixels;
    if (code === clear) {
      reset();
      continue;
    }
    const entry =
      entries[code] ??
      (code === entries.length && previous
        ? [...previous, previous[0]!]
        : undefined);
    if (!entry) throw new Error('Invalid GIF code.');
    pixels.push(...entry);
    if (previous && entries.length < 4096) {
      entries.push([...previous, entry[0]!]);
      if (entries.length === 1 << bits && bits < 12) bits++;
    }
    previous = entry;
  }
  throw new Error('Missing GIF end code.');
}

it('encodes several timed frames that decode to their original indices and dimensions', async () => {
  const width = 101;
  const height = 89;
  const encoder = new GifEncoder(width, height, true);
  let seed = 123;
  const expected = [4, 5, 4].map((delay) => {
    const indices = Array.from({ length: width * height }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    });
    const rgba = Uint8Array.from(
      indices.flatMap((i) => [i & 224, (i << 3) & 224, (i << 6) & 192, 255])
    );
    encoder.addFrame(rgba, delay);
    return { delay, indices };
  });
  const file = encoder.finish();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const word = (offset: number) => view.getUint16(offset, true);

  expect(file.type).toBe('image/gif');
  expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe('GIF89a');
  expect([word(6), word(8)]).toEqual([width, height]);
  let cursor = 13 + 3 * (2 << (bytes[10]! & 7));
  const blocks = () => {
    const data: number[] = [];
    for (let count = bytes[cursor++]!; count; count = bytes[cursor++]!) {
      data.push(...bytes.subarray(cursor, cursor + count));
      cursor += count;
    }
    return data;
  };
  const decoded = [];
  let delay = 0;
  while (bytes[cursor] !== 0x3b) {
    if (bytes[cursor++] === 0x21) {
      if (bytes[cursor++] === 0xf9) delay = word(cursor + 2);
      blocks();
    } else {
      expect(bytes[cursor - 1]).toBe(0x2c);
      expect([word(cursor + 4), word(cursor + 6)]).toEqual([width, height]);
      cursor += 9;
      const minimum = bytes[cursor++]!;
      decoded.push({ delay, indices: decodeIndices(blocks(), minimum) });
    }
  }
  expect(cursor).toBe(bytes.length - 1);
  expect(decoded).toEqual(expected);
});
