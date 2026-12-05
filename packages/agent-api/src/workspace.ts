import type {
  CadDigestDrawing,
  CadDigestSelection,
  CadPatchProposal
} from '@openzcad/ai-contracts';
import type { AnyCommand } from '@openzcad/command-system';
import type {
  EditAnalysisRequest,
  ExactDerivedState,
  ProjectDocument
} from '@openzcad/shared';

/** What the server was granted, fixed when the user configured it. */
export const AGENT_SCOPES = ['read', 'preflight', 'edit'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export function isAgentScope(value: unknown): value is AgentScope {
  return (AGENT_SCOPES as readonly unknown[]).includes(value);
}

/** Whether `granted` includes everything `needed` allows. */
export function scopeAllows(granted: AgentScope, needed: AgentScope): boolean {
  return AGENT_SCOPES.indexOf(granted) >= AGENT_SCOPES.indexOf(needed);
}

export interface AgentProjectSummary {
  /** The short name the user's grant gave the project. */
  alias: string;
  projectId: string;
  name: string;
  units: string;
  version: number;
  schemaVersion: number;
}

export interface LoadedProject {
  /** The canonical document, without a derived projection. */
  document: ProjectDocument;
  /**
   * An opaque fence for the stored bytes. `commit` refuses unless the store
   * still holds exactly this revision.
   */
  revision: string;
}

export type DeriveDocument = (
  candidate: ProjectDocument,
  analysis?: EditAnalysisRequest
) => Promise<ExactDerivedState>;

/**
 * Where the documents live and how they are derived. Phase 1 implements it
 * over granted `.openzcad` files in a local process; a later live bridge
 * implements it over the open workspace. Tools address a project only by an
 * alias or id that the workspace resolves, never by a path.
 */
export interface AgentWorkspace {
  projects(): Promise<readonly AgentProjectSummary[]>;
  /** Throws `AgentToolError('not_found')` for anything not granted. */
  load(project: string): Promise<LoadedProject>;
  /**
   * `cancelled` reads the call's deadline; the derivation checks it between
   * indivisible kernel operations and stops, committing nothing.
   */
  derive(
    document: ProjectDocument,
    analysis: EditAnalysisRequest | undefined,
    cancelled: () => boolean
  ): Promise<ExactDerivedState>;
  /**
   * Commits a checked plan as one undoable transaction if and only if the
   * project still holds `revision`; otherwise throws
   * `AgentToolError('conflict')` and stores nothing. A file runs the
   * transaction itself (`runCommitPlan`); the live workspace hands the
   * plan to the app's own apply path.
   */
  commit(
    project: string,
    revision: string,
    plan: AgentCommitPlan
  ): Promise<LoadedProject>;
}

/**
 * A proposal that passed exact preflight against a loaded project: what a
 * workspace commits. The commands were built against `base`.
 */
export interface AgentCommitPlan {
  /** The loaded document with the exact derivation preflight ran on. */
  base: ProjectDocument;
  proposal: CadPatchProposal;
  commands: AnyCommand[];
  /** The undo label the transaction carries. */
  label: string;
  /** The checked candidate's exact derivation. */
  derived: ProjectDocument['derived'];
}

/** The assistant's exact preflight (`preflightCadPatch`), injected. */
export interface PatchPreflightResult {
  commands: AnyCommand[];
  candidate: ProjectDocument;
  targets: { featureName: string; resultBodyId: string }[];
  /**
   * (Live workspace) a drawing-sheet proposal's sheet as it would leave it,
   * and what an auto-dimension request leaves out. Absent for a model edit.
   */
  sheet?: AgentSheetChange;
}

export interface AgentSheetChange {
  sheetId: string;
  annotationsBefore: number;
  annotationsAfter: number;
  leftOut: string[];
}

/** The viewport as `get_view_image` returns it. */
export interface AgentViewImage {
  /** The document version the picture shows. */
  version: number;
  width: number;
  height: number;
  png: Uint8Array;
}

/**
 * What only the project open in the app can answer (L21 live-only tools).
 * The file server has no such workspace, so it never lists these tools.
 * Every member answers `paused` and `busy` as `AgentWorkspace.load` does.
 */
export interface AgentLiveWorkspace {
  /** The user's selection, as the digest's `selection` block. */
  selection(
    project: string
  ): Promise<{ version: number; selection: CadDigestSelection }>;
  /**
   * The user's view, drawn offscreen without moving or redrawing it, as a
   * PNG whose longer side is at most `maxEdge` pixels.
   */
  viewImage(project: string, maxEdge: number): Promise<AgentViewImage>;
  /**
   * The drawing sheet open in Draw, as the digest's `drawing` block, or
   * null while the user is not in Draw with a sheet open.
   */
  drawing(): CadDigestDrawing | null;
  /**
   * Undoes this session's newest applied change through the app's Undo,
   * only while it is still the newest step in the history; otherwise
   * throws `AgentToolError('conflict')` and changes nothing.
   */
  undoAgentChange(
    project: string
  ): Promise<{ previousVersion: number; version: number; undoLabel: string }>;
}

export type PatchPreflight = (
  base: ProjectDocument,
  proposal: CadPatchProposal,
  derive: DeriveDocument
) => Promise<PatchPreflightResult>;
