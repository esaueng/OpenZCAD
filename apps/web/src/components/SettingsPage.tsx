import {
  AnalyticsConsent,
  CloudStatisticsConsent,
  type AccountStatisticsAnswer
} from './AnalyticsConsent';
import type { DeviceKeySignOutChoice } from '../lib/e2ee/signOut';
import {
  MIDDLE_DRAG_LABELS,
  POINTER_NAVIGATION_LABELS
} from '@openzcad/viewport/input-bindings';
import {
  Fragment,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent
} from 'react';
import {
  ArrowLeft,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudOff,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  ImageUp,
  Info,
  LockKeyhole,
  LogIn,
  LogOut,
  Mail,
  Mouse,
  Move3d,
  Palette,
  PencilRuler,
  RefreshCcw,
  RotateCcw,
  ScrollText,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  UserRound,
  X
} from 'lucide-react';
import {
  anthropicThinkingOffType,
  CLOUD_AUTOSAVE_DELAY_BOUNDS,
  VIEWPORT_FIELD_OF_VIEW_BOUNDS,
  XRAY_OPACITY_BOUNDS,
  displayLengthName,
  type AccountDeletionScope,
  type AccountStorageUsage,
  type AppSettings,
  type AppSettingsResponse,
  type AuthConfigResponse,
  type AuthSession,
  type HealthResponse,
  type UnitSystem
} from '@openzcad/shared';
import { countLabel } from '../lib/toasts';
import { formatBytes } from '../lib/formatBytes';
import { storageLimitOf, storageParts, storedBytes } from '../lib/storageUsage';
import { fetchEncryptionAvailability } from '../lib/e2ee/availability';
import {
  loadAccountShapeHint,
  rememberAccountShape
} from '../lib/accountShapeHint';
import { lazyWithStaleChunkNotice } from '../lib/staleChunk';
import { ErrorBoundary } from './ErrorBoundary';
import { RevealHold, RevealTogether } from './RevealTogether';
import { BrandMark } from './BrandMark';
import { ChannelTag } from './ChannelTag';
import { ExternalAnchor } from './ExternalAnchor';
import { MoreText } from './MoreText';
import { AssistantConnectionSettings } from './AssistantConnectionSettings';
import { LiveAgentSessionList } from './agent/LiveAgentSessionList';
import { currentAssistantStatus } from '../lib/assistantSettingsStatus';
import { api } from '../lib/api';
import type { CloudSettingsAutosaveStatus } from '../lib/cloudSettingsAutosave';
import { APP_BUILD, appBuildDetail, appBuildLabel } from '../lib/appBuild';
import { useCompactDocument } from '../lib/compactDocument';
import { APP_SETTINGS_NUMBER_BOUNDS } from '../lib/appSettings';
import { isDesktopApp } from '../lib/desktopBridge';
import { hostWords } from '../lib/hostWords';
import { isIosShell, nativeSessionAvailable } from '../lib/nativeShell';
import { isApplePhone, isAppleTouchDevice } from '../lib/appleTouch';
import { presentsPlans } from '../lib/storePolicy';
import { privacyPolicyHref } from '../lib/privacyPolicy';
import {
  KERNEL_BUILD,
  kernelBuildDetail,
  kernelBuildLabel
} from '../lib/kernelBuild';
import {
  assistantEndpointShown,
  assistantPersonalRowsShown,
  compactSettingMatches,
  settingsFoldForQuery,
  settingsFoldOfSetting,
  settingsSearchMatches,
  visibleSettingsSections,
  type SettingRowContext,
  type SettingsSectionId
} from '../lib/settingsSections';
import {
  clearFoundSetting,
  focusFoundSetting,
  revealSetting
} from '../lib/settingsReveal';
import {
  loadSettingsViewState,
  updateSettingsViewState
} from '../lib/settingsViewState';
import {
  KEYBOARD_CONTROL_GROUPS,
  POINTER_CONTROL_GROUPS,
  type ControlReferenceGroup
} from '../lib/controlReference';
import { KeymapEditor } from './KeymapEditor';
import { RelationGlyphFilter } from './RelationGlyphFilter';
import { resolveKeymap } from '../lib/keymap';
import {
  platformShortcutLabel,
  referenceKeyShown
} from '../lib/platformShortcut';
import {
  Group,
  Meter,
  MoreGroups,
  Notice,
  NumberSetting,
  Section,
  SectionPlaceholder,
  Segmented,
  SettingRow,
  Status,
  Toggle,
  type SegmentOption
} from './settingsControls';
import {
  SpaceMousePreferenceRows,
  SpaceMouseSettings
} from './SpaceMouseSettings';
import { SPACE_MOUSE_KEY_REFERENCE } from '../lib/spaceMouseActions';
import { CloudDataDeletionDialog } from './CloudDataDeletionDialog';
import { describeFailure } from '../lib/plainFailure';
import { DataDownload } from './DataDownload';
import { ActivityLogSettings } from './ActivityLogSettings';
import { useLayoutPreference } from '../hooks/useWorkspaceShell';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { isRoutineSave } from '../lib/settingsSaveStatus';
import { signInOffered } from '../lib/signInAvailability';
import type { LayoutPreference } from '../lib/layoutPreference';
import { useToolNamesMode } from '../hooks/useInspectPalette';
import type { ToolNamesMode } from '../lib/inspectPalette';
import {
  PrivateText,
  setPersonalInfoVisible,
  usePersonalInfoVisible
} from './PersonalInfo';

/** What the one storage allowance is made of, and what it holds. */
function storageHint(usage: AccountStorageUsage | null): string {
  if (!usage) {
    return 'Projects, save states, imports and exports saved to your account.';
  }
  const { projects, files: finalized, uploading } = storageParts(usage);
  // Uploads in flight hold their room, so they read as files.
  const files = finalized + uploading;
  const trashed = usage.trashedProjectCount ?? 0;
  const counts = [
    countLabel(usage.projectCount, 'project', 'projects'),
    ...(trashed > 0 ? [`${trashed.toLocaleString()} in trash`] : []),
    countLabel(usage.revisionCount, 'save state', 'save states')
  ].join(' · ');
  return `Projects ${formatBytes(projects)} · Imports and exports ${formatBytes(files)}. ${counts}.`;
}

/**
 * Usage against an allowance, naming an overage outright. The meter names the
 * ceiling even before anyone is near it: a limit discovered only at the
 * moment a save is refused reads as a bug; one stated up front reads as a
 * limit.
 */
function allowanceFigure(usedBytes: number, limitBytes: number): string {
  const figure = `${formatBytes(usedBytes)} of ${formatBytes(limitBytes)}`;
  return usedBytes > limitBytes ? `${figure} · over allowance` : figure;
}

type SectionId = SettingsSectionId;

interface SettingsPageProps {
  /**
   * The compact presentation (U12 slice 10): the sections as a pushed list
   * under the search, each one full-screen with a way back to the list.
   * The controls are the same ones.
   */
  compact?: boolean;
  settings: AppSettings;
  cloudFunctionsEnabled: boolean;
  accountState: AppSettingsResponse | null;
  authConfig: AuthConfigResponse | null;
  authConfigStatus: AuthConfigStatus;
  /**
   * The saved session (and, once signed in, the account's settings) is still
   * being restored. Distinct from signed out: nothing account-shaped is
   * guessed while this is true, and no sign-in form is offered.
   */
  accountResolving?: boolean;
  /**
   * The account session's last preference autosave, as the Settings head's
   * message reports it (`useAppSettingsSync`); null before its first save.
   */
  preferencesSave?: CloudSettingsAutosaveStatus['state'] | null;
  health: HealthResponse | null;
  session: AuthSession | null;
  busy: boolean;
  message: string;
  initialSection?: SectionId;
  projectInvitationPending?: boolean;
  projectInvitationError?: string | null;
  desktopAuthorizationAttempt?: string | null;
  /** The iPhone and iPad app's sheet: approve in one tap, no code. */
  desktopAuthorizationOneTap?: boolean;
  desktopAuthorizationApproved?: boolean;
  desktopAuthorizationCode?: string;
  /**
   * Whether a project's workspace sits behind Settings. From the start screen
   * there is no view to apply defaults to and no workspace to go back to.
   */
  workspaceOpen?: boolean;
  encryptedProjectOpen?: boolean;
  /**
   * The open project's units, which the linear snap is measured in; absent
   * from the start screen, where each project's own units apply.
   */
  documentUnits?: UnitSystem;
  onChange(settings: AppSettings): void;
  onCloudFunctionsEnabledChange(enabled: boolean): void;
  onSaveCredential(token: string): void;
  onDeleteCredential(): void;
  onTestAssistant(): void;
  /** Opened by a Sign in button, so its email field takes the focus. */
  signInRequested?: boolean;
  onRequestLoginCode(
    email: string,
    turnstileToken: string
  ): Promise<{ challengeId: string; expiresInSeconds: number }>;
  onVerifyLoginCode(challengeId: string, code: string): Promise<void>;
  onRefreshAuthConfig(): Promise<void>;
  onStartDesktopLogin(): Promise<void>;
  onDesktopAuthorizationCodeChange(code: string): void;
  onApproveDesktopLogin(): Promise<void>;
  onLogout(choice: DeviceKeySignOutChoice): Promise<void>;
  onDeleteCloudData(
    scope: AccountDeletionScope,
    confirmation: string,
    acknowledgedEncryptedProjectCount?: number
  ): Promise<void>;
  onReset(): void;
  onApplyViewportDefaults(): void;
  /**
   * Support exports, kept out of the File menu: a sanitized snapshot of the
   * open project, and this device's log of direct-edit attempts.
   */
  onExportDiagnostics(): void;
  onExportInteractionLog(): void;
  /**
   * Redraws every project's card from its model, one at a time. Absent where
   * the host offers no library (tests, a shared link).
   */
  onRegenerateThumbnails?(): void;
  /** Progress while cards are being redrawn; null when idle. */
  thumbnailRegeneration?: { done: number; total: number } | null;
  /** What the last redraw did, shown under the button until the next. */
  thumbnailRegenerationNote?: string;
  onDismissProjectInvitation(): void;
  onClose(): void;
}

/** How long after a sign-in code is sent a new one can be asked for. */
const LOGIN_CODE_RESEND_DELAY_MS = 30_000;

export type AuthConfigStatus = 'loading' | 'ready' | 'unavailable';

/** About OpenZCAD: the overview and plans the Start screen's About shows. */
const AboutDialog = lazyWithStaleChunkNotice(() =>
  import('./AboutDialog').then((module) => ({
    default: module.AboutDialog
  }))
);

/**
 * End-to-end encryption keys load with their crypto only when the section
 * opens, so neither reaches the Settings chunk or the entry chunk.
 */
const EncryptionSettings = lazyWithStaleChunkNotice(() =>
  import('./EncryptionSettings').then((module) => ({
    default: module.EncryptionSettings
  }))
);

/**
 * Where a section's name may break in the phone rail, which is narrower
 * than "Appearance" at 12px. A soft hyphen shows only when the name breaks,
 * and every engine honours it; `hyphens: auto` needs a dictionary that
 * Chromium on Linux and Windows may not have, which broke the name as
 * "Appearanc" over "e". Display only: search and the button's accessible
 * name use the plain label.
 */
const SECTION_NAV_LABELS: Partial<Record<SectionId, string>> = {
  appearance: 'Appear\u00adance'
};

const SECTION_ICONS: Record<SectionId, ReactNode> = {
  general: <Settings2 size={15} aria-hidden="true" />,
  appearance: <Palette size={15} aria-hidden="true" />,
  viewport: <Move3d size={15} aria-hidden="true" />,
  controls: <Mouse size={15} aria-hidden="true" />,
  sketching: <PencilRuler size={15} aria-hidden="true" />,
  saving: <HardDrive size={15} aria-hidden="true" />,
  account: <UserRound size={15} aria-hidden="true" />,
  encryption: <ShieldCheck size={15} aria-hidden="true" />,
  assistant: <Bot size={15} aria-hidden="true" />,
  privacy: <LockKeyhole size={15} aria-hidden="true" />,
  activity: <ScrollText size={15} aria-hidden="true" />,
  advanced: <Cpu size={15} aria-hidden="true" />
};

/**
 * Where a signed-in account's preferences stand, from the autosave status
 * the Settings head reports. A server without settings storage answers
 * `synced: false` and refuses every save, so it never reads as synced or
 * as waiting to save.
 */
function preferencesNote(
  account: AppSettingsResponse,
  save: CloudSettingsAutosaveStatus['state'] | null
): string {
  if (save === 'error') return 'Preference sync failed';
  if (!account.synced) return 'Preference sync unavailable';
  if (save === 'pending') return 'Saving preferences…';
  if (save === 'offline') return 'Preference sync paused';
  return 'Preferences synced';
}

/**
 * The keyboard reference without its remappable items, which the keymap
 * editor lists with their live keys: what is left keeps one meaning always.
 */
const FIXED_KEYBOARD_GROUPS: readonly ControlReferenceGroup[] =
  KEYBOARD_CONTROL_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !('commands' in item))
  })).filter((group) => group.items.length > 0);

/**
 * The keyboard and pointer reference: keys and the action they run. Each
 * binding's longer explanation is one Details press away rather than a
 * second line on every row, so the reference scans as a list of keys. A
 * tooltip alone left it out of reach by touch and by keyboard.
 */
function ControlReferenceGroups({
  groups
}: {
  groups: readonly ControlReferenceGroup[];
}) {
  return (
    <div className="settings-control-groups">
      {groups.map((group) => (
        <ControlReferenceGroupCard group={group} key={group.id} />
      ))}
    </div>
  );
}

