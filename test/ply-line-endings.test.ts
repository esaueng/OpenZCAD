import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  importMeshFile,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  scaleUnitlessMeshFile,
  unitlessMeshExtent
} from '@openzcad/kernel-adapter/mesh-import-formats';
import { plyWithLineFeeds } from '../packages/kernel-adapter/src/unitless-mesh-units';

/**
 * #2436: an ASCII PLY saved with Windows (CRLF) line endings failed with
 * "PLY header missing end_header" and the unit prompt showed no sizes. The
 * pinned reader ends the header only at `end_header` + line feed, so the
 * import now turns CRLF and lone CR into line feeds first — in the header and
 * an ASCII body, never in a binary body.
 */

const INCH = 25.4;
const encoder = new TextEncoder();

/** A 10 × 20 × 30 box, split into triangles. */
const BOX_POINTS = [
  [0, 0, 0],
  [10, 0, 0],
  [10, 20, 0],
  [0, 20, 0],
  [0, 0, 30],
  [10, 0, 30],
  [10, 20, 30],
  [0, 20, 30]
];
const BOX_FACES = [
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7]
];

function headerLines(format: string) {
  return [
    'ply',
    `format ${format} 1.0`,
    'comment saved on Windows',
    `element vertex ${BOX_POINTS.length}`,
    'property double x',
    'property double y',
    'property double z',
    `element face ${BOX_FACES.length}`,
    'property list uchar int vertex_indices',
    'end_header'
  ];
}

function asciiPly(scale: number, eol: string) {
  return encoder.encode(
    [
      ...headerLines('ascii'),
      ...BOX_POINTS.map((point) => point.map((v) => v * scale).join(' ')),
      ...BOX_FACES.map((face) => `3 ${face.join(' ')}`),
      ''
    ].join(eol)
  );
}

/**
 * A binary little-endian PLY. Its first x is chosen so the double's bytes
 * hold 0x0d 0x0a — a "CR LF" that is data and must survive untouched — and
 * the body starts with a line feed byte when `leadingLineFeed` is set.
 */
function binaryPly(scale: number, eol: string, firstX = 0) {
  const header = encoder.encode(
    headerLines('binary_little_endian').join(eol) + eol
  );
  const body = new Uint8Array(BOX_POINTS.length * 24 + BOX_FACES.length * 13);
  const view = new DataView(body.buffer);
  let offset = 0;
  for (const [index, point] of BOX_POINTS.entries()) {
    for (const [axis, value] of point.entries()) {
      view.setFloat64(
        offset,
        index === 0 && axis === 0 ? firstX : value * scale,
        true
      );
      offset += 8;
    }
  }
  for (const face of BOX_FACES) {
    view.setUint8(offset, 3);
    offset += 1;
    for (const corner of face) {
      view.setInt32(offset, corner, true);
      offset += 4;
    }
  }
  const bytes = new Uint8Array(header.length + body.length);
  bytes.set(header);
  bytes.set(body, header.length);
  return { bytes, body };
}

/** A double whose little-endian bytes contain CR LF, CR and LF. */
const CR_LF_DOUBLE = (() => {
  const view = new DataView(new ArrayBuffer(8));
  view.setUint8(0, 0x0d);
  view.setUint8(1, 0x0a);
  view.setUint8(2, 0x0d);
  view.setUint8(3, 0x0a);
  view.setUint8(4, 0x0d);
  view.setUint8(5, 0x00);
  view.setUint8(6, 0x00);
  view.setUint8(7, 0x00);
  return view.getFloat64(0, true);
})();

function endsWith(bytes: Uint8Array, tail: Uint8Array) {
  return bytes
    .subarray(bytes.length - tail.length)
    .every((byte, index) => byte === tail[index]);
}

