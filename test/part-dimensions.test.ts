import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCadDocumentDigest,
  createPartDimensionMenu,
  expandDimensionBindings,
  parseAssistantReply,
  type CadPatchProposal,
  type CadSelectionContext
} from '@openzcad/ai-contracts';
import { listFeaturesInOrder, listParameters } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import { loadRemusTranslators } from '../packages/kernel-adapter/src/remus-runtime';
import { preflightCadPatch } from '../apps/web/src/lib/aiPatchPreflight';
import {
  drawnPlate,
  importedPlate,
  importedStep,
  sketchedPlate
} from './support/parametric-parts';

const none: CadSelectionContext = {
  bodyIds: [],
  featureIds: [],
  topologies: []
};
let adapter: ExactKernelAdapter;
let plate: ProjectDocument;
beforeAll(async () => {
  await loadRemusTranslators();
  adapter = await createExactKernelAdapter();
  plate = await importedPlate(adapter);
});
afterAll(() => adapter.dispose());

const rows = (document: ProjectDocument, selection = none) =>
  createPartDimensionMenu(document, selection).dimensions.map((dimension) => ({
    name: dimension.name,
    label: dimension.label,
    value: dimension.value,
    count: dimension.count,
    recommended: dimension.recommended
  }));

/** A model's raw reply, through the same parse and check the app runs. */
function reply(
  document: ProjectDocument,
  bindings: Array<{ dimension: string; name: string; value?: string | null }>,
  extra: unknown[] = []
): CadPatchProposal {
  const parsed = parseAssistantReply(
    {
      replyKind: 'patch',
      proposal: {
        proposalId: 'p1',
        summary: 'Adds parameters.',
        assumptions: [],
        preserveGeometry: true,
        operations: [
          ...extra,
          ...bindings.map((binding) => ({
            kind: 'bind_dimension',
            value: null,
            ...binding
          }))
        ]
      },
      questions: null,
      message: null,
      readings: null
    },
    createCadDocumentDigest(document)
  );
  if (parsed.kind !== 'patch') throw new Error('Expected a patch.');
  return parsed.proposal;
}

const apply = async (
  document: ProjectDocument,
  proposal: CadPatchProposal
): Promise<ProjectDocument> =>
  (
    await preflightCadPatch(
      document,
      proposal,
      (candidate, analysis) =>
        adapter.syncDocument(candidate, undefined, undefined, analysis),
      (candidate, sketchId) => adapter.solveSketch(candidate, sketchId)
    )
  ).candidate;

const setTo = (
  document: ProjectDocument,
  name: string,
  expression: string
): Promise<ProjectDocument> =>
  apply(document, {
    proposalId: 'change',
    summary: 'change',
    assumptions: [],
    operations: [{ kind: 'set_parameter', name, expression }]
  });

const solid = (document: ProjectDocument) => {
  const body = Object.values(document.derived.bodyRepresentations).find(
    (item) => item && !item.consumed
  )!;
  if (!('volume' in body)) throw new Error('The body is not measured yet.');
  const size = (axis: 'x' | 'y' | 'z') =>
    body.bbox.max[axis] - body.bbox.min[axis];
  return {
    volume: body.volume,
    size: [size('x'), size('y'), size('z')]
  };
};

/** Binds every recommended row under its suggested name. */
const bindRecommended = (document: ProjectDocument) =>
  apply(
    document,
    reply(
      document,
      createPartDimensionMenu(document, none)
        .dimensions.filter((dimension) => dimension.recommended)
        .map(({ id, name }) => ({ dimension: id, name }))
    )
  );

