import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType
} from 'react';
import { RefreshCcw, ShieldCheck } from 'lucide-react';
import { parseRecoveryKey, toHex, type Bytes } from '@openzcad/crypto';
import {
  EncryptionFlowError,
  type AccountView,
  type E2eeContext,
  type UnlockAuthorization
} from '../lib/e2ee/accountKeys';
import {
  ContactsError,
  contactScanText,
  contactsContext,
  inspectContact,
  loadContacts,
  ownVerificationCode,
  parseContactScan,
  recordKeyChange,
  sealContactsList,
  untrustContact,
  verifyContact,
  type ContactStanding,
  type ContactView,
  type ContactsBook
} from '../lib/e2ee/contacts';
import { E2eeApiError } from '../lib/e2ee/e2eeApi';
import {
  notifyContactsChanged,
  subscribeContactVerification,
  subscribeContactsChanged,
  takeContactVerificationRequest
} from '../lib/e2ee/contactFocus';
import { PasskeyError, passkeysAvailable } from '../lib/e2ee/passkeys';
import { encodeQr, qrSvgPath } from '../lib/e2ee/qrCode';
import { keepShown, lastShown } from '../lib/e2ee/shownEncryption';
import { unlockedAccount } from '../lib/e2ee/unlockedKeys';
import { useHoldReveal } from './RevealTogether';
import { Group, Notice, SettingRow, Status } from './settingsControls';
import { MoreText } from './MoreText';
import { RecoveryKeyInput } from './encryption/RecoveryKeyInput';

/** The people shown for one device-list head, for the next opening. */
interface ShownPeople {
  head: string;
  book: ContactsBook;
}

/**
 * Settings › Encryption › People (ADR-024 Phase 5, slice 5-1; named People
 * in the L11 plan of 2026-11-25): the people this account shares a project
 * or an invitation with, each Verified or Not verified (or changed), and
 * the mutual comparison that verifies them. Your own contact code is in
 * that comparison and under Advanced, not in the list.
 * Both people read their own 40-digit code (or scan each other's QR code);
 * each side checks the other's against what OpenZCAD shows, then signs the
 * verification into their contacts list with a passkey or the recovery key.
 *
 * On a device whose contacts list no other device confirmed (enrolled with
 * only a passkey or the recovery key), contacts verified elsewhere show as
 * seen, with a way to have another device confirm the list.
 */
