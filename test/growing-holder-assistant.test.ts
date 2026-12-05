import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCadDocumentDigest,
  createEditCandidateCatalog,
  createGrowingHolderProposal,
  growingHolderProposalTarget,
  parseCadPatchProposal,
  validateCadPatchProposalAgainstDigest
} from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  growingHolderHistories
} from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder,
  normalizeDocument,
  setParameter
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { requireExactBody, toUserId, type ProjectDocument } from '@openzcad/shared';
import { assistantSuggestions } from '../apps/web/src/lib/assistant/suggestions';
import { describeOperation } from '../apps/web/src/lib/assistant/describe';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  RemusKernel,
  loadRemusTranslators,
  remusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { syntheticHolderSolid } from './support/synthetic-holder';

const selectionOf = (bodyIds: string[] = []) => ({
  featureIds: [],
  bodyIds,
  topologies: []
});

describe('growing-holder assistant proposal', { timeout: 300_000 }, () => {
  let adapter: ExactKernelAdapter;
  let imported: ProjectDocument;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
    await loadRemusTranslators();
    const kernel = new RemusKernel();
    try {
      const stepText = new TextDecoder().decode(
        remusTranslators().exportStep(
          kernel.serializeSolids(Uint32Array.of(syntheticHolderSolid(kernel)))
        )
      );
      const manager = new CommandManager(
        createProjectDocument('Bracket', toUserId('user_bracket'))
      );
      manager.execute(
        commandFactories.importStep({
          name: 'Bracket',
          artifactId: 'bracket',
          sourceName: 'bracket.step',
          stepText
        })
      );
      const derived = await adapter.syncDocument(manager.document);
      imported = { ...manager.document, derived };
    } finally {
      kernel.free();
    }
  }, 300_000);
  afterAll(() => {
    adapter.dispose();
  });

  it('publishes the measured opening with the imported body and in the digest', () => {
    const bodyId = imported.bodyOrder[0]!;
    const recognition =
      requireExactBody(imported.derived.bodyRepresentations[bodyId]!).topology!.recognizedOpening;
    expect(recognition).toMatchObject({
      status: 'recognized',
      opening: { axis: 'x', cuts: [8.9, 51.5], center: 30, sourceOpening: 44 }
    });
    const digest = createCadDocumentDigest(imported, selectionOf());
    expect(
      digest.bodies?.find((body) => body.bodyId === bodyId)?.topology
        ?.recognizedOpening
    ).toEqual(recognition);
  });

  it('offers a verified suggestion that binds to the digest and exact-preflights to one holder', async () => {
    const bodyId = imported.bodyOrder[0]!;
    expect(growingHolderProposalTarget(imported, selectionOf())).toMatchObject({
      bodyId,
      name: 'Bracket'
    });
    // A second body without a recognized opening needs a selection to choose.
    const proposal = createGrowingHolderProposal(imported, selectionOf());
    expect(proposal).not.toBeNull();
    expect(proposal!.operations).toHaveLength(1);
    expect(proposal!.summary).toContain('44 mm opening of Bracket');
    const suggestions = assistantSuggestions({
      bodyCount: 1,
      topologyKind: null,
      selectedBodyCount: 0,
      growingHolderProposal: proposal
    });
    expect(
      suggestions.find(
        (suggestion) => suggestion.id === 'verified-growing-holder'
      )
    ).toMatchObject({ label: 'Parameterize the opening', proposal });
    expect(describeOperation(proposal!.operations[0]!)).toContain(
      'grow the measured 44 opening'
    );

    const digest = createCadDocumentDigest(imported, selectionOf());
    const parsed = validateCadPatchProposalAgainstDigest(
      parseCadPatchProposal(structuredClone(proposal), digest),
      digest
    );
    const preflight = await preflightCadPatch(imported, parsed, (candidate) =>
      adapter.syncDocument(candidate)
    );
    expect(preflight.candidate.derived.warnings).toEqual([]);
    expect(preflight.candidate.derived.exportableBodyIds).toHaveLength(1);
    const histories = growingHolderHistories(preflight.candidate);
    expect(histories).toHaveLength(1);
    expect(histories[0]!.recipe.parameter).toBe('opening_width');
    const holder =
      preflight.candidate.derived.bodyRepresentations[
        preflight.candidate.derived.exportableBodyIds[0]!
      ]!;
    // The holder's own extent, as its exported STL measures it. These read
    // −0.5 and 60.5 while the published box took the kernel's, which bounds
    // each rounded edge's partial cylinder face by its whole circle (QA
    // CAD-02; exact-bounds.ts).
    expect(holder.bbox.min.x).toBeCloseTo(0, 6);
    expect(holder.bbox.max.x).toBeCloseTo(60, 6);

    // The applied recipe is ordinary history: the opening grows by parameter.
    const grown = setParameter(preflight.candidate, {
      name: 'opening_width',
      expression: '60'
    });
    const derived = await adapter.syncDocument(grown);
    expect(derived.warnings).toEqual([]);
    const grownHolder =
      derived.bodyRepresentations[derived.exportableBodyIds[0]!]!;
    expect(grownHolder.bbox.min.x).toBeCloseTo(-8, 6);
    expect(grownHolder.bbox.max.x).toBeCloseTo(68, 6);
  });

  it('refuses an opening the digest did not measure', () => {
    const digest = createCadDocumentDigest(imported, selectionOf());
    const proposal = createGrowingHolderProposal(imported, selectionOf())!;
    const operation = proposal.operations[0]!;
    if (operation.kind !== 'add_growing_holder_recipe') throw new Error('kind');
    const edited = {
      ...proposal,
      operations: [
        {
          ...operation,
          opening: { ...operation.opening, cuts: [9, 51.5] as [number, number] }
        }
      ]
    };
    expect(() =>
      validateCadPatchProposalAgainstDigest(
        parseCadPatchProposal(edited, digest),
        digest
      )
    ).toThrow(/does not exactly match the current measured opening/);
    const unmeasured = {
      ...proposal,
      operations: [{ ...operation, targetBodyId: 'body_missing' }]
    };
    expect(() =>
      validateCadPatchProposalAgainstDigest(
        parseCadPatchProposal(unmeasured, digest),
        digest
      )
    ).toThrow(/has not been measured/);
    expect(() =>
      commandsForCadPatch(imported, {
        ...proposal,
        operations: [{ ...operation, parameter: 'opening width' }]
      })
    ).toThrow();
  });

  it('parameterizes a moved and rotated holder in place and preserves it through edits, undo, reload and export', async () => {
    const bodyId = imported.bodyOrder[0]!;
    const manager = new CommandManager(imported);
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Other assembly body',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      })
    );
    const otherId = manager.document.bodyOrder.at(-1)!;
    manager.execute(
      commandFactories.transformBody({
        name: 'Move other body',
        targetBodyId: otherId,
        translation: { x: 100, y: 200, z: 300 }
      })
    );
    manager.execute(
      commandFactories.transformBody({
        name: 'Move',
        targetBodyId: bodyId,
        translation: { x: '10 + 10', y: -12, z: 7 }
      })
    );
    manager.execute(
      commandFactories.transformBody({
        name: 'Rotate and move',
        targetBodyId: bodyId,
        translation: { x: 3, y: 15, z: -2 },
        rotationDeg: { x: 0, y: 0, z: 90 }
      })
    );
    const moved = {
      ...manager.document,
      derived: await adapter.syncDocument(manager.document)
    };
    expect(moved.derived.warnings).toEqual([]);
    const selection = selectionOf([bodyId]);
    const proposal = createGrowingHolderProposal(moved, selection)!;
    expect(proposal).not.toBeNull();
    expect(
      createEditCandidateCatalog(moved, selection).candidates.some(
        (candidate) =>
          candidate.parameters.some((p) => p.key === 'opening_width')
      )
    ).toBe(true);
    const digest = createCadDocumentDigest(moved, selection);
    const parsed = validateCadPatchProposalAgainstDigest(
      parseCadPatchProposal(proposal, digest),
      digest
    );
    const { candidate } = await preflightCadPatch(moved, parsed, (doc) =>
      adapter.syncDocument(doc)
    );
    expect(candidate.derived.warnings).toEqual([]);
    expect(candidate.derived.exportableBodyIds).toHaveLength(2);
    expect(candidate.derived.bodyRepresentations[otherId]!.bbox).toEqual(
      moved.derived.bodyRepresentations[otherId]!.bbox
    );
    const history = growingHolderHistories(candidate)[0]!;
    expect(history).toBeDefined();
    expect(history.recipe.axis).toBe('y');
    const initial =
      candidate.derived.bodyRepresentations[history.resultBodyId]!;
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(initial.bbox.min[axis]).toBeCloseTo(
        moved.derived.bodyRepresentations[bodyId]!.bbox.min[axis],
        6
      );
      expect(initial.bbox.max[axis]).toBeCloseTo(
        moved.derived.bodyRepresentations[bodyId]!.bbox.max[axis],
        6
      );
    }
    for (const width of [60, 30]) {
      const grown = setParameter(candidate, {
        name: 'opening_width',
        expression: String(width)
      });
      const derived = await adapter.syncDocument(grown);
      expect(derived.warnings).toEqual([]);
      const result = derived.bodyRepresentations[history.resultBodyId]!;
      // The geometry's extent; 34.5 and 95.5 were the kernel's loose box
      // (see the first test).
      expect(result.bbox.min.y).toBeCloseTo(35 - (width - 44) / 2, 6);
      expect(result.bbox.max.y).toBeCloseTo(95 + (width - 44) / 2, 6);
      for (const axis of ['x', 'z'] as const) {
        expect(result.bbox.min[axis]).toBeCloseTo(initial.bbox.min[axis], 6);
        expect(result.bbox.max[axis]).toBeCloseTo(initial.bbox.max[axis], 6);
      }
    }
    const applied = new CommandManager(moved);
    for (const command of commandsForCadPatch(moved, proposal))
      applied.execute(command);
    applied.undo();
    expect(applied.document.featureOrder).toEqual(moved.featureOrder);
    applied.redo();
    const reopened = normalizeDocument(
      JSON.parse(JSON.stringify(applied.document)) as ProjectDocument
    );
    expect(growingHolderHistories(reopened)).toHaveLength(1);
    expect((await adapter.syncDocument(reopened)).warnings).toEqual([]);
    const step = await adapter.exportStep(reopened, [
      growingHolderHistories(reopened)[0]!.resultBodyId
    ]);
    const kernel = new RemusKernel();
    try {
      const solids = kernel.deserializeSolids(
        remusTranslators().importStep(new TextEncoder().encode(step))
      );
      expect(solids).toHaveLength(1);
      expect(kernel.validateSolid(solids[0]!)).toBe(0);
      const bbox = kernel.boundingBox(solids[0]!);
      expect(bbox[0]).toBeCloseTo(-17, 6);
      expect(bbox[1]).toBeCloseTo(34.5, 6);
      expect(bbox[2]).toBeCloseTo(5, 6);
    } finally {
      kernel.free();
    }
    // Altering even the original placement invalidates the compiled history.
    const edited = new CommandManager(candidate);
    const move = listFeaturesInOrder(candidate).find((f) => f.name === 'Move')!;
    if (move.data.featureKind !== 'transform') throw new Error('move');
    edited.execute(
      commandFactories.updateFeature({
        featureId: move.featureId,
        data: {
          ...move.data,
          transform: {
            ...move.data.transform,
            translation: { x: 99, y: -12, z: 7 }
          }
        }
      })
    );
    expect(growingHolderHistories(edited.document)).toEqual([]);
  });

  it('does not offer a verified opening for unsupported history even when recognition is cached', () => {
    const bodyId = imported.bodyOrder[0]!;
    const proposal = createGrowingHolderProposal(
      imported,
      selectionOf([bodyId])
    )!;
    for (const kind of [
      'scale',
      'parameter',
      'suppressed',
      'shape-edit'
    ] as const) {
      const manager = new CommandManager(imported);
      manager.execute(
        commandFactories.setParameter({ name: 'offset', expression: '2' })
      );
      manager.execute(
        commandFactories.transformBody({
          name: 'Move',
          targetBodyId: bodyId,
          translation: { x: kind === 'parameter' ? 'offset' : 2, y: 0, z: 0 },
          ...(kind === 'scale' ? { scale: 2 } : {})
        })
      );
      if (kind === 'suppressed') {
        const move = listFeaturesInOrder(manager.document).at(-1)!;
        manager.execute(
          commandFactories.setNodeMetadata({
            nodeId: move.id,
            metadata: { suppressed: true }
          })
        );
      }
      if (kind === 'shape-edit') {
        manager.execute(
          commandFactories.addPrimitive({
            name: 'Cutter',
            primitiveKind: 'box',
            dimensions: { width: 1, height: 1, depth: 1 }
          })
        );
        manager.execute(
          commandFactories.booleanBodies({
            name: 'Cut',
            operation: 'subtract',
            targetBodyIds: [bodyId, manager.document.bodyOrder.at(-1)!]
          })
        );
      }
      const stale = { ...manager.document, derived: imported.derived };
      expect(
        createGrowingHolderProposal(stale, selectionOf([bodyId])),
        kind
      ).toBeNull();
      expect(() => commandsForCadPatch(stale, proposal), kind).toThrow(
        kind === 'shape-edit'
          ? /already consumed/
          : /only fixed moves or rotations/
      );
    }
  });

  it('accepts explicit nulls for unmeasured optional fields from structured AI output', () => {
    const digest = createCadDocumentDigest(imported, selectionOf());
    const proposal = createGrowingHolderProposal(imported, selectionOf())!;
    const operation = proposal.operations[0]!;
    if (operation.kind !== 'add_growing_holder_recipe') throw new Error('kind');
    expect(operation.opening.height).toBeUndefined();
    const providerOutput = {
      ...proposal,
      operations: [
        {
          ...operation,
          opening: { ...operation.opening, height: null, lettering: null }
        }
      ]
    };
    expect(() =>
      validateCadPatchProposalAgainstDigest(
        parseCadPatchProposal(providerOutput, digest),
        digest
      )
    ).not.toThrow();
  });
});
