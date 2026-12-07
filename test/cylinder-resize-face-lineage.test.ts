/**
 * Face names after a boss-wall resize on a filleted box ∪ cylinder.
 *
 * The kernel journals a boss resize from geometry (`provenance:
 * "inferred"`), and rebuilds the boss in a different face order from the
 * source. The move-face reader used to read the op's `i`-th output as what
 * source face `i` became and took the inferred history as construction, which
 * moved names onto unrelated faces — a side plane's name onto the top, the
 * top's onto the bottom — and published one name on two faces, so a later
 * push of the top face refused with "Direct-edit face is stale: The selected
 * face lineage resolves to multiple compatible candidates."
 *
 * The reader now pairs faces by the kernel's own events, and still refuses
 * inferred history (ADR-013, M07 amendments), so the faces a boss resize
 * re-trims are hash-only. A document saved while the old reader named them
 * stores those wrong names; its features must still find their faces
 * (ADR-013 step 2).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { filletEdges } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type {
  BodyId,
  BodyRepresentation,
  FaceTopology,
  ProjectDocument
} from '@openzcad/shared';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import type * as LineageBuilders from '../packages/kernel-adapter/src/exact-lineage-builders';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  JUNCTION_FILLET_DISCLOSURE,
  filletedUnion
} from './support/filleted-union';

/**
 * The move-face reader as it was before it paired faces by journal events:
 * output `i` read as source face `i`, inferred history taken as construction.
 * Only the legacy-document case below switches it on.
 */
const legacyReader = vi.hoisted(() => ({
  enabled: false,
  read(
    kernel: {
      resolveOperationOutput(op: number, kind: string, i: number): string;
    },
    op: number,
    sourceFaces: readonly number[],
    resultFaces: readonly number[]
  ) {
    const results = new Set(resultFaces);
    const faceMap = new Map<number, number>();
    sourceFaces.forEach((source, index) => {
      const record = JSON.parse(
        kernel.resolveOperationOutput(op, 'face', index)
      ) as { status?: string; entities?: { handle: number }[] };
      const handle = record.entities?.[0]?.handle;
      if (
        record.status === 'bound' &&
        handle !== undefined &&
        results.has(handle)
      )
        faceMap.set(source, handle);
    });
    return { faceMap, conflictedSources: new Set<number>() };
  }
}));
/**
 * The journal a kernel that proves a group-route resize hands the reader:
 * the same pairs the kernel journals today by inference, read as
 * construction history. Only the proven-history case below switches it on.
 */
const provenReader = vi.hoisted(() => ({
  enabled: false,
  serial: 0,
  read(
    kernel: {
      getFaceName(face: number): string | undefined;
      setFaceName(face: number, name: string | null): void;
      propagateAttributesForOp(op: number, allowInferred: boolean): string;
    },
    op: number,
    sourceFaces: readonly number[],
    resultFaces: readonly number[]
  ) {
    const faces = [...new Set([...sourceFaces, ...resultFaces])];
    const previous = faces.map((face) => kernel.getFaceName(face) ?? null);
    const prefix = `test-proven-${(this.serial += 1)}:`;
    try {
      sourceFaces.forEach((face, index) =>
        kernel.setFaceName(face, `${prefix}${index}`)
      );
      kernel.propagateAttributesForOp(op, true);
      const images = new Map<number, number[]>();
      for (const result of resultFaces) {
        const name = kernel.getFaceName(result);
        if (!name?.startsWith(prefix)) continue;
        const source = sourceFaces[Number(name.slice(prefix.length))]!;
        images.set(source, [...(images.get(source) ?? []), result]);
      }
      const faceMap = new Map<number, number>();
      for (const [source, found] of images)
        if (found.length === 1) faceMap.set(source, found[0]!);
      return { faceMap, conflictedSources: new Set<number>() };
    } finally {
      faces.forEach((face, index) =>
        kernel.setFaceName(face, previous[index]!)
      );
    }
  }
}));
vi.mock(
  '../packages/kernel-adapter/src/exact-lineage-builders',
  async (importOriginal) => {
    const actual = await importOriginal<typeof LineageBuilders>();
    return {
      ...actual,
      moveFacesJournalFaceMap: (
        ...args: Parameters<typeof actual.moveFacesJournalFaceMap>
      ) =>
        legacyReader.enabled
          ? legacyReader.read(...args)
          : provenReader.enabled
            ? provenReader.read(...args)
            : actual.moveFacesJournalFaceMap(...args)
    };
  }
);

function cylinderWall(body: BodyRepresentation, radius: number): FaceTopology {
  const walls = body.topology!.faces.filter(
    (face) =>
      face.geometry?.surfaceType === 'cylinder' &&
      Math.abs(face.geometry.radius! - radius) < 1e-9
  );
  expect(walls).toHaveLength(1);
  return walls[0]!;
}

