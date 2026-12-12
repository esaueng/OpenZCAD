import { describe, expect, it } from 'vitest';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import {
  CommandManager,
  commandFactories,
  growingHolderCommand,
  growingHolderHistories,
  type GrowingHolderRecipe
} from './index';

const rectangle = (width: number, height: number): SketchObjectData[] => [
  { objectKind: 'line', x1: 0, y1: 0, x2: width, y2: 0 },
  { objectKind: 'line', x1: width, y1: 0, x2: width, y2: height },
  { objectKind: 'line', x1: width, y1: height, x2: 0, y2: height },
  { objectKind: 'line', x1: 0, y1: height, x2: 0, y2: 0 }
];

/**
 * The tracked synthetic holder's measured opening (cuts 8.9 and 51.5), with
 * an arm height whose lower cut, 9.9, is another value a mask placed at its
 * overshoot used to miss: -4.05 + 13.95 is 9.899999999999999.
 */
function syntheticRecipe(
  targetBodyId: BodyId,
  withHeight: boolean
): GrowingHolderRecipe {
  return {
    version: 1,
    name: 'Holder opening',
    targetBodyId,
    axis: 'x',
    envelope: { min: { x: -0.5, y: 0, z: 0 }, max: { x: 60.5, y: 32, z: 20 } },
    cuts: [8.9, 51.5],
    center: 30,
    sourceOpening: 44,
    parameter: 'opening_width',
    minimumOpening: 1.5,
    section: rectangle(8, 20),
    ...(withHeight
      ? {
          height: {
            axis: 'y' as const,
            cuts: [9.9, 24.1] as [number, number],
            sourceHeight: 32,
            parameter: 'holder_height',
            minimumHeight: 20,
            sections: { negative: rectangle(8, 20), positive: rectangle(8, 20) }
          }
        }
      : {})
  };
}

function compiled(withHeight: boolean) {
  const manager = new CommandManager(
    createProjectDocument('Cut landing', toUserId('user_cut_landing'))
  );
  manager.execute(
    commandFactories.importStep({
      name: 'Holder',
      artifactId: 'holder',
      sourceName: 'holder.step',
      stepText: 'ISO-10303-21;'
    })
  );
  const recipe = syntheticRecipe(manager.document.bodyOrder[0]!, withHeight);
  manager.execute(growingHolderCommand(manager.document, recipe).command);
  return { manager, recipe };
}

const DIMENSION = { x: 'width', y: 'height', z: 'depth' } as const;
const tidy = (value: number) => Math.round(value * 1e9) / 1e9;

/** Every piece's mask box and the placement that puts it in the world. */
function masks(document: ProjectDocument) {
  const features = listFeaturesInOrder(document);
  const [history] = growingHolderHistories(document);
  expect(history).toBeDefined();
  return Object.entries(history!.pieceFeatures).map(([key, piece]) => {
    if (piece.data.featureKind !== 'boolean') throw new Error('unreachable');
    const maskBody = piece.data.targetBodyIds[1]!;
    const box = features.find((f) => f.bodyId === maskBody)!;
    const placement = features.find(
      (f) =>
        f.data.featureKind === 'transform' && f.data.targetBodyId === maskBody
    )!;
    if (
      box.data.featureKind !== 'primitive' ||
      placement.data.featureKind !== 'transform'
    )
      throw new Error('unreachable');
    return {
      key,
      box,
      placement,
      dimensions: box.data.dimensions as Record<string, number>,
      translation: placement.data.transform.translation as Record<
        'x' | 'y' | 'z',
        number
      >
    };
  });
}

/** Where the kernel puts a placed box's upper face along `axis`. */
const upperFace = (
  mask: ReturnType<typeof masks>[number],
  axis: 'x' | 'y' | 'z'
) => mask.translation[axis] + mask.dimensions[DIMENSION[axis]]!;

