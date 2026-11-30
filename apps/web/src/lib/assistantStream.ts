import {
  CAD_PATCH_OPERATION_KINDS,
  groundCadPatchProposalToSelection,
  parseCadPatchProposal,
  parseAssistantReply,
  type AssistantAttachment,
  type AssistantHistoryTurn,
  type AssistantReply,
  type CadDocumentDigest
} from '@openzcad/ai-contracts';
import {
  ApiError,
  assistantSendBlock,
  E2EE_CUTOVER_UNRESOLVED_CODE,
  E2EE_PLAINTEXT_REFUSED_CODE,
  type AssistantSendBlock
} from './api';
import {
  CONSENTED_ASSISTANT_PROPOSAL_PATH,
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  ASSISTANT_INTENDED_ROUTE_PARAM,
  ASSISTANT_ROUTE_MISMATCH_CODE,
  ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
  assistantConsentVersion,
  type AssistantCreditStatus,
  type AssistantIntendedRoute
} from '@openzcad/shared';
import { loadLocalAppSettings } from './appSettings';
import {
  ENCRYPTED_PROJECT_ASSISTANT_NOT_ALLOWED,
  UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE
} from './assistant/encryptedProject';
import { desktopFetch } from './desktopBridge';
import {
  assistantProjectRequest,
  type AssistantSendConsent
} from './projectWriteGate';

/** What the caller's own check of a reply (the exact preflight) found. */
export type AssistantReplyCheck =
  | { ok: true }
  | {
      ok: false;
      /** Thrown as it is when the message has no retry left. */
      error: Error;
      /**
       * What went wrong, in words the model can act on. Present only when
       * a regenerated reply could fix it; the message's one free retry then
       * sends it back with the request.
       */
      feedback?: string;
    };

interface AssistantStreamOptions {
  signal?: AbortSignal;
  onDelta?(text: string): void;
  /**
   * Checks a reply before it is returned. A failure with feedback uses the
   * message's one free retry, the failure appended to the request.
   */
  check?(reply: AssistantReply): Promise<AssistantReplyCheck>;
  /**
   * The caller's gate, asked before every attempt (the free retry
   * included): why nothing may be sent now, or null. A refusal sends
   * nothing and throws `AI_SEND_BLOCKED`. A decline also aborts `signal`,
   * which stops an attempt already past this check before it is sent.
   */
  sendBlocked?(): string | null;
  /**
   * The route this request means to reach, read immediately after
   * `sendBlocked` before every attempt and stated in the query
   * (`route=builtin|personal`). The Worker refuses one its saved settings
   * do not select ({@link ASSISTANT_ROUTE_MISMATCH_CODE}). Absent: none is
   * stated, as an older client sends.
   */
  intendedRoute?(): AssistantIntendedRoute | undefined;
}

export type AssistantStreamErrorCode =
  | 'AI_E2EE_PROJECT'
  | typeof ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE
  | typeof ASSISTANT_DATA_CONSENT_REQUIRED_CODE
  | typeof ASSISTANT_ROUTE_MISMATCH_CODE
  | 'AI_SEND_BLOCKED'
  | 'AI_CREDITS_EXHAUSTED'
  | 'AI_EMPTY_REPLY'
  | 'AI_INVALID_JSON'
  | 'AI_INVALID_REPLY'
  | 'AI_OPERATION_DISABLED'
  | 'AI_OUTPUT_INCOMPLETE'
  | 'AI_PROVIDER_STREAM_ERROR'
  | 'AI_PROVIDER_UNAVAILABLE'
  | 'AI_RETRY_NOT_ALLOWED'
  | 'AI_RETRY_PENDING'
  | 'AI_STREAM_CONNECTION'
  | 'AI_STREAM_PROTOCOL'
  | 'AI_STREAM_TRUNCATED';

/** Mirrors `ASSISTANT_REJECTION_EVENT_TYPE` in the Worker's stream gate. */
const WORKER_REPLY_REJECTED_EVENT = 'openzcad.reply_rejected';

export const INVALID_STRUCTURED_OUTPUT_MESSAGE =
  'The provider returned invalid structured output.';

function requestIdFrom(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : undefined;
  return text &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      text
    )
    ? text
    : undefined;
}

function safeRequestId(response: Response): string | undefined {
  return requestIdFrom(response.headers.get('x-openzcad-request-id'));
}

/**
 * Mirrors `ASSISTANT_ATTEMPT_EVENT_TYPE` in the Worker: the attempt's
 * request id and charge, in the stream because the native hosts forward no
 * response headers.
 */
const WORKER_ATTEMPT_EVENT = 'openzcad.attempt';

