import {
  CLOUD_AUTOSAVE_DELAY_BOUNDS,
  DEFAULT_APP_SETTINGS,
  EXPORT_UNITS,
  STEP_PROTOCOLS,
  normalizeHiddenRelationGlyphs,
  PANEL_WIDTH_LIMITS,
  SETTINGS_ORBIT_MODES,
  SETTINGS_TANGENT_EDGES,
  VIEWPORT_FIELD_OF_VIEW_BOUNDS,
  XRAY_OPACITY_BOUNDS,
  UNITLESS_IMPORT_UNITS,
  normalizeKeymapOverrides,
  SKETCH_REFERENCE_DISPLAY_UNITS,
  type AppSettings,
  type PanelWidthLimits,
  type UnitSystem,
  normalizeSpaceMouseSettings
} from '@openzcad/shared';

export const APP_SETTINGS_STORAGE_KEY = 'openzcad-app-settings:v1';
/** Per account whose settings this device has read (`SettingsMergeState`, api.ts). */
export const SETTINGS_MERGE_STATE_NAME = 'openzcad.settings.merge.v1';
/** Models `DEFAULT_APP_SETTINGS` named in earlier releases. */
const FORMER_DEFAULT_MODELS = ['openai/gpt-5.6-terra', 'openai/gpt-5.6-sol'];

const UNITS: UnitSystem[] = ['mm', 'cm', 'm', 'inch'];
const THEMES: AppSettings['appearance']['theme'][] = [
  'system',
  'dark',
  'light'
];

const DENSITIES: AppSettings['appearance']['density'][] = [
  'compact',
  'comfortable'
];
const LIBRARY_CARD_SIZES: AppSettings['appearance']['libraryCardSize'][] = [
  'small',
  'medium',
  'large'
];
const PROJECTIONS: AppSettings['viewport']['defaultProjection'][] = [
  'perspective',
  'orthographic'
];
const MIDDLE_DRAGS: AppSettings['viewport']['middleDrag'][] = [
  'pan',
  'orbit',
  'zoom'
];

const RELATION_GLYPHS: AppSettings['sketching']['relationGlyphs'][] = [
  'always',
  'selected',
  'hidden'
];

const POINTER_NAVIGATIONS: AppSettings['viewport']['pointerNavigation'][] = [
  'auto',
  'mouse',
  'trackpad'
];

const DISPLAY_MODES: AppSettings['viewport']['displayMode'][] = [
  'shaded-edges',
  'shaded',
  'wireframe'
];
const PROVIDERS: AppSettings['assistant']['provider'][] = [
  'openrouter',
  'openai',
  'anthropic',
  'responses-compatible'
];
const CREDENTIAL_SOURCES: AppSettings['assistant']['credentialSource'][] = [
  'deployment',
  'personal'
];
const REASONING_EFFORTS: AppSettings['assistant']['reasoningEffort'][] = [
  'provider-default',
  'off',
  'low',
  'medium',
  'high',
  'xhigh'
];

/**
 * The ranges `normalizeAppSettings` accepts for its numeric preferences. Settings
 * clamps its fields to these same bounds, so a value the page shows is always a
 * value storage keeps rather than one normalization swaps for the default.
 */
export const APP_SETTINGS_NUMBER_BOUNDS = {
  linearSnap: { min: 0.001, max: 10_000 },
  angleSnap: { min: 1, max: 90 },
  snapTolerancePx: { min: 4, max: 24 },
  maxOutputTokens: { min: 1_024, max: 128_000 },
  timeoutMs: { min: 5_000, max: 300_000 }
} as const;

function copyDefaults(): AppSettings {
  return structuredClone(DEFAULT_APP_SETTINGS);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function boundedNumber(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number
): number {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : fallback;
}

/**
 * A stored panel width, brought back into range rather than rejected. A width
 * outside the limits is a stale or hand-edited value, not a reason to throw the
 * rest of the settings away — the closest usable width is what the user meant.
 */
function panelWidth(value: unknown, limits: PanelWidthLimits): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return limits.default;
  }
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)));
}

/**
 * A bounded preference whose out-of-range values are pulled to the nearest
 * bound rather than replaced with the default. The Worker normalizes the same
 * fields the same way, so a value cannot mean one thing here and another there.
 */
function clampedNumber(
  value: unknown,
  bounds: { min: number; max: number; default: number }
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return bounds.default;
  }
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

