/**
 * An account Duplicate or Branch (ADR-024 Phase 1): the browser builds the
 * copy, the account stores it, and this device keeps it too, with its
 * pictures, measurements, save states, shelf place and card.
 *
 * This lived inline in `App.tsx`'s Duplicate. Only a signed-in copy reaches
 * it, and that copy already needed the network and the `cloudProjectCopy`
 * chunk, so it loads with that gesture instead of with the app: the entry
 * chunk stays under its size budget (scripts/report-bundle-sizes.mjs) by
 * moving gesture-only code out, not by raising the budget again. A device
 * copy (signed out, a save state only this device holds, or a project the
 * account answers 404 or 401 for) stays in `App.tsx` and loads nothing, so
 * Duplicate keeps working offline. A chunk that cannot load rejects like any
 * other failure of the account copy, which the workspace reports.
 */
import type {
  AuthSession,
  ImportSourceCopyRef,
  ProjectCheckpoint,
  ProjectDocument,
  ProjectSummary
} from '@openzcad/shared';
import {
  DEFAULT_PROJECT_ORGANIZATION,
  projectOrganization
} from '@openzcad/shared';
import { sourceUploadMessage } from './accountImportSources';
import { api, ApiError, isEncryptedProject } from './api';
import {
  hasSourceBlob,
  loadLocalProject,
  loadSourceBlob,
  restoreDuplicateDerivedProjection,
  saveLocalProject,
  saveLocalProjectOrganization
} from './localProjectStore';
import { errorMessage } from './errors';
import {
  listLocalOnlyImportSources,
  type LocalOnlyImportSource
} from './importArchival';
import { withSavedVersion } from './projectShelf';
import type { CopySourceHold } from './copySourceHold';

/** What an account copy needs from the workspace that started it. */
export interface AccountDuplicateHost {
  /** The names on the shelf, so the copy's name is not one of them. */
  readonly projectNames: readonly string[];
  /** Holds the copy's sources; the workspace lets go when the copy is done. */
  readonly sources: Pick<
    CopySourceHold,
    'cachePictures' | 'cacheLocalOnly' | 'expectSave' | 'saved'
  >;
  /** One exact rebuild, for a copy whose derived state was not cached. */
  syncOnce(document: ProjectDocument): Promise<ProjectDocument['derived']>;
  /** Resolves the sentence to add when the readings were not copied. */
  copyDuplicateMeasurements(
    sourceProjectId: string,
    copyProjectId: string,
    options: { toAccount: boolean; flushed: boolean }
  ): Promise<string | null>;
  copyDuplicateSaveStates(
    sourceProjectId: string,
    copy: ProjectDocument
  ): Promise<void>;
  seedCopyThumbnail(
    source: ProjectDocument | null,
    copy: ProjectDocument
  ): Promise<void>;
  landProjectCopy(
    row: ProjectSummary,
    madeBy: string | null,
    inAccount: boolean
  ): void;
  setStatus(message: string): void;
}

/** What the gesture had read before the copy started. */
export interface AccountDuplicateStart {
  readonly session: Pick<AuthSession, 'userId'>;
  /** The account signed in when the gesture started. */
  readonly madeBy: string | null;
  /** The workspace's document when the copy started, if any. */
  readonly openDocument: ProjectDocument | undefined;
  /** False when the latest measurement change was not written first. */
  readonly measurementsFlushed: boolean;
}

export interface AccountDuplicateOptions {
  /** Records the source in the copy's `branchedFrom` with this reason. */
  branchReason?: string;
  /** The save state was opened by an encrypted recovery read. */
  recovered?: boolean;
  /** Told the sentence the status gives when measurements were not copied. */
  onMeasurementWarning?: (warning: string) => void;
  /** Told the sentence the status gives about the copy's images. */
  onPictureWarning?: (warning: string) => void;
}

/** Loaded on first use, as the workspace loads it. */
function loadSealedShelf() {
  return import('./sealedShelfState');
}