function messageWithReference(
  message: string,
  requestId: string | undefined
): string {
  return requestId ? `${message} Reference: ${requestId}.` : message;
}

export class AssistantStreamError extends Error {
  readonly code: AssistantStreamErrorCode;
  readonly requestId?: string;
  /** The code a provider's failure event named, when it named one. */
  readonly providerCode?: string;
  /** What failed, for a retry to tell the model; never shown. */
  readonly feedback?: string;
  /** This month's credits, when the Worker refused for want of them. */
  readonly credits?: AssistantCreditStatus;

  constructor(
    code: AssistantStreamErrorCode,
    message: string,
    requestId?: string,
    details: {
      providerCode?: string;
      feedback?: string;
      credits?: AssistantCreditStatus;
    } = {}
  ) {
    super(messageWithReference(message, requestId));
    this.name = 'AssistantStreamError';
    this.code = code;
    this.requestId = requestId;
    if (details.providerCode) this.providerCode = details.providerCode;
    if (details.feedback) this.feedback = details.feedback;
    if (details.credits) this.credits = details.credits;
  }
}

/**
 * A reply the caller's check refused. Its message is the check's own error,
 * unchanged; the request id ties a retry or refund to the charged message.
 */
export class AssistantReplyCheckError extends Error {
  readonly requestId?: string;
  readonly feedback?: string;
  readonly failure: Error;

  constructor(failure: Error, requestId?: string, feedback?: string) {
    super(failure.message);
    this.name = 'AssistantReplyCheckError';
    this.failure = failure;
    this.requestId = requestId;
    if (feedback) this.feedback = feedback;
  }
}

export interface AssistantTurnRequest {
  /** The current turn's text. */
  prompt: string;
  /** The user request that led to the current answer, for local grounding. */
  selectionPrompt?: string;
  /** Freshly captured for this turn; never a replay of an older snapshot. */
  digest: CadDocumentDigest;
  history?: readonly AssistantHistoryTurn[];
  attachments?: readonly AssistantAttachment[];
  /**
   * Set by the panel once this account's consent for the project verified
   * right before sending (ADR-024 Phase 6), with this device's grant of it.
   * Never sent; it travels with the request, and the send gate refuses it
   * unless the project is settled as encrypted here and the grant is still
   * this device's (`assistantSendBlock`). Without it, a project this device
   * holds as encrypted is refused.
   */
  consent?: AssistantSendConsent;
}

export interface AssistantStatus {
  configured: boolean;
  /** Whose key: absent from older Workers (a deployment key then). */
  source?: 'deployment' | 'personal';
  provider: string;
  model: string;
  reasoningEffort: string;
  encryptedProjectUnsupported?: true;
  encryptedProjectMayTrain?: true;
  /** Where requests go; an encrypted project's consent binds it. */
  endpoint?: string;
  /** The built-in zero-data-retention route, for every plan: no data kept, none collected. */
  zeroDataRetention?: true;
  /** This month's credits, for the deployment's assistant only. */
  credits?: AssistantCreditStatus;
}

export type { AssistantCreditStatus };

function creditStatus(value: unknown): AssistantCreditStatus | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const count = (field: unknown) =>
    typeof field === 'number' && Number.isFinite(field) && field >= 0
      ? Math.floor(field)
      : undefined;
  const used = count(record.used);
  const total = count(record.total);
  const remaining = count(record.remaining);
  const resetsAt =
    typeof record.resetsAt === 'string' &&
    Number.isFinite(Date.parse(record.resetsAt))
      ? record.resetsAt
      : undefined;
  return used === undefined ||
    total === undefined ||
    remaining === undefined ||
    resetsAt === undefined
    ? undefined
    : {
        used,
        total,
        remaining,
        resetsAt,
        ...(record.plan === 'free' || record.plan === 'premium'
          ? { plan: record.plan }
          : {})
      };
}

function outputTextFromPart(part: unknown): string | undefined {
  if (!part || typeof part !== 'object' || Array.isArray(part)) {
    return undefined;
  }
  const value = part as Record<string, unknown>;
  return value.type === 'output_text' && typeof value.text === 'string'
    ? value.text
    : undefined;
}

function outputTextFromItem(item: unknown): string | undefined {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return undefined;
  }
  const content = (item as Record<string, unknown>).content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  const text = content.flatMap((part) => {
    const value = outputTextFromPart(part);
    return value === undefined ? [] : [value];
  });
  return text.length > 0 ? text.join('') : undefined;
}

