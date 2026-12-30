import {
  CommandManager,
  commandFactories as commands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  attachDerivedState,
  createBodyFeatureIds,
  createCheckpoint
} from '@openzcad/document-core';
import {
  createId,
  solveAssembly,
  type AssemblyFrame,
  type FeatureWarning,
  type UserId
} from '@openzcad/shared';
import {
  assemblyRecipes,
  type LibraryAssembly,
  type LibraryPart
} from './assemblyRecipes';
import {
  DemoBuilder,
  buildBracket,
  buildFlange,
  buildHeatSink,
  params,
  pickEdges,
  requireReferencedEdges,
  type DemoSeed,
  type ExactSyncFn
} from './demos';
import { printFile } from './printablesModels';
import {
  add,
  box,
  cut,
  hole,
  modelRecipe,
  recipe,
  round
} from './modelRecipes';
import {
  validDimension,
  type ModelValues,
  type PublicModel
} from './publicModels';

/** A feature that failed or was refused leaves an incomplete solid. */
export function requireBuilt(warnings: readonly FeatureWarning[] = []) {
  const failure = warnings.find(
    (w) => w.kind === 'build-failed' || w.kind === 'refusal'
  );
  if (failure) throw new Error(failure.message);
}

/** Each build starts with a fresh document id, even for the three examples.
 * It never reads, resets or edits a user's working example. */
export async function buildPublicModel(
  model: PublicModel,
  values: ModelValues,
  owner: UserId,
  sync: ExactSyncFn,
  readAsset: (path: string) => Promise<Response> = (path) => fetch(path),
  /** Leaves out marks that are slow to cut and only drawn on until then. */
  draft = false
) {
  const dimensions: Record<string, number> = {};
  for (const f of model.fields) {
    const value = values[f.key] ?? '';
    if (!validDimension(f, value)) throw new Error('Check the dimensions.');
    if (!f.motion) dimensions[f.key] = Number(value);
  }
  const checked: ExactSyncFn = async (document, complete) => {
    const derived = await sync(document, complete);
    requireBuilt(derived.featureWarnings);
    return derived;
  };
  if (model.slug === 'gridfinity-bin') {
    const { gridfinityStep } = await import('./gridfinity');
    const b = new DemoBuilder(model.name, owner);
    const ids = createBodyFeatureIds();
    b.stage('Generate bin', 'Bin', [
      commands.importStep({
        ids,
        name: model.name,
        sourceName: model.slug + '.step',
        stepText: gridfinityStep(dimensions),
        artifactId: createId('artifact')
      }),
      commands.setNodeMetadata(
        { nodeId: ids.bodyNodeId, metadata: { color: '#4286ba' } },
        'Bin color'
      )
    ]);
    return b.finish(await checked(b.document, true));
  }
  if (model.category === 'Printables') {
    const { mm, file, base } = printFile(model, values);
    const response = await readAsset('/models/esau/' + file + '.step.gz');
    if (!response.ok) throw new Error('Could not load the source file.');
    // Some asset hosts already decode gzip on the way to the browser.
    const bytes = await response.arrayBuffer();
    const stepText =
      new Uint8Array(bytes)[0] === 0x1f
        ? await new Response(
            new Blob([bytes])
              .stream()
              .pipeThrough(new DecompressionStream('gzip'))
          ).text()
        : new TextDecoder().decode(bytes);
    if (
      !stepText.startsWith('ISO-10303-21;') ||
      !stepText.trimEnd().endsWith('END-ISO-10303-21;')
    )
      throw new Error('Could not read the source file.');
    const name = model.name + (mm ? ' · ' + mm + ' mm' : '');
    const b = new DemoBuilder(name, owner);
    const ids = createBodyFeatureIds();
    const steps: AnyCommand[] = [
      commands.importStep({
        ids,
        name,
        sourceName: file + '.step',
        stepText,
        artifactId: createId('artifact')
      })
    ];
    if (base)
      steps.push(
        commands.transformBody({
          name: 'Place on XY plane',
          targetBodyId: ids.bodyId,
          translation: { x: 0, y: 0, z: -base }
        })
      );
    steps.push(
      commands.setNodeMetadata(
        { nodeId: ids.bodyNodeId, metadata: { color: model.color } },
        'Part color'
      )
    );
    b.stage('Import Esau Labs design', 'Original', steps);
    return b.finish(await checked(b.document, true));
  }
  switch (model.slug) {
    case 'mounting-bracket':
      return buildBracket(model, owner, checked, dimensions);
    case 'pipe-flange':
      return buildFlange(model, owner, checked, dimensions);
    case 'heat-sink':
      return buildHeatSink(model, owner, checked, dimensions);
  }

  const b = new DemoBuilder(model.name, owner);
  if (model.slug === 'hammer-holder') {
    const { hammers, ...lengths } = dimensions;
    b.stage(
      'Define dimensions',
      'Dimensions',
      params(
        lengths,
        Object.fromEntries(model.fields.map((f) => [f.key, f.label]))
      )
    );
    await buildHammerRack(b, checked, hammers!, model.name);
    return b.finish(await checked(b.document, true));
  }
  b.stage(
    'Define dimensions',
    'Dimensions',
    params(
      dimensions,
      Object.fromEntries(model.fields.map((f) => [f.key, f.label]))
    )
  );
  if (model.category === 'Assemblies') {
    buildAssembly(b, model, Number(values.position), draft);
  } else {
    buildPart(
      b,
      { name: model.name, shape: modelRecipe(model.slug), color: '#e1a948' },
      false
    );
  }
  return b.finish(await checked(b.document, true));
}

