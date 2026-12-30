import { useRef, useState } from 'react';
import { LockOpen, TriangleAlert } from 'lucide-react';
import {
  E2EE_CUTOVER_UNRESOLVED_CODE,
  E2EE_PIN_STORAGE_UNAVAILABLE_CODE,
  encryptedPinProblem,
  encryptedProjectPinsUnavailable,
  formatMismatchedProjects,
  isEncryptedPinProblemError,
  projectResetUnconfirmed,
  resetEncryptedProjectPins,
  treatProjectAsNotEncrypted,
  type ApiError,
  type EncryptedPinProblem
} from '../lib/api';
import { useModalFocus } from '../lib/useModalFocus';
import { Group, Notice, SettingRow } from './settingsControls';
import { MoreText } from './MoreText';
import {
  pinProblemText,
  useEncryptedPins,
  type PinResetTarget
} from './encryptedPinsState';
import '../styles/components/encryption.css';

export { pinProblemText, useEncryptedPins, type PinResetTarget };

/**
 * "Treat as not encrypted on this device" (PR #1418's confirmed reset):
 * the one way out of a stuck encrypted-project pin besides finishing the
 * switch. Only the owner's confirmation here triggers it, never the
 * account's word (`api.ts`, `encryptedProjectPins.ts`).
 */

const OWNER = { confirmedByOwner: true } as const;

/**
 * What the page offers with an error that names a stuck encrypted project,
 * or this device's unsaved pins: the toast's action opens
 * {@link PinResetDialog}. Null for any other error. The project's reason is
 * read when the action runs.
 */
export function pinResetOffer(
  error: unknown,
  projectId: string | null,
  name: string | null
): { message: string; label: string; target: () => PinResetTarget } | null {
  if (!isEncryptedPinProblemError(error)) return null;
  const { message, code } = error as ApiError;
  if (code === E2EE_PIN_STORAGE_UNAVAILABLE_CODE) {
    return {
      message,
      label: 'Stop treating every project as encrypted…',
      target: () => ({ kind: 'device' })
    };
  }
  if (!projectId) return null;
  return {
    message,
    label: 'Treat as not encrypted…',
    target: () => ({
      kind: 'project',
      projectId,
      name,
      reason:
        encryptedPinProblem(projectId) ??
        (code === E2EE_CUTOVER_UNRESOLVED_CODE ? 'unresolved' : 'mismatch')
    })
  };
}

/** The editor's notices of this device's encrypted-project pins. */
export function pinNotice(
  kind: EncryptedPinProblem | 'reset-elsewhere' | 'finished' | 'followed'
): string {
  switch (kind) {
    case 'reset-elsewhere':
      return 'Encryption settings changed in another OpenZCAD tab. Reload this tab to keep working: until then it sends no changes to the affected projects. Your work on this device is kept.';
    case 'unresolved':
      return 'Editing is locked: the switch to end-to-end encryption didn’t finish on this device. Retry it in Settings › Encryption, or treat the project as not encrypted here.';
    case 'mismatch':
      return 'This device keeps this project end-to-end encrypted, but your account lists it as not encrypted, so changes stay on this device.';
    case 'finished':
      return 'The switch to end-to-end encryption finished on this device.';
    case 'followed':
      return 'This project now follows your account on this device.';
  }
}