function member<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  return typeof value === 'string' && allowed.includes(value as T)
    ? (value as T)
    : fallback;
}

export function normalizeAppSettings(value: unknown): AppSettings {
  const defaults = copyDefaults();
  const root = record(value);
  const general = record(root.general);
  const appearance = record(root.appearance);
  const layout = record(root.layout);
  const viewport = record(root.viewport);
  const sketching = record(root.sketching);
  // Absent from settings written before cloud autosave was configurable, which
  // reads as the defaults rather than as "off".
  const files = record(root.files);
  const collaboration = record(root.collaboration);
  const assistant = record(root.assistant);
  const experiments = record(root.experiments);
  const keymap = record(root.keymap);
  return {
    schemaVersion: 1,
    general: {
      reopenLastProject: boolean(
        general.reopenLastProject,
        defaults.general.reopenLastProject
      ),
      defaultUnits: member(
        general.defaultUnits,
        UNITS,
        defaults.general.defaultUnits
      ),
      confirmDestructiveActions: boolean(
        general.confirmDestructiveActions,
        defaults.general.confirmDestructiveActions
      )
    },
    appearance: {
      theme: member(appearance.theme, THEMES, defaults.appearance.theme),
      density: member(
        appearance.density,
        DENSITIES,
        defaults.appearance.density
      ),
      reducedMotion: boolean(
        appearance.reducedMotion,
        defaults.appearance.reducedMotion
      ),
      libraryCardSize: member(
        appearance.libraryCardSize,
        LIBRARY_CARD_SIZES,
        defaults.appearance.libraryCardSize
      )
    },
    layout: {
      sidebarWidth: panelWidth(layout.sidebarWidth, PANEL_WIDTH_LIMITS.sidebar),
      assistantWidth: panelWidth(
        layout.assistantWidth,
        PANEL_WIDTH_LIMITS.assistant
      )
    },
    viewport: {
      defaultProjection: member(
        viewport.defaultProjection,
        PROJECTIONS,
        defaults.viewport.defaultProjection
      ),
      showGrid: boolean(viewport.showGrid, defaults.viewport.showGrid),
      displayMode: member(
        viewport.displayMode,
        DISPLAY_MODES,
        defaults.viewport.displayMode
      ),
      // Absent from settings written before it existed: the faint rims.
      tangentEdges: member(
        viewport.tangentEdges,
        SETTINGS_TANGENT_EDGES,
        defaults.viewport.tangentEdges
      ),
      zoomToCursor: boolean(
        viewport.zoomToCursor,
        defaults.viewport.zoomToCursor
      ),
      middleDrag: member(
        viewport.middleDrag,
        MIDDLE_DRAGS,
        defaults.viewport.middleDrag
      ),
      // Absent from settings written before it existed: free orbiting.
      orbitMode: member(
        viewport.orbitMode,
        SETTINGS_ORBIT_MODES,
        defaults.viewport.orbitMode
      ),
      pointerNavigation: member(
        viewport.pointerNavigation,
        POINTER_NAVIGATIONS,
        defaults.viewport.pointerNavigation
      ),
      // Absent from settings written before either existed.
      fieldOfView: clampedNumber(
        viewport.fieldOfView,
        VIEWPORT_FIELD_OF_VIEW_BOUNDS
      ),
      xrayOpacity: clampedNumber(viewport.xrayOpacity, XRAY_OPACITY_BOUNDS),
      // Absent from settings written before touch gestures existed: on.
      touchHistoryGestures: boolean(
        viewport.touchHistoryGestures,
        defaults.viewport.touchHistoryGestures
      ),
      pencilDrawsOnly: boolean(
        viewport.pencilDrawsOnly,
        defaults.viewport.pencilDrawsOnly
      ),
      spaceMouse: normalizeSpaceMouseSettings(viewport.spaceMouse)
    },
    sketching: {
      gridVisible: boolean(
        sketching.gridVisible,
        defaults.sketching.gridVisible
      ),
      snapEnabled: boolean(
        sketching.snapEnabled,
        defaults.sketching.snapEnabled
      ),
      geometrySnapEnabled: boolean(
        sketching.geometrySnapEnabled,
        defaults.sketching.geometrySnapEnabled
      ),
      inferenceEnabled: boolean(
        sketching.inferenceEnabled,
        defaults.sketching.inferenceEnabled
      ),
      // Absent from settings written before S08: off (opt-in).
      autoConstrain: boolean(
        sketching.autoConstrain,
        defaults.sketching.autoConstrain
      ),
      // Absent from settings written before S08: on, as the labels were.
      snapHints: boolean(sketching.snapHints, defaults.sketching.snapHints),
      // Absent from settings written before S02-F: the document's units.
      referenceDisplayUnit: member(
        sketching.referenceDisplayUnit,
        SKETCH_REFERENCE_DISPLAY_UNITS,
        defaults.sketching.referenceDisplayUnit
      ),
      linearSnap: boundedNumber(
        sketching.linearSnap,
        defaults.sketching.linearSnap,
        APP_SETTINGS_NUMBER_BOUNDS.linearSnap.min,
        APP_SETTINGS_NUMBER_BOUNDS.linearSnap.max
      ),
      angleSnap: boundedNumber(
        sketching.angleSnap,
        defaults.sketching.angleSnap,
        APP_SETTINGS_NUMBER_BOUNDS.angleSnap.min,
        APP_SETTINGS_NUMBER_BOUNDS.angleSnap.max
      ),
      snapTolerancePx: boundedNumber(
        sketching.snapTolerancePx,
        defaults.sketching.snapTolerancePx,
        APP_SETTINGS_NUMBER_BOUNDS.snapTolerancePx.min,
        APP_SETTINGS_NUMBER_BOUNDS.snapTolerancePx.max
      ),
      relationGlyphs: member(
        sketching.relationGlyphs,
        RELATION_GLYPHS,
        defaults.sketching.relationGlyphs
      ),
      hiddenRelationGlyphs: normalizeHiddenRelationGlyphs(
        sketching.hiddenRelationGlyphs
      )
    },
    files: {
      cloudAutosave: boolean(files.cloudAutosave, defaults.files.cloudAutosave),
      cloudAutosaveDelaySeconds: clampedNumber(
        files.cloudAutosaveDelaySeconds,
        CLOUD_AUTOSAVE_DELAY_BOUNDS
      ),
      unitlessImportUnits: member(
        files.unitlessImportUnits,
        UNITLESS_IMPORT_UNITS,
        defaults.files.unitlessImportUnits
      ),
      exportUnits: member(
        files.exportUnits,
        EXPORT_UNITS,
        defaults.files.exportUnits
      ),
      stepProtocol: member(
        files.stepProtocol,
        STEP_PROTOCOLS,
        defaults.files.stepProtocol
      )
    },
    collaboration: {
      enabled: boolean(collaboration.enabled, defaults.collaboration.enabled)
    },
    assistant: {
      enabled: boolean(assistant.enabled, defaults.assistant.enabled),
      credentialSource: member(
        assistant.credentialSource,
        CREDENTIAL_SOURCES,
        defaults.assistant.credentialSource
      ),
      provider: member(
        assistant.provider,
        PROVIDERS,
        defaults.assistant.provider
      ),
      baseUrl:
        typeof assistant.baseUrl === 'string'
          ? assistant.baseUrl.slice(0, 2_048)
          : defaults.assistant.baseUrl,
      model:
        typeof assistant.model === 'string' && assistant.model.trim()
          ? assistant.model.trim().slice(0, 200)
          : defaults.assistant.model,
      reasoningEffort: member(
        assistant.reasoningEffort,
        REASONING_EFFORTS,
        defaults.assistant.reasoningEffort
      ),
      maxOutputTokens: Math.round(
        boundedNumber(
          assistant.maxOutputTokens,
          defaults.assistant.maxOutputTokens,
          APP_SETTINGS_NUMBER_BOUNDS.maxOutputTokens.min,
          APP_SETTINGS_NUMBER_BOUNDS.maxOutputTokens.max
        )
      ),
      timeoutMs: Math.round(
        boundedNumber(
          assistant.timeoutMs,
          defaults.assistant.timeoutMs,
          APP_SETTINGS_NUMBER_BOUNDS.timeoutMs.min,
          APP_SETTINGS_NUMBER_BOUNDS.timeoutMs.max
        )
      ),
      customInstructions:
        typeof assistant.customInstructions === 'string'
          ? assistant.customInstructions.slice(0, 4_000)
          : defaults.assistant.customInstructions
    },
    experiments: {
      directManipulation: boolean(
        experiments.directManipulation,
        defaults.experiments.directManipulation
      ),
      // Absent from settings written before it existed.
      frameRateOverlay: boolean(
        experiments.frameRateOverlay,
        defaults.experiments.frameRateOverlay
      )
    },
    keymap: {
      overrides: normalizeKeymapOverrides(keymap.overrides)
    }
  };
}

