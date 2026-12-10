import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addSketchFeature,
  addSketchObjects,
  assertDocumentContentSchema,
  createProjectDocument,
  findSketch,
  listFeaturesInOrder,
  normalizeDocument,
  sweepProfile,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import { profileSketch } from './fixtures/swept-elbow';

/**
 * #2841: a sampled sweep's solid depended on the order its path curves were
 * picked in, and on the way each was drawn: the kernel's sampled sweep takes
 * its edges as given. A sweep stored with `pathOrder: 'chained'` (v173)
 * chains them end to end from the end nearer the profile; one stored
 * without it is taken as stored and replays bit-identically.
 *
 * The issue's fixture: a 4 × 2 rectangle on XY at the origin, swept along
 * two joined lines on XZ from Z = 0 to 7 to 20 (sketch y is world Z). In
 * drawing order it is 4 · 2 · 20 = 160; picked the other way round the
 * stored sweep is about 303.03.
 */

const user = toUserId('user_sampled_sweep_path_order');

const rectangle: SketchObjectData = {
  objectKind: 'rectangle',
  width: 4,
  height: 2,
  centerX: 0,
  centerY: 0
};

const line = (
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchObjectData => ({ objectKind: 'line', x1, y1, x2, y2 });

/** Z 0 → 7 → 20, each line drawn upward. */
const TWO_LINES = [line(0, 0, 0, 7), line(0, 7, 0, 20)];
/** The same two lines, each drawn downward. */
const TWO_LINES_DRAWN_DOWN = [line(0, 7, 0, 0), line(0, 20, 0, 7)];

/**
 * A pipe bend: 20 up, a quarter turn of radius 10, 20 across. The arc runs
 * counter-clockwise from (10, 30) to (0, 20), against the path as drawn.
 */
const BEND: SketchObjectData[] = [
  line(0, 0, 0, 20),
  {
    objectKind: 'arc',
    centerX: 10,
    centerY: 20,
    radius: 10,
    startAngleDeg: 90,
    endAngleDeg: 180
  },
  line(10, 30, 30, 30)
];
const BEND_LINES_DRAWN_BACK: SketchObjectData[] = [
  line(0, 20, 0, 0),
  BEND[1]!,
  line(30, 30, 10, 30)
];
const BEND_LENGTH = 40 + 10 * (Math.PI / 2);

/** A 30 × 20 loop of lines through the profile, drawn round. */
const LOOP = [
  line(0, 0, 0, 20),
  line(0, 20, 30, 20),
  line(30, 20, 30, 0),
  line(30, 0, 0, 0)
];

/** The loop with its first side drawn the other way. */
const LOOP_ONE_SIDE_DRAWN_BACK = [line(0, 20, 0, 0), ...LOOP.slice(1)];

/**
 * Three lines through Z = 0 → 7 → 7.00001 → 20, the middle one shorter
 * than a pattern path's join tolerance but far longer than the kernel's.
 */
const SLIVER = [
  line(0, 0, 0, 7),
  line(0, 7, 0, 7.00001),
  line(0, 7.00001, 0, 20)
];
/** The same lines drawn last first. */
const SLIVER_DRAWN_BACKWARDS = [SLIVER[2]!, SLIVER[1]!, SLIVER[0]!];

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

/** The rectangle and a path sketch holding `curves`, in drawing order. */
function fixture(curves: readonly SketchObjectData[]) {
  const start = profileSketch(
    createProjectDocument('Sampled sweep', user),
    rectangle
  );
  const [first, ...rest] = curves;
  const pathSketch = addSketchFeature(start.document, {
    name: 'Path',
    plane: 'XZ',
    offset: 0,
    object: first!
  });
  const document =
    rest.length === 0
      ? pathSketch.document
      : addSketchObjects(pathSketch.document, {
          sketchId: pathSketch.sketchId,
          objects: [...rest]
        }).document;
  return {
    document,
    section: start.section,
    sketchId: pathSketch.sketchId,
    ids: findSketch(document, pathSketch.sketchId)!.objectIds
  };
}

/** A sampled sweep along `curves`, picked in `order`. */
function sampledSweep(
  curves: readonly SketchObjectData[],
  order: readonly number[],
  chained: boolean
) {
  const { document, section, sketchId, ids } = fixture(curves);
  return sweepProfile(document, {
    name: 'Sweep',
    profile: section,
    path: { sketchId, entityIds: order.map((index) => ids[index]!) },
    mode: 'standard',
    ...(chained ? { pathOrder: 'chained' as const } : {})
  });
}

async function built(swept: {
  document: ProjectDocument;
  bodyId: BodyId;
}): Promise<BodyRepresentation> {
  const derived = await adapter.syncDocument(swept.document);
  const body = derived.bodyRepresentations[swept.bodyId];
  if (!body) throw new Error('The sweep built no body.');
  return body;
}

/** The solid as built, to the bit: its mesh, faces and volume. */
function digest(body: BodyRepresentation): string {
  const hash = createHash('sha256');
  hash.update(Buffer.from(body.mesh.vertices.buffer));
  hash.update(Buffer.from(body.mesh.indices.buffer));
  hash.update(`${body.faceCount}:${body.volume}`);
  return hash.digest('hex');
}

/** Every order of `count` indices. */
function orders(count: number): number[][] {
  if (count === 1) return [[0]];
  return orders(count - 1).flatMap((order) =>
    Array.from({ length: count }, (_, at) => [
      ...order.slice(0, at),
      count - 1,
      ...order.slice(at)
    ])
  );
}

describe('sampled sweep path order (#2841)', { timeout: 300_000 }, () => {
  it('sweeps the issue fixture to 160 in either pick order', async () => {
    const forward = await built(sampledSweep(TWO_LINES, [0, 1], true));
    const reverse = await built(sampledSweep(TWO_LINES, [1, 0], true));
    expect(forward.volume).toBeCloseTo(160, 9);
    expect(reverse.volume).toBeCloseTo(160, 9);
    expect(digest(reverse)).toBe(digest(forward));
  });

  it('keeps a sweep stored before the fix exactly as it was built', async () => {
    const legacy = sampledSweep(TWO_LINES, [1, 0], false);
    // Nothing is written, so the stored sweep is the one saved before.
    expect(
      listFeaturesInOrder(legacy.document).at(-1)!.data
    ).not.toHaveProperty('pathOrder');
    const body = await built(legacy);
    // The stored sweep's own geometry, out of order as it was picked: not
    // corrected on load or replay.
    expect(body.volume).toBeCloseTo(303.0303030303, 9);
    expect(body.volume).not.toBeCloseTo(160, 3);
    // Opening it changes nothing either.
    const saved = JSON.parse(
      JSON.stringify(legacy.document)
    ) as ProjectDocument;
    expect(
      listFeaturesInOrder(normalizeDocument(saved)).at(-1)!.data
    ).not.toHaveProperty('pathOrder');
    // A sweep already chained from the profile builds the very edges it
    // always did, so chaining it changes nothing, to the bit.
    const drawn = await built(sampledSweep(TWO_LINES, [0, 1], false));
    const chained = await built(sampledSweep(TWO_LINES, [0, 1], true));
    expect(digest(chained)).toBe(digest(drawn));
  });

  it('corrects a stored sweep once it is edited with the path order', async () => {
    const legacy = sampledSweep(TWO_LINES, [1, 0], false);
    const feature = listFeaturesInOrder(legacy.document).at(-1)!;
    const edited = updateFeature(legacy.document, {
      featureId: feature.featureId,
      data: { pathOrder: 'chained' }
    });
    const body = await built({ document: edited, bodyId: legacy.bodyId });
    expect(body.volume).toBeCloseTo(160, 9);
  });

  it('sweeps a path whose curves are each drawn the other way', async () => {
    const reference = digest(
      await built(sampledSweep(TWO_LINES, [0, 1], true))
    );
    for (const order of orders(2)) {
      const body = await built(sampledSweep(TWO_LINES_DRAWN_DOWN, order, true));
      expect(body.volume).toBeCloseTo(160, 9);
      expect(digest(body)).toBe(reference);
    }
  });

  it('runs a single line from the profile, whichever way it was drawn', async () => {
    const fromProfile = await built(
      sampledSweep([line(0, 0, 0, 20)], [0], true)
    );
    const towardProfile = await built(
      sampledSweep([line(0, 20, 0, 0)], [0], true)
    );
    // The sketch's 20 runs along world −Z from the profile's plane.
    for (const body of [fromProfile, towardProfile]) {
      expect(body.volume).toBeCloseTo(160, 9);
      expect(body.bbox.min.z).toBeCloseTo(-20, 6);
      expect(body.bbox.max.z).toBeCloseTo(0, 6);
    }
    expect(digest(towardProfile)).toBe(digest(fromProfile));
  });

  it('sweeps a three-curve bend the same in every pick order and drawing direction', async () => {
    const reference = await built(sampledSweep(BEND, [0, 1, 2], true));
    // Sampled, so near the exact 4 · 2 · length, not on it.
    expect(
      Math.abs(reference.volume - 8 * BEND_LENGTH) / (8 * BEND_LENGTH)
    ).toBeLessThan(0.005);
    for (const curves of [BEND, BEND_LINES_DRAWN_BACK]) {
      for (const order of orders(3)) {
        expect(digest(await built(sampledSweep(curves, order, true)))).toBe(
          digest(reference)
        );
      }
    }
    // Stored without the path order, the arc drawn against the path sweeps
    // the solid it always did: well off the bend's volume.
    const legacy = await built(sampledSweep(BEND, [0, 1, 2], false));
    expect(legacy.volume).toBeGreaterThan(8 * BEND_LENGTH * 1.3);
  });

  it('sweeps a closed loop the same in any pick order', async () => {
    const reference = digest(
      await built(sampledSweep(LOOP, [0, 1, 2, 3], true))
    );
    for (const order of [
      [2, 3, 0, 1],
      [1, 0, 3, 2],
      [3, 1, 2, 0]
    ]) {
      expect(digest(await built(sampledSweep(LOOP, order, true)))).toBe(
        reference
      );
    }
  });

  it('sweeps a closed loop the same whichever way each side was drawn', async () => {
    const drawn = await built(sampledSweep(LOOP, [0, 1, 2, 3], true));
    const oneBack = await built(
      sampledSweep(LOOP_ONE_SIDE_DRAWN_BACK, [0, 1, 2, 3], true)
    );
    expect(digest(oneBack)).toBe(digest(drawn));
  });

  it('runs a line through the profile the same whichever way it was drawn', async () => {
    const up = await built(sampledSweep([line(0, -10, 0, 10)], [0], true));
    const down = await built(sampledSweep([line(0, 10, 0, -10)], [0], true));
    expect(digest(down)).toBe(digest(up));
  });

  it('chains a curve far shorter than its neighbours, in any pick or drawing order', async () => {
    const drawn = await built(sampledSweep(SLIVER, [0, 1, 2], true));
    expect(drawn.volume).toBeCloseTo(160, 6);
    for (const curves of [SLIVER, SLIVER_DRAWN_BACKWARDS]) {
      for (const order of orders(3)) {
        expect(digest(await built(sampledSweep(curves, order, true)))).toBe(
          digest(drawn)
        );
      }
    }
  });

  it('refuses a path order on an exact sweep, and in a document older than v173', () => {
    const { document, section, sketchId, ids } = fixture(TWO_LINES);
    expect(() =>
      sweepProfile(document, {
        name: 'Sweep',
        profile: section,
        path: { sketchId, entityIds: [...ids] },
        mode: 'standard',
        construction: 'in-place',
        pathOrder: 'chained'
      })
    ).toThrow(/An exact sweep chains its path itself/);
    const chained = sampledSweep(TWO_LINES, [1, 0], true);
    expect(() => assertDocumentContentSchema(chained.document)).not.toThrow();
    expect(() =>
      assertDocumentContentSchema({
        ...chained.document,
        // One below the gate, as a literal: never the constant minus one.
        schemaVersion: 172
      } as unknown as ProjectDocument)
    ).toThrow(/Sampled sweep path orders require project schema v173/);
    // A stored exact sweep carrying one is refused on load too (#2949
    // review), not opened only to refuse its next edit.
    const exact = sweepProfile(document, {
      name: 'Exact',
      profile: section,
      path: { sketchId, entityIds: [...ids] },
      mode: 'standard',
      construction: 'in-place'
    });
    const exactNode = listFeaturesInOrder(exact.document).at(-1)!;
    expect(() =>
      assertDocumentContentSchema({
        ...exact.document,
        nodes: {
          ...exact.document.nodes,
          [exactNode.id]: {
            ...exactNode,
            data: { ...exactNode.data, pathOrder: 'chained' }
          }
        }
      } as unknown as ProjectDocument)
    ).toThrow(/An exact sweep chains its path itself/);
    // Created or patched in place, the gate holds as it does on load.
    const older = {
      ...document,
      schemaVersion: 172
    } as unknown as ProjectDocument;
    const input = {
      name: 'Sweep',
      profile: section,
      path: { sketchId, entityIds: [...ids] },
      mode: 'standard' as const
    };
    expect(() =>
      sweepProfile(older, { ...input, pathOrder: 'chained' })
    ).toThrow(/Sampled sweep path orders require project schema v173/);
    const legacy = sweepProfile(older, input);
    expect(() =>
      updateFeature(legacy.document, {
        featureId: listFeaturesInOrder(legacy.document).at(-1)!.featureId,
        data: { pathOrder: 'chained' }
      })
    ).toThrow(/Sampled sweep path orders require project schema v173/);
  });
});
