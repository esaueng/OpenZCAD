import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder,
  patternBody,
  reservedDocumentIdentifierError
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type FaceTopology,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  committedEditBodySelection,
  ghostBodiesFor,
  historyFeatureFocus,
  selectionAfterCommittedEdit
} from './historyFocus';

function body(
  bodyId: BodyId,
  consumed: boolean,
  faces: Pick<FaceTopology, 'topologyId' | 'hash' | 'reference'>[] = []
): BodyRepresentation {
  return {
    bodyId,
    name: bodyId,
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2])
    },
    faceCount: faces.length,
    color: '#888',
    exportableStep: true,
    consumed,
    volume: 1,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    topology: {
      faces: faces.map((face) => ({
        ...face,
        triangleStart: 0,
        triangleCount: 1
      })),
      edges: []
    }
  } as unknown as BodyRepresentation;
}

/**
 * A face as the kernel names it on a finished part: produced by the LAST
 * boolean, with the operand path back to its origin in the lineage name.
 */
function faceFrom(
  featureId: FeatureId,
  topologyId: string,
  hash: number,
  lineageName: string
) {
  return {
    topologyId,
    hash,
    reference: {
      kind: 'face' as const,
      producingFeatureId: featureId,
      lineageName,
      currentHash: hash,
      witnessVersion: 1 as const,
      witness: {} as never
    }
  };
}

/** Base and Boss boxes unioned into a Bracket, with hand-made projections. */
function bracket(bossFacesSurvive: boolean) {
  let doc = createProjectDocument('Focus', toUserId('user_test'));
  doc = addPrimitiveFeature(doc, {
    name: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 20, depth: 5 }
  });
  doc = addPrimitiveFeature(doc, {
    name: 'Boss',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  const [baseId, bossId] = doc.bodyOrder as [BodyId, BodyId];
  const union = booleanBodies(doc, {
    name: 'Bracket',
    operation: 'union',
    targetBodyIds: [baseId, bossId]
  });
  doc = union.document;
  const [base, boss, bracketFeature] = listFeaturesInOrder(doc);
  const representations: ProjectDocument['derived']['bodyRepresentations'] = {
    [baseId]: body(baseId, true),
    [bossId]: body(bossId, true),
    [union.bodyId]: body(union.bodyId, false, [
      faceFrom(
        bracketFeature!.featureId,
        'base-top',
        1,
        'boolean.face.operand.0.primitive.box.face.z-max'
      ),
      ...(bossFacesSurvive
        ? [
            faceFrom(
              bracketFeature!.featureId,
              'boss-top',
              2,
              'boolean.face.operand.1.primitive.box.face.z-max'
            ),
            faceFrom(
              bracketFeature!.featureId,
              'boss-side',
              3,
              'boolean.face.operand.1.primitive.box.face.x-min'
            )
          ]
        : []),
      faceFrom(bracketFeature!.featureId, 'seam', 4, 'boolean.face.seam')
    ])
  };
  doc = {
    ...doc,
    derived: { ...doc.derived, bodyRepresentations: representations }
  };
  const visible = (id: BodyId) =>
    Boolean(representations[id] && !representations[id].consumed);
  return {
    doc,
    base: base!,
    boss: boss!,
    bracket: bracketFeature!,
    visible,
    bracketBodyId: union.bodyId
  };
}

describe('historyFeatureFocus', () => {
  it('selects the body of a feature still on screen', () => {
    const { doc, bracket: feature, visible, bracketBodyId } = bracket(true);
    expect(historyFeatureFocus(doc, feature, visible)).toEqual({
      kind: 'bodies',
      bodyIds: [bracketBodyId]
    });
  });

  it('lights only the faces a consumed feature made on the final part', () => {
    const { doc, boss, visible, bracketBodyId } = bracket(true);
    const focus = historyFeatureFocus(doc, boss, visible);
    expect(focus.kind).toBe('focus');
    if (focus.kind !== 'focus') return;
    expect(focus.faces.map((face) => face.topologyId)).toEqual([
      'boss-top',
      'boss-side'
    ]);
    expect(focus.faces.every((face) => face.bodyId === bracketBodyId)).toBe(
      true
    );
    expect(focus.ghostBodyIds).toEqual([]);
    expect(ghostBodiesFor(doc, focus)).toEqual([]);
  });

  it('ghosts the consumed body when none of its faces survived', () => {
    const { doc, boss, visible } = bracket(false);
    const focus = historyFeatureFocus(doc, boss, visible);
    expect(focus).toEqual({
      kind: 'focus',
      faces: [],
      ghostBodyIds: [doc.bodyOrder[1]]
    });
    expect(ghostBodiesFor(doc, focus).map((ghost) => ghost.bodyId)).toEqual([
      doc.bodyOrder[1]
    ]);
  });

  it('falls back to the downstream bodies when there is nothing to show', () => {
    const { doc, boss, visible, bracketBodyId } = bracket(false);
    const bossBody = doc.bodyOrder[1] as BodyId;
    const stripped = {
      ...doc,
      derived: {
        ...doc.derived,
        bodyRepresentations: {
          ...doc.derived.bodyRepresentations,
          [bossBody]: {
            ...doc.derived.bodyRepresentations[bossBody]!,
            mesh: {
              kind: 'mesh' as const,
              vertices: new Float32Array(),
              indices: new Uint32Array()
            }
          }
        }
      }
    };
    expect(historyFeatureFocus(stripped, boss, visible)).toEqual({
      kind: 'bodies',
      bodyIds: [bracketBodyId]
    });
  });
});

describe('historyFeatureFocus on a forged lineage name', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'treats the head "%s" as unknown instead of an inherited member',
    (head) => {
      const {
        doc,
        boss,
        bracket: feature,
        visible,
        bracketBodyId: bodyId
      } = bracket(true);
      const forged = body(bodyId, false, [
        faceFrom(
          feature.featureId,
          'forged',
          9,
          `boolean.face.operand.1.${head}.face`
        )
      ]);
      const document = {
        ...doc,
        derived: {
          ...doc.derived,
          bodyRepresentations: {
            ...doc.derived.bodyRepresentations,
            [bodyId]: forged
          }
        }
      };
      // Lineage names are text, so the admission guard lets this through.
      expect(
        reservedDocumentIdentifierError(
          JSON.parse(JSON.stringify(document)) as object
        )
      ).toBeNull();
      const focus = historyFeatureFocus(document, boss, visible);
      // An unknown head stops at the feature reached: the Boss made it.
      expect(focus).toMatchObject({ kind: 'focus' });
      if (focus.kind !== 'focus') return;
      expect(focus.faces.map((face) => face.topologyId)).toEqual(['forged']);
    }
  );
});

