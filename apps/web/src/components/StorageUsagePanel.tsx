import { useEffect, useRef, type RefObject } from 'react';
import type { AccountStorageUsage } from '@openzcad/shared';
import {
  ChevronRight,
  Cloud,
  CloudAlert,
  CloudOff,
  Database,
  Folder,
  HardDrive,
  Info,
  RotateCw,
  Shield,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react';
import { formatBytes } from '../lib/formatBytes';
import { hostWords } from '../lib/hostWords';
import { reducesMotion } from '../lib/reducedMotion';
import { countLabel } from '../lib/toasts';
import {
  storageLevel,
  formatUsedBytes,
  storageLimitOf,
  storedBytes
} from '../lib/storageUsage';
import {
  StorageBar,
  storageFigure,
  storageSegments,
  type DeviceStorageEstimate,
  type StorageSegment,
  type StorageUsageState
} from './storageUsageShared';

// Its helpers stay importable from here, as they always were.
export * from './storageUsageShared';

interface StorageUsagePanelProps {
  id: string;
  signedIn: boolean;
  usage: AccountStorageUsage | null;
  usageState: StorageUsageState;
  onRetryUsage(): void;
  device: DeviceStorageEstimate | null;
  /** Signed out, every listed project is this browser's; shown then only. */
  deviceProjectCount: number;
  /** Signed in, the projects the account does not have yet. */
  localOnlyCount: number;
  /** The control that opened the panel: it gets focus back, and its clicks toggle. */
  anchorRef: RefObject<HTMLElement | null>;
  /**
   * Opened in place under the readout, as one card with it, instead of as a
   * popover (the compact layout). The readout above already says the figure
   * and draws the meter, and is the way to fold it again; a touch elsewhere
   * is a scroll there, not a request to close.
   */
  inline?: boolean;
  /**
   * Inline only: the readout above shows the figure, so the details' summary
   * need not repeat it. False while a save run's track or a line action
   * stands in its place, when the summary says it as well. Inline, the
   * details never draw a second meter.
   */
  usageInReadout?: boolean;
  /**
   * Inline only: folding away. The card stays mounted while it collapses
   * into the readout, so the page glides back instead of jumping, and takes
   * no input on the way out.
   */
  closing?: boolean;
  onClose(): void;
  onShowTrash?(): void;
  onOpenAccountSettings?(): void;
  onSignIn?(): void;
  /** False where this server offers no sign-in: the note leaves it out. */
  signInAvailable?: boolean;
}

/**
 * Where the library's bytes are: the account's allowance and what fills it,
 * then what this browser holds. A light popover above the footer readout —
 * Escape, a click elsewhere or the close button put it away and give focus
 * back to the readout. Inline, it unfolds under the readout instead, and the
 * readout or Escape folds it.
 */
export function StorageUsagePanel({
  id,
  signedIn,
  usage,
  usageState,
  onRetryUsage,
  device,
  deviceProjectCount,
  localOnlyCount,
  anchorRef,
  inline = false,
  usageInReadout = false,
  closing = false,
  onClose,
  onShowTrash,
  onOpenAccountSettings,
  onSignIn,
  signInAvailable = true
}: StorageUsagePanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    if (!inline) {
      panel?.focus();
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // Inline, it is part of the page: Escape folds it only from the
      // readout or the details, not from a field or sheet elsewhere.
      const target = event.target as Node | null;
      if (
        inline &&
        !(target && (panel?.contains(target) || anchor?.contains(target)))
      ) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        anchor?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      // The opener toggles on its own click; the panel keeps its own.
      if (panelRef.current?.contains(target) || anchor?.contains(target)) {
        return;
      }
      closeRef.current();
    };
    document.addEventListener('keydown', onKeyDown, true);
    if (!inline) {
      document.addEventListener('pointerdown', onPointerDown, true);
    }
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [anchorRef, inline]);

  const close = () => {
    onClose();
    anchorRef.current?.focus();
  };

  const host = hostWords();
  const used = usage ? storedBytes(usage) : 0;
  const limit = storageLimitOf(usage);
  const level = storageLevel(used, limit);
  const segments = usage ? storageSegments(usage) : [];
  const trashed = usage?.trashedProjectCount ?? 0;

  const details = (
    <div
      ref={panelRef}
      id={id}
      className={`storage-panel oz-popover${inline ? ' is-inline' : ''}`}
      role={inline ? 'region' : 'dialog'}
      aria-label="Storage"
      tabIndex={-1}
    >
      {!inline && (
        <div className="storage-panel-head">
          <h2 className="storage-panel-title">Storage</h2>
          <button
            type="button"
            className="storage-panel-close"
            aria-label="Close storage details"
            onClick={close}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {signedIn ? (
        <section className="storage-panel-section" aria-label="Your account">
          <h3 className="storage-panel-subtitle">
            <Cloud size={12} aria-hidden="true" />
            Account
          </h3>
          {usage ? (
            <>
              {inline ? (
                // One line in every state: what is left of the allowance,
                // after the figure when the readout is not showing it.
                limit ? (
                  <p className="storage-panel-summary">
                    <span className={`storage-panel-caption is-${level}`}>
                      {usageInReadout
                        ? allowanceNote(used, limit, level)
                        : `${storageFigure(used, limit)} · ${allowanceNote(used, limit, level)}`}
                    </span>
                    <span className={`storage-panel-percent is-${level}`}>
                      {percentLabel(used, limit)} used
                    </span>
                  </p>
                ) : null
              ) : (
                <>
                  <div className="storage-panel-hero">
                    <span className="storage-panel-used">
                      {limit ? formatUsedBytes(used, limit) : formatBytes(used)}
                    </span>
                    {limit ? (
                      <span className="storage-panel-limit">
                        of {formatBytes(limit)}
                      </span>
                    ) : null}
                    {limit ? (
                      <span className={`storage-panel-percent is-${level}`}>
                        {percentLabel(used, limit)}
                      </span>
                    ) : null}
                  </div>
                  <StorageBar
                    segments={segments}
                    limit={limit}
                    level={level}
                    size="large"
                    label="Account storage used"
                    valueText={storageFigure(used, limit)}
                  />
                  {limit ? (
                    <p className={`storage-panel-caption is-${level}`}>
                      {allowanceNote(used, limit, level)}
                    </p>
                  ) : null}
                </>
              )}
              <ul className={`storage-panel-parts is-${level}`}>
                {segments.map((part) => (
                  <li key={part.key} className="storage-panel-part">
                    <span className="storage-panel-lead" aria-hidden="true">
                      <span className={`storage-panel-swatch is-${part.key}`} />
                    </span>
                    <span className="storage-panel-part-text">
                      <span className="storage-panel-part-name">
                        {part.label}
                      </span>
                      <span className="storage-panel-part-note">
                        {partNote(part.key, usage)}
                      </span>
                    </span>
                    <span className="storage-panel-part-bytes">
                      {formatBytes(part.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
              {trashed > 0 && (
                // A row like the parts above: what is in the trash, and the
                // way to it in the figures' column.
                <div className="storage-panel-part is-trash">
                  <span className="storage-panel-lead" aria-hidden="true">
                    <Trash2 size={14} />
                  </span>
                  <span className="storage-panel-part-text">
                    <span className="storage-panel-part-name">Trash</span>
                    <span className="storage-panel-part-note">
                      {trashed === 1
                        ? 'One project, still counted'
                        : `${trashed.toLocaleString()} projects, still counted`}
                    </span>
                  </span>
                  {onShowTrash && (
                    <button
                      type="button"
                      className="storage-panel-link"
                      onClick={() => {
                        onClose();
                        onShowTrash();
                      }}
                    >
                      View trash
                      <ChevronRight size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </>
          ) : usageState === 'failed' ? (
            <div className="storage-panel-note is-row is-failed">
              <span className="storage-panel-lead" aria-hidden="true">
                <CloudAlert size={14} />
              </span>
              <span>Storage usage could not be loaded.</span>
              <button
                type="button"
                className="storage-panel-link"
                onClick={onRetryUsage}
              >
                <RotateCw size={12} aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : (
            <div className="storage-panel-loading" role="status">
              <span className="storage-panel-skeleton is-hero" />
              <span className="storage-panel-skeleton is-bar" />
              <span className="visually-hidden">Checking storage…</span>
            </div>
          )}
        </section>
      ) : (
        <div className="storage-panel-note is-row">
          <span className="storage-panel-lead" aria-hidden="true">
            <Info size={14} />
          </span>
          <span>
            Projects stay {host.place}.
            {signInAvailable && ' Sign in to use them anywhere.'}
          </span>
        </div>
      )}

      <section className="storage-panel-section" aria-label="This device">
        <h3 className="storage-panel-subtitle">
          <HardDrive size={12} aria-hidden="true" />
          This device
        </h3>
        <dl className="storage-panel-facts">
          {signedIn ? (
            <div>
              <dt>
                <span className="storage-panel-lead" aria-hidden="true">
                  <CloudOff size={14} />
                </span>
                Only on this device
              </dt>
              <dd className={localOnlyCount > 0 ? 'is-warning' : undefined}>
                {localOnlyCount > 0
                  ? countLabel(localOnlyCount, 'project', 'projects')
                  : 'None'}
              </dd>
            </div>
          ) : (
            <div>
              <dt>
                <span className="storage-panel-lead" aria-hidden="true">
                  <Folder size={14} />
                </span>
                Projects
              </dt>
              <dd>{deviceProjectCount.toLocaleString()}</dd>
            </div>
          )}
          {device?.usage != null && (
            <div>
              <dt>
                <span className="storage-panel-lead" aria-hidden="true">
                  <Database size={14} />
                </span>
                {host.storage}
              </dt>
              <dd>{formatBytes(device.usage)}</dd>
            </div>
          )}
          {device?.persisted != null && (
            <div className="is-note">
              <dt>
                <span className="storage-panel-lead" aria-hidden="true">
                  {device.persisted ? (
                    <ShieldCheck size={14} />
                  ) : (
                    <Shield size={14} />
                  )}
                </span>
                {host.storage === 'App storage'
                  ? 'May be cleared'
                  : 'Browser may clear it'}
              </dt>
              <dd>
                {device.persisted
                  ? 'No'
                  : signedIn
                    ? 'If space runs low'
                    : `If space runs low. Export ${signInAvailable ? 'or sign in ' : ''}to keep a copy.`}
              </dd>
            </div>
          )}
        </dl>
      </section>

      {signedIn
        ? onOpenAccountSettings && (
            <button
              type="button"
              className="storage-panel-footer"
              onClick={() => {
                onClose();
                onOpenAccountSettings();
              }}
            >
              Account and storage settings
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )
        : onSignIn && (
            <button
              type="button"
              className="storage-panel-footer is-primary"
              onClick={() => {
                onClose();
                onSignIn();
              }}
            >
              Sign in
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          )}
    </div>
  );

  if (!inline) return details;
  return (
    // The card's lower half: it unfolds from the readout and folds back
    // into it (compact-surfaces.css). Once open, the page brings the whole
    // card into view; focus stays on the readout, the disclosure's own
    // button, and the scroller's scroll-padding keeps the card clear of the
    // pinned shelves and the home indicator.
    <div
      className={`storage-fold${closing ? ' is-closing' : ''}`}
      inert={closing}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget || closing) return;
        event.currentTarget.parentElement?.scrollIntoView?.({
          block: 'nearest',
          behavior: reducesMotion(
            Boolean(
              globalThis.document?.querySelector("[data-reduced-motion='true']")
            )
          )
            ? 'auto'
            : 'smooth'
        });
      }}
    >
      <div className="storage-fold-body">{details}</div>
    </div>
  );
}

function allowanceNote(
  used: number,
  limit: number,
  level: ReturnType<typeof storageLevel>
): string {
  return level === 'over'
    ? `${formatBytes(used - limit)} over your allowance`
    : `${formatBytes(limit - used)} free`;
}

function percentLabel(used: number, limit: number): string {
  const percent = (used / limit) * 100;
  if (used > 0 && percent < 1) return '<1%';
  return `${Math.round(percent).toLocaleString()}%`;
}

function partNote(
  key: StorageSegment['key'],
  usage: AccountStorageUsage
): string {
  if (key === 'projects') {
    return [
      countLabel(usage.projectCount, 'project', 'projects'),
      countLabel(usage.revisionCount, 'save state', 'save states')
    ].join(' · ');
  }
  if (key === 'files') {
    return countLabel(usage.artifactCount ?? 0, 'file', 'files');
  }
  return 'Held until the upload finishes';
}
