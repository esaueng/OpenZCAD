import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  extrudeSketch,
  findSketch,
  importStepBody,
  listFeaturesInOrder,
  patternBody,
  setNodeMetadata,
  setParameter,
  transformBody,
  updateFeature,
  updateSketchObject
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type RebuildCacheEvent
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * The one contract that makes the cache shippable: a sync served from a
 * restored prefix must produce the same derived state as an adapter that
 * has never seen the document before.
 *
 * Two exemptions. `updatedAt` is a timestamp. The display mesh's vertex and
 * index buffers are compared by triangle budget rather than by byte: a
 * replayed feature's solids occupy different kernel arena slots than a cold
 * build's, and the mesher may then split identical faces along different
 * diagonals. Everything that makes the meshes interchangeable IS pinned
 * bitwise below — face hashes, per-face `triangleStart`/`triangleCount`,
 * edge polylines, volume, bbox, and mass properties all still `toEqual`.
 */
function normalized(derived: DerivedState) {
  const { updatedAt: _updatedAt, ...rest } = derived;
  return {
    ...rest,
    bodyRepresentations: Object.fromEntries(
      Object.entries(rest.bodyRepresentations).map(([bodyId, body]) => [
        bodyId,
        {
          ...body,
          mesh: {
            kind: body.mesh.kind,
            triangles: body.mesh.indices.length / 3
          }
        }
      ])
    )
  };
}

async function freshDerived(document: ProjectDocument): Promise<DerivedState> {
  const fresh = await createExactKernelAdapter();
  try {
    return await fresh.syncDocument(document);
  } finally {
    fresh.dispose();
  }
}

/**
 * Five features exercising the state the cache must carry across a restore:
 * a primitive, a consuming transform, a sketch, an extrude reading that
 * sketch, and a pattern consuming the extrusion.
 */
function chainDocument() {
  let document = addPrimitiveFeature(
    createProjectDocument('Cache chain', toUserId('user_cache')),
    {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }
  );
  const baseBodyId = document.bodyOrder[0]!;
  const moved = transformBody(document, {
    name: 'Move',
    targetBodyId: baseBodyId,
    translation: { x: 5, y: 0, z: 0 }
  });
  document = moved.document;
  const sketch = addSketchFeature(document, {
    name: 'Profile',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects: [{ objectKind: 'circle', radius: 3, centerX: 40, centerY: 0 }]
  });
  document = sketch.document;
  const extrude = extrudeSketch(document, {
    name: 'Puck',
    sketchId: sketch.sketchId,
    distance: 4
  });
  document = extrude.document;
  const pattern = patternBody(document, {
    name: 'Row',
    targetBodyId: extrude.bodyId,
    patternKind: 'linear',
    count: 3,
    axis: 'y',
    spacing: 10
  });
  return {
    document: pattern.document,
    baseBodyId,
    sketchId: sketch.sketchId
  };
}