/** A plate and the fillet on two of its edges, with hand-made projections. */
function filletedPlate(options: { lineage: boolean }) {
  let doc = createProjectDocument('Fillet focus', toUserId('user_test'));
  doc = addPrimitiveFeature(doc, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 20, depth: 5 }
  });
  const plateId = doc.bodyOrder[0] as BodyId;
  const fillet = filletEdges(doc, {
    name: 'Edge break',
    targetBodyId: plateId,
    edgeHashes: [11, 12],
    size: 1
  });
  doc = fillet.document;
  const [plate, filletFeature] = listFeaturesInOrder(doc);
  const blend = (topologyId: string, hash: number) => ({
    ...(options.lineage
      ? faceFrom(
          filletFeature!.featureId,
          topologyId,
          hash,
          `modifier.fillet.face.band-between.${topologyId}`
        )
      : { topologyId, hash }),
    geometry: { featureType: 'blend' as const }
  });
  const representations: ProjectDocument['derived']['bodyRepresentations'] = {
    [plateId]: body(plateId, true, [
      { topologyId: 'top', hash: 1 },
      { topologyId: 'side', hash: 2 }
    ]),
    [fillet.bodyId]: body(fillet.bodyId, false, [
      // Carried through: the fillet republishes it, and it is not a blend.
      faceFrom(filletFeature!.featureId, 'top', 1, 'primitive.box.face.z-max'),
      { topologyId: 'side-trimmed', hash: 3 },
      blend('blend-a', 21),
      blend('blend-b', 22)
    ])
  };
  doc = {
    ...doc,
    derived: { ...doc.derived, bodyRepresentations: representations }
  };
  const visible = (id: BodyId) =>
    Boolean(representations[id] && !representations[id].consumed);
  return {
    doc,
    plate: plate!,
    fillet: filletFeature!,
    visible,
    resultBodyId: fillet.bodyId
  };
}

