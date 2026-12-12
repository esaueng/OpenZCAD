import { afterEach, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  placeDirectEditCandidate
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  booleanBodies,
  createBodyFeatureIds,
  createProjectDocument,
  directEditBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  RemusKernelAdapter,
  type ExactKernelAdapter,
  type RebuildCacheEvent
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type FaceTopology,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import { activeHistoryEnd } from '../packages/kernel-adapter/src/exact-history-cache';
import { endsWithPausedTail } from '../packages/kernel-adapter/src/exact-session-restore';
import { kernelSnapshotSupport } from '../packages/kernel-adapter/src/exact-session-snapshot';
import { suppressedFeatureMessage } from '../packages/kernel-adapter/src/exact-suppression';
import type { ExactBuildResult } from '../packages/kernel-adapter/src/exact-types';
import { filletedUnion, unionEndFace } from './support/filleted-union';

/**
 * W02: a direct edit made while History is rolled back lands at the
 * rollback marker. Its drag frames and its release check restore the
 * checkpoint just before the marker and build only the edit (and the paused
 * tail, which runs no kernel work), on a warm kernel and on the first edit
 * after a reopened session alike. Before, the schedule kept its tail at the
 * last (paused) feature: every frame and check replayed from the last sparse
 * checkpoint, the paused tail was charged to the replay budget, and after a
 * few drags the recycled kernel replayed the whole history on release.
 */

const IDLE = { lineageDemand: [] as BodyId[] };
/** The release check's request: lineage for the live demand, carry proposed. */
const CHECK = { ...IDLE, proposeCarry: true };
/** Offsets after the fillets, of which the last {@link PAUSED} are paused. */
const OFFSETS = 24;
const PAUSED = 7;

const adapters: ExactKernelAdapter[] = [];
afterEach(() => {
  for (const adapter of adapters.splice(0)) adapter.dispose();
});

async function adapter(events?: RebuildCacheEvent[]) {
  const created = await createExactKernelAdapter({
    onRebuildCacheEvent: (event) => events?.push(event)
  });
  adapters.push(created);
  return created;
}

function topFace(derived: DerivedState, bodyId: BodyId): FaceTopology {
  const face = derived.bodyRepresentations[bodyId]?.topology?.faces.find(
    (candidate) =>
      candidate.reference?.lineageName ===
      'boolean.face.operand.1.primitive.box.face.z-max'
  );
  if (!face) throw new Error('The union lost its top face.');
  return face;
}

function offsetFace(face: FaceTopology, offset: number) {
  return {
    kind: 'offset-face' as const,
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {}),
    sourceSurfaceType: 'plane' as const,
    sourceArea: face.geometry!.area,
    sourceCenter: face.geometry!.center,
    sourceNormal: face.geometry!.normal!,
    offset
  };
}

/**
 * The public filleted union (NURBS junction blend) with {@link OFFSETS}
 * appended top-face offsets, rolled back so the last {@link PAUSED} are
 * paused after the marker.
 */
