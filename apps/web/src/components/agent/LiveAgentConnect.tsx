import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent
} from 'react';
import { createPortal } from 'react-dom';
import { Bot } from 'lucide-react';
import type { AgentScope } from '@openzcad/agent-api';
import {
  agentConnectState,
  clearAgentConnectRequest,
  dismissAgentConnectHandoff,
  subscribeAgentConnect,
  type AgentConnectRequest
} from '../../lib/agent/agentConnectLink';
import { loadRelayAgentPipe } from '../../lib/agent/agentRelay';
import {
  liveAgentConnections,
  type LiveAgentConnectionView
} from '../../lib/agent/liveAgentConnections';
import {
  allowLiveAgentConsent,
  checkLiveAgentConsent,
  holdLiveAgentGrant
} from '../../lib/agent/liveAgentConsent';
import type { LiveAgentHost } from '../../lib/agent/liveAgentWorkspace';
import { latestLiveAgentHost } from '../../lib/agent/inProcessAgentPipe';
import { LIVE_AGENT_PROJECT_EPOCH_CHANGED } from '../../lib/agent/useLiveAgentProjectEpoch';
import {
  LIVE_AGENT_CONSENT_STOPPED_EVENT,
  isLiveAgentStop
} from '../../lib/agent/liveAgentConsentStops';
import {
  LIVE_AGENT_GRANT_CHANGED,
  isLiveAgentGrantKey
} from '../../lib/agent/liveAgentGrants';
import { useModalFocus } from '../../lib/useModalFocus';
import { LiveAgentConsentDialog } from './LiveAgentConsentDialog';

/** The open project, as the connect card names it. */
export interface LiveAgentProject {
  readonly id: string;
  readonly name: string;
  /** An end-to-end encrypted project: the agent needs consent (D3). */
  readonly encrypted: boolean;
}

export interface LiveAgentConnectProps {
  /** The app's live agent host as of its latest render. */
  host(): LiveAgentHost | null;
  project: LiveAgentProject | null;
  /** The signed-in account, or null. */
  userId: string | null;
  /** Why this user cannot connect an agent to the open project, if so. */
  refusal: LiveAgentRefusal | null;
}

/**
 * Why the open project takes no agent: a share link, a viewer's role, or
 * an encrypted project not settled as one on this device (a device copy,
 * unsettled encryption: no consent can be stored for it). Worded here, out
 * of the entry chunk.
 */
export type LiveAgentRefusal = 'share' | 'viewer' | 'unsettled';

const REFUSALS: Record<LiveAgentRefusal, string> = {
  share: 'This project is open from a share link',
  viewer: 'You can view this project but not edit it',
  unsettled:
    'This project must stay encrypted and isn’t settled as an encrypted project on this device'
};

export const SCOPE_CHOICES: readonly {
  scope: AgentScope;
  label: string;
  detail: string;
}[] = [
  {
    scope: 'read',
    label: 'Read',
    detail: 'Reads the project, your selection and the view.'
  },
  {
    scope: 'preflight',
    label: 'Preflight',
    detail: 'Also checks changes and shows them to you as a preview.'
  },
  {
    scope: 'edit',
    label: 'Edit',
    detail: 'Also applies changes, each one a step you can undo.'
  }
];

export function scopeLabel(scope: AgentScope | null): string {
  return SCOPE_CHOICES.find((choice) => choice.scope === scope)?.label ?? '';
}

function agentName(view: Pick<LiveAgentConnectionView, 'clientName'>): string {
  return view.clientName ?? 'An unnamed agent';
}

/** The pairing in a link fragment, checked as the channel protocol parses it. */
async function pairingOf(
  fragment: string
): Promise<{ slotId: string; secret: Uint8Array } | null> {
  try {
    const { parseAgentChannelFragment } =
      await import('@openzcad/crypto/post-quantum');
    const pairing = parseAgentChannelFragment(fragment);
    return { slotId: fragment.split('.')[0]!, secret: pairing.secret };
  } catch {
    return null;
  }
}

/**
 * The live agent bridge in the app (L21 slice B5): the connect card, the
 * fallback connect code and its comparison, an encrypted project's
 * consent, and the connected pill. Loaded behind the lazy boundary only
 * once a link, a code request or a connection exists.
 */
