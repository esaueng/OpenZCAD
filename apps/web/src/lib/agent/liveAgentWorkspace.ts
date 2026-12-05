import {
  AgentToolError,
  type AgentCommitPlan,
  type AgentProjectSummary,
  type AgentWorkspace,
  type DeriveDocument,
  type LoadedProject,
  type PatchPreflight,
  type PatchPreflightResult
} from '@openzcad/agent-api';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import type { AnyCommand } from '@openzcad/command-system';
import type {
  EditAnalysisRequest,
  ExactDerivedState,
  ProjectDocument
} from '@openzcad/shared';

/** The alias the open project answers to, beside its projectId. */
export const LIVE_PROJECT_ALIAS = 'open';

/** How long a `busy` answer asks the agent to wait before retrying. */
export const LIVE_AGENT_RETRY_AFTER_MS = 1_000;

/** How often a running derivation reads its call's deadline. */
const CANCEL_POLL_MS = 250;

/**
 * Set (true) on an error an agent check throws when the workspace discarded
 * its result: the session closed or paused, the user started working, or
 * the model moved on. The app's preview path then changes nothing it shows.
 */
export const AGENT_CHECK_DISCARDED = 'agentCheckDiscarded';

/** What the app tells the preview path about the agent's check. */
export type LivePreviewOutcome = { ok: true } | { ok: false; reason: string };

/**
 * The open workspace, as the live agent bridge sees it. `App.tsx` supplies
 * each member from its own paths, so the agent's work is held to everything
 * the user's own Apply is held to.
 */
export interface LiveAgentHost {
  /** The command manager's document, or null when no project is open. */
  document(): ProjectDocument | null;
  /** Counts the times the open project changed, so A → B → A is seen. */
  projectEpoch(): number;
  /**
   * Why the user has the workspace right now — a gesture, an edit session,
   * a tool or a kernel job — or null. The user's work comes first.
   */
  userBusy(): string | null;
  /**
   * Why the open project cannot be edited from Build (viewer role, edit
   * lease, workspace mode, a second tab), or null.
   */
  editRefusal(): string | null;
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
   * check and shows its candidate in the viewport. A check that throws an
   * error carrying `AGENT_CHECK_DISCARDED` leaves the viewport, any open
   * preview and the status as they are.
   */
  preview(
    proposal: CadPatchProposal,
    check: () => Promise<PatchPreflightResult>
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
export class LiveAgentWorkspace implements AgentWorkspace {
  readonly projectId: string;
  private readonly epoch: number;
  private paused = false;
  private closed = false;
  private readonly revisions = new WeakMap<ProjectDocument, string>();
  private nextRevision = 1;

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

  /** The exact preflight, shown as a preview of the open project. */
  readonly preflight: PatchPreflight = async (base, proposal, derive) => {
    this.assertModel(this.live(), base);
    const run: { checked?: PatchPreflightResult; failure?: unknown } = {};
    const outcome = await this.host.preview(proposal, async () => {
      try {
        const checked = await this.host.preflight(base, proposal, derive);
        try {
          // Nothing reaches the viewport for a session that closed or
          // paused meanwhile, a user who started working, or a model that
          // is no longer the one open.
          this.assertModel(this.live(), base);
        } catch (error) {
          // The app leaves its preview state as the user has it.
          throw Object.assign(error as AgentToolError, {
            [AGENT_CHECK_DISCARDED]: true
          });
        }
        run.checked = checked;
        return checked;
      } catch (error) {
        run.failure = error;
        throw error;
      }
    });
    // A refusal the workspace raised (busy, paused, timeout) keeps its code.
    if (run.failure instanceof AgentToolError) throw run.failure;
    if (!outcome.ok) throw new AgentToolError('refused', outcome.reason);
    if (!run.checked)
      throw new AgentToolError('refused', 'The preview did not run the check.');
    return run.checked;
  };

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
    const base = this.live();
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
    const refusal = this.host.editRefusal();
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
    return { document: next, revision: this.revisionOf(next) };
  }
}
