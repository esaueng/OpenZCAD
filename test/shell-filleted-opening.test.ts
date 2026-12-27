import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  holeBody,
  listFeaturesInOrder,
  shellBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  SHELL_FILLET_AT_OPENING,
  plainRefusal
} from '../apps/web/src/lib/refusalLanguage';
import { expectPassedThrough } from './support/failed-pass-through';

/**
 * Issue #1630: a 65 × 40 × 10 plate with a Ø8 through hole and an R2 fillet
 * on one top outside edge refused a Shell opened through its top face, at
 * any wall thickness; with the fillet suppressed the same Shell built.
 *
 * The kernel still refuses that plate: with a round hole through the opened
 * face it finds no flat rim to close the wall the fillet exposes.
 *
 * Without the hole, Remus builds it since 2026.3.52, in two ways. From the
 * fillet's radius up, the wall behind the fillet has its asked thickness and
 * a flat rim (or, at the radius itself, ends in the fillet's own edge). Under
 * the radius, the kernel runs the wall straight up through the fillet: the
 * rim ends short of the opened face in a knife edge, and the wall there is
 * thinner than asked. The app builds the first and refuses the second by
 * type, keeps the filleted plate, and names the wall that builds
 * (`wallThinnedByRound`, `shell-refusal-cause.ts`).
 */

const user = toUserId('user_shell_filleted_opening');
const last = (document: ProjectDocument): BodyId => document.bodyOrder.at(-1)!;

function topFace(body: BodyRepresentation) {
  return body.topology!.faces.find(
    (face) =>
      face.geometry?.surfaceType === 'plane' &&
      (face.geometry.normal?.z ?? 0) > 0.999 &&
      Math.abs(face.geometry.center.z - body.bbox.max.z) < 1e-6
  )!;
}

