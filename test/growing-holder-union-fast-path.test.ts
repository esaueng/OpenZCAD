import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGrowingHolderProposal } from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  growingHolderHistories
} from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder,
  setParameter
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toBodyId,
  toUserId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import type { RebuildProgress } from '../packages/kernel-adapter/src/rebuild-progress';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';

const selection = { featureIds: [], bodyIds: [], topologies: [] };
const tidy = (value: number) => Math.round(value * 1e9) / 1e9;
const DIMENSION = { x: 'width', y: 'height', z: 'depth' } as const;

/**
 * Performance audit 52c94735, finding 4: every opening edit of the drilled
 * synthetic holder fused its three pieces, found the negative end still
 * standing apart from the bridge across a one-float sliver, and repaired it
 * pairwise. Keep both contact proofs because the ends are separated,
 * but the aligned masks should no longer need the additional repair.
 */
describe('growing holder opening union', { timeout: 300_000 }, () => {
  let adapter: ExactKernelAdapter;
  let holder: ProjectDocument;

  beforeAll(async () => {
    await loadRemusTranslators();
    adapter = await createExactKernelAdapter();
    const stepText = readFileSync(
      fileURLToPath(
        new URL(
          './fixtures/hammer-holder/synthetic-holder.step',
          import.meta.url
        )
      ),
      'utf8'
    );
    const manager = new CommandManager(
      createProjectDocument('Holder', toUserId('user_holder_union'))
    );
    manager.execute(
      commandFactories.importStep({
        name: 'Holder',
        artifactId: 'holder',
        sourceName: 'synthetic-holder.step',
        stepText
      })
    );
    const imported = {
      ...manager.document,
      derived: await adapter.syncDocument(manager.document)
    };
    const applied = new CommandManager(imported);
    applied.runTransaction(
      'Parameterize the opening',
      commandsForCadPatch(
        imported,
        createGrowingHolderProposal(imported, selection)!
      )
    );
    holder = applied.document;
  }, 300_000);
  afterAll(() => adapter.dispose());

  /** The same holder with its masks as compilers placed them before. */
  function legacyLayout(document: ProjectDocument): ProjectDocument {
    const [history] = growingHolderHistories(document);
    const { min, max } = history!.recipe.envelope;
    const margin =
      1 +
      0.05 *
        Math.max(
          ...(['x', 'y', 'z'] as const).map((axis) => max[axis] - min[axis])
        );
    const manager = new CommandManager(document);
    const features = listFeaturesInOrder(document);
    for (const piece of Object.values(history!.pieceFeatures)) {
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
      const translation = {
        ...(placement.data.transform.translation as Record<
          'x' | 'y' | 'z',
          number
        >)
      };
      const dimensions = { ...(box.data.dimensions as Record<string, number>) };
      for (const axis of ['x', 'y', 'z'] as const) {
        if (translation[axis] >= min[axis]) continue;
        const upper = tidy(translation[axis] + dimensions[DIMENSION[axis]]!);
        translation[axis] = tidy(min[axis] - margin);
        dimensions[DIMENSION[axis]] = tidy(upper - translation[axis]);
      }
      manager.execute(
        commandFactories.updateFeature({
          featureId: box.featureId,
          data: { ...box.data, dimensions }
        })
      );
      manager.execute(
        commandFactories.updateFeature({
          featureId: placement.featureId,
          data: {
            ...placement.data,
            transform: { ...placement.data.transform, translation }
          }
        })
      );
    }
    expect(growingHolderHistories(manager.document)).toHaveLength(1);
    return manager.document;
  }

  /** Kernel calls made while the opening union itself builds. */
  async function editOpening(
    document: ProjectDocument,
    width: number
  ): Promise<{ derived: DerivedState; calls: Map<string, number> }> {
    const calls = new Map<string, number>();
    let inUnion = false;
    const proto = RemusKernel.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const watched = ['fuseAll', 'fuseDetailed', 'validateSolidDetailed'];
    const originals = watched.map((name) => [name, proto[name]!] as const);
    for (const [name, original] of originals)
      proto[name] = function (this: unknown, ...args: unknown[]) {
        if (inUnion) calls.set(name, (calls.get(name) ?? 0) + 1);
        return original.apply(this, args);
      };
    try {
      const derived = await adapter.syncDocument(
        setParameter(document, {
          name: 'opening_width',
          expression: String(width)
        }),
        (progress: RebuildProgress) => {
          if (
            progress.stage === 'feature' &&
            progress.name === 'Holder opening'
          )
            inUnion = progress.status === 'started';
        }
      );
      return { derived, calls };
    } finally {
      for (const [name, original] of originals) proto[name] = original;
    }
  }

  function published(derived: DerivedState) {
    expect(derived.warnings).toEqual([]);
    expect(derived.exportableBodyIds).toHaveLength(1);
    const bodyId = derived.exportableBodyIds[0]!;
    const body = derived.bodyRepresentations[toBodyId(bodyId)]!;
    if (body.analysis !== undefined) throw new Error('Analysis pending.');
    return {
      volume: body.volume,
      bbox: body.bbox,
      massProperties: body.massProperties,
      faces: (body.topology?.faces ?? []).map((face) => face.hash).sort(),
      edges: (body.topology?.edges ?? []).map((edge) => edge.hash).sort(),
      opposingPlanarFacePairs: body.topology?.opposingPlanarFacePairs?.length
    };
  }

  it('proves both adjacent contacts and performs one full fuse without repair', async () => {
    for (const width of [48, 39.5]) {
      const { derived, calls } = await editOpening(holder, width);
      const body = published(derived);
      expect(body.volume).toBeGreaterThan(0);
      expect(body.faces.length).toBeGreaterThan(0);
      expect(body.opposingPlanarFacePairs).toBeGreaterThan(0);
      expect(Object.fromEntries(calls), `width ${width}`).toEqual({
        fuseDetailed: 2,
        validateSolidDetailed: 2,
        fuseAll: 1
      });
    }
  });

  it('builds the same holder as the earlier mask layout did', async () => {
    const legacy = legacyLayout(holder);
    for (const width of [48, 39.5]) {
      const current = published((await editOpening(holder, width)).derived);
      const { derived, calls } = await editOpening(legacy, width);
      // The earlier layout still takes the repair; both end as one holder.
      expect(calls.get('fuseAll')).toBeGreaterThan(1);
      expect(published(derived)).toEqual(current);
    }
  });
});
