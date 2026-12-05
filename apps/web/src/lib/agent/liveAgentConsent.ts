/**
 * The live agent's consent on an encrypted project (L21 slice B5, owner
 * decision D3): a per-project record of its own, apart from the
 * assistant's, MAC'd under the account key and pinned on this device the
 * same way (`e2ee/assistantConsent.ts`, `liveAgentConsentContext`). The
 * connect UI asks it before the session exists, so no tool runs and
 * nothing is sent to the agent until a record this account key verifies
 * permits it. A Revoke on this device holds here until an Allow replaces
 * it (`liveAgentConsentStops.ts`).
 */
import { LIVE_AGENT_CONSENT_ROUTE } from '@openzcad/shared';
import type * as ConsentModule from '../e2ee/assistantConsent';
import {
  clearLiveAgentConsentStop,
  liveAgentConsentStopped,
  liveAgentStopToken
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

/** Reads and verifies this account's record for the project. */
export async function checkLiveAgentConsent(
  userId: string,
  projectId: string,
  deps: LiveAgentConsentDeps = {}
): Promise<LiveAgentConsentCheck> {
  try {
    const opened = await context(userId, deps);
    if (!opened) return { kind: 'unavailable', reason: LOCKED };
    const state = await opened.module.loadAssistantConsent(
      opened.ctx,
      projectId
    );
    // Revoked on this device: asked again whatever the account says, until
    // an Allow here replaces it (the Revoke's write may not have landed).
    return opened.module.liveAgentConsentPermits(state) &&
      !liveAgentConsentStopped(userId, projectId)
      ? { kind: 'allowed' }
      : { kind: 'ask', floor: opened.module.consentFloor(state) };
  } catch (caught) {
    return {
      kind: 'unavailable',
      reason: serverCannotConsent(caught) ? SERVER_OFF : FAILED
    };
  }
}

/**
 * Writes the agent's consent for the project. Resolves true only when the
 * record the account stored verifies and permits the agent.
 */
export async function allowLiveAgentConsent(
  userId: string,
  projectId: string,
  floor: number,
  deps: LiveAgentConsentDeps = {}
): Promise<boolean> {
  // Taken before anything is awaited: a Revoke from here on wins.
  const token = liveAgentStopToken(userId, projectId);
  const opened = await context(userId, deps);
  if (!opened) throw new Error(LOCKED);
  const state = await opened.module.saveAssistantConsent(
    opened.ctx,
    projectId,
    { allowed: true, route: LIVE_AGENT_CONSENT_ROUTE },
    floor
  );
  return (
    opened.module.liveAgentConsentPermits(state) &&
    clearLiveAgentConsentStop(userId, projectId, token)
  );
}
