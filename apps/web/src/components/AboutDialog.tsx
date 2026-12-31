import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Cloud,
  Code,
  EyeOff,
  Globe,
  History,
  HardDrive,
  KeyRound,
  LockKeyhole,
  MousePointer2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Users,
  X
} from 'lucide-react';
import { useModalFocus } from '../lib/useModalFocus';
import { PLANS_PRIVATE_AI_NOTE, planRows } from '../lib/planAllowances';
import { privacyPolicyHref } from '../lib/privacyPolicy';
import { APP_BUILD, appBuildDetail } from '../lib/appBuild';
import { shortCommit } from '../lib/kernelBuild';
import { isDesktopApp } from '../lib/desktopBridge';
import { isIosShell } from '../lib/nativeShell';
import { presentsPlans } from '../lib/storePolicy';
import { BrandMark } from './BrandMark';
import { ExternalAnchor } from './ExternalAnchor';
import { MoreText } from './MoreText';

export const SOURCE_REPOSITORY_URL = 'https://github.com/esaueng/OpenZCAD';

/** The project's public site (still being built). */
export const WEBSITE_URL = 'https://openzcad.com';

type Highlight = {
  Icon: typeof History;
  title: string;
  body: string;
};

/**
 * Where this copy of OpenZCAD runs, which decides where "your device"
 * keeps projects: the iPhone and iPad app and the Mac app save on the
 * device, the web app in the browser's storage.
 */
type AboutHost = 'ios' | 'mac' | 'browser';

export function aboutHost(): AboutHost {
  if (isIosShell()) return 'ios';
  if (isDesktopApp()) return 'mac';
  return 'browser';
}

const LEADS: Readonly<Record<AboutHost, string>> = {
  ios: 'OpenZCAD is open-source parametric CAD for iPhone and iPad.',
  mac: 'OpenZCAD is open-source parametric CAD for the Mac.',
  browser: 'OpenZCAD is open-source parametric CAD that runs in your browser.'
};

const DEVICE_FIRST: Readonly<Record<AboutHost, string>> = {
  ios: 'Projects save on this device, no account needed.',
  mac: 'Projects save on this Mac, no account needed.',
  browser: 'Projects save in this browser, no account needed.'
};

function highlights(host: AboutHost): readonly Highlight[] {
  return [
    {
      Icon: History,
      title: 'Exact parametric modeling',
      body: 'Sketch, extrude, fillet and more, with a history you can edit.'
    },
    {
      Icon: MousePointer2,
      title: 'Model on the geometry',
      body: 'Drag faces and edges, or type an exact value.'
    },
    {
      Icon: HardDrive,
      title: 'Your device first',
      body: DEVICE_FIRST[host]
    },
    {
      Icon: Cloud,
      title: 'An account when you want one',
      body: 'Cloud saves, sharing and live collaboration.'
    },
    {
      Icon: Sparkles,
      title: 'An AI assistant, only if you ask',
      body: 'Providers may retain your data or use it for training. Check Settings → AI Assistant for the policy that applies. With your own key, your provider’s terms apply.'
    }
  ];
}

/**
 * What end-to-end encryption gives a cloud project. Every line here is a
 * claim the privacy policy makes too (`public/privacy.html`, sections 5 to
 * 9): change them together.
 */
function encryptionPoints(host: AboutHost): readonly Highlight[] {
  return [
    {
      Icon: EyeOff,
      title: 'Unreadable to the server',
      body: 'Models, names, files, comments and versions.'
    },
    {
      Icon: KeyRound,
      title: 'You hold the keys',
      // The native apps cannot unlock with a passkey (`passkeysAvailable`).
      body:
        host === 'browser'
          ? 'Unlock with a passkey, a recovery key or another device.'
          : 'Unlock with a recovery key or another device.'
    },
    {
      Icon: Users,
      title: 'Still made for sharing',
      body: 'Share links and live edits are encrypted too.'
    }
  ];
}

