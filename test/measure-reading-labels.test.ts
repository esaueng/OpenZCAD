import { describe, expect, it } from 'vitest';
import type {
  BodyId,
  BodyRepresentation,
  EdgeTopology,
  TopologySelection,
  UnitSystem,
  Vector3
} from '@openzcad/shared';
import { parallelDistance } from '../apps/web/src/lib/measureDistances';
import * as api from '../apps/web/src/lib/measurements';
import {
  createEntityDistanceMeasurement,
  createSmartMeasurement,
  measurementTargetFromSelection,
  measurementsToCsv,
  measurementsToText,
  measurementToViewportAnnotation,
  type Measurement
} from '../apps/web/src/lib/measurements';
import {
  measureReadings,
  pickLabel,
  type MeasureReadingsInput,
  type MeasurePick
} from '../apps/web/src/lib/measureReadings';

/**
 * Three Measure readings that named or drew something other than what they
 * measured: a 0 mm radial difference drawn as a span along the axis (#2357),
 * a cap's area named after its rim's centre (#2355), and a target's Ø size
 * printed with no unit over a figure in another unit (#2362).
 */

const BODY_ID = 'body-cylinder' as BodyId;
const p = (x: number, y: number, z: number): Vector3 => ({ x, y, z });
const Z = p(0, 0, 1);

function rim(
  id: string,
  hash: number,
  radius: number,
  z: number
): EdgeTopology {
  const points: number[] = [];
  for (let step = 0; step <= 8; step += 1) {
    const angle = (step / 8) * Math.PI * 2;
    points.push(radius * Math.cos(angle), radius * Math.sin(angle), z);
  }
  return {
    topologyId: id,
    hash,
    length: 2 * Math.PI * radius,
    curve: {
      type: 'CIRCLE',
      circle: { center: p(0, 0, z), axis: Z, radius }
    },
    points
  };
}

/**
 * A cylinder of `radius` and `height` about Z, standing on the origin: two
 * rims, the top cap and the side.
 */
function cylinder(radius = 2.5, height = 9): BodyRepresentation {
  return {
    bodyId: BODY_ID,
    name: 'Lifted cylinder',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([]),
      indices: Uint32Array.from([])
    },
    faceCount: 2,
    color: '#fff',
    exportableStep: true,
    consumed: false,
    volume: Math.PI * radius * radius * height,
    bbox: { min: p(-radius, -radius, 0), max: p(radius, radius, height) },
    topology: {
      edges: [
        rim('edge:bottom', 1, radius, 0),
        rim('edge:top', 2, radius, height)
      ],
      faces: [
        {
          topologyId: 'face:cap',
          hash: 3,
          triangleStart: 0,
          triangleCount: 8,
          geometry: {
            surfaceType: 'plane',
            area: Math.PI * radius * radius,
            areaProvenance: 'exact',
            center: p(radius, 0, height),
            centroid: p(0, 0, height),
            normal: Z
          }
        },
        {
          topologyId: 'face:side',
          hash: 4,
          triangleStart: 8,
          triangleCount: 8,
          geometry: {
            surfaceType: 'cylinder',
            area: 2 * Math.PI * radius * height,
            center: p(0, 0, height / 2),
            radius,
            diameter: radius * 2,
            axisStart: p(0, 0, 0),
            axisEnd: p(0, 0, height)
          }
        }
      ]
    }
  };
}

const select = (
  kind: TopologySelection['kind'],
  topologyId: string,
  hash: number
): TopologySelection => ({ bodyId: BODY_ID, kind, topologyId, hash });

const display = (unit: UnitSystem, precision = 6) => ({
  unit,
  precision,
  radialDisplay: 'diameter' as const
});

function rimTarget(body: BodyRepresentation, id: string, hash: number) {
  return measurementTargetFromSelection(
    body,
    select('edge', id, hash),
    undefined,
    'distance'
  )!;
}

