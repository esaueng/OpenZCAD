import { countLabel } from '../lib/toasts';
import { formatBytes } from '../lib/formatBytes';
import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { MoreText } from './MoreText';
import type {
  AccountDeletionPreview,
  AccountDeletionScope
} from '@openzcad/shared';
import { api, ApiError } from '../lib/api';
import { useModalFocus } from '../lib/useModalFocus';
import { errorMessage } from '../lib/errors';
import { isChunkLoadError } from '../lib/staleChunk';
import {
  PrivateText,
  setPersonalInfoVisible,
  usePersonalInfoVisible
} from './PersonalInfo';

interface CloudDataDeletionDialogProps {
  scope: AccountDeletionScope;
  /**
   * `acknowledgedEncryptedProjectCount` is how many owned encrypted
   * projects this dialog said a profile deletion leaves unreadable; the
   * server refuses the deletion if the account owns more.
   */
  onConfirm(
    scope: AccountDeletionScope,
    confirmation: string,
    acknowledgedEncryptedProjectCount?: number
  ): Promise<void>;
  onClose(): void;
  /** Closes the dialog at "Download all data" (design review I84). */
  onDownloadFirst?(): void;
}

/**
 * A refusal the server gives before deleting anything (a typo, deletion
 * unavailable) is its own message. Anything else may have stopped partway:
 * say so, and that trying again finishes it (design review I84).
 */
export function deletionFailureMessage(caught: unknown): string {
  // A deletion module that never loaded started nothing.
  if (isChunkLoadError(caught))
    return errorMessage(caught, 'Cloud data deletion failed.');
  const message =
    caught instanceof Error ? caught.message : 'Cloud data deletion failed.';
  if (caught instanceof ApiError && caught.status < 500) return message;
  return `${message} Deletion may have stopped partway, so some cloud data may already be gone. Nothing on this device was deleted. Try again to finish.`;
}

const COPY: Record<
  AccountDeletionScope,
  { title: string; action: string; consequence: string }
> = {
  projects: {
    title: 'Delete all cloud projects?',
    action: 'Delete cloud projects',
    consequence:
      'Every cloud project you own, its revision history, imports, generated files, and live collaboration state will be deleted.'
  },
  profile: {
    title: 'Delete your cloud profile?',
    action: 'Delete cloud profile',
    consequence:
      'Your email profile, synchronized settings, personal AI credential, and every signed-in session will be deleted. Your projects will stay anonymously owned.'
  },
  all: {
    title: 'Delete all cloud data?',
    action: 'Delete all cloud data',
    consequence:
      'Your cloud profile and every cloud project you own will be deleted together, including revisions, imports, generated files, and collaboration state.'
  }
};

function inventory(
  scope: AccountDeletionScope,
  preview: AccountDeletionPreview
): string {
  const totalBytes = preview.documentBytes + preview.revisionBytes;
  if (scope === 'profile') {
    if (
      preview.plaintextProjectCount === undefined ||
      preview.encryptedProjectCount === undefined
    ) {
      return 'Your owned cloud projects, including any in Trash, will be retained under a minimal anonymous ownership record.';
    }
    return `${countLabel(preview.projectCount, 'owned cloud project', 'owned cloud projects')} will be retained under a minimal anonymous ownership record.`;
  }
  return `${countLabel(preview.projectCount, 'owned cloud project', 'owned cloud projects')}, ${countLabel(preview.revisionCount, 'saved revision', 'saved revisions')}, and at least ${formatBytes(totalBytes, 'iec')} of document and revision data will be deleted.`;
}

