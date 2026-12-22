import {
  AI_CAD_OPERATION_CAPABILITIES,
  CAD_PATCH_JSON_SCHEMA,
  MAX_PATCH_OPERATIONS,
  createCadDocumentDigest,
  describeCadPatchOperation,
  isDrawingOperation,
  parseCadPatchProposal,
  type CadDigestDrawing,
  type CadPatchProposal
} from '@openzcad/ai-contracts';
import { CommandManager } from '@openzcad/command-system';
import { withoutDerivedProjection } from '@openzcad/document-core';
import {
  compileHistoryEdit,
  printHistory,
  type HistoryTextDiagnostic
} from '@openzcad/scripting';
import {
  requireExactBody,
  type DerivedBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import { AgentToolError, errorMessage } from './errors';
import {
  KernelGate,
  TokenBucket,
  boundedRateLimits,
  DEFAULT_KERNEL_TIMEOUT_MS,
  AgentReadGate,
  type RunAgentRead,
  type AgentRateLimits,
  type KernelDeadline
} from './limits';
import {
  scopeAllows,
  type AgentCommitPlan,
  type AgentLiveWorkspace,
  type AgentScope,
  type AgentWorkspace,
  type LoadedProject,
  type PatchPreflight
} from './workspace';

/** The undo label an applied agent patch carries in the app's history. */
export const AGENT_PATCH_UNDO_LABEL = 'Apply agent patch';

/** The undo label an applied history text edit carries, as in the app. */
export const AGENT_HISTORY_TEXT_UNDO_LABEL = 'Edit history text';

/** `get_document` answers at most this much JSON. */
export const MAX_AGENT_DOCUMENT_BYTES = 4 * 1024 * 1024;

/** `get_view_image`'s longer side, in pixels. */
export const MAX_VIEW_IMAGE_EDGE = 1024;

/**
 * `get_view_image` answers at most this many PNG bytes, and refuses rather
 * than send more: as base64 (about 2.7 MiB) it stays inside the live relay's
 * 4 MiB frame with room for the rest of the answer. A rendered view
 * compresses far below it; only a picture of noise comes close.
 */
export const MAX_VIEW_IMAGE_BYTES = 2 * 1024 * 1024;

export interface AgentToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: false;
  };
  /** The least scope that lists and allows the tool. */
  scope: AgentScope;
}

export type AgentToolContent =
  | { type: 'text'; text: string }
  /** MCP image content: base64 data and its media type. */
  | { type: 'image'; data: string; mimeType: string };

export interface AgentToolResult {
  content: AgentToolContent[];
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

export interface AgentApiOptions {
  workspace: AgentWorkspace;
  preflight: PatchPreflight;
  scope: AgentScope;
  /**
   * The open project's own surface (L21): given only by the app tab, which
   * then also lists `get_selection`, `get_view_image`, `undo_agent_change`
   * and accepts drawing-sheet operations. The file server leaves it out.
   */
  live?: AgentLiveWorkspace;
  limits?: Partial<AgentRateLimits>;
  kernelTimeoutMs?: number;
  maxDocumentBytes?: number;
  now?: () => number;
}

export interface AgentApi {
  readonly scope: AgentScope;
  /** The tools the granted scope allows, in a stable order. */
  tools(): AgentToolDefinition[];
  /**
   * Whether this server has the tool at all, granted or not: one outside
   * the scope is answered with a `scope` refusal, not as unknown.
   */
  knows(name: string): boolean;
  /** Unknown tool names throw; every refusal of a known tool is a result. */
  call(name: string, args: unknown): Promise<AgentToolResult>;
}

const PROJECT_ARGUMENT = {
  type: 'string',
  minLength: 1,
  maxLength: 200,
  description:
    'The alias or projectId of a granted project, as list_projects reports it.'
} as const;

const EXPECTED_VERSION_ARGUMENT = {
  type: 'integer',
  minimum: 1,
  description:
    'The document version the proposal was planned against (list_projects, get_document or get_digest report it). The call is refused if the project has moved on.'
} as const;

function objectSchema(
  properties: Record<string, unknown>,
  required: string[] = []
): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length > 0 ? { required } : {})
  };
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

