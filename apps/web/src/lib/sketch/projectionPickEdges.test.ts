import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  findSketch,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { frameForPlaneRef } from '@openzcad/geometry';
import {
  edgeTopologyWitnessHash,
  toBodyId,
  toUserId,
  type BodyRepresentation,
  type EdgeTopology,
  type EdgeTopologyReferenceV5,
  type FeatureId,
  type ProjectDocument,
  type SketchNode,
  type TopologySelection
} from '@openzcad/shared';
import {
  projectionFromPick,
  projectionFromPickWithLineage
} from './projection';
import {
  projectionPickAccepted,
  projectionPickEdges,
  projectionPickProjects,
  projectionRepickAccepts
} from './projectionPickEdges';

/**
 * I01: the Project hover and the Project commit read a pick through one
 * rule, so the hover accepts exactly the picks the click would. Synthetic
 * block topology; the commit is `projectionFromPick`.
 */

const plane = { type: 'canonical', plane: 'XY', offset: 0 } as const;
const basis = frameForPlaneRef(plane, (value) => Number(value));
const bodyId = toBodyId('body_block');

function reference(name: string): EdgeTopologyReferenceV5 {
  const result: EdgeTopologyReferenceV5 = {
    kind: 'edge',
    producingFeatureId: 'feat_block' as FeatureId,
    lineageName: name,
    currentHash: 0,
    witnessVersion: 1,
    witness: {
      curveType: 'LINE',
      length: 1,
      closed: false,
      endpoints: [
        [0, 0, 0],
        [1, 0, 0]
      ],
      midpoint: [0, 0, 0]
    }
  };
  result.currentHash = edgeTopologyWitnessHash(result.witness);
  return result;
}

const line = (
  id: string,
  hash: number,
  from: [number, number, number],
  to: [number, number, number],
  faces: number[],
  extra: Partial<EdgeTopology> = {}
): EdgeTopology => ({
  topologyId: id,
  hash,
  reference: reference(`edge.${id}`),
  curve: { type: 'LINE' },
  adjacentFaceHashes: faces,
  points: [...from, ...to],
  ...extra
});

const TOP = 50;
/** A 4 × 3 top face (hash 50), an edge off it, a riser and a seam. */
const EDGES: EdgeTopology[] = [
  line('a', 1, [0, 0, 5], [4, 0, 5], [TOP, 60]),
  line('b', 2, [4, 0, 5], [4, 3, 5], [TOP, 61]),
  line('c', 3, [4, 3, 5], [0, 3, 5], [TOP, 62]),
  line('d', 4, [0, 3, 5], [0, 0, 5], [TOP, 63]),
  // Off the top face: a bottom edge.
  line('f', 6, [0, 0, 0], [4, 0, 0], [60, 70]),
  // Seen end-on from the XY plane: projects to a point.
  line('riser', 5, [0, 0, 0], [0, 0, 5], [60, 63]),
  line('seam', 7, [2, 0, 5], [2, 3, 5], [TOP], { displayRole: 'seam' })
];

function modelDocument(edges: EdgeTopology[] = EDGES): ProjectDocument {
  const base = addPrimitiveFeature(
    createProjectDocument('Hover', toUserId('user_hover')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 3, depth: 5 }
    }
  );
  const producer = listFeaturesInOrder(base).at(-1)!.featureId;
  return {
    ...base,
    derived: {
      ...base.derived,
      bodyRepresentations: {
        [bodyId]: {
          bodyId,
          name: 'Block',
          topology: {
            faces: [],
            edges: edges.map((edge) =>
              edge.reference
                ? {
                    ...edge,
                    reference: {
                      ...edge.reference,
                      producingFeatureId: producer
                    }
                  }
                : edge
            )
          }
        } as unknown as BodyRepresentation
      }
    }
  };
}

const edge = (topologyId: string): TopologySelection => {
  const found = EDGES.find((entry) => entry.topologyId === topologyId)!;
  return { bodyId, kind: 'edge', topologyId, hash: found.hash };
};
const topFace: TopologySelection = {
  bodyId,
  kind: 'face',
  topologyId: 'top',
  hash: TOP
};

/** A sketch holding a linked projection of each named edge, in order. */
function sketchFollowing(document: ProjectDocument, ids: string[]) {
  const objects = ids.flatMap(
    (id) =>
      projectionFromPick({
        document,
        sketch: null,
        selection: edge(id),
        basis,
        mode: 'linked',
        construction: false
      }).objects
  );
  const sketched = addSketchFeature(document, {
    name: 'S',
    planeRef: plane,
    objects
  });
  const sketch = findSketch(sketched.document, sketched.sketchId)!;
  return {
    // The exact build reached the sketch with the block there, as it
    // publishes in `sketchProjectionBodies`.
    document: {
      ...sketched.document,
      derived: {
        ...sketched.document.derived,
        sketchProjectionBodies: { [sketch.sketchId]: [bodyId] }
      }
    },
    sketch,
    objectFor: (id: string) => sketch.objectIds[ids.indexOf(id)]!
  };
}

