import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  Cloud,
  History,
  HardDrive,
  MousePointer2,
  RotateCcw,
  Sparkles,
  X
} from 'lucide-react';
import { useModalFocus } from '../lib/useModalFocus';
import { PLANS_PRIVATE_AI_NOTE, planRows } from '../lib/planAllowances';
import { privacyPolicyHref } from '../lib/privacyPolicy';
import { APP_BUILD, appBuildLabel } from '../lib/appBuild';
import { ExternalAnchor } from './ExternalAnchor';

export const SOURCE_REPOSITORY_URL = 'https://github.com/esaueng/OpenZCAD';

const HIGHLIGHTS: ReadonlyArray<{
  Icon: typeof History;
  title: string;
  body: string;
}> = [
  {
    Icon: History,
    title: 'Exact parametric modeling',
    body: 'Sketches, extrudes, fillets, holes, patterns and more on an exact solid kernel, with every step kept in a history you can edit.'
  },
  {
    Icon: MousePointer2,
    title: 'Model on the geometry',
    body: 'Drag faces, edges and sketch regions, and type an exact value whenever you want one.'
  },
  {
    Icon: HardDrive,
    title: 'Your device first',
    body: 'Projects save in this browser with no account, and a full backup exports at any time.'
  },
  {
    Icon: Cloud,
    title: 'An account when you want one',
    body: 'Cloud projects, sharing, live collaboration and end-to-end encryption.'
  },
  {
    Icon: Sparkles,
    title: 'An AI assistant, only if you ask for it',
    body: 'Off until you turn it on, and it asks before anything is sent. On OpenZCAD’s own servers it uses zero-data-retention providers that don’t keep or train on your requests.'
  }
];

/**
 * What OpenZCAD is, said once: the welcome card and About › Overview both
 * render this, so closing the card never loses what it showed.
 */
export function AboutOverview() {
  return (
    <div className="about-overview">
      <p className="about-lead">
        OpenZCAD is an open-source parametric CAD workspace that runs in your
        browser, with nothing to install.
      </p>
      <ul className="about-highlights">
        {HIGHLIGHTS.map(({ Icon, title, body }) => (
          <li key={title}>
            <Icon size={16} aria-hidden="true" />
            <div>
              <strong>{title}</strong>
              <span>{body}</span>
            </div>
          </li>
        ))}
      </ul>
      <p className="about-note">
        OpenZCAD is in active development. Keep exported backups of anything
        important.
      </p>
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
      <p className="about-note">
        A message to the assistant costs 1 credit, or 3 with drawings attached;
        credits reset on the 1st of each month. {PLANS_PRIVATE_AI_NOTE} Premium
        gives you 10× the credits, more storage and more requests at once. It is
        available by invitation during the beta; paid plans ($10 a month or $50
        a year) are on the way. Settings › Account shows your own allowances.
      </p>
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
            <X size={15} aria-hidden="true" />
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
        {tab === 'overview' ? <AboutOverview /> : <PlansTable />}
      </div>
      <footer className="about-actions about-links">
        <span className="about-build">{appBuildLabel(APP_BUILD)}</span>
        <ExternalAnchor href={SOURCE_REPOSITORY_URL}>
          Source code
        </ExternalAnchor>
        <ExternalAnchor href={privacyPolicyHref()}>
          Privacy policy
        </ExternalAnchor>
        {onShowWelcomeAgain && (
          <button
            type="button"
            className="secondary about-welcome-again"
            onClick={onShowWelcomeAgain}
          >
            <RotateCcw size={13} aria-hidden="true" />
            Show welcome again
          </button>
        )}
      </footer>
    </DialogFrame>
  );
}