export function EncryptionContacts({
  keys,
  account,
  Scanner,
  onConfirmFromDevice
}: {
  keys: E2eeContext;
  account: AccountView;
  /** The camera QR scanner of Settings › Encryption, where available. */
  Scanner?: ComponentType<{ onCode(code: string): void }>;
  /** Asks another device to confirm this one's contacts list. */
  onConfirmFromDevice?: () => void;
}) {
  const ctx = useMemo(() => contactsContext(keys), [keys]);
  const accountKey = toHex(account.list.headHash);
  const [book, setBook] = useState<ContactsBook | null>(() => {
    const last = lastShown<ShownPeople>(account.userId, 'people');
    return last?.head === accountKey ? last.book : null;
  });
  const [error, setError] = useState<string | null>(null);
  /** Why people drawn from the last opening could not be read again. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<ContactView | null>(null);
  const [own, setOwn] = useState<{ hash: Bytes; code: string } | null>(null);
  const [sealing, setSealing] = useState(false);
  const held = useMemo(() => unlockedAccount(account.userId), [account]);
  /** The people are still those of the last opening, not an answer. */
  const unread = useRef(book !== null);
  /** Signatures begun here and still being made, and reads behind the page. */
  const work = useRef({ signed: 0, signing: 0, reads: 0 });
  const show = (next: ContactsBook) => {
    unread.current = false;
    setRefusal(null);
    setBook(next);
    const people: ShownPeople = { head: accountKey, book: next };
    keepShown(held, 'people', people);
  };
  useHoldReveal(book === null && error === null);

  const run = useCallback(
    async (task: () => Promise<void>, signs = false) => {
      if (signs) {
        work.current.signed++;
        work.current.signing++;
      }
      setBusy(true);
      setError(null);
      try {
        await task();
        return true;
      } catch (caught) {
        if (keys.isCurrent?.() === false) return false;
        setError(messageFor(caught));
        return false;
      } finally {
        setBusy(false);
        if (signs) {
          work.current.signing--;
          if (unread.current) void readBehind.current();
        }
      }
    },
    [keys]
  );

  // People drawn from the last opening are read again behind that, with
  // their buttons live. What the read refuses is said until verified people
  // replace the ones it was made behind. Only a signature begun meanwhile
  // drops it: the list it signs can make this answer an old one, which reads
  // as a refusal. A signature that brought no newer people reads again.
  const readBehind = useRef(async () => {});
  readBehind.current = async () => {
    if (work.current.signing > 0) return;
    const { signed } = work.current;
    const read = ++work.current.reads;
    const isCurrent = () =>
      unread.current &&
      work.current.signed === signed &&
      work.current.reads === read &&
      keys.isCurrent?.() !== false;
    try {
      const next = await loadContacts(ctx, account);
      if (isCurrent()) show(next);
    } catch (caught) {
      if (isCurrent()) setRefusal(messageFor(caught));
    }
  };

  const reload = useCallback(
    () =>
      run(async () => {
        show(await loadContacts(ctx, account));
      }),
    // The account view changes with every device-list head.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx, run, accountKey]
  );

  useEffect(() => {
    if (unread.current) void readBehind.current();
    else void reload();
    void ownVerificationCode(account).then(setOwn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  // A Verify action elsewhere (the sharing dialog, an invitation) opens
  // that person's comparison here once the contacts have loaded. The book
  // is read again first: an invitation accepted since it loaded relates
  // someone it does not list yet (decision M2).
  const loaded = book !== null;
  useEffect(() => {
    if (!loaded) return;
    const open = () => {
      const userId = takeContactVerificationRequest();
      if (!userId) return;
      void run(async () => {
        const fresh = await loadContacts(ctx, account);
        show(fresh);
        setView(await inspectContact(ctx, fresh, userId));
      });
    };
    open();
    const stopRequests = subscribeContactVerification(open);
    // Someone accepted or verified elsewhere on this page: read it again.
    const stopChanges = subscribeContactsChanged(() => void reload());
    return () => {
      stopRequests();
      stopChanges();
    };
    // The account view changes with every device-list head.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, ctx, run, reload]);

  const canUsePasskey =
    passkeysAvailable() &&
    account.list.unlockTargets.some((target) => target.kind === 'passkey');
  const verified =
    book?.contacts.filter((contact) => contact.standing === 'verified')
      .length ?? 0;
  const people = book?.contacts.length ?? 0;
  const unconfirmed = book !== null && !book.listConfirmed;
  // A list an older build stored in plaintext (ADR-024 amendment
  // 2026-11-14): sealed at the next signature, or now on request.
  const plaintextList = book?.list?.sealed === null;

  return (
    <>
      <Group
        title="People"
        note={people > 0 ? `${people} · ${verified} verified` : undefined}
      >
        {[...new Set([refusal, error])].map((problem) =>
          problem ? (
            <Notice
              key={problem}
              tone="warning"
              role="alert"
              action={
                <button
                  className="secondary"
                  type="button"
                  onClick={() => void reload()}
                >
                  <RefreshCcw size={13} aria-hidden="true" />
                  Retry
                </button>
              }
            >
              {problem}
            </Notice>
          ) : null
        )}
        {unconfirmed ? (
          <Notice
            tone="info"
            action={
              onConfirmFromDevice ? (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={onConfirmFromDevice}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  Confirm from another device
                </button>
              ) : undefined
            }
          >
            No other device of yours has confirmed this contacts list yet, so
            people you verified elsewhere show as seen.
            {onConfirmFromDevice
              ? null
              : ' Confirm it from another of your devices.'}
          </Notice>
        ) : null}
        {plaintextList ? (
          <Notice
            tone="info"
            action={
              sealing ? undefined : (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setSealing(true)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  Seal contacts list
                </button>
              )
            }
          >
            Your contacts list is stored where the server can read whom you
            verified. Seal it under your account key; nothing in it changes.
            <MoreText summary="Details">
              It is also sealed the next time you verify someone.
            </MoreText>
          </Notice>
        ) : null}
        {plaintextList && sealing && book ? (
          <AuthorizeSignature
            title="Seal your contacts list"
            actionLabel="Seal with recovery key"
            busy={busy}
            canUsePasskey={canUsePasskey}
            onCancel={() => setSealing(false)}
            onAuthorize={async (authorization) => {
              const sealed = await run(async () => {
                show(await sealContactsList(ctx, account, book, authorization));
                notifyContactsChanged();
              }, true);
              if (sealed) setSealing(false);
            }}
          />
        ) : null}
        {!book && !error ? (
          <p className="encryption-loading" role="status">
            Loading people…
          </p>
        ) : null}
        {book && book.contacts.length === 0 ? (
          <SettingRow
            title="No one yet"
            hint="People you share encrypted projects with appear here."
          />
        ) : null}
        {book?.contacts.map((contact) => (
          <SettingRow
            key={contact.userId}
            title={contact.email ?? contact.userId}
            hint={STANDING_HINTS[contact.standing]}
          >
            <div className="encryption-actions">
              <StandingBadge standing={contact.standing} />
              <button
                className="secondary"
                type="button"
                disabled={busy}
                aria-label={`${contact.standing === 'verified' ? 'Check' : 'Verify'} ${contact.email ?? contact.userId}`}
                onClick={() =>
                  void run(async () => {
                    setView(await inspectContact(ctx, book, contact.userId));
                  })
                }
              >
                <ShieldCheck size={14} aria-hidden="true" />
                {contact.standing === 'verified' ? 'Check' : 'Verify…'}
              </button>
            </div>
          </SettingRow>
        ))}
      </Group>
      {view && book && own ? (
        <ContactPanel
          view={view}
          own={own}
          busy={busy}
          canUsePasskey={canUsePasskey}
          Scanner={Scanner}
          onClose={() => setView(null)}
          onSign={(action, authorization) =>
            run(async () => {
              const next =
                action === 'verify'
                  ? await verifyContact(ctx, account, book, view, authorization)
                  : action === 'key-changed'
                    ? await recordKeyChange(
                        ctx,
                        account,
                        book,
                        view.userId,
                        authorization
                      )
                    : await untrustContact(
                        ctx,
                        account,
                        book,
                        view.userId,
                        authorization
                      );
              show(next);
              setView(await inspectContact(ctx, next, view.userId));
              notifyContactsChanged();
            }, true)
          }
        />
      ) : null}
    </>
  );
}

const STANDING_HINTS: Record<ContactStanding, string> = {
  verified: 'Verified: you compared codes with them.',
  trusted:
    'Not verified: you trusted their keys when you first shared. Compare codes to verify them.',
  'key-changed': 'Their key changed. Compare codes again before sharing.',
  untrusted: 'You stopped trusting their key.',
  seen: 'Seen, not verified. Compare codes before sharing.',
  'not-checked': 'Not checked yet.'
};

/** Every person reads Verified or Not verified, unless something changed. */
function StandingBadge({ standing }: { standing: ContactStanding }) {
  switch (standing) {
    case 'verified':
      return <Status tone="good">Verified</Status>;
    case 'trusted':
      return <Status>Not verified</Status>;
    case 'key-changed':
      return <Status tone="warning">Key changed</Status>;
    case 'untrusted':
      return <Status tone="warning">Not trusted</Status>;
    default:
      return <Status>Not verified</Status>;
  }
}

/**
 * Your own contact code, for Settings › Encryption › Advanced: the code
 * people compare with you to verify you. The verify panel shows it too.
 */
export function OwnContactCode({ account }: { account: AccountView }) {
  const [own, setOwn] = useState<{ hash: Bytes; code: string } | null>(null);
  const head = toHex(account.list.headHash);
  useEffect(() => {
    let live = true;
    void ownVerificationCode(account).then((next) => {
      if (live) setOwn(next);
    });
    return () => {
      live = false;
    };
    // The account view changes with every device-list head.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head]);
  return (
    <SettingRow
      title="Your contact code"
      hint="People compare this code to verify you."
      details={{
        summary: 'More',
        body: 'Read it to them, or let them scan it. It covers your devices, so it changes when they do.'
      }}
    >
      {own ? (
        <ContactCode
          label="Your contact code"
          code={own.code}
          hash={own.hash}
        />
      ) : null}
    </SettingRow>
  );
}

function messageFor(error: unknown): string {
  if (
    error instanceof ContactsError ||
    error instanceof EncryptionFlowError ||
    error instanceof E2eeApiError ||
    error instanceof PasskeyError
  ) {
    if (error instanceof E2eeApiError && error.status === 503) {
      return 'Contacts are unavailable until the service is updated.';
    }
    return error.message;
  }
  if (error instanceof Error && error.name === 'E2eeError') {
    return `The keys did not verify: ${error.message}`;
  }
  return 'Contacts are unavailable. Check your connection and retry.';
}

/** A code people compare: digit groups, with its QR form one click away. */
function ContactCode({
  label,
  code,
  hash
}: {
  label: string;
  code: string;
  hash: Bytes;
}) {
  const [showQr, setShowQr] = useState(false);
  const { path, size } = useMemo(
    () => qrSvgPath(encodeQr(contactScanText(hash))),
    [hash]
  );
  return (
    <div className="encryption-scan">
      <code className="encryption-code" aria-label={label}>
        {code}
      </code>
      {showQr ? (
        <svg
          className="encryption-qr"
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`${label} as a QR code`}
          shapeRendering="crispEdges"
        >
          <rect width={size} height={size} fill="#fff" />
          <path d={path} fill="#000" />
        </svg>
      ) : null}
      <button
        className="secondary"
        type="button"
        onClick={() => setShowQr(!showQr)}
      >
        {showQr ? 'Hide QR code' : 'Show QR code'}
      </button>
    </div>
  );
}

type SignAction = 'verify' | 'key-changed' | 'untrust';

function ContactPanel({
  view,
  own,
  busy,
  canUsePasskey,
  Scanner,
  onClose,
  onSign
}: {
  view: ContactView;
  own: { hash: Bytes; code: string };
  busy: boolean;
  canUsePasskey: boolean;
  Scanner?: ComponentType<{ onCode(code: string): void }>;
  onClose(): void;
  onSign(
    action: SignAction,
    authorization: UnlockAuthorization
  ): Promise<boolean>;
}) {
  const name = view.email ?? view.userId;
  const [confirming, setConfirming] = useState<SignAction | null>(null);
  const [scan, setScan] = useState('');
  const [scanResult, setScanResult] = useState<'match' | 'mismatch' | null>(
    null
  );
  const checkScan = (text: string) => {
    const scanned = parseContactScan(text);
    setScanResult(
      scanned && view.codeHash && toHex(scanned) === toHex(view.codeHash)
        ? 'match'
        : 'mismatch'
    );
  };
  return (
    <Group title={`Verify ${name}`}>
      {view.keyChanged ? (
        <Notice tone="warning" role="alert">
          {name}’s key changed. They are not verified, and nothing new is shared
          with them, until you compare codes again.
        </Notice>
      ) : null}
      {view.status === 'no-keys' ? (
        <Notice tone="info">
          {name} has not set up encryption yet, so there is nothing to compare.
        </Notice>
      ) : (
        <>
          <Notice tone="info">
            Compare both codes with {name} in person or on a call: they read
            theirs, you read yours. Verify only if both match.
          </Notice>
          <SettingRow
            title="Their code"
            hint={
              view.status === 'verified'
                ? 'Verified. It changes when they add or remove a device.'
                : 'What OpenZCAD received for them. It must match what they read to you.'
            }
          >
            {view.code && view.codeHash ? (
              <ContactCode
                label={`${name}’s contact code`}
                code={view.code}
                hash={view.codeHash}
              />
            ) : null}
          </SettingRow>
          <SettingRow
            title="Your code"
            hint="Read it to them, or let them scan it."
          >
            <ContactCode
              label="Your code to read"
              code={own.code}
              hash={own.hash}
            />
          </SettingRow>
          <SettingRow
            title="Scan their QR code"
            hint="Scan their screen, or paste what a scanner read."
          >
            <div className="encryption-scan-entry">
              {Scanner ? (
                <Scanner
                  onCode={(code) => {
                    setScan(code);
                    checkScan(code);
                  }}
                />
              ) : null}
              <input
                className="settings-text-wide"
                value={scan}
                aria-label="Scanned contact code"
                autoComplete="off"
                spellCheck={false}
                placeholder="OZC1:…"
                onChange={(event) => {
                  setScan(event.target.value);
                  setScanResult(null);
                }}
              />
              <button
                className="secondary"
                type="button"
                disabled={scan.trim() === ''}
                onClick={() => checkScan(scan)}
              >
                Compare
              </button>
              {scanResult === 'match' ? (
                <Status tone="good">QR codes match</Status>
              ) : scanResult === 'mismatch' ? (
                <Status tone="warning">QR codes do not match</Status>
              ) : null}
            </div>
          </SettingRow>
        </>
      )}
      {confirming ? (
        <AuthorizeSignature
          title={
            confirming === 'verify'
              ? `Verify ${name}`
              : confirming === 'key-changed'
                ? `Record ${name}’s key change`
                : `Stop trusting ${name}`
          }
          actionLabel={
            confirming === 'verify'
              ? 'Verify contact'
              : confirming === 'key-changed'
                ? 'Record key change'
                : 'Stop trusting'
          }
          busy={busy}
          canUsePasskey={canUsePasskey}
          onCancel={() => setConfirming(null)}
          onAuthorize={async (authorization) => {
            if (await onSign(confirming, authorization)) setConfirming(null);
          }}
        />
      ) : (
        <div className="settings-button-row">
          {view.list && view.status !== 'verified' ? (
            <button
              className="primary"
              type="button"
              disabled={busy || scanResult === 'mismatch'}
              onClick={() => setConfirming('verify')}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              Codes match — verify
            </button>
          ) : null}
          {view.keyChangeUnsigned ? (
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => setConfirming('key-changed')}
            >
              Record key change
            </button>
          ) : null}
          {view.status === 'verified' ? (
            <button
              className="secondary danger"
              type="button"
              disabled={busy}
              onClick={() => setConfirming('untrust')}
            >
              Stop trusting
            </button>
          ) : null}
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      )}
    </Group>
  );
}

/** A recovery key or a passkey opens the identity key for one signature. */
function AuthorizeSignature({
  title,
  actionLabel,
  busy,
  canUsePasskey,
  onCancel,
  onAuthorize
}: {
  title: string;
  actionLabel: string;
  busy: boolean;
  canUsePasskey: boolean;
  onCancel(): void;
  onAuthorize(authorization: UnlockAuthorization): Promise<void>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="encryption-approve" aria-label={title} role="group">
      {error ? (
        <Notice tone="warning" role="alert">
          {error}
        </Notice>
      ) : null}
      <SettingRow
        title="Recovery key to confirm"
        hint="Opens your identity key to sign your contacts list, then it is forgotten."
      >
        <RecoveryKeyInput
          className="settings-text-wide"
          value={text}
          aria-label="Recovery key"
          placeholder="XXXX-XXXX-…"
          onChange={(event) => setText(event.target.value)}
        />
      </SettingRow>
      <div className="settings-button-row">
        <button
          className="primary"
          type="button"
          disabled={busy || text.trim() === ''}
          onClick={() =>
            void (async () => {
              setError(null);
              let secret: Bytes;
              try {
                secret = await parseRecoveryKey(text);
              } catch {
                setError(
                  'That is not a recovery key. Check it for typos: it is 56 letters and digits in groups of four.'
                );
                return;
              }
              try {
                await onAuthorize(secret);
                setText('');
              } finally {
                secret.fill(0);
              }
            })()
          }
        >
          {actionLabel}
        </button>
        {canUsePasskey ? (
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => void onAuthorize('passkey')}
          >
            Confirm with passkey
          </button>
        ) : null}
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