/** What the re-pick commit decides: one object of the object's kind. */
function repickCommits(input: {
  document: ProjectDocument;
  sketch: SketchNode;
  selection: TopologySelection;
  repairing: string;
}): boolean {
  try {
    const { objects } = projectionFromPick({
      ...input,
      basis,
      mode: 'linked',
      construction: false
    });
    return objects.length === 1 && objects[0]!.objectKind === 'line';
  } catch {
    return false;
  }
}

describe('projectionPickEdges', () => {
  it('names one edge, or a face boundary without its seams', () => {
    const ids = (selection: TopologySelection) =>
      projectionPickEdges(EDGES, selection).map((entry) => entry.topologyId);
    expect(ids(edge('b'))).toEqual(['b']);
    expect(ids(topFace)).toEqual(['a', 'b', 'c', 'd']);
    expect(ids({ bodyId, kind: 'edge', topologyId: 'gone' })).toEqual([]);
    expect(ids({ bodyId, kind: 'body' })).toEqual([]);
  });
});

describe('projectionPickProjects', () => {
  const document = modelDocument();
  const projects = (
    selection: TopologySelection,
    mode: 'linked' | 'unlinked' = 'linked',
    sketch: SketchNode | null = null,
    on: ProjectDocument = document
  ) =>
    projectionPickProjects({
      document: on,
      sketch,
      selection,
      basis,
      mode
    });

  it('takes an edge or face that shows on the plane', () => {
    expect(projects(edge('a'))).toBe(true);
    expect(projects(topFace)).toBe(true);
  });

  it('refuses an edge seen end-on, which projects to a point', () => {
    expect(projects(edge('riser'))).toBe(false);
    expect(projects(edge('riser'), 'unlinked')).toBe(false);
  });

  it('refuses a linked pick the sketch already follows, as the click does', () => {
    const { document: on, sketch } = sketchFollowing(document, ['a']);
    expect(projects(edge('a'), 'linked', sketch, on)).toBe(false);
    expect(() =>
      projectionFromPick({
        document: on,
        sketch,
        selection: edge('a'),
        basis,
        mode: 'linked',
        construction: false
      })
    ).toThrow(/already projected linked/);
    // A copy is not a link: unlinked still takes it, and the face still
    // has three edges to add.
    expect(projects(edge('a'), 'unlinked', sketch, on)).toBe(true);
    expect(projects(topFace, 'linked', sketch, on)).toBe(true);
  });

  it('refuses a linked edge without a verified identity, as the click does', () => {
    const unverified = modelDocument(
      EDGES.map((entry) =>
        entry.topologyId === 'a' ? { ...entry, reference: undefined } : entry
      )
    );
    const input = {
      document: unverified,
      sketch: null,
      selection: edge('a'),
      basis,
      mode: 'linked' as const
    };
    expect(projectionPickProjects(input)).toBe(false);
    expect(() => projectionFromPick({ ...input, construction: false })).toThrow(
      /no verified identity/
    );
    // A copy needs no identity; the face still has three edges to link.
    expect(projectionPickProjects({ ...input, mode: 'unlinked' })).toBe(true);
    expect(projectionPickProjects({ ...input, selection: topFace })).toBe(true);
  });
});