/** Rewrites one mask to the layout compilers emitted before cut landing. */
function toLegacyLayout(
  manager: CommandManager,
  mask: ReturnType<typeof masks>[number],
  recipe: GrowingHolderRecipe
) {
  const { min, max } = recipe.envelope;
  const margin =
    1 +
    0.05 *
      Math.max(
        ...(['x', 'y', 'z'] as const).map((axis) => max[axis] - min[axis])
      );
  const translation = { ...mask.translation };
  const dimensions = { ...mask.dimensions };
  for (const axis of ['x', 'y', 'z'] as const) {
    // A mask placed at a cut keeps that placement; only the overshoot moves.
    if (translation[axis] >= min[axis]) continue;
    const upper = tidy(translation[axis] + dimensions[DIMENSION[axis]]!);
    translation[axis] = tidy(min[axis] - margin);
    dimensions[DIMENSION[axis]] = tidy(upper - translation[axis]);
  }
  if (
    mask.placement.data.featureKind !== 'transform' ||
    mask.box.data.featureKind !== 'primitive'
  )
    throw new Error('unreachable');
  manager.execute(
    commandFactories.updateFeature({
      featureId: mask.box.featureId,
      data: { ...mask.box.data, dimensions }
    })
  );
  manager.execute(
    commandFactories.updateFeature({
      featureId: mask.placement.featureId,
      data: {
        ...mask.placement.data,
        transform: { ...mask.placement.data.transform, translation }
      }
    })
  );
}

describe('growing holder mask cut landing', () => {
  it('lands every carved end exactly on the cut the bridge starts at', () => {
    // Without landing, the negative end stopped one float short of its cut.
    expect(-4.55 + 13.45).not.toBe(8.9);
    expect(-4.05 + 13.95).not.toBe(9.9);
    for (const withHeight of [false, true]) {
      const { manager, recipe } = compiled(withHeight);
      const placed = masks(manager.document);
      const byKey = new Map(placed.map((mask) => [mask.key, mask]));
      const negative = withHeight
        ? ['negativeLower', 'negativeUpper']
        : ['negativeEnd'];
      for (const key of negative)
        expect(upperFace(byKey.get(key)!, 'x'), key).toBe(recipe.cuts[0]);
      for (const key of withHeight ? ['negativeLower', 'positiveLower'] : [])
        expect(upperFace(byKey.get(key)!, 'y'), key).toBe(
          recipe.height!.cuts[0]
        );
      // Every lower face is a cut or still overshoots the source envelope.
      const lowerCuts = [recipe.cuts[1], recipe.height?.cuts[1]];
      for (const mask of placed)
        for (const axis of ['x', 'y', 'z'] as const)
          if (!lowerCuts.includes(mask.translation[axis]))
            expect(mask.translation[axis]).toBeLessThan(
              recipe.envelope.min[axis]
            );
    }
  });

  it('still verifies a holder compiled with the earlier mask layout', () => {
    for (const withHeight of [false, true]) {
      const { manager, recipe } = compiled(withHeight);
      for (const mask of masks(manager.document))
        toLegacyLayout(manager, mask, recipe);
      const [history] = growingHolderHistories(manager.document);
      expect(history, `height ${withHeight}`).toBeDefined();
      // The history describes the layout the document actually carries.
      const first = history!.plan.pieces[0]!;
      expect(first.mask.min.x).toBe(-4.55);
      expect(
        first.mask.min.x + tidy(first.mask.max.x - first.mask.min.x)
      ).not.toBe(recipe.cuts[0]);
    }
  });

  it('refuses a holder whose pieces mix the two layouts', () => {
    const { manager, recipe } = compiled(true);
    const [first, second] = masks(manager.document);
    toLegacyLayout(manager, second!, recipe);
    expect(growingHolderHistories(manager.document)).toEqual([]);
    const other = compiled(true);
    toLegacyLayout(other.manager, masks(other.manager.document)[0]!, recipe);
    expect(growingHolderHistories(other.manager.document)).toEqual([]);
    expect(first).toBeDefined();
  });
});
