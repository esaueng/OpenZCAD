import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  assertStorableDocument,
  createProjectDocument,
  duplicateProjectDocument,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  normalizeDocument,
  revolveSketch,
  thickenFace
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { buildDocumentHistory } from '../packages/kernel-adapter/src/exact-build-loop';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  refreshMeasurements,
  type Measurement
} from '../apps/web/src/lib/measurements';

/**
 * A project saved before schema v175 with a partial revolve that meets its
 * axis, a Thicken, a hole and a measurement on faces at that axis.
 *
 * New revolves share their axis corners, which moves those faces' vertex
 * means and so their hashes. A saved revolve records no layout and has to
 * keep the old one through every edit. Everything pinned below was recorded
 * without that change; this file runs unchanged on the code before it.
 */

const user = toUserId('user_saved_revolve');

/** A post with one shoulder, an edge of it on the axis. */
const STEPPED = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 6],
  [0, 6]
] as const;

/** The two flat ends of the 60° post: sectors with a corner on the axis. */
const WIDE_END = 107921359;
const NARROW_END = 3200490781;

function savedProject() {
  const sketched = addSketchFeature(
    createProjectDocument('Saved post', user, 'mm'),
    {
      name: 'Profile',
      plane: 'XZ',
      offset: 0,
      objects: STEPPED.map(([x1, y1], index) => {
        const [x2, y2] = STEPPED[(index + 1) % STEPPED.length]!;
        return { objectKind: 'line' as const, x1, y1, x2, y2 };
      })
    }
  );
  const revolved = revolveSketch(sketched.document, {
    name: 'Post',
    sketchId: sketched.sketchId,
    axis: 'vertical',
    angleDeg: 60,
    profile: {
      all: true,
      sourceEntityIds: [
        ...findSketch(sketched.document, sketched.sketchId)!.objectIds
      ]
    }
  });
  const thickened = thickenFace(revolved.document, {
    name: 'Pad',
    targetBodyId: revolved.bodyId,
    faceHash: WIDE_END,
    thickness: 0.3
  });
  const drilled = holeBody(thickened.document, {
    name: 'Hole',
    targetBodyId: revolved.bodyId,
    faceHash: NARROW_END,
    style: 'simple',
    diameter: 0.4,
    depthMode: 'blind',
    depth: 0.7,
    position: { u: 0.7, v: 0.4 }
  });
  const file = JSON.stringify({
    ...drilled.document,
    schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION - 1
  });
  return {
    document: normalizeDocument(
      assertStorableDocument(JSON.parse(file) as ProjectDocument)
    ),
    post: revolved.bodyId,
    pad: thickened.bodyId,
    drilled: drilled.bodyId
  };
}

const revolveOf = (document: ProjectDocument) =>
  listFeaturesInOrder(document).find(
    (feature) => feature.featureKind === 'revolve'
  )!;