/**
 * What is on this device: the settings themselves plus the account revision they
 * were last in step with. `syncedRevision: null` means "edited here and not yet
 * saved to the account" — the dirty flag that stops a boot-time account fetch
 * from silently reverting the change.
 */
export interface LocalAppSettingsRecord {
  settings: AppSettings;
  syncedRevision: number | null;
  /**
   * The defaults these settings started from, while they have never been in
   * step with an account: what differs from it is what was changed here.
   * Null once they have been. Kept with the settings, since the defaults can
   * change between releases.
   */
  base?: AppSettings | null;
}

/**
 * The `base` of an unsaved copy that an older build stored without one. A
 * device that has read an account's settings holds an edit of an account
 * copy; any other never signed in, and holds the defaults plus its changes.
 */
function baseOfOlderCopy(settings: AppSettings): AppSettings | null {
  const storage = window.localStorage;
  for (let index = 0; index < storage.length; index += 1) {
    if (storage.key(index)?.startsWith(SETTINGS_MERGE_STATE_NAME)) return null;
  }
  const defaults = copyDefaults();
  const { model } = settings.assistant;
  if (FORMER_DEFAULT_MODELS.includes(model)) {
    // Grid snap was off by default in some of the releases that named them.
    const former = copyDefaults();
    former.assistant.model = model;
    former.sketching.snapEnabled = settings.sketching.snapEnabled;
    if (
      JSON.stringify(normalizeAppSettings(former)) === JSON.stringify(settings)
    ) {
      return former;
    }
  }
  return defaults;
}