describe('#1630 shell through a face a fillet runs into', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  /**
   * Plate → Ø8 hole when `drilled` → fillet on the top edge along `edge` →
   * shell the top.
   */
  async function recipe(edge: 'x' | 'y', thickness: number, drilled = true) {
    let document = addPrimitiveFeature(createProjectDocument('Plate', user), {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 65, height: 40, depth: 10 }
    });
    let derived = await adapter.syncDocument(document);
    if (drilled) {
      const top = topFace(derived.bodyRepresentations[last(document)]!);
      document = holeBody(document, {
        name: 'Hole',
        targetBodyId: last(document),
        faceHash: top.hash,
        ...(top.reference ? { faceReference: top.reference } : {}),
        style: 'simple',
        diameter: 8,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        positionAnchor: 'centroid'
      }).document;
      derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
    }
    const plate = derived.bodyRepresentations[last(document)]!;
    // One top outside edge: the one at the plate's minimum x (or y) side.
    const side = edge === 'x' ? 0 : 1;
    const picked = plate.topology!.edges.filter((candidate) => {
      for (let index = 0; index < candidate.points.length; index += 3) {
        if (
          Math.abs(candidate.points[index + side]! - plate.bbox.min[edge]) >
            1e-6 ||
          Math.abs(candidate.points[index + 2]! - plate.bbox.max.z) > 1e-6
        )
          return false;
      }
      return true;
    });
    expect(picked).toHaveLength(1);
    document = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: last(document),
      edgeHashes: [picked[0]!.hash],
      ...(picked[0]!.reference
        ? { edgeReferences: [picked[0]!.reference] }
        : {}),
      size: 2
    }).document;
    derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const filletedId = last(document);
    const filleted = derived.bodyRepresentations[filletedId]!;
    const opening = topFace(filleted);
    document = shellBody(document, {
      name: 'Shell',
      targetBodyId: filletedId,
      openingFaceHashes: [opening.hash],
      ...(opening.reference
        ? { openingFaceReferences: [opening.reference] }
        : {}),
      thickness
    }).document;
    return { document, filletedId, filleted };
  }

  function shellWarning(document: ProjectDocument, derived: DerivedState) {
    const shell = listFeaturesInOrder(document).find(
      (feature) => feature.name === 'Shell'
    )!;
    return (derived.featureWarnings ?? []).find(
      (warning) => warning.featureId === shell.featureId
    );
  }

  it.each([
    ['x', 2],
    ['x', 3],
    ['y', 2]
  ] as const)(
    'builds a wall at least as thick as the fillet (fillet along %s, %s mm wall)',
    async (edge, thickness) => {
      const { document, filleted } = await recipe(edge, thickness, false);
      const derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[last(document)]!;
      const t = thickness;
      expect(body.volume).toBeCloseTo(
        65 * 40 * 10 -
          2 * 2 * (1 - Math.PI / 4) * (edge === 'x' ? 40 : 65) -
          (65 - 2 * t) * (40 - 2 * t) * (10 - t),
        4
      );
      expect(body.bbox).toEqual(filleted.bbox);
      const step = await adapter.exportStep(document, [last(document)]);
      const read = await adapter.inspectStep(step);
      expect(read).toMatchObject({ solid: true, valid: true });
      expect(read.volume).toBeCloseTo(body.volume, 3);
    },
    300_000
  );

  const thinned =
    'the wall is thinner than its radius, so it would thin to nothing';
  const noRim =
    "a free loop of the shelled body lies in none of the opened faces' planes";
  it.each([
    ['plain', 'x', 1, thinned],
    ['plain', 'x', 0.5, thinned],
    ['plain', 'y', 1, thinned],
    ['drilled', 'x', 3, noRim],
    ['drilled', 'x', 2, noRim],
    ['drilled', 'x', 1, thinned],
    ['drilled', 'x', 0.5, thinned],
    ['drilled', 'y', 2, noRim]
  ] as const)(
    'refuses by type and keeps the filleted plate (%s, fillet along %s, %s mm wall)',
    async (kind, edge, thickness, words) => {
      const { document, filletedId, filleted } = await recipe(
        edge,
        thickness,
        kind === 'drilled'
      );
      const derived = await adapter.syncDocument(document);
      const warning = shellWarning(document, derived);
      // Typed, so the card and Done read a refusal rather than parse prose.
      expect(warning).toMatchObject({
        kind: 'build-failed',
        kernelRefusal: {
          family: 'modeling',
          category: 'unsupported',
          code: 'shell_refused',
          reason: 'rounded_face_at_opening'
        }
      });
      expect(warning!.message).toContain(words);
      // None of the shell's geometry is made: the filleted plate is handed
      // through under the Shell's result id, unchanged (ADR-017).
      expectPassedThrough(derived, last(document), filletedId);
      expect(derived.bodyRepresentations[last(document)]!.volume).toBeCloseTo(
        filleted.volume,
        9
      );
      // What the card says: the cause, not "try a thinner wall".
      const plain = plainRefusal(
        warning!.message.replace(/^Feature "Shell": /, ''),
        warning!.kernelRefusal
      );
      if (kind === 'plain') {
        expect(warning!.kernelRefusal!.builds).toBeCloseTo(2, 9);
        expect(plain.message).toBe(
          'This wall is thinner than a fillet or other rounded face that runs smoothly into the open face, which Shell cannot build yet. A wall of 2 builds with the same openings.'
        );
      } else {
        // No wall was found to build, so none is offered.
        expect(warning!.kernelRefusal).not.toHaveProperty('builds');
        expect(plain.message).toBe(SHELL_FILLET_AT_OPENING);
        expect(plain.message).toContain('A thinner wall will not help');
      }
      expect(plain.detail).toContain('Remus shell refused');
      expect(plain.category).toBe('unsupported');
    },
    300_000
  );

  it('shells the same plate at 2 mm once the fillet is suppressed', async () => {
    const { document } = await recipe('x', 2);
    const fillet = listFeaturesInOrder(document).find(
      (feature) => feature.name === 'Fillet'
    )!;
    const suppressed: ProjectDocument = {
      ...document,
      nodes: {
        ...document.nodes,
        [fillet.id]: {
          ...fillet,
          metadata: {
            ...fillet.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    };
    const derived = await adapter.syncDocument(suppressed);
    expect(shellWarning(suppressed, derived)).toBeUndefined();
    const shell = derived.bodyRepresentations[last(suppressed)]!;
    // The plate less its Ø8 bore, less the 61 × 36 × 8 pocket open through
    // the top, plus the Ø12 column the pocket leaves around the bore.
    expect(shell.volume).toBeCloseTo(
      65 * 40 * 10 - Math.PI * 4 * 4 * 10 - 61 * 36 * 8 + Math.PI * 6 * 6 * 8,
      4
    );
  }, 300_000);
});
