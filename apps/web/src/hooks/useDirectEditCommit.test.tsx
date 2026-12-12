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
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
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
  DIRECT_EDIT_NOT_CARRIED,
  DIRECT_EDIT_QUEUED,
  useDirectEditCommit,
  type DirectEditFallback,
  type DirectEditRoute
} from './useDirectEditCommit';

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
    expect(onCommitted).toHaveBeenCalledWith(fillet.bodyId, undefined);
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

  it('commits the answer it checked when a same-version copy lands during the check', async () => {
    // A command that decides what it does on the document it meets (a face
    // push/pull folding into the Offset face before it). An account save's
    // echo installs the same model, freshly copied, at the same version
    // while the check runs: the commit must land what the check rebuilt.
    const { sourceBodyId, sourceFeature, fillet } = filletedCylinder();
    const manager = new CommandManager(fillet.document);
    const checkedOn = manager.document;
    const resize = (radius: number) =>
      commandFactories.updateFeature(
        {
          featureId: sourceFeature.featureId,
          data: { dimensions: { radius } }
        },
        'Resize Cylinder Radius'
      );
    const command: AnyCommand = {
      ...resize(6.4),
      resolve: (document) => (document === checkedOn ? resize(6.4) : resize(3))
    };
    const derivedRadii: unknown[] = [];
    const { result } = renderHook(() =>
      useDirectEditCommit({
        manager: () => manager,
        derive: async (
          candidate: ProjectDocument
        ): Promise<ProjectDocument['derived']> => {
          const [cylinder] = listFeaturesInOrder(candidate);
          derivedRadii.push(
            cylinder?.data.featureKind === 'primitive'
              ? cylinder.data.dimensions.radius
              : null
          );
          // The echo: the same version, every record a new object.
          manager.document = structuredClone(manager.document);
          return {
            bodyRepresentations: {
              [sourceBodyId]: body(sourceBodyId, 'Cylinder'),
              [fillet.bodyId]: body(fillet.bodyId, 'Two rim fillet')
            },
            exportableBodyIds: [fillet.bodyId],
            warnings: [],
            updatedAt: candidate.derived.updatedAt
          };
        },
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
    expect(derivedRadii).toEqual([6.4]);
    expect(manager.document.version).toBeGreaterThan(checkedOn.version);
    expect(listFeaturesInOrder(manager.document)[0]!.data).toMatchObject({
      dimensions: { radius: 6.4 }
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
      0.5,
      undefined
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
      1,
      undefined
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

  it('checks a release in the same feature order it commits at rollback', async () => {
    const { manager, derive, run } = setup({});
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Later',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      })
    );
    const later = listFeaturesInOrder(manager.document).at(-1)!;
    manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: later.id,
        metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
      })
    );
    const before = manager.document.featureOrder;
    expect(await run()).toBe(true);
    expect(derive).toHaveBeenCalledTimes(1);
    expect(derive.mock.calls[0]![0].featureOrder).toEqual(
      manager.document.featureOrder
    );
    expect(manager.document.featureOrder.at(-1)).toBe(later.featureId);
    expect(manager.undo().featureOrder).toEqual(before);
  });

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
    expect(host.onCommitted).toHaveBeenCalledWith(fillet.bodyId, undefined);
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
  function validatingRelease() {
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
    const derive = vi.fn(
      // The hook passes an abort signal; cancel tests read it from the call.
      (candidate: ProjectDocument, _signal?: AbortSignal) =>
        new Promise<ProjectDocument['derived']>((resolve, reject) => {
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
        })
    );
    let live: CommandManager | null = manager;
    // Projects closed and opened again: the same document, a new manager.
    const reopen = () => {
      live = new CommandManager(manager.document);
      return live;
    };
    const host = {
      manager: () => live,
      derive,
      commit: vi.fn((command: AnyCommand) => {
        manager.execute(command);
        return true;
      }),
      onValidationStart: vi.fn<(value: number) => unknown>(),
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
    // A release that plans itself again on a newer document, as the face
    // offset and the cylinder radius do.
    const rebased: ProjectDocument[] = [];
    const releaseCarried = (radius: number) =>
      result.current.run(
        commandFor(radius),
        fillet.bodyId,
        `Adjusted cylinder radius to ${radius}.`,
        radius,
        undefined,
        undefined,
        undefined,
        undefined,
        (document) => {
          rebased.push(document);
          return {
            command: commandFor(radius),
            successMessage: `Carried radius ${radius}.`
          };
        }
      );
    const radius = () =>
      (
        listFeaturesInOrder(manager.document)[0]!.data as unknown as {
          dimensions: { radius: number };
        }
      ).dimensions.radius;
    return {
      manager,
      derive,
      answers,
      host,
      result,
      release,
      releaseCarried,
      rebased,
      radius,
      bodyId: fillet.bodyId,
      close: () => {
        live = null;
      },
      reopen
    };
  }

  it('drops a queued release when its project is closed and opened again', async () => {
    const edit = validatingRelease();
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      second = edit.release(7);
    });
    // Same project id and version, but a new workspace.
    const reopened = edit.reopen();
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.host.commit).not.toHaveBeenCalled();
    expect(reopened.document.version).toBe(edit.manager.document.version);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
  });

  it('keeps a retaken release’s hold while older queued releases start and finish', async () => {
    const edit = validatingRelease();
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      second = edit.release(7);
      void edit.release(7.5);
    });
    // The newest release is taken back under the hand, which drags on.
    let retaken: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      retaken = edit.result.current.supersede();
    });
    expect(retaken).toMatchObject({ submittedValue: 7.5 });
    // Both edits ahead of it are refused: the document stands still.
    await act(async () => {
      edit.answers[0]!.reject(new Error('Refused at 6.4.'));
    });
    await expect(first).resolves.toBe(false);
    await act(async () => {
      edit.answers[1]!.reject(new Error('Refused at 7.'));
    });
    await expect(second).resolves.toBe(false);
    // The retaken drag still owns the hold: nothing lowered it.
    expect(edit.host.onBusy).not.toHaveBeenCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
    // Dropping it lets go.
    act(() => {
      edit.result.current.discard();
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
  });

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

  it('queues a release made while another edit still validates, and lands it after', async () => {
    // A release on another pick while the first still validates (picking a
    // new face leaves that check running) used to be dropped: every drag
    // made during a slow check was lost.
    const edit = validatingRelease();
    edit.host.onValidationStart.mockImplementation((value: number) => ({
      value
    }));
    let first: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = edit.release(6.4);
    });
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      second = edit.releaseCarried(7);
    });
    expect(edit.host.onStatus).toHaveBeenLastCalledWith(DIRECT_EDIT_QUEUED);
    // Accepted at release, but not rebuilt until the first answers: a
    // rebuild of the document the first is about to change would be stale.
    expect(edit.host.onValidationStart).toHaveBeenCalledTimes(2);
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.result.current.idle()).toBe(false);
    expect(edit.result.current.queued()).toBe(1);
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(true);
    expect(edit.host.onCommitted).toHaveBeenLastCalledWith(edit.bodyId, {
      value: 6.4
    });
    // The first landed; the second is planned again and checked on the
    // document it left, never replayed as built for the one before.
    expect(edit.rebased).toEqual([edit.manager.document]);
    expect(edit.derive).toHaveBeenCalledTimes(2);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    await act(async () => {
      edit.answers[1]!.resolve();
    });
    await expect(second).resolves.toBe(true);
    expect(edit.host.commit).toHaveBeenCalledTimes(2);
    expect(edit.host.onCommitted).toHaveBeenLastCalledWith(edit.bodyId, {
      value: 7
    });
    expect(edit.radius()).toBe(7);
    expect(edit.host.onStatus).toHaveBeenLastCalledWith('Carried radius 7.', {
      tone: 'ready'
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
  });

  it('checks a queued release even when the edit ahead of it is refused', async () => {
    const edit = validatingRelease();
    edit.host.onValidationStart.mockImplementation((value: number) => ({
      value
    }));
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = edit.release(6.4);
      second = edit.release(7);
    });
    await act(async () => {
      edit.answers[0]!.reject(new Error('The fillet could not be rebuilt.'));
    });
    await expect(first).resolves.toBe(false);
    // The refusal is the first release's own, not the one now waiting.
    expect(edit.host.onValidationFailed).toHaveBeenCalledTimes(1);
    expect(edit.host.onValidationFailed.mock.calls[0]!.slice(1)).toEqual([
      6.4,
      { value: 6.4 }
    ]);
    await act(async () => {
      edit.answers[1]!.resolve();
    });
    await expect(second).resolves.toBe(true);
    expect(edit.radius()).toBe(7);
  });

  it('hands the queued notice to a host surface when the host has one', async () => {
    const edit = validatingRelease();
    const onQueued = vi.fn();
    Object.assign(edit.host, { onQueued });
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = edit.release(6.4);
      second = edit.releaseCarried(7);
    });
    expect(onQueued).toHaveBeenCalledWith(DIRECT_EDIT_QUEUED);
    expect(edit.host.onStatus).not.toHaveBeenCalledWith(DIRECT_EDIT_QUEUED);
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await act(async () => {
      edit.answers[1]!.resolve();
    });
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });

  it('sets aside the queued release, not the one being checked, when its handle is taken again', async () => {
    const edit = validatingRelease();
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      second = edit.release(7);
    });
    let setAside: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      setAside = edit.result.current.supersede();
    });
    expect(setAside!.submittedValue).toBe(7);
    // Taken back before it started anything: no rebuild to reuse.
    expect(setAside!.precomputed.derived).toBeUndefined();
    await expect(second).resolves.toBe(false);
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(true);
    // The set-aside release still holds the busy flag for its drag.
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(true);
    act(() => {
      edit.result.current.discard();
    });
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.radius()).toBe(6.4);
  });

  it('refuses, never replays, a queued release that cannot be planned on the newer document', async () => {
    const edit = validatingRelease();
    edit.host.onValidationStart.mockImplementation((value: number) => ({
      value
    }));
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      // Built for the document before 6.4: replayed after it, a command
      // like this one can name a renumbered face or undo what 6.4 changed.
      second = edit.release(7);
    });
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    expect(edit.host.onValidationFailed).toHaveBeenCalledWith(
      { message: DIRECT_EDIT_NOT_CARRIED },
      7,
      { value: 7 }
    );
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.radius()).toBe(6.4);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
  });

  it('cancels the edit being checked and every release behind it', async () => {
    const edit = validatingRelease();
    edit.host.onValidationStart.mockImplementation((value: number) => ({
      value
    }));
    const onCancelled = vi.fn();
    Object.assign(edit.host, { onCancelled });
    let first: Promise<boolean> = Promise.resolve(true);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      second = edit.releaseCarried(7);
    });
    expect(edit.result.current.checkingSince()).not.toBeNull();
    const signal = edit.derive.mock.calls[0]![1]!;
    expect(signal.aborted).toBe(false);
    let cancelled = 0;
    act(() => {
      cancelled = edit.result.current.cancel();
    });
    expect(cancelled).toBe(2);
    // The worker's rebuild is told: one still queued there is skipped.
    expect(signal.aborted).toBe(true);
    expect(onCancelled.mock.calls).toEqual([
      [6.4, { value: 6.4 }],
      [7, { value: 7 }]
    ]);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
    expect(edit.result.current.idle()).toBe(true);
    expect(edit.result.current.checkingSince()).toBeNull();
    await expect(second).resolves.toBe(false);
    // Its rebuild answering late changes nothing and reports nothing.
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(false);
    expect(edit.host.commit).not.toHaveBeenCalled();
    expect(edit.host.onValidationFailed).not.toHaveBeenCalled();
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.radius()).toBe(4.6);
    // Nothing left to cancel.
    expect(edit.result.current.cancel()).toBe(0);
  });

  it('cancels the rebuild a resumed release reuses, and answers at once', async () => {
    const edit = validatingRelease();
    act(() => {
      void edit.release(6.4);
    });
    let set: ReturnType<typeof edit.result.current.supersede> = null;
    act(() => {
      set = edit.result.current.supersede();
    });
    // Let go again at the same value: it waits on the first rebuild.
    let resumed: Promise<boolean> = Promise.resolve(true);
    act(() => {
      resumed = edit.release(6.4, set!.precomputed);
    });
    expect(edit.derive).toHaveBeenCalledTimes(1);
    const signal = edit.derive.mock.calls[0]![1]!;
    act(() => {
      expect(edit.result.current.cancel()).toBe(1);
    });
    // The worker request it waits on is the one stopped.
    expect(signal.aborted).toBe(true);
    // And it answers now, not when that rebuild would have ended.
    await expect(resumed).resolves.toBe(false);
    expect(edit.host.commit).not.toHaveBeenCalled();
  });

  it('drops a queued release whose project was closed', async () => {
    const edit = validatingRelease();
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = edit.release(6.4);
      second = edit.release(7);
    });
    edit.close();
    await act(async () => {
      edit.answers[0]!.resolve();
    });
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(edit.derive).toHaveBeenCalledTimes(1);
    expect(edit.host.onBusy).toHaveBeenLastCalledWith(false);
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
});
