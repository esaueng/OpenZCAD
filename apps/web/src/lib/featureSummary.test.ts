import { describe, expect, it } from 'vitest';
import type {
  EdgeTopologyReferenceV5,
  EdgeWitnessV1,
  FeatureData,
  FeatureId,
  FeatureNode
} from '@openzcad/shared';
import { featureRowValue, featureValueSummary } from './featureSummary';

function feature(
  data: Partial<FeatureData> & Pick<FeatureData, 'featureKind'>
) {
  return { data } as unknown as FeatureNode;
}

describe('featureValueSummary', () => {
  it('reads a box as width × depth × height in document units', () => {
    const box = feature({
      featureKind: 'primitive',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 10 }
    });
    expect(featureValueSummary(box, {}, 'mm')).toBe('40 × 20 × 10 mm');
    expect(featureValueSummary(box, {}, 'inch')).toBe('40 × 20 × 10 in');
  });

  it('evaluates parameter expressions against the scope', () => {
    const cylinder = feature({
      featureKind: 'primitive',
      primitiveKind: 'cylinder',
      dimensions: { radius: 'cylinder_radius', height: 'cylinder_radius * 2' }
    });
    expect(featureValueSummary(cylinder, { cylinder_radius: 8 }, 'mm')).toBe(
      'r 8 · h 16 mm'
    );
  });

  it('summarises a datum offset as a length, unit suffix and all', () => {
    const datum = feature({
      featureKind: 'datum-plane',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: '1 in',
        reverseNormal: true
      }
    });
    expect(featureValueSummary(datum, {}, 'mm')).toBe('25.4 mm flipped');
  });

  it('shows nothing rather than a guess when a value does not evaluate', () => {
    const fillet = feature({ featureKind: 'fillet', radius: 'missing_param' });
    expect(featureValueSummary(fillet, {}, 'mm')).toBeNull();
  });

  it('names the extrude variants', () => {
    expect(
      featureValueSummary(
        feature({ featureKind: 'extrude', distance: 12 }),
        {},
        'mm'
      )
    ).toBe('12 mm');
    expect(
      featureValueSummary(
        feature({ featureKind: 'extrude', distance: 12, symmetric: true }),
        {},
        'mm'
      )
    ).toBe('12 mm symmetric');
    expect(
      featureValueSummary(
        feature({ featureKind: 'extrude', distance: 12, backDistance: 3 }),
        {},
        'cm'
      )
    ).toBe('12 + 3 cm');
    expect(
      featureValueSummary(
        feature({ featureKind: 'extrude', distance: 12, backDistance: 0 }),
        {},
        'mm'
      )
    ).toBe('12 mm');
    // F01: a through-all cut shows its extent, not the dormant distance.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'extrude',
          distance: 12,
          operation: 'cut',
          endCondition: 'through-all',
          throughAllSide: 'forward'
        } as never),
        {},
        'mm'
      )
    ).toBe('Through all');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'extrude',
          distance: 12,
          operation: 'cut',
          endCondition: 'through-all',
          throughAllSide: 'both'
        } as never),
        {},
        'mm'
      )
    ).toBe('Through all, both sides');
    // F01 (v29): to-face reads as its extent; a draft rides after it.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'extrude',
          distance: 1,
          endCondition: 'to-face',
          toFace: {}
        } as never),
        {},
        'mm'
      )
    ).toBe('To face');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'extrude',
          distance: 1,
          endCondition: 'to-face',
          toFace: {},
          draftAngleDeg: 3
        } as never),
        {},
        'mm'
      )
    ).toBe('To face · 3° draft');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'extrude',
          distance: 12,
          draftAngleDeg: -2
        } as never),
        {},
        'mm'
      )
    ).toBe('12 mm · -2° draft');
  });

  it.each([
    ['mm', '50.8', '12.7', 'mm'],
    ['cm', '5.08', '1.27', 'cm'],
    ['inch', '2', '0.5', 'in']
  ] as const)(
    'summarizes authored extrusion units in a %s document',
    (units, distance, back, label) => {
      const data = {
        featureKind: 'extrude' as const,
        distance: '1 in + 25.4 mm'
      };
      expect(featureValueSummary(feature(data), {}, units)).toBe(
        `${distance} ${label}`
      );
      expect(
        featureValueSummary(feature({ ...data, symmetric: true }), {}, units)
      ).toBe(`${distance} ${label} symmetric`);
      expect(
        featureValueSummary(
          feature({ ...data, backDistance: '12.7 mm' }),
          {},
          units
        )
      ).toBe(`${distance} + ${back} ${label}`);
      expect(
        featureValueSummary(
          feature({ ...data, backDistance: '0 mm' }),
          {},
          units
        )
      ).toBe(`${distance} ${label}`);
      expect(
        featureValueSummary(
          feature({ featureKind: 'extrude', distance: 12, backDistance: 3 }),
          {},
          units
        )
      ).toBe(`12 + 3 ${label}`);
    }
  );

  it('keeps typed extrusion summaries fail-closed without dropping an invalid back distance', () => {
    expect(
      featureValueSummary(
        feature({ featureKind: 'extrude', distance: '12 mm' }),
        {},
        'mm'
      )
    ).toBe('12 mm');
    for (const invalid of ['missing + 1 mm', '30 deg', '(2 mm) * (3 mm)']) {
      expect(
        featureValueSummary(
          feature({ featureKind: 'extrude', distance: invalid }),
          {},
          'mm'
        )
      ).toBeNull();
      expect(
        featureValueSummary(
          feature({
            featureKind: 'extrude',
            distance: '12 mm',
            backDistance: invalid
          }),
          {},
          'mm'
        )
      ).toBeNull();
    }
  });

  it('treats an absent revolve angle as a full turn', () => {
    expect(
      featureValueSummary(feature({ featureKind: 'revolve' }), {}, 'mm')
    ).toBe('360°');
  });

  // #2283: a variable fillet's stations are part of its summary, wherever
  // their radii sit against the end radii.
  it.each([
    [
      'above both ends',
      [{ at: 0.3, radius: 4 }],
      'R 1 → 4 → 3 mm · station 30%'
    ],
    [
      'below both ends',
      [{ at: 0.5, radius: 0.5 }],
      'R 1 → 0.5 → 3 mm · station 50%'
    ],
    [
      'between the ends',
      [{ at: 0.25, radius: 2 }],
      'R 1 → 2 → 3 mm · station 25%'
    ],
    [
      'several, in order along the edge',
      [
        { at: 0.7, radius: 'mid' },
        { at: 0.2, radius: 5 }
      ],
      'R 1 → 5 → 0.25 → 3 mm · stations 20%, 70%'
    ]
  ] as const)('reads a fillet station %s', (_, radiusStations, expected) => {
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7],
          radius: 1,
          endRadius: 3,
          radiusLaw: 'scurve',
          radiusStations: radiusStations.map((s) => ({ ...s }))
        }),
        { mid: 0.25 },
        'mm'
      )
    ).toBe(expected);
  });

  it('keeps a fillet station in the shown unit', () => {
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7],
          radius: 25.4,
          endRadius: 76.2,
          radiusStations: [{ at: 1 / 3, radius: 101.6 }]
        }),
        {},
        'mm',
        undefined,
        'inch'
      )
    ).toBe('R 1 → 4 → 3 in · station 33.333%');
  });

  // #2283 review: `at` runs from witness end 0, which holds endRadius on an
  // edge run backwards; positions read from the end radius holds.
  it('reads fillet stations from the start radius on an edge run backwards', () => {
    const summary = (edgeRuns: boolean[]) =>
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: edgeRuns.map((_, i) => 7 + i),
          radius: 1,
          endRadius: 3,
          radiusStations: [
            { at: 0.3, radius: 4 },
            { at: 0.6, radius: 2 }
          ],
          edgeRuns
        }),
        {},
        'mm'
      );
    expect(summary([false])).toBe('R 1 → 2 → 4 → 3 mm · stations 40%, 70%');
    expect(summary([true])).toBe('R 1 → 4 → 2 → 3 mm · stations 30%, 60%');
    // Edges run both ways share no start: the range the stations span.
    expect(summary([true, false])).toBe('R 1–4 mm · 2 stations · 2 edges');
  });

  // #2283 re-check: a radius that does not resolve never narrows a range,
  // and a radius reads as the build reads it, its dimension unchecked.
  it('never narrows a fillet range over an unresolved radius', () => {
    const fillet = (data: Partial<FeatureData>) =>
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7, 8],
          ...data
        } as FeatureData),
        { divisor: 0 },
        'mm'
      );
    expect(
      fillet({
        radius: 1,
        endRadius: 3,
        edgeRuns: [true, false],
        radiusStations: [{ at: 0.5, radius: '6 / divisor' }]
      })
    ).toBeNull();
    expect(
      fillet({
        radius: 1,
        endRadius: 3,
        edgeRuns: [true, true],
        vertexRadii: [
          { edge: 0, end: 0, radius: 'missing' },
          { edge: 0, end: 1, radius: 0.5 }
        ]
      })
    ).toBeNull();
    expect(fillet({ edgeHashes: [7], radius: '2 deg' })).toBe('R 2 mm');
  });

  // #2283 review: a station typed with a unit reads as it builds.
  it('reads a unit-suffixed fillet station', () => {
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7],
          radius: 1,
          endRadius: 3,
          radiusStations: [{ at: 0.3, radius: '4 mm' }]
        }),
        {},
        'mm'
      )
    ).toBe('R 1 → 4 → 3 mm · station 30%');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7],
          radius: 1,
          endRadius: 1,
          vertexRadii: [
            { edge: 0, end: 0, radius: '0.5 mm' },
            { edge: 0, end: 1, radius: '0.2 in' }
          ]
        }),
        {},
        'mm'
      )
    ).toBe('R 0.5–5.08 mm by corner');
  });

  // #2283: a per-corner range counts the ends no corner names and the
  // stations, not just the named corners.
  it('reads a per-corner fillet range over every radius it reaches', () => {
    const corner = (data: Partial<FeatureData>) =>
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          edgeHashes: [7, 8],
          radius: 1,
          endRadius: 2,
          vertexRadii: [
            { edge: 0, end: 0, radius: 0.5 },
            { edge: 0, end: 1, radius: 0.5 },
            { edge: 1, end: 0, radius: 0.5 }
          ],
          ...data
        } as FeatureData),
        {},
        'mm'
      );
    // Edge 1 ran end 0 → 1, so its unnamed end 1 keeps endRadius.
    expect(corner({ edgeRuns: [true, true] })).toBe(
      'R 0.5–2 mm by corner · 2 edges'
    );
    // Run backwards, the unnamed end is the edge's start: radius.
    expect(corner({ edgeRuns: [true, false] })).toBe(
      'R 0.5–1 mm by corner · 2 edges'
    );
    expect(
      corner({
        edgeRuns: [true, true],
        radiusStations: [{ at: 0.5, radius: 6 }]
      })
    ).toBe('R 0.5–6 mm by corner · 2 edges');
  });

  it('writes holes, fillets, chamfers and patterns compactly', () => {
    expect(
      featureValueSummary(
        feature({ featureKind: 'hole', diameter: 5, depthMode: 'through' }),
        {},
        'mm'
      )
    ).toBe('⌀ 5 mm through');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'hole',
          diameter: 5,
          depthMode: 'blind',
          depth: 8
        }),
        {},
        'mm'
      )
    ).toBe('⌀ 5 × 8 mm');
    expect(
      featureValueSummary(
        feature({ featureKind: 'fillet', radius: 1, endRadius: 2.5 }),
        {},
        'mm'
      )
    ).toBe('R 1–2.5 mm');
    // M03 (v151): a per-corner fillet reads its corners' range.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          radius: 1,
          endRadius: 1,
          vertexRadii: [
            { edge: 0, end: 0, radius: 0.5 },
            { edge: 0, end: 1, radius: 'r' }
          ]
        }),
        { r: 3 },
        'mm'
      )
    ).toBe('R 0.5–3 mm by corner');
    expect(
      featureValueSummary(
        feature({ featureKind: 'chamfer', distance: 1.5, angleDeg: 30 }),
        {},
        'mm'
      )
    ).toBe('1.5 mm × 30°');
    expect(
      featureValueSummary(
        feature({ featureKind: 'pattern', patternKind: 'grid', count: 3 }),
        {},
        'mm'
      )
    ).toBe('3 × 3');
    expect(
      featureValueSummary(
        feature({ featureKind: 'pattern', patternKind: 'linear', count: 4 }),
        {},
        'mm'
      )
    ).toBe('× 4');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'pattern',
          patternKind: 'grid',
          count: 3,
          count2: 2,
          skippedInstances: ['1-1', '2-0']
        }),
        {},
        'mm'
      )
    ).toBe('3 × 2 · 2 skipped');
    // M02 (schema v163): a third direction's layers, and a uniform ring.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'pattern',
          patternKind: 'grid',
          count: 3,
          count2: 2,
          axis3: 'z',
          count3: 4,
          spacing3: 10,
          skippedInstances: ['1-1-1']
        }),
        {},
        'mm'
      )
    ).toBe('3 × 2 × 4 · 1 skipped');
    expect(
      featureValueSummary(
        feature({
          featureKind: 'pattern',
          patternKind: 'circular',
          count: 6,
          orientation: 'uniform'
        }),
        {},
        'mm'
      )
    ).toBe('× 6 uniform');
    // M02 (schema v120): a row spaced over its total length says so.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'pattern',
          patternKind: 'linear',
          count: 4,
          spacing: 60,
          spacingMode: 'total'
        }),
        {},
        'mm'
      )
    ).toBe('× 4 over 60 mm');
    // A total typed in inches reads as the length it builds (review).
    expect(
      featureValueSummary(
        feature({
          featureKind: 'pattern',
          patternKind: 'linear',
          count: 4,
          spacing: '2 in',
          spacingMode: 'total'
        }),
        {},
        'mm'
      )
    ).toBe('× 4 over 50.8 mm');
    // M02 (schema v115): a mirror pattern's one reflected copy.
    expect(
      featureValueSummary(
        feature({ featureKind: 'pattern', patternKind: 'mirror', count: 2 }),
        {},
        'mm'
      )
    ).toBe('Mirrored');
  });

  it("counts a linked copy's stamps and leaves other transforms bare (M10)", () => {
    const transform = (data: Partial<FeatureData>) =>
      feature({
        featureKind: 'transform',
        targetBodyId: 'body_source',
        transform: {
          translation: { x: 30, y: 0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 }
        },
        ...data
      } as FeatureData);
    expect(
      featureValueSummary(
        transform({
          copy: true,
          stampBodyIds: ['body_2', 'body_3'] as never
        }),
        {},
        'mm'
      )
    ).toBe('× 3 copies');
    expect(featureValueSummary(transform({ copy: true }), {}, 'mm')).toBeNull();
    expect(featureValueSummary(transform({}), {}, 'mm')).toBeNull();
  });

  it('summarises a worm by its starts and a worm wheel by its worm', () => {
    const gear = (data: Partial<FeatureData>) =>
      feature({ featureKind: 'gear', ...data } as FeatureData);
    expect(
      featureValueSummary(gear({ gearType: 'worm', teeth: 1 }), {}, 'mm')
    ).toBe('Worm, 1 start');
    expect(
      featureValueSummary(gear({ gearType: 'worm', teeth: 3 }), {}, 'mm')
    ).toBe('Worm, 3 starts');
    expect(
      featureValueSummary(
        gear({ gearType: 'worm-wheel', teeth: 30, mateTeeth: 2 }),
        {},
        'mm'
      )
    ).toBe('30 teeth, worm wheel for 2-start worm');
    expect(
      featureValueSummary(
        gear({
          gearType: 'worm-wheel',
          teeth: 30,
          mateTeeth: 2,
          throated: true
        }),
        {},
        'mm'
      )
    ).toBe('30 teeth, throated worm wheel for 2-start worm');
    expect(
      featureValueSummary(
        gear({ gearType: 'enveloping-worm', teeth: 1, mateTeeth: 30 }),
        {},
        'mm'
      )
    ).toBe('Enveloping worm, 1 start, for 30-tooth wheel');
    expect(
      featureValueSummary(
        gear({ gearType: 'enveloping-wheel', teeth: 30, mateTeeth: 1 }),
        {},
        'mm'
      )
    ).toBe('30 teeth, enveloping wheel for 1-start worm');
  });

  it('names a Boolean by its operands, or counts them when it cannot', () => {
    const union = feature({
      featureKind: 'boolean',
      operation: 'union',
      targetBodyIds: ['body_box', 'body_cylinder']
    } as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>);
    const names: Record<string, string> = {
      body_box: 'Box 1',
      body_cylinder: 'Cylinder 1'
    };
    expect(
      featureValueSummary(union, {}, 'mm', (bodyId) => names[bodyId])
    ).toBe('Box 1 + Cylinder 1');
    expect(featureValueSummary(union, {}, 'mm')).toBe('2 bodies');
    const subtract = feature({
      featureKind: 'boolean',
      operation: 'subtract',
      targetBodyIds: ['body_box', 'body_cylinder']
    } as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>);
    expect(
      featureValueSummary(subtract, {}, 'mm', (bodyId) => names[bodyId])
    ).toBe('Box 1 − Cylinder 1');
  });

  it('counts the edges of a blend over several', () => {
    expect(
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          radius: 2,
          edgeHashes: [1, 2, 3, 4, 5]
        }),
        {},
        'mm'
      )
    ).toBe('R 2 mm · 5 edges');
    expect(
      featureValueSummary(
        feature({ featureKind: 'fillet', radius: 2, edgeHashes: [9] }),
        {},
        'mm'
      )
    ).toBe('R 2 mm');
    expect(
      featureValueSummary(
        feature({ featureKind: 'chamfer', distance: 1, edgeHashes: [1, 2] }),
        {},
        'mm'
      )
    ).toBe('1 mm · 2 edges');
  });

  describe('names a rim stored as arcs as the readout does', () => {
    const Q = 1e6;
    /** A quantized point on an r6 circle at height z, `quarter` turns round. */
    const at = (quarter: number, z: number): [number, number, number] => {
      const angle = (quarter * Math.PI) / 2;
      return [
        Math.round(6 * Math.cos(angle) * Q),
        Math.round(6 * Math.sin(angle) * Q),
        Math.round(z * Q)
      ];
    };
    const reference = (
      hash: number,
      witness: EdgeWitnessV1
    ): EdgeTopologyReferenceV5 => ({
      kind: 'edge',
      producingFeatureId: 'feat_union' as FeatureId,
      lineageName: `boolean.edge.${hash}`,
      currentHash: hash,
      witnessVersion: 1,
      witness
    });
    /** Quarter arc `quarter` of the rim at height z, as a stored reference. */
    const arc = (hash: number, quarter: number, z = 28) =>
      reference(hash, {
        curveType: 'CIRCLE',
        length: 3 * Math.PI,
        closed: false,
        endpoints: [at(quarter, z), at(quarter + 1, z)],
        midpoint: at(quarter + 0.5, z)
      });
    const line = (hash: number, from: number, to: number) =>
      reference(hash, {
        curveType: 'LINE',
        length: Math.abs(to - from),
        closed: false,
        endpoints: [
          [from * Q, 0, 0],
          [to * Q, 0, 0]
        ],
        midpoint: [((from + to) / 2) * Q, 0, 0]
      });
    const fillet = (references: EdgeTopologyReferenceV5[], hashes?: number[]) =>
      featureValueSummary(
        feature({
          featureKind: 'fillet',
          radius: 3.8,
          edgeHashes: hashes ?? references.map((r) => r.currentHash),
          edgeReferences: references
        }),
        {},
        'mm'
      );

    it('reads four quarter arcs of one rim as a closed edge', () => {
      expect(fillet([0, 1, 2, 3].map((q) => arc(10 + q, q)))).toBe(
        'R 3.8 mm · closed edge'
      );
      // Chamfers share the naming.
      expect(
        featureValueSummary(
          feature({
            featureKind: 'chamfer',
            distance: 1,
            edgeHashes: [10, 11, 12, 13],
            edgeReferences: [0, 1, 2, 3].map((q) => arc(10 + q, q))
          }),
          {},
          'mm'
        )
      ).toBe('1 mm · closed edge');
    });

    it('counts two rims as two closed edges', () => {
      const rims = [0, 1, 2, 3].flatMap((q) => [
        arc(20 + q, q, 0),
        arc(30 + q, q, 28)
      ]);
      expect(fillet(rims)).toBe('R 3.8 mm · 2 closed edges');
    });

    it('keeps the plain count for an open chain', () => {
      const chain = [0, 1, 2, 3, 4].map((i) => line(40 + i, i, i + 1));
      expect(fillet(chain)).toBe('R 3.8 mm · 5 edges');
    });

    it('shows no count for a single edge', () => {
      expect(fillet([arc(10, 0)])).toBe('R 3.8 mm');
      expect(
        fillet([
          reference(50, {
            curveType: 'CIRCLE',
            length: 12 * Math.PI,
            closed: true,
            center: [0, 0, 28 * Q],
            axis: [0, 0, Q]
          })
        ])
      ).toBe('R 3.8 mm');
    });

    it('falls back to the count when an edge has no stored witness', () => {
      const rim = [0, 1, 2, 3].map((q) => arc(10 + q, q));
      // A hash-only pick, or an older document with no references.
      expect(fillet(rim.slice(0, 3), [10, 11, 12, 13])).toBe(
        'R 3.8 mm · 4 edges'
      );
      expect(
        featureValueSummary(
          feature({
            featureKind: 'fillet',
            radius: 3.8,
            edgeHashes: [10, 11, 12, 13]
          }),
          {},
          'mm'
        )
      ).toBe('R 3.8 mm · 4 edges');
      // A malformed witness from untrusted JSON names nothing.
      const broken = {
        ...rim[3]!,
        witness: { curveType: 'CIRCLE', length: 1, closed: false }
      } as unknown as EdgeTopologyReferenceV5;
      expect(fillet([...rim.slice(0, 3), broken])).toBe('R 3.8 mm · 4 edges');
    });
  });

  it('tells a run of offset-face rows apart by face and signed distance', () => {
    const offset = (
      sourceNormal: { x: number; y: number; z: number },
      value: number,
      lineageName?: string
    ) =>
      feature({
        featureKind: 'direct-edit',
        targetBodyId: 'body_union',
        operation: {
          kind: 'offset-face',
          faceHash: 1,
          sourceSurfaceType: 'plane',
          sourceArea: 1,
          sourceCenter: { x: 0, y: 0, z: 0 },
          sourceNormal,
          offset: value,
          ...(lineageName
            ? {
                faceReference: {
                  kind: 'face',
                  producingFeatureId: 'feat_union',
                  lineageName,
                  currentHash: 1,
                  witnessVersion: 1,
                  witness: {}
                }
              }
            : {})
        }
      } as unknown as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>);
    expect(
      featureValueSummary(offset({ x: 0, y: 0, z: -1 }, 12.5), {}, 'mm')
    ).toBe('Bottom · +12.5 mm');
    expect(
      featureValueSummary(offset({ x: 1, y: 0, z: 0 }, -13.5), {}, 'mm')
    ).toBe('Right · −13.5 mm');
    // A tilted face falls back to the lineage side it was made from.
    expect(
      featureValueSummary(
        offset(
          { x: 0.6, y: 0, z: 0.8 },
          5.5,
          'boolean.face.operand.1.primitive.box.face.z-max'
        ),
        {},
        'mm'
      )
    ).toBe('Top · +5.5 mm');
    expect(
      featureValueSummary(offset({ x: 0.6, y: 0, z: 0.8 }, 2), {}, 'mm')
    ).toBe('+2 mm');
  });

  it('reads a face set offset as its signed distance', () => {
    const set = (value: number | string) =>
      feature({
        featureKind: 'direct-edit',
        targetBodyId: 'body_block',
        operation: {
          kind: 'offset-faces',
          faceHash: 1,
          sourceSurfaceType: 'plane',
          sourceArea: 1,
          sourceCenter: { x: 0, y: 0, z: 0 },
          sourceNormal: { x: 0, y: 0, z: 1 },
          offset: value,
          additionalFaces: [
            {
              faceHash: 2,
              sourceSurfaceType: 'plane',
              sourceArea: 1,
              sourceCenter: { x: 1, y: 0, z: 0 },
              sourceNormal: { x: 0, y: 0, z: 1 }
            }
          ]
        }
      } as unknown as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>);
    // The row's name counts the faces: "Offset 2 faces · +2 mm".
    expect(featureValueSummary(set(2), {}, 'mm')).toBe('+2 mm');
    expect(featureValueSummary(set(-1.5), {}, 'mm')).toBe('−1.5 mm');
    expect(featureValueSummary(set('lift'), { lift: 3 }, 'mm')).toBe('+3 mm');
  });

  // Beta recording, 2026-12: a cylinder dragged to "Ø 70 mm" committed a
  // row that read "r 35 mm". The edit is made as a diameter; it reads as one.
  it('reads a cylinder resize as the diameter it was made at', () => {
    const resize = (radius: number | string) =>
      feature({
        featureKind: 'direct-edit',
        targetBodyId: 'body_union',
        operation: {
          kind: 'resize-cylindrical-face',
          faceHash: 1,
          sourceRadius: 42.5,
          sourceAxisStart: { x: 0, y: 0, z: 0 },
          sourceAxisEnd: { x: 0, y: 0, z: 1 },
          concavity: 'boss',
          radius
        }
      } as unknown as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>);
    expect(featureValueSummary(resize(35), {}, 'mm')).toBe('Ø 70 mm');
    expect(featureValueSummary(resize(26.25), {}, 'mm')).toBe('Ø 52.5 mm');
    expect(featureValueSummary(resize('bore'), { bore: 4 }, 'mm')).toBe(
      'Ø 8 mm'
    );
    // Shown in another unit, the doubled length converts like any other.
    expect(featureValueSummary(resize(12.7), {}, 'mm', undefined, 'inch')).toBe(
      'Ø 1 in'
    );
    // A blend is still its radius.
    expect(
      featureValueSummary(
        feature({
          featureKind: 'direct-edit',
          operation: { kind: 'resize-blend', newRadius: 4 }
        } as unknown as Partial<FeatureData> &
          Pick<FeatureData, 'featureKind'>),
        {},
        'mm'
      )
    ).toBe('r 4 mm');
  });

  it('returns null for kinds without one driving value', () => {
    expect(
      featureValueSummary(feature({ featureKind: 'sketch' }), {}, 'mm')
    ).toBeNull();
  });
});

