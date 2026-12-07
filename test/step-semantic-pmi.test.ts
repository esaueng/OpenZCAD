import { describe, expect, it, vi } from 'vitest';
import {
  mayHoldStepSemanticPmi,
  stepSemanticPmi,
  stepSemanticPmiNotice
} from '@openzcad/io-step';

/**
 * #2264: the import reads no semantic PMI, so it counts what a file declares
 * and says it was left out. A hand-written AP242 DATA section: two datum
 * features (one a complex instance), a simple and a complex tolerance, a
 * size and an angular location, and decoys a scan must not count.
 */
const DATA = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('DATUM_FEATURE(#1) in a header string'),'2;1');",
  'ENDSEC;',
  'DATA;',
  "#1 = PRODUCT_DEFINITION_SHAPE('', '', #2);",
  "#10 = DATUM_FEATURE('datum feature A', '', #1, .T.);",
  "#11 = ( COMPOSITE_SHAPE_ASPECT() DATUM_FEATURE() SHAPE_ASPECT('B', '', #1, .T.) );",
  "#12 = DATUM('datum A', '', #1, .F., 'A');",
  "#20 = PERPENDICULARITY_TOLERANCE('perpendicularity', '', #30, #10, (#40));",
  "#21 = ( GEOMETRIC_TOLERANCE('position', '', #30, #10) GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#40)) POSITION_TOLERANCE() );",
  "#22 = DIMENSIONAL_SIZE(#10, 'diameter');",
  "#23 = ANGULAR_LOCATION('', '', #10, #11, .EQUAL.);",
  // Decoys: a typed value inside attributes, a string, a comment.
  '#30 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.05), #31);',
  "#32 = SHAPE_ASPECT('FLATNESS_TOLERANCE(#1)', '', #1, .F.);",
  '/* #33 = DATUM_FEATURE(#1); */',
  "#40 = DATUM_SYSTEM('A', '', #1, ());",
  'ENDSEC;',
  'END-ISO-10303-21;'
].join('\n');

