import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { firstStepProductName, parseStepMetadata } from '@openzcad/io-step';

/**
 * `parseStepMetadata` is the cheap textual scan the upload flow runs before any
 * kernel is loaded, so it has to survive whatever a real STEP file contains and
 * must never claim geometry it has not read.
 */
describe('STEP metadata parsing', () => {
  it('resumes at real keywords after long runs of quoted and commented names', () => {
    const noise = [
      "#7=DESCRIPTIVE_REPRESENTATION_ITEM('','PRODUCT(''ignored'')');",
      "/* COLOUR_RGB('old',1.,0.,0.) */",
      `"PRODUCT('binary')" <PRODUCT('uri')>`
    ].join('\n').repeat(500);
    const text = noise + " #8=colour_rgb('Red',1.,0.,0.);" +
      noise + " #9=product('Plate','', '', (#1));";
    expect(parseStepMetadata('dense.step', text)).toEqual({
      name: 'dense.step',
      products: ['Plate'],
      colors: ['Red']
    });
    expect(firstStepProductName(text)).toBe('Plate');
    expect(firstStepProductName(noise)).toBeUndefined();
  });

  it('skips false candidates across geometry and stops naming at the first usable product', () => {
    const text = [
      "#1=PRODUCT('','empty','',(#1));",
      "#2=COLOUR_RGB('PRODUCT(''red'')',1.,0.,0.);",
      "#3=CARTESIAN_POINT('',(1.,2.,3.));\n".repeat(10_000),
      "/* ' PRODUCT('old') */",
      "<PRODUCT('uri')>",
      `"PRODUCT('binary')"`,
      "#4=PRODUCT /* comment */ ( 'O''Ring','seal','',(#1));",
      "#5=PRODUCT('Plate','plate','',(#1));"
    ].join('\n');
    expect(firstStepProductName(text)).toBe("O'Ring");
    expect(parseStepMetadata('assembly.step', text)).toEqual({
      name: 'assembly.step',
      products: ["O'Ring", 'Plate'],
      colors: ["PRODUCT('red')"]
    });
  });

  it('leaves file-stem fallback to the importer when there is no usable product', () => {
    expect(firstStepProductName("/* PRODUCT('old') */ PRODUCT('')")).toBeUndefined();
    expect(firstStepProductName("#1=COLOUR_RGB('blue',0.,0.,1.);")).toBeUndefined();
  });

  it('extracts product names from a kernel-written export', () => {
    const text = readFileSync(resolve('samples/parametric-bracket.step'), 'utf8');
    const metadata = parseStepMetadata('parametric-bracket.step', text);
    expect(metadata.name).toBe('parametric-bracket.step');
    expect(metadata.products.length).toBeGreaterThan(0);
  });

  it('extracts every product of a multi-part assembly', () => {
    const text = readFileSync(resolve('samples/simple-assembly.step'), 'utf8');
    const metadata = parseStepMetadata('simple-assembly.step', text);
    expect(metadata.products).toContain('Simple Block');
  });

  it('names unnamed colours instead of dropping them', () => {
    const metadata = parseStepMetadata(
      'colours.step',
      "#1=COLOUR_RGB('',0.1,0.2,0.3);\n#2=COLOUR_RGB('Anodised Red',1.,0.,0.);"
    );
    expect(metadata.colors).toEqual(['unnamed', 'Anodised Red']);
  });

  it('returns empty lists for a file with no products or colours', () => {
    const metadata = parseStepMetadata('empty.step', 'ISO-10303-21;\nEND-ISO-10303-21;');
    expect(metadata).toEqual({ name: 'empty.step', products: [], colors: [] });
  });

  it('caps collected labels so a crafted file cannot balloon memory', () => {
    // 2 000 tiny matches in well under a megabyte of file must not become
    // 2 000 collected strings; the scan feeds UI labels, and the first
    // entries are the only ones a user can meaningfully see.
    const text = Array.from(
      { length: 2_000 },
      (_, index) => `#${index}=PRODUCT('P${index}');`
    ).join('\n');
    const metadata = parseStepMetadata('crafted.step', text);
    expect(metadata.products.length).toBe(1_000);
    expect(metadata.products[0]).toBe('P0');
  });

  it('caps colours independently of products', () => {
    const text = [
      ...Array.from(
        { length: 1_500 },
        (_, index) => `#${index}=COLOUR_RGB('C${index}',0.,0.,0.);`
      ),
      "#9999=PRODUCT('Late product','x','',(#1));"
    ].join('\n');
    const metadata = parseStepMetadata('colours.step', text);
    expect(metadata.colors.length).toBe(1_000);
    expect(metadata.colors.at(-1)).toBe('C999');
    expect(metadata.products).toEqual(['Late product']);
    expect(firstStepProductName(text)).toBe('Late product');
  });

  it('reads only entity records, not comments, strings or longer keywords', () => {
    const text = [
      "/* #1=PRODUCT('Ghost','Ghost','',(#9)); COLOUR_RGB('Ghost',0.,0.,0.); */",
      "#2=PRODUCT_DEFINITION('PRODUCT(''Fake'')','',#3,#4);",
      "#5=APPLIED_PRODUCT('Prefixed');",
      "#6=!PRODUCT('User defined');",
      "#7=PRODUCT('Real','Real','',(#9));",
      "#8=DRAUGHTING_PRE_DEFINED_COLOUR('COLOUR_RGB(''Fake'')');"
    ].join('\n');
    expect(parseStepMetadata('noise.step', text)).toEqual({
      name: 'noise.step',
      products: ['Real'],
      colors: []
    });
  });

  it("decodes doubled quotes instead of truncating O''Ring", () => {
    const metadata = parseStepMetadata(
      'quotes.step',
      "#1=PRODUCT('O''Ring','O''Ring','',(#9));\n" +
        "#2=COLOUR_RGB('Owner''s red',1.,0.,0.);\n" +
        "#3=PRODUCT('''Quoted''','x','',(#9));"
    );
    expect(metadata.products).toEqual(["O'Ring", "'Quoted'"]);
    expect(metadata.colors).toEqual(["Owner's red"]);
  });

  it('accepts whitespace and comments between the keyword and its string', () => {
    const metadata = parseStepMetadata(
      'spaced.step',
      "#1=PRODUCT ( 'Plate','Plate','',(#9));\n" +
        "#2 = PRODUCT(\n  'Bracket','Bracket','',(#9));\n" +
        "#3=PRODUCT /* id */ ('Pin','Pin','',(#9));\n" +
        "#4=COLOUR_RGB ( 'Teal',0.,0.5,0.5);\n" +
        "#5=COLOUR_RGB(\r\n'',0.,0.,0.);\n" +
        "#6=(COLOUR_RGB('Complex',1.,1.,1.) REPRESENTATION_ITEM('x'));"
    );
    expect(metadata.products).toEqual(['Plate', 'Bracket', 'Pin']);
    expect(metadata.colors).toEqual(['Teal', 'unnamed', 'Complex']);
  });

  it('decodes Part 21 Unicode escapes in labels', () => {
    const metadata = parseStepMetadata(
      'unicode.step',
      "#1=PRODUCT('Gr\\X2\\00FC\\X0\\n','x','',(#9));"
    );
    expect(metadata.products).toEqual(['Grün']);
  });

  it('skips non-string identifiers and stops at an unterminated string', () => {
    const metadata = parseStepMetadata(
      'odd.step',
      "#1=PRODUCT($,'x','',(#9));\n#2=PRODUCT('','x','',(#9));\n" +
        "#3=COLOUR_RGB(*,0.,0.,0.);\n#4=PRODUCT('Kept','x','',(#9));\n" +
        "#5=PRODUCT('Open"
    );
    expect(metadata).toEqual({
      name: 'odd.step',
      products: ['Kept'],
      colors: []
    });
  });
});