async function rolledBackUnion() {
  const authoring = await adapter();
  const model = await filletedUnion(authoring, { heightEdit: false });
  const top = topFace(model.document.derived, model.bodyId);
  // The end face first: a move across the box's width takes the history
  // out of axial extent reuse (`exact-axial-extent.ts`), which keeps only
  // an edit's source checkpoint and would replay the edit before the marker.
  let document = directEditBody(model.document, {
    name: 'Length adjustment',
    targetBodyId: model.bodyId,
    operation: offsetFace(unionEndFace(model.body), 0.5)
  }).document;
  for (let index = 1; index < OFFSETS; index += 1)
    document = directEditBody(document, {
      name: `Height adjustment ${index}`,
      targetBodyId: model.bodyId,
      operation: offsetFace(top, index % 2 === 0 ? 0.4 : -0.3)
    }).document;
  const features = listFeaturesInOrder(document);
  const nodes = { ...document.nodes };
  for (const feature of features.slice(-PAUSED))
    nodes[feature.featureId] = {
      ...feature,
      metadata: {
        ...feature.metadata,
        [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true
      }
    };
  return {
    document: { ...document, nodes } as ProjectDocument,
    bodyId: model.bodyId,
    marker: features.length - PAUSED
  };
}

/**
 * An offset of the top face as the app builds it: its drag frames and its
 * release check rebuild the command applied to the document (`candidate`,
 * the edit after the paused tail), and the commit executes it, which places
 * it at the marker (`placed`, the edit at `inserted`).
 */
function withEdit(document: ProjectDocument, bodyId: BodyId, offset: number) {
  const command = commandFactories.directEditBody({
    name: 'Offset face',
    targetBodyId: bodyId,
    operation: offsetFace(topFace(document.derived, bodyId), offset)
  });
  const candidate = command.apply(document);
  const manager = new CommandManager(document);
  manager.execute(command);
  const before = new Set(document.featureOrder);
  const inserted = listFeaturesInOrder(manager.document).findIndex(
    (feature) => !before.has(feature.featureId)
  );
  return { candidate, placed: manager.document, inserted };
}

function replayWork(target: ExactKernelAdapter): number {
  if (!(target instanceof RemusKernelAdapter))
    throw new Error('Expected the exact Remus kernel adapter.');
  return target['historyReplayWork'];
}

function comparable(derived: DerivedState) {
  const { updatedAt: _updatedAt, ...rest } = derived;
  return {
    ...rest,
    bodyRepresentations: Object.fromEntries(
      Object.entries(derived.bodyRepresentations).map(([id, body]) => {
        const { projectionRevision: _revision, ...kept } = body;
        return [id, kept];
      })
    )
  };
}

/**
 * The exact result of a check, without its display mesh: a release after a
 * drag draws the moved body with its last frame's draft tessellation.
 */
function exactResult(derived: DerivedState) {
  return {
    warnings: derived.warnings,
    featureWarnings: derived.featureWarnings,
    bodies: Object.fromEntries(
      Object.entries(derived.bodyRepresentations).map(([id, body]) => [
        id,
        {
          volume: requireExactBody(body).volume,
          faceCount: body.faceCount,
          faces: body.topology?.faces.map((face) => [
            face.hash,
            face.reference?.lineageName,
            face.geometry?.area
          ]),
          edges: body.topology?.edges.map((edge) => edge.hash)
        }
      ])
    )
  };
}

async function freshCheck(document: ProjectDocument) {
  return (await adapter()).syncDocument(
    document,
    undefined,
    undefined,
    undefined,
    CHECK
  );
}

describe('activeHistoryEnd', () => {
  const feature = (id: string, paused = false) =>
    ({
      featureId: id,
      metadata: paused
        ? { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
        : {}
    }) as unknown as FeatureNode;

  it('is the feature before the paused tail', () => {
    expect(activeHistoryEnd([])).toBe(-1);
    expect(activeHistoryEnd([feature('a'), feature('b')])).toBe(1);
    expect(
      activeHistoryEnd([feature('a'), feature('b', true), feature('c', true)])
    ).toBe(0);
    expect(activeHistoryEnd([feature('a', true)])).toBe(-1);
  });
});

describe('endsWithPausedTail', () => {
  const paused = {
    featureId: 'feature_p',
    name: 'Paused',
    metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
  } as unknown as FeatureNode;
  const message = suppressedFeatureMessage(paused);
  const build = (warnings: string[], kind = 'suppressed') =>
    ({
      shapes: new Map(),
      sketchBases: new Map(),
      datumFrames: new Map(),
      datumAxes: new Map(),
      datumPoints: new Map(),
      datumCsys: new Map(),
      consumed: new Set(),
      importedStepDiagnostics: new Map(),
      meshBodies: new Set(),
      partialRevolveBodies: new Set(),
      warnings: ['Feature "Earlier": advisory', ...warnings],
      featureWarnings: [
        {
          featureId: 'feature_e',
          featureName: 'Earlier',
          message: 'Feature "Earlier": advisory',
          kind: 'advisory'
        },
        ...warnings.map((text) => ({
          featureId: paused.featureId,
          featureName: paused.name,
          message: text,
          kind
        }))
      ],
      referenceRepairs: []
    }) as unknown as ExactBuildResult;

  const tail = (source: ExactBuildResult, features: FeatureNode[]) =>
    endsWithPausedTail(source, features, suppressedFeatureMessage);

  it('accepts a tail that recorded only the paused warnings', () => {
    expect(tail(build([message]), [paused])).toBe(true);
  });

  it('refuses a tail that recorded anything else', () => {
    expect(tail(build(['other']), [paused])).toBe(false);
    expect(tail(build([message], 'build-failed'), [paused])).toBe(false);
    expect(tail(build([message]), [{ ...paused, metadata: {} }])).toBe(false);
    expect(tail(build([]), [paused])).toBe(false);
    expect(tail(build([message]), [])).toBe(false);
  });
});

describe('an edit at the rollback marker', () => {
  it('reuses a checked release for the next queued edit without rebuilding the first', async () => {
    const { document, bodyId, marker } = await rolledBackUnion();
    const events: RebuildCacheEvent[] = [];
    const live = await adapter(events);
    const derived = await live.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    const base = { ...document, derived };
    const first = withEdit(base, bodyId, 1);
    const candidate = placeDirectEditCandidate(base, first.candidate);
    expect(candidate.featureOrder).toEqual(first.placed.featureOrder);
    expect(candidate.commandLog).toEqual(base.commandLog);
    const checked = await live.syncDocument(
      candidate,
      undefined,
      undefined,
      undefined,
      CHECK
    );
    const committed = { ...first.placed, derived: checked };
    const second = withEdit(committed, bodyId, -0.5);
    const next = placeDirectEditCandidate(committed, second.candidate);
    const work = replayWork(live);
    const result = await live.syncDocument(
      next,
      undefined,
      undefined,
      undefined,
      CHECK
    );
    expect(events.at(-1)).toMatchObject({
      kind: 'prefix-restore',
      restored: marker + 1
    });
    expect(replayWork(live) - work).toBe(1);
    expect(exactResult(result)).toEqual(
      exactResult(await freshCheck(second.placed))
    );
  }, 120_000);

  it('restores the marker for its drag frames, its release check and its commit', async () => {
    const { document, bodyId, marker } = await rolledBackUnion();
    const events: RebuildCacheEvent[] = [];
    const live = await adapter(events);
    const first = await live.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events.at(-1)).toMatchObject({
      replayReason: 'fresh-kernel',
      restored: 0
    });
    let current: ProjectDocument = { ...document, derived: first };
    for (const [index, offset] of [-1.5, 0.75, -0.5].entries()) {
      const edit = withEdit(current, bodyId, offset);
      // Committed at the marker, ahead of the paused tail.
      expect(edit.inserted).toBe(marker + index);
      const total = listFeaturesInOrder(edit.placed).length;
      // Drag frames build display-only meshes on the candidate.
      for (const value of [offset / 2, offset]) {
        await live.previewGeometry(withEdit(current, bodyId, value).candidate, {
          deferTopology: true,
          proposeCarry: true
        });
      }
      // The release check restores the marker: after it come only the
      // paused tail, which runs nothing, and the edit, the one feature
      // charged to the replay budget.
      let work = replayWork(live);
      const checked = await live.syncDocument(
        edit.candidate,
        undefined,
        undefined,
        undefined,
        CHECK
      );
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        restored: edit.inserted,
        replayed: total - edit.inserted
      });
      expect(events.at(-1)!.recycleReason).toBeUndefined();
      expect(replayWork(live) - work).toBe(1);
      expect(exactResult(checked)).toEqual(
        exactResult(await freshCheck(edit.candidate))
      );
      // The commit's broadcast restores the feature before the edit and
      // builds only the edit and the paused tail.
      work = replayWork(live);
      const settled = await live.syncDocument(
        edit.placed,
        undefined,
        undefined,
        undefined,
        IDLE
      );
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        restored: edit.inserted,
        replayed: total - edit.inserted
      });
      expect(replayWork(live) - work).toBe(1);
      current = { ...edit.placed, derived: settled };
    }
    // A check of an edit placed at the marker restores the marker too.
    const placed = withEdit(current, bodyId, 0.25);
    await live.syncDocument(
      placed.placed,
      undefined,
      undefined,
      undefined,
      CHECK
    );
    expect(events.at(-1)).toMatchObject({
      kind: 'prefix-restore',
      restored: placed.inserted
    });
  }, 240_000);

  it.skipIf(kernelSnapshotSupport() === null)(
    'restores the marker on the first check after a reopen',
    async () => {
      const { document, bodyId, marker } = await rolledBackUnion();
      const source = await adapter();
      const built = await source.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        IDLE
      );
      const session = await source.captureHistorySession!(document);
      expect(session).not.toBeNull();
      const events: RebuildCacheEvent[] = [];
      const reopened = await adapter(events);
      const restored = await reopened.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        { ...IDLE, persistedSession: structuredClone(session!) }
      );
      expect(events.at(-1)).toMatchObject({
        sessionRestore: 'restored',
        replayed: 0
      });
      expect(comparable(restored)).toEqual(comparable(built));
      const edit = withEdit({ ...document, derived: restored }, bodyId, -1);
      expect(edit.inserted).toBe(marker);
      const checked = await reopened.syncDocument(
        edit.candidate,
        undefined,
        undefined,
        undefined,
        CHECK
      );
      expect(events.at(-1)).toMatchObject({
        kind: 'prefix-restore',
        restored: marker
      });
      expect(comparable(checked)).toEqual(
        comparable(await freshCheck(edit.candidate))
      );
    },
    240_000
  );

  it('names why a build replayed from the first feature', async () => {
    const { document } = await rolledBackUnion();
    const events: RebuildCacheEvent[] = [];
    const live = await adapter(events);
    await live.syncDocument(document, undefined, undefined, undefined, IDLE);
    expect(events.at(-1)!.replayReason).toBe('fresh-kernel');
    await live.syncDocument(document, undefined, undefined, undefined, IDLE);
    expect(events.at(-1)!.replayReason).toBeUndefined();
    const other = addPrimitiveFeature(
      createProjectDocument('Other', toUserId('user_rollback_marker')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 4, height: 4, depth: 4 }
      }
    );
    await live.syncDocument(other, undefined, undefined, undefined, IDLE);
    expect(events.at(-1)!.replayReason).toBe('scope-changed');
    await live.syncDocument(
      createProjectDocument('Empty', toUserId('user_rollback_marker')),
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events.at(-1)!.replayReason).toBe('caching-disabled');
  }, 240_000);
});

