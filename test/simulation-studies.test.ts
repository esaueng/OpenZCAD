import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  isGeometryFreeCommandKind,
  replayCommands
} from '@openzcad/command-system';
import {
  assertStorableDocument,
  booleanRepickBreaks,
  convertDocumentUnits,
  createProjectDocument,
  diffSaveStates,
  normalizeDocument,
  sharedProjectSnapshotDocument,
  simulationStudyBody,
  simulationStudyPartBodies,
  tweakableShareDocument
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  isDocumentHistory,
  MAX_SIMULATION_STUDIES,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  simulationStudyError,
  simulationStudySetError,
  toUserId,
  type BodyId,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FaceWitnessV1,
  type FeatureId,
  type GeometryBodyRepresentation,
  type MassDensitySelection,
  type ProjectDocument,
  type SimulationStudy,
  type SimulationStudyId,
  type StudyFaceRef,
  type StudyItemId
} from '@openzcad/shared';
import { geometryContentKey } from '../apps/web/src/worker/exactRebuildCache';
import { createProjectDiagnosticBundle } from '../apps/web/src/lib/projectDiagnostics';
import {
  resolveStudy,
  studyFaceRef
} from '../apps/web/src/lib/simulation/studyResolution';

/**
 * L16 slice C (schema v178): a study holds and loads one part on its faces.
 * It is document content that never rebuilds, follows its part through later
 * steps, and is broken, never rebound, where a face is gone.
 */

type Adapter = Awaited<ReturnType<typeof createExactKernelAdapter>>;
let adapter: Adapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});
afterAll(() => adapter.dispose());

const STEEL: MassDensitySelection = { kind: 'preset', presetId: 'steel' };
const item = (name: string) => `item_${name}` as StudyItemId;
const studyId = (name: string) => `study_${name}` as SimulationStudyId;

/** A model with a plate `w` × 10 × 6 as its only body. */
class Model {
  readonly manager = new CommandManager(
    createProjectDocument('Plate', toUserId('user_studies'))
  );
  readonly plate: BodyId;
  constructor() {
    this.set('w', 20);
    this.plate = this.box('Plate', { width: 'w', height: 10, depth: 6 });
  }
  get document() {
    return this.manager.document;
  }
  get studies(): SimulationStudy[] {
    return this.document.simulation?.studies ?? [];
  }
  last(): BodyId {
    return this.document.bodyOrder.at(-1)!;
  }
  set(name: string, value: number) {
    this.manager.execute(
      commandFactories.setParameter({ name, expression: String(value) })
    );
  }
  box(
    name: string,
    dimensions: Record<string, number | string>,
    at?: { x: number; y: number; z: number }
  ): BodyId {
    this.manager.execute(
      commandFactories.addPrimitive({ name, primitiveKind: 'box', dimensions })
    );
    const made = this.last();
    if (at)
      this.manager.execute(
        commandFactories.transformBody({
          name: 'Move',
          targetBodyId: made,
          translation: at
        })
      );
    return made;
  }
  combine(targetBodyIds: BodyId[], operation: 'union' | 'subtract'): BodyId {
    this.manager.execute(
      commandFactories.booleanBodies({
        name: 'Combine',
        operation,
        targetBodyIds
      })
    );
    return this.last();
  }
  /** As the app builds it: with the names its studies ask for. */
  async bodies(lineageDemand = simulationStudyPartBodies(this.document)) {
    const derived = await adapter.syncDocument(
      this.document,
      undefined,
      undefined,
      undefined,
      { lineageDemand }
    );
    return derived.bodyRepresentations;
  }
  /** With its names, as a picked body has them. */
  async body(bodyId: BodyId): Promise<GeometryBodyRepresentation> {
    return (await this.bodies([bodyId]))[bodyId]!;
  }
  async resolve(index = 0) {
    return resolveStudy(
      this.document,
      this.studies[index]!,
      await this.bodies()
    );
  }
}