describe('incremental prefix rebuild cache', { timeout: 120_000 }, () => {
  it('publishes an upstream display before the pattern without exporting or changing exact output', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      const { document } = chainDocument();
      const events: string[] = [];
      const projections: DerivedState[] = [];
      const derived = await adapter.syncDocument(document,
        progress => { if (progress.stage === 'feature') events.push(progress.name); },
        projection => { events.push('projection'); projections.push(projection); });
      expect(projections).toHaveLength(1);
      expect(projections[0]!.exportableBodyIds).toEqual([]);
      expect(Object.values(projections[0]!.bodyRepresentations).every(b => !b.exportableStep && !b.topology)).toBe(true);
      expect(Object.values(derived.bodyRepresentations).filter(b => b.consumed).every(b => !b.massProperties)).toBe(true);
      expect(normalized(derived)).toEqual(normalized(await freshDerived(document)));
      expect(events.indexOf('projection')).toBeLessThan(events.indexOf('Row'));
    } finally { adapter.dispose(); }
  });

  it('restores the unchanged prefix and matches a from-scratch rebuild', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const { document, baseBodyId } = chainDocument();
      const first = await adapter.syncDocument(document);
      expect(events.at(-1)).toEqual({
        kind: 'full-rebuild',
        replayReason: 'fresh-kernel',
        replayed: 5,
        restored: 0,
        remeasured: 3,
        reusedMeasurements: 0
      });
      expect(normalized(first)).toEqual(normalized(await freshDerived(document)));

      // Editing the LAST feature restores everything before it.
      const patternFeature = listFeaturesInOrder(document).find(
        (feature) => feature.data.featureKind === 'pattern'
      )!;
      const editedTail = updateFeature(document, {
        featureId: patternFeature.featureId,
        data: { count: 4 }
      });
      const second = await adapter.syncDocument(editedTail);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 1,
        restored: 4,
        remeasured: 1,
        reusedMeasurements: 2
      });
      expect(normalized(second)).toEqual(
        normalized(await freshDerived(editedTail))
      );
      // A reused measurement is the SAME mesh, byte for byte — the
      // triangulation exemption in `normalized` exists only for re-measured
      // bodies, whose solids land in different arena slots.
      expect(second.bodyRepresentations[baseBodyId]!.mesh).toEqual(
        first.bodyRepresentations[baseBodyId]!.mesh
      );

      // Editing a MID feature replays it and everything after it.
      const transformFeature = listFeaturesInOrder(editedTail).find(
        (feature) => feature.data.featureKind === 'transform'
      )!;
      const editedMid = updateFeature(editedTail, {
        featureId: transformFeature.featureId,
        data: {
          transform: {
            translation: { x: 7, y: 0, z: 0 },
            rotationDeg: { x: 0, y: 0, z: 0 }
          }
        }
      });
      const third = await adapter.syncDocument(editedMid);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 4,
        restored: 1,
        remeasured: 3,
        reusedMeasurements: 0
      });
      expect(normalized(third)).toEqual(
        normalized(await freshDerived(editedMid))
      );

      // Editing the FIRST feature leaves no prefix to restore.
      const primitive = listFeaturesInOrder(editedMid).find(
        (feature) => feature.data.featureKind === 'primitive'
      )!;
      const editedHead = updateFeature(editedMid, {
        featureId: primitive.featureId,
        data: { dimensions: { width: 12, height: 10, depth: 10 } }
      });
      const fourth = await adapter.syncDocument(editedHead);
      expect(events.at(-1)).toEqual({
        kind: 'full-rebuild',
        replayReason: 'no-matching-prefix',
        replayed: 5,
        restored: 0,
        remeasured: 3,
        reusedMeasurements: 0
      });
      expect(normalized(fourth)).toEqual(
        normalized(await freshDerived(editedHead))
      );

      // An identical resync restores the whole history and only re-measures.
      const fifth = await adapter.syncDocument(editedHead);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 0,
        restored: 5,
        remeasured: 0,
        reusedMeasurements: 3
      });
      expect(normalized(fifth)).toEqual(normalized(fourth));
    } finally {
      adapter.dispose();
    }
  });

  it('invalidates from the sketch feature when its objects change', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const { document, sketchId } = chainDocument();
      await adapter.syncDocument(document);

      // The sketch node is digested into the sketch feature AND the extrude
      // that reads it, so a radius edit replays sketch, extrude, and pattern
      // while the primitive and transform restore.
      const sketch = findSketch(document, sketchId)!;
      const edited = updateSketchObject(document, {
        sketchId,
        objectId: sketch.objectIds[0]!,
        data: { objectKind: 'circle', radius: 4, centerX: 40, centerY: 0 }
      });
      const derived = await adapter.syncDocument(edited);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 3,
        restored: 2,
        remeasured: 2,
        reusedMeasurements: 1
      });
      expect(normalized(derived)).toEqual(
        normalized(await freshDerived(edited))
      );
    } finally {
      adapter.dispose();
    }
  });

  it('replays sketch-bearing features when the parameter scope changes and keeps literal-only ones', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const { document } = chainDocument();
      await adapter.syncDocument(document);

      // No feature changed. The literal box and its literal move read no
      // parameter, so their checkpoints survive; the sketch, extrusion and
      // pattern may reference any parameter by name, so they replay.
      const withParam = setParameter(document, { name: 'w', expression: '12' });
      const derived = await adapter.syncDocument(withParam);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 3,
        restored: 2,
        remeasured: 2,
        reusedMeasurements: 1
      });
      expect(normalized(derived)).toEqual(
        normalized(await freshDerived(withParam))
      );
    } finally {
      adapter.dispose();
    }
  });

  it('retains STEP imports across parameter edits while replaying dependent geometry', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const seed = addPrimitiveFeature(
        createProjectDocument('Seed', toUserId('user_cache')),
        { name: 'Box', primitiveKind: 'box', dimensions: { width: 10, height: 8, depth: 6 } }
      );
      const stepText = await adapter.exportStep(seed, seed.bodyOrder);
      let document = createProjectDocument('Imported edits', toUserId('user_cache'));
      for (const name of ['Source', 'Copy']) {
        document = importStepBody(document, {
          name, artifactId: name, sourceName: 'box.step', stepText
        }).document;
      }
      document = setParameter(document, { name: 'width', expression: '46' });
      document = setParameter(document, { name: 'shift', expression: '(width - 46) / 2' });
      document = transformBody(document, {
        name: 'Move', targetBodyId: document.bodyOrder[1]!,
        translation: { x: 'shift', y: 0, z: 0 }
      }).document;
      await adapter.syncDocument(document);
      for (const width of [50, 46, 50]) {
        document = setParameter(document, { name: 'width', expression: String(width) });
        const derived = await adapter.syncDocument(document);
        expect(events.at(-1)).toMatchObject({ kind: 'prefix-restore', restored: 2, replayed: 1 });
        expect(normalized(derived)).toEqual(normalized(await freshDerived(document)));
      }

      // Global warnings are seeded before feature execution: they must not
      // be hidden inside a restored checkpoint when the error set changes.
      const broken = setParameter(document, { name: 'broken', expression: 'missing' });
      const failed = await adapter.syncDocument(broken);
      expect(events.at(-1)).toMatchObject({ kind: 'full-rebuild', restored: 0 });
      expect(normalized(failed)).toEqual(normalized(await freshDerived(broken)));
      const repaired = await adapter.syncDocument(document);
      expect(events.at(-1)).toMatchObject({ kind: 'full-rebuild', restored: 0 });
      expect(normalized(repaired)).toEqual(normalized(await freshDerived(document)));

      const inches: ProjectDocument = { ...document, units: 'inch' };
      const rescaled = await adapter.syncDocument(inches);
      expect(events.at(-1)).toMatchObject({ kind: 'full-rebuild', restored: 0 });
      expect(normalized(rescaled)).toEqual(normalized(await freshDerived(inches)));
    } finally {
      adapter.dispose();
    }
  });

  it('replays suppression and prefix failure warnings exactly once', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      // A failing pattern in the middle: its warning lives in the cached
      // prefix state, so a later edit must carry it through the restore
      // without duplicating it.
      let document = addPrimitiveFeature(
        createProjectDocument('Warning chain', toUserId('user_cache')),
        {
          name: 'Base',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 10 }
        }
      );
      document = patternBody(document, {
        name: 'Too many',
        targetBodyId: document.bodyOrder[0]!,
        patternKind: 'linear',
        count: 500,
        axis: 'x',
        spacing: 20
      }).document;
      const tail = addPrimitiveFeature(document, {
        name: 'Tail',
        primitiveKind: 'box',
        dimensions: { width: 4, height: 4, depth: 4 }
      });
      document = tail;

      const first = await adapter.syncDocument(document);
      expect(
        first.warnings.filter((warning) =>
          warning.includes('between 2 and 100')
        )
      ).toHaveLength(1);

      const tailFeature = listFeaturesInOrder(document).at(-1)!;
      const edited = updateFeature(document, {
        featureId: tailFeature.featureId,
        data: { dimensions: { width: 5, height: 4, depth: 4 } }
      });
      const second = await adapter.syncDocument(edited);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 1,
        restored: 2,
        remeasured: 1,
        // The base and the failed pattern, which hands the base through
        // under its own id (ADR-017, November 2026).
        reusedMeasurements: 2
      });
      expect(
        second.warnings.filter((warning) =>
          warning.includes('between 2 and 100')
        )
      ).toHaveLength(1);
      expect(normalized(second)).toEqual(
        normalized(await freshDerived(edited))
      );

      // Suppressing the tail changes its digest in place; the suppression
      // warning is emitted by the replay, not carried stale from the cache.
      const suppressed = setNodeMetadata(edited, {
        nodeId: tailFeature.id,
        metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
      });
      const third = await adapter.syncDocument(suppressed);
      expect(events.at(-1)).toEqual({
        kind: 'prefix-restore',
        replayed: 1,
        restored: 2,
        remeasured: 0,
        reusedMeasurements: 2
      });
      expect(
        third.warnings.filter((warning) => warning.includes('Suppressed'))
      ).toHaveLength(1);
      expect(normalized(third)).toEqual(
        normalized(await freshDerived(suppressed))
      );
    } finally {
      adapter.dispose();
    }
  });

  it('reads current mass properties on demand after a boolean operand is revealed', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      // Union consume → suppress → visible. A consumed operand has no mass
      // query target; revealing it must expose its own current exact handle.
      let document = addPrimitiveFeature(
        createProjectDocument('Union suppress', toUserId('user_cache')),
        {
          name: 'Box A',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 10 }
        }
      );
      document = addPrimitiveFeature(document, {
        name: 'Box B',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      });
      const [bodyA, bodyB] = document.bodyOrder;
      document = transformBody(document, {
        name: 'Move B',
        targetBodyId: bodyB!,
        translation: { x: 5, y: 0, z: 0 }
      }).document;
      const union = booleanBodies(document, {
        name: 'Union AB',
        operation: 'union',
        targetBodyIds: [bodyA!, bodyB!]
      });
      document = union.document;

      const united = await adapter.syncDocument(document);
      expect(united.bodyRepresentations[bodyA!]!.consumed).toBe(true);
      expect(united.bodyRepresentations[bodyB!]!.consumed).toBe(true);
      expect(
        united.bodyRepresentations[bodyA!]!.massProperties
      ).toBeUndefined();
      expect(
        united.bodyRepresentations[union.bodyId]!.massProperties
      ).toBeUndefined();
      const unitedEpoch = adapter.currentMassPropertiesEpoch()!;
      expect(
        adapter.readCurrentMassProperties({
          projectId: document.projectId,
          version: document.version,
          bodyId: bodyA!,
          epoch: unitedEpoch
        }).status
      ).toBe('unavailable');
      expect(
        adapter.readCurrentMassProperties({
          projectId: document.projectId,
          version: document.version,
          bodyId: union.bodyId,
          epoch: unitedEpoch
        }).status
      ).toBe('ready');

      const booleanFeature = listFeaturesInOrder(document).find(
        (feature) => feature.data.featureKind === 'boolean'
      )!;
      const suppressed = setNodeMetadata(document, {
        nodeId: booleanFeature.id,
        metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
      });
      const revealed = await adapter.syncDocument(suppressed);
      const fresh = await freshDerived(suppressed);
      const freshAdapter = await createExactKernelAdapter();
      await freshAdapter.syncDocument(suppressed);

      // A suppressed union passes its first operand through under its own
      // result id (ADR-017 amendment) and reveals the tool. Both live bodies
      // resolve to the same properties as a fresh adapter; the passed-through
      // operand itself is consumed and has no query target.
      const revealedEpoch = adapter.currentMassPropertiesEpoch()!;
      const live = [union.bodyId, bodyB!];
      expect(revealed.bodyRepresentations[bodyA!]!.consumed).toBe(true);
      expect(
        adapter.readCurrentMassProperties({
          projectId: suppressed.projectId,
          version: suppressed.version,
          bodyId: bodyA!,
          epoch: revealedEpoch
        }).status
      ).toBe('unavailable');
      for (const bodyId of live) {
        expect(revealed.bodyRepresentations[bodyId]!.consumed).toBe(false);
        expect(revealed.bodyRepresentations[bodyId]!.massProperties).toBeUndefined();
        const cachedMass = adapter.readCurrentMassProperties({
          projectId: suppressed.projectId,
          version: suppressed.version,
          bodyId,
          epoch: revealedEpoch
        });
        const freshMass = freshAdapter.readCurrentMassProperties({
          projectId: suppressed.projectId,
          version: suppressed.version,
          bodyId,
          epoch: freshAdapter.currentMassPropertiesEpoch()!
        });
        expect(cachedMass.status).toBe('ready');
        expect(freshMass.status).toBe('ready');
        if (cachedMass.status === 'ready' && freshMass.status === 'ready') {
          expect(cachedMass.properties).toEqual(freshMass.properties);
        }
      }
      freshAdapter.dispose();
      expect(revealed.bodyRepresentations[union.bodyId]!.volume).toBeCloseTo(
        1000,
        6
      );

      // Revealing the operands may reuse their unchanged mesh/area data;
      // their separate mass queries must still use current live solids. The
      // union's id now holds operand A's solid, a handle set it has not been
      // measured with, so that one body is measured afresh.
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        restored: 3,
        replayed: 1,
        remeasured: 1,
        reusedMeasurements: 2
      });

      // An identical resync reuses measurements, but retires the previous
      // query epoch; the new epoch resolves against live handles. Three
      // bodies now: A, B and the union's passed-through copy of A.
      const again = await adapter.syncDocument(suppressed);
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        restored: 4,
        replayed: 0,
        remeasured: 0,
        reusedMeasurements: 3
      });
      for (const bodyId of live) {
        expect(again.bodyRepresentations[bodyId]!.massProperties).toBeUndefined();
        expect(
          adapter.readCurrentMassProperties({
            projectId: suppressed.projectId,
            version: suppressed.version,
            bodyId,
            epoch: revealedEpoch
          }).status
        ).toBe('unavailable');
        expect(
          adapter.readCurrentMassProperties({
            projectId: suppressed.projectId,
            version: suppressed.version,
            bodyId,
            epoch: adapter.currentMassPropertiesEpoch()!
          }).status
        ).toBe('ready');
      }
      expect(normalized(again)).toEqual(normalized(fresh));
    } finally {
      adapter.dispose();
    }
  });

  it('retains the bounded prefix and replays the uncached suffix exactly', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      historyCheckpointLimit: 2,
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const { document } = chainDocument();
      const first = await adapter.syncDocument(document);
      const second = await adapter.syncDocument(document);
      // The last feature's checkpoint holds the limit's second slot.
      const pattern = listFeaturesInOrder(document).at(-1)!;
      const changed = updateFeature(document, {
        featureId: pattern.featureId,
        data: { spacing: 12 }
      });
      const third = await adapter.syncDocument(changed);
      expect(events).toEqual([
        {
          kind: 'full-rebuild',
          replayReason: 'fresh-kernel',
          replayed: 5,
          restored: 0,
          remeasured: 3,
          reusedMeasurements: 0
        },
        {
          kind: 'prefix-restore',
          replayed: 0,
          restored: 5,
          remeasured: 0,
          reusedMeasurements: 3
        },
        {
          // The move is reused; the sketch, puck and row replay.
          kind: 'independent-reuse',
          reusedPreparedFeatures: 1,
          replayed: 3,
          restored: 1,
          remeasured: 2,
          reusedMeasurements: 1
        }
      ]);
      expect(normalized(second)).toEqual(normalized(first));
      expect(normalized(first)).toEqual(
        normalized(await freshDerived(document))
      );
      expect(normalized(third)).toEqual(
        normalized(await freshDerived(changed))
      );
    } finally {
      adapter.dispose();
    }
  });
});

