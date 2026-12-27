import { ANNOTATION_TOOL_LABELS } from '../drawing/annotationPicking';
import { DRAWING_TOOL_ACTIONS } from '../drawing/toolActions';
import { ANNOTATION_TOOLS } from '../drawing/toolKeys';
import type { SelectionActionId } from '../interaction/capabilities';
import { KEYMAP_COMMANDS, toolCommandId } from '../keymap';
import { TOOL_GROUPS, type ToolId } from '../tools';
import {
  EXPORT_FACE_DXF_ITEM_ID,
  LOOK_AT_FACE_ITEM_ID,
  SELECT_OTHER_ITEM_ID
} from '../viewportMenu';

/**
 * Every user-reachable action, once (U12 slice 1; plan in
 * `docs/plans/compact-mobile-workspace-plan-2026-11-26.md`).
 *
 * Today an action is named in up to five places that do not know about one
 * another: the remappable keymap, the command bar's rows, the right-click
 * menus, the selection verbs, and keys a surface handles itself (Draw's
 * letters, the sketch clipboard, the motion timeline). This list joins them
 * under one id per action, so the compact workspace can prove it reaches
 * every one of them. `registry.test.ts` reads each source and fails when an
 * action is added there without an entry here, or an entry outlives its
 * source.
 *
 * Ids: a keymap command and its command-bar row already share one id
 * (`keymap.ts`), and a tool's id is `tool-<tool>`. Menu items, whose own ids
 * are local to their menu (two menus have a `delete`), name the action they
 * run. The registry holds no behaviour yet: dispatch still lives where it
 * does today, and moves here surface by surface.
 *
 * Not yet covered, each joining with the slice that rebuilds its surface:
 * component-local menus (panel headers, sheet tabs, assembly rows), and the
 * per-document command-bar rows (one per feature and parameter), which are
 * data rather than actions.
 */

/** Where an action can be started from today. */
export type ActionSource =
  | 'keymap'
  | 'command-bar'
  | 'menu'
  | 'selection-verb'
  | 'drawing'
  | 'fixed-key'
  | 'pointer-gesture';

/** The App menus whose items the registry covers. */
export type ActionMenu = 'viewport' | 'selection' | 'history-row';

export interface ActionEntry {
  readonly id: string;
  /** A plain name for lists, reviews and the parity report. */
  readonly label: string;
  readonly sources: readonly ActionSource[];
  /** The menu items that run it, by their menu-local ids. */
  readonly menuItems: readonly { menu: ActionMenu; item: string }[];
  /** Keys outside the remappable keymap, or the pointer gesture. */
  readonly fixedKeys: readonly string[];
}

/**
 * The compact workspace's homes for an action (the plan's information
 * architecture). Later slices fill `COMPACT_ENTRIES` as they build each one.
 */
export type CompactSurface =
  | 'header'
  | 'project-sheet'
  | 'mode-tabs'
  | 'floating-controls'
  | 'context-tray'
  | 'all-tools'
  | 'tool-tray'
  | 'selection-sheet'
  | 'panel-sheet'
  | 'action-sheet'
  | 'view-tray'
  | 'tweak-sheet'
  | 'sketch-tray'
  | 'sketch-sheet'
  | 'assemble-sheet'
  | 'draw-tray'
  | 'command-search'
  | 'settings'
  | 'overflow-menu';

/** Each action's compact entry point; an action not listed is pending. */
export const COMPACT_ENTRIES: Readonly<
  Partial<Record<string, CompactSurface>>