function plane(
  body: GeometryBodyRepresentation,
  axis: 'x' | 'y' | 'z',
  sign: 1 | -1
): FaceTopology {
  const found = body.topology!.faces.filter(
    ({ geometry }) =>
      geometry?.surfaceType === 'plane' &&
      Math.abs((geometry.normal?.[axis] ?? 0) - sign) < 1e-9
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** Held on its −x end, pulled on its +x end, and heavy. */
async function held(model: Model, bodyId = model.plate) {
  const body = await model.body(bodyId);
  const ref = (axis: 'x' | 'y' | 'z', sign: 1 | -1) =>
    studyFaceRef(body, plane(body, axis, sign).hash)!;
  const study: SimulationStudy = {
    studyId: studyId('a'),
    name: 'Pull',
    type: 'static',
    bodyId,
    supports: [{ itemId: item('hold'), kind: 'fixed', faces: [ref('x', -1)] }],
    loads: [
      {
        itemId: item('pull'),
        kind: 'force',
        faces: [ref('x', 1)],
        forceN: { x: 1000, y: 0, z: 0 }
      },
      {
        itemId: item('own'),
        kind: 'weight',
        direction: { x: 0, y: 0, z: -1 }
      }
    ]
  };
  model.manager.execute(commandFactories.addSimulationStudy({ study }));
  return study;
}

const face: StudyFaceRef = { hash: 42 };
const NAMED: FaceWitnessV1 = {
  surfaceType: 'plane',
  perimeter: 4,
  centroid: [0, 0, 0],
  analytic: { kind: 'plane', normal: [0, 0, 1], offset: 0 },
  closure: { u: 'open', v: 'open' }
};
const named: FaceTopologyReferenceV5 = {
  kind: 'face',
  producingFeatureId: 'feature_1' as FeatureId,
  lineageName: 'top',
  currentHash: 42,
  witnessVersion: 1,
  witness: NAMED
};
const PLAIN: SimulationStudy = {
  studyId: studyId('plain'),
  name: 'Plain',
  type: 'static',
  bodyId: 'body_1' as BodyId,
  supports: [{ itemId: item('s'), kind: 'fixed', faces: [face] }],
  loads: [
    { itemId: item('l'), kind: 'pressure', faces: [face], pressureMPa: -2 }
  ]
};

describe('a stored study', () => {
  it('claims v178 and takes every kind of support and load', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(178);
    expect(
      simulationStudyError({
        ...PLAIN,
        elementSizeMm: 2.5,
        supports: [
          ...PLAIN.supports,
          {
            itemId: item('xy'),
            kind: 'fixed',
            faces: [{ hash: 42, reference: named }],
            directions: ['x', 'y']
          },
          { itemId: item('slide'), kind: 'sliding', faces: [face] },
          {
            itemId: item('push'),
            kind: 'displacement',
            faces: [face],
            direction: 'z',
            distanceMm: -0.2
          }
        ],
        loads: [
          ...PLAIN.loads,
          {
            itemId: item('force'),
            kind: 'force',
            faces: [face, { hash: 43 }],
            forceN: { x: 0, y: -5, z: 0 }
          },
          {
            itemId: item('own'),
            kind: 'weight',
            direction: { x: 0, y: 0, z: -1 }
          }
        ]
      })
    ).toBeNull();
    // A study can be saved before it is finished.
    expect(
      simulationStudyError({ ...PLAIN, supports: [], loads: [] })
    ).toBeNull();
  });

  it.each([
    ['its name', { mesh: [1] }, {}],
    ['its witness', {}, { result: 1 }],
    ['its closure', {}, { closure: { ...NAMED.closure, at: 1 } }],
    ['its surface', {}, { analytic: { kind: 'none', stress: 9 } }]
  ])('takes nothing unknown on a face in %s', (_where, onName, onWitness) => {
    const reference = {
      ...named,
      ...onName,
      witness: { ...NAMED, ...onWitness }
    };
    const faces = [{ hash: 42, reference }];
    expect(
      simulationStudyError({
        ...PLAIN,
        supports: [{ ...PLAIN.supports[0], faces }]
      })
    ).toBe('Support 1 has a face with unknown fields.');
  });

  it.each([
    ['an unknown field', { ...PLAIN, material: STEEL }, /has no material/],
    ['an unknown type', { ...PLAIN, type: 'modal' }, /unknown type/],
    ['a blank name', { ...PLAIN, name: ' ' }, /needs a name/],
    ['a name of two lines', { ...PLAIN, name: 'a\nb' }, /needs a name/],
    ['no element size', { ...PLAIN, elementSizeMm: 0 }, /element size/],
    [
      'a support without faces',
      { ...PLAIN, supports: [{ ...PLAIN.supports[0], faces: [] }] },
      /Support 1 names no face/
    ],
    [
      'a face twice',
      { ...PLAIN, supports: [{ ...PLAIN.supports[0], faces: [face, face] }] },
      /names a face twice/
    ],
    [
      'a face on a body of its own',
      {
        ...PLAIN,
        supports: [{ ...PLAIN.supports[0], faces: [{ ...face, bodyId: 'b' }] }]
      },
      /unknown fields/
    ],
    [
      'all three directions written out',
      {
        ...PLAIN,
        supports: [{ ...PLAIN.supports[0], directions: ['x', 'y', 'z'] }]
      },
      /invalid directions/
    ],
    [
      'a load among the supports',
      { ...PLAIN, supports: [PLAIN.loads[0]] },
      /unknown kind/
    ],
    [
      'an inherited name as a kind',
      { ...PLAIN, supports: [{ ...PLAIN.supports[0], kind: 'constructor' }] },
      /unknown kind/
    ],
    [
      'a pressure of nothing',
      { ...PLAIN, loads: [{ ...PLAIN.loads[0], pressureMPa: 0 }] },
      /no valid pressure/
    ],
    [
      'a force without a direction',
      {
        ...PLAIN,
        loads: [
          {
            itemId: item('f'),
            kind: 'force',
            faces: [face],
            forceN: { x: 0, y: 0, z: 0 }
          }
        ]
      },
      /no valid force/
    ],
    [
      'a force that is not a number',
      {
        ...PLAIN,
        loads: [
          {
            itemId: item('f'),
            kind: 'force',
            faces: [face],
            forceN: { x: null, y: 0, z: 1 }
          }
        ]
      },
      /no valid force/
    ],
    [
      'an id twice',
      { ...PLAIN, loads: [{ ...PLAIN.loads[0], itemId: item('s') }] },
      /repeats the id/
    ],
    [
      'its own weight twice',
      {
        ...PLAIN,
        loads: ['a', 'b'].map((name) => ({
          itemId: item(name),
          kind: 'weight',
          direction: { x: 0, y: 0, z: -1 }
        }))
      },
      /own weight twice/
    ]
  ])('refuses %s', (_name, study, message) => {
    expect(simulationStudyError(study)).toMatch(message);
  });

  it('refuses a malformed list of studies', () => {
    expect(simulationStudySetError({ studies: [PLAIN] })).toBeNull();
    for (const [set, message] of [
      [{ studies: [] }, /stored as absent/],
      [{ studies: [PLAIN, PLAIN] }, /listed twice/],
      [
        { studies: [PLAIN, { ...PLAIN, studyId: studyId('b') }] },
        /already named/
      ],
      [{ studies: [PLAIN], results: [] }, /only its studies/],
      [
        {
          studies: Array.from(
            { length: MAX_SIMULATION_STUDIES + 1 },
            () => PLAIN
          )
        },
        /at most/
      ]
    ] as const)
      expect(simulationStudySetError(set)).toMatch(message);
  });
});

describe('a study in the document', () => {
  it('is edited by undoable commands that change nothing else, and replays', async () => {
    const model = new Model();
    const { manager } = model;
    const key = geometryContentKey(model.document);
    const study = await held(model);
    expect(model.studies).toEqual([study]);
    expect(manager.undoIsSimulationStudyOnly).toBe(true);
    expect(manager.undoIsGeometryFree).toBe(true);
    expect(isGeometryFreeCommandKind('study.update')).toBe(true);
    const renamed = { ...study, name: 'Pull, short', elementSizeMm: 2 };
    manager.execute(
      commandFactories.updateSimulationStudy({ study: renamed }, 'Rename study')
    );
    expect(manager.undoLabel).toBe('Rename study');
    expect(model.studies).toEqual([renamed]);
    expect(geometryContentKey(model.document)).toBe(key);

    const stored = assertStorableDocument(
      JSON.parse(JSON.stringify(model.document))
    );
    expect(normalizeDocument(stored).simulation).toEqual({
      studies: [renamed]
    });
    expect(
      isDocumentHistory(model.document.editHistory, model.document.projectId)
    ).toBe(true);
    const replayed = replayCommands(
      createProjectDocument('Plate', toUserId('user_studies')),
      model.document.commandLog
    );
    expect(replayed.simulation?.studies.map(({ name }) => name)).toEqual([
      'Pull, short'
    ]);

    // The same study again is no edit.
    const { version } = model.document;
    manager.execute(commandFactories.updateSimulationStudy({ study: renamed }));
    expect(model.document.version).toBe(version);

    manager.execute(
      commandFactories.deleteSimulationStudy({ studyId: study.studyId })
    );
    expect(model.document.simulation).toBeUndefined();
    manager.undo();
    manager.undo();
    expect(model.studies).toEqual([study]);
    manager.undo();
    expect(model.document.simulation).toBeUndefined();
    manager.redo();
    expect(model.studies).toEqual([study]);
  });

  it('refuses a command that leaves it malformed', async () => {
    const model = new Model();
    const study = await held(model);
    const other = model.box('Other', { width: 1, height: 1, depth: 1 });
    const { manager } = model;
    for (const [command, message] of [
      [commandFactories.addSimulationStudy({ study }), /already exists/],
      [
        commandFactories.addSimulationStudy({
          study: { ...study, studyId: studyId('b') }
        }),
        /already named/
      ],
      [
        commandFactories.addSimulationStudy({
          study: { ...PLAIN, bodyId: 'body_gone' as BodyId }
        }),
        /not in this project/
      ],
      [
        commandFactories.updateSimulationStudy({
          study: { ...study, bodyId: other }
        }),
        /keeps its body/
      ],
      [
        commandFactories.updateSimulationStudy({
          study: { ...study, studyId: studyId('b') }
        }),
        /no longer exists/
      ],
      [
        commandFactories.deleteSimulationStudy({ studyId: studyId('b') }),
        /no longer exists/
      ]
    ] as const)
      expect(() => manager.execute(command)).toThrow(message);
    expect(model.studies).toEqual([study]);
  });

  it('needs schema v178, in the section, the history and the log', async () => {
    const model = new Model();
    await held(model);
    const refused = /Simulation studies require project schema v178/;
    const older = (change: object) => () =>
      normalizeDocument({
        ...structuredClone(model.document),
        ...change,
        schemaVersion: 177 as never
      });
    expect(older({})).toThrow(refused);
    expect(older({ editHistory: undefined, commandLog: [] })).toThrow(refused);
    expect(older({ simulation: undefined, editHistory: undefined })).toThrow(
      refused
    );
    expect(older({ simulation: undefined, commandLog: [] })).toThrow(refused);
    expect(
      older({
        simulation: undefined,
        editHistory: undefined,
        commandLog: model.document.commandLog.slice(0, -1)
      })
    ).not.toThrow();
  });

  it('is refused malformed, from a file and in the undo history', async () => {
    const model = new Model();
    const study = await held(model);
    const broken = { studies: [{ ...study, loads: [{ kind: 'force' }] }] };
    const value = { ...structuredClone(model.document), simulation: broken };
    expect(() => assertStorableDocument(value)).toThrow(/document\.simulation/);
    expect(() => normalizeDocument(value as never)).toThrow(/Load 1/);
    const { projectId } = model.document;
    const history = structuredClone(model.document.editHistory!);
    expect(isDocumentHistory(history, projectId)).toBe(true);
    for (const entry of history.entries)
      for (const change of entry.changes)
        if (change.field === 'simulation') change.after = broken;
    expect(isDocumentHistory(history, projectId)).toBe(false);
  });

  it('is named in a save-state comparison, and a unit conversion waits for it', async () => {
    const model = new Model();
    const before = model.document;
    const study = await held(model);
    const named = { id: study.studyId, name: 'Pull' };
    const added = diffSaveStates(before, model.document);
    expect(added.identical).toBe(false);
    expect(added.studies.added).toEqual([named]);
    const first = model.document;
    model.manager.execute(
      commandFactories.updateSimulationStudy({
        study: { ...study, supports: [] }
      })
    );
    expect(diffSaveStates(first, model.document).studies.changed).toEqual([
      { ...named, changes: ['edited'] }
    ]);
    expect(convertDocumentUnits(model.document, 'inch')).toMatchObject({
      ok: false,
      refusals: [{ code: 'unsupported-area', subject: 'simulation' }]
    });
  });

  it('stays out of share links and diagnostics, and so do the words of a material', async () => {
    const model = new Model();
    await held(model);
    model.manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [model.plate],
        material: {
          kind: 'custom',
          densityKgPerM3: 2700,
          properties: { yieldStrengthMPa: { value: 250, source: 'Secret lab' } }
        }
      })
    );
    for (const shared of [
      sharedProjectSnapshotDocument(model.document),
      tweakableShareDocument(model.document)
    ])
      expect(JSON.stringify(shared)).not.toContain('study_a');
    const bundle = JSON.stringify(
      createProjectDiagnosticBundle(model.document, {
        commitSha: 'test',
        builtAt: '2027-01-02T00:00:00.000Z'
      } as never)
    );
    expect(bundle).not.toContain('study_a');
    expect(bundle).not.toContain('Secret lab');
  });
});

