/**
 * Account gestures: saving device projects to the account (one, all, or a
 * retried entry), settling a conflict the account raised, and carrying out
 * the user's choice in the conflict dialog, for the account and for a room.
 *
 * These lived inline in `App.tsx`. Saving to the account and settling an
 * account conflict need the network before they can succeed, and resolving
 * a conflict already loaded `conflictResolution` on demand before doing
 * anything else; this module is now that chunk's only loader, so the
 * choice loads exactly what it did before, plus its handlers. The entry
 * chunk stays under its size budget (scripts/report-bundle-sizes.mjs) by
 * moving gesture-only code out, not by raising the budget again. The
 * workspace keeps each gesture's guards, busy state and failure message, so
 * a chunk that cannot load reads as the stale-chunk or offline notice in the
 * same place a failed save or resolution did.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { CommandManager } from '@openzcad/command-system';
import {
  createSavedRevision,
  withoutDerivedProjection
} from '@openzcad/document-core';
import type {
  ProjectCheckpointAuthor,
  ProjectDocument,
  ProjectSummary,
  UserId
} from '@openzcad/shared';
import {
  api,
  ApiError,
  carryEncryptionRequirement,
  retryWhileStorageCleanupPending,
  isProjectDocumentUnavailableError
} from './api';
import type { CloudProjectAutosave } from './cloudProjectAutosave';
import { localConflictCopy } from './conflictLocalCopy';
import {
  clearUnresolvedConflict,
  conflictCopyNote,
  conflictFromDocuments,
  reaskConflict,
  type ConflictResolution,
  type ConflictResolutionContext,
  type ConflictResolutionHandlers,
  type ProjectConflict
} from './conflictRecovery';
import { resolveProjectConflict } from './conflictResolution';
import { errorMessage } from './errors';
import {
  chooseProjectDocument,
  projectDescendsFrom,
  projectsHaveSameCanonicalContent,
  loadLastSyncedVersion,
  loadLocalProject,
  loadLocalProjectOrganizationSnapshot,
  loadProjectThumbnail,
  saveLastSyncedVersion,
  saveLocalProject,
  saveProjectThumbnail,
  withMatchingLocalDerived
} from './localProjectStore';
import type { AdoptLocalProjectResult } from './projectIdentityTransfer';
import { hostWords } from './hostWords';
import { mergeProjectSummaries, summarizeLocalDocument } from './projectShelf';
import { describeSyncFailure, type SyncEntry } from './syncRun';
import { countLabel } from './toasts';
import type { CollaborationClientState } from './useCollaboration';

/** The workspace's account state that these gestures read and change. */
export interface AccountGestureHost {
  /** The account version each project was last read or saved at. */
  readonly remoteVersions: Map<string, number>;
  /** The workspace's active manager now. */
  manager(): CommandManager | null;
  projectAutosave(): CloudProjectAutosave | null;
  /** The account question open now, if any. */
  accountConflict(): ProjectConflict | null;
  setAccountConflict: Dispatch<SetStateAction<ProjectConflict | null>>;
  setCloudAvailable(available: boolean): void;
  setSaveState(state: 'conflict' | 'synced'): void;
  setStatus(message: string): void;
  setSyncRun: Dispatch<SetStateAction<SyncEntry[] | null>>;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  /** The shelf's projects, for a copy's unique name. */
  projects(): ProjectSummary[];
  /** The signed-in account, or this device's local user. */
  userId(): UserId;
  endCloudSettingsSession(): void;
  /** The account copy is readable again: forget it was not. */
  clearAccountUnavailable(): void;
  /** The account copy cannot be read: mark it for repair and say so. */
  accountCopyNeedsRepair(projectId: string): void;
  hydrateDocument(
    document: ProjectDocument,
    options?: { restoreView?: boolean; rememberProject?: boolean }
  ): void;
  /** Puts a document the account echoed back after a save on screen. */
  showAccountEcho(echo: ProjectDocument): void;
  /** Saves one device project to the account (`lib/projectIdentityTransfer`). */
  adoptLocalProject(projectId: string): Promise<AdoptLocalProjectResult>;
  acceptAccountDocument(
    remote: ProjectDocument,
    local: ProjectDocument
  ): Promise<ProjectDocument>;
  /**
   * False once another tab owns the project a conflict is being settled for:
   * from then on that tab settles it, from its own copy.
   */
  holdsProject?(): boolean;
  collaboration: Pick<
    CollaborationClientState,
    'role' | 'useRemoteVersion' | 'keepLocalVersion'
  >;
}

