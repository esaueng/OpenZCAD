import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  composeCommands,
  replayCommands
} from '@openzcad/command-system';
import {
  addSketchFeature,
  createProjectDocument,
  findSketch,
  renameNode,
  updateSketch,
  updateSketchObject
} from '@openzcad/document-core';
import { compileHistoryEdit, printHistory } from '@openzcad/scripting';
import {
  toUserId,
  type EntityId,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import type { SketchSolveOutcome } from '@openzcad/kernel-adapter/exact';
import { solvedSketchCommands } from '../apps/web/src/lib/sketch/applySolve';

/**
 * #2126: a sketch object's authored name belongs to the person. An edit of
 * its geometry alone (History text, the solver, the inspector) keeps it;
 * only a rename changes it, and undo and redo restore both.
 */
const NAMES = ['Point A', 'Top straight', 'Right cap', 'Crown control spline'];

function named(): {
  document: ProjectDocument;
  sketchId: SketchId;
  ids: EntityId[];
} {
  const created = addSketchFeature(
    createProjectDocument('Named sketch', toUserId('user_named_sketch')),
    {
      name: 'Guide',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        { objectKind: 'point', x: 1, y: 2 },
        { objectKind: 'line', x1: 0, y1: 10, x2: 40, y2: 10 },
        {
          objectKind: 'arc',
          centerX: 40,
          centerY: 0,
          radius: 10,
          startAngleDeg: -90,
          endAngleDeg: 90
        },
        {
          objectKind: 'spline',
          method: 'control',
          degree: 3,
          points: [
            { x: 0, y: 30 },
            { x: 10, y: 58 },
            { x: 20, y: 40 },
            { x: 30, y: 30 }
          ]
        }
      ]
    }
  );
  const ids = findSketch(created.document, created.sketchId)!.objectIds;
  return { document: created.document, sketchId: created.sketchId, ids };
}

/** A manager over a named sketch whose names came from ordinary renames. */
function renamedManager() {
  const { document, sketchId, ids } = named();
  const manager = new CommandManager(document);
  ids.forEach((nodeId, index) =>
    manager.execute(
      commandFactories.renameNode({ nodeId, name: NAMES[index]! })
    )
  );
  return { root: document, manager, sketchId, ids };
}

function namesOf(document: ProjectDocument, ids: EntityId[]): string[] {
  return ids.map((id) => document.nodes[id]!.name);
}

function dataOf(document: ProjectDocument, id: EntityId) {
  const node = document.nodes[id];
  if (node?.kind !== 'sketch-object') throw new Error(`${id} is no object`);
  return node.data;
}

/** The printed block of one sketch object, from `#id` to its own `}`. */
function objectBlock(text: string, id: EntityId): string {
  const start = text.indexOf(`#${id} `);
  expect(start).toBeGreaterThanOrEqual(0);
  // Its closing brace is the one on a line of its own (points print inline).
  const end = text.indexOf('\n    }', start);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + '\n    }'.length);
}

