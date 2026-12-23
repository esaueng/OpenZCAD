import { afterEach, describe, expect, it } from 'vitest';
import {
  activeKeymap,
  bindingHolders,
  bindingRefusal,
  chordFromEvent,
  chordLeavesTypingAlone,
  commandTool,
  contextsOverlap,
  KEYMAP_COMMANDS,
  KEYMAP_GROUPS,
  keymapCommand,
  keyHint,
  labelWithKey,
  resolveKeymap,
  setActiveKeymapOverrides,
  toolCommandId,
  withBindings,
  withoutOverride
} from './keymap';
import { liveControlKeys, liveKeyboardGroups } from './controlReference';
import { TOOL_META, type ToolId } from './tools';

const DEFAULTS = resolveKeymap({});

function key(
  key: string,
  modifiers: Partial<
    Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>
  > = {},
  code = ''
) {
  return {
    key,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers
  };
}

afterEach(() => setActiveKeymapOverrides({}));

describe('keymap registry', () => {
  it('ships the documented default table', () => {
    // The keymap table: every default binding the workspace ships, by
    // command. A change here is a change to what users' fingers know.
    expect(
      Object.fromEntries(
        KEYMAP_COMMANDS.filter((command) => command.defaults.length > 0).map(
          (command) => [command.id, command.defaults.join(' ')]
        )
      )
    ).toEqual({
      'app-settings': 'Ctrl+,',
      'command-palette': 'Ctrl+K',
      'command-slash': '/',
      'assistant-toggle': 'Ctrl+J',
      'file-save': 'Ctrl+S',
      'file-save-named': 'Ctrl+Shift+S',
      'edit-undo': 'Ctrl+Z',
      'edit-redo': 'Ctrl+Shift+Z Ctrl+Y',
      'shortcut-reference': '?',
      'view-front': '1',
      'view-top': '2',
      'view-right': '3',
      'view-iso': '4',
      'view-back': '5',
      'view-bottom': '6',
      'view-left': '7',
      'view-fit': 'F',
      'view-normal-to-face': 'Space',
      'view-grid': 'G',
      'view-display': 'W',
      'view-projection': 'P',
      'view-xray': 'Shift+X',
      'view-orbit-mode': 'Shift+O',
      'panels-hide-all': 'Ctrl+\\',
      'selection-filter': 'Q',
      'workspace-mode-cycle': 'Ctrl+Shift+M',
      'view-measure': 'M',
      'tool-sketch': 'S',
      'tool-box': 'B',
      'tool-cylinder': 'C',
      'tool-extrude': 'E',
      'tool-revolve': 'R',
      'tool-transform': 'M',
      'tool-union': 'U',
      'tool-subtract': 'X',
      'tool-intersect': 'I',
      'sketch-select': 'V',
      'sketch-line': 'L',
      'sketch-arc': 'A',
      'sketch-circle': 'C',
      'sketch-construction': 'X',
      'sketch-dimension': 'D',
      'sketch-rectangle': 'R',
      'sketch-polygon': 'P',
      'sketch-ellipse': 'O',
      'sketch-spline': 'S',
      'sketch-text': 'T',
      'sketch-project': 'U',
      'sketch-extrude': 'E',
      'assembly-joint': 'J',
      'assembly-ground': 'G',
      'assembly-play': 'Space'
    });
  });

  it('lists every tool, so any of them can be given a key', () => {
    for (const tool of Object.keys(TOOL_META) as ToolId[]) {
      const command = keymapCommand(toolCommandId(tool));
      expect(command?.context, tool).toBe('build');
      expect(commandTool(toolCommandId(tool))).toBe(tool);
    }
    expect(commandTool('view-fit')).toBeNull();
  });

  it('ships no clashing defaults', () => {
    for (const command of KEYMAP_COMMANDS) {
      for (const chord of command.defaults) {
        expect(
          bindingHolders(DEFAULTS, command.id, chord).map(({ id }) => id),
          `${command.id} ${chord}`
        ).toEqual([]);
      }
    }
  });

  it('keeps ids unique and names unique within a group', () => {
    const ids = KEYMAP_COMMANDS.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const group of KEYMAP_GROUPS) {
      const labels = KEYMAP_COMMANDS.filter(
        (command) => command.group === group.id
      ).map((command) => command.label);
      expect(new Set(labels).size, group.id).toBe(labels.length);
    }
  });

  it('lets one key mean one thing per context', () => {
    // M is Move while modeling and Measure while reading; C is Cylinder in
    // the workspace and Circle in a sketch.
    expect(DEFAULTS.commandFor('M', ['model', 'build'])?.id).toBe(
      'tool-transform'
    );
    expect(DEFAULTS.commandFor('M', ['model', 'view'])?.id).toBe(
      'view-measure'
    );
    expect(DEFAULTS.commandFor('C', ['model', 'build'])?.id).toBe(
      'tool-cylinder'
    );
    expect(DEFAULTS.commandFor('C', ['sketch'])?.id).toBe('sketch-circle');
    expect(DEFAULTS.commandFor('Ctrl+Z', ['global'])?.id).toBe('edit-undo');
    expect(DEFAULTS.commandFor('Shift+B', ['model', 'build'])).toBeNull();
    expect(DEFAULTS.commandFor(null, ['global'])).toBeNull();
    expect(contextsOverlap('global', 'sketch')).toBe(true);
    expect(contextsOverlap('model', 'sketch')).toBe(false);
    expect(contextsOverlap('build', 'view')).toBe(false);
    expect(contextsOverlap('model', 'view')).toBe(true);
  });
});

