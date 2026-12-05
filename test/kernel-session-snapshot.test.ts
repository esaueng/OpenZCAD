import { afterEach, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  isPersistedHistorySession,
  type ExactKernelAdapter,
  type PersistedHistorySession,
  type RebuildCacheEvent
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody, toUserId,
  type BodyId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  kernelSnapshotSupport,
  projectionMatches,
  projectionSignature,
  reuseStateDigest
} from '../packages/kernel-adapter/src/exact-session-snapshot';
import { MAX_HISTORY_REPLAY_WORK } from '../packages/kernel-adapter/src/exact-history-cache';

/**
 * Persisted history sessions: a reopened project restores its whole kernel
 * session instead of replaying its history, and is indistinguishable from a
 * replay. Every way a stored session can be wrong falls back to the replay.
 */

const supported = kernelSnapshotSupport() !== null;
const IDLE = { lineageDemand: [] as BodyId[] };
const user = toUserId('user_kernel_session');

/** A pocketed, filleted plate with a second filleted body: booleans, a
 * transform, a referenced and a hash-only fillet. */
async function filletedPart(): Promise<ProjectDocument> {
  let document = addPrimitiveFeature(
    createProjectDocument('Session snapshot', user),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 24, depth: 10 }
    }
  );
  const plateId = document.bodyOrder[0]!;
  document = addPrimitiveFeature(document, {
    name: 'Pocket tool',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 6, depth: 8 }
  });
  const toolId = document.bodyOrder[1]!;
  document = transformBody(document, {
    name: 'Seat tool',
    targetBodyId: toolId,
    translation: { x: 15, y: 9, z: 6 }
  }).document;
  const pocket = booleanBodies(document, {
    name: 'Pocket',
    operation: 'subtract',
    targetBodyIds: [plateId, toolId]
  });
  document = pocket.document;
  document = addPrimitiveFeature(document, {
    name: 'Post',
    primitiveKind: 'box',
    dimensions: { width: 6, height: 6, depth: 12 }
  });
  const postId = document.bodyOrder.at(-1)!;
  const probe = await createExactKernelAdapter();
  try {
    const derived = await probe.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    const plateEdges =
      derived.bodyRepresentations[pocket.bodyId]!.topology!.edges;
    const referenced =
      plateEdges.find((edge) => edge.reference?.kind === 'edge') ??
      plateEdges[0]!;
    document = filletEdges(document, {
      name: 'Round pocket edge',
      targetBodyId: pocket.bodyId,
      edgeHashes: [referenced.hash],
      ...(referenced.reference
        ? { edgeReferences: [referenced.reference] }
        : {}),
      size: 1
    }).document;
    const postEdge = derived.bodyRepresentations[postId]!.topology!.edges[0]!;
    // Hash-only: the selection memory records it for later carries.
    document = filletEdges(document, {
      name: 'Round post edge',
      targetBodyId: postId,
      edgeHashes: [postEdge.hash],
      size: 0.5
    }).document;
  } finally {
    probe.dispose();
  }
  return document;
}

/** Everything a projection says except its timestamp and session revision. */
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

async function freshReplay(document: ProjectDocument): Promise<DerivedState> {
  return (await adapter()).syncDocument(
    document,
    undefined,
    undefined,
    undefined,
    IDLE
  );
}

/** A session as IndexedDB would hand it back: a structured clone. */
async function capturedSession(
  document: ProjectDocument
): Promise<PersistedHistorySession> {
  const source = await adapter();
  await source.syncDocument(document, undefined, undefined, undefined, IDLE);
  const session = await source.captureHistorySession!(document);
  expect(session).not.toBeNull();
  const stored = structuredClone(session!);
  expect(isPersistedHistorySession(stored)).toBe(true);
  return stored;
}

