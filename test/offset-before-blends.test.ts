import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  affectedFeatureTargets,
  attachDerivedState,
  directEditBody,
  filletEdges,
  listFeaturesInOrder,
  normalizeDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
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
import {
  directEditVerdict,
  introducesBuildFailure
} from '../apps/web/src/lib/directEditVerdict';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import {
  followMovedEdges,
  offsetBeforeBlends,
  refusalInvitesOffsetBeforeBlends,
  type OffsetBeforeBlends
} from '../apps/web/src/lib/interaction/offsetBeforeBlends';
import { filletedUnion } from './support/filleted-union';

/**
 * A face offset the kernel will not carry through the fillets beside it is
 * retried as the same offset placed before those fillets
 * (`offsetBeforeBlends`). This pins that route against the exact kernel on an
 * authored part with the shape of the report: a blended union, a hash-only
 * height edit, two single-edge fillets picked on the edited body, and height
 * edits after them.
 *
 * The inserted offset moves the edge the first of those fillets picked and
 * publishes it under its own id, so the stored pick no longer finds it and
 * the route is refused as it stands. `followMovedEdges` rewrites that pick
 * from what the rebuilt body proves, and the route builds on the next
 * rebuild.
 */

const BOX_FACE = 'boolean.face.operand.1.primitive.box.face.';

function boxFace(body: BodyRepresentation, side: string): FaceTopology {
  const face = body.topology?.faces.find(
    (candidate) => candidate.reference?.lineageName === BOX_FACE + side
  );
  if (!face) throw new Error(`The ${side} face lost its operand role.`);
  return face;
}

function edgeBetween(body: BodyRepresentation, first: string, second: string) {
  const hashes = [boxFace(body, first).hash, boxFace(body, second).hash];
  const edges = body.topology!.edges.filter((edge) =>
    hashes.every((hash) => edge.adjacentFaceHashes?.includes(hash))
  );
  if (edges.length !== 1) {
    throw new Error(`Expected one edge between ${first} and ${second}.`);
  }
  return edges[0]!;
}

function offsetOf(face: FaceTopology, offset: number, named: boolean) {
  return {
    kind: 'offset-face' as const,
    faceHash: face.hash,
    ...(named && face.reference ? { faceReference: face.reference } : {}),
    sourceSurfaceType: 'plane' as const,
    sourceArea: face.geometry!.area,
    sourceCenter: face.geometry!.center,
    sourceNormal: face.geometry!.normal!,
    offset
  };
}

