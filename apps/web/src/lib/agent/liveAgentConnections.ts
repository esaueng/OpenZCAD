import type { AgentPipe, AgentScope } from '@openzcad/agent-api';
import { isLiveAgentStopFor } from './liveAgentConsentStops';
import { setAgentConnectConnections } from './agentConnectLink';
import {
  loadRelayAgentPipe,
  relayClosedMessage,
  relayErrorMessage,
  type RelayAgentPipe,
  type RelayAgentPipeModule
} from './agentRelay';
import type { LiveAgentSession } from './liveAgentSession';
import type { LiveAgentHost } from './liveAgentWorkspace';

/**
 * The tab's live agent connections (L21 slice B5): each one from its
 * relay channel through the user's approval to a running session.
 *
 * Nothing the agent sends reaches a server until the user has approved the
 * connection with a scope, confirmed the comparison code on the fallback
 * path, and, on an encrypted project, allowed the agent's consent. Until
 * then the agent's messages are held here, unanswered, and the session
 * that would answer them does not exist, so no tool is listed or run and
 * nothing from the project is sent.
 */

export type LiveAgentPhase =
  /** Claiming the slot and running the handshake. */
  | 'opening'
  /** Fallback path: the user compares the code with the agent's. */
  | 'comparing'
  /** The connect card: the user picks the scope. */
  | 'approving'
  /** An encrypted project's consent is being asked. */
  | 'consenting'
  | 'connected'
  /** The project it was bound to is no longer open. */
  | 'paused'
  | 'ended';

export interface LiveAgentConnectionView {
  readonly id: number;
  readonly path: 'link' | 'code';
  readonly phase: LiveAgentPhase;
  readonly comparisonCode: string | null;
  /** The agent's self-reported `clientInfo.name`: unverified. */
  readonly clientName: string | null;
  readonly scope: AgentScope | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  /** The last tool call answered `busy`: the agent waits for the user. */
  readonly waiting: boolean;
  /** Why it ended, or an error to show. */
  readonly message: string | null;
}

/** Messages held before approval; more ends the connection. */
export const MAX_HELD_AGENT_MESSAGES = 32;
/** The longest client name shown. */
const MAX_CLIENT_NAME = 64;

interface Held {
  message: string;
  done: () => void;
}

interface Connection {
  view: LiveAgentConnectionView;
  abort: AbortController;
  relay: RelayAgentPipe | null;
  session: LiveAgentSession | null;
  held: Held[];
  /** Messages are passed to the session in order, one at a time. */
  queue: Promise<void>;
  /** An encrypted project's consent, verified again while in use. */
  consent: ConsentHold | null;
}

/** How an encrypted project's session keeps checking its consent. */
export interface LiveAgentConsentCheck {
  /** Reads and verifies the record again; true while it still permits. */
  check(): Promise<boolean>;
}

interface ConsentHold extends LiveAgentConsentCheck {
  projectId: string;
  verifiedAt: number;
}

/** Read through a call: TypeScript keeps an earlier narrowing across awaits. */
function ended(connection: Connection): boolean {
  return connection.view.phase === 'ended';
}

/** A tool call after this long verifies the consent record again. */
export const LIVE_AGENT_CONSENT_RECHECK_MS = 60_000;
const CONSENT_WITHDRAWN =
  'Disconnected: access to this encrypted project was withdrawn.';

export interface LiveAgentConnectionsOptions {
  loadRelay?: () => Promise<RelayAgentPipeModule | null>;
  createSession?: (options: {
    host: LiveAgentHost;
    scope: AgentScope;
    send(message: string): void;
  }) => Promise<LiveAgentSession>;
  now?: () => number;
  /** Reports how many connections exist (the entry chunk's mount flag). */
  report?: (count: number) => void;
}

/** A self-reported name, cut to printable text of a bounded length. */
export function cleanClientName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Control, zero-width and bidirectional-override characters dropped.
  const text = Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return !(
        code < 0x20 ||
        (code >= 0x7f && code <= 0x9f) ||
        (code >= 0x200b && code <= 0x200f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2066 && code <= 0x2069)
      );
    })
    .join('')
    .trim();
  if (!text) return null;
  return text.length > MAX_CLIENT_NAME
    ? `${text.slice(0, MAX_CLIENT_NAME - 1)}…`
    : text;
}

