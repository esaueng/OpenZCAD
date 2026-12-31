import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { Info, Magnet, TriangleAlert, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import {
  CompactCommandTrayContext,
  useCompactCommandRowHost,
  useCompactStatusHost,
  useInCompactShell
} from './compact/compactSlots';
import { statusLead, touchWording } from '../lib/touchWording';
import type { WorkspaceSaveState } from '../lib/cloudProjectAutosave';
import { OVERLAY_EXIT_MS, useDelayedUnmount } from '../hooks/useDelayedUnmount';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { useNoticePlaced } from '../hooks/useNoticePlaced';
import { usePacedStatus } from '../hooks/usePacedStatus';
import {
  advanceStatusClock,
  STATUS_CLOCK_STEP_MS,
  STATUS_LIFETIME_MS,
  TOUCH_STATUS_LIFETIME_MS,
  statusExpiresAt
} from '../lib/statusLifetime';
import { WORKSPACE_SAVE_STATE_PRESENTATION } from '../lib/workspaceSaveStatePresentation';
import type { StatusTone } from './StatusActivityLog';

/**
 * A message worth going back to the log for: a warning, or a refusal worded
 * as one ("Cannot use Box: …", "Not created — …") whatever its tone.
 */
const REFUSAL_PATTERN =
  /refus|cannot|can't|not created|not applied|not changed|no change/i;

function isNotableStatus(status: string, tone: StatusTone): boolean {
  return tone === 'warning' || REFUSAL_PATTERN.test(status);
}

/** How many messages' stamps and kinds the readout keeps by their text. */
const KEPT_MESSAGES = 32;

/** What the readout keeps of a message it may still be drawing. */
interface KeptMessage {
  at: number;
  sticky: boolean;
  refusal: boolean;
  /** The source's longer word (StatusEntry.detail), which Why? opens. */
  detail?: string;
}

/**
 * Keeps `text`'s stamp and kind, most recent last, and drops the oldest
 * beyond `KEPT_MESSAGES`, never one in `pinned`: the message on the card
 * and the one waiting its turn keep theirs however many pass by (review of
 * #2546: at the 33rd message the whole map was cleared under a message
 * still drawn, and its close and Escape went with it).
 */
export function keepMessage(
  kept: Map<string, KeptMessage>,
  text: string,
  message: KeptMessage,
  pinned: ReadonlyArray<string | null>
): void {
  kept.delete(text);
  kept.set(text, message);
  if (kept.size <= KEPT_MESSAGES) return;
  for (const key of kept.keys()) {
    if (kept.size <= KEPT_MESSAGES) break;
    if (key === text || pinned.includes(key)) continue;
    kept.delete(key);
  }
}

/** The status row an unwrapped line takes on the stage (quiet-stage.css). */
const STATUS_ROW_PX = 28;

/**
 * The status line's row: on the regular stage the line is one card with its
 * actions (and a refusal's opened Why? detail), and the card is the row's
 * height; a phone draws the line as its own row.
 */
function statusRow(body: HTMLElement): HTMLElement {
  const row = body.parentElement;
  return row?.classList.contains('workspace-toast-pill') ? row : body;
}

/** A section cut on screen whose controls are put away. */
export interface SectionStatus {
  /** "Section · XY plane". */
  label: string;
  /** M09: the overlap note for the cut, or null when nothing overlaps. */
  note: string | null;
  onTurnOff(): void;
  /**
   * Build's section panel is open beside the rail: the message that turned
   * the cut on reads first, and the cut's line takes the row once it has
   * gone. Put away (or with no panel), the line stands at once.
   */
  controlsShown?: boolean;
}

interface WorkspaceReadoutProps {
  status: string;
  statusAt?: number;
  statusSticky?: boolean;
  /**
   * The source refused what was asked (StatusEntry.refusal). On the
   * regular stage a refusal stays until closed or replaced, reads on one
   * line with Why? to open it, and is the one message a close is offered
   * for even when set sticky. Never read from the words.
   */
  statusRefusal?: boolean;
  /**
   * The source's longer word for the message (StatusEntry.detail): the
   * reason a parameter edit was refused, a kernel's diagnostic. It is what
   * a refusal's Why? opens; a refusal with none offers Why? only while its
   * line is cut short.
   */
  statusDetail?: string;
  statusImmediate?: boolean;
  /**
   * The exact-geometry line while the model is not ready: the worker phase
   * and what the viewport shows meanwhile. A state rather than a message, it
   * never expires. A live message is drawn in front of it, never hidden
   * behind it: a project open or a refused shortcut during a slow worker
   * start used to expire unseen behind this line.
   */
  geometryStatus?: { phase: string; projection: string } | null;
  /**
   * A section cut on while its controls are put away (Assemble, View, or
   * Build after Escape): the line says which cut, with Turn off beside it.
   * A state like the geometry line, it never expires: a live message is
   * drawn in its place while it lasts, and the cut's line comes back after.
   * Before, a chip in the bottom-right corner said it, over the cube (I49).
   */
  section?: SectionStatus | null;
  tone: StatusTone;
  /** The status says nothing happened (StatusEntry.neutral): a grey dot. */
  neutral?: boolean;
  /** A tool card is up and carries the message itself. */
  muted?: boolean;
  /** Opens Settings › Activity log. */
  onOpenLog(): void;
  /**
   * Undoes the commit the status reports ("Added box."); offered beside the
   * toast while it shows that status (13 November review I22).
   */
  onUndo?: () => void;
  /**
   * A remedy for the state the status reports, offered beside it while it
   * shows that status (Take over editing, beside the notice that the tab
   * editing the project never answered). `id` marks the button
   * (`data-status-action`).
   */
  statusAction?: { id: string; label: string; run(): void } | null;
  /**
   * The context-sensitive next-step line the status bar showed beside the
   * message: what a click takes, what Escape does next. The tool card and the
   * selection dock carry it visually now; it stays here for assistive tech.
   */
  prompt: string | null;
  /**
   * The prompt is the idle bar's resting line ("Search commands · ? shortcuts")
   * rather than guidance: it stays in the field at any width, where a card
   * over the bar would only repeat the bar's own name.
   */
  promptResting?: boolean;
  /**
   * The step chip (U13 owner decision 7): the prompt in about five words,
   * read where the guidance line stood. The line itself stays the status
   * summary's for assistive technology and opens from the chip's ⓘ. Null,
   * nothing is drawn but the resting line.
   */
  step?: string | null;
  /** Additional measurement guidance, exposed with the full instructions. */
  instructionDetails?: string | null;
  /**
   * What is picked: its name and key measurement, read at the head of the
   * bar's guidance line. It stays while a status message has the toast,
   * which only the guidance makes way for.
   */
  pick?: ReactNode;
  /**
   * A refused edit with no control open to explain it (a refused drag): the
   * compact "Not built · Why?", read after the pick and before the key hints.
   */
  notice?: ReactNode;
  /**
   * U12: the notice is a refused edit's. The compact workspace leaves out
   * the guidance line, so it takes this notice into its sheet, where the
   * edit it explains is, as it takes a command's bar. The regular workspace
   * ignores it.
   */
  noticeInSheet?: boolean;
  /**
   * U09: an in-place command's bar. It takes the guidance row while a
   * command runs, so its step is read where every hint is.
   */
  commandRow?: ReactNode;
  /**
   * The workspace summary the status bar carried for assistive tech: project,
   * feature and body counts, warnings and sync state. Kept as an
   * off-screen group so screen readers (and the specs) still have it.
   */
  projectName: string | null;
  featureCount: number;
  /** Visible committed bodies; consumed sources and previews are excluded. */
  bodyCount: number;
  previewActive?: boolean;
  warningCount: number;
  documentVersion: number | null;
  saveState: WorkspaceSaveState;
  /**
   * A direct edit is being checked before it is saved. The top bar reads
   * "Saving" for it; the footer names the step, so it never says "Saved"
   * beside that.
   */
  editPending?: boolean;
  /**
   * How a rotate drag turns the view. Shown on the orbit buttons and the
   * view cube's help; the summary carries it for assistive tech. Absent, it
   * is left out.
   */
  orbitMode?: 'free' | 'turntable';
  /**
   * The command bar at the foot of the stage: the one place to search
   * commands or ask the assistant, under the guidance line.
   */
  searchBar: ReactNode;
  /**
   * The toast that is up and the status entry (its `statusAt` stamp) it
   * restates, or null. That status, and only that one, steps aside for good
   * rather than returning for a moment as the toast leaves. Any other status
   * (set before or after, or under a toast that restates none) keeps its
   * lifetime.
   */
  repeatingToast?: { toastId: number; statusAt: number } | null;
}

/**
 * The bar's own name ("Search commands · ? shortcuts") with the words a short
 * bar can spare marked for it: "Search · ?" beside the key badge, rather than
 * the line cut off mid-word and no badge (quiet-stage.css). A device with no
 * keys spares the key instead: "Search commands" (touch-targets.css).
 */
function restingWords(line: string): ReactNode {
  if (!line.startsWith('Search commands')) return line;
  return line.split(/( commands| · \?| shortcuts)/).map((part, index) =>
    index % 2 === 1 ? (
      <span
        key={part}
        className={
          part === ' · ?' ? 'workspace-hint-key' : 'workspace-hint-spare'
        }
      >
        {part}
      </span>
    ) : (
      part
    )
  );
}

/**
 * What the status bar said, as a toast above the viewport dock: the live
 * message while it has its lifetime, nothing once it has gone quiet. It is
 * also a handle for the activity log, a page in Settings.
 */
export function WorkspaceReadout({
  status: givenStatus,
  statusAt,
  statusSticky,
  statusRefusal = false,
  statusDetail,
  statusImmediate = false,
  geometryStatus = null,
  section = null,
  tone,
  neutral = false,
  muted = false,
  onOpenLog,
  onUndo,
  statusAction = null,
  prompt: givenPrompt,
  promptResting = false,
  step: givenStep = null,
  instructionDetails = null,
  pick = null,
  notice: givenNotice = null,
  noticeInSheet = false,
  commandRow: givenCommandRow = null,
  projectName,
  featureCount,
  bodyCount,
  previewActive = false,
  warningCount,
  documentVersion,
  saveState,
  editPending = false,
  orbitMode,
  searchBar,
  repeatingToast = null
}: WorkspaceReadoutProps) {
  // Every line this component says is worded for the device here, once: with
  // no keys and no mouse, "click" is a tap and a clause that only names a
  // key goes (touchWording). The log keeps the words as they were sent.
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  const status = touchOnly ? touchWording(givenStatus) : givenStatus;
  const prompt =
    touchOnly && givenPrompt ? touchWording(givenPrompt) : givenPrompt;
  const step = touchOnly && givenStep ? touchWording(givenStep) : givenStep;
  const laneRef = useRef<HTMLDivElement>(null);
  // The compact workspace takes an in-place command's bar into its sheet
  // (U12); the lane then reads as one with no command row.
  // A refused edit's notice goes there too, while no command's bar has the
  // row (a running command reads before the notice, as on the stage).
  const sheetNotice =
    noticeInSheet && givenCommandRow === null ? givenNotice : null;
  const compactRowHost = useCompactCommandRowHost(
    givenCommandRow !== null || sheetNotice !== null
  );
  const commandRow = compactRowHost ? null : givenCommandRow;
  // In the compact workspace the status is not a control: the activity log
  // it opens on the regular stage is in Settings there, and the line stands
  // over the model, where a tap picks what is under it. Its actions (Undo,
  // Turn off and the like) stay buttons.
  const compactShell = useInCompactShell();
  const statusHost = useCompactStatusHost();
  const notice = compactRowHost && sheetNotice !== null ? null : givenNotice;
  const hasCommandRow = commandRow !== null;
  // The rows over the bar: the pick's card and the notice's own row.
  const hasGuidanceCard = !hasCommandRow && (pick !== null || notice !== null);
  useLayoutEffect(() => {
    const lane = laneRef.current;
    const viewer = lane?.closest<HTMLElement>('.viewer-area');
    if (!lane || !viewer || (!hasCommandRow && !hasGuidanceCard)) return;
    const measure = () => {
      const command = lane.querySelector<HTMLElement>('.in-place-command');
      const height = command?.getBoundingClientRect().height ?? 0;
      if (height > 0) {
        viewer.style.setProperty(
          '--in-place-command-h',
          `${Math.ceil(height)}px`
        );
      }
      // The gap belongs to a row that is drawn. A guidance element with no
      // height (the pick's row while an operation is armed) still added it,
      // and the notice lane stood 8px up, over the handle's value chip.
      const guidanceHeight = Array.from(
        lane.querySelectorAll<HTMLElement>(
          ':scope > .workspace-hint.is-selection, :scope > .workspace-notice'
        )
      )
        .map((row) => Math.ceil(row.getBoundingClientRect().height))
        .filter((height) => height > 0)
        .reduce((sum, height) => sum + height + 8, 0);
      viewer.style.setProperty('--workspace-guidance-h', `${guidanceHeight}px`);
    };
    measure();
    // Watching the lane also handles a lazy command replacing its fallback,
    // extra actions wrapping, and the viewport narrowing during a command.
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(lane);
    return () => {
      observer?.disconnect();
      viewer.style.removeProperty('--in-place-command-h');
      viewer.style.removeProperty('--workspace-guidance-h');
    };
  }, [hasCommandRow, hasGuidanceCard]);
  // A refusal stays on the regular stage until it is closed or the next
  // message replaces it (U13 owner decision 8): it says what to do instead,
  // and eight seconds was not always enough to read it. The phone keeps
  // its own pacing.
  const staysUntilClosed = !compactShell && statusRefusal;
  const sticky = (statusSticky ?? false) || staysUntilClosed;
  // A message already past its lifetime when the readout mounts — entering
  // the workspace long after it was set — is not news, and stays gone (a
  // refusal too: it stays only while it is the news).
  const [expiredAtMount] = useState(() => {
    if (statusAt === undefined) {
      return null;
    }
    const expiry = statusExpiresAt({
      at: statusAt,
      sticky: statusSticky ?? false
    });
    return expiry !== null && Date.now() >= expiry ? statusAt : null;
  });
  // A message closed with its × (or Escape) is gone for good; the next one
  // is news again.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  // Closing a message still in its dwell, with a newer one waiting its
  // turn behind it, shows the newer one at once rather than closing it
  // unread (review of #2546).
  const [flushedAt, setFlushedAt] = useState<number | null>(null);
  // Each message's stamp and kind by its text. The card draws the paced
  // message, which in a dwell is not the newest, and its close and its
  // refusal look act on the one drawn.
  const messages = useRef(new Map<string, KeptMessage>());
  const drawnRef = useRef<string | null>(null);
  if (status !== '') {
    keepMessage(
      messages.current,
      status,
      {
        at: statusAt ?? 0,
        sticky: statusSticky ?? false,
        refusal: statusRefusal,
        ...(statusDetail ? { detail: statusDetail } : {})
      },
      [drawnRef.current]
    );
  }
  // A refusal reads on one line; Why? opens the whole of it.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => setExpanded(false), [statusAt]);
  const pillRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const messageId = useId();
  const detailId = useId();
  const messageRef = useRef<HTMLSpanElement>(null);
  // The lifetime is counted in steps on the page's own timers, so time the
  // page could not draw — a viewer frame holding the main thread — does not
  // use it up (lib/statusLifetime).
  const [expiredAt, setExpiredAt] = useState<number | null>(null);
  // A line with a button keeps the full time: by keyboard or by a screen
  // reader its Undo takes longer to reach than its words do to read.
  const offersAction = Boolean(onUndo) || statusAction !== null;
  const lifetime =
    compactShell && !statusRefusal && tone !== 'warning' && !offersAction
      ? TOUCH_STATUS_LIFETIME_MS
      : STATUS_LIFETIME_MS;
  useEffect(() => {
    if (
      statusAt === undefined ||
      statusAt === 0 ||
      statusAt === expiredAtMount ||
      sticky
    ) {
      return;
    }
    let elapsed = 0;
    let countedAt = statusAt;
    const count = () => {
      const now = Date.now();
      elapsed = advanceStatusClock(elapsed, now - countedAt);
      countedAt = now;
      return elapsed >= lifetime;
    };
    if (count()) {
      setExpiredAt(statusAt);
      return;
    }
    const timer = window.setInterval(() => {
      if (count()) {
        window.clearInterval(timer);
        setExpiredAt(statusAt);
      }
    }, STATUS_CLOCK_STEP_MS);
    return () => window.clearInterval(timer);
  }, [statusAt, sticky, expiredAtMount, lifetime]);
  // A settled message an action toast already said ("Deleted Boss bore."
  // under "Deleted Boss bore · Undo") is spent: it used to come back for a
  // beat as the toast faded, and the toast jumped up its row and down again.
  // Which status a toast repeats is fixed when that status is set (App
  // records its stamp), so a toast raised later, or a status set while it is
  // up, never retires a status it does not restate.
  const repeated =
    repeatingToast !== null &&
    statusAt !== undefined &&
    repeatingToast.statusAt === statusAt;
  // Recorded while the toast is up, whatever the tone: after a delete the
  // model is still rebuilding when the toast is raised, and a toast dismissed
  // before the rebuild settled left nothing to retire the repeat later.
  const [spentAt, setSpentAt] = useState<number | null>(null);
  useEffect(() => {
    if (repeated && statusAt !== undefined) setSpentAt(statusAt);
  }, [repeated, statusAt]);
  // A stamp of 0 is the message retired outright (a workspace switch, a
  // cleared pick): a staying refusal goes with it, or it followed the user
  // into the next mode and stood over its step chip (review of #2546). Only
  // a sticky mode line the app set as one outlives it.
  const expired =
    statusAt !== undefined &&
    (statusAt === closedAt ||
      statusAt === expiredAtMount ||
      (statusAt === 0 && (!statusSticky || statusRefusal)) ||
      (!sticky &&
        (statusAt === 0 ||
          statusAt === expiredAt ||
          (statusAt === spentAt && !repeated))));
  const messageLive = !expired && status !== '';
  // A cut left on is the floor under the message once the geometry is ready:
  // the line between messages, and while a tool card carries the message
  // (muted) too, since the card does not say the model is cut.
  const sectionLine = section
    ? `${section.label}${section.note ? ' · overlap in this cut' : ''}`
    : null;
  // The message that turned the cut on ("Section view on: XY plane · …")
  // says less than the cut's own line, which has Turn off beside it: for
  // its 8 s the way off was missing.
  const sectionShown =
    geometryStatus === null &&
    sectionLine !== null &&
    (!messageLive ||
      Boolean(muted) ||
      (status.startsWith('Section view on:') && !section?.controlsShown));
  // The geometry line is the floor under the message: it carries the live
  // message ahead of the phase, and the projection note once it has gone.
  const line = sectionShown
    ? sectionLine
    : geometryStatus
      ? messageLive
        ? `${status} · ${geometryStatus.phase}`
        : `${geometryStatus.phase} · ${geometryStatus.projection}`
      : status;
  const quiet = !sectionShown && geometryStatus === null && expired;
  const shown = sectionShown || (!quiet && !muted && line !== '');
  // The log keeps every message; the toast holds each long enough to read.
  // The cut's line is a state coming back, not news to read: held behind a
  // retired message's dwell, the spent message came back with no Turn off.
  // Live geometry state is not news to pace (#1632). Each line that carries
  // a phase remembers its message, so once the model is ready the phase
  // leaves at once while the message keeps its dwell, and a newer message
  // still waits its turn behind the message alone.
  const phaseLines = useRef(new Map<string, string>());
  if (!sectionShown && geometryStatus && messageLive) {
    phaseLines.current.delete(line);
    phaseLines.current.set(line, status);
    for (const key of phaseLines.current.keys()) {
      if (phaseLines.current.size <= KEPT_MESSAGES) break;
      if (key !== line && key !== drawnRef.current)
        phaseLines.current.delete(key);
    }
  }
  // What the readout keeps of the message a drawn line says: the line may
  // carry a geometry phase after the message ("Fillet … · Rebuilding…"),
  // and the message's stamp and kind are its own, not the decorated
  // line's (re-check of #2546: Why? and Dismiss left while the phase
  // showed).
  const keptFor = (drawn: string) =>
    messages.current.get(phaseLines.current.get(drawn) ?? drawn);
  const isRefusalStatus = (drawn: string) => keptFor(drawn)?.refusal ?? false;
  const geometryReady = geometryStatus === null;
  const settleGeometry = (shownLine: string, next: string) => {
    const message = phaseLines.current.get(shownLine);
    if (message === undefined || !geometryReady) return null;
    return message === next ? next : message;
  };
  // A rebuild that fails says so at once, but only as it fails: ordinary
  // messages after it are paced again.
  const failurePhase =
    geometryStatus !== null && tone === 'warning' ? geometryStatus.phase : null;
  const announcedFailure = useRef<string | null>(null);
  const failureArrived =
    failurePhase !== null && announcedFailure.current !== failurePhase;
  useEffect(() => {
    announcedFailure.current = failurePhase;
  }, [failurePhase]);
  const paced = usePacedStatus(
    line,
    sectionShown ? 'ready' : tone,
    shown,
    isNotableStatus,
    statusImmediate ||
      sectionShown ||
      failureArrived ||
      (flushedAt !== null && flushedAt === statusAt),
    settleGeometry
  );
  // The message on the card, pinned in `messages` while it is drawn.
  drawnRef.current = shown ? paced.status : null;
  const undoShown =
    shown && !sectionShown && Boolean(onUndo) && paced.status === line;
  const statusActionShown =
    shown &&
    !sectionShown &&
    !undoShown &&
    statusAction !== null &&
    paced.status === line;
  // The geometry line keeps the row while the model is not ready, and a
  // failed rebuild keeps it there for good: the cut's way off stays beside
  // it, or a phone with its view tools folded had none.
  const turnOffShown =
    section !== null &&
    (sectionShown
      ? paced.status === line
      : geometryStatus !== null && shown && !undoShown);
  // Only what the user would go back for earns a counter: rebuild stages
  // and saves passed over in a burst are routine, and "10 more in log"
  // after adding one box sent people looking for a problem there was not.
  const missed =
    paced.skipped > 0
      ? `${paced.skipped} ${paced.skipped === 1 ? 'warning' : 'warnings'}`
      : null;
  // A retired or expired message leaves the bar reading as nothing happening,
  // but only once its fade has run: emptied at the fade's first frame, the
  // pill snapped to a bare dot and then faded.
  const fading = useDelayedUnmount(
    quiet ? null : paced.status,
    OVERLAY_EXIT_MS
  );
  const shownStatus = quiet ? (fading.rendered ?? '') : paced.status;
  // Held through the fade once a refusal expires: the text stays drawn for
  // that 100ms, wrapped, and the rows above keep clear of it until it goes.
  const refusal = isRefusalStatus(shownStatus) && (shown || quiet);
  // What Why? opens (preview check of #2546: it opened nothing more than
  // the line). The full text of a refusal is its source's longer word
  // (StatusEntry.detail: a parameter's reason, a kernel's diagnostic) when
  // it gave one, and otherwise the line itself where one line cut it
  // short. A refusal with no more to say than its whole line offers none.
  const shownDetail = keptFor(shownStatus)?.detail ?? null;
  const [cutShort, setCutShort] = useState(false);
  const whyRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const message = messageRef.current;
    if (!message || compactShell || !refusal || expanded) return;
    // Measured as if Why? were not there: the button takes room from the
    // line, and a line cut only by Why? itself kept it at widths where a
    // fresh card would offer none (re-check of #2546). The card's 6 px gap
    // goes with it.
    const measure = () => {
      const why = whyRef.current;
      const room = why ? why.offsetWidth + 6 : 0;
      setCutShort(message.scrollWidth > message.clientWidth + room + 1);
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(message);
    return () => observer?.disconnect();
  }, [compactShell, refusal, expanded, shownStatus]);
  // A refusal or a warning is news to read whatever covers the stage: over
  // a full compact sheet, where an ordinary status with nothing to tap steps
  // aside, it keeps its place at the sheet's foot (compact-shell.css,
  // #2434). Held through the fade as the refusal is.
  const standing =
    refusal ||
    (paced.tone === 'warning' && shownStatus !== '' && (shown || quiet));
  // Something to tap beside the line (Undo, Turn off section, Take over
  // editing).
  const hasAction = undoShown || statusActionShown || turnOffShown;
  // A wrapped line is taller than the 28px row the notice lane allows a
  // status, so the rows stacked above it (the Undo toast) lift by its real
  // height, published on the viewer as the activity pill publishes its own.
  // A phone's notice stands at the stage's top instead, clear of the line
  // wherever it is (compact-shell.css), so nothing is published there. The
  // body is taken by a callback ref: the sheet coming up to full moves the
  // line onto the notice host as a new node, which the measure must follow.
  //
  // Any status a phone wraps (quiet-stage.css) is taller than that row too,
  // and the panel in a phone's lane, which stood a fixed 40px over the
  // lane's foot, covered its last lines with Hide panels (#2414). Every
  // drawn status publishes its height (--workspace-status-live-h); a refusal
  // publishes a second one, which holds through its fade.
  const [statusBody, setStatusBody] = useState<HTMLElement | null>(null);
  const drawn = refusal || shown;
  useNoticePlaced(shown && statusBody ? statusRow(statusBody) : null);
  useLayoutEffect(() => {
    if (!drawn || !statusBody) return;
    const viewer = statusBody.closest<HTMLElement>('.viewer-area');
    if (!viewer) return;
    const measured = statusRow(statusBody);
    const measure = () => {
      const height = measured.getBoundingClientRect().height;
      if (height <= 0) return;
      const value = `${Math.ceil(height)}px`;
      viewer.style.setProperty('--workspace-status-live-h', value);
      if (refusal) viewer.style.setProperty('--workspace-toast-live-h', value);
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(measured);
    return () => {
      observer?.disconnect();
      viewer.style.removeProperty('--workspace-status-live-h');
      viewer.style.removeProperty('--workspace-toast-live-h');
    };
  }, [drawn, refusal, statusBody, shownStatus]);
  // On the stage, a refusal fades in once the Undo toast's glide up to its
  // row has made room (quiet-stage.css). Taking the place of a status
  // already drawn, it had no fade to wait: the taller text stood at once and
  // the toast's foot covered its top lines for the glide (#2434). Such a
  // refusal starts hidden again, for the stylesheet to fade in after the
  // glide. The row it replaces is the line's, one row high or wrapped.
  // A refusal its Why? opens grows the same way, and waits the same way.
  // The row is the element the lift is published from (the card on the
  // regular stage): a source's longer word opened by Why? is drawn beside
  // the line, not in it, and grew the card while the line kept its height,
  // so the opened refusal stood at once under the notice's foot (#3020).
  const rowBefore = useRef(0);
  const [entering, setEntering] = useState(false);
  useLayoutEffect(() => {
    if (compactShell || !statusBody) {
      rowBefore.current = 0;
      return;
    }
    const drawnHeight = statusRow(statusBody).getBoundingClientRect().height;
    const height = !shown
      ? 0
      : refusal
        ? drawnHeight
        : Math.max(STATUS_ROW_PX, drawnHeight);
    const before = rowBefore.current;
    rowBefore.current = height;
    if (refusal && shown && before > 0 && height > before) setEntering(true);
  }, [compactShell, statusBody, shown, refusal, shownStatus, expanded]);
  // The row a drawn refusal stands at follows the window: widened until its
  // three lines fit on one, the Undo above comes down to that one, and the
  // next three-line refusal had to wait for its glide back up. Remembered
  // at its earlier three lines, it stood at once under the toast's foot
  // (#2449).
  useLayoutEffect(() => {
    if (compactShell || !statusBody || !shown || !refusal) return;
    if (typeof ResizeObserver === 'undefined') return;
    const row = statusRow(statusBody);
    const observer = new ResizeObserver(() => {
      const height = row.getBoundingClientRect().height;
      if (height > 0) rowBefore.current = height;
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [compactShell, statusBody, shown, refusal]);
  // Drawn hidden for a frame, then handed to the delayed fade.
  useEffect(() => {
    if (!entering) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setEntering(false));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [entering]);
  const featureLabel = `${featureCount} ${featureCount === 1 ? 'feature' : 'features'}`;
  const bodyLabel = `${bodyCount} ${bodyCount === 1 ? 'body' : 'bodies'}`;
  const workspaceSummary = `${projectName ?? 'Project'} · ${featureLabel} · ${bodyLabel}`;
  // The same condition the top bar's chip checks under (TopBar.tsx): a
  // failure or a save in flight keeps its own word.
  const syncLabel =
    editPending && (saveState === 'synced' || saveState === 'local')
      ? 'Checking'
      : WORKSPACE_SAVE_STATE_PRESENTATION[saveState].statusBarLabel;
  // The bar's resting line, drawn in the field where the placeholder would
  // be; and the step chip, there while a step is in hand. Nothing else is
  // drawn at rest: the line is the status summary's (below) and the ⓘ's.
  const restingLine =
    commandRow == null && !notice && !pick && promptResting && prompt && !shown
      ? prompt
      : null;
  // A message on the row takes the chip's place while it is news; a cut's
  // standing line is state, not news, and the step stays beside it
  // (re-check of #2546: "Section · XZ plane" put out "Pick a plane").
  const newsShown = shown && !sectionShown;
  const chip =
    commandRow == null && !promptResting && step && !newsShown ? (
      <span className="oz-step-chip workspace-step-chip" aria-hidden="true">
        {step}
      </span>
    ) : null;
  const hasGuidance =
    commandRow == null && Boolean(restingLine || chip || pick || notice);
  // Mirrors `.workspace-hint.is-selection` below as a lane class, so the
  // stylesheet need not ask `:has()`: that rule restyled the whole workspace
  // on every chip update during a drag.
  const hasSelectionHint = commandRow == null && Boolean(notice || pick);
  // Nothing to say but the bar's own name: the idle bar folds to its short
  // resting width (quiet-stage.css) rather than spanning the stage, and
  // widens again when it takes focus or the conversation stands on it.
  const resting = commandRow == null && !notice && !pick && chip === null;
  // While the compact sheet stands at full height the stage is inert, and
  // the status line's Undo could be neither tapped nor focused there: the
  // compact workspace then draws the line on its sheet's layer, as it does
  // the action notice (Toast.tsx). At peek and half it stays on the stage.
  const footer = (element: ReactNode) =>
    statusHost ? createPortal(element, statusHost) : element;
  // The toast is one card (primitives.css, .oz-toast): the line, then its
  // actions and, on the regular stage, its close.
  const pill = (children: ReactNode) => (
    <div
      ref={pillRef}
      className="oz-toast workspace-toast-pill"
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (!(from instanceof Node && event.currentTarget.contains(from))) {
          returnFocusRef.current = from instanceof HTMLElement ? from : null;
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && closable) {
          event.stopPropagation();
          close(true);
        }
      }}
    >
      {children}
    </div>
  );
  // A close is for a message the toast says once, a one-off outcome or a
  // refusal, by its kind: the cut's line, the geometry line, a remedy and
  // a sticky mode line (a vertex repair naming the vertex to pick next, a
  // handoff notice) are lasting state, and stay (review of #2546).
  const displayed = shown ? keptFor(paced.status) : undefined;
  const closable =
    !compactShell &&
    shown &&
    !sectionShown &&
    !statusActionShown &&
    // The geometry line alone is lasting state, kept nowhere here; a message
    // drawn ahead of its phase is the message's, and closes as it does.
    displayed !== undefined &&
    (displayed.refusal || !displayed.sticky) &&
    // The message that turned a cut on announces lasting state: the cut's
    // line follows it with Turn off, and nothing closes it.
    !(section !== null && paced.status.startsWith('Section view on:'));
  const close = (fromKeyboard: boolean) => {
    if (statusAt === undefined || displayed === undefined) return;
    // The message drawn is the current one, alone or ahead of a geometry
    // phase: it is closed, and the line under it shows at once, not after
    // the rest of its dwell or behind a phase that came meanwhile (re-check
    // of #2546). An older one still in its dwell gives way to the newer.
    if (displayed.at === statusAt) setClosedAt(statusAt);
    setFlushedAt(statusAt);
    setExpanded(false);
    // Focus goes back where it came from rather than down to <body> with
    // the toast; a pointer press leaves it be.
    if (fromKeyboard && pillRef.current?.contains(document.activeElement)) {
      const back = returnFocusRef.current;
      if (back?.isConnected) back.focus({ preventScroll: true });
    }
    returnFocusRef.current = null;
  };
  // The ⓘ's instructions are the step's: a new step (a mode switch, Draw's
  // sheet to Tweak's "Edit parameters") folds them, and so does a refusal,
  // which they stood over on a phone, taking its Why? and Dismiss (preview
  // check of #2546).
  const helpRef = useRef<HTMLDetailsElement>(null);
  const refusalUp = refusal && shown;
  // At rest the prompt is the bar's own name, which the bar already says:
  // the ⓘ opened a note that repeated the line under it.
  const helpText = promptResting && !instructionDetails ? null : prompt;
  useEffect(() => {
    const help = helpRef.current;
    if (help?.open) help.open = false;
  }, [prompt, refusalUp]);
  const whyShown =
    !compactShell &&
    refusal &&
    shown &&
    !sectionShown &&
    (shownDetail !== null || cutShort || expanded);
  // A phone's card holds one line: what happened. The advice after it is
  // read out, not drawn; a warning is read whole.
  const shownLine =
    compactShell && !refusal && paced.tone === 'ready'
      ? statusLead(shownStatus, projectName ?? undefined)
      : { lead: shownStatus, rest: '' };
  const toastBody = (
    <>
      {paced.tone === 'warning' ? (
        <TriangleAlert
          className="oz-toast-glyph"
          size={14}
          aria-hidden="true"
        />
      ) : (
        <i aria-hidden="true" />
      )}
      <span
        ref={messageRef}
        id={messageId}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {shownLine.lead}
        {shownLine.rest ? (
          <span className="visually-hidden">{shownLine.rest}</span>
        ) : null}
      </span>

      {/* Says what it counts: a bare "+11" after every status read as
          jargon. It is the way to them too, on the regular stage; the
          compact one has its log in Settings. */}
      {!shown || !missed ? null : compactShell ? (
        <span className="workspace-toast-more" aria-hidden="true">
          {missed} in log
        </span>
      ) : (
        <button
          type="button"
          className="workspace-toast-more"
          aria-label={`Open activity log — current status: ${line}`}
          title={`${missed} in the activity log`}
          aria-haspopup="dialog"
          onClick={onOpenLog}
        >
          {missed} in log
        </button>
      )}
    </>
  );
  // Always in the tree, as the page's contentinfo landmark: what the status
  // bar used to be for assistive tech and for the specs that read it. Only
  // its visibility changes.
  return (
    <>
      {compactRowHost && givenCommandRow !== null
        ? createPortal(
            // Drawn as the sheet's tray: one pinned row (U12 slice 4).
            <CompactCommandTrayContext.Provider value={true}>
              {givenCommandRow}
            </CompactCommandTrayContext.Provider>,
            compactRowHost
          )
        : compactRowHost && sheetNotice !== null
          ? createPortal(sheetNotice, compactRowHost)
          : null}
      {/* The foot of the stage: one line of guidance over the search bar,
          led by what is picked. The guidance is the prompt the summary below
          already carries for assistive tech, so it is drawn here but hidden
          from the tree; a live status message takes its place while the
          toast is up. */}
      <div
        className={`command-bar-lane${hasGuidance ? ' has-guidance' : ''}${
          hasSelectionHint ? ' has-selection-hint' : ''
        }${resting ? ' is-resting' : ''}`}
        ref={laneRef}
      >
        {commandRow ?? (
          <>
            {pick ? (
              <p className="workspace-hint is-selection">
                {pick}
                {chip}
              </p>
            ) : restingLine !== null ? (
              <p className="workspace-hint">
                <span className="workspace-hint-text" aria-hidden="true">
                  {restingWords(restingLine)}
                </span>
              </p>
            ) : chip ? (
              <p className="workspace-hint is-step">{chip}</p>
            ) : null}
            {/* Lasting state with its controls (a refused edit's "Not built
                · Why?", a save preview, the live session): a row of its
                own, read after the pick as it was in the pick's card, and
                nearest the bar, where a wrapped note reaches least far up
                the stage (under an open Tools drawer at 1024 × 768 it stood
                over the note's Turn off section). A block: it holds buttons
                and an explanation that opens above the row. */}
            {notice ? <div className="workspace-notice">{notice}</div> : null}
          </>
        )}
        {searchBar}
        {!commandRow && helpText && (
          <details
            ref={helpRef}
            className="workspace-hint-help"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.open = false;
              }
            }}
          >
            {/* An "i", not a "?": it repeats this step's instructions in
                full, and read as Help, which the ? key opens (I24). */}
            <summary
              aria-label="Operation instructions"
              title="This step's instructions in full"
            >
              <Info size={15} aria-hidden="true" />
            </summary>
            <p>
              {helpText}
              {instructionDetails && (
                <>
                  <br />
                  <br />
                  {instructionDetails}
                </>
              )}
            </p>
          </details>
        )}
      </div>
      {footer(
        <footer
          className={`workspace-toast ${paced.tone}${shown ? '' : ' hidden'}${
            refusal ? ' is-refusal' : ''
          }${entering && refusal ? ' is-entering' : ''}${
            standing ? ' is-standing' : ''
          }${
            neutral && paced.status === line ? ' is-neutral' : ''
          }${hasAction ? ' has-action' : ''}${
            expanded && refusal ? ' is-expanded' : ''
          }${refusal && shownDetail !== null ? ' has-reason' : ''}`}
          role="contentinfo"
          // The cut's own line, a state rather than news: the compact
          // workspace (U12) shows it on View's tray instead.
          data-section-line={sectionShown || undefined}
        >
          {pill(
            <>
              {/* Text, not a control: as the activity log's button it took
                  a stray click over the search bar to a page of Settings.
                  The log is named where it has more to say (the counter),
                  and in the search bar. */}
              <div
                ref={setStatusBody}
                className={`workspace-toast-body${quiet ? ' quiet' : ''}`}
                // Whole, where the line is cut short; a cut's note with it.
                title={
                  compactShell || !shown || line === ''
                    ? undefined
                    : sectionShown && section?.note
                      ? `${paced.status} — ${section.note}`
                      : paced.status
                }
                // A press on a success puts it away, as its Dismiss does; a
                // warning waits for the button.
                onClick={
                  closable && paced.tone === 'ready'
                    ? () => close(false)
                    : undefined
                }
              >
                {toastBody}
              </div>

              {section && turnOffShown ? (
                <>
                  {sectionShown && section.note ? (
                    // M09: the toolbox's words for the overlap, which the line
                    // can only point at; read out, and on the line's tooltip.
                    <span className="visually-hidden" role="note">
                      {section.note}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="workspace-toast-undo oz-toast-action"
                    aria-label="Turn off section view"
                    onClick={section.onTurnOff}
                  >
                    {sectionShown ? 'Turn off' : 'Turn off section'}
                  </button>
                </>
              ) : null}
              {undoShown ? (
                <button
                  type="button"
                  className="workspace-toast-undo oz-toast-action"
                  aria-label={`Undo: ${line}`}
                  onClick={onUndo}
                >
                  Undo
                </button>
              ) : null}
              {statusActionShown && statusAction ? (
                <button
                  type="button"
                  className="workspace-toast-undo oz-toast-action"
                  data-status-action={statusAction.id}
                  onClick={statusAction.run}
                >
                  {statusAction.label}
                </button>
              ) : null}
              {whyShown ? (
                // The whole refusal: its reason, or the line the card cut.
                <button
                  ref={whyRef}
                  type="button"
                  className="oz-toast-action workspace-toast-why"
                  aria-expanded={expanded}
                  aria-controls={shownDetail ? detailId : messageId}
                  onClick={() => setExpanded((open) => !open)}
                >
                  Why?
                </button>
              ) : null}
              {whyShown && expanded && shownDetail ? (
                // What Why? opens: the source's longer word, as text of its
                // own read next after Why? (before Dismiss), and drawn under
                // the card's line and actions (CSS order). Inside the log
                // button its label left it unread; after Dismiss, reading on
                // from Why? met Dismiss first (re-check of #2546). Outside the
                // live region, opening it is not announced again as news.
                <p id={detailId} className="workspace-toast-detail">
                  {shownDetail}
                </p>
              ) : null}
              {closable ? (
                <button
                  type="button"
                  className="oz-toast-close"
                  // Named as the action notice's close is: "Close" would
                  // meet every dialog's own.
                  aria-label="Dismiss"
                  title="Dismiss"
                  onClick={(event) => close(event.detail === 0)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </>
          )}
          <div
            className="workspace-status-summary"
            role="group"
            aria-label="Workspace status"
          >
            {prompt && <span>{prompt}</span>}
            <span>
              <b>warnings</b>
              {warningCount}
            </span>
            <span
              title={`${workspaceSummary} · rev ${documentVersion ?? '—'}`}
              aria-label={`${workspaceSummary}. Sync ${syncLabel}.${previewActive ? ' Preview active, not applied.' : ''}`}
            >
              <b>sync</b>
              {syncLabel}
            </span>
            {orbitMode && (
              <span>
                <b>orbit</b>
                {orbitMode === 'turntable' ? 'Turntable' : 'Free'}
              </span>
            )}
          </div>
        </footer>
      )}
    </>
  );
}

interface ViewportDockExtrasProps {
  /** Sketch snap spacing while a sketch is open; null hides it. */
  snap: { spacing: number; units: string; enabled: boolean } | null;
}

/**
 * The readout's segments: the sketch snap, beside the grid spacing. The
 * island hugs them, so it is as wide as what it says, and with no sketch
 * open it says nothing and does not draw. (The selection filter it used to
 * lead with is Q's alone now; the status line names each choice.)
 */
export function ViewportDockExtras({ snap }: ViewportDockExtrasProps) {
  return (
    <>
      {snap && (
        <span
          className="viewport-dock-snap mono"
          title={
            snap.enabled
              ? `Sketch snap: ${snap.spacing} ${snap.units}`
              : 'Sketch snap: off'
          }
        >
          <Magnet
            className="viewport-readout-icon"
            size={12}
            aria-hidden="true"
          />
          <span className="viewport-readout-word">Snap </span>
          {snap.enabled ? `${snap.spacing} ${snap.units}` : 'off'}
        </span>
      )}
      <span className="viewport-dock-divider" aria-hidden="true" />
    </>
  );
}
