import { describe, expect, it } from 'vitest';
import {
  nothingToStepMessage,
  commandOutcomeMessage,
  discardedRefusalMessage,
  historyStepElsewhere,
  historyStepMessage,
  PAST_TENSE,
  type HistoryStepSource
} from './commandOutcome';

// Every imperative verb the status line knows, with the past tense it must
// read. Kept literal so a changed entry fails here, and compared with the
// table below so a new verb cannot skip the punctuated-name cases.
const VERBS: ReadonlyArray<readonly [string, string]> = [
  ['Add', 'Added'],
  ['Chamfer', 'Chamfered'],
  ['Configure', 'Configured'],
  ['Delete', 'Deleted'],
  ['Describe', 'Described'],
  ['Draft', 'Drafted'],
  ['Drill', 'Drilled'],
  ['Edit', 'Edited'],
  ['Extrude', 'Extruded'],
  ['Fillet', 'Filleted'],
  ['Hide', 'Hid'],
  ['Import', 'Imported'],
  ['Loft', 'Lofted'],
  ['Mirror', 'Mirrored'],
  ['Move', 'Moved'],
  ['Offset', 'Offset'],
  ['Remove', 'Removed'],
  ['Rename', 'Renamed'],
  ['Reorder', 'Reordered'],
  ['Resume', 'Resumed'],
  ['Revolve', 'Revolved'],
  ['Roll', 'Rolled'],
  ['Rotate', 'Rotated'],
  ['Scale', 'Scaled'],
  ['Set', 'Set'],
  ['Shell', 'Shelled'],
  ['Show', 'Showed'],
  ['Split', 'Split'],
  ['Suppress', 'Suppressed'],
  ['Sweep', 'Swept'],
  ['Thicken', 'Thickened'],
  ['Transform', 'Moved'],
  ['Update', 'Updated']
];

