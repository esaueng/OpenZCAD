import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  assertStorableDocument,
  convertDocumentUnits,
  createProjectDocument,
  duplicateProjectDocument,
  findSketch,
  getLatestBodyId,
  holeBody,
  listFeaturesInOrder,
  mergeCollaborationDocuments,
  normalizeDocument,
  REVOLVE_AXIS_CORNERS_SCHEMA_VERSION,
  revolveSketch,
  updateFeature,
  type RevolveInput
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { compileHistoryEdit, printHistory } from '@openzcad/scripting';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type ProjectDocument,
  type RevolveAxisCorners,
  type SketchObjectData
} from '@openzcad/shared';
import { buildDocumentHistory } from '../packages/kernel-adapter/src/exact-build-loop';
import { historyFeatureDigest } from '../packages/kernel-adapter/src/exact-history-cache';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { inPlaceFeatureUpdate } from '../apps/web/src/lib/inPlace/edit';
import {
  canonicalProjectContentKey,
  geometryContentKey
} from '../apps/web/src/worker/exactRebuildCache';

/**
 * Schema v175: a new revolve records `axisCorners: 'shared'`, and builds one
 * vertex where a profile corner meets the axis. One without the field builds
 * the layout every earlier revolve has; `saved-revolve-axis-references.test.ts`
 * holds that side.
 */

const user = toUserId('user_shared_axis_corners');

type Profile = readonly (readonly [number, number])[];

/** A 5 × 5 square with a side on the axis: a turn of it is a full cylinder. */
const SQUARE: Profile = [
  [0, 0],
  [5, 0],
  [5, 5],
  [0, 5]
];
/** A triangle that meets the axis at one corner. */
const CORNER: Profile = [
  [2, 0],
  [6, 0],
  [0, 8]
];
/** A square clear of the axis. */
const CLEAR: Profile = SQUARE.map(([x, y]) => [x + 2, y] as const);

const lines = (profile: Profile): SketchObjectData[] =>
  profile.map(([x1, y1], index) => {
    const [x2, y2] = profile[(index + 1) % profile.length]!;
    return { objectKind: 'line', x1, y1, x2, y2 };
  });

/** The profile on XZ, and a revolve of it about the sketch's vertical. */
function drawn(
  profile: Profile,
  angleDeg?: number,
  base = createProjectDocument('Axis corners', user, 'mm')
) {
  const { document, sketchId } = addSketchFeature(base, {
    name: 'Profile',
    plane: 'XZ',
    offset: 0,
    objects: lines(profile)
  });
  const input: RevolveInput = {
    name: 'Turned',
    sketchId,
    axis: 'vertical',
    ...(angleDeg === undefined ? {} : { angleDeg }),
    profile: {
      all: true,
      sourceEntityIds: [...findSketch(document, sketchId)!.objectIds]
    }
  };
  return { document, input };
}

/** As the app makes one now, or as one saved before v175 is. */
function revolved(
  profile: Profile,
  angleDeg: number | undefined,
  layout: 'new' | 'saved'
): { document: ProjectDocument; bodyId: BodyId } {
  const { document, input } = drawn(profile, angleDeg);
  if (layout === 'saved') return revolveSketch(document, input);
  const made = commandFactories.revolveSketch(input).apply(document);
  return { document: made, bodyId: getLatestBodyId(made)! };
}

const revolveOf = (document: ProjectDocument) =>
  listFeaturesInOrder(document).find(
    (feature) => feature.featureKind === 'revolve'
  )!;
const layoutOf = (document: ProjectDocument): unknown =>
  (revolveOf(document).data as { axisCorners?: unknown }).axisCorners;

/** The same project with only the layout of its revolve taken out. */
function withoutLayout(document: ProjectDocument): ProjectDocument {
  const copy = structuredClone(document);
  delete (revolveOf(copy).data as { axisCorners?: unknown }).axisCorners;
  return copy;
}

const reopened = (document: ProjectDocument) =>
  normalizeDocument(JSON.parse(JSON.stringify(document)) as ProjectDocument);