/**
 * Saves `project` to the account once the device save has been flushed.
 * Rejects when the adoption fails, leaving the workspace to say so.
 */
export async function saveToAccount(
  host: AccountGestureHost,
  project: ProjectSummary
): Promise<void> {
  const outcome = await host.adoptLocalProject(project.projectId);
  if (outcome.state === 'conflict') {
    // Unguarded: the adoption can rekey the pointer to the account id
    // before it reports a conflict.
    host.hydrateDocument(outcome.conflict.localDocument);
    host.projectAutosave()?.haltForConflict(project.projectId);
    host.setAccountConflict(outcome.conflict);
    host.setCloudAvailable(true);
    host.setSaveState('conflict');
    host.setStatus(
      `${project.name} changed here and in your account. Nothing has been discarded — choose which to keep.`
    );
    return;
  }
  host.setStatus(
    outcome.sourceWarning ??
      (outcome.state === 'adopted'
        ? `Saved ${project.name} to your account.`
        : outcome.state === 'already-adopted'
          ? `${project.name} was already in your account.`
          : `${project.name} has no copy on this device to save.`)
  );
}

function patchSyncEntry(
  host: AccountGestureHost,
  projectId: string,
  patch: Partial<SyncEntry>
) {
  host.setSyncRun((current) =>
    current
      ? current.map((entry) =>
          entry.projectId === projectId ? { ...entry, ...patch } : entry
        )
      : current
  );
}

/**
 * Runs one project's adoption and records the outcome on its sync entry.
 * Returns whether the attempt should stop the run: an expired session fails
 * every later project identically, so retrying N more times is just noise.
 */
export async function syncOneToAccount(
  host: AccountGestureHost,
  candidate: {
    projectId: string;
    name: string;
  }
): Promise<{ adopted: boolean; failed: boolean; halt: boolean }> {
  patchSyncEntry(host, candidate.projectId, {
    state: 'syncing',
    detail: undefined
  });
  try {
    const outcome = await host.adoptLocalProject(candidate.projectId);
    if (outcome.state === 'missing') {
      patchSyncEntry(host, candidate.projectId, {
        state: 'failed',
        detail: 'No copy of this project exists on this device.'
      });
      return { adopted: false, failed: true, halt: false };
    }
    if (outcome.state === 'conflict') {
      patchSyncEntry(host, candidate.projectId, {
        state: 'failed',
        detail:
          'Changed on this device and in your account. Open it to choose which to keep.'
      });
      return { adopted: false, failed: true, halt: false };
    }
    if (outcome.sourceWarning) {
      patchSyncEntry(host, candidate.projectId, {
        state: 'failed',
        detail: outcome.sourceWarning
      });
      return { adopted: true, failed: true, halt: false };
    }
    patchSyncEntry(host, candidate.projectId, {
      state: 'synced',
      detail:
        outcome.state === 'already-adopted'
          ? 'Was already in your account.'
          : undefined
    });
    return {
      adopted: outcome.state === 'adopted',
      failed: false,
      halt: false
    };
  } catch (error) {
    const { detail, auth } = describeSyncFailure(error);
    patchSyncEntry(host, candidate.projectId, { state: 'failed', detail });
    if (auth) {
      host.remoteVersions.clear();
      host.endCloudSettingsSession();
    }
    return { adopted: false, failed: true, halt: auth };
  }
}

/**
 * Uploads every project in `candidates`, once the device save has been
 * flushed. Failures are recorded on each sync entry rather than thrown: one
 * document the account refuses — too large, say — must not strand the rest.
 */
export async function saveAllToAccount(
  host: AccountGestureHost,
  candidates: ProjectSummary[]
): Promise<void> {
  let saved = 0;
  let failed = 0;
  let halted = false;
  for (const candidate of candidates) {
    if (halted) {
      failed += 1;
      patchSyncEntry(host, candidate.projectId, {
        state: 'failed',
        detail: 'Not attempted — sign in again first.'
      });
      continue;
    }
    const result = await syncOneToAccount(host, candidate);
    if (result.adopted) {
      saved += 1;
    }
    if (result.failed) {
      failed += 1;
    }
    halted = result.halt;
  }
  // The names and reasons live in the sync panel; repeating them here
  // would overflow the status line with the very names that failed.
  host.setStatus(
    failed === 0
      ? `Saved ${countLabel(saved, 'project', 'projects')} to your account.`
      : `Saved ${countLabel(saved, 'project', 'projects')} · ${failed} could not be saved.`
  );
}

