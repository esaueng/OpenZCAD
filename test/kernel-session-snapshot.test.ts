import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createFeatureOnlyIds,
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
  requireExactBody,
  toUserId,
  type BodyId,
  encodeImportedMeshPayload,
  type DerivedState,
  type GeometryReadyState,
  type ImportedSourceReference,
  type ProjectDocument
} from '@openzcad/shared';
import {
  kernelSnapshotSupport,
  measurementsDigest,
  projectionSignature,
  reuseStateDigest,
  type PersistedBodyMeasurement
} from '../packages/kernel-adapter/src/exact-session-snapshot';
import {
  projectionMatches,
  referenceMeshesDigest
} from '../packages/kernel-adapter/src/exact-session-restore';
import type * as RestoreModule from '../packages/kernel-adapter/src/exact-session-restore';
import type { RebuildProgress } from '../packages/kernel-adapter/src/rebuild-progress';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { MAX_HISTORY_REPLAY_WORK } from '../packages/kernel-adapter/src/exact-history-cache';
import { coincidentBoxSoup } from './support/mesh-import-fixtures';
import { extrudedBlock } from './support/m10-blocks';
import { faceRef } from '../apps/web/src/lib/inPlace/datumPicks';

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

/**
 * Reopens `document` from `persistedSession`, shown body by body as for a
 * project whose remembered camera keeps still (`progressiveRestore`) unless
 * `progressive` is false.
 */
async function reopen(
  document: ProjectDocument,
  persistedSession: PersistedHistorySession,
  progressive = true
) {
  const events: RebuildCacheEvent[] = [];
  const reopened = await adapter(events);
  const geometryReady: GeometryReadyState[] = [];
  const progress: RebuildProgress[] = [];
  const derived = await reopened.syncDocument(
    document,
    (entry) => progress.push(entry),
    undefined,
    undefined,
    {
      ...IDLE,
      persistedSession,
      ...(progressive ? { progressiveRestore: true } : {}),
      onGeometryReady: (geometry) => geometryReady.push(geometry)
    }
  );
  return { reopened, derived, events, geometryReady, progress };
}

/**
 * What the worker stores after a restore of `document` fell back to a
 * replay: a capture of the replayed kernel, written over the record. It
 * restores on the next reopen without replaying anything.
 */
async function recapturedRestores(
  reopened: ExactKernelAdapter,
  document: ProjectDocument
) {
  const recaptured = await reopened.captureHistorySession!(document);
  expect(recaptured).not.toBeNull();
  const { derived, events } = await reopen(
    document,
    structuredClone(recaptured!)
  );
  expect(events[0]!.sessionRestore).toBe('restored');
  expect(events[0]!.replayed).toBe(0);
  expect(comparable(derived)).toEqual(comparable(await freshReplay(document)));
}

/** Bodies whose analysis ran (their volume was measured) in a sync. */
function analysedBodies(progress: readonly RebuildProgress[]) {
  return progress.filter(
    (entry) => entry.status === 'completed' && entry.name.endsWith(': Volume')
  ).length;
}

/** Ids of the bodies a publication showed. */
const shownBodies = (geometry: GeometryReadyState) =>
  Object.keys(geometry.bodyRepresentations).sort();

/**
 * What a refused restore published: whatever it showed before the refusal,
 * then an empty publication withdrawing it, then the replay's geometry;
 * or, refused before showing anything, only the replay's.
 */
function refusedPublications(
  geometryReady: readonly GeometryReadyState[],
  replayed: DerivedState
) {
  const replay = geometryReady.at(-1)!;
  expect(shownBodies(replay)).toEqual(
    Object.keys(replayed.bodyRepresentations).sort()
  );
  if (geometryReady.length === 1) return [];
  const withdrawn = geometryReady.at(-2)!;
  expect(withdrawn.bodyRepresentations).toEqual({});
  const restored = geometryReady.slice(0, -2);
  expect(restored.length).toBeGreaterThan(0);
  for (const geometry of restored)
    expect(Object.keys(geometry.bodyRepresentations).length).toBeGreaterThan(0);
  return restored;
}

