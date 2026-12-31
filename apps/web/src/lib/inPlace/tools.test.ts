import { describe, expect, it } from 'vitest';
import {
  CURRENT_CANONICAL_BASIS_REVISION,
  canonicalPlaneBasis,
  planeIntersectionDatumAxis,
  type PathCurve2
} from '@openzcad/geometry';
import type {
  BodyId,
  DatumAxisDefinition,
  FeatureId,
  PatternPath,
  SketchId,
  SketchProfileReference,
  Vector3
} from '@openzcad/shared';
import { TOOL_META } from '../tools';
import { trayStep } from '../compactTray';
import { placementFrame } from './primitives';
import {
  IN_PLACE_TOOL_SPECS,
  holdSplitTool,
  splitToolLabel,
  filletSelectionVertices,
  filletVariableSpineProblem,
  axisCandidatesFor,
  clampValue,
  displayedValue,
  isInPlaceTool,
  panelValueText,
  keypadText,
  principalAxisDefinition,
  requestNewAxis,
  resolveNewAxis,
  stepTotal,
  inPlaceBodyMode,
  inPlaceFaceMode,
  inPlaceFacePickSurfaces,
  inPlaceFacesOverEdges,
  inPlaceTakesWholeBodies,
  takesFeatureFaces,
  toggledPatternSkip,
  patternCopyChip,
  valueInRange,
  valueRangeSentence,
  type BodyPick,
  type EdgePick,
  type FacePick,
  type InPlaceContext,
  type InPlaceSlots,
  type InPlaceToolSpec,
  type ProfilePick,
  profileOutline
} from './tools';
import { profileTravelDirection } from './profileTravelDirection';
import { chamferSetbackFaces } from './chamferSetbacks';
import { inPlacePanelSections, inPlacePanelState } from './panel';

const CTX: InPlaceContext = {
  sketchViews: [],
  datumAxes: {
    ['axis_1' as FeatureId]: {
      origin: { x: 10, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 1 }
    }
  },
  datumLabel: () => 'Axis 1',
  linearSnap: null
};

const EMPTY: InPlaceSlots = {
  profiles: [],
  axis: null,
  path: [],
  guide: [],
  faces: [],
  bodies: [],
  plane: null,
  edges: [],
  refs: [],
  image: null
};

const BODY: BodyPick = {
  bodyId: 'body_a' as BodyId,
  min: { x: 0, y: 0, z: 0 },
  max: { x: 20, y: 10, z: 4 }
};
const OTHER: BodyPick = { ...BODY, bodyId: 'body_b' as BodyId };
const TOP: FacePick = {
  bodyId: 'body_a' as BodyId,
  hash: 11,
  topologyId: 'f11',
  surfaceType: 'plane',
  normal: { x: 0, y: 0, z: 1 },
  centroid: { x: 10, y: 5, z: 4 },
  point: { x: 12, y: 6, z: 4 }
};

describe('the in-place tool table', () => {
  it('names every converted tool and nothing else', () => {
    expect(isInPlaceTool('revolve')).toBe(true);
    expect(isInPlaceTool('grid-pattern')).toBe(true);
    expect(isInPlaceTool('box')).toBe(true);
    expect(isInPlaceTool('torus')).toBe(true);
    expect(isInPlaceTool('fillet')).toBe(true);
    expect(isInPlaceTool('chamfer')).toBe(true);
  });

  it('says the range a typed value fell outside, with its unit', () => {
    const width = IN_PLACE_TOOL_SPECS.box.values.find(
      (value) => value.id === 'width'
    )!;
    expect(valueRangeSentence(width, 'mm')).toMatch(
      /^Width must be (?:at least|more than) [\d.]+ mm\.$/
    );
    expect(
      valueRangeSentence(
        {
          id: 'a',
          label: 'Angle',
          unit: 'angle',
          initial: 90,
          min: 0,
          max: 180,
          exclusive: true
        },
        '°'
      )
    ).toBe('Angle must be more than 0° and less than 180°.');
    expect(
      valueRangeSentence(
        {
          id: 'n',
          label: 'Count',
          unit: 'count',
          initial: 3,
          min: 2,
          max: 100,
          integer: true
        },
        ''
      )
    ).toBe('Count must be a whole number from 2 to 100.');
  });

  it('takes a typed value inside its range, strictly for an open one', () => {
    const angle = IN_PLACE_TOOL_SPECS.hole.values.find(
      (value) => value.id === 'countersinkAngleDeg'
    )!;
    expect(valueInRange(angle, 0)).toBe(false);
    expect(valueInRange(angle, 0.0000005)).toBe(true);
    expect(valueInRange(angle, 180)).toBe(false);
    const depth = IN_PLACE_TOOL_SPECS.hole.values.find(
      (value) => value.id === 'counterboreDepth'
    )!;
    expect(valueInRange(depth, 0.005)).toBe(true);
    expect(valueInRange(depth, 0)).toBe(false);
    const count = IN_PLACE_TOOL_SPECS['linear-pattern'].values.find(
      (value) => value.id === 'count'
    )!;
    expect(valueInRange(count, 3.5)).toBe(false);
    expect(valueInRange(count, Number.NaN)).toBe(false);
  });

  it('shows a value to two places unless that would show a refused one', () => {
    const angle = IN_PLACE_TOOL_SPECS.hole.values.find(
      (value) => value.id === 'countersinkAngleDeg'
    )!;
    expect(displayedValue(angle, 82.3456)).toBe(82.35);
    expect(displayedValue(angle, 179.9999995)).toBe(179.9999995);
    // Past ten places too: what ten would round onto the refused end is
    // shown as it is.
    expect(displayedValue(angle, 179.9999999999)).toBe(179.9999999999);
    expect(displayedValue(angle, 0.0000005)).toBe(0.0000005);
    // A small value keeps its digits: 0.005 mm is not shown as 0.01.
    const depth = IN_PLACE_TOOL_SPECS.hole.values.find(
      (value) => value.id === 'counterboreDepth'
    )!;
    expect(displayedValue(depth, 0.005)).toBe(0.005);
    expect(displayedValue(depth, 12.3456)).toBe(12.35);
    // The keypad opens on the value exactly.
    expect(keypadText(0.005)).toBe('0.005');
    expect(keypadText(12.3456)).toBe('12.3456');
    expect(Number(keypadText(1.0000000000004))).toBe(1.0000000000004);
    expect(Number(keypadText(179.9999999999))).toBe(179.9999999999);
  });

  it('shows a loft apex point exactly, never as the coplanar value (#2327)', () => {
    const apex = (id: string) =>
      IN_PLACE_TOOL_SPECS.loft.values.find((value) => value.id === id)!;
    const [x, y, z] = [apex('apexX'), apex('apexY'), apex('apexZ')];
    for (const spec of [x, y, z]) expect(spec.exact).toBe(true);
    // A micrometre off the closing plane at −40 builds; −40 is refused. The
    // field and its chip tell them apart, and the text reads back as held.
    expect(panelValueText(y, -40.000002)).toBe('-40.000002');
    expect(panelValueText(y, -40)).toBe('-40');
    expect(displayedValue(y, -40.000002)).toBe(-40.000002);
    // Exactly, not to some number of digits: −40.00000100001 clears the
    // kernel's 1e-6 standoff, −40.000001 does not, and neither reads as the
    // other.
    expect(Math.abs(-40.00000100001 + 40)).toBeGreaterThanOrEqual(1e-6);
    expect(Math.abs(-40.000001 + 40)).toBeLessThan(1e-6);
    for (const held of [-40.00000100001, 12.999999999999998, 0.1 + 0.2]) {
      expect(Number(panelValueText(x, held))).toBe(held);
    }
    // In the unit shown, the text reads back as the value in that unit, so
    // entering it again is the held value, not a rounded neighbour.
    const inches = (amount: number) => amount / 25.4;
    for (const held of [-40.000002, -40]) {
      expect(Number(panelValueText(y, held, inches))).toBe(inches(held));
    }
    expect(panelValueText(y, -40.000002, inches)).not.toBe(
      panelValueText(y, -40, inches)
    );
    // Other values keep their places: a depth reads as it did.
    const depth = IN_PLACE_TOOL_SPECS.hole.values.find(
      (value) => value.id === 'counterboreDepth'
    )!;
    expect(depth.exact).toBeUndefined();
    expect(panelValueText(depth, 12.3456)).toBe('12.35');
    expect(panelValueText(depth, 40.000002)).toBe('40');
  });

  it('clamps a value to its range and falls back when not finite', () => {
    const spec = IN_PLACE_TOOL_SPECS.revolve.values[0]!;
    // Every positive turn up to a full one is a valid revolve: 0 is kept
    // just above, 360 itself is taken.
    expect(clampValue(spec, 0)).toBeGreaterThan(0);
    expect(clampValue(spec, 0)).toBeLessThan(1e-3);
    expect(clampValue(spec, 0.5)).toBe(0.5);
    expect(clampValue(spec, 400)).toBe(360);
    expect(valueInRange(spec, 0.0005)).toBe(true);
    expect(valueInRange(spec, 0)).toBe(false);
    expect(valueInRange(spec, 360)).toBe(true);
    expect(clampValue(spec, Number.NaN)).toBe(360);
  });
});

