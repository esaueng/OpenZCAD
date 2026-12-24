import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addDrawingSheet,
  addDrawingView,
  addPrimitiveFeature,
  addSketchFeature,
  assertStorableDocument,
  createProjectDocument,
  DRAWING_SECTION_SCHEMA_VERSION,
  findSketch,
  GEAR_TEETH_SPAN_SCHEMA_VERSION,
  gearBody,
  getLatestSketchId,
  normalizeDocument,
  REVOLVE_PROFILE_SCHEMA_VERSION,
  revolveSketch,
  THREAD_SCHEMA_VERSION,
  threadBody,
  THROATED_WORM_WHEEL_SCHEMA_VERSION,
  updateFeature,
  type GearInput
} from '@openzcad/document-core';
import { computeSketchRegions } from '@openzcad/geometry';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type DocumentChange,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type FeatureId,
  type ProjectDocument,
  type SerializedCommand,
  type SketchProfileReference
} from '@openzcad/shared';
import { recordedBeforeV175 } from './support/pre-v175-revolve';

/**
 * #2964 (follow-up to #2574): the pre-v60 content that had no gate of its
 * own in `assertDocumentContentSchema` is refused in a document that claims
 * a schema older than the one that introduced it, wherever the document
 * carries it (nodes or drawings, retained undo history, a logged command or
 * patch), and accepted at that schema:
 *
 * - v38 U09 region revolves (`profile` on a revolve),
 * - v43 M14 throated worm wheels (`throated`, `outsideDiameter`),
 * - v47 D03 drawing section views (`DrawingView.section`),
 * - v53 M15 modeled screw threads (`featureKind: 'thread'`),
 * - v55 M14 partial-span teeth (`faceWidth`, `offset`, `anchor` on teeth cut
 *   into a body).
 *
 * Each boundary is the commit that first set the schema to it: #867 (v38),
 * #1052 (v43), #1083 (v47), #1149 (v53) and #1389 (v55).
 */

const clone = <T>(value: T): T => structuredClone(value);
const user = toUserId('user_pre_v60');

function versioned(
  document: ProjectDocument,
  version: unknown
): ProjectDocument {
  const copy = clone(document);
  Object.assign(copy, { schemaVersion: version });
  return copy;
}

function transaction(commands: SerializedCommand[]): SerializedCommand {
  return {
    kind: 'transaction',
    payload: commands,
    replayVersion: 1,
    label: 'Nested',
    timestamp: '2026-12-10T00:00:00.000Z'
  };
}

/** `commands` logged on `base`, the first nested in transactions. */
function logged(
  base: ProjectDocument,
  version: number,
  ...commands: SerializedCommand[]
): ProjectDocument {
  const document = versioned(base, version);
  delete document.editHistory;
  const [first, ...rest] = commands;
  document.commandLog = [transaction([transaction([first!])]), ...rest];
  return document;
}

/** `commands` only in an undo log splice of `base`. */
function loggedInHistory(
  base: ProjectDocument,
  version: number,
  commands: SerializedCommand[]
): ProjectDocument {
  const document = versioned(base, version);
  document.commandLog = [];
  document.editHistory = {
    schemaVersion: 1,
    projectId: document.projectId,
    actorUserId: document.ownerUserId,
    entries: [
      {
        id: 'entry_logged',
        label: 'Add',
        changes: [
          {
            kind: 'splice',
            field: 'commandLog',
            index: 0,
            before: commands,
            after: []
          }
        ]
      }
    ],
    cursor: 1,
    trimmed: 0
  };
  return document;
}

/** `made` with its log and undo history dropped: only the state carries it. */
function inState(made: ProjectDocument, version: number): ProjectDocument {
  const document = versioned(made, version);
  delete document.editHistory;
  return { ...document, commandLog: [] };
}

/** `base` with `change` its only undo entry (the content deleted). */
function inHistory(
  base: ProjectDocument,
  version: number,
  change: DocumentChange
): ProjectDocument {
  const document = versioned(base, version);
  document.commandLog = [];
  document.editHistory = {
    schemaVersion: 1,
    projectId: document.projectId,
    actorUserId: document.ownerUserId,
    entries: [{ id: 'entry_deleted', label: 'Delete', changes: [change] }],
    cursor: 1,
    trimmed: 0
  };
  return document;
}