export const AGENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: 'list_projects',
    title: 'List granted projects',
    description:
      'Lists the OpenZCAD projects this server was granted, with each one’s alias, projectId, name, units, document version and schema version, and the scope the server was granted (read, preflight or edit).',
    inputSchema: objectSchema({}),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'get_document',
    title: 'Get the canonical document',
    description:
      'Returns the canonical OpenZCAD ProjectDocument (parameters, sketches, the ordered feature history and bodies) without its derived meshes or undo history. Prefer get_digest for planning edits: it is smaller and carries measured geometry.',
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'get_digest',
    title: 'Get the exact model digest',
    description:
      'Derives the project on the exact kernel and returns the compact model digest the in-app assistant plans from: parameters, every feature, each body’s volume, bounds and measured faces and edges (with the ids and hashes proposals must use), editable dimensions and warnings.',
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'get_patch_schema',
    title: 'Get the patch schema',
    description:
      'Returns the JSON schema of a CAD patch proposal, the enabled operation kinds and the operation limit. preflight_patch and apply_patch take a proposal in exactly this shape.',
    inputSchema: objectSchema({}),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'preflight_patch',
    title: 'Preflight a patch on the exact kernel',
    description:
      'Validates a CAD patch proposal against the current digest and runs the same exact preflight the in-app assistant runs before it applies anything: it rebuilds the candidate on the exact kernel and refuses new exact warnings, missing result bodies or drifted geometry. Writes nothing. Returns what each operation does and how each body changes, or the exact refusal.',
    inputSchema: objectSchema(
      {
        project: PROJECT_ARGUMENT,
        expectedVersion: EXPECTED_VERSION_ARGUMENT,
        proposal: CAD_PATCH_JSON_SCHEMA
      },
      ['project', 'proposal']
    ),
    annotations: READ_ONLY,
    scope: 'preflight'
  },
  {
    name: 'apply_patch',
    title: 'Apply a patch as one undoable step',
    description:
      'Validates the proposal, runs exact preflight again against the stored project, and only if it passes commits every operation as one transaction: one undo step labelled "Apply agent patch" when the project is opened in OpenZCAD. Refused, with nothing written, if the project is no longer at expectedVersion or preflight fails.',
    inputSchema: objectSchema(
      {
        project: PROJECT_ARGUMENT,
        expectedVersion: EXPECTED_VERSION_ARGUMENT,
        proposal: CAD_PATCH_JSON_SCHEMA
      },
      ['project', 'expectedVersion', 'proposal']
    ),
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    },
    scope: 'edit'
  }
];

const HISTORY_TEXT_ARGUMENT = {
  type: 'string',
  minLength: 1,
  description:
    'The whole history text, as get_history_text returned it with your edits applied. Unchanged statements stay as they are; removed statements delete their step.'
} as const;

const TEXT_VERSION_ARGUMENT = {
  ...EXPECTED_VERSION_ARGUMENT,
  description:
    'The document version get_history_text reported for the text you edited. The call is refused if the project has moved on.'
} as const;

const HISTORY_TEXT_TOOLS: readonly AgentToolDefinition[] = [
  {
    name: 'get_history_text',
    title: 'Get the history as text',
    description:
      'Returns the project’s feature history as OpenZCAD history text (version 1): typed parameters, then every step in history order with its stored fields, sketches with their objects. Expressions are in backticks, ids are #ids and picked faces and edges are face(#feature, "lineage") / edge(…). Edit the text and pass it to preflight_history_text or apply_history_text.',
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'preflight_history_text',
    title: 'Preflight a history text edit',
    description:
      'Compiles an edited history text into the patch proposal that makes the project say it (parameter and field values, names, order, deleted steps, new primitives), then runs the same exact preflight as preflight_patch. Writes nothing. Returns the changes and how each body changes, or each problem with its line and column.',
    inputSchema: objectSchema(
      {
        project: PROJECT_ARGUMENT,
        expectedVersion: TEXT_VERSION_ARGUMENT,
        text: HISTORY_TEXT_ARGUMENT
      },
      ['project', 'expectedVersion', 'text']
    ),
    annotations: READ_ONLY,
    scope: 'preflight'
  },
  {
    name: 'apply_history_text',
    title: 'Apply a history text edit as one undoable step',
    description:
      'Compiles and preflights the edited history text as preflight_history_text does, against the stored project, and only if it passes commits it as one transaction: one undo step labelled "Edit history text" when the project is opened in OpenZCAD. Refused, with nothing written, if the project is no longer at expectedVersion, the text has problems or preflight fails.',
    inputSchema: objectSchema(
      {
        project: PROJECT_ARGUMENT,
        expectedVersion: TEXT_VERSION_ARGUMENT,
        text: HISTORY_TEXT_ARGUMENT
      },
      ['project', 'expectedVersion', 'text']
    ),
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    },
    scope: 'edit'
  }
];