export function CloudDataDeletionDialog({
  scope,
  onConfirm,
  onClose,
  onDownloadFirst
}: CloudDataDeletionDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const [confirmation, setConfirmation] = useState('');
  // The same switch as Settings and project sharing: shown there, the email
  // is shown here, and hiding it here hides it everywhere.
  const personalInfoVisible = usePersonalInfoVisible();
  // Masked only while not being typed in (design review I78).
  const [confirmationFocused, setConfirmationFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = COPY[scope];
  const encryptedProjectCount = preview?.encryptedProjectCount ?? 0;
  const plaintextProjectCount = preview?.plaintextProjectCount;
  useModalFocus(dialogRef, {
    autoFocus: true,
    initialFocusRef: inputRef
  });

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setError(null);
    void api
      .accountDeletionPreview(scope)
      .then((loaded) => {
        if (!cancelled) {
          setPreview(loaded);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(
            caught instanceof Error
              ? caught.message
              : 'Could not inspect your cloud data.'
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scope]);

  // The confirmation field arrives with the preview, after opening focused
  // the only control there was, Cancel. Move on to the field unless the
  // viewer has taken focus somewhere else in the meantime.
  useEffect(() => {
    if (!preview) {
      return;
    }
    const active = document.activeElement;
    if (
      active === cancelRef.current ||
      active === dialogRef.current ||
      active === document.body
    ) {
      inputRef.current?.focus();
    }
  }, [preview]);

  const matches = Boolean(
    preview &&
    (preview.confirmationKind === 'email'
      ? confirmation.trim().toLowerCase() === preview.confirmationText
      : confirmation.trim() === preview.confirmationText)
  );

  // A typed value that cannot become the expected one says so, instead of
  // only leaving the button disabled (design review I78).
  const typed =
    preview?.confirmationKind === 'email'
      ? confirmation.trim().toLowerCase()
      : confirmation.trim();
  const mismatch = Boolean(
    preview &&
    typed !== '' &&
    !matches &&
    (!confirmationFocused || !preview.confirmationText.startsWith(typed))
  );

  const submit = async () => {
    if (!matches || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(
        scope,
        confirmation,
        scope === 'profile' ? (preview?.encryptedProjectCount ?? 0) : undefined
      );
    } catch (caught) {
      setError(deletionFailureMessage(caught));
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="cloud-deletion-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-deletion-title"
        aria-describedby="cloud-deletion-description"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) {
              onClose();
            }
          }
        }}
      >
        <h2 id="cloud-deletion-title">
          <TriangleAlert size={16} aria-hidden="true" />
          {copy.title}
        </h2>
        <p id="cloud-deletion-description">{copy.consequence}</p>

        {preview ? (
          <>
            <div className="cloud-deletion-impact">
              <strong>This cannot be undone in OpenZCAD.</strong>
              <p>{inventory(scope, preview)}</p>
              {scope !== 'projects' ? (
                <p>
                  Account-linked assistant usage will be deleted. This month's
                  credit, refund-limit and cost counters remain under a
                  secret-keyed monthly marker until the allowance resets, so
                  signing in again does not reset it. The marker contains no
                  email, account ID, project data or request IDs.
                </p>
              ) : null}
              {scope === 'profile' ? (
                <p>Anonymous monthly assistant cost totals are retained.</p>
              ) : null}
              {scope === 'profile' && plaintextProjectCount === undefined ? (
                <p>
                  Sharing on retained unencrypted projects will be revoked:
                  collaborators lose access, and the projects’ share links and
                  invitations stop working.
                </p>
              ) : scope === 'profile' && (plaintextProjectCount ?? 0) > 0 ? (
                <p>
                  Sharing for{' '}
                  {countLabel(
                    plaintextProjectCount ?? 0,
                    'retained unencrypted project',
                    'retained unencrypted projects'
                  )}{' '}
                  will be revoked. Any collaborators will lose access, and share
                  links and invitations for{' '}
                  {plaintextProjectCount === 1
                    ? 'that project'
                    : 'those projects'}{' '}
                  will stop working.
                </p>
              ) : scope !== 'profile' && preview.collaboratorCount > 0 ? (
                <p>
                  {countLabel(
                    preview.collaboratorCount,
                    'collaborator',
                    'collaborators'
                  )}{' '}
                  will immediately lose access to projects you own.
                </p>
              ) : null}
              {scope === 'profile' && encryptedProjectCount > 0 ? (
                <p>
                  Profile deletion does not revoke collaborator access to{' '}
                  {countLabel(
                    encryptedProjectCount,
                    'retained end-to-end encrypted project',
                    'retained end-to-end encrypted projects'
                  )}
                  . Share links to{' '}
                  {encryptedProjectCount === 1
                    ? 'that project'
                    : 'those projects'}{' '}
                  will stop working.
                </p>
              ) : null}
              {onDownloadFirst ? (
                <p>
                  <button
                    type="button"
                    className="cloud-deletion-download"
                    onClick={onDownloadFirst}
                  >
                    Download your data first
                  </button>{' '}
                  to keep a copy of what will be deleted.
                </p>
              ) : null}
              <p>
                This device’s projects and settings, and other people’s
                projects, stay.
              </p>
              {scope !== 'projects' ? (
                // What it means for encryption, said before, not after
                // (design review I84): the key tables go with the profile.
                <div>
                  If you set up end-to-end encryption, its keys go too. Your
                  recovery key will no longer unlock anything.
                  <MoreText summary="Details">
                    That is every key stored with your account: your identity,
                    your devices and their wrapped keys.
                  </MoreText>
                </div>
              ) : null}
              {scope === 'profile' && encryptedProjectCount > 0 ? (
                // Issue #1704: the retained projects stay encrypted to the
                // erased keys. Signing in again returns to this account,
                // but new keys continue none of the old ones.
                <div>
                  {countLabel(
                    encryptedProjectCount,
                    'kept project is',
                    'kept projects are'
                  )}{' '}
                  end-to-end encrypted with those keys. Your account will not be
                  able to open their cloud copies again. Export any you want to
                  keep working on first.
                  <MoreText summary="Details">
                    Not even if you sign in again and set up encryption anew.
                    Your other devices will stop syncing them.
                  </MoreText>
                </div>
              ) : null}
              <MoreText summary="Backups">
                Live OpenZCAD cloud data is removed immediately. Provider
                disaster-recovery copies may remain for Cloudflare’s documented
                retention window.
              </MoreText>
            </div>
            {/* Not a <label>: it would take the email's reveal button, its
                first labelable descendant, as its control. The field carries
                its own name. */}
            <div className="cloud-deletion-confirmation">
              {/* Mono marks text to type verbatim. An email stays blurred
                  until clicked, and that click also unmasks the field. */}
              <span>
                Type{' '}
                {preview.confirmationKind === 'email' ? (
                  <PrivateText
                    className="mono"
                    value={preview.confirmationText}
                    visible={personalInfoVisible}
                    onChange={setPersonalInfoVisible}
                  />
                ) : (
                  <strong className="mono">{preview.confirmationText}</strong>
                )}{' '}
                to confirm
              </span>
              <input
                ref={inputRef}
                type={
                  preview.confirmationKind === 'email' &&
                  !personalInfoVisible &&
                  !confirmationFocused
                    ? 'password'
                    : 'text'
                }
                aria-invalid={mismatch || undefined}
                aria-describedby={
                  mismatch ? 'cloud-deletion-mismatch' : undefined
                }
                onFocus={() => setConfirmationFocused(true)}
                onBlur={() => setConfirmationFocused(false)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={confirmation}
                disabled={busy}
                aria-label="Deletion confirmation"
                onChange={(event) => setConfirmation(event.currentTarget.value)}
              />
            </div>
            {mismatch ? (
              <p id="cloud-deletion-mismatch" className="cloud-deletion-error">
                {preview.confirmationKind === 'email'
                  ? 'That doesn’t match your account’s email address.'
                  : 'That doesn’t match. Type it exactly as shown.'}
              </p>
            ) : null}
          </>
        ) : error ? null : (
          <p className="cloud-deletion-loading" role="status">
            Inspecting cloud data…
          </p>
        )}

        {error ? (
          <p className="cloud-deletion-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="oz-dialog-footer">
          <button
            ref={cancelRef}
            type="button"
            className="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          {/* aria-disabled, not disabled, while deleting: disabling the
              focused button dropped focus on the body, and a failure's error
              then appeared with the keyboard nowhere. */}
          <button
            type="button"
            className="cloud-deletion-confirm"
            disabled={!matches}
            aria-disabled={busy || undefined}
            onClick={() => void submit()}
          >
            {busy ? 'Deleting…' : copy.action}
          </button>
        </div>
      </div>
    </div>
  );
}