async function reopen(
  document: ProjectDocument,
  persistedSession: PersistedHistorySession
) {
  const events: RebuildCacheEvent[] = [];
  const reopened = await adapter(events);
  const geometryReady: unknown[] = [];
  const derived = await reopened.syncDocument(
    document,
    undefined,
    undefined,
    undefined,
    {
      ...IDLE,
      persistedSession,
      onGeometryReady: (geometry) => geometryReady.push(geometry)
    }
  );
  return { reopened, derived, events, geometryReady };
}

describe('projectionMatches', () => {
  const projection = (volume: number, hash = 11, name = 'Plate') => ({
    bodyRepresentations: {
      body: {
        name: 'Display name',
        volume,
        mesh: { vertices: new Float32Array([volume]) },
        topology: {
          faces: [
            { hash, topologyId: name, triangleStart: volume, triangleCount: 3 }
          ]
        }
      }
    } as unknown as DerivedState['bodyRepresentations'],
    warnings: ['w'],
    featureWarnings: []
  });
  const signature = (...args: Parameters<typeof projection>) =>
    projectionSignature(projection(...args));

  it('accepts last-place measurement noise and ignores presentation', () => {
    expect(
      projectionMatches(
        signature(46453.13371217121),
        signature(46453.13371217123)
      )
    ).toBe(true);
  });

  it('keeps the signature from before measured bodies carried raw outer bounds', () => {
    const next = projection(10);
    Object.values(next.bodyRepresentations)[0]!.solidBounds = {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 2, z: 5 }
    };
    expect(projectionSignature(next)).toBe(signature(10));
  });

  it('refuses a different measurement, hash, name, warning or shape', () => {
    const stored = signature(46453.13371217121);
    expect(projectionMatches(stored, signature(46453.1338))).toBe(false);
    expect(projectionMatches(stored, signature(46453.13371217121, 12))).toBe(
      false
    );
    expect(
      projectionMatches(stored, signature(46453.13371217121, 11, 'Other'))
    ).toBe(false);
    expect(
      projectionMatches(
        stored,
        projectionSignature({ ...projection(46453.13371217121), warnings: [] })
      )
    ).toBe(false);
    expect(projectionMatches(stored, '{}')).toBe(false);
    expect(projectionMatches(stored, 'not json')).toBe(false);
  });
});

