import {
  AgentToolError,
  type AgentCommitPlan,
  type AgentLiveWorkspace,
  type AgentProjectSummary,
  type AgentViewImage,
  type AgentWorkspace,
  type DeriveDocument,
  type LoadedProject,
  type PatchPreflight,
  type PatchPreflightResult
} from '@openzcad/agent-api';
import {
  createCadDigestSelection,
  isDrawingOperation,
  type CadDigestDrawing,
  type CadPatchProposal,
  type CadSelectionContext
} from '@openzcad/ai-contracts';
import { CommandManager, type AnyCommand } from '@openzcad/command-system';
import { findDrawingSheet, listFeaturesInOrder } from '@openzcad/document-core';
import type {
  DrawingSheet,
  EditAnalysisRequest,
  ExactDerivedState,
  ProjectDocument
} from '@openzcad/shared';
import type { ViewportImageSource } from '../../components/viewer/viewportImage';
import type { DrawingAssistantSource } from '../drawing/assistantContext';
import { preflightDrawingPatch } from '../drawing/assistantPreflight';
import { encodePng } from '../pngEncode';

/** The alias the open project answers to, beside its projectId. */
export const LIVE_PROJECT_ALIAS = 'open';

/** How long a `busy` answer asks the agent to wait before retrying. */
export const LIVE_AGENT_RETRY_AFTER_MS = 1_000;

/** How often a running derivation reads its call's deadline. */
const CANCEL_POLL_MS = 250;

/** What the app tells the preview path about the agent's check. */
export type LivePreviewOutcome = { ok: true } | { ok: false; reason: string };

/**
 * The agent's checked proposal as the preview path shows it. A drawing-sheet
 * proposal also carries the sheet it would leave, which Draw draws.
 */
export interface LiveAgentCheck extends PatchPreflightResult {
  drawing?: { sheet: DrawingSheet; leftOut: string[]; commands: AnyCommand[] };
}

/** How many of this session's own applied changes it remembers to undo. */
const MAX_OWN_STEPS = 100;

/** The smallest side `get_view_image` draws, as image export allows. */
const MIN_VIEW_IMAGE_SIDE = 16;

/**
 * The open workspace, as the live agent bridge sees it. `App.tsx` supplies
 * each member from its own paths, so the agent's work is held to everything
 * the user's own Apply is held to.
 */
export interface LiveAgentHost {
  /** The command manager's document, or null when no project is open. */
  document(): ProjectDocument | null;
  /**
   * Counts the times the open project changed, so A → B → A is seen, and
   * the times it changed between plaintext and encrypted in place.
   */
  projectEpoch(): number;
  /**
   * Whether an agent needs the user's consent to read `projectId` now: this
   * device holds it as encrypted, settled or not, or knows it is being
   * moved to encrypted storage (`liveAgentConsentRequired`).
   */
  consentRequired(projectId: string): boolean;
  /**
   * Why the user has the workspace right now — a gesture, an edit session,
   * a tool or a kernel job — or null. The user's work comes first.
   */
  userBusy(): string | null;
  /**
   * Why the open project cannot be edited (viewer role, edit lease,
   * workspace mode, a second tab), or null. `drawing` asks about sheet
   * edits, which Draw allows and Build-only edits do not.
   */
  editRefusal(drawing?: boolean): string | null;
  /** The user's selection, as the assistant reads it. */
  selection(): CadSelectionContext;
  /** The viewer's offscreen capture, or null while no viewport is shown. */
  viewport(): ViewportImageSource | null;
  /** The sheet open in Draw, as the assistant checks it, or null. */
  drawingSource(): DrawingAssistantSource | null;
  /**
   * The app's Undo, run only while the command manager still holds
   * `expected`: null once it undid the newest step, `conflict` when a newer
   * step stands (a failed edit set aside is History's newest row), or
   * `refused` when the app refused the undo.
   */
  undo(expected: ProjectDocument): 'conflict' | 'refused' | null;
  /** One exact derivation on the app's kernel worker. */
  derive(
    document: ProjectDocument,
    analysis: EditAnalysisRequest | undefined,
    signal: AbortSignal
  ): Promise<ExactDerivedState>;
  /** The app's exact preflight (`preflightCadPatch` with its sketch solver). */
  preflight(
    base: ProjectDocument,
    proposal: CadPatchProposal,
    derive: DeriveDocument
  ): Promise<PatchPreflightResult>;
  /**
   * The app's preview path: runs `check` in place of the assistant's own
   * check and shows its candidate in the viewport. A check that resolves
   * null was discarded by the agent's session: the path then leaves the
   * viewport, any open preview and the status as they are.
   */
  preview(
    proposal: CadPatchProposal,
    check: () => Promise<LiveAgentCheck | null>
  ): Promise<LivePreviewOutcome>;
  /**
   * The app's Apply path (`applyPatch` → `commitCheckedPatch`) for a plan
   * checked against `base`, which must still be the very document the
   * command manager holds. Resolves whether it committed.
   */
  apply(plan: {
    base: ProjectDocument;
    proposal: CadPatchProposal;
    commands: AnyCommand[];
    label: string;
  }): Promise<boolean>;
}

