import {
  KEYBOARD_CONTROL_GROUPS,
  POINTER_CONTROL_GROUPS,
  type ControlReferenceItem
} from './controlReference';
import { KEYMAP_COMMANDS } from './keymap';
import type { AppSettings } from '@openzcad/shared';
import type { SettingsSectionId } from './settingsSectionIds';

// The reference's words, split as Settings shows them. Kept here, in the
// lazy Settings chunk, not beside the reference: computed there they sat in
// the entry chunk (spaceMouseActions loads the reference at boot).
function itemSearchTerms(item: ControlReferenceItem): string[] {
  return [...item.keys, item.action, item.detail];
}

/**
 * The remappable items' words. Settings lists these in the keymap editor,
 * which is never folded away.
 */
export const REMAPPABLE_REFERENCE_SEARCH_TERMS =
  KEYBOARD_CONTROL_GROUPS.flatMap((group): string[] =>
    group.items.flatMap((item: ControlReferenceItem) =>
      item.commands ? itemSearchTerms(item) : []
    )
  );

/**
 * What the key editor under Controls is found by: every remappable command by
 * name, so "fillet" finds where to give Fillet a key, and the words people
 * use for remapping.
 */
const KEYBOARD_EDITOR_SEARCH_TERMS = [
  'shortcuts',
  'keyboard',
  ...REMAPPABLE_REFERENCE_SEARCH_TERMS,
  ...KEYMAP_COMMANDS.map((command) => command.label),
  'remap',
  'keymap',
  'key binding',
  'hotkey',
  'customize shortcuts',
  'Reset all shortcuts'
];

/**
 * The rest of the reference: the fixed keys and the pointer, which Settings
 * folds under Controls' "3D mouse and key reference". With
 * `REMAPPABLE_REFERENCE_SEARCH_TERMS` it covers every
 * `CONTROL_REFERENCE_SEARCH_TERMS` word.
 */
export const FIXED_REFERENCE_SEARCH_TERMS = [
  ...KEYBOARD_CONTROL_GROUPS.flatMap((group): string[] => [
    group.title,
    group.description,
    ...group.items.flatMap((item: ControlReferenceItem) =>
      item.commands ? [] : itemSearchTerms(item)
    )
  ]),
  ...POINTER_CONTROL_GROUPS.flatMap((group): string[] => [
    group.title,
    group.description,
    ...group.items.flatMap(itemSearchTerms)
  ])
];

/**
 * Settings navigation metadata and search rules.
 *
 * This lives apart from `SettingsPage.tsx` so the "Find a setting" index stays
 * JSX-free and directly unit-testable.
 */

export type { SettingsSectionId };

/**
 * The sidebar heading a section sits under. Activity log and Advanced have
 * none: they close the list on their own, below a rule.
 */
export type SettingsSectionGroup = 'Workspace' | 'Cloud and data';

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  label: string;
  detail: string;
  group?: SettingsSectionGroup;
  /**
   * Titles of the individual settings this section renders, so "Find a setting"
   * can match what the user actually sees rather than only section headings.
   * Kept in step with the rendered SettingRow titles by a test.
   */
  settings: string[];
  /** Additional searchable copy that is not rendered as a SettingRow title. */
  searchTerms?: readonly string[];
  /**
   * Of `settings`, the rows the page draws only under a condition (signed
   * in or out, a personal assistant, its provider), each with the test the
   * page draws it by. A search result names a setting only where its row is
   * drawn (`shownSettingTitles`).
   */
  shownWhen?: Readonly<Record<string, (context: SettingRowContext) => boolean>>;
  /**
   * The closed groups at the section's foot (`MoreGroups`), each by the
   * title its summary shows. A search that finds something inside one opens
   * it (`settingsFoldForQuery`, `settingsFoldOfSetting`).
   */
  folds?: readonly SettingsFoldMeta[];
}

/** A section's closed group and what it holds. */
export interface SettingsFoldMeta {
  /** The summary line the page draws for it. */
  title: string;
  /** Of the section's `settings`, the rows inside it. */
  settings: readonly string[];
  /**
   * Words for what it holds besides those rows (the 3D mouse's makers, the
   * fixed keys). They find the section like its own `searchTerms` do.
   */
  searchTerms?: readonly string[];
  /**
   * For a group that folds only on some pages: drawn closed when this holds.
   * What it holds is then only here, so its words win over the section's.
   */
  foldedWhen?(context: SettingRowContext): boolean;
}

