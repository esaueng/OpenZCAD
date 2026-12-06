import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  AgentToolError,
  runCommitPlan,
  type AgentCommitPlan,
  type AgentProjectSummary,
  type AgentWorkspace,
  type LoadedProject
} from '@openzcad/agent-api';
import {
  normalizeDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type {
  EditAnalysisRequest,
  ExactDerivedState,
  ImportedSourceReference,
  ProjectDocument
} from '@openzcad/shared';
import {
  MAX_PROJECT_BACKUP_BYTES,
  backupFileBytes,
  backupSourceBytes,
  readProjectBackupChunks,
  parseProjectBackup,
  type ProjectBackup
} from '../../web/src/lib/projectBackup';

/** One project file the user granted on the command line. */
export interface ProjectGrant {
  alias: string;
  /** Resolved through symlinks once, at startup. */
  path: string;
}

function aliasFor(path: string, taken: Set<string>): string {
  const stem =
    basename(path)
      .replace(/\.openzcad$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'project';
  let alias = stem;
  for (let suffix = 2; taken.has(alias); suffix += 1)
    alias = `${stem}-${suffix}`;
  taken.add(alias);
  return alias;
}

function requirePosixUser(): number {
  // Node does not expose the Windows handle and ACL checks needed to bind
  // project grants there. Fail before resolving or opening any project path.
  if (typeof process.getuid !== 'function' || !constants.O_NOFOLLOW)
    throw new AgentToolError(
      'refused',
      'Project grants require POSIX ownership, permissions and no-follow file access.'
    );
  return process.getuid();
}

/**
 * Why a granted file is unsafe for this server to act on, or null. On POSIX
 * systems the file must be owned by the user running the server and
 * writable by nobody else: the server acts with that user's authority, so it
 * refuses a file another account could change underneath it.
 */
function grantedFileProblem(
  info: Stats,
  label: string,
  uid: number
): string | null {
  if (!info.isFile()) return `${label} is not a file.`;
  if (info.size > MAX_PROJECT_BACKUP_BYTES)
    return `${label} is larger than the 256 MB backup limit.`;
  if (info.uid !== uid)
    return `${label} belongs to another user. Grant only your own project files.`;
  if ((info.mode & 0o022) !== 0)
    return `${label} is writable by other users. Remove group and other write permission first (chmod go-w).`;
  return null;
}

/**
 * Why one folder on a granted file's path is unsafe, or null. Whoever can
 * write a folder can rename or replace anything in it — the file, or a
 * folder further down the path, with a link to somewhere else — unless the
 * sticky bit reserves that to each entry's owner. That includes a folder
 * writable only by its group: the user's primary group may have other
 * members. A folder owned by another account other than root is refused
 * too: its owner can change its permissions at will.
 */
function grantFolderProblem(
  info: Stats,
  label: string,
  uid: number
): string | null {
  if (!info.isDirectory())
    return `A folder on the path to ${label} is not a plain folder.`;
  if (info.uid !== uid && info.uid !== 0)
    return `A folder on the path to ${label} belongs to another user, who could replace the file. Move it to a folder only you and the system control.`;
  if ((info.mode & 0o1000) !== 0) return null;
  // Group write is refused like other write: a primary group does not prove
  // the user is its only member (macOS accounts share `staff`).
  if ((info.mode & 0o022) !== 0)
    return `A folder on the path to ${label} is writable by its group or by other users, who could replace the file. Remove that permission (chmod go-w) or move the file to a folder only you can write.`;
  return null;
}

/**
 * Checks every folder from the granted file's own up to the filesystem root
 * (the strict-path rule): if no other account can rename or replace any
 * component, no one else can swap the path between this check and the open
 * that follows it. Each folder is read with `lstat`, so a component that is
 * itself a link is refused rather than followed.
 */
export async function grantPathProblem(
  path: string,
  label: string
): Promise<string | null> {
  const uid = requirePosixUser();
  let folder = dirname(path);
  for (;;) {
    const problem = grantFolderProblem(await lstat(folder), label, uid);
    if (problem) return problem;
    const parent = dirname(folder);
    if (parent === folder) return null;
    folder = parent;
  }
}

/**
 * Resolves and checks each granted path, once, at startup. Every later read
 * and write checks the grant again (see `FileWorkspace`), so a file replaced
 * or loosened after startup is refused rather than followed.
 */
export async function openGrants(
  paths: readonly string[]
): Promise<ProjectGrant[]> {
  const uid = requirePosixUser();
  const taken = new Set<string>();
  const seen = new Set<string>();
  const grants: ProjectGrant[] = [];
  for (const requested of paths) {
    let path: string;
    try {
      path = await realpath(requested);
    } catch {
      throw new Error(`Cannot open granted project ${requested}.`);
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const problem =
      grantedFileProblem(await stat(path), requested, uid) ??
      (await grantPathProblem(path, requested));
    if (problem) throw new Error(problem);
    grants.push({ alias: aliasFor(path, taken), path });
  }
  return grants;
}

/**
 * Reads a granted file only if it is still the file that was granted: the
 * path must still resolve to itself (no component replaced by a link), every
 * folder on it must still be one no other account can change, the final
 * component is opened without following a link, and the opened file passes
 * the startup checks again.
 */
async function* readGranted(grant: ProjectGrant): AsyncGenerator<Uint8Array> {
  const uid = requirePosixUser();
  const gone = () =>
    new AgentToolError(
      'not_found',
      `The project file for "${grant.alias}" was moved, replaced by a link or can no longer be read. Grant it again.`
    );
  const resolved = await realpath(grant.path).catch(() => null);
  if (resolved !== grant.path) throw gone();
  const folder = await grantPathProblem(grant.path, `"${grant.alias}"`);
  if (folder) throw new AgentToolError('refused', folder);
  const handle = await open(
    grant.path,
    constants.O_RDONLY | constants.O_NOFOLLOW
  ).catch(() => {
    throw gone();
  });
  try {
    const problem = grantedFileProblem(
      await handle.stat(),
      `The project file for "${grant.alias}"`,
      uid
    );
    if (problem) throw new AgentToolError('refused', problem);
    // Keep checking the cap if the file grows after the descriptor stat.
    let bytes = 0;
    const stream = handle.createReadStream({ autoClose: false });
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_PROJECT_BACKUP_BYTES)
        throw new AgentToolError(
          'refused',
          'Project backup exceeds the 256 MB limit.'
        );
      yield chunk;
    }
  } finally {
    await handle.close();
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function grantedRevision(grant: ProjectGrant): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of readGranted(grant)) hash.update(chunk);
  return hash.digest('hex');
}

interface ParsedProject {
  revision: string;
  backup: ProjectBackup;
  document: ProjectDocument;
}

/**
 * Phase 1's workspace: granted `.openzcad` backups on the user's disk, the
 * exact kernel in this process. It reads the file again on every call, so an
 * edit made elsewhere is seen at once and a stale apply is refused.
 */
export class FileWorkspace implements AgentWorkspace {
  private readonly parsed = new Map<string, ParsedProject>();
  private readonly reading = new Map<string, Promise<ParsedProject>>();
  private adapter: Promise<ExactKernelAdapter> | null = null;

  constructor(
    private readonly grants: readonly ProjectGrant[],
    private readonly createAdapter: (
      resolveSourceBytes: (
        ref: ImportedSourceReference,
        context: { artifactId: string; sourceName: string }
      ) => Promise<Uint8Array>
    ) => Promise<ExactKernelAdapter>
  ) {}

  async projects(): Promise<readonly AgentProjectSummary[]> {
    const summaries: AgentProjectSummary[] = [];
    for (const grant of this.grants) {
      const { document } = await this.read(grant);
      summaries.push({
        alias: grant.alias,
        projectId: document.projectId,
        name: document.name,
        units: document.units,
        version: document.version,
        schemaVersion: document.schemaVersion
      });
    }
    return summaries;
  }

  private async grantFor(project: string): Promise<ProjectGrant> {
    const byAlias = this.grants.find((grant) => grant.alias === project);
    if (byAlias) return byAlias;
    for (const grant of this.grants) {
      const { document } = await this.read(grant);
      if (document.projectId === project) return grant;
    }
    throw new AgentToolError(
      'not_found',
      `No granted project is called "${project.slice(0, 100)}". list_projects names them.`
    );
  }

  private read(grant: ProjectGrant): Promise<ParsedProject> {
    const current = this.reading.get(grant.alias);
    if (current) return current;
    const reading = this.readProject(grant).finally(() => {
      this.reading.delete(grant.alias);
    });
    this.reading.set(grant.alias, reading);
    return reading;
  }

  private async readProject(grant: ProjectGrant): Promise<ParsedProject> {
    const hash = createHash('sha256');
    const needsPlaintext = () =>
      new AgentToolError(
        'invalid',
        `"${grant.alias}" is not a plaintext OpenZCAD project backup. Export the project from OpenZCAD (File → Export project) and grant that file.`
      );
    async function* chunks() {
      const decoder = new TextDecoder();
      let startsWithObject = false;
      for await (const chunk of readGranted(grant)) {
        if (!startsWithObject) {
          const first = decoder.decode(chunk, { stream: true }).trimStart()[0];
          if (first !== undefined && first !== '{') throw needsPlaintext();
          startsWithObject = first === '{';
        }
        hash.update(chunk);
        yield chunk;
      }
      if (!startsWithObject) throw needsPlaintext();
    }
    let backup: ProjectBackup;
    let revision: string;
    try {
      const text = await readProjectBackupChunks(chunks());
      revision = hash.digest('hex');
      const known = this.parsed.get(grant.alias);
      if (known?.revision === revision) return known;
      backup = await parseProjectBackup(text);
    } catch (error) {
      if (error instanceof AgentToolError) throw error;
      throw new AgentToolError(
        'invalid',
        `"${grant.alias}" is not a readable OpenZCAD project backup: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    }
    const document = withoutDerivedProjection(
      normalizeDocument(backup.document)
    );
    const parsed = { revision, backup, document };
    this.parsed.set(grant.alias, parsed);
    return parsed;
  }

  async load(project: string): Promise<LoadedProject> {
    const { document, revision } = await this.read(
      await this.grantFor(project)
    );
    return { document, revision };
  }

  private kernel(): Promise<ExactKernelAdapter> {
    this.adapter ??= this.createAdapter(
      async (ref, { sourceName, artifactId }) => {
        for (const { backup } of this.parsed.values()) {
          const source = backup.sources?.find(
            (entry) => entry.sha256 === ref.checksumSha256
          );
          if (source) return backupSourceBytes(source);
          const file = backup.files.find(
            (entry) =>
              entry.artifact.artifactId === artifactId &&
              entry.sha256 === ref.checksumSha256
          );
          if (file) return backupFileBytes(file);
        }
        throw Object.assign(
          new Error(
            `The project backup is missing the source of ${sourceName}.`
          ),
          { permanent: true }
        );
      }
    );
    return this.adapter;
  }

  async derive(
    document: ProjectDocument,
    analysis: EditAnalysisRequest | undefined,
    cancelled: () => boolean
  ): Promise<ExactDerivedState> {
    const adapter = await this.kernel();
    return adapter.syncDocument(document, undefined, undefined, analysis, {
      cancellation: { isCancelled: cancelled }
    });
  }

  async commit(
    project: string,
    revision: string,
    plan: AgentCommitPlan
  ): Promise<LoadedProject> {
    const grant = await this.grantFor(project);
    const current = this.parsed.get(grant.alias);
    const onDisk = await grantedRevision(grant);
    if (!current || current.revision !== revision || onDisk !== revision)
      throw new AgentToolError(
        'conflict',
        `The project file for "${grant.alias}" changed while the patch was checked. Nothing was written; read it again.`
      );
    // The file has no app to apply the plan: run its one transaction here.
    const document = withoutDerivedProjection(runCommitPlan(plan));
    const text = JSON.stringify({ ...current.backup, document });
    // Never write a file the app's own importer would refuse.
    const backup = await parseProjectBackup(text);
    const bytes = new TextEncoder().encode(text);
    const mode = (await stat(grant.path)).mode & 0o777;
    const temporary = join(
      dirname(grant.path),
      `.${basename(grant.path)}.${randomUUID()}.tmp`
    );
    const handle = await open(
      temporary,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      mode
    );
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await handle.close();
    // The last moment to notice a concurrent writer before replacing it.
    const unchanged = await grantedRevision(grant).catch(() => null);
    if (unchanged !== revision) {
      await unlink(temporary).catch(() => undefined);
      throw new AgentToolError(
        'conflict',
        `The project file for "${grant.alias}" changed while the patch was written. Nothing was written; read it again.`
      );
    }
    await rename(temporary, grant.path);
    try {
      const directory = await open(dirname(grant.path), constants.O_RDONLY);
      await directory.sync().finally(() => directory.close());
    } catch {
      // Directory fsync is not available on every platform.
    }
    const written = sha256(bytes);
    const parsed = { revision: written, backup, document };
    this.parsed.set(grant.alias, parsed);
    return { document, revision: written };
  }

  async dispose(): Promise<void> {
    const adapter = await this.adapter;
    adapter?.dispose();
  }
}