> = {
  // Slice 2, the compact frame: the floating pair on the stage, the mode
  // tabs, the header's back and search buttons, and its overflow menu with
  // Settings, Help and the File menu's actions.
  'edit-undo': 'floating-controls',
  'edit-redo': 'floating-controls',
  'workspace-mode-view': 'mode-tabs',
  'workspace-mode-tweak': 'mode-tabs',
  'workspace-mode-build': 'mode-tabs',
  'workspace-mode-assemble': 'mode-tabs',
  'workspace-mode-drawing': 'mode-tabs',
  'file-home': 'header',
  'command-palette': 'command-search',
  'app-settings': 'overflow-menu',
  'app-help': 'overflow-menu',
  'app-about': 'overflow-menu',
  'project-share': 'overflow-menu',
  'project-properties': 'overflow-menu',
  'project-history-text': 'overflow-menu',
  'project-convert-units': 'overflow-menu',
  'shortcut-reference': 'overflow-menu',
  'file-save': 'overflow-menu',
  'file-save-named': 'overflow-menu',
  'file-import': 'overflow-menu',
  'file-import-project': 'overflow-menu',
  'file-insert-project': 'overflow-menu',
  'file-export-project': 'overflow-menu',
  'file-export-step': 'overflow-menu',
  'file-export-iges': 'overflow-menu',
  'file-export-mesh': 'overflow-menu',
  'file-export-image': 'overflow-menu',
  'file-export-cnc-layout': 'overflow-menu',
  // Slice 5, panels: the segmented panel sheet (the panel bar, the command
  // bar's panel rows, Ctrl+\, the header's warning count) and History as a
  // touch list: a tap edits a step, a swipe suppresses, deletes or rolls
  // back. `compact-panels.spec.ts` reaches each of these by taps.
  'panel-history': 'panel-sheet',
  'panel-objects': 'panel-sheet',
  'panel-parameters': 'panel-sheet',
  'panel-revisions': 'panel-sheet',
  'panel-diagnostics': 'panel-sheet',
  'panel-comments': 'panel-sheet',
  'panels-hide-all': 'panel-sheet',
  'feature-edit': 'panel-sheet',
  'feature-suppress': 'panel-sheet',
  'feature-delete': 'panel-sheet',
  'history-rollback': 'panel-sheet',
  // A History row's long press, and the model's, open the same menus as
  // action sheets. Those menus also run Fit, the display toggles and a
  // body's visibility, whose home is View's tray below.
  'feature-rename': 'action-sheet',
  // The same sheet moves a step one place up or down; the row's hold and
  // drag moves it further.
  'feature-reorder': 'action-sheet',
  'view-normal-to-face': 'action-sheet',
  // A sketch's or a datum's row: its section, from the same sheet.
  'view-section-on-plane': 'action-sheet',
  // The selection chip's sheet: the double-click picks and the filter.
  'selection-whole-body': 'selection-sheet',
  'selection-filter': 'selection-sheet',
  // Slice 10: the project sheet (a tap on the header's project name) holds
  // the name field, the File menu's units and Duplicate project; Settings
  // › Advanced the support exports; the header's search, full-screen, takes
  // a typed command and opens the assistant.
  'project-rename': 'project-sheet',
  'project-duplicate': 'project-sheet',
  'file-display-units-mm': 'project-sheet',
  'file-display-units-cm': 'project-sheet',
  'file-display-units-m': 'project-sheet',
  'file-display-units-inch': 'project-sheet',
  'file-export-diagnostics': 'settings',
  'file-export-interaction-log': 'settings',
  'command-slash': 'command-search',
  'assistant-toggle': 'command-search',
  // Slice 4, Build: every tool from the All tools sheet, and a pick's own
  // verbs from the tray at rest, as the verb rail offers them. A running
  // tool's tray row (its Options, Cancel and Done) is each command's own
  // chrome, not a registry action, so no entry names `tool-tray`.
  ...Object.fromEntries(
    TOOL_GROUPS.flatMap((group) => group.tools).map((tool) => [
      toolCommandId(tool),
      'all-tools' as const
    ])
  ),
  'selection-resize-body': 'context-tray',
  'selection-offset-face': 'context-tray',
  'selection-resize-radial-face': 'context-tray',
  'selection-edit-fillet': 'context-tray',
  'selection-remove-fillet': 'context-tray',
  'selection-remove-all-fillets': 'context-tray',
  'selection-remove-face-feature': 'context-tray',
  'selection-sketch-on-face': 'context-tray',
  'selection-fillet': 'context-tray',
  'selection-chamfer': 'context-tray',
  'selection-chamfer-chain': 'context-tray',
  'selection-fillet-face-edges': 'context-tray',
  'selection-chamfer-face-edges': 'context-tray',
  'selection-extrude-region': 'context-tray',
  'selection-text-on-face': 'context-tray',
  'selection-edit-face': 'context-tray',
  'selection-offset-faces': 'context-tray',
  // Slice 7, View's tray: Measure, and the Section, Display, Views and
  // Parts pages it opens (Fit, grid, projection and orbit on Display; a
  // body's visibility, Show only and Show all on Parts). Tweak's sheet
  // offers STEP and mesh export too, already reached from the overflow
  // menu; its parameters and configurations are document rows, not actions.
  'view-measure': 'view-tray',
  'view-section': 'view-tray',
  // The Section page's Pick, and its Re-pick once the cut's source is gone.
  'view-section-pick': 'view-tray',
  'view-display': 'view-tray',
  'view-xray': 'view-tray',
  'view-grid': 'view-tray',
  'view-projection': 'view-tray',
  'view-orbit-mode': 'view-tray',
  'view-fit': 'view-tray',
  'view-front': 'view-tray',
  'view-back': 'view-tray',
  'view-left': 'view-tray',
  'view-right': 'view-tray',
  'view-top': 'view-tray',
  'view-bottom': 'view-tray',
  'view-iso': 'view-tray',
  'body-visibility': 'view-tray',
  'view-isolate-body': 'view-tray',
  'view-show-all': 'view-tray',
  // Slice 6, the sketch: its draw tools in the tray (a slot's other types,
  // the polygon among them, in the tray's own chooser), Finish in the
  // header, and the rest on the All sketch tools page: the modify tools,
  // construction, dimension, Extrude, and the selection's Select all, Copy
  // and Paste (also on the page the selection chip opens).
  'sketch-select': 'sketch-tray',
  'sketch-line': 'sketch-tray',
  'sketch-arc': 'sketch-tray',
  'sketch-circle': 'sketch-tray',
  'sketch-rectangle': 'sketch-tray',
  'sketch-polygon': 'sketch-tray',
  'sketch-ellipse': 'sketch-tray',
  'sketch-spline': 'sketch-tray',
  'sketch-text': 'sketch-tray',
  'sketch-project': 'sketch-tray',
  'sketch-finish': 'header',
  'sketch-extrude': 'sketch-sheet',
  'sketch-dimension': 'sketch-sheet',
  'sketch-construction': 'sketch-sheet',
  'sketch-trim': 'sketch-sheet',
  'sketch-extend': 'sketch-sheet',
  'sketch-offset': 'sketch-sheet',
  'sketch-select-all': 'sketch-sheet',
  'sketch-copy': 'sketch-sheet',
  'sketch-paste': 'sketch-sheet',
  // Slice 8, Assemble's sheet: the Joints page's Add (the joint card), a
  // part's Fix in place on the Parts page, and a joint's Play; the motion
  // study timeline's buttons for what its keys do, Previous key and Next key
  // among them.
  'assembly-joint': 'assemble-sheet',
  'assembly-ground': 'assemble-sheet',
  'assembly-play': 'assemble-sheet',
  'motion-play-pause': 'assemble-sheet',
  'motion-key-pose': 'assemble-sheet',
  'motion-previous-key': 'assemble-sheet',
  'motion-next-key': 'assemble-sheet',
  'motion-delete-key': 'assemble-sheet',
  // Slice 9, Draw's tray: every annotation tool from Annotate's five
  // groups, and the section, detail and auxiliary view tools from Views.
  // Draw's sheets, properties and exports are its own controls, not
  // registry actions.
  ...Object.fromEntries(
    ANNOTATION_TOOLS.map((kind) => [`drawing-${kind}`, 'draw-tray' as const])
  ),
  'drawing-section-view': 'draw-tray',
  'drawing-detail-view': 'draw-tray',
  'drawing-auxiliary-view': 'draw-tray'
};

