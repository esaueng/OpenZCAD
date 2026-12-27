import {
  accountTier,
  cachedSchemaProbe,
  zeroDataRetentionRouteConfigured
} from '@openzcad/cloudflare-adapters';
import {
  CLOUD_AUTOSAVE_DELAY_BOUNDS,
  DEFAULT_APP_SETTINGS,
  deepClone,
  EXPORT_UNITS,
  STEP_PROTOCOLS,
  holdsOnlyAccountServerSettings,
  MAX_SEALED_SETTINGS_CHARS,
  SETTINGS_ENCRYPTION_REQUIRED_CODE,
  SETTINGS_SEAL_REQUIRED_CODE,
  normalizeHiddenRelationGlyphs,
  normalizeKeymapOverrides,
  nowIso,
  PANEL_WIDTH_LIMITS,
  SETTINGS_ORBIT_MODES,
  SETTINGS_TANGENT_EDGES,
  VIEWPORT_FIELD_OF_VIEW_BOUNDS,
  XRAY_OPACITY_BOUNDS,
  UNITLESS_IMPORT_UNITS,
  SKETCH_REFERENCE_DISPLAY_UNITS,
  type AppSettings,
  type PanelWidthLimits,
  type AppSettingsResponse,
  type AssistantCredentialMetadata,
  type AssistantProvider,
  type EffectiveAssistantSettings,
  type UpdateAppSettingsRequest,
  type SaveAssistantCredentialRequest,
  type UserId,
  normalizeSpaceMouseSettings
} from '@openzcad/shared';
import type { CloudflareEnv } from '@openzcad/cloudflare-adapters';
import {
  assistantEndpointIdentity,
  deploymentUsesFreeOpenRouter,
  getAssistantStatus,
  type AssistantRuntimeConfig
} from './assistant';
import { isPrivateHostname } from './privateNetwork';
import { HttpError } from './validation';
import { SharingRequestError } from './sharing';
import {
  currentAccountKey,
  sealedSettingsHeader,
  sealedSuccessorAllowed
} from './sealedRecordSequence';
import { admitAccountRecordWrite } from './accountRecordWrites';
import { fromBase64Url } from '@openzcad/crypto';
import {
  sessionEnded,
  sessionStillLive,
  type SessionLiveCondition
} from './liveSession';

export type { SessionLiveCondition } from './liveSession';

/**
 * Profile deletion erases settings and the personal AI credential and ends
 * every session. A write admitted before that, which then waited (on a body
 * its sender paced, say), must not bring either back: each write carries the
 * admitting session's live condition and lands only while it holds.
 * Development authentication has no session rows and passes none.
 */
function sessionGuard(
  liveSession: SessionLiveCondition | null | undefined
): SessionLiveCondition {
  return liveSession ?? { sql: '1', binds: [] };
}

interface SettingsRow {
  settings_json: string;
  revision: number;
  sealed_settings?: string | null;
}

/**
 * Whether migration 0057 added the sealed settings column (ADR-024
 * amendment 2026-11-14). Without it an account's settings stay as they
 * were stored, and an account whose library is encrypted cannot save them.
 */