/** A session with its measurements changed and their digest made again. */
function remeasured(
  session: PersistedHistorySession,
  change: (measurements: PersistedBodyMeasurement[]) => void
): PersistedHistorySession {
  const damaged = structuredClone(session);
  change(damaged.measurements!);
  damaged.measurementsDigest = measurementsDigest(damaged.measurements!)!;
  return damaged;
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

  it('lets the next project rebuild while close waits for the session module', async () => {
    const source = await adapter();
    const part = (name: string) =>
      addPrimitiveFeature(createProjectDocument(name, user), {
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      });
    const a = part('A');
    const b = part('B');
    await source.syncDocument(a);
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => (release = resolve));
    const loading = vi.fn();
    vi.doMock(
      '../packages/kernel-adapter/src/exact-session-restore',
      async (importOriginal) => {
        loading();
        await stalled;
        return importOriginal<typeof RestoreModule>();
      }
    );
    const capture = source.captureHistorySession!(a);
    let rebuild: Promise<DerivedState> | undefined;
    try {
      await vi.waitFor(() => expect(loading).toHaveBeenCalledOnce());
      rebuild = source.syncDocument(b);
      await vi.waitFor(() =>
        expect(source.hasHistoryFor!(b.projectId)).toBe(true)
      );
      expect((await rebuild).warnings).toEqual([]);
    } finally {
      release();
      await Promise.allSettled([capture, rebuild]);
      vi.doUnmock('../packages/kernel-adapter/src/exact-session-restore');
    }
    expect(await capture).toBeNull();
    // Input may arrive before its rebuild reaches the adapter, for example
    // while the worker is checking storage for the next project.
    expect(
      await source.captureHistorySession!(b, async () => false)
    ).toBeNull();
    expect((await source.captureHistorySession!(b))?.projectId).toBe(
      b.projectId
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
      true,
      undefined
    ],
    [
      'another kernel build',
      (session: PersistedHistorySession) => ({
        ...session,
        kernelBuildId: `${session.kernelBuildId}+other`
      }),
      false,
      'rejected'
    ],
    [
      'damaged kernel bytes',
      (session: PersistedHistorySession) => {
        const kernelBytes = session.kernelBytes.slice();
        kernelBytes[kernelBytes.length >> 1]! ^= 0x5a;
        return { ...session, kernelBytes };
      },
      false,
      'rejected'
    ],
    [
      'truncated kernel bytes',
      (session: PersistedHistorySession) => ({
        ...session,
        kernelBytes: session.kernelBytes.slice(0, 64)
      }),
      false,
      'rejected'
    ],
    [
      'another scope',
      (session: PersistedHistorySession) => ({
        ...session,
        scopeKey: `${session.scopeKey} `
      }),
      false,
      undefined
    ]
  ])('replays for %s', async (_case, damage, editDocument, outcome) => {
    let document = await filletedPart();
    const session = damage(await capturedSession(document));
    if (editDocument) {
      const last = listFeaturesInOrder(document).at(-1)!;
      document = updateFeature(document, {
        featureId: last.featureId,
        data: { radius: 0.6 }
      });
    }
    const { reopened, derived, events, geometryReady } = await reopen(
      document,
      session
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('full-rebuild');
    // Not this document's session: never offered. This document's session
    // whose bytes cannot be restored (the worker's store keys a session by
    // the kernel build, so another build id is damage too) fails: the
    // worker replaces it with a capture of the replay.
    expect(events[0]!.sessionRestore).toBe(outcome);
    expect(geometryReady.length).toBe(1);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
    if (outcome === 'rejected') await recapturedRestores(reopened, document);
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
    ],
    [
      'warnings it was not captured with',
      (session: PersistedHistorySession) => {
        const signature = JSON.parse(session.projectionSignature) as {
          warnings: string[];
        };
        signature.warnings = [...signature.warnings, 'Not this model.'];
        return { ...session, projectionSignature: JSON.stringify(signature) };
      }
    ]
  ])(
    'refuses %s, withdraws whatever it showed and replays',
    async (_case, damage) => {
      const document = await filletedPart();
      const session = damage(await capturedSession(document));
      const { reopened, derived, events, geometryReady } = await reopen(
        document,
        session
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: 'full-rebuild',
        sessionRestore: 'rejected',
        restored: 0
      });
      const fresh = await freshReplay(document);
      refusedPublications(geometryReady, fresh);
      expect(comparable(derived)).toEqual(comparable(fresh));
      await recapturedRestores(reopened, document);
    }
  );

  it('never shows a restored body that disagrees with its captured projection', async () => {
    const document = await filletedPart();
    const captured = await capturedSession(document);
    const signature = JSON.parse(captured.projectionSignature) as {
      bodies: Record<string, { faceCount: number }>;
    };
    // The last body measured: every body before it is shown first.
    const damagedId = document.bodyOrder
      .filter((bodyId) => bodyId in signature.bodies)
      .at(-1)!;
    signature.bodies[damagedId]!.faceCount += 1;
    const session = {
      ...captured,
      projectionSignature: JSON.stringify(signature)
    };
    const { derived, events, geometryReady } = await reopen(document, session);
    expect(events[0]!.sessionRestore).toBe('rejected');
    const fresh = await freshReplay(document);
    const restored = refusedPublications(geometryReady, fresh);
    expect(restored.length).toBeGreaterThan(0);
    for (const geometry of restored)
      expect(shownBodies(geometry)).not.toContain(damagedId);
    expect(comparable(derived)).toEqual(comparable(fresh));
  });

  it('replays when its matching code cannot load, and its recapture restores', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    // Like any failed restore, a failed fetch of the lazy chunk replays;
    // the worker then stores a capture of the replay over the record.
    vi.doMock('../packages/kernel-adapter/src/exact-session-restore', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    let reopened: ExactKernelAdapter;
    try {
      const reopening = await reopen(document, session);
      reopened = reopening.reopened;
      expect(reopening.events[0]!.sessionRestore).toBe('rejected');
      expect(comparable(reopening.derived)).toEqual(
        comparable(await freshReplay(document))
      );
    } finally {
      vi.doUnmock('../packages/kernel-adapter/src/exact-session-restore');
    }
    await recapturedRestores(reopened, document);
  });

  it.each<[string, (shape: Record<string, unknown>) => unknown]>([
    ['lost a shape', () => null],
    ['emptied a shape', () => ({})],
    ['lost a shape’s solids', ({ solids: _solids, ...rest }) => rest],
    ['typed a solid handle wrong', (shape) => ({ ...shape, solids: ['1'] })],
    // Well formed at the top, so it passes the shape check and fails only
    // when the restore copies the seeded checkpoint.
    [
      'typed native vertices wrong',
      (shape) => ({
        ...shape,
        nativeVertices: {
          bySolid: new Map([[(shape.solids as number[])[0], 7]]),
          withheldBySolid: new Map()
        }
      })
    ]
  ])(
    'replays a session whose stored build %s, and its recapture restores',
    async (_case, damage) => {
      const document = await filletedPart();
      const captured = await capturedSession(document);
      const shapes = new Map(captured.build.shapes);
      // Storage damage the session's structural check does not read.
      const [bodyId, shape] = [...shapes][0]!;
      shapes.set(
        bodyId,
        damage(shape as unknown as Record<string, unknown>) as typeof shape
      );
      const session = { ...captured, build: { ...captured.build, shapes } };
      expect(isPersistedHistorySession(session)).toBe(true);
      const { reopened, derived, events } = await reopen(document, session);
      expect(events[0]!.sessionRestore).toBe('rejected');
      expect(comparable(derived)).toEqual(
        comparable(await freshReplay(document))
      );
      await recapturedRestores(reopened, document);
    }
  );

  it.each<[string, (session: PersistedHistorySession) => () => void]>([
    [
      // A planar face's normal could not be read once: the restored body
      // looks unlike its captured one, though the record is sound.
      'a face normal it could not read once',
      () => {
        const normal = vi
          .spyOn(RemusKernel.prototype, 'getFaceNormal')
          .mockImplementationOnce(() => {
            throw new Error('transient kernel failure');
          });
        return () => normal.mockRestore();
      }
    ],
    [
      // Passes every structural check; the kernel refuses the handle.
      'a solid handle out of range',
      (session) => {
        const [bodyId, shape] = [...session.build.shapes][0]!;
        session.build.shapes.set(bodyId, {
          ...shape,
          solids: [2 ** 31 - 7]
        });
        return () => undefined;
      }
    ]
  ])(
    'replays a session restored with %s, and its recapture restores',
    async (_case, fault) => {
      const document = await filletedPart();
      const session = await capturedSession(document);
      const restore = fault(session);
      let reopened: ExactKernelAdapter;
      try {
        const reopening = await reopen(document, session);
        reopened = reopening.reopened;
        expect(reopening.events[0]!.sessionRestore).toBe('rejected');
        expect(comparable(reopening.derived)).toEqual(
          comparable(await freshReplay(document))
        );
      } finally {
        restore();
      }
      await recapturedRestores(reopened, document);
    }
  );

  it('stops a superseded restore once its code loads, and keeps the session', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    let superseded = false;
    const checked = vi.fn();
    // The project is switched while the restore's code is loading.
    vi.doMock(
      '../packages/kernel-adapter/src/exact-session-restore',
      async (importOriginal) => {
        const actual = await importOriginal<typeof RestoreModule>();
        superseded = true;
        return {
          ...actual,
          buildShapesWellFormed: (
            ...args: Parameters<typeof actual.buildShapesWellFormed>
          ) => {
            checked();
            return actual.buildShapesWellFormed(...args);
          }
        };
      }
    );
    const events: RebuildCacheEvent[] = [];
    try {
      const reopened = await adapter(events);
      await expect(
        reopened.syncDocument(document, undefined, undefined, undefined, {
          ...IDLE,
          persistedSession: session,
          progressiveRestore: true,
          cancellation: { isCancelled: () => superseded }
        })
      ).rejects.toThrow(/cancel/i);
    } finally {
      vi.doUnmock('../packages/kernel-adapter/src/exact-session-restore');
    }
    expect(superseded).toBe(true);
    // Stopped before reading the stored shapes, hashing their meshes or
    // decoding the kernel bytes.
    expect(checked).not.toHaveBeenCalled();
    expect(events.map((event) => event.sessionRestore)).not.toContain(
      'rejected'
    );
    const { events: after } = await reopen(document, session);
    expect(after[0]!.sessionRestore).toBe('restored');
  });

  it.each<[string, (session: PersistedHistorySession) => () => void]>([
    [
      'decoding its kernel bytes',
      () => {
        const decode = vi
          .spyOn(
            RemusKernel as unknown as { fromSnapshot: () => never },
            'fromSnapshot'
          )
          .mockImplementationOnce(() => {
            throw new RangeError('WebAssembly.Memory.grow(): out of memory');
          });
        return () => decode.mockRestore();
      }
    ],
    [
      'allocating its checkpoint',
      () => {
        const allocate = vi
          .spyOn(RemusKernel.prototype, 'checkpoint')
          .mockImplementationOnce(() => {
            throw new RangeError('WebAssembly.Memory.grow(): out of memory');
          });
        return () => allocate.mockRestore();
      }
    ],
    [
      'copying its build state',
      (session) => {
        // The first copy of the stored solids runs out of memory.
        const [shape] = session.build.shapes.values();
        const solids = shape!.solids;
        let failed = false;
        Object.defineProperty(solids, Symbol.iterator, {
          configurable: true,
          value: function* () {
            if (!failed) {
              failed = true;
              throw new RangeError('Array buffer allocation failed');
            }
            yield* Array.prototype.values.call(solids);
          }
        });
        return () =>
          delete (solids as { [Symbol.iterator]?: unknown })[Symbol.iterator];
      }
    ]
  ])(
    'replays a session whose restore runs out of memory %s, and its recapture restores',
    async (_case, exhaust) => {
      // Another project's kernel is still held while a reopen decodes and
      // allocates. The record may be sound, so it is replaced by a capture
      // of the replay, never dropped without one.
      const document = await filletedPart();
      const session = await capturedSession(document);
      const restore = exhaust(session);
      let reopened: ExactKernelAdapter;
      try {
        const reopening = await reopen(document, session);
        reopened = reopening.reopened;
        expect(reopening.events[0]!.sessionRestore).toBe('rejected');
        expect(comparable(reopening.derived)).toEqual(
          comparable(await freshReplay(document))
        );
      } finally {
        restore();
      }
      await recapturedRestores(reopened, document);
    }
  );

  it('reports a refused session only on the sync that was offered it', async () => {
    // Project A's damaged session is refused, and A's fallback replay is
    // superseded by a switch to project B, whose own session is not
    // adopted (another revision). B's sync must not report A's refusal:
    // the worker would apply it to B's session.
    const a = await filletedPart();
    const captured = await capturedSession(a);
    const shapes = new Map(captured.build.shapes);
    const [damagedId] = shapes.keys();
    shapes.set(damagedId!, {} as never);
    const damagedA = { ...captured, build: { ...captured.build, shapes } };
    let b = await filletedPart();
    const sessionB = await capturedSession(b);
    const last = listFeaturesInOrder(b).at(-1)!;
    b = updateFeature(b, { featureId: last.featureId, data: { radius: 0.6 } });

    let switched = false;
    vi.doMock(
      '../packages/kernel-adapter/src/exact-session-restore',
      async (importOriginal) => {
        const actual = await importOriginal<typeof RestoreModule>();
        return {
          ...actual,
          // The switch lands once A's session has been refused.
          buildShapesWellFormed: (
            ...args: Parameters<typeof actual.buildShapesWellFormed>
          ) => {
            const wellFormed = actual.buildShapesWellFormed(...args);
            switched = true;
            return wellFormed;
          }
        };
      }
    );
    const events: RebuildCacheEvent[] = [];
    const shared = await adapter(events);
    try {
      await expect(
        shared.syncDocument(a, undefined, undefined, undefined, {
          ...IDLE,
          persistedSession: damagedA,
          cancellation: { isCancelled: () => switched }
        })
      ).rejects.toThrow(/cancel/i);
    } finally {
      vi.doUnmock('../packages/kernel-adapter/src/exact-session-restore');
    }
    expect(switched).toBe(true);
    const derived = await shared.syncDocument(
      b,
      undefined,
      undefined,
      undefined,
      { ...IDLE, persistedSession: sessionB }
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.sessionRestore).toBeUndefined();
    expect(comparable(derived)).toEqual(comparable(await freshReplay(b)));
  });

  it('shows nothing before the complete projection unless asked to show it body by body', async () => {
    // A project with no remembered camera frames its first bodies: the
    // viewer would remember that partial fit. Its restore publishes nothing
    // early, as before restores were progressive: the complete projection
    // is the sync's result.
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { derived, events, geometryReady } = await reopen(
      document,
      session,
      false
    );
    expect(events[0]!.sessionRestore).toBe('restored');
    expect(geometryReady).toEqual([]);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it('never shows part of a refused restore unless asked to show it body by body', async () => {
    const document = await filletedPart();
    const captured = await capturedSession(document);
    const signature = JSON.parse(captured.projectionSignature) as {
      bodies: Record<string, { faceCount: number }>;
    };
    const damagedId = document.bodyOrder
      .filter((bodyId) => bodyId in signature.bodies)
      .at(-1)!;
    signature.bodies[damagedId]!.faceCount += 1;
    const { derived, events, geometryReady } = await reopen(
      document,
      { ...captured, projectionSignature: JSON.stringify(signature) },
      false
    );
    expect(events[0]!.sessionRestore).toBe('rejected');
    const all = Object.keys(derived.bodyRepresentations).sort();
    // The replay's own publications only: no restored part, no withdrawal.
    expect(geometryReady.length).toBeGreaterThan(0);
    for (const geometry of geometryReady)
      expect(shownBodies(geometry)).toEqual(all);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it('shows restored geometry before its analysis, and then the complete projection', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const { derived, events, geometryReady } = await reopen(document, session);
    expect(events[0]!.sessionRestore).toBe('restored');
    const all = Object.keys(derived.bodyRepresentations).sort();
    // The first body at once, the rest by the end of the display pass.
    expect(geometryReady.length).toBeGreaterThan(1);
    expect(shownBodies(geometryReady[0]!)).toHaveLength(1);
    expect(shownBodies(geometryReady.at(-1)!)).toEqual(all);
    for (let index = 1; index < geometryReady.length; index += 1)
      expect(shownBodies(geometryReady[index]!)).toEqual(
        expect.arrayContaining(shownBodies(geometryReady[index - 1]!))
      );
    for (const geometry of geometryReady) {
      expect(geometry.analysis).toBe('pending');
      for (const [bodyId, body] of Object.entries(
        geometry.bodyRepresentations
      )) {
        const complete = derived.bodyRepresentations[bodyId as BodyId]!;
        expect('volume' in body).toBe(false);
        expect(body.mesh.indices).toEqual(complete.mesh.indices);
        expect(body.mesh.vertices).toEqual(complete.mesh.vertices);
      }
    }
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it('stops showing body by body where the stream would resend the whole model', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const restoreWith = async (persistedSession: PersistedHistorySession) => {
      const geometryReady: GeometryReadyState[] = [];
      const reopened = await createExactKernelAdapter({
        restorePublicationMeshBytes: 1
      });
      adapters.push(reopened);
      const derived = await reopened.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        {
          ...IDLE,
          persistedSession,
          progressiveRestore: true,
          onGeometryReady: (geometry) => geometryReady.push(geometry)
        }
      );
      return { derived, geometryReady };
    };
    const fresh = comparable(await freshReplay(document));
    // Every measurement served: the first body at once, the rest with the
    // complete projection, which follows immediately.
    const served = await restoreWith(session);
    expect(
      served.geometryReady.map(shownBodies).map((ids) => ids.length)
    ).toEqual([1]);
    expect(comparable(served.derived)).toEqual(fresh);
    // One body still to analyse: the whole model at the end of the display
    // pass, once, before its analysis runs.
    const analysing = await restoreWith(
      remeasured(session, (measurements) => {
        measurements[0]!.volume *= 2;
      })
    );
    expect(analysing.geometryReady).toHaveLength(2);
    expect(shownBodies(analysing.geometryReady[1]!)).toEqual(
      Object.keys(analysing.derived.bodyRepresentations).sort()
    );
    expect(comparable(analysing.derived)).toEqual(fresh);
  });

  it('never sends a restored model again when the end of its display pass adds nothing', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Session single', user),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 24, depth: 10 }
      }
    );
    const session = await capturedSession(document);
    const geometryReady: GeometryReadyState[] = [];
    const reopened = await createExactKernelAdapter({
      restorePublicationMeshBytes: 1
    });
    adapters.push(reopened);
    // Its one measurement analysed again: the display pass ends with
    // analysis still to run, and nothing new to show.
    const derived = await reopened.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      {
        ...IDLE,
        persistedSession: remeasured(session, (measurements) => {
          measurements[0]!.volume *= 2;
        }),
        progressiveRestore: true,
        onGeometryReady: (geometry) => geometryReady.push(geometry)
      }
    );
    expect(geometryReady.map(shownBodies)).toEqual([document.bodyOrder]);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it('serves the measurements stored with a matching session', async () => {
    const document = await filletedPart();
    const session = await capturedSession(document);
    const stored = session.measurements!.length;
    expect(stored).toBeGreaterThan(0);
    const { derived, events, progress } = await reopen(document, session);
    expect(events[0]).toMatchObject({
      sessionRestore: 'restored',
      storedMeasurements: stored
    });
    expect(analysedBodies(progress)).toBe(0);
    expect(comparable(derived)).toEqual(
      comparable(await freshReplay(document))
    );
  });

  it.each([
    [
      'a damaged digest',
      (session: PersistedHistorySession) => ({
        ...session,
        measurementsDigest: `${session.measurementsDigest}0`
      }),
      'all'
    ],
    [
      'measurements of another shape',
      (session: PersistedHistorySession) => ({
        ...session,
        measurements: 'damaged' as unknown as PersistedBodyMeasurement[]
      }),
      'all'
    ],
    [
      'measurements without their digest',
      (session: PersistedHistorySession) => {
        const { measurementsDigest: _digest, ...rest } = session;
        return rest;
      },
      'all'
    ],
    [
      'another volume',
      (session: PersistedHistorySession) =>
        remeasured(session, (measurements) => {
          measurements[0]!.volume *= 1.000001;
        }),
      'one'
    ],
    [
      'other analysis inputs',
      (session: PersistedHistorySession) =>
        remeasured(session, (measurements) => {
          measurements[0]!.inputKey += ' ';
        }),
      'one'
    ],
    [
      'an analysis result the projection does not have',
      (session: PersistedHistorySession) =>
        remeasured(session, (measurements) => {
          measurements[0]!.topology.opposingPlanarFacePairs = [];
        }),
      'one'
    ],
    [
      'a field analysis does not write',
      (session: PersistedHistorySession) =>
        remeasured(session, (measurements) => {
          (measurements[0]!.topology as Record<string, unknown>).faces = [];
        }),
      // A record of another shape drops them all, as damage does.
      'all'
    ],
    [
      'a body listed twice',
      (session: PersistedHistorySession) =>
        remeasured(session, (measurements) => {
          measurements.push(structuredClone(measurements[0]!));
        }),
      'one'
    ]
  ])(
    'measures again for %s, and still restores',
    async (_case, damage, scope) => {
      const document = await filletedPart();
      const session = await capturedSession(document);
      const damaged = damage(session);
      // Measurements never cost the restore itself.
      expect(isPersistedHistorySession(damaged)).toBe(true);
      const { derived, events, progress } = await reopen(document, damaged);
      const stored = session.measurements!.length;
      const ignored = scope === 'all' ? stored : 1;
      expect(events[0]!.sessionRestore).toBe('restored');
      expect(events[0]!.storedMeasurements ?? 0).toBe(stored - ignored);
      expect(analysedBodies(progress)).toBe(ignored);
      expect(comparable(derived)).toEqual(
        comparable(await freshReplay(document))
      );
    }
  );

  it("serves an imported body's stored recognition only while it is the captured one", async () => {
    const source = new Uint8Array(
      readFileSync('samples/parametric-bracket.step')
    );
    const reference: ImportedSourceReference = {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: createHash('sha256').update(source).digest('hex'),
      logicalBytes: source.byteLength
    };
    const manager = new CommandManager(
      createProjectDocument('Session import', user)
    );
    manager.execute(
      commandFactories.importStep({
        name: 'Bracket',
        artifactId: 'artifact_session_bracket',
        sourceName: 'bracket.step',
        stepSourceRef: reference
      })
    );
    const document = manager.document;
    const importing = async (events?: RebuildCacheEvent[]) => {
      const created = await createExactKernelAdapter({
        resolveSourceBytes: async () => source,
        onRebuildCacheEvent: (event) => events?.push(event)
      });
      adapters.push(created);
      return created;
    };
    const capturing = await importing();
    await capturing.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    const session = structuredClone(
      (await capturing.captureHistorySession!(document))!
    );
    const recognized = session.measurements!.filter(
      (measurement) => Object.keys(measurement.topology).length > 0
    );
    expect(recognized.length).toBeGreaterThan(0);
    const fresh = await (
      await importing()
    ).syncDocument(document, undefined, undefined, undefined, IDLE);
    const stripped = remeasured(session, (measurements) => {
      for (const measurement of measurements) measurement.topology = {};
    });
    for (const [candidate, served] of [
      [session, session.measurements!.length],
      [stripped, session.measurements!.length - recognized.length]
    ] as const) {
      const events: RebuildCacheEvent[] = [];
      const progress: RebuildProgress[] = [];
      const derived = await (
        await importing(events)
      ).syncDocument(
        document,
        (entry) => progress.push(entry),
        undefined,
        undefined,
        {
          ...IDLE,
          persistedSession: candidate
        }
      );
      expect(events[0]!.sessionRestore).toBe('restored');
      expect(events[0]!.storedMeasurements ?? 0).toBe(served);
      expect(analysedBodies(progress)).toBe(
        session.measurements!.length - served
      );
      expect(comparable(derived)).toEqual(comparable(fresh));
    }
  }, 60_000);

  it.each([
    ['last-place noise', (volume: number) => volume * (1 + 1e-12)],
    // Within the projection check's absolute floor: a body of 1e-10 m³
    // differs from one of 6e-10 m³ by no more than this.
    ['a tiny absolute difference', (volume: number) => volume + 5e-10]
  ])(
    'serves a stored volume only when it is exactly the captured one (%s)',
    async (_case, change) => {
      const document = await filletedPart();
      const session = await capturedSession(document);
      const damaged = remeasured(session, (measurements) => {
        measurements[0]!.volume = change(measurements[0]!.volume);
      });
      expect(damaged.measurements![0]!.volume).not.toBe(
        session.measurements![0]!.volume
      );
      const { derived, events, progress } = await reopen(document, damaged);
      expect(events[0]!.sessionRestore).toBe('restored');
      expect(events[0]!.storedMeasurements ?? 0).toBe(
        session.measurements!.length - 1
      );
      expect(analysedBodies(progress)).toBe(1);
      expect(comparable(derived)).toEqual(
        comparable(await freshReplay(document))
      );
    }
  );

  it('never serves a volume its capture screened with another display mesh', async () => {
    // A toroidal body's volume is screened against its display mesh
    // (`reconcileVolume`). A capture whose mesh was held at an earlier
    // size's deflection screened with another mesh than a fresh restore
    // meshes, so its volume is not served there.
    const torus = (majorRadius: number) =>
      addPrimitiveFeature(createProjectDocument('Session torus', user), {
        name: 'Ring',
        primitiveKind: 'torus',
        dimensions: { majorRadius, minorRadius: 2 }
      });
    const before = torus(20);
    const document = updateFeature(before, {
      featureId: listFeaturesInOrder(before)[0]!.featureId,
      data: { dimensions: { majorRadius: 22, minorRadius: 2 } }
    });
    const source = await adapter();
    await source.syncDocument(before, undefined, undefined, undefined, IDLE);
    const held = await source.syncDocument(
      document,
      undefined,
      undefined,
      undefined,
      IDLE
    );
    const session = structuredClone(
      (await source.captureHistorySession!(document))!
    );
    expect(session.measurements).toHaveLength(1);
    const fresh = await freshReplay(document);
    const bodyId = document.bodyOrder[0]!;
    // The held capture meshed otherwise than a fresh build does.
    expect(held.bodyRepresentations[bodyId]!.mesh.indices.length).not.toBe(
      fresh.bodyRepresentations[bodyId]!.mesh.indices.length
    );
    const { derived, events, progress } = await reopen(document, session);
    expect(events[0]!.storedMeasurements ?? 0).toBe(0);
    expect(analysedBodies(progress)).toBe(1);
    expect(requireExactBody(derived.bodyRepresentations[bodyId]!).volume).toBe(
      requireExactBody(fresh.bodyRepresentations[bodyId]!).volume
    );
  });

  describe('a mesh reference restored from the session', () => {
    // Two coincident copies of a box: no solid, so a mesh reference.
    const soup = coincidentBoxSoup();
    const bytes = encodeImportedMeshPayload(soup);
    const reference: ImportedSourceReference = {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: createHash('sha256').update(bytes).digest('hex'),
      logicalBytes: bytes.byteLength
    };

    /** A box first, so it is shown before the mesh is projected. */
    function boxThenMesh() {
      const manager = new CommandManager(
        createProjectDocument('Session mesh', user)
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 4, height: 4, depth: 4 }
        })
      );
      manager.execute(
        commandFactories.importMesh({
          name: 'coincident.stl',
          artifactId: 'artifact_session_coincident_mesh',
          sourceName: 'coincident.stl',
          triangleCount: soup.triangleCount,
          meshPayloadRef: reference
        })
      );
      return manager.document;
    }

    async function meshAdapter(events?: RebuildCacheEvent[]) {
      const created = await createExactKernelAdapter({
        resolveSourceBytes: async () => bytes,
        onRebuildCacheEvent: (event) => events?.push(event)
      });
      adapters.push(created);
      return created;
    }

    async function sessionFor(document: ProjectDocument) {
      const source = await meshAdapter();
      await source.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        IDLE
      );
      return structuredClone((await source.captureHistorySession!(document))!);
    }

    function meshOf(session: PersistedHistorySession, bodyId: BodyId) {
      return session.build.shapes.get(bodyId)!.referenceMesh!;
    }

    async function restore(
      document: ProjectDocument,
      session: PersistedHistorySession
    ) {
      const events: RebuildCacheEvent[] = [];
      const geometryReady: GeometryReadyState[] = [];
      const restored = await meshAdapter(events);
      const derived = await restored.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        {
          ...IDLE,
          persistedSession: session,
          progressiveRestore: true,
          onGeometryReady: (geometry) => geometryReady.push(geometry)
        }
      );
      return { restored, derived, events, geometryReady };
    }

    /** As {@link recapturedRestores}, for a mesh body's session. */
    async function recapturedMeshRestores(
      replayed: ExactKernelAdapter,
      document: ProjectDocument,
      fresh: ProjectDocument['derived']
    ) {
      const recaptured = await replayed.captureHistorySession!(document);
      expect(recaptured).not.toBeNull();
      const { derived, events } = await restore(
        document,
        structuredClone(recaptured!)
      );
      expect(events[0]!.sessionRestore).toBe('restored');
      expect(events[0]!.replayed).toBe(0);
      expect(comparable(derived)).toEqual(comparable(fresh));
    }

    it.each([
      [
        'another vertex',
        (session: PersistedHistorySession, meshId: BodyId) => {
          meshOf(session, meshId).vertices[0]! += 3;
        }
      ],
      [
        // The same bytes, read back as another element type.
        'vertices of another type',
        (session: PersistedHistorySession, meshId: BodyId) => {
          const mesh = meshOf(session, meshId);
          (mesh as { vertices: unknown }).vertices = new Uint32Array(
            mesh.vertices.buffer,
            mesh.vertices.byteOffset,
            mesh.vertices.byteLength / 4
          );
        }
      ],
      [
        // Stored damage the session's own shape check does not read.
        'no vertices',
        (session: PersistedHistorySession, meshId: BodyId) => {
          (meshOf(session, meshId) as { vertices: unknown }).vertices = null;
        }
      ]
    ])('is never shown or accepted with %s', async (_case, damage) => {
      const document = boxThenMesh();
      const meshId = document.bodyOrder[1]!;
      const session = await sessionFor(document);
      expect(meshOf(session, meshId).vertices.length).toBeGreaterThan(0);
      damage(session, meshId);
      const fresh = await (
        await meshAdapter()
      ).syncDocument(document, undefined, undefined, undefined, IDLE);
      const { restored, derived, events, geometryReady } = await restore(
        document,
        session
      );
      // Refused like any other failure: the replay's capture replaces it.
      expect(events[0]!.sessionRestore).toBe('rejected');
      expect(events[0]!.kind).toBe('full-rebuild');
      for (const geometry of geometryReady) {
        const shown = geometry.bodyRepresentations[meshId];
        if (shown)
          expect(shown.mesh.vertices).toEqual(
            fresh.bodyRepresentations[meshId]!.mesh.vertices
          );
      }
      expect(comparable(derived)).toEqual(comparable(fresh));
      await recapturedMeshRestores(restored, document, fresh);
    });

    it('refuses a stored mesh the display cannot show before showing anything', async () => {
      const document = boxThenMesh();
      const meshId = document.bodyOrder[1]!;
      const session = await sessionFor(document);
      // Damage the digest cannot see (it is made again), which would make
      // the projection throw after the box was shown: the record is found
      // damaged when it is seeded instead, and nothing of it is shown.
      meshOf(session, meshId).vertices[0] = Number.NaN;
      if (session.referenceMeshDigest !== undefined)
        session.referenceMeshDigest = referenceMeshesDigest(session.build)!;
      const fresh = await (
        await meshAdapter()
      ).syncDocument(document, undefined, undefined, undefined, IDLE);
      const { restored, derived, events, geometryReady } = await restore(
        document,
        session
      );
      expect(events[0]!.sessionRestore).toBe('rejected');
      expect(refusedPublications(geometryReady, fresh)).toEqual([]);
      expect(comparable(derived)).toEqual(comparable(fresh));
      await recapturedMeshRestores(restored, document, fresh);
    });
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

  it('replays a session recorded before face datums kept their outward side (M10)', async () => {
    // A block's top picked as a datum, then the block turned over upstream of
    // it: the datum keeps the sense it was picked with (up) while its face
    // now faces down. An Align by references reads the face's outward side,
    // which the build records beside the datum; a record without it would
    // put the cube inside the block, so it is refused and replays.
    const manager = new CommandManager(
      createProjectDocument('Session align', user)
    );
    const block = extrudedBlock(manager, 'Block', [0, 0, 4, 3], 2);
    const cube = extrudedBlock(manager, 'Cube', [10, 0, 11, 1], 1);
    const picked = await freshReplay(manager.document);
    const face = (bodyId: BodyId, nz: number) => {
      const hash = picked.bodyRepresentations[bodyId]!.topology!.faces.find(
        (candidate) =>
          candidate.geometry?.surfaceType.toLowerCase() === 'plane' &&
          Math.abs((candidate.geometry.normal?.x ?? 0) - (nz === 0 ? 1 : 0)) <
            1e-9 &&
          Math.abs((candidate.geometry.normal?.z ?? 0) - nz) < 1e-9
      )!.hash;
      const ref = faceRef(
        { ...manager.document, derived: picked },
        { kind: 'face', bodyId, hash },
        ['plane']
      );
      if ('reason' in ref || ref.kind !== 'plane') throw new Error('No face.');
      return ref.source;
    };
    const from = createFeatureOnlyIds();
    const to = createFeatureOnlyIds();
    manager.execute(
      commandFactories.addDatumPlane({
        name: 'Align from 1',
        definition: { kind: 'offset', source: face(cube.bodyId, 0), offset: 0 },
        ids: from
      })
    );
    manager.execute(
      commandFactories.addDatumPlane({
        name: 'Align to 1',
        definition: {
          kind: 'offset',
          source: face(block.bodyId, 1),
          offset: 0
        },
        ids: to
      })
    );
    manager.execute(
      commandFactories.transformBody({
        name: 'Align',
        targetBodyId: cube.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        referenceAlign: {
          kind: 'plane',
          moving: { type: 'datum', datumFeatureId: from.featureId },
          target: { type: 'datum', datumFeatureId: to.featureId }
        }
      })
    );
    manager.execute(
      commandFactories.transformBody({
        name: 'Flip the block',
        targetBodyId: block.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 180, y: 0, z: 0 },
        pivot: { x: 2, y: 1.5, z: 2 }
      })
    );
    const flipId = listFeaturesInOrder(manager.document).at(-1)!.featureId;
    manager.execute(
      commandFactories.moveFeature({ featureId: flipId, toIndex: 2 })
    );
    const document = manager.document;
    const cubeZ = (derived: DerivedState) => {
      const points = derived.bodyRepresentations[
        cube.bodyId
      ]!.topology!.edges.flatMap((edge) => [
        edge.points[2]!,
        edge.points[edge.points.length - 1]!
      ]);
      return [Math.min(...points), Math.max(...points)].map(
        (z) => Math.round(z * 1e6) / 1e6
      );
    };
    const fresh = await freshReplay(document);
    expect(fresh.warnings).toEqual([]);
    // Under the turned-over block, not inside it.
    expect(cubeZ(fresh)).toEqual([1, 2]);

    const session = await capturedSession(document);
    expect(session.format).toBe(4);
    expect(session.build.datumFaceOutward?.get(to.featureId)).toBe(-1);
    const restored = await reopen(document, session);
    expect(restored.events[0]).toMatchObject({ sessionRestore: 'restored' });
    expect(cubeZ(restored.derived)).toEqual([1, 2]);

    const { datumFaceOutward: _absent, ...olderBuild } = session.build;
    const older = {
      ...session,
      format: 3 as unknown as PersistedHistorySession['format'],
      build: olderBuild
    };
    expect(isPersistedHistorySession(older)).toBe(false);
    const { derived, events } = await reopen(document, older);
    expect(events[0]!.kind).toBe('full-rebuild');
    expect(events[0]!.sessionRestore).toBeUndefined();
    expect(cubeZ(derived)).toEqual([1, 2]);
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
