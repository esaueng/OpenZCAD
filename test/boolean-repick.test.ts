import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  booleanBodies,
  booleanRepickBreaks,
  booleanRepickRefusal,
  createProjectDocument,
  listFeaturesInOrder,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BooleanKeepOriginals,
  type BooleanOperation,
  type DerivedState,
  type FaceTopology,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';

/**
 * M11: a Boolean's bodies re-picked, and its type switched, in History.
 * Every expected volume is a closed form, never a recorded kernel value.
 *
 * Fixture B (as `boolean-role-correction.test.ts`), mm:
 *   Block = [0,20] × [0,10] × [0,10] = 2000
 *   Post  = [15,25] × [5,15] × [0,30] = 3000, sharing 5 × 5 × 10 = 250
 *   Core  = [−5,5] × [−5,5] × [0,30], cutting Block's corner 5 × 5 × 10 = 250
 *   Spare = [40,50] × [0,10] × [0,10], clear of every other body
 * Block − Post 1750, and offsetting the wall Post cut (x = 15, 5 × 10) by
 * 2 mm gives back 2 × 5 × 10 = 100.
 *
 * The cube pair (as `solid-result-options.test.ts`): two 10 mm cubes, the
 * second moved (5, 5, 0), share 5 × 5 × 10 = 250: union 1750, subtract
 * 750, intersect 250, each cube 1000 whole.
 */
const user = toUserId('user_boolean_repick');

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 120_000);
afterAll(() => adapter.dispose());

function near(actual: number | undefined, expected: number, label: string) {
  expect(actual, label).toBeDefined();
  expect(Math.abs(actual! - expected), label).toBeLessThan(
    Math.max(1, expected) * 1e-6
  );
}

function box(
  document: ProjectDocument,
  name: string,
  dimensions: { width: number; height: number; depth: number },
  at: { x: number; y: number; z: number } | null
): { document: ProjectDocument; bodyId: BodyId } {
  let next = addPrimitiveFeature(document, {
    name,
    primitiveKind: 'box',
    dimensions
  });
  const bodyId = next.bodyOrder.at(-1)!;
  if (at) {
    next = transformBody(next, {
      name: `Place ${name}`,
      targetBodyId: bodyId,
      translation: at
    }).document;
  }
  return { document: next, bodyId };
}

interface Repick {
  document: ProjectDocument;
  boolean: FeatureNode;
  block: BodyId;
  post: BodyId;
  core: BodyId;
  spare: BodyId;
  resultId: BodyId;
}

/**
 * Block − Post − Core, then an offset of the wall Post cut: a later
 * feature that reads operand slot 1 by name.
 */
async function offsetOfPostWall(): Promise<Repick> {
  let document = createProjectDocument('Boolean repick', user);
  const block = box(
    document,
    'Block',
    { width: 20, height: 10, depth: 10 },
    null
  );
  const post = box(
    block.document,
    'Post',
    { width: 10, height: 10, depth: 30 },
    {
      x: 15,
      y: 5,
      z: 0
    }
  );
  const core = box(
    post.document,
    'Core',
    { width: 10, height: 10, depth: 30 },
    {
      x: -5,
      y: -5,
      z: 0
    }
  );
  const spare = box(
    core.document,
    'Spare',
    { width: 10, height: 10, depth: 10 },
    {
      x: 40,
      y: 0,
      z: 0
    }
  );
  const cut = booleanBodies(spare.document, {
    name: 'Subtract',
    operation: 'subtract',
    targetBodyIds: [block.bodyId, post.bodyId, core.bodyId]
  });
  const derived = await adapter.syncDocument(cut.document);
  const body = derived.bodyRepresentations[cut.bodyId]!;
  near(body.volume, 2000 - 250 - 250, 'cut');
  const wall = body.topology!.faces.find(
    (face: FaceTopology) =>
      face.reference?.lineageName ===
      'boolean.face.operand.1.primitive.box.face.x-min'
  );
  expect(wall, 'the wall Post cut is named for slot 1').toBeDefined();
  const plan = planFaceOffset({
    document: { ...cut.document, derived },
    bodyId: cut.bodyId,
    face: wall!,
    faceHash: wall!.hash,
    offset: 2
  });
  expect(plan?.kind).toBe('direct-edit');
  const manager = new CommandManager(cut.document);
  manager.execute(plan!.command);
  document = manager.document;
  const boolean = listFeaturesInOrder(document).find(
    (feature) => feature.name === 'Subtract'
  )!;
  return {
    document,
    boolean,
    block: block.bodyId,
    post: post.bodyId,
    core: core.bodyId,
    spare: spare.bodyId,
    resultId: document.bodyOrder.at(-1)!
  };
}