/**
 * Counts pointers held down anywhere in the window: while one is, the user
 * is mid-gesture (an orbit, a drag, a sketch stroke) and the agent waits.
 */
export function trackPointerGestures(target: EventTarget): {
  active(): boolean;
  dispose(): void;
} {
  const down = new Set<number>();
  const press = (event: Event) =>
    down.add((event as PointerEvent).pointerId ?? 0);
  const release = (event: Event) =>
    down.delete((event as PointerEvent).pointerId ?? 0);
  // A window that loses focus mid-drag never sees the release.
  const reset = () => down.clear();
  target.addEventListener('pointerdown', press, true);
  target.addEventListener('pointerup', release, true);
  target.addEventListener('pointercancel', release, true);
  target.addEventListener('blur', reset);
  return {
    active: () => down.size > 0,
    dispose() {
      target.removeEventListener('pointerdown', press, true);
      target.removeEventListener('pointerup', release, true);
      target.removeEventListener('pointercancel', release, true);
      target.removeEventListener('blur', reset);
      down.clear();
    }
  };
}

/**
 * The agent API's workspace over the project open in this tab (L21 slice
 * B1). The session is bound to the project that was open when it was made:
 * once another project opens, every call answers `paused`, for good. While
 * the user is working, calls answer `busy`. Preflight shows its candidate
 * through the app's preview path, and commit goes through the app's Apply,
 * so viewer role, edit lease, workspace mode and the version fence hold
 * unchanged.
 */
export class LiveAgentWorkspace implements AgentWorkspace, AgentLiveWorkspace {
  readonly projectId: string;
  private readonly epoch: number;
  private paused = false;
  private closed = false;
  private readonly revisions = new WeakMap<ProjectDocument, string>();
  private nextRevision = 1;
  /**
   * The history entries this session's own changes made, oldest first,
   * and the newest revision its last own change (or own undo) left. Only
   * the newest step, while the history has not moved since, may be undone.
   */
  private readonly ownSteps: {
    entryId: string;
    label: string;
    drawing: boolean;
  }[] = [];
  private ownRevision: string | null = null;

  constructor(
    private readonly host: LiveAgentHost,
    private readonly gestureActive: () => boolean = () => false
  ) {
    const document = host.document();
    if (!document)
      throw new Error('Open a project before connecting an agent to it.');
    this.projectId = document.projectId;
    this.epoch = host.projectEpoch();
  }

  /**
   * The exact preflight, shown as a preview of the open project. A
   * drawing-sheet proposal is checked against the sheet open in Draw
   * instead, and shown on it.
   */
  readonly preflight: PatchPreflight = async (base, proposal, derive) => {
    this.assertModel(this.live(), base);
    const drawing = proposal.operations.some(isDrawingOperation);
    const check = drawing
      ? async (): Promise<LiveAgentCheck> => this.checkDrawing(base, proposal)
      : () => this.host.preflight(base, proposal, derive);
    const run: { checked?: PatchPreflightResult; failure?: unknown } = {};
    const outcome = await this.host.preview(proposal, async () => {
      const settled = await check().then(
        (checked) => ({ checked }),
        // Kept as rejected, unconverted: the app's own fallback words a
        // value that is not an Error, after the discard check below.
        (error: unknown) => ({ failure: error })
      );
      // Neither a candidate nor a refusal reaches the viewport or the status
      // for a session that closed or paused meanwhile, a user who started
      // working, or a model that is no longer the one open: the check is
      // discarded and the app leaves what it shows alone.
      try {
        this.assertModel(this.live(), base);
      } catch (error) {
        run.failure = error;
        return null;
      }
      if ('failure' in settled) {
        run.failure = settled.failure;
        throw settled.failure as Error;
      }
      run.checked = settled.checked;
      return settled.checked;
    });
    // A refusal the workspace raised (busy, paused, timeout) keeps its code.
    if (run.failure instanceof AgentToolError) throw run.failure;
    if (!outcome.ok) throw new AgentToolError('refused', outcome.reason);
    if (!run.checked)
      throw new AgentToolError('refused', 'The preview did not run the check.');
    return run.checked;
  };

