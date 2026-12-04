// GIF89a with an opaque RGB332 global palette. A fixed palette keeps colours
// consistent across frames and lets the worker encode one frame at a time.
const MIN_CODE_SIZE = 8;
const CLEAR = 1 << MIN_CODE_SIZE;
const END = CLEAR + 1;

function compress(rgba: Uint8Array): Uint8Array {
  const output = new Uint8Array(Math.ceil((rgba.length / 4) * 1.51) + 4);
  const dictionary = new Map<number, number>();
  let length = 0;
  let pending = 0;
  let pendingBits = 0;
  let bits = MIN_CODE_SIZE + 1;
  let nextCode = END + 1;

  const write = (code: number) => {
    pending |= code << pendingBits;
    pendingBits += bits;
    while (pendingBits >= 8) {
      output[length++] = pending & 255;
      pending >>>= 8;
      pendingBits -= 8;
    }
  };
  const colorAt = (i: number) =>
    (rgba[i]! & 0xe0) | ((rgba[i + 1]! & 0xe0) >> 3) | (rgba[i + 2]! >> 6);

  write(CLEAR);
  let prefix = colorAt(0);
  for (let i = 4; i < rgba.length; i += 4) {
    const color = colorAt(i);
    const key = (prefix << 8) | color;
    const code = dictionary.get(key);
    if (code !== undefined) {
      prefix = code;
      continue;
    }
    write(prefix);
    if (nextCode === 4096) {
      write(CLEAR);
      dictionary.clear();
      bits = MIN_CODE_SIZE + 1;
      nextCode = END + 1;
    } else {
      // The decoder adds this entry after reading the next code.
      if (nextCode === 1 << bits) bits++;
      dictionary.set(key, nextCode++);
    }
    prefix = color;
  }
  write(prefix);
  if (nextCode === 1 << bits && bits < 12) bits++;
  write(END);
  if (pendingBits) output[length++] = pending;
  return output.subarray(0, length);
}

function word(value: number): [number, number] {
  return [value & 255, value >> 8];
}

export class GifEncoder {
  private readonly parts: Uint8Array<ArrayBuffer>[];
  private bytes = 0;

  constructor(
    private readonly width: number,
    private readonly height: number,
    loop: boolean
  ) {
    const palette = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      palette[i * 3] = Math.round(((i >> 5) * 255) / 7);
      palette[i * 3 + 1] = Math.round((((i >> 2) & 7) * 255) / 7);
      palette[i * 3 + 2] = (i & 3) * 85;
    }
    this.parts = [
      new TextEncoder().encode('GIF89a'),
      Uint8Array.of(...word(width), ...word(height), 0xf7, 0, 0),
      palette
    ];
    // NETSCAPE2.0 application extension with an infinite loop count.
    if (loop)
      this.parts.push(
        Uint8Array.of(
          0x21,
          0xff,
          11,
          ...new TextEncoder().encode('NETSCAPE2.0'),
          3,
          1,
          0,
          0,
          0
        )
      );
  }

  addFrame(rgba: Uint8Array, delayCs: number): void {
    if (rgba.length !== this.width * this.height * 4)
      throw new Error('The rendered frame has the wrong dimensions.');
    const data = compress(rgba);
    const blocks = new Uint8Array(
      data.length + Math.ceil(data.length / 255) + 1
    );
    let written = 0;
    for (let i = 0; i < data.length; i += 255) {
      const block = data.subarray(i, i + 255);
      blocks[written++] = block.length;
      blocks.set(block, written);
      written += block.length;
    }
    this.bytes += blocks.length + 19;
    if (this.bytes > 128 * 1024 * 1024)
      throw new Error(
        'The GIF exceeds 128 MiB. Choose a smaller size or frame rate.'
      );
    this.parts.push(
      Uint8Array.of(0x21, 0xf9, 4, 4, ...word(delayCs), 0, 0),
      Uint8Array.of(
        0x2c,
        0,
        0,
        0,
        0,
        ...word(this.width),
        ...word(this.height),
        0,
        MIN_CODE_SIZE
      ),
      blocks
    );
  }

  finish(): Blob {
    return new Blob([...this.parts, Uint8Array.of(0x3b)], {
      type: 'image/gif'
    });
  }
}
