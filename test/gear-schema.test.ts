import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  assertGearContentSchema,
  assertStorableDocument,
  BEVEL_GEAR_SCHEMA_VERSION,
  createProjectDocument,
  GEAR_SCHEMA_VERSION,
  gearBody,
  normalizeDocument,
  updateFeature,
  type GearInput
} from '@openzcad/document-core';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type DocumentChange,
  type GearType,
  type ProjectDocument,
  type SerializedCommand
} from '@openzcad/shared';

/**
 * M14 (#2574): a gear (schema v40) and each later gear kind — a straight
 * bevel gear (v41) first among them — is refused in a document that claims
 * an older schema, wherever the document carries it: its nodes, its retained
 * undo history, or a feature command's payload. An older reader has no
 * builder for the kind, so normalizing the claim to current would rebuild a
 * gear the claimed schema cannot hold.
 */

const bevelError = new RegExp(
  `Bevel gears require project schema v${BEVEL_GEAR_SCHEMA_VERSION} or newer`
);
const bevel: GearInput = {
  name: 'Bevel 1',
  gearType: 'bevel',
  sizing: 'module',
  pitch: 2,
  teeth: 20,
  mateTeeth: 40,
  faceWidth: 5,
  origin: { x: 0, y: 0, z: 0 },
  axis: { x: 0, y: 0, z: 1 }
};
const clone = <T>(value: T): T => structuredClone(value);

function versioned(
  document: ProjectDocument,
  version: unknown
): ProjectDocument {
  const copy = clone(document);
  Object.assign(copy, { schemaVersion: version });
  return copy;
}

/** A document with a bevel gear made by its command, so both carry it. */
function geared() {
  const manager = new CommandManager(
    createProjectDocument('Gear schema', toUserId('user_gear_schema'))
  );
  manager.execute(commandFactories.gearBody(bevel));
  const document = manager.document;
  const node = Object.values(document.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.data.featureKind === 'gear'
  );
  if (!node || node.kind !== 'feature') throw new Error('Expected a gear.');
  return { document, node };
}

/** The bevel gear only in the nodes (no log or undo history carries it). */
function inNodes(version: unknown): ProjectDocument {
  const document = versioned(geared().document, version);
  delete document.editHistory;
  return { ...document, commandLog: [] };
}

/** The bevel gear only in the undo history of a document without it. */
function inHistory(version: unknown): ProjectDocument {
  const { node } = geared();
  const base = versioned(
    createProjectDocument('Gear schema', toUserId('user_gear_schema')),
    version
  );
  const change: DocumentChange = {
    kind: 'value',
    field: 'nodes',
    key: node.id,
    before: clone(node),
    after: undefined
  };
  base.editHistory = {
    schemaVersion: 1,
    projectId: base.projectId,
    actorUserId: base.ownerUserId,
    entries: [{ id: 'gear_entry', label: 'Delete gear', changes: [change] }],
    cursor: 1,
    trimmed: 0
  };
  return base;
}

function transaction(commands: SerializedCommand[]): SerializedCommand {
  return {
    kind: 'transaction',
    payload: commands,
    replayVersion: 1,
    label: 'Nested gear',
    timestamp: '2026-12-09T00:00:00.000Z'
  };
}

/** The bevel gear only in a command payload, nested in transactions. */
function inCommand(version: unknown, command: SerializedCommand) {
  const document = versioned(
    createProjectDocument('Gear schema', toUserId('user_gear_schema')),
    version
  );
  document.commandLog = [transaction([transaction([command])])];
  return document;
}

/** A patch that turns a gear into a bevel gear without naming its kind. */
function untaggedPatch(): SerializedCommand {
  const { document, node } = geared();
  return {
    ...document.commandLog.at(-1)!,
    kind: 'feature.update',
    payload: {
      featureId: node.featureId,
      data: { gearType: 'bevel', mateTeeth: 40 }
    }
  };
}

function refuses(document: ProjectDocument, error: RegExp) {
  const before = clone(document);
  expect(() => normalizeDocument(document)).toThrow(error);
  expect(() => new CommandManager(document)).toThrow(error);
  expect(() => replayCommands(document, [])).toThrow(error);
  expect(() => assertStorableDocument(document)).toThrow();
  expect(document).toEqual(before);
}