  /**
   * A drawing-sheet proposal checked against the sheet open in Draw, as the
   * assistant's own (`preflightDrawingPatch`). Sheet edits leave the model,
   * and so its exact derivation, as they are.
   */
  private checkDrawing(
    base: ProjectDocument,
    proposal: CadPatchProposal
  ): LiveAgentCheck {
    const source = this.host.drawingSource();
    if (!source) throw drawingClosed();
    const { commands, sheet, leftOut } = preflightDrawingPatch(
      base,
      proposal,
      source
    );
    const before = findDrawingSheet(base, sheet.sheetId);
    const candidate = new CommandManager(base).runTransaction(
      'Preflight agent drawing edit',
      commands
    );
    return {
      commands,
      candidate: { ...candidate, derived: base.derived },
      targets: [],
      sheet: {
        sheetId: sheet.sheetId,
        annotationsBefore: before?.annotations?.length ?? 0,
        annotationsAfter: sheet.annotations?.length ?? 0,
        leftOut
      },
      drawing: { sheet, leftOut, commands }
    };
  }

  /**
   * Refuses unless `live` holds the model `base` was loaded from. A copy
   * adopted meanwhile can share the project and version and still hold
   * another model; a rebuild attaching derived state (`attachDerivedState`)
   * keeps every model field and replaces only `derived`.
   */
  private assertModel(live: ProjectDocument, base: ProjectDocument): void {
    const keys = new Set([...Object.keys(live), ...Object.keys(base)]);
    keys.delete('derived');
    for (const key of keys)
      if (
        live[key as keyof ProjectDocument] !==
        base[key as keyof ProjectDocument]
      )
        throw new AgentToolError(
          'conflict',
          'The open project changed while the patch was checked. Read it again.'
        );
  }

  /** Whether the session has stopped answering for its project. */
  get isPaused(): boolean {
    return this.paused || this.host.projectEpoch() !== this.epoch;
  }

  /**
   * Ends the session: every later call, including one already past its
   * checks and waiting to commit, answers `paused` and changes nothing.
   */
  close(): void {
    this.closed = true;
    this.paused = true;
  }

  /** The bound project's open document, or `paused`. */
  private bound(): ProjectDocument {
    if (this.closed)
      throw new AgentToolError(
        'paused',
        'This agent session was closed. Nothing more is checked or applied.'
      );
    const document = this.host.document();
    if (
      this.paused ||
      this.host.projectEpoch() !== this.epoch ||
      document?.projectId !== this.projectId
    ) {
      this.paused = true;
      throw new AgentToolError(
        'paused',
        'The project this session was connected to is no longer open. The session is paused; the user connects again from the project.'
      );
    }
    return document;
  }

  /**
   * `live`, for a change: also waits while the user is typing in a field,
   * whose uncommitted draft (a Draw note's text, a value) the change could
   * unmount and lose.
   */
  private liveForEdit(): ProjectDocument {
    const document = this.live();
    if (textEntryFocused())
      throw new AgentToolError(
        'busy',
        "The user is typing in a field. The user's work comes first; retry shortly.",
        LIVE_AGENT_RETRY_AFTER_MS
      );
    return document;
  }

  /** The bound project's open document, or why the agent must wait. */
  private live(): ProjectDocument {
    const document = this.bound();
    const busy = this.gestureActive()
      ? 'The user is mid-gesture in the viewport.'
      : this.host.userBusy();
    if (busy)
      throw new AgentToolError(
        'busy',
        `${busy} The user's work comes first; retry shortly.`,
        LIVE_AGENT_RETRY_AFTER_MS
      );
    return document;
  }

  private revisionOf(document: ProjectDocument): string {
    let revision = this.revisions.get(document);
    if (!revision) {
      revision = `live-${this.nextRevision++}`;
      this.revisions.set(document, revision);
    }
    return revision;
  }