describe('face tools build the card state', () => {
  it('hole: the click positions it, Options set depth and style', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    expect(spec.ready(slots)).toBe(true);
    const request = spec.request(
      slots,
      { diameter: 4, depth: 8 },
      { depthMode: 'blind', style: 'simple' },
      CTX
    );
    expect(request).toMatchObject({
      tool: 'modeling',
      state: {
        operation: 'hole',
        value: {
          targetBodyId: 'body_a',
          faceHash: 11,
          diameter: '4',
          depthMode: 'blind',
          depth: '8'
        }
      }
    });
    // A blind hole adds a depth handle beside the diameter's.
    expect(
      spec.handles(slots, {}, CTX, { depthMode: 'blind' }).map((h) => h.valueId)
    ).toEqual(['diameter', 'depth']);
    expect(
      spec
        .handles(slots, {}, CTX, { depthMode: 'through' })
        .map((h) => h.valueId)
    ).toEqual(['diameter']);
  });

  it('hole on sketch points (M01): each clicked point is a bore, the handles on the first', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const SKETCH = 'sketch_points' as SketchId;
    const ctx: InPlaceContext = {
      ...CTX,
      // A sketch below the face: its points drop onto it along the normal.
      sketchPoints: (sketchId) =>
        sketchId === SKETCH
          ? [
              { id: 'p_a', at: { x: 4, y: 3, z: 0 } },
              { id: 'p_b', at: { x: 16, y: 7, z: 0 } }
            ]
          : []
    };
    const options = { place: 'points', depthMode: 'through', style: 'simple' };
    const pick = (entityId: string, sketchId = SKETCH) => ({
      sketchId,
      entityId
    });
    const face = { ...EMPTY, faces: [TOP] };
    expect(spec.hint(face, options, ctx)).toBe(
      'Click the sketch points to drill at'
    );
    // Placed on points, a face alone is not yet a hole.
    expect(spec.ready(face, options, ctx)).toBe(false);
    expect(spec.request(face, { diameter: 4 }, options, ctx)).toBeNull();
    // A point of another sketch is not one of this hole's.
    const slots = {
      ...face,
      path: [pick('p_a'), pick('p_b'), pick('p_c', 'sketch_other' as SketchId)]
    };
    expect(spec.ready(slots, options, ctx)).toBe(true);
    // The count is the points it will drill: this sketch's, once each
    // (#2123), so a click a chip took shows as one missing.
    expect(spec.hint(slots, options, ctx)).toBe(
      'Click more points · 2 picked · drag the diameter'
    );
    expect(
      spec.hint({ ...face, path: [pick('p_a'), pick('p_a')] }, options, ctx)
    ).toBe('Click more points · 1 picked · drag the diameter');
    expect(spec.request(slots, { diameter: 4 }, options, ctx)).toMatchObject({
      tool: 'modeling',
      state: {
        operation: 'hole',
        value: {
          faceHash: 11,
          diameter: '4',
          position: { u: '0', v: '0' },
          points: { sketchId: SKETCH, pointIds: ['p_a', 'p_b'] }
        }
      }
    });
    // The diameter handle stands on the first point, on the face.
    const [diameter] = spec.handles(slots, { diameter: 4 }, ctx, options);
    expect(diameter).toMatchObject({
      valueId: 'diameter',
      params: { origin: { x: 4, y: 3, z: 4 } }
    });
    // Clicked again, the hole drops its points.
    expect(
      spec.request(
        slots,
        { diameter: 4 },
        { ...options, place: 'clicked' },
        ctx
      )
    ).not.toHaveProperty('state.value.points');
  });

  it('hole sized by a standard (M01): the table gives the diameter, which has no handle', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const iso = {
      standard: 'iso',
      isoSize: 'M8',
      holeFor: 'clearance',
      fit: 'close',
      depthMode: 'blind',
      style: 'simple'
    };
    const ctx: InPlaceContext = { ...CTX, units: 'mm' };
    expect(
      spec.request(slots, { diameter: 4, depth: 8 }, iso, ctx)
    ).toMatchObject({
      state: {
        value: {
          diameter: '8.4',
          standard: {
            system: 'iso',
            size: 'M8',
            kind: 'clearance',
            fit: 'close'
          }
        }
      }
    });
    expect(spec.hint(slots, iso, ctx)).toBe(
      'Click to move it · M8 clearance (close) ⌀ 8.4'
    );
    // Only the depth is dragged: the table sets the diameter.
    expect(
      spec
        .handles(slots, { depth: 8 }, ctx, iso)
        .map((handle) => handle.valueId)
    ).toEqual(['depth']);
    // A tap drill has no fit; an inch document stores the inch diameter.
    const tap = spec.request(
      slots,
      {},
      { standard: 'ansi', ansiSize: '1/4', holeFor: 'tap-drill', fit: 'loose' },
      { ...CTX, units: 'inch' }
    );
    expect(tap).toMatchObject({
      state: {
        value: {
          diameter: '0.201',
          standard: { system: 'ansi', size: '1/4', kind: 'tap-drill' }
        }
      }
    });
    expect(tap).not.toHaveProperty('state.value.standard.fit');
    // The step sizes follow the table's bore.
    expect(spec.defaults!(slots, ctx, {}, iso)).toMatchObject({
      counterboreDiameter: 15.12
    });
    // In a metre document the steps keep their size (review): M2's Ø2.4 mm
    // counterbore suggestion is 4.32 mm, not 0.0043 m rounded to 0.
    expect(
      spec.defaults!(
        slots,
        { ...CTX, units: 'm' },
        {},
        { standard: 'iso', isoSize: 'M2', holeFor: 'clearance', fit: 'normal' }
      )
    ).toMatchObject({
      counterboreDiameter: 0.00432,
      counterboreDepth: 0.0012,
      countersinkDiameter: 0.0048
    });
    // Any size stores none.
    expect(
      spec.request(slots, { diameter: 4 }, { standard: 'none' }, ctx)
    ).not.toHaveProperty('state.value.standard');
  });

  it('tapped hole (M01): the thread is the whole bore until its arrow is dragged', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const options = {
      standard: 'iso',
      isoSize: 'M6',
      holeFor: 'tap-drill',
      tap: 'tapped',
      tapFit: 'document',
      depthMode: 'blind'
    };
    const ctx: InPlaceContext = { ...CTX, units: 'mm' };
    expect(
      spec.request(slots, { depth: 12, tapLength: 12 }, options, ctx)
    ).toMatchObject({
      state: {
        value: {
          diameter: '5',
          standard: { system: 'iso', size: 'M6', kind: 'tap-drill' },
          tapped: {}
        }
      }
    });
    // Dragged short, and on an exact fit.
    expect(
      spec.request(
        slots,
        { depth: 12, tapLength: 8 },
        { ...options, tapFit: 'exact' },
        { ...ctx, touched: ['tapLength'] }
      )
    ).toMatchObject({
      state: { value: { tapped: { length: '8', clearance: 0 } } }
    });
    // Its arrow stands beside the depth's, down the bore.
    expect(
      spec
        .handles(slots, { depth: 12, tapLength: 12 }, ctx, options)
        .map((handle) => handle.valueId)
    ).toEqual(['depth', 'tapLength']);
    // A drill only, or a clearance hole, is not tapped.
    for (const other of [
      { ...options, tap: 'none' },
      { ...options, holeFor: 'clearance' }
    ]) {
      expect(spec.request(slots, {}, other, ctx)).not.toHaveProperty(
        'state.value.tapped'
      );
    }
    expect(spec.defaults!(slots, ctx, { depth: 12 }, options)).toMatchObject({
      tapLength: 12
    });
  });

  it('tapped through-hole (M01, U01): the thread arrow never reads the inactive blind depth', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    // An M8 tapped through a 20 mm plate whose top face is at z = 4.
    const slots = { ...EMPTY, faces: [TOP] };
    const options = {
      standard: 'iso',
      isoSize: 'M8',
      holeFor: 'tap-drill',
      tap: 'tapped',
      tapFit: 'document',
      tapForm: 'modeled',
      depthMode: 'through',
      style: 'simple'
    };
    const ctx: InPlaceContext = {
      ...CTX,
      units: 'mm',
      bodyBounds: () => ({
        min: { x: 0, y: 0, z: -16 },
        max: { x: 40, y: 30, z: 4 }
      })
    };
    // The blind depth (10) is inactive: the arrow reaches the far side.
    const defaults = spec.defaults!(slots, ctx, { depth: 10 }, options);
    expect(defaults.tapLength).toBeCloseTo(20, 9);
    const tap = () =>
      spec
        .handles(slots, { depth: 10, tapLength: 20 }, ctx, options)
        .find((handle) => handle.valueId === 'tapLength')!;
    // No number is shown for it: Done threads the whole bore.
    expect(tap().reading).toBe('whole bore');
    expect(
      spec.request(slots, { depth: 10, tapLength: 20 }, options, ctx)
    ).toMatchObject({ state: { value: { depthMode: 'through', tapped: {} } } });
    expect(
      spec.request(slots, { depth: 10, tapLength: 20 }, options, ctx)
    ).not.toHaveProperty('state.value.tapped.length');
    // Dragged or typed, it reads its number and Done stores that length.
    const touched = { ...ctx, touched: ['tapLength'] };
    expect(
      spec
        .handles(slots, { depth: 10, tapLength: 12 }, touched, options)
        .find((handle) => handle.valueId === 'tapLength')!.reading
    ).toBeUndefined();
    expect(
      spec.request(slots, { depth: 10, tapLength: 12 }, options, touched)
    ).toMatchObject({ state: { value: { tapped: { length: '12' } } } });
    // A blind hole reads its number: the bore's whole depth.
    const blind = { ...options, depthMode: 'blind' };
    expect(
      spec
        .handles(slots, { depth: 10, tapLength: 10 }, ctx, blind)
        .find((handle) => handle.valueId === 'tapLength')!.reading
    ).toBeUndefined();
    // With no bounds to reach, the number stays hidden all the same.
    const unbounded = { ...ctx, bodyBounds: () => null };
    expect(
      spec
        .handles(slots, { depth: 10, tapLength: 10 }, unbounded, options)
        .find((handle) => handle.valueId === 'tapLength')!.reading
    ).toBe('whole bore');
    // A blind bore deeper than the 20 mm plate breaks through: it threads
    // the plate, not the depth typed.
    expect(
      spec.defaults!(
        slots,
        ctx,
        { depth: 30 },
        { ...options, depthMode: 'blind' }
      ).tapLength
    ).toBeCloseTo(20, 9);
    // With no reach to read, the arrow still starts below a counterbore.
    expect(
      spec.defaults!(
        slots,
        unbounded,
        { depth: 10, counterboreDepth: 3 },
        { ...options, style: 'counterbore' }
      ).tapLength
    ).toBe(7);
    // Counterbored through the plate, the thread starts under the
    // counterbore's floor and runs the 17 mm left.
    const counterbored = { ...options, style: 'counterbore' };
    expect(
      spec.defaults!(
        slots,
        ctx,
        { depth: 10, counterboreDepth: 3 },
        counterbored
      ).tapLength
    ).toBeCloseTo(17, 9);
  });

  it('tapped counterbore and countersink (M01, U01): the thread arrow starts where the bore does', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const base = {
      standard: 'iso',
      isoSize: 'M6',
      holeFor: 'tap-drill',
      tap: 'tapped',
      tapFit: 'document',
      depthMode: 'blind'
    };
    const ctx: InPlaceContext = { ...CTX, units: 'mm' };
    // A 12 mm blind bore under a 3 mm counterbore threads 9 mm untouched,
    // as the build threads the bore's cylinder from the counterbore floor.
    const counterbore = { ...base, style: 'counterbore' };
    const numbers = { depth: 12, counterboreDepth: 3, counterboreDiameter: 11 };
    expect(spec.defaults!(slots, ctx, numbers, counterbore).tapLength).toBe(9);
    const origin = (
      options: Record<string, string>,
      values: Record<string, number>
    ) => {
      const tap = spec
        .handles(slots, values, ctx, options)
        .find((handle) => handle.valueId === 'tapLength')!;
      return 'origin' in tap.params ? tap.params.origin : null;
    };
    // The click is at z = 4: the arrow starts 3 mm down, at the floor.
    expect(origin(counterbore, { ...numbers, tapLength: 9 })!.z).toBeCloseTo(
      1,
      9
    );
    // A 90° Ø12 countersink over the Ø5 tap drill narrows to it 3.5 mm down.
    const countersink = { ...base, style: 'countersink' };
    const sunk = {
      depth: 12,
      countersinkDiameter: 12,
      countersinkAngleDeg: 90
    };
    expect(spec.defaults!(slots, ctx, sunk, countersink).tapLength).toBeCloseTo(
      8.5,
      9
    );
    expect(origin(countersink, { ...sunk, tapLength: 8.5 })!.z).toBeCloseTo(
      0.5,
      9
    );
    // A simple hole's thread starts at the entry.
    expect(
      origin({ ...base, style: 'simple' }, { depth: 12, tapLength: 12 })!.z
    ).toBeCloseTo(4, 9);
  });

  it('cosmetic thread (M01): described, not cut, and keeps no clearance', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const options = {
      standard: 'iso',
      isoSize: 'M6',
      holeFor: 'tap-drill',
      tap: 'tapped',
      tapForm: 'cosmetic',
      tapFit: 'exact'
    };
    expect(
      spec.request(slots, {}, options, { ...CTX, units: 'mm' })
    ).toMatchObject({
      state: { value: { tapped: { cosmetic: true } } }
    });
    expect(
      spec.request(slots, {}, options, { ...CTX, units: 'mm' })
    ).not.toHaveProperty('state.value.tapped.clearance');
    expect(
      spec.request(
        slots,
        {},
        { ...options, tapForm: 'modeled' },
        { ...CTX, units: 'mm' }
      )
    ).not.toHaveProperty('state.value.tapped.cosmetic');
  });

  it('shell: every picked face opens, and the wall handle points inward', () => {
    const spec = IN_PLACE_TOOL_SPECS.shell;
    const slots = { ...EMPTY, faces: [TOP, { ...TOP, hash: 12 }] };
    expect(spec.request(slots, { thickness: 2 }, {}, CTX)).toMatchObject({
      state: { operation: 'shell', value: { openingFaceHashes: [11, 12] } }
    });
    const [handle] = spec.handles(slots, {}, CTX, {});
    expect(handle).toMatchObject({
      kind: 'linear',
      params: { direction: { x: -0, y: -0, z: -1 } }
    });
  });

  it('gear teeth: a herringbone helix on a boss is sent with its hand', () => {
    const spec = IN_PLACE_TOOL_SPECS['gear-teeth'];
    const { normal: _planar, ...rest } = TOP;
    const boss: FacePick = { ...rest, surfaceType: 'cylinder' };
    const slots = { ...EMPTY, faces: [boss] };
    const options = {
      side: 'outside',
      fit: 'keep-diameter',
      sizing: 'module',
      hand: 'left',
      helix: 'herringbone'
    };
    const ctx = { ...CTX, touched: ['helixAngleDeg'] };
    expect(
      spec.request(slots, { teeth: 20, helixAngleDeg: 25 }, options, ctx)
    ).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'external',
        teeth: 20,
        helixAngleDeg: 25,
        hand: 'left',
        herringbone: true,
        targetBodyId: 'body_a',
        faceHash: 11
      }
    });
    // Without a helix angle there is no herringbone to send.
    const flat = spec.request(slots, { teeth: 20 }, options, CTX);
    expect(flat).toMatchObject({ tool: 'gear' });
    expect(flat?.tool === 'gear' && flat.gear).not.toHaveProperty(
      'herringbone'
    );
  });

  it('gear teeth: over part of a boss from the end picked nearer (v55)', () => {
    const spec = IN_PLACE_TOOL_SPECS['gear-teeth'];
    // A Ø22 boss 12 tall up +Z, picked near its top end.
    const boss: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 11,
      topologyId: 'f11',
      surfaceType: 'cylinder',
      point: { x: 11, y: 0, z: 10 },
      cylinder: {
        axisStart: { x: 0, y: 0, z: 0 },
        axisEnd: { x: 0, y: 0, z: 12 },
        radius: 11
      }
    };
    const slots = { ...EMPTY, faces: [boss] };
    const options = { side: 'outside', fit: 'keep-diameter' };
    // Untouched, the teeth run the whole face and store no span.
    const whole = spec.defaults!(slots, CTX, { teeth: 20 });
    expect(whole).toEqual({ faceWidth: 12 });
    const plain = spec.request(slots, { teeth: 20, ...whole }, options, CTX);
    expect(plain?.tool === 'gear' && plain.gear).toMatchObject({
      targetBodyId: 'body_a',
      faceHash: 11
    });
    for (const key of ['faceWidth', 'offset', 'anchor']) {
      expect(plain?.tool === 'gear' && plain.gear).not.toHaveProperty(key);
    }
    // Dragged short and set off from the top: stored from that end.
    const ctx = { ...CTX, touched: ['faceWidth', 'offset'] };
    const values = { teeth: 20, faceWidth: 6, offset: 2 };
    expect(spec.request(slots, values, options, ctx, values)).toMatchObject({
      tool: 'gear',
      gear: { faceWidth: 6, offset: 2, anchor: 'end' }
    });
    // The arrow stands on the teeth's free end, pointing down from the top.
    const arrow = spec
      .handles(slots, values, ctx, options)
      .find((handle) => handle.valueId === 'faceWidth');
    expect(arrow).toMatchObject({
      kind: 'linear',
      params: {
        origin: { x: 11, y: 0, z: 10 },
        direction: { x: -0, y: -0, z: -1 }
      },
      max: 10
    });
    // Neither may run the teeth past the face.
    expect(spec.refuseValue!('faceWidth', 11, values, slots, ctx)).toBe(
      "Teeth here run at most 10, to the face's far end."
    );
    expect(spec.refuseValue!('offset', 12, values, slots, ctx)).toBe(
      'The face is only 12 long.'
    );
    // An offset alone keeps them running to the far end.
    expect(
      spec.carries!('offset', 3, { teeth: 20, faceWidth: 12 }, slots, {})
    ).toEqual({
      faceWidth: 9
    });
  });

  it('gear: its teeth drag on the pitch circle at the same module (U11)', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const options = { gearType: 'external', sizing: 'module' };
    const handles = spec.handles(
      slots,
      { module: 2, teeth: 20, faceWidth: 10 },
      CTX,
      options
    );
    // Two drags on the gear, the face width and the teeth, and the module
    // as a chip.
    expect(handles.map((handle) => [handle.valueId, handle.kind])).toEqual([
      ['faceWidth', 'linear'],
      ['teeth', 'linear'],
      ['module', 'chip']
    ]);
    const teeth = handles.find((handle) => handle.valueId === 'teeth')!;
    // Half a module out per tooth: 20 teeth of module 2 put the head on the
    // Ø40 pitch circle, and a drag lands on whole teeth.
    expect(teeth).toMatchObject({
      kind: 'linear',
      params: {
        origin: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        scale: 1
      },
      step: 1
    });
    // A circular pitch of 3π is module 3: the arrow is rebuilt at its scale.
    const coarse = spec
      .handles(slots, { circularPitch: 3 * Math.PI, teeth: 20 }, CTX, {
        ...options,
        sizing: 'circular-pitch'
      })
      .find((handle) => handle.valueId === 'teeth')!;
    expect(coarse.kind === 'linear' && coarse.params.scale).toBeCloseTo(1.5);
    expect(coarse.key).not.toBe(teeth.key);
    // A helical gear's module is normal: its teeth stand on the transverse
    // pitch circle the kernel builds, 20 × 2 / cos 20° across (review).
    const helical = spec
      .handles(slots, { module: 2, teeth: 20, helixAngleDeg: 20 }, CTX, options)
      .find((handle) => handle.valueId === 'teeth')!;
    expect(helical.kind === 'linear' && helical.params.scale).toBeCloseTo(
      1 / Math.cos((20 * Math.PI) / 180),
      9
    );
    expect(helical.key).not.toBe(teeth.key);
    // Ring, bevel and worm wheel teeth stand on a circle too; a rack's and a
    // worm's count stays a chip.
    for (const gearType of ['internal', 'bevel', 'worm-wheel']) {
      expect(
        spec
          .handles(slots, { module: 2, teeth: 20 }, CTX, { gearType })
          .find((handle) => handle.valueId === 'teeth')?.kind
      ).toBe('linear');
    }
    expect(
      spec
        .handles(slots, { module: 2, teeth: 20 }, CTX, { gearType: 'rack' })
        .find((handle) => handle.valueId === 'teeth')?.kind
    ).toBe('chip');
    expect(spec.hint(slots, options)).toBe(
      'Drag the teeth arrow to add teeth, or the face width · click a chip to type'
    );
    expect(spec.hint(slots, { gearType: 'rack' })).toBe(
      'Drag the face width · click a chip to type'
    );
  });

  it('gear teeth: Options reads out what the picked face decides (U11)', () => {
    const spec = IN_PLACE_TOOL_SPECS['gear-teeth'];
    const boss: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 11,
      topologyId: 'f11',
      surfaceType: 'cylinder',
      point: { x: 11, y: 0, z: 10 },
      cylinder: {
        axisStart: { x: 0, y: 0, z: 0 },
        axisEnd: { x: 0, y: 0, z: 12 },
        radius: 11
      }
    };
    const slots = { ...EMPTY, faces: [boss] };
    const keep = { side: 'outside', fit: 'keep-diameter' };
    // Before a pick, kept to a face, there is nothing to read out yet.
    expect(
      spec.summary?.({ options: keep, numbers: { teeth: 20 } }, 'mm', EMPTY)
    ).toBeNull();
    // Picked and untouched: the face sizes the teeth, which run all of it.
    expect(
      spec.summary?.(
        { options: keep, numbers: { teeth: 20, faceWidth: 12 } },
        'mm',
        slots,
        { touched: [] }
      )
    ).toBe('Sized from the Ø22 mm face · Teeth run the full 12 mm');
    // Dragged short: how much of the face they run.
    expect(
      spec.summary?.(
        { options: keep, numbers: { teeth: 20, faceWidth: 6, offset: 2 } },
        'mm',
        slots,
        { touched: ['faceWidth', 'offset'] }
      )
    ).toBe('Sized from the Ø22 mm face · Teeth run 6 of 12 mm');
    // Set to a module, the module and its pitch circle lead instead.
    expect(
      spec.summary?.(
        {
          options: { ...keep, fit: 'module', sizing: 'module' },
          numbers: { teeth: 20, module: 1, faceWidth: 12 }
        },
        'mm',
        slots,
        { touched: [] }
      )
    ).toBe('Module 1 mm · Pitch Ø 20 mm · Teeth run the full 12 mm');
  });

  it('gear: a worm sends its starts as teeth and a wheel as its mate', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const ctx = { ...CTX, touched: ['helixAngleDeg', 'profileShift'] };
    const values = {
      teeth: 30,
      module: 2,
      faceWidth: 24,
      starts: 2,
      diameterFactor: 10,
      mateTeeth: 40,
      helixAngleDeg: 20,
      profileShift: 0.3,
      boreDiameter: 6
    };
    const options = {
      gearType: 'worm',
      sizing: 'module',
      hand: 'left',
      helix: 'herringbone'
    };
    const worm = spec.request(slots, values, options, ctx, {
      boreDiameter: 6
    });
    expect(worm).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'worm',
        teeth: 2,
        pitch: 2,
        diameterFactor: 10,
        hand: 'left',
        faceWidth: 24,
        boreDiameter: 6
      }
    });
    const wheel = spec.request(
      slots,
      values,
      { ...options, gearType: 'worm-wheel' },
      ctx,
      { boreDiameter: 6 }
    );
    expect(wheel).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'worm-wheel',
        teeth: 30,
        mateTeeth: 2,
        diameterFactor: 10,
        hand: 'left'
      }
    });
    for (const request of [worm, wheel]) {
      const gear = request?.tool === 'gear' ? request.gear : null;
      for (const field of [
        'helixAngleDeg',
        'herringbone',
        'profileShift',
        'shaftAngleDeg',
        'rimDiameter'
      ]) {
        expect(gear).not.toHaveProperty(field);
      }
    }
    expect(worm?.tool === 'gear' && worm.gear).not.toHaveProperty('mateTeeth');
    // A right hand is left to its default until chosen.
    const right = spec.request(
      slots,
      values,
      { ...options, hand: 'right' },
      CTX
    );
    expect(right?.tool === 'gear' && right.gear).not.toHaveProperty('hand');
    // A worm's count chip is its starts, out at its tip circle.
    const chips = spec
      .handles(slots, { module: 2, diameterFactor: 10 }, CTX, options)
      .filter((handle) => handle.kind === 'chip')
      .map((handle) => handle.valueId);
    expect(chips).toEqual(['starts', 'module']);
  });

  it('gear: an enveloping worm shows its worm fields and hand', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const state = {
      options: { gearType: 'enveloping-worm', throat: 'plain' },
      numbers: {}
    };
    const shown = (id: string) =>
      spec.values.find((value) => value.id === id)?.when?.(state) !== false;
    expect(shown('starts')).toBe(true);
    expect(shown('diameterFactor')).toBe(true);
    expect(shown('mateTeeth')).toBe(false);
    expect(shown('outsideDiameter')).toBe(false);
    const option = (id: string) =>
      spec.options?.find((entry) => entry.id === id)?.when?.(state) !== false;
    expect(option('hand')).toBe(true);
    expect(option('throat')).toBe(false);
    expect(option('helix')).toBe(false);
    // Its throat pitch diameter m·q and lead π·m·starts, not the wheel's.
    expect(
      spec.summary?.(
        {
          options: { gearType: 'enveloping-worm' },
          numbers: { module: 2, teeth: 30, starts: 2, diameterFactor: 10 }
        },
        'mm'
      )
    ).toBe(`Module 2 mm · Pitch Ø 20 mm · Lead 12.566 mm`);
  });

  it('gear: an enveloping worm sends its starts and its wheel’s teeth', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const ctx = { ...CTX, touched: ['helixAngleDeg', 'profileShift'] };
    const values = {
      teeth: 30,
      module: 2,
      faceWidth: 24,
      starts: 2,
      diameterFactor: 10,
      helixAngleDeg: 20,
      profileShift: 0.3,
      boreDiameter: 6
    };
    const options = {
      gearType: 'enveloping-worm',
      sizing: 'module',
      hand: 'left',
      throat: 'throated'
    };
    const request = spec.request(slots, values, options, ctx, {
      boreDiameter: 6,
      outsideDiameter: 65
    });
    expect(request).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'enveloping-worm',
        teeth: 2,
        mateTeeth: 30,
        pitch: 2,
        diameterFactor: 10,
        hand: 'left',
        faceWidth: 24,
        boreDiameter: 6
      }
    });
    const gear = request?.tool === 'gear' ? request.gear : null;
    for (const field of [
      'helixAngleDeg',
      'herringbone',
      'profileShift',
      'throated',
      'outsideDiameter'
    ]) {
      expect(gear).not.toHaveProperty(field);
    }
    // Its count chip is its starts, as on a worm.
    const chips = spec
      .handles(slots, { module: 2, diameterFactor: 10 }, CTX, options)
      .filter((handle) => handle.kind === 'chip')
      .map((handle) => handle.valueId);
    expect(chips).toEqual(['starts', 'module']);
  });

  it('gear: an enveloping wheel sends its worm and outside diameter', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const ctx = { ...CTX, touched: ['helixAngleDeg', 'profileShift'] };
    const values = {
      teeth: 30,
      module: 2,
      faceWidth: 8,
      starts: 1,
      diameterFactor: 10,
      wormLength: 24,
      outsideDiameter: 65,
      helixAngleDeg: 20,
      profileShift: 0.3
    };
    // The throat option belongs to worm wheels; an enveloping wheel always
    // wraps its worm.
    const options = {
      gearType: 'enveloping-wheel',
      sizing: 'module',
      throat: 'plain'
    };
    const request = spec.request(slots, values, options, ctx, {
      outsideDiameter: 65
    });
    expect(request).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'enveloping-wheel',
        teeth: 30,
        mateTeeth: 1,
        pitch: 2,
        diameterFactor: 10,
        wormLength: 24,
        outsideDiameter: 65,
        faceWidth: 8
      }
    });
    const gear = request?.tool === 'gear' ? request.gear : null;
    for (const field of [
      'helixAngleDeg',
      'herringbone',
      'profileShift',
      'throated'
    ]) {
      expect(gear).not.toHaveProperty(field);
    }
    // Its worm's fields and outside diameter show; no throat choice does.
    const state = { options, numbers: {} };
    const shown = (id: string) =>
      spec.values.find((value) => value.id === id)?.when?.(state) !== false;
    for (const id of [
      'starts',
      'diameterFactor',
      'wormLength',
      'outsideDiameter'
    ]) {
      expect(shown(id)).toBe(true);
    }
    expect(shown('mateTeeth')).toBe(false);
    const option = (id: string) =>
      spec.options?.find((entry) => entry.id === id)?.when?.(state) !== false;
    expect(option('hand')).toBe(true);
    expect(option('throat')).toBe(false);
    // Its teeth drag on its pitch circle, as a worm wheel's do; the module
    // is a chip.
    const handles = spec.handles(slots, { module: 2, teeth: 30 }, CTX, options);
    expect(
      handles
        .filter((handle) => handle.kind === 'chip')
        .map((handle) => handle.valueId)
    ).toEqual(['module']);
    expect(handles.find((handle) => handle.valueId === 'teeth')).toMatchObject({
      kind: 'linear',
      params: { scale: 1 },
      step: 1
    });
  });

  it('gear: a throated wheel sends its throat and outside diameter', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const values = {
      teeth: 30,
      module: 2,
      faceWidth: 12,
      starts: 2,
      diameterFactor: 10,
      outsideDiameter: 65
    };
    const options = {
      gearType: 'worm-wheel',
      sizing: 'module',
      throat: 'throated'
    };
    const throated = spec.request(slots, values, options, CTX, {
      outsideDiameter: 65
    });
    expect(throated).toMatchObject({
      tool: 'gear',
      gear: { gearType: 'worm-wheel', throated: true, outsideDiameter: 65 }
    });
    // 0 leaves the outside diameter to the kernel default.
    const byDefault = spec.request(
      slots,
      { ...values, outsideDiameter: 0 },
      options,
      CTX,
      { outsideDiameter: 0 }
    );
    const gear = byDefault?.tool === 'gear' ? byDefault.gear : null;
    expect(gear).toMatchObject({ throated: true });
    expect(gear).not.toHaveProperty('outsideDiameter');
    // A plain wheel, and a worm, take neither.
    for (const other of [
      { ...options, throat: 'plain' },
      { ...options, gearType: 'worm' }
    ]) {
      const request = spec.request(slots, values, other, CTX, {
        outsideDiameter: 65
      });
      const plain = request?.tool === 'gear' ? request.gear : null;
      expect(plain).not.toHaveProperty('throated');
      expect(plain).not.toHaveProperty('outsideDiameter');
    }
  });

  it('gear: a bevel gear sends its mate and drops spur-only fields', () => {
    const spec = IN_PLACE_TOOL_SPECS.gear;
    const slots: InPlaceSlots = {
      ...EMPTY,
      plane: {
        kind: 'principal',
        plane: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      }
    };
    const options = {
      gearType: 'bevel',
      sizing: 'module',
      hand: 'left',
      helix: 'herringbone'
    };
    const ctx = {
      ...CTX,
      touched: ['helixAngleDeg', 'profileShift', 'shaftAngleDeg']
    };
    const values = {
      teeth: 20,
      module: 2,
      faceWidth: 8,
      mateTeeth: 40,
      shaftAngleDeg: 70,
      helixAngleDeg: 20,
      profileShift: 0.3,
      boreDiameter: 10,
      rimDiameter: 60
    };
    const request = spec.request(slots, values, options, ctx, {
      boreDiameter: 10
    });
    expect(request).toMatchObject({
      tool: 'gear',
      gear: {
        gearType: 'bevel',
        teeth: 20,
        pitch: 2,
        mateTeeth: 40,
        shaftAngleDeg: 70,
        faceWidth: 8,
        boreDiameter: 10,
        axis: { x: 0, y: 0, z: 1 }
      }
    });
    const gear = request?.tool === 'gear' ? request.gear : null;
    for (const field of [
      'helixAngleDeg',
      'hand',
      'herringbone',
      'profileShift',
      'rimDiameter'
    ]) {
      expect(gear).not.toHaveProperty(field);
    }
    // An untouched shaft angle is left to its 90° default.
    const square = spec.request(slots, values, options, CTX);
    expect(square?.tool === 'gear' && square.gear).not.toHaveProperty(
      'shaftAngleDeg'
    );
  });

  it('draft: the pull direction comes from Options', () => {
    const spec = IN_PLACE_TOOL_SPECS.draft;
    const request = spec.request(
      { ...EMPTY, faces: [TOP] },
      { angle: 5 },
      { pull: '-X' },
      CTX
    );
    expect(request).toMatchObject({
      state: {
        operation: 'draft',
        value: { pullDirection: { x: '-1', y: '0', z: '0' }, angleDeg: '5' }
      }
    });
  });
});

