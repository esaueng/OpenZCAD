import { afterEach, describe, expect, it } from 'vitest';
import type {
  BodyId,
  FeatureId,
  ModelingPlaneReference,
  ProjectDocument
} from '@openzcad/shared';
import { commandFactories } from '@openzcad/command-system';
import {
  forgetSplitSides,
  splitCommandWithSides,
  knownSplitSides,
  rememberSplitSides,
  splitPiecesFound
} from './splitPieces';
import { buildModelingOperationSubmission } from './modelingOperations';

const BODY = 'body_cube' as BodyId;
const X3: ModelingPlaneReference = {
  origin: { x: 3, y: 0, z: 0 },
  normal: { x: 1, y: 0, z: 0 }
};
const X7: ModelingPlaneReference = {
  origin: { x: 7, y: 0, z: 0 },
  normal: { x: 1, y: 0, z: 0 }
};

afterEach(() => forgetSplitSides());

describe('split pieces (M11, schema v167)', () => {
  it('guesses every cell until a build has said which the body fills', () => {
    expect(knownSplitSides(BODY, X3, [X7])).toEqual(['++', '+-', '-+', '--']);
    rememberSplitSides(BODY, X3, [X7], ['++', '+-', '--']);
    expect(knownSplitSides(BODY, X3, [X7])).toEqual(['++', '+-', '--']);
    // Other tools, or another body, are another Split.
    expect(knownSplitSides(BODY, X7, [X3])).toHaveLength(4);
    expect(knownSplitSides('body_other' as BodyId, X3, [X7])).toHaveLength(4);
  });

  it('reads the pieces a build found from its typed refusal only', () => {
    const featureId = 'feat_split' as FeatureId;
    const derived = {
      featureWarnings: [
        {
          featureId,
          featureName: 'Split',
          message: 'Split now cuts the body into 3 pieces where it made 4.',
          kernelRefusal: {
            family: 'validation',
            category: 'invalid_input',
            code: 'split_pieces_changed',
            pieces: ['++', '+-', '--']
          }
        },
        {
          featureId: 'feat_other' as FeatureId,
          featureName: 'Other',
          message: 'x',
          kernelRefusal: {
            family: 'validation',
            category: 'invalid_input',
            code: 'split_pieces_changed',
            pieces: ['+', '-']
          }
        }
      ]
    } as unknown as ProjectDocument['derived'];
    expect(splitPiecesFound(derived, featureId)).toEqual(['++', '+-', '--']);
    expect(
      splitPiecesFound(
        { featureWarnings: [] } as unknown as ProjectDocument['derived'],
        featureId
      )
    ).toBeNull();
  });

  it('submits the pieces remembered for the same tools', () => {
    rememberSplitSides(BODY, X3, [X7], ['++', '+-', '--']);
    const submission = buildModelingOperationSubmission(
      {
        operation: 'split',
        value: {
          name: 'Split',
          targetBodyId: BODY,
          origin: { x: '3', y: '0', z: '0' },
          normal: { x: '1', y: '0', z: '0' },
          tools: [
            {
              origin: { x: '7', y: '0', z: '0' },
              normal: { x: '1', y: '0', z: '0' }
            }
          ]
        }
      },
      []
    );
    expect(submission).toEqual({
      operation: 'split',
      input: {
        name: 'Split',
        targetBodyId: BODY,
        plane: X3,
        tools: [X7],
        pieceSides: ['++', '+-', '--']
      }
    });
  });

  // Review finding: the rebuild with the found pieces must keep the first
  // build's result body, or the frame is judged against a body it never
  // built and Done never enables.
  it('stores the found pieces again under the same feature and bodies', () => {
    const first = commandFactories.splitBody({
      name: 'Split',
      targetBodyId: BODY,
      plane: X3,
      tools: [X7],
      pieceSides: ['++', '+-', '-+', '--']
    });
    const ids = (first.payload as unknown as { ids: Record<string, unknown> })
      .ids;
    const again = splitCommandWithSides(first, ['++', '+-', '--']);
    const payload = again.payload as {
      pieceSides: string[];
      ids: Record<string, unknown> & { moreBodyIds: string[] };
    };
    expect(again.kind).toBe('feature.split');
    expect(payload.pieceSides).toEqual(['++', '+-', '--']);
    for (const key of ['featureId', 'bodyId', 'secondBodyId']) {
      expect(payload.ids[key]).toBe(ids[key]);
    }
    expect(payload.ids.moreBodyIds).toEqual([(ids.moreBodyIds as string[])[0]]);
  });
});
