import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateConfiguration,
  addAssemblyComponents,
  addAssemblyJoint,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchFeature,
  assemblyInterferenceOperands,
  attachDerivedState,
  coverSweepRestPairs,
  createConfigurations,
  createProjectDocument,
  extrudeSketch,
  getLatestSketchId,
  importStepBody,
  planAssemblySweep,
  runAssemblySweep,
  setConfigurationCell,
  setParameter,
  summarizeSweptPairs,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody, buildRecordIsClean,
  IDENTITY_PLACEMENT,
  toUserId,
  type AssemblyFrame,
  type BodyId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';

/**
 * AS04: an interference result is final only when every build it read is
 * clean, the model's and each pinned configuration row's. Clean is one
 * question asked of the build's own record (`buildRecordIsClean`, and
 * nothing it built waiting on a font or source): no failed feature whose
 * input stands where its result should be, no refused shape, no missing
 * source. Anything else is provisional: never final, never held for a later
 * request, never taken for the pairs a sweep leaves at rest.
 */
const owner = toUserId('user_as04_clean');

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
}, 120_000);
afterAll(() => adapter.dispose());

describe('AS04: what makes a build clean', () => {
  it('allows only the warnings known to leave the geometry the document asks for', () => {
    expect(buildRecordIsClean([])).toBe(true);
    expect(
      buildRecordIsClean([
        { kind: 'advisory' },
        { kind: 'suppressed' },
        { kind: 'history-fork' }
      ])
    ).toBe(true);
    expect(buildRecordIsClean([{ kind: 'build-failed' }])).toBe(false);
    expect(buildRecordIsClean([{ kind: 'refusal' }])).toBe(false);
    // No record at all, or a kind nobody has ruled on, is not known clean.
    expect(buildRecordIsClean(undefined)).toBe(false);
    expect(buildRecordIsClean([{ kind: 'something-new' as 'advisory' }])).toBe(
      false
    );
  });
});

/** A frame at `x` whose z axis (a slider's travel) is world +X. */
const along = (x: number): AssemblyFrame => ({
  origin: { x, y: 0, z: 0 },
  zAxis: { x: 1, y: 0, z: 0 },
  xAxis: { x: 0, y: 1, z: 0 }
});

/**
 * A 20 × 20 base `tall` high with a 4 × 4 boss added from z 8 to 12, a
 * 2 × 2 × 1 stop sitting inside where the boss stands above a 10-tall base
 * (z 10.5 to 11.5), and a pin on a slider well away from both. With the
 * base 10 tall the stop is 4 mm³ inside the part. With it 5 tall the saved
 * Add no longer reaches the base and fails, and the bare base is passed
 * through under the finished part's id, 5.5 mm below the stop.
 */
function bossFixture(tall: string): ProjectDocument {
  let document = createProjectDocument('Boss', owner);
  document = setParameter(document, { name: 'tall', expression: tall });
  document = addPrimitiveFeature(document, {
    name: 'Base',
    bodyName: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 'tall' }
  });
  const base = document.bodyOrder[0] as BodyId;
  document = addSketchFeature(document, {
    name: 'Boss profile',
    plane: 'XY',
    offset: 8,
    object: {
      objectKind: 'rectangle',
      width: 4,
      height: 4,
      centerX: 10,
      centerY: 10
    }
  }).document;
  const boss = extrudeSketch(document, {
    name: 'Boss',
    sketchId: getLatestSketchId(document)!,
    distance: 4,
    operation: 'add',
    targetBodyId: base
  });
  document = boss.document;
  for (const [name, dimensions] of [
    ['Stop', { width: 2, height: 2, depth: 1 }],
    ['Pin', { width: 2, height: 2, depth: 2 }]
  ] as const)
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions
    });
  const [stop, pin] = document.bodyOrder.slice(-2) as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'c_part',
        name: 'Part',
        bodyId: boss.bodyId,
        grounded: true
      },
      {
        componentId: 'c_stop',
        name: 'Stop',
        bodyId: stop,
        grounded: true,
        placement: {
          ...IDENTITY_PLACEMENT,
          translation: { x: 9, y: 9, z: 10.5 }
        }
      },
      {
        componentId: 'c_pin',
        name: 'Pin',
        bodyId: pin,
        grounded: false,
        placement: {
          ...IDENTITY_PLACEMENT,
          translation: { x: 100, y: 100, z: 100 }
        }
      }
    ]
  });
  return addAssemblyJoint(document, {
    joint: {
      id: 'j_pin',
      name: 'Pin slide',
      kind: 'slider',
      parent: { componentId: 'c_part', frame: along(100) },
      child: { componentId: 'c_pin', frame: along(0) },
      values: [0],
      limits: [{ min: 0, max: 20 }]
    }
  });
}