// ── Sources ────────────────────────────────────────────────────────────

/**
 * The command bar's fixed rows that have no keymap command, by their row id
 * in `App.tsx` (`paletteCommands`). Rows that share a keymap id take its
 * label; tool rows come from `TOOL_GROUPS`, and the unit rows from
 * `DISPLAY_UNIT_ROWS`.
 */
const COMMAND_BAR_ONLY: readonly (readonly [id: string, label: string])[] = [
  ['view-show-all', 'Show all bodies'],
  ['view-isolate-body', 'Isolate selected body'],
  ['view-section', 'Section view'],
  ['view-section-pick', 'Section: pick a face or plane'],
  ['file-export-project', 'Export project'],
  ['file-import-project', 'Import project'],
  ['file-insert-project', 'Insert project'],
  ['file-export-face-dxf', 'Export face outline as DXF'],
  ['file-export-cnc-layout', 'Export CNC cut layout (DXF)'],
  ['file-export-flat-pattern', 'Flat pattern'],
  ['file-export-step', 'Export STEP'],
  ['file-export-iges', 'Export IGES'],
  ['file-export-mesh', 'Export mesh'],
  ['file-export-image', 'Export image'],
  ['file-export-diagnostics', 'Export diagnostics'],
  ['file-export-interaction-log', 'Export interaction log'],
  ['file-import', 'Import CAD files'],
  ['file-home', 'Back to projects'],
  ['workspace-mode-view', 'Switch to View mode'],
  ['workspace-mode-tweak', 'Switch to Tweak mode'],
  ['workspace-mode-build', 'Switch to Build mode'],
  ['workspace-mode-assemble', 'Switch to Assemble mode'],
  ['workspace-mode-drawing', 'Switch to Draw mode'],
  ['app-help', 'Help & keyboard shortcuts'],
  // The live agent bridge's connect-code fallback (L21 B5).
  ['agent-connect-code', 'Connect an agent with a code'],
  ['project-rename', 'Rename project'],
  ['project-duplicate', 'Duplicate project'],
  ['project-share', 'Share project…'],
  ['project-properties', 'Project properties…'],
  ['project-history-text', 'History as text'],
  ['project-convert-units', 'Convert stored units…'],
  ['app-about', 'About OpenZCAD'],
  // The model panels and Comments by name (U12 slice 5).
  ['panel-history', 'Open History'],
  ['panel-objects', 'Open Objects'],
  ['panel-parameters', 'Open Parameters'],
  ['panel-revisions', 'Open Revisions'],
  ['panel-diagnostics', 'Open Diagnostics'],
  ['body-color', 'Body color…'],
  ['panel-comments', 'Open Comments']
];

