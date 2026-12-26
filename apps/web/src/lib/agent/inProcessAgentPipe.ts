import { AgentToolError } from '@openzcad/agent-api';
import {
  createLiveAgentSession,
  type LiveAgentSession,
  type LiveAgentSessionOptions
} from './liveAgentSession';
import type { LiveAgentHost } from './liveAgentWorkspace';

/**
 * A host whose every member reads `current()` at call time. The app
 * rebuilds its host on each render, so a session made from one render's
 * host must still act through the latest render's paths.
 */
export function latestLiveAgentHost(
  current: () => LiveAgentHost | null
): LiveAgentHost {
  const host = (): LiveAgentHost => {
    const latest = current();
    if (!latest)
      throw new AgentToolError(
        'paused',
        'The workspace closed. The session is paused.'
      );
    return latest;
  };
  return {
    document: () => current()?.document() ?? null,
    projectEpoch: () => host().projectEpoch(),
    // With no workspace nothing says it may be read without consent.
    consentRequired: (projectId) =>
      current()?.consentRequired(projectId) ?? true,
    userBusy: () => host().userBusy(),
    editRefusal: (drawing) => host().editRefusal(drawing),
    selection: () => host().selection(),
    viewport: () => host().viewport(),
    drawingSource: () => host().drawingSource(),
    undo: (expected) => host().undo(expected),
    derive: (document, analysis, signal) =>
      host().derive(document, analysis, signal),
    preflight: (base, proposal, derive) =>
      host().preflight(base, proposal, derive),
    preview: (proposal, check) => host().preview(proposal, check),
    apply: (plan) => host().apply(plan)
  };
}

/** The JSON-RPC id a request message carries, as a map key; null if none. */
function requestKey(message: string): string | null {
  try {
    const value: unknown = JSON.parse(message);
    if (value && typeof value === 'object' && Object.hasOwn(value, 'id')) {
      const id = (value as { id: unknown }).id;
      if (typeof id === 'string' || typeof id === 'number')
        return JSON.stringify(id);
    }
  } catch {
    // Answered with a null id below.
  }
  return null;
}

/** The test end of an in-process pipe: one request, one answer. */
export interface InProcessAgentPipe {
  readonly session: LiveAgentSession;
  /**
   * Sends one message and resolves with its answer, or null for a
   * notification.
   */
  request(message: string): Promise<string | null>;
  close(): void;
}

/**
 * A pipe whose transport is a function call, for tests: no network, no
 * framing. Answers are matched to requests by id; one with no usable id
 * (a parse error) is answered with a null id and returned to its sender.
 */
export function connectInProcessAgent(
  options: Omit<LiveAgentSessionOptions, 'send'>
): InProcessAgentPipe {
  const answers = new Map<string, string>();
  const unmatched: string[] = [];
  const session = createLiveAgentSession({
    ...options,
    send(message) {
      const key = requestKey(message);
      if (key === null) unmatched.push(message);
      else answers.set(key, message);
    }
  });
  return {
    session,
    async request(message) {
      const key = requestKey(message);
      await session.pipe.receive(message);
      if (key === null) return unmatched.shift() ?? null;
      const answer = answers.get(key) ?? null;
      answers.delete(key);
      return answer;
    },
    close: () => session.close()
  };
}
