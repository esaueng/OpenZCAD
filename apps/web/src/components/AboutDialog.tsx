import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Cloud,
  Code,
  History,
  HardDrive,
  MousePointer2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react';
import { useModalFocus } from '../lib/useModalFocus';
import { PLANS_PRIVATE_AI_NOTE, planRows } from '../lib/planAllowances';
import { privacyPolicyHref } from '../lib/privacyPolicy';
import { APP_BUILD, appBuildDetail } from '../lib/appBuild';
import { shortCommit } from '../lib/kernelBuild';
import { isDesktopApp } from '../lib/desktopBridge';
import { isIosShell } from '../lib/nativeShell';
import { BrandMark } from './BrandMark';
import { ExternalAnchor } from './ExternalAnchor';
import { MoreText } from './MoreText';

export const SOURCE_REPOSITORY_URL = 'https://github.com/esaueng/OpenZCAD';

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
      body: 'Cloud saves, sharing, live collaboration and encryption.'
    },
    {
      Icon: Sparkles,
      title: 'An AI assistant, only if you ask',
      body: 'It asks before anything is sent, and its providers keep no data and don’t train on it. With your own key, your provider’s terms apply.'
    }
  ];
}

/**
 * What OpenZCAD is, said once: the welcome card and About › Overview both
 * render this, so closing the card never loses what it showed.
 */
export function AboutOverview({ lead = true }: { lead?: boolean }) {
  const host = aboutHost();
  return (
    <div className="about-overview">
      {lead && <p className="about-lead">{LEADS[host]}</p>}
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

/** Free beside Premium, from the deployment's default allowances. */
export function PlansTable() {
  return (
    <div className="about-plans">
      <table className="about-plans-table">
        <caption className="visually-hidden">Free and Premium plans</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">Free</th>
            <th scope="col">Premium</th>
          </tr>
        </thead>
        <tbody>
          {planRows().map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td>{row.free}</td>
              <td>{row.premium}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="about-note">Premium is invite-only during the beta.</p>
      <MoreText>
        A message to the assistant costs 1 credit, or 3 with drawings attached;
        credits reset on the 1st of each month. {PLANS_PRIVATE_AI_NOTE} Premium
        gives you 10× the credits, more storage and more requests at once. Paid
        plans ($10 a month or $50 a year) are on the way. Settings › Account
        shows your own allowances.
      </MoreText>
      <button type="button" className="primary about-upgrade" disabled>
        Upgrade · coming soon
      </button>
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
        className={`about-dialog ${className}`}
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
        <AboutOverview />
      </div>
      <footer className="about-actions">
        <span className="about-hint">You can find this again in About.</span>
        <button type="button" className="secondary" onClick={onShowPlans}>
          See plans
        </button>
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
  const [tab, setTab] = useState<AboutTab>(initialTab);
  return (
    <DialogFrame
      className="about-panel"
      title="About OpenZCAD"
      titleId={`${id}-title`}
      onClose={onClose}
    >
      <AboutIdentity />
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
        {tab === 'overview' ? <AboutOverview lead={false} /> : <PlansTable />}
      </div>
      <footer className="about-actions about-links">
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