/** Keymap commands that also have a command-bar row of the same id. */
const KEYMAP_ROWS_IN_COMMAND_BAR: ReadonlySet<string> = new Set([
  'view-measure',
  'view-front',
  'view-top',
  'view-right',
  'view-iso',
  'view-back',
  'view-bottom',
  'view-left',
  'view-fit',
  'view-normal-to-face',
  'view-grid',
  'view-display',
  'view-projection',
  'view-xray',
  'view-orbit-mode',
  'edit-undo',
  'edit-redo',
  'file-save',
  'file-save-named',
  'app-settings'
]);

/** The command bar's per-unit rows (I03), `file-display-units-<unit>`. */
export const DISPLAY_UNIT_ROWS: readonly (readonly [
  unit: string,
  label: string
])[] = [
  ['mm', 'Show lengths in millimeters'],
  ['cm', 'Show lengths in centimeters'],
  ['m', 'Show lengths in meters'],
  ['inch', 'Show lengths in inches']
];

/**
 * The App menus' items and the action each runs. A `*` stands for the
 * numbered tail of a templated id (`repair-datum-vertex-0`, `-1`, …).
 */
const MENU_ITEMS: readonly (readonly [
  menu: ActionMenu,
  item: string,
  action: string,
  label?: string
])[] = [
  // The empty viewport's menu, and View mode's menu over anything; over
  // stacked targets it leads with Select other.
  ['viewport', SELECT_OTHER_ITEM_ID, 'selection-select-other', 'Select other'],
  ['viewport', 'fit', 'view-fit'],
  ['viewport', 'grid', 'view-grid'],
  ['viewport', 'projection', 'view-projection'],
  ['viewport', 'xray', 'view-xray'],
  ['viewport', 'showAll', 'view-show-all'],
  // A selection's menu (`viewportMenu.ts` adds the face verbs, Look at
  // face and the face outline export; Select other leads it over stacked
  // targets).
  ['selection', SELECT_OTHER_ITEM_ID, 'selection-select-other'],
  ['selection', LOOK_AT_FACE_ITEM_ID, 'view-normal-to-face'],
  ['selection', EXPORT_FACE_DXF_ITEM_ID, 'file-export-face-dxf'],
  ['selection', 'fillet', toolCommandId('fillet')],
  ['selection', 'chamfer', toolCommandId('chamfer')],
  ['selection', 'move', toolCommandId('transform')],
  ['selection', 'union', toolCommandId('union')],
  ['selection', 'subtract', toolCommandId('subtract')],
  ['selection', 'hide', 'body-visibility', 'Show or hide body'],
  ['selection', 'isolate', 'view-isolate-body'],
  ['selection', 'fit', 'view-fit'],
  ['selection', 'flat-pattern', 'file-export-flat-pattern'],
  ['selection', 'edit', 'feature-edit', 'Edit feature'],
  ['selection', 'delete', 'selection-delete', 'Delete selection'],
  // A History row's menu (also its ⋯ button).
  ['history-row', 'edit', 'feature-edit'],
  ['history-row', 'measurements', 'feature-measurements', 'Measurements'],
  ['history-row', 'rename', 'feature-rename', 'Rename step'],
  ['history-row', 'repair-face', 'feature-repick', 'Re-pick a reference'],
  ['history-row', 'repick-to-face', 'feature-repick'],
  ['history-row', 'repair-datum-face*', 'feature-repick'],
  ['history-row', 'repair-datum-faces-both', 'feature-repick'],
  ['history-row', 'repair-datum-vertex-*', 'feature-repick'],
  ['history-row', 'repair-datum-vertices-all', 'feature-repick'],
  ['history-row', 'repair-datum-plane-edge', 'feature-repick'],
  ['history-row', 'repair-datum-axis-source', 'feature-repick'],
  ['history-row', 'visibility', 'body-visibility'],
  [
    'history-row',
    'sketch-visibility',
    'sketch-visibility',
    'Show or hide sketch'
  ],
  [
    'history-row',
    'sketch-export-dxf',
    'sketch-export-dxf',
    'Export sketch DXF'
  ],
  // A sketch's or a datum plane's row: cut the section on its plane.
  [
    'history-row',
    'section-on-plane',
    'view-section-on-plane',
    'Section on this plane'
  ],
  ['history-row', 'suppression', 'feature-suppress', 'Suppress or resume'],
  [
    'history-row',
    'rollback',
    'history-rollback',
    'Roll back or resume history'
  ],
  // A phone's row: its menu moves the step one place (its grip's arrow
  // keys do this on the regular stage, and hold and drag on a phone).
  ['history-row', 'move-up', 'feature-reorder', 'Move step up or down'],
  ['history-row', 'move-down', 'feature-reorder'],
  ['history-row', 'duplicate', 'feature-duplicate', 'Duplicate step'],
  ['history-row', 'delete', 'feature-delete', 'Delete step']
];