/** Where a search lands inside a closed group: the group, and its row. */
export interface SettingsFoldTarget {
  fold: string;
  /** The row to bring into view, or null for the group itself. */
  title: string | null;
}

/** What decides whether a section draws one of its conditional rows. */
export interface SettingRowContext {
  /** A signed-in session (Privacy's account rows). */
  signedIn: boolean;
  /**
   * The Mac or iPhone/iPad app, which draws no cloud statistics consent of
   * its own (Privacy). Left out, a browser.
   */
  nativeApp?: boolean;
  /**
   * Account draws its profile rows: signed in, or restoring a profile this
   * device last saw signed in.
   */
  profileShown: boolean;
  assistant: Pick<AppSettings['assistant'], 'credentialSource' | 'provider'>;
  /**
   * Whether this device can draw with an Apple Pencil (Controls' "Only
   * Apple Pencil draws"). A phone cannot, so the touch-first phone page
   * leaves the row out. Left out, a device that can.
   */
  pencilAvailable?: boolean;
  /**
   * Whether this device has a touch screen (Controls' "Undo with two
   * fingers" and the Pencil row). Left out, a device that has one.
   */
  touchAvailable?: boolean;
  /** Controls folds its key editor (the touch-first phone page). */
  keyboardFolded?: boolean;
}

type AssistantRowChoice = SettingRowContext['assistant'];

/** AI Assistant draws its model, token and limit rows for a personal key. */
export function assistantPersonalRowsShown(
  assistant: AssistantRowChoice
): boolean {
  return assistant.credentialSource === 'personal';
}

/** API endpoint is asked for only by a Responses-compatible provider. */
export function assistantEndpointShown(assistant: AssistantRowChoice): boolean {
  return (
    assistantPersonalRowsShown(assistant) &&
    assistant.provider === 'responses-compatible'
  );
}

const personalAssistantRow = ({ assistant }: SettingRowContext) =>
  assistantPersonalRowsShown(assistant);

/** What Account still offers while cloud features are off: the way back. */
const CLOUD_SWITCH_SEARCH_TERMS = [
  'offline',
  'offline mode',
  'cloud switch',
  'turn on cloud'
] as const;

/**
 * The words that find About for its Plans tab. Left out where the app
 * presents no plans (the iPhone and iPad app, lib/storePolicy.ts), so a
 * search for pricing does not lead to an About without them.
 */