describe('M11 re-pick from the card: references read through a slot', () => {
  it('refuses a swap, by name, rather than move the offset onto Block', async () => {
    const fixture = await offsetOfPostWall();
    const offsetName = listFeaturesInOrder(fixture.document).at(-1)!.name;
    const swapped = [fixture.post, fixture.block, fixture.core];
    expect(
      booleanRepickBreaks(fixture.document, fixture.boolean.featureId, swapped)
    ).toEqual([{ holderName: offsetName, operandBodyIds: [fixture.post] }]);
    const sentence = booleanRepickRefusal(
      fixture.document,
      fixture.boolean.featureId,
      swapped
    );
    expect(sentence).toBe(
      `Subtract cannot change its bodies this way: ${offsetName} uses faces or edges from Post Body, which would move onto another body. Edit or delete ${offsetName} first.`
    );
    // The edit command's check refuses it (the in-place preview runs the
    // same check), and the document is left as it was.
    const swap = commandFactories.updateFeature({
      featureId: fixture.boolean.featureId,
      data: { featureKind: 'boolean', targetBodyIds: swapped }
    });
    expect(() => swap.validate(fixture.document)).toThrow(sentence!);
    const manager = new CommandManager(fixture.document);
    const before = manager.document;
    expect(() => manager.execute(swap)).toThrow(sentence!);
    expect(manager.document).toBe(before);
  });

  it('replays a command log that recorded such a swap before the check (review finding)', async () => {
    // A log written before this check may hold the swap; replay skips
    // validation refusals, so the saved document still reconstructs.
    const fixture = await offsetOfPostWall();
    const swapped = [fixture.post, fixture.block, fixture.core];
    const recorded = commandFactories
      .updateFeature({
        featureId: fixture.boolean.featureId,
        data: { featureKind: 'boolean', targetBodyIds: swapped }
      })
      .serialize();
    const replayed = replayCommands(fixture.document, [recorded]);
    expect(
      listFeaturesInOrder(replayed).find(
        (feature) => feature.featureId === fixture.boolean.featureId
      )!.data
    ).toMatchObject({ targetBodyIds: swapped });
    // The plain edit applies too: the refusal is the command's check.
    expect(
      updateFeature(fixture.document, {
        featureId: fixture.boolean.featureId,
        data: { featureKind: 'boolean', targetBodyIds: swapped }
      })
    ).toBeDefined();
  });

  it('refuses taking out the tool the offset reads, and a replacement in its place', async () => {
    const fixture = await offsetOfPostWall();
    for (const next of [
      [fixture.block, fixture.core],
      [fixture.block, fixture.spare, fixture.core]
    ]) {
      expect(
        booleanRepickBreaks(
          fixture.document,
          fixture.boolean.featureId,
          next
        ).flatMap((entry) => entry.operandBodyIds)
      ).toEqual([fixture.post]);
    }
  });

  it('takes a re-pick that leaves slot 1 alone as one undoable edit of the same feature', async () => {
    const fixture = await offsetOfPostWall();
    const manager = new CommandManager(fixture.document);
    const count = listFeaturesInOrder(manager.document).length;
    // Core out: Block − Post, the offset still on Post's wall: 1750 + 100.
    for (const [targets, volume] of [
      [[fixture.block, fixture.post], 1750 + 100],
      // Spare added at the end cuts nothing: still 1750 − 250 + 100.
      [[fixture.block, fixture.post, fixture.core, fixture.spare], 1500 + 100]
    ] as const) {
      expect(
        booleanRepickRefusal(
          manager.document,
          fixture.boolean.featureId,
          targets
        )
      ).toBeNull();
      manager.execute(
        commandFactories.updateFeature({
          featureId: fixture.boolean.featureId,
          data: { featureKind: 'boolean', targetBodyIds: [...targets] }
        })
      );
      expect(listFeaturesInOrder(manager.document)).toHaveLength(count);
      const derived = await adapter.syncDocument(manager.document);
      expect(
        (derived.featureWarnings ?? []).filter(
          (warning) =>
            warning.kind === 'build-failed' || warning.kind === 'refusal'
        )
      ).toEqual([]);
      near(
        derived.bodyRepresentations[fixture.resultId]?.volume,
        volume,
        targets.length === 2 ? 'Core out' : 'Spare added'
      );
      manager.undo();
    }
    const undone = await adapter.syncDocument(manager.document);
    near(
      undone.bodyRepresentations[fixture.resultId]?.volume,
      1500 + 100,
      'undone'
    );
  });

  it('reads slots from edges two operands made and from names a later feature wraps', async () => {
    const fixture = await offsetOfPostWall();
    const offset = listFeaturesInOrder(fixture.document).at(-1)!;
    const renamed = (
      lineageName: string,
      producer = fixture.boolean.featureId
    ) => {
      const document = structuredClone(fixture.document);
      const node = Object.values(document.nodes).find(
        (candidate) =>
          candidate.kind === 'feature' &&
          candidate.featureId === offset.featureId
      ) as FeatureNode;
      const data = node.data as unknown as {
        operation: {
          faceReference: { lineageName: string; producingFeatureId: string };
        };
      };
      data.operation.faceReference.lineageName = lineageName;
      data.operation.faceReference.producingFeatureId = producer;
      return document;
    };
    const coreOut = [fixture.block, fixture.post];
    const swapped = [fixture.post, fixture.block, fixture.core];
    const broken = (document: ProjectDocument, next: BodyId[]) =>
      booleanRepickBreaks(document, fixture.boolean.featureId, next).flatMap(
        (entry) => entry.operandBodyIds
      );
    // An edge between Block and Core: taking Core out breaks it.
    const between = renamed(
      'boolean.edge.between.operand.0.primitive.box.face.y-min|operand.2.primitive.box.face.x-max'
    );
    expect(broken(between, coreOut)).toEqual([fixture.core]);
    expect(broken(between, swapped)).toEqual([fixture.block]);
    // A name the offset itself publishes from Post's wall, wrapped by a
    // later pattern: read through the wrapper.
    const wrapped = renamed(
      'pattern.face.instance.1.boolean.face.operand.1.primitive.box.face.x-min',
      offset.featureId
    );
    expect(broken(wrapped, swapped)).toEqual([fixture.post]);
    expect(broken(wrapped, coreOut)).toEqual([]);
    // A Boolean that may pass its Base through (activeWhen, or suppressed)
    // adds no prefix there: a later Subtract's name from it carries the
    // Base's own name alone, so it is taken to read the Base (review
    // finding: an inactive Boolean let the offset follow a new Base).
    const passedName = renamed(
      'boolean.face.operand.0.primitive.box.face.z-max',
      offset.featureId
    );
    expect(broken(passedName, swapped)).toEqual([]);
    const conditional = structuredClone(passedName);
    const own = Object.values(conditional.nodes).find(
      (candidate) =>
        candidate.kind === 'feature' &&
        candidate.featureId === fixture.boolean.featureId
    ) as FeatureNode;
    (own.data as { activeWhen?: unknown }).activeWhen = 'ShowCut';
    expect(broken(conditional, swapped)).toEqual([fixture.block]);
    // Its tools never pass through: taking Core out still breaks nothing.
    expect(broken(conditional, coreOut)).toEqual([]);
    const suppressed = structuredClone(passedName);
    const node = Object.values(suppressed.nodes).find(
      (candidate) =>
        candidate.kind === 'feature' &&
        candidate.featureId === fixture.boolean.featureId
    ) as FeatureNode;
    node.metadata = { ...node.metadata, suppressed: true };
    expect(broken(suppressed, swapped)).toEqual([fixture.block]);
    // Suppressed only in another configuration row (re-check finding): the
    // active row builds it, but the other row passes its Base through.
    const configured = structuredClone(passedName);
    configured.configurations = {
      columns: [{ kind: 'suppression', featureId: fixture.boolean.featureId }],
      rows: [
        { id: 'row_built', name: 'Built', parameters: {}, suppressed: {} },
        {
          id: 'row_off',
          name: 'Off',
          parameters: {},
          suppressed: { [fixture.boolean.featureId]: true }
        }
      ],
      activeRowId: 'row_built'
    } as unknown as ProjectDocument['configurations'];
    expect(broken(configured, swapped)).toEqual([fixture.block]);
    // A name with no slot (held by hash alone elsewhere) breaks nothing.
    expect(broken(renamed('direct-edit.face.offset'), swapped)).toEqual([]);
    // Neither does a name of a feature that does not build on the result.
    const unrelated = renamed(
      'boolean.face.operand.1.primitive.box.face.x-min',
      listFeaturesInOrder(fixture.document)[0]!.featureId
    );
    expect(broken(unrelated, swapped)).toEqual([]);
  });
});