describe('historyFeatureFocus on a fillet', () => {
  it('lights the blend faces it made instead of tinting the whole body', () => {
    // F30: an opened fillet used to select its result body, so the whole
    // part tinted and nothing on it said which edges were filleted.
    for (const lineage of [true, false]) {
      const { doc, fillet, visible, resultBodyId } = filletedPlate({
        lineage
      });
      const focus = historyFeatureFocus(doc, fillet, visible);
      expect(focus.kind).toBe('focus');
      if (focus.kind !== 'focus') return;
      expect(focus.faces.map((face) => face.topologyId)).toEqual([
        'blend-a',
        'blend-b'
      ]);
      expect(focus.faces.every((face) => face.bodyId === resultBodyId)).toBe(
        true
      );
      expect(focus.ghostBodyIds).toEqual([]);
    }
  });

  it('keeps an earlier blend the fillet only carried through unlit', () => {
    const { doc, fillet, visible, resultBodyId } = filletedPlate({
      lineage: true
    });
    const plateId = doc.bodyOrder[0] as BodyId;
    const representations = doc.derived.bodyRepresentations;
    const earlier = representations[resultBodyId]!.topology!.faces.find(
      (face) => face.topologyId === 'blend-b'
    )!;
    const withEarlierBlend = {
      ...doc,
      derived: {
        ...doc.derived,
        bodyRepresentations: {
          ...representations,
          [plateId]: {
            ...representations[plateId]!,
            topology: {
              ...representations[plateId]!.topology!,
              faces: [...representations[plateId]!.topology!.faces, earlier]
            }
          }
        }
      }
    };
    const focus = historyFeatureFocus(withEarlierBlend, fillet, visible);
    expect(
      focus.kind === 'focus' && focus.faces.map((face) => face.topologyId)
    ).toEqual(['blend-a']);
  });

  it('still selects the body of a feature that is not a blend', () => {
    const { doc, plate } = filletedPlate({ lineage: true });
    const plateId = doc.bodyOrder[0] as BodyId;
    expect(historyFeatureFocus(doc, plate, (id) => id === plateId)).toEqual({
      kind: 'bodies',
      bodyIds: [plateId]
    });
  });
});

/** A ring patterned along a row, its seed consumed by the pattern. */
function patternedRing() {
  let doc = createProjectDocument('Rings', toUserId('user_test'));
  doc = addPrimitiveFeature(doc, {
    name: 'Ring',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  const seedId = doc.bodyOrder[0] as BodyId;
  const pattern = patternBody(doc, {
    name: 'Row',
    targetBodyId: seedId,
    patternKind: 'linear',
    count: 7,
    axis: 'x',
    spacing: 17.5
  });
  doc = pattern.document;
  const representations: ProjectDocument['derived']['bodyRepresentations'] = {
    [seedId]: body(seedId, true),
    [pattern.bodyId]: body(pattern.bodyId, false)
  };
  doc = {
    ...doc,
    derived: { ...doc.derived, bodyRepresentations: representations }
  };
  const row = listFeaturesInOrder(doc).find(
    (feature) => feature.name === 'Row'
  )!;
  const visible = (id: BodyId) =>
    Boolean(representations[id] && !representations[id].consumed);
  return { doc, seedId, resultId: pattern.bodyId, row, visible };
}

describe('committedEditBodySelection (#2371)', () => {
  it("leaves a pattern edit's consumed seed for the rebuilt result", () => {
    const { doc, seedId, resultId, row, visible } = patternedRing();
    const selected = committedEditBodySelection(doc, row.featureId, visible);
    expect(selected).toEqual([resultId]);
    expect(selected).not.toContain(seedId);
  });

  it('selects nothing when the result is not on screen as the edit lands', () => {
    const { doc, resultId, row, visible } = patternedRing();
    expect(
      committedEditBodySelection(
        doc,
        row.featureId,
        (id) => id !== resultId && visible(id)
      )
    ).toEqual([]);
  });

  it('selects nothing for a feature the model no longer has', () => {
    const { doc, visible } = patternedRing();
    expect(
      committedEditBodySelection(doc, 'feature_gone' as FeatureId, visible)
    ).toEqual([]);
  });

  it("selects a Boolean edit's result rather than its consumed operands", () => {
    const { doc, bracket: feature, visible, bracketBodyId } = bracket(true);
    expect(committedEditBodySelection(doc, feature.featureId, visible)).toEqual(
      [bracketBodyId]
    );
  });
});

describe('selectionAfterCommittedEdit (#2371)', () => {
  const seed = 'body_seed' as BodyId;
  const result = 'body_result' as BodyId;

  it("replaces the command's own picks with the edit's result", () => {
    const picks = [seed];
    expect(selectionAfterCommittedEdit(picks, picks, [result])).toEqual([
      result
    ]);
  });

  it('keeps a selection the user changed while Done validated', () => {
    const picks = [seed];
    const swept = [result];
    expect(selectionAfterCommittedEdit(swept, picks, [])).toBe(swept);
    const cleared: BodyId[] = [];
    expect(selectionAfterCommittedEdit(cleared, picks, [result])).toBe(cleared);
  });

  it('keeps a fresh pick of the same bodies the command had picked', () => {
    const picks = [seed];
    // Box-selected again after an empty sweep: the same body, the user's.
    const picked = [seed];
    expect(selectionAfterCommittedEdit(picked, picks, [result])).toBe(picked);
  });

  it('keeps the selection when no command mirrored its picks', () => {
    const selection = [seed];
    expect(selectionAfterCommittedEdit(selection, null, [result])).toBe(
      selection
    );
  });
});