describe('profileOutline', () => {
  it("an implicit revolve profile is the sketch's first object only", () => {
    const square = (x: number) => [
      { x, y: 0 },
      { x: x + 1, y: 0 },
      { x: x + 1, y: 1 },
      { x, y: 1 }
    ];
    const ctx: InPlaceContext = {
      ...CTX,
      sketchViews: [
        {
          sketchId: 's1' as SketchId,
          basis: {
            origin: { x: 0, y: 0, z: 0 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          },
          regions: [
            { regionFingerprint: 1, outer: square(0) },
            { regionFingerprint: 2, outer: square(50) }
          ]
        }
      ]
    };
    const implicit = {
      sketchId: 's1' as SketchId,
      reference: { all: true as const, sourceEntityIds: [] },
      regionFingerprint: 1,
      implicit: true as const
    };
    expect(profileOutline(ctx, implicit).every((p) => p.x <= 1)).toBe(true);
    // An explicit whole-sketch pick still spans every region.
    const { implicit: _implicit, ...whole } = implicit;
    expect(profileOutline(ctx, whole).some((p) => p.x >= 50)).toBe(true);
  });
});

describe('face-attached profile travel', () => {
  const sketchId = 'profile' as SketchId;
  const pathSketchId = 'path' as SketchId;
  const ctx: InPlaceContext = {
    ...CTX,
    sketchViews: [
      {
        sketchId,
        basis: canonicalPlaneBasis('XY'),
        regions: [
          {
            regionFingerprint: 1,
            outer: [
              { x: 2, y: 0 },
              { x: 4, y: 0 },
              { x: 4, y: 2 },
              { x: 2, y: 2 }
            ]
          }
        ]
      }
    ]
  };
  const pick = {
    sketchId,
    reference: { all: true as const, sourceEntityIds: [] },
    regionFingerprint: 1
  };

  it('uses the initial turn only when the revolve stays on one side of the face', () => {
    const axis = {
      id: 'sketch-vertical',
      label: 'Vertical axis',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
      choice: { axis: 'vertical' as const }
    };
    const request = {
      tool: 'revolve' as const,
      sketchId,
      axis: { axis: 'vertical' as const }
    };
    const slots = { ...EMPTY, profiles: [pick], axis };
    const reversed = {
      ...slots,
      axis: { ...axis, direction: { x: 0, y: -1, z: 0 } }
    };
    expect(
      profileTravelDirection({ ...request, angleDeg: 90 }, slots, ctx)
    ).toBe('into');
    expect(
      profileTravelDirection({ ...request, angleDeg: 90 }, reversed, ctx)
    ).toBe('away');
    expect(
      profileTravelDirection({ ...request, angleDeg: 270 }, slots, ctx)
    ).toBe('unknown');
    expect(profileTravelDirection(request, reversed, ctx)).toBe('unknown');
  });

  it('uses the sweep end nearest the profile plane even when its line is drawn in reverse', () => {
    const request = {
      tool: 'sweep' as const,
      profile: { sketchId, profile: pick.reference },
      path: { sketchId: pathSketchId, entityIds: ['line'] },
      mode: 'standard' as const,
      construction: 'in-place' as const
    };
    const slots = { ...EMPTY, profiles: [pick] };
    const endpoints = [
      { x: 2, y: -4 },
      { x: 2, y: 0 }
    ];
    for (const [start, end] of [endpoints, [...endpoints].reverse()]) {
      const path: InPlaceContext['sketchPath'] = () => ({
        basis: canonicalPlaneBasis('XZ'),
        curves: [{ id: 'line', kind: 'line', start: start!, end: end! }]
      });
      expect(
        profileTravelDirection(request, slots, { ...ctx, sketchPath: path })
      ).toBe('away');
    }
  });
});

describe('a revolve about its profile middle', () => {
  it('still has its angle rig, square to the axis', () => {
    const square = (x: number) => [
      { x, y: 0 },
      { x: x + 2, y: 0 },
      { x: x + 2, y: 2 },
      { x, y: 2 }
    ];
    const ctx: InPlaceContext = {
      ...CTX,
      sketchViews: [
        {
          sketchId: 's1' as SketchId,
          basis: {
            origin: { x: 0, y: 0, z: 0 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          },
          // Two regions either side of the vertical axis: their middle is on it.
          regions: [
            { regionFingerprint: 1, outer: square(-6) },
            { regionFingerprint: 2, outer: square(4) }
          ]
        }
      ]
    };
    const pick = {
      sketchId: 's1' as SketchId,
      reference: { all: true as const, sourceEntityIds: [] },
      regionFingerprint: 1
    };
    const axis = {
      id: 'sketch-vertical',
      label: 'Sketch vertical axis',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
      choice: { axis: 'vertical' as const }
    };
    const [handle] = IN_PLACE_TOOL_SPECS.revolve.handles(
      { ...EMPTY, profiles: [pick], axis },
      {},
      ctx,
      {}
    );
    expect(handle).toMatchObject({ valueId: 'angle', kind: 'angle' });
  });
});

describe('body tools', () => {
  it('mirror: a plane slid along its normal moves the mirror plane', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots: InPlaceSlots = {
      ...EMPTY,
      bodies: [BODY],
      plane: {
        kind: 'principal',
        plane: 'YZ',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    };
    expect(spec.request(slots, { offset: 5 }, {}, CTX)).toMatchObject({
      state: {
        operation: 'mirror',
        value: { origin: { x: '5', y: '0', z: '0' }, normal: { x: '1' } }
      }
    });
    // The handle stands on the plane level with the body's middle.
    expect(spec.handles(slots, {}, CTX, {})[0]).toMatchObject({
      valueId: 'offset',
      params: { origin: { x: 0, y: 5, z: 2 } }
    });
  });

  it('draft: a clicked hinge waits for a click', () => {
    const spec = IN_PLACE_TOOL_SPECS.draft;
    // An edited draft's faces carry no clicked point.
    const face: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 3,
      topologyId: 'f3',
      surfaceType: 'plane',
      centroid: { x: 0, y: 0, z: 5 }
    };
    const slots = { ...EMPTY, faces: [face] };
    expect(spec.ready(slots, { neutral: 'point' })).toBe(false);
    expect(spec.request(slots, {}, { neutral: 'point' }, CTX)).toBeNull();
    expect(spec.hint(slots, { neutral: 'point' })).toMatch(/hinge goes/);
    const clicked = { ...face, hash: 4, point: { x: 1, y: 2, z: 3 } };
    const both = { ...EMPTY, faces: [face, clicked] };
    expect(spec.ready(both, { neutral: 'point' })).toBe(true);
    expect(spec.request(both, {}, { neutral: 'point' }, CTX)).toMatchObject({
      state: { value: { neutralPoint: { x: '1', y: '2', z: '3' } } }
    });
  });

  it('mirror: a typed plane needs no pick and goes out as typed', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots: InPlaceSlots = { ...EMPTY, bodies: [BODY] };
    expect(spec.ready(slots, {})).toBe(false);
    expect(spec.ready(slots, { planeMode: 'typed' })).toBe(true);
    expect(
      spec.request(
        slots,
        {
          planeOX: 'wall',
          planeOY: 0,
          planeOZ: 1,
          planeNX: 0,
          planeNY: 1,
          planeNZ: 0
        },
        { planeMode: 'typed' },
        CTX,
        {
          planeOX: 4,
          planeOY: 0,
          planeOZ: 1,
          planeNX: 0,
          planeNY: 1,
          planeNZ: 0
        }
      )
    ).toMatchObject({
      state: {
        operation: 'mirror',
        value: {
          origin: { x: 'wall', y: '0', z: '1' },
          normal: { x: '0', y: '1', z: '0' }
        }
      }
    });
  });

  it('split: a datum plane is stored by id and has no slide', () => {
    const spec = IN_PLACE_TOOL_SPECS.split;
    const slots: InPlaceSlots = {
      ...EMPTY,
      bodies: [BODY],
      plane: { kind: 'datum', featureId: 'plane_1' as FeatureId }
    };
    expect(
      spec.request(slots, { offset: 3 }, { keepOriginal: 'yes' }, CTX)
    ).toMatchObject({
      state: {
        operation: 'split',
        value: { datumFeatureId: 'plane_1', keepOriginal: true }
      }
    });
    expect(spec.handles(slots, {}, CTX, {})).toEqual([]);
  });

  // M11 (schema v170): a Split holds its plane as a tool and takes another.
  it('split: held tools come first, then the plane being picked', () => {
    const spec = IN_PLACE_TOOL_SPECS.split;
    const yz = {
      kind: 'principal' as const,
      plane: 'YZ',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 }
    };
    const picked: InPlaceSlots = { ...EMPTY, bodies: [BODY], plane: yz };
    const held = holdSplitTool(picked, { offset: 5 }, {}, { offset: 5 });
    expect(held).toEqual({
      fields: {
        origin: { x: '5', y: '0', z: '0' },
        normal: { x: '1', y: '0', z: '0' }
      },
      label: 'X = 5'
    });
    const one: InPlaceSlots = {
      ...EMPTY,
      bodies: [BODY],
      plane: null,
      splitTools: [held!]
    };
    // One held tool and no plane yet: the one-plane Split, already ready.
    expect(spec.ready(one, {})).toBe(true);
    expect(spec.hint(one, {})).toMatch(/1 tool · Pick another plane/);
    const single = spec.request(one, {}, {}, CTX);
    expect(single).toMatchObject({
      state: { operation: 'split', value: { origin: { x: '5' } } }
    });
    expect(
      (single as { state: { value: object } }).state.value
    ).not.toHaveProperty('tools');
    const xz = {
      kind: 'principal' as const,
      plane: 'XZ',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 1, z: 0 }
    };
    expect(
      spec.request(
        { ...one, plane: xz },
        { offset: 5 },
        { keepOriginal: 'yes' },
        CTX
      )
    ).toMatchObject({
      state: {
        operation: 'split',
        value: {
          origin: { x: '5', y: '0', z: '0' },
          keepOriginal: true,
          tools: [
            {
              origin: { x: '0', y: '5', z: '0' },
              normal: { x: '0', y: '1', z: '0' }
            }
          ]
        }
      }
    });
  });

  it('split: a held tool is listed by the axis it crosses, or as a datum', () => {
    expect(
      splitToolLabel({
        origin: { x: '0', y: '0', z: 'depth / 2' },
        normal: { x: '0', y: '0', z: '1' }
      })
    ).toBe('Z = depth / 2');
    expect(
      splitToolLabel({
        origin: { x: '0', y: '0', z: '0' },
        normal: { x: '0', y: '0', z: '1' },
        datumFeatureId: 'plane_1' as FeatureId
      })
    ).toBe('Datum plane');
    expect(
      splitToolLabel({
        origin: { x: '0', y: '0', z: '0' },
        normal: { x: '1', y: '1', z: '0' }
      })
    ).toBe('Plane');
  });

  // M11 (owner decision D5): which Split inputs a refusal names over the
  // kept frame. The request stores the plane already slid, so the frames'
  // own values, options and picks tell the plane and the offset apart.
  it('split: a refusal names the inputs that changed since the frame that built', () => {
    const spec = IN_PLACE_TOOL_SPECS.split;
    const face = {
      kind: 'face' as const,
      origin: { x: 20, y: 5, z: 2 },
      normal: { x: 1, y: 0, z: 0 }
    };
    const frame = (
      values: Record<string, number>,
      options: Record<string, string> = {},
      slots: Partial<InPlaceSlots> = {}
    ) => {
      const picks = { ...EMPTY, bodies: [BODY], plane: face, ...slots };
      const chosen = { planeMode: 'picked', keepOriginal: 'no', ...options };
      const all = {
        offset: 0,
        planeOX: 0,
        planeOY: 0,
        planeOZ: 0,
        planeNX: 0,
        planeNY: 0,
        planeNZ: 1,
        ...values
      };
      return {
        request: spec.request(picks, all, chosen, CTX, all)!,
        inputs: { values: all, options: chosen, slots: picks }
      };
    };
    const named = (
      built: ReturnType<typeof frame>,
      refused: ReturnType<typeof frame>
    ) =>
      spec.refusedInputs!(built.request, refused.request, {
        built: built.inputs,
        refused: refused.inputs
      });
    const built = frame({ offset: -8 });
    expect(named(built, built)).toEqual([]);
    expect(named(built, frame({ offset: 4 }))).toEqual(['Offset']);
    expect(
      named(built, frame({ offset: -8 }, { keepOriginal: 'yes' }))
    ).toEqual(['Original']);
    // Another face picked starts unslid: the pick is named, not the reset.
    const other = {
      kind: 'face' as const,
      origin: { x: 0, y: 5, z: 2 },
      normal: { x: -1, y: 0, z: 0 }
    };
    expect(named(built, frame({}, {}, { plane: other }))).toEqual(['Plane']);
    // ...and a slide typed on it since is named with it.
    expect(named(built, frame({ offset: 3 }, {}, { plane: other }))).toEqual([
      'Plane',
      'Offset'
    ]);
    // A datum plane picked is a plane change too.
    expect(
      named(
        built,
        frame({}, {}, { plane: { kind: 'datum', featureId: 'p' as FeatureId } })
      )
    ).toEqual(['Plane']);
    // The plane typed instead of picked, then its own origin and normal.
    const typed = frame({ offset: -8 }, { planeMode: 'typed' });
    expect(named(built, typed)).toEqual(['Plane']);
    expect(
      named(typed, frame({ offset: -8, planeOX: 30 }, { planeMode: 'typed' }))
    ).toEqual(['Origin']);
    expect(
      named(
        typed,
        frame({ offset: 0, planeNX: 1, planeNZ: 0 }, { planeMode: 'typed' })
      )
    ).toEqual(['Normal', 'Offset']);
    // Another body is not an input changed on this one: null, so no frame
    // of the old body stands for it, under a refusal or while it builds.
    const witness = { ...BODY, bodyId: 'body_w' as BodyId };
    expect(
      named(built, frame({ offset: 4 }, {}, { bodies: [witness] }))
    ).toBeNull();
    // Without the frames, or for another tool's request, nothing is named.
    expect(
      spec.refusedInputs!(built.request, frame({ offset: 4 }).request)
    ).toEqual([]);
    expect(
      spec.refusedInputs!(built.request, { tool: 'boolean' } as never, {
        built: built.inputs,
        refused: built.inputs
      })
    ).toEqual([]);
  });

  it('scale: about the body centre, the handle reaching its corner', () => {
    const spec = IN_PLACE_TOOL_SPECS.scale;
    const slots = { ...EMPTY, bodies: [BODY] };
    expect(spec.request(slots, { factor: 2 }, { copy: 'no' }, CTX)).toEqual({
      tool: 'transform',
      targetBodyId: 'body_a',
      translation: { x: 0, y: 0, z: 0 },
      scale: 2,
      pivot: { x: 10, y: 5, z: 2 }
    });
    const [handle] = spec.handles(slots, {}, CTX, {});
    expect(handle).toMatchObject({
      kind: 'linear',
      params: { scale: Math.hypot(10, 5, 2) }
    });
  });

  it('takes every value the stored feature takes, no narrower', () => {
    const spec = (tool: keyof typeof IN_PLACE_TOOL_SPECS, id: string) =>
      IN_PLACE_TOOL_SPECS[tool].values.find((value) => value.id === id)!;
    // Any positive size: a small inch hole, a thin wall, a fine helix.
    for (const [tool, id] of [
      ['hole', 'diameter'],
      ['hole', 'depth'],
      ['shell', 'thickness'],
      ['solid-offset', 'distance'],
      ['helical-sweep', 'height'],
      ['helical-sweep', 'turns']
    ] as const) {
      expect(valueInRange(spec(tool, id), 0.05)).toBe(true);
      expect(valueInRange(spec(tool, id), 0)).toBe(false);
    }
    // More than a turn, either way.
    expect(valueInRange(spec('axis-rotate', 'angle'), 450)).toBe(true);
    expect(valueInRange(spec('circular-pattern', 'angle'), -540)).toBe(true);
  });

  it('draft: an angle either way, up to a right angle', () => {
    const angle = IN_PLACE_TOOL_SPECS.draft.values.find(
      (value) => value.id === 'angle'
    )!;
    expect(valueInRange(angle, -12)).toBe(true);
    expect(valueInRange(angle, 60)).toBe(true);
    expect(valueInRange(angle, 90)).toBe(false);
  });

  it('scale: any positive factor, a unit conversion included', () => {
    const factor = IN_PLACE_TOOL_SPECS.scale.values.find(
      (value) => value.id === 'factor'
    )!;
    expect(valueInRange(factor, 1000)).toBe(true);
    expect(valueInRange(factor, 0.001)).toBe(true);
    expect(valueInRange(factor, 0)).toBe(false);
  });

  it('scale: its handle measures from the pivot chosen, and that pivot goes out', () => {
    const spec = IN_PLACE_TOOL_SPECS.scale;
    const slots = { ...EMPTY, bodies: [BODY] };
    // About the origin (an old scale's absent pivot): the handle runs from
    // there to the corner that factor carries, and no pivot is written.
    const [fromOrigin] = spec.handles(slots, {}, CTX, { pivot: 'origin' });
    expect(fromOrigin).toMatchObject({
      params: { origin: { x: 0, y: 0, z: 0 }, scale: Math.hypot(20, 10, 4) }
    });
    expect(
      spec.request(slots, { factor: 2 }, { pivot: 'origin' }, CTX)
    ).not.toHaveProperty('pivot');
    // About a typed point: its chips, and the point as typed.
    const handles = spec.handles(
      slots,
      { pivotX: 20, pivotY: 10, pivotZ: 4 },
      CTX,
      { pivot: 'typed' }
    );
    expect(handles.map((handle) => handle.valueId)).toEqual([
      'pivotX',
      'pivotY',
      'pivotZ',
      'factor'
    ]);
    expect(handles.at(-1)).toMatchObject({
      params: { origin: { x: 20, y: 10, z: 4 }, scale: Math.hypot(20, 10, 4) }
    });
    expect(
      spec.request(
        slots,
        { factor: 2, pivotX: 'px', pivotY: 10, pivotZ: 4 },
        { pivot: 'typed' },
        CTX
      )
    ).toMatchObject({ pivot: { x: 'px', y: 10, z: 4 } });
    // A new scale grows about the body's centre.
    expect(spec.request(slots, { factor: 2 }, {}, CTX)).toMatchObject({
      pivot: { x: 10, y: 5, z: 2 }
    });
  });

  it('scale: a body a later edit reshapes is scaled on a typed chip', () => {
    const spec = IN_PLACE_TOOL_SPECS.scale;
    const slots = { ...EMPTY, bodies: [BODY] };
    expect(
      spec.handles(slots, {}, { ...CTX, reshapedLater: true }, {})
    ).toEqual([expect.objectContaining({ valueId: 'factor', kind: 'chip' })]);
    // A body retargeted to that a later edit reshapes, likewise.
    expect(
      spec.handles(
        { ...EMPTY, bodies: [{ ...BODY, reshapedLater: true }] },
        {},
        CTX,
        {}
      )
    ).toEqual([expect.objectContaining({ valueId: 'factor', kind: 'chip' })]);
  });

  it('thicken: a conical wall offers its signed thickness without a handle (#2199)', () => {
    const spec = IN_PLACE_TOOL_SPECS.thicken;
    // A frustum's wall, R12 at Z0 to R6 at Z30: a curved face publishes no
    // normal, so no handle stands on it.
    const wall: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 7,
      topologyId: 'f7',
      surfaceType: 'cone',
      point: { x: 9, y: 0, z: 15 },
      center: { x: 0, y: 0, z: 15 },
      cone: {
        apex: { x: 0, y: 0, z: 60 },
        axis: { x: 0, y: 0, z: 1 },
        halfAngle: Math.atan(5)
      }
    };
    const slots = { ...EMPTY, faces: [wall] };
    expect(spec.handles(slots, {}, CTX, {})).toEqual([]);
    expect(spec.hint(slots)).toBe('Set the thickness in Options, either side');
    // A flat face still drags its thickness.
    expect(
      spec.hint({
        ...EMPTY,
        faces: [{ ...wall, normal: { x: 0, y: 0, z: 1 } }]
      })
    ).toBe('Drag the thickness, either side');
    const rows = inPlacePanelSections(
      spec,
      inPlacePanelState(spec, {}, {}),
      new Set()
    ).flatMap((section) =>
      section.rows.flatMap((row) => (row.kind === 'value' ? [row.id] : []))
    );
    expect(rows).toEqual(['thickness']);
    const thickness = spec.values.find((value) => value.id === 'thickness')!;
    for (const signed of [-1.5, 3]) {
      expect(valueInRange(thickness, signed)).toBe(true);
      expect(spec.request(slots, { thickness: signed }, {}, CTX)).toMatchObject(
        {
          tool: 'modeling',
          state: {
            operation: 'thicken',
            value: {
              targetBodyId: 'body_a',
              faceHash: 7,
              thickness: `${signed}`
            }
          }
        }
      );
    }
  });

  it('solid offset: a curved-only body still gets its offset handle', () => {
    const spec = IN_PLACE_TOOL_SPECS['solid-offset'];
    // A sphere's face publishes no normal.
    const round: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 5,
      topologyId: 'f5',
      surfaceType: 'sphere',
      center: { x: 0, y: 0, z: 10 }
    };
    const slots = { ...EMPTY, faces: [round] };
    expect(spec.handles(slots, {}, CTX, {})).toEqual([]);
    const [handle] = spec.handles(
      slots,
      {},
      {
        ...CTX,
        bodyBounds: () => ({
          min: { x: -5, y: -5, z: -5 },
          max: { x: 5, y: 5, z: 5 }
        })
      },
      {}
    );
    expect(handle).toMatchObject({
      valueId: 'distance',
      params: { origin: { x: 0, y: 0, z: 5 }, direction: { x: 0, y: 0, z: 1 } }
    });
  });

  it('rotate about axis: a datum axis is stored by reference', () => {
    const spec = IN_PLACE_TOOL_SPECS['axis-rotate'];
    const [axis] = axisCandidatesFor(EMPTY, CTX, 'datum');
    expect(axis?.id).toBe('datum:axis_1');
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY], axis: axis! },
        { angle: 90 },
        { copy: 'yes' },
        CTX
      )
    ).toMatchObject({
      tool: 'transform',
      axisRotation: { axis: { datumFeatureId: 'axis_1' }, angleDeg: 90 },
      copy: true
    });
  });

  it('rotate about axis: an axis through the body middle still has its rig', () => {
    const spec = IN_PLACE_TOOL_SPECS['axis-rotate'];
    // BODY's middle is (10, 5, 2): a vertical axis through it.
    const axis = {
      id: 'datum:centre',
      label: 'Centre',
      origin: { x: 10, y: 5, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
      choice: { datumFeatureId: 'centre' as FeatureId }
    };
    const [handle] = spec.handles(
      { ...EMPTY, bodies: [BODY], axis },
      {},
      CTX,
      {}
    );
    expect(handle).toMatchObject({ valueId: 'angle', kind: 'angle' });
    expect(handle?.kind === 'angle' && handle.params.radius).toBeCloseTo(
      Math.hypot(10, 5) * 1.15
    );
    // A body with no extent has no rig: its angle is typed.
    const point = {
      ...BODY,
      min: { x: 10, y: 5, z: 0 },
      max: { x: 10, y: 5, z: 4 }
    };
    expect(
      spec.handles({ ...EMPTY, bodies: [point], axis }, {}, CTX, {})
    ).toEqual([expect.objectContaining({ valueId: 'angle', kind: 'chip' })]);
  });

  it('circular pattern: an axis through the body middle keeps its angle rig and count', () => {
    const spec = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const axis = {
      id: 'world-z',
      label: 'Z axis',
      origin: { x: 10, y: 5, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
      choice: { world: 'z' as const }
    };
    expect(
      spec
        .handles({ ...EMPTY, bodies: [BODY], axis }, {}, CTX, {})
        .filter((handle) => handle.kind !== 'instance')
        .map((handle) => [handle.valueId, handle.kind])
    ).toEqual([
      ['angle', 'angle'],
      ['count', 'chip']
    ]);
  });

  it('booleans: picks in order, the first the base; keep from Options', () => {
    const spec = IN_PLACE_TOOL_SPECS.subtract;
    expect(spec.ready({ ...EMPTY, bodies: [BODY] })).toBe(false);
    const slots = { ...EMPTY, bodies: [BODY, OTHER] };
    // Who is cut from whom, by name; a count while a body has none.
    const named = {
      ...CTX,
      bodyName: (id: string) => ({ body_a: 'Block', body_b: 'Peg' })[id]
    };
    expect(spec.hint(slots, {}, named)).toBe('Cut Peg from Block · pick more');
    expect(IN_PLACE_TOOL_SPECS.union.hint(slots, {}, named)).toBe(
      'Join Block and Peg · pick more'
    );
    expect(IN_PLACE_TOOL_SPECS.intersect.hint(slots, {}, named)).toBe(
      'Keep what Block and Peg share · pick more'
    );
    expect(spec.hint(slots)).toBe('2 bodies · pick more');
    for (const [value, label] of [
      ['target', 'Base body'],
      ['tools', 'Tool bodies'],
      ['all', 'All bodies']
    ] as const) {
      expect(spec.hint(slots, { keepOriginals: value })).toContain(
        `Keep originals: ${label}`
      );
    }
    expect(spec.request(slots, {}, { keepOriginals: 'target' }, CTX)).toEqual({
      tool: 'boolean',
      operation: 'subtract',
      targetBodyIds: ['body_a', 'body_b'],
      keepOriginals: 'target'
    });
    expect(
      spec.request(slots, {}, { keepOriginals: 'none' }, CTX)
    ).not.toHaveProperty('keepOriginals');
  });
});