describe('the measured dimension menu', () => {
  it('names an imported plate the way a person would and joins equal holes', () => {
    expect(rows(plate)).toEqual([
      {
        name: 'length',
        label: 'Overall length along X',
        value: 120,
        count: 1,
        recommended: true
      },
      {
        name: 'width',
        label: 'Overall width along Y',
        value: 80,
        count: 1,
        recommended: true
      },
      {
        name: 'thickness',
        label: 'Overall thickness along Z',
        value: 8,
        count: 1,
        recommended: true
      },
      {
        name: 'hole_diameter',
        label: 'Diameter of 4 equal through holes',
        value: 5.5,
        count: 4,
        recommended: true
      },
      {
        name: 'hole_diameter_2',
        label: 'Diameter of the through hole',
        value: 20,
        count: 1,
        recommended: true
      }
    ]);
  });

  it('drives four imported holes with one parameter, before and after a change', async () => {
    const before = solid(plate);
    const bound = await apply(
      plate,
      reply(plate, [{ dimension: 'd4', name: 'bolt_hole' }])
    );
    expect(solid(bound).volume).toBeCloseTo(before.volume, 6);
    expect(
      listParameters(bound).map(({ name, value }) => [name, value])
    ).toEqual([['bolt_hole', 5.5]]);
    // History lists one step per hole, each named for what drives it.
    expect(
      listFeaturesInOrder(bound)
        .slice(1)
        .map((feature) => feature.name)
    ).toEqual(['Bolt hole', 'Bolt hole (2)', 'Bolt hole (3)', 'Bolt hole (4)']);
    const wider = await setTo(bound, 'bolt_hole', '7');
    expect(solid(wider).volume).toBeCloseTo(
      120 * 80 * 8 - Math.PI * 100 * 8 - 4 * Math.PI * 3.5 ** 2 * 8,
      4
    );
  });

  it('keeps every recommended size of a stepped part independent', async () => {
    const step = await importedStep(adapter);
    const names = rows(step).map(({ name, value }) => [name, value]);
    expect(names).toEqual([
      ['length', 100],
      ['width', 60],
      ['height', 40],
      ['step_length', 40],
      ['step_height', 15]
    ]);
    const bound = await bindRecommended(step);
    expect(solid(bound)).toEqual({ volume: 150_000, size: [100, 60, 40] });
    const longer = await setTo(bound, 'length', '110');
    expect(solid(longer).size[0]).toBeCloseTo(110, 6);
    expect(solid(longer).volume).toBeCloseTo(159_000, 4);
    const taller = await setTo(longer, 'step_height', '20');
    expect(solid(taller).size[0]).toBeCloseTo(110, 6);
    expect(solid(taller).volume).toBeCloseTo(40 * 60 * 40 + 70 * 60 * 20, 4);
  });

  it('gives a drawn rectangle the driving dimensions it never had', async () => {
    const drawn = await drawnPlate(adapter);
    const menu = rows(drawn);
    expect(
      menu
        .filter((row) => row.recommended)
        .map(({ name, value }) => [name, value])
    ).toEqual([
      ['length', 90],
      ['width', 50],
      ['height', 6],
      ['hole_diameter', 5]
    ]);
    expect(menu.find((row) => row.name === 'hole_diameter')!.count).toBe(2);
    const before = solid(drawn);
    const bound = await bindRecommended(drawn);
    expect(solid(bound).volume).toBeCloseTo(before.volume, 5);
    const longer = await setTo(bound, 'length', '120');
    expect(solid(longer).size[0]).toBeCloseTo(120, 5);
    expect(solid(longer).size[1]).toBeCloseTo(50, 5);
    const holes = await setTo(longer, 'hole_diameter', '8');
    expect(solid(holes).volume).toBeCloseTo(
      (120 * 50 - 2 * Math.PI * 16) * 6,
      2
    );
  });

  it('sizes sketch circles by diameter and tells holes from outlines', async () => {
    const sketched = await sketchedPlate(adapter);
    expect(
      rows(sketched)
        .filter((row) => row.recommended)
        .map(({ name, value, count }) => [name, value, count])
    ).toEqual([
      ['length', 80, 1],
      ['width', 40, 1],
      ['height', 5, 1],
      ['hole_diameter', 6, 2],
      ['sketch_1_hole_diameter', 16, 1]
    ]);
    const before = solid(sketched);
    const bound = await bindRecommended(sketched);
    expect(solid(bound).volume).toBeCloseTo(before.volume, 6);
    const changed = await setTo(bound, 'hole_diameter', '10');
    expect(solid(changed).volume).toBeCloseTo(
      (80 * 40 - 2 * Math.PI * 25 - Math.PI * 64) * 5,
      4
    );
  });

  it('lists nothing twice once a dimension is a parameter', async () => {
    const bound = await bindRecommended(plate);
    expect(rows(bound)).toEqual([]);
  });

  it('puts what is selected first and offers one hole of an equal group', () => {
    const body = plate.derived.bodyRepresentations[plate.bodyOrder[0]!]!;
    const face = body.topology!.faces.find(
      (item) =>
        item.geometry?.featureType === 'through-hole' &&
        Math.abs(item.geometry.diameter! - 5.5) < 1e-6
    )!;
    const menu = createPartDimensionMenu(plate, {
      ...none,
      topologies: [
        {
          bodyId: plate.bodyOrder[0]!,
          kind: 'face',
          hash: face.hash,
          topologyId: `face:${face.hash}`
        }
      ]
    });
    expect(
      menu.dimensions
        .filter((dimension) => dimension.selected)
        .map(({ id, label, count }) => [id, label, count])
    ).toEqual([
      ['d1', 'Diameter of 4 equal through holes', 4],
      ['d2', 'Only the selected one: diameter of the through hole', 1]
    ]);
  });
});