describe('plyWithLineFeeds', () => {
  it('turns CRLF and lone CR in an ASCII PLY into line feeds', () => {
    const lf = asciiPly(1, '\n');
    expect(plyWithLineFeeds(asciiPly(1, '\r\n'))).toEqual(lf);
    expect(plyWithLineFeeds(asciiPly(1, '\r'))).toEqual(lf);
  });

  it('returns an LF file, and one with no end_header, as it is', () => {
    const lf = asciiPly(1, '\n');
    expect(plyWithLineFeeds(lf)).toBe(lf);
    const headless = encoder.encode('ply\r\nformat ascii 1.0\r\n');
    expect(plyWithLineFeeds(headless)).toBe(headless);
  });

  it('normalises only the header of a binary PLY, never its body', () => {
    const lf = binaryPly(1, '\n', CR_LF_DOUBLE);
    expect(plyWithLineFeeds(lf.bytes)).toBe(lf.bytes);
    const crlf = binaryPly(1, '\r\n', CR_LF_DOUBLE);
    const normalised = plyWithLineFeeds(crlf.bytes);
    expect(normalised).toEqual(lf.bytes);
    expect(endsWith(normalised, crlf.body)).toBe(true);
  });

  it('keeps a binary body’s leading line feed after a lone-CR header', () => {
    // 0x0a as the body's first byte: with lone-CR lines, the CR alone ends
    // end_header and the line feed is data.
    const view = new DataView(new ArrayBuffer(8));
    view.setUint8(0, 0x0a);
    const leadingLf = view.getFloat64(0, true);
    const cr = binaryPly(1, '\r', leadingLf);
    const lf = binaryPly(1, '\n', leadingLf);
    expect(cr.body[0]).toBe(0x0a);
    expect(plyWithLineFeeds(cr.bytes)).toEqual(lf.bytes);
  });

  it('leaves a file whose ply line ends in a line feed alone', () => {
    // A CR inside an LF file is white space to the reader, not a line end:
    // this vertex row is "0 0 0".
    const embedded = encoder.encode(
      new TextDecoder()
        .decode(asciiPly(1, '\n'))
        .replace('\n0 0 0\n', '\n0\r0 0\n')
    );
    expect(plyWithLineFeeds(embedded)).toBe(embedded);
    // Mixed endings after an LF ply line: not this function's to guess.
    const mixed = binaryPly(1, '\r');
    mixed.bytes[3] = 0x0a;
    expect(plyWithLineFeeds(mixed.bytes)).toBe(mixed.bytes);
  });

  it('leaves a file the reader already reads alone, whatever its first line ends in', () => {
    // "ply\r \n": the reader trims the line, and the CR in the row is white
    // space to it.
    const trimmed = encoder.encode(
      new TextDecoder()
        .decode(asciiPly(1, '\n'))
        .replace('ply\n', 'ply\r \n')
        .replace('\n0 0 0\n', '\n0\r0 0\n')
    );
    expect(plyWithLineFeeds(trimmed)).toBe(trimmed);
    // CRLF lines, one a comment ending in end_header, and a real end_header
    // + line feed: the reader stops only at the last.
    const lines = headerLines('binary_little_endian');
    const header = encoder.encode(
      [
        'ply',
        lines[1],
        'comment note containing end_header',
        ...lines.slice(2, -1)
      ].join('\r\n') + '\r\nend_header\n'
    );
    const { body } = binaryPly(1, '\n');
    const file = new Uint8Array(header.length + body.length);
    file.set(header);
    file.set(body, header.length);
    expect(plyWithLineFeeds(file)).toBe(file);
  });

  it('normalises a CRLF header even when its binary body holds end_header + line feed', () => {
    const lines = headerLines('binary_little_endian');
    const header = encoder.encode(
      [
        ...lines.slice(0, -1),
        'element metadata 11',
        'property uchar value',
        'end_header'
      ].join('\r\n') + '\r\n'
    );
    // Negative doubles: 0xc0 bytes, so the body is not UTF-8 and the
    // reader cannot have read it as header.
    const { body } = binaryPly(-1, '\n');
    const tail = encoder.encode('end_header\n');
    const file = new Uint8Array(header.length + body.length + tail.length);
    file.set(header);
    file.set(body, header.length);
    file.set(tail, header.length + body.length);
    const normalised = plyWithLineFeeds(file);
    expect(normalised).not.toBe(file);
    const expectedHeader = encoder.encode(
      new TextDecoder().decode(header).replaceAll('\r\n', '\n')
    );
    expect(normalised.subarray(0, expectedHeader.length)).toEqual(
      expectedHeader
    );
    expect(endsWith(normalised, file.subarray(header.length))).toBe(true);
  });

  it('gives a lone-CR ASCII body line feeds after a header the reader reads', () => {
    const lf = new TextDecoder().decode(asciiPly(1, '\n'));
    const at = lf.indexOf('end_header\n') + 'end_header\n'.length;
    const mixed =
      lf.slice(0, at).replace('ply\n', 'ply\r \n') +
      lf.slice(at).replaceAll('\n', '\r');
    expect(
      new TextDecoder().decode(plyWithLineFeeds(encoder.encode(mixed)))
    ).toBe(lf.replace('ply\n', 'ply\r \n'));
  });

  it('keeps a lone CR inside a line of a CRLF file as white space', () => {
    const text = new TextDecoder()
      .decode(asciiPly(1, '\r\n'))
      .replace('\r\n0 0 0\r\n', '\r\n0\r0 0\r\n');
    expect(
      new TextDecoder().decode(plyWithLineFeeds(encoder.encode(text)))
    ).toBe(text.replaceAll('\r\n', '\n'));
  });

  it('reads the format as the reader does: after end_header, and past any white space', () => {
    // Declarations after an end_header line are not read: still binary.
    const lines = headerLines('binary_little_endian');
    lines.splice(
      lines.length - 1,
      1,
      'end_header ',
      'format ascii 1.0',
      'end_header'
    );
    const header = encoder.encode(lines.join('\r\n') + '\r\n');
    const body = new Uint8Array([0x0d, 0x0a, 0x0d, 0x41]);
    const file = new Uint8Array(header.length + body.length);
    file.set(header);
    file.set(body, header.length);
    expect(endsWith(plyWithLineFeeds(file), body)).toBe(true);
    // A format word set off by a non-breaking space is still ASCII.
    const nbsp = encoder.encode(
      new TextDecoder()
        .decode(asciiPly(1, '\r'))
        .replace('format ascii', 'format\u00a0ascii')
    );
    expect(new TextDecoder().decode(plyWithLineFeeds(nbsp))).toBe(
      new TextDecoder().decode(nbsp).replaceAll('\r', '\n')
    );
  });
});