describe('projectionPickAccepted', () => {
  const verified = modelDocument();
  /** The same model before the build published edge a's identity. */
  const unverified = withEdges(verified, (entry) =>
    entry.topologyId === 'a' ? { ...entry, reference: undefined } : entry
  );
  const picks = [topFace, ...EDGES.map((entry) => edge(entry.topologyId))];

  function withEdges(
    document: ProjectDocument,
    map: (edge: EdgeTopology) => EdgeTopology
  ): ProjectDocument {
    const body = document.derived.bodyRepresentations[bodyId]!;
    return {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [bodyId]: {
            ...body,
            topology: {
              ...body.topology!,
              edges: body.topology!.edges.map(map)
            }
          }
        }
      }
    };
  }

  /**
   * What the Project click commits, through its own path: when an edge has
   * no identity it rebuilds for identities first (`acquired` is what that
   * build publishes, or null when it publishes nothing new), then decides.
   */
  async function clickCommits(input: {
    selection: TopologySelection;
    mode: 'linked' | 'unlinked';
    document: ProjectDocument;
    sketch: SketchNode | null;
    acquired: ProjectDocument | null;
    repairing?: string;
  }): Promise<boolean> {
    const { acquired, ...pick } = input;
    try {
      const result = await projectionFromPickWithLineage(
        { ...pick, basis, construction: false },
        {
          rebuildWithLineage: async () =>
            acquired
              ? { ...pick.document, derived: acquired.derived }
              : pick.document,
          cancelled: () => false
        }
      );
      if (!result) return false;
      return pick.repairing
        ? result.objects.length === 1 &&
            result.objects[0]!.objectKind === 'line'
        : result.objects.length > 0;
    } catch {
      return false;
    }
  }

  it('refuses the hover a linked edge the build never gave an identity', async () => {
    // The hover used to assume the click would acquire one, so it lit an
    // edge the click then refused.
    const rule = {
      document: unverified,
      sketch: null,
      basis,
      mode: 'linked' as const
    };
    expect(projectionPickAccepted(rule, edge('a'))).toBe(false);
    expect(
      await clickCommits({
        selection: edge('a'),
        mode: 'linked',
        document: unverified,
        sketch: null,
        acquired: null
      })
    ).toBe(false);
    expect(
      projectionPickAccepted({ ...rule, mode: 'unlinked' }, edge('a'))
    ).toBe(true);
  });

  it('does not take a re-pick whose outcome waits on an identity', async () => {
    // b and c are followed; the object being repaired follows f. The top
    // face then adds d, and a once its identity is published: two edges,
    // which a re-pick refuses. Counting only d lit a face the click, after
    // rebuilding for identities, refused.
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(unverified, ['b', 'c', 'f']);
    const repairing = objectFor('f');
    expect(
      projectionPickAccepted(
        {
          document: on,
          sketch,
          basis,
          mode: 'linked',
          repair: { objectId: repairing, objectKind: 'line' }
        },
        topFace
      )
    ).toBe(false);
    expect(
      await clickCommits({
        selection: topFace,
        mode: 'linked',
        document: on,
        sketch,
        acquired: verified,
        repairing
      })
    ).toBe(false);
  });

  it('lights only picks the click commits, whatever the identity rebuild publishes', async () => {
    for (const base of [verified, unverified]) {
      const following = sketchFollowing(base, ['b', 'c', 'f']);
      for (const [document, sketch] of [
        [base, null],
        [following.document, following.sketch]
      ] as const) {
        for (const selection of picks) {
          const label = `${base === verified ? 'verified' : 'pending'} ${sketch ? 'sketch' : 'new'} ${selection.topologyId}`;
          const repairs = sketch
            ? [undefined, following.objectFor('f'), following.objectFor('b')]
            : [undefined];
          for (const mode of ['linked', 'unlinked'] as const) {
            for (const repairing of mode === 'linked' ? repairs : [undefined]) {
              const accepted = projectionPickAccepted(
                {
                  document,
                  sketch,
                  basis,
                  mode,
                  repair: repairing
                    ? { objectId: repairing, objectKind: 'line' }
                    : null
                },
                selection
              );
              const commits = await Promise.all(
                [verified, null].map((acquired) =>
                  clickCommits({
                    selection,
                    mode,
                    document,
                    sketch,
                    acquired,
                    ...(repairing ? { repairing } : {})
                  })
                )
              );
              const where = `${label} ${mode} ${repairing ?? ''}`;
              // Lit only when the click commits in every outcome of its
              // identity rebuild; with every identity already published
              // the rebuild changes nothing, and the two agree exactly.
              if (accepted) expect(commits, where).toEqual([true, true]);
              if (base === verified || mode === 'unlinked') {
                expect(accepted, where).toBe(commits[0]);
              }
            }
          }
        }
      }
    }
  });

  it('refuses a linked source a feature after the sketch made', () => {
    // The sketch sits before Later; edge b and the top face's b now come
    // from Later, which the exact build cannot re-find at the sketch.
    const { document: sketched, sketch } = sketchFollowing(verified, ['f']);
    const withLater = addPrimitiveFeature(sketched, {
      name: 'Later',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    const later = listFeaturesInOrder(withLater).at(-1)!.featureId;
    const document = withEdges(withLater, (entry) =>
      entry.topologyId === 'b'
        ? {
            ...entry,
            reference: { ...entry.reference!, producingFeatureId: later }
          }
        : entry
    );
    const accepts = (
      selection: TopologySelection,
      mode: 'linked' | 'unlinked',
      on: SketchNode | null = sketch,
      repair: string | null = null
    ) =>
      projectionPickAccepted(
        {
          document,
          sketch: on,
          basis,
          mode,
          repair: repair ? { objectId: repair, objectKind: 'line' } : null
        },
        selection
      );
    expect(accepts(edge('a'), 'linked')).toBe(true);
    expect(accepts(edge('b'), 'linked')).toBe(false);
    expect(accepts(topFace, 'linked')).toBe(false);
    expect(
      accepts(edge('b'), 'linked', sketch, sketch.objectIds[0] ?? null)
    ).toBe(false);
    // A copy keeps no link, and a new sketch goes after every feature.
    expect(accepts(edge('b'), 'unlinked')).toBe(true);
    expect(accepts(edge('b'), 'linked', null)).toBe(true);
  });

  it('refuses a linked pick the build cannot follow at the sketch', () => {
    const { document, sketch } = sketchFollowing(verified, ['f']);
    const accepts = (
      on: ProjectDocument,
      mode: 'linked' | 'unlinked' = 'linked'
    ) =>
      projectionPickAccepted({ document: on, sketch, basis, mode }, edge('a'));
    expect(accepts(document)).toBe(true);
    // The block is not a body at the sketch's place: a later feature makes
    // or passes it through (a suppressed boolean replacing an earlier body
    // keeps that body's edges and lineage under its own result id).
    const elsewhere = {
      ...document,
      derived: {
        ...document.derived,
        sketchProjectionBodies: {
          [sketch.sketchId]: [toBodyId('body_earlier')]
        }
      }
    };
    expect(accepts(elsewhere)).toBe(false);
    expect(accepts(elsewhere, 'unlinked')).toBe(true);
    // The build did not reach the sketch: rolled back, suppressed, paused
    // or failed. Nothing linked can be confirmed there.
    const unbuilt = {
      ...document,
      derived: { ...document.derived, sketchProjectionBodies: {} }
    };
    expect(accepts(unbuilt)).toBe(false);
    expect(
      projectionPickAccepted(
        {
          document: unbuilt,
          sketch,
          basis,
          mode: 'linked',
          repair: { objectId: sketch.objectIds[0]!, objectKind: 'line' }
        },
        edge('a')
      )
    ).toBe(false);
    expect(accepts(unbuilt, 'unlinked')).toBe(true);
  });

  it('takes nothing for a re-pick whose object is gone', () => {
    const { document: on, sketch } = sketchFollowing(verified, ['f']);
    expect(
      projectionPickAccepted(
        {
          document: on,
          sketch,
          basis,
          mode: 'linked',
          repair: { objectId: 'gone', objectKind: null }
        },
        edge('d')
      )
    ).toBe(false);
  });
});