describe('featureRowValue', () => {
  const names: Record<string, string> = {
    plate: 'Mounting plate',
    bore: 'Boss bore Body',
    hole: 'Mount hole L',
    pin: 'Pin'
  };
  const row = (
    operation: 'union' | 'subtract' | 'intersect',
    ...targetBodyIds: string[]
  ) =>
    featureRowValue(
      feature({
        featureKind: 'boolean',
        operation,
        targetBodyIds
      } as unknown as Partial<FeatureData> & Pick<FeatureData, 'featureKind'>),
      'the whole sentence',
      (bodyId) => names[bodyId]
    );

  it('names only what a boolean added or cut', () => {
    expect(row('subtract', 'plate', 'bore')).toBe('− Boss bore');
    expect(row('union', 'plate', 'hole', 'pin')).toBe('+ Mount hole L, Pin');
    expect(row('subtract', 'plate', 'bore', 'hole', 'pin')).toBe('− 3 bodies');
  });

  it('keeps the whole value when an operand has no name, or for other kinds', () => {
    expect(row('subtract', 'plate', 'gone')).toBe('the whole sentence');
    expect(
      featureRowValue(feature({ featureKind: 'primitive' }), '40 × 20 × 10 mm')
    ).toBe('40 × 20 × 10 mm');
  });
});
