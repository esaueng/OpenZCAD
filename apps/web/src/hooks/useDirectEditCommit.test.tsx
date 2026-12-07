import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandManager,
  commandFactories,
  composeCommands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder,
  renameNode,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import { createdFeatureId } from '../lib/directEdit';
import { newBlendValidationTarget } from '../lib/interaction/blendPreview';
import { refusalInvitesOffsetBeforeBlends } from '../lib/interaction/offsetBeforeBlends';
import { LivePreview } from '../lib/livePreview';
import { PreviewRebuilds, predictedPreviewMs } from '../lib/previewRebuilds';
import {
  DIRECT_EDIT_BUSY,
  useDirectEditCommit,
  type DirectEditFallback,
  type DirectEditRoute,
  type SupersededDirectEdit
} from './useDirectEditCommit';
import { useRetakenRelease } from './useRetakenRelease';
import { RetakenReleaseFrame } from '../lib/retakenReleaseFrame';

function body(bodyId: BodyId, name: string): BodyRepresentation {
  return {
    bodyId,
    name,
    source: 'primitive',
    color: '#56b4e9',
    consumed: false,
    exportableStep: true,
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([]),
      indices: Uint32Array.from([])
    },
    faceCount: 3,
    volume: 1,
    bbox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1, y: 1, z: 1 }
    }
  };
}

function filletedCylinder() {
  const cylinder = addPrimitiveFeature(
    createProjectDocument('Filleted drag', toUserId('user_filleted_drag')),
    {
      name: 'Cylinder',
      primitiveKind: 'cylinder',
      dimensions: { radius: 4.6, height: 12 }
    }
  );
  const sourceBodyId = cylinder.bodyOrder[0]!;
  const sourceFeature = listFeaturesInOrder(cylinder)[0]!;
  const fillet = filletEdges(cylinder, {
    name: 'Two rim fillet',
    targetBodyId: sourceBodyId,
    edgeHashes: [101, 202],
    size: 1
  });
  const filletFeature = listFeaturesInOrder(fillet.document).at(-1)!;
  return { cylinder, sourceBodyId, sourceFeature, fillet, filletFeature };
}