describe('STEP semantic PMI scan (#2264)', () => {
  it('counts each instance once by its own type', () => {
    expect(stepSemanticPmi(DATA)).toEqual({
      datumFeatures: 2,
      geometricTolerances: 2,
      dimensions: 2
    });
    expect(mayHoldStepSemanticPmi(new TextEncoder().encode(DATA))).toBe(true);
  });

  it('finds none in a file that only names them in strings', () => {
    const plain = [
      'ISO-10303-21;',
      'HEADER;',
      'ENDSEC;',
      'DATA;',
      "#1 = PRODUCT('DATUM_FEATURE(#2)', 'TOLERANCE', '', ());",
      'ENDSEC;',
      'END-ISO-10303-21;'
    ].join('\n');
    expect(stepSemanticPmi(plain)).toBeNull();
    const none = new TextEncoder().encode(
      "DATA;\n#1 = PRODUCT('Bracket', '', '', ());\nENDSEC;"
    );
    expect(mayHoldStepSemanticPmi(none)).toBe(false);
    // Unit entities every inch file has are not PMI and are not decoded.
    const units = new TextEncoder().encode(
      'DATA;\n#6=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);\nENDSEC;'
    );
    expect(mayHoldStepSemanticPmi(units)).toBe(false);
    // Lower-case entity names are still found.
    expect(
      mayHoldStepSemanticPmi(
        new TextEncoder().encode("#1 = flatness_tolerance('', '', #2, #3);")
      )
    ).toBe(true);
  });

  it('names what was left out, and nothing when there was none', () => {
    expect(
      stepSemanticPmiNotice({
        datumFeatures: 4,
        geometricTolerances: 2,
        dimensions: 0
      })
    ).toBe(
      ' Its semantic PMI was not imported: 4 datum features and 2 geometric tolerances remain only in the stored source.'
    );
    expect(
      stepSemanticPmiNotice({
        datumFeatures: 0,
        geometricTolerances: 1,
        dimensions: 0
      })
    ).toBe(
      ' Its semantic PMI was not imported: 1 geometric tolerance remains only in the stored source.'
    );
    expect(stepSemanticPmiNotice(null)).toBe('');
  });

  /** A DATA section holding `records`, each on its own line. */
  const file = (...records: string[]) =>
    [
      'ISO-10303-21;',
      'HEADER;',
      'ENDSEC;',
      'DATA;',
      ...records,
      'ENDSEC;'
    ].join('\n');
  const holds = (text: string) =>
    mayHoldStepSemanticPmi(new TextEncoder().encode(text));

  it('ignores line breaks wherever they fall, as Part 21 requires', () => {
    // A line break inside a keyword still names the tolerance ...
    const wrapped = file(
      "#10 = FLATNESS_TOL\r\nERANCE('flatness', '', #30, #11);"
    );
    expect(holds(wrapped)).toBe(true);
    expect(stepSemanticPmi(wrapped)).toEqual({
      datumFeatures: 0,
      geometricTolerances: 1,
      dimensions: 0
    });
    // ... and one inside a comment's opening keeps the comment a comment.
    const commented = file(
      "#1 = PRODUCT('Bracket', '', '', ());",
      "/\n* note; #10004 = FLATNESS_TOLERANCE('', '', #30, #11); */"
    );
    expect(stepSemanticPmi(commented)).toBeNull();
  });

  it('reads AP242 short names as the types they stand for', () => {
    const short = file(
      "#10 = FLTTLR('flatness', '', #30, #11);",
      "#11 = DTMFTR('datum feature A', '', #1, .T.);",
      "#12 = ( GMTTLR('position', '', #30, #11) PSTTLR() );",
      "#13 = DMNSZ(#11, 'diameter');"
    );
    expect(holds(short)).toBe(true);
    expect(stepSemanticPmi(short)).toEqual({
      datumFeatures: 1,
      geometricTolerances: 2,
      dimensions: 1
    });
  });

  it('counts an externally defined dimension and the WITH_ tolerance subtypes', () => {
    const subtypes = file(
      "#10 = EXTERNALLY_DEFINED_DIMENSION_DEFINITION(#11, 'size', #40);",
      '#12 = ( GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT(#50) UNEQUALLY_DISPOSED_GEOMETRIC_TOLERANCE(#51) );',
      "#13 = DIMENSIONAL_SIZE_WITH_DATUM_FEATURE('', '', #1, .T., #11, 'diameter');"
    );
    expect(holds(file(subtypes.split('\n')[4]!))).toBe(true);
    expect(stepSemanticPmi(subtypes)).toEqual({
      datumFeatures: 1,
      geometricTolerances: 1,
      dimensions: 1
    });
  });

  it('pre-checks overlapping and broken names without missing one', () => {
    expect(holds('DIMENSIONAL_SIZDIMENSIONAL_LOCATION')).toBe(true);
    expect(holds('DATUM_FEATUDATUM_TARGET')).toBe(true);
    expect(holds('FLTTFLTTLR')).toBe(true);
    expect(holds('pst\nt\r\nlr')).toBe(true);
    expect(
      holds(
        'DIMENSIONAL_EXPONENTS GEOMETRIC_REPRESENTATION_CONTEXT DATUM_SYSTEM'
      )
    ).toBe(false);
  });

  it('reads every AP242 short name the reader table gives a PMI type', () => {
    const short = file(
      "#10 = GTWDR('position', '', #30, #11);",
      "#11 = GTWDU('flatness', '', #30, #11);",
      "#12 = DLWP('', '', #1, #2, #3);"
    );
    for (const record of short.split('\n').slice(4, 7)) {
      expect(holds(file(record))).toBe(true);
    }
    expect(stepSemanticPmi(short)).toEqual({
      datumFeatures: 0,
      geometricTolerances: 2,
      dimensions: 1
    });
  });

  it('counts the group and normal-constraint subtypes', () => {
    const tolerance =
      "#10 = GROUP_GEOMETRIC_TOLERANCE_WITH_DATUM_SYSTEM_REFERENCE('', '', #30, #11, (#40));";
    const dimension =
      "#11 = DIMENSIONAL_LOCATION_WITH_NORMAL_CONSTRAINT('', '', #1, #2, .T.);";
    expect(holds(file(tolerance))).toBe(true);
    expect(holds(file(dimension))).toBe(true);
    expect(stepSemanticPmi(file(tolerance, dimension))).toEqual({
      datumFeatures: 0,
      geometricTolerances: 1,
      dimensions: 1
    });
  });

  it('ignores DEL and the octets 0xF5-0xFF wherever they fall (§5.2)', () => {
    const bytes = (text: string, at: number, octet: number) => {
      const encoded = new TextEncoder().encode(text);
      return Uint8Array.from([
        ...encoded.subarray(0, at),
        octet,
        ...encoded.subarray(at)
      ]);
    };
    const record = "#10 = FLATNESS_TOLERANCE('flatness', '', #30, #11);";
    const split = file(record).indexOf('TOL') + 3;
    for (const octet of [0x7f, 0xf5, 0xff]) {
      const raw = bytes(file(record), split, octet);
      expect(mayHoldStepSemanticPmi(raw)).toBe(true);
      expect(stepSemanticPmi(raw)).toEqual({
        datumFeatures: 0,
        geometricTolerances: 1,
        dimensions: 0
      });
    }
    // An ignored octet inside a comment's opening keeps it a comment ...
    const commented = file(
      "#1 = PRODUCT('Bracket', '', '', ());",
      "/\u007f* note; #10004 = FLATNESS_TOLERANCE('', '', #30, #11); */"
    );
    expect(stepSemanticPmi(commented)).toBeNull();
    // ... and one between two quotes keeps an escaped quote in its string.
    const quoted = file(
      "#1 = PRODUCT('it'\u007f's; #10004 = FLATNESS_TOLERANCE(', '', '', ());"
    );
    expect(stepSemanticPmi(quoted)).toBeNull();
  });

  it('keeps a literal U+FFFD in a comment apart from an ignored octet', () => {
    const tolerance = "#10 = FLATNESS_TOLERANCE('', '', #30, #11);";
    // "*\uFFFD/" is no comment terminator: U+FFFD is a character there ...
    expect(stepSemanticPmi(file("/* *\uFFFD/ ' */", tolerance))).toEqual({
      datumFeatures: 0,
      geometricTolerances: 1,
      dimensions: 0
    });
    expect(stepSemanticPmi(file(`/* *\uFFFD/ ; ${tolerance} */`))).toBeNull();
    // ... while an ignored 0xF5 inside a character in a comment is skipped.
    const encoded = new TextEncoder().encode(
      file("/* caf\u00e9 ' */", tolerance)
    );
    const e = encoded.indexOf(0xc3);
    const split = Uint8Array.from([
      ...encoded.subarray(0, e + 1),
      0xf5,
      ...encoded.subarray(e + 1)
    ]);
    expect(stepSemanticPmi(split)?.geometricTolerances).toBe(1);
  });

  it('finds DATA and ENDSEC between comments', () => {
    const tolerance = "#10=FLATNESS_TOLERANCE('','',#30,#11);";
    expect(stepSemanticPmi(`/*a*//*b*//*c*/DATA;${tolerance}ENDSEC;`)).toEqual({
      datumFeatures: 0,
      geometricTolerances: 1,
      dimensions: 0
    });
    expect(
      stepSemanticPmi(`DATA;EnDsEc/*a*//*b*//*c*/;${tolerance}`)
    ).toBeNull();
  });

  it('decodes only the statements that may declare PMI', () => {
    const description = `'${'x'.repeat(256)}'`;
    const header = `FILE_DESCRIPTION((${Array(512).fill(description).join(',')}),'2;1');`;
    const text = [
      'ISO-10303-21;',
      'HEADER;',
      header,
      'ENDSEC;',
      'DATA;',
      `#1=PRODUCT(${description},'','',());`,
      "#10=FLATNESS_TOLERANCE('','',#30,#11);",
      'ENDSEC;'
    ].join('\n');
    const decode = vi.spyOn(TextDecoder.prototype, 'decode');
    try {
      expect(stepSemanticPmi(text)?.geometricTolerances).toBe(1);
      const decoded = decode.mock.calls.reduce(
        (total, [input]) => total + ((input as Uint8Array)?.byteLength ?? 0),
        0
      );
      expect(decoded).toBeLessThan(200);
    } finally {
      decode.mockRestore();
    }
  });

  it('pre-checks names in any case, like the reader', () => {
    const mixed = file("#10 = Flatness_Tolerance('', '', #30, #11);");
    expect(holds(mixed)).toBe(true);
    expect(stepSemanticPmi(mixed)?.geometricTolerances).toBe(1);
  });
});