describe('patterns', () => {
  it('linear: spacing along the Options axis, count on its chip', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    expect(
      spec.request(slots, { spacing: 30, count: 4 }, { axis: 'y' }, CTX)
    ).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      patternKind: 'linear',
      count: 4,
      axis: 'y',
      spacing: 30
    });
    // M02: then a skip toggle on each copy, the original left out.
    expect(
      spec.handles(slots, {}, CTX, { axis: 'y' }).map((h) => h.kind)
    ).toEqual(['linear', 'chip', 'instance', 'instance']);
  });

  describe('the spacing a new one starts from', () => {
    const BLOCK: BodyPick = {
      bodyId: 'body_a' as BodyId,
      min: { x: 0, y: 0, z: 0 },
      max: { x: 30, y: 10, z: 60 }
    };
    const linear = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const grid = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const path = IN_PLACE_TOOL_SPECS['path-pattern'];
    const slots = { ...EMPTY, bodies: [BLOCK] };
    const mm = { ...CTX, units: 'mm' as const };
    const start = (spec: InPlaceToolSpec) => ({
      numbers: Object.fromEntries(spec.values.map((v) => [v.id, v.initial])),
      options: Object.fromEntries(
        (spec.options ?? []).map((option) => [option.id, option.initial])
      )
    });
    const of = (
      spec: InPlaceToolSpec,
      options: Record<string, string> = {},
      numbers: Record<string, number> = {},
      ctx: InPlaceContext = mm,
      picks: InPlaceSlots = slots
    ) => {
      const first = start(spec);
      return spec.defaults!(
        picks,
        ctx,
        { ...first.numbers, ...numbers },
        { ...first.options, ...options }
      );
    };

    it('linear: clears the body along the axis, or a custom direction', () => {
      expect(of(linear)).toEqual({ spacing: 40, total: 80 });
      expect(of(linear, { axis: 'y' })).toEqual({ spacing: 20, total: 40 });
      expect(of(linear, { axis: 'z' })).toEqual({ spacing: 75, total: 150 });
      // (30 + 60) / √2 = 63.64, and a quarter again: 79.55.
      expect(
        of(linear, { axis: 'custom' }, { dirX: 1, dirY: 0, dirZ: -1 })
      ).toEqual({ spacing: 80, total: 160 });
      // No direction typed yet runs along X, as its handles do.
      expect(
        of(linear, { axis: 'custom' }, { dirX: 0, dirY: 0, dirZ: 0 })
      ).toEqual({ spacing: 40, total: 80 });
    });

    it('linear: a count makes the total longer, not the step shorter', () => {
      expect(of(linear, { extent: 'total' }, { count: 5 })).toEqual({
        spacing: 40,
        total: 160
      });
      const request = linear.request(
        slots,
        { count: 5, total: 160 },
        { axis: 'x', extent: 'total' },
        mm
      );
      expect(request).toMatchObject({ spacing: 160, spacingMode: 'total' });
    });

    it('grid: each direction clears the body its own way', () => {
      expect(of(grid)).toEqual({ spacing: 40, spacing2: 20 });
      expect(of(grid, { axis: 'z', axis2: 'x' })).toEqual({
        spacing: 75,
        spacing2: 40
      });
      expect(of(grid, { axis3: 'z' })).toEqual({
        spacing: 40,
        spacing2: 20,
        spacing3: 75,
        total3: 75
      });
      expect(of(grid, { axis3: 'z' }, { count3: 4 })).toMatchObject({
        total3: 225
      });
    });

    it('reads tidy in the unit shown', () => {
      expect(of(linear, {}, {}, { ...mm, displayUnits: 'inch' })).toEqual({
        spacing: 38.1,
        total: 76.2
      });
    });

    it('is 20 mm with nothing picked, in any unit', () => {
      const nothing = (
        spec: InPlaceToolSpec,
        ctx: Partial<InPlaceContext> = {},
        options: Record<string, string> = {}
      ) => of(spec, options, {}, { ...mm, ...ctx }, EMPTY);
      expect(nothing(linear)).toEqual({ spacing: 20, total: 40 });
      expect(nothing(grid)).toEqual({ spacing: 20, spacing2: 20 });
      expect(nothing(path)).toEqual({ spacing: 20 });
      // Never the bare number: 20 in is half a metre, 20 m a building.
      expect(nothing(linear, { units: 'inch' })).toEqual({
        spacing: 1,
        total: 2
      });
      expect(nothing(linear, { units: 'm' })).toEqual({
        spacing: 0.02,
        total: 0.04
      });
      expect(nothing(linear, { displayUnits: 'inch' })).toEqual({
        spacing: 25.4,
        total: 50.8
      });
      expect(nothing(path, { units: 'inch' })).toEqual({ spacing: 1 });
      expect(nothing(grid, { units: 'inch' }, { axis3: 'z' })).toEqual({
        spacing: 1,
        spacing2: 1,
        spacing3: 1,
        total3: 1
      });
      expect(
        nothing(linear, { units: 'inch' }, { repeat: 'features' })
      ).toEqual({ spacing: 1, total: 2 });
    });

    describe('along a path', () => {
      const SKETCH = 'sketch_path' as SketchId;
      // Beside the block, on the ground: 90 along +x, then 50 along +y.
      const lines: Record<string, [number, number, number, number]> = {
        a: [0, -5, 90, -5],
        b: [90, -5, 90, 45],
        // Closes a and b into a triangle.
        c: [90, 45, 0, -5]
      };
      const ctx: InPlaceContext = {
        ...mm,
        sketchPath: (_sketchId, entityIds) => ({
          basis: {
            origin: { x: 0, y: 0, z: 0 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          },
          curves: entityIds.map((id) => {
            const [x1, y1, x2, y2] = lines[id]!;
            return {
              kind: 'line' as const,
              id,
              start: { x: x1, y: y1 },
              end: { x: x2, y: y2 }
            };
          })
        })
      };
      const picked = (...ids: string[]): InPlaceSlots => ({
        ...slots,
        path: ids.map((entityId) => ({ sketchId: SKETCH, entityId }))
      });
      const on = (
        ids: string[],
        numbers: Record<string, number> = {},
        more: Partial<InPlaceContext> = {}
      ) => of(path, {}, numbers, { ...ctx, ...more }, picked(...ids));

      it('shares its length out, as lines are added and the count changes', () => {
        expect(on(['a'])).toEqual({ spacing: 45 });
        expect(on(['a', 'b'])).toEqual({ spacing: 70 });
        expect(on(['a', 'b'], { count: 5 })).toEqual({ spacing: 35 });
        // Closed, 242.96 round: a third of it each.
        expect(on(['a', 'b', 'c'])).toEqual({ spacing: 80 });
      });

      it('starts where the tool can build it, at any count', () => {
        for (const ids of [['a'], ['a', 'b'], ['a', 'b', 'c']]) {
          for (const count of [2, 3, 7, 40, 100]) {
            const numbers = { count, ...on(ids, { count }) };
            expect(
              path.standingRefusal!(
                numbers,
                start(path).options,
                picked(...ids),
                ctx
              ),
              `${count} on ${ids.join()}`
            ).toBeNull();
          }
        }
      });

      /** The start on a path of straight lines, for a body of its own. */
      const onLines = (
        points: [number, number][],
        body: Pick<BodyPick, 'min' | 'max'>,
        options: Record<string, string> = {},
        more: Partial<InPlaceContext> = {},
        numbers: Record<string, number> = {}
      ) => {
        let read = 0;
        const curves = points.slice(1).map(([x, y], index) => ({
          kind: 'line' as const,
          id: `line_${index}`,
          get start() {
            read += 1;
            return { x: points[index]![0], y: points[index]![1] };
          },
          end: { x, y }
        }));
        const basis = {
          origin: { x: 0, y: 0, z: 0 },
          u: { x: 1, y: 0, z: 0 },
          v: { x: 0, y: 1, z: 0 },
          normal: { x: 0, y: 0, z: 1 }
        };
        const start = of(
          path,
          options,
          numbers,
          { ...mm, sketchPath: () => ({ basis, curves }), ...more },
          {
            ...EMPTY,
            bodies: [{ bodyId: 'body_a' as BodyId, ...body }],
            path: curves.map(({ id }) => ({ sketchId: SKETCH, entityId: id }))
          }
        );
        return { start, read };
      };

      it('measures a copy that follows the path as it is turned', () => {
        // A 10 mm cube 50 mm off the start: at 50 mm each, the last copy's
        // quarter turn about the start would bring it back onto the first.
        const corner: [number, number][] = [
          [0, 0],
          [50, 0],
          [50, 50]
        ];
        const cube = {
          min: { x: -5, y: 45, z: 0 },
          max: { x: 5, y: 55, z: 10 }
        };
        expect(onLines(corner, cube).start).toEqual({ spacing: 50 });
        expect(onLines(corner, cube, { orient: 'tangent' }).start).toEqual({
          spacing: 43
        });
      });

      it('keeps copies apart between tidy numbers, and thin ones too', () => {
        const at = (x: number, y: number, z: number, from = 0) => ({
          min: { x: from, y: from, z: 0 },
          max: { x: from + x, y: from + y, z }
        });
        expect(
          onLines(
            [
              [0, 0],
              [21.9, 0]
            ],
            at(10.5, 10.5, 10.5)
          ).start
        ).toEqual({ spacing: 10.9 });
        expect(
          onLines(
            [
              [0, 0],
              [50, 0],
              [50, 2],
              [0, 2]
            ],
            at(10, 10, 0.003, -5)
          ).start
        ).toEqual({ spacing: 44 });
      });

      it('finds the few spacings that do on a path that runs back', () => {
        const back: [number, number][] = [
          [0, 0],
          [50.2, 0],
          [50.2, 2],
          [0.4, 2]
        ];
        const cube = {
          min: { x: -12.525, y: -12.525, z: 0 },
          max: { x: 12.525, y: 12.525, z: 25.05 }
        };
        // At 51 mm each, the last would stand 0.4 mm from the original.
        expect(onLines(back, cube).start).toEqual({ spacing: 25.1 });
      });

      it('is not worked out while a spacing the user set stands', () => {
        const long: [number, number][] = [
          [0, 0],
          [990_000, 0]
        ];
        const body = {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 20_000, y: 1, z: 1 }
        };
        // No room for a hundred of them: every try is made, and all fail.
        const free = onLines(long, body, {}, {}, { count: 100 });
        expect(free.start).toEqual({ spacing: 10_000 });
        expect(free.read).toBeLessThan(5000);
        const set = { touched: ['spacing'] };
        expect(onLines(long, body, {}, set, { count: 100 })).toEqual({
          start: {},
          read: 0
        });
      });

      it('is 20 mm until the path can be read', () => {
        expect(on([])).toEqual({ spacing: 20 });
        expect(on(['a'], {}, { sketchPath: () => null })).toEqual({
          spacing: 20
        });
        expect(
          on(['a'], {}, { sketchPath: () => 'That sketch is gone.' })
        ).toEqual({ spacing: 20 });
      });

      it('never touches an edited pattern', () => {
        const saved = {
          featureKind: 'pattern' as const,
          targetBodyId: 'body_a' as BodyId,
          patternKind: 'path' as const,
          count: 3,
          axis: 'x' as const,
          spacing: 20,
          angleDeg: 360,
          path: { sketchId: SKETCH, entityIds: ['a'] }
        };
        expect(on(['a'], {}, { saved })).toEqual({});
        expect(on(['a', 'b'], {}, { saved })).toEqual({});
      });
    });

    it('never touches an edited pattern', () => {
      const saved = {
        featureKind: 'pattern' as const,
        targetBodyId: 'body_a' as BodyId,
        patternKind: 'linear' as const,
        count: 3,
        axis: 'x' as const,
        spacing: 20,
        angleDeg: 360
      };
      expect(of(linear, {}, {}, { ...mm, saved })).toEqual({});
      expect(of(linear, { extent: 'total' }, {}, { ...mm, saved })).toEqual({});
      expect(
        of(
          grid,
          { axis3: 'z' },
          {},
          {
            ...mm,
            saved: { ...saved, patternKind: 'grid', spacing2: 20, count2: 3 }
          }
        )
      ).toEqual({});
    });

    it('measures a repeated feature by its own size, and keeps it on the part', () => {
      const bore = (x: number, size: number): FacePick => ({
        bodyId: 'body_a' as BodyId,
        hash: x,
        topologyId: `f${x}`,
        centroid: { x, y: 20, z: 5 },
        feature: {
          featureId: `feature_${x}` as FeatureId,
          name: `Hole ${x}`,
          bounds: {
            min: { x: x - size / 2, y: 20 - size / 2, z: 0 },
            max: { x: x + size / 2, y: 20 + size / 2, z: 10 }
          }
        }
      });
      const features = { repeat: 'features' };
      const on = (width: number, ...faces: FacePick[]) =>
        of(
          linear,
          features,
          {},
          {
            ...mm,
            bodyBounds: () => ({
              min: { x: 0, y: 0, z: 0 },
              max: { x: width, y: 40, z: 10 }
            })
          },
          { ...EMPTY, faces }
        );
      // A 300 mm plate does not space a 6 mm hole 375 mm apart.
      expect(on(300, bore(50, 6))).toEqual({ spacing: 20, total: 40 });
      expect(on(300, bore(50, 40))).toEqual({ spacing: 50, total: 100 });
      // Three on a 60 mm plate, from its middle.
      expect(on(60, bore(30, 6))).toEqual({ spacing: 10, total: 20 });
      // Two holes repeat as a pair: 26 mm of them, and a quarter again.
      expect(on(300, bore(50, 6), bore(70, 6))).toEqual({
        spacing: 35,
        total: 70
      });
      // One the mesh cannot size takes nothing from the one beside it.
      const { bounds: _bounds, ...unsized } = bore(50, 40).feature!;
      const point = { ...bore(50, 40), feature: unsized };
      expect(on(300, point)).toEqual({ spacing: 20, total: 40 });
      expect(on(300, point, bore(50, 40))).toEqual({ spacing: 50, total: 100 });
      // Nor does it stand 4 m wide on a 0.1 m plate, as its handles' box does.
      const plate = {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0.1, y: 0.1, z: 0.01 }
      };
      expect(
        of(
          linear,
          features,
          {},
          { ...mm, units: 'm', bodyBounds: () => plate },
          {
            ...EMPTY,
            faces: [{ ...point, centroid: { x: 0.03, y: 0.05, z: 0.01 } }]
          }
        )
      ).toEqual({ spacing: 0.02, total: 0.04 });
    });

    it('closes a repeated feature up where one more copy would leave the part', () => {
      const hole: FacePick = {
        bodyId: 'body_a' as BodyId,
        hash: 1,
        topologyId: 'f1',
        centroid: { x: 30, y: 30, z: 5 },
        feature: {
          featureId: 'feature_1' as FeatureId,
          name: 'Hole',
          bounds: {
            min: { x: 27, y: 27, z: 0 },
            max: { x: 33, y: 33, z: 10 }
          }
        }
      };
      const ctx: InPlaceContext = {
        ...mm,
        bodyBounds: () => ({
          min: { x: 0, y: 0, z: 0 },
          max: { x: 60, y: 60, z: 10 }
        })
      };
      const picks = { ...EMPTY, faces: [hole] };
      const features = { repeat: 'features' };
      expect(of(linear, features, { count: 4 }, ctx, picks)).toEqual({
        spacing: 8,
        total: 24
      });
      expect(
        of(grid, features, { count: 4, count2: 2 }, ctx, picks)
      ).toMatchObject({ spacing: 8, spacing2: 20 });
    });
  });

  it('linear: the count stands off the arrow when the copies run up', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const height = (options: Record<string, string>, dirZ = 0) => {
      const chip = spec
        .handles(slots, { spacing: 4, count: 3, dirX: 0, dirZ }, CTX, options)
        .find((handle) => handle.valueId === 'count');
      return chip?.kind === 'chip' ? chip.params.anchor.z : null;
    };
    expect(height({ axis: 'x' })).toBe(BODY.max.z);
    expect(height({ axis: 'z' })).toBe(BODY.min.z);
    expect(height({ axis: 'custom' }, 1)).toBe(BODY.min.z);
    expect(height({ axis: 'custom' }, -1)).toBe(BODY.max.z);
  });

  it('circular: a world axis or a datum axis', () => {
    const spec = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const candidates = axisCandidatesFor(EMPTY, CTX, 'world');
    expect(candidates.map((c) => c.id)).toEqual([
      'world-x',
      'world-y',
      'world-z',
      'datum:axis_1'
    ]);
    const z = candidates[2]!;
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY], axis: z },
        { count: 6, angle: 360 },
        {},
        CTX
      )
    ).toMatchObject({ axis: 'z', count: 6, angleDeg: 360 });
    const datum = candidates[3]!;
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY], axis: datum },
        { count: 4 },
        {},
        CTX
      )
    ).toMatchObject({ axisRef: { datumFeatureId: 'axis_1' } });
  });

  it('grid: two directions, two spacings, two counts', () => {
    const spec = IN_PLACE_TOOL_SPECS['grid-pattern'];
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY] },
        { spacing: 10, count: 2, spacing2: 15, count2: 3 },
        { axis: 'x', axis2: 'z' },
        CTX
      )
    ).toMatchObject({ axis: 'x', axis2: 'z', spacing2: 15, count2: 3 });
  });

  it('grid: each chip names the axis it runs along', () => {
    // F019: the second direction's chips read "3 count 2" and "Spacing 2
    // 20 mm", which left the user to guess which way they ran.
    const spec = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const labels = (axis: string, axis2: string) =>
      Object.fromEntries(
        spec
          .handles({ ...EMPTY, bodies: [BODY] }, {}, CTX, { axis, axis2 })
          .map((handle) => [handle.valueId, handle.label])
      );
    expect(labels('y', 'x')).toEqual({
      spacing: 'Y spacing',
      count: 'Y count',
      spacing2: 'X spacing',
      count2: 'X count'
    });
    expect(labels('x', 'z')).toMatchObject({
      count: 'X count',
      count2: 'Z count'
    });
  });
});

describe('M02 (schema v163) orientation and a third grid direction', () => {
  const zAxis = {
    id: 'world-z',
    label: 'Z axis',
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: 1 },
    choice: { world: 'z' as const }
  };

  it('circular: Uniform stores the orientation; Turned stores none', () => {
    const spec = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const slots = { ...EMPTY, bodies: [BODY], axis: zAxis };
    expect(
      spec.request(
        slots,
        { count: 4, angle: 360 },
        { orientation: 'uniform' },
        CTX
      )
    ).toMatchObject({ patternKind: 'circular', orientation: 'uniform' });
    expect(
      spec.request(
        slots,
        { count: 4, angle: 360 },
        { orientation: 'rotated' },
        CTX
      )
    ).not.toHaveProperty('orientation');
    expect(
      spec.options?.find((option) => option.id === 'orientation')?.initial
    ).toBe('rotated');
  });

  it('grid: a third direction adds its layers, labelled past the first', () => {
    const spec = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const values = {
      spacing: 30,
      count: 2,
      spacing2: 15,
      count2: 2,
      spacing3: 10,
      count3: 2
    };
    const options = { axis: 'x', axis2: 'y', axis3: 'z', skip: '1-1,1-1-1' };
    expect(spec.request(slots, values, options, CTX, values)).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      patternKind: 'grid',
      count: 2,
      axis: 'x',
      spacing: 30,
      axis2: 'y',
      spacing2: 15,
      count2: 2,
      axis3: 'z',
      count3: 2,
      spacing3: 10,
      skippedInstances: ['1-1', '1-1-1']
    });
    const handles = spec.handles(slots, values, CTX, options);
    expect(
      handles
        .filter((handle) => handle.kind !== 'instance')
        .map((handle) => [handle.valueId, handle.label])
    ).toEqual([
      ['spacing', 'X spacing'],
      ['spacing2', 'Y spacing'],
      ['count', 'X count'],
      ['count2', 'Y count'],
      ['spacing3', 'Z spacing'],
      ['count3', 'Z count']
    ]);
    // BODY's middle is (10, 5, 2): the first layer's copies keep their
    // labels, the second layer's add -1, 10 up.
    expect(
      handles.flatMap((handle) =>
        handle.kind === 'instance'
          ? [[handle.params.label, handle.params.anchor]]
          : []
      )
    ).toEqual([
      ['0-1', { x: 10, y: 20, z: 2 }],
      ['1-0', { x: 40, y: 5, z: 2 }],
      ['1-1', { x: 40, y: 20, z: 2 }],
      ['0-0-1', { x: 10, y: 5, z: 12 }],
      ['0-1-1', { x: 10, y: 20, z: 12 }],
      ['1-0-1', { x: 40, y: 5, z: 12 }],
      ['1-1-1', { x: 40, y: 20, z: 12 }]
    ]);
    // A third direction in the plane of the other two is no request.
    expect(spec.request(slots, values, { ...options, axis3: 'y' }, CTX)).toBe(
      null
    );
    expect(spec.hint(slots, { ...options, axis3: 'x' }, CTX)).toBe(
      'Choose a third direction off the other two'
    );
    // Without one, a layer's skip is dropped and nothing of it is stored.
    const flat = spec.request(
      slots,
      values,
      { ...options, axis3: 'none' },
      CTX,
      values
    );
    expect(flat).not.toHaveProperty('axis3');
    expect(flat).toMatchObject({ skippedInstances: ['1-1'] });
  });

  it('grid: a stored free first direction leaves only the second to clash (review)', () => {
    const spec = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const saved = {
      featureKind: 'pattern' as const,
      targetBodyId: 'body_a' as BodyId,
      patternKind: 'grid' as const,
      count: 2,
      axis: 'x' as const,
      spacing: 20,
      angleDeg: 360,
      direction: { x: 0, y: 0, z: 1 },
      axis2: 'y' as const,
      axis3: 'x' as const,
      count3: 2,
      spacing3: 20
    };
    const values = { count: 2, count2: 2, count3: 2, spacing3: 20 };
    const options = { axis: 'x', axis2: 'y', axis3: 'x' };
    const ctx = { ...CTX, saved };
    expect(spec.ready(slots, options, ctx)).toBe(true);
    expect(spec.request(slots, values, options, ctx, values)).toMatchObject({
      axis3: 'x'
    });
    expect(
      spec.request(slots, values, { ...options, axis3: 'y' }, ctx, values)
    ).toBe(null);
  });

  it('grid: a total depth is shared out between layers', () => {
    const spec = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const values = { count: 2, count2: 2, count3: 3, total3: 40 };
    const options = { axis: 'x', axis2: 'y', axis3: 'z', extent3: 'total' };
    expect(spec.request(slots, values, options, CTX, values)).toMatchObject({
      axis3: 'z',
      count3: 3,
      spacing3: 40,
      spacingMode3: 'total'
    });
    const layerTwo = spec
      .handles(slots, values, CTX, options)
      .find(
        (handle) =>
          handle.kind === 'instance' && handle.params.label === '0-0-2'
      );
    expect(layerTwo?.kind === 'instance' && layerTwo.params.anchor).toEqual({
      x: 10,
      y: 5,
      z: 42
    });
  });
});

