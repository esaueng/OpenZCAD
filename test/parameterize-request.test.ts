import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  continuesParameterizeRequest,
  expandDimensionBindings,
  MAX_UNASKED_PARAMETERS,
  PARAMETERIZE_ASPECT_QUESTION,
  PARAMETERIZE_EXTENT_QUESTION,
  PARAMETERIZE_PART_QUESTION,
  parseCadPatchProposal,
  planParameterize,
  readParameterizeRequest,
  toggledOption,
  type CadSelectionContext,
  type ParameterizePlan
} from '@openzcad/ai-contracts';
import {
  createProjectDocument,
  importStepBody,
  listParameters
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { loadRemusTranslators } from '../packages/kernel-adapter/src/remus-runtime';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  BUSY_PLATE_HOLES,
  drawnPlate,
  importedPlate,
  importedStep,
  blockStepText
} from './support/parametric-parts';

describe('reading a parameterize request', () => {
  it.each([
    'parameterize this part',
    'paramiterize a part',
    'paramterize it',
    'Parametrise the model please',
    'perameterize this',
    'Can you parameterize this for me?',
    'auto-parameterize this STEP file',
    'make this part parametric',
    'Make it fully parametric.',
    'turn this into a parametric model',
    'add parameters to this part',
    'Add sensible parameters to the imported part',
    'I want this parameterized',
    'parameterize everything',
    'make this parametric so I can change the size',
    'add a few sensible parameters to this part',
    'create a set of parameters for this part'
  ])('takes "%s" as the whole part', (text) => {
    expect(readParameterizeRequest(text)).toMatchObject({
      targets: [],
      plain: true
    });
  });

  it.each([
    ['parameterize the holes', ['holes']],
    ['paramaterize the hole diameters', ['holes']],
    ['parameterize the hole sizes and the fillets', ['holes', 'fillets']],
    ['add a parameter for the fillet radius', ['fillets']],
    ['make the wall thickness a parameter', ['thickness']],
    [
      'Add a parameter for the wall thickness and drive the selection from it',
      ['thickness']
    ],
    ['parameterize the length and width', ['length', 'width']],
    ['parameterize the overall length', ['length']],
    ['parameterize the overall size and holes', ['size', 'holes']],
    ['parameterize the size of this part', ['size']],
    ['parameterize the chamfers', ['chamfers']],
    ['parameterize the hole spacing', ['pattern']],
    ['parameterize the opening width', ['opening']],
    ['parameterize the radius of the fillets', ['fillets']],
    ['parameterize the fillets on the edges', ['fillets']],
    ['parameterize the corner radius', ['edges']],
    ['parameterize length width height', ['length', 'width', 'height']],
    ['parameterize the holes and the corners', ['holes', 'edges']],
    ['parameterize the diameter', ['diameter']]
  ])('reads what "%s" names', (text, targets) => {
    const request = readParameterizeRequest(text);
    expect(request?.plain).toBe(true);
    expect(request?.targets).toEqual(targets);
  });

  it.each([
    'parameterize the hole on the left arm',
    'parameterize the hole diameter and call it bore',
    'parameterize the length and set it to 120',
    'parameterize the outer diameter',
    'parameterize one hole',
    'make this parametric so I can make it longer later',
    'parameterize the corner holes',
    'parameterize the holes on the corners',
    'parameterize the holes at each corner',
    'parameterize the chamfers on the holes',
    'parameterize the hole chamfers',
    'parameterize the wall height',
    'parameterize the length of the holes'
  ])('leaves "%s" for a model to read', (text) => {
    expect(readParameterizeRequest(text)).toMatchObject({ plain: false });
  });

  it.each([
    'make a parametric box with a lid',
    'Create a parametric bracket',
    'design a plate and parameterize it',
    'parameterize this and add a fillet',
    'parameterize the part, then drill a hole in the top',
    'parameterize it and fillet the edges',
    "don't parameterize the holes",
    'make the box 10 mm longer',
    'how do I parameterize a part?',
    'what are parameters?',
    'delete the unused parameters',
    'rename the parameters and add parameters for the holes',
    'parameterize the holes and remove the old hole_d parameter',
    'add a hole',
    'create a fillet on the perimeter of the plate',
    'add 4 holes around the perimeters',
    'add a parameter called foo = 5',
    'set the hole_diameter parameter to 6',
    'create a box with parameters',
    'I want a bracket with parameters for length and width',
    'generate a plate using parameters',
    'add a hole driven by a parameter',
    'make the box longer using the existing parameters',
    'give the holes a taper with the current parameters',
    'the part is already parameterized, add a hole',
    ''
  ])('does not take "%s"', (text) => {
    expect(readParameterizeRequest(text)).toBeNull();
  });

  it('follows an exchange of questions back to the request', () => {
    const asked = [
      { role: 'user' as const, text: 'parameterize the arm' },
      { role: 'assistant' as const, text: 'Which arm do you mean?' }
    ];
    expect(continuesParameterizeRequest('the left one', asked)).toBe(true);
    expect(
      continuesParameterizeRequest('6 mm', [
        ...asked,
        {
          role: 'user',
          text: 'the left one',
          answeredQuestionId: 'arm'
        },
        { role: 'assistant', text: 'What thickness?' }
      ])
    ).toBe(true);
    // A new instruction, or a finished step, is a request of its own.
    expect(continuesParameterizeRequest('and drill a hole', asked)).toBe(false);
    expect(
      continuesParameterizeRequest('make it longer', [
        asked[0]!,
        { role: 'assistant', text: '4 parameters will be added.' }
      ])
    ).toBe(false);
    expect(
      continuesParameterizeRequest('6 mm', [
        { role: 'user', text: 'drill a hole' },
        { role: 'assistant', text: 'What diameter?' }
      ])
    ).toBe(false);
    expect(continuesParameterizeRequest('6 mm')).toBe(false);
  });
});