const PLAN_SEARCH_TERMS: readonly string[] = [
  'plans',
  'pricing',
  'premium',
  'free plan'
];

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: 'general',
    label: 'General',
    detail: 'Startup, new-project and file-unit defaults',
    group: 'Workspace',
    settings: [
      'Default units',
      'Unitless imports',
      'Export units',
      'Reopen the last project',
      'Confirm destructive actions'
    ],
    searchTerms: ['import', 'export', 'stl', 'inches', 'millimeters', 'step']
  },
  {
    id: 'appearance',
    label: 'Appearance',
    detail: 'Theme, density, layout, card size, and motion',
    group: 'Workspace',
    settings: [
      'Theme',
      'Interface density',
      'Layout',
      'Library card size',
      'Reduce motion'
    ],
    searchTerms: [
      'dark mode',
      'light mode',
      'color scheme',
      'thumbnail',
      'thumbnails',
      'preview size',
      'phone',
      'mobile',
      'iphone layout',
      'ipad layout',
      'tablet layout',
      'compact layout'
    ]
  },
  {
    id: 'viewport',
    label: 'Viewport',
    detail: 'How new views look',
    group: 'Workspace',
    settings: [
      'Projection',
      'Display mode',
      'Tangent edges',
      'Show construction grid',
      'Field of view',
      'X-ray opacity',
      'Current view'
    ],
    searchTerms: [
      'wireframe',
      'perspective',
      'orthographic',
      'apply defaults',
      'fov',
      'xray',
      'transparent',
      'fillet',
      'smooth edges',
      'tangent'
    ]
  },
  {
    id: 'controls',
    label: 'Controls',
    detail: 'Mouse, trackpad, and shortcuts',
    group: 'Workspace',
    settings: [
      'Scroll wheel',
      'Middle-button drag',
      'Orbit',
      'Zoom toward the pointer',
      'Undo with two fingers',
      'Only Apple Pencil draws',
      'Tool names',
      '3D mouse',
      'Pan and zoom speed',
      'Rotation speed',
      'Dead zone',
      'One motion at a time',
      'Rotate around',
      'Roll',
      'Reverse'
    ],
    // No iPhone takes an Apple Pencil: the phone page draws no row for it.
    shownWhen: {
      'Only Apple Pencil draws': ({ pencilAvailable, touchAvailable }) =>
        pencilAvailable !== false && touchAvailable !== false,
      'Undo with two fingers': ({ touchAvailable }) => touchAvailable !== false
    },
    searchTerms: [
      'mouse',
      'trackpad',
      'navigation',
      'orbit mode',
      'turntable',
      'free orbit',
      'rotate',
      'upside down',
      ...KEYBOARD_EDITOR_SEARCH_TERMS
    ],
    folds: [
      {
        title: 'Keyboard shortcuts',
        settings: [],
        searchTerms: KEYBOARD_EDITOR_SEARCH_TERMS,
        foldedWhen: ({ keyboardFolded }) => keyboardFolded === true
      },
      {
        title: '3D mouse and key reference',
        settings: [
          '3D mouse',
          'Pan and zoom speed',
          'Rotation speed',
          'Dead zone',
          'One motion at a time',
          'Rotate around',
          'Roll',
          'Reverse'
        ],
        searchTerms: [
          'spacemouse pro',
          'space mouse',
          '3dconnexion',
          '6dof',
          'SpaceMouse keys',
          'Fixed keys',
          'Mouse & pointer',
          ...FIXED_REFERENCE_SEARCH_TERMS
        ]
      }
    ]
  },
  {
    id: 'sketching',
    label: 'Sketching',
    detail: 'Grid, snapping, and inferencing',
    group: 'Workspace',
    settings: [
      'Show sketch grid',
      'Snap to sketch grid',
      'Linear snap',
      'Geometry snapping',
      'Snap tolerance',
      'Automatic inferencing',
      'Auto-constrain',
      'Snap hints',
      'Reference dimension units',
      'Relation glyphs',
      'Glyph kinds'
    ]
  },
  {
    id: 'saving',
    label: 'Saving',
    detail: 'Autosave and revisions',
    group: 'Cloud and data',
    settings: ['Local autosave', 'Cloud autosave', 'Cloud autosave delay'],
    // Cloud revisions was a read-only row; its words still find Saving.
    searchTerms: [
      'files',
      'autosave',
      'save',
      'recovery',
      'checkpoint',
      'cloud revisions'
    ]
  },
  {
    id: 'account',
    label: 'Account',
    detail: 'Cloud, profile, sharing, and storage',
    group: 'Cloud and data',
    settings: ['Cloud features', 'Membership', 'Project sharing', 'Storage'],
    // Membership and the storage meter belong to a signed-in profile.
    shownWhen: {
      Membership: ({ profileShown }) => profileShown,
      Storage: ({ profileShown }) => profileShown
    },
    searchTerms: [
      ...CLOUD_SWITCH_SEARCH_TERMS,
      'hide name',
      'hide email',
      'screenshot',
      'show personal info',
      'sign in',
      'sign out',
      'log in',
      'login',
      'password',
      'sync preferences',
      'preference synchronization',
      'collaboration',
      'storage usage',
      'storage used',
      'account storage',
      'cloud file storage',
      'imports and exports',
      'save states',
      'trash',
      'cloud profile',
      'email sign-in'
    ]
  },
  {
    id: 'encryption',
    label: 'Encryption',
    detail: 'Keys, devices, and recovery',
    group: 'Cloud and data',
    settings: [
      'Passkeys',
      'Recovery key',
      'Your fingerprint',
      'Revoke read-only access',
      'Reload encryption keys',
      'Compare these digits',
      'Continue your approval request',
      'Unlock with your passkey',
      'Approve from another device',
      'Use your recovery key',
      'Replace this device'
    ],
    searchTerms: [
      'e2ee',
      'end-to-end',
      'encrypt',
      'devices',
      'approve device',
      'add a device',
      'remove device',
      'last used',
      'passkey',
      'prf',
      'fingerprint',
      'recovery',
      'end-to-end encryption',
      'certify',
      'approval requests',
      'requests to join',
      'new device',
      'qr code',
      'scan',
      'set up encryption'
    ]
  },
  {
    id: 'assistant',
    label: 'AI Assistant',
    detail: 'Provider, model, and credential',
    group: 'Cloud and data',
    settings: [
      'AI assistant',
      'Credential source',
      'Built-in assistant',
      'Send requests to the built-in AI',
      'Provider',
      'API endpoint',
      'Model',
      'Reasoning level',
      'Personal API token',
      'Connection',
      'Output budget',
      'Request timeout'
    ],
    // The built-in model's status, or a personal key's model, token and
    // limits; the endpoint only for a Responses-compatible provider.
    shownWhen: {
      'Built-in assistant': ({ assistant }) =>
        !assistantPersonalRowsShown(assistant),
      'Send requests to the built-in AI': ({ assistant }) =>
        !assistantPersonalRowsShown(assistant),
      Provider: personalAssistantRow,
      'API endpoint': ({ assistant }) => assistantEndpointShown(assistant),
      Model: personalAssistantRow,
      'Reasoning level': personalAssistantRow,
      'Personal API token': personalAssistantRow,
      Connection: personalAssistantRow,
      'Output budget': personalAssistantRow,
      'Request timeout': personalAssistantRow
    },
    folds: [
      { title: 'Limits', settings: ['Output budget', 'Request timeout'] }
    ],
    searchTerms: [
      'api key',
      'deployment',
      'test connection',
      'CAD assistant preferences',
      'custom instructions',
      'training',
      'data use',
      'free model',
      'retention',
      'zero data retention',
      'zdr',
      'opt in',
      'consent',
      'don’t use ai'
    ]
  },
  {
    id: 'privacy',
    label: 'Privacy & data',
    detail: 'Privacy policy, analytics and data deletion',
    group: 'Cloud and data',
    settings: [
      'Usage analytics',
      'Count visits',
      'Diagnostic report',
      'Cloud account statistics',
      'Privacy policy',
      'Download your data',
      'Include original import files',
      'Include device recovery data',
      'Local project data',
      'Cloud data'
    ],
    // Signed in, the account's statistics consent shows (in a browser: the
    // native apps draw none); signed out, a Cloud data row says to sign in.
    shownWhen: {
      'Count visits': ({ nativeApp }) => !nativeApp,
      'Cloud account statistics': ({ signedIn, nativeApp }) =>
        signedIn && !nativeApp,
      'Cloud data': ({ signedIn }) => !signedIn
    },
    searchTerms: [
      'privacy policy',
      'personal data',
      'download all data',
      'export account',
      'backup projects',
      'delete account',
      'erase account',
      'optional usage analytics',
      'delete projects',
      'erase cloud',
      'remove profile',
      'permanent deletion',
      'delete all cloud data',
      'delete cloud profile'
    ]
  },
  {
    id: 'activity',
    label: 'Activity log',
    detail: 'Everything this session reported, with filters',
    settings: [],
    searchTerms: [
      'activity',
      'log',
      'status messages',
      'errors',
      'warnings',
      'kernel diagnostic',
      'copy log',
      'download log'
    ]
  },
  {
    id: 'advanced',
    label: 'Advanced',
    detail: 'Editing, files, diagnostics, and reset',
    settings: [
      'Direct manipulation',
      'STEP protocol',
      'Regenerate project thumbnails',
      'Frame rate overlay',
      'Export diagnostics',
      'Export interaction log',
      'About OpenZCAD',
      'App version',
      'Kernel version',
      'Reset application settings'
    ],
    searchTerms: [
      'ap214',
      'ap242',
      // The build rows that were removed; their words still find Advanced.
      'geometry kernel',
      'document authority',
      'settings schema',
      'cloud project storage',
      'exports',
      'thumbnails',
      'previews',
      'project cards',
      'missing picture',
      'STEP',
      'STL',
      '3MF',
      'export formats',
      'face drag',
      'offset handle',
      'fps',
      'frames per second',
      'performance',
      'troubleshooting',
      'support',
      'problem report',
      'version',
      'release',
      'build',
      'reset settings',
      'restore defaults',
      'about',
      ...PLAN_SEARCH_TERMS,
      'welcome'
    ]
  }
];

