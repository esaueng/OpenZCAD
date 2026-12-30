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
  filletEdges,
  importStepBody,
  listFeaturesInOrder,
  listParameters,
  patternBody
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
  blockStepText,
  sketchedPlate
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
    'parameterize the length of the holes',
    'parameterize the longer edge',
    'parameterize the two larger holes',
    'parameterize each larger hole',
    'parameterize this so I can make it longer, wider or taller',
    'parameterize the holes so I can cut it down later'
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
    'Parameterize this part so I can change its size, then add a hole',
    'parameterize this so I can resize it and add a hole',
    'parameterize this and make it longer',
    'parameterize this so it is longer',
    'parameterize this and add ribs',
    'make this parametric and add more mounting holes',
    'make the two longer and parameterize them',
    'parameterize the holes and make each larger for clearance',
    'parameterize the slots and make each longer to fit a 50 mm bolt',
    'make me a box with parameters',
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
    expect(continuesParameterizeRequest('the longer', asked)).toBe(true);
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

  /** The hole dimensions a proposal edits, by feature or sketch relation. */
  const edited = (document: ProjectDocument, result: ParameterizePlan) => {
    if (result.kind !== 'propose') throw new Error(JSON.stringify(result));
    return expandDimensionBindings(document, result.proposal).operations.filter(
      (operation) => operation.kind !== 'set_parameter'
    );
  };
  const roundFaces = (document: ProjectDocument, diameter: number) => {
    const bodyId = document.bodyOrder.at(-1)!;
    return document.derived.bodyRepresentations[bodyId]!.topology!.faces.filter(
      (face) => Math.abs((face.geometry?.diameter ?? 0) - diameter) < 1e-6
    ).map((face) => ({
      feature: face.reference!.producingFeatureId,
      selection: {
        ...none,
        topologies: [
          {
            bodyId,
            kind: 'face' as const,
            hash: face.hash,
            topologyId: `face:${face.hash}`
          }
        ]
      }
    }));
  };

  it('drives one hole of a part made in ZCAD, the picked one', async () => {
    const drawn = await drawnPlate(adapter, 3);
    const faces = roundFaces(drawn, 5);
    expect(faces).toHaveLength(2);
    for (const { feature, selection } of faces)
      expect(
        edited(
          drawn,
          plan(drawn, 'parameterize only the selected hole', selection)
        )
      ).toMatchObject([{ featureId: feature }]);
    // Two picked holes are both driven.
    expect(
      edited(
        drawn,
        plan(drawn, 'parameterize only the selected holes', {
          ...none,
          topologies: faces.flatMap(({ selection }) => selection.topologies)
        })
      )
    ).toHaveLength(2);
    // Without "only" it is asked, as on an imported part.
    expect(
      plan(drawn, 'parameterize the selected hole', faces[0]!.selection)
    ).toMatchObject({
      kind: 'ask',
      questions: [{ id: PARAMETERIZE_EXTENT_QUESTION }]
    });

    const sketched = await sketchedPlate(adapter);
    const circles = roundFaces(sketched, 6).map(({ selection }) =>
      edited(
        sketched,
        plan(sketched, 'parameterize only the selected hole', selection)
      )
    );
    expect(circles.map((edits) => edits.length)).toEqual([1, 1]);
    expect(circles[0]).not.toEqual(circles[1]);
  });

  it('says so when the picked hole cannot change by itself', async () => {
    const only = 'parameterize only the selected hole';
    const refused = {
      kind: 'explain',
      message: expect.stringContaining('shares its size with others') as string
    };
    // A pattern repeats the first hole, so its copies follow it.
    const drawn = await drawnPlate(adapter);
    const first = listFeaturesInOrder(drawn).find(
      (feature) => feature.data.featureKind === 'hole'
    )!;
    const { document: patterned } = patternBody(drawn, {
      name: 'Pattern 1',
      targetBodyId: drawn.bodyOrder.at(-1)!,
      patternKind: 'linear',
      count: 2,
      axis: 'x',
      spacing: 15,
      angleDeg: 0,
      sourceFeatureIds: [first.featureId]
    });
    patterned.derived = await adapter.syncDocument(patterned);
    expect(patterned.derived.warnings).toEqual([]);
    const faces = roundFaces(patterned, 5);
    expect(faces).toHaveLength(3);
    const plans = faces.map(({ selection }) =>
      plan(patterned, only, selection)
    );
    expect(plans.filter((result) => result.kind === 'explain')).toEqual([
      refused,
      refused
    ]);
    expect(plans.filter((result) => result.kind === 'propose')).toHaveLength(1);
    // With the free hole picked too, neither is quietly left out.
    const free = faces.find(({ feature }) => {
      const node = listFeaturesInOrder(patterned).find(
        (item) => item.featureId === feature
      );
      return node?.data.featureKind === 'hole' && feature !== first.featureId;
    })!;
    for (const tied of faces.filter((face) => face !== free)) {
      const both = {
        ...none,
        topologies: [...free.selection.topologies, ...tied.selection.topologies]
      };
      expect(
        plan(patterned, 'parameterize only the selected holes', both)
      ).toEqual(refused);
      // Nor is a choice offered that would leave one out.
      expect(
        edited(
          patterned,
          plan(patterned, 'parameterize the selected holes', both)
        )
      ).toHaveLength(2);
    }

    // An equal relation ties two circles of a sketch together.
    const sketched = structuredClone(await sketchedPlate(adapter));
    const sketch = Object.values(sketched.nodes).find(
      (node) => node.kind === 'sketch'
    )!;
    const [a, b] = Object.values(sketched.nodes)
      .filter(
        (node) =>
          node.kind === 'sketch-object' &&
          node.data.objectKind === 'circle' &&
          node.data.radius === 3
      )
      .map((node) => node.id);
    sketch.constraints = [
      {
        constraintId: 'constraint_radius' as never,
        data: { constraintKind: 'radius', objectId: a!, value: 3 }
      },
      {
        constraintId: 'constraint_equal' as never,
        data: { constraintKind: 'equal', a: a!, b: b! }
      }
    ];
    // One circle holds the size and shares it; the other only takes it over,
    // so there is nothing of its own to bind. Neither is changed.
    expect(
      roundFaces(sketched, 6)
        .map(({ selection }) => plan(sketched, only, selection).kind)
        .sort()
    ).toEqual(['ask', 'explain']);
    // The relation stores a radius, and is still the hole's size.
    for (const text of [
      'parameterize the hole radius',
      'parameterize the hole diameter'
    ])
      expect(names(plan(sketched, text))).toContain('hole_radius');
  });

  it('never takes a picked hole for another of the same size', async () => {
    // A formula drives the first hole; the third has the size it works out to.
    const drawn = await drawnPlate(adapter, undefined, ['2 + 3', 6, 5]);
    const [driven, free] = listFeaturesInOrder(drawn)
      .filter((feature) => feature.data.featureKind === 'hole')
      .map(({ featureId }) => featureId);
    const picksOf = (...features: Array<string | undefined>) => ({
      ...none,
      topologies: [...roundFaces(drawn, 5), ...roundFaces(drawn, 6)]
        .filter(({ feature }) => features.includes(feature))
        .flatMap(({ selection }) => selection.topologies)
    });
    for (const text of [
      'parameterize the selected holes',
      'parameterize these holes'
    ]) {
      const result = plan(drawn, text, picksOf(driven, free));
      expect(edited(drawn, result)).toMatchObject([{ featureId: free }]);
      expect(result).toMatchObject({
        proposal: {
          assumptions: expect.arrayContaining([
            expect.stringContaining('left out')
          ]) as string[]
        }
      });
    }
    // Picked by itself it has nothing to bind, so the user is asked.
    for (const text of [
      'parameterize this hole',
      'parameterize the selected hole',
      'parameterize only the selected hole'
    ])
      expect(plan(drawn, text, picksOf(driven))).toMatchObject({
        kind: 'ask',
        preamble: expect.stringContaining('cannot tie') as string
      });
  });

  it('keeps to the selection when the words also name the part', () => {
    const picked = roundFaces(plate, 5.5)[0]!.selection;
    expect(
      edited(
        plate,
        plan(plate, 'parameterize only the selected hole of this part', picked)
      )
    ).toHaveLength(1);
    expect(
      plan(plate, 'parameterize this hole on the imported part', picked)
    ).toMatchObject({
      kind: 'ask',
      questions: [{ id: PARAMETERIZE_EXTENT_QUESTION }]
    });
    for (const text of [
      'parameterize only the selected hole of this part',
      'parameterize the selected hole',
      'parameterize this hole'
    ])
      expect(plan(plate, text)).toMatchObject({
        kind: 'explain',
        message: expect.stringContaining('Select the one you mean') as string
      });
    // Words that point at no feature still mean all of them.
    for (const text of [
      'parameterize the holes of this part',
      'parameterize these holes',
      'parameterize the holes of the selected part',
      'make this part parametric so that hole sizes can change'
    ])
      expect(names(plan(plate, text))).toEqual(
        expect.arrayContaining(['hole_diameter', 'hole_diameter_2'])
      );
  });

  it('knows a native fillet by its face', async () => {
    const filleted = async (groups: number[][]) => {
      let document = await drawnPlate(adapter);
      const upright = document.derived.bodyRepresentations[
        document.bodyOrder.at(-1)!
      ]!.topology!.edges.filter(
        (edge) =>
          edge.curve?.type === 'LINE' && Math.abs((edge.length ?? 0) - 6) < 1e-6
      );
      for (const [index, group] of groups.entries()) {
        document = filletEdges(document, {
          name: `Fillet ${index + 1}`,
          targetBodyId: document.bodyOrder.at(-1)!,
          edgeHashes: group.map((edge) => upright[edge]!.hash),
          size: 2
        }).document;
        document.derived = await adapter.syncDocument(document);
        expect(document.derived.warnings).toEqual([]);
      }
      return document;
    };
    const two = await filleted([[0], [1]]);
    const faces = roundFaces(two, 4);
    expect(faces).toHaveLength(2);
    for (const { feature, selection } of faces) {
      expect(
        edited(
          two,
          plan(two, 'parameterize only the selected fillet', selection)
        )
      ).toMatchObject([{ featureId: feature }]);
      expect(plan(two, 'parameterize this fillet', selection)).toMatchObject({
        kind: 'ask',
        questions: [{ id: PARAMETERIZE_EXTENT_QUESTION }]
      });
    }
    // One fillet that rounds two edges has one radius for both.
    const shared = await filleted([[0, 1]]);
    const { selection } = roundFaces(shared, 4)[0]!;
    expect(
      plan(shared, 'parameterize only the selected fillet', selection)
    ).toMatchObject({
      kind: 'explain',
      message: expect.stringContaining('shares its size') as string
    });
    expect(
      edited(shared, plan(shared, 'parameterize this fillet', selection))
    ).toHaveLength(1);
  });

  it('asks for a selection when only the selected one is meant', () => {
    expect(plan(plate, 'parameterize only the selected one')).toMatchObject({
      kind: 'explain',
      message: expect.stringContaining('Select the one you mean') as string
    });
    // A selected part is itself the one.
    expect(
      names(
        plan(plate, 'parameterize only the selected one', {
          ...none,
          bodyIds: [plate.bodyOrder[0]!]
        })
      )
    ).toHaveLength(5);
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
