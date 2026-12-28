import { commandFactories as commands } from '@openzcad/command-system';
import { createBodyFeatureIds } from '@openzcad/document-core';
import type { UserId } from '@openzcad/shared';
import {
  DemoBuilder,
  buildBracket,
  buildFlange,
  buildHeatSink,
  params,
  type ExactSyncFn
} from './demos';
import { modelRecipe } from './modelRecipes';
import {
  validDimension,
  type ModelValues,
  type PublicModel
} from './publicModels';

/** Each build starts with a fresh document id, even for the three examples.
 * It never reads, resets or edits a user's working example. */
export async function buildPublicModel(
  model: PublicModel,
  values: ModelValues,
  owner: UserId,
  sync: ExactSyncFn
) {
  const dimensions: Record<string, number> = {};
  for (const f of model.fields) {
    const value = values[f.key] ?? '';
    if (!validDimension(f, value)) throw new Error('Check the dimensions.');
    dimensions[f.key] = Number(value);
  }
  const checked: ExactSyncFn = async (document) => {
    const derived = await sync(document);
    const failure = derived.featureWarnings?.find(
      (w) => w.kind === 'build-failed' || w.kind === 'refusal'
    );
    if (failure) throw new Error(failure.message);
    return derived;
  };
  switch (model.slug) {
    case 'mounting-bracket':
      return buildBracket(model, owner, checked, dimensions);
    case 'pipe-flange':
      return buildFlange(model, owner, checked, dimensions);
    case 'heat-sink':
      return buildHeatSink(model, owner, checked, dimensions);
  }

  const b = new DemoBuilder(model.name, owner);
  b.stage(
    'Define dimensions',
    'Dimensions',
    params(
      dimensions,
      Object.fromEntries(model.fields.map((f) => [f.key, f.label]))
    )
  );
  let stock = createBodyFeatureIds();
  const { blank, features } = modelRecipe(model.slug);
  b.stage('Create blank', 'Blank', [
    commands.addPrimitive({ ids: stock, name: 'Blank', ...blank })
  ]);
  for (const { name, operation, shape, translation, rotationDeg } of features) {
    const tool = createBodyFeatureIds();
    const result = createBodyFeatureIds();
    b.stage(name, name, [
      commands.addPrimitive({ ids: tool, name: name + ' tool', ...shape }),
      commands.transformBody({
        name: 'Position tool',
        targetBodyId: tool.bodyId,
        translation,
        rotationDeg
      }),
      commands.booleanBodies({
        ids: result,
        name,
        operation,
        targetBodyIds: [stock.bodyId, tool.bodyId]
      })
    ]);
    stock = result;
  }
  b.stage('Finish part', 'Finished', [
    commands.renameNode({ nodeId: stock.bodyNodeId, name: model.name }),
    commands.setNodeMetadata(
      { nodeId: stock.bodyNodeId, metadata: { color: '#e1a948' } },
      'Gold finish'
    )
  ]);
  return b.finish(await checked(b.document));
}
