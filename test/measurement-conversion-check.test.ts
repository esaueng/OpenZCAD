import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createBodyFeatureIds,
  createProjectDocument,
  runUnitsConversion
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  prepareUnitsConversion
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DerivedBodyRepresentation,
  type EdgeTopology,
  type ExactDerivedState,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import {
  applyKeptMeasurementCheck,
  checkKeptMeasurementsAcrossConversion,
  lostKeptMeasurementsSentence
} from '../apps/web/src/lib/measurementConversionCheck';
import {
  createDistanceMeasurement,
  createEntityDistanceMeasurement,
  createSmartMeasurement,
  measurementTargetFromSelection,
  refreshMeasurements,
  type Measurement
} from '../apps/web/src/lib/measurements';

/**
 * #2361: kept Measure rows on a Boolean result, checked by the stored-unit
 * conversion's preflight across the same two builds it verifies.
 *
 * A block split in two and its halves united again has hash-only faces and
 * edges (ADR-011 fingerprints of quantized document-unit geometry), so mm →
 * in gives every one a new identity. The workbench re-attached a row only
 * from the old-unit bodies it still held; with none (a reopened project, a
 * conversion before those bodies were seen) all three cross-body rows came
 * back Unresolved, `not-found`, and the preflight never said so.
 */

const USER = toUserId('user_measure_convert');
const INCH = 25.4;

function live(derived: ExactDerivedState): DerivedBodyRepresentation[] {
  return Object.values(derived.bodyRepresentations).filter(
    (body) => !body.consumed
  );
}

/**
 * A 4 × 6 × 2 mm block, split at x = 2 and united again, beside an 11 mm
 * tall, radius-2.5 mm cylinder standing clear of it.
 */
function booleanProject(): {
  document: ProjectDocument;
  unionId: BodyId;
  postId: BodyId;
} {
  const manager = new CommandManager(
    createProjectDocument('Boolean measurements', USER, 'mm'),
    USER
  );
  const block = createBodyFeatureIds();
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 6, depth: 2 },
      ids: block
    })
  );
  manager.execute(
    commandFactories.splitBody({
      name: 'Split',
      targetBodyId: block.bodyId,
      plane: { origin: { x: 2, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
    })
  );
  const halves = manager.document.bodyOrder.slice(-2);
  const union = createBodyFeatureIds();
  manager.execute(
    commandFactories.booleanBodies({
      name: 'Unite',
      operation: 'union',
      targetBodyIds: halves,
      ids: union
    })
  );
  const post = createBodyFeatureIds();
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Post',
      primitiveKind: 'cylinder',
      dimensions: { radius: 2.5, height: 11 },
      ids: post
    })
  );
  return {
    document: manager.document,
    unionId: union.bodyId,
    postId: post.bodyId
  };
}

function pick(
  body: DerivedBodyRepresentation,
  entry: FaceTopology | EdgeTopology,
  kind: 'face' | 'edge'
) {
  return measurementTargetFromSelection(
    body,
    {
      bodyId: body.bodyId,
      kind,
      topologyId: entry.topologyId,
      hash: entry.hash,
      ...(entry.reference ? { reference: entry.reference } : {})
    },
    undefined,
    'distance'
  )!;
}

/** A kept face pair, a snapped edge-midpoint distance and a maximum. */
function keptRows(
  bodies: readonly DerivedBodyRepresentation[],
  unionId: BodyId,
  postId: BodyId,
  revision: number
): Measurement[] {
  const union = bodies.find((body) => body.bodyId === unionId)!;
  const post = bodies.find((body) => body.bodyId === postId)!;
  const cap = post.topology!.faces.find(
    (face) =>
      face.geometry?.surfaceType === 'plane' && face.geometry.normal?.z === 1
  )!;
  const top = union.topology!.faces.find(
    (face) => face.geometry?.normal?.z === 1
  )!;
  const rim = post.topology!.edges.find(
    (edge) => edge.curve?.type === 'CIRCLE'
  )!;
  const edge = union.topology!.edges[0]!;
  const unionEdge = pick(union, edge, 'edge');
  expect(unionEdge.semantic).toBe('edge-midpoint');
  return [
    createEntityDistanceMeasurement(
      'parallel',
      bodies,
      pick(post, cap, 'face'),
      pick(union, top, 'face'),
      revision,
      'mm'
    ) as Measurement,
    createDistanceMeasurement(
      pick(post, rim, 'edge'),
      unionEdge,
      revision,
      'mm'
    )!,
    createEntityDistanceMeasurement(
      'maximum',
      bodies,
      pick(post, rim, 'edge'),
      unionEdge,
      revision,
      'mm'
    ) as Measurement
  ];
}