/**
 * A history fork is read from the whole document: two consumers of one body
 * whose results a later union rejoins are a construction, not a fork
 * (`historyForks`). Pausing or resuming that union therefore changes the
 * warnings of a feature before it, which a checkpoint there recorded.
 */
describe('a fork a later feature rejoins', () => {
  /** A − M and A ∩ M, reassembled by a union. */
  function reassembly() {
    const blank = createProjectDocument('Rejoined', toUserId('user_rejoin'));
    const a = createBodyFeatureIds();
    const m = createBodyFeatureIds();
    const outside = createBodyFeatureIds();
    const inside = createBodyFeatureIds();
    let document = addPrimitiveFeature(blank, {
      name: 'A',
      bodyName: 'A',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 },
      ids: a
    });
    document = addPrimitiveFeature(document, {
      name: 'M',
      bodyName: 'M',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 4, depth: 4 },
      ids: m
    });
    document = booleanBodies(document, {
      name: 'Outside',
      operation: 'subtract',
      targetBodyIds: [a.bodyId, m.bodyId],
      ids: outside
    }).document;
    document = booleanBodies(document, {
      name: 'Inside',
      operation: 'intersect',
      targetBodyIds: [a.bodyId, m.bodyId],
      ids: inside
    }).document;
    return booleanBodies(document, {
      name: 'Reassembly',
      operation: 'union',
      targetBodyIds: [outside.bodyId, inside.bodyId]
    }).document;
  }

  /** `document` rolled back to just before its last feature (the union). */
  function rolledBack(document: ProjectDocument): ProjectDocument {
    const union = listFeaturesInOrder(document).at(-1)!;
    return {
      ...document,
      nodes: {
        ...document.nodes,
        [union.featureId]: {
          ...union,
          metadata: {
            ...union.metadata,
            [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    };
  }

  const warningsOf = (derived: DerivedState) => ({
    warnings: derived.warnings,
    featureWarnings: derived.featureWarnings
  });
  const forks = (derived: DerivedState) =>
    (derived.featureWarnings ?? []).filter(
      (entry) => entry.kind === 'history-fork'
    ).length;
  const fresh = async (document: ProjectDocument) =>
    (await adapter()).syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );

  it('reports exactly a fresh build’s forks when the union is resumed and paused again', async () => {
    const whole = reassembly();
    const paused = rolledBack(whole);
    const live = await adapter();
    const sync = (document: ProjectDocument) =>
      live.syncDocument(document, undefined, undefined, undefined, IDLE);
    const atMarker = await sync(paused);
    expect(forks(atMarker)).toBe(2);
    expect(warningsOf(atMarker)).toEqual(warningsOf(await fresh(paused)));
    const resumed = await sync(whole);
    expect(forks(resumed)).toBe(0);
    expect(warningsOf(resumed)).toEqual(warningsOf(await fresh(whole)));
    // And back: a checkpoint the resumed build kept must not hide the forks.
    const pausedAgain = await sync(paused);
    expect(warningsOf(pausedAgain)).toEqual(warningsOf(atMarker));
  }, 240_000);

  it.skipIf(kernelSnapshotSupport() === null)(
    'reports a fresh build’s forks when the union is resumed after a reopen',
    async () => {
      const whole = reassembly();
      const paused = rolledBack(whole);
      const source = await adapter();
      await source.syncDocument(paused, undefined, undefined, undefined, IDLE);
      const session = await source.captureHistorySession!(paused);
      expect(session).not.toBeNull();
      const events: RebuildCacheEvent[] = [];
      const reopened = await adapter(events);
      await reopened.syncDocument(paused, undefined, undefined, undefined, {
        ...IDLE,
        persistedSession: structuredClone(session!)
      });
      expect(events.at(-1)).toMatchObject({ sessionRestore: 'restored' });
      const resumed = await reopened.syncDocument(
        whole,
        undefined,
        undefined,
        undefined,
        IDLE
      );
      expect(forks(resumed)).toBe(0);
      expect(warningsOf(resumed)).toEqual(warningsOf(await fresh(whole)));
    },
    240_000
  );
});