// The number of fork pairs sets the feature tree. All lengths stay editable
// in the project, including the spacing of the two through holes.
async function buildHammerRack(
  b: DemoBuilder,
  sync: ExactSyncFn,
  count: number,
  name: string
) {
  const pitch = '(opening + 2 * arm + 95)';
  const span = count - 1 + ' * ' + pitch;
  const width = 'max(spacing + 24, opening + 2 * arm + 12 + ' + span + ')';
  const blank = box(width, 54, 7);
  const plate = createBodyFeatureIds();
  b.stage('Back plate', 'Plate', [
    commands.addPrimitive({ ids: plate, name: 'Plate', ...blank })
  ]);
  const edges = requireReferencedEdges(
    pickEdges(
      await sync(b.document),
      plate.bodyId,
      () => true,
      (s) => s.x < 0.01 && s.y < 0.01 && s.z > 6.9
    ),
    'plate corners',
    { count: 4 }
  );
  const rounded = createBodyFeatureIds();
  b.stage('Round plate', 'Corners', [
    commands.filletEdges({
      name: 'Round plate',
      targetBodyId: plate.bodyId,
      edgeHashes: edges.hashes,
      edgeReferences: edges.references,
      size: 'corner_r',
      ids: rounded
    })
  ]);
  const features = ['-', '+'].map((sign) =>
    hole('(' + width + ' ' + sign + ' spacing) / 2', 42, '7')
  );
  for (let i = 0; i < count; i++) {
    const center = '(' + width + ' - ' + span + ') / 2 + ' + i + ' * ' + pitch;
    for (const side of [' - opening / 2 - arm', ' + opening / 2']) {
      const x = center + side;
      features.push(
        add('Support arm', box('arm', 'arm', 'reach + 7'), x, 8, 6),
        add('End stop', box('arm', 10, 6), x, 'arm + 7', 'reach + 7')
      );
    }
  }
  buildPart(
    b,
    { name, shape: recipe(blank, ...features), color: '#df6337' },
    false,
    rounded
  );
}