describe('forgiving a small model', () => {
  it('repairs ids, names, repeats and a separate declaration', () => {
    const proposal = reply(
      plate,
      [
        { dimension: 'D1', name: 'Plate Length' },
        { dimension: 'd4', name: 'holeDia', value: '5.5' },
        { dimension: 'd4', name: 'again' },
        { dimension: 'd2', name: '' }
      ],
      [{ kind: 'set_parameter', name: 'holeDia', expression: '5.5' }]
    );
    expect(
      proposal.operations.map((operation) =>
        operation.kind === 'bind_dimension'
          ? [operation.dimension, operation.name, operation.value]
          : operation.kind
      )
    ).toEqual([
      ['d1', 'plate_length', null],
      ['d4', 'holeDia', null],
      ['d2', 'width', null]
    ]);
  });

  it('accepts a bare number and a missing value', () => {
    const proposal = reply(plate, [
      { dimension: 4 as never, name: 'hole', value: 6 as never },
      { dimension: 'd1', name: 'length', value: undefined }
    ]);
    expect(proposal.operations).toMatchObject([
      { dimension: 'd4', name: 'hole', value: '6' },
      { dimension: 'd1', name: 'length', value: null }
    ]);
  });

  it('names the ids that exist when the model invents one', () => {
    expect(() => reply(plate, [{ dimension: 'd42', name: 'x' }])).toThrow(
      'Use only these ids: d1, d2, d3, d4, d5.'
    );
  });

  it('never trusts a source the model wrote', () => {
    const [operation] = reply(plate, [
      {
        dimension: 'd1',
        name: 'length',
        source: {
          key: 'forged',
          scope: { bodyIds: ['other'], analysis: null },
          label: 'x',
          value: 1,
          unit: 'mm',
          count: 1
        }
      } as never
    ]).operations;
    expect(operation).toMatchObject({
      source: { label: 'Overall length along X', value: 120 }
    });
    expect(operation).not.toMatchObject({ source: { key: 'forged' } });
  });

  it('keeps two different sizes apart when they are given one name', () => {
    expect(
      reply(plate, [
        { dimension: 'd1', name: 'size' },
        { dimension: 'd2', name: 'size' }
      ]).operations
    ).toMatchObject([{ name: 'size' }, { name: 'size_2' }]);
  });

  it('applies a new size and the binding together when asked', async () => {
    const changed = await apply(
      plate,
      reply(plate, [{ dimension: 'd4', name: 'bolt_hole', value: '7' }])
    );
    expect(solid(changed).volume).toBeCloseTo(
      120 * 80 * 8 - Math.PI * 100 * 8 - 4 * Math.PI * 3.5 ** 2 * 8,
      4
    );
  });

  it('refuses a binding whose dimension has a new size since the review', async () => {
    const drawn = await drawnPlate(adapter);
    const row = createPartDimensionMenu(drawn, none).dimensions.find(
      (item) => item.name === 'hole_diameter'
    )!;
    const proposal = reply(drawn, [
      { dimension: row.id, name: 'hole_diameter' }
    ]);
    const changed = structuredClone(drawn);
    for (const feature of listFeaturesInOrder(changed))
      if (feature.data.featureKind === 'hole') feature.data.diameter = 7;
    expect(() => expandDimensionBindings(changed, proposal)).toThrow(
      /has changed/
    );
    expect(() => expandDimensionBindings(drawn, proposal)).not.toThrow();
  });

  it('labels a feature whose own name holds a number sign', async () => {
    const drawn = structuredClone(await drawnPlate(adapter));
    for (const [index, feature] of listFeaturesInOrder(drawn).entries())
      feature.name = `Part # ${index}`;
    const labels = rows(drawn).map((row) => row.label);
    expect(labels.join()).not.toContain('undefined');
    expect(labels.join()).not.toContain('\u0001');
    expect(labels.some((label) => label.includes('Part # '))).toBe(true);
  });

  it('refuses a binding once the measured part has changed', async () => {
    const proposal = reply(plate, [{ dimension: 'd1', name: 'length' }]);
    const other = await importedPlate(adapter, [{ x: 60, y: 40, radius: 4 }]);
    await expect(apply(other, proposal)).rejects.toThrow(
      'has changed or is no longer available'
    );
  });
});
