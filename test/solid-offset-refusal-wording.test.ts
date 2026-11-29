import { beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  offsetSolidBody,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  SOLID_OFFSET_UNCLASSIFIED,
  plainRefusalSentence
} from '../apps/web/src/lib/refusalLanguage';

/**
 * Issues #2202 and #2207, end to end on the pinned kernel: what a refused
 * Solid offset says, read the way the command bar and History read it
 * (`plainRefusalSentence` over the rebuild's feature warning, in mm).
 *
 * #2202: a sleeve (R12 × 30 cylinder with a coaxial 5 mm bore) offset by the
 * bore radius or more. Remus refuses it as `cylinder offset collapses:
 * radius 2.500000 + offset …`, and the message used to say curved faces are
 * unsupported. It now names the bore and the radius Remus reported.
 *
 * #2207: a box with one square through-opening, all faces planar. Remus
 * refuses it with `wire loop walk: no unvisited edge`, a kernel bug that
 * stays open; only its wording is pinned here, and it must not blame a face
 * type the body does not have. When Remus fixes #2207 this case starts to
 * build and should become a positive pin on the 62 × 42 × 22 result.
 */
describe('a refused solid offset, worded from the real kernel', () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);

  const BORE_LIMIT =
    'A bore or inside round of radius 2.5 mm would close at this offset. Enter an offset below 2.5 mm to keep it.';

  /** Subtracts a 5 mm bore through the whole height of `stock`. */
  const bored = (
    stock: Pick<
      Parameters<typeof addPrimitiveFeature>[1],
      'primitiveKind' | 'dimensions'
    >
  ) => {
    let document = createProjectDocument('Bore', toUserId('user_2202'));
    document = addPrimitiveFeature(document, { name: 'Stock', ...stock });
    const target = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Bore',
      primitiveKind: 'cylinder',
      dimensions: { radius: 2.5, height: 60 }
    });
    const tool = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Through',
      targetBodyId: tool,
      translation: { x: 0, y: 0, z: -15 }
    }).document;
    return booleanBodies(document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [target, tool]
    }).document;
  };

  const offsetRefusal = async (document: ProjectDocument, distance: number) => {
    const source = document.bodyOrder.at(-1)!;
    const offset = offsetSolidBody(document, {
      name: 'Offset',
      targetBodyId: source,
      distance
    }).document;
    const derived = await adapter.syncDocument(offset);
    const warning = (derived.featureWarnings ?? []).find(
      ({ featureName }) => featureName === 'Offset'
    );
    return warning
      ? {
          message: warning.message,
          sentence: plainRefusalSentence(
            warning.message,
            warning.kernelRefusal,
            'mm',
            warning.featureName
          )
        }
      : null;
  };

  const sleeve = () =>
    bored({
      primitiveKind: 'cylinder',
      dimensions: { radius: 12, height: 30 }
    });

  it.each([2.5, 2.51, 3])(
    'names the bore and its 2.5 mm limit at +%s mm',
    async (distance) => {
      const refusal = await offsetRefusal(sleeve(), distance);
      expect(refusal?.message).toMatch(
        /cylinder offset collapses: radius 2\.5\d* \+ offset/
      );
      expect(refusal?.sentence).toBe(BORE_LIMIT);
    },
    120_000
  );

  it('does not report a bore collapse just below the bore radius', async () => {
    // Remus refuses +2.49 for a different reason (#2204, a postcondition
    // self-intersection), so only the collapse wording is pinned here.
    const refusal = await offsetRefusal(sleeve(), 2.49);
    expect(refusal?.message ?? '').not.toMatch(/offset collapses/);
    expect(refusal?.sentence ?? '').not.toMatch(/would close at this offset/);
    expect(refusal?.sentence ?? '').not.toMatch(/curved faces/);
  }, 120_000);

  it('names the bore in a conical frustum too', async () => {
    const refusal = await offsetRefusal(
      bored({
        primitiveKind: 'cone',
        dimensions: { bottomRadius: 12, topRadius: 8, height: 30 }
      }),
      2.51
    );
    expect(refusal?.sentence).toBe(BORE_LIMIT);
  }, 120_000);

  it('claims no face type for the all-planar square opening (#2207)', async () => {
    let document = createProjectDocument('Opening', toUserId('user_2207'));
    document = addPrimitiveFeature(document, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 60, height: 40, depth: 20 }
    });
    const box = document.bodyOrder.at(-1)!;
    document = addPrimitiveFeature(document, {
      name: 'Opening',
      primitiveKind: 'box',
      dimensions: { width: 12, height: 12, depth: 40 }
    });
    const opening = document.bodyOrder.at(-1)!;
    // A box primitive starts at its corner: the stock spans X0–60, Y0–40,
    // Z0–20 and the opening X8–20, Y14–26, through all of Z (#2207).
    document = transformBody(document, {
      name: 'Place',
      targetBodyId: opening,
      translation: { x: 8, y: 14, z: -10 }
    }).document;
    document = booleanBodies(document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [box, opening]
    }).document;
    const refusal = await offsetRefusal(document, 1);
    expect(refusal?.message).toMatch(/wire loop walk/);
    expect(refusal?.sentence).toBe(SOLID_OFFSET_UNCLASSIFIED);
  }, 120_000);
});