describe('command outcome messages', () => {
  it('turns an imperative command label into the sentence that happened', () => {
    expect(commandOutcomeMessage('Add box')).toBe('Added box.');
    expect(commandOutcomeMessage('Drill hole')).toBe('Drilled hole.');
    expect(commandOutcomeMessage('Transform body')).toBe('Moved body.');
    // #2395: a pure Scale said "Moved body."; a combined one names both.
    expect(commandOutcomeMessage('Scale body')).toBe('Scaled body.');
    expect(commandOutcomeMessage('Move and scale body')).toBe(
      'Moved and scaled body.'
    );
    expect(commandOutcomeMessage('Rotate and scale body')).toBe(
      'Rotated and scaled body.'
    );
    expect(commandOutcomeMessage('Move, rotate and scale body')).toBe(
      'Moved, rotated and scaled body.'
    );
  });

  it('reads verbs only from its own table, never inherited names', () => {
    // A feature renamed "and constructor" made the edit label look up
    // Object.prototype.constructor and throw.
    expect(commandOutcomeMessage('Edit and constructor')).toBe(
      'Edited and constructor.'
    );
    expect(commandOutcomeMessage('constructor body')).toBe(
      'constructor body added.'
    );
    // Only a transform's own labels are verb lists; a name never is.
    expect(commandOutcomeMessage('Rename and Rotate to Bracket')).toBe(
      'Renamed and Rotate to Bracket.'
    );
    expect(commandOutcomeMessage('Edit and scale')).toBe('Edited and scale.');
    expect(commandOutcomeMessage('Edit, toString and hasOwnProperty')).toBe(
      'Edit, toString and hasOwnProperty added.'
    );
    expect(commandOutcomeMessage('Fillet edges')).toBe('Filleted edges.');
    expect(commandOutcomeMessage('Sweep profile')).toBe('Swept profile.');
    expect(commandOutcomeMessage('Helical sweep profile')).toBe(
      'Coiled the profile.'
    );
  });

  it('reports history and parameter commands as what happened, not as additions', () => {
    expect(commandOutcomeMessage('Set parameter w')).toBe('Set parameter w.');
    expect(commandOutcomeMessage('Roll back after Extrude')).toBe(
      'Rolled back after Extrude.'
    );
    expect(commandOutcomeMessage('Resume full history')).toBe(
      'Resumed full history.'
    );
    expect(commandOutcomeMessage('Suppress Hole')).toBe('Suppressed Hole.');
    // #2335: a History reorder moves an existing step; it said
    // "Reorder Offset vent added."
    expect(commandOutcomeMessage('Reorder Offset vent')).toBe(
      'Reordered Offset vent.'
    );
    expect(commandOutcomeMessage('Reorder feature')).toBe('Reordered feature.');
    expect(commandOutcomeMessage('Boolean subtract')).toBe(
      'Subtracted bodies.'
    );
  });

  it('reports parameter curation and toggle commands as what happened', () => {
    // These labels read "Hide parameter w in Tweak added." until they had
    // past tenses of their own.
    expect(commandOutcomeMessage('Hide parameter w in Tweak')).toBe(
      'Hid parameter w in Tweak.'
    );
    expect(commandOutcomeMessage('Show parameter w in Tweak')).toBe(
      'Showed parameter w in Tweak.'
    );
    expect(commandOutcomeMessage('Describe parameter h')).toBe(
      'Described parameter h.'
    );
    expect(commandOutcomeMessage('Configure on/off parameter show_lid')).toBe(
      'Configured on/off parameter show_lid.'
    );
  });

  it('describes a feature named by what it is as added', () => {
    expect(commandOutcomeMessage('Linear pattern')).toBe(
      'Linear pattern added.'
    );
    expect(commandOutcomeMessage('Union')).toBe('Union added.');
  });

  it('covers every verb in the table', () => {
    expect(VERBS.map(([verb]) => verb.toLowerCase()).sort()).toEqual(
      Object.keys(PAST_TENSE).sort()
    );
  });

  it.each(VERBS)(
    'puts %s in the past tense when the name ends in punctuation (#3055)',
    (verb, past) => {
      // A name ending in . ! or ? made the label look like a sentence, so
      // the status repeated the imperative Undo label ("Reorder Offset
      // vent!"). The name keeps its own mark; no period is added after it.
      expect(commandOutcomeMessage(`${verb} Offset vent!`)).toBe(
        `${past} Offset vent!`
      );
      expect(commandOutcomeMessage(`${verb} Bracket?`)).toBe(
        `${past} Bracket?`
      );
      expect(commandOutcomeMessage(`${verb} feature v2.`)).toBe(
        `${past} feature v2.`
      );
      expect(commandOutcomeMessage(`  ${verb} parameter w in Tweak... `)).toBe(
        `${past} parameter w in Tweak...`
      );
      // The same names without the mark still end with one period.
      expect(commandOutcomeMessage(`${verb} Offset vent`)).toBe(
        `${past} Offset vent.`
      );
    }
  );

  it('leaves a message that is already a sentence alone', () => {
    expect(commandOutcomeMessage('Filleted 1 edge at 1 mm.')).toBe(
      'Filleted 1 edge at 1 mm.'
    );
    expect(commandOutcomeMessage('')).toBe('');
    // Sentences led by a past tense, or by a verb whose past tense is the
    // same word, read exactly as given.
    expect(commandOutcomeMessage('Moved, rotated and scaled body.')).toBe(
      'Moved, rotated and scaled body.'
    );
    expect(commandOutcomeMessage('Split body into 2 parts.')).toBe(
      'Split body into 2 parts.'
    );
    expect(commandOutcomeMessage('Set parameter w!')).toBe('Set parameter w!');
    expect(commandOutcomeMessage('Union added.')).toBe('Union added.');
    expect(commandOutcomeMessage('Subtracted bodies.')).toBe(
      'Subtracted bodies.'
    );
    // A lone punctuated word, and names the table must not inherit, too.
    expect(commandOutcomeMessage('Delete.')).toBe('Delete.');
    expect(commandOutcomeMessage('constructor body!')).toBe(
      'constructor body!'
    );
  });
});

describe('a history step with nothing to step to', () => {
  it('says so in as many words', () => {
    expect(nothingToStepMessage('undo')).toBe('Nothing to undo.');
    expect(nothingToStepMessage('redo')).toBe('Nothing to redo.');
  });

  it('does not deny the older steps the history dropped', () => {
    expect(nothingToStepMessage('undo', true)).toBe(
      'No older undo steps kept.'
    );
  });
});

describe('history step messages', () => {
  it('says what Undo and Redo did rather than naming the command', () => {
    // 13 November review I22: the toast read "Undo Add box" after Ctrl+Z.
    expect(historyStepMessage('undo', 'Add box')).toBe('Undid Add box.');
    expect(historyStepMessage('redo', 'Delete Boss.')).toBe(
      'Redid Delete Boss.'
    );
    expect(historyStepMessage('undo', null)).toBe('Undid the last change.');
    expect(historyStepMessage('redo', ' ')).toBe('Redid the last change.');
    expect(historyStepMessage('undo', 'Set parameter wall_h')).toBe(
      'Undid the wall_h change.'
    );
    expect(historyStepMessage('redo', 'Set parameter width')).toBe(
      'Redid the width change.'
    );
    // By the name its row shows, where the caller knows it.
    expect(
      historyStepMessage('undo', 'Set parameter hole_r', (name) =>
        name === 'hole_r' ? 'Hole radius' : name
      )
    ).toBe('Undid the Hole radius change.');
    expect(historyStepMessage('undo', 'Show lengths in inches')).toBe(
      'Undid the change to inches.'
    );
  });

  it('says a failed edit was discarded and history left alone (#1597)', () => {
    expect(discardedRefusalMessage('undo', 'Offset Face')).toBe(
      'Discarded the failed Offset Face · nothing was undone.'
    );
    expect(discardedRefusalMessage('redo', 'Fillet')).toBe(
      'Discarded the failed Fillet · nothing was redone.'
    );
  });
});