/**
 * L21: tools that need the project open in the app tab, listed only by a
 * live session. The file server keeps the list above.
 */
export const LIVE_AGENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: 'get_selection',
    title: 'Get the user’s selection',
    description:
      'Live session only. Returns what the user has selected in the open project: feature ids, body ids, and faces and edges with the same topologyId, hash and exact reference the digest lists and patch operations take (an edge modifier’s edgeHashes, for example), in pick order. Use it to resolve "these edges" or "this face". Empty lists when nothing is selected.',
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'get_view_image',
    title: 'Get the view as an image',
    description: `Live session only. Draws the user's current view of the model offscreen, without moving or redrawing their view, and returns it as a PNG image (MCP image content) whose longer side is at most ${MAX_VIEW_IMAGE_EDGE} pixels and whose size is at most ${MAX_VIEW_IMAGE_BYTES / 1024 / 1024} MiB. Gizmos, previews and the grid are left out. Refused while the project has no model yet or the viewport is not on screen (in Draw, for example).`,
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: READ_ONLY,
    scope: 'read'
  },
  {
    name: 'undo_agent_change',
    title: 'Undo this session’s last change',
    description:
      'Live session only. Undoes the newest change this session applied (apply_patch or apply_history_text) through the app’s Undo, as one step, under the same edit, role and busy rules as applying. Refused with conflict, changing nothing, unless that change is still the newest step in the project’s history: once the user has edited, undone or redone anything since, it is theirs to undo. Call it again to undo this session’s change before that one, while it is newest in turn.',
    inputSchema: objectSchema({ project: PROJECT_ARGUMENT }, ['project']),
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    },
    scope: 'edit'
  }
];

/** Every file-server tool, the patch tools first, in a stable order. */
const FILE_AGENT_TOOLS: readonly AgentToolDefinition[] = [
  ...AGENT_TOOL_DEFINITIONS,
  ...HISTORY_TEXT_TOOLS
];

/** Base64 for MCP image content; no Buffer or btoa needed. */
const BASE64 =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let line = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    line +=
      BASE64[a >> 2]! +
      BASE64[((a & 3) << 4) | (b >> 4)]! +
      (i + 1 < bytes.length ? BASE64[((b & 15) << 2) | (c >> 6)]! : '=') +
      (i + 2 < bytes.length ? BASE64[c & 63]! : '=');
    if (line.length >= 8192) {
      parts.push(line);
      line = '';
    }
  }
  parts.push(line);
  return parts.join('');
}

/** A tool answer that carries an image beside its structured result. */
class ImageAnswer {
  constructor(
    readonly structured: Record<string, unknown>,
    readonly data: string,
    readonly mimeType: string
  ) {}
}

/** Whether a raw proposal names any drawing-sheet operation. */
function namesDrawingOperation(value: unknown): boolean {
  const operations =
    value && typeof value === 'object'
      ? (value as { operations?: unknown }).operations
      : undefined;
  return (
    Array.isArray(operations) &&
    operations.some(
      (operation) =>
        operation !== null &&
        typeof operation === 'object' &&
        typeof (operation as { kind?: unknown }).kind === 'string' &&
        isDrawingOperation(operation as { kind: string })
    )
  );
}