describe('a study’s part and faces', () => {
  it('stay through a dimension edit, where the faces moved', async () => {
    const model = new Model();
    const study = await held(model);
    model.manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [model.plate],
        material: STEEL
      })
    );
    const before = await model.resolve();
    expect(before.problems).toEqual([]);
    expect(before.material?.yieldStrengthMPa).toBe(250);
    const pulled = before.loads[0]!.faces[0]!.face;
    model.set('w', 35);
    const after = await model.resolve();
    expect(after.problems).toEqual([]);
    const moved = after.loads[0]!.faces[0]!;
    expect(moved.face.hash).not.toBe(pulled.hash);
    const body = await model.body(model.plate);
    expect(moved.face.hash).toBe(plane(body, 'x', 1).hash);
    expect(body.topology!.faces[moved.index]!.hash).toBe(moved.face.hash);
    // What is stored is still what was picked.
    expect(model.studies).toEqual([study]);
  });

  it('follow a later cut that remakes the body, and come back when it is deleted', async () => {
    const model = new Model();
    await held(model);
    const tool = model.box(
      'Notch',
      { width: 4, height: 20, depth: 3 },
      { x: 8, y: -5, z: 4 }
    );
    const cut = model.combine([model.plate, tool], 'subtract');
    const after = await model.resolve();
    expect(after.bodyId).toBe(cut);
    expect(after.supports[0]!.problem).toBeNull();
    expect(after.loads[0]!.problem).toBeNull();
    // A study added on the cut body is on the same part.
    const body = await model.body(cut);
    const ref = studyFaceRef(body, plane(body, 'z', -1).hash)!;
    model.manager.execute(
      commandFactories.addSimulationStudy({
        study: {
          ...PLAIN,
          bodyId: cut,
          supports: [{ itemId: item('s'), kind: 'sliding', faces: [ref] }],
          loads: []
        }
      })
    );
    expect(model.studies[1]!.bodyId).toBe(model.plate);
    const feature = Object.values(model.document.nodes).find(
      (node) => node.kind === 'feature' && node.bodyId === cut
    );
    if (feature?.kind !== 'feature') throw new Error('The cut is missing.');
    model.manager.execute(
      commandFactories.deleteFeature({ featureId: feature.featureId })
    );
    for (const index of [0, 1]) {
      const back = await model.resolve(index);
      expect(back.bodyId).toBe(model.plate);
      expect(back.supports[0]!.problem).toBeNull();
    }
  });

  it('show as broken when a cut takes the face away, and nothing takes its place', async () => {
    const model = new Model();
    const study = await held(model);
    const tool = model.box(
      'End',
      { width: 10, height: 20, depth: 20 },
      { x: 15, y: -5, z: -5 }
    );
    const cut = model.combine([model.plate, tool], 'subtract');
    const body = await model.body(cut);
    // There is a new end face, facing the same way.
    expect(plane(body, 'x', 1)).toBeDefined();
    const after = await model.resolve();
    expect(after.supports[0]!.problem).toBeNull();
    expect(after.loads[0]).toMatchObject({ faces: [], lostFaces: 1 });
    expect(after.problems).toContainEqual(
      expect.stringMatching(
        /^Load 1: One of its faces is no longer on the body/
      )
    );
    expect(model.studies).toEqual([study]);
  });

  it('go into a union from either side, and never to a copy or a piece', async () => {
    const model = new Model();
    const other = model.box(
      'Rib',
      { width: 20, height: 2, depth: 10 },
      { x: 0, y: 4, z: 0 }
    );
    model.manager.execute(
      commandFactories.transformBody({
        name: 'Copy',
        targetBodyId: model.plate,
        translation: { x: 0, y: 50, z: 0 },
        copy: true
      })
    );
    const copy = model.last();
    const joined = model.combine([model.plate, other], 'union');
    const at = (bodyId: BodyId, ...live: BodyId[]) =>
      simulationStudyBody(model.document, { bodyId }, (id) =>
        live.includes(id)
      );
    expect(at(model.plate, joined, copy)).toEqual({ ok: true, bodyId: joined });
    expect(at(other, joined, copy)).toEqual({ ok: true, bodyId: joined });
    expect(at(model.plate, copy)).toEqual({ ok: false, reason: 'missing' });
    model.manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: joined,
        plane: { origin: { x: 5, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      })
    );
    const pieces = model.document.bodyOrder.slice(-2);
    expect(at(model.plate, copy, ...pieces)).toEqual({
      ok: false,
      reason: 'split'
    });
    // Half a part is not the part, whatever became of the other half.
    expect(at(model.plate, copy, pieces[1]!)).toEqual({
      ok: false,
      reason: 'split'
    });
    expect(at(model.plate, copy)).toEqual({ ok: false, reason: 'missing' });
    // Put back together it is whole again; one piece used up is not.
    const block = model.box('Block', { width: 9, height: 9, depth: 9 });
    const notched = model.combine([block, pieces[0]!], 'subtract');
    expect(at(model.plate, copy, notched, pieces[1]!)).toEqual({
      ok: false,
      reason: 'split'
    });
    model.manager.undo();
    const whole = model.combine(pieces, 'union');
    expect(at(model.plate, copy, block, whole)).toEqual({
      ok: true,
      bodyId: whole
    });
  });

  it('follow thousands of steps, and end in a loop', () => {
    const nodes: ProjectDocument['nodes'] = {};
    const bodyOf = (index: number) => `body_${index}` as BodyId;
    const step = (index: number, from: number) => {
      const featureId = `feature_${index}` as FeatureId;
      nodes[`node_f${index}`] = {
        kind: 'feature',
        featureId,
        bodyId: bodyOf(index),
        data: { featureKind: 'fillet', targetBodyId: bodyOf(from) }
      } as unknown as ProjectDocument['nodes'][string];
      nodes[`node_b${index}`] = {
        kind: 'body',
        featureId,
        bodyId: bodyOf(index)
      } as unknown as ProjectDocument['nodes'][string];
    };
    const steps = 20_000;
    for (let index = 1; index <= steps; index += 1) step(index, index - 1);
    const at = (live: BodyId | null) =>
      simulationStudyBody(
        { nodes },
        { bodyId: bodyOf(0) },
        (id) => id === live
      );
    expect(at(bodyOf(steps))).toEqual({ ok: true, bodyId: bodyOf(steps) });
    expect(at(null)).toEqual({ ok: false, reason: 'missing' });
    // Body 1 made from the last one: no document should hold it.
    step(1, steps);
    nodes.node_extra = {
      kind: 'feature',
      featureId: 'feature_extra',
      bodyId: bodyOf(1),
      data: {
        featureKind: 'boolean',
        operation: 'union',
        targetBodyIds: [bodyOf(0), bodyOf(steps)]
      }
    } as unknown as ProjectDocument['nodes'][string];
    expect(at(null)).toEqual({ ok: false, reason: 'missing' });
  });

  it('name everything a solve still needs', async () => {
    const model = new Model();
    const body = await model.body(model.plate);
    model.manager.execute(
      commandFactories.addSimulationStudy({
        study: { ...PLAIN, bodyId: model.plate, supports: [], loads: [] }
      })
    );
    expect((await model.resolve()).problems).toEqual([
      'The body has no material.',
      'Add a support: nothing holds the body yet.',
      'Add a load: nothing acts on it yet.'
    ]);
    expect(
      resolveStudy(model.document, model.studies[0]!, {}).problems[0]
    ).toBe('The body of this study is no longer in the model.');
    expect(studyFaceRef(body, 1)).toBeNull();
  });

  it('let only flat faces along an axis slide', async () => {
    const model = new Model();
    model.manager.execute(
      commandFactories.addPrimitive({
        name: 'Pin',
        primitiveKind: 'cylinder',
        dimensions: { radius: 3, height: 10 }
      })
    );
    const pin = model.last();
    const body = await model.body(pin);
    const faces = body.topology!.faces;
    const side = faces.find(
      ({ geometry }) => geometry?.surfaceType === 'cylinder'
    )!;
    const cap = faces.find(
      ({ geometry }) => geometry?.surfaceType === 'plane'
    )!;
    model.manager.execute(
      commandFactories.addSimulationStudy({
        study: {
          ...PLAIN,
          bodyId: pin,
          supports: [cap, side].map((picked, index) => ({
            itemId: item(`slide${index}`),
            kind: 'sliding',
            faces: [studyFaceRef(body, picked.hash)!]
          }))
        }
      })
    );
    const { supports } = await model.resolve();
    expect(supports[0]!.problem).toBeNull();
    expect(supports[1]!.problem).toMatch(/needs flat faces/);
  });

  it('ask for the names a cut gives its faces, which an edit then keeps', async () => {
    const model = new Model();
    model.set('r', 3);
    model.manager.execute(
      commandFactories.addPrimitive({
        name: 'Ball',
        primitiveKind: 'sphere',
        dimensions: { radius: 'r' }
      })
    );
    const ball = model.last();
    model.manager.execute(
      commandFactories.transformBody({
        name: 'Move',
        targetBodyId: ball,
        translation: { x: 10, y: 5, z: 6 }
      })
    );
    const cut = model.combine([model.plate, ball], 'subtract');
    const body = await model.body(cut);
    const seat = body.topology!.faces.find(
      ({ geometry }) => geometry?.surfaceType === 'sphere'
    )!;
    model.manager.execute(
      commandFactories.addSimulationStudy({
        study: {
          ...PLAIN,
          bodyId: cut,
          supports: [
            {
              itemId: item('s'),
              kind: 'fixed',
              faces: [studyFaceRef(body, seat.hash)!]
            }
          ]
        }
      })
    );
    expect(simulationStudyPartBodies(model.document)).toEqual(
      [model.plate, cut].sort()
    );
    model.set('r', 3.5);
    const { supports } = await model.resolve();
    expect(supports[0]!.problem).toBeNull();
    expect(supports[0]!.faces[0]!.face.hash).not.toBe(seat.hash);
    const fresh = await createExactKernelAdapter();
    const unasked = resolveStudy(
      model.document,
      model.studies[0]!,
      (
        await fresh.syncDocument(
          model.document,
          undefined,
          undefined,
          undefined,
          { lineageDemand: [] }
        )
      ).bodyRepresentations
    );
    fresh.dispose();
    expect(unasked.supports[0]!.lostFaces).toBe(1);

    // Another tool would put another face under that name, so it is named.
    const node = Object.values(model.document.nodes).find(
      (entry) => entry.kind === 'feature' && entry.bodyId === cut
    );
    if (node?.kind !== 'feature') throw new Error('The cut is missing.');
    const other = model.box('Other', { width: 1, height: 1, depth: 1 });
    expect(
      booleanRepickBreaks(model.document, node.featureId, [model.plate, other])
    ).toContainEqual(expect.objectContaining({ holderName: 'Plain' }));
  });
});