function outputTextFromResponse(response: unknown): string | undefined {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return undefined;
  }
  const value = response as Record<string, unknown>;
  if (typeof value.output_text === 'string') {
    return value.output_text;
  }
  if (!Array.isArray(value.output)) {
    return undefined;
  }
  const text = value.output.flatMap((item) => {
    const itemText = outputTextFromItem(item);
    return itemText === undefined ? [] : [itemText];
  });
  return text.length > 0 ? text.join('') : undefined;
}

function eventTextDelta(event: Record<string, unknown>): string | undefined {
  if (
    event.type !== 'response.output_text.delta' &&
    event.type !== 'response.content_part.delta'
  ) {
    return undefined;
  }
  const part =
    event.part && typeof event.part === 'object' && !Array.isArray(event.part)
      ? (event.part as Record<string, unknown>)
      : undefined;
  if (typeof part?.type === 'string' && part.type !== 'output_text') {
    return undefined;
  }
  if (typeof event.delta === 'string') {
    return event.delta || outputTextFromPart(part);
  }
  const delta =
    event.delta &&
    typeof event.delta === 'object' &&
    !Array.isArray(event.delta)
      ? (event.delta as Record<string, unknown>)
      : undefined;
  if (typeof delta?.type === 'string' && delta.type !== 'output_text') {
    return undefined;
  }
  return typeof delta?.text === 'string'
    ? delta.text
    : outputTextFromPart(part);
}

/**
 * The status as the panel can rely on it. A Worker that answered only
 * `{ configured: false }` (an older or stripped-down deployment) left
 * provider and model undefined, and the consent route's string handling
 * threw: the whole panel fell over into a 60%-high error. Missing strings
 * read as empty, and anything but a literal `true` is unconfigured.
 */
export function normalizeAssistantStatus(raw: unknown): AssistantStatus {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Assistant status check returned no status.');
  }
  const value = raw as Record<string, unknown>;
  const text = (field: unknown) => (typeof field === 'string' ? field : '');
  return {
    configured: value.configured === true,
    ...(value.source === 'deployment' || value.source === 'personal'
      ? { source: value.source }
      : {}),
    provider: text(value.provider),
    model: text(value.model),
    reasoningEffort: text(value.reasoningEffort),
    ...(value.encryptedProjectUnsupported === true
      ? { encryptedProjectUnsupported: true }
      : {}),
    ...(value.encryptedProjectMayTrain === true
      ? { encryptedProjectMayTrain: true }
      : {}),
    ...(typeof value.endpoint === 'string' ? { endpoint: value.endpoint } : {}),
    ...(value.zeroDataRetention === true ? { zeroDataRetention: true } : {}),
    ...(creditStatus(value.credits)
      ? { credits: creditStatus(value.credits) }
      : {})
  };
}

export async function loadAssistantStatus(
  signal?: AbortSignal
): Promise<AssistantStatus> {
  const response = await desktopFetch('/api/assistant/status', { signal });
  if (!response.ok) {
    throw new Error(`Assistant status check failed (${response.status}).`);
  }
  return normalizeAssistantStatus(await response.json());
}

const GENERIC_STREAM_FAILURE_MESSAGE =
  'The modeling assistant could not complete the proposal.';

/**
 * Fixed, client-owned text for the failure codes the Worker (or a
 * Responses-compatible provider) names. Only the code is read: provider
 * error text may echo prompt content and is never shown.
 */
const STREAM_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_contract:
    'The AI provider returned an invalid CAD reply. Try again or choose another model in Settings.',
  empty_reply:
    'The AI provider finished without a reply. Try again, lower the reasoning effort, or choose another model in Settings.',
  rate_limit_exceeded:
    "The AI provider's rate or spending limit was reached. Check provider usage and billing, or try again later.",
  server_error: 'The AI provider is temporarily unavailable. Try again later.',
  // Written by the Worker's watchdog (`assistantStreamWatchdog.ts`).
  stream_stalled:
    'The AI provider stopped responding before the proposal was complete. Try again later.',
  stream_timeout:
    'The modeling assistant timed out before the proposal was complete. Try a simpler request.'
};

/** Mirrors `UNVERIFIED_STREAM_EVENT` in the Worker's stream gate. */
const UNVERIFIED_REPLY_MESSAGE = 'The assistant reply could not be verified.';

function streamFailureMessage(
  event: Record<string, unknown>,
  failure: Record<string, unknown>
): string {
  const error =
    failure.error &&
    typeof failure.error === 'object' &&
    !Array.isArray(failure.error)
      ? (failure.error as Record<string, unknown>)
      : undefined;
  const code = error?.code ?? failure.code;
  if (code !== undefined) {
    return typeof code === 'string' &&
      Object.hasOwn(STREAM_FAILURE_MESSAGES, code)
      ? STREAM_FAILURE_MESSAGES[code]!
      : GENERIC_STREAM_FAILURE_MESSAGE;
  }
  // The gate's own event carries no code; a coded event is the provider's.
  return event.type === 'error' && event.message === UNVERIFIED_REPLY_MESSAGE
    ? `${UNVERIFIED_REPLY_MESSAGE} It was discarded; try again.`
    : GENERIC_STREAM_FAILURE_MESSAGE;
}

