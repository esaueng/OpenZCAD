import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  type AuthSession,
  type CollaborationMember,
  type ProjectAccessRole,
  type ProjectDocument,
  type ProjectEditLease
} from '@openzcad/shared';
import {
  clearUnresolvedConflict,
  readUnresolvedConflict,
  type ProjectConflict
} from './conflictRecovery';
import { cloudFunctionsAreEnabled } from './cloudMode';
import { listLocalOnlyImportSources } from './importArchival';
import { projectPreservesLocalWork } from './localProjectStore';
import {
  preserveFailedCheckpoint,
  type CheckpointOptions
} from './collaborationCheckpointFallback';
import {
  abortableCheckpoint,
  startCheckpointDeadline,
  collaborationClientId as clientId,
  collaborationDocument,
  reconcileCheckpointFlush
} from './collaborationProtocol';
export { parseServerMessage } from './collaborationProtocol';
import type { RoomSessionContext } from './collaborationRoom';
import {
  loadRoomSession,
  loadedRoomSession,
  type RoomSessionModule
} from './collaborationRoomLoader';
import type { EncryptedRoomCodec } from './e2ee/encryptedRoomCodec';
import { subscribeEncryptionState } from './e2ee/encryptionStateEvents';
import { isOffline } from './staleChunk';

export type CollaborationStatus =
  | 'connecting'
  | 'live'
  | 'offline'
  | 'conflict'
  | 'oversize'
  /** The room refused this document outright; local edits are unaffected. */
  | 'rejected'
  | 'read-only'
  | 'lease-denied'
  | 'update-required';

interface CollaborationOptions {
  enabled: boolean;
  document: ProjectDocument | null;
  session: AuthSession | null;
  /**
   * `adopted` marks an explicit user decision ("Use room version") rather than
   * an unsolicited broadcast — the handler must apply it even when the room
   * document's version is not ahead of the local one.
   *
   * `accountVersion` is set when the document is not yet the account's: a
   * local three-way merge the room has not acknowledged. It names the head
   * the account holds (the room's latest), which an encrypted room's account
   * baseline stays on until `onAccountVersion` reports the merge accepted.
   */
  onRemoteDocument(
    document: ProjectDocument,
    context?: { adopted?: boolean; accountVersion?: number }
  ): void;
  onConflict(document: ProjectDocument): void;
  /**
   * The project is end-to-end encrypted (ADR-024 slice 4-9): the room
   * relays envelopes, sealed and opened by `e2ee/encryptedRoomCodec.ts`,
   * and every version it accepts is the account's version too.
   */
  encrypted?: boolean;
  /** An encrypted room stored this browser's version in the account. */
  onAccountVersion?(projectId: string, version: number): void;
}

export interface CollaborationClientState {
  status: CollaborationStatus;
  failureReason?: string | null;
  /** Rejoin a failed room using its current head and a fresh edit lease. */
  retryConnection(): void;
  /**
   * Starts the room again while it is still connecting or waiting for its
   * edit lease (the live-session notice's Retry, design review I10). Does
   * nothing during a conflict, which the user resolves first.
   */
  reconnect(): void;
  members: CollaborationMember[];
  role: ProjectAccessRole | null;
  /** The lease held by this browser client, never another member's lease. */
  lease: ProjectEditLease | null;
  roomVersion: number | null;
  conflict: ProjectConflict | null;
  useRemoteVersion(expectedRemoteVersion: number): boolean;
  keepLocalVersion(expectedRemoteVersion: number): Promise<void>;
  saveCheckpoint(
    snapshot: ProjectDocument,
    reason: string,
    options: CheckpointOptions
  ): Promise<ProjectDocument>;
}

const ROOM_CHANGED_MESSAGE = 'The room changed.';
/**
 * The room's close code when a plaintext project begins moving to
 * encrypted storage (`acceptInternalMigration`, cloudflare-adapters).
 */
export const ROOM_MIGRATING_CLOSE_CODE = 4003;
/**
 * Shown when the room ended the connection because the session it was
 * opened under ended (signed out elsewhere, expired, token revoked) and
 * renewing it was refused. The room is then not retried on its own: a new
 * connection would only be refused.
 */
export const ROOM_SESSION_ENDED_MESSAGE =
  'Your session ended. Sign in again to keep collaborating.';

