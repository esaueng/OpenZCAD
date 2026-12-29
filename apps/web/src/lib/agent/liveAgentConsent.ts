/**
 * The live agent's consent on an encrypted project (L21 slice B5, owner
 * decision D3): a per-project record of its own, apart from the
 * assistant's, MAC'd under the account key and pinned on this device the
 * same way (`e2ee/assistantConsent.ts`, `liveAgentConsentContext`). The
 * connect UI asks it before the session exists, so no tool runs and
 * nothing is sent to the agent until a record this account key verifies
 * permits it. Checks and writes run under a Web Lock shared by this
 * browser's tabs, and a Revoke on this device holds here until an Allow
 * replaces it (`liveAgentConsentStops.ts`).
 */
import { LIVE_AGENT_CONSENT_ROUTE } from '@openzcad/shared';
import {
  beginLiveAgentGrant,
  grantLiveAgent,
  liveAgentGrant,
  liveAgentSequenceCurrent
} from './liveAgentGrants';
import type * as ConsentModule from '../e2ee/assistantConsent';
import {
  LIVE_AGENT_STORAGE_UNAVAILABLE,
  LiveAgentLocksUnavailableError,
  liveAgentConsentStops,
  type LiveAgentConsentStops
} from './liveAgentConsentStops';

type Module = typeof ConsentModule;

export type LiveAgentConsentCheck =
  | { readonly kind: 'allowed' }
  /** Ask; a write must exceed `floor`. */
  | { readonly kind: 'ask'; readonly floor: number }
  | { readonly kind: 'unavailable'; readonly reason: string };

export interface LiveAgentConsentDeps {
  loadModule?: () => Promise<Module>;
  context?: (
    module: Module,
    userId: string
  ) => ConsentModule.AssistantConsentContext | null;
  /** This tab's stops and lock; the page's unless set. */
  stops?: LiveAgentConsentStops;
}

const LOCKED =
  'Unlock encryption on this device to connect an agent to this project.';
const SERVER_OFF =
  'This server doesn’t store consent for encrypted projects, so an agent can’t connect to one.';
const FAILED = 'Your choice for this project could not be checked. Try again.';

function serverCannotConsent(caught: unknown): boolean {
  const status = (caught as { status?: unknown } | null)?.status;
  return status === 501 || status === 503 || status === 404;
}

async function context(
  userId: string,
  deps: LiveAgentConsentDeps
): Promise<{
  module: Module;
  ctx: ConsentModule.AssistantConsentContext;
} | null> {
  const module = await (
    deps.loadModule ?? (() => import('../e2ee/assistantConsent'))
  )();
  const ctx = deps.context
    ? deps.context(module, userId)
    : module.liveAgentConsentContext(userId);
  return ctx ? { module, ctx } : null;
}

/** Reads and verifies this account's record for the project, under the lock. */
export async function checkLiveAgentConsent(
  userId: string,
  projectId: string,
  deps: LiveAgentConsentDeps = {}
): Promise<LiveAgentConsentCheck> {
  const stops = deps.stops ?? liveAgentConsentStops();
  try {
    const opened = await context(userId, deps);
    if (!opened) return { kind: 'unavailable', reason: LOCKED };
    return await stops.check(userId, projectId, async () => {
      // Another tab's Revoke may be held only there while storage refuses
      // writes: nothing is allowed meanwhile. Room for a Revoke's mark is
      // kept first; one that took it while this read waited wins.
      const room = stops.keep(userId, projectId);
      if (room === null)
        return {
          kind: 'unavailable',
          reason: LIVE_AGENT_STORAGE_UNAVAILABLE
        } as const;
      const state = await opened.module.loadAssistantConsent(
        opened.ctx,
        projectId
      );
      if (stops.taken(userId, projectId, room))
        return {
          kind: 'ask',
          floor: opened.module.consentFloor(state)
        } as const;
      // Revoked or revoking on this device: asked again whatever the
      // account says, until an Allow here replaces it (the Revoke's write
      // may not have landed).
      return state.kind === 'verified' &&
        opened.module.liveAgentConsentPermits(state) &&
        liveAgentGrant(userId, projectId, state.sequence) !== null &&
        !stops.stopped(userId, projectId)
        ? { kind: 'allowed' }
        : { kind: 'ask', floor: opened.module.consentFloor(state) };
    });
  } catch (caught) {
    return {
      kind: 'unavailable',
      reason:
        caught instanceof LiveAgentLocksUnavailableError
          ? caught.message
          : serverCannotConsent(caught)
            ? SERVER_OFF
            : FAILED
    };
  }
}

/**
 * Writes the agent's consent for the project, under the lock. Resolves true
 * only when the record the account stored verifies and permits the agent,
 * and no Revoke came, in any tab, since this call. Throws without Web
 * Locks, saying why.
 */
export async function allowLiveAgentConsent(
  userId: string,
  projectId: string,
  floor: number,
  deps: LiveAgentConsentDeps = {}
): Promise<boolean> {
  void floor;
  const stops = deps.stops ?? liveAgentConsentStops();
  // `allow` takes the stop state before anything is awaited.
  return stops.allow(userId, projectId, async () => {
    const opened = await context(userId, deps);
    if (!opened) throw new Error(LOCKED);
    const click = beginLiveAgentGrant(userId, projectId);
    if (!click) throw new Error(LIVE_AGENT_STORAGE_UNAVAILABLE);
    // A first answer or verified Stop needs no extra round trip. Recheck
    // a possible adoption under the lock, and refresh an exhausted cached
    // row before refusing (it may have disappeared since the card opened).
    // Always refresh. A card's cached floor never chooses a signing input.
    const latest = await opened.module.loadAssistantConsent(
      opened.ctx,
      projectId
    );
    const state =
      latest?.kind === 'verified' &&
      opened.module.liveAgentConsentPermits(latest) &&
      liveAgentSequenceCurrent(userId, projectId, latest.sequence)
        ? latest
        : await opened.module.saveAssistantConsent(
            opened.ctx,
            projectId,
            { allowed: true, route: LIVE_AGENT_CONSENT_ROUTE },
            latest ? opened.module.consentFloor(latest) : floor
          );
    return (
      state.kind === 'verified' &&
      opened.module.liveAgentConsentPermits(state) &&
      grantLiveAgent(userId, projectId, state.sequence, click)
    );
  });
}

/** Capture once, then check synchronously even before a storage event arrives. */
export function holdLiveAgentGrant(
  userId: string,
  projectId: string
): () => boolean {
  const id = liveAgentGrant(userId, projectId);
  return () =>
    id !== null &&
    liveAgentGrant(userId, projectId) === id &&
    !liveAgentConsentStops().stopped(userId, projectId);
}