function copyOf(target: PinResetTarget) {
  if (target.kind === 'device') {
    return {
      title: 'Stop treating every project as encrypted?',
      body: 'This device couldn’t save its list of encrypted projects, so it treats every project as encrypted.',
      details:
        'Resetting keeps every project already on the list. A project missing from it follows your account: it is added back as soon as your account lists it as encrypted. Allow site storage and free up space first, or this happens again.',
      understood:
        'I understand a project missing from this device’s list follows what my account says.',
      action: 'Reset the list',
      keep: 'Keep everything encrypted'
    };
  }
  const name = target.name ?? 'this project';
  return {
    title: 'Treat as not encrypted on this device?',
    ...(target.reason === 'unresolved'
      ? {
          body: `The switch of ${name} to end-to-end encryption didn’t finish on this device. If your account lists it as not encrypted, resetting means your changes are saved readable by the server. Retrying the encryption is safer while it is offered.`,
          details:
            'Until then this device keeps the project encrypted and read-only. Resetting makes this device follow your account: if your account lists the project as encrypted, it stays encrypted here.'
        }
      : {
          body: `Only reset this if you stopped encrypting ${name} on another device. After a reset, your changes are saved readable by the server.`,
          details:
            'This device keeps the project encrypted, but your account lists it as not encrypted. After a reset this device follows your account.'
        }),
    understood:
      'I understand this project’s changes may be saved without end-to-end encryption.',
    action: 'Treat as not encrypted',
    keep: 'Keep it encrypted'
  };
}

/**
 * The confirmation itself, inline where the problem is shown (a row in
 * Settings › Encryption) or inside {@link PinResetDialog}: the reset stays
 * disabled until the owner ticks that they understand.
 */
export function PinResetConfirm({
  target,
  onConfirm,
  onCancel,
  titleId
}: {
  target: PinResetTarget;
  /** Runs the confirmed reset. */
  onConfirm: () => void;
  onCancel: () => void;
  titleId?: string;
}) {
  const [understood, setUnderstood] = useState(false);
  const copy = copyOf(target);
  return (
    <div
      className="encryption-reverse-confirm"
      role="group"
      aria-label={copy.title}
    >
      {titleId ? null : <strong>{copy.title}</strong>}
      <p>{copy.body}</p>
      <MoreText summary="Details">{copy.details}</MoreText>
      <label>
        <input
          type="checkbox"
          checked={understood}
          onChange={(event) => setUnderstood(event.target.checked)}
        />
        {copy.understood}
      </label>
      <span className={titleId ? 'oz-dialog-footer' : 'encryption-actions'}>
        <button
          className="danger-ghost"
          type="button"
          disabled={!understood}
          onClick={() => {
            if (!understood) return;
            setUnderstood(false);
            onConfirm();
          }}
        >
          <LockOpen size={13} aria-hidden="true" />
          {copy.action}
        </button>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setUnderstood(false);
            onCancel();
          }}
        >
          {copy.keep}
        </button>
      </span>
    </div>
  );
}

/**
 * A project reset this device could not save: nothing changed, here or
 * after a reload, so the project stays as it was.
 */
export const PIN_RESET_NOT_SAVED =
  'This device couldn’t save the reset because browser storage is full or blocked, so nothing changed and the project stays as it was. Free up browser storage for this site (or allow site storage), then try again. Don’t clear site data: that would also remove unsynced work and this device’s encryption keys.';

/**
 * A project reset this device saved but could not confirm: the project is
 * still treated as encrypted, here and after a reload.
 */
export const PIN_RESET_UNCONFIRMED =
  'This device couldn’t confirm the reset because browser storage is full or blocked, so the project is still treated as encrypted (and, until this is sorted out, so is every other project). Free up browser storage for this site, reload, then check Settings › Encryption. Don’t clear site data: that would also remove unsynced work and this device’s encryption keys.';

/** Why a confirmed project reset did not take effect. */
export function pinResetFailure(projectId: string): string {
  return projectResetUnconfirmed(projectId)
    ? PIN_RESET_UNCONFIRMED
    : PIN_RESET_NOT_SAVED;
}

/**
 * Runs a confirmed reset and says what came of it. The account is never
 * asked: the reset is this device's own.
 */