function describeDiagnostic(diagnostic: HistoryTextDiagnostic): string {
  return `${diagnostic.span.start.line}:${diagnostic.span.start.column} ${diagnostic.message}`;
}

function textResult(
  value: Record<string, unknown>,
  isError = false
): AgentToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    isError
  };
}

function imageResult(answer: ImageAnswer): AgentToolResult {
  return {
    content: [
      { type: 'image', data: answer.data, mimeType: answer.mimeType },
      { type: 'text', text: JSON.stringify(answer.structured) }
    ],
    structuredContent: answer.structured,
    isError: false
  };
}

function argumentsRecord(
  definition: AgentToolDefinition,
  value: unknown
): Record<string, unknown> {
  const args = value === undefined ? {} : value;
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new AgentToolError('invalid', 'Tool arguments must be an object.');
  const properties = definition.inputSchema.properties as Record<
    string,
    unknown
  >;
  for (const key of Object.keys(args))
    if (!Object.hasOwn(properties, key))
      throw new AgentToolError(
        'invalid',
        `${definition.name} does not take "${key}".`
      );
  for (const key of (definition.inputSchema.required as string[] | undefined) ??
    [])
    if (!Object.hasOwn(args, key))
      throw new AgentToolError('invalid', `${definition.name} needs "${key}".`);
  return args as Record<string, unknown>;
}

function projectArgument(args: Record<string, unknown>): string {
  const project = args.project;
  if (
    typeof project !== 'string' ||
    project.length === 0 ||
    project.length > 200
  )
    throw new AgentToolError(
      'invalid',
      'project must be the alias or projectId of a granted project.'
    );
  return project;
}

function expectedVersionArgument(
  args: Record<string, unknown>
): number | undefined {
  const version = args.expectedVersion;
  if (version === undefined) return undefined;
  if (!Number.isSafeInteger(version) || (version as number) < 1)
    throw new AgentToolError(
      'invalid',
      'expectedVersion must be a positive whole number.'
    );
  return version as number;
}

function assertVersion(loaded: LoadedProject, expected: number | undefined) {
  if (expected !== undefined && loaded.document.version !== expected)
    throw new AgentToolError(
      'conflict',
      `The project is at version ${loaded.document.version}, not ${expected}. Read it again and re-plan the proposal.`
    );
}

interface BodySummary {
  name: string;
  /** Null for a solid the kernel refused to integrate. */
  volume: number | null;
  bbox: [number, number, number, number, number, number];
  faceCount: number;
  consumed: boolean;
}

function bodySummary(body: DerivedBodyRepresentation): BodySummary {
  const exact = requireExactBody(body);
  return {
    name: body.name,
    volume: exact.volumeUnavailable ? null : exact.volume,
    bbox: [
      body.bbox.min.x,
      body.bbox.min.y,
      body.bbox.min.z,
      body.bbox.max.x,
      body.bbox.max.y,
      body.bbox.max.z
    ],
    faceCount: body.faceCount,
    consumed: Boolean(body.consumed)
  };
}

/** Each body the change adds, removes or alters, before and after. */
export function bodyChanges(
  before: ProjectDocument['derived'],
  after: ProjectDocument['derived']
): Record<string, unknown>[] {
  const ids = [
    ...new Set([
      ...Object.keys(before.bodyRepresentations),
      ...Object.keys(after.bodyRepresentations)
    ])
  ].sort();
  return ids.flatMap((bodyId) => {
    const was = Object.hasOwn(before.bodyRepresentations, bodyId)
      ? bodySummary(before.bodyRepresentations[bodyId as never]!)
      : null;
    const now = Object.hasOwn(after.bodyRepresentations, bodyId)
      ? bodySummary(after.bodyRepresentations[bodyId as never]!)
      : null;
    if (was && now && JSON.stringify(was) === JSON.stringify(now)) return [];
    return [
      {
        bodyId,
        change: !was ? 'added' : !now ? 'removed' : 'changed',
        before: was,
        after: now
      }
    ];
  });
}