export interface SettingsSectionVisibility {
  /** Device-local offline mode removes every cloud-only settings surface. */
  cloudFunctionsEnabled?: boolean;
  /**
   * Encryption appears only for a signed-in account the server has opened
   * the end-to-end encryption beta to (ADR-024); hidden otherwise.
   */
  encryptionAvailable?: boolean;
  /**
   * Whether About shows Plans here (`presentsPlans()`); false drops the
   * words that find it. Defaults to true.
   */
  plansPresented?: boolean;
  /** Raw "Find a setting" query; blank matches everything. */
  query?: string;
  /**
   * What decides the conditional rows. Given, a search matches only rows
   * (and closed groups) the page draws now, as compact results do; left
   * out, every row in the index matches.
   */
  rowContext?: SettingRowContext;
}

/**
 * Account while cloud features are off: only the switch that turns them back
 * on, so a search for sign-in or sharing does not lead to a page that cannot
 * show them.
 */
function offlineAccount(section: SettingsSectionMeta): SettingsSectionMeta {
  return {
    ...section,
    detail: 'Turn cloud features back on',
    settings: ['Cloud features'],
    searchTerms: CLOUD_SWITCH_SEARCH_TERMS
  };
}

/** The settings sections matching the current navigation query. */
export function visibleSettingsSections({
  cloudFunctionsEnabled = true,
  encryptionAvailable = false,
  plansPresented = true,
  query = '',
  rowContext
}: SettingsSectionVisibility): SettingsSectionMeta[] {
  const available = (
    cloudFunctionsEnabled
      ? [...SETTINGS_SECTIONS]
      : SETTINGS_SECTIONS.filter((section) => section.id !== 'assistant').map(
          (section) =>
            section.id === 'account' ? offlineAccount(section) : section
        )
  )
    .filter(
      (section) =>
        section.id !== 'encryption' ||
        (cloudFunctionsEnabled && encryptionAvailable)
    )
    .map((section) =>
      plansPresented || !section.searchTerms
        ? section
        : {
            ...section,
            searchTerms: section.searchTerms.filter(
              (term) => !PLAN_SEARCH_TERMS.includes(term)
            )
          }
    );
  const normalized = query.trim().toLowerCase();
  return normalized
    ? available.filter((section) => {
        const titles = rowContext
          ? shownSettingTitles(section, rowContext)
          : section.settings;
        return `${section.label} ${section.detail} ${titles.join(' ')} ${allSearchTerms(section, rowContext).join(' ')}`
          .toLowerCase()
          .includes(normalized);
      })
    : available;
}