function ControlReferenceGroupCard({
  group
}: {
  group: ControlReferenceGroup;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const listId = useId();
  return (
    <section className="settings-control-group">
      <header>
        <h4>{group.title}</h4>
        <button
          type="button"
          className="settings-details-toggle"
          aria-expanded={showDetails}
          aria-controls={listId}
          // The name stays put; aria-expanded carries the state.
          aria-label={`Details for ${group.title}`}
          onClick={() => setShowDetails((current) => !current)}
        >
          Details
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </header>
      <dl id={listId}>
        {group.items.map((item) => (
          <div
            className="settings-control-row"
            key={item.id}
            title={showDetails ? undefined : item.detail}
          >
            <dt>
              <span className="settings-control-keys">
                {item.keys.map((key) => (
                  <kbd key={key}>{referenceKeyShown(key)}</kbd>
                ))}
              </span>
            </dt>
            {showDetails ? (
              <dd>
                <strong>{item.action}</strong>
                <small>{item.detail}</small>
              </dd>
            ) : (
              <dd>{item.action}</dd>
            )}
          </div>
        ))}
      </dl>
    </section>
  );
}

const UNIT_OPTIONS: readonly SegmentOption<
  AppSettings['general']['defaultUnits']
>[] = [
  { value: 'mm', label: 'mm', title: 'Millimeters' },
  { value: 'cm', label: 'cm', title: 'Centimeters' },
  { value: 'm', label: 'm', title: 'Meters' },
  { value: 'inch', label: 'in', title: 'Inches' }
];

const THEME_OPTIONS: readonly SegmentOption<
  AppSettings['appearance']['theme']
>[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' }
];

const DENSITY_OPTIONS: readonly SegmentOption<
  AppSettings['appearance']['density']
>[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' }
];

// This device's frame (U12): kept in this browser, never in the account, so
// a phone and a desktop signed in together each keep their own. Automatic is
// the regular workspace until the compact one reaches every action.
const LAYOUT_OPTIONS: readonly SegmentOption<LayoutPreference>[] = [
  { value: 'automatic', label: 'Automatic' },
  { value: 'compact', label: 'Phone' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'full', label: 'Full' }
];

/** How the touch layouts name their icon-only controls (U12, U13). */
const TOOL_NAMES_OPTIONS: readonly SegmentOption<ToolNamesMode>[] = [
  { value: 'on-demand', label: 'On demand' },
  { value: 'always', label: 'Always show' }
];

const LIBRARY_CARD_SIZE_OPTIONS: readonly SegmentOption<
  AppSettings['appearance']['libraryCardSize']
>[] = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' }
];

const PROJECTION_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['defaultProjection']
>[] = [
  { value: 'perspective', label: 'Perspective' },
  { value: 'orthographic', label: 'Orthographic' }
];

const DISPLAY_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['displayMode']
>[] = [
  { value: 'shaded-edges', label: 'Shaded + edges' },
  { value: 'shaded', label: 'Shaded' },
  { value: 'wireframe', label: 'Wireframe' }
];

const TANGENT_EDGE_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['tangentEdges']
>[] = [
  { value: 'show', label: 'Show' },
  { value: 'faint', label: 'Faint' },
  { value: 'hide', label: 'Hide' }
];

const REFERENCE_DISPLAY_UNIT_OPTIONS: readonly SegmentOption<
  AppSettings['sketching']['referenceDisplayUnit']
>[] = [
  { value: 'document', label: 'Document' },
  { value: 'mm', label: 'mm' },
  { value: 'cm', label: 'cm' },
  { value: 'm', label: 'm' },
  { value: 'inch', label: 'in' }
];

const RELATION_GLYPH_OPTIONS: readonly SegmentOption<
  AppSettings['sketching']['relationGlyphs']
>[] = [
  { value: 'always', label: 'Always' },
  { value: 'selected', label: 'Selected' },
  { value: 'hidden', label: 'Hidden' }
];

const SCROLL_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['pointerNavigation']
>[] = [
  // "Auto" in the control; the full name stays the accessible one.
  { value: 'auto', label: 'Auto', title: POINTER_NAVIGATION_LABELS.auto },
  { value: 'mouse', label: 'Mouse', title: POINTER_NAVIGATION_LABELS.mouse },
  { value: 'trackpad', label: POINTER_NAVIGATION_LABELS.trackpad }
];

const MIDDLE_DRAG_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['middleDrag']
>[] = (['pan', 'orbit', 'zoom'] as const).map((value) => ({
  value,
  label: MIDDLE_DRAG_LABELS[value]
}));

const ORBIT_MODE_OPTIONS: readonly SegmentOption<
  AppSettings['viewport']['orbitMode']
>[] = [
  { value: 'free', label: 'Free' },
  { value: 'turntable', label: 'Turntable' }
];

const DELETION_OPTIONS: readonly SegmentOption<AccountDeletionScope>[] = [
  { value: 'projects', label: 'Projects' },
  { value: 'profile', label: 'Profile' },
  { value: 'all', label: 'Everything' }
];

/** What each deletion removes, so the choice explains itself as it changes. */
const DELETION_SCOPES: Record<
  AccountDeletionScope,
  { title: string; hint: string; action: string; needsProjects: boolean }
> = {
  projects: {
    title: 'Delete all cloud projects',
    hint: 'Every project you own, with its revisions and files. Your profile stays.',
    action: 'Delete projects',
    needsProjects: true
  },
  profile: {
    title: 'Delete cloud profile',
    hint: 'Your profile, synced settings, AI credential and sessions. Projects stay anonymously owned. Sharing on unencrypted projects is revoked. Share links stop working; collaborators on encrypted projects keep the access they have.',
    action: 'Delete profile',
    needsProjects: false
  },
  all: {
    title: 'Delete all cloud data',
    hint: 'Profile and every project. Collaborators lose access.',
    action: 'Delete all data',
    needsProjects: true
  }
};

/**
 * Settings › Privacy & data › Delete cloud data: one choice of what to delete
 * and one button, rather than three rows of near-identical warnings. The
 * dialog behind the button still confirms before anything is removed.
 */
function CloudDeletion({
  health,
  busy,
  onDelete
}: {
  health: HealthResponse | null;
  busy: boolean;
  onDelete(scope: AccountDeletionScope): void;
}) {
  const [scope, setScope] = useState<AccountDeletionScope>('projects');
  const chosen = DELETION_SCOPES[scope];
  const serverReady = health?.accountErasureReady === true;
  const ready =
    serverReady &&
    (!chosen.needsProjects || health?.projectErasureReady === true);
  return (
    <Group title="Delete cloud data" tone="danger">
      {!serverReady ? (
        <Notice>Cloud data deletion isn’t available on this server yet.</Notice>
      ) : !ready ? (
        <Notice>
          Project deletion isn’t ready yet. Profile-only deletion is available.
        </Notice>
      ) : null}
      <SettingRow title="What to delete">
        <Segmented
          label="What to delete"
          value={scope}
          options={DELETION_OPTIONS}
          onChange={(next) => setScope(next)}
        />
      </SettingRow>
      <SettingRow title={chosen.title} hint={`${chosen.hint} Can’t be undone.`}>
        <button
          className="secondary danger"
          type="button"
          disabled={busy || !ready}
          onClick={() => onDelete(scope)}
        >
          <Trash2 size={14} aria-hidden="true" />
          {chosen.action}
        </button>
      </SettingRow>
    </Group>
  );
}

function providerDefaults(provider: AppSettings['assistant']['provider']) {
  if (provider === 'openai') {
    return { model: 'gpt-6-luna', baseUrl: '' };
  }
  if (provider === 'anthropic') {
    return { model: 'claude-sonnet-5-5', baseUrl: '' };
  }
  if (provider === 'openrouter') {
    return { model: 'openai/gpt-6-luna', baseUrl: '' };
  }
  return { model: '', baseUrl: '' };
}

type TurnstileApi = {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      size: 'normal' | 'compact';
      callback(token: string): void;
      'expired-callback'(): void;
      'error-callback'(): void;
    }
  ): string;
  remove(widgetId: string): void;
  reset(widgetId: string): void;
};

type TurnstileState = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

/**
 * Why no code was sent. A bare refusal's words ("Authentication required.")
 * said nothing about the email; a limit or an outage keeps its own.
 */
function codeNotSentMessage(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  const fallback = 'We couldn’t send a code. Try again.';
  return status === 401 || status === 403
    ? fallback
    : describeFailure(error, { fallback }).message;
}