describe('direct manipulation commit', () => {
  it('commits one primitive history edit after validating its derived fillet', async () => {
    const { sourceBodyId, sourceFeature, fillet } = filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const command = commandFactories.updateFeature(
      {
        featureId: sourceFeature.featureId,
        data: { dimensions: { radius: 6.4 } }
      },
      'Resize Cylinder Radius'
    );
    const onCommitted = vi.fn();
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive: async (
          candidate: ProjectDocument
        ): Promise<ProjectDocument['derived']> => ({
          bodyRepresentations: {
            [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
            [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
          },
          exportableBodyIds: [fillet.bodyId],
          warnings: [],
          updatedAt: candidate.derived.updatedAt
        }),
        commit: (candidate) => {
          manager.execute(candidate);
          return true;
        },
        onValidationStart: vi.fn(),
        onValidationFailed: vi.fn(),
        onCommitted,
        onBusy: vi.fn(),
        onStatus: vi.fn()
      })
    );

    let applied = false;
    await act(async () => {
      applied = await result.current.run(
        command,
        fillet.bodyId,
        'Adjusted cylinder radius.',
        6.4,
        undefined,
        [
          { featureName: 'Cylinder', resultBodyId: sourceBodyId },
          { featureName: 'Two rim fillet', resultBodyId: fillet.bodyId }
        ]
      );
    });

    expect(applied).toBe(true);
    expect(onCommitted).toHaveBeenCalledWith(fillet.bodyId);
    expect(listFeaturesInOrder(manager.document)).toHaveLength(2);
    expect(listFeaturesInOrder(manager.document)[0]!.data).toMatchObject({
      dimensions: { radius: 6.4, height: 12 }
    });
    expect(manager.canUndo).toBe(true);
    const undone = manager.undo();
    expect(listFeaturesInOrder(undone)).toHaveLength(2);
    expect(listFeaturesInOrder(undone)[0]!.data).toMatchObject({
      dimensions: { radius: 4.6, height: 12 }
    });
  });

  it('reuses a preview rebuild only while the document is the one it measured', async () => {
    const { sourceBodyId, sourceFeature, fillet } = filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const command = commandFactories.updateFeature(
      {
        featureId: sourceFeature.featureId,
        data: { dimensions: { radius: 6.4 } }
      },
      'Resize Cylinder Radius'
    );
    const derivedFor = (
      candidate: ProjectDocument
    ): ProjectDocument['derived'] => ({
      bodyRepresentations: {
        [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
        [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
      },
      exportableBodyIds: [fillet.bodyId],
      warnings: [],
      updatedAt: candidate.derived.updatedAt
    });
    const derive = vi.fn(async (candidate: ProjectDocument) =>
      derivedFor(candidate)
    );
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive,
        commit: (candidate) => {
          manager.execute(candidate);
          return true;
        },
        onValidationStart: vi.fn(),
        onValidationFailed: vi.fn(),
        onCommitted: vi.fn(),
        onBusy: vi.fn(),
        onStatus: vi.fn()
      })
    );

    // Same project and version as the preview measured: no second rebuild.
    const precomputed = {
      baseProjectId: manager.document.projectId,
      baseVersion: manager.document.version,
      derived: derivedFor(manager.document)
    };
    let applied = false;
    await act(async () => {
      applied = await result.current.run(
        command,
        fillet.bodyId,
        'Adjusted cylinder radius.',
        6.4,
        undefined,
        undefined,
        precomputed
      );
    });
    expect(applied).toBe(true);
    expect(derive).not.toHaveBeenCalled();

    // The document moved on since the preview: the stale rebuild is ignored
    // and the commit is measured afresh.
    manager.undo();
    manager.execute(
      commandFactories.updateFeature(
        {
          featureId: sourceFeature.featureId,
          data: { dimensions: { height: 14 } }
        },
        'Resize Cylinder Height'
      )
    );
    await act(async () => {
      applied = await result.current.run(
        command,
        fillet.bodyId,
        'Adjusted cylinder radius.',
        6.4,
        undefined,
        undefined,
        precomputed
      );
    });
    expect(applied).toBe(true);
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it('reports a downstream blend failure without changing document history', async () => {
    const { sourceBodyId, sourceFeature, fillet, filletFeature } =
      filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const before = structuredClone(manager.document);
    const command = commandFactories.updateFeature(
      {
        featureId: sourceFeature.featureId,
        data: { dimensions: { radius: 0.5 } }
      },
      'Resize Cylinder Radius'
    );
    const onValidationFailed = vi.fn();
    const onStatus = vi.fn();
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive: async (
          candidate: ProjectDocument
        ): Promise<ProjectDocument['derived']> => ({
          bodyRepresentations: {
            [sourceBodyId]: body(sourceBodyId, 'Cylinder')
          },
          exportableBodyIds: [sourceBodyId],
          warnings: [
            'Feature "Two rim fillet": Fillet could not be created on 2 selected edges with radius 1.'
          ],
          updatedAt: candidate.derived.updatedAt
        }),
        commit: vi.fn(() => true),
        onValidationStart: vi.fn(),
        onValidationFailed,
        onCommitted: vi.fn(),
        onBusy: vi.fn(),
        onStatus
      })
    );

    let applied = true;
    await act(async () => {
      applied = await result.current.run(
        command,
        fillet.bodyId,
        'Adjusted cylinder radius.',
        0.5,
        undefined,
        [
          {
            featureName: 'Cylinder',
            featureId: sourceFeature.featureId,
            resultBodyId: sourceBodyId
          },
          {
            featureName: 'Two rim fillet',
            featureId: filletFeature.featureId,
            resultBodyId: fillet.bodyId
          }
        ]
      );
    });

    expect(applied).toBe(false);
    expect(manager.document).toEqual(before);
    expect(manager.canUndo).toBe(false);
    // The refusal names the existing feature that could not be rebuilt, so the
    // panel can offer to open it rather than describing it in prose.
    expect(onValidationFailed).toHaveBeenCalledWith(
      {
        // In the document's unit, as the bar and History word it.
        message:
          'Fillet could not be created on 2 selected edges with radius 1 mm.',
        culprit: {
          featureId: filletFeature.featureId,
          featureName: 'Two rim fillet'
        }
      },
      0.5
    );
    // One owner per diagnostic: the running command shows the rejection at the
    // handle that caused it, and the status line is not handed a second copy
    // that can go stale while the value moves on.
    expect(
      onStatus.mock.calls
        .flat()
        .filter((message) =>
          String(message).includes('Fillet could not be created')
        )
    ).toEqual([]);
  });

  it("reports the kernel's refusal of a new blend named after its feature, not its label", async () => {
    const { cylinder, sourceBodyId } = filletedCylinder();
    const manager = new CommandManager(cylinder);
    const command = commandFactories.filletEdges({
      name: 'Fillet edges 4',
      targetBodyId: sourceBodyId,
      edgeHashes: [101],
      size: 1
    });
    const target = newBlendValidationTarget(command)!;
    const refusal =
      'Fillet could not be created on 1 selected edge with radius 1. Try a smaller radius: radius 0.45 builds here.';
    const onValidationFailed = vi.fn();
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive: async (
          candidate: ProjectDocument
        ): Promise<ProjectDocument['derived']> => ({
          bodyRepresentations: {},
          exportableBodyIds: [],
          warnings: [`Feature "Fillet edges 4": ${refusal}`],
          featureWarnings: [
            {
              featureId: target.featureId,
              featureName: 'Fillet edges 4',
              message: `Feature "Fillet edges 4": ${refusal}`,
              kind: 'build-failed'
            }
          ],
          updatedAt: candidate.derived.updatedAt
        }),
        commit: vi.fn(() => true),
        onValidationStart: vi.fn(),
        onValidationFailed,
        onCommitted: vi.fn(),
        onBusy: vi.fn(),
        onStatus: vi.fn()
      })
    );

    let applied = true;
    await act(async () => {
      applied = await result.current.run(
        command,
        target.resultBodyId,
        'Filleted 1 edge at 1 mm.',
        1,
        undefined,
        [target]
      );
    });

    // The command's label is the generic "Fillet edges"; judged by that, the
    // refusal went unmatched and the missing body read as the generic
    // "Direct edit did not produce the selected body."
    expect(command.label).toBe('Fillet edges');
    expect(applied).toBe(false);
    expect(manager.canUndo).toBe(false);
    expect(onValidationFailed).toHaveBeenCalledWith(
      {
        // In the document's unit, as the bar and History word it.
        message:
          'Fillet could not be created on 1 selected edge with radius 1 mm. Try a smaller radius: radius 0.45 mm builds here.',
        culprit: {
          featureId: target.featureId,
          featureName: 'Fillet edges 4'
        }
      },
      1
    );
  });

  it('ignores an unrelated suppressed feature with the same name as a validation target', async () => {
    const { sourceBodyId, sourceFeature, fillet, filletFeature } =
      filletedCylinder();
    let document = renameNode(fillet.document, {
      nodeId: sourceFeature.id,
      name: 'Shared name'
    });
    document = renameNode(document, {
      nodeId: filletFeature.id,
      name: 'Shared name'
    });
    document = setNodeMetadata(document, {
      nodeId: filletFeature.id,
      metadata: { suppressed: true }
    });
    const manager = new CommandManager(document);
    const command = commandFactories.updateFeature(
      {
        featureId: sourceFeature.featureId,
        data: { dimensions: { radius: 6.4 } }
      },
      'Resize Cylinder Radius'
    );
    const suppression =
      'Feature "Shared name": Suppressed; skipped during exact rebuild.';
    const onValidationFailed = vi.fn();
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive: async (
          candidate: ProjectDocument
        ): Promise<ProjectDocument['derived']> => ({
          bodyRepresentations: {
            [sourceBodyId]: body(sourceBodyId, 'Shared name')
          },
          exportableBodyIds: [sourceBodyId],
          warnings: [suppression],
          featureWarnings: [
            {
              featureId: filletFeature.featureId,
              featureName: 'Shared name',
              message: suppression,
              kind: 'suppressed'
            }
          ],
          updatedAt: candidate.derived.updatedAt
        }),
        commit: (candidate) => {
          manager.execute(candidate);
          return true;
        },
        onValidationStart: vi.fn(),
        onValidationFailed,
        onCommitted: vi.fn(),
        onBusy: vi.fn(),
        onStatus: vi.fn()
      })
    );

    let applied = false;
    await act(async () => {
      applied = await result.current.run(
        command,
        sourceBodyId,
        'Adjusted cylinder radius.',
        6.4,
        undefined,
        [
          {
            featureName: 'Shared name',
            featureId: sourceFeature.featureId,
            resultBodyId: sourceBodyId
          }
        ]
      );
    });

    expect(applied).toBe(true);
    expect(onValidationFailed).not.toHaveBeenCalled();
    expect(listFeaturesInOrder(manager.document)[0]!.data).toMatchObject({
      dimensions: { radius: 6.4, height: 12 }
    });
  });
});

type Derived = ProjectDocument['derived'];

/**
 * The radius drag as App wires it: one LivePreview whose frames start their
 * rebuild through PreviewRebuilds, and a release that commits from the
 * published frame, else the frame still rebuilding, else its own rebuild.
 * Every rebuild — preview or commit — is one entry in `syncs`, standing in
 * for one exact syncDocument in the serialised geometry worker.
 */