/**
 * The contract is one undoable transaction, so the transaction's own undo
 * entry must survive. ADR-023 bounds history to 100 steps and 8,000,000
 * serialized bytes and drops the oldest entries first; an edit that alone
 * exceeds the byte budget drops itself, leaving a change nothing can undo.
 * Such a patch is refused before anything is written.
 */
export function assertRetainedUndo(
  base: ProjectDocument,
  next: ProjectDocument,
  label: string = AGENT_PATCH_UNDO_LABEL
): void {
  const history = next.editHistory;
  const entry =
    history && history.cursor > 0
      ? history.entries[history.cursor - 1]
      : undefined;
  const earlier = new Set(
    (base.editHistory?.entries ?? []).map((existing) => existing.id)
  );
  if (
    !entry ||
    entry.label !== label ||
    earlier.has(entry.id) ||
    history!.cursor !== history!.entries.length
  )
    throw new AgentToolError(
      'refused',
      'This change is too large for the undo history to keep, so it could not be undone in one step. Nothing was applied; split it into smaller proposals.'
    );
}

/**
 * Runs a checked plan as one transaction on its base, as the app's own
 * Apply does, and returns the next document with the checked derivation.
 * Refuses a plan that changes nothing or whose undo entry the history
 * cannot keep. Nothing is stored.
 */
export function runCommitPlan(plan: AgentCommitPlan): ProjectDocument {
  let next: ProjectDocument;
  try {
    next = new CommandManager(plan.base).runTransaction(
      plan.label,
      plan.commands
    );
  } catch (error) {
    throw new AgentToolError('refused', errorMessage(error));
  }
  if (next === plan.base)
    throw new AgentToolError(
      'refused',
      'The proposal changes nothing. Nothing was applied.'
    );
  assertRetainedUndo(plan.base, next, plan.label);
  return { ...next, derived: plan.derived };
}

/**
 * The agent API: the assistant's validated patch, exact preflight and single
 * transaction behind scope, rate limits and a one-job kernel gate. Transport
 * free; `createMcpSession` puts it on the wire.
 */