describe('M02 feature patterns and skipped copies', () => {
  const HOLE = 'feature_hole' as FeatureId;
  const BORE: FacePick = {
    bodyId: 'body_a' as BodyId,
    hash: 21,
    topologyId: 'f21',
    surfaceType: 'cylinder',
    centroid: { x: 4, y: 5, z: 2 },
    cylinder: {
      axisStart: { x: 4, y: 5, z: 0 },
      axisEnd: { x: 4, y: 5, z: 4 },
      radius: 1.5
    },
    feature: { featureId: HOLE, name: 'Hole' }
  };
  const FEATURES = { repeat: 'features' } as const;

  it('Point pattern offers its sketch points only once the seed is picked (#2125)', () => {
    // The points' marks take a click before any face, so while they are
    // offered a visible point drawn over the hole takes the hole's click.
    const spec = IN_PLACE_TOOL_SPECS['point-pattern'];
    const offers = (slots: InPlaceSlots, options: Record<string, string>) =>
      spec.offersPath?.(slots, options);
    expect(offers(EMPTY, FEATURES)).toBe(false);
    expect(offers({ ...EMPTY, faces: [BORE] }, FEATURES)).toBe(true);
    // A face that names no feature is not a seed.
    const { feature: _feature, ...plain } = BORE;
    expect(offers({ ...EMPTY, faces: [plain] }, FEATURES)).toBe(false);
    // An edit's kept features are the seed though no face shows them.
    expect(offers(EMPTY, { ...FEATURES, keepSources: HOLE })).toBe(true);
    // Repeat: Body waits for the body.
    expect(offers(EMPTY, {})).toBe(false);
    expect(offers({ ...EMPTY, bodies: [BODY] }, {})).toBe(true);
  });

  it('Repeat: Features takes faces, many on one body, instead of the body', () => {
    for (const id of [
      'linear-pattern',
      'circular-pattern',
      'grid-pattern'
    ] as const) {
      const spec = IN_PLACE_TOOL_SPECS[id];
      expect(spec.options?.some((option) => option.id === 'repeat')).toBe(true);
      expect(takesFeatureFaces(spec, {})).toBe(false);
      expect(inPlaceBodyMode(spec, {})).toBe('one');
      expect(inPlaceFaceMode(spec, {})).toBeUndefined();
      expect(inPlaceBodyMode(spec, FEATURES)).toBeUndefined();
      expect(inPlaceFaceMode(spec, FEATURES)).toBe('many');
    }
    // A face command's own face list is unchanged.
    expect(inPlaceFaceMode(IN_PLACE_TOOL_SPECS.shell, {})).toBe('many');
  });

  it('picks through to the curved faces Thread, Gear teeth and Wrap take', () => {
    const surfaces = (id: keyof typeof IN_PLACE_TOOL_SPECS) =>
      inPlaceFacePickSurfaces(IN_PLACE_TOOL_SPECS[id], {});
    expect(surfaces('thread')).toEqual(['cylinder']);
    expect(surfaces('gear-teeth')).toEqual(['cylinder']);
    expect(surfaces('wrap')).toEqual(['cylinder', 'cone']);
    // One shared array: the viewport prop keeps its identity across renders.
    expect(surfaces('thread')).toBe(surfaces('gear-teeth'));
    // Hole lands where the click does, so a hidden flat face never takes it;
    // a command that takes any face, or none, picks as usual.
    expect(surfaces('hole')).toBeNull();
    expect(surfaces('shell')).toBeNull();
    expect(surfaces('linear-pattern')).toBeNull();
    expect(inPlaceFacePickSurfaces(null, {})).toBeNull();
  });

  it('takes the face under an edge only for a command with no use for edges', () => {
    const overEdges = (id: keyof typeof IN_PLACE_TOOL_SPECS) =>
      inPlaceFacesOverEdges(IN_PLACE_TOOL_SPECS[id], {});
    // Faces and nothing an edge could be: a tap on a small face, inside a
    // finger's edge band all over, still takes the face.
    expect(overEdges('hole')).toBe(true);
    expect(overEdges('shell')).toBe(true);
    // Edges are what Fillet takes; a datum may stand on an edge; a pattern
    // takes bodies (and an edge as its direction).
    expect(overEdges('fillet')).toBe(false);
    expect(overEdges('datum-axis')).toBe(false);
    expect(overEdges('linear-pattern')).toBe(false);
    // A pattern of features takes faces, and still an edge as its direction.
    expect(
      inPlaceFacesOverEdges(IN_PLACE_TOOL_SPECS['linear-pattern'], {
        repeat: 'features'
      })
    ).toBe(false);
    expect(inPlaceFacesOverEdges(null, {})).toBe(false);
  });

  it('lights whole bodies only for a command whose every click takes one', () => {
    const whole = (id: keyof typeof IN_PLACE_TOOL_SPECS) =>
      inPlaceTakesWholeBodies(IN_PLACE_TOOL_SPECS[id], {});
    expect(whole('subtract')).toBe(true);
    expect(whole('union')).toBe(true);
    // A mirror stands on a face, a pattern runs along an edge or turns about
    // a bore, and Hole and Fillet take no bodies at all.
    expect(whole('mirror')).toBe(false);
    expect(whole('linear-pattern')).toBe(false);
    expect(whole('circular-pattern')).toBe(false);
    expect(whole('hole')).toBe(false);
    expect(whole('fillet')).toBe(false);
    expect(inPlaceTakesWholeBodies(null, {})).toBe(false);
  });

  it('repeats the picked feature on its body, once however many faces name it', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const slots = {
      ...EMPTY,
      faces: [BORE, { ...BORE, hash: 22, topologyId: 'f22' }]
    };
    expect(spec.ready(slots, FEATURES)).toBe(true);
    expect(spec.ready({ ...EMPTY, bodies: [BODY] }, FEATURES)).toBe(false);
    expect(spec.hint({ ...EMPTY }, FEATURES)).toBe(
      'Click a hole, boss or cut to repeat'
    );
    expect(
      spec.request(
        slots,
        { spacing: 10, count: 3 },
        { ...FEATURES, axis: 'x' },
        CTX,
        { spacing: 10, count: 3 }
      )
    ).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      sourceFeatureIds: [HOLE],
      patternKind: 'linear',
      count: 3,
      axis: 'x',
      spacing: 10
    });
    // The handles stand on the hole, not the body's middle.
    const spacing = spec
      .handles(slots, { spacing: 10, count: 3 }, CTX, {
        ...FEATURES,
        axis: 'x'
      })
      .find((handle) => handle.valueId === 'spacing')!;
    expect(spacing.kind === 'linear' && spacing.params.origin).toEqual({
      x: 4,
      y: 5,
      z: 2
    });
  });

  it('places a toggle on every copy where it lands, and stores the skipped ones', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const options = { axis: 'x', skip: '2' };
    const toggles = spec
      .handles(slots, { spacing: 30, count: 4 }, CTX, options)
      .filter((handle) => handle.kind === 'instance');
    expect(
      toggles.map((handle) =>
        handle.kind === 'instance'
          ? [handle.params.label, handle.params.anchor.x, handle.params.skipped]
          : null
      )
    ).toEqual([
      ['1', 40, false],
      ['2', 70, true],
      ['3', 100, false]
    ]);
    const kept = spec
      .handles(slots, { spacing: 30, count: 4 }, CTX, { axis: 'x' })
      .filter((handle) => handle.kind === 'instance');
    expect(toggles.map((handle) => handle.key)).toEqual(
      kept.map((handle) => handle.key)
    );
    expect(
      spec.request(slots, { spacing: 30, count: 4 }, options, CTX, {
        spacing: 30,
        count: 4
      })
    ).toMatchObject({ skippedInstances: ['2'] });
    // A copy a lowered count no longer reaches is not stored.
    expect(
      spec.request(slots, { spacing: 30, count: 2 }, options, CTX, {
        spacing: 30,
        count: 2
      })
    ).not.toHaveProperty('skippedInstances');
  });

  it('labels a grid copy by column and row, and a ring copy by its turn', () => {
    const grid = IN_PLACE_TOOL_SPECS['grid-pattern'];
    const labels = grid
      .handles(
        { ...EMPTY, bodies: [BODY] },
        { spacing: 10, count: 2, spacing2: 20, count2: 3 },
        CTX,
        { axis: 'x', axis2: 'y' }
      )
      .flatMap((handle) =>
        handle.kind === 'instance' ? [handle.params.label] : []
      );
    expect(labels).toEqual(['0-1', '0-2', '1-0', '1-1', '1-2']);
    expect(
      grid.request(
        { ...EMPTY, bodies: [BODY] },
        { spacing: 10, count: 2, spacing2: 20, count2: 3 },
        { axis: 'x', axis2: 'y', skip: '1-1' },
        CTX,
        { spacing: 10, count: 2, spacing2: 20, count2: 3 }
      )
    ).toMatchObject({ skippedInstances: ['1-1'] });

    const ring = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const z = axisCandidatesFor(EMPTY, CTX, 'world')[2]!;
    const quarter = ring
      .handles(
        { ...EMPTY, bodies: [BODY], axis: z },
        { count: 4, angle: 360 },
        CTX,
        {}
      )
      .find(
        (handle) => handle.kind === 'instance' && handle.params.label === '1'
      )!;
    // The body's middle (10, 5) turned a quarter about Z.
    expect(quarter.kind === 'instance' && quarter.params.anchor.x).toBeCloseTo(
      -5,
      9
    );
    expect(quarter.kind === 'instance' && quarter.params.anchor.y).toBeCloseTo(
      10,
      9
    );
  });

  it('Point pattern: copies move from the point nearest the original to each picked point', () => {
    const spec = IN_PLACE_TOOL_SPECS['point-pattern'];
    const SKETCH = 'sketch_points' as SketchId;
    const spots = [
      // BODY's middle is (10, 5, 2): this point is the one it stands on.
      { id: 'p_ref', at: { x: 11, y: 5, z: 0 } },
      { id: 'p_a', at: { x: 41, y: 5, z: 0 } },
      { id: 'p_b', at: { x: 11, y: 35, z: 0 } }
    ];
    const ctx: InPlaceContext = {
      ...CTX,
      sketchPoints: (sketchId) => (sketchId === SKETCH ? spots : [])
    };
    const pick = (entityId: string) => ({ sketchId: SKETCH, entityId });
    expect(spec.hint({ ...EMPTY, bodies: [BODY] }, {}, ctx)).toBe(
      'Click the sketch points to repeat at'
    );
    // The reference alone makes no copy.
    const lone = { ...EMPTY, bodies: [BODY], path: [pick('p_ref')] };
    expect(spec.ready(lone, {}, ctx)).toBe(false);
    const slots = {
      ...EMPTY,
      bodies: [BODY],
      path: [pick('p_ref'), pick('p_a'), pick('p_b')]
    };
    expect(spec.ready(slots, {}, ctx)).toBe(true);
    expect(spec.request(slots, {}, { skip: 'p_b' }, ctx)).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      patternKind: 'points',
      count: 3,
      axis: 'x',
      points: {
        sketchId: SKETCH,
        pointIds: ['p_ref', 'p_a', 'p_b'],
        referencePointId: 'p_ref'
      },
      skippedInstances: ['p_b']
    });
    // Each copy's chip stands where it lands: the body's middle, moved.
    expect(
      spec
        .handles(slots, {}, ctx, {})
        .map((handle) =>
          handle.kind === 'instance'
            ? [handle.params.label, handle.params.anchor]
            : null
        )
    ).toEqual([
      ['p_a', { x: 40, y: 5, z: 2 }],
      ['p_b', { x: 10, y: 35, z: 2 }]
    ]);
    // UX-008: the chips read and are announced by the pick order, never by
    // the point's entity id, which stays the skip key (`instance:<id>`, and
    // `skippedInstances` in the saved feature).
    const chips = spec
      .handles(slots, {}, ctx, { skip: 'p_b' })
      .flatMap((handle) =>
        handle.kind === 'instance'
          ? [{ valueId: handle.valueId, ...patternCopyChip(handle.params) }]
          : []
      );
    expect(chips).toEqual([
      {
        valueId: 'instance:p_a',
        text: 'Point 1',
        name: 'Copy at Point 1 · skip it'
      },
      {
        valueId: 'instance:p_b',
        text: 'Point 2',
        name: 'Copy at Point 2, skipped · bring it back'
      }
    ]);
    // An edit keeps the reference it stored, wherever the body is now.
    expect(
      spec.request(
        slots,
        {},
        {},
        {
          ...ctx,
          saved: {
            featureKind: 'pattern',
            targetBodyId: 'body_a' as BodyId,
            patternKind: 'points',
            count: 2,
            axis: 'x',
            spacing: 10,
            angleDeg: 360,
            points: {
              sketchId: SKETCH,
              pointIds: ['p_a', 'p_b'],
              referencePointId: 'p_a'
            }
          }
        }
      )
    ).toMatchObject({
      points: { pointIds: ['p_a', 'p_ref', 'p_b'], referencePointId: 'p_a' }
    });
  });

  it('names a positional copy by its key', () => {
    expect(patternCopyChip({ label: '3', skipped: false })).toEqual({
      text: '3',
      name: 'Copy 3 · skip it'
    });
  });

  it('Path pattern: copies stand along the picked lines from the end nearer the original', () => {
    const spec = IN_PLACE_TOOL_SPECS['path-pattern'];
    const SKETCH = 'sketch_path' as SketchId;
    const basis = {
      origin: { x: 0, y: 0, z: 0 },
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    };
    // BODY's middle is (10, 5, 2). The path runs from (10, 0), beside it,
    // 90 along +x, then turns left up 50 along +y.
    const ctx: InPlaceContext = {
      ...CTX,
      sketchPath: (sketchId, entityIds) =>
        sketchId === SKETCH
          ? {
              basis,
              curves: entityIds.map((id) =>
                id === 'l_a'
                  ? {
                      kind: 'line' as const,
                      id,
                      start: { x: 10, y: 0 },
                      end: { x: 100, y: 0 }
                    }
                  : {
                      kind: 'line' as const,
                      id,
                      start: { x: 100, y: 0 },
                      end: { x: 100, y: 50 }
                    }
              )
            }
          : null
    };
    const pick = (entityId: string) => ({ sketchId: SKETCH, entityId });
    expect(spec.hint({ ...EMPTY, bodies: [BODY] }, {}, ctx)).toBe(
      'Click the sketch lines and arcs to repeat along'
    );
    const slots = {
      ...EMPTY,
      bodies: [BODY],
      // Picked far end first: the start is the end nearer the original.
      path: [pick('l_b'), pick('l_a')]
    };
    expect(spec.ready(slots, {}, ctx)).toBe(true);
    const numbers = { count: 3, spacing: 50 };
    expect(spec.request(slots, numbers, { skip: '1' }, ctx, numbers)).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      patternKind: 'path',
      count: 3,
      axis: 'x',
      spacing: 50,
      // l_b is listed first, so its free end (100, 50) is the natural start.
      path: { sketchId: SKETCH, entityIds: ['l_b', 'l_a'], reversed: true },
      skippedInstances: ['1']
    });
    const chips = (options: Record<string, string>) =>
      spec
        .handles(slots, numbers, ctx, options)
        .flatMap((handle) =>
          handle.kind === 'instance'
            ? [[handle.params.label, handle.params.anchor]]
            : []
        );
    // 50 along the first line, then 90 along it and 10 up the second.
    expect(chips({})).toEqual([
      ['1', { x: 60, y: 5, z: 2 }],
      ['2', { x: 100, y: 15, z: 2 }]
    ]);
    // Following the path, the second copy also turns a quarter left about
    // the start: the middle, 5 off the path to its left, stays so.
    const turned = chips({ orient: 'tangent' });
    expect(turned[1]![0]).toBe('2');
    const at = turned[1]![1] as { x: number; y: number; z: number };
    expect(at.x).toBeCloseTo(95, 9);
    expect(at.y).toBeCloseTo(10, 9);
    expect(at.z).toBeCloseTo(2, 9);
    expect(
      spec.request(
        slots,
        numbers,
        { orient: 'tangent', start: 'far' },
        ctx,
        numbers
      )
    ).toMatchObject({
      path: { entityIds: ['l_b', 'l_a'], orientation: 'tangent' }
    });
    // Too many copies for the path: the hint says so with its length.
    const crowded = { count: 4, spacing: 50 };
    expect(
      spec.hint(slots, {}, ctx, spec.request(slots, crowded, {}, ctx, crowded))
    ).toMatch(/4 copies 50 apart need 150 of path, and the path is 140 long/);
    // Curves that do not join are refused by name.
    const apart: InPlaceContext = {
      ...ctx,
      sketchPath: () => ({
        basis,
        curves: [
          { kind: 'line', id: 'a', start: { x: 0, y: 0 }, end: { x: 9, y: 0 } },
          {
            kind: 'line',
            id: 'b',
            start: { x: 20, y: 0 },
            end: { x: 29, y: 0 }
          }
        ]
      })
    };
    expect(spec.ready(slots, {}, apart)).toBe(false);
    expect(spec.hint(slots, {}, apart)).toMatch(/join end to end/);
  });

  it('Path pattern: a last copy back on the original at a closed seam is named (#2140)', () => {
    const spec = IN_PLACE_TOOL_SPECS['path-pattern'];
    const SKETCH = 'sketch_path' as SketchId;
    const basis = {
      origin: { x: 0, y: 0, z: 0 },
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    };
    // The issue's stadium: 40 straights at y 55 and 95, R20 ends about
    // (120, 75) and (80, 75), picked from the bottom straight.
    const stadium: PathCurve2[] = [
      {
        kind: 'line',
        id: 'l_b',
        start: { x: 80, y: 55 },
        end: { x: 120, y: 55 }
      },
      {
        kind: 'arc',
        id: 'a_r',
        center: { x: 120, y: 75 },
        radius: 20,
        startAngle: -Math.PI / 2,
        sweep: Math.PI
      },
      {
        kind: 'line',
        id: 'l_t',
        start: { x: 120, y: 95 },
        end: { x: 80, y: 95 }
      },
      {
        kind: 'arc',
        id: 'a_l',
        center: { x: 80, y: 75 },
        radius: 20,
        startAngle: Math.PI / 2,
        sweep: Math.PI
      }
    ];
    const ctx: InPlaceContext = {
      ...CTX,
      sketchPath: (sketchId, entityIds) =>
        sketchId === SKETCH
          ? {
              basis,
              curves: entityIds.map((id) =>
                stadium.find((curve) => curve.id === id)!
              )
            }
          : null
    };
    const slots = {
      ...EMPTY,
      bodies: [BODY],
      path: stadium.map((curve) => ({ sketchId: SKETCH, entityId: curve.id }))
    };
    const hint = (count: number, spacing: number) => {
      const numbers = { count, spacing };
      return spec.hint(
        slots,
        {},
        ctx,
        spec.request(slots, numbers, {}, ctx, numbers)
      );
    };
    const spacing = 25.707963267948966; // (80 + 40π) / 8
    expect(hint(9, spacing)).toBe(
      'Copy 9 would land on the original where the path starts: 9 copies 25.708 apart go exactly once round the 205.664 path, and Count includes the original. Use 8 copies, or a spacing of 1/9 of the path for 9.'
    );
    // #3208: a millimetre model shown in inches reads each length in
    // inches, named; one shown in its own unit reads as before.
    const shownIn = (units: 'mm' | 'm', shown?: 'inch' | 'mm') => {
      const numbers = { count: 9, spacing };
      const unitCtx: InPlaceContext = {
        ...ctx,
        units,
        ...(shown ? { displayUnits: shown } : {})
      };
      return [
        spec.hint(
          slots,
          {},
          unitCtx,
          spec.request(slots, numbers, {}, unitCtx, numbers)
        ),
        spec.standingRefusal?.(numbers, {}, slots, unitCtx)?.message
      ];
    };
    expect(shownIn('mm', 'inch')).toEqual(
      Array(2).fill(
        'Copy 9 would land on the original where the path starts: 9 copies 1.012 in apart go exactly once round the 8.097 in path, and Count includes the original. Use 8 copies, or a spacing of 1/9 of the path for 9.'
      )
    );
    expect(shownIn('mm')).toEqual(Array(2).fill(hint(9, spacing)));
    // From the exact values, not the stored-unit text's three places: in a
    // metre document shown in millimetres, 25.708 m is not 25708 mm.
    expect(shownIn('m', 'mm')[0]).toMatch(
      /^Copy 9 would land on the original where the path starts: 9 copies 25707\.963 mm apart go exactly once round the 205663\.706 mm path, /
    );
    // Said over the exact preview's refusal, for the fields to blame.
    expect(
      spec.standingRefusal?.({ count: 9, spacing }, {}, slots, ctx)
    ).toEqual({ valueIds: ['count', 'spacing'], message: hint(9, spacing) });
    // A count out of range once the build rounds it (an expression's 101,
    // 100.5 or 1.4) is the preview's to refuse as such, not as the count
    // the plan clamps it to.
    const loop = 80 + 40 * Math.PI;
    for (const count of [101, 100.5, 1.4]) {
      expect(
        spec.standingRefusal?.({ count, spacing: loop / 99 }, {}, slots, ctx)
      ).toBeNull();
    }
    // A fraction is read as the build rounds it: 9.5 copies a ninth of the
    // loop apart are 10, and the tenth lands on the original.
    expect(
      spec.standingRefusal?.({ count: 9.5, spacing: loop / 9 }, {}, slots, ctx)
        ?.message
    ).toMatch(/^Copy 10 would land on the original where the path starts: /);
    expect(
      spec.standingRefusal?.({ count: 8, spacing }, {}, slots, ctx)
    ).toBeNull();
    const eight = { count: 8, spacing };
    expect(spec.request(slots, eight, {}, ctx, eight)).toMatchObject({
      patternKind: 'path',
      count: 8
    });
  });

  it('Path pattern: an edit that re-picks the same curves keeps the stored start (#2128)', () => {
    const spec = IN_PLACE_TOOL_SPECS['path-pattern'];
    const SKETCH = 'sketch_path' as SketchId;
    const basis = {
      origin: { x: 0, y: 0, z: 0 },
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    };
    // BODY's middle is (10, 5, 2). Open: a line from (10, 0) 90 along +x,
    // then up 50. Closed: a 40 × 20 rectangle from (10, 0), four lines.
    const lines: Record<string, [number, number, number, number]> = {
      l_a: [10, 0, 100, 0],
      l_b: [100, 0, 100, 50],
      r_1: [10, 0, 50, 0],
      r_2: [50, 0, 50, 20],
      r_3: [50, 20, 10, 20],
      r_4: [10, 20, 10, 0]
    };
    const ctx = (saved?: PatternPath): InPlaceContext => ({
      ...CTX,
      sketchPath: (sketchId, entityIds) =>
        sketchId === SKETCH
          ? {
              basis,
              curves: entityIds.map((id) => {
                const [x1, y1, x2, y2] = lines[id]!;
                return {
                  kind: 'line' as const,
                  id,
                  start: { x: x1, y: y1 },
                  end: { x: x2, y: y2 }
                };
              })
            }
          : null,
      ...(saved
        ? {
            saved: {
              featureKind: 'pattern' as const,
              targetBodyId: 'body_a' as BodyId,
              patternKind: 'path' as const,
              count: 3,
              axis: 'x' as const,
              spacing: 30,
              angleDeg: 360,
              path: saved
            }
          }
        : {})
    });
    const pick = (entityId: string) => ({ sketchId: SKETCH, entityId });
    const numbers = { count: 3, spacing: 30 };
    const run = (
      ids: string[],
      saved: PatternPath | undefined,
      options: Record<string, string> = {}
    ) => {
      const slots = { ...EMPTY, bodies: [BODY], path: ids.map(pick) };
      const request = spec.request(
        slots,
        numbers,
        options,
        ctx(saved),
        numbers
      );
      const chips = spec
        .handles(slots, numbers, ctx(saved), options)
        .flatMap((handle) =>
          handle.kind === 'instance' ? [handle.params.anchor] : []
        );
      return { path: request?.tool === 'pattern' ? request.path : null, chips };
    };
    const open: PatternPath = { sketchId: SKETCH, entityIds: ['l_a', 'l_b'] };
    const fromLine = [
      { x: 40, y: 5, z: 2 },
      { x: 70, y: 5, z: 2 }
    ];
    expect(run(['l_a', 'l_b'], undefined).chips).toEqual(fromLine);
    // The line clicked off and on again is listed last: the stored order,
    // and with it the stored start, stands.
    for (const ids of [
      ['l_b', 'l_a'],
      ['l_a', 'l_b']
    ]) {
      expect(run(ids, open)).toEqual({ path: open, chips: fromLine });
    }
    // Other end still flips it, from the stored start.
    expect(run(['l_b', 'l_a'], open, { start: 'far' }).path).toEqual({
      ...open,
      reversed: true
    });
    // A curve added or taken away is a new path: the nearer end again.
    expect(run(['l_a'], open).path).toEqual({
      sketchId: SKETCH,
      entityIds: ['l_a']
    });
    // A closed path starts where its first-listed curve begins, so a
    // re-pick that lists another side first would move every copy.
    const ring: PatternPath = {
      sketchId: SKETCH,
      entityIds: ['r_1', 'r_2', 'r_3', 'r_4']
    };
    const kept = run(['r_1', 'r_2', 'r_3', 'r_4'], ring);
    expect(kept.chips).toEqual([
      { x: 40, y: 5, z: 2 },
      { x: 50, y: 25, z: 2 }
    ]);
    expect(run(['r_3', 'r_4', 'r_2', 'r_1'], ring)).toEqual(kept);
  });

  it('Path pattern: an edit opens Start on the end its saved start stands at (#2127)', () => {
    const spec = IN_PLACE_TOOL_SPECS['path-pattern'];
    const SKETCH = 'sketch_path' as SketchId;
    const basis = {
      origin: { x: 0, y: 0, z: 0 },
      u: { x: 1, y: 0, z: 0 },
      v: { x: 0, y: 1, z: 0 },
      normal: { x: 0, y: 0, z: 1 }
    };
    // The report's plate: a Ø7 seed at (80, 55), a line from it to
    // (116, 55) joining an R24 quarter arc up to (140, 79).
    const seed: BodyPick = {
      bodyId: 'body_a' as BodyId,
      min: { x: 76.5, y: 51.5, z: 0 },
      max: { x: 83.5, y: 58.5, z: 12 }
    };
    const curves = {
      line: {
        kind: 'line' as const,
        id: 'line',
        start: { x: 80, y: 55 },
        end: { x: 116, y: 55 }
      },
      arc: {
        kind: 'arc' as const,
        id: 'arc',
        center: { x: 116, y: 79 },
        radius: 24,
        startAngle: -Math.PI / 2,
        sweep: Math.PI / 2
      }
    };
    const ctx = (path: PatternPath): InPlaceContext => ({
      ...CTX,
      sketchPath: (_sketchId, entityIds) => ({
        basis,
        curves: entityIds.map((id) => curves[id as 'line' | 'arc'])
      }),
      saved: {
        featureKind: 'pattern',
        targetBodyId: 'body_a' as BodyId,
        patternKind: 'path',
        count: 7,
        axis: 'x',
        spacing: 12,
        angleDeg: 360,
        path
      }
    });
    const numbers = { count: 7, spacing: 12 };
    const reopen = (path: PatternPath) => {
      const slots = {
        ...EMPTY,
        bodies: [seed],
        path: path.entityIds.map((entityId) => ({
          sketchId: SKETCH,
          entityId
        }))
      };
      const shown = spec.editOptions!(slots, {}, ctx(path));
      const applied = (options: Record<string, string>) => {
        const request = spec.request(
          slots,
          numbers,
          options,
          ctx(path),
          numbers
        );
        return request?.tool === 'pattern' ? request.path : null;
      };
      return { shown, applied };
    };
    // Listed line first, the path runs from the seed: Other end, saved,
    // reopens as Other end, and applying it again changes nothing.
    const far: PatternPath = {
      sketchId: SKETCH,
      entityIds: ['line', 'arc'],
      reversed: true
    };
    const reversed = reopen(far);
    expect(reversed.shown).toEqual({ start: 'far' });
    expect(reversed.applied(reversed.shown!)).toEqual(far);
    // Until Start is read, the stored start holds; Near end is the seed's.
    expect(reversed.applied({})).toEqual(far);
    expect(reversed.applied({ start: 'near' })).toEqual({
      sketchId: SKETCH,
      entityIds: ['line', 'arc']
    });
    const near = reopen({ sketchId: SKETCH, entityIds: ['line', 'arc'] });
    expect(near.shown).toEqual({ start: 'near' });
    // Listed arc first, the stored order runs from (140, 79): its reversal
    // starts at the seed, so it reopens as Near end, and stays put.
    const fromSeed: PatternPath = {
      sketchId: SKETCH,
      entityIds: ['arc', 'line'],
      reversed: true
    };
    const listed = reopen(fromSeed);
    expect(listed.shown).toEqual({ start: 'near' });
    expect(listed.applied(listed.shown!)).toEqual(fromSeed);
    expect(listed.applied({ start: 'far' })).toEqual({
      sketchId: SKETCH,
      entityIds: ['arc', 'line']
    });
  });

  it('Mirror pattern: repeats the picked features reflected in a picked plane', () => {
    const spec = IN_PLACE_TOOL_SPECS['mirror-pattern'];
    const bore: FacePick = {
      ...TOP,
      point: { x: 5, y: 5, z: 4 },
      feature: { featureId: 'hole_1' as FeatureId, name: 'Hole' }
    };
    const features = { repeat: 'features' };
    expect(spec.hint({ ...EMPTY }, features, CTX)).toBe(
      'Click a hole, boss or cut to repeat'
    );
    const picked = { ...EMPTY, faces: [bore] };
    expect(spec.hint(picked, features, CTX)).toBe(
      'Pick a plane or flat face to mirror in'
    );
    expect(spec.ready(picked, features, CTX)).toBe(false);
    const slots: InPlaceSlots = {
      ...picked,
      plane: {
        kind: 'face',
        origin: { x: 20, y: 5, z: 2 },
        normal: { x: 1, y: 0, z: 0 }
      }
    };
    expect(spec.ready(slots, features, CTX)).toBe(true);
    // Slid 5 along the face's normal: the plane x = 25, as numbers.
    expect(spec.request(slots, { offset: 5 }, features, CTX)).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      sourceFeatureIds: ['hole_1'],
      patternKind: 'mirror',
      count: 2,
      axis: 'x',
      mirrorPlane: {
        origin: { x: 25, y: 5, z: 2 },
        normal: { x: 1, y: 0, z: 0 }
      }
    });
    // A datum plane is stored by reference.
    expect(
      spec.request(
        {
          ...slots,
          plane: { kind: 'datum', featureId: 'datum_1' as FeatureId }
        },
        {},
        features,
        CTX
      )
    ).toMatchObject({
      mirrorPlane: { type: 'datum', datumFeatureId: 'datum_1' }
    });
    // The offset arrow stands on the picked feature, along the normal.
    const arrow = spec
      .handles(slots, { offset: 0 }, CTX, features)
      .find((handle) => handle.valueId === 'offset');
    expect(arrow?.kind).toBe('linear');
  });

  it('Linear pattern: a total length is shared out, its arrow on the last copy', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const slots = { ...EMPTY, bodies: [BODY] };
    const options = { axis: 'x', extent: 'total' };
    const numbers = { count: 3, total: 40 };
    expect(spec.hint(slots, options, CTX)).toBe(
      'Drag the last copy · click a copy to skip it'
    );
    expect(spec.request(slots, numbers, options, CTX, numbers)).toEqual({
      tool: 'pattern',
      targetBodyId: 'body_a',
      patternKind: 'linear',
      count: 3,
      axis: 'x',
      spacing: 40,
      spacingMode: 'total'
    });
    const handles = spec.handles(slots, numbers, CTX, options);
    expect(handles[0]?.valueId).toBe('total');
    // BODY's middle is (10, 5, 2): copies 20 apart over the 40.
    expect(
      handles.flatMap((handle) =>
        handle.kind === 'instance'
          ? [[handle.params.label, handle.params.anchor]]
          : []
      )
    ).toEqual([
      ['1', { x: 30, y: 5, z: 2 }],
      ['2', { x: 50, y: 5, z: 2 }]
    ]);
    // Between copies, the stored spacing is the step, with no mode.
    expect(
      spec.request(slots, { count: 3, spacing: 15 }, { axis: 'x' }, CTX, {
        count: 3,
        spacing: 15
      })
    ).not.toHaveProperty('spacingMode');
  });

  it('toggles a copy in and out of the skip list', () => {
    expect(toggledPatternSkip(undefined, '2')).toBe('2');
    expect(toggledPatternSkip('2', '3')).toBe('2,3');
    expect(toggledPatternSkip('2,3', '2')).toBe('3');
    expect(toggledPatternSkip('3', '3')).toBe('');
  });
});