const none: CadSelectionContext = {
  bodyIds: [],
  featureIds: [],
  topologies: []
};
let adapter: ExactKernelAdapter;
let plate: ProjectDocument;
/** Eleven recommended dimensions: more than anyone wants unasked. */
let busy: ProjectDocument;

const plan = (
  document: ProjectDocument,
  text: string,
  selection = none,
  answers: Array<{ questionId: string; value: string }> = []
): ParameterizePlan =>
  planParameterize(
    document,
    selection,
    readParameterizeRequest(text)!,
    answers
  );

const names = (result: ParameterizePlan) => {
  if (result.kind !== 'propose') throw new Error(JSON.stringify(result));
  return result.proposal.operations.map((operation) =>
    operation.kind === 'bind_dimension' ? operation.name : operation.kind
  );
};

const applied = async (document: ProjectDocument, result: ParameterizePlan) => {
  if (result.kind !== 'propose') throw new Error(JSON.stringify(result));
  return (
    await preflightCadPatch(
      document,
      parseCadPatchProposal(structuredClone(result.proposal)),
      (candidate, analysis) =>
        adapter.syncDocument(candidate, undefined, undefined, analysis),
      (candidate, sketchId) => adapter.solveSketch(candidate, sketchId)
    )
  ).candidate;
};

beforeAll(async () => {
  await loadRemusTranslators();
  adapter = await createExactKernelAdapter();
  plate = await importedPlate(adapter);
  busy = await importedPlate(adapter, BUSY_PLATE_HOLES);
});
afterAll(() => adapter.dispose());