/** The `clientInfo.name` of an `initialize` request, or null. */
export function initializeClientName(message: string): string | null {
  if (!message.includes('"initialize"')) return null;
  try {
    const value = JSON.parse(message) as {
      method?: unknown;
      params?: { clientInfo?: { name?: unknown } };
    };
    return value?.method === 'initialize'
      ? cleanClientName(value.params?.clientInfo?.name)
      : null;
  } catch {
    return null;
  }
}

/** Whether an answer is a tool call refused as `busy`, or null if no result. */
function answerBusy(message: string): boolean | null {
  if (!message.includes('"result"')) return null;
  if (!message.includes('"busy"')) return false;
  try {
    const value = JSON.parse(message) as {
      result?: { structuredContent?: { error?: unknown } };
    };
    return value?.result?.structuredContent?.error === 'busy';
  } catch {
    return false;
  }
}

const defaultCreateSession: NonNullable<
  LiveAgentConnectionsOptions['createSession']
> = async ({ host, scope, send }) => {
  const { createLiveAgentSession } = await import('./liveAgentSession');
  return createLiveAgentSession({ host, scope, send });
};

export class LiveAgentConnections {
  private readonly connections = new Map<number, Connection>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly LiveAgentConnectionView[] = [];
  private nextId = 1;
  /** Why this tab may not connect an agent now (a viewer), or null. */
  private blocked: string | null = null;

  constructor(private readonly options: LiveAgentConnectionsOptions = {}) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  list = (): readonly LiveAgentConnectionView[] => this.snapshot;

  private changed(): void {
    this.snapshot = [...this.connections.values()].map((c) => c.view);
    (this.options.report ?? setAgentConnectConnections)(this.connections.size);
    this.listeners.forEach((listener) => listener());
  }

  private set(connection: Connection, next: Partial<LiveAgentConnectionView>) {
    connection.view = { ...connection.view, ...next };
    this.changed();
  }

  /**
   * Opens the relay channel for a link (`secret` set) or a connect code
   * (`secret` null) and holds the agent's messages for the card.
   */
  async open(input: {
    path: 'link' | 'code';
    slotId: string;
    secret: Uint8Array | null;
  }): Promise<number> {
    const id = this.nextId++;
    const connection: Connection = {
      view: this.blank(id, input.path),
      abort: new AbortController(),
      relay: null,
      session: null,
      held: [],
      queue: Promise.resolve(),
      consent: null
    };
    this.connections.set(id, connection);
    this.changed();
    if (this.blocked) {
      this.finish(connection, `${this.blocked}.`);
      input.secret?.fill(0);
      return id;
    }
    try {
      const module = await (this.options.loadRelay ?? loadRelayAgentPipe)();
      if (!module)
        throw new Error(
          'Live agents aren’t available in this version of OpenZCAD.'
        );
      if (connection.abort.signal.aborted) return id;
      const relay = await module.openRelayAgentPipe({
        slotId: input.slotId,
        secret: input.secret,
        signal: connection.abort.signal
      });
      if (connection.abort.signal.aborted) {
        relay.pipe.close();
        return id;
      }
      connection.relay = relay;
      relay.serve(this.gate(connection));
      void relay.clientInfo?.then(
        (info) => {
          const name = cleanClientName(info?.name);
          if (name && connection.view.phase !== 'ended')
            this.set(connection, { clientName: name });
        },
        () => undefined
      );
      void relay.closed.then(({ reason }) => this.ended(connection, reason));
      this.set(connection, {
        comparisonCode: relay.comparisonCode,
        phase: relay.comparisonCode !== null ? 'comparing' : 'approving'
      });
    } catch (error) {
      if (!connection.abort.signal.aborted)
        this.finish(connection, relayErrorMessage(error));
    } finally {
      input.secret?.fill(0);
    }
    return id;
  }

  /** Shows a connection that never opened (an invalid link). */
  refuse(message: string): void {
    const id = this.nextId++;
    this.connections.set(id, {
      view: { ...this.blank(id, 'link'), phase: 'ended', message },
      abort: new AbortController(),
      relay: null,
      session: null,
      held: [],
      queue: Promise.resolve(),
      consent: null
    });
    this.changed();
  }