/**
 * End-to-end encryption, ahead of the other points because few CAD tools
 * offer it. It is off until the account turns it on, and a self-hosted server
 * may not offer it (`E2EE_KEYS_ENABLED`), so the section says both. `details`
 * adds the three points and the limits; the welcome card leaves them for
 * About.
 */
function EncryptionFeature({ details }: { details: boolean }) {
  const id = useId();
  const host = aboutHost();
  return (
    <section className="about-encryption" aria-labelledby={`${id}-title`}>
      <div className="about-encryption-head">
        <span className="about-encryption-icon" aria-hidden="true">
          <LockKeyhole size={20} />
        </span>
        <div>
          <h3 id={`${id}-title`}>End-to-end encrypted cloud projects</h3>
          <p>
            Encrypted on your device before upload, so the server that stores
            them can’t read them. Sign in, then turn it on in Settings →
            Encryption. Self-hosted servers may not offer it.
          </p>
        </div>
      </div>
      {details && (
        <>
          <ul className="about-encryption-points" role="list">
            {encryptionPoints(host).map(({ Icon, title, body }) => (
              <li key={title}>
                <strong>
                  <Icon size={14} aria-hidden="true" />
                  {title}
                </strong>
                <span>{body}</span>
              </li>
            ))}
          </ul>
          <MoreText summary="What encryption doesn’t cover">
            The server still sees sizes, times, who the members are and which
            device saved each version. The AI assistant, or an agent a member
            connects, can read an encrypted project once that member allows it.
            Anyone who has a full share link can open what it shares. Nobody can
            recover your keys for you: if you lose every device, every passkey
            and your recovery key, your encrypted cloud projects are lost. The
            privacy policy says more.
          </MoreText>
        </>
      )}
    </section>
  );
}

/**
 * What OpenZCAD is, said once: the welcome card and About › Overview both
 * render this, so closing the card never loses what it showed. About adds
 * the detail on encryption.
 */