function readStoredRecord(): LocalAppSettingsRecord | null {
  const raw = window.localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
  if (!raw) {
    return null;
  }
  const parsed = JSON.parse(raw) as unknown;
  const root = record(parsed);
  // Settings written before this field existed are bare AppSettings objects.
  // Treating them as clean keeps the previous behaviour for anyone upgrading:
  // the account copy wins, which is what already happened to them.
  const nested = root.settings === undefined ? parsed : root.settings;
  const syncedRevision =
    typeof root.syncedRevision === 'number' &&
    Number.isInteger(root.syncedRevision) &&
    root.syncedRevision >= 0
      ? root.syncedRevision
      : root.settings === undefined
        ? 0
        : null;
  const settings = normalizeAppSettings(nested);
  const base =
    syncedRevision !== null || root.base === null
      ? null
      : root.base === undefined
        ? baseOfOlderCopy(settings)
        : normalizeAppSettings(root.base);
  return { settings, syncedRevision, base };
}

export function loadLocalAppSettingsRecord(): LocalAppSettingsRecord | null {
  try {
    return readStoredRecord();
  } catch {
    return null;
  }
}

export function loadLocalAppSettings(): AppSettings {
  return loadLocalAppSettingsRecord()?.settings ?? copyDefaults();
}

/** The `base` of the device copy as it stands; the defaults before any copy. */
export function localAppSettingsBase(): AppSettings | null {
  const stored = loadLocalAppSettingsRecord();
  return stored ? (stored.base ?? null) : copyDefaults();
}

export function saveLocalAppSettings(
  settings: AppSettings,
  syncedRevision: number | null = null
): boolean {
  try {
    window.localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        settings: normalizeAppSettings(settings),
        syncedRevision,
        base: syncedRevision === null ? localAppSettingsBase() : null
      })
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a boot-time account fetch may replace what is on this device.
 *
 * The account copy is authoritative — it can be newer, from another device —
 * but only when this device has nothing unsaved. Adopting it unconditionally
 * means any setting changed and not explicitly saved reverts on the next
 * reload, which for the assistant kill switch reads as the switch not working.
 */
export function shouldAdoptAccountSettings(
  stored: LocalAppSettingsRecord | null
): boolean {
  return stored === null || stored.syncedRevision !== null;
}

export function defaultAppSettings(): AppSettings {
  return copyDefaults();
}