  private blank(id: number, path: 'link' | 'code'): LiveAgentConnectionView {
    return {
      id,
      path,
      phase: 'opening',
      comparisonCode: null,
      clientName: null,
      scope: null,
      projectId: null,
      projectName: null,
      waiting: false,
      message: null
    };
  }

  /** The server end the relay hands the agent's messages to. */
  private gate(connection: Connection): AgentPipe {
    return {
      get closed() {
        return connection.view.phase === 'ended';
      },
      close: () => this.disconnect(connection.view.id),
      receive: (message) => {
        if (connection.view.phase === 'ended') return Promise.resolve();
        if (connection.session) return this.forward(connection, message);
        const name = initializeClientName(message);
        if (name && connection.view.clientName === null)
          this.set(connection, { clientName: name });
        if (connection.held.length >= MAX_HELD_AGENT_MESSAGES) {
          this.finish(
            connection,
            'The agent sent too many messages before it was approved.'
          );
          return Promise.resolve();
        }
        return new Promise<void>((done) => {
          connection.held.push({ message, done });
        });
      }
    };
  }

  private forward(connection: Connection, message: string): Promise<void> {
    const run = connection.queue.then(async () => {
      if (!connection.session || connection.view.phase === 'ended') return;
      // Any message on an encrypted project runs only while its consent
      // still verifies: a revocation on another device ends it here. Not
      // only a tools/call by its raw text: JSON can spell a method many ways.
      const consent = connection.consent;
      if (
        consent &&
        (this.options.now ?? Date.now)() - consent.verifiedAt >=
          LIVE_AGENT_CONSENT_RECHECK_MS
      ) {
        const permitted = await consent.check().catch(() => false);
        if (!permitted) {
          this.finish(connection, CONSENT_WITHDRAWN);
          return;
        }
        consent.verifiedAt = (this.options.now ?? Date.now)();
      }
      const session = connection.session;
      if (!session || ended(connection)) return;
      await session.pipe.receive(message);
    });
    connection.queue = run.catch(() => undefined);
    return run;
  }

  /** Fallback path: the user saw the same code on both ends. */
  confirmComparison(id: number): void {
    const connection = this.connections.get(id);
    if (!connection?.relay || connection.view.phase !== 'comparing') return;
    connection.relay.confirm();
    this.set(connection, { phase: 'approving' });
  }

  /** The card's Approve: the scope is the user's, never the agent's. */
  approve(
    id: number,
    scope: AgentScope,
    project: { id: string; name: string; consent: boolean }
  ): void {
    const connection = this.connections.get(id);
    if (!connection || connection.view.phase !== 'approving') return;
    this.set(connection, {
      scope,
      projectId: project.id,
      projectName: project.name,
      phase: project.consent ? 'consenting' : 'approving'
    });
  }

  /**
   * Starts the session for an approved connection, then passes it the
   * agent's held messages in order. `host` must still hold the project
   * the user approved.
   */
  async release(
    id: number,
    host: LiveAgentHost,
    /** Required for a connection approved with consent. */
    consent?: LiveAgentConsentCheck
  ): Promise<void> {
    const connection = this.connections.get(id);
    const view = connection?.view;
    if (
      !connection?.relay ||
      !view?.scope ||
      (view.phase !== 'approving' && view.phase !== 'consenting')
    )
      return;
    if (host.document()?.projectId !== view.projectId) {
      this.finish(
        connection,
        'The project changed before the agent was connected. Ask the agent to connect again.'
      );
      return;
    }
    if (view.phase === 'consenting' && !consent) return;
    connection.consent =
      view.phase === 'consenting' && consent
        ? {
            check: consent.check,
            projectId: view.projectId,
            verifiedAt: (this.options.now ?? Date.now)()
          }
        : null;
    const relay = connection.relay;
    const session = await (this.options.createSession ?? defaultCreateSession)({
      host,
      scope: view.scope,
      send: (message) => {
        if (connection.view.phase === 'ended') return;
        const busy = answerBusy(message);
        if (busy !== null && busy !== connection.view.waiting)
          this.set(connection, { waiting: busy });
        void relay.pipe.receive(message);
      }
    });
    if (connection.view.phase === 'ended') {
      session.close();
      return;
    }
    connection.session = session;
    this.set(connection, { phase: 'connected' });
    const held = connection.held.splice(0);
    for (const { message, done } of held)
      void this.forward(connection, message).finally(done);
  }