describe('chordFromEvent', () => {
  it('spells keydowns in the stored grammar', () => {
    expect(chordFromEvent(key('b'))).toBe('B');
    expect(chordFromEvent(key('B', { shiftKey: true }))).toBe('Shift+B');
    // Caps Lock is not Shift.
    expect(chordFromEvent(key('B'))).toBe('B');
    expect(chordFromEvent(key('?', { shiftKey: true }))).toBe('?');
    expect(chordFromEvent(key(' ', {}, 'Space'))).toBe('Space');
    expect(chordFromEvent(key(',', { metaKey: true }))).toBe('Ctrl+,');
    expect(
      chordFromEvent(key('Z', { ctrlKey: true, shiftKey: true }, 'KeyZ'))
    ).toBe('Ctrl+Shift+Z');
    // Ctrl keeps the layout's letter: AZERTY's Z sits where QWERTY has W.
    expect(chordFromEvent(key('z', { ctrlKey: true }, 'KeyW'))).toBe('Ctrl+Z');
    // A layout with no Latin letter there falls back to the physical key.
    expect(chordFromEvent(key('я', { ctrlKey: true }, 'KeyZ'))).toBe('Ctrl+Z');
    // Option on a Mac turns M into µ; the physical key decides.
    expect(chordFromEvent(key('µ', { altKey: true }, 'KeyM'))).toBe('Alt+M');
    expect(chordFromEvent(key('Escape'))).toBe('Escape');
    expect(chordFromEvent(key('+', { ctrlKey: true }))).toBe('Ctrl++');
    // Hide all panels: Ctrl+\ and ⌘\ are one chord.
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const chord = chordFromEvent(key('\\', modifier, 'Backslash'));
      expect(chord).toBe('Ctrl+\\');
      expect(DEFAULTS.commandFor(chord, ['global'])?.id).toBe(
        'panels-hide-all'
      );
    }
  });

  it('reads AltGr as the character it types, not a Ctrl+Alt chord', () => {
    const altGr = (code: string, produced: string) => ({
      ...key(produced, { ctrlKey: true, altKey: true }, code),
      getModifierState: (state: string) => state === 'AltGraph'
    });
    // German AltGr+Q types @; it must not become Ctrl+Alt+Q.
    expect(chordFromEvent(altGr('KeyQ', '@'))).toBe('@');
    expect(chordFromEvent(altGr('KeyL', 'ł'))).toBe('ł');
    // Without AltGraph, the same modifiers are a real chord.
    expect(
      chordFromEvent(key('q', { ctrlKey: true, altKey: true }, 'KeyQ'))
    ).toBe('Ctrl+Alt+Q');
  });

  it('ignores a bare modifier', () => {
    expect(chordFromEvent(key('Shift', { shiftKey: true }))).toBeNull();
    expect(chordFromEvent(key('Meta', { metaKey: true }))).toBeNull();
  });
});