export function readAssistantEvent(
  event: unknown,
  currentText: string,
  requestId?: string
): { text: string; done: boolean } {
  if (!event || typeof event !== 'object') {
    return { text: currentText, done: false };
  }
  const value = event as Record<string, unknown>;
  if (value.type === WORKER_REPLY_REJECTED_EVENT) {
    // Written by the Worker, which replaces any provider event in its
    // namespace, after it refused the reply (a rollout-disabled operation).
    const message =
      typeof value.message === 'string' && value.message.trim()
        ? value.message.trim().slice(0, 600)
        : 'The modeling assistant proposed an operation that is turned off for this deployment.';
    throw new AssistantStreamError(
      'AI_OPERATION_DISABLED',
      message,
      requestId,
      {
        feedback: `${message} Use only the operations the schema lists.`
      }
    );
  }
  const delta = eventTextDelta(value);
  if (delta !== undefined) {
    return { text: currentText + delta, done: false };
  }
  if (
    value.type === 'response.output_text.done' &&
    typeof value.text === 'string'
  ) {
    return { text: value.text, done: false };
  }
  if (value.type === 'response.content_part.done') {
    const text = outputTextFromPart(value.part);
    if (text !== undefined) {
      return { text, done: false };
    }
  }
  if (
    value.type === 'response.output_item.done' &&
    value.item &&
    typeof value.item === 'object' &&
    !Array.isArray(value.item)
  ) {
    const text = outputTextFromItem(value.item);
    if (text !== undefined) {
      return { text, done: false };
    }
  }
  const response =
    value.response &&
    typeof value.response === 'object' &&
    !Array.isArray(value.response)
      ? (value.response as Record<string, unknown>)
      : undefined;
  const responseDoneFailure =
    value.type === 'response.done' &&
    (response?.status === 'failed' || response?.status === 'incomplete');
  if (
    value.type === 'response.failed' ||
    value.type === 'response.incomplete' ||
    value.type === 'response.error' ||
    responseDoneFailure ||
    value.type === 'error'
  ) {
    const failure = response ?? value;
    // A truncated response arrives as a normal `response.incomplete` event, not
    // an upstream error, so name the cause instead of reporting it as a generic
    // failure the user cannot act on.
    const incompleteReason =
      failure.incomplete_details &&
      typeof failure.incomplete_details === 'object'
        ? (failure.incomplete_details as Record<string, unknown>).reason
        : undefined;
    if (incompleteReason === 'max_output_tokens') {
      throw new AssistantStreamError(
        'AI_OUTPUT_INCOMPLETE',
        'The modeling assistant ran out of output budget before finishing the patch. Try a simpler request, or raise AI_MAX_OUTPUT_TOKENS.',
        requestId
      );
    }
    const failureError =
      failure.error &&
      typeof failure.error === 'object' &&
      !Array.isArray(failure.error)
        ? (failure.error as Record<string, unknown>)
        : undefined;
    const providerCode = failureError?.code ?? failure.code;
    throw new AssistantStreamError(
      value.type === 'response.incomplete' || response?.status === 'incomplete'
        ? 'AI_OUTPUT_INCOMPLETE'
        : 'AI_PROVIDER_STREAM_ERROR',
      streamFailureMessage(value, failure),
      requestId,
      typeof providerCode === 'string' &&
        Object.hasOwn(STREAM_FAILURE_MESSAGES, providerCode)
        ? { providerCode }
        : {}
    );
  }
  const responseText = outputTextFromResponse(response);
  return {
    text: responseText ?? currentText,
    done:
      value.type === 'response.completed' ||
      (value.type === 'response.done' && response?.status === 'completed')
  };
}

export function parseAssistantEventData(
  data: string
): { event: unknown } | null {
  try {
    return { event: JSON.parse(data) as unknown };
  } catch {
    return null;
  }
}

/**
 * Failures produced by the provider rather than by this request: garbage or
 * empty structured output, and a stream that died mid-proposal. One automatic
 * retry absorbs most of them. Deterministic failures — a refused request, an
 * output-budget overrun — are excluded so a retry never doubles their cost.
 */