  /** Marks sessions whose project is no longer the open one. */
  refresh(openProjectId: string | null): void {
    for (const connection of this.connections.values()) {
      if (
        connection.view.phase === 'connected' &&
        (connection.view.projectId !== openProjectId ||
          connection.session?.workspace.isPaused)
      )
        this.set(connection, { phase: 'paused' });
    }
  }

  /** Disconnect, or Decline before approval: ends the channel. */
  disconnect(id: number): void {
    const connection = this.connections.get(id);
    if (!connection) return;
    const before = connection.view.phase;
    this.finish(connection, relayClosedMessage('disconnected'));
    // A connection the user declined leaves nothing to show.
    if (
      before === 'opening' ||
      before === 'comparing' ||
      before === 'approving' ||
      before === 'consenting'
    )
      this.dismiss(id);
  }

  /** Ends a connection with a message to show (a consent that failed). */
  fail(id: number, message: string): void {
    const connection = this.connections.get(id);
    if (connection) this.finish(connection, message);
  }

  /** Drops an ended connection's message. */
  dismiss(id: number): void {
    const connection = this.connections.get(id);
    if (!connection || connection.view.phase !== 'ended') return;
    this.connections.delete(id);
    this.changed();
  }

  /** Ends every connection (sign-out, page teardown). */
  /**
   * Sets why no agent may connect now; a reason also ends every connection,
   * and an `open` still decoding its link finds it and opens nothing.
   */
  block(reason: string | null): void {
    this.blocked = reason;
    if (reason) this.closeAll(`${reason}, so the agent was disconnected.`);
  }

  closeAll(message = relayClosedMessage('disconnected')): void {
    for (const connection of this.connections.values())
      this.finish(connection, message);
  }

  /**
   * The user revoked the live agent's consent for an encrypted project
   * (`liveAgentConsentStops.ts`; never the assistant's Stop): in this tab it
   * names the project; another tab's arrives as its `storage` change, or
   * `null` when storage was cleared. Sessions that hold it end, or verify
   * again at once.
   */
  consentStopped(
    projectId: string | null,
    change?: { key: string | null; newValue: string | null }
  ): void {
    // The project a connection holds consent for, or is asking it for: a
    // Revoke while the dialog is open ends that card too, before an Allow
    // in flight can start the session.
    const held = (connection: Connection) =>
      connection.consent?.projectId ??
      (connection.view.phase === 'consenting'
        ? (connection.view.projectId ?? null)
        : null);
    // Another tab's Revoke names the project in its mark: it holds even if
    // that tab's revocation never reached the account.
    if (projectId === null && change) {
      for (const connection of this.connections.values()) {
        const project = held(connection);
        if (
          project !== null &&
          isLiveAgentStopFor(change.key, change.newValue, project)
        )
          this.finish(connection, CONSENT_WITHDRAWN);
      }
    }
    for (const connection of this.connections.values()) {
      if (projectId !== null && held(connection) === projectId) {
        this.finish(connection, CONSENT_WITHDRAWN);
        continue;
      }
      const consent = connection.consent;
      if (!consent || connection.view.phase === 'ended') continue;
      if (projectId === consent.projectId) {
        this.finish(connection, CONSENT_WITHDRAWN);
      } else if (projectId === null) {
        void consent
          .check()
          .catch(() => false)
          .then((permitted) => {
            if (permitted)
              consent.verifiedAt = (this.options.now ?? Date.now)();
            else this.finish(connection, CONSENT_WITHDRAWN);
          });
      }
    }
  }

  private ended(connection: Connection, reason: string): void {
    if (connection.view.phase !== 'ended')
      this.finish(connection, relayClosedMessage(reason));
  }

  private finish(connection: Connection, message: string): void {
    if (connection.view.phase === 'ended') return;
    connection.session?.close();
    connection.relay?.pipe.close();
    connection.abort.abort();
    for (const { done } of connection.held.splice(0)) done();
    this.set(connection, { phase: 'ended', message, waiting: false });
  }
}

/** This page's connections. */
export const liveAgentConnections = new LiveAgentConnections();
