import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAWING_TOOL_ACTIONS } from '../drawing/toolActions';
import { ANNOTATION_TOOL_KEYS, ANNOTATION_TOOLS } from '../drawing/toolKeys';
import { KEYMAP_COMMANDS, toolCommandId } from '../keymap';
import { TOOL_GROUPS } from '../tools';
import {
  EXPORT_FACE_DXF_ITEM_ID,
  LOOK_AT_FACE_ITEM_ID,
  SELECT_OTHER_ITEM_ID
} from '../viewportMenu';
import {
  ACTIONS,
  type ActionMenu,
  COMPACT_ENTRIES,
  DISPLAY_UNIT_ROWS,
  REGULAR_TOUCH_GAPS,
  actionEntry,
  pendingCompactActions,
  selectionVerbAction
} from './registry';

const src = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(resolve(src, path), 'utf8');
const app = read('App.tsx');

/** The source between a start marker and the first end marker after it. */
function block(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  expect(from, `missing ${start}`).toBeGreaterThanOrEqual(0);
  const to = text.indexOf(end, from);
  expect(to, `missing the end of ${start}`).toBeGreaterThan(from);
  return text.slice(from, to);
}

const literalIds = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1]!);

const withSource = (source: string) =>
  ACTIONS.filter((entry) => entry.sources.includes(source as never));

/** The action a menu's item runs, by the menu's own item id. */
const menuAction = (menu: ActionMenu, item: string) =>
  ACTIONS.find((entry) =>
    entry.menuItems.some((route) => route.menu === menu && route.item === item)
  )?.id;

