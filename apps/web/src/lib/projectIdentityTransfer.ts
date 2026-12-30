/**
 * Saving a device project to an account, and moving it to the identity the
 * account assigned.
 *
 * This only runs when a project is saved to an account, so App loads it with
 * `import()` rather than carrying it in the entry chunk.
 */
import type { CommandManager } from '@openzcad/command-system';
import {
  localizeImportedSourceArtifacts,
  reidentifyProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { importArtifactIds } from '@openzcad/persistence';
import {
  toProjectId,
  type ArtifactRecord,
  type ProjectDocument,
  type ProjectId,
  type ProjectSummary,
  type UserId
} from '@openzcad/shared';
import {
  applyAccountSourceArchives,
  archiveAccountImportSources,
  sourceUploadMessage
} from './accountImportSources';
import {
  encryptedSaveAttempts,
  referenceEmbeddedImports,
  type AccountSaveAttempt
} from './embeddedImports';
import { listLocalOnlyImportSources } from './importArchival';
import {
  ApiError,
  api,
  carryEncryptionRequirement,
  isEncryptedProject
} from './api';
import { withSavedVersion } from './projectShelf';

import { archiveArtifact as archiveArtifactBody } from './archiveArtifact';
import {
  conflictFromDocuments,
  type ProjectConflict
} from './conflictRecovery';
import type { BackupFile } from './projectBackup';
import type { StoredMeasurementRecord } from './measurementRecord';
import {
  LOCAL_PROJECT_CHECKPOINT_STORE as CHECKPOINT_STORE_NAME,
  LOCAL_PROJECT_DOCUMENT_STORE as STORE_NAME
} from './localProjectSchema';
import {
  ACCOUNT_IDENTITY_STORE_NAME,
  ALIAS_STORE_NAME,
  BACKUP_STORE_NAME,
  checkpointKeyRange,
  chooseProjectDocument,
  loadLastSyncedVersion,
  loadLocalProject,
  loadSourceBlob,
  LocalProjectIdentityChangedError,
  MEASUREMENT_STORE_NAME,
  META_STORE_NAME,
  projectMatchesInterruptedAdoption,
  projectPreservesLocalWork,
  projectsHaveSameCanonicalContent,
  resolvedProjectId,
  saveLocalProject,
  scopedTransaction,
  settled,
  summarizeProjectDocument,
  SUMMARY_STORE_NAME,
  SYNC_STORE_NAME,
  THUMBNAIL_STORE_NAME,
  withMatchingLocalDerived,
  type ProjectCheckpointDocumentRecord
} from './localProjectStore';
import { rekeyWorkspaceProject } from './workspaceSession';

/** Both local copies survive until the existing conflict flow chooses a side. */
export class LocalProjectIdentityConflictError extends Error {
  constructor(
    readonly local: ProjectDocument,
    readonly account: ProjectDocument
  ) {
    super('This device has different work under the account project identity.');
    this.name = 'LocalProjectIdentityConflictError';
  }
}

/** The document owned, and its edit history attributed, to `ownerUserId`. */
function withAccountOwner(
  document: ProjectDocument,
  ownerUserId: UserId
): ProjectDocument {
  return {
    ...document,
    ownerUserId,
    ...(document.editHistory
      ? {
          editHistory: {
            ...document.editHistory,
            actorUserId: ownerUserId
          }
        }
      : {})
  };
}

/** The document under the account's project ID and owner. */
function withAccountIdentity(
  document: ProjectDocument,
  projectId: ProjectId,
  ownerUserId: UserId
): ProjectDocument {
  return withAccountOwner(
    localizeImportedSourceArtifacts(
      reidentifyProjectDocument(document, projectId)
    ),
    ownerUserId
  );
}

/** Keeps a newer durable transfer ahead of an older open manager snapshot. */
export function latestTransferredProjectDocument(
  transferred: ProjectDocument,
  live: ProjectDocument
): ProjectDocument {
  if (live.version <= transferred.version) return transferred;
  const moved = applyAccountSourceArchives(
    localizeImportedSourceArtifacts(
      reidentifyProjectDocument(live, transferred.projectId)
    ),
    transferred
  );
  return {
    ...moved,
    ownerUserId: transferred.ownerUserId,
    ...(moved.editHistory
      ? {
          editHistory: {
            ...moved.editHistory,
            actorUserId: transferred.ownerUserId
          }
        }
      : {})
  };
}

/** Retains older account copies even if logout already removed their baseline. */
export function retainPreviousAccountProject(
  source: ProjectDocument,
  localUserId: UserId,
  accountUserId: UserId
): boolean {
  return (
    source.ownerUserId !== localUserId && source.ownerUserId !== accountUserId
  );
}

/** The stored copy has to be prepared before it can move; nothing moved. */
class StoredCopyRefusedError extends Error {
  constructor(readonly stored: ProjectDocument) {
    super('The stored copy of the project being moved was refused.');
    this.name = 'StoredCopyRefusedError';
  }
}

/**
 * Moves the same local model and companion records in one durable
 * transaction. `beforeCommit` runs synchronously after the transaction's
 * last read, with every write queued and none committed; a throw aborts
 * the whole move. A newer stored copy moves in place of `source`, unless
 * `refuseStored` hands it back for the caller to prepare first.
 */
export function rekeyLocalProject(
  source: ProjectDocument,
  targetProjectId: string,
  options: {
    retainSource?: boolean;
    beforeCommit?: () => void;
    refuseStored?: (stored: ProjectDocument) => boolean;
  } = {}
): Promise<ProjectDocument> {
  if (source.projectId === targetProjectId) return Promise.resolve(source);
  const singleStores = [
    META_STORE_NAME,
    SYNC_STORE_NAME,
    THUMBNAIL_STORE_NAME,
    MEASUREMENT_STORE_NAME,
    ACCOUNT_IDENTITY_STORE_NAME
  ];
  return scopedTransaction(
    'readwrite',
    [
      STORE_NAME,
      SUMMARY_STORE_NAME,
      BACKUP_STORE_NAME,
      CHECKPOINT_STORE_NAME,
      ALIAS_STORE_NAME,
      ACCOUNT_IDENTITY_STORE_NAME,
      ...singleStores
    ],
    async (store) => {
      const sourceId = source.projectId;
      const resolved = await resolvedProjectId(
        store(ALIAS_STORE_NAME),
        sourceId
      );
      if (resolved !== sourceId) {
        if (resolved !== targetProjectId)
          throw new LocalProjectIdentityChangedError(resolved);
        const existing = (await settled(
          store(STORE_NAME).get(targetProjectId)
        )) as ProjectDocument | undefined;
        if (!existing) throw new Error('Moved local project is unavailable.');
        return existing;
      }
      const target = (await settled(store(STORE_NAME).get(targetProjectId))) as
        ProjectDocument | undefined;
      const preserveSource =
        options.retainSource === true ||
        Boolean(
          await settled(store(ACCOUNT_IDENTITY_STORE_NAME).count(sourceId))
        );
      const stored = (await settled(store(STORE_NAME).get(sourceId))) as
        ProjectDocument | undefined;
      // The live manager may be ahead of its debounced autosave; an already
      // durable later edit must win over an older network snapshot as well.
      if (stored && options.refuseStored?.(stored))
        throw new StoredCopyRefusedError(stored);
      const latest =
        stored && stored.version > source.version ? stored : source;
      const reidentified = localizeImportedSourceArtifacts(
        reidentifyProjectDocument(latest, toProjectId(targetProjectId))
      );
      const moved = {
        ...reidentified,
        ownerUserId: source.ownerUserId,
        ...(reidentified.editHistory && source.editHistory
          ? {
              editHistory: {
                ...reidentified.editHistory,
                actorUserId: source.editHistory.actorUserId
              }
            }
          : {})
      };
      // A completed upload changes only the source's account location. An
      // interrupted adoption can already have that acknowledged target cache.
      const comparableTarget = target
        ? localizeImportedSourceArtifacts(target)
        : undefined;
      if (
        target &&
        comparableTarget &&
        !projectMatchesInterruptedAdoption(moved, comparableTarget) &&
        !projectPreservesLocalWork(moved, comparableTarget)
      ) {
        throw new LocalProjectIdentityConflictError(moved, target);
      }
      const durable = target
        ? withMatchingLocalDerived(
            target,
            applyAccountSourceArchives(moved, target)
          )
        : moved;
      store(STORE_NAME).put(durable);
      if (preserveSource) {
        const retained = {
          ...latest,
          ownerUserId: stored?.ownerUserId ?? latest.ownerUserId,
          ...(latest.editHistory
            ? {
                editHistory: {
                  ...latest.editHistory,
                  actorUserId:
                    stored?.editHistory?.actorUserId ??
                    latest.editHistory.actorUserId
                }
              }
            : {})
        };
        store(STORE_NAME).put(retained);
        store(SUMMARY_STORE_NAME).put(summarizeProjectDocument(retained));
      } else store(STORE_NAME).delete(sourceId);
      store(SUMMARY_STORE_NAME).put(summarizeProjectDocument(durable));
      if (!preserveSource) store(SUMMARY_STORE_NAME).delete(sourceId);
      for (const name of singleStores) {
        const record = (await settled(store(name).get(sourceId))) as
          { projectId: string } | undefined;
        const existing: unknown = target
          ? await settled(store(name).get(targetProjectId))
          : undefined;
        if (record && !(preserveSource && name === SYNC_STORE_NAME)) {
          let companion: unknown = { ...record, projectId: targetProjectId };
          if (existing && name === MEASUREMENT_STORE_NAME) {
            const sourceMeasurements = record as StoredMeasurementRecord;
            const targetMeasurements = existing as StoredMeasurementRecord;
            if (
              sourceMeasurements.version !== 1 ||
              targetMeasurements.version !== 1
            )
              throw new Error(
                'Reload to update before transferring stored measurements.'
              );
            const sourceIsNewer =
              sourceMeasurements.updatedAt > targetMeasurements.updatedAt;
            const measurements = new Map<
              string,
              StoredMeasurementRecord['measurements'][number]
            >();
            for (const entry of (sourceIsNewer
              ? targetMeasurements
              : sourceMeasurements
            ).measurements)
              measurements.set(entry.id, entry);
            for (const entry of (sourceIsNewer
              ? sourceMeasurements
              : targetMeasurements
            ).measurements)
              measurements.set(entry.id, entry);
            companion = {
              ...(sourceIsNewer ? sourceMeasurements : targetMeasurements),
              projectId: targetProjectId,
              measurements: [...measurements.values()]
            };
          } else if (existing && name !== META_STORE_NAME) companion = existing;
          store(name).put(companion);
        }
        if (!preserveSource) store(name).delete(sourceId);
      }
      const files = (await settled(store(BACKUP_STORE_NAME).get(sourceId))) as
        BackupFile[] | undefined;
      if (files) {
        const existing = (await settled(
          store(BACKUP_STORE_NAME).get(targetProjectId)
        )) as BackupFile[] | undefined;
        const combined = new Map<string, BackupFile>();
        for (const file of [...files, ...(existing ?? [])])
          combined.set(`${file.artifact.artifactId}:${file.sha256}`, {
            ...file,
            artifact: {
              ...file.artifact,
              projectId: toProjectId(targetProjectId)
            }
          });
        store(BACKUP_STORE_NAME).put([...combined.values()], targetProjectId);
      }
      if (!preserveSource) store(BACKUP_STORE_NAME).delete(sourceId);
      const checkpoints = (await settled(
        store(CHECKPOINT_STORE_NAME).getAll(checkpointKeyRange(sourceId))
      )) as ProjectCheckpointDocumentRecord[];
      for (const checkpoint of checkpoints) {
        if (
          await settled(
            store(CHECKPOINT_STORE_NAME).count([
              targetProjectId,
              checkpoint.checkpointId
            ])
          )
        )
          continue;
        store(CHECKPOINT_STORE_NAME).put({
          ...checkpoint,
          projectId: targetProjectId,
          document: localizeImportedSourceArtifacts(
            reidentifyProjectDocument(
              checkpoint.document,
              toProjectId(targetProjectId)
            )
          )
        });
      }
      if (!preserveSource) {
        store(CHECKPOINT_STORE_NAME).delete(checkpointKeyRange(sourceId));
        store(ALIAS_STORE_NAME).put({ projectId: sourceId, targetProjectId });
      }
      store(ACCOUNT_IDENTITY_STORE_NAME).put({ projectId: targetProjectId });
      options.beforeCommit?.();
      return durable;
    }
  );
}

type ProjectListUpdate<T extends { projectId: string }> = (
  update: (current: T[]) => T[]
) => void;

/** The App state a transfer re-points from the device ID to the account ID. */
export interface AdoptedProjectIdentityState {
  localUserId: UserId;
  /** Read after every await: the open project can change while this runs. */
  manager: () => CommandManager | null;
  setDoc: (document: ProjectDocument) => void;
  remoteVersions: Map<string, number>;
  setProjects: ProjectListUpdate<ProjectSummary>;
  setArtifacts: ProjectListUpdate<ArtifactRecord>;
}

/** The project was opened in this tab while it moved; nothing moved. */
class ProjectOpenedDuringMoveError extends Error {}

/**
 * {@link rekeyLocalProject} to the account's project, from the open editor if
 * it shows the project.
 *
 * An encrypted account would refuse every later save of a document that embeds
 * a file, and one can still turn up here after `local` was referenced and
 * sent: another tab saves its own copy, or this tab opens the project. Both
 * are referenced before anything moves, so a failure to store a file leaves
 * the project as it was. What the editor shows afterwards descends from the
 * document moved here.
 */
async function rekeyToAccount(
  local: ProjectDocument,
  remote: ProjectDocument,
  app: AdoptedProjectIdentityState,
  options: { retainSource: boolean; beforeCommit: () => void }
): Promise<ProjectDocument> {
  const { projectId } = local;
  const encrypted = isEncryptedProject(remote.projectId);
  // A newer stored copy, referenced, and the record it was read from.
  let newer: ProjectDocument | null = null;
  let read = '';
  for (;;) {
    const editor = encrypted
      ? await referenceOpenEditor(projectId, app)
      : app.manager();
    const shown = editor?.document;
    const open = shown?.projectId === projectId ? shown : null;
    // A newer stored copy gives way only to a later edit: at its own version
    // it can hold a save point the editor has not read.
    const source: ProjectDocument =
      newer && !(open && open.version > newer.version)
        ? newer
        : (open ?? local);
    try {
      return await rekeyLocalProject(
        withAccountOwner(source, remote.ownerUserId),
        remote.projectId,
        {
          retainSource: options.retainSource,
          // A save point leaves the version as it is, so another tab can add
          // one while its copy is referenced: that record is read again.
          refuseStored: (stored) =>
            encrypted &&
            (stored.version > source.version ||
              (source === newer && JSON.stringify(stored) !== read)),
          beforeCommit: () => {
            options.beforeCommit();
            const now = app.manager();
            if (
              encrypted &&
              now !== editor &&
              now?.document.projectId === projectId
            )
              throw new ProjectOpenedDuringMoveError();
          }
        }
      );
    } catch (error) {
      if (error instanceof StoredCopyRefusedError) {
        read = JSON.stringify(error.stored);
        newer = await referenceEmbeddedImports(error.stored);
      } else if (!(error instanceof ProjectOpenedDuringMoveError)) throw error;
    }
  }
}

/**
 * References the open editor's imports, if it shows the project, and returns
 * that editor: its later edits, and their undo history, then descend from the
 * conversion.
 */
async function referenceOpenEditor(
  projectId: ProjectId,
  app: AdoptedProjectIdentityState
): Promise<CommandManager | null> {
  for (;;) {
    const manager = app.manager();
    const live = manager?.document;
    if (!manager || live?.projectId !== projectId) return null;
    const next = await referenceEmbeddedImports(live);
    // An edit landed while the bytes were stored: convert that one instead.
    if (app.manager() !== manager || manager.document !== live) continue;
    if (next !== live) {
      manager.document = next;
      app.setDoc(next);
    }
    return manager;
  }
}

/** Moves this device's existing work to the account's acknowledged identity. */
async function transferAdoptedProjectIdentity(
  local: ProjectDocument,
  remote: ProjectDocument,
  app: AdoptedProjectIdentityState
): Promise<ProjectDocument> {
  if (local.projectId === remote.projectId) return local;
  const sourceId = local.projectId;
  const transferred = await rekeyToAccount(local, remote, app, {
    retainSource: retainPreviousAccountProject(
      local,
      app.localUserId,
      remote.ownerUserId
    ),
    // Inside the transaction, after its awaits: another tab can reset
    // the account id while the move runs, and content that must stay
    // encrypted is never committed under an id this device no longer
    // holds durably. A throw aborts the move, so nothing lands there.
    beforeCommit: () =>
      carryEncryptionRequirement(sourceId, remote.projectId, {
        account: true
      })
  });
  // The transaction's awaits may overlap another edit in this tab. Transfer
  // the live manager after commit so those edits retain their exact history.
  const latestManager = app.manager();
  // Checked again here, synchronously before the account id is published:
  // while the rekey ran, content that must stay encrypted can have landed
  // under the device id (a project insert records its requirement there).
  // Throws, publishing nothing, when it cannot be saved.
  carryEncryptionRequirement(sourceId, remote.projectId, { account: true });
  if (latestManager?.document.projectId === sourceId) {
    const moved = latestTransferredProjectDocument(
      transferred,
      latestManager.document
    );
    latestManager.document = moved;
    app.setDoc(moved);
    await saveLocalProject(moved);
  }
  const retainedSource =
    (await loadLocalProject(sourceId))?.projectId === sourceId;
  rekeyWorkspaceProject(sourceId, remote.projectId, undefined, retainedSource);
  app.remoteVersions.delete(sourceId);
  app.setProjects((projects) =>
    projects.map((project) =>
      project.projectId === sourceId
        ? { ...project, projectId: remote.projectId }
        : project
    )
  );
  app.setArtifacts((artifacts) =>
    artifacts.map((artifact) =>
      artifact.projectId === sourceId
        ? { ...artifact, projectId: remote.projectId }
        : artifact
    )
  );
  return applyAccountSourceArchives(
    withAccountIdentity(local, remote.projectId, remote.ownerUserId),
    remote
  );
}

export type AdoptLocalProjectResult =
  | { state: 'adopted' | 'already-adopted' | 'missing'; sourceWarning?: string }
  | { state: 'conflict'; conflict: ProjectConflict };

/** Restores a confirmed account record only after its required sources exist there. */
export async function restoreAccountProjectFromDevice(
  document: ProjectDocument,
  summary: ProjectSummary,
  sources: {
    archive(): Promise<unknown>;
    /** Null after the originating editor is replaced, even for the same project. */
    currentDocument(): ProjectDocument | null;
    remoteVersions: Map<string, number>;
  }
): Promise<{ document: ProjectDocument; project: ProjectSummary }> {
  const expectedVersion = summary.documentVersion;
  if (expectedVersion === undefined)
    throw new Error('The account record could not be verified.');
  sources.remoteVersions.set(document.projectId, expectedVersion);
  if (listLocalOnlyImportSources(document).length) {
    if (sources.currentDocument()?.projectId !== document.projectId)
      throw new Error(
        'The project changed. The account copy was not restored; reopen it to retry.'
      );
    await sources.archive();
    const current = sources.currentDocument();
    if (current?.projectId === document.projectId) {
      // Keep completed uploads even when another source or the restore write
      // fails. The live document can contain edits made during the upload.
      // The live manager already recorded each archive. Keep the clicked
      // lineage instead of persisting the replay's independently minted IDs.
      const archived = {
        ...applyAccountSourceArchives(document, current),
        version: document.version,
        revisions: document.revisions
      };
      // Reuse the actual archival lineage when nothing else changed. Newer
      // authored work stays local while the confirmed snapshot is restored.
      document =
        current.ownerUserId === document.ownerUserId &&
        projectsHaveSameCanonicalContent(
          { ...archived, revisions: current.revisions },
          current
        )
          ? current
          : archived;
      await saveLocalProject(current);
    }
    const remaining = listLocalOnlyImportSources(document);
    if (remaining.length) {
      throw new Error(
        `Import sources could not be archived: ${remaining.map((source) => source.sourceName).join(', ')}. The account copy was not restored; use Repair needed to retry.`
      );
    }
  }
  const saved = await api.saveProjectDocument({
    projectId: document.projectId,
    expectedVersion,
    document: withoutDerivedProjection(document)
  });
  const restored = {
    ...document,
    version: saved.version,
    derived: { ...document.derived, updatedAt: saved.updatedAt }
  };
  return {
    document: restored,
    project: {
      ...withSavedVersion(summary, restored),
      name: restored.name,
      updatedAt: saved.updatedAt
    }
  };
}

/** The App state and account-save step an adoption needs beyond the transfer. */
export interface LocalProjectAdoptionState extends AdoptedProjectIdentityState {
  /** The signed-in account the project is re-homed to. */
  accountUserId: UserId;
  setCloudProjectIds: (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>
  ) => void;
  cloudProjectIds: ReadonlySet<string>;
  setStatus: (text: string) => void;
  summarize: (document: ProjectDocument) => ProjectSummary;
  acceptAccountDocument: (
    remote: ProjectDocument,
    local: ProjectDocument,
    summary?: ProjectSummary
  ) => Promise<ProjectDocument>;
}

/** Uploads the adopted project's source files, then stores the account copy. */
async function finishAccountSourceSave(
  app: LocalProjectAdoptionState,
  document: ProjectDocument,
  local: ProjectDocument,
  summary: ProjectSummary = app.summarize(document)
): Promise<string | undefined> {
  const projectId = document.projectId;
  // Account creation establishes the upload destination. Source bytes must
  // follow before the new account copy can be rebuilt on another device.
  app.setStatus('Saving project source files to your account…');
  const prepared = await archiveAccountImportSources(document, {
    loadSourceBytes: loadSourceBlob,
    archive: (input) =>
      archiveArtifactBody(api, document.projectId, input, (artifact) => {
        if (app.manager()?.document.projectId === projectId)
          app.setArtifacts((current) => [
            artifact,
            ...current.filter((item) => item.artifactId !== artifact.artifactId)
          ]);
      })
  });
  let saved = document;
  let localForAcceptance = local;
  if (prepared.document !== document) {
    // Keep completed upload metadata if the account write fails. Never
    // replace edits made while the source transfers were in flight.
    const current = app.manager();
    const live = current?.document;
    const durable =
      live?.projectId === projectId ? live : await loadLocalProject(projectId);
    if (!durable || durable.version === local.version) {
      await saveLocalProject(prepared.document);
      if (
        app.manager() === current &&
        !app.cloudProjectIds.has(projectId) &&
        current?.document.projectId === projectId &&
        current.document.version === local.version
      ) {
        current.document = prepared.document;
        localForAcceptance = prepared.document;
        app.setDoc(prepared.document);
      }
    }
    const stored = await api.saveProjectDocument({
      projectId: prepared.document.projectId,
      expectedVersion: document.version,
      document: withoutDerivedProjection(prepared.document)
    });
    saved = { ...prepared.document, version: stored.version };
  }
  await app.acceptAccountDocument(
    saved,
    localForAcceptance,
    withSavedVersion(summary, saved)
  );
  return sourceUploadMessage(prepared.result) ?? undefined;
}

/**
 * The device project as an encrypted account can store it, with any embedded
 * import referenced instead. The open editor takes the same conversion, and a
 * save state restored while `attempt` runs is referenced as it is restored.
 */
async function withReferencedImports(
  local: ProjectDocument,
  app: AdoptedProjectIdentityState,
  attempt: AccountSaveAttempt
): Promise<ProjectDocument> {
  encryptedSaveAttempts.add(attempt);
  const converted = await referenceEmbeddedImports(local);
  await referenceOpenEditor(local.projectId, app);
  return converted;
}

/** Saves one device project and reconciles retry responses against its account ID. */
export async function adoptLocalProject(
  projectId: string,
  app: LocalProjectAdoptionState
): Promise<AdoptLocalProjectResult> {
  const stored = await loadLocalProject(projectId);
  if (!stored) {
    return { state: 'missing' };
  }
  let local = stored;
  const attempt: AccountSaveAttempt = { projectId };
  try {
    const response = await api.adoptProject(local, app.accountUserId, {
      sourceArtifactIds: importArtifactIds(local),
      forEncryption: async () =>
        (local = await withReferencedImports(local, app, attempt))
    });
    // The device project's content moves under the account's id: if it
    // must stay encrypted, so must that project, before anything moves.
    carryEncryptionRequirement(projectId, response.document.projectId, {
      account: true
    });
    const accountLocal = await transferAdoptedProjectIdentity(
      local,
      response.document,
      app
    );
    return {
      state: 'adopted',
      sourceWarning: await finishAccountSourceSave(
        app,
        response.document,
        accountLocal,
        response.project
      )
    };
  } catch (error) {
    if (error instanceof LocalProjectIdentityConflictError) {
      return {
        state: 'conflict',
        conflict: conflictFromDocuments(error.local, error.account, 'account')
      };
    }
    if (error instanceof ApiError && error.code === 'ALREADY_ADOPTED') {
      const accountProjectId =
        typeof error.details?.projectId === 'string'
          ? error.details.projectId
          : projectId;
      // The account names the project this one was adopted as: this
      // device's content moves there. If it must stay encrypted, the
      // account's project is pinned as encrypted first, before it is read,
      // rekeyed, uploaded to or saved, whatever the account says of its
      // format: it is read and written only through the encrypted routes,
      // and the recovery never sends this content as plaintext.
      carryEncryptionRequirement(projectId, accountProjectId, {
        account: true
      });
      const accountCopy = await api.loadProject(accountProjectId);
      // Compare both in the same form. An earlier encrypted save can answer a
      // plaintext one, once the account stopped encrypting new projects; and
      // an earlier plaintext save can answer an encrypted one.
      if (local === stored && isEncryptedProject(accountProjectId))
        local = await withReferencedImports(local, app, attempt);
      const remote =
        local === stored
          ? accountCopy
          : await referenceEmbeddedImports(accountCopy);
      let accountLocal: ProjectDocument;
      try {
        accountLocal = await transferAdoptedProjectIdentity(local, remote, app);
      } catch (transferError) {
        if (transferError instanceof LocalProjectIdentityConflictError)
          return {
            state: 'conflict',
            conflict: conflictFromDocuments(
              transferError.local,
              transferError.account,
              'account'
            )
          };
        throw transferError;
      }
      const lastSyncedVersion = await loadLastSyncedVersion(accountProjectId);
      app.remoteVersions.set(accountProjectId, remote.version);
      app.setCloudProjectIds((current) =>
        new Set(current).add(accountProjectId)
      );
      const outcome = chooseProjectDocument(
        accountLocal,
        remote,
        lastSyncedVersion
      );
      if (outcome.choice === 'diverged') {
        return {
          state: 'conflict',
          conflict: conflictFromDocuments(
            outcome.local,
            outcome.remote,
            'account'
          )
        };
      }
      if (outcome.choice === 'remote') {
        return {
          state: 'already-adopted',
          sourceWarning: await finishAccountSourceSave(
            app,
            outcome.document,
            accountLocal
          )
        };
      }
      if (outcome.choice === 'local') {
        // The baseline proves only this device moved. Complete the interrupted
        // sync with a fenced document write rather than asking the user to
        // resolve a conflict that does not exist.
        const candidate = {
          ...outcome.document,
          ownerUserId: remote.ownerUserId
        };
        const saved = await api.saveProjectDocument({
          projectId: candidate.projectId,
          expectedVersion: remote.version,
          document: withoutDerivedProjection(candidate)
        });
        const sourceWarning = await finishAccountSourceSave(
          app,
          {
            ...candidate,
            version: saved.version,
            derived: {
              ...candidate.derived,
              updatedAt: saved.updatedAt
            }
          },
          accountLocal
        );
        return { state: 'already-adopted', sourceWarning };
      }
      return { state: 'missing' };
    }
    throw error;
  } finally {
    encryptedSaveAttempts.delete(attempt);
  }
}