describe('bevel gears need schema v41 (#2574)', () => {
  const older = BEVEL_GEAR_SCHEMA_VERSION - 1;

  it('refuses a bevel gear node in a document claiming v40', () => {
    refuses(inNodes(older), bevelError);
  });

  it('refuses a bevel gear retained in undo history claiming v40', () => {
    refuses(inHistory(older), bevelError);
  });

  it('refuses a logged bevel gear command claiming v40', () => {
    refuses(
      inCommand(older, commandFactories.gearBody(bevel).serialize()),
      bevelError
    );
  });

  it('refuses a logged patch that makes a gear a bevel gear, however named', () => {
    refuses(inCommand(older, untaggedPatch()), bevelError);
    const patch = untaggedPatch();
    (patch.payload as { data: Record<string, unknown> }).data.featureKind =
      'gear';
    refuses(inCommand(older, patch), bevelError);
  });

  it('refuses a logged bevel gear command in undo history claiming v40', () => {
    const document = inCommand(older, transaction([]));
    document.commandLog = [];
    const commands = [commandFactories.gearBody(bevel).serialize()];
    document.editHistory = {
      schemaVersion: 1,
      projectId: document.projectId,
      actorUserId: document.ownerUserId,
      entries: [
        {
          id: 'gear_entry',
          label: 'Add gear',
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
    refuses(document, bevelError);
  });

  it.each([BEVEL_GEAR_SCHEMA_VERSION, PROJECT_DOCUMENT_SCHEMA_VERSION])(
    'accepts a bevel gear in a document claiming v%i',
    (version) => {
      const carriers = [
        versioned(geared().document, version),
        inHistory(version),
        inCommand(version, commandFactories.gearBody(bevel).serialize()),
        inCommand(version, untaggedPatch())
      ];
      for (const document of carriers) {
        const before = clone(document);
        const normalized = normalizeDocument(document);
        expect(normalized.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
        expect(normalized.nodes).toEqual(before.nodes);
        expect(normalized.commandLog).toEqual(before.commandLog);
        expect(normalized.editHistory).toEqual(before.editHistory);
      }
    }
  );
});

describe('every gear kind needs the schema that introduced it', () => {
  const kinds: [GearType, number, RegExp][] = [
    ['external', GEAR_SCHEMA_VERSION, /Gears require project schema v40/],
    [
      'bevel',
      BEVEL_GEAR_SCHEMA_VERSION,
      /Bevel gears require project schema v41/
    ],
    ['worm', 42, /Worms and worm wheels require project schema v42/],
    ['worm-wheel', 42, /Worms and worm wheels require project schema v42/],
    [
      'enveloping-worm',
      44,
      /Double-enveloping worms require project schema v44/
    ],
    [
      'enveloping-wheel',
      45,
      /Double-enveloping wheels require project schema v45/
    ]
  ];

  it.each(kinds)(
    'refuses a %s gear below v%i and accepts it there',
    (gearType, version, error) => {
      const as = (claimed: number) => {
        const document = inNodes(claimed);
        for (const node of Object.values(document.nodes))
          if (node.kind === 'feature' && node.data.featureKind === 'gear')
            node.data.gearType = gearType;
        return document;
      };
      expect(() => normalizeDocument(as(version - 1))).toThrow(error);
      expect(() =>
        replayCommands(inCommand(version - 1, transaction([])), [
          commandFactories.gearBody({ ...bevel, gearType }).serialize()
        ])
      ).toThrow(error);
      expect(() => normalizeDocument(as(version))).not.toThrow();
    }
  );

  it('reads no gear kind from the prototype', () => {
    for (const gearType of ['constructor', 'toString', '__proto__'])
      expect(() =>
        assertGearContentSchema({ gearType }, GEAR_SCHEMA_VERSION)
      ).not.toThrow();
  });
});

// Review finding: an edit must not write what a load would refuse.
describe('a bevel gear is not written into a document claiming v40', () => {
  const older = BEVEL_GEAR_SCHEMA_VERSION - 1;
  const external: GearInput = { ...bevel, gearType: 'external' };
  delete external.mateTeeth;

  it('refuses to add one, and adds a v40 gear', () => {
    const base = versioned(
      createProjectDocument('Gear schema', toUserId('user_gear_schema')),
      older
    );
    const manager = new CommandManager(base);
    expect(() => manager.execute(commandFactories.gearBody(bevel))).toThrow(
      bevelError
    );
    expect(() => gearBody(base, bevel)).toThrow(bevelError);
    manager.execute(commandFactories.gearBody(external));
    expect(manager.document.schemaVersion).toBe(older);
    expect(() => normalizeDocument(clone(manager.document))).not.toThrow();
  });

  it('refuses to turn a v40 gear into one, however the patch is named', () => {
    const base = versioned(
      createProjectDocument('Gear schema', toUserId('user_gear_schema')),
      older
    );
    const added = gearBody(base, external);
    const gear = Object.values(added.document.nodes).find(
      (node) => node.kind === 'feature' && node.featureKind === 'gear'
    );
    if (!gear || gear.kind !== 'feature') throw new Error('Expected a gear.');
    for (const data of [
      { gearType: 'bevel', mateTeeth: 40 },
      { featureKind: 'gear', gearType: 'bevel', mateTeeth: 40 }
    ])
      expect(() =>
        updateFeature(added.document, {
          featureId: gear.featureId,
          data: data as never
        })
      ).toThrow(bevelError);
  });
});