describe('a radial difference is drawn as one (#2357)', () => {
  const circle = (z: number, radius: number) => ({
    type: 'circle' as const,
    center: p(0, 0, z),
    axis: Z,
    radius,
    closed: true
  });

  it('draws concentric rims in one plane square to the axis, at any stations', () => {
    for (const [zA, zB] of [
      [0, 0],
      [0, 9]
    ]) {
      for (const [rA, rB] of [
        [2.5, 2.5],
        [6, 4]
      ]) {
        const answer = parallelDistance(circle(zA!, rA!), circle(zB!, rB!), 20);
        if ('refused' in answer) throw new Error(answer.refused);
        expect(answer.value).toBeCloseTo(Math.abs(rA! - rB!), 12);
        // The drawn span is the figure, and runs along a radius, never the
        // axis: both ends sit at the first rim's station.
        const span = Math.hypot(
          answer.to.x - answer.from.x,
          answer.to.y - answer.from.y,
          answer.to.z - answer.from.z
        );
        expect(span).toBeCloseTo(answer.value, 12);
        expect(answer.from.z).toBe(zA);
        expect(answer.to.z).toBeCloseTo(zA!, 12);
      }
    }
  });

  it('draws no span for two equal rims a cylinder height apart, and labels the reading', () => {
    const body = cylinder();
    const row = createEntityDistanceMeasurement(
      'parallel',
      [body],
      rimTarget(body, 'edge:bottom', 1),
      rimTarget(body, 'edge:top', 2),
      1,
      'mm'
    ) as Measurement;
    expect(row.kind).toBe('parallel-distance');
    expect(row.result.value).toBe(0);
    expect(row.annotation?.segments).toEqual([]);
    const drawn = measurementToViewportAnnotation(row, display('mm'), false, [
      body
    ]);
    expect(drawn).toMatchObject({
      graphic: 'span',
      segments: [],
      label: 'Δr 0.000000 mm'
    });
  });

  it('draws equal rims on nearly parallel far-apart axes as no span', () => {
    // Review of #2990: both axes pass as parallel and concentric, so
    // re-projecting onto the second axis 1e5 mm away shifted an end by
    // 5e-5 mm and drew a span beside a "Δr 0" pill.
    const tilt = 5e-10;
    const answer = parallelDistance(
      circle(0, 2.5),
      {
        type: 'circle',
        center: p(0, 0, 100_000),
        axis: { x: Math.sin(tilt), y: 0, z: Math.cos(tilt) },
        radius: 2.5,
        closed: true
      },
      200_000
    );
    if ('refused' in answer) throw new Error(answer.refused);
    expect(answer.value).toBe(0);
    expect(answer.to).toEqual(answer.from);
  });

  it('still draws a tiny radial step on a long body', () => {
    // Review of #2990: a cutoff scaled by the body dropped a real 5e-6 mm
    // span on a 10 m part.
    const body = cylinder(2.5, 10_000);
    body.topology!.edges[1] = rim('edge:top', 2, 2.500005, 10_000);
    const row = createEntityDistanceMeasurement(
      'parallel',
      [body],
      rimTarget(body, 'edge:bottom', 1),
      rimTarget(body, 'edge:top', 2),
      1,
      'mm'
    ) as Measurement;
    expect(row.result.value).toBeCloseTo(5e-6, 12);
    expect(row.annotation?.segments).toHaveLength(1);
  });

  it('still draws a tiny radial step far from the origin', () => {
    // Re-check of #2990: a cutoff scaled by the coordinates dropped the
    // same 5e-6 mm step once the part sat at z = 1e10 mm.
    const body = cylinder(2.5, 9);
    const far = 1e10;
    body.bbox = { min: p(-2.5, -2.5, far), max: p(2.5, 2.5, far + 9) };
    body.topology!.edges[0] = rim('edge:bottom', 1, 2.5, far);
    body.topology!.edges[1] = rim('edge:top', 2, 2.500005, far + 9);
    const row = createEntityDistanceMeasurement(
      'parallel',
      [body],
      rimTarget(body, 'edge:bottom', 1),
      rimTarget(body, 'edge:top', 2),
      1,
      'mm'
    ) as Measurement;
    expect(row.result.value).toBeCloseTo(5e-6, 12);
    expect(row.annotation?.segments).toHaveLength(1);
  });

  it('keeps the radial qualifier in the CSV', () => {
    const body = cylinder();
    const row = createEntityDistanceMeasurement(
      'parallel',
      [body],
      rimTarget(body, 'edge:bottom', 1),
      rimTarget(body, 'edge:top', 2),
      1,
      'mm'
    ) as Measurement;
    const [header, line] = measurementsToCsv([row], display('mm')).split('\n');
    expect(header!.split(',').at(-1)).toBe('secondary_label');
    expect(line!.startsWith('parallel-distance,')).toBe(true);
    expect(line!.endsWith(',"Parallel distance, radial difference"')).toBe(
      true
    );
  });
});

