import { CONTROL_REFERENCE_SEARCH_TERMS } from './controlReference';
import { KEYMAP_COMMANDS } from './keymap';
import type { AppSettings } from '@openzcad/shared';
import type { SettingsSectionId } from './settingsSectionIds';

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
}

/** What decides whether a section draws one of its conditional rows. */
export interface SettingRowContext {
  /** A signed-in session (Privacy's account rows). */
  signedIn: boolean;
  /**
   * Account draws its profile rows: signed in, or restoring a profile this
   * device last saw signed in.
   */
  profileShown: boolean;
  assistant: Pick<AppSettings['assistant'], 'credentialSource' | 'provider'>;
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
      'shortcuts',
      'keyboard',
      'mouse',
      'trackpad',
      'navigation',
      'orbit mode',
      'turntable',
      'free orbit',
      'rotate',
      'upside down',
      'spacemouse pro',
      'space mouse',
      '3dconnexion',
      '6dof',
      ...CONTROL_REFERENCE_SEARCH_TERMS,
      // Every remappable command by name, so "fillet" finds where to give
      // Fillet a key, and the words people use for remapping.
      ...KEYMAP_COMMANDS.map((command) => command.label),
      'remap',
      'keymap',
      'key binding',
      'hotkey',
      'customize shortcuts',
      'Reset all shortcuts'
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
      'Diagnostic report',
      'Cloud account statistics',
      'Privacy policy',
      'Download your data',
      'Include original import files',
      'Include device recovery data',
      'Local project data',
      'Cloud data'
    ],
    // Signed in, the account's statistics consent shows; signed out, a
    // Cloud data row says to sign in.
    shownWhen: {
      'Cloud account statistics': ({ signedIn }) => signedIn,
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
      'Reset application settings'
    ],
    searchTerms: [
      'ap214',
      'ap242',
      // The build rows About OpenZCAD replaced; their words still find it.
      'app version',
      'geometry kernel',
      'kernel version',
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
      'plans',
      'pricing',
      'premium',
      'free plan',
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
  /** Raw "Find a setting" query; blank matches everything. */
  query?: string;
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
  query = ''
}: SettingsSectionVisibility): SettingsSectionMeta[] {
  const available = (
    cloudFunctionsEnabled
      ? [...SETTINGS_SECTIONS]
      : SETTINGS_SECTIONS.filter((section) => section.id !== 'assistant').map(
          (section) =>
            section.id === 'account' ? offlineAccount(section) : section
        )
  ).filter(
    (section) =>
      section.id !== 'encryption' ||
      (cloudFunctionsEnabled && encryptionAvailable)
  );
  const normalized = query.trim().toLowerCase();
  return normalized
    ? available.filter((section) =>
        `${section.label} ${section.detail} ${section.settings.join(' ')} ${section.searchTerms?.join(' ') ?? ''}`
          .toLowerCase()
          .includes(normalized)
      )
    : available;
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
 * the query, under its section; a section that matched only by its own
 * words stands alone. A row the section does not draw now (Membership
 * signed out, API endpoint for OpenAI) matches nothing, not even its
 * section.
 */
export function compactSettingMatches(
  sections: readonly SettingsSectionMeta[],
  query: string,
  context: SettingRowContext
): CompactSettingMatch[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  return sections.flatMap((section): CompactSettingMatch[] => {
    const titles = shownSettingTitles(section, context).filter((title) =>
      title.toLowerCase().includes(wanted)
    );
    if (titles.length > 0) {
      return titles.map((title) => ({ section, title }));
    }
    const own = `${section.label} ${section.detail} ${
      section.searchTerms?.join(' ') ?? ''
    }`.toLowerCase();
    return own.includes(wanted) ? [{ section, title: null }] : [];
  });
}