describe('unitlessMeshExtent reads a CRLF PLY (#2436)', () => {
  it.each([
    ['CRLF', '\r\n'],
    ['lone CR', '\r']
  ])('sizes the unit prompt for a %s ASCII PLY', (_name, eol) => {
    expect(unitlessMeshExtent('ply', asciiPly(1, eol))).toEqual([10, 20, 30]);
    expect(unitlessMeshExtent('ply', asciiPly(1 / INCH, eol))).toEqual(
      unitlessMeshExtent('ply', asciiPly(1 / INCH, '\n'))
    );
  });

  it('sizes the unit prompt for a binary PLY with a CRLF header', () => {
    expect(unitlessMeshExtent('ply', binaryPly(1, '\r\n').bytes)).toEqual([
      10, 20, 30
    ]);
  });

  it('rewrites a CRLF ASCII PLY to the LF file’s millimetres', () => {
    expect(scaleUnitlessMeshFile('ply', asciiPly(1, '\r\n'), INCH)).toEqual(
      scaleUnitlessMeshFile('ply', asciiPly(1, '\n'), INCH)
    );
  });
});

describe(
  'PLY files with CRLF and CR line endings import (#2436)',
  { timeout: 60_000 },
  () => {
    let adapter: ExactKernelAdapter;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    });

    afterAll(() => {
      adapter.dispose();
    });

    it.each([
      ['CRLF', '\r\n'],
      ['lone CR', '\r']
    ])(
      'imports a %s ASCII PLY in millimetres like the LF file',
      async (_name, eol) => {
        const expected = await importMeshFile('ply', asciiPly(1, '\n'), 'mm');
        expect(expected.triangleCount).toBe(BOX_FACES.length);
        expect(await importMeshFile('ply', asciiPly(1, eol), 'mm')).toEqual(
          expected
        );
      }
    );

    it('imports a CRLF ASCII PLY in inches like the LF file', async () => {
      const expected = await importMeshFile(
        'ply',
        asciiPly(1 / INCH, '\n'),
        'mm',
        'inch'
      );
      const read = await importMeshFile(
        'ply',
        asciiPly(1 / INCH, '\r\n'),
        'mm',
        'inch'
      );
      expect(read).toEqual(expected);
      const max = [0, 1, 2].map((axis) =>
        Math.max(...read.vertices.filter((_v, index) => index % 3 === axis))
      );
      max.forEach((value, axis) =>
        expect(value).toBeCloseTo([10, 20, 30][axis]!, 9)
      );
    });

    it('imports a binary PLY whose header uses CRLF', async () => {
      const expected = await importMeshFile(
        'ply',
        binaryPly(1, '\n').bytes,
        'mm'
      );
      expect(
        await importMeshFile('ply', binaryPly(1, '\r\n').bytes, 'mm')
      ).toEqual(expected);
      expect(
        await importMeshFile(
          'ply',
          binaryPly(1 / INCH, '\r\n').bytes,
          'mm',
          'inch'
        )
      ).toEqual(
        await importMeshFile(
          'ply',
          binaryPly(1 / INCH, '\n').bytes,
          'mm',
          'inch'
        )
      );
    });

    it('reads a CRLF header as the reader does when it ends in two end_header lines', async () => {
      // Imported on main: the reader stops declarations at the first and
      // ends the header at the second.
      const lines = headerLines('binary_little_endian');
      const header = encoder.encode(lines.join('\r\n') + '\r\nend_header\n');
      const { body } = binaryPly(1, '\n');
      const file = new Uint8Array(header.length + body.length);
      file.set(header);
      file.set(body, header.length);
      expect(plyWithLineFeeds(file)).toBe(file);
      expect(await importMeshFile('ply', file, 'mm')).toEqual(
        await importMeshFile('ply', binaryPly(1, '\n').bytes, 'mm')
      );
    });

    it('imports a CRLF binary PLY whose body holds end_header + line feed', async () => {
      const lines = headerLines('binary_little_endian');
      const declare = (eol: string) =>
        encoder.encode(
          [
            ...lines.slice(0, -1),
            'element metadata 11',
            'property uchar value',
            'end_header'
          ].join(eol) + eol
        );
      // Negative doubles: 0xc0 bytes, so the body is not UTF-8 and the
      // reader cannot have read it as header.
      const { body } = binaryPly(-1, '\n');
      const tail = encoder.encode('end_header\n');
      const withHeader = (header: Uint8Array) => {
        const file = new Uint8Array(header.length + body.length + tail.length);
        file.set(header);
        file.set(body, header.length);
        file.set(tail, header.length + body.length);
        return file;
      };
      expect(
        await importMeshFile('ply', withHeader(declare('\r\n')), 'mm')
      ).toEqual(await importMeshFile('ply', withHeader(declare('\n')), 'mm'));
    });

    it('imports what the reader read before as it did', async () => {
      const lf = new TextDecoder().decode(asciiPly(1, '\n'));
      const expected = await importMeshFile('ply', encoder.encode(lf), 'mm');
      for (const text of [
        lf.replace('\n0 0 0\n', '\n0\r0 0\n'),
        lf.replaceAll('\n', '\r\n').replace('\r\n0 0 0\r\n', '\r\n0\r0 0\r\n'),
        lf.replaceAll('\n', '\r').replace('format ascii', 'format\u00a0ascii'),
        lf.replace('ply\n', 'ply\r \n').replace('\n0 0 0\n', '\n0\r0 0\n'),
        lf.slice(0, lf.indexOf('end_header\n') + 11) +
          lf.slice(lf.indexOf('end_header\n') + 11).replaceAll('\n', '\r')
      ]) {
        expect(await importMeshFile('ply', encoder.encode(text), 'mm')).toEqual(
          expected
        );
      }
    });
  }
);