/**
 * The encrypted room writes independently of the autosave queue. Its ack
 * may arrive after we sealed this checkpoint. Only the verified account
 * document can prove that a newer fence still names the same work, or an
 * earlier edit this work was built on. `refused` leaves every other account
 * copy to `reconcileAccountConflict`, which asks only about a divergence.
 */
export async function saveAccountCheckpoint(
  input: {
    projectId: ProjectDocument['projectId'];
    expectedVersion: number;
    document: ProjectDocument;
  },
  reason: string,
  author: ProjectCheckpointAuthor,
  encrypted: boolean,
  readDocument: () => ProjectDocument | null
): Promise<ProjectDocument | 'refused' | null> {
  if (!readDocument()) return null;
  const { projectId, document } = input;
  const minted = createSavedRevision(
    withoutDerivedProjection(document),
    reason,
    author
  );
  const savedRevisionId = minted.revisions.at(-1)!.revisionId;
  const write = (expectedVersion: number) =>
    retryWhileStorageCleanupPending(
      () =>
        api.saveRevision({
          projectId,
          expectedVersion,
          document: minted,
          reason,
          savedRevisionId
        }),
      () => Boolean(readDocument())
    );
  if (!encrypted) return write(input.expectedVersion);

  let fence = input.expectedVersion;
  // The room holds at most two of this page's edits: one in flight and the
  // newest behind it. Each can land ahead of the save once.
  for (let retries = 2; ; retries -= 1) {
    try {
      return await write(fence);
    } catch (error) {
      const conflict =
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'REVISION_CONFLICT';
      // A missing response can also hide a committed revision. Look for
      // its id, but only retry a definite refusal, never an uncertain write.
      const lostResponse =
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof ApiError && error.status >= 500 && !error.code);
      if (!conflict && !lostResponse) throw error;
      if (!readDocument()) return null;
      const remote = await api.loadProject(projectId);
      if (!readDocument()) return null;
      if (
        remote.checkpoints.some((point) => point.revisionId === savedRevisionId)
      )
        return remote;
      if (!conflict) throw error;
      if (
        retries === 0 ||
        !(
          projectsHaveSameCanonicalContent(document, remote) ||
          projectDescendsFrom(document, remote)
        )
      )
        return 'refused';
      fence = remote.version;
    }
  }
}

/**
 * Settles a conflict the account raised (`raiseAccountConflict`): reads the
 * account copy and its lineage, takes or sends the copy that plainly stands,
 * and asks the user only about a true divergence. With `recheck`, replaces
 * that open account question rather than raising a new one.
 */