  private resolve(project: string): void {
    if (project !== LIVE_PROJECT_ALIAS && project !== this.projectId)
      throw new AgentToolError(
        'not_found',
        `This session reaches only the project it was connected to ("${LIVE_PROJECT_ALIAS}"). list_projects names it.`
      );
  }

  async projects(): Promise<readonly AgentProjectSummary[]> {
    const document = this.live();
    return [
      {
        alias: LIVE_PROJECT_ALIAS,
        projectId: document.projectId,
        name: document.name,
        units: document.units,
        version: document.version,
        schemaVersion: document.schemaVersion
      }
    ];
  }

  async load(project: string): Promise<LoadedProject> {
    // Paused and busy come first: a closed session learns nothing more.
    const document = this.live();
    this.resolve(project);
    // A revision names this very document object: a copy adopted with the
    // same project and version is another revision.
    return { document, revision: this.revisionOf(document) };
  }

  async derive(
    document: ProjectDocument,
    analysis: EditAnalysisRequest | undefined,
    cancelled: () => boolean
  ): Promise<ExactDerivedState> {
    this.live();
    const controller = new AbortController();
    const poll = setInterval(() => {
      if (cancelled()) controller.abort();
    }, CANCEL_POLL_MS);
    try {
      return await this.host.derive(document, analysis, controller.signal);
    } finally {
      clearInterval(poll);
    }
  }

  async commit(
    project: string,
    revision: string,
    plan: AgentCommitPlan
  ): Promise<LoadedProject> {
    const base = this.liveForEdit();
    this.resolve(project);
    if (
      this.revisionOf(base) !== revision ||
      plan.base.projectId !== base.projectId ||
      plan.base.version !== base.version
    )
      throw new AgentToolError(
        'conflict',
        'The open project changed while the patch was checked. Nothing was applied; read it again.'
      );
    const drawing = plan.proposal.operations.some(isDrawingOperation);
    // The sheet the plan was checked on must still be the one open.
    if (
      drawing &&
      !plan.proposal.operations.every(
        (operation) =>
          !('sheetId' in operation) ||
          operation.sheetId === this.host.drawingSource()?.sheetId
      )
    )
      throw drawingClosed();
    if (drawing && !this.host.drawingSource()) throw drawingClosed();
    const refusal = this.host.editRefusal(drawing);
    if (refusal)
      throw new AgentToolError(
        'refused',
        `The open project cannot be edited from here: ${refusal}. Nothing was applied.`
      );
    const applied = await this.host.apply({
      base,
      proposal: plan.proposal,
      commands: plan.commands,
      label: plan.label
    });
    const next = this.host.document();
    if (!applied || !next || next === base || next.projectId !== base.projectId)
      throw new AgentToolError(
        'refused',
        'OpenZCAD refused the change. Nothing was applied.'
      );
    this.recordOwnStep(base, next, plan.label, drawing);
    return { document: next, revision: this.revisionOf(next) };
  }

  /** Remembers the entry this session's change just made, for its undo. */
  private recordOwnStep(
    base: ProjectDocument,
    next: ProjectDocument,
    label: string,
    drawing: boolean
  ): void {
    // Once the user moved the history past this session's earlier steps,
    // those are theirs for good, even if this change lands on top of them.
    if (!this.ownStepNewest(base)) this.ownSteps.length = 0;
    const entry = newestEntry(next);
    if (!entry || entry.label !== label) {
      // Not the step it just made: nothing of this session's can be undone
      // by the agent any more.
      this.ownSteps.length = 0;
      this.ownRevision = null;
      return;
    }
    this.ownSteps.push({ entryId: entry.id, label, drawing });
    if (this.ownSteps.length > MAX_OWN_STEPS) this.ownSteps.shift();
    this.ownRevision = next.revisions.at(-1)?.revisionId ?? null;
  }

  /**
   * Whether this session's newest step is still the newest in `document`'s
   * history: an edit puts its own step at the cursor, and an undo or redo
   * leaves its revision. Neither may have happened since.
   */
  private ownStepNewest(document: ProjectDocument): boolean {
    const step = this.ownSteps.at(-1);
    return (
      step !== undefined &&
      newestEntry(document)?.id === step.entryId &&
      this.historyUnmoved(document)
    );
  }