function buildPart(
  b: DemoBuilder,
  part: Pick<LibraryPart, 'name' | 'shape' | 'color' | 'placement' | 'mark'>,
  group: boolean,
  existing?: ReturnType<typeof createBodyFeatureIds>
) {
  const { name, shape, color, placement, mark } = part;
  let stock = existing ?? createBodyFeatureIds();
  // A component makes one revision. Single parts keep their finer-grained stages.
  const batch: AnyCommand[] = [];
  function stage(label: string, steps: AnyCommand[]) {
    if (group) batch.push(...steps);
    else b.stage(label, label, steps);
  }
  const features = 'gearType' in shape ? [] : [...shape.features];
  if (mark)
    features.push(
      cut(
        'Timing mark',
        round(String(mark.diameter), 2),
        mark.x,
        mark.y,
        mark.top + ' - 1'
      )
    );
  if ('gearType' in shape)
    stage(name, [commands.gearBody({ ids: stock, name, ...shape })]);
  else if (!existing)
    stage('Create blank', [
      commands.addPrimitive({ ids: stock, name: 'Blank', ...shape.blank })
    ]);
  for (const {
    name,
    operation,
    shape: toolShape,
    translation,
    rotationDeg
  } of features) {
    const tool = createBodyFeatureIds();
    const result = createBodyFeatureIds();
    stage(name, [
      commands.addPrimitive({
        ids: tool,
        name: name + ' tool',
        ...toolShape
      }),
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
  if (placement)
    batch.push(
      commands.transformBody({
        name: 'Place ' + name,
        targetBodyId: stock.bodyId,
        ...placement
      })
    );
  b.stage(group ? name : 'Finish part', group ? name : 'Finished', [
    ...batch,
    commands.renameNode({ nodeId: stock.bodyNodeId, name }),
    commands.setNodeMetadata(
      { nodeId: stock.bodyNodeId, metadata: { color } },
      name + ' finish'
    )
  ]);
  return stock.bodyId;
}

function buildAssembly(
  b: DemoBuilder,
  model: LibraryAssembly,
  position: number,
  draft: boolean
) {
  const parts = assemblyRecipes[model.slug]();
  const base = parts[0]!;
  const motion = model.fields.find((f) => f.motion)!;
  const components = parts.map((part) => ({
    bodyId: buildPart(b, draft ? { ...part, mark: undefined } : part, true),
    componentId: part.id,
    name: part.name,
    grounded: part === base
  }));
  const steps: AnyCommand[] = [commands.addAssemblyComponents({ components })];
  // The bodies are modelled in place. Matching joint frames preserve that
  // placement at zero, including the tooth phase of the wheel.
  for (const part of parts.slice(1)) {
    const axis = part.motion?.axis ?? { x: 0, y: 0, z: 1 };
    const frame: AssemblyFrame = {
      origin: part.motion?.origin ?? { x: 0, y: 0, z: 0 },
      zAxis: axis,
      xAxis: axis.x ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
    };
    steps.push(
      commands.addAssemblyJoint({
        joint: {
          id: part.id + '-joint',
          name: part.name,
          kind: part.motion?.kind ?? 'rigid',
          parent: { componentId: part.parent ?? base.id, frame },
          child: { componentId: part.id, frame },
          values: part.motion ? [0] : [],
          limits: part.motion
            ? [
                part.id === 'wheel'
                  ? null
                  : { min: motion.min, max: motion.max }
              ]
            : []
        }
      })
    );
  }
  if (model.slug === 'spur-gear-drive') {
    steps.push(
      commands.addAssemblyCoupling({
        coupling: {
          id: 'reduction',
          name: '2 to 1 reduction',
          ratio: -0.5,
          driver: { jointId: 'pinion-joint', dof: 0 },
          driven: { jointId: 'wheel-joint', dof: 0 },
          gears: { driver: 'pinion', driven: 'wheel' }
        }
      })
    );
  }
  const jointId = parts.find((p) => p.motion)!.id + '-joint';
  steps.push(
    commands.setAssemblyPose({ values: { [jointId]: [position] } }),
    commands.setAssemblyExplode({
      offsets: Object.fromEntries(parts.map((p) => [p.id, p.explode]))
    })
  );
  b.stage('Assemble mechanism', 'Assembled', steps);
  const solved = solveAssembly(b.document.assembly!);
  if (solved.unsolved.size || solved.values.get(jointId)?.[0] !== position)
    throw new Error('Could not solve the assembly at this position.');
}

// Scrubbing a joint only changes the component transforms. Always branch
// from the last solid build so slider events don't fill the undo history.
export function movePublicAssembly(seed: DemoSeed, position: number): DemoSeed {
  const source = seed.saveStates.at(-1)!;
  const driver = source.assembly?.joints.find(
    (joint) => joint.kind !== 'rigid'
  );
  if (!driver) throw new Error('Missing motion joint.');
  if (driver.values[0] === position) return seed;
  const manager = new CommandManager(source);
  manager.execute(
    commands.setAssemblyPose({ values: { [driver.id]: [position] } })
  );
  const posed = createCheckpoint(manager.document, 'Set position');
  return {
    document: attachDerivedState(posed, seed.document.derived),
    saveStates: [...seed.saveStates, posed]
  };
}