function nodeChange(
  made: ProjectDocument,
  featureKind: string
): DocumentChange {
  const node = Object.values(made.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.data.featureKind === featureKind
  );
  if (!node) throw new Error(`Expected a ${featureKind} feature.`);
  return {
    kind: 'value',
    field: 'nodes',
    key: node.id,
    before: clone(node),
    after: undefined
  };
}

function featureIdOf(made: ProjectDocument, featureKind: string): FeatureId {
  const node = Object.values(made.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.data.featureKind === featureKind
  );
  if (!node || node.kind !== 'feature')
    throw new Error(`Expected a ${featureKind} feature.`);
  return node.featureId;
}

function patch(
  from: SerializedCommand,
  featureId: FeatureId,
  data: Record<string, unknown>
): SerializedCommand {
  return { ...from, kind: 'feature.update', payload: { featureId, data } };
}

function refuses(document: ProjectDocument, error: RegExp): void {
  const before = clone(document);
  expect(() => normalizeDocument(document)).toThrow(error);
  expect(() => new CommandManager(document)).toThrow(error);
  expect(() => replayCommands(document, [])).toThrow(error);
  expect(() => assertStorableDocument(document)).toThrow();
  expect(document).toEqual(before);
}

function accepts(document: ProjectDocument): void {
  const before = clone(document);
  const normalized = normalizeDocument(document);
  expect(normalized.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
  expect(normalized.nodes).toEqual(before.nodes);
  expect(normalized.commandLog).toEqual(before.commandLog);
  expect(normalized.editHistory).toEqual(before.editHistory);
  expect(normalized.drawings).toEqual(before.drawings);
}

// ---------------------------------------------------------------- v38

describe('a revolve of a sketch region needs schema v38', () => {
  const error = new RegExp(
    `Revolves of a sketch region require project schema v${REVOLVE_PROFILE_SCHEMA_VERSION}`
  );
  const older = REVOLVE_PROFILE_SCHEMA_VERSION - 1;

  /** An annulus drawn as four lines, as the sketch tools draw it. */
  function sketched(): ProjectDocument {
    return addSketchFeature(createProjectDocument('U09', user), {
      name: 'Profile',
      plane: 'XZ',
      offset: 0,
      objects: [
        { objectKind: 'line', x1: 2, y1: 0, x2: 3, y2: 0 },
        { objectKind: 'line', x1: 3, y1: 0, x2: 3, y2: 1 },
        { objectKind: 'line', x1: 3, y1: 1, x2: 2, y2: 1 },
        { objectKind: 'line', x1: 2, y1: 1, x2: 2, y2: 0 }
      ]
    }).document;
  }

  function region(document: ProjectDocument): SketchProfileReference {
    const sketch = findSketch(document, getLatestSketchId(document)!)!;
    const objects = sketch.objectIds.map((id) => {
      const node = document.nodes[id];
      if (node?.kind !== 'sketch-object') throw new Error('missing object');
      return { id, data: node.data };
    });
    const [cell] = computeSketchRegions(objects, (value) => Number(value));
    return {
      profileId: cell!.profileId,
      regionFingerprint: cell!.regionFingerprint,
      samplePoint: cell!.samplePoint,
      sourceArea: cell!.area,
      sourceEntityIds: cell!.sourceEntityIds,
      ...(cell!.sourceBoundaryLoops
        ? { sourceBoundaryLoops: cell!.sourceBoundaryLoops }
        : {})
    };
  }

  function revolve(withProfile: boolean) {
    const base = sketched();
    const command = recordedBeforeV175(
      commandFactories.revolveSketch({
        name: 'Revolve',
        sketchId: getLatestSketchId(base)!,
        axis: 'vertical',
        ...(withProfile ? { profile: region(base) } : {})
      })
    );
    const manager = new CommandManager(base);
    manager.execute(command);
    return {
      base,
      made: manager.document,
      command: manager.document.commandLog.at(-1)!,
      profile: region(base)
    };
  }

  /** A v37 revolve, then an untagged patch giving it a region. */
  function patched(version: number, tagged = false) {
    const { base, made, command, profile } = revolve(false);
    return logged(
      base,
      version,
      command,
      patch(command, featureIdOf(made, 'revolve'), {
        ...(tagged ? { featureKind: 'revolve' } : {}),
        profile
      })
    );
  }

  it('refuses one in the nodes, undo history, log and patches below v38', () => {
    const { base, made, command } = revolve(true);
    refuses(inState(made, older), error);
    refuses(inHistory(base, older, nodeChange(made, 'revolve')), error);
    refuses(logged(base, older, command), error);
    refuses(loggedInHistory(base, older, [command]), error);
    refuses(patched(older), error);
    refuses(patched(older, true), error);
  });

  it('accepts a revolve of the whole sketch below v38', () => {
    const { made, base, command } = revolve(false);
    accepts(inState(made, older));
    accepts(logged(base, older, command));
  });

  it('accepts every carrier at v38', () => {
    const version = REVOLVE_PROFILE_SCHEMA_VERSION;
    const { base, made, command } = revolve(true);
    accepts(inState(made, version));
    accepts(inHistory(base, version, nodeChange(made, 'revolve')));
    accepts(logged(base, version, command));
    accepts(loggedInHistory(base, version, [command]));
    accepts(patched(version));
  });

  it('is not written into a document claiming v37', () => {
    const { base, made, profile } = revolve(false);
    const sketchId = getLatestSketchId(base)!;
    const old = versioned(base, older);
    expect(() =>
      revolveSketch(old, {
        name: 'Revolve',
        sketchId,
        axis: 'vertical',
        profile
      })
    ).toThrow(error);
    expect(() =>
      updateFeature(versioned(made, older), {
        featureId: featureIdOf(made, 'revolve'),
        data: { profile }
      })
    ).toThrow(error);
  });
});

// ---------------------------------------------------------------- v43

describe('a throated worm wheel needs schema v43', () => {
  const error = new RegExp(
    `Throated worm wheels require project schema v${THROATED_WORM_WHEEL_SCHEMA_VERSION}`
  );
  const older = THROATED_WORM_WHEEL_SCHEMA_VERSION - 1;
  const wheel: GearInput = {
    name: 'Wheel',
    gearType: 'worm-wheel',
    sizing: 'module',
    pitch: 2,
    teeth: 30,
    mateTeeth: 2,
    diameterFactor: 10,
    faceWidth: 10,
    origin: { x: 0, y: 0, z: 0 },
    axis: { x: 0, y: 0, z: 1 }
  };
  const base = createProjectDocument('M14 throat', user);

  function made(input: GearInput) {
    const manager = new CommandManager(base);
    manager.execute(commandFactories.gearBody(input));
    return {
      made: manager.document,
      command: manager.document.commandLog.at(-1)!
    };
  }

  it.each([
    ['throated', { throated: true, outsideDiameter: 66 }],
    ['throated, at the default outside diameter', { throated: true }]
  ])('refuses a %s wheel below v43 and accepts it there', (_label, fields) => {
    const gear = made({ ...wheel, ...fields });
    for (const [version, check] of [
      [older, (document: ProjectDocument) => refuses(document, error)],
      [THROATED_WORM_WHEEL_SCHEMA_VERSION, accepts]
    ] as const) {
      check(inState(gear.made, version));
      check(inHistory(base, version, nodeChange(gear.made, 'gear')));
      check(logged(base, version, gear.command));
      check(loggedInHistory(base, version, [gear.command]));
    }
  });

  it('refuses a patch that throats a v42 wheel, however it is named', () => {
    const plain = made(wheel);
    const featureId = featureIdOf(plain.made, 'gear');
    for (const data of [
      { throated: true },
      { featureKind: 'gear', throated: true, outsideDiameter: 66 }
    ]) {
      refuses(
        logged(
          base,
          older,
          plain.command,
          patch(plain.command, featureId, data)
        ),
        error
      );
      accepts(
        logged(
          base,
          THROATED_WORM_WHEEL_SCHEMA_VERSION,
          plain.command,
          patch(plain.command, featureId, data)
        )
      );
    }
  });

  it('accepts a plain worm wheel at v42', () => {
    const plain = made(wheel);
    accepts(inState(plain.made, older));
    accepts(logged(base, older, plain.command));
  });

  it('is not written into a document claiming v42', () => {
    const old = versioned(base, older);
    expect(() =>
      gearBody(old, { ...wheel, throated: true, outsideDiameter: 66 })
    ).toThrow(error);
    const added = gearBody(old, wheel);
    expect(() =>
      updateFeature(added.document, {
        featureId: featureIdOf(added.document, 'gear'),
        data: { throated: true }
      })
    ).toThrow(error);
  });
});

// ---------------------------------------------------------------- v47

describe('a drawing section view needs schema v47', () => {
  const error = new RegExp(
    `Section views require project schema v${DRAWING_SECTION_SCHEMA_VERSION}`
  );
  const older = DRAWING_SECTION_SCHEMA_VERSION - 1;
  const sheetId = 'dsht_pre_v60' as DrawingSheetId;
  const frontId = 'dvw_front' as DrawingViewId;
  const sectionId = 'dvw_section' as DrawingViewId;

  const modelled = addPrimitiveFeature(
    createProjectDocument('D03 section', user),
    {
      name: 'Body',
      primitiveKind: 'cylinder',
      dimensions: { radius: 10, height: 30 }
    }
  );
  const bodyId = modelled.bodyOrder.at(-1)!;

  function view(
    viewId: DrawingViewId,
    orientation: DrawingView['orientation'],
    extra: Partial<DrawingView> = {}
  ): DrawingView {
    return {
      viewId,
      orientation,
      bodyIds: [bodyId],
      centerMm: { x: 120, y: 150 },
      hiddenLines: false,
      ...extra
    };
  }

  const section = view(sectionId, 'right', {
    centerMm: { x: 260, y: 150 },
    section: { sourceViewId: frontId, label: 'A', depth: 0 }
  });

  function sheet(views: DrawingView[]): DrawingSheet {
    return {
      sheetId,
      name: 'Sections',
      paper: { size: 'A3', orientation: 'landscape' },
      scale: { numerator: 1, denominator: 1 },
      projectionAngle: 'third',
      titleBlock: {},
      source: { fingerprint: 'test' },
      views
    };
  }

  /** A sheet with only the front view, logged. */
  function plain() {
    const manager = new CommandManager(modelled);
    manager.execute(
      commandFactories.addDrawingSheet({
        sheet: sheet([view(frontId, 'front')])
      })
    );
    return {
      made: manager.document,
      command: manager.document.commandLog.at(-1)!
    };
  }

  /** A sheet with section A–A on the front view, logged as one sheet add. */
  function sectioned() {
    const manager = new CommandManager(modelled);
    manager.execute(
      commandFactories.addDrawingSheet({
        sheet: sheet([view(frontId, 'front'), section])
      })
    );
    return {
      made: manager.document,
      command: manager.document.commandLog.at(-1)!
    };
  }

  /** The front sheet, then the section view added to it. */
  function viewAdded() {
    const front = plain();
    const manager = new CommandManager(front.made);
    manager.execute(
      commandFactories.addDrawingView({ sheetId, view: section })
    );
    return [front.command, manager.document.commandLog.at(-1)!] as const;
  }

  function drawingsChange(made: ProjectDocument): DocumentChange {
    return {
      kind: 'value',
      field: 'drawings',
      before: clone(made.drawings),
      after: undefined
    };
  }

  it('refuses one in the drawings, undo history and log below v47', () => {
    const { made, command } = sectioned();
    refuses(inState(made, older), error);
    refuses(inHistory(modelled, older, drawingsChange(made)), error);
    refuses(logged(modelled, older, command), error);
    refuses(loggedInHistory(modelled, older, [command]), error);
    const [front, added] = viewAdded();
    refuses(logged(modelled, older, front, added), error);
    const moved: SerializedCommand = {
      ...added,
      kind: 'drawing.view.update',
      payload: { sheetId, viewId: sectionId, sectionDepth: 2 }
    };
    refuses(logged(modelled, older, front, moved), error);
  });

  it('accepts a sheet without a section below v47', () => {
    const { made, command } = plain();
    accepts(inState(made, older));
    accepts(logged(modelled, older, command));
  });

  it('accepts every carrier at v47', () => {
    const version = DRAWING_SECTION_SCHEMA_VERSION;
    const { made, command } = sectioned();
    accepts(inState(made, version));
    accepts(inHistory(modelled, version, drawingsChange(made)));
    accepts(logged(modelled, version, command));
    accepts(loggedInHistory(modelled, version, [command]));
    const [front, added] = viewAdded();
    accepts(logged(modelled, version, front, added));
  });

  it('is not written into a document claiming v46', () => {
    const old = versioned(modelled, older);
    expect(() =>
      addDrawingSheet(old, { sheet: sheet([view(frontId, 'front'), section]) })
    ).toThrow(error);
    const fronted = addDrawingSheet(old, {
      sheet: sheet([view(frontId, 'front')])
    });
    expect(() => addDrawingView(fronted, { sheetId, view: section })).toThrow(
      error
    );
  });
});

// ---------------------------------------------------------------- v53

describe('a modeled screw thread needs schema v53', () => {
  const error = new RegExp(
    `Screw threads require project schema v${THREAD_SCHEMA_VERSION}`
  );
  const older = THREAD_SCHEMA_VERSION - 1;
  const base = addPrimitiveFeature(createProjectDocument('M15 thread', user), {
    name: 'Shank',
    primitiveKind: 'cylinder',
    dimensions: { radius: 3, height: 8 }
  });
  const bodyId = base.bodyOrder[0]!;

  function threaded() {
    const manager = new CommandManager(base);
    manager.execute(
      commandFactories.threadBody({
        name: 'Thread',
        targetBodyId: bodyId,
        faceHash: 7,
        profile: 'iso-metric'
      })
    );
    return {
      made: manager.document,
      command: manager.document.commandLog.at(-1)!
    };
  }

  it('refuses one in the nodes, undo history, log and a tagged patch below v53', () => {
    const { made, command } = threaded();
    refuses(inState(made, older), error);
    refuses(inHistory(base, older, nodeChange(made, 'thread')), error);
    refuses(logged(base, older, command), error);
    refuses(loggedInHistory(base, older, [command]), error);
    refuses(
      logged(
        base,
        older,
        patch(command, featureIdOf(made, 'thread'), {
          featureKind: 'thread',
          pitch: 1
        })
      ),
      error
    );
  });

  it('accepts every carrier at v53', () => {
    const version = THREAD_SCHEMA_VERSION;
    const { made, command } = threaded();
    accepts(inState(made, version));
    accepts(inHistory(base, version, nodeChange(made, 'thread')));
    accepts(logged(base, version, command));
    accepts(loggedInHistory(base, version, [command]));
  });

  it('is not written into a document claiming v52', () => {
    expect(() =>
      threadBody(versioned(base, older), {
        name: 'Thread',
        targetBodyId: bodyId,
        faceHash: 7,
        profile: 'iso-metric'
      })
    ).toThrow(error);
  });
});

// ---------------------------------------------------------------- v55

describe('teeth over part of a body face need schema v55', () => {
  const error = new RegExp(
    `Gear teeth over part of a face require project schema v${GEAR_TEETH_SPAN_SCHEMA_VERSION}`
  );
  const older = GEAR_TEETH_SPAN_SCHEMA_VERSION - 1;
  const base = addPrimitiveFeature(createProjectDocument('M14 span', user), {
    name: 'Blank',
    primitiveKind: 'cylinder',
    dimensions: { radius: 11, height: 12 }
  });
  const teeth: GearInput = {
    name: 'Teeth',
    gearType: 'external',
    sizing: 'module',
    teeth: 20,
    targetBodyId: base.bodyOrder[0]!,
    faceHash: 1
  };
  const newGear: GearInput = {
    name: 'Gear',
    gearType: 'external',
    sizing: 'module',
    pitch: 2,
    teeth: 20,
    faceWidth: 5,
    origin: { x: 0, y: 0, z: 0 },
    axis: { x: 0, y: 0, z: 1 }
  };

  function made(input: GearInput) {
    const manager = new CommandManager(base);
    manager.execute(commandFactories.gearBody(input));
    return {
      made: manager.document,
      command: manager.document.commandLog.at(-1)!
    };
  }

  it.each([
    ['a length', { faceWidth: 6 }],
    ['an offset', { offset: 3 }],
    ['an anchor', { anchor: 'end' as const }],
    ['all three', { faceWidth: 6, offset: 3, anchor: 'end' as const }]
  ])(
    'refuses teeth on a body with %s below v55 and accepts them there',
    (_label, span) => {
      const gear = made({ ...teeth, ...span });
      for (const [version, check] of [
        [older, (document: ProjectDocument) => refuses(document, error)],
        [GEAR_TEETH_SPAN_SCHEMA_VERSION, accepts]
      ] as const) {
        check(inState(gear.made, version));
        check(inHistory(base, version, nodeChange(gear.made, 'gear')));
        check(logged(base, version, gear.command));
        check(loggedInHistory(base, version, [gear.command]));
      }
    }
  );

  it('accepts whole-face teeth and a new gear face width below v55', () => {
    for (const input of [teeth, newGear]) {
      const gear = made(input);
      accepts(inState(gear.made, older));
      accepts(logged(base, older, gear.command));
    }
  });

  it('refuses a patch giving teeth on a body a span, however it is named', () => {
    const gear = made(teeth);
    const featureId = featureIdOf(gear.made, 'gear');
    for (const data of [
      { faceWidth: 6 },
      { offset: 2 },
      { featureKind: 'gear', anchor: 'end' }
    ]) {
      for (const document of [
        logged(base, older, gear.command, patch(gear.command, featureId, data)),
        // The gear only in the nodes; the patch alone in the log.
        {
          ...inState(gear.made, older),
          commandLog: [patch(gear.command, featureId, data)]
        }
      ])
        refuses(document, error);
      accepts(
        logged(
          base,
          GEAR_TEETH_SPAN_SCHEMA_VERSION,
          gear.command,
          patch(gear.command, featureId, data)
        )
      );
    }
  });

  it('reads a face width patch by the gear it edits', () => {
    const gear = made(newGear);
    const featureId = featureIdOf(gear.made, 'gear');
    accepts(
      logged(
        base,
        older,
        gear.command,
        patch(gear.command, featureId, { faceWidth: 8 })
      )
    );
  });

  it('leaves a thread patch at v53 to the thread', () => {
    // `offset` and `anchor` are a thread's fields too, since v53.
    const manager = new CommandManager(base);
    manager.execute(
      commandFactories.threadBody({
        name: 'Thread',
        targetBodyId: base.bodyOrder[0]!,
        faceHash: 7,
        profile: 'iso-metric'
      })
    );
    const command = manager.document.commandLog.at(-1)!;
    const featureId = featureIdOf(manager.document, 'thread');
    accepts(
      logged(
        base,
        THREAD_SCHEMA_VERSION,
        command,
        patch(command, featureId, { offset: 1, anchor: 'end', length: 4 })
      )
    );
  });

  it('is not written into a document claiming v54', () => {
    const old = versioned(base, older);
    expect(() => gearBody(old, { ...teeth, faceWidth: 6 })).toThrow(error);
    expect(() => gearBody(old, { ...teeth, offset: 2 })).toThrow(error);
    const added = gearBody(old, teeth);
    const featureId = featureIdOf(added.document, 'gear');
    for (const data of [{ faceWidth: 6 }, { anchor: 'end' }])
      expect(() =>
        updateFeature(added.document, { featureId, data: data as never })
      ).toThrow(error);
    // A new gear's face width is v40 content.
    const fresh = gearBody(old, newGear);
    expect(() =>
      updateFeature(fresh.document, {
        featureId: featureIdOf(fresh.document, 'gear'),
        data: { faceWidth: 8 }
      })
    ).not.toThrow();
  });

  // Review findings (#3109): a reused feature id is judged where it sits,
  // and a merged patch is judged as the gear it leaves.
  function reused(command: SerializedCommand, featureId: FeatureId) {
    const copy = clone(command);
    (copy.payload as { ids: { featureId: FeatureId } }).ids.featureId =
      featureId;
    return copy;
  }
  const deleted = (from: SerializedCommand, featureId: FeatureId) =>
    ({
      ...from,
      kind: 'feature.delete',
      payload: { featureId }
    }) as SerializedCommand;

  it('reads a reused id by the gear it named at the patch', () => {
    // A new gear's width edited, the gear deleted, and its id made again as
    // whole-face teeth on a body: the edit was a new gear's, v40 content.
    const fresh = made(newGear);
    const id = featureIdOf(fresh.made, 'gear');
    const onBody = reused(made(teeth).command, id);
    accepts(
      logged(
        base,
        older,
        fresh.command,
        patch(fresh.command, id, { faceWidth: 8 }),
        deleted(fresh.command, id),
        onBody
      )
    );
    // The same edit after the teeth is theirs.
    refuses(
      logged(
        base,
        older,
        fresh.command,
        deleted(fresh.command, id),
        onBody,
        patch(fresh.command, id, { faceWidth: 8 })
      ),
      error
    );
  });

  it('leaves an id the document holds as two kinds unjudged out of place', () => {
    // A thread's offset edit, kept alone in an undo splice, on an id the
    // document has since made whole-face teeth: nothing says which it was.
    const manager = new CommandManager(base);
    manager.execute(
      commandFactories.threadBody({
        name: 'Thread',
        targetBodyId: base.bodyOrder[0]!,
        faceHash: 7,
        profile: 'iso-metric'
      })
    );
    const thread = manager.document.commandLog.at(-1)!;
    const id = featureIdOf(manager.document, 'thread');
    const edit = patch(thread, id, { offset: 1, anchor: 'end' });
    const gear = made(teeth);
    const document = versioned(gear.made, THREAD_SCHEMA_VERSION + 1);
    for (const node of Object.values(document.nodes))
      if (node.kind === 'feature' && node.featureKind === 'gear')
        node.featureId = id;
    document.commandLog = [
      thread,
      edit,
      deleted(thread, id),
      reused(gear.command, id)
    ];
    document.editHistory = {
      schemaVersion: 1,
      projectId: document.projectId,
      actorUserId: document.ownerUserId,
      entries: [
        {
          id: 'entry_edit',
          label: 'Edit thread',
          changes: [
            {
              kind: 'splice',
              field: 'commandLog',
              index: 1,
              before: [],
              after: [clone(edit)]
            }
          ]
        }
      ],
      cursor: 1,
      trimmed: 0
    };
    accepts(document);
  });

  it('judges a patch by the gear it leaves', () => {
    // Raw, unvalidated: a target body under a new gear's face width.
    const fresh = gearBody(versioned(base, older), newGear);
    expect(() =>
      updateFeature(fresh.document, {
        featureId: featureIdOf(fresh.document, 'gear'),
        data: { targetBodyId: base.bodyOrder[0]!, faceHash: 1 }
      })
    ).toThrow(error);
  });

  // Re-check findings (#3109).
  const cleared = (
    from: SerializedCommand,
    featureId: FeatureId,
    data: Record<string, unknown> = {}
  ): SerializedCommand => ({
    ...from,
    kind: 'feature.update',
    payload: { featureId, data, clearData: ['faceWidth'] }
  });

  it('refuses a patch setting a width it clears, as a load would', () => {
    const added = gearBody(versioned(base, older), teeth);
    const featureId = featureIdOf(added.document, 'gear');
    expect(() =>
      updateFeature(added.document, {
        featureId,
        data: { faceWidth: 6 },
        clearData: ['faceWidth']
      })
    ).toThrow(error);
    const gear = made(teeth);
    const id = featureIdOf(gear.made, 'gear');
    refuses(
      logged(
        base,
        older,
        gear.command,
        cleared(gear.command, id, { faceWidth: 6 })
      ),
      error
    );
  });

  it('reads an undo splice after the log it was spliced into', () => {
    // A new gear, deleted, its id made again as whole-face teeth; then a
    // width set and cleared on the teeth, kept only as a redo splice.
    const fresh = made(newGear);
    const id = featureIdOf(fresh.made, 'gear');
    const onBody = reused(made(teeth).command, id);
    const edit = transaction([
      patch(fresh.command, id, { faceWidth: 6 }),
      cleared(fresh.command, id)
    ]);
    const withSplice = (index: number) => {
      const document = logged(base, older, fresh.command);
      document.commandLog = [fresh.command, deleted(fresh.command, id), onBody];
      document.editHistory = {
        schemaVersion: 1,
        projectId: document.projectId,
        actorUserId: document.ownerUserId,
        entries: [
          {
            id: 'entry_width',
            label: 'Width',
            changes: [
              {
                kind: 'splice',
                field: 'commandLog',
                index,
                before: [],
                after: [clone(edit)]
              }
            ]
          }
        ],
        cursor: 0,
        trimmed: 0
      };
      return document;
    };
    refuses(withSplice(3), error);
    // Spliced in before the delete, the same edit is the new gear's.
    accepts(withSplice(1));
  });

  it('refuses a target body given under a width the gear holds', () => {
    // Unvalidated, as replay runs it: the retarget leaves a span on a body.
    const fresh = made(newGear);
    const id = featureIdOf(fresh.made, 'gear');
    const retarget = patch(fresh.command, id, {
      targetBodyId: base.bodyOrder[0]!,
      faceHash: 1
    });
    refuses(
      logged(base, older, fresh.command, retarget, cleared(fresh.command, id)),
      error
    );
    accepts(
      logged(base, older, fresh.command, cleared(fresh.command, id), retarget)
    );
  });

  it('rebuilds no log from an undo entry that does not fit it', () => {
    // A redo entry retargeting the gear (clearing its width) replaces a
    // command the log holds only if it matches, as redo itself checks; a
    // later width edit is read after it only then.
    const fresh = made(newGear);
    const id = featureIdOf(fresh.made, 'gear');
    const pitch = (value: number) => patch(fresh.command, id, { pitch: value });
    const retarget = cleared(fresh.command, id, {
      targetBodyId: base.bodyOrder[0]!,
      faceHash: 1
    });
    const withRedo = (replaced: SerializedCommand) => {
      const document = logged(base, older, fresh.command);
      document.commandLog = [fresh.command, pitch(2)];
      document.editHistory = {
        schemaVersion: 1,
        projectId: document.projectId,
        actorUserId: document.ownerUserId,
        entries: [
          {
            id: 'entry_retarget',
            label: 'Retarget',
            changes: [
              {
                kind: 'splice',
                field: 'commandLog',
                index: 1,
                before: [clone(replaced)],
                after: [clone(retarget)]
              }
            ]
          },
          {
            id: 'entry_width',
            label: 'Width',
            changes: [
              {
                kind: 'splice',
                field: 'commandLog',
                index: 2,
                before: [],
                after: [patch(fresh.command, id, { faceWidth: 8 })]
              }
            ]
          }
        ],
        cursor: 0,
        trimmed: 0
      };
      return document;
    };
    // Stale: the log holds pitch 2, the entry expects pitch 3.
    accepts(withRedo(pitch(3)));
    // Fitting: redone, the width edit lands on the teeth.
    refuses(withRedo(pitch(2)), error);
  });

  it('keeps rebuilding past an undo entry that does not fit', () => {
    // Retargeted onto a body (its width cleared), then a pitch edit. A stale
    // redo entry expects another pitch; a later redo splice sets a width on
    // the teeth, after commands the stale entry never touched.
    const fresh = made(newGear);
    const id = featureIdOf(fresh.made, 'gear');
    const pitch = (value: number) => patch(fresh.command, id, { pitch: value });
    const retarget = cleared(fresh.command, id, {
      targetBodyId: base.bodyOrder[0]!,
      faceHash: 1
    });
    const document = logged(base, older, fresh.command);
    document.commandLog = [fresh.command, retarget, pitch(2)];
    document.editHistory = {
      schemaVersion: 1,
      projectId: document.projectId,
      actorUserId: document.ownerUserId,
      entries: [
        {
          id: 'entry_stale',
          label: 'Pitch',
          changes: [
            {
              kind: 'splice',
              field: 'commandLog',
              index: 2,
              before: [clone(pitch(3))],
              after: [clone(pitch(4))]
            }
          ]
        },
        {
          id: 'entry_width',
          label: 'Width',
          changes: [
            {
              kind: 'splice',
              field: 'commandLog',
              index: 3,
              before: [],
              after: [patch(fresh.command, id, { faceWidth: 6 })]
            }
          ]
        }
      ],
      cursor: 0,
      trimmed: 0
    };
    refuses(document, error);
  });
});

describe('a patch carrying a field only a thread has needs schema v53', () => {
  const error = new RegExp(
    `Screw threads require project schema v${THREAD_SCHEMA_VERSION}`
  );
  const base = createProjectDocument('M15 untagged', user);
  const edit: SerializedCommand = {
    kind: 'feature.update',
    payload: {
      featureId: 'feat_unknown_thread',
      data: { chamferStart: true }
    },
    replayVersion: 1,
    label: 'Edit thread',
    timestamp: '2026-12-10T00:00:00.000Z'
  };

  it('refuses it below v53, alone in an undo splice, and accepts it there', () => {
    refuses(loggedInHistory(base, THREAD_SCHEMA_VERSION - 1, [edit]), error);
    refuses(logged(base, THREAD_SCHEMA_VERSION - 1, edit), error);
    accepts(loggedInHistory(base, THREAD_SCHEMA_VERSION, [edit]));
  });
});