describe('a revolve saved before axis corner layouts were recorded', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  afterAll(() => {
    adapter.dispose();
  });

  /** What later features and measurements find the project's bodies by. */
  async function stateOf(
    document: ProjectDocument,
    bodyIds: readonly BodyId[]
  ) {
    const derived = await adapter.syncDocument(document);
    // A cold build on a kernel of its own, for the vertices themselves.
    const kernel = new RemusKernel();
    try {
      const { shapes } = buildDocumentHistory(kernel, document);
      return {
        warnings: derived.warnings,
        bodies: bodyIds.map((bodyId) => {
          const body = derived.bodyRepresentations[bodyId];
          return {
            volume: Number(body?.volume.toFixed(9)),
            faces: body?.topology?.faces.map((face) => face.hash),
            edges: body?.topology?.edges
              .map((edge) => edge.hash)
              .sort((a, b) => a - b),
            vertices: shapes
              .get(bodyId)
              ?.solids.flatMap((solid) =>
                Array.from(kernel.getSolidVertices(solid), (vertex) =>
                  Array.from(
                    kernel.getVertexPosition(vertex),
                    (value) => Number(value.toFixed(6)) || 0
                  ).join(' ')
                ).sort()
              )
          };
        })
      };
    } finally {
      kernel.free();
    }
  }

  /** A row as the app stored it for the area of the wide end. */
  function savedArea(bodyId: BodyId): Measurement {
    return {
      id: 'saved-area',
      kind: 'face-area',
      label: 'Wide end',
      targets: [
        {
          bodyId,
          bodyName: 'Post Body',
          kind: 'face',
          topologyId: `face:${WIDE_END}`,
          hash: WIDE_END,
          label: 'Post Body · Face',
          point: { x: 0, y: 0, z: 0 },
          semantic: 'face-center',
          quality: 'tessellated'
        }
      ],
      result: { value: 18.84955592153876, dimension: 'area' },
      quality: 'exact-kernel',
      status: 'current',
      sourceRevision: 1,
      sourceUnit: 'mm',
      visible: true
    };
  }

  const POST_60 = {
    volume: 70.685834706,
    faces: [
      3363742490, 1686035271, 3200490781, 1331698201, 2771740191, 1512710395,
      107921359, 3227939284
    ],
    edges: [
      267433739, 331452666, 656953454, 675030118, 681168464, 799763040,
      799763040, 1124415604, 1310095680, 1399599375, 1556736794, 1984948653,
      2528929376, 2769569804, 2897234733, 3387556962, 3567852288, 3702510135
    ],
    // Two at each end of the axis, one per ring.
    vertices: [
      '0 0 -6',
      '0 0 -6',
      '0 0 0',
      '0 0 0',
      '1.5 -2.598076 -3',
      '1.5 -2.598076 -6',
      '3 -5.196152 -3',
      '3 -5.196152 0',
      '3 0 -3',
      '3 0 -6',
      '6 0 -3',
      '6 0 0'
    ]
  };
  const PAD = {
    volume: 5.654866776,
    faces: [
      107921359, 1567637031, 1322707791, 2123745072, 1331532185, 2655928915
    ],
    edges: [
      331452666, 515220709, 515220709, 1110424346, 1240160613, 1399599375,
      1556736794, 1901366249, 2179525060, 2528929376, 3201334359, 4074608995
    ],
    vertices: [
      '0 0 0',
      '0 0 0',
      '0 0 0.3',
      '0 0 0.3',
      '3 -5.196152 0',
      '3 -5.196152 0.3',
      '6 0 0',
      '6 0 0.3'
    ]
  };
  const DRILLED = {
    volume: 70.655835524,
    faces: [
      1358904856, 4103910048, 1512710395, 2771740191, 1331698201, 1289622481,
      2014777817, 3227939284, 2687549118
    ],
    edges: [
      23174336, 142989011, 267433739, 398630870, 656953454, 675030118,
      681168464, 707491241, 799763040, 1034138152, 1124415604, 1310095680,
      1380690743, 1399599375, 1556736794, 1966883741, 1984948653, 2156738880,
      2233583222, 2358341035, 2528929376, 2769569804, 2878269040, 3387556962,
      3702510135, 3720774931, 4074294914
    ],
    vertices: [
      '0 0 -6',
      '0 0 0',
      '1.331476 0 -5.3',
      '1.331476 0 -6',
      '1.402722 -0.107785 -5.3',
      '1.402722 -0.107785 -6',
      '1.5 -2.598076 -3',
      '1.5 -2.598076 -6',
      '1.525 -0.149519 -5.3',
      '1.525 -0.149519 -6',
      '1.647278 -0.107785 -5.3',
      '1.647278 -0.107785 -6',
      '1.718524 0 -5.3',
      '1.718524 0 -6',
      '3 -5.196152 -3',
      '3 -5.196152 0',
      '3 0 -3',
      '3 0 -6',
      '6 0 -3',
      '6 0 0'
    ]
  };
  const SAVED = { warnings: [], bodies: [POST_60, PAD, DRILLED] };
  /** The same revolve at 75°, whose faces are other faces. */
  const POST_75 = {
    volume: 88.357293382,
    faces: [
      3363742490, 1686035271, 4244040103, 2929592973, 2725255704, 1507626659,
      256881191, 943494044
    ],
    edges: [
      73354922, 120199066, 226498812, 331452666, 459612707, 681168464,
      799763040, 799763040, 1124415604, 1556736794, 2104359333, 2306519425,
      2846815169, 2897234733, 3457512500, 3567852288, 3702510135, 4110139407
    ],
    vertices: [
      '0 0 -6',
      '0 0 -6',
      '0 0 0',
      '0 0 0',
      '0.776457 -2.897777 -3',
      '0.776457 -2.897777 -6',
      '1.552914 -5.795555 -3',
      '1.552914 -5.795555 0',
      '3 0 -3',
      '3 0 -6',
      '6 0 -3',
      '6 0 0'
    ]
  };

  const turnTo = (document: ProjectDocument, angleDeg: number) =>
    commandFactories.updateFeature({
      featureId: revolveOf(document).featureId,
      data: { angleDeg }
    });

  it('rebuilds with the faces, edges and vertices it was saved with', async () => {
    const { document, post, pad, drilled } = savedProject();
    expect(revolveOf(document).data).not.toHaveProperty('axisCorners');
    expect(await stateOf(document, [post, pad, drilled])).toEqual(SAVED);
  });

  it('keeps a saved area on the same face', async () => {
    const { document, post } = savedProject();
    const derived = await adapter.syncDocument(document);
    const [row] = refreshMeasurements(
      [savedArea(post)],
      [derived.bodyRepresentations[post]!],
      2
    );
    expect(row).toMatchObject({
      status: 'current',
      targets: [{ hash: WIDE_END }]
    });
    expect(row!.result.value).toBeCloseTo(18.84955592153876, 9);
  });

  it('keeps them after an edit elsewhere, saved again', async () => {
    const { document, post, pad, drilled } = savedProject();
    const edited = addPrimitiveFeature(document, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 5 }
    });
    const reopened = normalizeDocument(
      JSON.parse(JSON.stringify(edited)) as ProjectDocument
    );
    expect(revolveOf(reopened).data).not.toHaveProperty('axisCorners');
    expect(await stateOf(reopened, [post, pad, drilled])).toEqual(SAVED);
  });

  it('keeps the old layout at another angle, and its faces back at the first', async () => {
    const { document, post, pad, drilled } = savedProject();
    const manager = new CommandManager(document);
    manager.execute(turnTo(manager.document, 75));
    expect(revolveOf(manager.document).data).not.toHaveProperty('axisCorners');
    expect((await stateOf(manager.document, [post])).bodies).toEqual([POST_75]);
    manager.undo();
    expect(await stateOf(manager.document, [post, pad, drilled])).toEqual(
      SAVED
    );
    manager.redo();
    expect((await stateOf(manager.document, [post])).bodies).toEqual([POST_75]);
    manager.execute(turnTo(manager.document, 60));
    expect(await stateOf(manager.document, [post, pad, drilled])).toEqual(
      SAVED
    );
  });

  it('gives a full turn saved before the old layout when it is cut to a part', async () => {
    const { document, post } = savedProject();
    const full = structuredClone(document);
    const { data } = revolveOf(full);
    if (data.featureKind !== 'revolve') throw new Error('Expected a revolve.');
    delete data.angleDeg;
    const part = turnTo(full, 75).apply(full);
    expect((await stateOf(part, [post])).bodies).toEqual([POST_75]);
  });

  it('keeps them in a duplicate of the project', async () => {
    const { document, post, pad, drilled } = savedProject();
    const copy = duplicateProjectDocument(document, 'Saved post copy', user);
    expect(revolveOf(copy).data).not.toHaveProperty('axisCorners');
    expect(await stateOf(copy, [post, pad, drilled])).toEqual(SAVED);
  });
});