describe('review: values the cards accepted stay expressible', () => {
  it('patterns keep a signed spacing and total, and the kernel count range', () => {
    const linear = IN_PLACE_TOOL_SPECS['linear-pattern'];
    const spacing = linear.values.find((value) => value.id === 'spacing')!;
    const count = linear.values.find((value) => value.id === 'count')!;
    expect(clampValue(spacing, -20)).toBe(-20);
    expect(clampValue(count, 500)).toBe(100);
    const circular = IN_PLACE_TOOL_SPECS['circular-pattern'];
    expect(
      clampValue(
        circular.values.find((value) => value.id === 'angle')!,
        -90
      )
    ).toBe(-90);
    const grid = IN_PLACE_TOOL_SPECS['grid-pattern'];
    for (const id of ['count', 'count2']) {
      expect(
        clampValue(
          grid.values.find((value) => value.id === id)!,
          1
        )
      ).toBe(2);
    }
  });

  it("a slid stored plane keeps each coordinate's text, adding to the one it moves", () => {
    const plane = {
      kind: 'saved' as const,
      origin: { x: 20, y: 0, z: 3 },
      normal: { x: 0, y: 0, z: 1 },
      fields: {
        origin: { x: 'width', y: '0', z: 'h' },
        normal: { x: '0', y: '0', z: '1' }
      }
    };
    const slots = { ...EMPTY, bodies: [BODY], plane };
    const origin = (offset: number | string) =>
      (
        IN_PLACE_TOOL_SPECS.mirror.request(slots, { offset }, {}, CTX, {
          offset: typeof offset === 'number' ? offset : 5
        }) as { state: { value: { origin: unknown } } }
      ).state.value.origin;
    expect(origin(5)).toEqual({ x: 'width', y: '0', z: 'h + 5' });
    expect(origin('gap')).toEqual({ x: 'width', y: '0', z: 'h + (gap)' });
    // Untouched, it is as stored.
    expect(origin(0)).toEqual({ x: 'width', y: '0', z: 'h' });
  });

  it('a typed mirror offset stays an expression in the coordinate it moves', () => {
    const request = IN_PLACE_TOOL_SPECS.mirror.request(
      {
        ...EMPTY,
        bodies: [BODY],
        plane: {
          kind: 'principal',
          plane: 'YZ',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 1, y: 0, z: 0 }
        }
      },
      { offset: 'width / 2' },
      {},
      CTX,
      { offset: 10 }
    );
    expect(request).toMatchObject({
      state: { value: { origin: { x: '(width / 2)', y: '0', z: '0' } } }
    });
  });

  it("a parametric hole diameter sizes the counterbore from the bore's value", () => {
    const request = IN_PLACE_TOOL_SPECS.hole.request(
      { ...EMPTY, faces: [TOP] },
      { diameter: 'bore', depth: 8 },
      { style: 'counterbore' },
      CTX,
      { diameter: 4, depth: 8 }
    );
    expect(request).toMatchObject({
      state: {
        value: {
          diameter: 'bore',
          counterboreDiameter: '7.2',
          counterboreDepth: '2'
        }
      }
    });
  });

  it('a hole step follows the bore until a chip sets it', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    expect(
      spec.defaults?.({ ...EMPTY, faces: [TOP] }, CTX, { diameter: 4 })
    ).toEqual({
      counterboreDiameter: 7.2,
      counterboreDepth: 2,
      countersinkDiameter: 8
    });
    const request = spec.request(
      { ...EMPTY, faces: [TOP] },
      {
        diameter: 4,
        countersinkDiameter: 'sink',
        countersinkAngleDeg: 82
      },
      { style: 'countersink' },
      CTX,
      { diameter: 4 }
    );
    expect(request).toMatchObject({
      state: {
        value: {
          style: 'countersink',
          countersinkDiameter: 'sink',
          countersinkAngleDeg: '82'
        }
      }
    });
  });

  it('a hole step puts its two chips across its rim', () => {
    const handles = IN_PLACE_TOOL_SPECS.hole.handles(
      { ...EMPTY, faces: [TOP] },
      { diameter: 4, counterboreDiameter: 8, counterboreDepth: 2 },
      CTX,
      { style: 'counterbore' }
    );
    expect(handles.map((handle) => [handle.valueId, handle.kind])).toEqual([
      ['diameter', 'linear'],
      ['counterboreDiameter', 'chip'],
      ['counterboreDepth', 'chip']
    ]);
    const anchors = handles
      .slice(1)
      .map((handle) => (handle.kind === 'chip' ? handle.params.anchor : null));
    // Four either side of the click, across the face's v direction.
    const spread = Math.hypot(
      anchors[0]!.x - anchors[1]!.x,
      anchors[0]!.y - anchors[1]!.y,
      anchors[0]!.z - anchors[1]!.z
    );
    expect(spread).toBeCloseTo(8);
  });

  it('an unclicked new hole stands its handles on the outer-boundary anchor', () => {
    // A plate face whose full-area centroid an off-center bore has moved.
    const face = {
      ...TOP,
      point: undefined,
      centroid: { x: 20, y: 0, z: 4 },
      outerCentroid: { x: 10, y: 0, z: 4 }
    };
    const [diameter] = IN_PLACE_TOOL_SPECS.hole.handles(
      { ...EMPTY, faces: [face] },
      { diameter: 4 },
      CTX,
      {}
    );
    const origin =
      diameter && 'origin' in diameter.params ? diameter.params.origin : null;
    // The rebuild drills (0, 0) from the outer centroid, so the handle is
    // within a radius of it, not of the full-face centroid.
    expect(origin).not.toBeNull();
    expect(Math.hypot(origin!.x - 10, origin!.y)).toBeLessThanOrEqual(2 + 1e-9);
  });

  it('a clicked hole stands its handles on the snapped position it drills (U01)', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    // The click is 1 along −Y and 2 along +X of the centroid; a 1.5 snap
    // drills it at U −1.5, V 1.5: (11.5, 6.5) rather than (12, 6).
    const ctx: InPlaceContext = { ...CTX, linearSnap: 1.5 };
    const options = { depthMode: 'blind', style: 'simple' };
    expect(
      spec.request(slots, { diameter: 4, depth: 8 }, options, ctx)
    ).toMatchObject({
      state: { value: { position: { u: '-1.5', v: '1.5' } } }
    });
    const handles = spec.handles(
      slots,
      { diameter: 4, depth: 8 },
      ctx,
      options
    );
    expect(handles.map((handle) => handle.valueId)).toEqual([
      'diameter',
      'depth'
    ]);
    for (const handle of handles) {
      const origin = 'origin' in handle.params ? handle.params.origin : null;
      expect(origin?.x).toBeCloseTo(11.5, 9);
      expect(origin?.y).toBeCloseTo(6.5, 9);
      expect(origin?.z).toBeCloseTo(4, 9);
    }
    // With snapping off a click is drilled where it fell, to 0.01.
    const [free] = spec.handles(slots, { diameter: 4 }, CTX, options);
    expect(free && 'origin' in free.params ? free.params.origin : null).toEqual(
      { x: 12, y: 6, z: 4 }
    );
  });

  it('a clicked hole switched to Typed keeps its position (U01)', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const ctx: InPlaceContext = { ...CTX, linearSnap: 1.5 };
    const state = { options: { place: 'clicked' }, numbers: {} };
    const carried = spec.optionCarries!('place', 'typed', state, ctx, slots);
    expect(carried).toEqual({
      positionU: { value: -1.5, from: 'positionU' },
      positionV: { value: 1.5, from: 'positionV' }
    });
    // Typed at the carried values, it is drilled where it was clicked.
    expect(
      spec.request(
        slots,
        { diameter: 4, positionU: -1.5, positionV: 1.5 },
        { place: 'typed' },
        ctx
      )
    ).toMatchObject({
      state: { value: { position: { u: '-1.5', v: '1.5' } } }
    });
    // An edit's stored position is already on its chips; other choices
    // carry nothing.
    expect(
      spec.optionCarries!('place', 'typed', state, ctx, {
        ...slots,
        faces: [{ ...TOP, savedPosition: true }]
      })
    ).toBeNull();
    expect(
      spec.optionCarries!('place', 'points', state, ctx, slots)
    ).toBeNull();
    expect(spec.optionCarries!('style', 'typed', state, ctx, slots)).toBeNull();
    // Typed chosen again keeps what was typed since.
    expect(
      spec.optionCarries!(
        'place',
        'typed',
        { options: { place: 'typed' }, numbers: { positionU: 7 } },
        ctx,
        slots
      )
    ).toBeNull();
  });

  it("a standard hole's hint reads its size in the display unit (I03)", () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const iso = {
      standard: 'iso',
      isoSize: 'M8',
      holeFor: 'clearance',
      fit: 'close'
    };
    expect(
      spec.hint(slots, iso, { ...CTX, units: 'mm', displayUnits: 'mm' })
    ).toBe('Click to move it · M8 clearance (close) ⌀ 8.4');
    // Ø8.4 mm is 0.331 in, as the Options panel and chips read it.
    expect(
      spec.hint(slots, iso, { ...CTX, units: 'mm', displayUnits: 'inch' })
    ).toBe('Click to move it · M8 clearance (close) ⌀ 0.331 in');
  });

  it("a standard hole's chips stand clear of the table's bore, not the typed one", () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const options = {
      standard: 'iso',
      isoSize: 'M20',
      holeFor: 'tap-drill',
      tap: 'tapped',
      place: 'typed',
      depthMode: 'blind'
    };
    const ctx: InPlaceContext = { ...CTX, units: 'mm' };
    const handles = spec.handles(
      { ...EMPTY, faces: [TOP] },
      { diameter: 1, depth: 30, positionU: 0, positionV: 0 },
      ctx,
      options
    );
    // The M20 tap drill is Ø17.5: a typed Ø1 left over must not crowd the
    // thread arrow and position chips onto the bore.
    const tap = handles.find((handle) => handle.valueId === 'tapLength')!;
    const origin = 'origin' in tap.params ? tap.params.origin : null;
    expect(Math.hypot(origin!.x - 10, origin!.y - 5)).toBeCloseTo(
      17.5 * 1.5,
      6
    );
  });

  it('a refused hole names the inputs that changed, not the steps that followed (U11)', () => {
    const spec = IN_PLACE_TOOL_SPECS.hole;
    const slots = { ...EMPTY, faces: [TOP] };
    const request = (
      values: Record<string, number>,
      options: Record<string, string> = {}
    ) =>
      spec.request(
        slots,
        values,
        { style: 'counterbore', depthMode: 'blind', ...options },
        CTX
      )!;
    const built = request({ diameter: 4, depth: 8 });
    expect(spec.refusedInputs!(built, built)).toEqual([]);
    // A new bore its untouched counterbore follows names the bore alone.
    expect(
      spec.refusedInputs!(built, request({ diameter: 40, depth: 8 }))
    ).toEqual(['⌀']);
    expect(
      spec.refusedInputs!(
        built,
        request({ diameter: 4, depth: 8, counterboreDiameter: 2 })
      )
    ).toEqual(['Counterbore ⌀']);
    expect(
      spec.refusedInputs!(built, request({ diameter: 4, depth: 0.5 }))
    ).toEqual(['Depth']);
    expect(
      spec.refusedInputs!(
        built,
        request({ diameter: 4, depth: 8 }, { style: 'countersink' })
      )
    ).toEqual(['Style']);
    // Another tool's requests are not a hole's to name.
    expect(
      spec.refusedInputs!(built, { ...built, tool: 'boolean' } as never)
    ).toEqual([]);
    // U01: another face of the same body is the Face input; a face of
    // another body is another target, null, as a Split of another body.
    const onFace = (face: FacePick) =>
      spec.request(
        { ...EMPTY, faces: [face] },
        { diameter: 4, depth: 8 },
        { style: 'counterbore', depthMode: 'blind' },
        CTX
      )!;
    expect(
      spec.refusedInputs!(
        built,
        onFace({ ...TOP, hash: 12, topologyId: 'f12' })
      )
    ).toEqual(['Face']);
    expect(
      spec.refusedInputs!(built, onFace({ ...TOP, bodyId: 'body_b' as BodyId }))
    ).toBeNull();
  });

  it("a refused fillet or chamfer names its edges on one body, and nothing of another's (U01)", () => {
    for (const tool of ['fillet', 'chamfer'] as const) {
      const spec = IN_PLACE_TOOL_SPECS[tool];
      const on = (bodyId: string, hash: number) =>
        spec.request(
          {
            ...EMPTY,
            edges: [{ bodyId: bodyId as BodyId, hash, topologyId: `e${hash}` }]
          },
          tool === 'fillet' ? { radius: 2 } : { distance: 1 },
          {},
          CTX
        )!;
      const built = on('body_a', 1);
      expect(spec.refusedInputs!(built, built)).toEqual([]);
      expect(spec.refusedInputs!(built, on('body_a', 2))).toEqual(['Edges']);
      expect(spec.refusedInputs!(built, on('body_b', 1))).toBeNull();
      expect(spec.refusedInputs!(built, on('body_b', 7))).toBeNull();
    }
  });

  it('a typed hole names the world axis each position chip runs along', () => {
    const handles = IN_PLACE_TOOL_SPECS.hole.handles(
      { ...EMPTY, faces: [TOP] },
      { diameter: 4, positionU: 0, positionV: 0 },
      CTX,
      { place: 'typed' }
    );
    // On a top face U runs along −Y and V along +X; X is listed first.
    expect(
      handles
        .filter((handle) => handle.valueId.startsWith('position'))
        .map((handle) => [handle.valueId, handle.label])
    ).toEqual([
      ['positionV', 'V · along +X'],
      ['positionU', 'U · along −Y']
    ]);
  });

  it('draft hinges on the body base by default, or the top, the click, the origin', () => {
    const ctx: InPlaceContext = {
      ...CTX,
      bodyBounds: () => ({
        min: { x: 5, y: 5, z: 2 },
        max: { x: 25, y: 15, z: 6 }
      })
    };
    const neutral = (hinge: string, pull = '+Z') =>
      (
        IN_PLACE_TOOL_SPECS.draft.request(
          { ...EMPTY, faces: [TOP] },
          { angle: 3 },
          { pull, neutral: hinge },
          ctx
        ) as { state: { value: { neutralPoint: unknown } } }
      ).state.value.neutralPoint;
    expect(neutral('base')).toEqual({ x: '15', y: '10', z: '2' });
    expect(neutral('top')).toEqual({ x: '15', y: '10', z: '6' });
    expect(neutral('base', '-Z')).toEqual({ x: '15', y: '10', z: '6' });
    expect(neutral('point')).toEqual({ x: '12', y: '6', z: '4' });
    expect(neutral('origin')).toEqual({ x: '0', y: '0', z: '0' });
  });

  describe('the draft angle rig', () => {
    const ctx: InPlaceContext = {
      ...CTX,
      bodyBounds: () => ({
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 10, z: 10 }
      })
    };
    // The +X wall of a 10 mm box standing on the ground.
    const side: FacePick = {
      bodyId: 'body_a' as BodyId,
      hash: 21,
      topologyId: 'f21',
      surfaceType: 'plane',
      normal: { x: 1, y: 0, z: 0 },
      centroid: { x: 10, y: 5, z: 5 }
    };
    const handle = (options: Record<string, string>, face = side) =>
      IN_PLACE_TOOL_SPECS.draft.handles(
        { ...EMPTY, faces: [face] },
        { angle: 3 },
        ctx,
        options
      )[0]!;

    it('hinges on the line where the face meets the neutral plane', () => {
      const rig = handle({ pull: '+Z', neutral: 'base' });
      expect(rig.kind).toBe('angle');
      if (rig.kind !== 'angle') return;
      expect(rig.params.center).toEqual({ x: 10, y: 5, z: 0 });
      // Up the wall to its middle, turning about the hinge so that a
      // positive drag leans the wall out of the body (+X), as a positive
      // draft does above its neutral plane.
      expect(rig.params.startDirection).toEqual({ x: 0, y: 0, z: 1 });
      expect(rig.params.axis.y).toBeCloseTo(1);
      expect(rig.params.radius).toBeCloseTo(5);
    });

    it('runs down the face from a hinge above it', () => {
      const rig = handle({ pull: '+Z', neutral: 'top' });
      if (rig.kind !== 'angle') throw new Error('expected an angle rig');
      expect(rig.params.center).toEqual({ x: 10, y: 5, z: 10 });
      expect(rig.params.startDirection.z).toBeCloseTo(-1);
      // Same turn sense: below its hinge a positive draft leans the wall in.
      expect(rig.params.axis.y).toBeCloseTo(1);
    });

    it('rebuilds when the hinge moves, never for the angle alone', () => {
      const base = handle({ pull: '+Z', neutral: 'base' });
      const top = handle({ pull: '+Z', neutral: 'top' });
      expect(base.key).not.toBe(top.key);
      const steeper = IN_PLACE_TOOL_SPECS.draft.handles(
        { ...EMPTY, faces: [side] },
        { angle: 12 },
        ctx,
        { pull: '+Z', neutral: 'base' }
      )[0]!;
      expect(steeper.key).toBe(base.key);
    });

    it('keeps a chip for a face square to the pull or with no normal', () => {
      expect(handle({ pull: '+Z', neutral: 'base' }, TOP).kind).toBe('chip');
      const curved = { ...side, normal: undefined, surfaceType: 'cylinder' };
      expect(handle({ pull: '+Z', neutral: 'base' }, curved).kind).toBe('chip');
    });
  });
});

describe('review: rotate about axis', () => {
  it('keeps a signed angle', () => {
    const angle = IN_PLACE_TOOL_SPECS['axis-rotate'].values[0]!;
    expect(clampValue(angle, -90)).toBe(-90);
  });
});

describe('review: loft, sweep and counts', () => {
  const section = (sketchId: string, fingerprint: number) => ({
    sketchId: sketchId as SketchId,
    reference: { all: true as const, sourceEntityIds: ['a'] },
    regionFingerprint: fingerprint
  });

  it('a new loft is ruled unless Options say smooth', () => {
    const slots = {
      ...EMPTY,
      profiles: [section('s1', 1), section('s2', 2)]
    };
    const loft = IN_PLACE_TOOL_SPECS.loft;
    expect(loft.request(slots, {}, {}, CTX)).toMatchObject({ mode: 'ruled' });
    expect(loft.request(slots, {}, { shape: 'smooth' }, CTX)).toMatchObject({
      mode: 'smooth'
    });
  });

  it('a new sweep is exact; a saved sampled one kept sampled carries its mode and rail', () => {
    const curve = (entityId: string) => ({
      sketchId: 's2' as SketchId,
      entityId
    });
    const sweep = IN_PLACE_TOOL_SPECS.sweep;
    const base = {
      ...EMPTY,
      profiles: [section('s1', 1)],
      path: [curve('p1')]
    };
    // M04: built in place from exact surfaces, with no mode or rail.
    const exact = sweep.request(base, {}, {}, CTX);
    expect(exact).toMatchObject({ construction: 'in-place' });
    expect(exact).not.toHaveProperty('guide');
    // #2841: an exact sweep chains its path itself; a sampled one, new or
    // edited, is written to chain it from the profile's end.
    expect(exact).not.toHaveProperty('pathOrder');
    const sampled = { saved: 'sampled', build: 'sampled' };
    expect(
      sweep.request(base, {}, { ...sampled, mode: 'smooth' }, CTX)
    ).toMatchObject({ mode: 'smooth' });
    const railed = sweep.request(
      { ...base, guide: [curve('g1'), curve('g2')] },
      {},
      sampled,
      CTX
    );
    expect(railed).toMatchObject({
      mode: 'standard',
      guide: { sketchId: 's2', entityIds: ['g1', 'g2'] },
      pathOrder: 'chained'
    });
    expect(railed).not.toHaveProperty('construction');
    expect(
      sweep.request(base, {}, { ...sampled, mode: 'standard' }, CTX)
    ).toMatchObject({ pathOrder: 'chained' });
  });

  it('pattern counts are whole numbers', () => {
    const count = IN_PLACE_TOOL_SPECS['linear-pattern'].values.find(
      (value) => value.id === 'count'
    )!;
    expect(clampValue(count, 4.5)).toBe(5);
    expect(clampValue(count, 4.4)).toBe(4);
  });
});