export function createAgentApi(options: AgentApiOptions): AgentApi {
  const { workspace, preflight, scope, live } = options;
  const allTools: readonly AgentToolDefinition[] = live
    ? [...FILE_AGENT_TOOLS, ...LIVE_AGENT_TOOL_DEFINITIONS]
    : FILE_AGENT_TOOLS;
  const limits = boundedRateLimits(options.limits);
  const now = options.now ?? Date.now;
  const reads = new TokenBucket(limits.readBurst, limits.readPerMinute, now);
  const readGate = new AgentReadGate();
  const kernelCalls = new TokenBucket(
    limits.kernelBurst,
    limits.kernelPerMinute,
    now
  );
  const gate = new KernelGate(
    options.kernelTimeoutMs ?? DEFAULT_KERNEL_TIMEOUT_MS,
    now
  );
  const maxDocumentBytes = options.maxDocumentBytes ?? MAX_AGENT_DOCUMENT_BYTES;
  /** Exact derivations by project and stored revision; one per project. */
  const derivedCache = new Map<
    string,
    { revision: string; derived: ProjectDocument['derived'] }
  >();

  const cached = (loaded: LoadedProject) => {
    const entry = derivedCache.get(loaded.document.projectId);
    return entry?.revision === loaded.revision ? entry.derived : null;
  };

  async function exactBase(
    loaded: LoadedProject,
    deadline: KernelDeadline
  ): Promise<ProjectDocument> {
    let derived = cached(loaded);
    if (!derived) {
      derived = await workspace.derive(
        loaded.document,
        undefined,
        deadline.expired
      );
      derivedCache.set(loaded.document.projectId, {
        revision: loaded.revision,
        derived
      });
    }
    return { ...loaded.document, derived };
  }

  /**
   * The sheet open in Draw, for a proposal that edits one; null for a
   * model edit. A drawing proposal needs a live session whose user has the
   * sheet open in Draw.
   */
  function proposalDrawing(value: unknown): CadDigestDrawing | null {
    if (!namesDrawingOperation(value)) return null;
    if (!live)
      throw new AgentToolError(
        'invalid',
        'Drawing-sheet operations need the Draw workspace of the project open in OpenZCAD; this file server cannot apply them.'
      );
    const drawing = live.drawing();
    if (!drawing)
      throw new AgentToolError(
        'refused',
        'Drawing-sheet operations need the sheet open in Draw, and the user is not in Draw with a sheet open. Ask them to open it, then read get_digest again for its views and edges.'
      );
    return drawing;
  }

  function parseProposal(
    base: ProjectDocument,
    value: unknown
  ): CadPatchProposal {
    const drawing = proposalDrawing(value);
    let proposal: CadPatchProposal;
    try {
      const digest = createCadDocumentDigest(base);
      proposal = parseCadPatchProposal(
        structuredClone(value),
        drawing ? { ...digest, drawing } : digest
      );
    } catch (error) {
      throw new AgentToolError(
        'invalid',
        `The proposal is not valid: ${errorMessage(error)}`
      );
    }
    // The parser decides what is a drawing operation; it must agree.
    if (!drawing && proposal.operations.some(isDrawingOperation))
      throw new AgentToolError(
        'invalid',
        'Drawing-sheet operations need the Draw workspace of the project open in OpenZCAD.'
      );
    return proposal;
  }

  async function checkedPatch(
    loaded: LoadedProject,
    proposalValue: unknown,
    deadline: KernelDeadline
  ) {
    const base = await exactBase(loaded, deadline);
    const proposal = parseProposal(base, proposalValue);
    let result;
    try {
      result = await preflight(base, proposal, (candidate, analysis) =>
        workspace.derive(candidate, analysis, deadline.expired)
      );
    } catch (error) {
      if (error instanceof AgentToolError) throw error;
      throw new AgentToolError('refused', errorMessage(error));
    }
    return {
      base,
      proposal,
      result,
      report: {
        proposalId: proposal.proposalId,
        summary: proposal.summary,
        operations: proposal.operations.map(describeCadPatchOperation),
        targets: result.targets,
        bodies: bodyChanges(base.derived, result.candidate.derived),
        warnings: result.candidate.derived.warnings,
        ...(result.sheet ? { sheet: result.sheet } : {})
      }
    };
  }

  const handlers: Record<
    string,
    (
      args: Record<string, unknown>,
      read: RunAgentRead
    ) => Promise<Record<string, unknown> | ImageAnswer>
  > = {
    async list_projects(_args, read) {
      return { scope, projects: await read(() => workspace.projects()) };
    },
    async get_document(args, read) {
      const loaded = await read(() => workspace.load(projectArgument(args)));
      const document: Partial<ProjectDocument> = {
        ...withoutDerivedProjection(loaded.document)
      };
      delete document.editHistory;
      delete document.derived;
      const text = JSON.stringify(document);
      if (new TextEncoder().encode(text).length > maxDocumentBytes)
        throw new AgentToolError(
          'too_large',
          `The document is larger than ${Math.round(maxDocumentBytes / 1024 / 1024)} MiB. Use get_digest instead.`
        );
      return { version: loaded.document.version, document };
    },
    async get_digest(args, read) {
      const project = projectArgument(args);
      const loaded = await read(() => workspace.load(project));
      if (!cached(loaded)) kernelCalls.take('exact-kernel');
      return gate.run(async (deadline) => {
        const base = await exactBase(
          await read(() => workspace.load(project)),
          deadline
        );
        // A live session's user in Draw: the open sheet's views and edges,
        // which drawing-sheet operations name.
        const drawing = live?.drawing() ?? null;
        const digest = createCadDocumentDigest(base);
        return {
          version: base.version,
          digest: drawing ? { ...digest, drawing } : digest
        };
      });
    },
    async get_patch_schema() {
      return {
        maxOperations: MAX_PATCH_OPERATIONS,
        operationKinds: Object.entries(AI_CAD_OPERATION_CAPABILITIES)
          .filter(([, capability]) => capability.enabled)
          .map(([kind]) => kind),
        schema: CAD_PATCH_JSON_SCHEMA
      };
    },
    async preflight_patch(args, read) {
      const project = projectArgument(args);
      const expected = expectedVersionArgument(args);
      // A stale call is refused before it spends exact-kernel budget.
      assertVersion(await read(() => workspace.load(project)), expected);
      kernelCalls.take('exact-kernel');
      return gate.run(async (deadline) => {
        const loaded = await read(() => workspace.load(project));
        assertVersion(loaded, expected);
        const { report, result } = await checkedPatch(
          loaded,
          args.proposal,
          deadline
        );
        return {
          ok: true,
          applied: false,
          version: loaded.document.version,
          candidateVersion: result.candidate.version,
          ...report
        };
      });
    },
    async apply_patch(args, read) {
      return applyChecked(
        read,
        projectArgument(args),
        expectedVersionArgument(args),
        AGENT_PATCH_UNDO_LABEL,
        () => args.proposal
      );
    },
    async get_history_text(args, read) {
      const loaded = await read(() => workspace.load(projectArgument(args)));
      const text = printHistory(loaded.document);
      if (new TextEncoder().encode(text).length > maxDocumentBytes)
        throw new AgentToolError(
          'too_large',
          `The history text is larger than ${Math.round(maxDocumentBytes / 1024 / 1024)} MiB. Use get_digest and patches instead.`
        );
      return { version: loaded.document.version, text };
    },
    async preflight_history_text(args, read) {
      const project = projectArgument(args);
      const expected = expectedVersionArgument(args);
      const text = historyTextArgument(args);
      assertVersion(await read(() => workspace.load(project)), expected);
      kernelCalls.take('exact-kernel');
      return gate.run(async (deadline) => {
        const loaded = await read(() => workspace.load(project));
        assertVersion(loaded, expected);
        const compiled = compiledText(loaded, text);
        const { report, result } = await checkedPatch(
          loaded,
          compiled.proposal,
          deadline
        );
        return {
          ok: true,
          applied: false,
          version: loaded.document.version,
          candidateVersion: result.candidate.version,
          changes: compiled.summary,
          notes: compiled.notes,
          ...report
        };
      });
    },
    async apply_history_text(args, read) {
      const text = historyTextArgument(args);
      let summary: string[] = [];
      const applied = await applyChecked(
        read,
        projectArgument(args),
        expectedVersionArgument(args),
        AGENT_HISTORY_TEXT_UNDO_LABEL,
        (loaded) => {
          const compiled = compiledText(loaded, text);
          summary = compiled.summary;
          return compiled.proposal;
        }
      );
      return { ...applied, changes: summary };
    },
    async get_selection(args, read) {
      const project = projectArgument(args);
      return read(() => liveWorkspace().selection(project));
    },
    async get_view_image(args, read) {
      const project = projectArgument(args);
      const image = await read(() =>
        liveWorkspace().viewImage(project, MAX_VIEW_IMAGE_EDGE)
      );
      if (
        Math.max(image.width, image.height) > MAX_VIEW_IMAGE_EDGE ||
        image.png.length > MAX_VIEW_IMAGE_BYTES
      )
        throw new AgentToolError(
          'too_large',
          `The view image is ${image.width} × ${image.height} px and ${image.png.length} bytes, over the ${MAX_VIEW_IMAGE_EDGE} px and ${MAX_VIEW_IMAGE_BYTES} byte limits. Nothing was sent.`
        );
      return new ImageAnswer(
        {
          version: image.version,
          width: image.width,
          height: image.height,
          bytes: image.png.length,
          mimeType: 'image/png'
        },
        toBase64(image.png),
        'image/png'
      );
    },
    async undo_agent_change(args, read) {
      const project = projectArgument(args);
      const undone = await read(() => liveWorkspace().undoAgentChange(project));
      return { ok: true, undone: true, ...undone };
    }
  };

  function liveWorkspace(): AgentLiveWorkspace {
    // Unreachable: the live tools are known only to a live API.
    if (!live) throw new AgentToolError('invalid', 'Not a live session.');
    return live;
  }

  function historyTextArgument(args: Record<string, unknown>): string {
    if (typeof args.text !== 'string' || args.text.length === 0)
      throw new AgentToolError('invalid', 'text must be the history text.');
    return args.text;
  }

  /** The text as a proposal against the stored document, or why not. */
  function compiledText(loaded: LoadedProject, text: string) {
    const compiled = compileHistoryEdit(loaded.document, text);
    const errors = compiled.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'error'
    );
    if (errors.length > 0)
      throw new AgentToolError(
        'invalid',
        `The history text has ${errors.length} problem${errors.length === 1 ? '' : 's'}: ${errors.map(describeDiagnostic).join('; ')}`
      );
    if (!compiled.proposal)
      throw new AgentToolError(
        'refused',
        'The history text changes nothing. Nothing was applied.'
      );
    return {
      proposal: compiled.proposal,
      summary: compiled.summary,
      notes: compiled.diagnostics.map(describeDiagnostic)
    };
  }

  async function applyChecked(
    read: RunAgentRead,
    project: string,
    expected: number | undefined,
    label: string,
    proposalFor: (loaded: LoadedProject) => unknown
  ): Promise<Record<string, unknown>> {
    // A stale call is refused before it spends exact-kernel budget.
    assertVersion(await read(() => workspace.load(project)), expected);
    kernelCalls.take('exact-kernel');
    return gate.run(async (deadline) => {
      const loaded = await read(() => workspace.load(project));
      assertVersion(loaded, expected);
      const { base, proposal, report, result } = await checkedPatch(
        loaded,
        proposalFor(loaded),
        deadline
      );
      const plan: AgentCommitPlan = {
        base,
        proposal,
        commands: result.commands,
        label,
        derived: result.candidate.derived
      };
      // Refuse an empty or unundoable change before anything is written,
      // whichever workspace commits it.
      runCommitPlan(plan);
      const committed = await read(() => {
        // Claim only after getting a slot, so a timeout while waiting cannot
        // turn into a late write.
        if (!deadline.claim())
          throw new AgentToolError(
            'timeout',
            'The call ran past its time budget before it applied. Nothing was written.'
          );
        return workspace.commit(project, loaded.revision, plan);
      });
      derivedCache.set(committed.document.projectId, {
        revision: committed.revision,
        derived: result.candidate.derived
      });
      return {
        ok: true,
        applied: true,
        previousVersion: loaded.document.version,
        version: committed.document.version,
        undoLabel: label,
        ...report
      };
    });
  }

  return {
    scope,
    tools: () => allTools.filter((tool) => scopeAllows(scope, tool.scope)),
    // A live session answers every tool it serves with a scope refusal; the
    // file server's out-of-scope history-text tools keep answering as
    // unknown, as they always have.
    knows: (name) =>
      (live ? allTools : AGENT_TOOL_DEFINITIONS).some(
        (tool) => tool.name === name
      ),
    async call(name, rawArgs) {
      const definition = allTools.find((tool) => tool.name === name);
      if (!definition) throw new Error(`Unknown tool "${name}".`);
      try {
        if (!scopeAllows(scope, definition.scope))
          throw new AgentToolError(
            'scope',
            `${name} needs the "${definition.scope}" scope; this server was granted "${scope}". The user grants scope when configuring the server.`
          );
        const args = argumentsRecord(definition, rawArgs);
        let admitted = false;
        const takeToken = () => {
          if (admitted) return;
          reads.take('read');
          admitted = true;
        };
        const read: RunAgentRead = (work) =>
          readGate.run(() => {
            takeToken();
            return work();
          });
        // Schema inspection has no granted-file operation to admit.
        if (name === 'get_patch_schema') takeToken();
        const answer = await handlers[name]!(args, read);
        return answer instanceof ImageAnswer
          ? imageResult(answer)
          : textResult(answer);
      } catch (error) {
        const refusal =
          error instanceof AgentToolError
            ? error
            : new AgentToolError('refused', errorMessage(error));
        return textResult(
          {
            ok: false,
            error: refusal.code,
            message: refusal.message,
            ...(refusal.retryAfterMs !== undefined
              ? { retryAfterMs: refusal.retryAfterMs }
              : {})
          },
          true
        );
      }
    }
  };
}