/**
 * Every selection action (`capabilities.ts`), which the verb rail and the
 * tool cards offer for a pick. The type check below fails when the union
 * gains a member this list does not name.
 */
const SELECTION_ACTIONS = [
  ['resize-body', 'Resize body'],
  ['offset-face', 'Push/pull face'],
  ['resize-radial-face', 'Resize diameter or radius'],
  ['edit-fillet', 'Edit fillet'],
  ['remove-fillet', 'Remove fillet'],
  ['remove-all-fillets', 'Remove all fillets'],
  ['remove-face-feature', 'Remove face feature'],
  ['sketch-on-face', 'Sketch on face'],
  ['fillet', 'Fillet edges'],
  ['chamfer', 'Chamfer edges'],
  ['chamfer-chain', 'Chamfer whole outline'],
  ['fillet-face-edges', 'Fillet face edges'],
  ['chamfer-face-edges', 'Chamfer face edges'],
  ['extrude-region', 'Extrude region']
] as const satisfies readonly (readonly [SelectionActionId, string])[];

type UnlistedSelectionAction = Exclude<
  SelectionActionId,
  (typeof SELECTION_ACTIONS)[number][0]
>;
const selectionActionsComplete: [UnlistedSelectionAction] extends [never]
  ? true
  : UnlistedSelectionAction = true;