export function LiveAgentConnect({
  host,
  project,
  userId,
  refusal: refusalCode
}: LiveAgentConnectProps) {
  const refusal = refusalCode ? REFUSALS[refusalCode] : null;
  const state = useSyncExternalStore(subscribeAgentConnect, agentConnectState);
  const connections = useSyncExternalStore(
    liveAgentConnections.subscribe,
    liveAgentConnections.list
  );
  const projectId = project?.id ?? null;
  // The same project can turn encrypted while it is open: a session that
  // started without consent ends then, and connecting again asks for it.
  const encrypted = project?.encrypted ?? false;
  useEffect(() => {
    const refresh = () => liveAgentConnections.refresh(projectId, encrypted);
    refresh();
    // Child effects can run before the App bumps its epoch. Refresh again
    // after that bump, even when the combined consent flag stayed true.
    window.addEventListener(LIVE_AGENT_PROJECT_EPOCH_CHANGED, refresh);
    return () =>
      window.removeEventListener(LIVE_AGENT_PROJECT_EPOCH_CHANGED, refresh);
  }, [projectId, encrypted]);
  // Signing out ends every session: the relay ends them too, later.
  useEffect(() => {
    if (!userId) liveAgentConnections.closeAll();
  }, [userId]);
  // Losing the right to connect (made a viewer, a share link, encryption
  // unsettled) ends a pending card and a running session alike.
  useEffect(() => liveAgentConnections.block(refusal), [refusal]);
  // A Revoke of the agent's consent on an encrypted project (Settings ›
  // Encryption; never the assistant's Stop): in this tab it names the
  // project; another tab's writes its mark. Every session on that project
  // ends, while the rest verify again.
  useEffect(() => {
    const stopped = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: unknown }>).detail;
      liveAgentConnections.consentStopped(
        typeof detail?.projectId === 'string' ? detail.projectId : null
      );
    };
    const changed = () => liveAgentConnections.grantsChanged();
    const storage = (event: StorageEvent) => {
      if (isLiveAgentGrantKey(event.key)) changed();
      // Storage cleared (`key` null): verify again. An Allow's value there
      // is not a Revoke; a Revoke's flag in the room key is one.
      if (event.key === null) liveAgentConnections.consentStopped(null);
      else if (isLiveAgentStop(event.key, event.newValue))
        liveAgentConnections.consentStopped(null, {
          key: event.key,
          newValue: event.newValue
        });
    };
    window.addEventListener(LIVE_AGENT_CONSENT_STOPPED_EVENT, stopped);
    window.addEventListener(LIVE_AGENT_GRANT_CHANGED, changed);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(LIVE_AGENT_CONSENT_STOPPED_EVENT, stopped);
      window.removeEventListener(LIVE_AGENT_GRANT_CHANGED, changed);
      window.removeEventListener('storage', storage);
    };
  }, []);

  const request = state.request;
  const ready = Boolean(project && userId && !refusal);
  // Once per request, StrictMode's second effect run included.
  const handled = useRef(0);
  useEffect(() => {
    if (request?.kind !== 'link' || !ready || handled.current === request.id)
      return;
    handled.current = request.id;
    void pairingOf(request.fragment).then((pairing) => {
      // The connection exists before the request clears, so this UI
      // stays mounted in between.
      if (pairing) void liveAgentConnections.open({ path: 'link', ...pairing });
      else
        liveAgentConnections.refuse(
          'This agent link isn’t valid. Ask the agent to connect again.'
        );
      clearAgentConnectRequest(request.id);
    });
  }, [request, ready]);

  const pending = connections.find(
    (view) =>
      view.phase === 'opening' ||
      view.phase === 'comparing' ||
      view.phase === 'approving' ||
      view.phase === 'consenting'
  );
  const shown = connections.filter(
    (view) =>
      view.phase === 'connected' ||
      view.phase === 'paused' ||
      view.phase === 'ended'
  );

  return (
    <>
      {state.handedOff ? (
        <Notice
          title="Sent to your open OpenZCAD tab"
          onClose={dismissAgentConnectHandoff}
        >
          Approve the agent there. You can close this tab.
        </Notice>
      ) : null}
      {request && !ready ? (
        <RequestRefused
          request={request}
          reason={
            !userId
              ? 'Sign in to connect an agent to a project, then ask the agent to connect again.'
              : refusal
                ? `${refusal}. Only people who can edit it can connect an agent.`
                : 'Open a project, and the agent’s request appears there.'
          }
        />
      ) : null}
      {request?.kind === 'code' && ready ? (
        <ConnectCodeDialog requestId={request.id} />
      ) : null}
      {pending && !request ? (
        <ConnectCard
          view={pending}
          project={project}
          userId={userId}
          host={host}
        />
      ) : null}
      {shown.length ? (
        <div className="live-agent-pills" aria-label="Connected agents">
          {shown.map((view) => (
            <AgentPill key={view.id} view={view} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function Notice({
  title,
  children,
  onClose
}: {
  title: string;
  children: React.ReactNode;
  onClose(): void;
}) {
  return (
    <div className="live-agent-notice" role="status">
      <Bot size={16} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
      <button type="button" className="secondary" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

function RequestRefused({
  request,
  reason
}: {
  request: AgentConnectRequest;
  reason: string;
}) {
  return (
    <Notice
      title={
        request.kind === 'link'
          ? 'An agent wants to connect'
          : 'Connect an agent with a code'
      }
      onClose={() => clearAgentConnectRequest(request.id)}
    >
      {reason}
    </Notice>
  );
}

function Modal({
  label,
  children,
  onEscape
}: {
  label: string;
  children: React.ReactNode;
  onEscape(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { autoFocus: true });
  return createPortal(
    <div className="modal-backdrop confirm-backdrop">
      <div
        ref={ref}
        className="live-agent-card oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onEscape();
          }
        }}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}

/** The Agent menu's fallback: the connect code the agent gave the user. */
function ConnectCodeDialog({ requestId }: { requestId: number }) {
  const inputId = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const module = await loadRelayAgentPipe();
      if (!module) {
        setError('Live agents aren’t available in this version of OpenZCAD.');
        return;
      }
      const slotId = module.parseAgentConnectCode(code);
      if (!slotId) {
        setError('That isn’t a connect code. Copy it again from the agent.');
        return;
      }
      clearAgentConnectRequest(requestId);
      void liveAgentConnections.open({ path: 'code', slotId, secret: null });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      label="Connect an agent with a code"
      onEscape={() => clearAgentConnectRequest(requestId)}
    >
      <form
        className="live-agent-form"
        onSubmit={(event) => void submit(event)}
      >
        <h2>Connect an agent with a code</h2>
        <p>
          Use this when the agent couldn’t open a browser. Ask it to connect to
          OpenZCAD, then enter the connect code it gives you.
        </p>
        <label htmlFor={inputId}>Connect code</label>
        <input
          id={inputId}
          className="live-agent-code-input"
          autoComplete="off"
          spellCheck={false}
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p className="live-agent-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="oz-dialog-footer">
          <button
            type="button"
            className="secondary"
            onClick={() => clearAgentConnectRequest(requestId)}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || !code.trim()}
          >
            Connect
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The session's recurring check that its consent still verifies. */
function consentCheck(userId: string, projectId: string) {
  return {
    current: holdLiveAgentGrant(userId, projectId),
    check: async () =>
      (await checkLiveAgentConsent(userId, projectId)).kind === 'allowed'
  };
}

function ConnectCard({
  view,
  project,
  userId,
  host
}: {
  view: LiveAgentConnectionView;
  project: LiveAgentProject | null;
  userId: string | null;
  host(): LiveAgentHost | null;
}) {
  const [scope, setScope] = useState<AgentScope>('preflight');
  const [consent, setConsent] = useState<{
    floor: number;
    error: string | null;
  } | null>(null);
  const decline = () => liveAgentConnections.disconnect(view.id);
  const release = () =>
    void liveAgentConnections.release(
      view.id,
      latestLiveAgentHost(host),
      view.phase === 'consenting' && userId && view.projectId
        ? consentCheck(userId, view.projectId)
        : undefined
    );

  // An encrypted project asks before the session exists: nothing is sent
  // to the agent until a verified record permits it.
  useEffect(() => {
    if (view.phase !== 'consenting' || !userId || !view.projectId) return;
    let live = true;
    void checkLiveAgentConsent(userId, view.projectId).then((check) => {
      if (!live) return;
      if (check.kind === 'allowed') release();
      else if (check.kind === 'ask')
        setConsent({ floor: check.floor, error: null });
      else liveAgentConnections.fail(view.id, check.reason);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.phase, view.id, view.projectId, userId]);

  if (view.phase === 'consenting') {
    if (!consent) return null;
    return (
      <LiveAgentConsentDialog
        clientName={view.clientName}
        error={consent.error}
        onCancel={decline}
        onAllow={async () => {
          try {
            const allowed = await allowLiveAgentConsent(
              userId!,
              view.projectId!,
              consent.floor
            );
            if (allowed) release();
            else
              setConsent({
                ...consent,
                error:
                  'Access remains stopped. If this permission was renewed, review it and select Allow again. Otherwise try again.'
              });
          } catch (error) {
            setConsent({
              ...consent,
              error:
                error instanceof Error && error.message
                  ? error.message
                  : 'Your choice could not be saved. Try again.'
            });
          }
        }}
      />
    );
  }

  return (
    <Modal label="Connect an agent" onEscape={decline}>
      <h2>
        <Bot size={16} aria-hidden="true" />
        Connect an agent to {project?.name ?? 'this project'}?
      </h2>
      {view.phase === 'opening' ? (
        <p role="status">Connecting to the agent…</p>
      ) : view.phase === 'comparing' ? (
        <>
          <p>
            The connect code went through the agent’s AI model, so check the
            connection first. The agent shows a code too. Continue only if both
            codes are exactly the same.
          </p>
          <p className="live-agent-code" aria-label="Comparison code">
            {view.comparisonCode}
          </p>
        </>
      ) : (
        <>
          <p className="live-agent-client">
            <strong>{agentName(view)}</strong>{' '}
            <span className="live-agent-unverified">
              name reported by the agent, not verified
            </span>
          </p>
          <fieldset className="live-agent-scopes">
            <legend>What the agent may do</legend>
            {SCOPE_CHOICES.map((choice) => (
              <label key={choice.scope}>
                <input
                  type="radio"
                  name={`live-agent-scope-${view.id}`}
                  value={choice.scope}
                  checked={scope === choice.scope}
                  onChange={() => setScope(choice.scope)}
                />
                <span>
                  <strong>{choice.label}</strong> <small>{choice.detail}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <p>
            It works on this project only, while it stays open in this tab. You
            can disconnect it at any time.
          </p>
        </>
      )}
      <div className="oz-dialog-footer">
        <button type="button" className="secondary" onClick={decline}>
          {view.phase === 'comparing' ? 'Codes differ' : 'Decline'}
        </button>
        {view.phase === 'comparing' ? (
          <button
            type="button"
            className="primary"
            onClick={() => liveAgentConnections.confirmComparison(view.id)}
          >
            Codes match
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={view.phase !== 'approving' || !project}
            onClick={() => {
              if (!project) return;
              liveAgentConnections.approve(view.id, scope, {
                id: project.id,
                name: project.name,
                consent: project.encrypted
              });
              if (!project.encrypted) release();
            }}
          >
            Approve
          </button>
        )}
      </div>
    </Modal>
  );
}

function AgentPill({ view }: { view: LiveAgentConnectionView }) {
  const status =
    view.phase === 'ended'
      ? view.message
      : view.phase === 'paused'
        ? `Paused: ${view.projectName ?? 'its project'} is no longer open. Disconnect, then connect again from the project.`
        : view.waiting
          ? 'Waiting while you work.'
          : null;
  return (
    <div className="live-agent-pill" role="status" data-phase={view.phase}>
      <Bot size={14} aria-hidden="true" />
      <span className="live-agent-pill-name">
        {agentName(view)}
        {view.phase !== 'ended' ? ` · ${scopeLabel(view.scope)}` : ''}
      </span>
      {status ? <span className="live-agent-pill-status">{status}</span> : null}
      {view.phase === 'ended' ? (
        <button
          type="button"
          className="live-agent-pill-action"
          onClick={() => liveAgentConnections.dismiss(view.id)}
        >
          Dismiss
        </button>
      ) : (
        <button
          type="button"
          className="live-agent-pill-action"
          aria-label={`Disconnect ${agentName(view)}`}
          onClick={() => liveAgentConnections.disconnect(view.id)}
        >
          Disconnect
        </button>
      )}
    </div>
  );
}