export function runPinReset(target: PinResetTarget): {
  ok: boolean;
  message: string;
} {
  if (target.kind === 'device') {
    return resetEncryptedProjectPins(OWNER)
      ? {
          ok: true,
          message:
            'This device’s list of encrypted projects works again. Reload any other OpenZCAD tabs.'
        }
      : {
          ok: false,
          message:
            'Site storage is still blocked or full, so nothing changed. Allow site storage and free up space, then try again.'
        };
  }
  return treatProjectAsNotEncrypted(target.projectId, OWNER)
    ? {
        ok: true,
        message: `${target.name ?? 'The project'} now follows your account on this device.`
      }
    : { ok: false, message: pinResetFailure(target.projectId) };
}

/**
 * The same confirmation as a dialog, for where a stuck project is met
 * outside Settings: the editor's notice and the save error's toast.
 */
export function PinResetDialog({
  target,
  onClose,
  onReset
}: {
  target: PinResetTarget;
  onClose: () => void;
  /** After the reset ran, with what came of it. */
  onReset: (result: { ok: boolean; message: string }) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, { autoFocus: true });
  const copy = copyOf(target);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="pin-reset-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pin-reset-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id="pin-reset-title">
          <TriangleAlert size={16} aria-hidden="true" />
          {copy.title}
        </h2>
        <PinResetConfirm
          target={target}
          titleId="pin-reset-title"
          onCancel={onClose}
          onConfirm={() => onReset(runPinReset(target))}
        />
      </div>
    </div>
  );
}

/**
 * Settings › Encryption › "On this device": a pin store that could not
 * save, and projects whose listing disagrees with this device's pin, each
 * with its confirmed reset. A switch to encryption that did not finish is
 * offered on its row under "Encrypt existing projects".
 */
export function EncryptedPinRecovery() {
  useEncryptedPins();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    tone: 'success' | 'warning';
    text: string;
  } | null>(null);
  const degraded = encryptedProjectPinsUnavailable();
  const mismatched = formatMismatchedProjects();
  if (!degraded && !mismatched.length && !message) return null;
  const reset = (target: PinResetTarget) => {
    const result = runPinReset(target);
    setConfirming(null);
    setMessage({
      tone: result.ok ? 'success' : 'warning',
      text: result.message
    });
  };
  return (
    <Group title="On this device">
      {message ? (
        <Notice tone={message.tone} role="status">
          {message.text}
        </Notice>
      ) : null}
      {degraded ? (
        <div className="encryption-migration-item">
          <SettingRow
            title="Every project is treated as encrypted"
            hint="Its list couldn’t be saved, so nothing is sent unencrypted."
          >
            {confirming === 'device' ? null : (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setMessage(null);
                  setConfirming('device');
                }}
              >
                <LockOpen size={13} aria-hidden="true" />
                Stop treating every project as encrypted
              </button>
            )}
          </SettingRow>
          {confirming === 'device' ? (
            <PinResetConfirm
              target={{ kind: 'device' }}
              onCancel={() => setConfirming(null)}
              onConfirm={() => reset({ kind: 'device' })}
            />
          ) : null}
        </div>
      ) : null}
      {degraded
        ? null
        : mismatched.map(({ projectId, name }) => {
            const target: PinResetTarget = {
              kind: 'project',
              projectId,
              name,
              reason: 'mismatch'
            };
            return (
              <div
                key={projectId}
                className="encryption-migration-item"
                role="group"
                aria-label={name ?? 'A project'}
              >
                <SettingRow
                  title={name ?? 'A project'}
                  hint={pinProblemText('mismatch')}
                >
                  {confirming === projectId ? null : (
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => {
                        setMessage(null);
                        setConfirming(projectId);
                      }}
                    >
                      <LockOpen size={13} aria-hidden="true" />
                      Treat as not encrypted on this device
                    </button>
                  )}
                </SettingRow>
                {confirming === projectId ? (
                  <PinResetConfirm
                    target={target}
                    onCancel={() => setConfirming(null)}
                    onConfirm={() => reset(target)}
                  />
                ) : null}
              </div>
            );
          })}
    </Group>
  );
}
