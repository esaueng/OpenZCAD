/**
 * Small imported and native parts for the parameterize tests, built through
 * the same commands and kernel calls the app uses.
 */
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch
} from '@openzcad/command-system';
import type { CadPatchOperation } from '@openzcad/ai-contracts';
import {
  createProjectDocument,
  importStepBody,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type ParamValue,
  type ProjectDocument
} from '@openzcad/shared';
import {
  RemusKernel,
  remusTranslators
} from '../../packages/kernel-adapter/src/remus-runtime';
import { drillHole } from '../../packages/kernel-adapter/src/exact-cylinder-ops';
import {
  compositeCommands,
  cornerRectangleShape
} from '../../apps/web/src/lib/sketch/composites';

export interface DrilledHole {
  x: number;
  y: number;
  radius: number;
}

/** Four corner holes of one size and a larger one in the middle. */
export const PLATE_HOLES: readonly DrilledHole[] = [
  { x: 10, y: 10, radius: 2.75 },
  { x: 110, y: 10, radius: 2.75 },
  { x: 10, y: 70, radius: 2.75 },
  { x: 110, y: 70, radius: 2.75 },
  { x: 60, y: 40, radius: 10 }
];

function stepOf(build: (kernel: RemusKernel) => number): string {
  const kernel = new RemusKernel();
  try {
    return new TextDecoder().decode(
      remusTranslators().exportStep(
        kernel.serializeSolids(Uint32Array.of(build(kernel)))
      )
    );
  } finally {
    kernel.free();
  }
}

/** The STEP text of a plain block. */
export const blockStepText = (x: number, y: number, z: number): string =>
  stepOf((kernel) => kernel.makeBox(x, y, z));

async function importedSolid(
  adapter: ExactKernelAdapter,
  name: string,
  build: (kernel: RemusKernel) => number
): Promise<ProjectDocument> {
  const { document } = importStepBody(
    createProjectDocument(name, toUserId('test_user')),
    {
      name,
      artifactId: 'test_part',
      sourceName: 'part.step',
      stepText: stepOf(build)
    }
  );
  document.derived = await adapter.syncDocument(document);
  return document;
}

const drilledPlate =
  (holes: readonly DrilledHole[]) =>
  (kernel: RemusKernel): number =>
    holes.reduce(
      (solid, { x, y, radius }) =>
        drillHole(kernel, solid, {
          surfacePoint: { x, y, z: 8 },
          axis: { x: 0, y: 0, z: -1 },
          radius,
          depth: 8,
          entryExtension: 0.01,
          exitExtension: 0.01,
          style: 'simple'
        }),
      kernel.makeBox(120, 80, 8)
    );

/** The STEP text of {@link importedPlate}. */
export const plateStepText = (
  holes: readonly DrilledHole[] = PLATE_HOLES
): string => stepOf(drilledPlate(holes));

/** A 120 × 80 × 8 STEP plate with through holes. */
export const importedPlate = (
  adapter: ExactKernelAdapter,
  holes: readonly DrilledHole[] = PLATE_HOLES
): Promise<ProjectDocument> =>
  importedSolid(adapter, 'Plate', drilledPlate(holes));

/** Eight holes of eight sizes: eleven dimensions worth a parameter. */
export const BUSY_PLATE_HOLES: readonly DrilledHole[] = Array.from(
  { length: 8 },
  (_, index) => ({ x: 10 + index * 14, y: 40, radius: 2 + index * 0.4 })
);

/** A 100 × 60 × 40 STEP block whose right 60 are cut down to 15 high. */
export function importedStep(
  adapter: ExactKernelAdapter
): Promise<ProjectDocument> {
  return importedSolid(adapter, 'Bracket', (kernel) =>
    kernel.cut(
      kernel.makeBox(100, 60, 40),
      kernel.copyAndTransformSolid(
        kernel.makeBox(60, 60, 25),
        Float64Array.from([1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 15, 0, 0, 0, 1])
      )
    )
  );
}