describe('review: loft apex and guided sweeps', () => {
  const FLAT = {
    origin: { x: 0, y: 0, z: 0 },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 1, z: 0 },
    normal: { x: 0, y: 0, z: 1 }
  };
  const SQUARE = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 4 },
    { x: 0, y: 4 }
  ];
  const ctx: InPlaceContext = {
    ...CTX,
    sketchViews: [
      {
        sketchId: 's1' as SketchId,
        basis: FLAT,
        regions: [{ regionFingerprint: 1, outer: SQUARE }]
      },
      {
        sketchId: 's2' as SketchId,
        basis: { ...FLAT, origin: { x: 0, y: 0, z: 10 } },
        regions: [{ regionFingerprint: 2, outer: SQUARE }]
      }
    ]
  };
  const pick = (sketchId: string, regionFingerprint: number) => ({
    sketchId: sketchId as SketchId,
    reference: { all: true as const, sourceEntityIds: ['a'] },
    regionFingerprint
  });

  it('a loft can end at an apex off its last section', () => {
    const slots = { ...EMPTY, profiles: [pick('s1', 1), pick('s2', 2)] };
    const loft = IN_PLACE_TOOL_SPECS.loft;
    expect(
      loft.request(slots, { apex: 5 }, { end: 'apex' }, ctx, { apex: 5 })
    ).toMatchObject({ endPoint: { x: '2', y: '2', z: '15' } });
    expect(loft.request(slots, {}, {}, ctx)).not.toHaveProperty('endPoint');
    expect(
      loft.handles(slots, {}, ctx, { end: 'apex' }).map((h) => h.valueId)
    ).toEqual(['apex']);
  });

  it('a loft point apex starts exactly where the apex offset stood it (#2327)', () => {
    const loft = IN_PLACE_TOOL_SPECS.loft;
    const slots = { ...EMPTY, profiles: [pick('s1', 1), pick('s2', 2)] };
    const apexZ = loft.values.find((value) => value.id === 'apexZ')!;
    // An apex a hair past the 1e-6 standoff below the closing plane at
    // z = 10: switched to Point, it stays off the plane, not rounded onto
    // a refused neighbour, and its field reads it exactly.
    const offset = -0.000001000001;
    const defaults = loft.defaults?.(slots, ctx, { apex: offset });
    expect(defaults).toMatchObject({ apexX: 2, apexY: 2 });
    expect(Math.abs(defaults!.apexZ! - 10)).toBeGreaterThanOrEqual(1e-6);
    expect(Number(panelValueText(apexZ, defaults!.apexZ!))).toBe(
      defaults!.apexZ
    );
    // The Point request stores that same apex.
    expect(
      loft.request(slots, defaults!, { end: 'point' }, ctx, defaults)
    ).toMatchObject({ endPoint: { z: defaults!.apexZ } });
  });

  it('a helix can coil about a typed axis, stored as typed', () => {
    const slots = { ...EMPTY, profiles: [pick('s1', 1)] };
    const helix = IN_PLACE_TOOL_SPECS['helical-sweep'];
    expect(helix.ready(slots, {})).toBe(false);
    expect(helix.ready(slots, { axisMode: 'typed' })).toBe(true);
    // Beside the square, which stands from x = 0 to 4: an axis through it
    // has no coil to make.
    const numbers = {
      axisOX: 10,
      axisOY: 0,
      axisOZ: 0,
      axisDX: 0,
      axisDY: 0,
      axisDZ: 1
    };
    expect(
      helix.request(
        slots,
        { ...numbers, axisOX: 'wall' },
        { axisMode: 'typed' },
        ctx,
        numbers
      )
    ).toMatchObject({
      tool: 'helical-sweep',
      axisOrigin: { x: 'wall', y: 0, z: 0 },
      axisDirection: { x: 0, y: 0, z: 1 }
    });
    // A zero direction is no axis.
    expect(
      helix.request(slots, {}, { axisMode: 'typed' }, ctx, {
        axisDX: 0,
        axisDY: 0,
        axisDZ: 0
      })
    ).toBeNull();
    const ids = helix
      .handles(slots, numbers, ctx, { axisMode: 'typed' })
      .map((h) => h.valueId);
    expect(ids).toEqual(
      expect.arrayContaining(['axisOX', 'axisDZ', 'height', 'turns'])
    );
    // An axis through the profile is refused rather than built.
    expect(
      helix.request(slots, {}, { axisMode: 'typed' }, ctx, {
        ...numbers,
        axisOX: 2
      })
    ).toBeNull();
  });

  it('a helix coils round a line beside its profile, and grows up unless asked', () => {
    // The square stands from x = 0 to 4 on the XY plane.
    const line = (id: string, origin: Vector3, direction: Vector3) => ({
      id,
      label: id,
      origin,
      direction,
      choice: { axis: 'vertical' as const }
    });
    const through = line('through', { x: 2, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const near = line('near', { x: 5, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const far = line('far', { x: -9, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const upright = line(
      'upright',
      { x: -20, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 }
    );
    const helix = IN_PLACE_TOOL_SPECS['helical-sweep'];
    const picked = { ...EMPTY, profiles: [pick('s1', 1)] };
    // A line through the profile is refused by name; one beside it is not.
    expect(helix.refuseAxis?.(picked, through, ctx)).toMatch(
      /through the profile/
    );
    for (const line of [near, far, upright]) {
      expect(helix.refuseAxis?.(picked, line, ctx)).toBeNull();
    }
    // Before the axis, the hint asks for it and names what will do.
    expect(helix.hint(picked, {}, ctx)).toMatch(/axis.*edge.*cylinder/);
    const slots = { ...picked, axis: upright };
    const values = { height: 'h', turns: 4 };
    // The picked line ran down; the coil grows up, and Down reverses it.
    const up = helix.request(slots, values, {}, ctx, {});
    expect(up).toMatchObject({
      axisDirection: { x: 0, y: 0, z: 1 },
      pitch: '(h) / (4)'
    });
    // The radius is the profile middle's distance from the line, and a new
    // helix is wound in place, starting at the profile.
    expect((up as { radius: number }).radius).toBeCloseTo(Math.hypot(22, 2));
    expect(up).toMatchObject({ construction: 'in-place' });
    expect(
      helix.request(slots, values, { grow: 'down' }, ctx, {})
    ).toMatchObject({ axisDirection: { x: 0, y: 0, z: -1 } });
    // Turns wind on at the same spacing; nothing else carries anything.
    expect(
      helix.carries?.('turns', 6, { height: 30, turns: 3 }, slots)
    ).toEqual({ height: 60 });
    expect(helix.carries?.('height', 40, { height: 30, turns: 3 }, slots)).toBe(
      null
    );
    // Its turns ride the coil's end, set off from the profile: level with
    // its middle, toward it. The height arrow stands on the axis from that
    // level, clear of the end, which runs at the coil's radius.
    const rigs = helix.handles(slots, { height: 12, turns: 4 }, ctx, {});
    expect(rigs.find((handle) => handle.valueId === 'height')).toMatchObject({
      kind: 'linear',
      params: {
        origin: { x: -20, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: 1 }
      }
    });
    const end = rigs.find((handle) => handle.valueId === 'turns');
    expect(end).toMatchObject({
      kind: 'coil',
      params: {
        axis: { x: 0, y: 0, z: 1 },
        center: { x: -20, y: 0, z: 0 },
        pitch: 3
      }
    });
    // A pitch that runs against the axis reaches the rig with its sign, by
    // either sizing: the end rides where the coil is built, down the axis
    // it still turns right-handed about. The height has no sign, so its
    // arrow turns to run with the coil.
    const coilEnd = (
      numbers: Record<string, number>,
      options: Record<string, string>
    ) => {
      const handles = helix.handles(slots, numbers, ctx, options);
      const turns = handles.find((handle) => handle.valueId === 'turns');
      if (turns?.kind !== 'coil') throw new Error('Expected a coil handle.');
      return { handles, turns };
    };
    const back = coilEnd({ pitch: -4.2, height: 4.2, turns: 1 }, {});
    expect(back.turns.params).toMatchObject({
      axis: { x: 0, y: 0, z: 1 },
      pitch: -4.2
    });
    expect(
      back.handles.find((handle) => handle.valueId === 'height')
    ).toMatchObject({
      kind: 'linear',
      params: {
        origin: { x: -20, y: 0, z: 0 },
        direction: { x: 0, y: 0, z: -1 }
      }
    });
    const backByPitch = coilEnd(
      { pitch: -4.2, height: 4.2, turns: 1 },
      { size: 'pitch' }
    );
    expect(backByPitch.turns.params).toMatchObject({
      axis: { x: 0, y: 0, z: 1 },
      pitch: -4.2
    });
    // The pitch carries its own sign: its arrow stays along the axis.
    expect(
      backByPitch.handles.find((handle) => handle.valueId === 'pitch')
    ).toMatchObject({ params: { direction: { x: 0, y: 0, z: 1 } } });
    // The two rigs are told apart, so a switch of direction rebuilds them.
    const forward = coilEnd({ pitch: 4.2, height: 4.2, turns: 1 }, {});
    expect(forward.turns.params.pitch).toBeCloseTo(4.2);
    expect(forward.turns.key).not.toBe(back.turns.key);
    expect(
      forward.handles.find((handle) => handle.valueId === 'height')?.key
    ).not.toBe(back.handles.find((handle) => handle.valueId === 'height')?.key);
    const start = end?.kind === 'coil' ? end.params.startDirection : null;
    expect(start?.x).toBeCloseTo(22 / Math.hypot(22, 2));
    expect(start?.y).toBeCloseTo(2 / Math.hypot(22, 2));
    expect(start?.z).toBeCloseTo(0);
    expect(end?.kind === 'coil' && end.params.radius).toBeCloseTo(
      Math.hypot(22, 2)
    );
    // Options reads out the value the other two decide.
    expect(
      helix.summary?.({ options: {}, numbers: { height: 12, turns: 4 } }, 'mm')
    ).toBe('Each turn climbs 3 mm');
    expect(
      helix.summary?.(
        { options: { size: 'pitch' }, numbers: { pitch: 2.5, turns: 4 } },
        'mm'
      )
    ).toBe('Climbs 10 mm along its axis');
    // #2118: the Height is that climb, not the spring's overall height.
    expect(helix.values.find((value) => value.id === 'height')?.note).toMatch(
      /climbs along its axis.*profile adds its own height/
    );
  });

  it("a helix's typed axis is turned by Grows only when the choice changes", () => {
    // #2119: an edit of a coil saved growing down opens on Down, with the
    // stored direction on the typed chips; Down again is no change.
    const helix = IN_PLACE_TOOL_SPECS['helical-sweep'];
    const slots = { ...EMPTY, profiles: [pick('s1', 1)] };
    const typed = {
      axisOX: -20,
      axisOY: 0,
      axisOZ: 0,
      axisDX: 0,
      axisDY: 0,
      axisDZ: -1
    };
    const values = { ...typed, height: 12, turns: 4 };
    const direction = (options: Record<string, string>) =>
      (
        helix.request(
          slots,
          values,
          { axisMode: 'typed', ...options },
          ctx,
          values
        ) as { axisDirection: Vector3 }
      ).axisDirection;
    expect(direction({ grow: 'down', savedGrow: 'down' })).toEqual({
      x: 0,
      y: 0,
      z: -1
    });
    expect(direction({ grow: 'up', savedGrow: 'down' })).toEqual({
      x: 0,
      y: 0,
      z: 1
    });
    // A new coil's typed axis runs as typed; Down turns it, as before.
    expect(direction({})).toEqual({ x: 0, y: 0, z: -1 });
    expect(direction({ grow: 'down' })).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('a guided sweep is always Standard', () => {
    const curve = (entityId: string) => ({
      sketchId: 's2' as SketchId,
      entityId
    });
    expect(
      IN_PLACE_TOOL_SPECS.sweep.request(
        {
          ...EMPTY,
          profiles: [pick('s1', 1)],
          path: [curve('p1')],
          guide: [curve('g1')]
        },
        {},
        { mode: 'smooth' },
        ctx
      )
    ).toMatchObject({ mode: 'standard' });
  });
});

describe('fillet and chamfer run in place', () => {
  const EDGE: EdgePick = {
    bodyId: 'body_a' as BodyId,
    hash: 21,
    topologyId: 'e21',
    reference: { kind: 'edge', currentHash: 21 } as never,
    middle: { x: 10, y: 0, z: 4 },
    outward: { x: 0, y: -1, z: 0 },
    end: { x: 20, y: 0, z: 4 }
  };
  const SECOND: EdgePick = { ...EDGE, hash: 22, topologyId: 'e22' };

  it('a constant fillet stores its radius and the named edge set', () => {
    const spec = IN_PLACE_TOOL_SPECS.fillet;
    const slots = { ...EMPTY, edges: [EDGE, SECOND] };
    expect(spec.ready(slots)).toBe(true);
    expect(spec.hint(slots, {})).toMatch(/^2 edges/);
    expect(
      spec.request(
        slots,
        { radius: 'r', endRadius: 3 },
        { law: 'constant' },
        CTX
      )
    ).toEqual({
      tool: 'edge-modifier',
      kind: 'fillet',
      targetBodyId: 'body_a',
      edgeHashes: [21, 22],
      edgeReferences: [EDGE.reference, SECOND.reference],
      size: 'r'
    });
    // The radius arrow points into the body from the first edge.
    const [handle] = spec.handles(slots, {}, CTX, { law: 'constant' });
    expect(handle).toMatchObject({
      valueId: 'radius',
      kind: 'linear',
      params: { origin: EDGE.middle }
    });
    const direction =
      handle?.kind === 'linear' ? handle.params.direction : undefined;
    expect(direction?.y).toBeCloseTo(1);
  });

  it('a variable fillet adds its end radius and law, with a chip', () => {
    const spec = IN_PLACE_TOOL_SPECS.fillet;
    const slots = { ...EMPTY, edges: [EDGE] };
    expect(
      spec.request(slots, { radius: 2, endRadius: 4 }, { law: 'scurve' }, CTX)
    ).toMatchObject({ size: 2, endRadius: 4, radiusLaw: 'scurve' });
    expect(
      spec.handles(slots, {}, CTX, { law: 'linear' }).map((h) => h.valueId)
    ).toEqual(['radius', 'endRadius']);
    expect(spec.defaults?.(slots, CTX, { radius: 5 })).toMatchObject({
      endRadius: 5,
      vertex1: 5,
      vertex8: 5
    });
  });

  describe('per-vertex radii (M03, v151)', () => {
    const witness = (
      from: [number, number, number],
      to: [number, number, number]
    ) =>
      ({
        kind: 'edge',
        currentHash: 0,
        witness: {
          curveType: 'LINE',
          length: 1,
          closed: false,
          endpoints: [from.map((v) => v * 1e6), to.map((v) => v * 1e6)],
          midpoint: [0, 0, 0]
        }
      }) as never;
    const A: EdgePick = {
      ...EDGE,
      hash: 31,
      reference: witness([0, 0, 4], [20, 0, 4])
    };
    const B: EdgePick = {
      ...EDGE,
      hash: 32,
      reference: witness([20, 10, 4], [20, 0, 4])
    };
    const perCorner = { law: 'linear', radiusAt: 'vertices' };

    it('counts each shared corner once, in pick order', () => {
      expect(filletSelectionVertices([A, B])).toEqual([
        expect.objectContaining({
          point: { x: 0, y: 0, z: 4 },
          ends: [{ edge: 0, end: 0 }]
        }),
        expect.objectContaining({
          point: { x: 20, y: 0, z: 4 },
          ends: [
            { edge: 0, end: 1 },
            { edge: 1, end: 1 }
          ]
        }),
        expect.objectContaining({
          point: { x: 20, y: 10, z: 4 },
          ends: [{ edge: 1, end: 0 }]
        })
      ]);
    });

    it('stores every edge end at its corner radius, one handle per corner', () => {
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const slots = { ...EMPTY, edges: [A, B] };
      expect(spec.ready(slots, perCorner)).toBe(true);
      expect(
        spec.request(
          slots,
          { radius: 2, endRadius: 2, vertex1: 1, vertex2: 'r', vertex3: 3 },
          perCorner,
          CTX
        )
      ).toMatchObject({
        size: 2,
        radiusLaw: 'linear',
        vertexRadii: [
          { edge: 0, end: 0, radius: 1 },
          { edge: 0, end: 1, radius: 'r' },
          { edge: 1, end: 1, radius: 'r' },
          { edge: 1, end: 0, radius: 3 }
        ],
        // Both edges are drawn towards (20, 0, 4), witness end 1 of each.
        edgeRuns: [true, true]
      });
      const handles = spec.handles(slots, {}, CTX, perCorner);
      expect(handles.map((handle) => handle.valueId)).toEqual([
        'vertex1',
        'vertex2',
        'vertex3'
      ]);
      expect(handles[1]).toMatchObject({
        kind: 'linear',
        params: { origin: { x: 20, y: 0, z: 4 } }
      });
      // Start and end keeps the two-radius request and its handles.
      expect(
        spec.request(
          slots,
          { radius: 2, endRadius: 3 },
          { law: 'linear', radiusAt: 'ends' },
          CTX
        )
      ).not.toHaveProperty('vertexRadii');
    });

    it('stores one station along every edge, with its arrow there (v152)', () => {
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const slots = { ...EMPTY, edges: [A] };
      const along = { law: 'scurve', radiusAt: 'along' };
      expect(
        spec.request(
          slots,
          { radius: 1, endRadius: 2, midRadius: 'm', midAt: 25 },
          along,
          CTX,
          { radius: 1, endRadius: 2, midRadius: 3, midAt: 25 }
        )
      ).toMatchObject({
        radiusLaw: 'scurve',
        radiusStations: [{ at: 0.25, radius: 'm' }]
      });
      const station = spec
        .handles(slots, { midAt: 25 }, CTX, along)
        .find((handle) => handle.valueId === 'midRadius');
      expect(station).toMatchObject({
        kind: 'linear',
        params: { origin: { x: 5, y: 0, z: 4 } }
      });
      const { reference: _named, ...unnamed } = A;
      expect(spec.ready({ ...EMPTY, edges: [unnamed] }, along)).toBe(false);
      // The station mode explains itself and offers the mode that needs no
      // name, not the corner mode's advice (#2282).
      const hint = spec.hint({ ...EMPTY, edges: [unnamed] }, along);
      expect(hint).toMatch(/^Along the edge needs an edge the body names/);
      expect(hint).toMatch(/choose Start and end/);
      expect(hint).not.toMatch(/Each corner/);
      expect(
        spec.ready(
          { ...EMPTY, edges: [unnamed] },
          { law: 'scurve', radiusAt: 'ends' }
        )
      ).toBe(true);
    });

    it('offers no variable radius on an arc, and says so up front (#2285)', () => {
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const curve = (curveType: string, closed = false) =>
        ({
          ...A,
          reference: {
            kind: 'edge',
            currentHash: 0,
            witness: closed
              ? { curveType, length: 1, closed, center: [0, 0, 0], axis: null }
              : {
                  curveType,
                  length: 1,
                  closed,
                  endpoints: [
                    [0, 0, 4e6],
                    [20e6, 0, 4e6]
                  ],
                  midpoint: [0, 0, 0]
                }
          } as never
        }) as EdgePick;
      const arc = { ...EMPTY, edges: [curve('CIRCLE')] };
      for (const options of [
        { law: 'linear', radiusAt: 'ends' },
        { law: 'scurve', radiusAt: 'ends' },
        { law: 'scurve', radiusAt: 'along' },
        { law: 'linear', radiusAt: 'vertices' }
      ]) {
        expect(spec.ready(arc, options)).toBe(false);
        const hint = spec.hint(arc, options);
        expect(hint).toBe(
          'Use Constant on this arc: Linear and Eased need straight edges.'
        );
        // The compact tray shows only its chip, which keeps the way out.
        expect(trayStep(hint)).toBe('Use Constant');
        // Only R stands: no end, station or corner handle to set.
        expect(
          spec.handles(arc, { midAt: 50 }, CTX, options).map((h) => h.valueId)
        ).toEqual(['radius']);
      }
      // Constant on the same arc is untouched.
      const constant = { law: 'constant' };
      expect(spec.ready(arc, constant)).toBe(true);
      expect(spec.hint(arc, constant)).not.toMatch(/straight/);
      // A full circle and other curves are named too, and one curved edge
      // among straight ones blocks the set.
      expect(filletVariableSpineProblem([curve('CIRCLE', true)])).toMatch(
        /^Use Constant on this circle:/
      );
      expect(filletVariableSpineProblem([A, curve('BSPLINE')])).toMatch(
        /^Use Constant on a picked curved edge:/
      );
      // Straight edges, and edges the body does not name, keep every mode.
      const { reference: _named, ...unnamed } = A;
      expect(
        filletVariableSpineProblem([A, B, unnamed as EdgePick])
      ).toBeNull();
      // #3171: the live curve rules over the stored name's witness, and
      // reaches a pick stored with no name at all.
      const rim = { curveType: 'CIRCLE', closed: true };
      expect(filletVariableSpineProblem([{ ...unnamed, curve: rim }])).toMatch(
        /^Use Constant on this circle:/
      );
      expect(filletVariableSpineProblem([{ ...A, curve: rim }])).toMatch(
        /^Use Constant on this circle:/
      );
      expect(
        filletVariableSpineProblem([
          { ...curve('CIRCLE'), curve: { curveType: 'LINE', closed: false } }
        ])
      ).toBeNull();
      const along = { law: 'scurve', radiusAt: 'along' };
      expect(spec.ready({ ...EMPTY, edges: [A] }, along)).toBe(true);
      expect(
        spec
          .handles({ ...EMPTY, edges: [A] }, { midAt: 50 }, CTX, along)
          .map((h) => h.valueId)
      ).toEqual(['radius', 'endRadius', 'midRadius']);
    });

    it('keys each corner value by its body and where its corner stands (review)', () => {
      const keys = IN_PLACE_TOOL_SPECS.fillet.edgeValueKeys!;
      expect(keys([A, B])).toEqual({
        vertex1: 'body_a:0,0,4',
        vertex2: 'body_a:20,0,4',
        vertex3: 'body_a:20,10,4'
      });
      // B alone: its corners take the first two slots, keyed as before, so
      // the session moves an edited value with its corner, not its slot.
      expect(keys([B])).toEqual({
        vertex1: 'body_a:20,10,4',
        vertex2: 'body_a:20,0,4'
      });
    });

    it('is not ready without a drawn edge end to read its direction from', () => {
      const { end: _end, ...endless } = A;
      expect(
        IN_PLACE_TOOL_SPECS.fillet.ready(
          { ...EMPTY, edges: [endless] },
          perCorner
        )
      ).toBe(false);
    });

    it('is not ready without named edges or past its corner count', () => {
      const spec = IN_PLACE_TOOL_SPECS.fillet;
      const { reference: _named, ...unnamed } = A;
      expect(spec.ready({ ...EMPTY, edges: [unnamed] }, perCorner)).toBe(false);
      expect(spec.hint({ ...EMPTY, edges: [unnamed] }, perCorner)).toMatch(
        /needs edges the body names/
      );
      const many = Array.from({ length: 5 }, (_, index) => ({
        ...A,
        hash: 40 + index,
        reference: witness([index * 30, 0, 0], [index * 30 + 20, 0, 0])
      }));
      expect(spec.ready({ ...EMPTY, edges: many }, perCorner)).toBe(false);
      expect(spec.hint({ ...EMPTY, edges: many }, perCorner)).toMatch(
        /up to 8 corners/
      );
      expect(
        spec.request({ ...EMPTY, edges: many }, { radius: 1 }, perCorner, CTX)
      ).toBeNull();
    });
  });

  it('an edge set with an unnamed pick goes hash-only', () => {
    const { reference: _named, ...unnamed } = SECOND;
    expect(
      IN_PLACE_TOOL_SPECS.fillet.request(
        { ...EMPTY, edges: [EDGE, unnamed] },
        { radius: 1 },
        {},
        CTX
      )
    ).not.toHaveProperty('edgeReferences');
  });

  it('a chamfer stores only its chosen shape: an angle or a second distance', () => {
    const spec = IN_PLACE_TOOL_SPECS.chamfer;
    const slots = { ...EMPTY, edges: [EDGE] };
    const values = { distance: 2, angle: 30, distance2: 3 };
    expect(
      spec.request(slots, values, { shape: 'equal' }, CTX)
    ).not.toHaveProperty('angleDeg');
    const angled = spec.request(slots, values, { shape: 'angle' }, CTX);
    expect(angled).toMatchObject({ angleDeg: 30 });
    expect(angled).not.toHaveProperty('distance2');
    const two = spec.request(slots, values, { shape: 'two' }, CTX);
    expect(two).toMatchObject({ distance2: 3 });
    expect(two).not.toHaveProperty('angleDeg');
  });

  it('a two-distance chamfer names the face each setback lands on (#2273)', () => {
    const spec = IN_PLACE_TOOL_SPECS.chamfer;
    // The kernel's order, which is not the edge row's "Top · Right".
    const faces = ['Right face', 'Top face'] as const;
    const labels = (edges: EdgePick[], shape: string) =>
      spec
        .handles({ ...EMPTY, edges }, {}, CTX, { shape })
        .map((handle) => [handle.valueId, handle.label]);
    expect(labels([{ ...EDGE, faces }], 'two')).toEqual([
      ['distance', 'Right face'],
      ['distance2', 'Top face']
    ]);
    // Two edges naming the same two faces in the same order.
    expect(
      labels(
        [
          { ...EDGE, faces },
          { ...SECOND, faces }
        ],
        'two'
      )
    ).toEqual([
      ['distance', 'Right face'],
      ['distance2', 'Top face']
    ]);
    // Edges that disagree, an order not known, or another shape: plain names.
    const flipped = ['Top face', 'Right face'] as const;
    for (const [edges, shape] of [
      [
        [
          { ...EDGE, faces },
          { ...SECOND, faces: flipped }
        ],
        'two'
      ],
      [[EDGE], 'two'],
      [[{ ...EDGE, faces }], 'equal'],
      [[{ ...EDGE, faces }], 'angle']
    ] as const) {
      for (const [, label] of labels([...edges], shape)) {
        expect(label).toBeUndefined();
      }
    }
    // Then Options says where each edge's Distance goes, by its number in
    // the edge list, when it can.
    const mixed = [{ ...EDGE, faces }, { ...SECOND, faces: flipped }, EDGE];
    expect(chamferSetbackFaces(mixed, 'two')).toEqual({
      each: ['Right face', 'Top face', undefined]
    });
    const summary = (edges: EdgePick[], shape: string) =>
      spec.summary?.({ options: { shape }, numbers: {} }, 'mm', {
        ...EMPTY,
        edges
      });
    expect(summary(mixed, 'two')).toBe(
      'Distance per edge: 1 on Right face · 2 on Top face'
    );
    expect(summary([{ ...EDGE, faces }], 'two')).toBeNull();
    expect(summary([EDGE], 'two')).toBeNull();
    expect(summary(mixed, 'angle')).toBeNull();
    expect(chamferSetbackFaces([{ ...EDGE, faces }], 'two')).toEqual({
      both: faces
    });
    expect(chamferSetbackFaces([{ ...EDGE, faces }], 'angle')).toEqual({});
  });
});

describe('primitives run in place', () => {
  const kinds = ['box', 'cylinder', 'cone', 'sphere', 'torus'] as const;

  it('are named as their tools, ready at once, with the card sizes', () => {
    const initials = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        Object.fromEntries(
          IN_PLACE_TOOL_SPECS[kind].values.map((value) => [
            value.id,
            value.initial
          ])
        )
      ])
    );
    for (const kind of kinds) {
      expect(IN_PLACE_TOOL_SPECS[kind].title).toBe(TOOL_META[kind].label);
      expect(IN_PLACE_TOOL_SPECS[kind].ready(EMPTY)).toBe(true);
    }
    expect(initials).toEqual({
      box: { width: 30, depth: 18, height: 24, x: 0, y: 0, z: 0 },
      cylinder: { radius: 6, height: 28, x: 0, y: 0, z: 0 },
      cone: { bottomRadius: 6, topRadius: 2, height: 28, x: 0, y: 0, z: 0 },
      sphere: { radius: 6, x: 0, y: 0, z: 0 },
      torus: { majorRadius: 6, minorRadius: 2, x: 0, y: 0, z: 0 }
    });
  });

  it('keep the position behind Options, named for the point it places', () => {
    const positions = (kind: (typeof kinds)[number]) =>
      IN_PLACE_TOOL_SPECS[kind].values
        .filter((value) => value.inOptions)
        .map((value) => value.label);
    expect(positions('box')).toEqual(['Corner X', 'Corner Y', 'Corner Z']);
    expect(positions('cone')[0]).toBe('Base center X');
    expect(positions('torus')[2]).toBe('Center Z');
    // A cone may come to a point at one end, as the card allowed.
    const cone = IN_PLACE_TOOL_SPECS.cone.values;
    expect(cone.find((value) => value.id === 'topRadius')?.min).toBe(0);
    expect(cone.find((value) => value.id === 'height')?.min).toBeGreaterThan(0);
  });

  it('build the card default before any drag', () => {
    expect(
      IN_PLACE_TOOL_SPECS.sphere.request(
        EMPTY,
        { radius: 6, x: 0, y: 0, z: 0 },
        {},
        CTX
      )
    ).toEqual({
      tool: 'primitive',
      kind: 'sphere',
      dimensions: { radius: 6 },
      position: { x: 0, y: 0, z: 0 }
    });
  });

  it('turn onto a side face in the same request', () => {
    const request = IN_PLACE_TOOL_SPECS.cylinder.request(
      {
        ...EMPTY,
        placement: {
          frame: placementFrame({ x: 1, y: 0, z: 0 }),
          signU: 1,
          signV: 1
        }
      },
      { radius: 3, height: 10, x: 20, y: 0, z: 5 },
      {},
      CTX
    );
    expect(request).toMatchObject({
      tool: 'primitive',
      kind: 'cylinder',
      position: { x: 20, y: 0, z: 5 },
      rotationDeg: { x: 90, y: 0, z: 90 }
    });
  });

  it('stand each arrow on the side it sizes, rebuilt only when that moves', () => {
    const spec = IN_PLACE_TOOL_SPECS.box;
    const values = { width: 30, depth: 18, height: 24, x: 0, y: 0, z: 0 };
    const handles = spec.handles(EMPTY, values, CTX, {});
    expect(handles.map((handle) => [handle.valueId, handle.params])).toEqual([
      [
        'width',
        { origin: { x: 0, y: 9, z: 0 }, direction: { x: 1, y: 0, z: 0 } }
      ],
      [
        'depth',
        { origin: { x: 15, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } }
      ],
      [
        'height',
        { origin: { x: 15, y: 9, z: 0 }, direction: { x: 0, y: 0, z: 1 } }
      ]
    ]);
    // Dragging the height moves nothing the other arrows stand on.
    const taller = spec.handles(EMPTY, { ...values, height: 40 }, CTX, {});
    expect(taller.map((handle) => handle.key)).toEqual(
      handles.map((handle) => handle.key)
    );
    // A new position rebuilds them all.
    const moved = spec.handles(EMPTY, { ...values, x: 5 }, CTX, {});
    moved.forEach((handle, index) =>
      expect(handle.key).not.toBe(handles[index]!.key)
    );
  });

  it('put a cone top arrow on its top, and a ring tube arrow on the ring', () => {
    const cone = IN_PLACE_TOOL_SPECS.cone.handles(
      EMPTY,
      { bottomRadius: 6, topRadius: 2, height: 28, x: 0, y: 0, z: 0 },
      CTX,
      {}
    );
    expect(
      cone.find((handle) => handle.valueId === 'topRadius')?.params
    ).toEqual({
      origin: { x: 0, y: 0, z: 28 },
      direction: { x: 1, y: 0, z: 0 }
    });
    const torus = IN_PLACE_TOOL_SPECS.torus.handles(
      EMPTY,
      { majorRadius: 6, minorRadius: 2, x: 0, y: 0, z: 0 },
      CTX,
      {}
    );
    expect(
      torus.find((handle) => handle.valueId === 'minorRadius')?.params
    ).toEqual({
      origin: { x: 6, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 1 }
    });
  });

  it('keep a box hung under a face on the face when its height changes', () => {
    const spec = IN_PLACE_TOOL_SPECS.box;
    // Hung under a face at Z = 20: lowest corner at Z = -4 for height 24.
    const slots = {
      ...EMPTY,
      placement: {
        frame: placementFrame({ x: 0, y: 0, z: 1 }),
        signU: 1 as const,
        signV: 1 as const,
        hangs: 'z' as const
      }
    };
    const values = { width: 10, depth: 6, height: 24, x: 0, y: 0, z: -4 };
    expect(spec.carries?.('height', 10, values, slots)).toEqual({ z: 10 });
    expect(spec.carries?.('width', 12, values, slots)).toBeNull();
    // Its arrows stand on the face; the height arrow points away from it,
    // and a new height rebuilds none of them.
    const handles = spec.handles(slots, values, CTX, {});
    expect(
      handles.find((handle) => handle.valueId === 'height')?.params
    ).toEqual({
      origin: { x: 5, y: 3, z: 20 },
      direction: { x: 0, y: 0, z: -1 }
    });
    const shorter = spec.handles(
      slots,
      { ...values, height: 10, z: 10 },
      CTX,
      {}
    );
    expect(shorter.map((handle) => handle.key)).toEqual(
      handles.map((handle) => handle.key)
    );
  });
});

describe('axes and directions picked in the model', () => {
  const EDGE_AXIS: DatumAxisDefinition = {
    kind: 'edge',
    source: {
      type: 'edge',
      bodyId: 'body_a' as BodyId,
      edgeReference: {} as never
    }
  };
  const picked = (origin = { x: 0, y: 0, z: 0 }) => ({
    id: 'edge:body_a:7',
    label: 'The picked edge',
    origin,
    direction: { x: 0, y: 1, z: 0 },
    choice: { define: EDGE_AXIS }
  });

  it('a world axis is the line two principal planes meet in, along it', () => {
    for (const world of ['x', 'y', 'z'] as const) {
      const definition = principalAxisDefinition(world);
      if (definition.kind !== 'plane-intersection') throw new Error(world);
      const [a, b] = definition.sources.map((source) => {
        if (source.type !== 'canonical') throw new Error(world);
        return canonicalPlaneBasis(
          source.plane,
          source.basisRevision ?? CURRENT_CANONICAL_BASIS_REVISION
        );
      });
      const line = planeIntersectionDatumAxis(
        a!,
        b!,
        definition.reverseDirection
      );
      expect(line.origin).toEqual({ x: 0, y: 0, z: 0 });
      expect(line.direction[world]).toBeCloseTo(1);
    }
  });

  it('revolve: a picked edge in the profile plane is a new datum axis', () => {
    const spec = IN_PLACE_TOOL_SPECS.revolve;
    const profile: ProfilePick = {
      sketchId: 'sketch_1' as SketchId,
      reference: { all: true, sourceEntityIds: ['a'] },
      regionFingerprint: 1
    };
    const ctx: InPlaceContext = {
      ...CTX,
      sketchViews: [
        {
          sketchId: 'sketch_1' as SketchId,
          basis: {
            origin: { x: 0, y: 0, z: 0 },
            u: { x: 1, y: 0, z: 0 },
            v: { x: 0, y: 1, z: 0 },
            normal: { x: 0, y: 0, z: 1 }
          },
          regions: []
        }
      ]
    };
    const slots = { ...EMPTY, profiles: [profile] };
    expect(spec.axisPicks).toBe(true);
    expect(spec.refuseAxis?.(slots, picked(), ctx)).toBeNull();
    // A line off the sketch plane is refused before the build would be.
    expect(spec.refuseAxis?.(slots, picked({ x: 0, y: 0, z: 3 }), ctx)).toMatch(
      /leaves the profile's sketch plane/
    );
    const request = spec.request(
      { ...slots, axis: picked() },
      { angle: 180 },
      {},
      ctx
    )!;
    expect(request).toMatchObject({
      tool: 'revolve',
      axis: { newAxis: EDGE_AXIS },
      angleDeg: 180
    });
    expect(requestNewAxis(request)).toBe(EDGE_AXIS);
    expect(resolveNewAxis(request, 'axis_9' as FeatureId)).toMatchObject({
      axis: { datumFeatureId: 'axis_9' }
    });
    // Unresolved, it has no axis to turn about.
    expect(resolveNewAxis(request, null)).toBeNull();
  });

  it('revolve: the axis prompt names datum axes among its picks (#2129)', () => {
    const spec = IN_PLACE_TOOL_SPECS.revolve;
    const profile: ProfilePick = {
      sketchId: 'sketch_1' as SketchId,
      reference: { all: true, sourceEntityIds: ['a'] },
      regionFingerprint: 1
    };
    // A datum axis in the profile's plane is taken as the axis, so the
    // prompt that waits for one lists it beside the other picks.
    const hint = spec.hint({ ...EMPTY, profiles: [profile] }, {}, CTX);
    expect(hint).toBe(
      'Pick an axis: datum axis, sketch line, edge or cylinder'
    );
  });

  it('revolve: offers a world axis in the sketch plane that is not its own', () => {
    const view = {
      sketchId: 'sketch_1' as SketchId,
      // On the XZ plane, lifted 3 along Z: the X axis is in the plane but
      // is not the sketch's horizontal, which runs at z = 3.
      basis: {
        origin: { x: 5, y: 0, z: 3 },
        u: { x: 1, y: 0, z: 0 },
        v: { x: 0, y: 0, z: 1 },
        normal: { x: 0, y: -1, z: 0 }
      },
      regions: []
    };
    const ids = axisCandidatesFor(
      {
        ...EMPTY,
        profiles: [
          {
            sketchId: 'sketch_1' as SketchId,
            reference: { all: true, sourceEntityIds: ['a'] },
            regionFingerprint: 1
          }
        ]
      },
      { ...CTX, datumAxes: {}, sketchViews: [view] }
    ).map((candidate) => candidate.id);
    expect(ids).toEqual([
      'sketch-horizontal',
      'sketch-vertical',
      'world-x',
      'world-z'
    ]);
  });

  it('rotate about axis: an edge, a cylinder or a world axis, added as a datum', () => {
    const spec = IN_PLACE_TOOL_SPECS['axis-rotate'];
    expect(spec.axisSource).toBe('world');
    expect(spec.axisPicks).toBe(true);
    const [x] = axisCandidatesFor(EMPTY, CTX, 'world');
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY], axis: x! },
        { angle: 45 },
        {},
        CTX
      )
    ).toMatchObject({
      axisRotation: {
        axis: { type: 'new-axis', definition: principalAxisDefinition('x') },
        angleDeg: 45
      }
    });
    const turn = spec.request(
      { ...EMPTY, bodies: [BODY], axis: picked() },
      { angle: 30 },
      {},
      CTX
    )!;
    expect(requestNewAxis(turn)).toBe(EDGE_AXIS);
    expect(resolveNewAxis(turn, 'axis_9' as FeatureId)).toMatchObject({
      axisRotation: {
        axis: { type: 'datum-axis', datumFeatureId: 'axis_9' },
        angleDeg: 30
      }
    });
  });

  it('circular pattern: a picked edge rings the copies about a new datum', () => {
    const spec = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const request = spec.request(
      { ...EMPTY, bodies: [BODY], axis: picked() },
      { count: 4, angle: 360 },
      {},
      CTX
    )!;
    expect(request).toMatchObject({
      axis: 'z',
      axisRef: { type: 'new-axis', definition: EDGE_AXIS }
    });
    expect(resolveNewAxis(request, 'axis_9' as FeatureId)).toMatchObject({
      axisRef: { type: 'datum-axis', datumFeatureId: 'axis_9' }
    });
    // A world axis stays the pattern's own axis, with no datum.
    const [, y] = axisCandidatesFor(EMPTY, CTX, 'world');
    const world = spec.request(
      { ...EMPTY, bodies: [BODY], axis: y! },
      { count: 4 },
      {},
      CTX
    )!;
    expect(world).toMatchObject({ axis: 'y' });
    expect(world).not.toHaveProperty('axisRef');
    expect(requestNewAxis(world)).toBeNull();
  });

  it('circular pattern: a fixed step stores the total its copies span', () => {
    const spec = IN_PLACE_TOOL_SPECS['circular-pattern'];
    const [, , z] = axisCandidatesFor(EMPTY, CTX, 'world');
    const slots = { ...EMPTY, bodies: [BODY], axis: z! };
    expect(
      spec.request(slots, { count: 4, step: 30 }, { spacing: 'step' }, CTX)
    ).toMatchObject({ angleDeg: 90, count: 4 });
    // A step that closes the ring is the whole turn.
    expect(
      spec.request(slots, { count: 6, step: 60 }, { spacing: 'step' }, CTX)
    ).toMatchObject({ angleDeg: 360 });
    expect(stepTotal(-45, 8)).toBe(-360);
    expect(stepTotal('s', 4)).toBe('(s) * ((4) - 1)');
    expect(stepTotal(15, 'n')).toBe('(15) * ((n) - 1)');
    // The angle rig drags the step, not the total.
    expect(
      spec
        .handles(slots, {}, CTX, { spacing: 'step' })
        .filter((handle) => handle.kind !== 'instance')
        .map((handle) => handle.valueId)
    ).toEqual(['step', 'count']);
    expect(spec.hint(slots, { spacing: 'step' })).toMatch(/Drag the step/);
  });

  it('linear pattern: a picked direction is an axis, or a custom vector', () => {
    const spec = IN_PLACE_TOOL_SPECS['linear-pattern'];
    expect(spec.takeDirection?.({ x: 0, y: 0, z: 2 })).toEqual({
      options: { axis: 'z' },
      values: {}
    });
    // Against an axis is a vector: the stored axis has no sign.
    expect(spec.takeDirection?.({ x: -3, y: 0, z: 0 })).toEqual({
      options: { axis: 'custom' },
      values: { dirX: -1, dirY: 0, dirZ: 0 }
    });
    // A slight tilt off X is kept, not snapped onto X.
    const slight = spec.takeDirection?.({ x: 1, y: 1e-5, z: 0 });
    expect(slight?.options).toEqual({ axis: 'custom' });
    expect(slight?.values.dirY).toBeCloseTo(1e-5, 12);
    const tilted = spec.takeDirection?.({ x: 1, y: 1, z: 1e-12 });
    expect(tilted?.options).toEqual({ axis: 'custom' });
    expect(tilted?.values.dirX).toBeCloseTo(Math.SQRT1_2);
    expect(tilted?.values.dirZ).toBe(0);
    expect(
      spec.request(
        { ...EMPTY, bodies: [BODY] },
        { spacing: 10, count: 3, ...tilted!.values },
        tilted!.options,
        CTX
      )
    ).toMatchObject({ direction: { x: tilted!.values.dirX, z: 0 } });
  });
});