describe('remapping', () => {
  it('moves a command to a free key', () => {
    const overrides = withBindings({}, 'view-grid', ['H']);
    const keymap = resolveKeymap(overrides);
    expect(keymap.bindings('view-grid')).toEqual(['H']);
    expect(keymap.commandFor('H', ['model'])?.id).toBe('view-grid');
    expect(keymap.commandFor('G', ['model'])).toBeNull();
    expect(keymap.label('view-grid')).toBe('H');
  });

  it.each([
    ['view-back', '5', '8', 'back-view'],
    ['view-bottom', '6', '9', 'bottom-view'],
    ['view-left', '7', '0', 'left-view']
  ])(
    'remaps %s in model contexts and the control reference',
    (id, original, next, referenceId) => {
      const keymap = resolveKeymap(withBindings({}, id, [next]));
      expect(DEFAULTS.commandFor(original, ['model'])?.id).toBe(id);
      expect(keymap.commandFor(original, ['model'])).toBeNull();
      expect(keymap.commandFor(next, ['model', 'build'])?.id).toBe(id);
      expect(keymap.commandFor(next, ['model', 'view'])?.id).toBe(id);
      expect(keymap.commandFor(next, ['sketch'])).toBeNull();
      const reference = liveKeyboardGroups(keymap)
        .find((group) => group.id === 'view-display')
        ?.items.find((item) => item.id === referenceId);
      expect(reference?.keys).toEqual([next]);
    }
  );

  it('keeps saved shortcuts when new view defaults claim their keys', () => {
    const keymap = resolveKeymap({
      'view-grid': ['5'],
      'tool-extrude': ['6'],
      'assistant-toggle': ['7']
    });
    expect(keymap.commandFor('5', ['model', 'build'])?.id).toBe('view-grid');
    // Model contexts are searched before build: leaving a default active
    // there would silently steal this formerly valid modeling shortcut.
    expect(keymap.commandFor('6', ['model', 'build'])?.id).toBe('tool-extrude');
    expect(keymap.commandFor('7', ['global'])?.id).toBe('assistant-toggle');
    for (const id of ['view-back', 'view-bottom', 'view-left']) {
      expect(keymap.bindings(id)).toEqual([]);
      expect(keymap.label(id)).toBeUndefined();
    }
    const back = liveKeyboardGroups(keymap)
      .find((group) => group.id === 'view-display')
      ?.items.find((item) => item.id === 'back-view');
    expect(back?.keys).toEqual([]);
  });

  it('retains view defaults when an explicit shortcut lives only in a sketch', () => {
    const keymap = resolveKeymap({ 'sketch-line': ['5'] });
    expect(keymap.commandFor('5', ['model'])?.id).toBe('view-back');
    expect(keymap.commandFor('5', ['sketch'])?.id).toBe('sketch-line');
    expect(keymap.label('view-back')).toBe('5');
  });

  it('refuses a taken key and names the command that has it', () => {
    expect(bindingRefusal(DEFAULTS, 'view-grid', 'F')).toBe(
      'F is used by Fit view.'
    );
    // A global chord clashes with every context, sketches included.
    expect(bindingRefusal(DEFAULTS, 'sketch-line', 'Ctrl+S')).toBe(
      'Ctrl+S is used by Save a revision.'
    );
    expect(bindingRefusal(DEFAULTS, 'app-settings', 'L')).toBe(
      'L is used by Line.'
    );
    // Two commands share a key where only one is ever live; a command that
    // answers in both places takes it from both, so both are named.
    expect(bindingRefusal(DEFAULTS, 'view-front', 'M')).toBe(
      'M is used by Measure and Move.'
    );
    // Contexts that never hold at once do not clash.
    expect(bindingRefusal(DEFAULTS, 'view-measure', 'B')).toBeNull();
    expect(bindingRefusal(DEFAULTS, 'sketch-line', 'B')).toBeNull();
  });

  it('refuses a key the command already has, rather than listing it twice', () => {
    expect(bindingRefusal(DEFAULTS, 'view-fit', 'F')).toBe(
      'F is already a shortcut for Fit view.'
    );
  });

  it('frees a key once it is removed from its owner', () => {
    const freed = resolveKeymap(withBindings({}, 'view-fit', []));
    expect(freed.bindings('view-fit')).toEqual([]);
    expect(freed.label('view-fit')).toBeUndefined();
    expect(bindingRefusal(freed, 'view-grid', 'F')).toBeNull();
  });

  it('keeps the fixed keys and the browser chords out of the keymap', () => {
    expect(bindingRefusal(DEFAULTS, 'view-fit', 'Escape')).toBe(
      'Escape is kept for stepping back.'
    );
    expect(bindingRefusal(DEFAULTS, 'view-fit', 'Delete')).toBe(
      'Delete is kept for deleting the selection.'
    );
    expect(bindingRefusal(DEFAULTS, 'view-fit', 'Alt+ArrowDown')).toBe(
      'Alt+↓ is kept for moving through lists.'
    );
    expect(bindingRefusal(DEFAULTS, 'view-fit', 'Ctrl+W')).toBe(
      'Ctrl+W belongs to the browser and never reaches the workspace.'
    );
  });

  it('stores nothing for a command put back to its defaults', () => {
    const changed = withBindings({}, 'edit-redo', ['Ctrl+Shift+Z']);
    expect(changed).toEqual({ 'edit-redo': ['Ctrl+Shift+Z'] });
    expect(
      withBindings(changed, 'edit-redo', ['Ctrl+Shift+Z', 'Ctrl+Y'])
    ).toEqual({});
    expect(withoutOverride(changed, 'edit-redo')).toEqual({});
  });

  it('resets one command without touching the others', () => {
    const overrides = withBindings(
      withBindings({}, 'view-grid', ['H']),
      'view-fit',
      ['J']
    );
    const reset = resolveKeymap(withoutOverride(overrides, 'view-grid'));
    expect(reset.bindings('view-grid')).toEqual(['G']);
    expect(reset.bindings('view-fit')).toEqual(['J']);
  });

  it('publishes the live keymap to every surface', () => {
    const overrides = withBindings({}, 'view-grid', ['H']);
    setActiveKeymapOverrides(overrides);
    expect(activeKeymap().label('view-grid')).toBe('H');
    expect(labelWithKey('Toggle grid', activeKeymap().label('view-grid'))).toBe(
      'Toggle grid (H)'
    );
    expect(labelWithKey('Toggle grid', undefined)).toBe('Toggle grid');
  });
});