const RETRYABLE_STREAM_CODES: ReadonlySet<AssistantStreamErrorCode> = new Set([
  'AI_EMPTY_REPLY',
  'AI_INVALID_JSON',
  'AI_INVALID_REPLY',
  // The provider ignored the schema the Worker sent it; another attempt,
  // routed elsewhere, usually honors it.
  'AI_OPERATION_DISABLED',
  'AI_PROVIDER_STREAM_ERROR',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_STREAM_CONNECTION',
  'AI_STREAM_TRUNCATED'
]);

/** Failures of the provider's service rather than of its reply. */
const PROVIDER_FAILURE_CODES: ReadonlySet<AssistantStreamErrorCode> = new Set([
  'AI_PROVIDER_STREAM_ERROR',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_STREAM_CONNECTION',
  'AI_STREAM_TRUNCATED'
]);

/** Provider failure events that are really an unusable reply. */
const INVALID_REPLY_PROVIDER_CODES: ReadonlySet<string> = new Set([
  'invalid_contract',
  'empty_reply'
]);

type RetryReason = 'provider' | 'invalid' | 'preflight';

interface RetryPlan {
  reason: RetryReason;
  /** Appended to the request so the model can fix what failed. */
  feedback?: string;
  requestId?: string;
}

/**
 * The message's one free retry, if this failure earns one. A provider
 * failure retries as it was (the Worker moves Premium to its fallback
 * model); an unusable reply or a refused preflight retries with what
 * failed appended.
 */
function retryPlan(error: unknown): RetryPlan | null {
  if (error instanceof AssistantReplyCheckError) {
    // Only a Worker that names its requests can bind (and so not charge)
    // the retry.
    return error.feedback && error.requestId
      ? {
          reason: 'preflight',
          feedback: error.feedback,
          requestId: error.requestId
        }
      : null;
  }
  if (
    !(error instanceof AssistantStreamError) ||
    !RETRYABLE_STREAM_CODES.has(error.code)
  ) {
    return null;
  }
  const provider =
    PROVIDER_FAILURE_CODES.has(error.code) &&
    !(
      error.providerCode && INVALID_REPLY_PROVIDER_CODES.has(error.providerCode)
    );
  return {
    reason: provider ? 'provider' : 'invalid',
    ...(provider
      ? {}
      : {
          feedback:
            error.feedback ??
            (error.code === 'AI_EMPTY_REPLY' ||
            error.providerCode === 'empty_reply'
              ? 'The reply was empty.'
              : 'The reply did not match the required JSON reply schema.')
        }),
    ...(error.requestId ? { requestId: error.requestId } : {})
  };
}

/** Must match `MAX_AI_PROMPT_LENGTH` in the Worker's validation. */
const MAX_PROMPT_LENGTH = 4_000;
/** Must match `MAX_RETRY_FEEDBACK_LENGTH` in the Worker's credit ledger. */
const MAX_FEEDBACK_LENGTH = 800;

/**
 * The prompt a retry sends: the user's words, then what failed. Bounded to
 * what the Worker accepts; the user's words are never cut.
 */
export function retryPrompt(prompt: string, feedback?: string): string {
  if (!feedback) return prompt;
  const lead = '\n\nThe previous reply failed: ';
  const tail = '\nRegenerate the complete reply.';
  const room = Math.min(
    MAX_FEEDBACK_LENGTH,
    MAX_PROMPT_LENGTH - prompt.length - lead.length - tail.length
  );
  if (room < 40) return prompt;
  const text = feedback.replace(/\s+/g, ' ').trim();
  return `${prompt}${lead}${text.length > room ? `${text.slice(0, room - 1)}…` : text}${tail}`;
}

/** Failures the browser saw that the Worker cannot have refunded itself. */
function clientObservedFailure(error: unknown): boolean {
  return (
    error instanceof AssistantReplyCheckError ||
    (error instanceof AssistantStreamError &&
      (error.code === 'AI_INVALID_JSON' ||
        error.code === 'AI_INVALID_REPLY' ||
        error.code === 'AI_EMPTY_REPLY'))
  );
}

/**
 * Asks the Worker to give a message's credits back after its retry also
 * failed in this browser. The Worker decides: once per message, a capped
 * number a month. Best effort; the credits line refreshes after the turn.
 */
export async function refundAssistantMessage(requestId: string): Promise<void> {
  try {
    await desktopFetch('/api/assistant/credits/refunds', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId })
    });
  } catch {
    // The refund is a courtesy; the charge stands if it cannot be asked for.
  }
}