/** Counts of the body a cold build makes, and its vertices on the axis. */
function measured(document: ProjectDocument, bodyId: BodyId) {
  const kernel = new RemusKernel();
  try {
    const solids =
      buildDocumentHistory(kernel, document).shapes.get(bodyId)?.solids ?? [];
    return solids.map((solid) => ({
      valid: kernel.validateSolid(solid) === 0,
      faces: kernel.getSolidFaces(solid).length,
      edges: kernel.getSolidEdges(solid).length,
      vertices: kernel.getSolidVertices(solid).length,
      onAxis: Array.from(kernel.getSolidVertices(solid), (vertex) =>
        Array.from(kernel.getVertexPosition(vertex))
      ).filter(([x, y]) => Math.hypot(x!, y!) < 1e-7).length
    }));
  } finally {
    kernel.free();
  }
}

describe('what records a revolve’s axis corner layout', () => {
  it('is every new revolve, a full turn and one clear of the axis too', () => {
    for (const [profile, angle] of [
      [SQUARE, 180],
      [SQUARE, undefined],
      [SQUARE, 360],
      [CLEAR, 90]
    ] as const)
      expect(layoutOf(revolved(profile, angle, 'new').document)).toBe('shared');
  });

  it('is given by the assistant’s and the agent API’s revolves', () => {
    const { document, input } = drawn(SQUARE);
    const made = commandsForCadPatch(document, {
      proposalId: 'revolve',
      summary: 'Revolve',
      assumptions: [],
      operations: [
        {
          kind: 'add_revolve',
          name: 'Half',
          sketchId: input.sketchId,
          axis: 'vertical',
          angleDeg: 180
        },
        {
          kind: 'add_datum_axis',
          name: 'Axis',
          localId: 'axis',
          definition: {
            kind: 'two-point',
            points: [
              { type: 'point', point: { x: 0, y: 0, z: 0 } },
              { type: 'point', point: { x: 0, y: 0, z: 10 } }
            ]
          }
        },
        {
          kind: 'add_datum_revolve',
          name: 'Half about Z',
          sketchId: input.sketchId,
          datum: '$axis',
          angleDeg: 180
        }
      ]
    }).reduce((next, command) => command.apply(next), document);
    const layouts = listFeaturesInOrder(made).flatMap((feature) =>
      feature.data.featureKind === 'revolve' ? [feature.data.axisCorners] : []
    );
    expect(layouts).toEqual(['shared', 'shared']);
  });

  it('is the recorded command, which replays with the layout it has or none', () => {
    const { document, input } = drawn(SQUARE, 180);
    const recorded = commandFactories.revolveSketch(input).serialize();
    expect(recorded.payload).toMatchObject({ axisCorners: 'shared' });
    expect(layoutOf(replayCommands(document, [recorded]))).toBe('shared');

    const { axisCorners: _layout, ...payload } = recorded.payload;
    const older = replayCommands(document, [{ ...recorded, payload }]);
    expect(revolveOf(older).data).not.toHaveProperty('axisCorners');
  });
});