describe('a history step another workspace owns (#2114)', () => {
  /** A history whose next undo and redo carry the given kinds. */
  const history = (
    undo: Partial<
      Record<'Drawing' | 'Assembly' | 'Parameter' | 'Units', boolean>
    > | null,
    redo: typeof undo = null,
    labels: { undo?: string | null; redo?: string | null } = {}
  ): HistoryStepSource => ({
    canUndo: undo !== null,
    canRedo: redo !== null,
    undoLabel: labels.undo ?? null,
    redoLabel: labels.redo ?? null,
    undoIsDrawingOnly: undo?.Drawing ?? false,
    undoIsAssemblyOnly: undo?.Assembly ?? false,
    undoIsParameterOnly: undo?.Parameter ?? false,
    undoIsDisplayUnitsOnly: undo?.Units ?? false,
    redoIsDrawingOnly: redo?.Drawing ?? false,
    redoIsAssemblyOnly: redo?.Assembly ?? false,
    redoIsParameterOnly: redo?.Parameter ?? false,
    redoIsDisplayUnitsOnly: redo?.Units ?? false
  });

  it('names a drawing step ahead of an assembly reset, and where it undoes', () => {
    // Assemble → Reset, Draw → Update, back in Assemble: the reset is hidden
    // behind the drawing's step, which read as "Nothing to undo".
    const ahead = history({ Drawing: true }, null, { undo: 'Update drawing' });
    expect(historyStepElsewhere('undo', 'assemble', ahead)).toBe(
      "Undo the drawing's Update drawing in Draw first"
    );
    // Draw undoes it itself, and Build undoes everything.
    expect(historyStepElsewhere('undo', 'drawing', ahead)).toBeNull();
    expect(historyStepElsewhere('undo', 'build', ahead)).toBeNull();
    // View says why it steps nothing on its own.
    expect(historyStepElsewhere('undo', 'view', ahead)).toBeNull();
  });

  it('names an assembly, parameter or model step from Draw, Tweak or Assemble', () => {
    expect(
      historyStepElsewhere(
        'undo',
        'drawing',
        history({ Assembly: true }, null, { undo: 'Reset exploded view.' })
      )
    ).toBe("Undo the assembly's Reset exploded view in Assemble first");
    expect(
      historyStepElsewhere(
        'undo',
        'assemble',
        history({ Parameter: true }, null, { undo: 'Set width' })
      )
    ).toBe("Undo the model's Set width in Tweak first");
    // Tweak steps its own parameter edits.
    expect(
      historyStepElsewhere('undo', 'tweak', history({ Parameter: true }))
    ).toBeNull();
    expect(historyStepElsewhere('undo', 'tweak', history({}))).toBe(
      "Undo the model's last change in Build first"
    );
  });

  it('never sends a seat to a workspace it cannot open', () => {
    // An editor downgraded to viewer in Draw: Assemble is locked, so the
    // assembly reset ahead is not offered as somewhere to go.
    const reset = history({ Assembly: true }, null, {
      undo: 'Reset exploded view'
    });
    expect(
      historyStepElsewhere(
        'undo',
        'drawing',
        reset,
        (owner) => owner === 'assemble'
      )
    ).toBeNull();
    expect(
      historyStepElsewhere(
        'undo',
        'drawing',
        reset,
        (owner) => owner === 'build'
      )
    ).toBe("Undo the assembly's Reset exploded view in Assemble first");
  });

  it('reads the entry Redo applies, not the one Undo would', () => {
    const source = history(
      { Assembly: true },
      { Drawing: true },
      { undo: 'Reset exploded view', redo: 'Update drawing' }
    );
    expect(historyStepElsewhere('redo', 'assemble', source)).toBe(
      "Redo the drawing's Update drawing in Draw first"
    );
    expect(historyStepElsewhere('undo', 'assemble', source)).toBeNull();
  });

  it('stays quiet with nothing to step, or a display-units switch any workspace steps', () => {
    expect(historyStepElsewhere('undo', 'assemble', history(null))).toBeNull();
    expect(historyStepElsewhere('redo', 'drawing', history({}))).toBeNull();
    expect(
      historyStepElsewhere('undo', 'drawing', history({ Units: true }))
    ).toBeNull();
  });
});