describe(
  'kept rows on a Boolean result, checked by the conversion',
  { timeout: 300_000 },
  () => {
    it('re-attaches a face pair, a snapped edge midpoint and a maximum distance mm → in', async () => {
      const { document, unionId, postId } = booleanProject();
      let builds:
        { source: ExactDerivedState; converted: ExactDerivedState } | undefined;
      const prepared = await prepareUnitsConversion(document, 'inch', {
        actorUserId: USER,
        onVerifiedBuilds: (source, converted) => {
          builds = { source, converted };
        }
      });
      expect(prepared.ok).toBe(true);
      expect(builds).toBeDefined();
      const sourceBodies = live(builds!.source);
      const union = sourceBodies.find((body) => body.bodyId === unionId)!;
      // The premise: the Boolean result is named by hash alone.
      expect(union.topology!.faces.every((face) => !face.reference)).toBe(true);

      const rows = keptRows(sourceBodies, unionId, postId, document.version);
      expect(rows.map((row) => [row.kind, row.status])).toEqual([
        ['parallel-distance', 'current'],
        ['distance', 'current'],
        ['max-distance', 'current']
      ]);
      const mm = rows.map((row) => row.result.value);

      const check = checkKeptMeasurementsAcrossConversion(
        document.projectId,
        rows,
        { unit: 'mm', bodies: sourceBodies, revision: document.version },
        {
          unit: 'inch',
          bodies: Object.values(builds!.converted.bodyRepresentations),
          revision: document.version
        }
      );
      expect(check.lost).toEqual([]);
      expect(lostKeptMeasurementsSentence(check)).toBe('');
      for (const [index, { after }] of check.rows.entries()) {
        expect(after.status, after.kind).toBe('current');
        expect(after.sourceUnit).toBe('inch');
        expect(after.result.value).toBeCloseTo(mm[index]! / INCH, 9);
      }

      // The conversion applied: the workspace builds the converted document
      // and refreshes with no old-unit bodies (a reopened project). Without
      // the check, every cross-body row came back `not-found`.
      const converted = runUnitsConversion(
        document,
        prepared.ok ? prepared.payload : (undefined as never)
      );
      expect(converted.ok).toBe(true);
      const adapter = await createExactKernelAdapter();
      let inch: DerivedBodyRepresentation[];
      try {
        inch = live(
          await adapter.syncDocument(
            converted.ok ? converted.document : document
          )
        );
      } finally {
        adapter.dispose();
      }
      const unchecked = refreshMeasurements(rows, inch, document.version + 1, {
        force: true,
        unit: 'inch'
      });
      expect(unchecked.map((row) => row.status)).toEqual([
        'unresolved',
        'unresolved',
        'unresolved'
      ]);
      const revision = document.version + 1;
      const kept = applyKeptMeasurementCheck(rows, check, 'inch', revision);
      expect(kept.every((row) => row.sourceRevision === revision)).toBe(true);
      const reopened = refreshMeasurements(kept, inch, revision, {
        force: true,
        unit: 'inch'
      });
      for (const [index, row] of reopened.entries()) {
        expect(row.status, row.kind).toBe('current');
        expect(row.sourceUnit).toBe('inch');
        expect(row.result.value).toBeCloseTo(mm[index]! / INCH, 9);
      }

      // Undone before the revision build arrived: the workbench has no
      // inch bodies to match the revision hashes back by, so the installed
      // rows alone would be lost on the original geometry.
      expect(
        refreshMeasurements(kept, sourceBodies, revision + 1, {
          force: true,
          unit: 'mm'
        }).map((row) => row.status)
      ).toEqual(['unresolved', 'unresolved', 'unresolved']);
      const undone = applyKeptMeasurementCheck(kept, check, 'mm', revision + 1);
      expect(undone).toEqual(rows);
      expect(
        refreshMeasurements(undone, sourceBodies, revision + 1, {
          force: true,
          unit: 'mm'
        }).map((row) => row.status)
      ).toEqual(['current', 'current', 'current']);
    });
  }
);