function TurnstileWidget({
  siteKey,
  resetSignal,
  onToken
}: {
  siteKey: string;
  resetSignal: number;
  onToken(token: string): void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [state, setState] = useState<TurnstileState>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [size, setSize] = useState<'normal' | 'compact' | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () =>
      setSize(
        container.getBoundingClientRect().width < 300 ? 'compact' : 'normal'
      );
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(container);
    return () => observer?.disconnect();
  }, []);

  useEffect(() => {
    if (!size) return;
    let disposed = false;
    setState('loading');
    onToken('');
    const renderWidget = () => {
      const turnstile = (window as typeof window & { turnstile?: TurnstileApi })
        .turnstile;
      if (
        disposed ||
        !turnstile ||
        !containerRef.current ||
        widgetIdRef.current
      ) {
        return;
      }
      try {
        setState('ready');
        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action: 'email-code',
          size,
          callback: (token) => {
            if (disposed) return;
            onToken(token);
            setState('verified');
          },
          'expired-callback': () => {
            if (disposed) return;
            onToken('');
            setState('expired');
          },
          'error-callback': () => {
            if (disposed) return;
            onToken('');
            setState('error');
          }
        });
      } catch {
        onToken('');
        setState('error');
      }
    };
    let existing = document.querySelector<HTMLScriptElement>(
      'script[data-openzcad-turnstile]'
    );
    if (existing?.dataset.openzcadTurnstileState === 'error') {
      existing.remove();
      existing = null;
    }
    const script =
      existing ??
      Object.assign(document.createElement('script'), {
        src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
        async: true,
        defer: true
      });
    script.dataset.openzcadTurnstile = 'true';
    const markScriptLoaded = () => {
      script.dataset.openzcadTurnstileState = 'loaded';
      renderWidget();
    };
    const markScriptFailed = () => {
      script.dataset.openzcadTurnstileState = 'error';
      onToken('');
      setState('error');
    };
    script.addEventListener('load', markScriptLoaded);
    script.addEventListener('error', markScriptFailed);
    if (!existing) {
      document.head.append(script);
    }
    renderWidget();
    return () => {
      disposed = true;
      script.removeEventListener('load', markScriptLoaded);
      script.removeEventListener('error', markScriptFailed);
      const turnstile = (window as typeof window & { turnstile?: TurnstileApi })
        .turnstile;
      if (widgetIdRef.current && turnstile) {
        turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [loadAttempt, onToken, siteKey, size]);

  useEffect(() => {
    const turnstile = (window as typeof window & { turnstile?: TurnstileApi })
      .turnstile;
    if (resetSignal > 0 && widgetIdRef.current && turnstile) {
      turnstile.reset(widgetIdRef.current);
      onToken('');
      setState('ready');
    }
  }, [onToken, resetSignal]);

  return (
    <div className="settings-turnstile-shell">
      <div
        className="settings-turnstile"
        data-action="turnstile-spin-v1"
        ref={containerRef}
      />
      <div
        className={`settings-challenge-state ${state}`}
        role={state === 'error' ? 'alert' : 'status'}
        aria-live="polite"
      >
        <span>
          {state === 'loading'
            ? 'Loading security check…'
            : state === 'ready'
              ? 'Security check ready.'
              : state === 'verified'
                ? 'Security check complete.'
                : state === 'expired'
                  ? 'Security check expired. Complete it again.'
                  : 'Security check could not load. Check content blockers or your connection.'}
        </span>
        {state === 'error' ? (
          <button
            className="secondary"
            type="button"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            <RefreshCcw size={13} aria-hidden="true" />
            Retry
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The signed-in Profile rows' shape, without their values, while a reload
 * restores the session this device last had. Drawing the sign-in form here
 * instead flashed a signed-out page at someone who never signed out, and the
 * real rows then pushed everything below them down.
 */
function RestoringProfileRows() {
  return (
    <>
      <SettingRow
        title="Restoring your sign-in…"
        hint="Reconnecting the session saved on this device."
      >
        <button className="secondary" type="button" disabled>
          <LogOut size={14} aria-hidden="true" />
          Sign out
        </button>
      </SettingRow>
      <SettingRow
        title="Membership"
        hint="Limits appear after your account reconnects."
      >
        <Status>—</Status>
      </SettingRow>
    </>
  );
}

const SPLIT_QUERY = '(min-width: 700px) and (min-height: 500px)';

export function SettingsPage({
  compact = false,
  settings,
  cloudFunctionsEnabled,
  accountState,
  authConfig,
  authConfigStatus,
  accountResolving = false,
  preferencesSave = null,
  health,
  session,
  busy,
  message,
  initialSection,
  projectInvitationPending = false,
  projectInvitationError = null,
  desktopAuthorizationAttempt = null,
  desktopAuthorizationOneTap = false,
  desktopAuthorizationApproved = false,
  desktopAuthorizationCode = '',
  workspaceOpen = true,
  encryptedProjectOpen = false,
  documentUnits,
  onChange,
  onCloudFunctionsEnabledChange,
  onSaveCredential,
  onDeleteCredential,
  onTestAssistant,
  signInRequested = false,
  onRequestLoginCode,
  onVerifyLoginCode,
  onRefreshAuthConfig,
  onStartDesktopLogin,
  onDesktopAuthorizationCodeChange,
  onApproveDesktopLogin,
  onLogout,
  onDeleteCloudData,
  onReset,
  onApplyViewportDefaults,
  onExportDiagnostics,
  onExportInteractionLog,
  onRegenerateThumbnails,
  thumbnailRegeneration = null,
  thumbnailRegenerationNote = '',
  onDismissProjectInvitation,
  onClose
}: SettingsPageProps) {
  // The save key as the user has it, for copy that tells them how to save.
  // None where nothing but a finger is at hand (`touch-targets.css` hides
  // the workspace's key hints there too).
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  // An iPad in the Tablet layout has room for the sections and the open one
  // side by side; a phone on its side has the width but not the height.
  const split = useMediaQuery(SPLIT_QUERY) && compact;
  const saveChord = resolveKeymap(settings.keymap.overrides).label('file-save');
  const saveKeyCopy =
    saveChord && !touchOnly ? ` (${platformShortcutLabel(saveChord)})` : '';
  const [initialViewState] = useState(loadSettingsViewState);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [active, setActive] = useState<SectionId>(
    initialSection ?? initialViewState.activeSection
  );
  // A native app signs in through its own session: the Mac app's Rust or
  // the iPhone and iPad app's Swift (ADR-026), never the web form.
  const desktopApp = isDesktopApp() || nativeSessionAvailable();
  const iosApp = isIosShell();
  // The touch-first phone page: no iPhone takes an Apple Pencil, so its
  // switch is left out there. An iPad in the Phone layout keeps it.
  const phone = isApplePhone();
  const pencilAvailable = !phone && (!compact || isAppleTouchDevice());
  // A desktop with no touch screen draws no switches for fingers. The touch
  // layouts keep them: someone chose those for a finger.
  const touchAvailable =
    compact || phone || isAppleTouchDevice() || navigator.maxTouchPoints > 0;
  // The touch-first Controls page folds its 90-odd keys under one line.
  const keyboardFolded = compact || phone;
  // A caller-specified section is a task flow (currently desktop auth), so it
  // must not be hidden by a search left over from ordinary Settings browsing.
  const [query, setQuery] = useState(
    initialSection === undefined ? initialViewState.query : ''
  );
  // Compact Settings marks the document compact too, so About and the other
  // dialogs it portals to the body take the phone layout when Settings is
  // the only compact surface on screen (opened from the library).
  useCompactDocument(compact);
  // Compact: whether a section is pushed over the list. A section asked for
  // by name opens on that section: a caller-specified one (a task flow), or
  // one stored as requested (Account storage and Sign in to share from the
  // project sheet, an invitation or device-approval link, or a reload of a
  // section that was open).
  const [compactPushed, setCompactPushed] = useState(
    initialSection !== undefined || initialViewState.sectionRequested === true
  );
  const compactPushedRef = useRef(compactPushed);
  compactPushedRef.current = compactPushed;
  // The step back from a pushed section, while there is one (Escape's).
  const compactBackRef = useRef<(() => void) | null>(null);
  // The setting a search result was tapped for, and the closed group it
  // sits in, brought into view once drawn.
  const compactFoundRef = useRef<{
    title: string | null;
    fold: string | null;
  } | null>(null);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const personalInfoVisible = usePersonalInfoVisible();
  const [loginCode, setLoginCode] = useState('');
  // A refused code is said at the field, not only in the page's status
  // line beside the title (13 November review I4).
  const [loginCodeError, setLoginCodeError] = useState<string | null>(null);
  const [loginEmailError, setLoginEmailError] = useState<string | null>(null);
  // State, not a ref: the field arrives once the account check settles.
  const [loginEmailField, setLoginEmailField] =
    useState<HTMLInputElement | null>(null);
  const [loginChallengeId, setLoginChallengeId] = useState<string | null>(null);
  const loginCodeRef = useRef<HTMLInputElement>(null);
  // A new code can be asked for a short while after the last one was sent,
  // so a slow email is not answered with a flood of codes (I81).
  const [resendReady, setResendReady] = useState(false);
  // The resend security check stays folded until asked for: shown under
  // Sign in, an unanswered "Verify you are human" read as a step the
  // sign-in itself still needed.
  const [resendOpen, setResendOpen] = useState(false);
  useEffect(() => {
    setResendReady(false);
    setResendOpen(false);
    if (!loginChallengeId) return;
    // A new code moves the caret to its field, so the code can be typed or
    // filled without a click.
    loginCodeRef.current?.focus();
    const timer = window.setTimeout(
      () => setResendReady(true),
      LOGIN_CODE_RESEND_DELAY_MS
    );
    return () => window.clearTimeout(timer);
  }, [loginChallengeId]);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [qaBypassRefused, setQaBypassRefused] = useState(false);
  const qaTurnstileBypass = Boolean(
    !qaBypassRefused &&
    authConfig?.qaTurnstileBypassEmail &&
    loginEmail.trim().toLowerCase() === authConfig.qaTurnstileBypassEmail
  );
  const loginSecurityToken = qaTurnstileBypass ? 'qa-cookie' : turnstileToken;
  const [storedUsage, setStoredUsage] = useState<{
    userId: string;
    usage: AccountStorageUsage;
  } | null>(null);
  /** The Cloud account statistics answer Privacy & data last showed. */
  const statisticsAnswerRef = useRef<AccountStatisticsAnswer | null>(null);
  const [deletionScope, setDeletionScope] =
    useState<AccountDeletionScope | null>(null);
  /** Null until the server answers, so a restored Encryption view waits. */
  const [encryptionAvailable, setEncryptionAvailable] = useState<
    boolean | null
  >(null);
  // The account's last known shape on this device, read once: while a reload
  // restores the session, Settings draws that shape rather than a signed-out
  // guess that rearranges itself when the server answers.
  const [accountHint] = useState(loadAccountShapeHint);
  /**
   * Set, to the account it was opened for, while sign-out asks whether to
   * keep this device unlocked; it never applies to an account that replaced
   * that one before the choice was made.
   */
  const [signOutChoiceUserId, setSignOutChoiceUserId] = useState<string | null>(
    null
  );
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const signOutSessionRef = useRef(session);
  signOutSessionRef.current = session;
  const contentRef = useRef<HTMLElement>(null);
  // The section switch's pending scroll restore, withdrawn by a reveal.
  const scrollRestoreRef = useRef<object | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A touch layout fades a routine message out. The words of the next save
  // are often the same, and an animation that has ended does not run again
  // for them, so only the first change was ever confirmed: each one starts
  // the fade over.
  const messageRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    for (const fade of messageRef.current?.getAnimations?.() ?? [])
      fade.currentTime = 0;
  }, [message, settings]);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollTopRef = useRef(
    initialSection === undefined ? initialViewState.scrollTop : 0
  );
  const activeRef = useRef(active);
  const queryRef = useRef(query);
  // Read when the page is hidden or Settings closes: the layout then, not
  // the one Settings opened in (a resize can change it while open).
  const compactRef = useRef(compact);
  compactRef.current = compact;

  activeRef.current = active;
  queryRef.current = query;
  /** A desktop search result pressed in the column, until the next search. */
  const [picked, setPicked] = useState<{ id: SectionId; title: string } | null>(
    null
  );
  const changeQuery = (nextQuery: string) => {
    queryRef.current = nextQuery;
    setQuery(nextQuery);
    setPicked(null);
    updateSettingsViewState({ query: nextQuery });
  };

  const persistCurrentView = () =>
    updateSettingsViewState({
      activeSection: activeRef.current,
      query: queryRef.current,
      scrollTop: scrollTopRef.current,
      // Compact keeps whether its section or its list was showing.
      ...(compactRef.current
        ? { sectionRequested: compactPushedRef.current }
        : {})
    });

  // Fetched each time the panel that shows it opens. The last totals stay
  // meanwhile, so the figure does not blink to a dash and back; they belong
  // to one account, so they never linger in front of another.
  const storageUsage =
    cloudFunctionsEnabled && session && storedUsage?.userId === session.userId
      ? storedUsage.usage
      : null;
  useEffect(() => {
    if (!session || !cloudFunctionsEnabled) {
      setStoredUsage(null);
      return;
    }
    if (active !== 'account') return;
    const { userId } = session;
    let cancelled = false;
    void api
      .storageUsage()
      .then((usage) => {
        if (!cancelled) {
          setStoredUsage({ userId, usage });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, cloudFunctionsEnabled, session]);

  /** The owner's one storage allowance; older servers name it otherwise. */
  const storageLimit = storageLimitOf(storageUsage, session?.entitlements);

  // The Encryption section exists only for an account the server opened the
  // beta to; asked once per signed-in account while Settings is open.
  const sessionUserId = session?.userId;
  // No session yet, but one may still be restoring: the answer is pending,
  // not no, so the Encryption item is neither dropped nor inserted meanwhile.
  const awaitingSession =
    cloudFunctionsEnabled && accountResolving && !sessionUserId;
  useEffect(() => {
    if (!sessionUserId || !cloudFunctionsEnabled) {
      setEncryptionAvailable(awaitingSession ? null : false);
      return;
    }
    setEncryptionAvailable(null);
    let cancelled = false;
    void fetchEncryptionAvailability().then((available) => {
      if (cancelled) return;
      setEncryptionAvailable(available);
      rememberAccountShape({ signedIn: true, encryption: available });
    });
    return () => {
      cancelled = true;
    };
  }, [awaitingSession, cloudFunctionsEnabled, sessionUserId]);
  /**
   * Draw the signed-in shape (placeholders, not values) while the session a
   * signed-in device last had is still restoring.
   */
  const restoringSignedIn = awaitingSession && accountHint.signedIn && !session;
  /** Whether the account behind the cloud controls is still unknown. */
  const cloudPending =
    cloudFunctionsEnabled && accountResolving && !accountState;

  // A prompt opened for another account is withdrawn, never re-targeted.
  const signOutChoice =
    signOutChoiceUserId !== null && signOutChoiceUserId === sessionUserId
      ? signOutChoiceUserId
      : null;
  useEffect(() => {
    setSignOutChoiceUserId((pending) =>
      pending === sessionUserId ? pending : null
    );
  }, [sessionUserId]);

  // Sign-out asks whether to keep this device unlocked, but only when this
  // browser holds device keys for the account; otherwise it signs out at once.
  const signOut = async () => {
    if (signOutBusy) return;
    setSignOutBusy(true);
    setSignOutError(null);
    let failureMessage = `Could not check ${hostWords().name}’s device keys. Try signing out again.`;
    try {
      const inspectedSession = session;
      const userId = inspectedSession?.userId;
      if (!userId) return;
      const { hasStoredDevice } = await import('../lib/e2ee/deviceStore');
      const hasDevice = await hasStoredDevice(userId);
      if (signOutSessionRef.current !== inspectedSession) return;
      if (hasDevice) {
        setSignOutChoiceUserId(userId);
        return;
      }
      failureMessage = 'Could not complete sign-out. Try again.';
      await onLogout({ userId });
    } catch {
      setSignOutError(failureMessage);
    } finally {
      setSignOutBusy(false);
    }
  };
  // The app drains autosaves, completes this choice, then revokes the session.
  // A failed deletion leaves the choice visible so it can be retried.
  const finishSignOut = async (keepDevice: boolean) => {
    if (signOutBusy) return;
    setSignOutBusy(true);
    setSignOutError(null);
    try {
      const userId = signOutChoice;
      if (!userId) return;
      await onLogout({ userId, keepDevice });
      setSignOutChoiceUserId(null);
    } catch {
      setSignOutError(
        'Could not complete sign-out. Retry your device-key choice.'
      );
    } finally {
      setSignOutBusy(false);
    }
  };

  // Closing Settings leaves no search to greet the next visit, or to hide
  // the section a link or a task flow opens it on.
  const close = () => {
    queryRef.current = '';
    updateSettingsViewState({ query: '' });
    onClose();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Compact: Escape steps back from a section to the list first.
        if (compactBackRef.current) {
          compactBackRef.current();
          return;
        }
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // The overlay's modal focus lands on the first control, the brand button,
  // which closes Settings: a first Enter dismissed the page. Start on the
  // heading instead, so restoring Settings does not paint a keyboard focus
  // ring on the active nav item. A passive effect runs after that hook has
  // recorded the opener, so focus still returns there on close.
  useEffect(() => {
    const current = document.activeElement;
    if (
      current instanceof HTMLElement &&
      current !== brandRef.current &&
      pageRef.current?.contains(current)
    ) {
      return;
    }
    headingRef.current?.focus();
  }, []);

  // Opened by a Sign in button: straight to the field, once the server has
  // said it takes one. Not on touch, where focus raises the keyboard over
  // what the page has to say, and not over anything focused meanwhile.
  useEffect(() => {
    if (!signInRequested || !loginEmailField) return;
    if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches)
      return;
    const current = document.activeElement;
    if (current && current !== document.body && current !== headingRef.current)
      return;
    loginEmailField.focus({ preventScroll: true });
    loginEmailField.scrollIntoView?.({ block: 'center' });
  }, [signInRequested, loginEmailField]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) {
      return;
    }
    const stored = loadSettingsViewState();
    const scrollTop =
      initialSection === undefined && stored.activeSection === active
        ? stored.scrollTop
        : 0;
    const restoreScroll = () => {
      content.scrollTop = scrollTop;
      scrollTopRef.current = content.scrollTop;
    };
    restoreScroll();
    // Font metrics can change the scroll range after the first layout. Keep the
    // saved target intact and retry once that layout has settled instead of
    // permanently accepting a temporarily clamped position. A search's reveal
    // of a setting in this section, which runs after this effect, withdraws
    // the retry: it would scroll the found row away again.
    const retry = {};
    scrollRestoreRef.current = retry;
    void document.fonts?.ready.then(() => {
      if (scrollRestoreRef.current === retry) restoreScroll();
    });
    scrollTopRef.current = scrollTop;
    updateSettingsViewState({
      open: true,
      activeSection: active,
      query: queryRef.current,
      scrollTop,
      ...(compact ? { sectionRequested: compactPushedRef.current } : {})
    });
  }, [active, initialSection, compact]);

  // Compact: a reload brings back the section or the list that was showing.
  useEffect(() => {
    if (compact) updateSettingsViewState({ sectionRequested: compactPushed });
  }, [compact, compactPushed]);

  useEffect(() => {
    const onPageHide = () => persistCurrentView();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      persistCurrentView();
    };
  }, []);

  // What decides the rows a section draws now, so search on either layout
  // finds only rows (and closed groups) that are there to find.
  const signedIn = Boolean(session);
  const profileShown = signedIn || restoringSignedIn;
  const { credentialSource, provider } = settings.assistant;
  const rowContext = useMemo<SettingRowContext>(
    () => ({
      signedIn,
      nativeApp: desktopApp,
      profileShown,
      assistant: { credentialSource, provider },
      pencilAvailable,
      touchAvailable,
      keyboardFolded
    }),
    [
      credentialSource,
      desktopApp,
      keyboardFolded,
      pencilAvailable,
      profileShown,
      provider,
      signedIn,
      touchAvailable
    ]
  );
  const visibleSections = useMemo(
    () =>
      visibleSettingsSections({
        cloudFunctionsEnabled,
        plansPresented: presentsPlans(),
        // Until the server answers, the item holds the place it had last
        // time on this device, so the rows below it do not shift under the
        // pointer when the answer lands.
        encryptionAvailable:
          encryptionAvailable === null
            ? cloudFunctionsEnabled &&
              (Boolean(session) || awaitingSession) &&
              accountHint.signedIn &&
              accountHint.encryption
            : encryptionAvailable && Boolean(session),
        query,
        rowContext
      }),
    [
      accountHint,
      awaitingSession,
      cloudFunctionsEnabled,
      encryptionAvailable,
      query,
      rowContext,
      session
    ]
  );

  // What the desktop column lists for a search, and which section it opens.
  const searchMatches = useMemo(
    () =>
      compact ? [] : settingsSearchMatches(visibleSections, query, rowContext),
    [compact, query, rowContext, visibleSections]
  );
  // A search opens the section that answers it best, unless the open one
  // does as well: staying on any section that mentioned the word left "snap"
  // on Controls' key reference, with Sketching's snap settings unseen. Only a
  // new search moves the page; a section then picked from the column stays.
  const searchedRef = useRef(query);
  useEffect(() => {
    const first = visibleSections[0];
    if (!first) {
      return;
    }
    // A restored Encryption view waits for the server's answer rather than
    // falling back to General while that answer is in flight.
    if (active === 'encryption' && encryptionAvailable === null) {
      return;
    }
    const searched = searchedRef.current !== query;
    searchedRef.current = query;
    const shown = visibleSections.some((section) => section.id === active);
    if (shown && !(searched && searchMatches.length > 0)) return;
    const rankOf = (id: SectionId) =>
      searchMatches.find((match) => match.id === id)?.rank ?? -1;
    const best = searchMatches.reduce<(typeof searchMatches)[number] | null>(
      (found, match) => (!found || match.rank > found.rank ? match : found),
      null
    );
    if (!shown) setActive(best?.id ?? first.id);
    else if (best && best.rank > rankOf(active)) setActive(best.id);
  }, [active, encryptionAvailable, query, searchMatches, visibleSections]);

  useEffect(() => {
    if (session) {
      setLoginCode('');
      setLoginChallengeId(null);
      setTurnstileToken('');
    }
  }, [session]);

  const patch = (next: Partial<AppSettings>) =>
    onChange({ ...settings, ...next });
  const patchCollaboration = (next: Partial<AppSettings['collaboration']>) =>
    patch({ collaboration: { ...settings.collaboration, ...next } });
  const patchAssistant = (next: Partial<AppSettings['assistant']>) =>
    patch({ assistant: { ...settings.assistant, ...next } });

  const credential = accountState?.credential;
  // The personal route's status, once the save of the route shown has
  // answered (`currentAssistantStatus`).
  const { effective, pending: assistantStatusPending } = currentAssistantStatus(
    accountState,
    settings.assistant
  );
  const credentialValidated = Boolean(credential?.lastValidatedAt);
  // From the start screen there is no workspace behind Settings to go back to.
  const backLabel = workspaceOpen ? 'Back to workspace' : 'Back to projects';
  // A search with no match leaves nothing to show; the section that was open
  // before it must not linger as if it matched (`anyMatch`, below).
  // Compact: the list of sections, one pushed section, or a search's
  // results over the section that holds the first match. Split, the list
  // stays beside whichever of the others is shown.
  const compactMode = !compact
    ? null
    : query.trim()
      ? 'search'
      : split
        ? 'split'
        : compactPushed
          ? 'section'
          : 'list';
  // Where focus goes once the compact page changes: a pushed section's
  // heading, or, back on the list, the row that pushed it. Without it the
  // control tapped went away and focus fell to the document's body.
  const compactFocusRef = useRef<'heading' | SectionId | null>(null);
  const compactBack = () => {
    compactFocusRef.current = active;
    setCompactPushed(false);
  };
  compactBackRef.current = compactMode === 'section' ? compactBack : null;
  // Only rows the open sections draw now, by the tests they draw them by.
  const compactResults =
    compactMode === 'search'
      ? compactSettingMatches(visibleSections, query, rowContext)
      : [];
  // A compact search whose only matches are rows not drawn now finds
  // nothing, and shows no section as if it had.
  const anyMatch =
    visibleSections.length > 0 &&
    (compactMode !== 'search' || compactResults.length > 0);
  // A compact search lists its matching rows and their sections, and no
  // section's page under them: the first match's whole page used to follow
  // the list, its unrelated rows read as results (iPhone audit #9).
  const sectionShown = anyMatch && compactMode !== 'search';
  const openCompactSection = (id: SectionId, settingTitle?: string) => {
    // A result inside a closed group opens it: by the row's own group, or,
    // for a section found by its words, where the search's words lead.
    const meta = visibleSections.find((section) => section.id === id);
    const fold = !meta
      ? null
      : settingTitle
        ? settingsFoldOfSetting(meta, settingTitle)
        : (settingsFoldForQuery(meta, query, rowContext)?.fold ?? null);
    compactFoundRef.current =
      settingTitle || fold ? { title: settingTitle ?? null, fold } : null;
    // Split, the row tapped is still there and keeps the focus; a result
    // goes with its search, so the section's row takes it.
    compactFocusRef.current = !split ? 'heading' : query ? id : null;
    setActive(id);
    setCompactPushed(true);
    if (query) changeQuery('');
    contentRef.current?.scrollTo?.({ top: 0 });
  };
  // The section the nav marks as open. The compact list is a drill-down
  // whose sections all open one tap away, none of them shown beside it, so
  // it marks none: a tint left on the last section opened read as a second,
  // stuck selection beside the row under the finger.
  const navCurrent = compact && !split ? null : active;
  const activeLabel =
    visibleSections.find((section) => section.id === active)?.label ??
    'Settings';
  const [layoutPreference, setLayoutPreference] = useLayoutPreference();
  const [toolNamesMode, setToolNamesMode] = useToolNamesMode();
  // A search result tapped: its row brought into view in its section.
  useLayoutEffect(() => {
    const found = compactFoundRef.current;
    if (!found || (compactMode !== 'section' && compactMode !== 'split'))
      return;
    compactFoundRef.current = null;
    scrollRestoreRef.current = null;
    const content = contentRef.current;
    if (!revealSetting(content, found)) return;
    // The search is gone with the result list, so its mark goes too.
    const timer = window.setTimeout(() => clearFoundSetting(content), 1600);
    return () => window.clearTimeout(timer);
  }, [active, compactMode]);
  // Desktop: the open section shows what the search found in it. A row's own
  // name first, opening the closed group it sits in, then the first row that
  // says the words. A group the user then shuts stays shut until the search
  // lands somewhere else.
  const activeMeta = visibleSections.find((section) => section.id === active);
  const pickedTitle = picked?.id === active ? picked.title : null;
  const desktopTitle =
    pickedTitle ??
    searchMatches.find((match) => match.id === active)?.titles[0] ??
    null;
  const desktopFold =
    compact || !activeMeta
      ? null
      : pickedTitle !== null
        ? settingsFoldOfSetting(activeMeta, pickedTitle)
        : (settingsFoldForQuery(activeMeta, query, rowContext)?.fold ?? null);
  // The view Settings opened on (a reload restoring a search) keeps the
  // scroll it saved, so its group only opens again. Any change of section
  // or search after that reveals as usual.
  const openedViewRef = useRef<{ active: SectionId; query: string } | null>({
    active,
    query
  });
  const openedView = openedViewRef.current;
  const restoring =
    openedView !== null &&
    openedView.active === active &&
    openedView.query === query &&
    picked === null;
  useLayoutEffect(() => {
    if (!restoring) openedViewRef.current = null;
    if (compact) return;
    if (!query.trim()) {
      clearFoundSetting(contentRef.current);
      return;
    }
    if (!restoring) scrollRestoreRef.current = null;
    revealSetting(
      contentRef.current,
      { fold: desktopFold, title: desktopTitle, words: query },
      !restoring
    );
  }, [active, compact, desktopFold, desktopTitle, picked, query, restoring]);

  useLayoutEffect(() => {
    const target = compactFocusRef.current;
    if (!target) return;
    compactFocusRef.current = null;
    if (target === 'heading') {
      headingRef.current?.focus({ preventScroll: true });
      return;
    }
    pageRef.current
      ?.querySelector<HTMLElement>(
        `.settings-nav nav button[data-section="${target}"]`
      )
      ?.focus();
  }, [active, compactMode]);

  // Controls' navigation rows, ordered per layout below.
  const controlsScrollWheelRow = (
    <SettingRow
      title="Scroll wheel"
      hint="Auto: a wheel zooms, two fingers pan, pinch zooms."
    >
      <Segmented
        label="Scroll wheel"
        value={settings.viewport.pointerNavigation}
        options={SCROLL_OPTIONS}
        onChange={(pointerNavigation) =>
          patch({
            viewport: { ...settings.viewport, pointerNavigation }
          })
        }
      />
    </SettingRow>
  );
  const controlsMiddleDragRow = (
    <SettingRow title="Middle-button drag" hint="Pan matches desktop CAD.">
      <Segmented
        label="Middle-button drag"
        value={settings.viewport.middleDrag}
        options={MIDDLE_DRAG_OPTIONS}
        onChange={(middleDrag) =>
          patch({
            viewport: { ...settings.viewport, middleDrag }
          })
        }
      />
    </SettingRow>
  );
  const controlsOrbitRow = (
    <SettingRow
      title="Orbit"
      hint="Turntable keeps the model upright."
      details={{
        summary: 'More',
        body: 'Free tumbles over the top and bottom. Turntable stops there.'
      }}
    >
      <Segmented
        label="Orbit"
        value={settings.viewport.orbitMode}
        options={ORBIT_MODE_OPTIONS}
        onChange={(orbitMode) =>
          patch({
            viewport: { ...settings.viewport, orbitMode }
          })
        }
      />
    </SettingRow>
  );
  const controlsZoomToPointerRow = (
    <SettingRow
      title="Zoom toward the pointer"
      hint="Off zooms toward the middle of the view."
    >
      <Toggle
        checked={settings.viewport.zoomToCursor}
        label="Zoom toward the pointer"
        onChange={(zoomToCursor) =>
          patch({
            viewport: { ...settings.viewport, zoomToCursor }
          })
        }
      />
    </SettingRow>
  );
  const controlsTouchHistoryRow = (
    <SettingRow
      title="Undo with two fingers"
      hint="Two-finger tap undoes, three-finger tap redoes."
    >
      <Toggle
        checked={settings.viewport.touchHistoryGestures}
        label="Undo with two fingers"
        onChange={(touchHistoryGestures) =>
          patch({
            viewport: { ...settings.viewport, touchHistoryGestures }
          })
        }
      />
    </SettingRow>
  );
  const controlsPencilRow = (
    <SettingRow
      title="Only Apple Pencil draws"
      hint="In sketches, fingers move the view and Pencil draws."
      details={{
        summary: 'More',
        body: 'Starts once you first use a Pencil. Until then, fingers draw too.'
      }}
    >
      <Toggle
        checked={settings.viewport.pencilDrawsOnly}
        label="Only Apple Pencil draws"
        onChange={(pencilDrawsOnly) =>
          patch({
            viewport: { ...settings.viewport, pencilDrawsOnly }
          })
        }
      />
    </SettingRow>
  );
  const controlsKeyboardGroup = (
    <Group title="Keyboard" note="Pause while you type">
      <KeymapEditor
        overrides={settings.keymap.overrides}
        confirmDestructive={settings.general.confirmDestructiveActions}
        onChange={(overrides) =>
          onChange({ ...settings, keymap: { overrides } })
        }
      />
    </Group>
  );
  // A device habit, like the layout: kept in this browser, never the
  // account. The buttons never grow for words.
  const controlsToolNamesRow = (
    <SettingRow
      title="Tool names"
      hint="Phone and Tablet layouts. This device only."
      details={{
        summary: 'More',
        body: 'On demand shows a name while you hover or hold an icon, and briefly after a tap. Always show keeps every name beside its icon.'
      }}
    >
      <Segmented
        label="Tool names"
        value={toolNamesMode}
        options={TOOL_NAMES_OPTIONS}
        onChange={setToolNamesMode}
      />
    </SettingRow>
  );
  return (
    <div
      ref={pageRef}
      className={`settings-page density-${settings.appearance.density}${
        compactMode ? ` is-compact-${compactMode}` : ''
      }${split ? ' is-split' : ''}`}
      data-reduced-motion={settings.appearance.reducedMotion ? 'true' : 'false'}
      data-shell={compact ? 'compact' : undefined}
    >
      <div className="settings-layout">
        <aside className="settings-nav" aria-label="Settings sections">
          {/* Column first, as the library: the logo heads the column (and
              goes back, as it does from every page). The labelled way out is
              in the head's corner, where Settings was opened from. */}
          <div className="settings-nav-head">
            <button
              ref={brandRef}
              className="brand"
              type="button"
              title={`${backLabel} (Esc)`}
              onClick={close}
            >
              <BrandMark compact />
              OpenZCAD <ChannelTag />
            </button>
          </div>
          <nav
            onKeyDown={(event) => {
              // With a search in the head, the arrows walk its results.
              if (compact || !query.trim()) return;
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll('button')];
              const at = items.indexOf(
                document.activeElement as HTMLButtonElement
              );
              const next = items[at + (event.key === 'ArrowDown' ? 1 : -1)];
              if (next) next.focus();
              else if (event.key === 'ArrowUp') searchRef.current?.focus();
            }}
          >
            {visibleSections.map((section, index) => (
              <Fragment key={section.id}>
                {section.group !== visibleSections[index - 1]?.group &&
                  (section.group ? (
                    <p className="settings-nav-group">{section.group}</p>
                  ) : (
                    <hr className="settings-nav-rule" />
                  ))}
                <button
                  type="button"
                  className={navCurrent === section.id ? 'active' : ''}
                  // Named outright: the label is a span beside a decorative
                  // icon, and a narrow rail once hid it entirely.
                  aria-label={section.label}
                  data-section={compact ? section.id : undefined}
                  aria-current={navCurrent === section.id ? 'page' : undefined}
                  title={section.detail}
                  onClick={() => {
                    if (compact) {
                      openCompactSection(section.id);
                      return;
                    }
                    setPicked(null);
                    setActive(section.id);
                  }}
                >
                  {SECTION_ICONS[section.id]}
                  <span>{SECTION_NAV_LABELS[section.id] ?? section.label}</span>
                  {compact && !split ? (
                    <ChevronRight
                      className="settings-compact-chevron"
                      size={18}
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
                {searchMatches
                  .find((match) => match.id === section.id)
                  ?.titles.map((title) => (
                    <button
                      key={title}
                      type="button"
                      className="settings-nav-match"
                      aria-label={`${title}, ${section.label}`}
                      title={title}
                      onClick={() => {
                        setPicked({ id: section.id, title });
                        setActive(section.id);
                      }}
                    >
                      <span>{title}</span>
                    </button>
                  ))}
              </Fragment>
            ))}
            {visibleSections.length === 0 && (
              <p className="settings-nav-empty" role="status">
                No settings match “{query.trim()}”.
              </p>
            )}
          </nav>
          <div className="settings-nav-status">
            {cloudFunctionsEnabled ? (
              <Database size={13} aria-hidden="true" />
            ) : (
              <CloudOff size={13} aria-hidden="true" />
            )}
            <span>
              <strong>
                {/*
                  Being signed in is not the same as being reachable. This read
                  only `session` and so announced "Cloud profile connected"
                  while the header of the same screen said the profile was
                  unavailable — two claims about one thing, on screen together.
                  Reachability decides first, and a session whose profile
                  could not be loaded is not connected either.
                */}
                {!cloudFunctionsEnabled
                  ? 'Offline mode'
                  : authConfigStatus === 'unavailable'
                    ? 'Cloud unavailable'
                    : accountResolving && !accountState
                      ? 'Checking account…'
                      : session
                        ? accountState
                          ? 'Cloud profile connected'
                          : 'Cloud profile unavailable'
                        : 'Device only'}
              </strong>
              <small>Changes save automatically</small>
            </span>
          </div>
        </aside>

        {/* The head stays put while a long page scrolls under it, as the
            workspace's top bar does. */}
        <header className="settings-head">
          {compactMode === 'section' ? (
            <button
              type="button"
              className="settings-compact-back"
              aria-label="Back to all settings"
              onClick={compactBack}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
          ) : null}
          <h1 ref={headingRef} className="settings-head-title" tabIndex={-1}>
            {compactMode === 'section' ? activeLabel : 'Settings'}
          </h1>
          <span
            ref={messageRef}
            className="settings-save-message"
            data-tone={isRoutineSave(message) ? 'saved' : undefined}
            // Compact shows this line too; while a field's own alert says
            // what went wrong (a refused email code), it is not read again.
            aria-live={
              compact && (loginCodeError ?? loginEmailError) ? 'off' : 'polite'
            }
            // Two lines of the head hold most messages; a longer one (an
            // outage, offline mode) is cut there, and reads whole on hover.
            title={message || undefined}
          >
            {message}
          </span>
          <label className="settings-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              placeholder="Find a setting"
              aria-label="Find a setting"
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={(event) => {
                // Escape clears a search before it closes Settings, as it
                // does in any search field; otherwise the filter outlived
                // the close and greeted the next visit.
                if (event.key === 'Escape' && query) {
                  event.stopPropagation();
                  changeQuery('');
                  return;
                }
                if (!query.trim()) return;
                if (event.key === 'Enter') {
                  // The first result: opened on the phone, and on the
                  // desktop, where it already shows, its control takes focus.
                  // The key is spent here: left to go on, it also pressed the
                  // button that focus had just reached, and a search for
                  // "sign out" signed out.
                  event.preventDefault();
                  const first = compactResults[0];
                  if (first)
                    openCompactSection(
                      first.section.id,
                      first.title ?? undefined
                    );
                  else focusFoundSetting(contentRef.current);
                } else if (event.key === 'ArrowDown' && !compact) {
                  event.preventDefault();
                  pageRef.current
                    ?.querySelector<HTMLElement>('.settings-nav nav button')
                    ?.focus();
                }
              }}
            />
          </label>
          {/* The library's and the workspace's Settings button sits in this
              corner; the way back takes its place. */}
          <div className="corner-slot">
            <button
              className="corner-action settings-close"
              type="button"
              aria-label={`Close settings and go ${backLabel.toLowerCase()}`}
              title={`${backLabel} (Esc)`}
              onClick={close}
            >
              {/* On a phone the label is hidden, and a bare arrow here read
                  as a second Back beside a section's own. */}
              {compact ? (
                <X size={20} aria-hidden="true" />
              ) : (
                <ArrowLeft size={14} aria-hidden="true" />
              )}
              {backLabel}
            </button>
          </div>
        </header>
        <main
          className="settings-content"
          ref={contentRef}
          onScroll={(event: UIEvent<HTMLElement>) => {
            scrollTopRef.current = event.currentTarget.scrollTop;
          }}
        >
          {compactResults.length > 0 ? (
            <ul
              className="settings-compact-results"
              aria-label="Matching settings"
            >
              {compactResults.map((result) => (
                <li key={`${result.section.id}:${result.title ?? ''}`}>
                  <button
                    type="button"
                    className="settings-compact-result"
                    onClick={() =>
                      openCompactSection(
                        result.section.id,
                        result.title ?? undefined
                      )
                    }
                  >
                    <span className="settings-compact-result-title">
                      {result.title ?? result.section.label}
                    </span>
                    {result.title ? (
                      <small className="settings-compact-result-section">
                        {result.section.label}
                      </small>
                    ) : null}
                    <ChevronRight
                      className="settings-compact-chevron"
                      size={18}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {!anyMatch && (
            <p className="settings-empty">
              No settings match “{query.trim()}”. Clear the search to see all.
            </p>
          )}
          {active === 'general' && sectionShown && (
            <Section title="General">
              <Group>
                <SettingRow title="Default units" hint="For new projects.">
                  <Segmented
                    label="Default units"
                    value={settings.general.defaultUnits}
                    options={UNIT_OPTIONS}
                    onChange={(defaultUnits) =>
                      patch({
                        general: { ...settings.general, defaultUnits }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Unitless imports"
                  hint="For STL, OBJ, PLY and DXF files without units."
                >
                  <select
                    value={settings.files.unitlessImportUnits}
                    aria-label="Unitless imports"
                    onChange={(event) =>
                      patch({
                        files: {
                          ...settings.files,
                          unitlessImportUnits: event.target
                            .value as AppSettings['files']['unitlessImportUnits']
                        }
                      })
                    }
                  >
                    <option value="ask">Ask each time</option>
                    <option value="document">Project units</option>
                    <option value="mm">Millimeters</option>
                    <option value="cm">Centimeters</option>
                    <option value="m">Meters</option>
                    <option value="inch">Inches</option>
                  </select>
                </SettingRow>
                <SettingRow
                  title="Export units"
                  hint="STEP, mesh and DXF. GLB is always meters."
                >
                  <select
                    value={settings.files.exportUnits}
                    aria-label="Export units"
                    onChange={(event) =>
                      patch({
                        files: {
                          ...settings.files,
                          exportUnits: event.target
                            .value as AppSettings['files']['exportUnits']
                        }
                      })
                    }
                  >
                    <option value="document">Project units</option>
                    <option value="mm">Millimeters</option>
                    <option value="cm">Centimeters</option>
                    <option value="m">Meters</option>
                    <option value="inch">Inches</option>
                  </select>
                </SettingRow>
                <SettingRow title="Reopen the last project">
                  <Toggle
                    checked={settings.general.reopenLastProject}
                    label="Reopen the last project"
                    onChange={(reopenLastProject) =>
                      patch({
                        general: { ...settings.general, reopenLastProject }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Confirm destructive actions"
                  hint="Ask before emptying trash, resetting or removing data."
                >
                  <Toggle
                    checked={settings.general.confirmDestructiveActions}
                    label="Confirm destructive actions"
                    onChange={(confirmDestructiveActions) =>
                      patch({
                        general: {
                          ...settings.general,
                          confirmDestructiveActions
                        }
                      })
                    }
                  />
                </SettingRow>
              </Group>
            </Section>
          )}

          {active === 'appearance' && sectionShown && (
            <Section title="Appearance">
              <Group>
                <SettingRow title="Theme" hint="System follows your OS.">
                  <Segmented
                    label="Theme"
                    value={settings.appearance.theme}
                    options={THEME_OPTIONS}
                    onChange={(theme) =>
                      patch({ appearance: { ...settings.appearance, theme } })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Interface density"
                  hint="Comfortable adds spacing."
                >
                  <Segmented
                    label="Interface density"
                    value={settings.appearance.density}
                    options={DENSITY_OPTIONS}
                    onChange={(density) =>
                      patch({
                        appearance: { ...settings.appearance, density }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Layout" hint="This device only.">
                  <Segmented
                    label="Layout"
                    value={layoutPreference}
                    options={LAYOUT_OPTIONS}
                    onChange={setLayoutPreference}
                  />
                </SettingRow>
                <SettingRow title="Library card size">
                  <Segmented
                    label="Library card size"
                    value={settings.appearance.libraryCardSize}
                    options={LIBRARY_CARD_SIZE_OPTIONS}
                    onChange={(libraryCardSize) =>
                      patch({
                        appearance: { ...settings.appearance, libraryCardSize }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Reduce motion">
                  <Toggle
                    checked={settings.appearance.reducedMotion}
                    label="Reduce motion"
                    onChange={(reducedMotion) =>
                      patch({
                        appearance: { ...settings.appearance, reducedMotion }
                      })
                    }
                  />
                </SettingRow>
              </Group>
            </Section>
          )}

          {active === 'viewport' && sectionShown && (
            <Section title="Viewport">
              <Group>
                <SettingRow title="Projection">
                  <Segmented
                    label="Default projection"
                    value={settings.viewport.defaultProjection}
                    options={PROJECTION_OPTIONS}
                    onChange={(defaultProjection) =>
                      patch({
                        viewport: { ...settings.viewport, defaultProjection }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Display mode">
                  <Segmented
                    label="Default display mode"
                    value={settings.viewport.displayMode}
                    options={DISPLAY_OPTIONS}
                    onChange={(displayMode) =>
                      patch({
                        viewport: { ...settings.viewport, displayMode }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Tangent edges"
                  hint="Fillet and blend rims in Shaded + edges."
                  details={{
                    summary: 'More',
                    body: 'Hidden tangent edges still show when you hover one.'
                  }}
                >
                  <Segmented
                    label="Tangent edges"
                    value={settings.viewport.tangentEdges}
                    options={TANGENT_EDGE_OPTIONS}
                    onChange={(tangentEdges) =>
                      patch({
                        viewport: { ...settings.viewport, tangentEdges }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Show construction grid">
                  <Toggle
                    checked={settings.viewport.showGrid}
                    label="Show construction grid"
                    onChange={(showGrid) =>
                      patch({
                        viewport: { ...settings.viewport, showGrid }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Field of view"
                  hint="Perspective only."
                  details={{
                    summary: 'More',
                    body: 'The part keeps its size on screen.'
                  }}
                >
                  <NumberSetting
                    min={VIEWPORT_FIELD_OF_VIEW_BOUNDS.min}
                    max={VIEWPORT_FIELD_OF_VIEW_BOUNDS.max}
                    integer
                    unit="°"
                    value={settings.viewport.fieldOfView}
                    label="Perspective field of view"
                    onCommit={(fieldOfView) =>
                      patch({
                        viewport: { ...settings.viewport, fieldOfView }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="X-ray opacity">
                  <NumberSetting
                    min={XRAY_OPACITY_BOUNDS.min}
                    max={XRAY_OPACITY_BOUNDS.max}
                    step={5}
                    integer
                    unit="%"
                    value={settings.viewport.xrayOpacity}
                    label="X-ray face opacity"
                    onCommit={(xrayOpacity) =>
                      patch({
                        viewport: { ...settings.viewport, xrayOpacity }
                      })
                    }
                  />
                </SettingRow>
              </Group>
              <Group>
                <SettingRow
                  title="Current view"
                  hint={
                    workspaceOpen
                      ? 'Apply these defaults to the open project.'
                      : 'Open a project to apply them.'
                  }
                >
                  <button
                    className="secondary"
                    type="button"
                    aria-label="Apply defaults to current view"
                    disabled={!workspaceOpen}
                    onClick={onApplyViewportDefaults}
                  >
                    <Eye size={14} aria-hidden="true" />
                    Apply defaults
                  </button>
                </SettingRow>
              </Group>
            </Section>
          )}

          {active === 'controls' && sectionShown && (
            <Section title="Controls">
              {compact || phone ? (
                // Touch first on a phone (iPhone audit #5): what a finger
                // does leads, and the mouse and trackpad rows follow.
                <>
                  <Group title="Touch">
                    {controlsOrbitRow}
                    {controlsTouchHistoryRow}
                    {pencilAvailable ? controlsPencilRow : null}
                    {controlsToolNamesRow}
                  </Group>
                  <Group title="Mouse and trackpad">
                    {controlsScrollWheelRow}
                    {controlsMiddleDragRow}
                    {controlsZoomToPointerRow}
                  </Group>
                </>
              ) : (
                <Group title="Navigation">
                  {controlsScrollWheelRow}
                  {controlsMiddleDragRow}
                  {controlsOrbitRow}
                  {controlsZoomToPointerRow}
                  {touchAvailable ? controlsTouchHistoryRow : null}
                  {touchAvailable ? controlsPencilRow : null}
                  {controlsToolNamesRow}
                </Group>
              )}
              {/* Every remappable command with its live keys. A key can mean
                  one thing per context (C is Cylinder in the workspace and
                  Circle in a sketch); the editor's groups are those contexts.
                  The overrides follow the account, never a project. */}
              {keyboardFolded ? (
                <MoreGroups title="Keyboard shortcuts">
                  {controlsKeyboardGroup}
                </MoreGroups>
              ) : (
                controlsKeyboardGroup
              )}
              {/* A 3D mouse and the fixed-key reference are for few
                  people, so they fold under one line at the foot. */}
              <MoreGroups title="3D mouse and key reference">
                <Group title="3D mouse" note="Chrome and Edge">
                  <SpaceMouseSettings />
                  <SpaceMousePreferenceRows
                    value={settings.viewport.spaceMouse}
                    onChange={(spaceMouse) =>
                      patch({
                        viewport: { ...settings.viewport, spaceMouse }
                      })
                    }
                  />
                </Group>
                <Group title="SpaceMouse keys">
                  <ControlReferenceGroups
                    groups={[SPACE_MOUSE_KEY_REFERENCE]}
                  />
                </Group>
                <Group title="Fixed keys" note="Can’t be reassigned">
                  <ControlReferenceGroups groups={FIXED_KEYBOARD_GROUPS} />
                </Group>
                <Group title="Mouse & pointer">
                  <ControlReferenceGroups groups={POINTER_CONTROL_GROUPS} />
                </Group>
              </MoreGroups>
            </Section>
          )}

          {active === 'sketching' && sectionShown && (
            <Section title="Sketching">
              <Group title="Grid">
                <SettingRow title="Show sketch grid">
                  <Toggle
                    checked={settings.sketching.gridVisible}
                    label="Show sketch grid"
                    onChange={(gridVisible) =>
                      patch({
                        sketching: { ...settings.sketching, gridVisible }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Snap to sketch grid"
                  hint="Geometry snaps still win."
                >
                  <Toggle
                    checked={settings.sketching.snapEnabled}
                    label="Snap to sketch grid"
                    onChange={(snapEnabled) =>
                      patch({
                        sketching: { ...settings.sketching, snapEnabled }
                      })
                    }
                  />
                </SettingRow>
                {/* Named in the open project's unit: a bare number left the
                    reader to guess whether 0.5 was millimetres or inches. */}
                <SettingRow
                  title="Linear snap"
                  hint={
                    documentUnits
                      ? 'In this project’s units.'
                      : 'In each project’s own units.'
                  }
                >
                  <NumberSetting
                    {...APP_SETTINGS_NUMBER_BOUNDS.linearSnap}
                    step={0.1}
                    unit={documentUnits ? displayLengthName(documentUnits) : ''}
                    value={settings.sketching.linearSnap}
                    label="Linear snap increment"
                    onCommit={(linearSnap) =>
                      patch({
                        sketching: { ...settings.sketching, linearSnap }
                      })
                    }
                  />
                </SettingRow>
              </Group>
              <Group title="Snapping">
                <SettingRow
                  title="Geometry snapping"
                  hint="Endpoints, midpoints, centers, and intersections."
                >
                  <Toggle
                    checked={settings.sketching.geometrySnapEnabled}
                    label="Geometry snapping"
                    onChange={(geometrySnapEnabled) =>
                      patch({
                        sketching: {
                          ...settings.sketching,
                          geometrySnapEnabled
                        }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Snap tolerance">
                  <NumberSetting
                    {...APP_SETTINGS_NUMBER_BOUNDS.snapTolerancePx}
                    unit="px"
                    value={settings.sketching.snapTolerancePx}
                    label="Sketch snap tolerance"
                    onCommit={(snapTolerancePx) =>
                      patch({
                        sketching: { ...settings.sketching, snapTolerancePx }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Automatic inferencing"
                  hint="Horizontal and vertical hints. Hold Shift to skip."
                >
                  <Toggle
                    checked={settings.sketching.inferenceEnabled}
                    label="Automatic inferencing"
                    onChange={(inferenceEnabled) =>
                      patch({
                        sketching: { ...settings.sketching, inferenceEnabled }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Auto-constrain"
                  hint="Add relations as you draw."
                  details={{
                    summary: 'More',
                    body: 'Keeps the relations a drawn entity lands on. Off keeps only joined ends and midpoints.'
                  }}
                >
                  <Toggle
                    checked={settings.sketching.autoConstrain}
                    label="Auto-constrain"
                    onChange={(autoConstrain) =>
                      patch({
                        sketching: { ...settings.sketching, autoConstrain }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Snap hints"
                  hint="Name the snap in text beside its marker."
                >
                  <Toggle
                    checked={settings.sketching.snapHints}
                    label="Snap hints"
                    onChange={(snapHints) =>
                      patch({
                        sketching: { ...settings.sketching, snapHints }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Reference dimension units"
                  hint="Show reference dimensions in another unit."
                  details={{
                    summary: 'More',
                    body: 'Only measured references change. The document and driving dimensions keep their units.'
                  }}
                >
                  <Segmented
                    label="Reference dimension units"
                    value={settings.sketching.referenceDisplayUnit}
                    options={REFERENCE_DISPLAY_UNIT_OPTIONS}
                    onChange={(referenceDisplayUnit) =>
                      patch({
                        sketching: {
                          ...settings.sketching,
                          referenceDisplayUnit
                        }
                      })
                    }
                  />
                </SettingRow>
              </Group>
              <Group title="Relations">
                <SettingRow
                  title="Relation glyphs"
                  hint="Marks on sketch geometry for each relation."
                >
                  <Segmented
                    label="Relation glyphs"
                    value={settings.sketching.relationGlyphs}
                    options={RELATION_GLYPH_OPTIONS}
                    onChange={(relationGlyphs) =>
                      patch({
                        sketching: { ...settings.sketching, relationGlyphs }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow title="Glyph kinds">
                  <RelationGlyphFilter
                    hidden={settings.sketching.hiddenRelationGlyphs}
                    disabled={settings.sketching.relationGlyphs === 'hidden'}
                    onChange={(hiddenRelationGlyphs) =>
                      patch({
                        sketching: {
                          ...settings.sketching,
                          hiddenRelationGlyphs
                        }
                      })
                    }
                  />
                </SettingRow>
              </Group>
            </Section>
          )}

          {active === 'saving' && sectionShown && (
            <Section title="Saving">
              <Group title="This device">
                <SettingRow
                  title="Local autosave"
                  hint={
                    cloudFunctionsEnabled && !session && !cloudPending
                      ? 'Saves stay on this device until sign-in.'
                      : undefined
                  }
                >
                  <Status tone="good">Always on</Status>
                </SettingRow>
              </Group>
              {/* Until the account is known these hold their saved values
                  but stay disabled: a live switch beside a footer that
                  still says "Device only" claimed a sync nothing runs. */}
              {/* Signed out, these are settings for later: they say so
                  rather than read as running (I8). */}
              <Group
                title="Cloud"
                note={
                  cloudPending
                    ? 'Checking account…'
                    : cloudFunctionsEnabled && !session
                      ? 'Applies after sign-in'
                      : undefined
                }
              >
                <SettingRow
                  title="Cloud autosave"
                  hint={`Off: sync only when you save a revision${saveKeyCopy}.`}
                >
                  <Toggle
                    label="Cloud autosave"
                    checked={settings.files.cloudAutosave}
                    disabled={!cloudFunctionsEnabled || cloudPending}
                    onChange={(cloudAutosave) =>
                      onChange({
                        ...settings,
                        files: { ...settings.files, cloudAutosave }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Cloud autosave delay"
                  hint="Quiet time before syncing."
                >
                  <NumberSetting
                    min={CLOUD_AUTOSAVE_DELAY_BOUNDS.min}
                    max={CLOUD_AUTOSAVE_DELAY_BOUNDS.max}
                    integer
                    unit="s"
                    label="Cloud autosave delay in seconds"
                    disabled={
                      !cloudFunctionsEnabled ||
                      cloudPending ||
                      !settings.files.cloudAutosave
                    }
                    value={settings.files.cloudAutosaveDelaySeconds}
                    onCommit={(cloudAutosaveDelaySeconds) =>
                      onChange({
                        ...settings,
                        files: { ...settings.files, cloudAutosaveDelaySeconds }
                      })
                    }
                  />
                </SettingRow>
              </Group>
            </Section>
          )}

          {active === 'assistant' && cloudFunctionsEnabled && sectionShown && (
            <Section title="AI Assistant">
              <AssistantConnectionSettings
                assistant={settings.assistant}
                accountState={accountState}
                sessionUserId={session?.userId}
                encryptedProjectOpen={encryptedProjectOpen}
                onChange={patchAssistant}
              />

              <LiveAgentSessionList
                signedIn={session !== null}
                signInAvailable={signInOffered(
                  authConfig,
                  authConfigStatus,
                  desktopApp || iosApp
                )}
                workspaceOpen={workspaceOpen}
              />

              {assistantPersonalRowsShown(settings.assistant) ? (
                <>
                  <Group title="Model">
                    <SettingRow
                      title="Provider"
                      hint="Changing provider removes the saved token."
                    >
                      <select
                        value={settings.assistant.provider}
                        aria-label="AI provider"
                        onChange={(event) => {
                          const provider = event.target
                            .value as AppSettings['assistant']['provider'];
                          setToken('');
                          patchAssistant({
                            provider,
                            ...providerDefaults(provider)
                          });
                        }}
                      >
                        <option value="openrouter">OpenRouter</option>
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="responses-compatible">
                          Responses-compatible
                        </option>
                      </select>
                    </SettingRow>
                    {assistantEndpointShown(settings.assistant) ? (
                      <SettingRow
                        title="API endpoint"
                        hint="Public HTTPS only. Changing endpoint removes the saved token."
                      >
                        <input
                          className="settings-text-wide"
                          type="url"
                          value={settings.assistant.baseUrl}
                          placeholder="https://models.example.com/v1/responses"
                          aria-label="AI API endpoint"
                          onChange={(event) => {
                            setToken('');
                            patchAssistant({ baseUrl: event.target.value });
                          }}
                        />
                      </SettingRow>
                    ) : null}
                    <SettingRow title="Model" hint="The provider’s exact id.">
                      <input
                        className="settings-text-wide mono"
                        value={settings.assistant.model}
                        aria-label="AI model"
                        onChange={(event) => {
                          const model = event.target.value;
                          patchAssistant({
                            model,
                            ...(settings.assistant.provider === 'anthropic' &&
                            settings.assistant.reasoningEffort === 'off' &&
                            !anthropicThinkingOffType(model)
                              ? { reasoningEffort: 'provider-default' as const }
                              : {})
                          });
                        }}
                      />
                    </SettingRow>
                    <SettingRow
                      title="Reasoning level"
                      hint={
                        settings.assistant.provider === 'anthropic' &&
                        !anthropicThinkingOffType(settings.assistant.model)
                          ? 'Off isn’t available for this model.'
                          : 'Higher plans better, costs more.'
                      }
                    >
                      <select
                        value={settings.assistant.reasoningEffort}
                        aria-label="AI reasoning level"
                        onChange={(event) =>
                          patchAssistant({
                            reasoningEffort: event.target
                              .value as AppSettings['assistant']['reasoningEffort']
                          })
                        }
                      >
                        <option value="provider-default">
                          Provider default
                        </option>
                        <option
                          value="off"
                          disabled={
                            settings.assistant.provider === 'anthropic' &&
                            !anthropicThinkingOffType(settings.assistant.model)
                          }
                        >
                          Off
                        </option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                        <option value="xhigh">Extra high</option>
                      </select>
                    </SettingRow>
                  </Group>

                  <Group title="Token">
                    {!session && authConfigStatus === 'unavailable' ? (
                      // The same words and action Account shows: its Sign in
                      // led to a page that offered only Retry (I86).
                      <Notice
                        action={
                          <button
                            className="secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => void onRefreshAuthConfig()}
                          >
                            <RefreshCcw size={13} aria-hidden="true" />
                            Retry
                          </button>
                        }
                      >
                        Sign-in could not be reached, so a personal token can’t
                        be stored right now.
                      </Notice>
                    ) : !session ? (
                      <Notice
                        action={
                          <button
                            className="secondary"
                            type="button"
                            onClick={() => setActive('account')}
                          >
                            <LogIn size={14} aria-hidden="true" />
                            Sign in
                          </button>
                        }
                      >
                        Sign in to store a personal token.
                      </Notice>
                    ) : credential && !credential.storageAvailable ? (
                      <Notice>
                        Personal token storage isn’t available on this server
                        yet.
                      </Notice>
                    ) : null}
                    <SettingRow
                      title="Personal API token"
                      hint={
                        credential?.stored
                          ? `Saved as ${credential.hint}. Encrypted; it can’t be shown again.`
                          : 'Encrypted on the server, never kept in the browser.'
                      }
                    >
                      <form
                        className="settings-token-control"
                        onSubmit={(event) => {
                          event.preventDefault();
                          onSaveCredential(token.trim());
                          setToken('');
                        }}
                      >
                        <input
                          type={showToken ? 'text' : 'password'}
                          value={token}
                          disabled={!session}
                          autoComplete="off"
                          placeholder={
                            credential?.stored ? credential.hint : 'API token'
                          }
                          aria-label="Personal API token"
                          onChange={(event) => setToken(event.target.value)}
                        />
                        {/* The label carries the state, as Show/Hide personal
                            info does; the icon and tooltip follow it so sighted
                            users see the state too. */}
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={showToken ? 'Hide token' : 'Show token'}
                          title={showToken ? 'Hide token' : 'Show token'}
                          onClick={() => setShowToken((current) => !current)}
                        >
                          {showToken ? (
                            <EyeOff size={14} aria-hidden="true" />
                          ) : (
                            <Eye size={14} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          className="secondary"
                          type="submit"
                          disabled={
                            busy ||
                            !session ||
                            token.trim().length < 8 ||
                            !credential?.storageAvailable
                          }
                        >
                          Save token
                        </button>
                      </form>
                    </SettingRow>
                    <SettingRow
                      title="Connection"
                      hint={
                        <Status
                          tone={
                            assistantStatusPending
                              ? undefined
                              : effective?.configured && credentialValidated
                                ? 'good'
                                : 'warning'
                          }
                        >
                          {!session
                            ? 'Sign in to use a personal credential'
                            : assistantStatusPending
                              ? 'Checking…'
                              : effective?.configured
                                ? `${credentialValidated ? 'Validated' : 'Configured'} · ${effective.model} · ${effective.reasoningEffort}${credentialValidated ? '' : ' · run Test connection'}`
                                : 'Personal assistant is not ready'}
                        </Status>
                      }
                    >
                      <span className="settings-button-row">
                        <button
                          className="secondary"
                          type="button"
                          disabled={busy || !session || !credential?.stored}
                          onClick={onTestAssistant}
                        >
                          <Bot size={14} aria-hidden="true" />
                          Test connection
                        </button>
                        <button
                          className="danger-ghost"
                          type="button"
                          disabled={busy || !session || !credential?.stored}
                          onClick={onDeleteCredential}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          Remove token
                        </button>
                      </span>
                    </SettingRow>
                  </Group>

                  <Group title="Instructions">
                    <label className="settings-long-field">
                      <strong>CAD assistant preferences</strong>
                      <small>
                        Manufacturing context and typical clearances. Can’t
                        override review rules.
                      </small>
                      <textarea
                        rows={4}
                        maxLength={4000}
                        value={settings.assistant.customInstructions}
                        onChange={(event) =>
                          patchAssistant({
                            customInstructions: event.target.value
                          })
                        }
                      />
                    </label>
                  </Group>
                  <MoreGroups title="Limits">
                    <Group>
                      <SettingRow
                        title="Output budget"
                        hint="Shared by reasoning and the proposal."
                      >
                        <NumberSetting
                          {...APP_SETTINGS_NUMBER_BOUNDS.maxOutputTokens}
                          step={1000}
                          integer
                          value={settings.assistant.maxOutputTokens}
                          label="Output budget (tokens)"
                          onCommit={(maxOutputTokens) =>
                            patchAssistant({ maxOutputTokens })
                          }
                        />
                      </SettingRow>
                      <SettingRow title="Request timeout">
                        <NumberSetting
                          min={APP_SETTINGS_NUMBER_BOUNDS.timeoutMs.min / 1000}
                          max={APP_SETTINGS_NUMBER_BOUNDS.timeoutMs.max / 1000}
                          unit="s"
                          value={settings.assistant.timeoutMs / 1000}
                          label="Request timeout (seconds)"
                          onCommit={(seconds) =>
                            patchAssistant({ timeoutMs: seconds * 1000 })
                          }
                        />
                      </SettingRow>
                    </Group>
                  </MoreGroups>
                </>
              ) : null}

              <div className="settings-footnote">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>
                  Raw STEP files and meshes are never sent.
                  {/* The built-in assistant's data card says this itself. */}
                  {assistantPersonalRowsShown(settings.assistant) ? (
                    <MoreText summary="What is sent">
                      The assistant receives feature history, model summaries,
                      your selection, and attachments you choose to send.
                    </MoreText>
                  ) : null}
                </span>
              </div>
            </Section>
          )}

          {active === 'account' && sectionShown && (
            <Section title="Account">
              {cloudFunctionsEnabled && projectInvitationPending ? (
                <Group>
                  <Notice
                    tone="info"
                    role={projectInvitationError ? 'alert' : 'status'}
                    action={
                      <button
                        className="secondary"
                        type="button"
                        disabled={busy}
                        onClick={onDismissProjectInvitation}
                      >
                        Not now
                      </button>
                    }
                  >
                    {projectInvitationError ??
                      'Invitation ready. Sign in with the invited email to open it.'}
                    {projectInvitationError && session
                      ? ' Sign out below to try a different email address.'
                      : ''}
                  </Notice>
                </Group>
              ) : null}
              <Group>
                {cloudFunctionsEnabled ? null : (
                  <Notice>Cloud features are off on this device.</Notice>
                )}
                <SettingRow
                  title="Cloud features"
                  hint="Sign-in, sync, sharing, and AI. Local modeling works either way."
                >
                  <Toggle
                    checked={cloudFunctionsEnabled}
                    label="Cloud features"
                    onChange={onCloudFunctionsEnabledChange}
                  />
                </SettingRow>
              </Group>
              {cloudFunctionsEnabled ? (
                <>
                  {/* Where preferences live, said beside the heading: the
                      nav footer that also says it is hidden on a phone's
                      pushed page, and a profile still waiting for its first
                      save is not yet synced. */}
                  <Group
                    title="Profile"
                    note={
                      cloudPending
                        ? undefined
                        : session
                          ? accountState
                            ? preferencesNote(accountState, preferencesSave)
                            : undefined
                          : 'Preferences stay on this device'
                    }
                  >
                    {session ? (
                      <>
                        <SettingRow
                          title={
                            <PrivateText
                              value={session.displayName}
                              visible={personalInfoVisible}
                              onChange={setPersonalInfoVisible}
                            />
                          }
                          hint={
                            <PrivateText
                              value={session.email ?? session.userId}
                              visible={personalInfoVisible}
                              onChange={setPersonalInfoVisible}
                            />
                          }
                        >
                          <button
                            className="secondary"
                            type="button"
                            disabled={busy || signOutBusy}
                            onClick={() => void signOut()}
                          >
                            <LogOut size={14} aria-hidden="true" />
                            Sign out
                          </button>
                        </SettingRow>
                        {signOutError ? (
                          <Notice tone="warning" role="alert">
                            {signOutError}
                          </Notice>
                        ) : null}
                        {signOutChoice ? (
                          <Notice
                            tone="info"
                            role="alert"
                            action={
                              <span className="settings-button-row">
                                <button
                                  className="primary"
                                  type="button"
                                  disabled={busy || signOutBusy}
                                  onClick={() => void finishSignOut(true)}
                                >
                                  Keep unlocked
                                </button>
                                <button
                                  className="secondary"
                                  type="button"
                                  disabled={busy || signOutBusy}
                                  onClick={() => void finishSignOut(false)}
                                >
                                  Remove device keys
                                </button>
                                <button
                                  className="secondary"
                                  type="button"
                                  disabled={busy || signOutBusy}
                                  onClick={() => {
                                    setSignOutChoiceUserId(null);
                                    setSignOutError(null);
                                  }}
                                >
                                  Cancel
                                </button>
                              </span>
                            }
                          >
                            Keep this device unlocked for your next sign-in?
                            Removing its keys means approving it again or
                            entering your recovery key.
                            <MoreText summary="Details">
                              Projects already saved on this device stay on it
                              and can still be opened here. Removing the keys
                              doesn’t delete them; delete a project to remove
                              its copy. This device stays in your device list
                              until another device removes it.
                            </MoreText>
                          </Notice>
                        ) : null}
                        <SettingRow
                          title="Membership"
                          hint={
                            session.entitlements
                              ? `${countLabel(session.entitlements.projectLimit, 'cloud project', 'cloud projects')} · ${formatBytes(session.entitlements.storageLimitBytes ?? session.entitlements.projectStorageLimitBytes)} storage · ${
                                  session.entitlements.ai.monthlyCredits !==
                                  undefined
                                    ? `${session.entitlements.ai.monthlyCredits.toLocaleString()} AI credits a month`
                                    : // An older server names its burst window instead.
                                      `${session.entitlements.ai.requestLimit.toLocaleString()} hosted AI requests per ${(session.entitlements.ai.windowSeconds / 60).toLocaleString()} minutes`
                                }`
                              : 'Limits appear after your account reconnects.'
                          }
                          details={
                            session.entitlements
                              ? {
                                  summary: 'AI limits',
                                  body: `${session.entitlements.ai.monthlyCredits !== undefined ? `A message costs 1 credit, or 3 with drawings attached; credits reset on the 1st of each month (UTC). ${session.entitlements.ai.requestLimit.toLocaleString()} requests per ${(session.entitlements.ai.windowSeconds / 60).toLocaleString()} minutes · ` : ''}${session.entitlements.ai.costLimitUnits} weighted AI units per window · ${session.entitlements.ai.concurrencyLimit} concurrent requests. Hosted AI is subject to service availability and deployment budgets.`
                                }
                              : undefined
                          }
                        >
                          <Status
                            tone={
                              session.entitlements?.tier === 'premium'
                                ? 'good'
                                : undefined
                            }
                          >
                            {session.entitlements?.tier === 'premium'
                              ? 'Premium'
                              : 'Free'}
                          </Status>
                        </SettingRow>
                        {desktopAuthorizationAttempt ? (
                          <Notice
                            tone={
                              desktopAuthorizationApproved ? 'success' : 'info'
                            }
                            action={
                              desktopAuthorizationApproved ? null : desktopAuthorizationOneTap ? (
                                <span className="settings-button-row">
                                  <button
                                    className="primary"
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void onApproveDesktopLogin().catch(
                                        () => undefined
                                      )
                                    }
                                  >
                                    <LogIn size={14} aria-hidden="true" />
                                    Connect this app
                                  </button>
                                </span>
                              ) : (
                                <span className="settings-button-row">
                                  <label className="settings-field-inline">
                                    <span>App code</span>
                                    <input
                                      type="text"
                                      value={desktopAuthorizationCode}
                                      inputMode="text"
                                      autoComplete="one-time-code"
                                      maxLength={11}
                                      placeholder="ABCD1234"
                                      onChange={(event) =>
                                        onDesktopAuthorizationCodeChange(
                                          event.currentTarget.value.toUpperCase()
                                        )
                                      }
                                    />
                                  </label>
                                  <button
                                    className="primary"
                                    type="button"
                                    disabled={
                                      busy ||
                                      desktopAuthorizationCode.trim().length < 8
                                    }
                                    onClick={() =>
                                      void onApproveDesktopLogin().catch(
                                        () => undefined
                                      )
                                    }
                                  >
                                    <LogIn size={14} aria-hidden="true" />
                                    Continue in OpenZCAD
                                  </button>
                                </span>
                              )
                            }
                          >
                            {desktopAuthorizationApproved
                              ? desktopAuthorizationOneTap
                                ? 'Connected. Returning to the OpenZCAD app…'
                                : 'The OpenZCAD app is connected. You can return to it.'
                              : desktopAuthorizationOneTap
                                ? `Connect the OpenZCAD app on this iPhone or iPad to ${session.email ?? 'your account'}.`
                                : 'Enter the 8-character code shown in the OpenZCAD app before connecting this cloud profile.'}
                          </Notice>
                        ) : null}
                      </>
                    ) : restoringSignedIn ? (
                      <RestoringProfileRows />
                    ) : awaitingSession ? (
                      <Notice tone="neutral">Checking your account…</Notice>
                    ) : authConfigStatus === 'loading' ? (
                      <Notice tone="neutral">
                        Checking whether sign-in is available…
                      </Notice>
                    ) : authConfigStatus === 'unavailable' ? (
                      <Notice
                        role="alert"
                        action={
                          <button
                            className="secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => void onRefreshAuthConfig()}
                          >
                            <RefreshCcw size={13} aria-hidden="true" />
                            Retry
                          </button>
                        }
                      >
                        Cloud unavailable: sign-in could not be reached.
                        Projects keep saving on this device.
                      </Notice>
                    ) : desktopApp ? (
                      authConfig?.desktopAuthEnabled ? (
                        <div className="settings-auth-form">
                          <span>
                            <strong>
                              {iosApp
                                ? 'Sign in with your email'
                                : 'Sign in with your browser'}
                            </strong>
                            <small>
                              {iosApp
                                ? 'We email you a code, then you tap Connect this app.'
                                : 'Sign in with an email code in your browser.'}
                            </small>
                            <MoreText>
                              {iosApp
                                ? 'The code is entered on a private sign-in page. This device keeps only a rotating sign-in credential, in its Keychain.'
                                : 'The security check and email code stay in your browser. macOS stores only the rotating refresh credential in Keychain.'}
                            </MoreText>
                          </span>
                          <div className="settings-auth-controls">
                            <button
                              className="primary"
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void onStartDesktopLogin().catch(
                                  () => undefined
                                )
                              }
                            >
                              <LogIn size={14} aria-hidden="true" />
                              {iosApp ? 'Sign in' : 'Continue in browser'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <Notice>
                          {iosApp
                            ? 'App sign-in isn’t available on this server yet.'
                            : 'Desktop sign-in isn’t available on this server yet.'}
                        </Notice>
                      )
                    ) : authConfig?.emailCodeEnabled &&
                      authConfig.turnstileSiteKey ? (
                      loginChallengeId ? (
                        <form
                          className="settings-auth-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            setLoginCodeError(null);
                            void onVerifyLoginCode(
                              loginChallengeId,
                              loginCode.trim()
                            ).catch((error: unknown) => {
                              setLoginCodeError(
                                describeFailure(error, {
                                  fallback:
                                    'That code did not work. Check it and try again.'
                                }).message
                              );
                              // A wrong code is cleared for the next try
                              // rather than left to be edited (I81).
                              setLoginCode('');
                              loginCodeRef.current?.focus();
                            });
                          }}
                        >
                          <span>
                            <strong>Enter the email code</strong>
                            <small>
                              Sent to{' '}
                              <PrivateText
                                value={loginEmail}
                                visible={personalInfoVisible}
                                onChange={setPersonalInfoVisible}
                              />
                              . It expires in 10 minutes.
                            </small>
                          </span>
                          <div className="settings-auth-controls">
                            <input
                              className="mono"
                              value={loginCode}
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              pattern="[0-9]{6}"
                              aria-label="Email sign-in code"
                              ref={loginCodeRef}
                              aria-invalid={loginCodeError ? true : undefined}
                              aria-describedby={
                                loginCodeError
                                  ? 'settings-login-code-error'
                                  : undefined
                              }
                              // Digits looked already typed (design review I81).
                              placeholder="6-digit code"
                              // No maxLength: it cuts a pasted " 730418" before
                              // the digit filter runs and drops the last digit.
                              onChange={(event) => {
                                setLoginCodeError(null);
                                setLoginCode(
                                  event.target.value
                                    .replace(/\D/g, '')
                                    .slice(0, 6)
                                );
                              }}
                            />
                            {loginCodeError ? (
                              <small
                                id="settings-login-code-error"
                                className="settings-field-error"
                                role="alert"
                              >
                                {loginCodeError}
                              </small>
                            ) : null}
                            {/* Sign in is the step's one action, drawn as
                              wide as the field like Email me a code; the
                              way back and the resend are quiet links. */}
                            <button
                              className="primary"
                              type="submit"
                              disabled={busy || loginCode.length !== 6}
                            >
                              <LogIn size={14} aria-hidden="true" />
                              Sign in
                            </button>
                            <span className="settings-auth-links">
                              <button
                                className="settings-auth-link"
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setLoginChallengeId(null);
                                  setLoginCode('');
                                  setLoginCodeError(null);
                                }}
                              >
                                Use another email
                              </button>
                              <button
                                className="settings-auth-link"
                                type="button"
                                aria-expanded={resendOpen}
                                aria-controls="settings-auth-resend"
                                onClick={() => setResendOpen((open) => !open)}
                              >
                                Didn’t get the code?
                              </button>
                            </span>
                            {/* Resend (design review I81): the email form's
                              security check, then a new code to the same
                              address, after a short wait. */}
                            {resendOpen ? (
                              <div
                                className="settings-auth-resend"
                                id="settings-auth-resend"
                              >
                                {qaTurnstileBypass ? (
                                  <small role="status">
                                    QA security check enabled for this browser.
                                  </small>
                                ) : (
                                  <TurnstileWidget
                                    siteKey={authConfig.turnstileSiteKey}
                                    resetSignal={turnstileReset}
                                    onToken={setTurnstileToken}
                                  />
                                )}
                                <button
                                  className="secondary"
                                  type="button"
                                  disabled={
                                    busy || !resendReady || !loginSecurityToken
                                  }
                                  onClick={() => {
                                    void onRequestLoginCode(
                                      loginEmail.trim(),
                                      loginSecurityToken
                                    )
                                      .then((response) => {
                                        setLoginCode('');
                                        setLoginChallengeId(
                                          response.challengeId
                                        );
                                      })
                                      .catch((error: unknown) => {
                                        setLoginCodeError(
                                          codeNotSentMessage(error)
                                        );
                                        if (qaTurnstileBypass)
                                          setQaBypassRefused(true);
                                      })
                                      .finally(() => {
                                        setTurnstileToken('');
                                        setTurnstileReset((value) => value + 1);
                                      });
                                  }}
                                >
                                  <Mail size={14} aria-hidden="true" />
                                  {resendReady
                                    ? 'Send a new code'
                                    : 'Send a new code (in a moment)'}
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </form>
                      ) : (
                        <form
                          className="settings-auth-form"
                          onSubmit={(event) => {
                            event.preventDefault();
                            setLoginEmailError(null);
                            void onRequestLoginCode(
                              loginEmail.trim(),
                              loginSecurityToken
                            )
                              .then((response) =>
                                setLoginChallengeId(response.challengeId)
                              )
                              .catch((error: unknown) => {
                                setLoginEmailError(codeNotSentMessage(error));
                                if (qaTurnstileBypass) setQaBypassRefused(true);
                              })
                              .finally(() => {
                                setTurnstileToken('');
                                setTurnstileReset((value) => value + 1);
                              });
                          }}
                        >
                          <span>
                            <strong>Email sign-in</strong>
                            <small>
                              No password. We email you a code.{' '}
                              <ExternalAnchor
                                className="settings-auth-policy"
                                href={privacyPolicyHref()}
                              >
                                Privacy policy
                              </ExternalAnchor>
                            </small>
                          </span>
                          <div className="settings-auth-controls">
                            <label>
                              <span>Email</span>
                              {/* Never masked: the screenshot mask turned this
                                into a password field, which hid the address
                                being typed and kept password managers from
                                filling it. "username" is the token they fill
                                a saved login's address into. */}
                              <input
                                ref={setLoginEmailField}
                                type="email"
                                name="email"
                                aria-invalid={
                                  loginEmailError ? true : undefined
                                }
                                aria-describedby={
                                  loginEmailError
                                    ? 'settings-login-email-error'
                                    : undefined
                                }
                                value={loginEmail}
                                autoComplete="username"
                                autoCapitalize="none"
                                spellCheck={false}
                                aria-label="Email address"
                                placeholder="you@example.com"
                                onChange={(event) => {
                                  setLoginEmailError(null);
                                  setLoginEmail(event.target.value);
                                }}
                              />
                            </label>
                            {loginEmailError ? (
                              <small
                                id="settings-login-email-error"
                                className="settings-field-error has-glyph"
                                role="alert"
                              >
                                <TriangleAlert size={13} aria-hidden="true" />
                                {loginEmailError}
                              </small>
                            ) : null}
                            {qaTurnstileBypass ? (
                              <small role="status">
                                QA security check enabled for this browser.
                              </small>
                            ) : (
                              <TurnstileWidget
                                siteKey={authConfig.turnstileSiteKey}
                                resetSignal={turnstileReset}
                                onToken={setTurnstileToken}
                              />
                            )}
                            <button
                              className="primary"
                              type="submit"
                              disabled={
                                busy ||
                                !loginEmail.trim() ||
                                !loginSecurityToken
                              }
                            >
                              <Mail size={14} aria-hidden="true" />
                              Email me a code
                            </button>
                          </div>
                        </form>
                      )
                    ) : (
                      <Notice>
                        Email sign-in isn’t available on this server yet.
                      </Notice>
                    )}
                  </Group>
                  <Group title="Sharing">
                    <SettingRow
                      title="Project sharing"
                      hint="Invitations and live collaboration."
                    >
                      <Toggle
                        checked={settings.collaboration.enabled}
                        label="Project sharing"
                        onChange={(enabled) => patchCollaboration({ enabled })}
                      />
                    </SettingRow>
                  </Group>
                  {/* Usage belongs to a signed-in profile; signed out there
                      is nothing to measure, so the group would be two dashes. */}
                  {session || restoringSignedIn ? (
                    <Group title="Storage">
                      <SettingRow
                        title="Storage"
                        hint={storageHint(storageUsage)}
                        details={
                          (storageUsage?.trashedProjectCount ?? 0) > 0
                            ? {
                                summary: 'Trash counts toward storage',
                                body: 'Projects in the trash are still stored, so they count until they are deleted.'
                              }
                            : undefined
                        }
                      >
                        {storageUsage && storageLimit ? (
                          <span className="settings-meter-figure">
                            <Meter
                              used={storedBytes(storageUsage)}
                              limit={storageLimit}
                              label="Storage used"
                              valueText={allowanceFigure(
                                storedBytes(storageUsage),
                                storageLimit
                              )}
                            />
                            <span>
                              {allowanceFigure(
                                storedBytes(storageUsage),
                                storageLimit
                              )}
                            </span>
                          </span>
                        ) : (
                          <Status>
                            {storageUsage
                              ? formatBytes(storedBytes(storageUsage))
                              : '—'}
                          </Status>
                        )}
                      </SettingRow>
                    </Group>
                  ) : null}
                </>
              ) : null}
            </Section>
          )}

          {active === 'encryption' &&
            sectionShown &&
            encryptionAvailable !== false &&
            (Boolean(session) || awaitingSession) && (
              <Section title="Encryption">
                {/* One wait, from the server's answer to the last card. */}
                <RevealTogether
                  placeholder={
                    <SectionPlaceholder
                      label="Loading encryption keys…"
                      rows={[1, 3, 3]}
                    />
                  }
                >
                  <ErrorBoundary label="Encryption settings">
                    {session && encryptionAvailable ? (
                      <Suspense fallback={<RevealHold />}>
                        <EncryptionSettings userId={session.userId} />
                      </Suspense>
                    ) : (
                      <RevealHold />
                    )}
                  </ErrorBoundary>
                  <div className="settings-footnote">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>
                      Beta. Encrypted cloud projects can be read only on your
                      devices.
                    </span>
                  </div>
                </RevealTogether>
              </Section>
            )}

          {active === 'privacy' && sectionShown && (
            <Section title="Privacy & data">
              <Group title="Analytics">
                <AnalyticsConsent />
                {session && !desktopApp ? (
                  <CloudStatisticsConsent
                    key={session.userId}
                    accountKey={session.userId}
                    cloudEnabled={cloudFunctionsEnabled}
                    answerRef={statisticsAnswerRef}
                  />
                ) : null}
                <SettingRow
                  title="Privacy policy"
                  hint="What the hosted service collects and shares."
                >
                  <ExternalAnchor
                    className="secondary"
                    href={privacyPolicyHref()}
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    Read the policy
                  </ExternalAnchor>
                </SettingRow>
              </Group>
              <Group title="Your data">
                <DataDownload
                  settings={settings}
                  session={session}
                  cloudFunctionsEnabled={cloudFunctionsEnabled}
                  busy={busy}
                />
                <SettingRow
                  title="Local project data"
                  hint={
                    // The app's own words for where its records live: Saving
                    // and Activity log say the same (iPhone audit #8).
                    `Stays ${hostWords().place} until you empty Trash.`
                  }
                  details={
                    session
                      ? {
                          summary: 'More',
                          body: 'Cloud deletion never touches it.'
                        }
                      : undefined
                  }
                >
                  <Status>This device</Status>
                </SettingRow>
                {session ? null : (
                  <SettingRow
                    title="Cloud data"
                    hint="Sign in to download or delete cloud data."
                  />
                )}
              </Group>
              {session ? (
                <CloudDeletion
                  health={health}
                  busy={busy}
                  onDelete={setDeletionScope}
                />
              ) : null}
            </Section>
          )}

          {active === 'activity' && sectionShown && (
            <ActivityLogSettings
              confirmDestructive={settings.general.confirmDestructiveActions}
            />
          )}

          {active === 'advanced' && sectionShown && (
            <Section title="Advanced">
              <Group title="Editing">
                <SettingRow
                  title="Direct manipulation"
                  hint="Drag a face's handle to edit it."
                  details={{
                    summary: 'More',
                    body: 'Click a face and drag its handle. Off restores the earlier editing flow.'
                  }}
                >
                  <Toggle
                    checked={settings.experiments.directManipulation}
                    label="Direct manipulation"
                    onChange={(directManipulation) =>
                      patch({
                        experiments: {
                          ...settings.experiments,
                          directManipulation
                        }
                      })
                    }
                  />
                </SettingRow>
              </Group>
              <Group title="Files">
                <SettingRow
                  title="STEP protocol"
                  hint="Both keep exact geometry, names and colors."
                >
                  <select
                    value={settings.files.stepProtocol}
                    aria-label="STEP protocol"
                    onChange={(event) =>
                      patch({
                        files: {
                          ...settings.files,
                          stepProtocol: event.target
                            .value as AppSettings['files']['stepProtocol']
                        }
                      })
                    }
                  >
                    <option value="ap214">AP214 (automotive design)</option>
                    <option value="ap242">
                      AP242 (model-based 3D engineering)
                    </option>
                  </select>
                </SettingRow>
              </Group>
              {onRegenerateThumbnails && (
                <Group title="Library">
                  <SettingRow
                    title="Regenerate project thumbnails"
                    hint={
                      // Announced as it changes: progress, then the result.
                      <span role="status">
                        {thumbnailRegeneration
                          ? `Redrawing ${thumbnailRegeneration.done} of ${thumbnailRegeneration.total}…`
                          : workspaceOpen
                            ? 'Go back to your projects to run it.'
                            : thumbnailRegenerationNote ||
                              'Redraws every project card from its model.'}
                      </span>
                    }
                    details={{
                      summary: 'More',
                      body: 'One project at a time; large projects can take a while.'
                    }}
                  >
                    <button
                      className="secondary"
                      type="button"
                      disabled={workspaceOpen || thumbnailRegeneration !== null}
                      aria-busy={thumbnailRegeneration !== null}
                      onClick={onRegenerateThumbnails}
                    >
                      <ImageUp size={14} aria-hidden="true" />
                      {thumbnailRegeneration ? 'Redrawing…' : 'Regenerate'}
                    </button>
                  </SettingRow>
                </Group>
              )}
              <Group title="Diagnostics">
                <SettingRow
                  title="Frame rate overlay"
                  hint="A movable panel with frame rate and draw load."
                  details={{
                    summary: 'More',
                    body: 'Shows FPS over time, 1% and 0.1% lows, frame times and draw load over the viewport.'
                  }}
                >
                  <Toggle
                    checked={settings.experiments.frameRateOverlay}
                    label="Frame rate overlay"
                    onChange={(frameRateOverlay) =>
                      patch({
                        experiments: {
                          ...settings.experiments,
                          frameRateOverlay
                        }
                      })
                    }
                  />
                </SettingRow>
                <SettingRow
                  title="Export diagnostics"
                  hint={
                    workspaceOpen
                      ? 'Sanitized feature history for a problem report.'
                      : 'Open a project to export a sanitized snapshot.'
                  }
                >
                  <button
                    className="secondary"
                    type="button"
                    disabled={!workspaceOpen}
                    onClick={onExportDiagnostics}
                  >
                    <Download size={14} aria-hidden="true" />
                    Export diagnostics
                  </button>
                </SettingRow>
                <SettingRow
                  title="Export interaction log"
                  hint="Direct-edit attempts and refusals on this device."
                  details={{
                    summary: 'More',
                    body: 'The log stays on this device unless you export it.'
                  }}
                >
                  <button
                    className="secondary"
                    type="button"
                    onClick={onExportInteractionLog}
                  >
                    <Download size={14} aria-hidden="true" />
                    Export interaction log
                  </button>
                </SettingRow>
              </Group>
              {/* The two versions a defect report needs; the rest of the
                  build's details live in About OpenZCAD. */}
              <Group title="About this build">
                <SettingRow
                  title="About OpenZCAD"
                  hint={
                    // No Plans in the iPhone and iPad app (lib/storePolicy).
                    presentsPlans()
                      ? 'Plans, source code, and what OpenZCAD is.'
                      : 'What OpenZCAD is, and its source code.'
                  }
                >
                  <button
                    className="secondary"
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setAboutOpen(true)}
                  >
                    <Info size={14} aria-hidden="true" />
                    About
                  </button>
                </SettingRow>
                <SettingRow compact title="App version">
                  <Status title={appBuildDetail(APP_BUILD)}>
                    {appBuildLabel(APP_BUILD)}
                  </Status>
                </SettingRow>
                <SettingRow compact title="Kernel version">
                  <Status title={kernelBuildDetail(KERNEL_BUILD)}>
                    {kernelBuildLabel(KERNEL_BUILD)}
                  </Status>
                </SettingRow>
              </Group>
              <Group title="Reset">
                <SettingRow
                  title="Reset application settings"
                  hint="Restore defaults on this device. Projects are kept."
                >
                  <button
                    className="danger-ghost"
                    type="button"
                    onClick={onReset}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Reset settings
                  </button>
                </SettingRow>
              </Group>
            </Section>
          )}
        </main>
      </div>
      {deletionScope ? (
        <CloudDataDeletionDialog
          scope={deletionScope}
          onConfirm={async (scope, confirmation, acknowledged) => {
            await onDeleteCloudData(scope, confirmation, acknowledged);
            setDeletionScope(null);
          }}
          onClose={() => setDeletionScope(null)}
          onDownloadFirst={() => {
            setDeletionScope(null);
            // To the control that keeps a copy (design review I84).
            requestAnimationFrame(() => {
              const download = document.querySelector<HTMLElement>(
                '[data-download-all-data]'
              );
              download?.scrollIntoView({ block: 'center' });
              download?.focus();
            });
          }}
        />
      ) : null}
      {aboutOpen && (
        <Suspense fallback={null}>
          <AboutDialog onClose={() => setAboutOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