describe('hints before the first pick', () => {
  it('never send the user to an Options field that is not there yet', () => {
    // 13 November review: "Options sets the radius" over an Options panel
    // with no radius in it until an edge was picked.
    for (const [tool, size] of [
      ['fillet', 'radius'],
      ['chamfer', 'distance']
    ] as const) {
      const hint = IN_PLACE_TOOL_SPECS[tool].hint(EMPTY, {});
      expect(hint).toMatch(new RegExp(`^Click the edges to ${tool}`));
      expect(hint).toContain(`the ${size}`);
      expect(hint).not.toMatch(/Options/);
    }
    expect(IN_PLACE_TOOL_SPECS.gear.hint(EMPTY, {})).toBe(
      'Pick a plane or flat face · then set module and teeth on the gear'
    );
  });

  it('spells center as every other card does', () => {
    const pivot = IN_PLACE_TOOL_SPECS.scale.options?.find(
      (option) => option.id === 'pivot'
    );
    expect(pivot?.choices.map((choice) => choice.label)).toContain(
      'Body center'
    );
  });
});

describe('a new primitive over a model that has bodies', () => {
  it('says Done adds a separate body where it previews', () => {
    // 13 November review: Cylinder, Sphere, Cone and Torus previewed at the
    // origin inside an existing box, and nothing said what Done would make.
    const cylinder = IN_PLACE_TOOL_SPECS.cylinder;
    const ctx = (ids: string[]) =>
      ({ liveBodyIds: () => ids as BodyId[] }) as never;
    expect(cylinder.hint(EMPTY, {}, ctx([]))).toBe(
      'Drag a footprint on the ground or a face'
    );
    expect(cylinder.hint(EMPTY, {}, ctx(['box']))).toBe(
      'Drag a footprint on the ground or a face · Done adds it as a separate body where it shows'
    );
  });
});

describe('Wrap in place', () => {
  const wrap = IN_PLACE_TOOL_SPECS.wrap;
  const region = (sketchId: string, regionFingerprint: number) => ({
    sketchId: sketchId as SketchId,
    reference: { regionFingerprint } as unknown as SketchProfileReference,
    regionFingerprint
  });
  const side: FacePick = {
    ...TOP,
    surfaceType: 'cylinder',
    reference: { kind: 'face' } as unknown as FacePick['reference']
  };

  it('wraps the regions of one sketch together', () => {
    const slots = {
      ...EMPTY,
      profiles: [region('s1', 1), region('s1', 2)],
      faces: [side]
    };
    expect(wrap.ready(slots)).toBe(true);
    const request = wrap.request(slots, {}, {}, CTX);
    expect(request?.tool === 'wrap' && request.profiles).toHaveLength(2);
  });

  it('refuses regions of two sketches instead of dropping one', () => {
    const slots = {
      ...EMPTY,
      profiles: [region('s1', 1), region('s2', 2)],
      faces: [side]
    };
    expect(wrap.ready(slots)).toBe(false);
    expect(wrap.request(slots, {}, {}, CTX)).toBeNull();
    expect(wrap.hint(slots, {}, {} as never)).toMatch(/one sketch/);
  });

  it('drags the depth away from the material of a bore as of a boss', () => {
    // A radius-10 cylinder on Z, clicked at +X: a curved face carries no
    // normal, only its mesh's word on which side the material lies.
    const wall = (boss: boolean): FacePick => ({
      bodyId: 'tube' as BodyId,
      hash: 5,
      topologyId: 'f5',
      surfaceType: 'cylinder',
      point: { x: 10, y: 0, z: 5 },
      center: { x: 10, y: 0, z: 5 },
      cylinder: {
        axisStart: { x: 0, y: 0, z: 0 },
        axisEnd: { x: 0, y: 0, z: 20 },
        radius: 10,
        boss
      }
    });
    const outward = (boss: boolean, mode: string) => {
      const depth = wrap
        .handles({ ...EMPTY, faces: [wall(boss)] }, {}, CTX, { mode })
        .find((handle) => handle.valueId === 'depth')!;
      return (depth.params as { direction: { x: number } }).direction.x;
    };
    expect(outward(true, 'emboss')).toBeCloseTo(1, 9);
    expect(outward(true, 'engrave')).toBeCloseTo(-1, 9);
    // A bore's emboss stands toward the axis, its engrave cuts away.
    expect(outward(false, 'emboss')).toBeCloseTo(-1, 9);
    expect(outward(false, 'engrave')).toBeCloseTo(1, 9);
  });
});

describe('M11: Mirror of several bodies', () => {
  const PLANE: InPlaceSlots['plane'] = {
    kind: 'principal',
    plane: 'YZ',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 }
  };

  it('takes several bodies, but an edit of one Mirror takes one', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    expect(inPlaceBodyMode(spec, {})).toBe('many');
    expect(inPlaceBodyMode(spec, {}, true)).toBe('one');
    // A command with no edit rule is the same either way.
    expect(inPlaceBodyMode(IN_PLACE_TOOL_SPECS.union, {}, true)).toBe('many');
    expect(inPlaceBodyMode(IN_PLACE_TOOL_SPECS.split, {}, true)).toBe('one');
  });

  it('one body is the Mirror request it always was', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots = { ...EMPTY, bodies: [BODY], plane: PLANE };
    expect(spec.request(slots, { offset: 0 }, {}, CTX)).toEqual({
      tool: 'modeling',
      state: {
        operation: 'mirror',
        value: {
          name: 'Mirror',
          targetBodyId: 'body_a',
          origin: { x: '0', y: '0', z: '0' },
          normal: { x: '1', y: '0', z: '0' }
        }
      }
    });
    expect(spec.hint(slots, {})).toBe('Slide the plane, or pick another');
  });

  it('each body is its own Mirror on the same slid plane, in pick order', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots = { ...EMPTY, bodies: [OTHER, BODY], plane: PLANE };
    const request = spec.request(slots, { offset: 5 }, {}, CTX);
    expect(request).toMatchObject({ tool: 'modeling-each' });
    if (request?.tool !== 'modeling-each') return;
    expect(request.states.map((state) => state.value)).toEqual(
      ['body_b', 'body_a'].map((targetBodyId) => ({
        name: 'Mirror',
        targetBodyId,
        origin: { x: '5', y: '0', z: '0' },
        normal: { x: '1', y: '0', z: '0' }
      }))
    );
    // No two features share one plane object.
    const [first, second] = request.states.map(
      (state) => (state.value as { origin: object }).origin
    );
    expect(first).not.toBe(second);
    expect(spec.hint(slots, {})).toBe(
      '2 bodies · Slide the plane, or pick another'
    );
    expect(spec.hint({ ...slots, plane: null }, {})).toBe(
      '2 bodies · Pick a plane or flat face'
    );
  });

  it('#2348: a datum plane has no slide, so its hint offers another pick or the datum', () => {
    const datum: InPlaceSlots['plane'] = {
      kind: 'datum',
      featureId: 'datum_1' as FeatureId
    };
    const moved = 'Pick another plane, or edit the datum plane to move it';
    const mirror = IN_PLACE_TOOL_SPECS.mirror;
    const one = { ...EMPTY, bodies: [BODY], plane: datum };
    expect(mirror.hint(one, {})).toBe(moved);
    expect(mirror.hint({ ...one, bodies: [BODY, OTHER] }, {})).toBe(
      `2 bodies · ${moved}`
    );
    // No offset handle stands on it, so Options have no Offset either.
    expect(
      mirror
        .handles(one, { offset: 0 }, CTX, {})
        .some((handle) => handle.valueId === 'offset')
    ).toBe(false);
    // A plane that slides keeps the slide hint and its handle.
    const slid = { ...one, plane: PLANE };
    expect(mirror.hint(slid, {})).toBe('Slide the plane, or pick another');
    expect(
      mirror
        .handles(slid, { offset: 0 }, CTX, {})
        .some((handle) => handle.valueId === 'offset')
    ).toBe(true);
    // Split and Mirror pattern pick the same planes.
    expect(IN_PLACE_TOOL_SPECS.split.hint(one, {})).toBe(moved);
  });

  it('#2393: a typed normal of 0, 0, 0 is refused, all three, while it stands', () => {
    const typed = { planeMode: 'typed' };
    const zero = { planeNX: 0, planeNY: 0, planeNZ: 0 };
    for (const tool of ['mirror', 'split', 'mirror-pattern'] as const) {
      const refuse = IN_PLACE_TOOL_SPECS[tool].standingRefusal!;
      expect(refuse(zero, typed)).toEqual({
        valueIds: ['planeNX', 'planeNY', 'planeNZ'],
        message:
          'The plane normal needs at least one nonzero component: type a nonzero Normal X, Y or Z.'
      });
      // Any nonzero part is a direction; the default normal is +Z.
      expect(refuse({ ...zero, planeNZ: 1 }, typed)).toBeNull();
      expect(refuse({ ...zero, planeNX: -0.5 }, typed)).toBeNull();
      expect(refuse({}, typed)).toBeNull();
      // A picked plane reads no typed numbers.
      expect(refuse(zero, { planeMode: 'picked' })).toBeNull();
    }
  });

  it('a datum plane is stored by id on every body', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots: InPlaceSlots = {
      ...EMPTY,
      bodies: [BODY, OTHER],
      plane: { kind: 'datum', featureId: 'datum_1' as FeatureId }
    };
    const request = spec.request(slots, { offset: 0 }, {}, CTX);
    if (request?.tool !== 'modeling-each') throw new Error('not a set');
    expect(
      request.states.map(
        (state) => (state.value as { datumFeatureId?: string }).datumFeatureId
      )
    ).toEqual(['datum_1', 'datum_1']);
  });

  it('a typed plane goes out as typed on every body', () => {
    const spec = IN_PLACE_TOOL_SPECS.mirror;
    const slots = { ...EMPTY, bodies: [BODY, OTHER] };
    expect(spec.ready(slots, { planeMode: 'typed' })).toBe(true);
    const request = spec.request(
      slots,
      { planeOX: 'wall', planeOY: 0, planeOZ: 0 },
      { planeMode: 'typed' },
      CTX,
      { planeOX: 4, planeOY: 0, planeOZ: 0, planeNX: 0, planeNY: 0, planeNZ: 1 }
    );
    if (request?.tool !== 'modeling-each') throw new Error('not a set');
    for (const state of request.states) {
      expect(state.value).toMatchObject({ origin: { x: 'wall' } });
    }
  });
});

describe('#2118: a helix reads its rise apart from the spring end to end', () => {
  // The issue's spring: a Ø3 mm wire in XZ, centred 12 mm out, coiled
  // about the sketch's vertical axis (world Z), sampled as the sketch view
  // samples a circle (64 points, from 0°).
  const circle = (x: number, y: number, radius: number) =>
    Array.from({ length: 64 }, (_, index) => {
      const angle = (index / 64) * Math.PI * 2;
      return {
        x: x + radius * Math.cos(angle),
        y: y + radius * Math.sin(angle)
      };
    });
  const XZ = {
    origin: { x: 0, y: 0, z: 0 },
    u: { x: 1, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 1 },
    normal: { x: 0, y: -1, z: 0 }
  };
  // The same sketch holds another circle, 20 mm up, that the coil does not
  // take: its height is none of the spring's.
  const sketchViews = [
    {
      sketchId: 'xz' as SketchId,
      basis: XZ,
      regions: [
        {
          regionFingerprint: 7,
          outer: circle(12, 0, 1.5),
          sourceEntityIds: ['wire']
        },
        {
          regionFingerprint: 8,
          outer: circle(12, 20, 1),
          sourceEntityIds: ['other']
        }
      ]
    }
  ];
  const slots: InPlaceSlots = {
    ...EMPTY,
    profiles: [
      {
        sketchId: 'xz' as SketchId,
        reference: { all: true as const, sourceEntityIds: ['wire'] },
        regionFingerprint: 7
      }
    ],
    axis: {
      id: 'vertical',
      label: 'Vertical axis',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
      choice: { axis: 'vertical' as const }
    }
  };
  const helix = IN_PLACE_TOOL_SPECS['helical-sweep'];

  it('names the value the rise, and keeps pitch × turns as it', () => {
    const rise = helix.values.find((value) => value.id === 'height')!;
    expect(rise.label).toBe('Rise');
    const sizeBy = helix.options!.find((option) => option.id === 'size')!;
    expect(sizeBy.choices.map((choice) => [choice.label, choice.tip])).toEqual([
      [
        'Rise & turns',
        'How far the coil climbs along its axis; the pitch follows'
      ],
      ['Pitch & turns', 'How far one turn climbs; the rise follows']
    ]);
  });

  it('adds the profile’s axial height to the rise for the overall height', () => {
    // 6.25 turns at 5.25 mm rise 32.8125 mm between the wire's centres;
    // the wire stands 1.5 mm past each, so the spring is 35.8125 mm tall.
    const byPitch = {
      options: { size: 'pitch' },
      numbers: { pitch: 5.25, turns: 6.25 }
    };
    expect(helix.summary?.(byPitch, 'mm', slots, { sketchViews })).toBe(
      'Climbs 32.813 mm along its axis · about 35.81 mm overall'
    );
    const byRise = {
      options: {},
      numbers: { height: 32.8125, turns: 6.25 }
    };
    expect(helix.summary?.(byRise, 'mm', slots, { sketchViews })).toBe(
      'Each turn climbs 5.25 mm · about 35.81 mm overall'
    );
    // A pitch running back climbs as far.
    expect(
      helix.summary?.(
        { ...byPitch, numbers: { pitch: -5.25, turns: 6.25 } },
        'mm',
        slots,
        { sketchViews }
      )
    ).toBe('Climbs 32.813 mm along its axis · about 35.81 mm overall');
  });

  it('reads only the regions the profile pick builds', () => {
    const byPitch = {
      options: { size: 'pitch' },
      numbers: { pitch: 5.25, turns: 6.25 }
    };
    const region = (regionFingerprint: number, sourceEntityIds: string[]) => ({
      ...slots,
      profiles: [
        {
          sketchId: 'xz' as SketchId,
          reference: {
            regionFingerprint,
            samplePoint: { x: 12, y: 0 },
            sourceArea: Math.PI * 2.25,
            sourceEntityIds
          },
          regionFingerprint
        }
      ]
    });
    // By its fingerprint, or by its own entities once renumbered.
    for (const pick of [region(7, ['wire']), region(99, ['wire'])]) {
      expect(helix.summary?.(byPitch, 'mm', pick, { sketchViews })).toBe(
        'Climbs 32.813 mm along its axis · about 35.81 mm overall'
      );
    }
    // A pick matching nothing is not read as the whole sketch.
    expect(
      helix.summary?.(byPitch, 'mm', region(99, ['gone']), { sketchViews })
    ).toBe('Climbs 32.813 mm along its axis');
    // A sweep takes exactly one closed profile: where the pick names two
    // (a fingerprint they share, or an entity-wide pick of two glyphs)
    // there is no single coil, and no overall height to read.
    const twice = [
      {
        ...sketchViews[0]!,
        regions: [
          sketchViews[0]!.regions[0]!,
          { ...sketchViews[0]!.regions[1]!, regionFingerprint: 7 }
        ]
      }
    ];
    expect(
      helix.summary?.(byPitch, 'mm', region(7, ['wire']), {
        sketchViews: twice
      })
    ).toBe('Climbs 32.813 mm along its axis');
    const glyphs = [
      {
        ...sketchViews[0]!,
        regions: sketchViews[0]!.regions.map((glyph) => ({
          ...glyph,
          sourceEntityIds: ['text']
        }))
      }
    ];
    expect(
      helix.summary?.(
        byPitch,
        'mm',
        {
          ...slots,
          profiles: [
            {
              sketchId: 'xz' as SketchId,
              reference: { all: true as const, sourceEntityIds: ['text'] },
              regionFingerprint: 7
            }
          ]
        },
        { sketchViews: glyphs }
      )
    ).toBe('Climbs 32.813 mm along its axis');
  });

  it('reads the overall height to four figures in any unit', () => {
    // A Ø1 mm wire 10 mm out, in a metre document: one turn at 2 mm.
    const metres = [
      {
        sketchId: 'xz' as SketchId,
        basis: XZ,
        regions: [
          {
            regionFingerprint: 7,
            outer: circle(0.01, 0, 0.0005),
            sourceEntityIds: ['wire']
          }
        ]
      }
    ];
    expect(
      helix.summary?.(
        { options: { size: 'pitch' }, numbers: { pitch: 0.002, turns: 1 } },
        'm',
        slots,
        { sketchViews: metres }
      )
    ).toBe('Climbs 0.002 m along its axis · about 0.003 m overall');
  });

  it('says only the rise where the profile or the build does not read', () => {
    const byPitch = {
      options: { size: 'pitch' },
      numbers: { pitch: 5.25, turns: 6.25 }
    };
    // No sketch to read the profile from.
    expect(helix.summary?.(byPitch, 'mm', slots, {})).toBe(
      'Climbs 32.813 mm along its axis'
    );
    // A faceted helix saved before need not stand its profile upright.
    expect(
      helix.summary?.(byPitch, 'mm', slots, {
        sketchViews,
        saved: { featureKind: 'helical-sweep' } as never
      })
    ).toBe('Climbs 32.813 mm along its axis');
  });
});