describe('the conversion check of kept rows', () => {
  const BODY = 'body-check' as BodyId;

  /** A box's top face in a document whose unit is `scale` millimetres. */
  function topFace(scale: number, hash: number): FaceTopology {
    const [x, y, z] = [20 * scale, 10 * scale, 5 * scale];
    return {
      topologyId: `face:${hash}`,
      hash,
      triangleStart: 0,
      triangleCount: 2,
      geometry: {
        surfaceType: 'plane',
        area: x * y,
        center: { x: x / 2, y: y / 2, z },
        centroid: { x: x / 2, y: y / 2, z },
        centroidProvenance: 'exact',
        normal: { x: 0, y: 0, z: 1 }
      }
    };
  }

  function body(scale: number, faces: FaceTopology[]): BodyRepresentation {
    const [x, y, z] = [20 * scale, 10 * scale, 5 * scale];
    return {
      bodyId: BODY,
      name: 'Box',
      source: 'primitive',
      mesh: {
        kind: 'mesh',
        vertices: Float32Array.from([]),
        indices: Uint32Array.from([])
      },
      faceCount: faces.length,
      color: '#fff',
      exportableStep: true,
      consumed: false,
      volume: x * y * z,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x, y, z } },
      topology: { faces, edges: [] }
    };
  }

  const source = body(1, [topFace(1, 21)]);
  const keptArea = () => {
    const row = createSmartMeasurement(
      source,
      { bodyId: BODY, kind: 'face', topologyId: 'face:21', hash: 21 },
      undefined,
      1,
      'mm'
    )!;
    return { ...row, label: 'Top area' };
  };

  it('lists a row the converted model cannot carry, before converting', () => {
    // Two converted faces both fit the scaled top: never chosen between.
    const converted = body(1 / INCH, [
      topFace(1 / INCH, 901),
      topFace(1 / INCH, 902)
    ]);
    const row = keptArea();
    expect(row.status).toBe('current');
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      { unit: 'inch', bodies: [converted], revision: 1 }
    );
    expect(check.lost).toEqual([{ id: row.id, label: 'Top area' }]);
    expect(check.rows[0]!.after.status).toBe('unresolved');
    expect(lostKeptMeasurementsSentence(check)).toBe(
      ' The kept measurement “Top area” could not be re-attached and shows Unresolved; measure it again.'
    );
    // A lost row is left to the workbench as it was kept.
    expect(applyKeptMeasurementCheck([row], check, 'inch', 2)[0]).toBe(row);
  });

  it('does not blame the conversion for a row already unresolved', () => {
    const row = keptArea();
    const elsewhere = body(1, [topFace(1, 77)]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [elsewhere], revision: 2 },
      {
        unit: 'inch',
        bodies: [body(1 / INCH, [topFace(1 / INCH, 903)])],
        revision: 2
      }
    );
    expect(check.lost).toEqual([]);
  });

  it('keeps a re-attached row only while it names what was checked', () => {
    const row = keptArea();
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      {
        unit: 'inch',
        bodies: [body(1 / INCH, [topFace(1 / INCH, 904)])],
        revision: 1
      }
    );
    expect(check.lost).toEqual([]);
    const [attached] = applyKeptMeasurementCheck([row], check, 'inch', 2);
    expect(attached!.sourceUnit).toBe('inch');
    expect(attached!.sourceRevision).toBe(2);
    expect(attached!.targets[0]!.hash).toBe(904);
    expect(attached!.result.value).toBeCloseTo(200 / INCH ** 2, 12);

    // A later revision of the same row in either unit still swaps.
    const remeasured = { ...attached!, sourceRevision: 5 };
    expect(applyKeptMeasurementCheck([remeasured], check, 'mm', 6)).toEqual([
      row
    ]);
    // Another unit than the conversion's two changes nothing.
    const list = [row];
    expect(applyKeptMeasurementCheck(list, check, 'cm', 2)).toBe(list);

    // A refresh since (status, reading, annotation) does not block the
    // undo, and the label the user gave the row since is kept.
    const refreshed = {
      ...attached!,
      status: 'unresolved' as const,
      reason: 'not-found' as const,
      result: { ...attached!.result, value: 0 },
      annotation: undefined,
      label: 'Renamed in inches',
      checkedRevision: 7
    };
    expect(applyKeptMeasurementCheck([refreshed], check, 'mm', 8)).toEqual([
      { ...row, label: 'Renamed in inches' }
    ]);

    const renamed = { ...row, label: 'Renamed since' };
    expect(
      applyKeptMeasurementCheck([renamed], check, 'inch', 2)[0]
    ).toMatchObject({ label: 'Renamed since', sourceUnit: 'inch' });
    // A row re-picked since names something else: left to the workbench.
    const repicked = [
      {
        ...row,
        targets: [{ ...row.targets[0]!, topologyId: 'face:99', hash: 99 }]
      }
    ];
    expect(applyKeptMeasurementCheck(repicked, check, 'inch', 2)).toBe(
      repicked
    );
  });

  it('undoes two conversions in a row through both checks', () => {
    const row = keptArea();
    const inchBody = body(1 / INCH, [topFace(1 / INCH, 905)]);
    const toInch = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      { unit: 'inch', bodies: [inchBody], revision: 1 }
    );
    const [inInch] = applyKeptMeasurementCheck([row], toInch, 'inch', 2);
    const toCm = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [inInch!],
      { unit: 'inch', bodies: [inchBody], revision: 2 },
      { unit: 'cm', bodies: [body(0.1, [topFace(0.1, 906)])], revision: 2 }
    );
    expect(toCm.lost).toEqual([]);
    // As the workspace applies them: newest first, each a no-op outside
    // its own two units.
    const checks = [toInch, toCm];
    const at = (rows: Measurement[], unit: 'mm' | 'inch' | 'cm', rev: number) =>
      checks.reduceRight(
        (kept, check) => applyKeptMeasurementCheck(kept, check, unit, rev),
        rows
      );
    const inCm = at([inInch!], 'cm', 3);
    expect(inCm[0]!.targets[0]!.hash).toBe(906);
    // Both undone before any build arrives: back to the original identity.
    const undoneOnce = at(inCm, 'inch', 4);
    expect(undoneOnce[0]!.targets[0]!.hash).toBe(905);
    const undoneTwice = at(undoneOnce, 'mm', 5);
    expect(undoneTwice[0]!.targets[0]!.hash).toBe(21);
    expect(undoneTwice[0]!.sourceUnit).toBe('mm');
    // And redone.
    expect(at(at(undoneTwice, 'inch', 6), 'cm', 7)[0]!.targets[0]!.hash).toBe(
      906
    );
  });
});