describe('typing and hints', () => {
  it('lets only modifier chords and function keys through a text field', () => {
    expect(chordLeavesTypingAlone('Ctrl+,')).toBe(true);
    expect(chordLeavesTypingAlone('Alt+M')).toBe(true);
    expect(chordLeavesTypingAlone('F2')).toBe(true);
    expect(chordLeavesTypingAlone('Shift+F2')).toBe(true);
    // These type, or move the caret.
    for (const chord of ['K', 'Shift+K', '?', 'Space', 'Home', 'PageDown']) {
      expect(chordLeavesTypingAlone(chord), chord).toBe(false);
    }
  });

  it('keeps the chords a field edits with for the field, however bound (#2150)', () => {
    // Ctrl+A bound to Open the command bar selects the field's text, as
    // Cmd+A does: a keydown with metaKey spells the same chord.
    const custom = resolveKeymap(
      withBindings({}, 'command-palette', ['Ctrl+K', 'Ctrl+A'])
    );
    expect(custom.commandFor('Ctrl+A', ['global'])?.id).toBe('command-palette');
    for (const modifier of ['ctrlKey', 'metaKey'] as const) {
      const chord = chordFromEvent({
        key: 'a',
        code: 'KeyA',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        [modifier]: true
      });
      expect(chord, modifier).toBe('Ctrl+A');
      expect(chordLeavesTypingAlone(chord ?? ''), modifier).toBe(false);
    }
    for (const chord of [
      'Ctrl+C',
      'Ctrl+V',
      'Ctrl+X',
      'Ctrl+Z',
      'Ctrl+Y',
      'Ctrl+Insert',
      'Ctrl+Shift+Z',
      'Ctrl+Shift+V',
      'Ctrl+Home',
      'Ctrl+Shift+End',
      'Alt+Home'
    ]) {
      expect(chordLeavesTypingAlone(chord), chord).toBe(false);
    }
    // Other Ctrl chords still reach a global command from a field.
    for (const chord of ['Ctrl+K', 'Ctrl+Shift+A', 'Ctrl+Alt+A', 'Ctrl+S']) {
      expect(chordLeavesTypingAlone(chord), chord).toBe(true);
    }
  });

  it("leaves a Mac field its physical Control+letter chords, not ⌘'s (#3179)", () => {
    // A Mac field moves the caret and kills text with Control+letter
    // (Control+E goes to the line's end); ⌘ is the app's modifier. Both
    // spell Ctrl+E, so the press decides, and only on a Mac.
    const control = key('e', { ctrlKey: true }, 'KeyE');
    const command = key('e', { metaKey: true }, 'KeyE');
    expect(chordFromEvent(control)).toBe('Ctrl+E');
    expect(chordFromEvent(command)).toBe('Ctrl+E');
    for (const letter of 'EFBNPDHKOT') {
      const chord = `Ctrl+${letter}`;
      expect(chordLeavesTypingAlone(chord, control, 'MacIntel'), chord).toBe(
        false
      );
      expect(chordLeavesTypingAlone(chord, command, 'MacIntel'), chord).toBe(
        true
      );
      // Control and ⌘ together are ⌘'s chord.
      expect(
        chordLeavesTypingAlone(
          chord,
          key('e', { ctrlKey: true, metaKey: true }, 'KeyE'),
          'MacIntel'
        ),
        chord
      ).toBe(true);
      // Windows and Linux fields keep today's rule.
      for (const platform of ['Win32', 'Linux x86_64']) {
        expect(chordLeavesTypingAlone(chord, control, platform), chord).toBe(
          true
        );
      }
    }
    // Only a bare Control+letter: Shift, Alt, keys other than letters and
    // function keys are unchanged, as are the cross-platform edit chords.
    for (const chord of ['Ctrl+Shift+E', 'Ctrl+Alt+E', 'Ctrl+1', 'Ctrl+\\']) {
      expect(chordLeavesTypingAlone(chord, control, 'MacIntel'), chord).toBe(
        true
      );
    }
    expect(chordLeavesTypingAlone('Ctrl+A', command, 'MacIntel')).toBe(false);
    // Text editors keep it, whatever they are; an iPad's keyboard edits
    // the same way.
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    for (const target of [
      document.createElement('input'),
      Object.assign(document.createElement('input'), { type: 'search' }),
      document.createElement('textarea'),
      editable
    ]) {
      for (const platform of ['MacIntel', 'iPad']) {
        expect(
          chordLeavesTypingAlone('Ctrl+E', { ...control, target }, platform),
          `${target.tagName} ${platform}`
        ).toBe(false);
      }
    }
    // A list or a checkbox edits no text: Control+S there still saves.
    for (const target of [
      document.createElement('select'),
      Object.assign(document.createElement('input'), { type: 'checkbox' }),
      Object.assign(document.createElement('input'), { type: 'range' })
    ]) {
      expect(
        chordLeavesTypingAlone('Ctrl+S', { ...control, target }, 'MacIntel'),
        target.tagName
      ).toBe(true);
    }
  });

  it('names the live key in hint copy, or nothing when unbound', () => {
    expect(keyHint(DEFAULTS, 'tool-union', 'union')).toBe('U union');
    const unbound = resolveKeymap(withBindings({}, 'tool-union', []));
    expect(keyHint(unbound, 'tool-union', 'union')).toBeNull();
    const moved = resolveKeymap(withBindings({}, 'tool-union', ['J']));
    expect(keyHint(moved, 'tool-union', 'union')).toBe('J union');
  });
});

describe('the control reference draws live keys', () => {
  it('shows a remap in place of the default', () => {
    const keymap = resolveKeymap(withBindings({}, 'view-grid', ['H']));
    const view = liveKeyboardGroups(keymap).find(
      (group) => group.id === 'view-display'
    );
    const grid = view?.items.find((item) => item.id === 'toggle-grid');
    expect(grid && liveControlKeys(grid, keymap)).toEqual(['H']);
    expect(grid?.keys).toEqual(['H']);
  });

  it('lists a tool the user gave a key', () => {
    const keymap = resolveKeymap(withBindings({}, 'tool-fillet', ['J']));
    const tools = liveKeyboardGroups(keymap).find(
      (group) => group.id === 'modeling-tools'
    );
    expect(
      tools?.items.find((item) => item.id === 'tool-fillet')
    ).toMatchObject({ keys: ['J'], action: TOOL_META.fillet.label });
    expect(
      liveKeyboardGroups(DEFAULTS)
        .find((group) => group.id === 'modeling-tools')
        ?.items.some((item) => item.id === 'tool-fillet')
    ).toBe(false);
  });
});
