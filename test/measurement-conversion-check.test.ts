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
  keptMeasurementsChecked,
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
      // That refresh re-attached each cylinder target (named by lineage)
      // but not the Boolean's: every row now names faces or edges in two
      // units. The check still finishes each of them (#2999).
      for (const row of unchecked)
        expect(
          new Set(
            row.targets.map((target) => target.identityUnit ?? row.sourceUnit)
          )
        ).toEqual(new Set(['inch', 'mm']));
      const finished = applyKeptMeasurementCheck(
        unchecked,
        check,
        'inch',
        revision,
        inch
      );
      for (const [index, row] of finished.entries()) {
        expect(row.status, row.kind).toBe('current');
        expect(row.result.value).toBeCloseTo(mm[index]! / INCH, 9);
      }
      const kept = applyKeptMeasurementCheck(
        rows,
        check,
        'inch',
        revision,
        inch
      );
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

      // Installed on the first refresh against the inch bodies, which the
      // workbench then holds: undoing the conversion re-attaches each row
      // back from them onto the original Boolean faces and edges.
      const undone = refreshMeasurements(reopened, sourceBodies, revision + 1, {
        force: true,
        unit: 'mm',
        previous: [{ unit: 'inch', bodies: inch }]
      });
      for (const [index, row] of undone.entries()) {
        expect(row.status, row.kind).toBe('current');
        expect(row.sourceUnit).toBe('mm');
        expect(row.result.value).toBeCloseTo(mm[index]!, 9);
      }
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
    expect(
      applyKeptMeasurementCheck([row], check, 'inch', 2, [converted])[0]
    ).toBe(row);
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
    const inchBody = body(1 / INCH, [topFace(1 / INCH, 904)]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      { unit: 'inch', bodies: [inchBody], revision: 1 }
    );
    expect(check.lost).toEqual([]);
    const [attached] = applyKeptMeasurementCheck([row], check, 'inch', 2, [
      inchBody
    ]);
    expect(attached!.sourceUnit).toBe('inch');
    expect(attached!.sourceRevision).toBe(2);
    expect(attached!.targets[0]!.hash).toBe(904);
    expect(attached!.result.value).toBeCloseTo(200 / INCH ** 2, 12);
    // A generated title follows the reading into the new unit.
    expect(attached!.label).toBe(check.rows[0]!.after.label);

    // A refresh since that only rewrote status or revision still installs.
    const refreshed = {
      ...row,
      status: 'stale' as const,
      checkedRevision: 3,
      annotation: undefined
    };
    expect(
      applyKeptMeasurementCheck([refreshed], check, 'inch', 4, [inchBody])[0]
    ).toMatchObject({
      sourceUnit: 'inch',
      status: 'current',
      sourceRevision: 4
    });

    // What the user set since is kept: a title they gave it, a note, hiding.
    const edited = {
      ...row,
      label: 'Lid',
      renamed: true,
      note: 'check',
      visible: false
    };
    expect(
      applyKeptMeasurementCheck([edited], check, 'inch', 2, [inchBody])[0]
    ).toMatchObject({
      label: 'Lid',
      renamed: true,
      note: 'check',
      visible: false,
      sourceUnit: 'inch'
    });

    // A row re-picked since names something else: left to the workbench.
    const repicked = [
      {
        ...row,
        targets: [{ ...row.targets[0]!, topologyId: 'face:99', hash: 99 }]
      }
    ];
    expect(
      applyKeptMeasurementCheck(repicked, check, 'inch', 2, [inchBody])
    ).toBe(repicked);
    // A row already in the new unit (installed, or re-attached by the
    // workbench) is not installed again.
    const list = [attached!];
    expect(applyKeptMeasurementCheck(list, check, 'inch', 5, [inchBody])).toBe(
      list
    );

    // The converted face edited away before the converted bodies arrived
    // (a suppressed Boolean): the row keeps the identity it was kept with,
    // which an undo resolves again, rather than a reading for a face that
    // is not there.
    const kept = [row];
    expect(
      applyKeptMeasurementCheck(kept, check, 'inch', 2, [body(1 / INCH, [])])
    ).toBe(kept);
    expect(applyKeptMeasurementCheck(kept, check, 'inch', 2, [])).toBe(kept);

    // A face edited before the converted bodies arrived, keeping its
    // fingerprint (#2999): the reading installed is the edited face's, not
    // the one the check took on the build before the edit.
    const resized = topFace(1 / INCH, 904);
    const [reread] = applyKeptMeasurementCheck(kept, check, 'inch', 6, [
      body(1 / INCH, [
        {
          ...resized,
          geometry: { ...resized.geometry!, area: 150 / INCH ** 2 }
        }
      ])
    ]);
    expect(reread).toMatchObject({
      status: 'current',
      sourceRevision: 6
    });
    expect(reread!.result.value).toBeCloseTo(150 / INCH ** 2, 12);

    // A row a refresh in inches already rescaled (the face absent then,
    // #2999) still names what was checked, and installs once it is back.
    const [rescaled] = refreshMeasurements(kept, [body(1 / INCH, [])], 3, {
      force: true,
      unit: 'inch'
    });
    expect(rescaled).toMatchObject({
      status: 'unresolved',
      sourceUnit: 'inch'
    });
    const [returned] = applyKeptMeasurementCheck(
      [rescaled!],
      check,
      'inch',
      4,
      [inchBody]
    );
    expect(returned).toMatchObject({ status: 'current', sourceRevision: 4 });
    expect(returned!.targets[0]!.hash).toBe(904);

    // Two converted faces sharing the checked fingerprint: the row would be
    // ambiguous there, so it keeps the identity a restored checkpoint
    // resolves it by.
    expect(
      applyKeptMeasurementCheck(kept, check, 'inch', 2, [
        body(1 / INCH, [topFace(1 / INCH, 904), topFace(1 / INCH, 904)])
      ])
    ).toBe(kept);
  });

  it('binds the commit to the rows the check read (#2999)', () => {
    const row = keptArea();
    // The source build names the face by another fingerprint (a face named
    // by lineage, resized): the workbench's refresh renames it the same way.
    const renamed = body(1, [{ ...topFace(1, 22), topologyId: 'face:21' }]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [renamed], revision: 1 },
      {
        unit: 'inch',
        bodies: [body(1 / INCH, [topFace(1 / INCH, 904)])],
        revision: 1
      }
    );
    const [refreshed] = refreshMeasurements([row], [renamed], 1, {
      force: true,
      unit: 'mm'
    });
    expect(refreshed!.targets[0]!.hash).toBe(22);
    expect(keptMeasurementsChecked([row], check, [refreshed!])).toBe(true);
    expect(keptMeasurementsChecked([row], check, [])).toBe(true);
    expect(
      keptMeasurementsChecked([row], check, [{ ...row, label: 'Lid' }])
    ).toBe(true);
    // A row the check never read, or one naming another face.
    expect(
      keptMeasurementsChecked([row], check, [row, { ...row, id: 'added' }])
    ).toBe(false);
    expect(
      keptMeasurementsChecked([row], check, [
        { ...row, targets: [{ ...row.targets[0]!, hash: 99 }] }
      ])
    ).toBe(false);
    expect(keptMeasurementsChecked([], undefined, [row])).toBe(false);
  });

  it('installs a body row too, measured on the bodies on screen (#2999)', () => {
    // A body target is named the same in every unit: still kept in mm, the
    // row is not yet installed, and a resize before the first inch build
    // gives the volume read there.
    const row = createSmartMeasurement(
      source,
      { bodyId: BODY, kind: 'body' },
      undefined,
      1,
      'mm'
    )!;
    const inchBody = body(1 / INCH, [topFace(1 / INCH, 904)]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      { unit: 'inch', bodies: [inchBody], revision: 1 }
    );
    const resized = { ...inchBody, volume: 2 * inchBody.volume };
    const installed = applyKeptMeasurementCheck([row], check, 'inch', 3, [
      resized
    ]);
    expect(installed[0]).toMatchObject({
      status: 'current',
      sourceUnit: 'inch',
      sourceRevision: 3
    });
    expect(installed[0]!.result.value).toBeCloseTo(2000 / INCH ** 3, 12);
    // Installed once: later refreshes leave it to the workbench.
    expect(
      applyKeptMeasurementCheck(installed, check, 'inch', 4, [resized])
    ).toBe(installed);
  });

  it('falls back to the row as read on an older source-unit checkpoint (#2999)', () => {
    const row = keptArea();
    // Checked after an edit the source build names by another fingerprint.
    const renamed = body(1, [{ ...topFace(1, 22), topologyId: 'face:21' }]);
    const inchBody = body(1 / INCH, [topFace(1 / INCH, 904)]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [renamed], revision: 2 },
      { unit: 'inch', bodies: [inchBody], revision: 2 }
    );
    expect(check.rows[0]!.resolved!.targets[0]!.hash).toBe(22);
    const installed = applyKeptMeasurementCheck([row], check, 'inch', 3, [
      inchBody
    ]);
    expect(installed[0]!.targets[0]!.hash).toBe(904);
    // An mm checkpoint from before that edit: only the original face.
    const [back] = applyKeptMeasurementCheck(installed, check, 'mm', 5, [
      source
    ]);
    expect(back).toMatchObject({ status: 'current', sourceUnit: 'mm' });
    expect(back!.targets[0]!.hash).toBe(21);
  });

  it('gives an installed row its checked identity back in the source unit (#2999)', () => {
    const row = { ...keptArea(), note: 'lid', visible: false };
    const inchBody = body(1 / INCH, [topFace(1 / INCH, 904)]);
    const check = checkKeptMeasurementsAcrossConversion(
      'project-1',
      [row],
      { unit: 'mm', bodies: [source], revision: 1 },
      { unit: 'inch', bodies: [inchBody], revision: 1 }
    );
    const installed = applyKeptMeasurementCheck([row], check, 'inch', 2, [
      inchBody
    ]);
    // Later suppressed in inches: unresolved, its inch identity kept.
    const suppressed = refreshMeasurements(installed, [body(1 / INCH, [])], 3, {
      force: true,
      unit: 'inch'
    });
    expect(suppressed[0]).toMatchObject({ status: 'unresolved' });
    // The safety checkpoint restored: mm bodies, and no inch bodies that
    // still have the face. Without the check nothing re-attaches it.
    const restored = refreshMeasurements(suppressed, [source], 4, {
      force: true,
      unit: 'mm',
      previous: [{ unit: 'inch', bodies: [body(1 / INCH, [])] }]
    });
    expect(restored[0]).toMatchObject({ status: 'unresolved' });
    const [back] = applyKeptMeasurementCheck(suppressed, check, 'mm', 4, [
      source
    ]);
    expect(back).toMatchObject({
      status: 'current',
      sourceUnit: 'mm',
      sourceRevision: 4,
      note: 'lid',
      visible: false
    });
    expect(back!.targets[0]!.hash).toBe(21);
    expect(back!.result.value).toBeCloseTo(200, 12);
    // A row never installed is left to the workbench there, and so is
    // every row in a unit neither side of the conversion.
    const kept = [row];
    expect(applyKeptMeasurementCheck(kept, check, 'mm', 4, [source])).toBe(
      kept
    );
    expect(applyKeptMeasurementCheck(installed, check, 'cm', 4, [source])).toBe(
      installed
    );
  });
});