describe('a cap picked by its rim centre is named for its reading (#2355)', () => {
  const input = (body: BodyRepresentation): MeasureReadingsInput => ({
    bodies: { [BODY_ID]: body },
    viewerBodies: [body] as MeasureReadingsInput['viewerBodies'],
    revision: 1,
    units: 'mm',
    pointKind: 'auto'
  });
  const capByCenter: MeasurePick = {
    selection: select('face', 'face:cap', 3),
    point: p(0, 0, 9),
    snap: {
      kind: 'center',
      source: { edgeTopologyId: 'edge:top', edgeHash: 2, role: 'center' }
    }
  };

  it('names the planar face its area is read from, and the point it snapped to', () => {
    const body = cylinder();
    const readings = measureReadings(api, input(body), {
      first: capByCenter,
      second: null,
      edgeRun: []
    });
    expect(readings.readings[0]?.measurement.kind).toBe('face-area');
    expect(readings.readings[0]?.measurement.label).toBe(
      'Lifted cylinder · Top face'
    );
    expect(pickLabel(api, input(body), capByCenter)).toBe(
      'Lifted cylinder · Top face, at Circular edge Ø5 mm center'
    );
  });

  it('still measures a second pick from the snapped centre', () => {
    const body = cylinder();
    const other: MeasurePick = {
      selection: select('edge', 'edge:bottom', 1),
      point: p(0, 0, 0),
      snap: {
        kind: 'center',
        source: { edgeTopologyId: 'edge:bottom', edgeHash: 1, role: 'center' }
      }
    };
    const { readings } = measureReadings(api, input(body), {
      first: capByCenter,
      second: other,
      edgeRun: []
    });
    const distance = readings.find((reading) => reading.kind === 'distance');
    expect(distance?.measurement.result.value).toBeCloseTo(9, 12);
    expect(distance?.measurement.targets[0]).toMatchObject({
      semantic: 'circle-center',
      topologyId: 'edge:top',
      label: 'Lifted cylinder · Circular edge Ø5 mm center'
    });
  });

  it('keeps a snap on the clicked edge itself named as that point', () => {
    const body = cylinder();
    const rimByCenter: MeasurePick = {
      selection: select('edge', 'edge:top', 2),
      point: p(0, 0, 9),
      snap: {
        kind: 'center',
        source: { edgeTopologyId: 'edge:top', edgeHash: 2, role: 'center' }
      }
    };
    expect(pickLabel(api, input(body), rimByCenter)).toBe(
      'Lifted cylinder · Circular edge Ø5 mm center'
    );
  });
});

describe('target names state the unit of their size (#2362)', () => {
  const side = select('face', 'face:side', 4);

  it('names a millimetre cylinder in mm when the figure is shown in inches', () => {
    const body = cylinder(2.5);
    const row = createSmartMeasurement(body, side, undefined, 1, 'mm')!;
    expect(row.label).toBe('Lifted cylinder · Cylindrical face Ø5 mm');
    expect(row.targets[0]!.label).toBe(
      'Lifted cylinder · Cylindrical face Ø5 mm center'
    );
    const text = measurementsToText([row], display('inch'));
    expect(text).toContain(
      'Lifted cylinder · Cylindrical face Ø5 mm\tØ 0.196850 in'
    );
    const [header, line] = measurementsToCsv([row], display('inch')).split(
      '\n'
    );
    const cells = line!.split(',');
    expect(cells[header!.split(',').indexOf('target_a')]).toBe(
      'Lifted cylinder · Cylindrical face Ø5 mm center'
    );
  });

  it('names an inch cylinder in inches when the figure is shown in mm', () => {
    const body = cylinder(2.5 / 25.4);
    const row = createSmartMeasurement(body, side, undefined, 1, 'inch')!;
    expect(row.label).toBe('Lifted cylinder · Cylindrical face Ø0.197 in');
    const text = measurementsToText([row], display('mm'));
    expect(text).toContain(
      'Lifted cylinder · Cylindrical face Ø0.197 in\tØ 5.000000 mm'
    );
  });

  it('states the unit once, and leaves a body named like a size alone', () => {
    const body = { ...cylinder(), name: 'R2' };
    const target = measurementTargetFromSelection(
      body,
      select('edge', 'edge:top', 2),
      undefined,
      'distance'
    )!;
    const stated = api.targetLabelWithUnit(target, 'mm');
    expect(stated.label).toBe('R2 · Circular edge Ø5 mm center');
    expect(api.targetLabelWithUnit(stated, 'mm')).toBe(stated);
  });
});