function radiusDrag(
  options: {
    expectedFrameMs?: () => number;
    /** The dragged body as derived, for the never-measured prediction. */
    predictFrom?: BodyRepresentation;
  } = {}
) {
  const { sourceBodyId, sourceFeature, fillet } = filletedCylinder();
  const manager = new CommandManager(fillet.document);
  const syncs: {
    document: ProjectDocument;
    resolve(): void;
    reject(error: Error): void;
  }[] = [];
  const derivedFor = (candidate: ProjectDocument): Derived => ({
    bodyRepresentations: {
      [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
      [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
    },
    exportableBodyIds: [fillet.bodyId],
    warnings: [],
    updatedAt: candidate.derived.updatedAt
  });
  const sync = (document: ProjectDocument) =>
    new Promise<Derived>((resolve, reject) => {
      syncs.push({
        document,
        resolve: () => resolve(derivedFor(document)),
        reject
      });
    });
  const resize = (radius: number) =>
    commandFactories.updateFeature(
      { featureId: sourceFeature.featureId, data: { dimensions: { radius } } },
      'Resize Cylinder Radius'
    );
  interface Candidate {
    radius: number;
    command: AnyCommand;
    document: ProjectDocument;
    baseProjectId: ProjectDocument['projectId'];
    baseVersion: number;
  }
  const rebuilds = new PreviewRebuilds<Derived>(() => Date.now());
  let published: { candidate: Candidate; derived: Derived } | null = null;
  const preview = new LivePreview<Candidate, Derived>({
    build: (radius) => {
      const base = manager.document;
      const command = resize(radius);
      return {
        radius,
        command,
        document: command.apply(base),
        baseProjectId: base.projectId,
        baseVersion: base.version
      };
    },
    derive: (candidate) =>
      rebuilds.start(candidate, () => sync(candidate.document), 'body'),
    publish: (frame) => {
      published = frame
        ? { candidate: frame.document, derived: frame.derived }
        : null;
    },
    publishIntermediate: true,
    continueAfterSlow: true,
    minIntervalMs: 100,
    slowSettleMs: 300,
    now: () => Date.now(),
    ...(options.expectedFrameMs
      ? { expectedFrameMs: options.expectedFrameMs }
      : {}),
    // As App's expectedFacePreviewMs: measured, else predicted.
    ...(options.predictFrom
      ? {
          expectedFrameMs: () =>
            rebuilds.expectedMs('body', () =>
              predictedPreviewMs(options.predictFrom)
            )
        }
      : {})
  });
  const commitDerive = vi.fn(sync);
  const committed: Derived[] = [];
  const { result } = renderHook(() =>
    useDirectEditCommit({
      manager: () => manager,
      derive: commitDerive,
      commit: (command, derived) => {
        manager.execute(command);
        committed.push(derived);
        return true;
      },
      onValidationStart: () => preview.stop(),
      onValidationFailed: vi.fn(),
      onCommitted: () => preview.clear(),
      onBusy: vi.fn(),
      onStatus: vi.fn()
    })
  );
  const targets = [
    { featureName: 'Cylinder', resultBodyId: sourceBodyId },
    { featureName: 'Two rim fillet', resultBodyId: fillet.bodyId }
  ];
  /** Mirrors handleCylinderRadiusCommit. */
  function release(radius: number): Promise<boolean> {
    const live = manager.document;
    const reuse = rebuilds.reusable(
      published,
      preview.running?.document,
      (candidate) =>
        candidate.radius === radius &&
        candidate.baseProjectId === live.projectId &&
        candidate.baseVersion === live.version
    );
    return result.current.run(
      reuse?.candidate.command ?? resize(radius),
      fillet.bodyId,
      'Adjusted cylinder radius.',
      radius,
      undefined,
      targets,
      reuse
        ? {
            baseProjectId: reuse.candidate.baseProjectId,
            baseVersion: reuse.candidate.baseVersion,
            derived: reuse.derived
          }
        : undefined
    );
  }
  const radiusOf = (document: ProjectDocument) => {
    const data = listFeaturesInOrder(document)[0]!.data;
    return data.featureKind === 'primitive' ? data.dimensions.radius : null;
  };
  return {
    manager,
    preview,
    syncs,
    commitDerive,
    committed,
    release,
    radiusOf,
    published: () => published
  };
}

/**
 * A face offset the kernel refuses to carry through a fillet is tried once
 * more placed before that fillet (`offsetBeforeBlends`). The hook owns the
 * second attempt: it is judged like the first, and only its success is ever
 * seen.
 */
describe('a second route for a refused direct edit', () => {
  const REFUSAL =
    'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: unsupported configuration: blend end face 12 is a nurbs surface)';

  function offset(targetBodyId: BodyId) {
    return commandFactories.directEditBody({
      name: 'Offset face',
      targetBodyId,
      operation: {
        kind: 'offset-face',
        faceHash: 7,
        sourceSurfaceType: 'plane',
        sourceArea: 10,
        sourceCenter: { x: 0, y: 0, z: 12 },
        sourceNormal: { x: 0, y: 0, z: 1 },
        offset: 2
      }
    });
  }

  function setup(options: {
    /** What the rebuild of the second route reports. */
    routedWarnings?: string[];
    /** What each rebuild of the second route reports, in turn, before that. */
    routedAnswers?: string[][];
    fallback?: Partial<DirectEditFallback>;
    /** Runs while the first route is validating. */
    duringFirst?: (manager: CommandManager) => void;
  }) {
    const { sourceBodyId, fillet, filletFeature } = filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const local = offset(fillet.bodyId);
    const add = offset(sourceBodyId);
    const featureId = createdFeatureId(add)!;
    const routed = composeCommands('Offset face', [
      add,
      commandFactories.moveFeature(
        { featureId, toIndex: 1 },
        'Place before Two rim fillet'
      )
    ]);
    const routedAnswers = [...(options.routedAnswers ?? [])];
    const derive = vi.fn(
      async (
        candidate: ProjectDocument
      ): Promise<ProjectDocument['derived']> => {
        const features = listFeaturesInOrder(candidate);
        const first = features.at(-1)!.featureKind === 'direct-edit';
        if (first) options.duringFirst?.(manager);
        return {
          bodyRepresentations: {
            [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
            [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
          },
          exportableBodyIds: [fillet.bodyId],
          warnings: first
            ? [`Feature "Offset face": ${REFUSAL}`]
            : (routedAnswers.shift() ?? options.routedWarnings ?? []),
          updatedAt: candidate.derived.updatedAt
        };
      }
    );
    const host = {
      commit: vi.fn((command: AnyCommand) => {
        manager.execute(command);
        return true;
      }),
      onValidationFailed: vi.fn(),
      onStatus: vi.fn(),
      onCommitted: vi.fn()
    };
    const fallback = {
      applies: vi.fn(refusalInvitesOffsetBeforeBlends),
      build: vi.fn((): DirectEditRoute | null => ({
        command: routed,
        successMessage: 'Moved face. Placed before Two rim fillet.',
        validationTargets: [
          {
            featureName: 'Offset face',
            featureId,
            resultBodyId: sourceBodyId
          },
          {
            featureName: 'Two rim fillet',
            featureId: filletFeature.featureId,
            resultBodyId: fillet.bodyId,
            dependent: true
          }
        ]
      })),
      onUsed: vi.fn(),
      ...options.fallback
    } satisfies DirectEditFallback;
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive,
        ...host,
        onValidationStart: vi.fn(),
        onBusy: vi.fn()
      })
    );
    const run = async () => {
      let applied = false;
      await act(async () => {
        applied = await result.current.run(
          local,
          fillet.bodyId,
          'Moved face.',
          2,
          undefined,
          undefined,
          undefined,
          fallback
        );
      });
      return applied;
    };
    return {
      manager,
      local,
      routed,
      derive,
      host,
      fallback,
      run,
      fillet,
      filletFeature,
      result
    };
  }

  const names = (manager: CommandManager) =>
    listFeaturesInOrder(manager.document).map((feature) => feature.name);

  it('commits the second route when the first is refused for its blends', async () => {
    const asked: Parameters<DirectEditFallback['applies']>[0][] = [];
    const { manager, routed, derive, host, fallback, run, fillet } = setup({
      fallback: {
        applies: (rejection) => {
          asked.push(rejection);
          return refusalInvitesOffsetBeforeBlends(rejection);
        }
      }
    });
    expect(await run()).toBe(true);
    expect(derive).toHaveBeenCalledTimes(2);
    // Asked once, with the kernel's own words under the sentence.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.detail).toMatch(/^resize blend: /);
    expect(host.commit).toHaveBeenCalledTimes(1);
    expect(host.commit.mock.calls[0]![0]).toBe(routed);
    expect(names(manager)).toEqual([
      'Cylinder',
      'Offset face',
      'Two rim fillet'
    ]);
    expect(fallback.onUsed).toHaveBeenCalledTimes(1);
    expect(host.onValidationFailed).not.toHaveBeenCalled();
    expect(host.onCommitted).toHaveBeenCalledWith(fillet.bodyId);
    expect(host.onStatus).toHaveBeenCalledWith(
      'Moved face. Placed before Two rim fillet.',
      { tone: 'ready' }
    );
    // One history step, whichever route built it.
    manager.undo();
    expect(names(manager)).toEqual(['Cylinder', 'Two rim fillet']);
    expect(manager.canUndo).toBe(false);
  });

  it('reports the first refusal when the second route is refused too', async () => {
    const { manager, host, fallback, run } = setup({
      routedWarnings: [
        'Feature "Two rim fillet": Fillet could not be created on 2 selected edges with radius 1.'
      ]
    });
    expect(await run()).toBe(false);
    expect(host.commit).not.toHaveBeenCalled();
    expect(fallback.onUsed).not.toHaveBeenCalled();
    expect(names(manager)).toEqual(['Cylinder', 'Two rim fillet']);
    expect(manager.canUndo).toBe(false);
    expect(host.onValidationFailed).toHaveBeenCalledTimes(1);
    const [reported, value] = host.onValidationFailed.mock.calls[0] as [
      { detail?: string },
      number
    ];
    expect(reported.detail).toMatch(/^resize blend: /);
    expect(value).toBe(2);
  });

  describe('amended by what its refused rebuild showed', () => {
    const STALE =
      'Feature "Two rim fillet": Edge modifier edge is stale: The selected edge lineage no longer exists.';

    /** The second route, and the route its `retry` hands back. */
    function amending(model: ReturnType<typeof setup>, rounds = 1) {
      const amended = composeCommands('Offset face', [
        ...model.routed.commands!,
        commandFactories.updateFeature(
          {
            featureId: model.filletFeature.featureId,
            data: { edgeHashes: [41, 42] }
          },
          'Follow the moved edges'
        )
      ]);
      const seen: ProjectDocument['derived'][] = [];
      let left = rounds;
      const second = model.fallback.build()!;
      const route = (command: AnyCommand): DirectEditRoute => ({
        ...second,
        command,
        successMessage: 'Moved face. Placed before Two rim fillet.',
        retry: (refused) => {
          seen.push(refused);
          left -= 1;
          return left >= 0 ? route(amended) : null;
        }
      });
      return { amended, seen, build: () => route(model.routed) };
    }

    it('rebuilds it once more and commits it', async () => {
      const model = setup({ routedAnswers: [[STALE]] });
      const { amended, seen, build } = amending(model);
      model.fallback.build = vi.fn(build);
      expect(await model.run()).toBe(true);
      // The first route, the second, and the second amended.
      expect(model.derive).toHaveBeenCalledTimes(3);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.warnings).toEqual([STALE]);
      expect(model.host.commit.mock.calls[0]![0]).toBe(amended);
      expect(model.fallback.onUsed).toHaveBeenCalledTimes(1);
      const fillet = listFeaturesInOrder(model.manager.document)[2]!;
      expect(fillet.data).toMatchObject({ edgeHashes: [41, 42] });
      // Still one history step.
      model.manager.undo();
      expect(names(model.manager)).toEqual(['Cylinder', 'Two rim fillet']);
      expect(model.manager.canUndo).toBe(false);
    });

    it('reports the first refusal when there is nothing to amend', async () => {
      const model = setup({ routedWarnings: [STALE] });
      const { seen, build } = amending(model, 0);
      model.fallback.build = vi.fn(build);
      expect(await model.run()).toBe(false);
      expect(model.derive).toHaveBeenCalledTimes(2);
      expect(seen).toHaveLength(1);
      expect(model.host.commit).not.toHaveBeenCalled();
      const [reported] = model.host.onValidationFailed.mock.calls[0] as [
        { detail?: string }
      ];
      expect(reported.detail).toMatch(/^resize blend: /);
    });

    it('stops rebuilding a route that never builds', async () => {
      const model = setup({ routedWarnings: [STALE] });
      const { build } = amending(model, Number.POSITIVE_INFINITY);
      model.fallback.build = vi.fn(build);
      expect(await model.run()).toBe(false);
      // The first route, then a bounded number of the second.
      expect(model.derive).toHaveBeenCalledTimes(9);
      expect(model.host.commit).not.toHaveBeenCalled();
      expect(model.host.onValidationFailed).toHaveBeenCalledTimes(1);
    });
  });

  it('does not commit a second route that breaks a feature it does not name', async () => {
    // Placed earlier in history, the row replays features the local move
    // never touched. A datum on the moved face has no body to validate, so
    // it is no validation target: it must still not stop building.
    const { manager, host, fallback, run } = setup({
      routedWarnings: [
        'Feature "Datum": The face this plane stands on no longer exists.'
      ]
    });
    expect(await run()).toBe(false);
    expect(host.commit).not.toHaveBeenCalled();
    expect(fallback.onUsed).not.toHaveBeenCalled();
    expect(names(manager)).toEqual(['Cylinder', 'Two rim fillet']);
    const [reported] = host.onValidationFailed.mock.calls[0] as [
      { detail?: string }
    ];
    expect(reported.detail).toMatch(/^resize blend: /);
  });

  it('leaves the first refusal standing when no second route can be built', async () => {
    for (const build of [
      () => null,
      () => {
        throw new Error('No face before the fillets.');
      }
    ]) {
      const { derive, host, run } = setup({
        fallback: { build: vi.fn(build) }
      });
      expect(await run()).toBe(false);
      expect(derive).toHaveBeenCalledTimes(1);
      expect(host.commit).not.toHaveBeenCalled();
      expect(host.onValidationFailed).toHaveBeenCalledTimes(1);
    }
  });

  it('travels with a release that is set aside', async () => {
    const { result, local, fallback, fillet, host } = setup({});
    let set: ReturnType<typeof result.current.supersede> = null;
    await act(async () => {
      void result.current.run(
        local,
        fillet.bodyId,
        'Moved face.',
        2,
        undefined,
        undefined,
        undefined,
        fallback
      );
      set = result.current.supersede();
    });
    expect(set!.fallback).toBe(fallback);
    // Set aside: neither route lands or refuses until it is run again.
    expect(host.commit).not.toHaveBeenCalled();
    expect(host.onValidationFailed).not.toHaveBeenCalled();
  });

  it('does not try it for a refusal it does not answer', async () => {
    const { derive, host, fallback, run } = setup({
      fallback: { applies: vi.fn(() => false) }
    });
    expect(await run()).toBe(false);
    expect(fallback.build).not.toHaveBeenCalled();
    expect(derive).toHaveBeenCalledTimes(1);
    expect(host.onValidationFailed).toHaveBeenCalledTimes(1);
  });

  it('does not try it on a document that changed while the first validated', async () => {
    const { derive, host, fallback, run } = setup({
      duringFirst: (manager) => {
        const cylinder = listFeaturesInOrder(manager.document)[0]!;
        manager.execute(
          commandFactories.updateFeature(
            {
              featureId: cylinder.featureId,
              data: { dimensions: { radius: 5 } }
            },
            'Resize Cylinder Radius'
          )
        );
      }
    });
    expect(await run()).toBe(false);
    expect(fallback.build).not.toHaveBeenCalled();
    expect(derive).toHaveBeenCalledTimes(1);
    expect(host.commit).not.toHaveBeenCalled();
  });
});