async function patched(
  adapter: ExactKernelAdapter,
  manager: CommandManager,
  operations: CadPatchOperation[]
): Promise<ProjectDocument> {
  manager.runTransaction(
    'Fixture',
    commandsForCadPatch(manager.document, {
      proposalId: 'fixture',
      summary: 'fixture',
      assumptions: [],
      operations
    })
  );
  return rebuilt(adapter, manager);
}

async function rebuilt(
  adapter: ExactKernelAdapter,
  manager: CommandManager
): Promise<ProjectDocument> {
  manager.document = {
    ...manager.document,
    derived: await adapter.syncDocument(manager.document)
  };
  // A fixture that quietly built nothing would test nothing.
  if (manager.document.derived.warnings.length > 0)
    throw new Error(manager.document.derived.warnings.join(' '));
  return manager.document;
}

/**
 * The most ordinary ZCAD part: a rectangle drawn with the Rectangle tool (and
 * no dimension typed), extruded, with two equal holes. They go through the
 * plate unless `holeDepth` says how deep they stop. `diameters` makes other
 * holes: two at the ends, then one in the middle.
 */
export async function drawnPlate(
  adapter: ExactKernelAdapter,
  holeDepth?: number,
  diameters: readonly ParamValue[] = [5, 5]
): Promise<ProjectDocument> {
  const manager = new CommandManager(
    createProjectDocument('Drawn plate', toUserId('test_user'))
  );
  const drawn = compositeCommands(
    cornerRectangleShape({ x: 0, y: 0 }, { x: 90, y: 50 })!,
    {
      kind: 'new-sketch',
      name: 'Sketch 1',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 }
    }
  );
  manager.runTransaction(drawn.label, drawn.commands);
  let document = await patched(adapter, manager, [
    {
      kind: 'add_extrude',
      name: 'Extrude 1',
      sketchId: drawn.sketchId,
      distance: 6,
      samplePoint: { x: 45, y: 25 }
    }
  ]);
  // On a face looking along Z, `v` runs along X.
  for (const [index, diameter] of diameters.entries()) {
    const v = [-30, 30, 0][index]!;
    const bodyId = document.bodyOrder.at(-1)!;
    const top = document.derived.bodyRepresentations[
      bodyId
    ]!.topology!.faces.find(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        (face.geometry.normal?.z ?? 0) > 0.99
    )!;
    manager.execute(
      commandFactories.holeBody({
        name: `Hole ${index + 1}`,
        targetBodyId: bodyId,
        faceHash: top.hash,
        faceReference: top.reference,
        style: 'simple',
        diameter,
        ...(holeDepth === undefined
          ? { depthMode: 'through' as const }
          : { depthMode: 'blind' as const, depth: holeDepth }),
        position: { u: 0, v },
        positionAnchor: 'outer-centroid'
      })
    );
    document = await rebuilt(adapter, manager);
  }
  return document;
}

/** A plate sketched as one rectangle object with three circles inside it. */
export async function sketchedPlate(
  adapter: ExactKernelAdapter
): Promise<ProjectDocument> {
  const manager = new CommandManager(
    createProjectDocument('Sketched plate', toUserId('test_user'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Sketch 1',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'rectangle',
          width: 80,
          height: 40,
          centerX: 0,
          centerY: 0
        },
        { objectKind: 'circle', radius: 3, centerX: -30, centerY: 0 },
        { objectKind: 'circle', radius: 3, centerX: 30, centerY: 0 },
        { objectKind: 'circle', radius: 8, centerX: 0, centerY: 0 }
      ]
    })
  );
  const sketch = listFeaturesInOrder(manager.document)[0]!;
  if (sketch.data.featureKind !== 'sketch') throw new Error('No sketch.');
  return patched(adapter, manager, [
    {
      kind: 'add_extrude',
      name: 'Extrude 1',
      sketchId: sketch.data.sketchId,
      distance: 5,
      samplePoint: { x: 20, y: 15 }
    }
  ]);
}
