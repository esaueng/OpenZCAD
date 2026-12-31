import type { EditAnalysisRequest } from '@openzcad/shared';
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type DragEvent,
  type ReactNode
} from 'react';
import {
  ArrowDown,
  ChevronDown,
  History,
  ImageIcon,
  RotateCcw,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  createGrowingHolderProposal,
  createEditCandidateCatalog,
  proposalForEditCandidate,
  createCadDocumentDigest,
  createAllEdgesFilletProposal,
  createSelectedFaceHoleProposal,
  createWholePartProposal,
  parseAllEdgesFilletRequest,
  parseSelectedFaceHoleRequest,
  answersParameterizeQuestion,
  planParameterize,
  readParameterizeRequest,
  MAX_ASSISTANT_ATTACHMENTS,
  parseCadPatchProposal,
  type AssistantReply,
  type CadDigestDrawing,
  type CadDocumentDigest,
  type CadPatchProposal,
  type CadSelectionContext
} from '@openzcad/ai-contracts';
import { createGrowingHolderHoleProposal } from '@openzcad/command-system';
import {
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  ASSISTANT_ROUTE_MISMATCH_CODE,
  ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE,
  type ProjectDocument
} from '@openzcad/shared';
import {
  AssistantStreamError,
  creditsExhaustedMessage,
  formatCreditReset,
  loadAssistantStatus,
  streamAssistantReply,
  type AssistantCreditStatus,
  type AssistantStatus
} from '../../lib/assistantStream';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import { PREMIUM_PLAN } from '../../lib/planAllowances';
import { presentsPlans } from '../../lib/storePolicy';
import {
  allQuestionsAnswered,
  assistantReducer,
  collectedAnswers,
  EMPTY_CONVERSATION,
  historyForRequest,
  openProposal as findOpenProposal,
  type AssistantAttachmentPreview,
  type AssistantEntry,
  type AssistantQuestionsEntry,
  type AssistantUserEntry
} from '../../lib/assistant/conversation';
import { parameterizeAsk } from '../../lib/assistant/parameterizeAsk';
import {
  clearAssistantThread,
  ASSISTANT_HISTORY_CLEARED_EVENT,
  loadAssistantThread,
  saveAssistantThread
} from '../../lib/assistant/history';
import {
  formatEntryTime,
  groupThreadByDay
} from '../../lib/assistant/timeline';
import {
  describeProgress,
  readAssistantProgress,
  type AssistantProgress
} from '../../lib/assistant/progress';
import {
  assistantSuggestions,
  type AssistantSuggestion
} from '../../lib/assistant/suggestions';
import {
  attachmentDataUrl,
  attachmentsFromFile,
  AttachmentError
} from '../../lib/assistant/attachments';
import {
  ASSISTANT_PROMPT_SELECTOR,
  ASSISTANT_PROMPT_FILES_EVENT,
  ASSISTANT_PROMPT_KEY_EVENT,
  type AssistantPromptFilesDetail,
  type AssistantPromptKeyDetail
} from '../../lib/assistant/promptKeys';
import { pressesSteppedCube } from '../../lib/assistant/barWidthStage';
import {
  ASSISTANT_NOT_ON_SERVER,
  unconfiguredAssistantMessage
} from '../../lib/assistant/unconfigured';
import {
  failureParts,
  isPreflightFailure,
  latestReplySummary,
  smallerFilletRetry,
  unitLabel,
  type AssistantLatest
} from '../../lib/assistant/failure';
import {
  assistantConsentRoute,
  describeAssistantRoute
} from '../../lib/assistant/consentCopy';
import {
  ASSISTANT_CONSENT_LOCKED_NOTICE,
  type AssistantConsentGate
} from '../../lib/assistant/consentGate';
import type { AssistantSendConsent } from '../../lib/projectWriteGate';
import { labelWithKey, useKeymap } from '../../lib/keymap';
import { platformShortcutLabel } from '../../lib/platformShortcut';
import { QuestionCard } from './QuestionCard';
import { useConfirm } from '../ConfirmDialog';
import { ProposalCard } from './ProposalCard';
import { RichText } from './RichText';
import { latestScrollTop } from '../../lib/assistant/threadScroll';
import { withoutFeatureLead } from '../../lib/inPlace/sizeRefusal';
import {
  AssistantConsentChip,
  AssistantConsentDialog
} from './AssistantConsentDialog';
import { AssistantOptIn } from './AssistantOptIn';
import type { BuiltInAssistantSendGate } from '../../lib/assistant/builtInAssistantConsent';
import {
  ASSISTANT_OPT_IN_CHECKING,
  ASSISTANT_OPT_IN_PENDING
} from '../../lib/assistant/dataConsentCopy';

/** About › Plans, which a Free account out of credits is pointed to. */
const AboutDialog = lazyWithStaleChunkNotice(() =>
  import('../AboutDialog').then((module) => ({
    default: module.AboutDialog
  }))
);

/** Premium's monthly credits as the out-of-credits notice names them. */
const PREMIUM_CREDITS_LABEL = `${PREMIUM_PLAN.aiMonthlyCredits.toLocaleString()} credits a month`;

/** What a message costs: 1 credit, or 3 with drawings attached. */
export function messageCreditCost(attachmentCount: number): number {
  return attachmentCount > 0 ? 3 : 1;
}

/** Preflight refusals a regenerated reply cannot fix. */
function preflightRetryable(reason: string): boolean {
  return (
    !reason.startsWith('The document changed during exact AI preflight') &&
    !reason.startsWith('In Draw the assistant edits the sheet only')
  );
}

/** A request an encrypted project's consent did not let leave the device. */
export const ASSISTANT_CONSENT_NOT_GIVEN =
  'Nothing was sent. The assistant reads this encrypted project only once you allow it.';

export type AssistantPreviewOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: string;
      /**
       * The feature the refusal's `Feature "<name>": ` lead names, when the
       * rebuild attributed it: the lead is removed as this name before the
       * reason is shown, so its sizes can take the document's unit.
       */
      featureName?: string | null;
    };

/** What the conversation tells the prompt line about itself. */
export interface AssistantActivity {
  /** A request is streaming. */
  thinking: boolean;
  /** Replies that landed while the stream was tucked away. */
  unread: number;
  /** What an ask can see, for the prompt's placeholder: "12 selected edges". */
  context: string | null;
  /**
   * No model provider answers: the deployment has none configured or its
   * status could not be read. The prompt line stops offering to ask.
   */
  unavailable: boolean;
  /**
   * A drawing picked now would be taken: a provider answers (its status has
   * loaded), the stream is not hidden, and the tray has room. Otherwise the
   * prompt line offers no pick, which would only be turned away.
   */
  canAttach: boolean;
  /**
   * The newest reply in a few words, for the closed prompt line to show
   * beside its field while it is unread ("Fillet could not be created…").
   */
  latest?: AssistantLatest | null;
}

const ASSISTANT_SIGN_IN_REQUIRED = 'Sign in to use the assistant.';

interface AssistantPanelProps {
  document: ProjectDocument;
  /** Server-confirmed settings, refreshed after account saves and credential changes. */
  effectiveAssistant?: AssistantStatus;
  /** Decides what an unconfigured assistant tells the user to do about it. */
  signedIn?: boolean;
  /** False where the server has said it has no sign-in (`signInOffered`). */
  signInOffered?: boolean;
  /**
   * Opens the account's sign-in, for a device where nobody is signed in and
   * the server answers only accounts. Null or absent where signing in would
   * not help: a session is there, or the server did not answer about one.
   */
  onSignIn?: (() => void) | null;
  selection: CadSelectionContext;
  /**
   * D06 slice E: the Draw sheet the user is on, read when a request is sent;
   * null outside Draw. It is the only source of edges a drawing proposal
   * may name.
   */
  drawingDigest?: () => CadDigestDrawing | null;
  onAnalyze?(
    document: ProjectDocument,
    analysis: EditAnalysisRequest
  ): Promise<ProjectDocument['derived']>;
  /** Returns false when the patch could not be applied, so the panel can say so. */
  onApply(proposal: CadPatchProposal): Promise<boolean>;
  /** Returns the exact rejection reason when the patch could not be previewed. */
  onPreview(
    proposal: CadPatchProposal | null
  ): Promise<AssistantPreviewOutcome>;
  collapsed: boolean;
  onCollapsedChange(collapsed: boolean): void;
  /**
   * The user's "Confirm destructive actions" preference. Clearing the thread
   * throws away every drawing attached to it and every reason the model was
   * built the way it was, and nothing anywhere keeps a copy, so it asks on the
   * same setting that guards emptying the trash.
   */
  confirmDestructive: boolean;
  /**
   * Takes the stream off screen without unmounting it. The conversation and
   * the in-flight request live here, so a direct-manipulation mode hides the
   * panel rather than destroying what the user is in the middle of.
   */
  hidden?: boolean;
  /**
   * The prompt line has focus. The stream stands forward while it does and
   * goes quiet otherwise, so the model wins by default.
   */
  prompting?: boolean;
  /**
   * A question typed into the prompt line and sent with Enter. It is sent as
   * if typed here — the user pressed Enter on it, so it is not a suggestion
   * to review — unless the assistant cannot take it right now, in which case
   * it is handed back to the prompt line through `onDraft`.
   */
  request?: { id: number; text: string } | null;
  /**
   * Puts words into the prompt line: a suggestion the user picked to edit
   * before sending, or a question the assistant could not take yet.
   */
  onDraft?(text: string): void;
  /** Tells the prompt line whether a reply is streaming, and what it can see. */
  onActivity?(activity: AssistantActivity): void;
  /**
   * Why the assistant is off for this project, when it is: an end-to-end
   * encrypted project until per-project consent (ADR-024 decision D7). It
   * then behaves as with no provider — nothing is sent, attach and ask are
   * disabled — and this is the notice it shows.
   */
  disabledReason?: string | null;
  /**
   * The open project's consent gate when it is stored end-to-end encrypted
   * (ADR-024 Phase 6), else null: every request from it first re-reads and
   * verifies this account's consent, asks with the consent dialog when
   * there is none for this copy and provider, and sends nothing otherwise.
   * A plaintext project has no gate and nothing about it changes.
   */
  consent?: AssistantConsentGate | null;
  /**
   * Set while the account has not allowed the built-in assistant (or
   * declined it, or its answer is still being read): the panel asks with
   * the opt-in card, sends nothing, and hands the answer back to be stored
   * as the account's own record. Null for a personal key, which needs no
   * opt-in, and once allowed.
   */
  optIn?: {
    onChoose(allowed: boolean): void;
    /** The account's answer is still being read: nothing to ask yet. */
    loading?: boolean;
    /** Why the answer could not be read or saved. */
    error?: string | null;
    /** An answer is being saved: neither choice is taken meanwhile. */
    saving?: boolean;
    /** "Use AI" cannot be taken yet (`AssistantOptIn`). */
    allowUnavailable?: boolean;
    /** Try again cannot be taken yet (`AssistantOptIn`). */
    retryUnavailable?: boolean;
    /** A "Don't use AI" is on its way: shown as Saving…. */
    declineSaving?: boolean;
    /** Sends the answer whose save failed again; absent when none did. */
    onRetry?: () => void;
    /**
     * Reads the account's answer again after a failed read; absent while
     * the last read did not fail.
     */
    onReload?: () => void;
  } | null;
  /**
   * The Worker refused a request for want of the opt-in (answered "Don't
   * use AI" on another device, say): the account's answer is read again.
   */
  onDataConsentRefused?(): void;
  /**
   * The Worker refused a request whose route the account's saved settings
   * do not select (switched in another tab, say): the settings and the
   * opt-in are read again. Nothing is resent.
   */
  onRouteMismatch?(): void;
  /**
   * The live gate on the built-in AI (`createBuiltInAssistantSendGate`):
   * asked at the moment of every send, and its signal aborts a turn in
   * progress the moment the account says "Don't use AI".
   */
  builtInGate?: BuiltInAssistantSendGate | null;
}