describe('what keeps a revolve’s axis corner layout', () => {
  const both = [
    ['a new revolve', 'new', 'shared'],
    ['a saved one', 'saved', undefined]
  ] as const;

  it.each(both)('%s, saved and reopened', (_name, made, layout) => {
    const { document } = revolved(SQUARE, 180, made);
    expect(layoutOf(assertStorableDocument(reopened(document)))).toBe(layout);
  });

  it.each(both)('%s, edited in the Revolve tool', (_name, made, layout) => {
    const { document } = revolved(SQUARE, 180, made);
    const { featureId, name, data } = revolveOf(document);
    if (data.featureKind !== 'revolve' || !data.profile)
      throw new Error('Expected a region revolve.');
    const update = inPlaceFeatureUpdate(
      { featureId, name, data },
      {
        tool: 'revolve',
        sketchId: data.sketchId,
        profile: data.profile,
        axis: { axis: 'horizontal' },
        angleDeg: 90
      }
    )!;
    const manager = new CommandManager(document);
    manager.execute(commandFactories.updateFeature(update));
    expect(revolveOf(manager.document).data).toMatchObject({
      angleDeg: 90,
      axis: 'horizontal'
    });
    expect(layoutOf(manager.document)).toBe(layout);
    manager.undo();
    expect(revolveOf(manager.document).data).toEqual(data);
    manager.redo();
    expect(layoutOf(manager.document)).toBe(layout);
  });

  it.each(both)(
    '%s, duplicated, converted to centimetres and merged from another tab',
    (_name, made, layout) => {
      const { document } = revolved(SQUARE, 180, made);
      expect(layoutOf(duplicateProjectDocument(document, 'Copy', user))).toBe(
        layout
      );
      const converted = convertDocumentUnits(document, 'cm');
      if (!converted.ok) throw new Error('The conversion was refused.');
      expect(layoutOf(converted.document)).toBe(layout);

      const mine = updateFeature(document, {
        featureId: revolveOf(document).featureId,
        data: { angleDeg: 90 }
      });
      const theirs = addPrimitiveFeature(document, {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      });
      const merged = mergeCollaborationDocuments(document, mine, theirs)!;
      expect(revolveOf(merged).data).toMatchObject({ angleDeg: 90 });
      expect(layoutOf(merged)).toBe(layout);
    }
  );

  it.each(both)('%s, edited as history text', (_name, made, layout) => {
    const { document } = revolved(SQUARE, 180, made);
    const text = printHistory(document);
    expect(text.includes('axisCorners: "shared"')).toBe(layout === 'shared');
    const { proposal } = compileHistoryEdit(
      document,
      text.replace('angleDeg: 180', 'angleDeg: 90')
    );
    const edited = commandsForCadPatch(document, proposal!).reduce(
      (next, command) => command.apply(next),
      document
    );
    expect(revolveOf(edited).data).toMatchObject({ angleDeg: 90 });
    expect(layoutOf(edited)).toBe(layout);
  });

  it('no edit gives a revolve another layout', () => {
    const saved = revolved(SQUARE, 180, 'saved').document;
    const made = revolved(SQUARE, 180, 'new').document;
    const patch = (document: ProjectDocument, axisCorners: unknown) =>
      updateFeature(document, {
        featureId: revolveOf(document).featureId,
        data: { axisCorners: axisCorners as RevolveAxisCorners }
      });
    expect(() => patch(saved, 'shared')).toThrow(
      '"Turned" keeps the axis corner layout it was made with'
    );
    // A patch of the whole data repeats the one it has.
    expect(layoutOf(patch(made, 'shared'))).toBe('shared');
    expect(() =>
      updateFeature(made, {
        featureId: revolveOf(made).featureId,
        clearData: ['axisCorners']
      })
    ).toThrow('cannot be cleared');
  });
});