describe('#2126 sketch object names survive geometry edits', () => {
  it('keeps every authored name through a coordinate-only History text edit, undo, redo and replay', () => {
    const { root, manager, ids } = renamedManager();
    const before = manager.document;
    const text = printHistory(before);
    // Each named object prints its name; move only its numbers.
    ids.forEach((id, index) =>
      expect(objectBlock(text, id)).toContain(`"${NAMES[index]}"`)
    );
    const edits: [EntityId, (block: string) => string][] = [
      [ids[0]!, (block) => block.replace('x: 1', 'x: 6')],
      [ids[1]!, (block) => block.replace('x2: 40', 'x2: 45')],
      [ids[2]!, (block) => block.replace('centerX: 40', 'centerX: 45')],
      [ids[3]!, (block) => block.replace('y: 58', 'y: 71')]
    ];
    let edited = text;
    for (const [id, edit] of edits) {
      const block = objectBlock(edited, id);
      const next = edit(block);
      expect(next).not.toBe(block);
      edited = edited.replace(block, next);
    }
    const compiled = compileHistoryEdit(before, edited);
    expect(
      compiled.diagnostics.filter(
        (diagnostic) => diagnostic.severity === 'error'
      )
    ).toEqual([]);
    expect(compiled.proposal).not.toBeNull();
    manager.execute(
      composeCommands(
        'Edit history text',
        commandsForCadPatch(before, compiled.proposal!)
      )
    );
    const after = manager.document;

    expect(namesOf(after, ids)).toEqual(NAMES);
    expect(dataOf(after, ids[0]!)).toMatchObject({ x: 6, y: 2 });
    expect(dataOf(after, ids[1]!)).toMatchObject({ x2: 45 });
    expect(dataOf(after, ids[2]!)).toMatchObject({ centerX: 45 });
    expect(dataOf(after, ids[3]!)).toMatchObject({
      points: [
        { x: 0, y: 30 },
        { x: 10, y: 71 },
        { x: 20, y: 40 },
        { x: 30, y: 30 }
      ]
    });
    // Reopening prints the edited text, names included.
    expect(printHistory(after)).toBe(edited);
    // A reopened project replays its log to the same names.
    expect(namesOf(replayCommands(root, after.commandLog), ids)).toEqual(NAMES);

    manager.undo();
    expect(namesOf(manager.document, ids)).toEqual(NAMES);
    expect(dataOf(manager.document, ids[0]!)).toMatchObject({ x: 1 });
    expect(dataOf(manager.document, ids[3]!)).toEqual(dataOf(before, ids[3]!));
    manager.redo();
    expect(namesOf(manager.document, ids)).toEqual(NAMES);
    expect(dataOf(manager.document, ids[0]!)).toMatchObject({ x: 6 });
    expect(dataOf(manager.document, ids[2]!)).toMatchObject({ centerX: 45 });
  });

  it('keeps the names of curves a driving-dimension solve moves, through undo and redo', () => {
    const { manager, sketchId, ids } = renamedManager();
    const outcome: SketchSolveOutcome = {
      classification: 'solved',
      converged: true,
      iterations: 3,
      maxResidual: 1e-12,
      rolledBack: false,
      dof: { dof: 0, rank: 4, numParams: 4, numEquations: 4 },
      constraintResiduals: [],
      objects: [
        {
          objectId: ids[1]!,
          kind: 'line',
          x1: 0,
          y1: 18,
          x2: 40,
          y2: 18
        },
        {
          objectId: ids[2]!,
          kind: 'arc',
          centerX: 40,
          centerY: 0,
          radius: 18,
          startAngleDeg: -90,
          endAngleDeg: 90
        }
      ]
    };
    const commands = solvedSketchCommands(manager.document, sketchId, outcome);
    expect(commands).toHaveLength(2);
    manager.execute(composeCommands('Solve sketch', commands));
    expect(namesOf(manager.document, ids)).toEqual(NAMES);
    expect(dataOf(manager.document, ids[2]!)).toMatchObject({ radius: 18 });

    manager.undo();
    expect(namesOf(manager.document, ids)).toEqual(NAMES);
    expect(dataOf(manager.document, ids[2]!)).toMatchObject({ radius: 10 });
    manager.redo();
    expect(namesOf(manager.document, ids)).toEqual(NAMES);
    expect(dataOf(manager.document, ids[2]!)).toMatchObject({ radius: 18 });
  });

  it('keeps an authored name through an inspector edit and its undo and redo', () => {
    const { manager, sketchId, ids } = renamedManager();
    manager.execute(
      commandFactories.updateSketchObject({
        sketchId,
        objectId: ids[0]!,
        data: { objectKind: 'point', x: 1, y: 9 }
      })
    );
    expect(manager.document.nodes[ids[0]!]!.name).toBe('Point A');
    manager.undo();
    expect(manager.document.nodes[ids[0]!]!.name).toBe('Point A');
    expect(dataOf(manager.document, ids[0]!)).toMatchObject({ y: 2 });
    manager.redo();
    expect(manager.document.nodes[ids[0]!]!.name).toBe('Point A');
    expect(dataOf(manager.document, ids[0]!)).toMatchObject({ y: 9 });
  });

  it('lets only a rename change the name, and a default name follow a change of kind', () => {
    const { document, sketchId, ids } = named();
    // An unnamed object carries the default name of its kind, which
    // follows the kind it becomes.
    expect(document.nodes[ids[1]!]!.name).toBe('line profile');
    const arc = updateSketchObject(document, {
      sketchId,
      objectId: ids[1]!,
      data: {
        objectKind: 'arc',
        centerX: 20,
        centerY: 10,
        radius: 20,
        startAngleDeg: 0,
        endAngleDeg: 180
      }
    });
    expect(arc.nodes[ids[1]!]!.name).toBe('arc profile');
    // A named one keeps its name whatever its kind becomes.
    const renamed = renameNode(document, {
      nodeId: ids[1]!,
      name: 'Top straight'
    });
    const reshaped = updateSketchObject(renamed, {
      sketchId,
      objectId: ids[1]!,
      data: {
        objectKind: 'arc',
        centerX: 20,
        centerY: 10,
        radius: 20,
        startAngleDeg: 0,
        endAngleDeg: 180
      }
    });
    expect(reshaped.nodes[ids[1]!]!.name).toBe('Top straight');
    // A rename after the edit still renames it.
    expect(
      renameNode(reshaped, { nodeId: ids[1]!, name: 'Top arc' }).nodes[ids[1]!]!
        .name
    ).toBe('Top arc');
  });

  it("keeps a single-profile sketch's authored name when its profile is replaced", () => {
    const created = addSketchFeature(
      createProjectDocument('Profile sketch', toUserId('user_named_sketch')),
      {
        name: 'Disc',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [{ objectKind: 'circle', centerX: 0, centerY: 0, radius: 5 }]
      }
    );
    const [objectId] = findSketch(
      created.document,
      created.sketchId
    )!.objectIds;
    const renamed = renameNode(created.document, {
      nodeId: objectId!,
      name: 'Pilot bore'
    });
    const updated = updateSketch(renamed, {
      sketchId: created.sketchId,
      object: { objectKind: 'circle', centerX: 0, centerY: 0, radius: 7 }
    });
    expect(updated.nodes[objectId!]!.name).toBe('Pilot bore');
    expect(dataOf(updated, objectId!)).toMatchObject({ radius: 7 });
  });
});