function withDrawing(
  digest: CadDocumentDigest,
  drawing: CadDigestDrawing | null
): CadDocumentDigest {
  return drawing ? { ...digest, drawing } : digest;
}

let entrySequence = 0;
function nextEntryId(prefix: string): string {
  entrySequence += 1;
  return `${prefix}_${entrySequence}`;
}

function selectionSummaryOf(selection: CadSelectionContext): string | null {
  const topologyKind = selection.topologies[0]?.kind;
  if (
    topologyKind &&
    selection.topologies.every((topology) => topology.kind === topologyKind)
  ) {
    const count = selection.topologies.length;
    return `${count} selected ${topologyKind}${count === 1 ? '' : 's'}`;
  }
  if (selection.bodyIds.length > 0) {
    const count = selection.bodyIds.length;
    return `${count} selected bod${count === 1 ? 'y' : 'ies'}`;
  }
  if (selection.featureIds.length > 0) {
    const count = selection.featureIds.length;
    return `${count} selected feature${count === 1 ? '' : 's'}`;
  }
  return null;
}

function sharedTopologyKind(
  selection: CadSelectionContext
): 'body' | 'face' | 'edge' | null {
  const kind = selection.topologies[0]?.kind ?? null;
  if (!kind) {
    return null;
  }
  return selection.topologies.every((topology) => topology.kind === kind)
    ? kind
    : null;
}

function selectionIntentForFollowup(
  entries: readonly AssistantEntry[],
  answeredEntryId: string
): string | undefined {
  const questionIndex = entries.findIndex(
    (entry) => entry.id === answeredEntryId && entry.kind === 'questions'
  );
  if (questionIndex < 0) return undefined;

  for (let index = questionIndex - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.kind === 'proposal') return undefined;
    if (entry.kind === 'user' && entry.answers.length === 0) {
      return entry.text.trim() || undefined;
    }
  }
  return undefined;
}

/**
 * The question card a turn of answers was sent from, found by the questions
 * it answered, so a retry can answer that card again rather than resend the
 * composed sentence as a plain ask.
 */
function answeredQuestionsEntryId(
  entries: readonly AssistantEntry[],
  ask: AssistantUserEntry
): string | undefined {
  for (let index = entries.indexOf(ask) - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (
      entry.kind === 'questions' &&
      ask.answers.every((answer) =>
        entry.questions.some((question) => question.id === answer.questionId)
      )
    ) {
      return entry.id;
    }
  }
  return undefined;
}

/** The app asked this card and answers it; nothing needs to be sent. */
function answeredOnDevice(entry: AssistantQuestionsEntry): boolean {
  return answersParameterizeQuestion(
    entry.questions.map((question) => ({ questionId: question.id }))
  );
}

/** What the stream's live region says once a turn lands. */
function announcementFor(reply: AssistantReply): string {
  return reply.kind === 'patch'
    ? 'Proposal ready to review.'
    : reply.kind === 'questions'
      ? 'The assistant needs an answer.'
      : 'The assistant replied.';
}

type TurnRole = 'user' | 'assistant';

/**
 * One turn of the stream: the user's words in a bubble on the right, the
 * assistant's as plain prose across the width, and the time. The time only
 * shows while the pointer is over the stream — it matters when auditing a
 * decision, never while reading the sentence.
 */
function Turn({
  role,
  at,
  children
}: {
  role: TurnRole;
  at: number | undefined;
  children: ReactNode;
}) {
  const time = formatEntryTime(at);
  return (
    <article className={`assistant-turn ${role}`}>
      <div className="assistant-turn-body">{children}</div>
      {time && at && (
        <time
          className="assistant-turn-time"
          dateTime={new Date(at).toISOString()}
        >
          {time}
        </time>
      )}
    </article>
  );
}

/** The opener last picked, and the model and selection it was offered for. */
interface ChosenSuggestion extends AssistantSuggestion {
  projectId: string;
  version: number;
  selectionKey: string;
}

const RECIPE_REFUSED =
  'This verified recipe did not pass exact geometry preflight.';
const PARAMETERIZE_NEEDS_AI =
  'I can add parameters without the AI, but not work out that wording. Ask for "the holes", "the overall size" or "the whole part", or select a face first.';
const LOST_RECIPE_NOTICE =
  'That verified recipe no longer fits the model or selection. Nothing was sent. Pick a recipe again, or reword it to ask the AI.';

/**
 * The assistant as a stream standing on the prompt line.
 *
 * The conversation and the command bar are one surface: a slim header with
 * the model and the stream's own actions, the thread, and the bar as its foot
 * — the one text field on the stage is its composer, and carries "attach"
 * while the stream is up. It holds a thread that outlives the session, a
 * question the assistant asked, thumbnails of an attached drawing, and a
 * proposal detailed enough to audit. Two rules shape the rest: the
 * thread belongs to the project, so it is read back from storage when one
 * opens and written on every turn, and tucking the stream away is a display
 * decision only — the conversation and any request still in flight keep
 * running behind the prompt line.
 */