void selectionActionsComplete;

/**
 * The tools the verb rail offers for some pick (`selectionCalloutVerbs`):
 * a face's, an edge's, a body's, several bodies' and a region's.
 */
const TOOL_VERBS = [
  'sketch',
  'hole',
  'shell',
  'draft',
  'thicken',
  'datum-plane',
  'thread',
  'datum-axis',
  'fillet',
  'chamfer',
  'transform',
  'axis-rotate',
  'scale',
  'mirror',
  'split',
  'linear-pattern',
  'solid-offset',
  'union',
  'subtract',
  'intersect',
  'extrude',
  'revolve',
  'sweep',
  'loft'
] as const satisfies readonly ToolId[];

/** The verb rail's verbs that are neither a selection action nor a tool. */
const OTHER_SELECTION_VERBS: readonly (readonly [id: string, label: string])[] =
  [
    ['text-on-face', 'Text on face'],
    ['edit-face', 'Edit face'],
    ['offset-faces', 'Offset faces']
  ];

/** The registry id of a verb-rail verb (`SelectionCalloutVerbId`). */
export function selectionVerbAction(verbId: string): string {
  return verbId.startsWith('tool:')
    ? toolCommandId(verbId.slice(5) as Parameters<typeof toolCommandId>[0])
    : `selection-${verbId.replace(/^action:/, '')}`;
}

/** Keys a surface handles itself, and gestures with no other route. */
const FIXED_INPUTS: readonly (readonly [
  id: string,
  label: string,
  source: 'fixed-key' | 'pointer-gesture',
  input: string | readonly string[]
])[] = [
  ['sketch-select-all', 'Select all sketch entities', 'fixed-key', 'Ctrl+A'],
  ['sketch-copy', 'Copy sketch entities', 'fixed-key', 'Ctrl+C'],
  ['sketch-paste', 'Paste sketch entities', 'fixed-key', 'Ctrl+V'],
  ['motion-play-pause', 'Play or pause the animation', 'fixed-key', 'Space'],
  ['motion-key-pose', 'Key the pose at the playhead', 'fixed-key', 'K'],
  ['motion-previous-key', 'Previous animation key', 'fixed-key', '['],
  ['motion-next-key', 'Next animation key', 'fixed-key', ']'],
  [
    'motion-delete-key',
    'Delete the selected key',
    'fixed-key',
    ['Delete', 'Backspace']
  ],
  [
    'selection-connected-edges',
    'Select connected edges',
    'pointer-gesture',
    'Double-click an edge'
  ],
  [
    'selection-whole-body',
    'Select the whole body',
    'pointer-gesture',
    'Double-click a face or edge'
  ]
];

// ── The registry ───────────────────────────────────────────────────────