export async function streamAssistantReply(
  request: AssistantTurnRequest,
  options: AssistantStreamOptions = {}
): Promise<AssistantReply> {
  // Set when the first response says the Worker charged credits for it
  // (`x-openzcad-credits: charged`, or the same in the body for the native
  // hosts): only such a message can be refunded.
  const first: AttemptRecord = {};
  try {
    return await streamAssistantReplyAttempt(
      request,
      options,
      0,
      undefined,
      first
    );
  } catch (error) {
    const found = retryPlan(error);
    if (!found || options.signal?.aborted) {
      throw error;
    }
    // An encrypted project's consent lists exactly what a request sends; the
    // failure text is not on it, so its retry resends the request as it was.
    const plan: RetryPlan = request.consent
      ? {
          reason: found.reason,
          ...(found.requestId ? { requestId: found.requestId } : {})
        }
      : found;
    // One retry per message, bound to the first attempt's request id so the
    // Worker charges it nothing. The retry marker also makes the Worker vary
    // the provider routing key, so it can reach a different provider.
    try {
      return await sendBoundRetry(request, options, plan);
    } catch (retryError) {
      if (
        retryError instanceof AssistantStreamError &&
        (retryError.code === 'AI_RETRY_NOT_ALLOWED' ||
          retryError.code === 'AI_RETRY_PENDING')
      ) {
        throw error;
      }
      if (
        plan.requestId &&
        first.charged &&
        clientObservedFailure(retryError) &&
        !options.signal?.aborted
      ) {
        await refundAssistantMessage(plan.requestId);
      }
      throw retryError;
    }
  }
}

/** Waits before asking again for a retry the Worker found too early. */
export const RETRY_PENDING_DELAYS_MS: readonly number[] = [250, 500, 1_000];

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Sends the retry, asking again a few times, briefly, while the Worker
 * answers that the first attempt is still finishing: it binds a retry only
 * once that attempt has settled, which can trail the reply this browser
 * already read by a moment.
 */
async function sendBoundRetry(
  request: AssistantTurnRequest,
  options: AssistantStreamOptions,
  plan: RetryPlan
): Promise<AssistantReply> {
  for (let wait = 0; ; wait += 1) {
    try {
      return await streamAssistantReplyAttempt(request, options, 1, plan);
    } catch (error) {
      const delay = RETRY_PENDING_DELAYS_MS[wait];
      if (
        !(error instanceof AssistantStreamError) ||
        error.code !== 'AI_RETRY_PENDING' ||
        delay === undefined ||
        options.signal?.aborted
      ) {
        throw error;
      }
      await pause(delay, options.signal);
      if (options.signal?.aborted) throw error;
    }
  }
}

/**
 * Ties a retry to the message it retries, so the Worker charges it nothing
 * (and allows it once), and says whether this browser appended what failed
 * to the prompt (`retryFeedback=appended`), which the Worker then quotes as
 * untrusted error text instead of the user's words; never project data. In
 * the query: an encrypted project's consent lists the body's fields
 * exactly, and the native hosts forward no request headers but the content
 * type.
 */
function retryUrl(
  path: string,
  retry: RetryPlan | undefined,
  feedbackAppended: boolean,
  route?: AssistantIntendedRoute
): string {
  const query = new URLSearchParams({
    // The route this request means to reach (review round 6): in the query
    // for the same reasons.
    ...(route ? { [ASSISTANT_INTENDED_ROUTE_PARAM]: route } : {}),
    // A Worker that names no request cannot bind a retry to one.
    ...(retry?.requestId
      ? { retryOf: retry.requestId, retryReason: retry.reason }
      : {}),
    ...(retry && feedbackAppended ? { retryFeedback: 'appended' } : {})
  }).toString();
  return query ? `${path}?${query}` : path;
}

interface AttemptRecord {
  charged?: boolean;
}

/** Worker error codes of a provider failure, which the retry absorbs. */
const UPSTREAM_ERROR_CODES: ReadonlySet<string> = new Set([
  'AI_UPSTREAM_ERROR',
  'AI_UPSTREAM_STALLED',
  'AI_UPSTREAM_TIMEOUT',
  'AI_UPSTREAM_UNAVAILABLE'
]);

function blockMessage(block: AssistantSendBlock | null): string {
  return block === 'consent'
    ? ENCRYPTED_PROJECT_ASSISTANT_NOT_ALLOWED
    : UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE;
}