/**
 * What a failed create leaves to say. The account may have stored the copy
 * all the same: `held` are its sources this device keeps for a day. Being
 * asked to copy the `archived` ones does not show the account did: a copy
 * edited in another tab outlives the failure of its imports.
 */
function unconfirmedCopyMessage(
  name: string,
  held: readonly LocalOnlyImportSource[],
  archived: readonly ImportSourceCopyRef[] = []
): string {
  const asked = new Set(
    archived.map((ref) => `${ref.kind}:${ref.checksumSha256}`)
  );
  const onlyHere = held.some(({ kind, checksumSha256 }) => {
    const archiveKind = kind === 'step-source' ? 'step-import' : kind;
    return !asked.has(`${archiveKind}:${checksumSha256}`);
  });
  return onlyHere
    ? `Your account may still have stored “${name}”. If it is among your projects, open and save it within a day: some of its files are only on this device.`
    : `Your account may still have stored “${name}” without its imported files. If it is among your projects, open and save it on this device within a day to upload any that are missing.`;
}

/**
 * Copies `project` (or branches `saveState`) through the account and
 * resolves the copy's id. Rejects with the account's `ApiError` (a 404 or
 * 401 means the device must make the copy) or any other failure.
 */
export async function duplicateInAccount(
  host: AccountDuplicateHost,
  { session, madeBy, openDocument, measurementsFlushed }: AccountDuplicateStart,
  project: Pick<ProjectSummary, 'projectId' | 'name' | 'organization'>,
  saveState: ProjectCheckpoint | undefined,
  options: AccountDuplicateOptions
): Promise<string> {
  const { buildCloudProjectCopy, publishCopyPictures } =
    await import('./cloudProjectCopy');
  const request = await buildCloudProjectCopy(
    {
      projectId: project.projectId,
      projectName: project.name,
      ...(saveState
        ? {
            saveState: {
              revisionId: saveState.revisionId,
              reason: saveState.reason
            }
          }
        : options.branchReason
          ? { branchReason: options.branchReason }
          : {})
    },
    session.userId,
    host.projectNames,
    options.recovered && saveState
      ? {
          // The recovery read checks the save state against the
          // head this browser already trusts; reading the current
          // head first would move the source's pin, so the open
          // document stands in for it.
          loadProject: async (projectId: string) =>
            openDocument?.projectId === projectId
              ? openDocument
              : api.loadProject(projectId),
          loadRevision: api.recoverRevision
        }
      : api,
    (document) => host.sources.cachePictures(document),
    (copy) => host.sources.cacheLocalOnly(copy)
  );
  if (!request) {
    // The account no longer stores that save state; this device may.
    throw new ApiError(404, 'That save state is no longer stored.');
  }
  const { archiveArtifact: archiveArtifactBody } =
    await import('./archiveArtifact');
  // Once sent, the account may store the copy and this device still fail:
  // the answer can be lost, or the version pin not written. Nothing here
  // tells that from a refusal, so the files here that the copy names by a
  // device-local id stay held until an answer names the account's own.
  const held: LocalOnlyImportSource[] = [];
  for (const source of request.document
    ? listLocalOnlyImportSources(request.document)
    : []) {
    if (await hasSourceBlob(source.checksumSha256).catch(() => true))
      held.push(source);
  }
  host.sources.expectSave(held.map((source) => source.checksumSha256));
  const response = await api
    .duplicateProject(project.projectId, request)
    .catch((error: unknown) => {
      const deviceCopies =
        error instanceof ApiError &&
        (error.status === 404 || error.status === 401);
      if (held.length === 0 || deviceCopies) throw error;
      throw new Error(
        `${errorMessage(error, 'Could not duplicate the project.')} ${unconfirmedCopyMessage(request.document!.name, held, request.importSources)}`,
        { cause: error }
      );
    });
  // Reference images arrive under device-local ids (the account
  // copies import sources only): upload them into the copy now, so
  // no other device opens it without its pictures.
  const pictures = await publishCopyPictures(
    response.document,
    response.project.documentVersion ?? response.document.version,
    {
      loadSourceBytes: loadSourceBlob,
      archive: (input) =>
        archiveArtifactBody(api, response.document.projectId, input),
      save: (document, expectedVersion) =>
        api.saveProjectDocument({
          projectId: document.projectId,
          expectedVersion,
          document
        })
    }
  ).catch(() => null);
  const copied = pictures?.document ?? response.document;
  // The answer names each import the account archived by its own id.
  const onlyHere = listLocalOnlyImportSources(copied);
  host.sources.expectSave(onlyHere.map((source) => source.checksumSha256));
  const pictureWarning = pictures
    ? sourceUploadMessage(pictures.result)
    : 'Its images are still on this device only; open the copy and save it to upload them.';
  const localSource = await loadLocalProject(project.projectId).catch(
    () => null
  );
  let localCopy = restoreDuplicateDerivedProjection(copied, localSource);
  if (localCopy === copied) {
    // This device may not have the exact source revision cached. The
    // kernel stays in the browser, so rebuild the copy here rather
    // than asking cloud persistence to store a derived projection.
    const derived = await host.syncOnce(copied).catch(() => null);
    if (derived) {
      localCopy = { ...copied, derived };
    }
  }
  // Kept on the device too, so the copy opens offline exactly like the
  // original it was made from.
  const keptHere = await saveLocalProject(localCopy).then(
    () => true,
    () => false
  );
  if (keptHere) host.sources.saved(localCopy);
  const saveWarning =
    !keptHere && onlyHere.length > 0
      ? 'This device could not save the copy, and some of its files are only here; open the copy and save it within a day to upload them.'
      : null;
  // A branch starts from a save state; the readings were kept on the
  // head, so only a plain copy of the head carries them.
  const measurementWarning = saveState
    ? null
    : await host.copyDuplicateMeasurements(
        project.projectId,
        localCopy.projectId,
        { toAccount: true, flushed: measurementsFlushed }
      );
  if (measurementWarning) options.onMeasurementWarning?.(measurementWarning);
  if (pictureWarning) options.onPictureWarning?.(pictureWarning);
  // With the save states it lists, where this device holds them: the
  // account stores only the copy's own (F018). An encrypted copy
  // keeps the source's blob ids, which a re-homed save state would not.
  if (!isEncryptedProject(project.projectId)) {
    await host.copyDuplicateSaveStates(project.projectId, localCopy);
  }
  // A sealed shelf keeps the copy beside its source on this device
  // (and in the sealed record); the account row holds the default.
  const shelf =
    response.project.organization && session
      ? await loadSealedShelf().catch(() => null)
      : null;
  const copyOrganization =
    response.project.organization && shelf?.isShelfSealed(session.userId)
      ? {
          ...response.project.organization,
          sortOrder: projectOrganization(project).sortOrder
        }
      : response.project.organization;
  if (copyOrganization) {
    await saveLocalProjectOrganization(
      response.project.projectId,
      copyOrganization
    ).catch(() => undefined);
    if (session && shelf && copyOrganization !== response.project.organization)
      shelf.journalShelfEdit(
        session.userId,
        response.project.projectId,
        DEFAULT_PROJECT_ORGANIZATION,
        copyOrganization
      );
  }
  await host.seedCopyThumbnail(localSource ?? localCopy, localCopy);
  // Measured on what the account now holds: uploading the copy's
  // images saves a version after the one the response describes, and
  // an encrypted account's response carries no size at all.
  const copyRow = withSavedVersion(
    copyOrganization
      ? { ...response.project, organization: copyOrganization }
      : response.project,
    copied
  );
  host.landProjectCopy(copyRow, madeBy, true);
  host.setStatus(
    [
      saveState
        ? `Branched ${project.name} from “${saveState.reason}” as ${response.project.name}.`
        : `Duplicated ${project.name} as ${response.project.name}.`,
      ...(pictureWarning ? [pictureWarning] : []),
      ...(saveWarning ? [saveWarning] : []),
      ...(measurementWarning ? [measurementWarning] : [])
    ].join(' ')
  );
  return response.project.projectId;
}