describe('AS04: a failed feature passed through is not the part', () => {
  const pinSweep = { kind: 'joint' as const, jointId: 'j_pin', dof: 0 };

  async function checked(tall: string) {
    const document = bossFixture(tall);
    // The build's own record: session advice, never kept on the document.
    const built = await adapter.syncDocument(document);
    const live = attachDerivedState(document, built);
    const rest = await adapter.assemblyInterference(
      live,
      assemblyInterferenceOperands(live).operands
    );
    const planned = planAssemblySweep(live, pinSweep);
    if (!planned.ok) throw new Error(planned.reason);
    const sweep = await runAssemblySweep(
      live,
      planned.plan,
      (document, components, positions, id) =>
        adapter.assemblyInterferenceSweep(document, components, positions, id)
    );
    return { built, live, rest, plan: planned.plan, sweep };
  }
  const verdict = (
    report: Awaited<ReturnType<typeof checked>>['rest'],
    a: string,
    b: string
  ) => report.pairs.find((pair) => pair.a === a && pair.b === b)!.verdict;

  it('is final while the Add builds: the stop is inside the boss', async () => {
    const { built, rest, plan, sweep } = await checked('10');
    expect(built.featureWarnings).toEqual([]);
    expect(rest.provisional).toBeUndefined();
    expect(verdict(rest, 'c_part', 'c_stop')).toMatchObject({
      kind: 'interference'
    });
    expect(
      (verdict(rest, 'c_part', 'c_stop') as { volume: number }).volume
    ).toBeCloseTo(4, 6);
    // The sweep leaves the part and the stop at rest, and takes the static
    // check's verdict for them.
    expect(plan.rest).toEqual([['c_part', 'c_stop']]);
    expect(sweep.provisional).toBeUndefined();
    const covered = coverSweepRestPairs(sweep, rest);
    expect(covered.unchecked).toEqual([]);
    expect(summarizeSweptPairs(covered).overlapping).toBe(1);
  }, 240_000);

  it('is not final once the Add fails, and never speaks for the pair a sweep leaves at rest', async () => {
    const { built, live, rest, plan, sweep } = await checked('5');
    // The Add failed, and the bare base stands under the part's id.
    expect(
      (built.featureWarnings ?? []).map(({ featureName, kind }) => [
        featureName,
        kind
      ])
    ).toEqual([['Boss', 'build-failed']]);
    const part = live.assembly!.components.find((c) => c.id === 'c_part')!;
    expect(requireExactBody(live.derived.bodyRepresentations[part.bodyId])?.volume).toBeCloseTo(
      20 * 20 * 5,
      6
    );
    // What the kernel says of the stand-in is that it is clear of the stop.
    expect(verdict(rest, 'c_part', 'c_stop').kind).toBe('clear');
    // So the result is not final, for the static check and the sweep alike.
    expect(rest.provisional).toBe(true);
    expect(sweep.provisional).toBe(true);
    // And the pair the sweep leaves at rest is not covered by it.
    expect(plan.rest).toEqual([['c_part', 'c_stop']]);
    const covered = coverSweepRestPairs(sweep, rest);
    expect(covered.unchecked).toEqual([['c_part', 'c_stop']]);
    expect(covered.pairs.some((pair) => pair.atRest)).toBe(false);
  }, 240_000);

  it('is unbuilt, and its preview is not waiting: nothing is still to come for the failed Add', async () => {
    const { rest, sweep } = await checked('5');
    // Checking again changes nothing until the Add builds.
    expect(rest.unbuilt).toBe(true);
    expect(sweep.unbuilt).toBe(true);
    // The view draws a pinned row from a preview. It says the same of the
    // failure: a stand-in, and none that a font or a file would clear.
    const preview = await adapter.previewGeometry(bossFixture('5'));
    expect(
      (preview.featureWarnings ?? []).map(({ featureName, kind }) => [
        featureName,
        kind
      ])
    ).toEqual([['Boss', 'build-failed']]);
    expect(preview.waiting).toBeUndefined();
  }, 240_000);
});

