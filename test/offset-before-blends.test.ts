import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  affectedFeatureTargets,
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
import { directEditVerdict } from '../apps/web/src/lib/directEditVerdict';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import { refusalInvitesOffsetBeforeBlends } from '../apps/web/src/lib/interaction/offsetBeforeBlends';
import { filletedUnion } from './support/filleted-union';

/**
 * A face offset the kernel will not carry through the fillets beside it is
 * retried as the same offset placed before those fillets
 * (`offsetBeforeBlends`). This pins that route against the exact kernel on an
 * authored part with the shape of the report: a blended union, a hash-only
 * height edit, two single-edge fillets picked on the edited body, and height
 * edits after them.
 *
 * The fillets' edges were picked after a direct edit, so they are stored
 * under that edit's id as `boundary.edge.[…]`. The inserted offset moves them
 * and publishes the same boundaries under its own id; they resolve only
 * because a boundary edge is found by its name whoever published it
 * (ADR-013, 2026-12-06 amendment).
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
      const before = route('x-max', 3).beforeBlends?.();
      expect(before?.before.name).toBe('Side fillet');
      if (!before) return;

      const side = listFeaturesInOrder(document)[5]!;
      const picked =
        side.data.featureKind === 'fillet'
          ? side.data.edgeReferences?.[0]
          : null;
      expect(picked?.lineageName.startsWith('boundary.edge.')).toBe(true);

      before.command.validate(document);
      const candidate = before.command.apply(document);
      expect(
        listFeaturesInOrder(candidate).map((feature) => feature.name)
      ).toEqual([...names.slice(0, 5), 'Offset face', ...names.slice(5)]);
      const targets = affectedFeatureTargets(candidate, before.featureId);
      expect(targets.map((target) => target.featureName)).toEqual(
        expect.arrayContaining(['Side fillet', 'Back fillet', 'Raise top 3'])
      );

      const derived = await adapter.syncDocument(candidate);
      expect(derived.warnings).toEqual(document.derived.warnings);
      expect(
        directEditVerdict({
          command: before.command,
          targetBodyId: bodyId,
          derived,
          base: document,
          documentMoved: false,
          validationTargets: targets
        })
      ).toBeNull();

      // The fillet's edge was moved by the inserted edit, which republished
      // the same boundary under its own id; the stored pick still found it.
      const source = derived.bodyRepresentations[before.sourceBodyId]!;
      const moved = edgeBetween(source, 'x-max', 'z-max').reference;
      expect(moved?.lineageName).toBe(picked?.lineageName);
      expect(moved?.producingFeatureId).toBe(before.featureId);
      expect(moved?.producingFeatureId).not.toBe(picked?.producingFeatureId);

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
    });

    it('is one undo step and survives reopening', async () => {
      const before = route('y-max', -2).beforeBlends!()!;
      const manager = new CommandManager(document);
      manager.execute(before.command);
      expect(listFeaturesInOrder(manager.document)[5]!.featureId).toBe(
        before.featureId
      );
      const built = await adapter.syncDocument(manager.document);
      expect(built.warnings).toEqual(document.derived.warnings);
      const expected = built.bodyRepresentations[bodyId]!;
      expect(expected.bbox.max.y).toBeCloseTo(body.bbox.max.y - 2, 7);

      manager.undo();
      expect(listFeaturesInOrder(manager.document)).toHaveLength(9);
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

    it('is invited by the refusal to carry a blend, and never hides it', async () => {
      // Twelve past the front face swallows the cylinder's junction: the
      // local move cannot carry the junction blend, and the same move before
      // the two later fillets still has to. Both are refused, so the first
      // refusal is the one that stands.
      const plan = route('y-min', 12);
      const local = await judged(plan.command);
      expect(local.verdict?.detail).toMatch(/^resize blend: /);
      expect(
        local.verdict && refusalInvitesOffsetBeforeBlends(local.verdict)
      ).toBe(true);
      const before = plan.beforeBlends!()!;
      const candidate = before.command.apply(document);
      const derived = await adapter.syncDocument(candidate);
      expect(
        directEditVerdict({
          command: before.command,
          targetBodyId: bodyId,
          derived,
          base: document,
          documentMoved: false,
          validationTargets: affectedFeatureTargets(candidate, before.featureId)
        })
      ).not.toBeNull();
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