describe(
  'a face offset placed before the trailing fillets',
  { timeout: 240_000 },
  () => {
    let adapter: ExactKernelAdapter;
    let document: ProjectDocument;
    let bodyId: BodyId;
    let body: BodyRepresentation;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
      const model = await filletedUnion(adapter, { heightEdit: false });
      document = model.document;
      bodyId = model.bodyId;
      body = model.body;
      const rebuild = async () => {
        const derived = await adapter.syncDocument(document);
        document = { ...document, derived };
        body = derived.bodyRepresentations[bodyId]!;
      };
      // Stored by hash alone, as a pick on an unnamed face is: it keeps the
      // box's own dimension from answering for a later push.
      document = directEditBody(document, {
        name: 'Lower top',
        targetBodyId: bodyId,
        operation: offsetOf(boxFace(body, 'z-max'), -6, false)
      }).document;
      await rebuild();
      for (const [name, first, second, size] of [
        ['Side fillet', 'x-max', 'z-max', 4],
        ['Back fillet', 'y-max', 'z-max', 2]
      ] as const) {
        const edge = edgeBetween(body, first, second);
        const rounded = filletEdges(document, {
          name,
          targetBodyId: bodyId,
          edgeHashes: [edge.hash],
          edgeReferences: edge.reference ? [edge.reference] : [],
          size
        });
        document = rounded.document;
        bodyId = rounded.bodyId;
        await rebuild();
      }
      for (const offset of [4, 3]) {
        document = directEditBody(document, {
          name: `Raise top ${offset}`,
          targetBodyId: bodyId,
          operation: offsetOf(boxFace(body, 'z-max'), offset, true)
        }).document;
        await rebuild();
      }
    }, 240_000);
    afterAll(() => adapter.dispose());

    function route(side: string, offset: number) {
      const face = boxFace(body, side);
      const plan = planFaceOffset({
        document,
        bodyId,
        face,
        faceHash: face.hash,
        offset
      });
      if (plan?.kind !== 'direct-edit') {
        throw new Error(`Expected a local plan, got ${plan?.kind}.`);
      }
      return plan;
    }

    async function judged(command: ReturnType<typeof route>['command']) {
      const derived = await adapter.syncDocument(command.apply(document));
      return {
        derived,
        verdict: directEditVerdict({
          command,
          targetBodyId: bodyId,
          derived,
          base: document,
          documentMoved: false
        })
      };
    }

    /** Whether a route commits, judged as the release judges it. */
    async function built(before: OffsetBeforeBlends) {
      before.command.validate(document);
      const candidate = before.command.apply(document);
      const derived = await adapter.syncDocument(candidate);
      const sound =
        !directEditVerdict({
          command: before.command,
          targetBodyId: bodyId,
          derived,
          base: document,
          documentMoved: false,
          validationTargets: affectedFeatureTargets(candidate, before.featureId)
        }) && !introducesBuildFailure(document.derived, derived);
      return { candidate, derived, sound };
    }

    /** The route as the release settles it: rebuilt, then followed. */
    async function settled(first: OffsetBeforeBlends) {
      let before = first;
      for (let rebuilds = 1; ; rebuilds += 1) {
        const attempt = await built(before);
        if (attempt.sound) return { ...attempt, before, rebuilds };
        const next = followMovedEdges(before, document, attempt.derived);
        if (!next || next === 'needs-topology') return null;
        before = next;
      }
    }

    it('rebuilds both fillets and the later edits on the moved face', async () => {
      const names = listFeaturesInOrder(document).map(
        (feature) => feature.name
      );
      expect(names).toEqual([
        'Box',
        'Cylinder',
        'Union',
        'Junction fillet',
        'Lower top',
        'Side fillet',
        'Back fillet',
        'Raise top 4',
        'Raise top 3'
      ]);
      const first = route('x-max', 3).beforeBlends?.();
      expect(first?.before.name).toBe('Side fillet');
      if (!first) return;

      const side = listFeaturesInOrder(document)[5]!;
      const picked =
        side.data.featureKind === 'fillet'
          ? side.data.edgeReferences?.[0]
          : null;
      expect(picked?.lineageName.startsWith('boundary.edge.')).toBe(true);

      // As it stands the route is refused: the offset republished the edge
      // the side fillet picked, and a pick is never found by its name alone.
      const unfollowed = await built(first);
      expect(unfollowed.sound).toBe(false);
      expect(unfollowed.derived.warnings.join('\n')).toMatch(
        /"Side fillet": Edge modifier edge is stale/
      );

      const route2 = await settled(first);
      expect(route2?.rebuilds).toBe(2);
      if (!route2) return;
      const { before, candidate, derived } = route2;
      expect(before.featureId).toBe(first.featureId);
      expect(
        listFeaturesInOrder(candidate).map((feature) => feature.name)
      ).toEqual([...names.slice(0, 5), 'Offset face', ...names.slice(5)]);
      expect(derived.warnings).toEqual(document.derived.warnings);

      // Only the side fillet's pick was rewritten, to the edge between the
      // same two faces on the rebuilt body, which the new row published.
      expect([...before.picks.keys()]).toEqual([side.featureId]);
      const source = derived.bodyRepresentations[before.sourceBodyId]!;
      const moved = edgeBetween(source, 'x-max', 'z-max');
      expect(moved.reference?.producingFeatureId).toBe(before.featureId);
      const rewritten = listFeaturesInOrder(candidate)[6]!.data;
      expect(rewritten).toMatchObject({
        featureKind: 'fillet',
        edgeHashes: [moved.hash],
        edgeReferences: [moved.reference]
      });
      const back = listFeaturesInOrder(candidate)[7]!;
      expect(back.data).toEqual(listFeaturesInOrder(document)[6]!.data);

      const changed = derived.bodyRepresentations[bodyId]!;
      expect(changed.topology!.faces).toHaveLength(body.topology!.faces.length);
      expect(boxFace(changed, 'x-max').geometry!.center.x).toBeCloseTo(33, 7);
      expect(changed.bbox.max.x).toBeCloseTo(body.bbox.max.x + 3, 7);
      expect(changed.bbox.max.z).toBeCloseTo(body.bbox.max.z, 7);
      expect(changed.bbox.min).toEqual(body.bbox.min);
      const radii = (representation: BodyRepresentation) =>
        representation
          .topology!.faces.flatMap((face) =>
            face.geometry?.featureType === 'blend' &&
            face.geometry.blendRadius !== undefined
              ? [face.geometry.blendRadius]
              : []
          )
          .sort();
      expect(radii(changed)).toEqual(radii(body));

      // The next value of the same drag takes the row's ids and the followed
      // pick with it, and builds on its first rebuild.
      const next = route('x-max', 5).beforeBlends?.({
        ids: before.ids,
        picks: before.picks
      });
      expect(next?.featureId).toBe(before.featureId);
      const again = next && (await settled(next));
      expect(again?.rebuilds).toBe(1);
      expect(
        again?.derived.bodyRepresentations[bodyId]!.bbox.max.x
      ).toBeCloseTo(body.bbox.max.x + 5, 7);
    });

    it('is offered on the document as the app holds it, with only advisories', async () => {
      // The app plans on its committed document, whose typed warnings
      // `attachDerivedState` strips; the session keeps them beside it. The
      // junction fillet here is a NURBS fit, as the bands that refuse a
      // local move usually are, so its approximation advisory is there: read
      // without the session's record, it withheld the route on such parts.
      const typed = document.derived.featureWarnings ?? [];
      expect(document.derived.warnings.length).toBeGreaterThan(0);
      expect(typed.length).toBe(document.derived.warnings.length);
      expect(typed.every((warning) => warning.kind === 'advisory')).toBe(true);
      const committed = attachDerivedState(document, document.derived);
      expect(committed.derived.featureWarnings).toBeUndefined();

      const face = boxFace(body, 'x-max');
      const plan = (featureWarnings?: typeof typed) => {
        const planned = planFaceOffset({
          document: committed,
          bodyId,
          face,
          faceHash: face.hash,
          offset: 3,
          ...(featureWarnings ? { featureWarnings } : {})
        });
        if (planned?.kind !== 'direct-edit') {
          throw new Error(`Expected a local plan, got ${planned?.kind}.`);
        }
        return planned;
      };
      expect(plan().beforeBlends?.()).toBeNull();
      const first = plan(typed).beforeBlends?.();
      expect(first?.before.name).toBe('Side fillet');
      if (!first) return;

      // Followed and judged against the committed document, as the release
      // does.
      const unfollowed = await adapter.syncDocument(
        first.command.apply(committed)
      );
      const followed = followMovedEdges(first, committed, unfollowed);
      expect(followed).not.toBeNull();
      expect(followed).not.toBe('needs-topology');
      if (!followed || followed === 'needs-topology') return;
      const candidate = followed.command.apply(committed);
      const derived = await adapter.syncDocument(candidate);
      expect(
        directEditVerdict({
          command: followed.command,
          targetBodyId: bodyId,
          derived,
          base: committed,
          documentMoved: false,
          validationTargets: affectedFeatureTargets(
            candidate,
            followed.featureId
          )
        })
      ).toBeNull();
      expect(introducesBuildFailure(committed.derived, derived)).toBe(false);
      expect(derived.bodyRepresentations[bodyId]!.bbox.max.x).toBeCloseTo(
        body.bbox.max.x + 3,
        7
      );

      // A row the session knows is failing still withholds it.
      const replayed = listFeaturesInOrder(document).find(
        (feature) => feature.name === 'Back fillet'
      )!;
      expect(
        plan([
          ...typed,
          {
            featureId: replayed.featureId,
            featureName: replayed.name,
            message: `Feature "${replayed.name}": failed.`,
            kind: 'build-failed'
          }
        ]).beforeBlends?.()
      ).toBeNull();
    });

    it('asks a drag frame for the topology it deferred', async () => {
      const first = route('x-max', 3).beforeBlends!()!;
      const candidate = first.command.apply(document);
      const frame = await adapter.previewGeometry(candidate, {
        deferTopology: true,
        proposeCarry: true
      });
      expect(followMovedEdges(first, document, frame)).toBe('needs-topology');
      const whole = await adapter.previewGeometry(candidate, {
        proposeCarry: true
      });
      const followed = followMovedEdges(first, document, whole);
      expect(followed).not.toBe('needs-topology');
      expect(
        followed && followed !== 'needs-topology' && followed.picks.size
      ).toBe(1);
    });

    it('is one undo step and survives reopening', async () => {
      const route2 = await settled(route('y-max', -2).beforeBlends!()!);
      expect(route2).not.toBeNull();
      const before = route2!.before;
      const stored = listFeaturesInOrder(document).map(
        (feature) => feature.data
      );
      const manager = new CommandManager(document);
      manager.execute(before.command);
      expect(listFeaturesInOrder(manager.document)[5]!.featureId).toBe(
        before.featureId
      );
      const built = await adapter.syncDocument(manager.document);
      expect(built.warnings).toEqual(document.derived.warnings);
      const expected = built.bodyRepresentations[bodyId]!;
      expect(expected.bbox.max.y).toBeCloseTo(body.bbox.max.y - 2, 7);

      // Undo takes the row and the rewritten picks back together.
      manager.undo();
      expect(
        listFeaturesInOrder(manager.document).map((feature) => feature.data)
      ).toEqual(stored);
      manager.redo();
      const reopened = normalizeDocument(
        JSON.parse(
          JSON.stringify(withoutDerivedProjection(manager.document))
        ) as ProjectDocument
      );
      const fresh = await createExactKernelAdapter();
      try {
        const after = await fresh.syncDocument(reopened);
        expect(after.warnings).toEqual(document.derived.warnings);
        expect(after.bodyRepresentations[bodyId]!.volume).toBeCloseTo(
          expected.volume,
          6
        );
      } finally {
        fresh.dispose();
      }
    });

    it('follows picks the union named', async () => {
      // The junction fillet was picked straight after the union, so its
      // edges carry the union's own names, which the first edit to move one
      // replaces with a boundary name. The proof is the two faces the edge
      // runs between, not either name.
      const model = await filletedUnion(adapter, { heightEdit: false });
      const junction = listFeaturesInOrder(model.document).at(-1)!;
      const stored =
        junction.data.featureKind === 'fillet'
          ? (junction.data.edgeReferences ?? [])
          : [];
      expect(stored).toHaveLength(5);
      for (const reference of stored)
        expect(reference.lineageName).toMatch(/^boolean\.edge\./);

      // Built directly: on this part the box's own width answers the push
      // before any local move is planned.
      const first = offsetBeforeBlends({
        document: model.document,
        bodyId: model.bodyId,
        face: boxFace(model.body, 'x-max'),
        offset: 3,
        name: 'Offset face'
      });
      expect(first?.before.name).toBe('Junction fillet');
      if (!first) return;
      const refused = await adapter.syncDocument(
        first.command.apply(model.document)
      );
      expect(refused.warnings.join('\n')).toMatch(
        /"Junction fillet": Edge modifier edge is stale/
      );
      const followed = followMovedEdges(first, model.document, refused);
      expect(followed).not.toBeNull();
      if (!followed || followed === 'needs-topology') return;
      const candidate = followed.command.apply(model.document);
      const rebuilt = await adapter.syncDocument(candidate);
      expect(rebuilt.warnings).toEqual(model.document.derived.warnings);
      const changed = rebuilt.bodyRepresentations[model.bodyId]!;
      expect(changed.bbox.max.x).toBeCloseTo(model.body.bbox.max.x + 3, 7);
      expect(changed.topology!.faces).toHaveLength(
        model.body.topology!.faces.length
      );
      // Only the picks the move republished were rewritten; the rest are
      // the union's names still, in their stored order.
      const after = listFeaturesInOrder(candidate).at(-1)!.data;
      const names =
        after.featureKind === 'fillet'
          ? (after.edgeReferences ?? []).map((reference) =>
              reference.lineageName.replace(/\..*$/, '')
            )
          : [];
      expect(names).toHaveLength(5);
      expect(names).toContain('boundary');
      expect(names).toContain('boolean');
    });

    it('does not retry past the measured travel of a junction fillet', async () => {
      // Twelve past the front face swallows the cylinder's junction: the
      // local move cannot carry the junction blend, and the same move before
      // the two later fillets still has to. Both are refused, so the first
      // refusal is the one that stands.
      const plan = route('y-min', 12);
      const local = await judged(plan.command);
      expect(local.verdict?.detail).toContain(
        'the blend leaves the wall at a move of 6, and 12 was asked'
      );
      expect(local.verdict?.limit).toBe(6);
      expect(
        local.verdict && refusalInvitesOffsetBeforeBlends(local.verdict)
      ).toBe(false);
      expect(await settled(plan.beforeBlends!()!)).toBeNull();
    });

    it('is not invited by a collision', async () => {
      const cap = body.topology!.faces.find((face) =>
        face.reference?.lineageName.endsWith('primitive.cylinder.face.cap.end')
      )!;
      const plan = planFaceOffset({
        document,
        bodyId,
        face: cap,
        faceHash: cap.hash,
        offset: -3,
        localOnly: true
      });
      if (plan?.kind !== 'direct-edit')
        throw new Error('Expected a local plan.');
      expect(plan.beforeBlends).toBeUndefined();
      const local = await judged(plan.command);
      expect(local.verdict).not.toBeNull();
      expect(refusalInvitesOffsetBeforeBlends(local.verdict!)).toBe(false);
    });
  }
);