export function useCollaboration({
  enabled,
  document,
  session,
  onRemoteDocument,
  onConflict,
  encrypted = false,
  onAccountVersion
}: CollaborationOptions): CollaborationClientState {
  // The status is stamped with the project it describes. The connect effect
  // runs after the workspace has painted, so a bare status would show the
  // previous project's (or the launcher's) "Offline" for the opening frame
  // and flip to "Connecting" one commit later; deriving the first frame here
  // keeps the chip from announcing a state the room was never in.
  const [statusEntry, setStatusEntry] = useState<{
    projectId: string | null;
    wanted: boolean;
    status: CollaborationStatus;
    reason?: string | null;
  }>({ projectId: null, wanted: false, status: 'offline' });
  const [members, setMembers] = useState<CollaborationMember[]>([]);
  const [role, setRole] = useState<ProjectAccessRole | null>(null);
  const [lease, setLease] = useState<ProjectEditLease | null>(null);
  const [roomVersion, setRoomVersion] = useState<number | null>(null);
  const [conflict, setConflict] = useState<ProjectConflict | null>(null);
  const [encryptionView, setEncryptionView] = useState(0);
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const documentRef = useRef(document);
  const remoteHandlerRef = useRef(onRemoteDocument);
  const conflictHandlerRef = useRef(onConflict);
  const lastSentVersionRef = useRef<number | null>(null);
  const serverVersionRef = useRef<number | null>(null);
  /**
   * The room version this client's document actually descends from — the merge
   * base, which is not the same thing as the newest room version this client
   * has *seen*. An editor that is shown a broadcast it refuses to adopt (its
   * own unsent work would be lost) still learns that version exists; submitting
   * against it claims an ancestry the document does not have, and the room then
   * accepts it on version ordering alone and drops whatever was committed in
   * between. Advanced only where the local document genuinely becomes, or is
   * confirmed as, that version.
   */
  const baseVersionRef = useRef<number | null>(null);
  const baseIdentityRef = useRef<{
    projectId: string;
    userId: string;
    encrypted: boolean;
  } | null>(null);
  const roleRef = useRef<ProjectAccessRole | null>(null);
  const leaseIdRef = useRef<string | null>(null);
  const leaseRef = useRef<ProjectEditLease | null>(null);
  const conflictRef = useRef<ProjectConflict | null>(null);
  const unconfirmedLeaseWorkRef = useRef(false);
  const keepMinePendingRef = useRef(false);
  // A project can be left and reopened, or rejoined by another account. Its
  // ID alone cannot identify the room that owns an asynchronous confirmation.
  const roomEpochRef = useRef(0);
  const keepMineAckRef = useRef<{
    document: ProjectDocument;
    timer: number;
    resolve(): void;
    reject(error: Error): void;
  } | null>(null);
  const sendCurrentDocumentRef = useRef<
    ((document?: ProjectDocument) => void) | null
  >(null);
  const checkpointRef = useRef<AbortController | null>(null);
  const checkpointEchoRef = useRef<
    ((document: ProjectDocument) => void) | null
  >(null);
  const checkpointAckRef = useRef<{
    submitted: ProjectDocument;
    accept(document: ProjectDocument, version?: number): ProjectDocument | null;
  } | null>(null);
  const checkpointDrainRef = useRef<{
    resolve(): void;
    reject(error: Error): void;
  } | null>(null);
  const drainDocumentRef = useRef<
    ((signal: AbortSignal) => Promise<ProjectDocument | null>) | null
  >(null);
  const accountVersionRef = useRef(onAccountVersion);
  /** The encrypted room's codec while one is connected (slice 4-9). */
  const codecRef = useRef<Promise<EncryptedRoomCodec> | null>(null);
  documentRef.current = document;
  remoteHandlerRef.current = onRemoteDocument;
  conflictHandlerRef.current = onConflict;
  accountVersionRef.current = onAccountVersion;

  const projectId = document?.projectId ?? null;
  const userId = session?.userId ?? null;
  const displayName = session?.displayName ?? null;
  useEffect(() => {
    if (!enabled || !encrypted || !userId) return;
    // A connected codec captures the page's key view too. Reconnect with
    // fresh clients after settings rechecks/rotation, keeping documentRef.
    return subscribeEncryptionState(userId, () =>
      setEncryptionView((version) => version + 1)
    );
  }, [enabled, encrypted, userId]);
  // Invalidate the committed room identity before passive socket cleanup.
  // A pending HTTP continuation must not act for the previous account or
  // enabled state while the old socket is still referenced.
  useLayoutEffect(() => {
    roomEpochRef.current += 1;
    checkpointRef.current?.abort(new Error(ROOM_CHANGED_MESSAGE));
    return () => {
      roomEpochRef.current += 1;
      checkpointRef.current?.abort(new Error(ROOM_CHANGED_MESSAGE));
    };
  }, [displayName, enabled, encrypted, encryptionView, projectId, userId]);
  useLayoutEffect(() => {
    unconfirmedLeaseWorkRef.current = false;
  }, [projectId, userId]);
  const roomWanted = Boolean(enabled && projectId && userId && displayName);
  const stampRef = useRef({ projectId, wanted: roomWanted });
  stampRef.current = { projectId, wanted: roomWanted };
  const setStatus = useCallback(
    (next: CollaborationStatus, reason: string | null = null) => {
      setStatusEntry({ ...stampRef.current, status: next, reason });
    },
    []
  );
  const status: CollaborationStatus =
    roomWanted && (statusEntry.projectId !== projectId || !statusEntry.wanted)
      ? 'connecting'
      : statusEntry.status;

  const restartConnection = useCallback(() => {
    // Fence asynchronous sends and replies before passive socket cleanup.
    roomEpochRef.current += 1;
    setStatus('connecting');
    setConnectionGeneration((generation) => generation + 1);
  }, [setStatus]);

  const retryConnection = useCallback(() => {
    if (
      !roomWanted ||
      conflictRef.current ||
      (projectId && readUnresolvedConflict(projectId, 'room')) ||
      (status !== 'offline' && status !== 'rejected')
    )
      return;
    restartConnection();
  }, [roomWanted, projectId, status, restartConnection]);

  const reconnect = useCallback(() => {
    if (
      !roomWanted ||
      conflictRef.current ||
      (projectId && readUnresolvedConflict(projectId, 'room'))
    )
      return;
    restartConnection();
  }, [roomWanted, projectId, restartConnection]);

  const settleKeepMine = useCallback((error?: Error) => {
    const pending = keepMineAckRef.current;
    keepMineAckRef.current = null;
    keepMinePendingRef.current = false;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve();
  }, []);

  const settleCheckpointDrain = useCallback((error?: Error) => {
    const pending = checkpointDrainRef.current;
    checkpointDrainRef.current = null;
    if (error) pending?.reject(error);
    else pending?.resolve();
  }, []);

  const reconcileMatchingRoomDocument = useCallback(
    (remote: ProjectDocument): boolean => {
      const local = documentRef.current;
      if (
        !local ||
        local.projectId !== remote.projectId ||
        remote.schemaVersion > PROJECT_DOCUMENT_SCHEMA_VERSION ||
        !projectPreservesLocalWork(local, remote)
      ) {
        return false;
      }
      // Matching geometry alone is insufficient: distinct checkpoints/history
      // are user work too. The remote must retain every local history entry.
      unconfirmedLeaseWorkRef.current = false;
      clearUnresolvedConflict(local.projectId, 'room');
      conflictRef.current = null;
      setConflict(null);
      settleKeepMine();
      lastSentVersionRef.current = remote.version;
      baseVersionRef.current = remote.version;
      serverVersionRef.current = remote.version;
      setRoomVersion(remote.version);
      documentRef.current = remote;
      remoteHandlerRef.current(remote, { adopted: true });
      setStatus(
        roleRef.current === 'viewer'
          ? 'read-only'
          : leaseRef.current
            ? 'live'
            : 'lease-denied'
      );
      return true;
    },
    [setStatus, settleKeepMine]
  );

  useEffect(() => {
    roomEpochRef.current += 1;
    const previousBase =
      baseIdentityRef.current?.projectId === projectId &&
      baseIdentityRef.current.userId === userId &&
      baseIdentityRef.current.encrypted === encrypted
        ? baseVersionRef.current
        : null;
    baseIdentityRef.current =
      enabled && projectId && userId ? { projectId, userId, encrypted } : null;
    if (!enabled || !projectId || !userId || !displayName) {
      setStatus('offline');
      setMembers([]);
      setRole(null);
      setLease(null);
      setRoomVersion(null);
      conflictRef.current = null;
      setConflict(null);
      return;
    }
    conflictRef.current = null;
    setConflict(null);
    roleRef.current = null;
    setRole(null);
    leaseIdRef.current = null;
    leaseRef.current = null;
    setLease(null);
    serverVersionRef.current = null;
    baseVersionRef.current = null;
    setRoomVersion(null);
    keepMinePendingRef.current = false;
    let disposed = false;
    const roomEpoch = roomEpochRef.current;
    const isCurrentRoom = () => !disposed && roomEpochRef.current === roomEpoch;
    // An encrypted project's room speaks envelopes: frames go through the
    // codec, in order, and nothing is decrypted on the main thread.
    const codecLoad: Promise<EncryptedRoomCodec> | null = encrypted
      ? import('./e2ee/encryptedRoomCodec').then(({ loadEncryptedRoomCodec }) =>
          loadEncryptedRoomCodec(projectId)
        )
      : null;
    // Set once the codec fails: a later retry of the session's download
    // must not turn that room's "offline" back into "connecting".
    let codecFailed = false;
    codecLoad?.catch((error: unknown) => {
      codecFailed = true;
      // Locked keys or a device that only reads: the room stays unused and
      // the account's own paths report why.
      console.error(
        `Encrypted collaboration unavailable: ${error instanceof Error ? error.message : String(error)}`
      );
      if (isCurrentRoom()) setStatus('offline');
    });
    codecRef.current = codecLoad;
    // The session's drain while it has neither a pending nor an acknowledged
    // edit, which is its state until it starts and replaces this.
    drainDocumentRef.current = (signal) => {
      signal.throwIfAborted();
      return Promise.resolve(null);
    };
    const id = clientId();
    // The room session (`collaborationRoom.ts`) loads when a room is first
    // joined (#2861). Everything above runs synchronously as before; once
    // the module is loaded, so does the session's start.
    const session: RoomSessionContext = {
      projectId,
      displayName,
      encrypted,
      previousBase,
      codecLoad,
      id,
      isCurrentRoom,
      socketRef,
      documentRef,
      remoteHandlerRef,
      conflictHandlerRef,
      accountVersionRef,
      lastSentVersionRef,
      serverVersionRef,
      baseVersionRef,
      roleRef,
      leaseIdRef,
      leaseRef,
      conflictRef,
      unconfirmedLeaseWorkRef,
      keepMinePendingRef,
      keepMineAckRef,
      sendCurrentDocumentRef,
      checkpointRef,
      checkpointEchoRef,
      checkpointAckRef,
      checkpointDrainRef,
      drainDocumentRef,
      setStatus,
      setMembers,
      setRole,
      setLease,
      setRoomVersion,
      setConflict,
      settleKeepMine,
      settleCheckpointDrain,
      reconcileMatchingRoomDocument,
      restartConnection
    };
    let stopSession: (() => void) | undefined;
    let loadRetryTimer: number | undefined;
    let loadAttempt = 0;
    const start = ({ startRoomSession }: RoomSessionModule) => {
      stopSession = startRoomSession(session);
    };
    const load = () => {
      // Offline, nothing is fetched: the room could not be reached anyway,
      // and a failed download can stay in the browser's module cache.
      void (
        isOffline()
          ? Promise.reject(new Error('The room is offline.'))
          : loadRoomSession()
      ).then(
        (module) => {
          if (isCurrentRoom()) start(module);
        },
        () => {
          // An unreachable room, retried as a socket is: a chunk a deploy
          // removed is reported by the stale-chunk watch, and each retry
          // asks for it afresh (`collaborationRoomLoader.ts`).
          if (!isCurrentRoom()) return;
          setStatus('offline');
          loadAttempt += 1;
          loadRetryTimer = window.setTimeout(
            () => {
              loadRetryTimer = undefined;
              if (!isCurrentRoom()) return;
              if (!codecFailed) setStatus('connecting');
              load();
            },
            Math.min(10_000, 750 * 2 ** loadAttempt)
          );
        }
      );
    };
    // The first step of the session's `connect()`, taken here so the status
    // is right while the session loads and a codec failure meanwhile stands.
    setStatus('connecting');
    const loaded = loadedRoomSession();
    if (loaded) start(loaded);
    else load();
    return () => {
      disposed = true;
      roomEpochRef.current += 1;
      settleKeepMine(new Error(ROOM_CHANGED_MESSAGE));
      settleCheckpointDrain(new Error(ROOM_CHANGED_MESSAGE));
      drainDocumentRef.current = null;
      if (codecRef.current === codecLoad) codecRef.current = null;
      sendCurrentDocumentRef.current = null;
      if (loadRetryTimer !== undefined) window.clearTimeout(loadRetryTimer);
      // The session's reconnect, lease-retry and lease-renewal timers.
      stopSession?.();
      if (
        cloudFunctionsAreEnabled() &&
        socketRef.current?.readyState === WebSocket.OPEN &&
        leaseIdRef.current
      ) {
        socketRef.current.send(
          JSON.stringify({
            type: 'lease-release',
            clientId: id,
            leaseId: leaseIdRef.current
          })
        );
      }
      socketRef.current?.close(1000, 'Project changed.');
      socketRef.current = null;
      leaseIdRef.current = null;
      leaseRef.current = null;
      roleRef.current = null;
      setLease(null);
      setRole(null);
      setMembers([]);
    };
  }, [
    connectionGeneration,
    restartConnection,
    displayName,
    enabled,
    encrypted,
    encryptionView,
    projectId,
    userId,
    reconcileMatchingRoomDocument,
    settleCheckpointDrain,
    setStatus,
    settleKeepMine
  ]);

  useEffect(() => {
    if (
      !enabled ||
      !document ||
      conflictRef.current ||
      readUnresolvedConflict(document.projectId, 'room') ||
      lastSentVersionRef.current === document.version
    ) {
      return;
    }
    const timeout = window.setTimeout(() => {
      sendCurrentDocumentRef.current?.();
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [
    document?.projectId,
    document?.version,
    enabled,
    reconcileMatchingRoomDocument
  ]);

  const useRemoteVersion = useCallback(
    (expectedRemoteVersion: number): boolean => {
      const pending = conflictRef.current;
      if (
        !pending ||
        pending.projectId !== projectId ||
        pending.expectedRemoteVersion !== expectedRemoteVersion ||
        serverVersionRef.current !== expectedRemoteVersion
      ) {
        return false;
      }
      const roomDocument = structuredClone(pending.remoteDocument);
      clearUnresolvedConflict(pending.projectId, 'room');
      conflictRef.current = null;
      setConflict(null);
      keepMinePendingRef.current = false;
      lastSentVersionRef.current = roomDocument.version;
      baseVersionRef.current = roomDocument.version;
      documentRef.current = roomDocument;
      remoteHandlerRef.current(roomDocument, { adopted: true });
      setStatus(roleRef.current === 'viewer' ? 'read-only' : 'live');
      return true;
    },
    [projectId, setStatus]
  );

  const keepLocalVersion = useCallback(
    (expectedRemoteVersion: number): Promise<void> => {
      const snapshot = {
        pending: conflictRef.current,
        activeLease: leaseRef.current,
        socket: socketRef.current,
        current: documentRef.current,
        roomEpoch: roomEpochRef.current
      };
      return import('./keepLocalRoomVersion').then(({ keepLocalRoomVersion }) =>
        keepLocalRoomVersion(expectedRemoteVersion, {
          projectId,
          snapshot,
          roomEpochRef,
          socketRef,
          documentRef,
          roleRef,
          leaseIdRef,
          serverVersionRef,
          baseVersionRef,
          lastSentVersionRef,
          keepMinePendingRef,
          keepMineAckRef,
          conflictRef,
          conflictHandlerRef,
          remoteHandlerRef,
          setConflict,
          setRoomVersion,
          setStatus,
          settleKeepMine,
          reconcileMatchingRoomDocument,
          clientId,
          ...(codecRef.current
            ? { sealKept: sealKeptFrame(codecRef.current, clientId) }
            : {})
        })
      );
    },
    [projectId, reconcileMatchingRoomDocument, setStatus, settleKeepMine]
  );

  const saveCheckpoint = useCallback(
    (
      snapshot: ProjectDocument,
      reason: string,
      options: CheckpointOptions
    ): Promise<ProjectDocument> => {
      if (checkpointRef.current || keepMinePendingRef.current)
        return Promise.reject(new Error('Another room save is still pending.'));
      // An encrypted project is its owner's; named saves go to the account
      // (`encryptedProjectStore.saveRevision`), which the room then follows.
      if (codecRef.current)
        return Promise.reject(
          new Error('Encrypted projects save named versions to the account.')
        );
      if (roleRef.current === 'viewer' || conflictRef.current)
        return Promise.reject(
          new Error('This project cannot save a room revision.')
        );
      const controller = new AbortController();
      const epoch = roomEpochRef.current;
      const socket = socketRef.current;
      const captured = collaborationDocument(snapshot);
      // Copied sources need an ordinary ACK's trusted aliases before naming.
      // Plain models retain their direct HTTP save and buffered-edit merge.
      if (
        options.isCurrent() &&
        listLocalOnlyImportSources(captured).length > 0
      )
        sendCurrentDocumentRef.current?.(captured);
      // Reserve the outgoing barrier before the dynamic import or ACK drain.
      checkpointRef.current = controller;
      checkpointEchoRef.current = null;
      const isCurrent = () =>
        roomEpochRef.current === epoch &&
        socketRef.current === socket &&
        documentRef.current?.projectId === snapshot.projectId;
      // Keep this accepted drain ACK in the manager that owns the named save.
      // The ordinary remote-adoption path can replace it for source aliases.
      checkpointAckRef.current = {
        submitted: captured,
        accept: (acknowledged, version) => {
          if (!isCurrent() || !options.isCurrent()) return null;
          const current =
            version === undefined
              ? acknowledged
              : version === acknowledged.version
                ? reconcileCheckpointFlush(
                    captured,
                    options.readDocument(),
                    acknowledged
                  )
                : null;
          if (current) options.applyDocument(current);
          return current;
        }
      };
      // Loading the optional room action shares the save's deadline and room
      // cancellation. Its late resolution must not publish after local fallback.
      const timer = startCheckpointDeadline(controller);
      return abortableCheckpoint(
        import('./collaborationCheckpoint'),
        controller.signal
      )
        .then(
          ({ saveCollaborationCheckpoint }) =>
            saveCollaborationCheckpoint(captured, reason, options, {
              controller,
              isCurrent,
              drain: (signal) =>
                drainDocumentRef.current?.(signal) ??
                Promise.reject(new Error('The room is offline.')),
              lease: () =>
                roleRef.current === 'viewer' ? null : leaseRef.current,
              baseVersion: () => baseVersionRef.current,
              clientId: clientId(),
              observeEcho: (listener) => {
                if (checkpointRef.current === controller)
                  checkpointEchoRef.current = listener;
              },
              confirm: (saved, current) => {
                documentRef.current = current;
                lastSentVersionRef.current = saved.version;
                baseVersionRef.current = saved.version;
                serverVersionRef.current = saved.version;
                setRoomVersion(saved.version);
              }
            }),
          (error: unknown) =>
            preserveFailedCheckpoint(
              error,
              captured,
              reason,
              options,
              isCurrent
            )
        )
        .finally(() => {
          window.clearTimeout(timer);
          if (checkpointRef.current !== controller) return;
          checkpointRef.current = null;
          checkpointEchoRef.current = null;
          checkpointAckRef.current = null;
          if (isCurrent() && options.isCurrent())
            sendCurrentDocumentRef.current?.();
        });
    },
    []
  );

  return {
    status,
    retryConnection,
    reconnect,
    failureReason:
      statusEntry.projectId === projectId && status === 'rejected'
        ? (statusEntry.reason ?? null)
        : null,
    members,
    role,
    lease,
    roomVersion,
    conflict,
    useRemoteVersion,
    keepLocalVersion,
    saveCheckpoint
  };
}

/**
 * "Keep my version" in an encrypted room: the kept document, sealed on the
 * room version the user chose to replace, as an ordinary envelope submission.
 * The room orders it like any other; the acknowledgement echoes it back.
 */
function sealKeptFrame(
  codecLoad: Promise<EncryptedRoomCodec>,
  clientId: () => string
) {
  return async (
    kept: ProjectDocument,
    baseVersion: number,
    leaseId: string
  ): Promise<string> => {
    const codec = await codecLoad;
    const encoded = await codec.encode(kept, baseVersion, { echo: true });
    if (encoded.kind === 'same') {
      throw new Error('The room already holds this version.');
    }
    return JSON.stringify({
      type: 'e2ee-document',
      clientId: clientId(),
      version: encoded.submission,
      leaseId
    });
  };
}