export async function reconcileAccountConflict(
  host: AccountGestureHost,
  projectId: string,
  localDocument: ProjectDocument,
  recheck: { conflict: ProjectConflict } | null
): Promise<void> {
  // A re-check replaces an open account question rather than raising a new
  // one: an outcome that needs no decision retires it and its marker. Only
  // that exact question — one raised meanwhile (a 409 on a manual save) is
  // still owed to the user.
  const retireOpenConflict = () => {
    if (!recheck) return;
    if (host.accountConflict() !== recheck.conflict) return;
    clearUnresolvedConflict(projectId, 'account');
    host.setAccountConflict((current) =>
      current === recheck.conflict ? null : current
    );
  };
  const handedOver = () => {
    if (host.holdsProject?.() !== false) return false;
    // The tab that has the project asks about its own copy. The question
    // being replaced is about a copy already superseded here: answering it
    // would put that copy over the other tab's work.
    if (recheck) {
      host.setAccountConflict((current) =>
        current === recheck.conflict ? null : current
      );
    }
    return true;
  };
  let remote: ProjectDocument;
  try {
    remote = await api.loadProject(projectId);
  } catch (error) {
    if (handedOver()) return;
    // Unanswered, the question still stands, but about this document:
    // re-showing the copy from before the room choice let "Keep mine"
    // write that superseded copy over the account.
    if (recheck) {
      host.setAccountConflict((current) =>
        current === recheck.conflict
          ? reaskConflict(current, localDocument)
          : current
      );
    }
    if (isProjectDocumentUnavailableError(error)) {
      host.accountCopyNeedsRepair(projectId);
      return;
    }
    host.setStatus(
      `${errorMessage(error, 'Could not load the account copy.')} Your work remains saved on this device.`
    );
    return;
  }
  if (handedOver()) return;
  host.clearAccountUnavailable();
  host.setCloudAvailable(true);
  host.remoteVersions.set(projectId, remote.version);
  // A fenced 409 says the numbers disagree, not that the work does. The
  // room hands this device documents at versions the account has never
  // seen, so read the baseline and the lineage before asking: only a
  // divergence — both sides moved, neither descending from the other —
  // is the user's decision to make.
  const lastSyncedVersion = await loadLastSyncedVersion(projectId).catch(
    () => null
  );
  if (handedOver()) return;
  const outcome = chooseProjectDocument(
    localDocument,
    remote,
    lastSyncedVersion
  );
  if (outcome.choice === 'remote') {
    await host.acceptAccountDocument(outcome.document, localDocument);
    if (handedOver()) return;
    retireOpenConflict();
    host.setSaveState('synced');
    if (!recheck) {
      host.setStatus(
        outcome.document.version === localDocument.version
          ? 'Your account already holds this version.'
          : 'Opened the newer copy from your account.'
      );
    }
    return;
  }
  if (outcome.choice === 'local') {
    try {
      const candidate = {
        ...outcome.document,
        ownerUserId: remote.ownerUserId
      };
      const saved = await api.saveProjectDocument({
        projectId: candidate.projectId,
        expectedVersion: remote.version,
        document: withoutDerivedProjection(candidate)
      });
      await host.acceptAccountDocument(
        {
          ...candidate,
          version: saved.version,
          derived: { ...candidate.derived, updatedAt: saved.updatedAt }
        },
        localDocument
      );
      if (handedOver()) return;
      retireOpenConflict();
      host.setSaveState('synced');
      if (!recheck) host.setStatus('Synced with your account.');
      return;
    } catch (error) {
      if (handedOver()) return;
      if (!(error instanceof ApiError && error.status === 409)) {
        host.setStatus(
          `${errorMessage(error, 'Could not sync with your account.')} Your work remains saved on this device.`
        );
        return;
      }
      // The account moved again under the push: a divergence after all.
      remote = await api.loadProject(projectId).catch(() => remote);
      if (handedOver()) return;
    }
  }
  host.projectAutosave()?.haltForConflict(projectId);
  host.setAccountConflict(
    conflictFromDocuments(localDocument, remote, 'account')
  );
}

/** Keep both and the copy check, the same for a room and the account. */
function localCopyHandlers(
  host: AccountGestureHost
): Pick<ConflictResolutionHandlers, 'saveLocalAsCopy' | 'localCopyExists'> {
  return {
    async saveLocalAsCopy(source) {
      const copy = await localConflictCopy(
        source,
        host.projects().map((project) => project.name),
        host.userId()
      );
      // A copy of a project this device keeps encrypted stays encrypted.
      carryEncryptionRequirement(source.projectId, copy.projectId, {
        account: false
      });
      await saveLocalProject(copy);
      // The shelf never loads a document to draw a card, so a copy saved
      // without a preview would stay a placeholder until it is opened. Seed it
      // now, while the meshes are in memory. The durable copy is complete;
      // optional preview rendering must not delay the user's resolution.
      void Promise.all([
        import('./recoveryCopyThumbnail'),
        import('./partThumbnail')
      ])
        .then(([{ seedRecoveryCopyThumbnail }, { renderPartThumbnail }]) =>
          seedRecoveryCopyThumbnail(source, copy, {
            loadCached: loadProjectThumbnail,
            save: saveProjectThumbnail,
            render: renderPartThumbnail
          })
        )
        .catch(() => undefined);
      // From the document just written, so the card counts the copy's own
      // initial save point rather than claiming it has none.
      host.setProjects((current) =>
        mergeProjectSummaries([summarizeLocalDocument(copy)], current)
      );
      return copy.projectId;
    },
    async localCopyExists(projectId) {
      const [document, snapshot] = await Promise.all([
        loadLocalProject(projectId),
        loadLocalProjectOrganizationSnapshot(projectId)
      ]);
      return document !== null && snapshot?.organization.status !== 'deleted';
    }
  };
}