export const isSealedSettingsStorageReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS columns FROM pragma_table_info('user_settings')
   WHERE name = 'sealed_settings'`,
  (row) => row?.columns === 1
);

interface CredentialRow {
  ciphertext: string;
  iv: string;
  key_version: number;
  token_hint: string;
  updated_at: string;
  last_validated_at: string | null;
}

const UNIT_SYSTEMS = ['mm', 'cm', 'm', 'inch'] as const;
const THEMES = ['system', 'dark', 'light'] as const;
const DENSITIES = ['compact', 'comfortable'] as const;
const LIBRARY_CARD_SIZES = ['small', 'medium', 'large'] as const;
const PROJECTIONS = ['perspective', 'orthographic'] as const;
const DISPLAY_MODES = ['shaded-edges', 'shaded', 'wireframe'] as const;
const MIDDLE_DRAGS = ['pan', 'orbit', 'zoom'] as const;
const POINTER_NAVIGATIONS = ['auto', 'mouse', 'trackpad'] as const;
const RELATION_GLYPHS = ['always', 'selected', 'hidden'] as const;
const PROVIDERS = [
  'openrouter',
  'openai',
  'anthropic',
  'responses-compatible'
] as const;
const CREDENTIAL_SOURCES = ['deployment', 'personal'] as const;
const REASONING_EFFORTS = [
  'provider-default',
  'off',
  'low',
  'medium',
  'high',
  'xhigh'
] as const;
const MAX_CUSTOM_INSTRUCTIONS = 4_000;
const MAX_TOKEN_LENGTH = 8_192;
const CREDENTIAL_AAD_PREFIX = 'openzcad-ai-credential:v1:';

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, `${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function requiredBoolean(
  record: Record<string, unknown>,
  key: string
): boolean {
  if (typeof record[key] !== 'boolean') {
    throw new HttpError(400, `"${key}" must be a boolean.`);
  }
  return record[key];
}

function requiredMember<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[]
): T {
  const value = record[key];
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new HttpError(400, `"${key}" must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

/**
 * A member that older clients may omit. Unlike `requiredMember`, a missing
 * value falls back instead of rejecting the whole save.
 */
function optionalMember<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T
): T {
  const value = record[key];
  return typeof value === 'string' && allowed.includes(value as T)
    ? (value as T)
    : fallback;
}

/**
 * A panel width from a client that may predate the preference, or postdate this
 * Worker's limits. Chrome geometry is cosmetic, so an absent or out-of-range
 * width is clamped rather than made a reason to reject the whole save.
 */
function optionalPanelWidth(value: unknown, limits: PanelWidthLimits): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return limits.default;
  }
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)));
}

/**
 * An optional bounded preference: unusable becomes the default, out of range
 * becomes the nearest bound. Clamping rather than rejecting keeps one bad
 * number from failing a whole settings save, and matches how panel widths and
 * the browser's own normalization treat the same shape of value.
 */
function optionalBoundedNumber(
  value: unknown,
  bounds: { min: number; max: number; default: number }
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return bounds.default;
  }
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

function requiredNumber(
  record: Record<string, unknown>,
  key: string,
  minimum: number,
  maximum: number
): number {
  const value = record[key];
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new HttpError(
      400,
      `"${key}" must be between ${minimum} and ${maximum}.`
    );
  }
  return value;
}

function requiredString(
  record: Record<string, unknown>,
  key: string,
  maximum: number,
  allowBlank = false
): string {
  const value = record[key];
  if (
    typeof value !== 'string' ||
    (!allowBlank && !value.trim()) ||
    value.length > maximum
  ) {
    throw new HttpError(
      400,
      `"${key}" must be ${allowBlank ? '' : 'a non-empty string '}at most ${maximum} characters.`
    );
  }
  return value.trim();
}

export function validateAssistantBaseUrl(
  value: string,
  environment: CloudflareEnv['ENVIRONMENT'],
  allowedBaseUrlHosts?: string
): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, 'The AI endpoint must be a valid URL.');
  }
  if (url.username || url.password) {
    throw new HttpError(400, 'The AI endpoint cannot contain credentials.');
  }
  const hostname = url.hostname.toLowerCase();
  const localDevelopment =
    environment === 'development' &&
    url.protocol === 'http:' &&
    (hostname === 'localhost' || hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !localDevelopment) {
    throw new HttpError(400, 'The AI endpoint must use HTTPS.');
  }
  if (url.port && !localDevelopment) {
    throw new HttpError(400, 'Custom AI endpoint ports are not allowed.');
  }
  if (isPrivateHostname(hostname) && !localDevelopment) {
    throw new HttpError(400, 'Private-network AI endpoints are not allowed.');
  }
  if (environment !== 'development') {
    const allowedHosts = new Set(
      (allowedBaseUrlHosts ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean)
    );
    if (!allowedHosts.has(hostname)) {
      throw new HttpError(
        400,
        'The AI endpoint hostname is not approved for this deployment.'
      );
    }
  }
  url.hash = '';
  return url.toString();
}

/**
 * The sealed settings record a write carries, if any (ADR-024 amendment
 * 2026-11-14): base64url the Worker stores without opening. Only its
 * cleartext header is read, for the sequence a write must move forward
 * (`updateAccountSettings`).
 */
export function parseSealedSettings(body: unknown): string | undefined {
  const value =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).sealedSettings
      : undefined;
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_SEALED_SETTINGS_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw new HttpError(
      400,
      `"sealedSettings" must be base64url of at most ${MAX_SEALED_SETTINGS_CHARS} characters.`
    );
  }
  if (sealedSettingsHeader(value) === null) {
    throw new HttpError(
      400,
      '"sealedSettings" is not a sealed settings record.'
    );
  }
  return value;
}

export function parseUpdateAppSettingsRequest(
  value: unknown,
  environment: CloudflareEnv['ENVIRONMENT'],
  allowedBaseUrlHosts?: string
): UpdateAppSettingsRequest {
  const root = asRecord(value, 'Request body');
  const expectedRevision = requiredNumber(
    root,
    'expectedRevision',
    0,
    1_000_000
  );
  const settings = asRecord(root.settings, '"settings"');
  const general = asRecord(settings.general, '"settings.general"');
  const appearance = asRecord(settings.appearance, '"settings.appearance"');
  // Layout widths are optional in the payload so older clients keep saving.
  const layout = asRecord(settings.layout ?? {}, '"settings.layout"');
  const viewport = asRecord(settings.viewport, '"settings.viewport"');
  const sketching = asRecord(settings.sketching, '"settings.sketching"');
  // Optional in the payload so a client from before cloud autosave was
  // configurable keeps saving instead of being rejected.
  const files = asRecord(settings.files ?? {}, '"settings.files"');
  // Optional so clients from before the user-facing sharing switch keep saving.
  const collaboration = asRecord(
    settings.collaboration ?? {},
    '"settings.collaboration"'
  );
  const assistant = asRecord(settings.assistant, '"settings.assistant"');
  // Experiments are optional in the payload so older clients keep saving.
  const experiments = asRecord(
    settings.experiments ?? {},
    '"settings.experiments"'
  );
  // Optional so clients from before shortcut remapping keep saving; the
  // bindings are cleaned rather than rejected, as the browser cleans them.
  const keymap = asRecord(settings.keymap ?? {}, '"settings.keymap"');
  const provider = requiredMember(assistant, 'provider', PROVIDERS);
  const rawBaseUrl = requiredString(assistant, 'baseUrl', 2_048, true);
  const baseUrl =
    provider === 'responses-compatible'
      ? validateAssistantBaseUrl(rawBaseUrl, environment, allowedBaseUrlHosts)
      : '';
  return {
    expectedRevision,
    settings: {
      schemaVersion: 1,
      general: {
        reopenLastProject: requiredBoolean(general, 'reopenLastProject'),
        defaultUnits: requiredMember(general, 'defaultUnits', UNIT_SYSTEMS),
        confirmDestructiveActions: requiredBoolean(
          general,
          'confirmDestructiveActions'
        )
      },
      appearance: {
        theme: requiredMember(appearance, 'theme', THEMES),
        density: requiredMember(appearance, 'density', DENSITIES),
        reducedMotion: requiredBoolean(appearance, 'reducedMotion'),
        // Optional so clients from before library card sizes keep saving.
        libraryCardSize: optionalMember(
          appearance,
          'libraryCardSize',
          LIBRARY_CARD_SIZES,
          'small'
        )
      },
      layout: {
        sidebarWidth: optionalPanelWidth(
          layout.sidebarWidth,
          PANEL_WIDTH_LIMITS.sidebar
        ),
        assistantWidth: optionalPanelWidth(
          layout.assistantWidth,
          PANEL_WIDTH_LIMITS.assistant
        )
      },
      viewport: {
        defaultProjection: requiredMember(
          viewport,
          'defaultProjection',
          PROJECTIONS
        ),
        showGrid: requiredBoolean(viewport, 'showGrid'),
        displayMode: requiredMember(viewport, 'displayMode', DISPLAY_MODES),
        // Optional, like middleDrag: an older client omits it, and its save
        // carries the stored value forward (CarriedViewportField).
        tangentEdges: optionalMember(
          viewport,
          'tangentEdges',
          SETTINGS_TANGENT_EDGES,
          DEFAULT_APP_SETTINGS.viewport.tangentEdges
        ),
        // Optional in the payload so a client from before this preference
        // existed keeps saving instead of being rejected.
        zoomToCursor:
          typeof viewport.zoomToCursor === 'boolean'
            ? viewport.zoomToCursor
            : true,
        middleDrag: optionalMember(viewport, 'middleDrag', MIDDLE_DRAGS, 'pan'),
        // Optional, like tangentEdges: an older client omits it, and its save
        // carries the stored value forward (CarriedViewportField).
        orbitMode: optionalMember(
          viewport,
          'orbitMode',
          SETTINGS_ORBIT_MODES,
          DEFAULT_APP_SETTINGS.viewport.orbitMode
        ),
        // Optional, like middleDrag: a client that predates this setting
        // must still be able to save its settings.
        pointerNavigation: optionalMember(
          viewport,
          'pointerNavigation',
          POINTER_NAVIGATIONS,
          'auto'
        ),
        // Optional and clamped, like the panel widths: an older client
        // omits them, and a newer one's out-of-range value is pulled in
        // exactly as the browser pulls it in.
        fieldOfView: optionalBoundedNumber(
          viewport.fieldOfView,
          VIEWPORT_FIELD_OF_VIEW_BOUNDS
        ),
        xrayOpacity: optionalBoundedNumber(
          viewport.xrayOpacity,
          XRAY_OPACITY_BOUNDS
        ),
        // Optional, like zoomToCursor: a client from before touch gestures
        // keeps saving, and its save carries the stored value forward.
        touchHistoryGestures:
          typeof viewport.touchHistoryGestures === 'boolean'
            ? viewport.touchHistoryGestures
            : DEFAULT_APP_SETTINGS.viewport.touchHistoryGestures,
        pencilDrawsOnly:
          typeof viewport.pencilDrawsOnly === 'boolean'
            ? viewport.pencilDrawsOnly
            : DEFAULT_APP_SETTINGS.viewport.pencilDrawsOnly,
        // Optional and read leniently, like the panel widths: an older client
        // omits it and its save carries the stored value forward
        // (CarriedViewportField); a newer one's unknown parts fall back.
        spaceMouse: normalizeSpaceMouseSettings(viewport.spaceMouse)
      },
      sketching: {
        gridVisible:
          typeof sketching.gridVisible === 'boolean'
            ? sketching.gridVisible
            : DEFAULT_APP_SETTINGS.sketching.gridVisible,
        snapEnabled: requiredBoolean(sketching, 'snapEnabled'),
        geometrySnapEnabled:
          typeof sketching.geometrySnapEnabled === 'boolean'
            ? sketching.geometrySnapEnabled
            : DEFAULT_APP_SETTINGS.sketching.geometrySnapEnabled,
        inferenceEnabled:
          typeof sketching.inferenceEnabled === 'boolean'
            ? sketching.inferenceEnabled
            : DEFAULT_APP_SETTINGS.sketching.inferenceEnabled,
        autoConstrain:
          typeof sketching.autoConstrain === 'boolean'
            ? sketching.autoConstrain
            : DEFAULT_APP_SETTINGS.sketching.autoConstrain,
        snapHints:
          typeof sketching.snapHints === 'boolean'
            ? sketching.snapHints
            : DEFAULT_APP_SETTINGS.sketching.snapHints,
        linearSnap: requiredNumber(sketching, 'linearSnap', 0.001, 10_000),
        angleSnap: requiredNumber(sketching, 'angleSnap', 1, 90),
        snapTolerancePx:
          typeof sketching.snapTolerancePx === 'number'
            ? requiredNumber(sketching, 'snapTolerancePx', 4, 24)
            : DEFAULT_APP_SETTINGS.sketching.snapTolerancePx,
        // Optional: a client that predates this setting must still save.
        relationGlyphs: optionalMember(
          sketching,
          'relationGlyphs',
          RELATION_GLYPHS,
          DEFAULT_APP_SETTINGS.sketching.relationGlyphs
        ),
        // S02: optional and lenient; an unknown unit from a newer client
        // falls back to the document's units rather than failing the save.
        referenceDisplayUnit: optionalMember(
          sketching,
          'referenceDisplayUnit',
          SKETCH_REFERENCE_DISPLAY_UNITS,
          DEFAULT_APP_SETTINGS.sketching.referenceDisplayUnit
        ),
        // Optional and lenient, like relationGlyphs: an unknown kind from a
        // newer client drops out rather than failing the save.
        hiddenRelationGlyphs: normalizeHiddenRelationGlyphs(
          sketching.hiddenRelationGlyphs
        )
      },
      files: {
        cloudAutosave:
          typeof files.cloudAutosave === 'boolean' ? files.cloudAutosave : true,
        // Falls back to the default rather than clamping or rejecting, matching
        // how the browser normalizes the same field and how the other optional
        // preferences behave. A cosmetic number is never worth failing a save.
        cloudAutosaveDelaySeconds: optionalBoundedNumber(
          files.cloudAutosaveDelaySeconds,
          CLOUD_AUTOSAVE_DELAY_BOUNDS
        ),
        // Optional for the same reason: settings saved before these existed
        // keep saving, and an unknown value falls back to the default.
        unitlessImportUnits: optionalMember(
          files,
          'unitlessImportUnits',
          UNITLESS_IMPORT_UNITS,
          DEFAULT_APP_SETTINGS.files.unitlessImportUnits
        ),
        exportUnits: optionalMember(
          files,
          'exportUnits',
          EXPORT_UNITS,
          DEFAULT_APP_SETTINGS.files.exportUnits
        ),
        stepProtocol: optionalMember(
          files,
          'stepProtocol',
          STEP_PROTOCOLS,
          DEFAULT_APP_SETTINGS.files.stepProtocol
        )
      },
      collaboration: {
        enabled:
          typeof collaboration.enabled === 'boolean'
            ? collaboration.enabled
            : DEFAULT_APP_SETTINGS.collaboration.enabled
      },
      assistant: {
        enabled: requiredBoolean(assistant, 'enabled'),
        credentialSource: requiredMember(
          assistant,
          'credentialSource',
          CREDENTIAL_SOURCES
        ),
        provider,
        baseUrl,
        model: requiredString(assistant, 'model', 200),
        reasoningEffort: requiredMember(
          assistant,
          'reasoningEffort',
          REASONING_EFFORTS
        ),
        maxOutputTokens: Math.round(
          requiredNumber(assistant, 'maxOutputTokens', 1_024, 128_000)
        ),
        timeoutMs: Math.round(
          requiredNumber(assistant, 'timeoutMs', 5_000, 300_000)
        ),
        customInstructions: requiredString(
          assistant,
          'customInstructions',
          MAX_CUSTOM_INSTRUCTIONS,
          true
        )
        // The built-in assistant's opt-in is not a setting: any
        // `dataConsent` a client sends here (a preview build's) is dropped,
        // and only PUT /api/settings/assistant-data-consent writes it.
      },
      experiments: {
        directManipulation:
          typeof experiments.directManipulation === 'boolean'
            ? experiments.directManipulation
            : true,
        frameRateOverlay:
          typeof experiments.frameRateOverlay === 'boolean'
            ? experiments.frameRateOverlay
            : false
      },
      keymap: {
        overrides: normalizeKeymapOverrides(keymap.overrides)
      }
    }
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function encryptionKey(secret: string): Promise<CryptoKey> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64ToBytes(secret.trim());
  } catch {
    throw new HttpError(
      503,
      'Personal AI credential storage is misconfigured.'
    );
  }
  if (bytes.byteLength !== 32) {
    throw new HttpError(
      503,
      'Personal AI credential storage is misconfigured.'
    );
  }
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
    'encrypt',
    'decrypt'
  ]);
}

export async function encryptAssistantCredential(
  token: string,
  userId: UserId,
  secret: string
): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(token);
  const additionalData = new TextEncoder().encode(
    `${CREDENTIAL_AAD_PREFIX}${userId}`
  );
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    await encryptionKey(secret),
    encoded
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    iv: bytesToBase64(iv)
  };
}

export async function decryptAssistantCredential(
  row: Pick<CredentialRow, 'ciphertext' | 'iv'>,
  userId: UserId,
  secret: string
): Promise<string> {
  try {
    const additionalData = new TextEncoder().encode(
      `${CREDENTIAL_AAD_PREFIX}${userId}`
    );
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: base64ToBytes(row.iv),
        additionalData
      },
      await encryptionKey(secret),
      base64ToBytes(row.ciphertext)
    );
    return new TextDecoder().decode(plaintext);
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    throw new HttpError(503, 'The saved AI credential could not be decrypted.');
  }
}

/**
 * A stored settings row can stop re-parsing after the row was written — for
 * example, a saved Responses-compatible endpoint whose hostname later left
 * `AI_ALLOWED_BASE_URL_HOSTS`. Falling back to `DEFAULT_APP_SETTINGS`
 * wholesale would silently flip the user's sharing opt-out back on
 * (`collaboration.enabled` defaults to true) while SQL-side authorization
 * keeps reading the raw stored value, so the two enforcement paths would
 * disagree. Degrade to defaults but preserve the stored sharing choice
 * verbatim; a missing or non-boolean value keeps the default, matching how
 * legacy rows without the key are treated everywhere else.
 */
export function salvageStoredSettings(raw: string): AppSettings {
  const settings = deepClone(DEFAULT_APP_SETTINGS);
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const collaboration = (parsed as Record<string, unknown>).collaboration;
      if (
        collaboration &&
        typeof collaboration === 'object' &&
        !Array.isArray(collaboration)
      ) {
        const enabled = (collaboration as Record<string, unknown>).enabled;
        if (typeof enabled === 'boolean') {
          settings.collaboration.enabled = enabled;
        }
      }
    }
  } catch {
    // Unreadable JSON keeps the defaults; the SQL-side check reads the same
    // row and resolves the same way for a row json_extract cannot read.
  }
  return settings;
}

async function readSettings(
  userId: UserId,
  env: CloudflareEnv
): Promise<{
  settings: AppSettings;
  revision: number;
  synced: boolean;
  sealed: string | null;
}> {
  if (!env.DB) {
    return {
      settings: deepClone(DEFAULT_APP_SETTINGS),
      revision: 0,
      synced: false,
      sealed: null
    };
  }
  const sealedColumn = (await isSealedSettingsStorageReady(env.DB))
    ? ', sealed_settings'
    : '';
  const row = await env.DB.prepare(
    `SELECT settings_json, revision${sealedColumn} FROM user_settings WHERE user_id = ?`
  )
    .bind(userId)
    .first<SettingsRow>();
  if (!row) {
    return {
      settings: deepClone(DEFAULT_APP_SETTINGS),
      revision: 0,
      synced: true,
      sealed: null
    };
  }
  const sealed = row.sealed_settings ?? null;
  try {
    const parsedSettings: unknown = JSON.parse(row.settings_json);
    return {
      settings: parseUpdateAppSettingsRequest(
        {
          expectedRevision: row.revision,
          settings: parsedSettings
        },
        env.ENVIRONMENT,
        env.AI_ALLOWED_BASE_URL_HOSTS
      ).settings,
      revision: row.revision,
      synced: true,
      sealed
    };
  } catch {
    return {
      settings: salvageStoredSettings(row.settings_json),
      revision: row.revision,
      synced: true,
      sealed
    };
  }
}

const isAssistantCredentialBindingReady = cachedSchemaProbe(
  `SELECT COUNT(*) AS columns FROM pragma_table_info('user_ai_credentials')
   WHERE name IN ('settings_revision', 'route_fingerprint')`,
  (row) => Number(row?.columns) === 2
);

function assistantCredentialRoute(settings: AppSettings, env: CloudflareEnv) {
  const { provider, baseUrl } = settings.assistant;
  return JSON.stringify([
    provider,
    assistantEndpointIdentity(env, provider, baseUrl)
  ]);
}

async function readCredential(
  userId: UserId,
  env: CloudflareEnv,
  stored: Awaited<ReturnType<typeof readSettings>>
): Promise<CredentialRow | null> {
  if (!env.DB || !(await isAssistantCredentialBindingReady(env.DB))) {
    return null;
  }
  return env.DB.prepare(
    `SELECT ciphertext, iv, key_version, token_hint, updated_at, last_validated_at
     FROM user_ai_credentials
     WHERE user_id = ? AND settings_revision = ? AND route_fingerprint = ?`
  )
    .bind(
      userId,
      stored.revision,
      assistantCredentialRoute(stored.settings, env)
    )
    .first<CredentialRow>();
}

function credentialMetadata(
  row: CredentialRow | null,
  env: CloudflareEnv
): AssistantCredentialMetadata {
  return {
    stored: Boolean(row),
    ...(row
      ? {
          hint: row.token_hint,
          updatedAt: row.updated_at,
          ...(row.last_validated_at
            ? { lastValidatedAt: row.last_validated_at }
            : {})
        }
      : {}),
    storageAvailable: Boolean(env.DB && env.SETTINGS_ENCRYPTION_KEY?.trim())
  };
}

/**
 * The built-in assistant as every account gets it: the deployment's
 * zero-data-retention route when it configures one, for Free and Premium
 * alike, and the deployment model otherwise. An encrypted project's
 * consent binds the model named here.
 */
function deploymentEffective(env: CloudflareEnv): EffectiveAssistantSettings {
  const status = getAssistantStatus(env);
  return {
    ...status,
    source: 'deployment',
    provider: status.provider as AssistantProvider
  };
}

export function deploymentAssistantAllowed(
  email: string | undefined,
  env: CloudflareEnv
): boolean {
  if (env.ENVIRONMENT === 'development') {
    return true;
  }
  if (!email) {
    return false;
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return false;
  }
  return (
    // The zero-data-retention route serves every verified account; plans
    // differ only in their allowances.
    zeroDataRetentionRouteConfigured(env) ||
    deploymentUsesFreeOpenRouter(env) ||
    accountTier(env, email) === 'premium' ||
    (env.AI_DEPLOYMENT_ALLOWED_EMAILS?.split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
      .includes(normalizedEmail) ??
      false)
  );
}

/**
 * The endpoint a request would go to, which an encrypted project's consent
 * route binds: a personal base URL only applies to a personal key.
 */
function withAssistantEndpoint(
  effective: EffectiveAssistantSettings,
  settings: AppSettings,
  env: CloudflareEnv
): EffectiveAssistantSettings {
  return {
    ...effective,
    endpoint: assistantEndpointIdentity(
      env,
      effective.provider,
      effective.source === 'personal' ? settings.assistant.baseUrl : undefined
    )
  };
}

function effectiveAssistantStatus(
  settings: AppSettings,
  credential: CredentialRow | null,
  env: CloudflareEnv,
  email?: string
): EffectiveAssistantSettings {
  return withAssistantEndpoint(
    unboundAssistantStatus(settings, credential, env, email),
    settings,
    env
  );
}

function unboundAssistantStatus(
  settings: AppSettings,
  credential: CredentialRow | null,
  env: CloudflareEnv,
  email?: string
): EffectiveAssistantSettings {
  if (!settings.assistant.enabled) {
    // The built-in assistant's model is the deployment's, whatever the
    // personal-token model in settings says. A signed-out caller reaches this
    // through the defaults (assistant off), and would otherwise be shown that
    // personal default instead of the model the deployment actually serves.
    if (settings.assistant.credentialSource === 'deployment') {
      return { ...deploymentEffective(env), configured: false };
    }
    return {
      configured: false,
      source: settings.assistant.credentialSource,
      provider: settings.assistant.provider,
      model: settings.assistant.model,
      reasoningEffort: settings.assistant.reasoningEffort
    };
  }
  if (settings.assistant.credentialSource === 'deployment') {
    return deploymentAssistantAllowed(email, env)
      ? deploymentEffective(env)
      : {
          ...deploymentEffective(env),
          configured: false
        };
  }
  return {
    configured: Boolean(credential && env.SETTINGS_ENCRYPTION_KEY?.trim()),
    source: 'personal',
    provider: settings.assistant.provider,
    model: settings.assistant.model,
    reasoningEffort: settings.assistant.reasoningEffort
  };
}

export async function resolveUserAssistant(
  userId: UserId,
  env: CloudflareEnv,
  email?: string
): Promise<{
  effective: EffectiveAssistantSettings;
  runtime: AssistantRuntimeConfig | null;
}> {
  const stored = await readSettings(userId, env);
  const resolved = await resolveAssistantFromSettings(
    stored,
    userId,
    env,
    email
  );
  return {
    ...resolved,
    effective: withAssistantEndpoint(resolved.effective, stored.settings, env)
  };
}

async function resolveAssistantFromSettings(
  stored: Awaited<ReturnType<typeof readSettings>>,
  userId: UserId,
  env: CloudflareEnv,
  email?: string
): Promise<{
  effective: EffectiveAssistantSettings;
  runtime: AssistantRuntimeConfig | null;
}> {
  const { settings } = stored;
  if (!settings.assistant.enabled) {
    return {
      effective: {
        configured: false,
        source: settings.assistant.credentialSource,
        provider: settings.assistant.provider,
        model: settings.assistant.model,
        reasoningEffort: settings.assistant.reasoningEffort
      },
      runtime: null
    };
  }
  if (settings.assistant.credentialSource === 'deployment') {
    return {
      effective: deploymentAssistantAllowed(email, env)
        ? deploymentEffective(env)
        : {
            ...deploymentEffective(env),
            configured: false
          },
      runtime: null
    };
  }
  const row = await readCredential(userId, env, stored);
  const secret = env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (!row || !secret) {
    return {
      effective: {
        configured: false,
        source: 'personal',
        provider: settings.assistant.provider,
        model: settings.assistant.model,
        reasoningEffort: settings.assistant.reasoningEffort
      },
      runtime: null
    };
  }
  const apiKey = await decryptAssistantCredential(row, userId, secret);
  const reasoningEffort = settings.assistant.reasoningEffort;
  const runtime: AssistantRuntimeConfig = {
    provider: settings.assistant.provider,
    apiKey,
    ...(settings.assistant.baseUrl
      ? { baseUrl: settings.assistant.baseUrl }
      : {}),
    model: settings.assistant.model,
    reasoningEffort,
    maxOutputTokens: settings.assistant.maxOutputTokens,
    timeoutMs: settings.assistant.timeoutMs,
    customInstructions: settings.assistant.customInstructions
  };
  return {
    effective: {
      configured: true,
      source: 'personal',
      provider: runtime.provider,
      model: runtime.model,
      reasoningEffort: runtime.reasoningEffort
    },
    runtime
  };
}

/**
 * The runtime a proposal runs with: the browser's copy of the custom
 * instructions wins over the stored one (ADR-024 amendment 2026-11-14), as
 * an account whose library is encrypted keeps them sealed, out of the
 * Worker's reach. An older client sends none and keeps the stored ones.
 */
export function withRequestCustomInstructions(
  runtime: AssistantRuntimeConfig | null,
  request: { customInstructions?: string }
): AssistantRuntimeConfig | undefined {
  if (!runtime) return undefined;
  return request.customInstructions === undefined
    ? runtime
    : { ...runtime, customInstructions: request.customInstructions };
}

/**
 * `GET /api/assistant/status` for a caller with no session: such a caller
 * cannot store settings or a credential, so its status is the defaults',
 * answered without reading D1.
 */
export function anonymousAssistantStatus(
  env: CloudflareEnv
): EffectiveAssistantSettings & { credential: AssistantCredentialMetadata } {
  return {
    ...effectiveAssistantStatus(DEFAULT_APP_SETTINGS, null, env),
    credential: credentialMetadata(null, env)
  };
}

export async function getAppSettings(
  userId: UserId,
  env: CloudflareEnv,
  email?: string
): Promise<AppSettingsResponse> {
  const stored = await readSettings(userId, env);
  const credential = await readCredential(userId, env, stored);
  return {
    settings: stored.settings,
    revision: stored.revision,
    synced: stored.synced,
    ...(stored.sealed ? { sealedSettings: stored.sealed } : {}),
    credential: credentialMetadata(credential, env),
    effectiveAssistant: effectiveAssistantStatus(
      stored.settings,
      credential,
      env,
      email
    )
  };
}

/**
 * Server-side authorization must not rely on the browser honoring the sharing
 * preference. Keep this small helper beside settings parsing so missing and
 * legacy rows receive the same default as the settings API.
 *
 * Deliberately reads the stored flag directly instead of going through
 * `readSettings`: that path re-validates the whole settings document and
 * falls back to `DEFAULT_APP_SETTINGS` — where collaboration is enabled —
 * whenever the row fails validation for ANY reason (for example a saved AI
 * endpoint whose host later left `AI_ALLOWED_BASE_URL_HOSTS`). An owner's
 * explicit "off" must never silently flip back on because an unrelated
 * setting stopped parsing. This mirrors the D1 authorization query, which
 * `json_extract`s the same flag from the same row.
 */
export async function isProjectSharingPreferenceEnabled(
  userId: UserId,
  env: CloudflareEnv
): Promise<boolean> {
  if (!env.DB) {
    return DEFAULT_APP_SETTINGS.collaboration.enabled;
  }
  const row = await env.DB.prepare(
    'SELECT settings_json FROM user_settings WHERE user_id = ?'
  )
    .bind(userId)
    .first<{ settings_json: string }>();
  if (row) {
    try {
      const parsed = JSON.parse(row.settings_json) as {
        collaboration?: { enabled?: unknown };
      } | null;
      const enabled = parsed?.collaboration?.enabled;
      if (typeof enabled === 'boolean') {
        return enabled;
      }
    } catch {
      // Unreadable row: fall through to the same default the SQL path uses.
    }
  }
  return DEFAULT_APP_SETTINGS.collaboration.enabled;
}

/** A committed settings write, and the settings it replaced. */
export interface AppSettingsUpdate {
  response: AppSettingsResponse;
  /**
   * What the account held before this write, so side effects can fire on a
   * transition rather than on every save that happens to carry a value.
   */
  previous: AppSettings;
}

/**
 * Whether a settings PATCH comes from a client that predates shortcut
 * remapping: it sends no `keymap` at all. An explicit empty map is a reset;
 * an absent one is not knowing, and must not erase another device's keys.
 */
export function settingsRequestOmitsKeymap(body: unknown): boolean {
  if (!body || typeof body !== 'object') return true;
  const settings = (body as Record<string, unknown>).settings;
  return (
    !settings ||
    typeof settings !== 'object' ||
    !Object.prototype.hasOwnProperty.call(settings, 'keymap')
  );
}

/** Viewport preferences newer than some clients that still save settings. */
export type CarriedViewportField =
  | 'fieldOfView'
  | 'xrayOpacity'
  | 'touchHistoryGestures'
  | 'pencilDrawsOnly'
  | 'tangentEdges'
  | 'orbitMode'
  | 'spaceMouse';

/**
 * The viewport preferences a settings PATCH leaves out because its client
 * predates them; the stored values are kept rather than reset to defaults.
 */
export function settingsRequestOmittedViewportFields(
  body: unknown
): CarriedViewportField[] {
  const fields: CarriedViewportField[] = [
    'fieldOfView',
    'xrayOpacity',
    'touchHistoryGestures',
    'pencilDrawsOnly',
    'tangentEdges',
    'orbitMode',
    'spaceMouse'
  ];
  if (!body || typeof body !== 'object') return fields;
  const settings = (body as Record<string, unknown>).settings;
  if (!settings || typeof settings !== 'object') return fields;
  const viewport = (settings as Record<string, unknown>).viewport;
  if (!viewport || typeof viewport !== 'object') return fields;
  return fields.filter(
    (field) => !Object.prototype.hasOwnProperty.call(viewport, field)
  );
}

function settingsRequestOmitsSketching(body: unknown, key: string): boolean {
  if (!body || typeof body !== 'object') return true;
  const settings = (body as Record<string, unknown>).settings;
  if (!settings || typeof settings !== 'object') return true;
  const sketching = (settings as Record<string, unknown>).sketching;
  return (
    !sketching ||
    typeof sketching !== 'object' ||
    !Object.prototype.hasOwnProperty.call(sketching, key)
  );
}

/** True when a client from before relation glyphs saved its settings. */
export function settingsRequestOmitsRelationGlyphs(body: unknown): boolean {
  return settingsRequestOmitsSketching(body, 'relationGlyphs');
}

/** True when a client from before reference display units saved. */
export function settingsRequestOmitsReferenceDisplayUnit(
  body: unknown
): boolean {
  return settingsRequestOmitsSketching(body, 'referenceDisplayUnit');
}

/** True when a client from before the per-kind glyph filter saved. */
export function settingsRequestOmitsHiddenRelationGlyphs(
  body: unknown
): boolean {
  return settingsRequestOmitsSketching(body, 'hiddenRelationGlyphs');
}

/**
 * What a settings PATCH says of the stored sealed record
 * (`UpdateAppSettingsRequest.replacesSealedSettings`).
 */
export function settingsRequestReplacesSealed(
  body: unknown
): boolean | undefined {
  const value = (body as { replacesSealedSettings?: unknown } | null)
    ?.replacesSealedSettings;
  return typeof value === 'boolean' ? value : undefined;
}

export async function updateAppSettings(
  userId: UserId,
  request: UpdateAppSettingsRequest,
  env: CloudflareEnv,
  email?: string,
  options: {
    keepStoredKeymap?: boolean;
    keepStoredRelationGlyphs?: boolean;
    keepStoredHiddenRelationGlyphs?: boolean;
    keepStoredReferenceDisplayUnit?: boolean;
    keepStoredViewportFields?: readonly CarriedViewportField[];
    /**
     * The account's library is encrypted (ADR-024 amendment 2026-11-14):
     * the stored sealed record is replaced only by a new one.
     */
    libraryEncrypted?: boolean;
    /**
     * The rule behind `libraryEncrypted` as SQL
     * (`encryptedLibraryCondition`): a readable write lands only while it is
     * false, a record replacing one its device never opened only while it is
     * true.
     */
    libraryRule?: { sql: string; binds: string[] };
    /** The request's `replacesSealedSettings`. */
    replacesSealedSettings?: boolean;
    /** The admitting session; see `sessionGuard`. */
    liveSession?: SessionLiveCondition | null;
    /**
     * The request's `recordSignature`, unchecked: a sealed record without
     * a certified device's signature is refused, and nothing of the
     * request is stored (`admitAccountRecordWrite`, #2667 question 4).
     */
    recordSignature?: unknown;
  } = {}
): Promise<AppSettingsUpdate> {
  if (!env.DB) {
    throw new HttpError(503, 'Account settings storage is unavailable.');
  }
  const sealedReady = await isSealedSettingsStorageReady(env.DB);
  if ((options.libraryEncrypted || request.sealedSettings) && !sealedReady) {
    throw new HttpError(
      503,
      'Encrypted account settings are unavailable. Settings remain saved on this device.'
    );
  }
  const current = await readSettings(userId, env);
  // The library rule is read live, so it can turn false while the account's
  // private settings are still only in its sealed record. That record binds
  // the write as the rule does until a device that opened it moves them out:
  // a browser with locked keys has only its own values for them, and storing
  // those would lose the account's.
  const sealedOnly =
    options.libraryEncrypted === true ||
    request.sealedSettings !== undefined ||
    (current.sealed !== null && options.replacesSealedSettings !== true);
  if (
    sealedOnly &&
    (!holdsOnlyAccountServerSettings(request.settings) ||
      options.keepStoredKeymap ||
      options.keepStoredRelationGlyphs ||
      options.keepStoredHiddenRelationGlyphs ||
      options.keepStoredViewportFields?.length)
  ) {
    throw new SharingRequestError(
      409,
      SETTINGS_ENCRYPTION_REQUIRED_CODE,
      'This account encrypts its settings. Update OpenZCAD to save them.'
    );
  }
  if (
    options.libraryEncrypted &&
    request.sealedSettings === undefined &&
    current.sealed === null &&
    !holdsOnlyAccountServerSettings(current.settings)
  ) {
    // Settings stored readable before the library was encrypted, and no
    // device has sealed them yet: a write without a record would reset them
    // to their defaults for every device. A device holding the account key
    // seals them first.
    throw new SharingRequestError(
      409,
      SETTINGS_SEAL_REQUIRED_CODE,
      'Your account settings are sealed under your account key before they can change. Unlock encryption on this device, then they save.'
    );
  }
  if (current.revision !== request.expectedRevision) {
    // Profile deletion erased the row this revision named: once the session
    // that sent it has ended too, that is the answer, not a conflict.
    if (!(await sessionStillLive(env.DB, options.liveSession))) {
      throw sessionEnded();
    }
    throw new HttpError(
      409,
      'Settings changed elsewhere. Reload and try again.'
    );
  }
  // A new sealed record moves past the stored one's authenticated sequence:
  // the revision is the Worker's own counter, so a session could otherwise
  // put back any older record it once read (audit csf_6a502f01), and a
  // device with no sequence pinned yet would open it as current. The rise
  // is bounded, the record must be sealed under the account's current key,
  // and a rotation starts the floor again (`sealedSuccessorAllowed`). The
  // write below lands only at this revision, so the stored record is still
  // the one compared here.
  // The key's fence goes into the write itself: a rotation landing
  // meanwhile leaves the revision as it is, and must still refuse a record
  // under the key it retired.
  let keyFence: { sql: string; binds: (string | number)[] } = {
    sql: '1',
    binds: []
  };
  if (request.sealedSettings !== undefined) {
    const next = sealedSettingsHeader(request.sealedSettings);
    if (next === null) {
      throw new HttpError(
        409,
        'Settings changed elsewhere. Reload and try again.'
      );
    }
    // Only a device the account's newest list certifies may store a
    // sealed record (#2667 question 4): its signature binds the record
    // and the revision it replaces, and its device list is fenced into the
    // write with the key below.
    const signed = await admitAccountRecordWrite(
      env.DB,
      userId,
      options.recordSignature,
      {
        record: 'settings',
        content: fromBase64Url(request.sealedSettings),
        expectedRevision: request.expectedRevision
      }
    );
    if ('refusal' in signed) {
      const { status, code, message } = signed.refusal;
      throw new SharingRequestError(status, code, message);
    }
    const stored =
      current.sealed === null ? null : sealedSettingsHeader(current.sealed);
    const key = await currentAccountKey(env.DB, userId);
    keyFence = {
      sql: `(${key.fence.sql}) AND (${signed.fence.sql})`,
      binds: [...key.fence.binds, ...signed.fence.binds]
    };
    if (!sealedSuccessorAllowed(stored, next, key.commitment)) {
      throw new HttpError(
        409,
        'Settings changed elsewhere. Reload and try again.'
      );
    }
  }
  const nextRevision = current.revision + 1;
  let settings: AppSettings = options.keepStoredKeymap
    ? { ...request.settings, keymap: current.settings.keymap }
    : request.settings;
  if (options.keepStoredRelationGlyphs) {
    settings = {
      ...settings,
      sketching: {
        ...settings.sketching,
        relationGlyphs: current.settings.sketching.relationGlyphs
      }
    };
  }
  // A display preference: an older client keeps the stored unit. It is not
  // worth refusing a sealed write for, and the readable copy beside a record
  // holds only the server part, so the stored unit is never carried there.
  if (options.keepStoredReferenceDisplayUnit && !sealedOnly) {
    settings = {
      ...settings,
      sketching: {
        ...settings.sketching,
        referenceDisplayUnit: current.settings.sketching.referenceDisplayUnit
      }
    };
  }
  if (options.keepStoredHiddenRelationGlyphs) {
    settings = {
      ...settings,
      sketching: {
        ...settings.sketching,
        hiddenRelationGlyphs: current.settings.sketching.hiddenRelationGlyphs
      }
    };
  }
  if (options.keepStoredViewportFields?.length) {
    const viewport = { ...settings.viewport };
    for (const field of options.keepStoredViewportFields) {
      // One field at a time keeps each value with its own type.
      Object.assign(viewport, {
        [field]: current.settings.viewport[field] ?? viewport[field]
      });
    }
    settings = { ...settings, viewport };
  }
  const serialized = JSON.stringify(settings);
  const timestamp = nowIso();
  // A sealed record stays until a new one arrives (a device with locked keys
  // still saves the sharing switch and the assistant's route) or a device
  // that opened it stores the whole settings readable.
  const sealed = sealedOnly ? (request.sealedSettings ?? current.sealed) : null;
  // The admitting session (`sessionGuard`), for a sealed record the account
  // key it was sealed under (`keyFence`), and for readable settings a
  // library still not encrypted: all hold in the write. The rule was read
  // before it, and another tab may have turned encryption on or off since.
  // A record over one its device never opened needs the rule to hold: once
  // the library is not encrypted, that one may be the only copy.
  const guard = sessionGuard(options.liveSession);
  const rule = options.libraryRule;
  const libraryFence =
    rule && !sealedOnly
      ? { sql: `NOT ${rule.sql}`, binds: rule.binds }
      : rule &&
          request.sealedSettings !== undefined &&
          options.replacesSealedSettings === false
        ? rule
        : { sql: '1', binds: [] };
  const writeGuard = {
    sql: `(${guard.sql}) AND (${keyFence.sql}) AND (${libraryFence.sql})`,
    binds: [...guard.binds, ...keyFence.binds, ...libraryFence.binds]
  };
  const write = !sealedReady
    ? current.revision === 0
      ? env.DB.prepare(
          `INSERT OR IGNORE INTO user_settings
             (user_id, settings_json, revision, updated_at)
           SELECT ?, ?, ?, ? WHERE ${writeGuard.sql}`
        ).bind(userId, serialized, nextRevision, timestamp, ...writeGuard.binds)
      : env.DB.prepare(
          `UPDATE user_settings
           SET settings_json = ?, revision = ?, updated_at = ?
           WHERE user_id = ? AND revision = ? AND ${writeGuard.sql}`
        ).bind(
          serialized,
          nextRevision,
          timestamp,
          userId,
          current.revision,
          ...writeGuard.binds
        )
    : current.revision === 0
      ? env.DB.prepare(
          `INSERT OR IGNORE INTO user_settings
             (user_id, settings_json, revision, updated_at, sealed_settings)
           SELECT ?, ?, ?, ?, ? WHERE ${writeGuard.sql}`
        ).bind(
          userId,
          serialized,
          nextRevision,
          timestamp,
          sealed,
          ...writeGuard.binds
        )
      : env.DB.prepare(
          `UPDATE user_settings
           SET settings_json = ?, revision = ?, updated_at = ?,
               sealed_settings = ?
           WHERE user_id = ? AND revision = ? AND ${writeGuard.sql}`
        ).bind(
          serialized,
          nextRevision,
          timestamp,
          sealed,
          userId,
          current.revision,
          ...writeGuard.binds
        );
  const previousRoute = assistantCredentialRoute(current.settings, env);
  const route = assistantCredentialRoute(settings, env);
  const bindingReady = await isAssistantCredentialBindingReady(env.DB);
  const invalidation =
    previousRoute !== route
      ? env.DB.prepare(
          'DELETE FROM user_ai_credentials WHERE user_id = ? AND changes() = 1'
        ).bind(userId)
      : bindingReady
        ? env.DB.prepare(
            `UPDATE user_ai_credentials
           SET settings_revision = ?,
               last_validated_at = CASE WHEN ? THEN NULL ELSE last_validated_at END
           WHERE user_id = ? AND settings_revision = ? AND route_fingerprint = ?
             AND changes() = 1`
          ).bind(
            nextRevision,
            Number(
              assistantConnectionFingerprint(current.settings) !==
                assistantConnectionFingerprint(settings)
            ),
            userId,
            current.revision,
            route
          )
        : null;
  // changes() is scoped to the preceding settings CAS in this transaction.
  // A losing CAS, a conflict or a write refused because its session ended,
  // must never invalidate the winning route's credential.
  const result = invalidation
    ? (await env.DB.batch([write, invalidation]))[0]
    : await write.run();
  if (result?.meta?.changes !== 1) {
    if (!(await sessionStillLive(env.DB, options.liveSession))) {
      throw sessionEnded();
    }
    throw new HttpError(
      409,
      'Settings changed elsewhere. Reload and try again.'
    );
  }
  return {
    response: await getAppSettings(userId, env, email),
    previous: current.settings
  };
}

function assistantConnectionFingerprint(settings: AppSettings): string {
  const assistant = settings.assistant;
  return JSON.stringify([
    assistant.provider,
    assistant.baseUrl,
    assistant.model,
    assistant.reasoningEffort,
    assistant.maxOutputTokens,
    assistant.timeoutMs
  ]);
}

export function parseAssistantCredential(
  value: unknown
): SaveAssistantCredentialRequest {
  const root = asRecord(value, 'Request body');
  const token = requiredString(root, 'token', MAX_TOKEN_LENGTH);
  if (token.length < 8) {
    throw new HttpError(400, 'The API token is too short.');
  }
  const revision = root.expectedRevision;
  if (
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    throw new HttpError(
      400,
      '"expectedRevision" must identify the settings used to save the credential.'
    );
  }
  return {
    token,
    expectedRevision: revision,
    provider: requiredMember(root, 'provider', PROVIDERS),
    ...(root.baseUrl === undefined
      ? {}
      : { baseUrl: requiredString(root, 'baseUrl', 2_048) })
  };
}

export async function saveAssistantCredential(
  userId: UserId,
  {
    token,
    expectedRevision,
    provider,
    baseUrl
  }: SaveAssistantCredentialRequest,
  env: CloudflareEnv,
  email?: string,
  /** The admitting session; see `sessionGuard`. */
  liveSession?: SessionLiveCondition | null
): Promise<AppSettingsResponse> {
  const secret = env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (
    !env.DB ||
    !secret ||
    !(await isAssistantCredentialBindingReady(env.DB))
  ) {
    throw new HttpError(503, 'Personal AI credential storage is unavailable.');
  }
  const canonicalBaseUrl =
    provider === 'responses-compatible' && baseUrl
      ? validateAssistantBaseUrl(
          baseUrl,
          env.ENVIRONMENT,
          env.AI_ALLOWED_BASE_URL_HOSTS
        )
      : baseUrl;
  const stored = await readSettings(userId, env);
  if (
    stored.revision !== expectedRevision ||
    stored.settings.assistant.provider !== provider ||
    (stored.settings.assistant.baseUrl || undefined) !== canonicalBaseUrl
  ) {
    // Profile deletion also drops the settings row: an ended session is
    // the answer, not a conflict.
    if (!(await sessionStillLive(env.DB, liveSession))) throw sessionEnded();
    throw new HttpError(
      409,
      'Settings changed elsewhere. Reload and try again.'
    );
  }
  const route = assistantCredentialRoute(stored.settings, env);
  const encrypted = await encryptAssistantCredential(token, userId, secret);
  const timestamp = nowIso();
  const hint = `••••${token.slice(-4)}`;
  const guard = sessionGuard(liveSession);
  const write = await env.DB.prepare(
    `INSERT INTO user_ai_credentials
       (user_id, ciphertext, iv, key_version, token_hint, updated_at, last_validated_at,
        settings_revision, route_fingerprint)
     SELECT ?, ?, ?, 1, ?, ?, NULL, ?, ?
     WHERE COALESCE((SELECT revision FROM user_settings WHERE user_id = ?), 0) = ?
       AND ${guard.sql}
     ON CONFLICT(user_id) DO UPDATE SET
       ciphertext = excluded.ciphertext,
       iv = excluded.iv,
       key_version = excluded.key_version,
       token_hint = excluded.token_hint,
       updated_at = excluded.updated_at,
       last_validated_at = NULL,
       settings_revision = excluded.settings_revision,
       route_fingerprint = excluded.route_fingerprint`
  )
    .bind(
      userId,
      encrypted.ciphertext,
      encrypted.iv,
      hint,
      timestamp,
      expectedRevision,
      route,
      userId,
      expectedRevision,
      ...guard.binds
    )
    .run();
  if (write.meta?.changes !== 1) {
    if (!(await sessionStillLive(env.DB, liveSession))) {
      throw sessionEnded();
    }
    throw new HttpError(
      409,
      'Settings changed elsewhere. Reload and try again.'
    );
  }
  return getAppSettings(userId, env, email);
}

export async function deleteAssistantCredential(
  userId: UserId,
  env: CloudflareEnv,
  email?: string,
  /** The admitting session; see `sessionGuard`. */
  liveSession?: SessionLiveCondition | null
): Promise<AppSettingsResponse> {
  if (!env.DB) {
    throw new HttpError(503, 'Personal AI credential storage is unavailable.');
  }
  const guard = sessionGuard(liveSession);
  const deleted = await env.DB.prepare(
    `DELETE FROM user_ai_credentials WHERE user_id = ? AND ${guard.sql}`
  )
    .bind(userId, ...guard.binds)
    .run();
  if (!deleted.meta?.changes && !(await sessionStillLive(env.DB, liveSession)))
    throw sessionEnded();
  return getAppSettings(userId, env, email);
}

export async function markAssistantCredentialValidated(
  userId: UserId,
  env: CloudflareEnv,
  /** The admitting session, which the provider's reply may outlast. */
  liveSession?: SessionLiveCondition | null
): Promise<void> {
  if (!env.DB) {
    return;
  }
  const guard = sessionGuard(liveSession);
  const marked = await env.DB.prepare(
    `UPDATE user_ai_credentials SET last_validated_at = ?
     WHERE user_id = ? AND ${guard.sql}`
  )
    .bind(nowIso(), userId, ...guard.binds)
    .run();
  if (!marked.meta?.changes && !(await sessionStillLive(env.DB, liveSession)))
    throw sessionEnded();
}

export async function clearAssistantCredentialValidation(
  userId: UserId,
  env: CloudflareEnv,
  /** The admitting session, which the provider's reply may outlast. */
  liveSession?: SessionLiveCondition | null
): Promise<void> {
  if (!env.DB) {
    return;
  }
  const guard = sessionGuard(liveSession);
  await env.DB.prepare(
    `UPDATE user_ai_credentials SET last_validated_at = NULL
     WHERE user_id = ? AND ${guard.sql}`
  )
    .bind(userId, ...guard.binds)
    .run();
}