interface Draft {
  id: string;
  label: string;
  sources: ActionSource[];
  menuItems: { menu: ActionMenu; item: string }[];
  fixedKeys: string[];
}

function buildActions(): ActionEntry[] {
  const byId = new Map<string, Draft>();
  const add = (id: string, label: string | undefined, source: ActionSource) => {
    let draft = byId.get(id);
    if (!draft) {
      if (label === undefined) {
        throw new Error(`Action ${id} is used before it has a name`);
      }
      draft = { id, label, sources: [], menuItems: [], fixedKeys: [] };
      byId.set(id, draft);
    }
    if (!draft.sources.includes(source)) draft.sources.push(source);
    return draft;
  };

  for (const command of KEYMAP_COMMANDS) {
    add(command.id, command.label, 'keymap');
    if (
      KEYMAP_ROWS_IN_COMMAND_BAR.has(command.id) ||
      command.id.startsWith('tool-')
    ) {
      add(command.id, undefined, 'command-bar');
    }
  }
  for (const group of TOOL_GROUPS) {
    for (const tool of group.tools)
      add(toolCommandId(tool), undefined, 'command-bar');
  }
  for (const [id, label] of COMMAND_BAR_ONLY) add(id, label, 'command-bar');
  for (const [unit, label] of DISPLAY_UNIT_ROWS) {
    add(`file-display-units-${unit}`, label, 'command-bar');
  }
  for (const [menu, item, action, label] of MENU_ITEMS) {
    add(action, label, 'menu').menuItems.push({ menu, item });
  }
  // A face's rail verbs also lead its selection menu as `verb:<verb id>`
  // (`faceVerbMenuItems`), but only those the rail offers for that face,
  // so that route is not recorded per verb: it follows from this source.
  const verb = (verbId: string, label: string | undefined) => {
    add(selectionVerbAction(verbId), label, 'selection-verb');
  };
  for (const [id, label] of SELECTION_ACTIONS) verb(`action:${id}`, label);
  for (const [id, label] of OTHER_SELECTION_VERBS) verb(id, label);
  for (const tool of TOOL_VERBS) verb(`tool:${tool}`, undefined);
  // Draw's tools: its letter keys, and (U12) a command-bar row each while
  // Draw is open, which runs the handler the key runs.
  for (const action of DRAWING_TOOL_ACTIONS) {
    const label =
      action.tool.kind === 'annotation'
        ? ANNOTATION_TOOL_LABELS[action.tool.annotation]
        : action.name;
    add(action.id, label, 'drawing').fixedKeys.push(action.key);
    add(action.id, undefined, 'command-bar');
  }
  for (const [id, label, source, input] of FIXED_INPUTS) {
    add(id, label, source).fixedKeys.push(...[input].flat());
  }
  return [...byId.values()];
}

export const ACTIONS: readonly ActionEntry[] = buildActions();

const ACTIONS_BY_ID = new Map(ACTIONS.map((entry) => [entry.id, entry]));

export function actionEntry(id: string): ActionEntry | undefined {
  return ACTIONS_BY_ID.get(id);
}

/** Actions with no compact entry point yet, in registry order. */
export function pendingCompactActions(): ActionEntry[] {
  return ACTIONS.filter((entry) => COMPACT_ENTRIES[entry.id] === undefined);
}

/**
 * Actions the regular workspace offers no touch path to today: a keyboard
 * key, a right-click menu with no button, or a double-click (the plan's
 * "Touch paths" table). The compact workspace must give each one.
 */
export const REGULAR_TOUCH_GAPS: readonly string[] = [
  'selection-filter',
  'sketch-select-all',
  'sketch-copy',
  'sketch-paste',
  'motion-previous-key',
  'motion-next-key',
  'file-export-face-dxf',
  'project-duplicate',
  'feature-duplicate',
  'feature-repick',
  'view-normal-to-face',
  'view-show-all',
  'selection-connected-edges',
  'selection-whole-body'
];