describe('exports on the history kernel', { timeout: 120_000 }, () => {
  it('serves exports from the synced kernel and leaves the cache sound', async () => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const { document } = chainDocument();
      const first = await adapter.syncDocument(document);
      const bodyIds = first.exportableBodyIds;
      expect(bodyIds.length).toBeGreaterThan(0);

      // Exports mutate the kernel (unit-scaling copies, tessellation) and
      // must restore it afterwards: running the same export twice from the
      // same checkpoint with identical metadata has to be byte-identical,
      // or the first export leaked state into the second.
      const metadata = { timestamp: '2026-01-01T00:00:00Z' };
      const step = await adapter.exportStep(document, bodyIds, metadata);
      expect(step).toContain('MANIFOLD_SOLID_BREP');
      expect(await adapter.exportStep(document, bodyIds, metadata)).toBe(step);
      const stl = await adapter.exportStl(document, bodyIds);
      expect(await adapter.exportStl(document, bodyIds)).toBe(stl);
      const quality = await adapter.meshQuality(document, bodyIds, 0.08);
      expect(quality.watertight).toBe(true);

      // The exports left the checkpoint table sound: the next sync of the
      // unchanged document is a full prefix restore, not a rebuild, and its
      // derived state matches the pre-export one.
      const again = await adapter.syncDocument(document);
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        replayed: 0,
        restored: 5
      });
      expect(normalized(again)).toEqual(normalized(first));

      // An edit after an export still restores the shared prefix: the
      // export's restore-to-last-checkpoint must not have truncated or
      // corrupted earlier checkpoints.
      await adapter.exportStl(document, bodyIds);
      const edited = addPrimitiveFeature(document, {
        name: 'Late box',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      });
      await adapter.syncDocument(edited);
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        replayed: 1,
        restored: 5
      });
    } finally {
      adapter.dispose();
    }
  });
});
