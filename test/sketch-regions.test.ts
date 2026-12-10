import { describe, expect, it } from 'vitest';
import {
  computeSketchProfileAnalysis,
  computeSketchRegions,
  mergeAdjacentProfiles,
  profileContainsPoint,
  regionAtPoint,
  type SketchRegionObject
} from '@openzcad/geometry';
import type { ParamValue } from '@openzcad/shared';
import { mergeEndpointNodes } from '../packages/geometry/src/regions';

const resolve = (value: ParamValue): number =>
  typeof value === 'number' ? value : Number(value);

let nextId = 0;
function object(data: SketchRegionObject['data']): SketchRegionObject {
  nextId += 1;
  return { id: `obj_${nextId}`, data };
}

function circle(radius: number, centerX = 0, centerY = 0): SketchRegionObject {
  return object({ objectKind: 'circle', radius, centerX, centerY });
}

function line(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchRegionObject {
  return object({ objectKind: 'line', x1, y1, x2, y2 });
}

function rectangle(
  width: number,
  height: number,
  centerX = 0,
  centerY = 0
): SketchRegionObject {
  return object({ objectKind: 'rectangle', width, height, centerX, centerY });
}

describe('computeSketchRegions', () => {
  it('finds the disk of a single circle', () => {
    const regions = computeSketchRegions([circle(10)], resolve);
    expect(regions).toHaveLength(1);
    const disk = regions[0]!;
    expect(disk.holes).toHaveLength(0);
    expect(disk.area).toBeCloseTo(Math.PI * 100, 0);
    expect(Math.hypot(disk.samplePoint.x, disk.samplePoint.y)).toBeLessThan(10);
  });

  it('detects the ring between concentric circles as a region with a hole', () => {
    const regions = computeSketchRegions([circle(63), circle(40)], resolve);
    expect(regions).toHaveLength(2);
    const [ring, disk] = regions;
    expect(ring!.holes).toHaveLength(1);
    expect(ring!.area).toBeCloseTo(Math.PI * (63 * 63 - 40 * 40), -1);
    expect(disk!.holes).toHaveLength(0);
    expect(disk!.area).toBeCloseTo(Math.PI * 40 * 40, -1);
    // The ring's sample point is between the circles.
    const radius = Math.hypot(ring!.samplePoint.x, ring!.samplePoint.y);
    expect(radius).toBeGreaterThan(40);
    expect(radius).toBeLessThan(63);
  });

  it('discovers every independently selectable cell from two overlapping circles', () => {
    const regions = computeSketchRegions(
      [circle(10, -5, 0), circle(10, 5, 0)],
      resolve
    );
    expect(regions).toHaveLength(3);
    expect(regionAtPoint(regions, { x: -8, y: 0 })?.area).toBeGreaterThan(0);
    expect(regionAtPoint(regions, { x: 0, y: 0 })?.area).toBeGreaterThan(0);
    expect(regionAtPoint(regions, { x: 8, y: 0 })?.area).toBeGreaterThan(0);
    const profileIds = new Set(regions.map((region) => region.profileId));
    expect(profileIds.size).toBe(3);

    const left = regionAtPoint(regions, { x: -8, y: 0 })!;
    const lens = regionAtPoint(regions, { x: 0, y: 0 })!;
    const merged = mergeAdjacentProfiles([left, lens]);
    expect(merged.area).toBeCloseTo(Math.PI * 100, 6);
    expect(merged.holes).toHaveLength(0);
  });

  it('discovers every bounded cell from three overlapping circles', () => {
    const regions = computeSketchRegions(
      [circle(10, -8, 0), circle(10, 0, 0), circle(10, 8, 0)],
      resolve
    );
    expect(regions.length).toBeGreaterThanOrEqual(5);
    expect(new Set(regions.map((region) => region.profileId)).size).toBe(
      regions.length
    );
    expect(regionAtPoint(regions, { x: -12, y: 0 })).not.toBeNull();
    expect(regionAtPoint(regions, { x: 0, y: 0 })).not.toBeNull();
    expect(regionAtPoint(regions, { x: 12, y: 0 })).not.toBeNull();
  });

  it('does not invent a micro-profile at tangent or near-tangent contact', () => {
    const tangent = computeSketchRegions(
      [circle(10, -10, 0), circle(10, 10, 0)],
      resolve
    );
    const tolerance = 1e-5;
    const nearTangent = computeSketchRegions(
      [circle(10, -10 - tolerance / 4, 0), circle(10, 10, 0)],
      resolve,
      tolerance
    );
    expect(tangent).toHaveLength(2);
    expect(nearTangent).toHaveLength(2);
    expect(
      nearTangent.every((profile) => profile.area > tolerance * tolerance)
    ).toBe(true);
  });

  it('keeps multiple disconnected profiles independent', () => {
    const regions = computeSketchRegions(
      [circle(4, -20, 0), rectangle(6, 8, 20, 0)],
      resolve
    );
    expect(regions).toHaveLength(2);
    expect(regionAtPoint(regions, { x: -20, y: 0 })?.area).toBeCloseTo(
      Math.PI * 16,
      6
    );
    expect(regionAtPoint(regions, { x: 20, y: 0 })?.area).toBeCloseTo(48, 6);
  });

  it('keeps the inner disk and annulus as distinct point-testable profiles', () => {
    const regions = computeSketchRegions([circle(20), circle(8)], resolve);
    const disk = regionAtPoint(regions, { x: 0, y: 0 });
    const annulus = regionAtPoint(regions, { x: 12, y: 0 });
    expect(disk).not.toBeNull();
    expect(annulus?.holes).toHaveLength(1);
    expect(profileContainsPoint(annulus!, { x: 0, y: 0 })).toBe(false);
    expect(profileContainsPoint(annulus!, { x: 12, y: 0 })).toBe(true);
  });

  it('splits a disk into two pieces with a chord', () => {
    const regions = computeSketchRegions(
      [circle(10), line(-15, 0, 15, 0)],
      resolve
    );
    expect(regions).toHaveLength(2);
    const [top, bottom] = regions;
    expect(top!.area + bottom!.area).toBeCloseTo(Math.PI * 100, 0);
    expect(top!.area).toBeCloseTo(bottom!.area, 0);
    // Chord along y=0: one piece samples above, the other below.
    const ys = regions.map((region) => Math.sign(region.samplePoint.y)).sort();
    expect(ys).toEqual([-1, 1]);
  });

  it('splits a rectangle with a line into two regions', () => {
    const regions = computeSketchRegions(
      [rectangle(40, 20), line(0, -15, 0, 15)],
      resolve
    );
    expect(regions).toHaveLength(2);
    expect(regions[0]!.area).toBeCloseTo(400, 0);
    expect(regions[1]!.area).toBeCloseTo(400, 0);
  });

  it('does not let construction geometry split or bound profiles', () => {
    const divider = line(0, -15, 0, 15);
    divider.data.construction = true;
    const analysis = computeSketchProfileAnalysis(
      [rectangle(40, 20), divider],
      resolve
    );
    expect(analysis.profiles).toHaveLength(1);
    expect(analysis.profiles[0]!.area).toBeCloseTo(800, 6);
    expect(
      analysis.diagnostics.some(
        (diagnostic) => diagnostic.code === 'construction-excluded'
      )
    ).toBe(true);
  });

  it('handles the reference scene: rectangle, two circles, and a chord', () => {
    // A rectangle around two concentric circles, with a line cutting the
    // inner disk — the crescent + wedge scene from the design reference.
    const regions = computeSketchRegions(
      [rectangle(160, 150), circle(63), circle(40), line(-70, -20, 70, 30)],
      resolve
    );
    // rectangle-minus-outer-circle, ring split in two, inner disk split in two.
    expect(regions.length).toBe(5);
    const total = regions.reduce((sum, region) => sum + region.area, 0);
    expect(total).toBeCloseTo(160 * 150, 0);
    const withHoles = regions.filter((region) => region.holes.length > 0);
    expect(withHoles).toHaveLength(1);
    expect(withHoles[0]!.holes).toHaveLength(1);
  });

  it('ignores open curves that close nothing', () => {
    expect(computeSketchRegions([line(0, 0, 10, 0)], resolve)).toHaveLength(0);
    expect(
      computeSketchRegions([line(0, 0, 10, 0), line(10, 0, 10, 10)], resolve)
    ).toHaveLength(0);
  });

  it('closes a triangle drawn from three chained lines', () => {
    const regions = computeSketchRegions(
      [line(0, 0, 20, 0), line(20, 0, 10, 15), line(10, 15, 0, 0)],
      resolve
    );
    expect(regions).toHaveLength(1);
    expect(regions[0]!.area).toBeCloseTo(150, 0);
  });

  it('keeps fingerprints stable across object order and traversal direction', () => {
    const a = computeSketchRegions([circle(63), circle(40)], resolve);
    const b = computeSketchRegions([circle(40), circle(63)], resolve);
    expect(a.map((region) => region.regionFingerprint).sort()).toEqual(
      b.map((region) => region.regionFingerprint).sort()
    );
  });

  it('keeps profile ids stable for the same entities in a different array order', () => {
    const outer = circle(63);
    const inner = circle(40);
    const forward = computeSketchRegions([outer, inner], resolve);
    const reverse = computeSketchRegions([inner, outer], resolve);
    expect(forward.map((profile) => profile.profileId).sort()).toEqual(
      reverse.map((profile) => profile.profileId).sort()
    );
  });

  it('changes fingerprints when geometry changes', () => {
    const before = computeSketchRegions([circle(10)], resolve);
    const after = computeSketchRegions([circle(11)], resolve);
    expect(before[0]!.regionFingerprint).not.toBe(after[0]!.regionFingerprint);
  });

  it('supports arcs closed by a chord', () => {
    // Half-disc: 180° arc plus its diameter.
    const regions = computeSketchRegions(
      [
        object({
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 10,
          startAngleDeg: 0,
          endAngleDeg: 180
        }),
        line(-10, 0, 10, 0)
      ],
      resolve
    );
    expect(regions).toHaveLength(1);
    expect(regions[0]!.area).toBeCloseTo((Math.PI * 100) / 2, 0);
    expect(regions[0]!.samplePoint.y).toBeGreaterThan(0);
  });

  it('distinguishes complementary arc boundaries in stable fingerprints', () => {
    const short = computeSketchRegions(
      [
        object({
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 10,
          startAngleDeg: 0,
          endAngleDeg: 90
        }),
        line(0, 10, 10, 0)
      ],
      resolve
    );
    const long = computeSketchRegions(
      [
        object({
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 10,
          startAngleDeg: 90,
          endAngleDeg: 360
        }),
        line(0, 10, 10, 0)
      ],
      resolve
    );
    expect(short).toHaveLength(1);
    expect(long).toHaveLength(1);
    expect(short[0]!.regionFingerprint).not.toBe(long[0]!.regionFingerprint);
    expect(short[0]!.profileId).not.toBe(long[0]!.profileId);
  });

  it('distinguishes complementary semicircles and joins them into a disk', () => {
    const upper = object({
      objectKind: 'arc',
      centerX: 0,
      centerY: 0,
      radius: 10,
      startAngleDeg: 0,
      endAngleDeg: 180
    });
    const lower = object({
      objectKind: 'arc',
      centerX: 0,
      centerY: 0,
      radius: 10,
      startAngleDeg: 180,
      endAngleDeg: 360
    });
    const diameter = line(-10, 0, 10, 0);
    const upperProfile = computeSketchRegions([upper, diameter], resolve);
    const lowerProfile = computeSketchRegions([lower, diameter], resolve);
    expect(upperProfile).toHaveLength(1);
    expect(lowerProfile).toHaveLength(1);
    expect(upperProfile[0]!.regionFingerprint).not.toBe(
      lowerProfile[0]!.regionFingerprint
    );
    expect(upperProfile[0]!.profileId).not.toBe(lowerProfile[0]!.profileId);

    const disk = computeSketchRegions([upper, lower], resolve);
    expect(disk).toHaveLength(1);
    expect(disk[0]!.area).toBeCloseTo(Math.PI * 100, 6);
  });

  it('registers a chord crossing a wrapped non-full arc start', () => {
    const endpoint = Math.sqrt(50);
    const regions = computeSketchRegions(
      [
        object({
          objectKind: 'arc',
          centerX: 0,
          centerY: 0,
          radius: 10,
          startAngleDeg: 225,
          endAngleDeg: 315
        }),
        line(-endpoint, -endpoint, endpoint, -endpoint)
      ],
      resolve
    );
    expect(regions).toHaveLength(1);
    expect(regions[0]!.area).toBeCloseTo(50 * (Math.PI / 2 - 1), 1);
  });

  it('nests holes through multiple levels', () => {
    const regions = computeSketchRegions(
      [rectangle(100, 100), circle(30), circle(15)],
      resolve
    );
    // rect-with-circle-hole, ring-with-hole, inner disk.
    expect(regions).toHaveLength(3);
    expect(regions[0]!.holes).toHaveLength(1);
    expect(regions[1]!.holes).toHaveLength(1);
    expect(regions[2]!.holes).toHaveLength(0);
  });

  it('reports a near-tolerance open gap without inventing a profile', () => {
    const gap = 3e-6;
    const analysis = computeSketchProfileAnalysis(
      [
        line(0, 0, 10, 0),
        line(10, 0, 10, 10),
        line(10, 10, 0, 10),
        line(0, 10, 0, gap)
      ],
      resolve
    );
    expect(analysis.profiles).toHaveLength(0);
    expect(
      analysis.diagnostics.some(
        (diagnostic) => diagnostic.code === 'gap-within-tolerance'
      )
    ).toBe(true);
  });

  it('bounds a profile with one copy of a duplicate segment and says so', () => {
    const bottom = line(0, 0, 10, 0);
    const duplicate = line(10, 0, 0, 0);
    const objects = [
      bottom,
      line(10, 0, 10, 10),
      line(10, 10, 0, 10),
      line(0, 10, 0, 0),
      duplicate
    ];
    for (const ordered of [objects, [...objects].reverse()]) {
      const analysis = computeSketchProfileAnalysis(ordered, resolve);
      expect(analysis.profiles).toHaveLength(1);
      expect(analysis.profiles[0]!.area).toBeCloseTo(100, 9);
      // The canonical (smallest) id stands for the doubled edge in any order.
      expect(analysis.profiles[0]!.sourceEntityIds).toContain(bottom.id);
      expect(analysis.profiles[0]!.sourceEntityIds).not.toContain(duplicate.id);
      expect(
        analysis.diagnostics.find(
          (diagnostic) => diagnostic.code === 'duplicate-entity'
        )
      ).toMatchObject({
        severity: 'warning',
        sourceEntityIds: [bottom.id, duplicate.id].sort()
      });
    }
  });

  it('merges partly overlapping collinear segments into one shared edge', () => {
    // Two rectangles drawn line by line: the upper one's bottom edge
    // (0..6 at y = 5) lies along the lower one's top edge (0..10 at y = 5).
    const lowerTop = line(10, 5, 0, 5);
    const upperBottom = line(0, 5, 6, 5);
    const objects = [
      line(0, 0, 10, 0),
      line(10, 0, 10, 5),
      lowerTop,
      line(0, 5, 0, 0),
      upperBottom,
      line(6, 5, 6, 10),
      line(6, 10, 0, 10),
      line(0, 10, 0, 5)
    ];
    const signatures: string[][] = [];
    for (const ordered of [objects, [...objects].reverse()]) {
      const analysis = computeSketchProfileAnalysis(ordered, resolve);
      expect(analysis.profiles.map((profile) => profile.area)).toEqual([
        expect.closeTo(50, 9),
        expect.closeTo(30, 9)
      ]);
      expect(
        analysis.diagnostics.find(
          (diagnostic) => diagnostic.code === 'overlapping-segments'
        )
      ).toMatchObject({
        severity: 'warning',
        sourceEntityIds: [lowerTop.id, upperBottom.id].sort()
      });
      signatures.push(analysis.profiles.map((profile) => profile.profileId));
      // The two cells share the merged stretch, so they union cleanly.
      const merged = mergeAdjacentProfiles(analysis.profiles);
      expect(merged.area).toBeCloseTo(80, 9);
      expect(merged.outer.curves.length).toBeGreaterThanOrEqual(6);
      expect(merged.holes).toHaveLength(0);
    }
    expect(signatures[1]).toEqual(signatures[0]);
  });

  it('judges a near-collinear pair the same way in either object order', () => {
    // A rectangle split at y = 0, and a long line that lies within the
    // 1 µm tolerance of the divider's start but not of its end. Measured
    // from the second segment's start alone, the overlap verdict flipped
    // with object order: three profiles one way, none the other.
    const objects = [
      line(45, -5, 55, -5),
      line(55, -5, 55, 5),
      line(55, 5, 45, 5),
      line(45, 5, 45, -5),
      line(45, 0, 55, 0),
      line(0, -0.0000015, 60, 0.0000015)
    ];
    const forward = computeSketchProfileAnalysis(objects, resolve);
    const reversed = computeSketchProfileAnalysis(
      [...objects].reverse(),
      resolve
    );
    expect(reversed.profiles.map((profile) => profile.profileId)).toEqual(
      forward.profiles.map((profile) => profile.profileId)
    );
    expect(forward.profiles).toHaveLength(3);
    reversed.profiles.forEach((profile, index) => {
      expect(profile.area).toBeCloseTo(forward.profiles[index]!.area, 9);
    });
  });

  it('cuts a short steep crossing once, not as an overlap', () => {
    // 2 µm long at 59° to the divider: both its ends lie within the 1 µm
    // tolerance of the divider's line, but it crosses it rather than lying
    // along it. Read as an overlap it put a 1.1 µm edge into the divider.
    const objects = [
      line(20, -5, 40, -5),
      line(40, -5, 40, 5),
      line(40, 5, 20, 5),
      line(20, 5, 20, -5),
      line(0, 0, 60, 0),
      line(30, -0.0000009, 30.0000011, 0.0000009)
    ];
    for (const ordered of [objects, [...objects].reverse()]) {
      const analysis = computeSketchProfileAnalysis(ordered, resolve);
      expect(
        analysis.diagnostics.map((diagnostic) => diagnostic.code)
      ).not.toContain('overlapping-segments');
      const divider = analysis.profiles.flatMap((profile) =>
        profile.outer.curves.filter(
          (curve) =>
            curve.kind === 'line' &&
            Math.abs(curve.a.y) < 1e-9 &&
            Math.abs(curve.b.y) < 1e-9
        )
      );
      // Each half sees the divider as two pieces split at the crossing.
      expect(divider).toHaveLength(4);
      for (const curve of divider) {
        if (curve.kind !== 'line') continue;
        expect(Math.abs(curve.b.x - curve.a.x)).toBeGreaterThan(9);
      }
    }
  });

  it('closes a profile when a short overlap ends a long segment', () => {
    // The 5 µm overlap is above the 2 µm tolerance of a 20 m sketch but
    // below a 1e-9 parameter step of a 10 m segment.
    const analysis = computeSketchProfileAnalysis(
      [
        line(0, 0, 10000, 0),
        line(9999.999995, 0, 20000, 0),
        line(20000, 0, 20000, 10),
        line(20000, 10, 0, 10),
        line(0, 10, 0, 0)
      ],
      resolve
    );
    expect(
      analysis.diagnostics.some(
        (diagnostic) => diagnostic.code === 'overlapping-segments'
      )
    ).toBe(true);
    expect(analysis.profiles).toHaveLength(1);
    expect(analysis.profiles[0]!.area).toBeCloseTo(200000, 3);
  });

  it('does not call an end inside an overlapping stretch open', () => {
    const analysis = computeSketchProfileAnalysis(
      [
        line(0, 0, 8, 0),
        line(3, 0, 10, 0),
        line(10, 0, 10, 5),
        line(10, 5, 0, 5),
        line(0, 5, 0, 0)
      ],
      resolve
    );
    expect(analysis.profiles.map((profile) => profile.area)).toEqual([
      expect.closeTo(50, 9)
    ]);
    expect(
      analysis.diagnostics.filter(
        (diagnostic) =>
          diagnostic.code === 'open-endpoint' ||
          diagnostic.code === 'gap-within-tolerance'
      )
    ).toEqual([]);
  });

  it('closes a sketch of rectangles stacked on existing lines (Sketch 22)', () => {
    // A reduced copy of a sketch that reported no profile at all: rectangles
    // drawn edge-on-edge over a longer line, a doubled divider drawn both
    // ways, a top edge drawn as one long line and as two short ones (their
    // y differ by float noise), and a doubled diagonal whose longer copy
    // runs past the shape into open space.
    const top = 17.621741059553926;
    const topNoise = 17.621741059553983;
    const mid = 9.996587118667236;
    const objects = [
      line(-16, mid, 5.1375, mid),
      line(-5.1375, mid, 5.1375, mid),
      line(5.1375, mid, 16, mid),
      line(-16, topNoise, 16, topNoise),
      line(5.1375, top, -16, top),
      line(16, top, 5.1375, top),
      line(-16, top, -16, mid),
      line(16, mid, 16, top),
      line(5.1375, mid, 5.1375, top),
      line(5.1375, top, 5.1375, mid),
      line(-5.1375, mid, -16, top),
      line(-16, top, -16 + 1.25 * (-5.1375 + 16), top + 1.25 * (mid - top)),
      // A rectangle below, hanging off the shared line.
      line(-0.04, 6.36, 15.9, 6.36),
      line(15.9, 6.36, 15.9, mid),
      line(15.9, mid, -0.04, mid),
      line(-0.04, mid, -0.04, 6.36)
    ];
    const analysis = computeSketchProfileAnalysis(objects, resolve);
    expect(
      analysis.diagnostics.filter(
        (diagnostic) => diagnostic.severity === 'error'
      )
    ).toEqual([]);
    const total = analysis.profiles.reduce(
      (sum, profile) => sum + profile.area,
      0
    );
    // Everything enclosed: the 32 × (top − mid) band plus the lower
    // rectangle. The diagonal only subdivides it.
    const band = 32 * (top - mid);
    const lower = 15.94 * (mid - 6.36);
    expect(total).toBeCloseTo(band + lower, 6);
    // The lower rectangle is a profile of its own.
    expect(regionAtPoint(analysis.profiles, { x: 8, y: 8 })?.area).toBeCloseTo(
      lower,
      9
    );
  });

  it('rejects a self-intersecting polygon with a focused diagnostic', () => {
    const analysis = computeSketchProfileAnalysis(
      [
        object({
          objectKind: 'polygon',
          sides: 4,
          radius: 10,
          centerX: 0,
          centerY: 0
        })
      ],
      resolve
    );
    expect(analysis.profiles).toHaveLength(1);

    const bowTie = object({
      objectKind: 'rectangle',
      width: 1,
      height: 1,
      centerX: 0,
      centerY: 0
    });
    // A custom polygon is not yet a persisted sketch primitive. Four segments
    // with one shared source model the same invalid single-entity boundary.
    const sourceId = bowTie.id;
    const selfCrossing = [
      { id: sourceId, data: line(-10, -10, 10, 10).data },
      { id: sourceId, data: line(10, 10, -10, 10).data },
      { id: sourceId, data: line(-10, 10, 10, -10).data },
      { id: sourceId, data: line(10, -10, -10, -10).data }
    ];
    const invalid = computeSketchProfileAnalysis(selfCrossing, resolve);
    expect(invalid.profiles).toHaveLength(0);
    expect(
      invalid.diagnostics.some(
        (diagnostic) => diagnostic.code === 'self-intersection'
      )
    ).toBe(true);
  });

  it('carries source ids, centroid, bounds, and positive signed area', () => {
    const source = rectangle(20, 10, 5, -3);
    const profile = computeSketchRegions([source], resolve)[0]!;
    expect(profile.sourceEntityIds).toEqual([source.id]);
    expect(profile.centroid.x).toBeCloseTo(5, 6);
    expect(profile.centroid.y).toBeCloseTo(-3, 6);
    expect(profile.boundingBox).toEqual({
      min: { x: -5, y: -8 },
      max: { x: 15, y: 2 }
    });
    expect(profile.signedArea).toBeCloseTo(200, 6);
    expect(profile.validity).toBe('valid');
  });
});

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
      (rest) => [item, ...rest]
    )
  );
}