describe('projectionRepickAccepts', () => {
  const document = modelDocument();

  it('takes a face whose other boundary edges the sketch already follows', () => {
    // a, b and d are projected linked; the object being repaired follows
    // f, off the face. The face's commit adds only c, so it is accepted.
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(document, ['a', 'b', 'd', 'f']);
    const input = {
      document: on,
      sketch,
      selection: topFace,
      repairing: objectFor('f')
    };
    expect(repickCommits(input)).toBe(true);
    expect(
      projectionRepickAccepts({ ...input, basis, objectKind: 'line' })
    ).toBe(true);
  });

  it('refuses a face with several edges still to add', () => {
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(document, ['f']);
    const input = {
      document: on,
      sketch,
      selection: topFace,
      repairing: objectFor('f')
    };
    expect(repickCommits(input)).toBe(false);
    expect(
      projectionRepickAccepts({ ...input, basis, objectKind: 'line' })
    ).toBe(false);
  });

  it('refuses an edge another object already follows', () => {
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(document, ['a', 'b']);
    const accepts = (selection: TopologySelection, repairing: string) =>
      projectionRepickAccepts({
        document: on,
        sketch,
        selection,
        basis,
        repairing,
        objectKind: 'line'
      });
    // B onto A's edge would leave two lines following one edge.
    expect(accepts(edge('a'), objectFor('b'))).toBe(false);
    // A onto its own edge, or B onto a fresh one, is the repair itself.
    expect(accepts(edge('a'), objectFor('a'))).toBe(true);
    expect(accepts(edge('d'), objectFor('b'))).toBe(true);
  });

  it('refuses a curve of another kind or an edge seen end-on', () => {
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(document, ['a']);
    const accepts = (
      selection: TopologySelection,
      objectKind: 'line' | 'circle'
    ) =>
      projectionRepickAccepts({
        document: on,
        sketch,
        selection,
        basis,
        repairing: objectFor('a'),
        objectKind
      });
    expect(accepts(edge('d'), 'circle')).toBe(false);
    expect(accepts(edge('riser'), 'line')).toBe(false);
  });

  it('agrees with the re-pick commit on every pick', () => {
    const {
      document: on,
      sketch,
      objectFor
    } = sketchFollowing(document, ['a', 'b', 'f']);
    const picks = [topFace, ...EDGES.map((entry) => edge(entry.topologyId))];
    for (const repaired of ['a', 'b', 'f']) {
      for (const selection of picks) {
        const input = {
          document: on,
          sketch,
          selection,
          repairing: objectFor(repaired)
        };
        expect(
          projectionRepickAccepts({ ...input, basis, objectKind: 'line' }),
          `${repaired} → ${selection.topologyId}`
        ).toBe(repickCommits(input));
      }
    }
  });
});