describe('M11 boolean type switched in History: closed-form cube oracles', () => {
  const ORACLE: Record<BooleanOperation, number> = {
    union: 1750,
    subtract: 750,
    intersect: 250
  };
  const OPERATIONS = ['union', 'subtract', 'intersect'] as const;

  function cubes(
    operation: BooleanOperation,
    keepOriginals: BooleanKeepOriginals
  ) {
    let document = createProjectDocument('Switched type', user);
    const left = box(
      document,
      'Left',
      { width: 10, height: 10, depth: 10 },
      null
    );
    const right = box(
      left.document,
      'Right',
      { width: 10, height: 10, depth: 10 },
      {
        x: 5,
        y: 5,
        z: 0
      }
    );
    const result = booleanBodies(right.document, {
      name: 'Boolean',
      operation,
      targetBodyIds: [left.bodyId, right.bodyId],
      keepOriginals
    });
    document = result.document;
    return {
      document,
      left: left.bodyId,
      right: right.bodyId,
      resultId: result.bodyId,
      featureId: listFeaturesInOrder(document).at(-1)!.featureId
    };
  }

  function liveIds(derived: DerivedState): string[] {
    return Object.entries(derived.bodyRepresentations)
      .filter(([, body]) => !body.consumed)
      .map(([id]) => id)
      .sort();
  }

  for (const from of OPERATIONS) {
    for (const to of OPERATIONS) {
      if (from === to) continue;
      it(`${from} → ${to} keeps Base body: ${ORACLE[from]} → ${ORACLE[to]}, one undo`, async () => {
        const fixture = cubes(from, 'target');
        const manager = new CommandManager(fixture.document);
        const count = listFeaturesInOrder(manager.document).length;
        manager.execute(
          commandFactories.updateFeature({
            featureId: fixture.featureId,
            data: { featureKind: 'boolean', operation: to }
          })
        );
        // Rebuilt in place: the same feature and result id, the keep choice
        // and operands as stored.
        const features = listFeaturesInOrder(manager.document);
        expect(features).toHaveLength(count);
        expect(features.at(-1)!.data).toEqual({
          featureKind: 'boolean',
          operation: to,
          targetBodyIds: [fixture.left, fixture.right],
          keepOriginals: 'target'
        });
        const switched = await adapter.syncDocument(manager.document);
        near(
          switched.bodyRepresentations[fixture.resultId]?.volume,
          ORACLE[to],
          `${to} result`
        );
        // The kept Base is whole beside the result; the Tool is consumed.
        near(
          switched.bodyRepresentations[fixture.left]?.volume,
          1000,
          'kept Left'
        );
        expect(liveIds(switched)).toEqual(
          [fixture.resultId, fixture.left].sort()
        );
        manager.undo();
        expect(
          listFeaturesInOrder(manager.document).at(-1)!.data
        ).toMatchObject({ operation: from, keepOriginals: 'target' });
        const undone = await adapter.syncDocument(manager.document);
        near(
          undone.bodyRepresentations[fixture.resultId]?.volume,
          ORACLE[from],
          `${from} after undo`
        );
      });
    }
  }
});