/** Profile ids and areas for every listing order of the same objects. */
function profilesInEveryOrder(
  objects: SketchRegionObject[],
  tolerance?: number
): { ids: string[]; areas: number[] }[] {
  return permutations(objects).map((ordered) => {
    const profiles = computeSketchProfileAnalysis(
      ordered,
      resolve,
      tolerance
    ).profiles;
    return {
      ids: profiles.map((profile) => profile.profileId).sort(),
      areas: profiles.map((profile) => profile.area).sort((a, b) => a - b)
    };
  });
}

function expectOneResult(results: { ids: string[]; areas: number[] }[]): {
  ids: string[];
  areas: number[];
} {
  const first = results[0]!;
  for (const result of results) {
    expect(result.ids).toEqual(first.ids);
    expect(result.areas).toHaveLength(first.areas.length);
    result.areas.forEach((area, index) => {
      expect(area).toBeCloseTo(first.areas[index]!, 6);
    });
  }
  return first;
}

describe('endpoint node merging does not depend on object order (#2837)', () => {
  it('splits a rectangle the same way with a sub-tolerance segment at its divider', () => {
    // The issue's first repro: listed one way the divider failed to join the
    // rectangle's left edge (one 200 profile), reversed it joined (two 100s).
    // Now two 100s in every order, as main gave in 480 of the 720.
    const results = profilesInEveryOrder([
      line(20, -5, 40, -5),
      line(40, -5, 40, 5),
      line(40, 5, 20, 5),
      line(20, 5, 20, -5),
      line(0, 0, 60, 0),
      line(19.999998, -0.00000086, 19.9999995, 0.00000026)
    ]);
    const result = expectOneResult(results);
    expect(result.areas).toEqual([
      expect.closeTo(100, 4),
      expect.closeTo(100, 4)
    ]);
  });

  it('settles a crossing exactly one tolerance from a divider end the same way', () => {
    // The issue's second repro: the long line meets the rectangle's left
    // edge 1 µm — exactly the tolerance — above the divider's end there.
    const results = profilesInEveryOrder([
      line(45, -5, 55, -5),
      line(55, -5, 55, 5),
      line(55, 5, 45, 5),
      line(45, 5, 45, -5),
      line(0, 0, 60, 0),
      line(0, -0.000002, 60, 0.000002)
    ]);
    const result = expectOneResult(results);
    // Only the lower half, in every order: the crossing sits at the cutoff,
    // and the upper half and the sliver stay open. Main gave this in 360 of
    // the 720 orders, and three or four profiles in the rest.
    expect(result.areas).toEqual([expect.closeTo(50, 4)]);
  });

  it('closes a corner gap just inside the tolerance and leaves one just outside open', () => {
    const tolerance = 1e-3;
    const square = (gap: number): SketchRegionObject[] => [
      line(0, 0, 10, 0),
      line(10, 0, 10, 10),
      line(10, 10, 0, 10),
      line(0, 10, -gap, 0)
    ];
    const inside = expectOneResult(
      profilesInEveryOrder(square(tolerance * 0.999), tolerance)
    );
    expect(inside.areas).toEqual([expect.closeTo(100, 1)]);
    const outside = expectOneResult(
      profilesInEveryOrder(square(tolerance * 1.001), tolerance)
    );
    expect(outside.areas).toEqual([]);
  });

  it('settles a chain of ends the same way in every order', () => {
    // A is the bottom edge's end, C the left edge's end and B a dangling
    // line's end: A–B and B–C are within the tolerance, A–C (1.6×) is not.
    // First-come merging in object order closed the square only when B came
    // before A and C. In coordinate order C seeds the node, B joins it and A
    // is too far from C, so the square stays open in every order.
    const tolerance = 1e-3;
    const results = profilesInEveryOrder(
      [
        line(10, 0, 0, 0),
        line(10, 10, 10, 0),
        line(0, 10, 10, 10),
        line(0, 10, -1.6 * tolerance, 0),
        line(-5, -5, -0.8 * tolerance, -0.5 * tolerance)
      ],
      tolerance
    );
    const result = expectOneResult(results);
    expect(result.areas).toEqual([]);
  });

  it('keeps a short edge whose ends a stray end lies between', () => {
    // The bottom edge's 1.4 µm first piece has a stray end 0.81 µm from both
    // of its ends. A node wider than the tolerance merged the piece's two
    // ends and dropped it, so the two halves no longer stitched into one
    // wire. Main merged them to 100 in every order; so must every rotation
    // and reflection here, since a coordinate-order rule sees each
    // differently.
    const edges: [number, number, number, number][] = [
      [1.4e-6, 0, 10, 0],
      [0, 0, 1.4e-6, 0],
      [-5, -4e-7, 7e-7, -4e-7],
      [10, 0, 10, 10],
      [10, 10, 0, 10],
      [0, 10, 0, 0],
      [0, 5, 10, 5]
    ];
    const symmetries: ((x: number, y: number) => [number, number])[] = [
      (x, y) => [x, y],
      (x, y) => [y, -x],
      (x, y) => [-x, -y],
      (x, y) => [-y, x],
      (x, y) => [-x, y],
      (x, y) => [x, -y],
      (x, y) => [y, x],
      (x, y) => [-y, -x]
    ];
    const expectMergesToWhole = (objects: SketchRegionObject[]): void => {
      const { profiles } = computeSketchProfileAnalysis(objects, resolve);
      expect(profiles.map((profile) => profile.area)).toEqual([
        expect.closeTo(50, 4),
        expect.closeTo(50, 4)
      ]);
      expect(mergeAdjacentProfiles(profiles).area).toBeCloseTo(100, 4);
    };
    symmetries.forEach((map, symmetry) => {
      const objects = edges.map(([x1, y1, x2, y2]) => {
        const [ax, ay] = map(x1, y1);
        const [bx, by] = map(x2, y2);
        return line(ax, ay, bx, by);
      });
      const orders = permutations(objects);
      expect(orders).toHaveLength(5040);
      // Every order for the original and a quarter turn; a sample of 90
      // spread across the orders for the rest.
      const step = symmetry < 2 ? 1 : 56;
      for (let index = 0; index < orders.length; index += step)
        expectMergesToWhole(orders[index]!);
    });
  }, 120_000);
});