describe.skipIf(!supported)('persisted history sessions', () => {
  it('restores without replay and equals a fresh replay', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { reopened, derived, events } = await reopen(document, session);
    const features = listFeaturesInOrder(document).length;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'prefix-restore',
      sessionRestore: 'restored',
      restored: features,
      replayed: 0
    });
    const fresh = await freshReplay(document);
    expect(comparable(derived)).toEqual(comparable(fresh));
    // Names, lineage references and warnings, said explicitly.
    for (const [bodyId, body] of Object.entries(fresh.bodyRepresentations)) {
      const restored = derived.bodyRepresentations[bodyId as BodyId]!;
      expect(restored.topology?.faces.map((face) => face.reference)).toEqual(
        body.topology?.faces.map((face) => face.reference)
      );
      expect(restored.topology?.edges.map((edge) => edge.hash)).toEqual(
        body.topology?.edges.map((edge) => edge.hash)
      );
      expect(restored.volume).toBe(requireExactBody(body).volume);
    }
    expect(derived.warnings).toEqual(fresh.warnings);
    expect(derived.featureWarnings).toEqual(fresh.featureWarnings);

    // An appended feature restores the session's checkpoint and replays
    // only itself, and still equals a replay.
    const appended = addPrimitiveFeature(document, {
      name: 'Spacer',
      primitiveKind: 'box',
      dimensions: { width: 3, height: 3, depth: 3 }
    });
    const appendedDerived = await reopened.syncDocument(
      appended,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events[1]).toMatchObject({
      kind: 'prefix-restore',
      restored: features,
      replayed: 1
    });
    expect(comparable(appendedDerived)).toEqual(
      comparable(await freshReplay(appended))
    );
  });

  it('warms a restored kernel into the ordinary checkpoint table', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { reopened, events } = await reopen(document, session);
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(true);

    // Cancelled: the restored kernel and its checkpoint stay as they were.
    expect(
      await reopened.warmHistory!(document, {
        ...IDLE,
        cancellation: { isCancelled: () => true }
      })
    ).toBe(false);
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(true);
    await reopened.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    const features = listFeaturesInOrder(document).length;
    expect(events[1]).toMatchObject({
      kind: 'prefix-restore',
      restored: features,
      replayed: 0
    });

    expect(await reopened.warmHistory!(document, IDLE)).toBe(true);
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(false);
    // The warm table still holds the published state, so it is captured.
    expect(await reopened.captureHistorySession!(document)).not.toBeNull();

    // Editing the last feature now restores the checkpoint before it.
    const last = listFeaturesInOrder(document).at(-1)!;
    const edited = updateFeature(document, {
      featureId: last.featureId,
      data: { radius: 0.75 }
    });
    const editedDerived = await reopened.syncDocument(
      edited,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events.at(-1)).toMatchObject({
      kind: 'prefix-restore',
      restored: features - 1,
      replayed: 1
    });
    expect(comparable(editedDerived)).toEqual(
      comparable(await freshReplay(edited))
    );
  });

  it('warms only the revision the kernel holds now', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { reopened, events } = await reopen(document, session);
    // A cancelled warm-up leaves the restored state capturable.
    expect(
      await reopened.warmHistory!(document, {
        ...IDLE,
        cancellation: { isCancelled: () => true }
      })
    ).toBe(false);
    expect(await reopened.captureHistorySession!(document)).not.toBeNull();

    const appended = addPrimitiveFeature(document, {
      name: 'Spacer',
      primitiveKind: 'box',
      dimensions: { width: 3, height: 3, depth: 3 }
    });
    await reopened.syncDocument(
      appended,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(true);
    // The reopen-time revision is superseded: warming it would replay old
    // work, swap it in over the current kernel and drop its measurements.
    expect(await reopened.warmHistory!(document, IDLE)).toBe(false);
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(true);
    expect(await reopened.captureHistorySession!(appended)).not.toBeNull();
    const before = events.length;
    await reopened.syncDocument(
      appended,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events.slice(before)).toEqual([
      expect.objectContaining({ replayed: 0 })
    ]);

    expect(await reopened.warmHistory!(appended, IDLE)).toBe(true);
    expect(reopened.needsHistoryWarmup!(document.projectId)).toBe(false);
  });

  it('carries the replay budget across a restore, and never persists a worn kernel', async () => {
    let document = await filletedPart();
    const source = await adapter();
    await source.syncDocument(document, undefined, undefined, undefined, IDLE);
    const last = listFeaturesInOrder(document).at(-1)!;
    for (const radius of [0.6, 0.7, 0.8]) {
      document = updateFeature(document, {
        featureId: last.featureId,
        data: { radius }
      });
      await source.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        IDLE
      );
    }
    const session = structuredClone(
      (await source.captureHistorySession!(document))!
    );
    expect(isPersistedHistorySession(session)).toBe(true);
    expect(session.replayWork).toBeGreaterThan(0);

    // The restored arena holds what those replays retired: its budget
    // continues where the captured kernel's stopped, not at zero.
    const { reopened } = await reopen(document, session);
    expect((await reopened.captureHistorySession!(document))?.replayWork).toBe(
      session.replayWork
    );

    // Past half the budget it is not persisted: the next reopen replays into
    // a fresh kernel, and that one is captured instead.
    const worn = { ...session, replayWork: MAX_HISTORY_REPLAY_WORK / 2 };
    const { reopened: wornReopen, events } = await reopen(document, worn);
    expect(events[0]!.sessionRestore).toBe('restored');
    expect(await wornReopen.captureHistorySession!(document)).toBeNull();
    expect(isPersistedHistorySession({ ...session, replayWork: -1 })).toBe(
      false
    );
  });

  it('captures nothing but the complete state the last sync published', async () => {
    const document = await filletedPart();
    const source = await adapter();
    await source.syncDocument(document, undefined, undefined, undefined, IDLE);
    const last = listFeaturesInOrder(document).at(-1)!;
    const other = updateFeature(document, {
      featureId: last.featureId,
      data: { radius: 0.6 }
    });
    // Another document than the kernel's current state.
    expect(await source.captureHistorySession!(other)).toBeNull();
    // A drag preview moves the kernel away from the published state.
    await source.previewGeometry(other);
    expect(await source.captureHistorySession!(other)).toBeNull();
    expect(await source.captureHistorySession!(document)).toBeNull();
    // An edit's proposal is never persisted.
    await source.syncDocument(other, undefined, undefined, undefined, {
      ...IDLE,
      proposeCarry: true
    });
    expect(await source.captureHistorySession!(other)).toBeNull();
    await source.syncDocument(other, undefined, undefined, undefined, IDLE);
    expect(await source.captureHistorySession!(other)).not.toBeNull();
  });

  it.each([
    [
      'another document revision',
      (session: PersistedHistorySession) => session,
      true
    ],
    [
      'another kernel build',
      (session: PersistedHistorySession) => ({
        ...session,
        kernelBuildId: `${session.kernelBuildId}+other`
      }),
      false
    ],
    [
      'damaged kernel bytes',
      (session: PersistedHistorySession) => {
        const kernelBytes = session.kernelBytes.slice();
        kernelBytes[kernelBytes.length >> 1]! ^= 0x5a;
        return { ...session, kernelBytes };
      },
      false
    ],
    [
      'truncated kernel bytes',
      (session: PersistedHistorySession) => ({
        ...session,
        kernelBytes: session.kernelBytes.slice(0, 64)
      }),
      false
    ],
    [
      'another scope',
      (session: PersistedHistorySession) => ({
        ...session,
        scopeKey: `${session.scopeKey} `
      }),
      false
    ]
  ])('replays for %s', async (_case, damage, editDocument) => {
    let document = await filletedPart();
    const session = damage(await capturedSession(document));
    if (editDocument) {
      const last = listFeaturesInOrder(document).at(-1)!;
      document = updateFeature(document, {
        featureId: last.featureId,
        data: { radius: 0.6 }
      });
    }
    const { derived, events, geometryReady } = await reopen(document, session);
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('full-rebuild');
    expect(events[0]!.sessionRestore).toBeUndefined();
    expect(geometryReady.length).toBe(1);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it.each([
    [
      'a projection it was not captured with',
      (session: PersistedHistorySession) => ({
        ...session,
        // One face or edge hash off by one.
        projectionSignature: session.projectionSignature.replace(
          /"hash":(\d+)/,
          (_match, hash: string) => `"hash":${Number(hash) + 1}`
        )
      })
    ],
    [
      'a build state that disagrees with its kernel',
      (session: PersistedHistorySession) => {
        const shapes = new Map(session.build.shapes);
        const [first] = shapes.keys();
        shapes.delete(first!);
        return { ...session, build: { ...session.build, shapes } };
      }
    ]
  ])('rejects %s before publishing and replays', async (_case, damage) => {
    const document = await filletedPart();
    const session = damage(await capturedSession(document));
    const { derived, events, geometryReady } = await reopen(document, session);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'full-rebuild',
      sessionRestore: 'rejected',
      restored: 0
    });
    // Only the replay's geometry was ever published.
    expect(geometryReady.length).toBe(1);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it('drops a restore cancelled before its projection was matched', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const events: RebuildCacheEvent[] = [];
    const reopened = await adapter(events);
    let cancelled = false;
    await expect(
      reopened.syncDocument(document, undefined, undefined, undefined, {
        ...IDLE,
        persistedSession: session,
        // Superseded once the restored build has started measuring.
        cancellation: { isCancelled: () => cancelled },
        yieldControl: () => {
          cancelled = true;
        }
      })
    ).rejects.toMatchObject({ category: 'cancelled' });
    expect(reopened.hasHistoryFor!(document.projectId)).toBe(false);
    // The next sync replays; it never builds on the unmatched kernel.
    const derived = await reopened.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('full-rebuild');
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it("reuses the capturing session's independent results on the first edit", async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    expect(session.reuse?.primitives.length).toBeGreaterThan(0);
    // The Post is independent of the pocketed plate: a session that knows
    // the plate's two primitives need not rebuild them.
    const post = listFeaturesInOrder(document).find(
      (feature) => feature.name === 'Post'
    )!;
    const edited = updateFeature(document, {
      featureId: post.featureId,
      data: { dimensions: { width: 7, height: 6, depth: 12 } }
    });
    const features = listFeaturesInOrder(document).length;
    const firstEdit = async (stored: PersistedHistorySession) => {
      const { reopened, events } = await reopen(document, stored);
      expect(events[0]!.sessionRestore).toBe('restored');
      const derived = await reopened.syncDocument(
        edited,
        undefined,
        undefined,
        undefined,
        IDLE
      );
      return { derived, event: events[1]! };
    };
    // A record written before the tables existed replays everything.
    const {
      reuse: _reuse,
      reuseDigest: _reuseDigest,
      ...withoutReuse
    } = session;
    const before = await firstEdit(withoutReuse);
    expect(before.event).toMatchObject({ replayed: features, restored: 0 });
    const after = await firstEdit(session);
    expect(after.event.kind).toBe('independent-reuse');
    expect(
      (after.event.reusedPrimitives ?? 0) +
        (after.event.reusedPreparedFeatures ?? 0)
    ).toBeGreaterThanOrEqual(2);
    expect(after.event.replayed).toBeLessThan(before.event.replayed);
    const fresh = comparable(await freshReplay(edited));
    expect(comparable(after.derived)).toEqual(fresh);
    expect(comparable(before.derived)).toEqual(fresh);
  });

  it('drops reuse entries that no longer match the restored history', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    // Damaged into another shape: the whole record is refused.
    expect(
      isPersistedHistorySession({
        ...session,
        reuse: { primitives: [['x', { index: 'a' }]], prepared: [] }
      })
    ).toBe(false);
    // A stale digest is only that entry's miss: the restore still matches
    // and the edit replays what the entry would have reused.
    const stale = structuredClone(session);
    for (const [, entry] of stale.reuse!.primitives) entry.digest += '-stale';
    for (const [, entry] of stale.reuse!.prepared) entry.digest += '-stale';
    stale.reuseDigest = reuseStateDigest(stale.reuse!)!;
    expect(isPersistedHistorySession(stale)).toBe(true);
    const { reopened, events } = await reopen(document, stale);
    expect(events[0]!.sessionRestore).toBe('restored');
    const plate = listFeaturesInOrder(document)[0]!;
    const edited = updateFeature(document, {
      featureId: plate.featureId,
      data: { dimensions: { width: 41, height: 24, depth: 10 } }
    });
    const derived = await reopened.syncDocument(
      edited,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events[1]!.reusedPrimitives ?? 0).toBe(0);
    expect(comparable(derived)).toEqual(comparable(await freshReplay(edited)));
  });

  it('never trusts damaged reuse tables', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const features = listFeaturesInOrder(document);
    const post = features.find((feature) => feature.name === 'Post')!;
    const edited = updateFeature(document, {
      featureId: post.featureId,
      data: { dimensions: { width: 7, height: 6, depth: 12 } }
    });
    // Another valid solid swapped into an entry, digest left as stored: the
    // tables no longer match their digest and are dropped whole, so the
    // first edit replays and still equals a fresh replay.
    const swapped = structuredClone(session);
    const [first, second] = swapped.reuse!.primitives;
    expect(second).toBeDefined();
    [first![1].shape, second![1].shape] = [second![1].shape, first![1].shape];
    expect(isPersistedHistorySession(swapped)).toBe(true);
    const { reopened, events } = await reopen(document, swapped);
    expect(events[0]!.sessionRestore).toBe('restored');
    const derived = await reopened.syncDocument(
      edited,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    expect(events[1]!.reusedPrimitives ?? 0).toBe(0);
    expect(comparable(derived)).toEqual(comparable(await freshReplay(edited)));

    // A lineage table turned into a plain object that encodes like a map
    // is refused, and no longer shares the table's digest.
    const objectLineage = structuredClone(session);
    const entry = objectLineage.reuse!.primitives.find(
      ([, candidate]) => candidate.shape.lineage
    )?.[1];
    expect(entry).toBeDefined();
    const references = entry!.shape.lineage!.faceReferences;
    (entry!.shape.lineage as { faceReferences: unknown }).faceReferences = {
      $map: [...references]
    };
    expect(reuseStateDigest(objectLineage.reuse!)).not.toBe(
      session.reuseDigest
    );
    expect(isPersistedHistorySession(objectLineage)).toBe(false);

    // Shapes the import could not read are refused with the record.
    const prepared = (patch: Record<string, unknown>) => ({
      ...session,
      reuse: {
        primitives: [],
        prepared: [
          [
            'feature',
            {
              index: 1,
              digest: 'd',
              inputs: [
                {
                  bodyId: 'tool',
                  shape: { solids: [3] },
                  consumed: false,
                  mesh: false,
                  partialRevolve: false
                }
              ],
              shapes: new Map([['tool', { solids: [4] }]]),
              consumed: [],
              mesh: [],
              partialRevolve: [],
              ...patch
            }
          ]
        ]
      }
    });
    expect(isPersistedHistorySession(prepared({}))).toBe(true);
    // Consuming a body it neither reads nor makes.
    expect(isPersistedHistorySession(prepared({ consumed: ['other'] }))).toBe(
      false
    );
    expect(isPersistedHistorySession(prepared({ inputs: [null] }))).toBe(false);
    // A hole survives structured clone and skips `every`.
    expect(
      isPersistedHistorySession(
        structuredClone({
          ...session,
          reuse: { primitives: new Array(1), prepared: [] }
        })
      )
    ).toBe(false);
    // Tables without a digest, or a digest without tables, are refused.
    const { reuseDigest: _digest, ...undigested } = session;
    expect(isPersistedHistorySession(undigested)).toBe(false);
    const { reuse: _tables, ...tableless } = session;
    expect(isPersistedHistorySession(tableless)).toBe(false);
  });

  it('replays a session recorded before its build listed sketch projection bodies', async () => {
    // I01: a sketch's linked projections can follow only the bodies the
    // build lists for it. A record from before that list existed must not
    // restore as complete, or the reopened model would publish none and the
    // Project hover would stay dark on edges a click projects.
    const box = addPrimitiveFeature(
      createProjectDocument('Session sketch', user),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    const sketched = addSketchFeature(box, {
      name: 'Top sketch',
      planeRef: { type: 'canonical', plane: 'XY', offset: 5 },
      objects: [{ objectKind: 'circle', centerX: 4, centerY: 4, radius: 1 }]
    });
    const document = sketched.document;
    const listed = { [sketched.sketchId]: [document.bodyOrder[0]!] };
    const session = await capturedSession(document);
    const restored = await reopen(document, session);
    expect(restored.events[0]).toMatchObject({ sessionRestore: 'restored' });
    expect(restored.derived.sketchProjectionBodies).toEqual(listed);

    const { sketchProjectionBodies: _absent, ...olderBuild } = session.build;
    const older = {
      ...session,
      format: 2 as unknown as PersistedHistorySession['format'],
      build: olderBuild
    };
    expect(isPersistedHistorySession(older)).toBe(false);
    const { derived, events } = await reopen(document, older);
    expect(events[0]!.kind).toBe('full-rebuild');
    expect(events[0]!.sessionRestore).toBeUndefined();
    expect(derived.sketchProjectionBodies).toEqual(listed);
  });

  it('ignores a session for another project', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { events } = await reopen(document, {
      ...session,
      projectId: `${session.projectId}-other`
    });
    expect(events[0]!.kind).toBe('full-rebuild');
    expect(events[0]!.sessionRestore).toBeUndefined();
  });
});