describe('answering a parameterize request without a model', () => {
  it('parameterizes an imported part at its current size', async () => {
    const result = plan(plate, 'paramiterize this part');
    expect(names(result)).toEqual([
      'length',
      'width',
      'thickness',
      'hole_diameter',
      'hole_diameter_2'
    ]);
    if (result.kind === 'propose') {
      expect(result.proposal.summary).toContain('length (120 mm)');
      expect(result.proposal.assumptions.join(' ')).toContain(
        'drives 4 features'
      );
    }
    const bound = await applied(plate, result);
    expect(listParameters(bound).map(({ name }) => name)).toEqual(
      expect.arrayContaining(['length', 'hole_diameter'])
    );
    // Asked twice, it says so instead of adding them again.
    expect(plan(bound, 'parameterize this part').kind).not.toBe('propose');
  });

  it('parameterizes a part made in ZCAD', async () => {
    const drawn = await drawnPlate(adapter);
    const result = plan(drawn, 'make this parametric');
    expect(names(result)).toEqual([
      'length',
      'width',
      'height',
      'hole_diameter'
    ]);
    await applied(drawn, result);
  });

  it('binds only what the words name', () => {
    expect(names(plan(plate, 'parameterize the holes'))).toEqual([
      'hole_diameter',
      'hole_diameter_2'
    ]);
    expect(names(plan(plate, 'parameterize the thickness'))).toEqual([
      'thickness'
    ]);
    expect(names(plan(plate, 'parameterize the overall size'))).toEqual([
      'length',
      'width',
      'thickness'
    ]);
  });

  it('offers what there is when the named aspect is missing', () => {
    const result = plan(plate, 'parameterize the fillets');
    expect(result).toMatchObject({
      kind: 'ask',
      questions: [
        {
          id: PARAMETERIZE_ASPECT_QUESTION,
          options: [
            { label: 'Overall size (3)', value: 'Overall size' },
            { label: 'Holes (2)', value: 'Holes' },
            { value: 'Everything' }
          ]
        }
      ]
    });
    if (result.kind === 'ask')
      expect(result.preamble).toContain('I found no fillet');
  });

  it('asks which aspect when there is a lot to choose from', () => {
    const asked = plan(busy, 'parameterize this part');
    if (asked.kind !== 'ask') throw new Error(JSON.stringify(asked));
    const question = asked.questions[0]!;
    expect(question).toMatchObject({
      id: PARAMETERIZE_ASPECT_QUESTION,
      multiple: true
    });
    expect(Number(/\d+/.exec(asked.preamble)![0])).toBeGreaterThan(
      MAX_UNASKED_PARAMETERS
    );

    let answer = toggledOption(question, '', 'Holes');
    answer = toggledOption(question, answer, 'Overall size');
    expect(answer).toBe('Overall size; Holes');
    expect(
      names(
        plan(busy, 'parameterize this part', none, [
          { questionId: question.id, value: answer }
        ])
      )
    ).toHaveLength(11);
    answer = toggledOption(question, answer, 'Holes');
    expect(
      names(
        plan(busy, 'parameterize this part', none, [
          { questionId: question.id, value: answer }
        ])
      )
    ).toEqual(['length', 'width', 'thickness']);
    // Typed instead of picked: a model reads it.
    expect(
      plan(busy, 'parameterize this part', none, [
        { questionId: question.id, value: 'just the two on the left' }
      ]).kind
    ).toBe('model');
  });

  it('asks which part, and measures only that one', async () => {
    const both = importStepBody(plate, {
      name: 'Bracket',
      artifactId: 'second_part',
      sourceName: 'bracket.step',
      stepText: blockStepText(60, 30, 5)
    }).document;
    both.derived = await adapter.syncDocument(both);
    const asked = plan(both, 'parameterize this');
    expect(asked).toMatchObject({
      kind: 'ask',
      questions: [
        {
          id: PARAMETERIZE_PART_QUESTION,
          options: [
            { value: 'Plate' },
            { value: 'Bracket' },
            { value: 'All parts' }
          ]
        }
      ]
    });
    const bracket = plan(both, 'parameterize this', none, [
      { questionId: PARAMETERIZE_PART_QUESTION, value: 'Bracket' }
    ]);
    if (bracket.kind !== 'propose') throw new Error(JSON.stringify(bracket));
    expect(bracket.proposal.summary).toContain('length (60 mm)');
    expect(names(bracket)).toHaveLength(3);
    // Selecting the part answers the question before it is asked.
    expect(
      names(
        plan(both, 'parameterize this', {
          ...none,
          bodyIds: [both.bodyOrder[1]!]
        })
      )
    ).toHaveLength(3);
    expect(plan(both, 'parameterize all parts').kind).toBe('propose');
  });

  it('asks whether one picked hole stands for its equals', () => {
    const bodyId = plate.bodyOrder[0]!;
    const hash = plate.derived.bodyRepresentations[
      bodyId
    ]!.topology!.faces.find((face) => face.geometry?.diameter === 5.5)!.hash;
    const picked: CadSelectionContext = {
      ...none,
      topologies: [
        {
          bodyId,
          kind: 'face',
          hash,
          topologyId: `face:${hash}`
        }
      ]
    };
    const asked = plan(plate, 'parameterize this', picked);
    expect(asked).toMatchObject({
      kind: 'ask',
      questions: [
        {
          id: PARAMETERIZE_EXTENT_QUESTION,
          options: [
            { value: 'All 4 equal ones' },
            { value: 'Only the selected one' }
          ]
        }
      ]
    });
    const operationsFor = (value: string) => {
      const answered = plan(plate, 'parameterize this', picked, [
        { questionId: PARAMETERIZE_EXTENT_QUESTION, value }
      ]);
      expect(names(answered)).toEqual(['hole_diameter']);
      return answered.kind === 'propose'
        ? expandDimensionBindings(plate, answered.proposal).operations.length
        : 0;
    };
    // One parameter and one edit for each hole it drives.
    expect(operationsFor('All 4 equal ones')).toBe(5);
    expect(operationsFor('Only the selected one')).toBe(2);
    // "this part" is the part, whatever face happens to be picked.
    expect(names(plan(plate, 'parameterize this part', picked))).toHaveLength(
      5
    );
  });

  it('drives one hole when only the selected one is meant', () => {
    const bodyId = plate.bodyOrder[0]!;
    const hash = plate.derived.bodyRepresentations[
      bodyId
    ]!.topology!.faces.find((face) => face.geometry?.diameter === 5.5)!.hash;
    const picked: CadSelectionContext = {
      ...none,
      topologies: [{ bodyId, kind: 'face', hash, topologyId: `face:${hash}` }]
    };
    const edits = (result: ParameterizePlan) => {
      if (result.kind !== 'propose') throw new Error(JSON.stringify(result));
      return expandDimensionBindings(plate, result.proposal).operations.length;
    };
    // The declaration and one hole, not the declaration and four.
    for (const text of [
      'parameterize only the selected hole',
      'parameterize just this hole',
      'parameterize only the selected one'
    ])
      expect(edits(plan(plate, text, picked))).toBe(2);
    // Said without "only" it could mean either, so it is asked, and answered.
    expect(plan(plate, 'parameterize the selected hole', picked)).toMatchObject(
      { kind: 'ask', questions: [{ id: PARAMETERIZE_EXTENT_QUESTION }] }
    );
    for (const [value, count] of [
      ['All 4 equal ones', 5],
      ['Only the selected one', 2]
    ] as const)
      expect(
        edits(
          plan(plate, 'parameterize the selected hole', picked, [
            { questionId: PARAMETERIZE_EXTENT_QUESTION, value }
          ])
        )
      ).toBe(count);
    expect(plan(plate, 'parameterize only the selected hole')).toMatchObject({
      kind: 'explain',
      message: expect.stringContaining('Select the one you mean') as string
    });
  });

  it('leaves the depth alone when the hole diameter is asked for', async () => {
    const blind = await drawnPlate(adapter, 3);
    expect(names(plan(blind, 'parameterize the hole diameter'))).toEqual([
      'hole_diameter'
    ]);
    expect(names(plan(blind, 'parameterize the radius of the holes'))).toEqual([
      'hole_diameter'
    ]);
    expect(names(plan(blind, 'parameterize the holes'))).toEqual([
      'hole_diameter',
      'hole_depth'
    ]);
  });

  it('measures a part it has not analysed yet before answering', () => {
    const bodyId = plate.bodyOrder[0]!;
    const large = structuredClone(plate);
    Object.assign(large.derived.bodyRepresentations[bodyId]!, {
      faceCount: 400
    });
    expect(plan(large, 'parameterize this part')).toEqual({
      kind: 'measure',
      analysis: { bodyId, faceHashes: [] }
    });
    large.derived.editAnalysis = { bodyId, faceHashes: [] };
    expect(plan(large, 'parameterize this part').kind).toBe('propose');
  });

  it('says why when there is nothing to bind', async () => {
    const empty = createProjectDocument('Empty', toUserId('test_user'));
    expect(plan(empty, 'parameterize this part')).toMatchObject({
      kind: 'explain',
      message: expect.stringContaining('no part here') as string
    });
    const step = await importedStep(adapter);
    const bound = await applied(step, plan(step, 'parameterize this part'));
    const again = plan(bound, 'parameterize this part');
    if (again.kind === 'explain') expect(again.message).toContain('length');
  });
});