describe('mergeEndpointNodes', () => {
  /**
   * The rule by brute force: visit the points sorted by x then y; each joins
   * the earliest node all of whose members are within tolerance of it, else
   * starts one.
   */
  function bruteForceNodes(
    points: { x: number; y: number }[],
    tolerance: number
  ): number[] {
    const order = points
      .map((_, index) => index)
      .sort(
        (left, right) =>
          points[left]!.x - points[right]!.x ||
          points[left]!.y - points[right]!.y
      );
    const groups: { x: number; y: number }[][] = [];
    const node: number[] = new Array<number>(points.length);
    for (const index of order) {
      const point = points[index]!;
      let found = groups.findIndex((members) =>
        members.every(
          (member) =>
            Math.hypot(member.x - point.x, member.y - point.y) <= tolerance
        )
      );
      if (found === -1) {
        found = groups.length;
        groups.push([]);
      }
      groups[found]!.push(point);
      node[index] = found;
    }
    return node;
  }

  /** Canonical partition: each point's group as the sorted point indices. */
  function partition(ids: number[]): string {
    const groups = new Map<number, number[]>();
    ids.forEach((id, index) => {
      groups.set(id, [...(groups.get(id) ?? []), index]);
    });
    return [...groups.values()]
      .map((group) => group.join(','))
      .sort()
      .join('|');
  }

  it('matches the rule by brute force in any point order', () => {
    let seed = 2837;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const tolerance = 1e-6;
    for (const offset of [0, -3.7, 1234.5]) {
      for (let round = 0; round < 20; round += 1) {
        // Points within a few tolerances of a handful of centres, so chains,
        // near misses and cell boundaries all occur.
        const centres = Array.from({ length: 4 }, () => ({
          x: offset + random() * 8e-6,
          y: offset + random() * 8e-6
        }));
        const points = Array.from({ length: 60 }, () => {
          const centre = centres[Math.floor(random() * centres.length)]!;
          return {
            x: centre.x + (random() - 0.5) * 3e-6,
            y: centre.y + (random() - 0.5) * 3e-6
          };
        });
        points.push({ ...points[0]! }, { ...points[1]! });
        const expected = partition(bruteForceNodes(points, tolerance));
        expect(partition(mergeEndpointNodes(points, tolerance))).toBe(expected);
        // Any order of the same points gives the same nodes.
        const shuffled = points.map((_, index) => index);
        for (let i = shuffled.length - 1; i > 0; i -= 1) {
          const j = Math.floor(random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
        }
        const ids = mergeEndpointNodes(
          shuffled.map((index) => points[index]!),
          tolerance
        );
        const back: number[] = new Array<number>(points.length);
        shuffled.forEach((index, position) => {
          back[index] = ids[position]!;
        });
        expect(partition(back)).toBe(expected);
      }
    }
  });

  it('matches the rule by brute force on dense clusters', () => {
    // Nodes with many members, so the box, hull and member checks all run.
    let seed = 4242;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const tolerance = 1e-6;
    for (const offset of [0, -3.7, 1234.5]) {
      for (const spread of [0.9, 1.5, 3]) {
        const points = Array.from({ length: 800 }, () => ({
          x: offset + random() * spread * tolerance,
          y: offset + random() * spread * tolerance
        }));
        expect(partition(mergeEndpointNodes(points, tolerance))).toBe(
          partition(bruteForceNodes(points, tolerance))
        );
      }
    }
  });

  it('keeps every node within the tolerance across', () => {
    // A chain of steps each 0.6 tolerances long: single linkage would make
    // it one node 6 tolerances wide.
    const tolerance = 1e-3;
    const points = Array.from({ length: 11 }, (_, i) => ({
      x: i * 0.6 * tolerance,
      y: 0
    }));
    const ids = mergeEndpointNodes(points, tolerance);
    expect(ids).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
    // A point within tolerance of a node's seed but not of all its members
    // starts its own node: the ends of a 1.4-tolerance edge stay apart even
    // when a stray point between them comes first.
    const edge = [
      { x: -0.4 * tolerance, y: -0.7 * tolerance },
      { x: 0, y: 0 },
      { x: 0, y: -1.4 * tolerance }
    ];
    const edgeIds = mergeEndpointNodes(edge, tolerance);
    expect(edgeIds[1]).not.toBe(edgeIds[2]);
  });

  it('never merges non-finite points, even exact copies', () => {
    const ids = mergeEndpointNodes(
      [
        { x: Infinity, y: 0 },
        { x: Infinity, y: 0 },
        { x: NaN, y: 0 },
        { x: NaN, y: 0 },
        { x: 1, y: 1 },
        { x: 1, y: 1 }
      ],
      1e-6
    );
    expect(ids).toEqual([0, 1, 2, 3, 4, 4]);
  });

  it('stays linear on a dense cluster of distinct points', () => {
    // 200 × 200 crossings 3 nm apart: all within one 1 µm tolerance. Checking
    // every pair would be 800 million comparisons.
    const points: { x: number; y: number }[] = [];
    for (let i = 0; i < 200; i += 1)
      for (let j = 0; j < 200; j += 1)
        points.push({ x: i * 3e-9, y: j * 3e-9 });
    const stats = { distanceChecks: 0 };
    const ids = mergeEndpointNodes(points, 1e-6, stats);
    expect(new Set(ids).size).toBe(1);
    expect(stats.distanceChecks).toBeGreaterThan(0);
    expect(stats.distanceChecks).toBeLessThan(points.length * 4);
  });

  it('stays near-linear on a dense random cluster wider than tolerance', () => {
    // 40,000 points scattered over a square 1.5 tolerances wide: nodes of
    // thousands of members, most points close to several of them. Checking
    // each candidate node's hull, not every member, keeps it near-linear.
    let seed = 2952;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const tolerance = 1e-6;
    const points = Array.from({ length: 40000 }, () => ({
      x: random() * 1.5 * tolerance,
      y: random() * 1.5 * tolerance
    }));
    const stats = { distanceChecks: 0 };
    const ids = mergeEndpointNodes(points, tolerance, stats);
    expect(new Set(ids).size).toBeGreaterThan(1);
    expect(stats.distanceChecks).toBeLessThan(points.length * 40);
  });

  it('stays linear on two dense clusters just beyond tolerance apart', () => {
    // Each cluster fits within tolerance of its first point; every pair
    // across them is at least 1.06 apart.
    const points: { x: number; y: number }[] = [];
    for (let k = 0; k < 20000; k += 1) {
      const t = -0.1 + (0.2 * k) / 19999;
      points.push({ x: 0.35 + t, y: 0.35 - t }, { x: 1.1 + t, y: 1.1 - t });
    }
    const stats = { distanceChecks: 0 };
    const ids = mergeEndpointNodes(points, 1, stats);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(stats.distanceChecks).toBeLessThan(points.length * 4);
  });

  it('stays linear on dense rows a hair beyond tolerance apart', () => {
    // Every pair across the rows is beyond tolerance by 5e-10 relative.
    // Searching the rows for a linking pair checked all 1,048,576 of them,
    // along an axis or a diagonal.
    const tolerance = 1e-6;
    const gap = tolerance * (1 + 5e-10);
    for (const [ux, uy] of [
      [0, 1],
      [Math.SQRT1_2, Math.SQRT1_2]
    ] as const) {
      const points: { x: number; y: number }[] = [];
      for (let i = 0; i < 1024; i += 1) {
        const s = 0.1 * tolerance + (i / 1024) * 1e-5 * tolerance;
        points.push(
          { x: s * uy, y: -s * ux },
          { x: s * uy + gap * ux, y: -s * ux + gap * uy }
        );
      }
      const stats = { distanceChecks: 0 };
      const ids = mergeEndpointNodes(points, tolerance, stats);
      expect(partition(ids)).toBe(
        partition(bruteForceNodes(points, tolerance))
      );
      expect(new Set(ids).size).toBe(2);
      expect(stats.distanceChecks).toBeLessThan(points.length * 4);
    }
  });
});

describe('regionAtPoint', () => {
  it('picks the smallest region containing the point', () => {
    const regions = computeSketchRegions([circle(63), circle(40)], resolve);
    const inner = regionAtPoint(regions, { x: 0, y: 0 });
    expect(inner?.holes).toHaveLength(0);
    const ring = regionAtPoint(regions, { x: 50, y: 0 });
    expect(ring?.holes).toHaveLength(1);
    expect(regionAtPoint(regions, { x: 100, y: 100 })).toBeNull();
  });
});