/**
 * The closed groups the page draws now: each that holds a row drawn in
 * this context (AI Assistant's Limits only for a personal key), or that
 * lists no rows of its own. Without a context, every group.
 */
function drawnFolds(
  section: SettingsSectionMeta,
  context?: SettingRowContext
): readonly SettingsFoldMeta[] {
  const folds = (section.folds ?? []).filter(
    (fold) => !fold.foldedWhen || (context && fold.foldedWhen(context))
  );
  if (!context) return folds;
  const shown = shownSettingTitles(section, context);
  return folds.filter(
    (fold) =>
      fold.settings.length === 0 ||
      fold.settings.some((title) => shown.includes(title))
  );
}

/** The words a drawn closed group is found by: its title and its own. */
function foldSearchTerms(fold: SettingsFoldMeta): string[] {
  return [fold.title, ...(fold.searchTerms ?? [])];
}

/** A section's own words and those of its drawn closed groups. */
function allSearchTerms(
  section: SettingsSectionMeta,
  context?: SettingRowContext
): string[] {
  return [
    ...(section.searchTerms ?? []),
    ...drawnFolds(section, context).flatMap(foldSearchTerms)
  ];
}

/** The closed group a row sits in, if any. */
export function settingsFoldOfSetting(
  section: SettingsSectionMeta,
  title: string
): string | null {
  return (
    section.folds?.find((fold) => fold.settings.includes(title))?.title ?? null
  );
}

/**
 * Where a search for `query` lands in `section` when the match is inside a
 * closed group, or null when the first thing it finds is in plain view.
 * A row's name beats any other words: a drawn row outside the groups, then
 * one inside. Then the section's own words, which leave the groups shut,
 * and last a group's own words, which open it at its top.
 */
export function settingsFoldForQuery(
  section: SettingsSectionMeta,
  query: string,
  context: SettingRowContext
): SettingsFoldTarget | null {
  const wanted = query.trim().toLowerCase();
  if (!wanted || !section.folds?.length) return null;
  const has = (text: string) => text.toLowerCase().includes(wanted);
  const titles = shownSettingTitles(section, context).filter(has);
  const first = titles[0];
  if (first === undefined) {
    const closed = drawnFolds(section, context).find(
      (fold) => fold.foldedWhen && foldSearchTerms(fold).some(has)
    );
    if (closed) return { fold: closed.title, title: null };
    const own = [section.label, section.detail, ...(section.searchTerms ?? [])];
    if (own.some(has)) return null;
    const fold = drawnFolds(section, context).find((candidate) =>
      foldSearchTerms(candidate).some(has)
    );
    return fold ? { fold: fold.title, title: null } : null;
  }
  if (titles.some((title) => !settingsFoldOfSetting(section, title))) {
    return null;
  }
  const fold = settingsFoldOfSetting(section, first);
  return fold ? { fold, title: first } : null;
}