export function AboutOverview({
  lead = true,
  encryptionDetails = true
}: {
  lead?: boolean;
  encryptionDetails?: boolean;
}) {
  const host = aboutHost();
  return (
    <div className="about-overview">
      {lead && <p className="about-lead">{LEADS[host]}</p>}
      <EncryptionFeature details={encryptionDetails} />
      <ul className="about-highlights">
        {highlights(host).map(({ Icon, title, body }) => (
          <li key={title}>
            <span className="about-highlight-icon" aria-hidden="true">
              <Icon size={16} />
            </span>
            <div>
              <strong>{title}</strong>
              <span>{body}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="about-note">
        Still in active development. Keep backups of important work.
      </p>
    </div>
  );
}

/**
 * Who this is, at the top of About: the mark, what it is, and the exact
 * build, so a screenshot of the page names the version it came from.
 */
function AboutIdentity() {
  const host = aboutHost();
  return (
    <div className="about-identity">
      <span className="about-identity-mark">
        <BrandMark />
      </span>
      <div className="about-identity-text">
        <p className="about-identity-lead">{LEADS[host]}</p>
        <p className="about-identity-build" title={appBuildDetail(APP_BUILD)}>
          Version {APP_BUILD.version}
          <span className="about-identity-commit">
            {shortCommit(APP_BUILD.sourceCommit)}
          </span>
        </p>
      </div>
    </div>
  );
}

/**
 * The allowances both plans share (modeling on this device, private AI),
 * said once in a line, and the ones that differ, side by side on a card per
 * plan. Both come from the same `planRows()`, so the cards cannot drift
 * from the deployment's defaults.
 */
function splitPlanRows() {
  const rows = planRows();
  return {
    shared: rows.filter((row) => row.free === row.premium),
    compared: rows.filter((row) => row.free !== row.premium)
  };
}

/** "a, b and c", each label's first letter lowercased to sit mid-sentence. */
function listSentence(labels: readonly string[]): string {
  const words = labels.map(
    (label) => label.charAt(0).toLowerCase() + label.slice(1)
  );
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/**
 * Free beside Premium, from the deployment's default allowances. Never in
 * the iPhone and iPad app (`presentsPlans`), so the price and the upgrade
 * button need no host check here.
 */
export function PlansPanel() {
  const id = useId();
  const { shared, compared } = splitPlanRows();
  const plans = [
    { key: 'free', name: 'Free', tagline: 'Everything you need to model.' },
    {
      key: 'premium',
      name: 'Premium',
      tagline: 'More cloud room and AI credits.'
    }
  ] as const;
  return (
    <div className="about-plans">
      {shared.length > 0 && (
        <p className="about-plans-shared">
          Both plans include {listSentence(shared.map((row) => row.label))}.
        </p>
      )}
      {/* role="list": WebKit (the iPhone and iPad app) drops list semantics
          from a list drawn without markers. */}
      <ul
        className="about-plan-cards"
        role="list"
        aria-label="Free and Premium plans"
      >
        {plans.map((plan) => (
          <li
            key={plan.key}
            className={`about-plan-card${plan.key === 'premium' ? ' is-premium' : ''}`}
            aria-labelledby={`${id}-${plan.key}`}
          >
            <div className="about-plan-head">
              <h3 id={`${id}-${plan.key}`}>{plan.name}</h3>
              {plan.key === 'premium' && (
                <span className="about-plan-badge">Invite-only</span>
              )}
            </div>
            <p className="about-plan-tagline">{plan.tagline}</p>
            <dl className="about-plan-allowances">
              {compared.map((row) => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row[plan.key]}</dd>
                </div>
              ))}
            </dl>
            {plan.key === 'premium' && (
              <span className="about-upgrade">Coming soon</span>
            )}
          </li>
        ))}
      </ul>
      <MoreText summary="How credits work">
        Premium is invite-only during the beta. A message to the assistant costs
        1 credit, or 3 with drawings attached; credits reset on the 1st of each
        month. {PLANS_PRIVATE_AI_NOTE} Paid plans ($10 a month or $50 a year)
        are on the way. Settings › Account shows your own allowances.
      </MoreText>
    </div>
  );
}

function DialogFrame({
  className,
  title,
  titleId,
  onClose,
  initialFocusRef,
  children
}: {
  className: string;
  title: string;
  titleId: string;
  onClose(): void;
  /** Where focus starts; the first control (Close) otherwise. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(dialogRef, {
    autoFocus: true,
    ...(initialFocusRef && { initialFocusRef })
  });
  return createPortal(
    <div
      className="modal-backdrop about-backdrop"
      onPointerDown={(event) => {
        // A press on the dimmed page outside the card closes it, as Escape
        // does; a drag that starts inside and ends outside does not.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`about-dialog oz-dialog is-framed ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="about-header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="about-close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body
  );
}

export interface WelcomeDialogProps {
  /** Get started: close, and put the caret in the New project name. */
  onGetStarted(): void;
  /** See plans: close, and open About on its Plans tab. */
  onShowPlans(): void;
  /** Close, Escape or a press outside. */
  onClose(): void;
}

/** The first-visit card on the Start screen. */
export function WelcomeDialog({
  onGetStarted,
  onShowPlans,
  onClose
}: WelcomeDialogProps) {
  const id = useId();
  // Focus starts on the answer most people give, so Enter gets them going.
  const getStartedRef = useRef<HTMLButtonElement | null>(null);
  return (
    <DialogFrame
      className="welcome-dialog"
      title="Welcome to OpenZCAD"
      titleId={`${id}-title`}
      onClose={onClose}
      initialFocusRef={getStartedRef}
    >
      <div className="about-body">
        <AboutOverview encryptionDetails={false} />
      </div>
      <footer className="about-actions">
        <span className="about-hint">You can find this again in About.</span>
        {presentsPlans() && (
          <button type="button" className="secondary" onClick={onShowPlans}>
            See plans
          </button>
        )}
        <button
          ref={getStartedRef}
          type="button"
          className="primary"
          onClick={onGetStarted}
        >
          Get started
        </button>
      </footer>
    </DialogFrame>
  );
}

export type AboutTab = 'overview' | 'plans';

const TABS: ReadonlyArray<{ id: AboutTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'plans', label: 'Plans' }
];

export interface AboutDialogProps {
  initialTab?: AboutTab;
  onClose(): void;
  /**
   * Show welcome again: clears the seen flag and, where the card can be
   * shown (the Start screen), shows it. Absent where it cannot.
   */
  onShowWelcomeAgain?: () => void;
}

/** About OpenZCAD: the overview, the plans and the project's links. */
export function AboutDialog({
  initialTab = 'overview',
  onClose,
  onShowWelcomeAgain
}: AboutDialogProps) {
  const id = useId();
  // The iPhone and iPad app has no Plans tab, so About there is the
  // overview alone, whatever tab a caller asked for.
  const plans = presentsPlans();
  const [tab, setTab] = useState<AboutTab>(plans ? initialTab : 'overview');
  return (
    <DialogFrame
      className="about-panel"
      title="About OpenZCAD"
      titleId={`${id}-title`}
      onClose={onClose}
    >
      <AboutIdentity />
      {plans ? (
        <>
          <div className="about-tabs" role="tablist" aria-label="About">
            {TABS.map((entry, index) => (
              <button
                key={entry.id}
                id={`${id}-tab-${entry.id}`}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                aria-controls={`${id}-panel`}
                tabIndex={tab === entry.id ? 0 : -1}
                className={tab === entry.id ? 'is-active' : undefined}
                onClick={() => setTab(entry.id)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                    return;
                  }
                  event.preventDefault();
                  const next =
                    TABS[
                      (index +
                        (event.key === 'ArrowRight' ? 1 : -1) +
                        TABS.length) %
                        TABS.length
                    ]!;
                  setTab(next.id);
                  event.currentTarget.parentElement
                    ?.querySelector<HTMLElement>(
                      `#${CSS.escape(`${id}-tab-${next.id}`)}`
                    )
                    ?.focus();
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div
            id={`${id}-panel`}
            className="about-body"
            role="tabpanel"
            aria-labelledby={`${id}-tab-${tab}`}
          >
            {tab === 'overview' ? (
              <AboutOverview lead={false} />
            ) : (
              <PlansPanel />
            )}
          </div>
        </>
      ) : (
        <div className="about-body">
          <AboutOverview lead={false} />
        </div>
      )}
      <footer className="about-actions about-links">
        <ExternalAnchor className="about-link" href={WEBSITE_URL}>
          <Globe size={16} aria-hidden="true" />
          <span>Website</span>
          <ArrowUpRight
            className="about-link-out"
            size={14}
            aria-hidden="true"
          />
        </ExternalAnchor>
        <ExternalAnchor className="about-link" href={SOURCE_REPOSITORY_URL}>
          <Code size={16} aria-hidden="true" />
          <span>Source code</span>
          <ArrowUpRight
            className="about-link-out"
            size={14}
            aria-hidden="true"
          />
        </ExternalAnchor>
        <ExternalAnchor className="about-link" href={privacyPolicyHref()}>
          <ShieldCheck size={16} aria-hidden="true" />
          <span>Privacy policy</span>
          <ArrowUpRight
            className="about-link-out"
            size={14}
            aria-hidden="true"
          />
        </ExternalAnchor>
        {onShowWelcomeAgain && (
          <button
            type="button"
            className="about-link about-welcome-again"
            onClick={onShowWelcomeAgain}
          >
            <RotateCcw size={16} aria-hidden="true" />
            <span>Show welcome again</span>
          </button>
        )}
      </footer>
    </DialogFrame>
  );
}
