import { describe, expect, it } from 'vitest';
import { flatStepProductNames } from '../packages/io-step/src/flat-product-names';

function product(id: number, name: string, rep: number): string {
  return `
#${id}=PRODUCT('catalogue id','${name}','',(#1));
#${id + 1}=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',#${id},.MADE.);
#${id + 2}=PRODUCT_DEFINITION('','',#${id + 1},#1);
#${id + 3}=PRODUCT_DEFINITION_SHAPE('','',#${id + 2});
#${id + 4}=SHAPE_DEFINITION_REPRESENTATION(#${id + 3},#${rep});`;
}

function step(data: string): string {
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic test'),'2;1');
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;`;
}

describe('flat STEP product names', () => {
  const assembly = step(`
${product(100, 'Assembly', 210)}
${product(110, "Pin''s tip; #2", 211)}
${product(120, 'Plate', 212)}
${product(130, "Pin''s tip; #2", 213)}
/* #1 = MANIFOLD_SOLID_BREP('Not a root',#7); */
#304 = MANIFOLD_SOLID_BREP('Plate solid',#1);
#302 = BREP_WITH_VOIDS('',#1,(#2));
#301 = (MANIFOLD_SOLID_BREP(#1) BREP_WITH_VOIDS((#2)) REPRESENTATION_ITEM(''));
#303 = MANIFOLD_SOLID_BREP('',#1);
#305 = MANIFOLD_SOLID_BREP('',#1);
#210 = SHAPE_REPRESENTATION('',(#251,#252,#253,#254),#1);
#211 = SHAPE_REPRESENTATION('',(#1),#1);
#212 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#304),#1);
#213 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#302),#1);
#214 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#215 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#303),#1);
#216 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#305),#1);
#220 = SHAPE_REPRESENTATION_RELATIONSHIP('','',#211,#214);
#241 = REPRESENTATION_MAP(#1,#211);
#242 = REPRESENTATION_MAP(#1,#212);
#243 = REPRESENTATION_MAP(#1,#213);
#244 = REPRESENTATION_MAP(#1,#215);
#251 = MAPPED_ITEM('',#241,#1);
#252 = MAPPED_ITEM('',#242,#1);
#253 = MAPPED_ITEM('',#243,#1);
#254 = MAPPED_ITEM('',#244,#1);
#255 = MAPPED_ITEM('',#241,#1);`);

  it('uses numeric B-rep order, keeps duplicate names, and follows mapped items to the nearest owner', () => {
    expect(flatStepProductNames(assembly, 5, [0, 1, 2, 3, 4])).toEqual([
      "Pin's tip; #2",
      "Pin's tip; #2",
      'Assembly',
      'Plate',
      null
    ]);
    // Rejected roots do not renumber the remaining solids.
    expect(flatStepProductNames(assembly, 5, [1, 3])).toEqual([
      "Pin's tip; #2",
      'Plate'
    ]);
  });

  it('does not assign a product when equally close owners compete', () => {
    const ambiguous = step(`
${product(100, 'Left', 210)}
${product(110, 'Right', 211)}
#210=SHAPE_REPRESENTATION('',(#251),#1);
#211=SHAPE_REPRESENTATION('',(#251),#1);
#212=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#241=REPRESENTATION_MAP(#1,#212);
#251=MAPPED_ITEM('',#241,#1);
#301=MANIFOLD_SOLID_BREP('',#1);`);
    expect(flatStepProductNames(ambiguous, 1, [0])).toEqual([null]);
  });

  it('uses the child-to-parent direction of a transformed relationship', () => {
    const transformed = step(`
${product(110, 'Owner', 211)}
#210=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#211=SHAPE_REPRESENTATION('',(#1),#1);
#240=(REPRESENTATION_RELATIONSHIP('','',#210,#211)
REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#1)
SHAPE_REPRESENTATION_RELATIONSHIP());
#301=MANIFOLD_SOLID_BREP('',#1);`);
    expect(flatStepProductNames(transformed, 1, [0])).toEqual(['Owner']);
  });

  it('does not let a placed part inherit its assembly when its own product is unreadable', () => {
    const subtyped = step(`
${product(100, 'Assembly', 210)}
#110=PRODUCT('bolt','Bolt','',(#1));
#111=PRODUCT_DEFINITION_FORMATION('','',#110);
#112=PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS('','',#111,#1,());
#113=PRODUCT_DEFINITION_SHAPE('','',#112);
#114=SHAPE_DEFINITION_REPRESENTATION(#113,#211);
#210=SHAPE_REPRESENTATION('',(#251),#1);
#211=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#241=REPRESENTATION_MAP(#1,#211);
#251=MAPPED_ITEM('',#241,#1);
#301=MANIFOLD_SOLID_BREP('',#1);`);
    expect(flatStepProductNames(subtyped, 1, [0])).toEqual([null]);
  });

  it('keeps a resolved name beside other definitions of the same representation', () => {
    const aspect = step(`
${product(110, 'Bolt', 211)}
#120=SHAPE_ASPECT('thread','',#113,.F.);
#121=PROPERTY_DEFINITION('','',#120);
#122=SHAPE_DEFINITION_REPRESENTATION(#121,#211);
#130=PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS('','',#111,#1,());
#131=PRODUCT_DEFINITION_SHAPE('','',#130);
#132=SHAPE_DEFINITION_REPRESENTATION(#131,#211);
#211=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#301=MANIFOLD_SOLID_BREP('',#1);`);
    expect(flatStepProductNames(aspect, 1, [0])).toEqual(['Bolt']);
  });

  it('reads every edition 3 data section, named or not (#2797)', () => {
    const schema = "('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF')";
    const sections = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('DATA; ENDSEC;'),'3;1');
ENDSEC;
ANCHOR;
<plate> = #120;
ENDSEC;
DATA('products; ENDSEC;',${schema});
${product(110, 'Bolt', 211)}
${product(120, 'Plate', 212)}
ENDSEC;
DATA;
#211=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#302),#1);
#302=MANIFOLD_SOLID_BREP('',#1);
ENDSEC;
DATA('plate',${schema});
#212=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#301=MANIFOLD_SOLID_BREP('',#1);
ENDSEC;
SIGNATURE;
MIIBDATA+/ZW5kc2Vj
ENDSEC;
END-ISO-10303-21;`;
    expect(flatStepProductNames(sections, 2, [0, 1])).toEqual([
      'Plate',
      'Bolt'
    ]);
    // A root in a later section still counts against the declared total.
    expect(flatStepProductNames(sections, 1, [0])).toBeUndefined();
  });

  it('reads a resource URI as one token and a header across ignored octets (#2797)', () => {
    const schema = "('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF')";
    const anchored = `ISO-10303-21;
HEADER;
ENDSEC;
ANCHOR;
<photo> = <https://example.org/*part;a'b.jpg>;
ENDSEC;
DATA('solids',${schema});
#1=MANIFOLD_SOLID_BREP('',#9);
ENDSEC;
END-ISO-10303-21;`;
    expect(flatStepProductNames(anchored, 1, [0])).toEqual([null]);
    // Part 21 ignores a control octet inside the DATA keyword.
    const split = `ISO-10303-21;
HEADER;
ENDSEC;
DA\u0001TA('products',${schema});
${product(110, 'Bolt', 211)}
#211=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#301=MANIFOLD_SOLID_BREP('',#1);
END\r\nSEC;
END-ISO-10303-21;`;
    expect(flatStepProductNames(split, 1, [0])).toEqual(['Bolt']);
    // Ignored octets before the keyword, and many inside ENDSEC.
    const leading = split
      .replace('DA\u0001TA', '\u0001 DA\u0001TA')
      .replace('END\r\nSEC', `END${'\n'.repeat(59)}SEC`);
    expect(flatStepProductNames(leading, 1, [0])).toEqual(['Bolt']);
    // A comment whose delimiters a line break splits still hides a `<`.
    const commented = step(`
${product(110, 'Bolt', 211)}
/
* < ; */
#211=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#301),#1);
#301=MANIFOLD_SOLID_BREP('',#1);
/* > *
/`).replace('ENDSEC;\nDATA;', '/\n* < *\n/ENDSEC;\nDATA;');
    expect(flatStepProductNames(commented, 1, [0])).toEqual(['Bolt']);
  });

  it('does not align by position when the declared root count disagrees', () => {
    expect(flatStepProductNames(assembly, 6, [0, 1])).toBeUndefined();
    expect(flatStepProductNames(assembly, 4, [0, 1])).toBeUndefined();
    expect(flatStepProductNames(assembly, 5, [5])).toBeUndefined();
  });
});