describe('action registry', () => {
  it('names every action once, with a label and a source', () => {
    const ids = ACTIONS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of ACTIONS) {
      expect(entry.label.trim(), entry.id).not.toBe('');
      expect(entry.sources.length, entry.id).toBeGreaterThan(0);
    }
  });

  it('holds every keymap command under its own id', () => {
    for (const command of KEYMAP_COMMANDS) {
      expect(actionEntry(command.id)?.sources, command.id).toContain('keymap');
    }
    expect(withSource('keymap')).toHaveLength(KEYMAP_COMMANDS.length);
  });

  it('holds exactly the command bar’s fixed rows', () => {
    const palette = block(
      app,
      'const paletteCommands = withDistinctLabels<PaletteCommand>([',
      '\n  ]);'
    );
    // The two templated row families, read from the same block.
    expect(palette).toContain('id: `tool-${toolId}`');
    expect(palette).toContain('id: `file-display-units-${unit}`');
    const unitList = /\(\[([^\]]+)\] as const\)\.map\(\(unit\)/.exec(palette);
    expect(unitList, 'the unit rows’ list').not.toBeNull();
    const units = literalIds(unitList![1]!, /'([^']+)'/g);
    expect(DISPLAY_UNIT_ROWS.map(([unit]) => unit)).toEqual(units);

    // Draw's tools, one row each from the module Draw reads (U12).
    expect(palette).toContain('DRAWING_TOOL_ACTIONS.map(');
    expect(palette).toContain('drawingToolRow(drawingTool)');

    // The mode rows, one from each entry of the list ahead of their template.
    expect(palette).toContain('id: `workspace-mode-${mode}`');
    const modes = new Set(
      literalIds(
        palette.slice(0, palette.indexOf('id: `workspace-mode-${mode}`')),
        /\[\s*'(view|tweak|build|assemble|drawing)',\s*'/g
      )
    );
    expect(modes.size).toBe(5);

    const rows = new Set(literalIds(palette, /\bid: '([^']+)'/g));
    for (const mode of modes) rows.add(`workspace-mode-${mode}`);
    for (const group of TOOL_GROUPS) {
      for (const tool of group.tools) rows.add(toolCommandId(tool));
    }
    for (const unit of units) rows.add(`file-display-units-${unit}`);
    for (const action of DRAWING_TOOL_ACTIONS) rows.add(action.id);
    const registered = new Set(withSource('command-bar').map((e) => e.id));
    expect([...registered].sort()).toEqual([...rows].sort());
  });

  it('lists Export IGES beside Export STEP, gated as STEP and run as File’s IGES (#2421)', () => {
    const palette = block(
      app,
      'const paletteCommands = withDistinctLabels<PaletteCommand>([',
      '\n  ]);'
    );
    const row = (id: string) => {
      const at = palette.indexOf(`id: '${id}'`);
      expect(at, id).toBeGreaterThanOrEqual(0);
      const next = palette.slice(at + 1).search(/\bid: ['`]/);
      return palette.slice(at, next < 0 ? undefined : at + 1 + next);
    };
    const step = row('file-export-step');
    const iges = row('file-export-iges');
    expect(iges).toContain("label: 'Export IGES'");
    expect(iges).toContain("group: 'File'");
    // One reason for both rows, the plan of the row on screen's export.
    for (const exact of [step, iges]) {
      expect(exact).toContain('disabledReason: paletteExactExportReason,');
      expect(exact).toContain('note: shownExactExportControls?.note ?? null,');
    }
    // File's and the compact sheets' reason, a parameter edit included: a
    // pending or drafted edit turns the palette's STEP and IGES off too.
    expect(block(app, 'const paletteExactExportReason =', ';')).toContain(
      ': exactExportStartReason'
    );
    const start = block(app, 'const exactExportStartReason =', ';');
    expect(start).toContain('shownExactExportReason');
    expect(start).toContain('parameterEditPending || parameterDraftActive');
    expect(app).toContain('disabledReason: exactExportStartReason,');
    expect(app).toContain(
      '{ exactExportDisabledReason: exactExportStartReason }'
    );
    // The handler File's IGES runs, on the desktop and compact sheets alike.
    expect(iges).toContain('run: () => void handleExportIges()');
    expect(app).toContain('onExportIges={() => void handleExportIges()}');
    expect(app).toContain('run: () => void handleExportIges()\n          },');
    expect(actionEntry('file-export-iges')?.sources).toEqual(['command-bar']);
    expect(COMPACT_ENTRIES['file-export-iges']).toBe('overflow-menu');
  });

  it('maps every App menu item to an action, menu by menu', () => {
    // Each menu is built in its own App function; its items are written
    // `item: { id: …`, and a templated id is recorded ending in `*`.
    const builders: Record<ActionMenu, string> = {
      viewport: 'function handleViewportContextMenu(',
      selection: 'function openViewportSelectionContextMenu(',
      'history-row': 'function featureMenuEntries('
    };
    for (const [menu, start] of Object.entries(builders) as [
      ActionMenu,
      string
    ][]) {
      const items = new Set(
        [
          ...block(app, start, '\n  function ').matchAll(
            /item: \{\s*id: (?:'([^']+)'|`([^`$]+)\$\{)/g
          )
        ].map((match) => match[1] ?? `${match[2]}*`)
      );
      expect(items.size, menu).toBeGreaterThan(0);
      // Select other is built in the viewport handler, which hands it to
      // the selection menu too; Look at face and the face outline export
      // come from `withFaceVerbs`.
      expect(block(app, builders.viewport, '\n  function ')).toContain(
        'item: selectOtherMenuItem(selectOther.count)'
      );
      if (menu !== 'history-row') items.add(SELECT_OTHER_ITEM_ID);
      if (menu === 'selection') {
        items.add(LOOK_AT_FACE_ITEM_ID);
        items.add(EXPORT_FACE_DXF_ITEM_ID);
      }
      const registered = ACTIONS.flatMap((entry) =>
        entry.menuItems
          .filter((item) => item.menu === menu)
          .map((item) => item.item)
      );
      expect(new Set(registered).size, menu).toBe(registered.length);
      expect([...registered].sort(), menu).toEqual([...items].sort());
    }
    // Where an item id repeats across menus, each menu keeps its own action.
    expect(menuAction('selection', 'delete')).toBe('selection-delete');
    expect(menuAction('history-row', 'delete')).toBe('feature-delete');
    expect(menuAction('selection', 'edit')).toBe('feature-edit');
    expect(menuAction('history-row', 'edit')).toBe('feature-edit');
    expect(menuAction('selection', 'move')).toBe('tool-transform');
  });

  it('runs File’s face outline export from a face’s menu, not a copy of it (#2101)', () => {
    expect(menuAction('selection', EXPORT_FACE_DXF_ITEM_ID)).toBe(
      'file-export-face-dxf'
    );
    // The menu item takes the palette command's reason and runs that
    // command, so both use the selected face and refuse alike.
    expect(app).toContain(
      "paletteCommands.find(\n    (command) => command.id === 'file-export-face-dxf'\n  )"
    );
    expect(app).toContain(
      'disabledReason: faceDxfCommand.disabledReason ?? null'
    );
    expect(app).toContain(
      '} else if (itemId === EXPORT_FACE_DXF_ITEM_ID) {\n                  if (faceDxfCommand && !faceDxfCommand.disabledReason)\n                    faceDxfCommand.run();'
    );
  });

  it('holds exactly the verb rail’s verbs', () => {
    expect(selectionVerbAction('tool:fillet')).toBe('tool-fillet');
    expect(selectionVerbAction('action:offset-face')).toBe(
      'selection-offset-face'
    );
    const capabilities = read('lib/interaction/capabilities.ts');
    const actions = literalIds(
      block(capabilities, 'export type SelectionActionId =', ';'),
      /\| '([^']+)'/g
    );
    const callout = read('lib/selectionCallout.ts');
    const others = literalIds(
      block(callout, 'export type SelectionCalloutVerbId =', ';'),
      /\| '([^']+)'/g
    );
    // The tools a pick offers: `tools(…)` lists, and an unarmed edge's
    // Fillet and Chamfer (`edgeVerb` falls back to the tool).
    const verbs = block(
      callout,
      'export function selectionCalloutVerbs(',
      '\n}\n'
    );
    const tools = new Set([
      ...[...verbs.matchAll(/\btools\(([^)]*)\)/g)].flatMap((match) =>
        literalIds(match[1]!, /'([^']+)'/g)
      ),
      ...literalIds(verbs, /\b(?:edgeVerb|toolVerb)\('([^']+)'/g)
    ]);
    expect(tools.size).toBeGreaterThan(0);
    const expected = new Set([
      ...actions.map((id) => `action:${id}`),
      ...others,
      ...[...tools].map((tool) => `tool:${tool}`)
    ]);
    const registered = withSource('selection-verb');
    expect(registered.map((entry) => entry.id).sort()).toEqual(
      [...expected].map(selectionVerbAction).sort()
    );
  });

  it('holds every Draw tool with the key Draw answers to', () => {
    for (const kind of ANNOTATION_TOOLS) {
      expect(actionEntry(`drawing-${kind}`)?.fixedKeys).toEqual([
        ANNOTATION_TOOL_KEYS[kind]
      ]);
    }
    expect(withSource('drawing')).toHaveLength(ANNOTATION_TOOLS.length + 3);
    // Draw reads its keys from the shared module, not a copy of its own.
    const drawing = read('components/DrawingWorkspace.tsx');
    expect(drawing).toContain("from '../lib/drawing/toolKeys'");
    expect(drawing).not.toMatch(/const (ANNOTATION_TOOL_KEYS|\w+_TOOL_KEY) =/);
  });

  it('holds the keys surfaces handle themselves, by the key each answers to', () => {
    const clipboard = block(
      app,
      "async function handleSketchClipboardKey(key: 'a' | 'c' | 'v')",
      '\n  }\n'
    );
    const timeline = block(
      read('components/assembly/MotionStudyTimeline.tsx'),
      'function onKeyDown(event: ReactKeyboardEvent<HTMLElement>)',
      '\n  }\n'
    );
    // Each fixed key, the handler that answers it, and what it runs there.
    const fixed: [
      id: string,
      key: string | string[],
      source: string,
      handled: string
    ][] = [
      ['sketch-select-all', 'Ctrl+A', clipboard, "if (key === 'a') {"],
      ['sketch-copy', 'Ctrl+C', clipboard, "if (key === 'c') {"],
      [
        'sketch-paste',
        'Ctrl+V',
        clipboard,
        'const copied = sketchClipboardRef.current;'
      ],
      ['motion-play-pause', 'Space', timeline, "if (event.key === ' ') {"],
      ['motion-key-pose', 'K', timeline, "event.key === 'K') keyAtPlayhead()"],
      ['motion-previous-key', '[', timeline, "event.key === '[') jumpKey(-1)"],
      ['motion-next-key', ']', timeline, "event.key === ']') jumpKey(1)"],
      [
        'motion-delete-key',
        ['Delete', 'Backspace'],
        timeline,
        "event.key === 'Delete' || event.key === 'Backspace'"
      ]
    ];
    for (const [id, key, source, handled] of fixed) {
      expect(source, id).toContain(handled);
      expect(actionEntry(id)?.sources, id).toEqual(['fixed-key']);
      expect(actionEntry(id)?.fixedKeys, id).toEqual([key].flat());
    }
    // Every key the timeline answers is accounted for. Escape only closes
    // its Add menu, as Escape closes any menu, so it is not an action.
    expect(literalIds(timeline, /event\.key === '([^']+)'/g).sort()).toEqual(
      [' ', 'Backspace', 'Delete', 'Escape', 'K', '[', ']', 'k'].sort()
    );
    expect(withSource('fixed-key')).toHaveLength(fixed.length);
  });

  it('gives Assemble’s sheet what slice 8 builds, and nothing it does not', () => {
    const assembleSheet = Object.entries(COMPACT_ENTRIES)
      .filter(([, surface]) => surface === 'assemble-sheet')
      .map(([id]) => id)
      .sort();
    expect(assembleSheet).toEqual(
      [
        'assembly-joint',
        'assembly-ground',
        'assembly-play',
        'motion-play-pause',
        'motion-key-pose',
        'motion-previous-key',
        'motion-next-key',
        'motion-delete-key'
      ].sort()
    );
    // Every Assemble command and every timeline key has its compact entry.
    expect(
      pendingCompactActions()
        .map((entry) => entry.id)
        .filter((id) => id.startsWith('assembly-') || id.startsWith('motion-'))
    ).toEqual([]);
  });

  it('gives View’s tray what slice 7 builds, and nothing it does not', () => {
    const viewTray = Object.entries(COMPACT_ENTRIES)
      .filter(([, surface]) => surface === 'view-tray')
      .map(([id]) => id)
      .sort();
    expect(viewTray).toEqual(
      [
        'view-measure',
        'view-section',
        'view-section-pick',
        'view-display',
        'view-xray',
        'view-grid',
        'view-projection',
        'view-orbit-mode',
        'view-fit',
        'view-front',
        'view-back',
        'view-left',
        'view-right',
        'view-top',
        'view-bottom',
        'view-iso',
        'body-visibility',
        'view-isolate-body',
        'view-show-all'
      ].sort()
    );
    // A face's Look at is the model's long-press action sheet (slice 5).
    expect(COMPACT_ENTRIES['view-normal-to-face']).toBe('action-sheet');
    // Tweak's exports were reached from the overflow menu already.
    expect(COMPACT_ENTRIES['file-export-step']).toBe('overflow-menu');
    expect(COMPACT_ENTRIES['file-export-mesh']).toBe('overflow-menu');
  });

  it('gives every Draw tool a command-bar row, in Draw only, running Draw’s own handler', () => {
    const drawing = withSource('drawing');
    expect(drawing).toHaveLength(25);
    for (const entry of drawing) {
      expect(entry.sources, entry.id).toEqual(['drawing', 'command-bar']);
    }
    expect(DRAWING_TOOL_ACTIONS.map((action) => action.id).sort()).toEqual(
      drawing.map((entry) => entry.id).sort()
    );
    // The rows: listed only while Draw is open, each built by one function
    // that runs the action's entry in the handler map, with the reason a
    // tool cannot start now.
    const palette = block(
      app,
      'const paletteCommands = withDistinctLabels<PaletteCommand>([',
      '\n  ]);'
    );
    expect(palette).toMatch(
      /\.\.\.\(drawingMode\s*\?\s*DRAWING_TOOL_ACTIONS\.map\(/
    );
    const row = block(
      app,
      'const drawingToolRow = (drawingTool: DrawingToolAction)',
      '\n  };\n'
    );
    expect(row).toContain('id: drawingTool.id');
    expect(row).toContain('run: actionHandlers[drawingTool.id]');
    expect(row).toContain('status.disabledReason');
    // The entry runs Draw's handler, the one its keys, toolbar and tray run.
    const handlers = block(
      app,
      'const drawingToolHandlers = Object.fromEntries(',
      ') as Record<'
    );
    expect(handlers).toContain('drawingTools?.run(action.id)');
    expect(
      block(app, 'const actionHandlers = {', '} satisfies ActionHandlers;')
    ).toContain('...drawingToolHandlers');
    expect(app).toContain('onToolBridge={setDrawingTools}');
    const workspace = read('components/DrawingWorkspace.tsx');
    const keys = block(
      workspace,
      'shortcutRef.current = (event: KeyboardEvent) => {',
      '\n  };\n'
    );
    expect(keys).toContain('runToolAction(action.id);');
    expect(workspace).toContain('run: (id) => runToolActionRef.current(id)');
    // The toolbar and the compact tray start a tool through it too.
    expect(workspace).toContain(
      'kind ? runToolAction(`drawing-${kind}`) : chooseTool(null)'
    );
    expect(workspace).toContain(
      'onTool: (kind) => runToolAction(`drawing-${kind}`)'
    );
    for (const view of ['section', 'detail', 'auxiliary']) {
      expect(
        workspace.split(`onToggle: () => runToolAction('drawing-${view}-view')`)
          .length - 1,
        view
      ).toBe(2);
    }
  });

  it('gives Draw’s tray every drawing tool, and nothing else', () => {
    const drawTray = Object.entries(COMPACT_ENTRIES)
      .filter(([, surface]) => surface === 'draw-tray')
      .map(([id]) => id)
      .sort();
    const drawing = ACTIONS.filter((entry) =>
      entry.sources.includes('drawing')
    ).map((entry) => entry.id);
    // Draw's 25 letter keys: 22 annotation tools and 3 view tools.
    expect(drawing).toHaveLength(25);
    expect(drawTray).toEqual([...drawing].sort());
    expect(drawTray).toEqual(
      [
        ...ANNOTATION_TOOLS.map((kind) => `drawing-${kind}`),
        'drawing-section-view',
        'drawing-detail-view',
        'drawing-auxiliary-view'
      ].sort()
    );
  });

  it('gives the sketch what slice 6 builds: every sketch key and the clipboard', () => {
    const sketchActions = ACTIONS.filter(
      ({ id }) =>
        id.startsWith('sketch-') &&
        actionEntry(id)?.sources.some(
          (source) => source === 'keymap' || source === 'fixed-key'
        )
    ).map(({ id }) => id);
    // Every sketch-mode key and Ctrl+A, C and V has a compact home.
    expect(sketchActions.length).toBeGreaterThan(0);
    for (const id of sketchActions) {
      expect(COMPACT_ENTRIES[id], id).toBeDefined();
    }
    const on = (surface: string) =>
      Object.entries(COMPACT_ENTRIES)
        .filter(([, entry]) => entry === surface)
        .map(([id]) => id)
        .sort();
    expect(on('sketch-tray')).toEqual(
      [
        'sketch-select',
        'sketch-line',
        'sketch-arc',
        'sketch-circle',
        'sketch-rectangle',
        'sketch-polygon',
        'sketch-ellipse',
        'sketch-spline',
        'sketch-text',
        'sketch-project'
      ].sort()
    );
    expect(on('sketch-sheet')).toEqual(
      [
        'sketch-extrude',
        'sketch-dimension',
        'sketch-construction',
        'sketch-trim',
        'sketch-extend',
        'sketch-offset',
        'sketch-select-all',
        'sketch-copy',
        'sketch-paste'
      ].sort()
    );
    expect(COMPACT_ENTRIES['sketch-finish']).toBe('header');
    // The clipboard's keys were keyboard-only on the regular stage.
    for (const id of ['sketch-select-all', 'sketch-copy', 'sketch-paste']) {
      expect(REGULAR_TOUCH_GAPS, id).toContain(id);
    }
  });

  it('lists only registered actions as touch gaps and compact entries', () => {
    for (const id of REGULAR_TOUCH_GAPS) {
      expect(actionEntry(id), id).toBeDefined();
    }
    for (const id of Object.keys(COMPACT_ENTRIES)) {
      expect(actionEntry(id), id).toBeDefined();
    }
    expect(pendingCompactActions().length).toBe(
      ACTIONS.length - Object.keys(COMPACT_ENTRIES).length
    );
  });

  it('reaches every panel, selection and action sheet entry by taps in the compact e2e', () => {
    // U12 slice 5 marks these surfaces; its spec names each action it runs
    // with `reached(id)`, driving them by taps, swipes and holds alone.
    const surfaces = new Set([
      'panel-sheet',
      'selection-sheet',
      'action-sheet'
    ]);
    const marked = Object.entries(COMPACT_ENTRIES)
      .filter(([, surface]) => surface !== undefined && surfaces.has(surface))
      .map(([id]) => id)
      .sort();
    expect(marked.length).toBeGreaterThan(0);
    const spec = readFileSync(
      resolve(src, '..', '..', '..', 'test/e2e/compact-panels.spec.ts'),
      'utf8'
    );
    const reached = new Set(literalIds(spec, /\breached\('([^']+)'\)/g));
    expect(marked.filter((id) => !reached.has(id))).toEqual([]);
    // Nothing reached is left unmarked, or named that is not an action.
    expect([...reached].sort()).toEqual(marked);
    // Taps only: no key, hover, right button or double-click drives it.
    for (const input of [
      'keyboard.',
      '.press(',
      '.hover(',
      'dblclick',
      "button: 'right'"
    ]) {
      expect(spec, input).not.toContain(input);
    }
  });
});
