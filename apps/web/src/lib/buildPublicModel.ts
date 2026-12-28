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
  const body =
    model.slug === 'spacer'
      ? commands.addPrimitive({
          ids: stock,
          name: 'Sleeve',
          primitiveKind: 'cylinder',
          dimensions: { radius: 'outer_d / 2', height: 'height' }
        })
      : commands.addPrimitive({
          ids: stock,
          name: 'Blank',
          primitiveKind: 'box',
          dimensions: {
            width: 'width',
            height: 'depth',
            depth: model.slug === 'parts-tray' ? 'height' : 'thickness'
          }
        });
  b.stage('Create blank', 'Blank', [body]);

  function cut(
    name: string,
    shape: 'box' | 'cylinder',
    dimensions: Record<string, string>,
    x: string | number,
    y: string | number,
    z: string | number
  ) {
    const tool = createBodyFeatureIds();
    const result = createBodyFeatureIds();
    b.stage(name, name, [
      commands.addPrimitive({
        ids: tool,
        name: name + ' tool',
        primitiveKind: shape,
        dimensions
      }),
      commands.transformBody({
        name: 'Position tool',
        targetBodyId: tool.bodyId,
        translation: { x, y, z }
      }),
      commands.booleanBodies({
        ids: result,
        name,
        operation: 'subtract',
        targetBodyIds: [stock.bodyId, tool.bodyId]
      })
    ]);
    stock = result;
  }

  switch (model.slug) {
    case 'parts-tray':
      cut(
        'Tray pocket',
        'box',
        {
          width: 'width - 2 * wall',
          height: 'depth - 2 * wall',
          depth: 'height'
        },
        'wall',
        'wall',
        'wall'
      );
      break;
    case 'spacer':
      cut(
        'Through bore',
        'cylinder',
        { radius: 'bore_d / 2', height: 'height + 2' },
        0,
        0,
        -1
      );
      break;
    case 'adapter-plate':
      for (const x of ['inset', 'width - inset']) {
        for (const y of ['inset', 'depth - inset']) {
          cut(
            'Mounting hole',
            'cylinder',
            { radius: 'hole_d / 2', height: 'thickness + 2' },
            x,
            y,
            -1
          );
        }
      }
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