describe('AS04: a row that replays past a restored checkpoint is judged by its own record', () => {
  it('is not final, and holds no row, when the row adds an import whose source is missing', async () => {
    // Two STEP files, kept by checksum outside the document.
    const files = new Map<string, Uint8Array>();
    const stepOf = async (size: number) => {
      const source = addPrimitiveFeature(
        createProjectDocument(`Cube ${size}`, owner),
        {
          name: 'Cube',
          primitiveKind: 'box',
          dimensions: { width: size, height: size, depth: size }
        }
      );
      const bytes = new TextEncoder().encode(
        await adapter.exportStep(source, source.bodyOrder)
      );
      const checksum = createHash('sha256').update(bytes).digest('hex');
      files.set(checksum, bytes);
      return {
        marker: 'openzcad-source-ref',
        version: 1,
        hashAlgorithm: 'sha256',
        checksumSha256: checksum,
        logicalBytes: bytes.byteLength
      } as const;
    };
    const refA = await stepOf(10);
    const refB = await stepOf(20);

    // No parsed-import cache: every build reads its sources again.
    let online = true;
    const importing = await createExactKernelAdapter({
      solveConfigurationRowSketches: solvedConfigurationRow,
      importedStepCacheBytes: 0,
      resolveSourceBytes: async (ref) => {
        if (!online) throw new Error('The source store is offline.');
        return files.get(ref.checksumSha256)!;
      }
    });
    try {
      // Import A, then import B, which the active row (Without) suppresses
      // and the With row builds. The B part is pinned to With.
      const a = importStepBody(createProjectDocument('Imports', owner), {
        name: 'A',
        artifactId: 'artifact_a',
        sourceName: 'a.step',
        stepSourceRef: refA
      });
      const b = importStepBody(a.document, {
        name: 'B',
        artifactId: 'artifact_b',
        sourceName: 'b.step',
        stepSourceRef: refB
      });
      const featureB = Object.values(b.document.nodes).find(
        (node): node is FeatureNode =>
          node.kind === 'feature' && node.name === 'B'
      )!;
      let document = createConfigurations(b.document, {
        rowId: 'with',
        name: 'With'
      });
      const column = {
        kind: 'suppression' as const,
        featureId: featureB.featureId
      };
      document = addConfigurationColumn(document, { column });
      document = addConfigurationRow(document, {
        rowId: 'without',
        name: 'Without'
      });
      document = setConfigurationCell(document, {
        rowId: 'without',
        column,
        value: true
      });
      document = activateConfiguration(document, { rowId: 'without' });
      document = addAssemblyComponents(document, {
        components: [
          {
            componentId: 'c_a',
            name: 'A',
            bodyId: a.bodyId,
            grounded: true
          },
          {
            componentId: 'c_b',
            name: 'B',
            bodyId: b.bodyId,
            grounded: true,
            placement: {
              ...IDENTITY_PLACEMENT,
              translation: { x: 100, y: 0, z: 0 }
            }
          }
        ]
      });
      document = updateAssemblyComponent(document, {
        componentId: 'c_b',
        configurationId: 'with'
      });
      const internals = importing as unknown as {
        sweepRows: { sweep: string; rows: Map<string, unknown> } | null;
      };
      const ask = async (live: ProjectDocument) => {
        const { operands } = assemblyInterferenceOperands(live, () => true);
        return importing.assemblyInterferenceSweep(
          live,
          operands.map(({ componentId, bodyId }) => ({ componentId, bodyId })),
          [
            {
              at: 0,
              matrices: Object.fromEntries(
                operands.map((operand) => [operand.componentId, operand.matrix])
              ),
              pairs: [['c_a', 'c_b']]
            }
          ],
          'sweep-import'
        );
      };

      // Warm: the model builds through A with its source to hand, and that
      // is checkpointed.
      const built = await importing.syncDocument(document);
      expect(buildRecordIsClean(built.featureWarnings)).toBe(true);
      const live = attachDerivedState(document, built);

      // Both lookups now fail. The row restores A from the checkpoint and
      // replays B, which fails for want of its source: the first feature
      // of the document that waits (A) lies before the replay, and says
      // nothing for the one the replay ran.
      online = false;
      const cold = await ask(live);
      expect(cold.missing).toEqual(['c_b']);
      expect(cold.provisional).toBe(true);
      // The row without B is not held for the sweep's next request.
      expect(internals.sweepRows).toMatchObject({ sweep: 'sweep-import' });
      expect(internals.sweepRows!.rows.size).toBe(0);
      const still = await importing.assemblyInterference(
        live,
        assemblyInterferenceOperands(live, () => true).operands
      );
      expect(still.provisional).toBe(true);

      // The source store is back: the same sweep builds the row again, with
      // B, and that row is final and held.
      online = true;
      const warm = await ask(live);
      expect(warm.missing).toEqual([]);
      expect(warm.provisional).toBeUndefined();
      expect(warm.positions[0]!.pairs).toHaveLength(1);
      expect(warm.positions[0]!.pairs[0]!.verdict).toMatchObject({
        kind: 'clear'
      });
      expect(internals.sweepRows!.rows.size).toBe(1);
    } finally {
      importing.dispose();
    }
  }, 240_000);
});