  /**
   * Whether the history has stayed where this session's last own action
   * left it. The app's normalizations (a topology reference repair after
   * a fillet, a projection write-back) add revisions but no history step,
   * so they do not count; an edit adds a step (seen at the cursor), and an
   * undo or redo — even one the user took back — adds its own revision.
   */
  private historyUnmoved(document: ProjectDocument): boolean {
    const since = document.revisions.findIndex(
      (revision) => revision.revisionId === this.ownRevision
    );
    return (
      since !== -1 &&
      document.revisions
        .slice(since + 1)
        .every((revision) => !/^(Undo|Redo) /.test(revision.reason))
    );
  }

  async selection(project: string) {
    const document = this.live();
    this.resolve(project);
    return {
      version: document.version,
      selection: createCadDigestSelection(this.host.selection())
    };
  }

  async viewImage(project: string, maxEdge: number): Promise<AgentViewImage> {
    const document = this.live();
    this.resolve(project);
    if (listFeaturesInOrder(document).length === 0)
      throw new AgentToolError(
        'refused',
        'The project has no model to show yet.'
      );
    const source = this.host.viewport();
    const view = source?.viewSize();
    if (!source || !view || view.width < 1 || view.height < 1)
      throw new AgentToolError(
        'refused',
        'The viewport is not on screen to draw (the user is in Draw, or it is still starting).'
      );
    const scale = Math.min(
      1,
      maxEdge / Math.max(view.width, view.height),
      source.maxSide / Math.max(view.width, view.height)
    );
    const side = (length: number) =>
      Math.max(MIN_VIEW_IMAGE_SIDE, Math.floor(length * scale));
    let pixels;
    try {
      // Offscreen, in one synchronous call: the user's view is not moved
      // and never draws a frame of it.
      pixels = source.capture({
        width: side(view.width),
        height: side(view.height),
        transparent: false,
        showGrid: false
      });
    } catch (error) {
      throw new AgentToolError(
        'refused',
        `The view could not be drawn: ${error instanceof Error ? error.message : 'the renderer refused'}.`
      );
    }
    const png = await encodePng(pixels.rgba, pixels.width, pixels.height);
    // A session paused or closed while encoding sends nothing of it.
    this.bound();
    return {
      version: document.version,
      width: pixels.width,
      height: pixels.height,
      png
    };
  }

  drawing(): CadDigestDrawing | null {
    this.bound();
    return this.host.drawingSource()?.digest() ?? null;
  }

  async undoAgentChange(project: string) {
    const document = this.liveForEdit();
    this.resolve(project);
    const step = this.ownSteps.at(-1);
    if (!step)
      throw new AgentToolError(
        'conflict',
        'This session has no applied change left to undo. Nothing was undone.'
      );
    if (!this.ownStepNewest(document))
      throw new AgentToolError(
        'conflict',
        'The project changed after this session’s last change, so it is no longer the newest step in the history. Nothing was undone; the user can undo it from History.'
      );
    const refusal = this.host.editRefusal(step.drawing);
    if (refusal)
      throw new AgentToolError(
        'refused',
        `The open project cannot be edited from here: ${refusal}. Nothing was undone.`
      );
    const outcome = this.host.undo(document);
    const next = this.host.document();
    if (outcome === 'conflict')
      throw new AgentToolError(
        'conflict',
        'A newer step stands in the history (a failed edit the user set aside). Nothing was undone.'
      );
    if (outcome || !next || next === document)
      throw new AgentToolError(
        'refused',
        'OpenZCAD refused the undo. Nothing was undone.'
      );
    this.ownSteps.pop();
    this.ownRevision = next.revisions.at(-1)?.revisionId ?? null;
    return {
      previousVersion: document.version,
      version: next.version,
      undoLabel: step.label
    };
  }
}

/** Whether focus is in a text field, where the user may hold a draft. */
function textEntryFocused(): boolean {
  const active =
    typeof document === 'undefined' ? null : document.activeElement;
  if (!active) return false;
  if ((active as HTMLElement).isContentEditable) return true;
  if (active.tagName === 'TEXTAREA') return true;
  return (
    active.tagName === 'INPUT' &&
    !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i.test(
      (active as HTMLInputElement).type
    )
  );
}

/** The history entry Undo would revert next, or undefined. */
function newestEntry(document: ProjectDocument) {
  const history = document.editHistory;
  return history && history.cursor > 0
    ? history.entries[history.cursor - 1]
    : undefined;
}

function drawingClosed(): AgentToolError {
  return new AgentToolError(
    'refused',
    'Drawing-sheet operations need the sheet open in Draw, and the user is not in Draw with that sheet open. Nothing was checked or applied; ask them to open it.'
  );
}
