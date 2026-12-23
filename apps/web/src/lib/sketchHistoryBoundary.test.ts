import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  createDrawingSheetId,
  toUserId,
  type DrawingSheet,
  type ProjectDocument
} from '@openzcad/shared';
import {
  historyEntryToStep,
  historyStepCrossesSketch,
  sketchHistoryBoundary,
  sketchHistoryRefusal
} from './sketchHistoryBoundary';

const owner = toUserId('owner');

function sheet(): DrawingSheet {
  return {
    sheetId: createDrawingSheetId(),
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'v1:test' },
    views: []
  };
}

/** A project whose last step added a drawing sheet: the audit's case. */
function sheetAdded() {
  const manager = new CommandManager(createProjectDocument('Part', owner));
  manager.execute(commandFactories.addDrawingSheet({ sheet: sheet() }));
  return manager;
}

function drawLine(manager: CommandManager) {
  return manager.execute(
    commandFactories.addSketch({
      name: 'Sketch 1',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
    })
  );
}

describe('the sketch history boundary (audit #6)', () => {
  it('refuses Undo in an empty sketch rather than removing the earlier sheet', () => {
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);

    expect(manager.canUndo).toBe(true);
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(true);
    // Nothing to redo is not a crossing: the spent Redo says so itself.
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(false);
  });

  it('stops at project changes made while the sketch is open', () => {
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);
    manager.execute(commandFactories.setDisplayUnits({ units: 'inch' }));
    expect(manager.document.displayUnits).toBe('inch');
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(true);
    drawLine(manager);
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(false);
    manager.undo();
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(true);
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(false);
    manager.undo();
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(true);
  });

  it('lets a notice’s Undo take back the step it announced in the sketch', () => {
    // A History row deleted from its menu while a sketch is open says
    // "Deleted … · Undo"; that Undo used to meet "Nothing to undo in this
    // sketch", and the step stayed deleted.
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);
    manager.execute(commandFactories.setDisplayUnits({ units: 'inch' }));
    const announced = historyEntryToStep('undo', manager);
    expect(announced).not.toBeNull();
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(true);
    expect(
      historyStepCrossesSketch('undo', manager, boundary, { announced })
    ).toBe(false);
    manager.undo();
    expect(manager.document.displayUnits).not.toBe('inch');
    // What came before the sketch stays out of reach, whichever entry a
    // notice names.
    expect(
      historyStepCrossesSketch('undo', manager, boundary, {
        announced: historyEntryToStep('undo', manager)
      })
    ).toBe(true);
  });

  it('keeps the sketch’s rule once a later step stands before the announced one', () => {
    // Review on #3324: the notice for one step stays up while another is
    // taken; its Undo must not take back that other step instead.
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);
    manager.execute(commandFactories.setDisplayUnits({ units: 'inch' }));
    const announced = historyEntryToStep('undo', manager);
    manager.execute(commandFactories.setDisplayUnits({ units: 'cm' }));
    expect(
      historyStepCrossesSketch('undo', manager, boundary, { announced })
    ).toBe(true);
  });

  it('steps the sketch’s own work and stops where the sketch opened', () => {
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);
    drawLine(manager);

    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(false);
    manager.undo();
    expect(manager.document.drawings?.sheets).toHaveLength(1);
    expect(manager.document.sketchOrder).toHaveLength(0);
    // Back at the opening: the sheet is before it, the line after it.
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(true);
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(false);
    manager.redo();
    expect(manager.document.sketchOrder).toHaveLength(1);
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(false);
  });

  it('refuses Redo of a step undone before the sketch opened', () => {
    const manager = sheetAdded();
    manager.undo();
    const boundary = sketchHistoryBoundary(manager);

    expect(manager.canRedo).toBe(true);
    expect(historyStepCrossesSketch('redo', manager, boundary)).toBe(true);
    expect(historyStepCrossesSketch('undo', manager, boundary)).toBe(false);
  });

  it('holds after the history is reloaded, by entry id', () => {
    const manager = sheetAdded();
    const boundary = sketchHistoryBoundary(manager);
    // A save round trip rebuilds every entry object; the ids stay.
    const reloaded = new CommandManager(
      JSON.parse(JSON.stringify(manager.document)) as ProjectDocument,
      owner
    );
    expect(historyStepCrossesSketch('undo', reloaded, boundary)).toBe(true);
  });

  it('starts empty for a project with no history, or another actor’s', () => {
    const fresh = new CommandManager(createProjectDocument('Part', owner));
    const empty = sketchHistoryBoundary(fresh);
    expect(empty.entryIds.size).toBe(0);
    drawLine(fresh);
    expect(historyStepCrossesSketch('undo', fresh, empty)).toBe(false);

    // A collaborator's manager does not step the owner's entries at all.
    const other = new CommandManager(
      sheetAdded().document,
      toUserId('collaborator')
    );
    expect(sketchHistoryBoundary(other).entryIds.size).toBe(0);
    expect(
      historyStepCrossesSketch('undo', other, sketchHistoryBoundary(other))
    ).toBe(false);
  });

  it('is no boundary without a manager or outside a sketch', () => {
    const manager = sheetAdded();
    expect(historyStepCrossesSketch('undo', manager, null)).toBe(false);
    expect(
      historyStepCrossesSketch('undo', null, sketchHistoryBoundary(manager))
    ).toBe(false);
    expect(sketchHistoryBoundary(null).entryIds.size).toBe(0);
  });

  it('names the way out', () => {
    expect(sketchHistoryRefusal('undo')).toBe(
      'Nothing to undo in this sketch · Finish it to undo earlier work'
    );
    expect(sketchHistoryRefusal('redo')).toBe(
      'Nothing to redo in this sketch · Finish it to redo earlier work'
    );
  });
});