describe('the schema gate of axis corner layouts', () => {
  const made = () => revolved(SQUARE, 180, 'new').document;
  const claiming = (document: ProjectDocument, schemaVersion: number) =>
    ({ ...structuredClone(document), schemaVersion }) as ProjectDocument;

  it('refuses the field below its version, in nodes, log and patches', () => {
    const gate = `Revolve axis corner layouts require project schema v${REVOLVE_AXIS_CORNERS_SCHEMA_VERSION} or newer.`;
    const older = REVOLVE_AXIS_CORNERS_SCHEMA_VERSION - 1;
    const { document, input } = drawn(SQUARE, 180);
    const command = commandFactories.revolveSketch(input);
    expect(() => normalizeDocument(claiming(made(), older))).toThrow(gate);
    expect(() => assertStorableDocument(claiming(made(), older))).toThrow(gate);
    expect(() => command.apply(claiming(document, older))).toThrow(gate);
    expect(() =>
      normalizeDocument({
        ...claiming(document, older),
        commandLog: [command.serialize()]
      })
    ).toThrow(gate);
    const patch = commandFactories.updateFeature({
      featureId: revolveOf(made()).featureId,
      data: { axisCorners: 'shared' }
    });
    expect(() =>
      normalizeDocument({
        ...claiming(document, older),
        commandLog: [patch.serialize()]
      })
    ).toThrow(gate);
    expect(() =>
      normalizeDocument(claiming(made(), REVOLVE_AXIS_CORNERS_SCHEMA_VERSION))
    ).not.toThrow();
  });

  it('is refused whole by an app one version older', () => {
    // An older app compares the claimed version with its own before reading.
    expect(made().schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(
      REVOLVE_AXIS_CORNERS_SCHEMA_VERSION
    );
    expect(() =>
      normalizeDocument(claiming(made(), PROJECT_DOCUMENT_SCHEMA_VERSION + 1))
    ).toThrow();
  });

  it('refuses a layout it does not know by name, never as the old one', () => {
    for (const value of ['perRing', 'split', '', 1, null]) {
      const document = made();
      Object.assign(revolveOf(document).data, { axisCorners: value });
      expect(() => normalizeDocument(document)).toThrow(
        /axisCorners|axis corner/
      );
      expect(() => assertStorableDocument(document)).toThrow(
        /axisCorners|axis corner/
      );
      const { document: sketched, input } = drawn(SQUARE, 180);
      const unknown = {
        ...input,
        axisCorners: value as unknown as RevolveAxisCorners
      };
      expect(() => revolveSketch(sketched, unknown)).toThrow(
        'must be "shared" or absent'
      );
      // The factory fills in an absent layout only, never replaces a bad one.
      expect(() =>
        commandFactories.revolveSketch(unknown).apply(sketched)
      ).toThrow('must be "shared" or absent');
    }
  });

  it('is not built as the old layout by the kernel adapter either', () => {
    const document = made();
    Object.assign(revolveOf(document).data, { axisCorners: 'split' });
    const kernel = new RemusKernel();
    try {
      const built = buildDocumentHistory(kernel, document);
      expect(built.shapes.size).toBe(0);
      expect(built.warnings.join('\n')).toContain(
        'axis corner layout "split" is not supported'
      );
    } finally {
      kernel.free();
    }
  });
});

describe('what a revolve builds where it meets its axis', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  afterAll(() => {
    adapter.dispose();
  });

  it.each([
    ['a side on the axis, 60°', SQUARE, 60, 2, 4],
    ['a side on the axis, 180°', SQUARE, 180, 2, 6],
    ['a corner on the axis, 60°', CORNER, 60, 1, 2]
  ] as const)(
    'is one vertex per corner with %s',
    (_name, profile, angle, corners, perRing) => {
      const made = revolved(profile, angle, 'new');
      const [shared] = measured(reopened(made.document), made.bodyId);
      expect(shared).toMatchObject({ valid: true, onAxis: corners });
      const saved = revolved(profile, angle, 'saved');
      expect(measured(saved.document, saved.bodyId)[0]!.onAxis).toBe(perRing);
    }
  );

  it('is the same for a stored rectangle, which takes the other builder', () => {
    const { document, sketchId } = addSketchFeature(
      createProjectDocument('Rectangle', user, 'mm'),
      {
        name: 'Profile',
        plane: 'XZ',
        offset: 0,
        object: {
          objectKind: 'rectangle',
          width: 5,
          height: 5,
          centerX: 2.5,
          centerY: 2.5
        }
      }
    );
    const made = commandFactories
      .revolveSketch({
        name: 'Turned',
        sketchId,
        axis: 'vertical',
        angleDeg: 60
      })
      .apply(document);
    const bodyId = getLatestBodyId(made)!;
    expect(measured(made, bodyId)[0]!.onAxis).toBe(2);
    expect(measured(withoutLayout(made), bodyId)[0]!.onAxis).toBe(4);
  });

  it.each([
    ['a full turn', SQUARE, undefined],
    ['a turn clear of the axis', CLEAR, 180]
  ] as const)('changes nothing on %s', async (_name, profile, angle) => {
    const { document, bodyId } = revolved(profile, angle, 'new');
    const hashes = async (from: ProjectDocument) => {
      const { topology } = (await adapter.syncDocument(from))
        .bodyRepresentations[bodyId]!;
      return [
        topology!.faces.map((face) => [face.hash, face.reference]),
        topology!.edges.map((edge) => [edge.hash, edge.reference])
      ];
    };
    expect(await hashes(document)).toEqual(
      await hashes(withoutLayout(document))
    );
    expect(measured(document, bodyId)).toEqual(
      measured(withoutLayout(document), bodyId)
    );
  });

  it('builds the shared layout when a new full turn is cut to a part', () => {
    const { document, bodyId } = revolved(SQUARE, undefined, 'new');
    const part = updateFeature(document, {
      featureId: revolveOf(document).featureId,
      data: { angleDeg: 60 }
    });
    expect(measured(part, bodyId)[0]!.onAxis).toBe(2);
  });

  /** A 0.6 through hole in one quarter of the half cylinder's end. */
  async function drilled(source: {
    document: ProjectDocument;
    bodyId: BodyId;
  }) {
    const derived = await adapter.syncDocument(source.document);
    const end = derived.bodyRepresentations[
      source.bodyId
    ]!.topology!.faces.find(
      ({ geometry }) =>
        geometry?.surfaceType === 'plane' &&
        geometry.normal!.z > 0.99 &&
        geometry.center.x > 0
    )!;
    return holeBody(source.document, {
      name: 'Hole',
      targetBodyId: source.bodyId,
      faceHash: end.hash,
      ...(end.reference ? { faceReference: end.reference } : {}),
      style: 'simple',
      diameter: 0.6,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
  }

  it('takes a hole that the old layout refuses', async () => {
    const saved = await drilled(revolved(SQUARE, 180, 'saved'));
    const refused = await adapter.syncDocument(saved.document);
    expect(refused.warnings.join('\n')).toContain('Feature "Hole"');

    const made = await drilled(revolved(SQUARE, 180, 'new'));
    const derived = await adapter.syncDocument(reopened(made.document));
    expect(derived.warnings).toEqual([]);
    // Half a cylinder of 5 × 5, less a bore of 0.3 through its height.
    expect(derived.bodyRepresentations[made.bodyId]!.volume).toBeCloseTo(
      (Math.PI * 25 * 5) / 2 - Math.PI * 0.09 * 5,
      6
    );
  });

  it.each(['add', 'cut'] as const)(
    'is recorded and read by a revolve that is to %s',
    async (operation) => {
      const block = addPrimitiveFeature(
        createProjectDocument('Target', user, 'mm'),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 20, height: 20, depth: 5 }
        }
      );
      const targetBodyId = getLatestBodyId(block)!;
      const { document, input } = drawn(
        SQUARE.map(([x, y]) => [-x, y === 0 ? -5 : 3] as const),
        180,
        block
      );
      const made = commandFactories
        .revolveSketch({ ...input, operation, targetBodyId })
        .apply(document);
      expect(layoutOf(made)).toBe('shared');
      const derived = await adapter.syncDocument(made);
      expect(derived.warnings).toEqual([]);
      // The block is 0..20 in x and y and 0..5 in z; the half cylinder,
      // z -3..5 and y above 0, has a quarter of its 5 upper units in it.
      const overlap = (Math.PI * 25 * 5) / 4;
      expect(
        derived.bodyRepresentations[getLatestBodyId(made)!]!.volume
      ).toBeCloseTo(
        operation === 'cut'
          ? 2000 - overlap
          : 2000 + (Math.PI * 25 * 8) / 2 - overlap,
        6
      );
      const call = vi.spyOn(RemusKernel.prototype, 'revolveWithOptions');
      try {
        measured(withoutLayout(made), targetBodyId);
        expect(call).not.toHaveBeenCalled();
        measured(made, targetBodyId);
        expect(call.mock.calls.map((args) => args.at(-1))).toEqual([
          '{"axisCorners":"shared"}'
        ]);
      } finally {
        call.mockRestore();
      }
    }
  );

  it('keeps the two layouts apart in every cache', async () => {
    const { document, bodyId } = revolved(SQUARE, 180, 'new');
    const saved = withoutLayout(document);
    const feature = revolveOf(document);
    const index = document.featureOrder.indexOf(feature.featureId);
    expect(historyFeatureDigest(document, feature, index)).not.toBe(
      historyFeatureDigest(saved, revolveOf(saved), index)
    );
    // The worker's rebuild cache, its saved kernel sessions and its previews
    // are keyed by these.
    expect(geometryContentKey(document)).not.toBe(geometryContentKey(saved));
    expect(canonicalProjectContentKey(document)).not.toBe(
      canonicalProjectContentKey(saved)
    );

    // One adapter, warm, going back and forth between two projects that
    // differ in nothing but the field.
    const faces = async (from: ProjectDocument) =>
      (await adapter.syncDocument(from)).bodyRepresentations[
        bodyId
      ]!.topology!.faces.map((face) => face.hash);
    const shared = await faces(document);
    const perRing = await faces(saved);
    expect(perRing).not.toEqual(shared);
    expect(await faces(document)).toEqual(shared);
    expect(await faces(saved)).toEqual(perRing);
    const cold = await createExactKernelAdapter();
    try {
      const { topology } = (await cold.syncDocument(document))
        .bodyRepresentations[bodyId]!;
      expect(topology!.faces.map((face) => face.hash)).toEqual(shared);
    } finally {
      cold.dispose();
    }
  });
});