/**
 * The room's three resolutions: taking the live version or keeping this
 * device's goes through the live session, with the room's lease rules in
 * `context`. The hook clears its own marker on the ack or the adoption.
 */
export async function resolveRoomConflict(
  host: AccountGestureHost,
  conflict: ProjectConflict,
  resolution: ConflictResolution,
  context: ConflictResolutionContext
): Promise<void> {
  const { collaboration, setStatus } = host;
  await resolveProjectConflict(conflict, resolution, context, {
    ...localCopyHandlers(host),
    useRemoteVersion(remoteDocument, outcome) {
      if (!collaboration.useRemoteVersion(remoteDocument.version)) {
        throw new Error(
          'The live version changed before your choice could be applied.'
        );
      }
      setStatus(`Using the live version${conflictCopyNote(outcome)}.`);
    },
    async keepMyVersion({ expectedRemoteVersion }) {
      await collaboration.keepLocalVersion(expectedRemoteVersion);
      setStatus('Kept this device’s version in the live session.');
    }
  });
}

/**
 * The same three resolutions, for a conflict the account raised rather than a
 * room. There is no lease and no live channel here: taking the account's copy
 * is a local hydrate, and keeping this device's is an ordinary fenced write
 * against the version the account reported.
 */
export async function resolveAccountConflict(
  host: AccountGestureHost,
  accountConflict: ProjectConflict,
  resolution: ConflictResolution
): Promise<void> {
  await resolveProjectConflict(
    accountConflict,
    resolution,
    { role: host.collaboration.role, lease: null, leasesEnforced: false },
    {
      ...localCopyHandlers(host),
      async useRemoteVersion(incomingDocument, outcome) {
        // Account documents are stored without their derived projection.
        // Reattach the local one when it provably describes the same canonical
        // model rather than hydrating a blank viewport.
        const live = host.manager()?.document;
        const remoteDocument =
          live && live.projectId === incomingDocument.projectId
            ? withMatchingLocalDerived(incomingDocument, live)
            : incomingDocument;
        await saveLocalProject(remoteDocument);
        host.remoteVersions.set(
          remoteDocument.projectId,
          remoteDocument.version
        );
        await saveLastSyncedVersion(
          remoteDocument.projectId,
          remoteDocument.version
        );
        host
          .projectAutosave()
          ?.adoptAccountVersion(
            remoteDocument.projectId,
            remoteDocument.version
          );
        host.hydrateDocument(remoteDocument, {
          restoreView: false,
          // The open project's own conflict: nothing to reopen differently.
          rememberProject: false
        });
        host.setAccountConflict(null);
        host.setStatus(`Using the cloud version${conflictCopyNote(outcome)}.`);
      },
      async keepMyVersion({ document, expectedRemoteVersion }, outcome) {
        const saved = await api.saveRevision({
          projectId: document.projectId,
          reason: 'Kept this device’s version',
          expectedVersion: expectedRemoteVersion,
          document: withoutDerivedProjection(document)
        });
        const restored = withMatchingLocalDerived(saved, document);
        host.remoteVersions.set(restored.projectId, restored.version);
        const live = host.manager()?.document;
        if (
          live &&
          (live.projectId !== document.projectId ||
            live.version !== document.version)
        ) {
          // The canonical document moved while the fenced write round-tripped.
          // Adopting the server echo now would erase those edits; record the
          // account version and let autosave carry the newer document up.
          await saveLastSyncedVersion(restored.projectId, restored.version);
          host
            .projectAutosave()
            ?.adoptAccountVersion(restored.projectId, restored.version);
          host.setAccountConflict(null);
          host.setStatus(
            `Kept ${hostWords().name}’s version${conflictCopyNote(outcome)}.`
          );
          return;
        }
        await saveLocalProject(restored);
        await saveLastSyncedVersion(restored.projectId, restored.version);
        host.showAccountEcho(restored);
        host
          .projectAutosave()
          ?.adoptAccountVersion(restored.projectId, restored.version);
        host.setAccountConflict(null);
        host.setSaveState('synced');
        host.setStatus(
          `Kept ${hostWords().name}’s version${conflictCopyNote(outcome)}.`
        );
      }
    }
  );
  clearUnresolvedConflict(accountConflict.projectId, 'account');
}