function boxTop(body: BodyRepresentation): FaceTopology {
  // The largest upward plane: the box top, not the cylinder's own cap.
  return body
    .topology!.faces.filter(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        face.geometry.normal!.z > 1 - 1e-9
    )
    .sort((a, b) => b.geometry!.area - a.geometry!.area)[0]!;
}

function identity(face: FaceTopology): string | null {
  return face.reference
    ? `${face.reference.producingFeatureId}:${face.reference.lineageName}`
    : null;
}

/** Exact planar carrier: a resize of a cylinder never moves a plane. */
function planeKey(face: FaceTopology): string | null {
  const g = face.geometry;
  if (g?.surfaceType !== 'plane' || !g.normal || g.planeOffset === undefined)
    return null;
  const r = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
  return [g.normal.x, g.normal.y, g.normal.z, g.planeOffset].map(r).join(',');
}

/**
 * The public filleted union with its cylinder's top rim rounded as well, by
 * hash as an older pick stores it. With that band in place the resized boss
 * comes back in a different face order from the one it was built in.
 */
async function roundedUnion(adapter: ExactKernelAdapter) {
  const model = await filletedUnion(adapter, { heightEdit: false, radius: 2 });
  const faceName = (hash: number) =>
    model.body.topology!.faces.find((face) => face.hash === hash)?.reference
      ?.lineageName ?? '';
  const rim = model.body.topology!.edges.filter((edge) => {
    const names = (edge.adjacentFaceHashes ?? []).map(faceName);
    return (
      names.some((name) => name.endsWith('primitive.cylinder.face.wall')) &&
      names.some((name) => name.endsWith('primitive.cylinder.face.cap.end'))
    );
  });
  expect(rim.length).toBeGreaterThan(0);
  const rounded = filletEdges(model.document, {
    name: 'Rim fillet',
    targetBodyId: model.bodyId,
    edgeHashes: rim.map((edge) => edge.hash),
    size: 2
  });
  const derived = await adapter.syncDocument(rounded.document);
  expect(derived.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
  return {
    document: { ...rounded.document, derived },
    bodyId: rounded.bodyId,
    body: derived.bodyRepresentations[rounded.bodyId]!
  };
}

/** The app's Resize Cylinder of the boss wall, recording the wall's name. */
function resizeWall(
  document: ProjectDocument,
  bodyId: BodyId,
  wall: FaceTopology,
  radius: number
): ProjectDocument {
  const g = wall.geometry!;
  return new CommandManager(document).runTransaction('Resize Cylinder', [
    commandFactories.directEditBody({
      name: 'Resize Cylinder',
      targetBodyId: bodyId,
      operation: {
        kind: 'resize-cylindrical-face',
        faceHash: wall.hash,
        ...(wall.reference ? { faceReference: wall.reference } : {}),
        sourceRadius: g.radius!,
        sourceAxisStart: g.axisStart!,
        sourceAxisEnd: g.axisEnd!,
        concavity: 'boss',
        radius
      }
    })
  ]);
}

describe('boss cylinder resize face lineage', { timeout: 180_000 }, () => {
  let adapter: ExactKernelAdapter;
  let base: ProjectDocument;
  let resized: ProjectDocument;
  let bodyId: BodyId;
  let before: BodyRepresentation;
  let after: BodyRepresentation;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    const model = await roundedUnion(adapter);
    base = model.document;
    bodyId = model.bodyId;
    before = model.body;
    resized = resizeWall(base, bodyId, cylinderWall(before, 6), 4.75);
    const derived = await adapter.syncDocument(resized);
    expect(derived.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
    resized = { ...resized, derived };
    after = derived.bodyRepresentations[bodyId]!;
    cylinderWall(after, 4.75);
  }, 180_000);
  afterAll(() => adapter.dispose());

  it('publishes each face name at most once', () => {
    const names = after
      .topology!.faces.map(identity)
      .filter((name): name is string => name !== null);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
  });

  it('never moves a plane’s name onto a different plane', () => {
    const carrierOf = new Map(
      before.topology!.faces.flatMap((face) => {
        const name = identity(face);
        const key = planeKey(face);
        return name && key ? [[name, key] as const] : [];
      })
    );
    let checked = 0;
    for (const face of after.topology!.faces) {
      const name = identity(face);
      const was = name ? carrierOf.get(name) : undefined;
      if (!was) continue;
      checked += 1;
      expect({ name, carrier: planeKey(face) }).toEqual({
        name,
        carrier: was
      });
    }
    expect(checked).toBeGreaterThan(0);
  });

  it.each([2, -3, 4])(
    'pushes the box top by %s mm after the resize',
    async (offset) => {
      const top = boxTop(after);
      const plan = planFaceOffset({
        document: resized,
        bodyId,
        face: top,
        faceHash: top.hash,
        offset
      });
      expect(plan?.kind).toBe('direct-edit');
      const pushed = await adapter.syncDocument(
        new CommandManager(resized).runTransaction('Offset Face', [
          plan!.command
        ])
      );
      expect(pushed.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
      expect(
        boxTop(pushed.bodyRepresentations[bodyId]!).geometry!.center.z
      ).toBeCloseTo(top.geometry!.center.z + offset, 6);
    }
  );

  it('builds a push into the cylinder’s rounded rim and discloses its approximate corners', async () => {
    // The top rises into the rim band, a face it does not border. Remus
    // 2026.1.156 (#1928) joins the shoulder and rim rounds from this side,
    // so the push builds; the cap join is approximate and the card says so.
    const top = boxTop(after);
    const plan = planFaceOffset({
      document: resized,
      bodyId,
      face: top,
      faceHash: top.hash,
      offset: 8
    });
    const pushed = await adapter.syncDocument(
      new CommandManager(resized).runTransaction('Offset Face', [plan!.command])
    );
    expect(pushed.warnings).toEqual([
      JUNCTION_FILLET_DISCLOSURE,
      'Feature "Offset face": The upper rim was rebuilt with approximate corner surfaces.'
    ]);
    expect(
      boxTop(pushed.bodyRepresentations[bodyId]!).geometry!.center.z
    ).toBeCloseTo(top.geometry!.center.z + 8, 6);
  });
});

/**
 * A document authored the way the retired reader named faces: a boss resize,
 * then a second one that stored the misplaced name the first gave the wall.
 */
async function legacyDocument(): Promise<{
  saved: ProjectDocument;
  bodyId: BodyId;
}> {
  legacyReader.enabled = true;
  const legacy = await createExactKernelAdapter();
  try {
    const model = await roundedUnion(legacy);
    const bodyId = model.bodyId;
    const first = resizeWall(
      model.document,
      bodyId,
      cylinderWall(model.body, 6),
      4.75
    );
    const derived = await legacy.syncDocument(first);
    expect(derived.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
    const wall = cylinderWall(derived.bodyRepresentations[bodyId]!, 4.75);
    // The old reader named the resized wall after some other face.
    expect(wall.reference).toBeDefined();
    expect(wall.reference!.lineageName).not.toMatch(/cylinder\.face\.wall$/);
    return {
      saved: resizeWall({ ...first, derived }, bodyId, wall, 4),
      bodyId
    };
  } finally {
    legacyReader.enabled = false;
    legacy.dispose();
  }
}

describe(
  'a document saved while inferred bindings named faces',
  {
    timeout: 180_000
  },
  () => {
    it('still replays a later edit that stored a misplaced name', async () => {
      const { saved, bodyId } = await legacyDocument();
      const reopened = await createExactKernelAdapter();
      try {
        const replay = await reopened.syncDocument(saved);
        expect(replay.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
        cylinderWall(replay.bodyRepresentations[bodyId]!, 4);
      } finally {
        reopened.dispose();
      }
    });

    describe('once the kernel proves the resize', () => {
      // The kernel that journals a group-route resize as construction
      // history also reports the route. Both are stood in for here: the
      // reader is handed today's pairs as construction history, and the
      // journaled result is given the route.
      const replay = async (route: 'group' | null) => {
        const { saved, bodyId } = await legacyDocument();
        const journaled = RemusKernel.prototype.resizeCylindricalFaceJournaled;
        const reported = vi
          .spyOn(RemusKernel.prototype, 'resizeCylindricalFaceJournaled')
          .mockImplementation(function (this: RemusKernel, ...args) {
            const { route: _reported, ...result } = JSON.parse(
              journaled.apply(this, args)
            ) as { route?: string };
            return JSON.stringify(route ? { ...result, route } : result);
          });
        provenReader.enabled = true;
        let reopened:
          Awaited<ReturnType<typeof createExactKernelAdapter>> | undefined;
        try {
          reopened = await createExactKernelAdapter();
          const derived = await reopened.syncDocument(saved);
          return {
            warnings: derived.warnings,
            body: derived.bodyRepresentations[bodyId]!
          };
        } finally {
          provenReader.enabled = false;
          reported.mockRestore();
          reopened?.dispose();
        }
      };

      it('keeps replaying it on a group-route resize', async () => {
        const { warnings, body } = await replay('group');
        expect(warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
        cylinderWall(body, 4);
      });

      it('would resolve the stored name onto its real owner without the route', async () => {
        // What the protection prevents (ADR-013): read with no route, the
        // proven pairs publish the misplaced name on the plane that owns
        // it, and the saved wall resize resolves there.
        const { warnings } = await replay(null);
        expect(warnings).toContain(
          'Feature "Resize Cylinder": The selected face is no longer cylindrical.'
        );
      });
    });
  }
);