async function streamAssistantReplyAttempt(
  request: AssistantTurnRequest,
  options: AssistantStreamOptions,
  retryAttempt: 0 | 1,
  retry?: RetryPlan,
  record?: AttemptRecord
): Promise<AssistantReply> {
  // ADR-024 D7 and Phase 6: nothing of a project this device holds as
  // encrypted reaches the assistant, whichever entry point asked, unless
  // it is pinned and settled as encrypted here and the request carries
  // this device's current grant of its verified consent. The send gate
  // asks the same again at the send, after every await.
  const projectId = request.digest.projectId;
  const block = assistantSendBlock(projectId, request.consent);
  if (block !== null) {
    throw new AssistantStreamError('AI_E2EE_PROJECT', blockMessage(block));
  }
  const refusal = options.sendBlocked?.() ?? null;
  if (refusal !== null) {
    throw new AssistantStreamError('AI_SEND_BLOCKED', refusal);
  }
  // Read in the same turn as the gate's answer, which was given for it.
  const route = options.intendedRoute?.();
  // Stopped (a "Don't use AI" trips the caller's signal): nothing is sent.
  // `desktopFetch` checks the signal again immediately before the send,
  // after readying a native credential and before a retry after a 401.
  if (options.signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  // Left as it was when the failure text does not fit, or there is none.
  const prompt = retryPrompt(request.prompt, retry?.feedback);
  let response: Response;
  try {
    // The digest, conversation and attachments are the project's content
    // in plaintext: declared as such, so the gate checks them again
    // immediately before the send (`projectWriteGate.ts`) whatever was
    // pinned meanwhile.
    response = await desktopFetch(
      retryUrl(
        request.consent
          ? CONSENTED_ASSISTANT_PROPOSAL_PATH
          : '/api/assistant/proposals',
        retry,
        prompt !== request.prompt,
        route
      ),
      assistantProjectRequest(
        projectId,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            ...(request.consent
              ? { expectedConsent: assistantConsentVersion(request.consent) }
              : {}),
            prompt,
            digest: request.digest,
            history: request.history ?? [],
            attachments: request.attachments ?? [],
            retryAttempt,
            operations: CAD_PATCH_OPERATION_KINDS,
            // This device's own: an account whose library is encrypted keeps
            // them sealed, so the Worker no longer reads them from its settings.
            customInstructions:
              loadLocalAppSettings().assistant.customInstructions
          }),
          signal: options.signal
        },
        request.consent
      )
    );
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === E2EE_PLAINTEXT_REFUSED_CODE ||
        error.code === E2EE_CUTOVER_UNRESOLVED_CODE)
    ) {
      // Refused at the send: say why, as the gate sees it now.
      throw new AssistantStreamError(
        'AI_E2EE_PROJECT',
        blockMessage(assistantSendBlock(projectId, request.consent))
      );
    }
    throw error;
  }
  // In headers, and in the body for the native hosts, which drop them.
  let requestId = safeRequestId(response);
  const noteCharge = (charge: unknown) => {
    if (record && charge === 'charged') record.charged = true;
  };
  noteCharge(response.headers.get('x-openzcad-credits'));
  if (!response.ok || !response.body) {
    const error = (await response.json().catch(() => null)) as {
      error?: string;
      code?: string;
      credits?: unknown;
      requestId?: unknown;
      charge?: unknown;
    } | null;
    requestId ??= requestIdFrom(error?.requestId);
    noteCharge(error?.charge);
    if (
      response.status === 409 &&
      error?.code === ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE
    ) {
      throw new AssistantStreamError(
        ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
        error.error ?? 'Assistant consent changed for this project.',
        requestId
      );
    }
    if (
      response.status === 403 &&
      error?.code === ASSISTANT_DATA_CONSENT_REQUIRED_CODE
    ) {
      // The account has not allowed the built-in assistant (or declined
      // it, perhaps on another device): nothing was sent, nothing to retry.
      throw new AssistantStreamError(
        ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
        error.error ??
          'Choose whether to use the built-in AI first. Nothing was sent to the provider.',
        requestId
      );
    }
    if (
      response.status === 409 &&
      error?.code === ASSISTANT_ROUTE_MISMATCH_CODE
    ) {
      // The account's settings select another route than this page's copy
      // of them (changed in another tab, say): nothing was sent, and
      // nothing is resent; the caller reads the settings again.
      throw new AssistantStreamError(
        ASSISTANT_ROUTE_MISMATCH_CODE,
        error.error ??
          'Your AI assistant settings changed. Check them before sending again. Nothing was sent to the provider.',
        requestId
      );
    }
    if (error?.code === 'AI_CREDITS_EXHAUSTED') {
      const credits = creditStatus(error.credits);
      throw new AssistantStreamError(
        'AI_CREDITS_EXHAUSTED',
        creditsExhaustedMessage(credits),
        undefined,
        credits ? { credits } : {}
      );
    }
    if (error?.code === 'AI_RETRY_PENDING') {
      throw new AssistantStreamError(
        'AI_RETRY_PENDING',
        error.error ?? 'The first attempt is still finishing.',
        requestId
      );
    }
    if (error?.code === 'AI_RETRY_NOT_ALLOWED') {
      throw new AssistantStreamError(
        'AI_RETRY_NOT_ALLOWED',
        error.error ?? 'This message already used its automatic retry.',
        requestId
      );
    }
    if (error?.code && UPSTREAM_ERROR_CODES.has(error.code)) {
      throw new AssistantStreamError(
        'AI_PROVIDER_UNAVAILABLE',
        error.error ?? `Assistant request failed (${response.status}).`,
        requestId
      );
    }
    throw new Error(
      messageWithReference(
        error?.error ?? `Assistant request failed (${response.status}).`,
        requestId
      )
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  let completed = false;

  const consumeBlock = (block: string) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data || data === '[DONE]') {
      return;
    }
    const parsed = parseAssistantEventData(data);
    if (parsed === null) {
      throw new AssistantStreamError(
        'AI_STREAM_PROTOCOL',
        'The modeling assistant returned an invalid stream event.',
        requestId
      );
    }
    const event = parsed.event as Record<string, unknown> | null;
    if (
      event &&
      typeof event === 'object' &&
      event.type === WORKER_ATTEMPT_EVENT
    ) {
      requestId ??= requestIdFrom(event.requestId);
      noteCharge(event.charge);
      return;
    }
    const next = readAssistantEvent(parsed.event, output, requestId);
    output = next.text;
    completed ||= next.done;
    options.onDelta?.(output);
  };

  while (true) {
    let result: ReadableStreamReadResult<Uint8Array>;
    try {
      result = await reader.read();
    } catch {
      throw new AssistantStreamError(
        'AI_STREAM_CONNECTION',
        'The modeling assistant connection ended before the proposal was complete.',
        requestId
      );
    }
    const { value, done } = result;
    buffer += decoder.decode(value, { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      consumeBlock(block);
    }
    if (done) {
      if (buffer.trim()) {
        consumeBlock(buffer);
      }
      break;
    }
  }

  if (!completed) {
    throw new AssistantStreamError(
      'AI_STREAM_TRUNCATED',
      'The modeling assistant stream ended before the proposal was complete.',
      requestId
    );
  }
  if (!output.trim()) {
    throw new AssistantStreamError(
      'AI_EMPTY_REPLY',
      'The modeling assistant returned an empty proposal.',
      requestId
    );
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(output) as unknown;
  } catch {
    throw new AssistantStreamError(
      'AI_INVALID_JSON',
      INVALID_STRUCTURED_OUTPUT_MESSAGE,
      requestId
    );
  }
  let reply: AssistantReply;
  try {
    reply = parseAssistantReply(decoded);
  } catch (error) {
    throw new AssistantStreamError(
      'AI_INVALID_REPLY',
      INVALID_STRUCTURED_OUTPUT_MESSAGE,
      requestId,
      { feedback: errorText(error) }
    );
  }
  if (reply.kind !== 'patch') return checkedReply(reply, options, requestId);

  let grounded: AssistantReply;
  try {
    // Ground first so stale or invented model references can be replaced by
    // the current explicit selection. Then validate the resulting proposal
    // against the same digest before it reaches preview.
    const proposal = groundCadPatchProposalToSelection(
      [request.selectionPrompt, request.prompt].filter(Boolean).join('\n'),
      request.digest,
      reply.proposal
    );
    grounded = {
      ...reply,
      proposal: parseCadPatchProposal(proposal, request.digest)
    };
  } catch (error) {
    throw new AssistantStreamError(
      'AI_INVALID_REPLY',
      INVALID_STRUCTURED_OUTPUT_MESSAGE,
      requestId,
      { feedback: errorText(error) }
    );
  }
  return checkedReply(grounded, options, requestId);
}

function errorText(error: unknown): string | undefined {
  return error instanceof Error && error.message.trim()
    ? error.message.trim().slice(0, 600)
    : undefined;
}

/** Runs the caller's check; a refusal carries this attempt's request id. */
async function checkedReply(
  reply: AssistantReply,
  options: AssistantStreamOptions,
  requestId: string | undefined
): Promise<AssistantReply> {
  if (!options.check) return reply;
  const result = await options.check(reply);
  if (result.ok) return reply;
  throw new AssistantReplyCheckError(result.error, requestId, result.feedback);
}

/** What the user reads when the month's credits are gone. */
export function creditsExhaustedMessage(
  credits: AssistantCreditStatus | undefined
): string {
  return credits
    ? `You've used this month's assistant credits. They reset on ${formatCreditReset(credits.resetsAt)}.`
    : "You've used this month's assistant credits.";
}

/** A reset time as the credits line shows it: "1 December". */
export function formatCreditReset(resetsAt: string): string {
  return new Date(resetsAt).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC'
  });
}