/**
 * The setting titles a section's page draws in this context: its index less
 * the conditional rows it does not draw now.
 */
export function shownSettingTitles(
  section: SettingsSectionMeta,
  context: SettingRowContext
): string[] {
  return section.settings.filter(
    (title) => section.shownWhen?.[title]?.(context) ?? true
  );
}

/** A compact search result: a setting, or a section matched by its words. */
export interface CompactSettingMatch {
  section: SettingsSectionMeta;
  title: string | null;
}

/**
 * Compact search results: each setting the section draws whose name holds
 * the query, under its section. A section found by its own name stands
 * alone. One found only by its other words (its detail, keywords and the
 * key reference folded under it) stands alone only while no setting's name
 * matches anywhere: "Grid" lists the grid rows, not Controls for the grid
 * key in its reference (iPhone audit #9). A row the section does not draw
 * now (Membership signed out, API endpoint for OpenAI) matches nothing,
 * not even its section.
 */
export function compactSettingMatches(
  sections: readonly SettingsSectionMeta[],
  query: string,
  context: SettingRowContext
): CompactSettingMatch[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const found = sections.map((section) => {
    const rows = shownSettingTitles(section, context)
      .filter((title) => title.toLowerCase().includes(wanted))
      .map((title): CompactSettingMatch => ({ section, title }));
    const byName = section.label.toLowerCase().includes(wanted);
    const byWords =
      !byName &&
      `${section.detail} ${allSearchTerms(section, context).join(' ')}`
        .toLowerCase()
        .includes(wanted);
    return { section, rows, byName, byWords };
  });
  const anyRow = found.some(({ rows }) => rows.length > 0);
  return found.flatMap(({ section, rows, byName, byWords }) => {
    if (rows.length > 0) return rows;
    return byName || (byWords && !anyRow) ? [{ section, title: null }] : [];
  });
}

/** Words that only name a key or the command it runs, not a setting. */
const KEY_REFERENCE_WORDS = new Set<string>([
  ...REMAPPABLE_REFERENCE_SEARCH_TERMS,
  ...FIXED_REFERENCE_SEARCH_TERMS,
  ...KEYMAP_COMMANDS.map((command) => command.label)
]);

/** How many of a section's matches the desktop column lists under it. */
const LISTED_MATCHES = 5;

/** What a desktop search found in one section. */
export interface SettingsSearchMatch {
  id: SettingsSectionId;
  /**
   * How well the section answers: 2 by its own name or a row's or a closed
   * group's, 1 by its other words, 0 only by the key reference it holds.
   */
  rank: 0 | 1 | 2;
  /**
   * The rows to list under the section: settings by name, or, in Controls
   * when no setting's name matches, the commands whose keys it edits.
   */
  titles: string[];
}

/**
 * Desktop search results, one per section in the page's own order. Every
 * section that matches stays in the column; the rank says which one to open:
 * "snap" leads to Sketching's five snap settings, not to Controls for the
 * snap key in its reference.
 */
export function settingsSearchMatches(
  sections: readonly SettingsSectionMeta[],
  query: string,
  context: SettingRowContext
): SettingsSearchMatch[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const has = (text: string) => text.toLowerCase().includes(wanted);
  return sections.map((section) => {
    // A row in plain view before one a closed group holds.
    const folded = (title: string) =>
      Number(settingsFoldOfSetting(section, title) !== null);
    const rows = shownSettingTitles(section, context)
      .filter(has)
      .sort((left, right) => folded(left) - folded(right));
    const byName =
      has(section.label) ||
      rows.length > 0 ||
      drawnFolds(section, context).some((fold) => has(fold.title));
    const byWords =
      has(section.detail) ||
      allSearchTerms(section, context).some(
        (term) => has(term) && !KEY_REFERENCE_WORDS.has(term)
      );
    const titles =
      rows.length > 0 || section.id !== 'controls'
        ? rows
        : KEYMAP_COMMANDS.map((command) => command.label).filter(has);
    return {
      id: section.id,
      rank: byName ? 2 : byWords ? 1 : 0,
      titles: titles.slice(0, LISTED_MATCHES)
    };
  });
}