describe('releasing a slow live preview', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('derives once when released at the value still rebuilding', async () => {
    vi.useFakeTimers();
    const drag = radiusDrag();
    drag.preview.request(6.4);
    expect(drag.syncs).toHaveLength(1);

    let applied: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      applied = drag.release(6.4);
      await vi.advanceTimersByTimeAsync(1_000);
    });
    // The commit waits on the preview's own rebuild rather than queuing the
    // same edit behind it.
    expect(drag.commitDerive).not.toHaveBeenCalled();
    expect(drag.syncs).toHaveLength(1);

    await act(async () => {
      drag.syncs[0]!.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    await expect(applied).resolves.toBe(true);
    expect(drag.syncs).toHaveLength(1);
    expect(drag.committed).toHaveLength(1);
    expect(drag.radiusOf(drag.manager.document)).toBe(6.4);
    // Released, so the late frame never published over the commit.
    expect(drag.published()).toBeNull();
  });

  it('queues no preview ahead of the release on a body known to be slow', async () => {
    vi.useFakeTimers();
    const drag = radiusDrag({ expectedFrameMs: () => 12_000 });
    for (let step = 1; step <= 18; step += 1) {
      drag.preview.request(4.6 + step / 10);
      await vi.advanceTimersByTimeAsync(16);
    }

    let applied: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      applied = drag.release(6.4);
      await vi.advanceTimersByTimeAsync(1_000);
    });
    // The only rebuild is the release's own: no stale frame ahead of it.
    expect(drag.syncs).toHaveLength(1);
    expect(drag.commitDerive).toHaveBeenCalledTimes(1);
    await act(async () => {
      drag.syncs[0]!.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    await expect(applied).resolves.toBe(true);
    expect(drag.radiusOf(drag.manager.document)).toBe(6.4);
  });

  it('queues no preview ahead of the first release on a large imported body', async () => {
    // Never previewed, so nothing is measured: the body's size alone says
    // its frames will be slow, and the gesture rests from the first move.
    vi.useFakeTimers();
    const drag = radiusDrag({
      predictFrom: {
        ...body('body_imported_holder' as BodyId, 'Imported holder'),
        source: 'imported-step',
        faceCount: 160
      }
    });
    for (let step = 1; step <= 18; step += 1) {
      drag.preview.request(4.6 + step / 10);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(drag.preview.degraded).toBe(true);

    let applied: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      applied = drag.release(6.4);
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(drag.syncs).toHaveLength(1);
    expect(drag.commitDerive).toHaveBeenCalledTimes(1);
    await act(async () => {
      drag.syncs[0]!.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    await expect(applied).resolves.toBe(true);
    expect(drag.radiusOf(drag.manager.document)).toBe(6.4);
  });

  it('still rebuilds a different value behind the first frame of an unknown body', async () => {
    // The residual cost, pinned so it is not mistaken for fixed: on a body
    // neither measured nor predicted slow the worker cannot drop the frame
    // it started for 4.7, and 6.4 is another edit.
    vi.useFakeTimers();
    const drag = radiusDrag();
    for (let step = 1; step <= 18; step += 1) {
      drag.preview.request(4.6 + step / 10);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(drag.syncs).toHaveLength(1);
    expect(drag.preview.running?.value).toBeCloseTo(4.7, 9);

    let applied: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      applied = drag.release(6.4);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(drag.commitDerive).toHaveBeenCalledTimes(1);
    expect(drag.syncs).toHaveLength(2);
    await act(async () => {
      drag.syncs[0]!.resolve();
      drag.syncs[1]!.resolve();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await expect(applied).resolves.toBe(true);
    // Released, so nothing more was queued after the stale frame landed.
    expect(drag.syncs).toHaveLength(2);
  });

  it('commits a finished preview without rebuilding, as before', async () => {
    vi.useFakeTimers();
    const drag = radiusDrag();
    drag.preview.request(6.4);
    await act(async () => {
      drag.syncs[0]!.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    const shown = drag.published();
    expect(shown?.candidate.radius).toBe(6.4);

    let applied = false;
    await act(async () => {
      applied = await drag.release(6.4);
    });
    expect(applied).toBe(true);
    expect(drag.commitDerive).not.toHaveBeenCalled();
    expect(drag.syncs).toHaveLength(1);
    // The very rebuild the preview showed is the one committed.
    expect(drag.committed).toEqual([shown!.derived]);
    expect(drag.committed[0]).toBe(shown!.derived);
  });

  it('rebuilds afresh when the shared rebuild fails outright', async () => {
    vi.useFakeTimers();
    const drag = radiusDrag();
    drag.preview.request(6.4);
    let applied: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      applied = drag.release(6.4);
      drag.syncs[0]!.reject(new Error('Geometry worker restarted.'));
      await vi.advanceTimersByTimeAsync(0);
    });
    // A worker failure says nothing about the edit: the commit asks again.
    expect(drag.commitDerive).toHaveBeenCalledTimes(1);
    expect(drag.syncs).toHaveLength(2);
    await act(async () => {
      drag.syncs[1]!.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });
    await expect(applied).resolves.toBe(true);
  });
});

describe('taking a handle again while its release validates', () => {
  /** A radius release whose exact rebuild answers only when told to. */
  /**
   * `harvester`, when given, holds every check after the worker answered it,
   * as the refusal harvester's cold chunk does; `rebuilt` hands a display
   * the worker's answer (`useRefusalHarvest.rebuiltOf`).
   */
  function validatingRelease(options: { harvester?: Promise<void> } = {}) {
    const { sourceBodyId, sourceFeature, fillet } = filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const commandFor = (radius: number) =>
      commandFactories.updateFeature(
        {
          featureId: sourceFeature.featureId,
          data: { dimensions: { radius } }
        },
        'Resize Cylinder Radius'
      );
    const answers: {
      resolve(warnings?: string[]): void;
      reject(error: Error): void;
    }[] = [];
    const workerAnswers = new WeakMap<
      Promise<ProjectDocument['derived']>,
      Promise<ProjectDocument['derived']>
    >();
    const derive = vi.fn((candidate: ProjectDocument) => {
      const worker = new Promise<ProjectDocument['derived']>(
        (resolve, reject) => {
          answers.push({
            resolve: (warnings = []) =>
              resolve({
                bodyRepresentations: {
                  [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
                  [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
                },
                exportableBodyIds: [fillet.bodyId],
                warnings,
                updatedAt: candidate.derived.updatedAt
              }),
            reject
          });
        }
      );
      const harvester = options.harvester;
      if (!harvester) return worker;
      const observed = worker.then(async (derived) => {
        await harvester;
        return derived;
      });
      workerAnswers.set(observed, worker);
      return observed;
    });
    const host = {
      manager: () => manager,
      derive,
      ...(options.harvester
        ? {
            rebuilt: (rebuild: Promise<ProjectDocument['derived']>) =>
              workerAnswers.get(rebuild) ?? rebuild
          }
        : {}),
      commit: vi.fn((command: AnyCommand) => {
        manager.execute(command);
        return true;
      }),
      onValidationStart: vi.fn(),
      onValidationFailed: vi.fn(),
      onCommitted: vi.fn(),
      onBusy: vi.fn(),
      onStatus: vi.fn()
    };
    const { result } = renderHook(() => useDirectEditCommit(host));
    const release = (radius: number, precomputed?: unknown) =>
      result.current.run(
        commandFor(radius),
        fillet.bodyId,
        `Adjusted cylinder radius to ${radius}.`,
        radius,
        undefined,
        [
          { featureName: 'Cylinder', resultBodyId: sourceBodyId },
          { featureName: 'Two rim fillet', resultBodyId: fillet.bodyId }
        ],
        precomputed as Parameters<typeof result.current.run>[6]
      );
    /** Runs a set-aside release again, as `useRetakenRelease.commit` does. */
    const resume = (edit: SupersededDirectEdit) =>
      result.current.run(
        edit.command,
        edit.targetBodyId,
        edit.successMessage,
        edit.submittedValue,
        edit.onSuccess,
        edit.validationTargets,
        edit.precomputed,
        edit.fallback
      );
    return { manager, derive, answers, host, result, release, resume };
  }

  it('sets the release aside: it never lands, refuses or holds the next one back', async () => {
    const edit = validatingRelease();
    const version = edit.manager.document.version;
    let first: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    let set: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      set = edit.result.current.supersede();
    });
    expect(set).toMatchObject({
      submittedValue: 6.4,
      precomputed: {
        baseProjectId: edit.manager.document.projectId,
        baseVersion: version
      }
    });
    // Still pending, so nothing else starts meanwhile: busy stays raised
    // for the drag that set it aside.
    expect(edit.host.onBusy).toHaveBeenCalledTimes(1);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    expect(edit.result.current.idle()).toBe(true);
    // Nothing else is validating now.
    expect(edit.result.current.supersede()).toBeNull();

    // The next release starts at once, behind nothing on the main thread.
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      second = edit.release(7);
    });
    expect(edit.derive).toHaveBeenCalledTimes(2);

    // The set-aside release answers, even with a refusal: no trace of it.
    await act(async () => {
      edit.answers[0]!.resolve(['Feature "Two rim fillet": failed.']);
    });
    await expect(first).resolves.toBe(false);
    expect(edit.host.onValidationFailed).not.toHaveBeenCalled();
    expect(edit.host.commit).not.toHaveBeenCalled();
    expect(edit.manager.document.version).toBe(version);
    // Its run no longer owns the busy flag the second release raised.
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);

    await act(async () => {
      edit.answers[1]!.resolve();
    });
    await expect(second).resolves.toBe(true);
    expect(edit.host.commit).toHaveBeenCalledTimes(1);
    expect(edit.host.onStatus).toHaveBeenLastCalledWith(
      'Adjusted cylinder radius to 7.',
      { tone: 'ready' }
    );
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
  });

  it('commits a set-aside release later from its own rebuild, never a second one', async () => {
    const edit = validatingRelease();
    act(() => {
      void edit.release(6.4);
    });
    let set: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      set = edit.result.current.supersede();
    });
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    // The new gesture was let go where the old one was (or abandoned): the
    // release lands from the rebuild that already answered.
    let applied = false;
    await act(async () => {
      applied = await edit.release(6.4, set!.precomputed);
    });
    expect(applied).toBe(true);
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.host.commit).toHaveBeenCalledTimes(1);
  });

  it('publishes each rebuild of a set-aside release as the worker returns it', async () => {
    let open!: () => void;
    const edit = validatingRelease({
      harvester: new Promise<void>((resolve) => (open = resolve))
    });
    act(() => {
      void edit.release(6.4);
    });
    let set: SupersededDirectEdit | null = null;
    act(() => {
      set = edit.result.current.supersede();
    });
    const heard: ProjectDocument['derived'][] = [];
    set!.precomputed.rebuilds.subscribe({
      rebuilt: (derived) => heard.push(derived),
      failed: () => heard.push(null as never)
    });
    let checked = false;
    void set!.precomputed.derived.then(() => (checked = true));
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    // The worker's answer, while the check still waits for the harvester.
    expect(heard).toHaveLength(1);
    expect(heard[0]).not.toBeNull();
    expect(checked).toBe(false);
    await act(async () => open());
    expect(checked).toBe(true);
    // A late listener hears the last rebuild.
    const late: ProjectDocument['derived'][] = [];
    set!.precomputed.rebuilds.subscribe({
      rebuilt: (derived) => late.push(derived),
      failed: () => undefined
    });
    await act(async () => undefined);
    expect(late).toEqual(heard);
  });

  it('still reports a set-aside refusal when that release is committed after all', async () => {
    const edit = validatingRelease();
    act(() => {
      void edit.release(6.4);
    });
    let set: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      set = edit.result.current.supersede();
    });
    let applied = true;
    await act(async () => {
      const landing = edit.release(6.4, set!.precomputed);
      edit.answers[0]!.resolve(['Feature "Two rim fillet": failed.']);
      applied = await landing;
    });
    expect(applied).toBe(false);
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.host.commit).not.toHaveBeenCalled();
    expect(edit.host.onValidationFailed).toHaveBeenCalledTimes(1);
  });

  it('lowers the busy flag a set-aside release kept raised once it is dropped', async () => {
    const edit = validatingRelease();
    act(() => {
      void edit.release(6.4);
    });
    act(() => {
      edit.result.current.supersede();
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    act(() => {
      edit.result.current.discard();
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.host.onBusy).toHaveBeenCalledTimes(2);
    // Only once.
    act(() => {
      edit.result.current.discard();
    });
    expect(edit.host.onBusy).toHaveBeenCalledTimes(2);
  });

  it('leaves the busy flag to a later run that took it over', async () => {
    const edit = validatingRelease();
    act(() => {
      void edit.release(6.4);
    });
    act(() => {
      edit.result.current.supersede();
    });
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      second = edit.release(7);
    });
    expect(edit.result.current.idle()).toBe(false);
    // The new run owns the flag: a late discard does not lower it.
    act(() => {
      edit.result.current.discard();
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    await act(async () => {
      edit.answers[1]!.resolve();
    });
    await expect(second).resolves.toBe(true);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
  });

  it('says so when a release arrives while another edit still validates', async () => {
    // A release on another pick while the first still validates (picking a
    // new face leaves that check running) was dropped without a word: the
    // handle snapped back and every later drag seemed to do nothing.
    const edit = validatingRelease();
    let first: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = edit.release(6.4);
    });
    expect(edit.result.current.idle()).toBe(false);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      second = edit.release(7);
    });
    await expect(second).resolves.toBe(false);
    expect(edit.host.onStatus).toHaveBeenLastCalledWith(DIRECT_EDIT_BUSY, {
      tone: 'warning'
    });
    // Neither a second rebuild nor a validation start for the refused one.
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.host.onValidationStart).toHaveBeenCalledTimes(1);
    // The first still owns the check and lands as before.
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(true);
    expect(edit.host.commit).toHaveBeenCalledTimes(1);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
  });

  it('hands that refusal to a host surface when the host has one', async () => {
    const edit = validatingRelease();
    const onBlocked = vi.fn();
    Object.assign(edit.host, { onBlocked });
    let first: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = edit.release(6.4);
    });
    await act(async () => {
      await expect(edit.release(7)).resolves.toBe(false);
    });
    expect(onBlocked).toHaveBeenCalledWith(DIRECT_EDIT_BUSY);
    expect(edit.host.onStatus).not.toHaveBeenCalledWith(
      DIRECT_EDIT_BUSY,
      expect.anything()
    );
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(true);
  });

  it('cannot set aside an edit that is not validating', async () => {
    const edit = validatingRelease();
    expect(edit.result.current.supersede()).toBeNull();
    let applied: Promise<boolean> = Promise.resolve(false);
    act(() => {
      applied = edit.release(6.4);
    });
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(applied).resolves.toBe(true);
    // Answered and committed: there is nothing left to set aside.
    expect(edit.result.current.supersede()).toBeNull();
  });

  describe("a retaken radius release's frame follows every rebuild of it", () => {
    // The let-go radius's frame for a retaken release comes from the
    // release's own check (`RetakenReleaseFrame`). An Escape with no such
    // frame goes back to what the release showed when it was taken again
    // (the committed wall or the release-time frame) beside the handle at
    // the let-go radius. So every rebuild of that radius must reach the
    // frame as the worker returns it, never after the harvester's wait.
    interface Frame {
      radius: number;
      derived?: ProjectDocument['derived'];
    }
    const op = 'resize-cylinder-radius';
    const gated = () => {
      let open!: () => void;
      const harvester = new Promise<void>((resolve) => (open = resolve));
      return { harvester, open: () => open() };
    };
    /** As App's `followRetakenRadiusCheck`: the frame hears each rebuild. */
    function follow(
      frames: RetakenReleaseFrame<Frame>,
      session: number,
      edit: SupersededDirectEdit,
      hand: () => number,
      stillHeld: () => boolean = () => true
    ) {
      const answer = vi.fn((derived: ProjectDocument['derived'] | null) => {
        if (!stillHeld()) return false;
        frames.checked(
          session,
          derived ? { radius: edit.submittedValue, derived } : null,
          hand()
        );
        return true;
      });
      frames.follow(session, edit.precomputed.rebuilds, answer);
      return answer;
    }
    const frameOf = () =>
      new RetakenReleaseFrame<Frame>((frame) => frame.radius);

    it('Escape, then a retake of the resumed release: its rebuild is the frame while another radius is painted', async () => {
      const { harvester, open } = gated();
      const edit = validatingRelease({ harvester });
      const document = edit.manager.document;
      // Let go at 6.4 on the rest check still rebuilding that radius.
      const restCheck = edit.derive(document);
      act(() => {
        void edit.release(6.4, {
          baseProjectId: document.projectId,
          baseVersion: document.version,
          derived: restCheck
        });
      });
      const frames = frameOf();
      frames.published({ radius: 5 });
      // Taken again, then Escape before the worker answered: the release
      // resumes from that same rebuild.
      let held: SupersededDirectEdit | null = null;
      act(() => {
        held = edit.result.current.supersede();
      });
      const first = frames.begin(6.4);
      follow(frames, first, held!, () => 6.4);
      expect(frames.landing(6.4)).toEqual({ radius: 5 });
      frames.end();
      act(() => {
        void edit.resume(held!);
      });
      // Taken again; the hand drags to 7 and its frame paints.
      let again: SupersededDirectEdit | null = null;
      act(() => {
        again = edit.result.current.supersede();
      });
      const second = frames.begin(6.4);
      const answer = follow(frames, second, again!, () => 7);
      frames.awaitCheck(7);
      frames.published({ radius: 7 });

      // The worker built 6.4; the harvester still holds the check.
      let checked = false;
      void again!.precomputed.derived.then(() => (checked = true));
      await act(async () => {
        edit.answers[0]!.resolve();
      });
      expect(checked).toBe(false);
      expect(answer).toHaveBeenCalledTimes(1);
      // Escape now lands with the 6.4 frame, not 7, 5 or the committed wall.
      expect(frames.landing(6.4)).toMatchObject({ radius: 6.4 });
      expect(frames.landing(6.4)?.derived).toBeDefined();
      // From the one rebuild: nothing was rebuilt again.
      expect(edit.derive).toHaveBeenCalledTimes(1);
      await act(async () => open());
      expect(checked).toBe(true);
    });

    it('a reused rest check that fails is not the end: the retry is the frame', async () => {
      const { harvester } = gated();
      const edit = validatingRelease({ harvester });
      const document = edit.manager.document;
      const restCheck = edit.derive(document);
      act(() => {
        void edit.release(6.4, {
          baseProjectId: document.projectId,
          baseVersion: document.version,
          derived: restCheck
        });
      });
      let held: SupersededDirectEdit | null = null;
      act(() => {
        held = edit.result.current.supersede();
      });
      const frames = frameOf();
      const session = frames.begin(6.4);
      let hand = 6.4;
      const answer = follow(frames, session, held!, () => hand);
      // The hand waits at the let-go radius for the check.
      expect(frames.awaitCheck(6.4)).toBe(true);

      await act(async () => {
        edit.answers[0]!.reject(new Error('Geometry worker restarted.'));
      });
      // Rebuilt afresh: nothing heard, the hand still waits for it.
      expect(edit.derive).toHaveBeenCalledTimes(2);
      expect(answer).not.toHaveBeenCalled();
      // It moves on to 7, which paints.
      hand = 7;
      frames.awaitCheck(7);
      frames.published({ radius: 7 });

      await act(async () => {
        edit.answers[1]!.resolve();
      });
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer.mock.calls[0]![0]).not.toBeNull();
      expect(frames.landing(6.4)).toMatchObject({ radius: 6.4 });
    });

    it('hears a failure only once no rebuild of the release is left', async () => {
      const edit = validatingRelease();
      const document = edit.manager.document;
      const restCheck = edit.derive(document);
      act(() => {
        void edit.release(6.4, {
          baseProjectId: document.projectId,
          baseVersion: document.version,
          derived: restCheck
        });
      });
      let held: SupersededDirectEdit | null = null;
      act(() => {
        held = edit.result.current.supersede();
      });
      const frames = frameOf();
      const session = frames.begin(6.4);
      frames.awaitCheck(6.4);
      const answer = follow(frames, session, held!, () => 6.4);
      await act(async () => {
        edit.answers[0]!.reject(new Error('Geometry worker restarted.'));
      });
      expect(answer).not.toHaveBeenCalled();
      await act(async () => {
        edit.answers[1]!.reject(new Error('Geometry worker restarted.'));
      });
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer).toHaveBeenLastCalledWith(null);
      frames.end();

      // Escape: the release resumes and is rebuilt once more; a retake of it
      // hears that rebuild, not the old failure.
      act(() => {
        void edit.resume(held!);
      });
      let again: SupersededDirectEdit | null = null;
      act(() => {
        again = edit.result.current.supersede();
      });
      const next = frames.begin(6.4);
      frames.awaitCheck(7);
      const resumed = follow(frames, next, again!, () => 7);
      await act(async () => undefined);
      expect(resumed).not.toHaveBeenCalled();
      expect(edit.derive).toHaveBeenCalledTimes(3);
      await act(async () => {
        edit.answers[2]!.resolve();
      });
      expect(resumed).toHaveBeenCalledTimes(1);
      expect(resumed.mock.calls[0]![0]).not.toBeNull();
      expect(frames.landing(6.4)).toMatchObject({ radius: 6.4 });
      // The ended retake heard nothing more.
      expect(answer).toHaveBeenCalledTimes(1);
    });

    function retakeHarness() {
      const { harvester } = gated();
      const edit = validatingRelease({ harvester });
      const retaken = renderHook(() =>
        useRetakenRelease({
          directEdit: {
            run: (...args) => edit.result.current.run(...args),
            supersede: () => edit.result.current.supersede(),
            discard: () => edit.result.current.discard(),
            idle: () => edit.result.current.idle()
          },
          document: () => edit.manager.document,
          onStatus: vi.fn()
        })
      ).result;
      act(() => {
        void edit.release(6.4);
      });
      act(() => {
        retaken.current.retake(op, { bodyId: 'body', topologyId: 'wall' });
      });
      const held = retaken.current.heldEdit(op)!;
      const frames = frameOf();
      frames.published({ radius: 5 });
      const session = frames.begin(6.4);
      frames.awaitCheck(7);
      const answer = follow(
        frames,
        session,
        held,
        () => 7,
        () => retaken.current.heldEdit(op) === held
      );
      return { edit, retaken, held, frames, answer };
    }

    it('stops listening once the retake ends', async () => {
      const { edit, frames, answer } = retakeHarness();
      frames.end();
      await act(async () => {
        edit.answers[0]!.resolve();
      });
      expect(answer).not.toHaveBeenCalled();
      expect(frames.landing(6.4)).toBeNull();
    });

    it('stops listening once the release is dropped, showing nothing of it', async () => {
      const { edit, retaken, frames, answer } = retakeHarness();
      act(() => retaken.current.drop(op));
      await act(async () => {
        edit.answers[0]!.resolve();
      });
      // Heard once, and refused: no frame of the dropped release.
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer).toHaveLastReturnedWith(false);
      expect(frames.landing(6.4)).toEqual({ radius: 5 });
    });

    it('stops listening once the release lands without the retake hearing of it', async () => {
      const { edit, retaken, frames, answer } = retakeHarness();
      // The selection moved: the drag ended unseen and its release lands,
      // resumed from the same rebuild.
      act(() => retaken.current.follow({ mode: 'none' }));
      expect(retaken.current.heldEdit(op)).toBeNull();
      await act(async () => {
        edit.answers[0]!.resolve();
      });
      expect(answer).toHaveBeenCalledTimes(1);
      expect(answer).toHaveLastReturnedWith(false);
      expect(frames.landing(6.4)).toEqual({ radius: 5 });
      // A later retake's listener hears it; the landed one never again.
      const later = frames.begin(6.4);
      const next = vi.fn(() => true);
      frames.follow(
        later,
        {
          subscribe: (listener: {
            rebuilt(derived: ProjectDocument['derived']): void;
            failed(): void;
          }) => {
            listener.failed();
            return () => undefined;
          }
        },
        next
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(answer).toHaveBeenCalledTimes(1);
    });
  });
});