export function AssistantPanel({
  document: sourceDoc,
  effectiveAssistant,
  signedIn = false,
  signInOffered = true,
  onSignIn = null,
  selection,
  drawingDigest,
  onApply,
  onPreview,
  onAnalyze,
  collapsed,
  onCollapsedChange,
  confirmDestructive,
  hidden = false,
  prompting = false,
  request = null,
  onDraft,
  onActivity,
  disabledReason = null,
  consent = null,
  optIn = null,
  onDataConsentRefused,
  onRouteMismatch,
  builtInGate = null
}: AssistantPanelProps) {
  const hideKey = useKeymap().label('assistant-toggle');
  const [analyzedDocument, setAnalyzedDocument] =
    useState<ProjectDocument | null>(null);
  const [analysisBusy, setAnalysisBusy] = useState(false);
  const analysisEpoch = useRef(0);
  const doc =
    analyzedDocument?.projectId === sourceDoc.projectId &&
    analyzedDocument.version === sourceDoc.version
      ? analyzedDocument
      : sourceDoc;
  useEffect(() => {
    analysisEpoch.current += 1;
    setAnalysisBusy(false);
  }, [sourceDoc.projectId, sourceDoc.version]);
  const projectId = doc.projectId;
  const [conversation, dispatch] = useReducer(
    assistantReducer,
    EMPTY_CONVERSATION
  );
  const [chosenSuggestion, setChosenSuggestion] =
    useState<ChosenSuggestion | null>(null);
  const [pending, setPending] = useState<AssistantAttachmentPreview[]>([]);
  // Attachments arrive from async conversions that can overlap — a paste while
  // a dropped PDF is still rasterizing. The ref is what those readers count
  // slots against, because component state is a render behind them.
  const pendingRef = useRef<readonly AssistantAttachmentPreview[]>(pending);
  const updatePending = useCallback(
    (
      next: (
        current: readonly AssistantAttachmentPreview[]
      ) => AssistantAttachmentPreview[]
    ) => {
      pendingRef.current = next(pendingRef.current);
      setPending(pendingRef.current as AssistantAttachmentPreview[]);
    },
    []
  );
  const [notice, setNotice] = useState<string | null>(null);
  const { confirm: confirmInPage, dialog: confirmDialog } = useConfirm();
  // The stream's one live region. It stays mounted and changes only when a
  // turn starts or lands: a region rendered together with its content is
  // missed, and one fed every streamed delta reads out half-sentences.
  const [announcement, setAnnouncement] = useState('');
  const [loadedStatus, setStatus] = useState<AssistantStatus | null>(null);
  const [refreshedStatus, setRefreshedStatus] = useState<{
    from: typeof effectiveAssistant;
    status: AssistantStatus;
  } | null>(null);
  const status =
    refreshedStatus && refreshedStatus.from === effectiveAssistant
      ? refreshedStatus.status
      : (effectiveAssistant ?? loadedStatus);
  const [statusError, setStatusError] = useState<string | null>(null);
  // This month's credits for the deployment's assistant, as the Worker last
  // reported them; refreshed after every turn that reached it.
  const [credits, setCredits] = useState<AssistantCreditStatus | null>(null);
  const [plansOpen, setPlansOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [applyingEntryId, setApplyingEntryId] = useState<string | null>(null);
  const [progress, setProgress] = useState<AssistantProgress>({
    stage: 'reading',
    text: ''
  });
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(atBottom);
  atBottomRef.current = atBottom;
  const [unread, setUnread] = useState(0);
  // Scrollback: the stream takes the stage's height and stops fading.
  const [scrollback, setScrollback] = useState(false);
  const [autoParameterizeResult, setAutoParameterizeResult] = useState<{
    document: ProjectDocument;
    selection: CadSelectionContext;
    proposal: CadPatchProposal | null;
  } | null>(null);
  const applyingEntryRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  /**
   * Which project the conversation on screen belongs to.
   *
   * State rather than a ref because it has to change in the same commit as the
   * entries do: on the render where the project changed, the thread is still
   * the previous document's, and saving then would file one project's
   * conversation under another's id.
   */
  const [threadProjectId, setThreadProjectId] = useState<string | null>(null);
  // How much of the thread the user has actually seen, for the badge.
  const seenCountRef = useRef(0);

  const selectionSummary = useMemo(
    () => selectionSummaryOf(selection),
    [selection]
  );
  const thinking = conversation.status === 'thinking';
  // Until the account answers the opt-in, the assistant sends nothing.
  const optInRequired = optIn !== null;
  const configured =
    !disabledReason && !optInRequired && (status?.configured ?? false);
  // Who an encrypted project's request would go to; its consent names it.
  const consentRoute = status ? assistantConsentRoute(status) : null;
  const consentAllowed = Boolean(
    consent && consentRoute && consent.permits(consentRoute)
  );
  const consentRouteLabel = status ? describeAssistantRoute(status) : '';
  const [consentPrompt, setConsentPrompt] = useState<{
    route: string;
    label: string;
    mayTrain: boolean;
    zeroDataRetention: boolean;
    resolve(allowed: boolean): void;
  } | null>(null);
  const consentRef = useRef(consent);
  consentRef.current = consent;
  const optInRef = useRef(optIn);
  optInRef.current = optIn;
  const builtInGateRef = useRef(builtInGate);
  builtInGateRef.current = builtInGate;
  /**
   * The panel's one gate on reaching the built-in AI: why nothing may be
   * sent to the provider now, or null when it may. It is
   * `builtInAssistantMaySend` (`builtInAssistantConsent.ts`), read live
   * from the store through `builtInGate` at the moment of sending, and
   * from the last render's `optIn` as well. Every path that can reach the
   * provider goes through `send`, which asks it before the request and
   * sends under the gate's signal, and the stream asks it again before
   * each attempt, the free retry included; every button that sends is
   * disabled while it refuses. The send entry points are enumerated in
   * AssistantPanel.optIn.test.tsx.
   */
  const builtInSendRefusal = useCallback(
    (): string | null =>
      builtInGateRef.current?.refusal() ??
      (optInRef.current
        ? `${ASSISTANT_OPT_IN_PENDING} Nothing was sent.`
        : null),
    []
  );
  const sendBlocked = optIn !== null;
  const consentStatusRef = useRef(status);
  consentStatusRef.current = status;
  const unavailable =
    Boolean(disabledReason) ||
    optInRequired ||
    (status ? !status.configured : statusError !== null);
  // The Worker turns a signed-out status check away, which is not the
  // network failing: say what gets an answer, and offer it. Where the server
  // has no sign-in nothing does, so it says that instead.
  const unanswered =
    !disabledReason &&
    !optInRequired &&
    (status ? !status.configured : statusError !== null);
  const signInRequired = unanswered && signInOffered && onSignIn !== null;
  const notOnServer = unanswered && !signInOffered && !signedIn;
  /** Only the openers that need no model are offered then; none is dead. */
  const recipesOnly = signInRequired || notOnServer;
  // Worded at render: signing in changes what the user can do about it.
  const statusNotice = disabledReason
    ? disabledReason
    : optInRequired
      ? optIn?.loading
        ? ASSISTANT_OPT_IN_CHECKING
        : ASSISTANT_OPT_IN_PENDING
      : signInRequired
        ? ASSISTANT_SIGN_IN_REQUIRED
        : status && !status.configured
          ? unconfiguredAssistantMessage({
              provider: status.provider,
              signedIn,
              signInOffered,
              dev: import.meta.env.DEV
            })
          : notOnServer
            ? ASSISTANT_NOT_ON_SERVER
            : statusError;
  const entries = conversation.entries;
  const autoParameterizeProposal =
    autoParameterizeResult?.document === doc &&
    autoParameterizeResult.selection === selection
      ? autoParameterizeResult.proposal
      : null;
  const groups = useMemo(
    () => groupThreadByDay(entries, Date.now()),
    [entries]
  );
  const growingHolderProposal = useMemo(
    () => createGrowingHolderProposal(doc, selection),
    [doc, selection]
  );
  const editCatalog = useMemo(
    () => createEditCandidateCatalog(doc, selection),
    [doc, selection]
  );
  const growingHolderHoleProposal = useMemo(
    () => createGrowingHolderHoleProposal(doc, selection),
    [doc, selection]
  );
  const allEdgesFilletProposal = useMemo(
    () =>
      createAllEdgesFilletProposal(doc, selection, 'Fillet all edges')
        ?.proposal,
    [doc, selection]
  );
  const suggestions = useMemo(
    () =>
      assistantSuggestions({
        bodyCount: doc.bodyOrder.length,
        topologyKind: sharedTopologyKind(selection),
        selectedBodyCount: selection.bodyIds.length,
        autoParameterizeProposal,
        growingHolderProposal,
        growingHolderHoleProposal,
        allEdgesFilletProposal
      }),
    [
      autoParameterizeProposal,
      allEdgesFilletProposal,
      doc.bodyOrder.length,
      growingHolderHoleProposal,
      growingHolderProposal,
      selection
    ]
  );
  const requestSuggestions = useMemo(
    () => [
      ...suggestions,
      ...editCatalog.candidates.map((candidate) => ({
        id: candidate.id,
        label: candidate.label,
        proposal: proposalForEditCandidate(candidate)
      }))
    ],
    [suggestions, editCatalog]
  );
  /** Every app-measured recipe stays one click away once a thread exists. */
  const verifiedSuggestions = useMemo(
    () => suggestions.filter((suggestion) => suggestion.proposal),
    [suggestions]
  );
  const findDirectSuggestion = useCallback(
    (text: string) => {
      const matching = requestSuggestions.filter(
        (suggestion) => suggestion.proposal && suggestion.label === text
      );
      const offered =
        matching.find((suggestion) => suggestion.id === chosenSuggestion?.id) ??
        (matching.length === 1 ? matching[0] : undefined);
      if (offered) return offered;
      // Offers come and go while the app re-measures a part it has already
      // measured. The recipe picked for this very model and selection still
      // holds then, and its exact preflight still decides.
      return chosenSuggestion?.proposal &&
        chosenSuggestion.label === text &&
        chosenSuggestion.projectId === doc.projectId &&
        chosenSuggestion.version === doc.version &&
        chosenSuggestion.selectionKey === JSON.stringify(selection)
        ? chosenSuggestion
        : undefined;
    },
    [
      requestSuggestions,
      chosenSuggestion,
      doc.projectId,
      doc.version,
      selection
    ]
  );
  /**
   * `text` is a verified recipe the user picked that no longer fits. It was
   * offered as the app's own work, so it is never sent to the AI instead.
   */
  const isLostRecipe = useCallback(
    (text: string) =>
      Boolean(chosenSuggestion?.proposal) &&
      chosenSuggestion?.label === text &&
      !findDirectSuggestion(text),
    [chosenSuggestion, findDirectSuggestion]
  );
  /** The last thing the user asked, which is what "try again" repeats. */
  const lastAsk = useMemo(() => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.kind === 'user') {
        return entry;
      }
    }
    return null;
  }, [entries]);
  /**
   * The proposal the prompt's keys act on: the newest one still open, even
   * when a later proposal has already been decided. Older open proposals
   * keep their own buttons.
   */
  const openProposal = useMemo(
    () => findOpenProposal(conversation),
    [conversation]
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  // Consent withdrawn (Stop here, or a re-read that no longer verifies it)
  // ends the request in flight: nothing more of it is read or applied.
  // Only a request that consent let through is ended: one still waiting on
  // the consent question is that question's to settle.
  const consentedRequestRef = useRef<AbortController | null>(null);
  const wasConsentAllowed = useRef(consentAllowed);
  useEffect(() => {
    if (wasConsentAllowed.current && !consentAllowed) {
      consentedRequestRef.current?.abort();
      consentedRequestRef.current = null;
    }
    wasConsentAllowed.current = consentAllowed;
  }, [consentAllowed]);

  /**
   * Right before an encrypted project's request leaves the device: re-read
   * and verify this account's consent, ask when this device has not granted
   * it for this copy and provider, and answer why nothing may be sent, or
   * the consent to send under (none for a plaintext project).
   */
  const ensureConsent = useCallback(
    async (
      signal: AbortSignal
    ): Promise<
      { refusal: string } | { consent: AssistantSendConsent | undefined }
    > => {
      const gate = consentRef.current;
      if (!gate) return { consent: undefined };
      const current = consentStatusRef.current;
      if (!current) return { refusal: ASSISTANT_CONSENT_NOT_GIVEN };
      const route = assistantConsentRoute(current);
      const decision = await gate.confirm(route);
      if (signal.aborted) return { refusal: ASSISTANT_CONSENT_NOT_GIVEN };
      if (decision.kind === 'permitted') return { consent: decision.consent };
      if (decision.kind === 'blocked') {
        return { refusal: decision.message };
      }
      const allowed = await new Promise<boolean>((resolve) => {
        const settle = (value: boolean) => {
          signal.removeEventListener('abort', onAbort);
          setConsentPrompt(null);
          resolve(value);
        };
        const onAbort = () => settle(false);
        signal.addEventListener('abort', onAbort, { once: true });
        setConsentPrompt({
          route,
          label: describeAssistantRoute(current),
          mayTrain: current.encryptedProjectMayTrain === true,
          zeroDataRetention:
            current.source !== 'personal' && current.zeroDataRetention === true,
          resolve: settle
        });
      });
      if (!allowed || signal.aborted) {
        return { refusal: ASSISTANT_CONSENT_NOT_GIVEN };
      }
      // Allowed just now: read and verify it once more, so the request
      // carries this device's grant of exactly the stored record.
      const granted = await gate.confirm(route);
      if (signal.aborted) return { refusal: ASSISTANT_CONSENT_NOT_GIVEN };
      if (granted.kind === 'permitted') return { consent: granted.consent };
      return {
        refusal:
          granted.kind === 'blocked'
            ? granted.message
            : ASSISTANT_CONSENT_NOT_GIVEN
      };
    },
    []
  );

  const stopConsent = useCallback(async () => {
    // The request in flight ends first; the revocation is then written.
    abortRef.current?.abort();
    abortRef.current = null;
    if (await consentRef.current?.stop()) {
      setNotice(
        'The assistant no longer reads this project. Nothing more is sent.'
      );
    }
  }, []);

  // The same conditions promptFilesRef takes a file on, plus room for it.
  const canAttach =
    configured && !hidden && pending.length < MAX_ASSISTANT_ATTACHMENTS;
  const latest = useMemo(
    () => latestReplySummary(entries, unitLabel(doc.units)),
    [entries, doc.units]
  );
  useEffect(() => {
    onActivity?.({
      thinking,
      unread,
      context: selectionSummary,
      unavailable,
      canAttach,
      latest
    });
  }, [
    onActivity,
    thinking,
    unread,
    selectionSummary,
    unavailable,
    canAttach,
    latest
  ]);

  useEffect(() => {
    if (collapsed) {
      return;
    }
    let active = true;
    void import('@openzcad/ai-contracts/auto-parameterize')
      .then(({ createAutoParameterizeProposal }) => {
        if (active) {
          setAutoParameterizeResult({
            document: doc,
            selection,
            // Grouped and named as a typed request gets it; the older recipe
            // still binds what the menu does not recommend.
            proposal:
              createWholePartProposal(doc, selection) ??
              createAutoParameterizeProposal(doc, selection)
          });
        }
      })
      .catch(() => {
        if (active) {
          setAutoParameterizeResult({
            document: doc,
            selection,
            proposal: null
          });
        }
      });
    return () => {
      active = false;
    };
  }, [collapsed, doc, selection]);

  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setRefreshedStatus(null);
    setStatusError(null);
    void (
      effectiveAssistant
        ? Promise.resolve(effectiveAssistant)
        : loadAssistantStatus(controller.signal)
    )
      .then((next) => {
        if (controller.signal.aborted) return;
        setStatus(next);
        if (next.credits) setCredits(next.credits);
      })
      .catch(() => {
        // The raw reason ("status check failed (503)", "Failed to fetch") is
        // the network's, not something the user can act on.
        if (!controller.signal.aborted) {
          setStatusError(
            "The assistant can't be reached right now. Verified recipes still work."
          );
        }
      });
    return () => controller.abort();
  }, [effectiveAssistant]);

  // The deployment's assistant spends this month's credits; a personal key
  // pays for itself, so it shows none.
  const refreshCredits = useCallback(() => {
    if (!signedIn) return;
    void loadAssistantStatus()
      .then((next) => setCredits(next.credits ?? null))
      .catch(() => {
        // The line keeps its last reading; the next turn refreshes it.
      });
  }, [signedIn]);
  const deploymentSource = effectiveAssistant?.source === 'deployment';
  useEffect(() => {
    // Settings' status carries no credits; the assistant's own status does.
    if (deploymentSource) refreshCredits();
    else if (effectiveAssistant) setCredits(null);
  }, [deploymentSource, effectiveAssistant, refreshCredits]);

  // Opening a project brings its conversation with it. A turn in flight belongs
  // to the document that asked for it, so switching projects cancels it rather
  // than letting the reply land in someone else's thread.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    const restored = loadAssistantThread(projectId);
    dispatch({ type: 'restore', entries: restored });
    setThreadProjectId(projectId);
    // Scrollback that was already there is not news, however the stream is.
    seenCountRef.current = restored.length;
    setNotice(null);
    setAnnouncement('');
    setUnread(0);
    setScrollback(false);
  }, [projectId]);

  useEffect(() => {
    const clear = () => {
      abortRef.current?.abort();
      abortRef.current = null;
      dispatch({ type: 'restore', entries: [] });
      seenCountRef.current = 0;
      setNotice(null);
      setAnnouncement('');
      setUnread(0);
    };
    window.addEventListener(ASSISTANT_HISTORY_CLEARED_EVENT, clear);
    return () =>
      window.removeEventListener(ASSISTANT_HISTORY_CLEARED_EVENT, clear);
  }, []);

  // Every turn is written straight back: a browser tab is closed without
  // ceremony, and a thread that only survives a clean exit is not a record.
  useEffect(() => {
    if (threadProjectId !== projectId) {
      return;
    }
    saveAssistantThread(projectId, entries, Date.now());
  }, [entries, projectId, threadProjectId]);

  // Replies that land behind a tucked-away stream are what the prompt's dot
  // is counting; opening the stream is the acknowledgement.
  useEffect(() => {
    if (threadProjectId !== projectId) {
      // Mid project switch: the entries on screen are the old document's.
      return;
    }
    if (!collapsed || entries.length < seenCountRef.current) {
      // Either the user is looking at the thread, or it was replaced wholesale
      // by a project switch or a clear — neither leaves anything unread.
      seenCountRef.current = entries.length;
      setUnread(0);
      return;
    }
    const arrived = entries
      .slice(seenCountRef.current)
      .filter((entry) => entry.kind !== 'user').length;
    seenCountRef.current = entries.length;
    if (arrived > 0) {
      setUnread((count) => count + arrived);
    }
  }, [collapsed, entries, projectId, threadProjectId]);

  /**
   * Always `'instant'`, for the jump button as well as the pinning.
   *
   * The thread sets `scroll-behavior: smooth`, and `'auto'` defers to exactly
   * that. An animated scroll fires scroll events from its intermediate frames,
   * which read as "the user scrolled away": that switches pinning off and
   * strands the thread mid-conversation when a reply lands meanwhile.
   */
  const scrollToLatest = useCallback(() => {
    const thread = threadRef.current;
    if (thread) {
      thread.scrollTo({ top: latestScrollTop(thread), behavior: 'instant' });
    }
  }, []);

  // The user's own new ask always comes into view, wherever the thread was
  // left: a long reply can stop the follow above it (latestScrollTop), and
  // the next ask must not then land out of sight.
  const latestAskId = lastAsk?.id ?? null;
  const shownAskIdRef = useRef(latestAskId);
  useLayoutEffect(() => {
    if (latestAskId === shownAskIdRef.current) {
      return;
    }
    shownAskIdRef.current = latestAskId;
    if (!collapsed && !hidden && latestAskId !== null) {
      scrollToLatest();
      setAtBottom(true);
    }
  }, [latestAskId, collapsed, hidden, scrollToLatest]);

  // Keep the newest turn in view — but only when the user is already reading the
  // end of the thread. Yanking someone out of scrollback to show a reply is how
  // a long conversation becomes unusable, so a jump button is offered instead.
  // New content moves the thread, never the user's own arrival at the foot:
  // `atBottom` is read through its ref because following a tall reply stops at
  // its ask (latestScrollTop), so re-running on arrival threw the thread back
  // up and took Apply out from under the pointer mid-click.
  useLayoutEffect(() => {
    if (collapsed || hidden) {
      return;
    }
    if (atBottomRef.current) {
      scrollToLatest();
    }
  }, [
    collapsed,
    hidden,
    entries,
    conversation.status,
    progress.text,
    scrollback,
    scrollToLatest
  ]);

  // The prompt taking focus brings the stream up, so a tucked-away
  // conversation is one click on the bar away. Only the moment focus arrives
  // opens it: hiding it while the prompt keeps focus has to stick.
  const wasPromptingRef = useRef(prompting);
  // Set when "hide" hands focus to the prompt itself: that arrival must not
  // bring straight back up the stream the user just put away.
  const keepTuckedRef = useRef(false);
  useEffect(() => {
    const tookFocus = prompting && !wasPromptingRef.current;
    wasPromptingRef.current = prompting;
    const keepTucked = keepTuckedRef.current;
    if (tookFocus || !collapsed) {
      keepTuckedRef.current = false;
    }
    if (tookFocus && collapsed && !hidden && !keepTucked) {
      onCollapsedChange(false);
    }
  }, [prompting, collapsed, hidden, onCollapsedChange]);

  // A press anywhere but the stream or the prompt line tucks the stream away.
  // Capture phase, so a canvas or menu that stops propagation still counts.
  // The conversation and any request in flight keep running; the prompt's
  // dot reports what lands meanwhile.
  const panelRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (collapsed || hidden) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        panelRef.current?.contains(target) ||
        target.closest(ASSISTANT_PROMPT_SELECTOR) ||
        pressesSteppedCube(target) ||
        // The consent question and the shared confirm (Clear conversation)
        // are the panel's own, portaled out of it.
        target.closest('[data-assistant-consent]') ||
        target.closest('.confirm-backdrop')
      ) {
        return;
      }
      onCollapsedChange(true);
    }
    window.document.addEventListener('pointerdown', onPointerDown, true);
    return () =>
      window.document.removeEventListener('pointerdown', onPointerDown, true);
  }, [collapsed, hidden, onCollapsedChange]);

  // History takes the stage's height, and a tablet's view cube, which stands
  // over the stream (assistant.css), makes way for it. Written as a style, as
  // the docks write their widths: the viewer paints the cube, and redraws it
  // when an ancestor's style changes (OrientationWidget).
  useLayoutEffect(() => {
    if (!scrollback || collapsed || hidden) return;
    const workspace = panelRef.current?.closest<HTMLElement>('.workspace');
    workspace?.style.setProperty('--stream-history', '1');
    return () => {
      workspace?.style.removeProperty('--stream-history');
    };
  }, [scrollback, collapsed, hidden]);

  // Reopening the stream lands at the newest turn, which stands on the prompt.
  useLayoutEffect(() => {
    if (!collapsed && !hidden) {
      scrollToLatest();
      setAtBottom(true);
    }
  }, [collapsed, hidden, scrollToLatest]);

  const send = useCallback(
    async (
      text: string,
      attachments: AssistantAttachmentPreview[],
      answers?: ReturnType<typeof collectedAnswers>,
      answeredEntryId?: string,
      askedAsRecipe = false
    ) => {
      const recipe =
        attachments.length === 0 &&
        !answers &&
        (askedAsRecipe ||
          findDirectSuggestion(text) !== undefined ||
          isLostRecipe(text));
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      // "Don't use AI" stops this turn wherever it is: before the send,
      // while a native credential is readied, before any retry, or while
      // the reply streams.
      const gateSignal = builtInGateRef.current?.signal() ?? null;
      const stopForDecline = () => controller.abort(gateSignal?.reason);
      if (gateSignal?.aborted) stopForDecline();
      else
        gateSignal?.addEventListener('abort', stopForDecline, { once: true });
      setNotice(null);
      setProgress({ stage: 'reading', text: '' });
      // Drop any live preview: it belongs to a proposal this turn supersedes.
      void onPreview(null);
      dispatch({ type: 'preview', entryId: null });
      dispatch({
        type: 'submit',
        id: nextEntryId('user'),
        text,
        at: Date.now(),
        attachments,
        ...(answers ? { answers } : {}),
        ...(answeredEntryId ? { answeredEntryId } : {}),
        ...(recipe ? { recipe } : {})
      });
      setAnnouncement('The assistant is thinking.');

      let reachedProvider = false;
      try {
        const allEdgesFillet =
          attachments.length === 0 && !answers
            ? createAllEdgesFilletProposal(doc, selection, text)
            : null;
        if (allEdgesFillet?.error) throw new Error(allEdgesFillet.error);
        // F03: one simple hole in the selected flat face, provider-free,
        // through the manual Hole command and the same exact preflight.
        const selectedFaceHole =
          attachments.length === 0 && !answers && !allEdgesFillet
            ? createSelectedFaceHoleProposal(doc, selection, text)
            : null;
        if (selectedFaceHole?.error) throw new Error(selectedFaceHole.error);
        const verifiedSuggestion =
          attachments.length === 0 ? findDirectSuggestion(text) : undefined;
        const localProposal =
          allEdgesFillet?.proposal ??
          selectedFaceHole?.proposal ??
          verifiedSuggestion?.proposal;
        const replyWith = (reply: AssistantReply) => {
          const entryId = nextEntryId('reply');
          dispatch({ type: 'reply', id: entryId, reply, at: Date.now() });
          if (reply.kind === 'patch') dispatch({ type: 'preview', entryId });
          setAnnouncement(announcementFor(reply));
        };
        const proposeLocally = async (
          local: CadPatchProposal,
          refused: string
        ) => {
          const proposal = parseCadPatchProposal(structuredClone(local));
          const preview = await onPreview(proposal);
          if (!preview.ok) {
            throw new Error(
              `${refused} Nothing was changed.\n\n${withoutFeatureLead(preview.reason, preview.featureName).text}`
            );
          }
          replyWith({ kind: 'patch', proposal, readings: [] });
        };
        if (localProposal) {
          await proposeLocally(localProposal, RECIPE_REFUSED);
          return;
        }
        if (recipe) throw new Error(LOST_RECIPE_NOTICE);
        // "Parameterize this part" is measuring and naming, which the app
        // does better than a model: it answers, or asks which aspect is
        // meant, and only passes on wording it cannot read.
        let model = doc;
        let scope = selection;
        const ask =
          attachments.length === 0
            ? parameterizeAsk(
                conversation.entries,
                text,
                answers,
                answeredEntryId
              )
            : null;
        if (ask) {
          const plan = () =>
            planParameterize(model, selection, ask.request, ask.answers);
          let planned = plan();
          if (planned.kind === 'measure' && onAnalyze) {
            setProgress({ stage: 'measuring', text: '' });
            const derived = await onAnalyze(sourceDoc, planned.analysis);
            if (controller.signal.aborted) {
              throw new DOMException('Stopped.', 'AbortError');
            }
            model = { ...sourceDoc, derived };
            setAnalyzedDocument(model);
            planned = plan();
            setProgress({ stage: 'reading', text: '' });
          }
          switch (planned.kind) {
            case 'propose':
              await proposeLocally(
                planned.proposal,
                'The parameters did not pass exact geometry preflight.'
              );
              return;
            case 'ask':
              replyWith({
                kind: 'questions',
                preamble: planned.preamble,
                questions: planned.questions
              });
              return;
            case 'explain':
              replyWith({ kind: 'message', message: planned.message });
              return;
            case 'model':
              scope = planned.selection;
              break;
          }
          if (!configured) throw new Error(PARAMETERIZE_NEEDS_AI);
        }
        // An encrypted project sends only with this account's verified
        // consent for it (ADR-024 Phase 6); a plaintext one has no gate.
        const consented = await ensureConsent(controller.signal);
        if (controller.signal.aborted) {
          throw new DOMException('Stopped.', 'AbortError');
        }
        if ('refusal' in consented) throw new Error(consented.refusal);
        if (consentRef.current) consentedRequestRef.current = controller;
        // The built-in AI's opt-in, asked at the send: an answer can change
        // (a decline lost to another tab, say) while this turn was waiting.
        const refusal = builtInSendRefusal();
        if (refusal) throw new Error(refusal);
        // One immutable snapshot per turn: if the selection or document changes
        // while the provider is thinking, this turn still means what it meant
        // when it was sent.
        reachedProvider = true;
        const reply = await streamAssistantReply(
          {
            prompt: text,
            ...(answeredEntryId
              ? {
                  selectionPrompt:
                    selectionIntentForFollowup(
                      conversation.entries,
                      answeredEntryId
                    ) ?? ''
                }
              : {}),
            digest: withDrawing(
              createCadDocumentDigest(model, scope),
              drawingDigest?.() ?? null
            ),
            history: historyForRequest(conversation),
            // Verified just above: this device's grant of this project's
            // consent, checked again at the send.
            ...(consented.consent ? { consent: consented.consent } : {}),
            attachments: attachments.map((attachment) => ({
              id: attachment.id,
              mediaType: attachment.mediaType,
              dataBase64: attachment.dataBase64,
              label: attachment.label
            }))
          },
          {
            signal: controller.signal,
            // Asked again before every attempt, the free retry included.
            sendBlocked: builtInSendRefusal,
            // Stated to the Worker, which refuses a route the account's
            // saved settings do not select (review round 6).
            intendedRoute: () => builtInGateRef.current?.intendedRoute(),
            // The reply is one JSON object, so until it closes the only honest
            // progress is the fields already on the wire.
            onDelta: (partial) => setProgress(readAssistantProgress(partial)),
            // The exact preflight decides before the reply is shown. A
            // refusal the model can fix (an unknown identifier, a build
            // warning) uses the message's one free retry, told what failed.
            check: async (candidate) => {
              if (candidate.kind !== 'patch') return { ok: true };
              const preview = await onPreview(candidate.proposal);
              if (preview.ok) return { ok: true };
              return {
                ok: false,
                error: new Error(
                  `The proposed change did not pass exact geometry preflight. Nothing was changed.\n\n${withoutFeatureLead(preview.reason, preview.featureName).text}`
                ),
                ...(preflightRetryable(preview.reason)
                  ? {
                      feedback: `The app's exact geometry preflight refused the patch: ${preview.reason}`
                    }
                  : {})
              };
            }
          }
        );
        const entryId = nextEntryId('reply');
        dispatch({
          type: 'reply',
          id: entryId,
          reply,
          at: Date.now()
        });
        if (reply.kind === 'patch') {
          dispatch({ type: 'preview', entryId });
        }
        setAnnouncement(announcementFor(reply));
      } catch (error) {
        if (
          error instanceof AssistantStreamError &&
          error.code === 'AI_CREDITS_EXHAUSTED' &&
          error.credits
        ) {
          setCredits(error.credits);
        }
        if (
          error instanceof AssistantStreamError &&
          error.code === ASSISTANT_DATA_CONSENT_REQUIRED_CODE
        ) {
          onDataConsentRefused?.();
        }
        if (
          error instanceof AssistantStreamError &&
          error.code === ASSISTANT_ROUTE_MISMATCH_CODE
        ) {
          // The account's settings select another route than this page's
          // copy: read them and the opt-in again and show what the account
          // holds. Nothing is resent.
          onRouteMismatch?.();
        }
        if (
          !controller.signal.aborted &&
          error instanceof AssistantStreamError &&
          error.code === ENCRYPTED_PROJECT_ASSISTANT_CONSENT_REQUIRED_CODE
        ) {
          const refreshed = await loadAssistantStatus(controller.signal).catch(
            () => null
          );
          if (refreshed && !controller.signal.aborted) {
            consentedRequestRef.current = null;
            setRefreshedStatus({ from: effectiveAssistant, status: refreshed });
          }
        }
        if (controller.signal.aborted) {
          dispatch({ type: 'cancel' });
          setAnnouncement('Stopped.');
          return;
        }
        const message =
          error instanceof Error
            ? error.message
            : 'The assistant could not answer.';
        dispatch({
          type: 'fail',
          id: nextEntryId('error'),
          at: Date.now(),
          message
        });
        setAnnouncement(`Failed. ${message.split('\n')[0]}`);
      } finally {
        gateSignal?.removeEventListener('abort', stopForDecline);
        // Charged, retried or refunded: the line says what is left now.
        if (reachedProvider && !controller.signal.aborted) refreshCredits();
      }
    },
    [
      conversation,
      configured,
      doc,
      sourceDoc,
      onAnalyze,
      onPreview,
      selection,
      drawingDigest,
      findDirectSuggestion,
      isLostRecipe,
      ensureConsent,
      effectiveAssistant,
      refreshCredits,
      onDataConsentRefused,
      onRouteMismatch,
      builtInSendRefusal
    ]
  );

  const handledRequestId = useRef<number | null>(null);
  useEffect(() => {
    if (!request || handledRequestId.current === request.id) {
      return;
    }
    handledRequestId.current = request.id;
    const text = request.text.trim();
    if (!text) {
      return;
    }
    if (!thinking && pendingRef.current.length === 0 && isLostRecipe(text)) {
      onDraft?.(text);
      setNotice(LOST_RECIPE_NOTICE);
      return;
    }
    const verified = Boolean(
      findDirectSuggestion(text) ||
      parseAllEdgesFilletRequest(text) ||
      parseSelectedFaceHoleRequest(text) ||
      readParameterizeRequest(text)?.plain
    );
    if (thinking || (!configured && !verified)) {
      // Handed back to the prompt line rather than lost. An unconfigured
      // assistant already says so in its own status line.
      onDraft?.(text);
      if (thinking) {
        setNotice('Still answering. Press Enter again when it finishes.');
      } else if (readParameterizeRequest(text)) {
        setNotice(PARAMETERIZE_NEEDS_AI);
      } else {
        // Said where the question was asked: the status line alone left a
        // signed-out ask looking like a search that found nothing (I8).
        const reason =
          statusNotice ??
          (status || statusError
            ? "The assistant can't answer questions right now."
            : 'Still starting. Press Enter again in a moment.');
        setNotice(`${reason} Your question is back in the prompt line.`);
      }
      return;
    }
    const attachments = pendingRef.current as AssistantAttachmentPreview[];
    updatePending(() => []);
    void send(text, attachments);
    // Only a new request id sends; the rest are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  function sendAnswers(entry: AssistantQuestionsEntry) {
    const answers = collectedAnswers(entry);
    if (
      answers.length === 0 ||
      thinking ||
      (!answeredOnDevice(entry) && builtInSendRefusal())
    ) {
      return;
    }
    const text = allQuestionsAnswered(entry)
      ? answers.map((answer) => answer.value).join('; ')
      : `${answers.map((answer) => answer.value).join('; ')} — choose sensible defaults for anything I did not answer.`;
    void send(text, [], answers, entry.id);
  }

  function applySuggestion(suggestion: AssistantSuggestion) {
    // Offered, not sent: the opener is a starting point to edit, and a click
    // that fires a request the user has not read yet is a trap.
    setChosenSuggestion({
      ...suggestion,
      projectId: doc.projectId,
      version: doc.version,
      selectionKey: JSON.stringify(selection)
    });
    onDraft?.(suggestion.label);
  }

  async function analyzeSelection() {
    if (!onAnalyze || analysisBusy) return;
    const bodyIds = [
      ...new Set([
        ...selection.bodyIds,
        ...selection.topologies.map((item) => item.bodyId)
      ])
    ];
    const faceHashes = selection.topologies
      .filter((item) => item.kind === 'face')
      .flatMap((item) => (typeof item.hash === 'number' ? [item.hash] : []));
    if (bodyIds.length !== 1 || faceHashes.length > 2) {
      setNotice('Select one part and optionally one or two faces to analyze.');
      return;
    }
    const epoch = ++analysisEpoch.current;
    setAnalysisBusy(true);
    setNotice(null);
    try {
      const derived = await onAnalyze(sourceDoc, {
        bodyId: bodyIds[0]!,
        faceHashes
      });
      if (epoch !== analysisEpoch.current) return;
      setAnalyzedDocument({ ...sourceDoc, derived });
      setNotice(
        'Analysis done. Review the edits below; unmeasured dimensions stay as they are.'
      );
    } catch (error) {
      if (epoch === analysisEpoch.current)
        setNotice(
          error instanceof Error ? error.message : 'Part analysis failed.'
        );
    } finally {
      if (epoch === analysisEpoch.current) setAnalysisBusy(false);
    }
  }

  function stopThinking() {
    abortRef.current?.abort();
    abortRef.current = null;
  }

  /**
   * Somewhere for focus to stay when the control that had it goes away with
   * what it did — stop, clear, the jump button — instead of falling back to
   * the top of the page.
   */
  function focusThread() {
    threadRef.current?.focus({ preventScroll: true });
  }

  /**
   * Tucks the stream away. Focus inside it moves to the prompt line, the
   * stream's own foot and where ⌘J and a new question start from; arriving
   * there would normally bring the stream straight back, so this once it
   * does not.
   */
  function hideStream() {
    const active = window.document.activeElement;
    const prompt = window.document.querySelector<HTMLElement>(
      `${ASSISTANT_PROMPT_SELECTOR} input:not([type='file'])`
    );
    if (
      prompt &&
      !prompting &&
      active instanceof Node &&
      panelRef.current?.contains(active)
    ) {
      keepTuckedRef.current = true;
      prompt.focus({ preventScroll: true });
      if (window.document.activeElement !== prompt) {
        keepTuckedRef.current = false;
      }
    }
    onCollapsedChange(true);
  }

  // A removed drawing's button goes with it; focus moves to its neighbour's,
  // or to the prompt line, where the next ask is typed and "attach" now
  // stands, once the tray is empty.
  const pendingFocusRef = useRef<number | null>(null);
  useEffect(() => {
    const index = pendingFocusRef.current;
    if (index === null) {
      return;
    }
    pendingFocusRef.current = null;
    const buttons = panelRef.current?.querySelectorAll<HTMLButtonElement>(
      '.assistant-pending-item button'
    );
    const neighbour =
      buttons && buttons.length > 0
        ? buttons[Math.min(index, buttons.length - 1)]
        : null;
    const prompt = window.document.querySelector<HTMLElement>(
      `${ASSISTANT_PROMPT_SELECTOR} input:not([type='file'])`
    );
    if (neighbour) {
      neighbour.focus();
    } else if (prompt) {
      prompt.focus({ preventScroll: true });
    } else {
      focusThread();
    }
  }, [pending]);

  function removePending(id: string) {
    pendingFocusRef.current = pendingRef.current.findIndex(
      (item) => item.id === id
    );
    updatePending((current) => current.filter((item) => item.id !== id));
  }

  function retry(ask: AssistantUserEntry) {
    if (builtInSendRefusal()) return;
    // A drawing whose bytes aged out of storage cannot be resent; the words
    // can.
    const attachments = ask.attachments.filter(
      (attachment) => attachment.dataBase64
    );
    if (ask.answers.length > 0) {
      // Answers go again as answers: the thread shows them as a list again,
      // and the follow-up keeps the selection intent of the original ask.
      void send(
        ask.text,
        attachments,
        ask.answers,
        answeredQuestionsEntryId(entries, ask)
      );
      return;
    }
    // A thread stored before asks carried `recipe` still says so in the
    // refusal that followed. A typed fillet or hole reads the same there, and
    // is an ordinary ask once it cannot run here.
    const next = entries[entries.indexOf(ask) + 1];
    const refusedRecipe =
      next?.kind === 'message' &&
      next.text.startsWith(RECIPE_REFUSED) &&
      !parseAllEdgesFilletRequest(ask.text) &&
      !parseSelectedFaceHoleRequest(ask.text);
    void send(
      ask.text,
      attachments,
      undefined,
      undefined,
      ask.recipe || refusedRecipe
    );
  }

  async function clearThread() {
    if (
      confirmDestructive &&
      !(await confirmInPage({
        title: 'Clear the conversation?',
        body: 'The AI conversation for this project is removed. This cannot be undone.',
        confirmLabel: 'Clear conversation'
      }))
    ) {
      return;
    }
    stopThinking();
    void onPreview(null);
    dispatch({ type: 'reset' });
    clearAssistantThread(projectId);
    setNotice(null);
    setAnnouncement('');
    setUnread(0);
    setScrollback(false);
    focusThread();
  }

  async function addFiles(files: readonly File[]) {
    setNotice(null);
    for (const file of files) {
      const remaining = MAX_ASSISTANT_ATTACHMENTS - pendingRef.current.length;
      if (remaining <= 0) {
        setNotice(
          `Only ${MAX_ASSISTANT_ATTACHMENTS} drawings can be attached at once.`
        );
        break;
      }
      try {
        const converted = await attachmentsFromFile(
          file,
          nextEntryId('att'),
          remaining
        );
        // Reading the live list here rather than a snapshot from before the
        // await is what keeps a concurrent drop from discarding this one.
        updatePending((current) =>
          [...current, ...converted].slice(0, MAX_ASSISTANT_ATTACHMENTS)
        );
      } catch (error) {
        setNotice(
          error instanceof AttachmentError || error instanceof Error
            ? error.message
            : `${file.name} could not be attached.`
        );
      }
    }
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (!configured) {
      return;
    }
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void addFiles(files);
    }
  }

  async function previewProposal(entryId: string, proposal: CadPatchProposal) {
    if (conversation.previewEntryId === entryId) {
      await onPreview(null);
      dispatch({ type: 'preview', entryId: null });
      return;
    }
    const preview = await onPreview(proposal);
    if (!preview.ok) {
      setNotice(`That patch could not be previewed: ${preview.reason}`);
      return;
    }
    dispatch({ type: 'preview', entryId });
  }

  async function applyProposal(entryId: string, proposal: CadPatchProposal) {
    if (applyingEntryRef.current) {
      return;
    }
    applyingEntryRef.current = entryId;
    setApplyingEntryId(entryId);
    void onPreview(null);
    dispatch({ type: 'preview', entryId: null });
    // A patch can still fail here — an expression that will not evaluate, or a
    // body an earlier operation consumed. Leave the card open when it does
    // rather than reporting a success that did not happen.
    try {
      if (!(await onApply(proposal))) {
        setNotice(
          'That patch could not be applied. See the activity log for details.'
        );
        return;
      }
      dispatch({ type: 'resolve-proposal', entryId, status: 'applied' });
      setNotice(null);
    } catch {
      setNotice(
        'That patch could not be applied. See the activity log for details.'
      );
    } finally {
      applyingEntryRef.current = null;
      setApplyingEntryId(null);
    }
  }

  function rejectProposal(entryId: string) {
    if (conversation.previewEntryId === entryId) {
      void onPreview(null);
    }
    dispatch({
      type: 'resolve-proposal',
      entryId,
      status: 'rejected'
    });
  }

  // The prompt line's keys, while it is empty: Enter applies the proposal
  // waiting at the foot of the stream (or sends a drawing that waits there),
  // `p` previews it, Escape hides that preview, ⌘↑ opens scrollback. Escape
  // never rejects: a rejection is final, and the press was usually meant to
  // leave the field. Kept in a ref so one listener sees the current turn.
  const promptKeyRef = useRef<
    (key: AssistantPromptKeyDetail['key']) => boolean
  >(() => false);
  promptKeyRef.current = (key) => {
    if (hidden) {
      return false;
    }
    if (key === 'history') {
      if (collapsed) {
        onCollapsedChange(false);
      }
      setScrollback((open) => collapsed || !open);
      return true;
    }
    if (collapsed) {
      return false;
    }
    const busy = thinking || applyingEntryId !== null;
    if (key === 'apply') {
      if (openProposal && !busy) {
        void applyProposal(openProposal.id, openProposal.proposal);
        return true;
      }
      if (pendingRef.current.length > 0 && !busy && configured) {
        const attachments = pendingRef.current as AssistantAttachmentPreview[];
        updatePending(() => []);
        void send(
          `Model the part in ${attachments.length === 1 ? 'this drawing' : 'these drawings'}.`,
          attachments
        );
        return true;
      }
      return false;
    }
    if (!openProposal || busy) {
      return false;
    }
    if (key === 'preview') {
      void previewProposal(openProposal.id, openProposal.proposal);
      return true;
    }
    // Escape: hide the preview, or let the field have the key.
    if (conversation.previewEntryId !== openProposal.id) {
      return false;
    }
    void previewProposal(openProposal.id, openProposal.proposal);
    return true;
  };
  // Files pasted into the prompt line attach the way a drop here does, and
  // bring a tucked-away stream up so the drawing can be seen.
  const promptFilesRef = useRef<(files: File[]) => boolean>(() => false);
  promptFilesRef.current = (files) => {
    // Nothing reads a drawing without a provider, and a drawing that can
    // never be sent is a dead end; the pasted file is left to the bar.
    if (hidden || !configured) {
      return false;
    }
    if (collapsed) {
      onCollapsedChange(false);
    }
    void addFiles(files);
    return true;
  };
  useEffect(() => {
    function onPromptKey(event: Event) {
      const { key } = (event as CustomEvent<AssistantPromptKeyDetail>).detail;
      if (promptKeyRef.current(key)) {
        event.preventDefault();
      }
    }
    function onPromptFiles(event: Event) {
      const { files } = (event as CustomEvent<AssistantPromptFilesDetail>)
        .detail;
      if (promptFilesRef.current(files)) {
        event.preventDefault();
      }
    }
    window.addEventListener(ASSISTANT_PROMPT_KEY_EVENT, onPromptKey);
    window.addEventListener(ASSISTANT_PROMPT_FILES_EVENT, onPromptFiles);
    return () => {
      window.removeEventListener(ASSISTANT_PROMPT_KEY_EVENT, onPromptKey);
      window.removeEventListener(ASSISTANT_PROMPT_FILES_EVENT, onPromptFiles);
    };
  }, []);

  /**
   * A failed all-edge fillet offers the same ask at a radius that builds:
   * the one the kernel proved, else half. Only for a preflight failure of a
   * plain-words ask (answers and drawings retry as they were).
   */
  function smallerRetryFor(failure: string) {
    if (
      !lastAsk ||
      lastAsk.answers.length > 0 ||
      lastAsk.attachments.length > 0 ||
      !isPreflightFailure(failure)
    ) {
      return null;
    }
    return smallerFilletRetry(lastAsk.text, doc.units, failure);
  }

  /**
   * A failure reads as one line saying what failed, its reason quieter
   * under it: the kernel's long explanation opened with "Failed" and a
   * preamble naming the gate rather than the problem.
   */
  function renderFailure(text: string) {
    const { headline, detail } = failureParts(text, unitLabel(doc.units));
    return (
      <>
        <div className="assistant-failure-head">
          <X size={13} aria-hidden="true" />
          <span className="visually-hidden">Failed: </span>
          <RichText text={headline} className="assistant-failure-title" />
        </div>
        {detail && (
          <RichText
            text={detail}
            className="assistant-card-copy assistant-failure-detail"
          />
        )}
      </>
    );
  }

  function renderEntry(entry: AssistantEntry) {
    if (entry.kind === 'user') {
      return (
        <Turn role="user" at={entry.at} key={entry.id}>
          {entry.answers.length > 0 ? (
            <dl className="assistant-answer-list">
              {entry.answers.map((answer) => (
                <div key={answer.questionId}>
                  <dt>{answer.prompt}</dt>
                  <dd>{answer.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="assistant-ask">{entry.text}</p>
          )}
          {entry.attachments.length > 0 && (
            <div className="assistant-thumbs">
              {entry.attachments.map((attachment) =>
                attachment.dataBase64 ? (
                  <img
                    key={attachment.id}
                    src={attachmentDataUrl(attachment)}
                    alt={attachment.label}
                    title={attachment.label}
                  />
                ) : (
                  // The bytes aged out of storage; the fact of the drawing
                  // is still part of the record.
                  <span
                    className="assistant-thumb-gone"
                    key={attachment.id}
                    title={`${attachment.label} — no longer stored`}
                  >
                    <ImageIcon size={13} aria-hidden="true" />
                    {attachment.label}
                  </span>
                )
              )}
            </div>
          )}
        </Turn>
      );
    }
    if (entry.kind === 'questions') {
      return (
        <Turn role="assistant" at={entry.at} key={entry.id}>
          <QuestionCard
            entry={entry}
            busy={thinking || (sendBlocked && !answeredOnDevice(entry))}
            onAnswer={(questionId, value) =>
              dispatch({
                type: 'answer',
                entryId: entry.id,
                questionId,
                value
              })
            }
            onSend={() => sendAnswers(entry)}
          />
        </Turn>
      );
    }
    if (entry.kind === 'proposal') {
      return (
        <Turn role="assistant" at={entry.at} key={entry.id}>
          <ProposalCard
            entry={entry}
            busy={thinking || applyingEntryId !== null}
            applying={applyingEntryId === entry.id}
            previewing={conversation.previewEntryId === entry.id}
            // The prompt's keys act on the newest open proposal only.
            keyed={openProposal?.id === entry.id}
            onPreview={() => {
              void previewProposal(entry.id, entry.proposal);
            }}
            onApply={() => {
              void applyProposal(entry.id, entry.proposal);
            }}
            onReject={() => rejectProposal(entry.id)}
          />
        </Turn>
      );
    }
    // Only the newest failure offers remedies: an older one failed a
    // different ask, and would resend the wrong thing.
    const remedies =
      entry.tone === 'error' && entry === entries.at(-1) ? lastAsk : null;
    const smallerRetry = remedies ? smallerRetryFor(entry.text) : null;
    return (
      <Turn role="assistant" at={entry.at} key={entry.id}>
        <div className={`assistant-card message ${entry.tone}`}>
          {entry.tone === 'error' ? (
            renderFailure(entry.text)
          ) : (
            <RichText text={entry.text} className="assistant-card-copy" />
          )}
          {remedies && (
            <div className="assistant-card-actions">
              {smallerRetry && (
                <button
                  type="button"
                  className="assistant-primary"
                  disabled={thinking || sendBlocked}
                  title={`Send "${smallerRetry.text}"`}
                  onClick={() => {
                    if (!builtInSendRefusal()) void send(smallerRetry.text, []);
                  }}
                >
                  {smallerRetry.label}
                </button>
              )}
              <button
                type="button"
                disabled={thinking || sendBlocked}
                title={`Send "${remedies.text}" again`}
                onClick={() => retry(remedies)}
              >
                <RotateCcw size={12} aria-hidden="true" />
                Try again
              </button>
            </div>
          )}
        </div>
      </Turn>
    );
  }

  if (collapsed) {
    return null;
  }

  const modelLabel = status?.configured
    ? `${status.model.slice(status.model.lastIndexOf('/') + 1)} · ${status.reasoningEffort}`
    : signInRequired
      ? 'Signed out'
      : 'Unavailable';
  const modelDescription = status?.configured
    ? `${status.model} · ${status.reasoningEffort} reasoning`
    : 'Assistant unavailable';

  return (
    <section
      ref={panelRef}
      className={`assistant-panel${dragging ? ' dragging' : ''}${
        hidden ? ' assistant-off-screen' : ''
      }${scrollback ? ' scrollback' : ''}`}
      aria-label="AI modeling assistant"
      aria-hidden={hidden || undefined}
      onDragOver={(event) => {
        // Taken either way: an untaken drop navigates the tab to the file.
        event.preventDefault();
        if (!configured) {
          // No provider, nothing to read the drawing; say so with the cursor.
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'none';
          }
          return;
        }
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      {/* The stream's title row: what it is, the model answering, and the
          actions on the stream itself. */}
      <header className="assistant-head">
        <span className="assistant-eyebrow">Assistant</span>
        <span className="assistant-model" title={modelDescription}>
          {modelLabel}
          {status?.configured && (
            <span className="visually-hidden"> reasoning</span>
          )}
        </span>
        <span className="assistant-head-actions">
          {/* Pressed says whether scrollback is open. */}
          <button
            type="button"
            className={`assistant-head-action${scrollback ? ' active' : ''}`}
            title={`History (${platformShortcutLabel('Ctrl+↑')})`}
            aria-label="History"
            aria-pressed={scrollback}
            onClick={() => setScrollback((open) => !open)}
          >
            <History size={13} aria-hidden="true" />
          </button>
          {entries.length > 0 && (
            <button
              type="button"
              className="assistant-head-action"
              title="Clear this project's conversation"
              aria-label="Clear this project's conversation"
              disabled={applyingEntryId !== null}
              onClick={() => void clearThread()}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
          {/* Tucks the stream away behind the prompt line: the thread is
              kept, and the assistant key (⌘J unless remapped) brings it
              back. */}
          <button
            type="button"
            className="assistant-head-action"
            title={labelWithKey('Hide the assistant', hideKey)}
            aria-label="Hide the assistant"
            onClick={hideStream}
          >
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </span>
      </header>

      <div
        className="assistant-thread"
        ref={threadRef}
        tabIndex={-1}
        onScroll={(event) => {
          const thread = event.currentTarget;
          const distance =
            thread.scrollHeight - thread.scrollTop - thread.clientHeight;
          // A card that grows after it renders (a reading table, a thumbnail)
          // must not read as the user having scrolled away.
          setAtBottom(distance < 48);
        }}
      >
        {entries.length === 0 &&
          (!recipesOnly || verifiedSuggestions.length > 0) && (
            <div className="assistant-empty">
              <p className="assistant-empty-lead">
                {signInRequired
                  ? 'Works without signing in'
                  : notOnServer
                    ? 'Works without the assistant'
                    : 'Ask for a part, or drop in a drawing. You approve every change.'}
              </p>
              <ul className="assistant-suggestions">
                {(recipesOnly ? verifiedSuggestions : suggestions).map(
                  (suggestion) => (
                    <li key={suggestion.id}>
                      <button
                        type="button"
                        className="assistant-suggestion"
                        disabled={!configured && !suggestion.proposal}
                        onClick={() => applySuggestion(suggestion)}
                      >
                        <span
                          className="assistant-turn-mark"
                          aria-hidden="true"
                        >
                          ›
                        </span>
                        <span>{suggestion.label}</span>
                        {suggestion.proposal && (
                          <span className="assistant-suggestion-badge">
                            {suggestion.previewOnly ? 'Preview' : 'Verified'}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                )}
              </ul>
            </div>
          )}

        {groups.map((group) => (
          <div className="assistant-day" key={group.key}>
            {/* Today needs no landmark; an older day does. */}
            {group.label !== 'Today' && (
              <div className="assistant-day-rule">
                <span>{group.label}</span>
              </div>
            )}
            {group.entries.map((entry) => renderEntry(entry))}
          </div>
        ))}

        {/* An ask with nothing under it was stopped — by "stop", a project
            switch or a closed tab. Said once, at the foot, never stored. */}
        {!thinking && entries.at(-1)?.kind === 'user' && (
          <p className="assistant-stopped">
            Stopped before the assistant answered.
          </p>
        )}

        {thinking && (
          <div className="assistant-turn assistant assistant-working">
            <div className="assistant-turn-body">
              <span className="assistant-card-label">Thinking</span>
              <span className="assistant-working-copy">
                {describeProgress(progress, selectionSummary)}
                {progress.text && !progress.withTable && (
                  <em className="assistant-working-text">{progress.text}</em>
                )}
              </span>
              <button
                type="button"
                className="assistant-link"
                onClick={() => {
                  stopThinking();
                  focusThread();
                }}
                aria-label="Stop the assistant"
                title="Stop"
              >
                Stop
              </button>
              {progress.withTable && (
                <RichText
                  text={progress.withTable}
                  className="assistant-working-reply"
                />
              )}
            </div>
          </div>
        )}
      </div>

      {!atBottom && entries.length > 0 && (
        <button
          type="button"
          className="assistant-jump"
          onClick={() => {
            scrollToLatest();
            setAtBottom(true);
            focusThread();
          }}
        >
          <ArrowDown size={12} aria-hidden="true" />
          Jump to latest
        </button>
      )}

      {/* What stands between the stream and the prompt: notices, drawings
          waiting for the next ask, and the verified recipes. */}
      <footer className="assistant-actions">
        {notice && (
          <p className="assistant-notice" role="status">
            {notice}
          </p>
        )}
        {optInRequired && !disabledReason && !optIn?.loading ? (
          <AssistantOptIn
            zeroDataRetention={status?.zeroDataRetention === true}
            provider={status?.provider ?? ''}
            model={status?.model ?? ''}
            error={optIn?.error ?? null}
            saving={optIn?.saving ?? false}
            allowUnavailable={optIn?.allowUnavailable ?? false}
            retryUnavailable={optIn?.retryUnavailable ?? false}
            declineSaving={optIn?.declineSaving ?? false}
            onChoose={(allowed) => optIn?.onChoose(allowed)}
            onRetry={optIn?.onRetry}
            onReload={optIn?.onReload}
          />
        ) : signInRequired ? (
          <div className="assistant-optin assistant-sign-in">
            <p role="status">{ASSISTANT_SIGN_IN_REQUIRED}</p>
            <button
              type="button"
              className="primary"
              onClick={() => onSignIn?.()}
            >
              Sign in
            </button>
          </div>
        ) : (
          !configured &&
          statusNotice &&
          // The notice above says this too when it hands a question back.
          !notice?.startsWith(statusNotice) && (
            <p className="assistant-notice" role="status">
              {statusNotice}
            </p>
          )
        )}
        {configured && credits && credits.remaining === 0 && (
          <p className="assistant-notice assistant-credits-out" role="status">
            {creditsExhaustedMessage(credits)}
            {/* Not in the iPhone and iPad app: Premium is sold only on the
                web, so the app makes no offer of it (lib/storePolicy). */}
            {credits.plan === 'free' && presentsPlans() && (
              <>
                {' '}
                Premium includes {PREMIUM_CREDITS_LABEL}.{' '}
                <button
                  type="button"
                  className="assistant-link"
                  onClick={() => setPlansOpen(true)}
                >
                  See plans
                </button>
              </>
            )}
          </p>
        )}
        {configured && credits && credits.remaining > 0 && (
          <p className="assistant-credits">
            {credits.remaining.toLocaleString()} of{' '}
            {credits.total.toLocaleString()} credits left · resets{' '}
            {formatCreditReset(credits.resetsAt)}
          </p>
        )}
        {configured && consent?.status.kind === 'locked' && (
          <p className="assistant-notice" role="status">
            {ASSISTANT_CONSENT_LOCKED_NOTICE}
          </p>
        )}
        {configured && consent?.error && !consentPrompt && (
          <p className="assistant-notice" role="alert">
            {consent.error}
          </p>
        )}
        {configured && consentAllowed && (
          <AssistantConsentChip
            routeLabel={consentRouteLabel}
            onStop={() => void stopConsent()}
          />
        )}
        {pending.length > 0 && (
          <div className="assistant-pending">
            {pending.map((attachment) => (
              <span className="assistant-pending-item" key={attachment.id}>
                <img
                  src={attachmentDataUrl(attachment)}
                  alt={attachment.label}
                />
                <span className="assistant-pending-label">
                  {attachment.label}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.label}`}
                  onClick={() => removePending(attachment.id)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            ))}
            <span className="assistant-pending-hint">
              {configured
                ? `attached to the next ask${credits ? ` · ${messageCreditCost(pending.length)} credits` : ''} · Enter sends without words`
                : 'attached to the next ask'}
            </span>
          </div>
        )}
        {(onAnalyze ||
          (entries.length > 0 && verifiedSuggestions.length > 0) ||
          editCatalog.candidates.length > 0 ||
          editCatalog.measuredOnly.length > 0) && (
          // One line of tools rather than three stacked rows: the analysis,
          // then the two folded lists, each opening below the line.
          <div className="assistant-tools">
            {onAnalyze && (
              <div className="assistant-actions-row">
                <button
                  type="button"
                  className="assistant-verified-action"
                  disabled={
                    thinking || analysisBusy || applyingEntryId !== null
                  }
                  onClick={() => {
                    void analyzeSelection();
                  }}
                >
                  {analysisBusy
                    ? 'Analyzing selected geometry…'
                    : 'Analyze selected geometry'}
                </button>
              </div>
            )}
            {/* Once a thread exists the recipes fold under one line: listed
            whole, they stood under every conversation however long
            (13 November review, I72). One click still opens them. */}
            {entries.length > 0 && verifiedSuggestions.length > 0 && (
              <details className="assistant-edit-catalog">
                <summary>
                  Verified recipes ({verifiedSuggestions.length})
                </summary>
                {verifiedSuggestions.map((suggestion) => (
                  <button
                    key={suggestion.id}
                    type="button"
                    className="assistant-verified-action"
                    disabled={thinking || applyingEntryId !== null}
                    onClick={() => applySuggestion(suggestion)}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{suggestion.label}</span>
                    <span className="assistant-suggestion-badge">
                      {suggestion.previewOnly ? 'Preview' : 'Verified'}
                    </span>
                  </button>
                ))}
              </details>
            )}
            {(editCatalog.candidates.length > 0 ||
              editCatalog.measuredOnly.length > 0) && (
              <details className="assistant-edit-catalog">
                <summary>
                  Measured edits ({editCatalog.candidates.length})
                </summary>
                {editCatalog.candidates.map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    className="assistant-verified-action"
                    title={candidate.description}
                    disabled={thinking || applyingEntryId !== null}
                    onClick={() =>
                      applySuggestion({
                        id: candidate.id,
                        label: candidate.label,
                        proposal: proposalForEditCandidate(candidate)
                      })
                    }
                  >
                    <span>{candidate.label}</span>
                    <span className="assistant-suggestion-badge">Preview</span>
                  </button>
                ))}
                {editCatalog.measuredOnly.map((measurement, index) => (
                  <p key={`${measurement.bodyId}:${index}`}>
                    {measurement.label}: {measurement.value} {measurement.unit}{' '}
                    — measured only. {measurement.reason}
                  </p>
                ))}
                {!editCatalog.complete && (
                  <p>
                    This list may not include every editable feature. Select
                    specific faces to refine the analysis.
                  </p>
                )}
              </details>
            )}
          </div>
        )}
      </footer>
      <p className="visually-hidden" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {consentPrompt && consent && (
        <AssistantConsentDialog
          routeLabel={consentPrompt.label}
          mayTrain={consentPrompt.mayTrain}
          zeroDataRetention={consentPrompt.zeroDataRetention}
          error={consent.error}
          onAllow={async () => {
            if (await consent.allow(consentPrompt.route)) {
              consentPrompt.resolve(true);
            }
          }}
          onCancel={() => consentPrompt.resolve(false)}
        />
      )}
      {confirmDialog}
      {plansOpen && (
        <Suspense fallback={null}>
          <AboutDialog initialTab="plans" onClose={() => setPlansOpen(false)} />
        </Suspense>
      )}
    </section>
  );
}
