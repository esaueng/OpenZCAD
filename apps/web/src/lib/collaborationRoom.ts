import {
  COLLABORATION_SESSION_ENDED_CLOSE_CODE,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  type CollaborationMember,
  type CollaborationServerMessage,
  type ProjectAccessRole,
  type ProjectDocument,
  type ProjectEditLease
} from '@openzcad/shared';
import {
  assertStorableDocument,
  mergeCollaborationDocuments
} from '@openzcad/document-core';
import {
  clearUnresolvedConflict,
  conflictFromDocuments,
  readUnresolvedConflict,
  type ProjectConflict
} from './conflictRecovery';
import {
  NativeSignInRequiredError,
  desktopCollaborationUrl,
  desktopFetch,
  isDesktopApp
} from './desktopBridge';
import { isIosShell } from './nativeShell';
import {
  projectRequest,
  projectWriteBlocked,
  sendProjectFrame
} from './projectWriteGate';
import { noteProjectMigrating } from './migrationStatus';
import {
  chooseProjectDocument,
  projectPreservesLocalWork,
  projectsHaveSameCanonicalContent
} from './localProjectStore';
import {
  collaborationDocument,
  leaseRenewIntervalMs,
  parseServerMessage,
  rejectionStatus
} from './collaborationProtocol';
import type { EncryptedRoomCodec } from './e2ee/encryptedRoomCodec';
import { errorMessage } from './errors';
import {
  ROOM_MIGRATING_CLOSE_CODE,
  ROOM_SESSION_ENDED_MESSAGE,
  type CollaborationStatus
} from './useCollaboration';

/**
 * The room session engine of `useCollaboration` (#2861): the socket, its
 * reconnects, the edit lease and every frame the room sends or receives.
 * A room exists only for a signed-in project with collaboration on, and it
 * needs the network anyway, so this loads when a room is first joined
 * rather than in the entry chunk. The hook keeps everything a consumer can
 * reach while the session is loading — the room epoch, the encrypted codec,
 * the resets, the cleanup — and hands this module its refs and setters.
 *
 * Only `import()` and `import type` may name this module: a static import
 * would put it back in the entry chunk (`collaborationRoomLoad.test.tsx`).
 */

type Ref<T> = { current: T };

export interface RoomSessionContext {
  projectId: string;
  displayName: string;
  encrypted: boolean;
  /** The merge base this account/project had acknowledged before the effect. */
  previousBase: number | null;
  codecLoad: Promise<EncryptedRoomCodec> | null;
  /** `collaborationClientId()`, read once by the effect. */
  id: string;
  /** False once the effect that started this session is gone or superseded. */
  isCurrentRoom(): boolean;
  socketRef: Ref<WebSocket | null>;
  documentRef: Ref<ProjectDocument | null>;
  remoteHandlerRef: Ref<
    (
      document: ProjectDocument,
      context?: { adopted?: boolean; accountVersion?: number }
    ) => void
  >;
  conflictHandlerRef: Ref<(document: ProjectDocument) => void>;
  accountVersionRef: Ref<
    ((projectId: string, version: number) => void) | undefined
  >;
  lastSentVersionRef: Ref<number | null>;
  serverVersionRef: Ref<number | null>;
  baseVersionRef: Ref<number | null>;
  roleRef: Ref<ProjectAccessRole | null>;
  leaseIdRef: Ref<string | null>;
  leaseRef: Ref<ProjectEditLease | null>;
  conflictRef: Ref<ProjectConflict | null>;
  unconfirmedLeaseWorkRef: Ref<boolean>;
  keepMinePendingRef: Ref<boolean>;
  keepMineAckRef: Ref<{
    document: ProjectDocument;
    timer: number;
    resolve(): void;
    reject(error: Error): void;
  } | null>;
  sendCurrentDocumentRef: Ref<((document?: ProjectDocument) => void) | null>;
  checkpointRef: Ref<AbortController | null>;
  checkpointEchoRef: Ref<((document: ProjectDocument) => void) | null>;
  checkpointAckRef: Ref<{
    submitted: ProjectDocument;
    accept(document: ProjectDocument, version?: number): ProjectDocument | null;
  } | null>;
  checkpointDrainRef: Ref<{
    resolve(): void;
    reject(error: Error): void;
  } | null>;
  drainDocumentRef: Ref<
    ((signal: AbortSignal) => Promise<ProjectDocument | null>) | null
  >;
  setStatus(next: CollaborationStatus, reason?: string | null): void;
  setMembers(members: CollaborationMember[]): void;
  setRole(role: ProjectAccessRole | null): void;
  setLease(lease: ProjectEditLease | null): void;
  setRoomVersion(version: number | null): void;
  setConflict(conflict: ProjectConflict | null): void;
  settleKeepMine(error?: Error): void;
  settleCheckpointDrain(error?: Error): void;
  reconcileMatchingRoomDocument(remote: ProjectDocument): boolean;
  restartConnection(): void;
}

const MAX_MESSAGE_BYTES = 900_000;
/**
 * Browser merges in a row without an acknowledgement. Each conflict means the
 * room really moved, but a peer that keeps winning the race leaves this client
 * on the manual reconciliation it had before the room stopped merging.
 */
const MAX_CONFLICT_MERGES = 3;
/** Resubmissions after the group moved to a newer key epoch, per edit. */
const MAX_EPOCH_RETRIES = 2;
/**
 * Lost-blob repairs before an encrypted edit is acknowledged (slice 5-6),
 * as an account save repairs once.
 */
const MAX_BLOB_RESTORES = 1;
/**
 * The wait before renewing a connection the room ended with
 * {@link COLLABORATION_SESSION_ENDED_CLOSE_CODE}. The native apps' access
 * tokens last 15 minutes and are refreshed on demand, so the room ends
 * their sockets routinely; the renewal fetches a fresh ticket (or, in a
 * browser, confirms the session cookie) before reconnecting.
 */
const SESSION_RENEW_DELAY_MS = 1_000;

/**
 * Starts the room session for the effect that captured `context`, opening
 * its socket at once. The caller has already reported `connecting`, set the
 * codec and checked that its room is still current. Returns the stop that
 * clears the session's timers; the caller's cleanup does the rest.
 */
export function startRoomSession(context: RoomSessionContext): () => void {
  const {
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
  } = context;
  let reconnectTimer: number | undefined;
  let leaseRetryTimer: number | undefined;
  let reconnectAttempt = 0;
  // One renewal per ended session: set when the room ends a socket's
  // session, cleared once a renewed connection is admitted (its state).
  let sessionRenewing = false;
  let pendingDocument: ProjectDocument | null = null;
  let acknowledgedDocument: ProjectDocument | null = null;
  let conflictMerges = 0;
  let epochRetries = 0;
  let blobRestores = 0;
  let inbound: Promise<void> = Promise.resolve();
  drainDocumentRef.current = (signal) => {
    signal.throwIfAborted();
    if (!pendingDocument) return Promise.resolve(acknowledgedDocument);
    return new Promise<void>((resolve, reject) => {
      const pending = { resolve, reject };
      checkpointDrainRef.current = pending;
      signal.addEventListener(
        'abort',
        () => {
          if (checkpointDrainRef.current === pending)
            settleCheckpointDrain(
              new Error('The room did not confirm the pending edit.')
            );
        },
        { once: true }
      );
    }).then(() => acknowledgedDocument);
  };
  // Renews the held lease at the cadence its room advertised (see
  // `leaseRenewIntervalMs`). Started by the first grant; restarted only
  // when a grant names a different cadence, so ordinary renewals keep its
  // phase: a renewal follows every grant within one interval.
  let leaseRenewTimer: number | undefined;
  let leaseRenewEveryMs = 0;
  const renewLease = () => {
    const socket = socketRef.current;
    const leaseId = leaseIdRef.current;
    if (isCurrentRoom() && socket?.readyState === WebSocket.OPEN && leaseId) {
      socket.send(
        JSON.stringify({
          type: 'lease-renew',
          clientId: id,
          leaseId
        })
      );
    }
  };
  const scheduleLeaseRenewal = (everyMs: number) => {
    if (leaseRenewTimer !== undefined && everyMs === leaseRenewEveryMs) return;
    if (leaseRenewTimer !== undefined) window.clearInterval(leaseRenewTimer);
    leaseRenewEveryMs = everyMs;
    leaseRenewTimer = window.setInterval(renewLease, everyMs);
  };

  const retainConflict = (
    roomDocument: ProjectDocument,
    force = false
  ): boolean => {
    const localDocument = documentRef.current;
    const marker = readUnresolvedConflict(projectId, 'room');
    if (!localDocument || (!force && !marker && !conflictRef.current)) {
      return false;
    }
    if (reconcileMatchingRoomDocument(roomDocument)) {
      return true;
    }
    let pending: ProjectConflict;
    try {
      pending = conflictFromDocuments(localDocument, roomDocument);
    } catch {
      // The local document changed projects before this frame arrived.
      return false;
    }
    conflictRef.current = pending;
    setConflict(pending);
    setStatus('conflict');
    conflictHandlerRef.current(roomDocument);
    return true;
  };

  // A collaborator on a newer app version may share a document whose schema
  // this client cannot faithfully edit. Refuse it rather than silently
  // stripping fields the normalizer does not know about.
  const rejectsNewerSchema = (incoming: ProjectDocument): boolean => {
    if ((incoming.schemaVersion ?? 0) <= PROJECT_DOCUMENT_SCHEMA_VERSION) {
      return false;
    }
    setStatus('update-required');
    return true;
  };

  const acknowledge = (
    message: Extract<CollaborationServerMessage, { type: 'ack' }>
  ) => {
    const submitted = keepMineAckRef.current?.document ?? pendingDocument;
    pendingDocument = null;
    conflictMerges = 0;
    const local = documentRef.current;
    serverVersionRef.current = message.version;
    setRoomVersion(message.version);
    const checkpoint = checkpointAckRef.current;
    // A debounce or lease grant may have published the clicked model before
    // saveCheckpoint cloned it. Match that exact persisted write, including
    // owner and version, rather than depending on the clone's object identity.
    const ownsFlush = Boolean(
      checkpoint &&
      submitted &&
      checkpoint.submitted.ownerUserId === submitted.ownerUserId &&
      checkpoint.submitted.version === submitted.version &&
      projectsHaveSameCanonicalContent(checkpoint.submitted, submitted)
    );
    const checkpointCurrent =
      checkpoint && ownsFlush && message.document
        ? checkpoint.accept(message.document, message.version)
        : null;
    if (ownsFlush && message.document && !checkpointCurrent) {
      retainConflict(message.document, true);
      settleCheckpointDrain(
        new Error('The room did not confirm the clicked edit.')
      );
      return;
    }
    // A merge acknowledges the submitted snapshot, not edits made while it
    // was in flight. Preserve those newer edits for explicit reconciliation.
    if (
      message.document &&
      local &&
      !checkpointCurrent &&
      !projectPreservesLocalWork(local, submitted ?? message.document)
    ) {
      retainConflict(message.document, true);
      settleKeepMine(
        new Error('Newer local edits still need reconciliation. Please retry.')
      );
      settleCheckpointDrain(
        new Error('Newer local edits need reconciliation.')
      );
      return;
    }
    lastSentVersionRef.current = message.version;
    baseVersionRef.current = message.version;
    if (message.document) acknowledgedDocument = message.document;
    epochRetries = 0;
    blobRestores = 0;
    // An encrypted room wrote this version to the account before it
    // acknowledged it (ADR-024 slice 4-9).
    if (codecLoad) accountVersionRef.current?.(projectId, message.version);
    settleCheckpointDrain();
    if (keepMinePendingRef.current) {
      settleKeepMine();
      clearUnresolvedConflict(projectId, 'room');
      conflictRef.current = null;
      setConflict(null);
    }
    if (conflictRef.current) return;
    if (checkpointCurrent && roleRef.current === 'viewer')
      setStatus('read-only');
    else if (
      !checkpointCurrent ||
      (leaseRef.current?.expiresAt ?? 0) > Date.now()
    )
      setStatus('live');
    if (message.document) {
      documentRef.current = checkpointCurrent ?? message.document;
      if (!checkpointCurrent) {
        if (checkpoint) checkpoint.accept(message.document);
        else remoteHandlerRef.current(message.document, { adopted: true });
      }
    }
    sendCurrentDocumentRef.current?.();
  };

  const sendDocument = (
    socket: WebSocket,
    type: 'hello' | 'document',
    current = documentRef.current,
    resubmit = false
  ): boolean => {
    if (!isCurrentRoom() || !current || current.projectId !== projectId) {
      return false;
    }
    const frame = (document: ProjectDocument | null) =>
      JSON.stringify({
        type,
        clientId: id,
        displayName,
        baseVersion: baseVersionRef.current,
        document: document && collaborationDocument(document),
        ...(leaseIdRef.current ? { leaseId: leaseIdRef.current } : {})
      });
    if (type === 'hello') {
      socket.send(frame(null));
      return true;
    }
    if (
      // A merged resubmission completes the edit a named save is draining.
      (checkpointRef.current && !(resubmit && checkpointDrainRef.current)) ||
      conflictRef.current ||
      readUnresolvedConflict(projectId, 'room') ||
      roleRef.current === 'viewer' ||
      // An unfinished switch to encryption, or a reset in another tab:
      // the edit stays on this device (`projectWriteGate.ts`).
      projectWriteBlocked(projectId, codecLoad ? 'encrypted' : 'plaintext') ||
      !leaseIdRef.current ||
      (leaseRef.current?.expiresAt ?? 0) <= Date.now() ||
      pendingDocument ||
      (lastSentVersionRef.current === current.version &&
        baseVersionRef.current === current.version)
    ) {
      return false;
    }
    // The room stores submissions without reading them (ADR-024 Phase 1),
    // so this browser refuses to publish a document other members could
    // not open. Local edits stay as they are. What goes out is the document
    // as the checks normalized it, the same form an account save uploads.
    let normalized: ProjectDocument;
    try {
      normalized = assertStorableDocument(current);
    } catch (error) {
      console.error(
        `Collaboration edit not sent: ${error instanceof Error ? error.message : String(error)}`
      );
      settleCheckpointDrain(
        new Error('This version cannot be shared with the room.')
      );
      setStatus(
        'rejected',
        errorMessage(error, 'This version cannot be shared with the room.')
      );
      return false;
    }
    if (codecLoad) {
      pendingDocument = current;
      lastSentVersionRef.current = current.version;
      void sendEncrypted(socket, normalized, current, baseVersionRef.current);
      return true;
    }
    const payload = frame(normalized);
    const sentBefore = lastSentVersionRef.current;
    pendingDocument = current;
    lastSentVersionRef.current = current.version;
    if (new TextEncoder().encode(payload).byteLength > MAX_MESSAGE_BYTES) {
      setStatus('oversize');
      void desktopFetch(
        `/api/projects/${encodeURIComponent(projectId)}/collaboration`,
        // Plaintext: refused at its send if the project is pinned as
        // encrypted meanwhile (`projectWriteGate.ts`).
        projectRequest(
          { projectId, payload: 'plaintext' },
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              clientId: id,
              baseVersion: baseVersionRef.current,
              document: collaborationDocument(normalized),
              leaseId: leaseIdRef.current
            })
          }
        )
      )
        .then(async (response) => {
          if (!isCurrentRoom() || socketRef.current !== socket) return;
          const message = parseServerMessage(await response.text(), projectId);
          if (!isCurrentRoom() || socketRef.current !== socket) return;
          settleHttpReply(socket, message, response.ok);
        })
        .catch((error: unknown) => {
          if (!isCurrentRoom() || socketRef.current !== socket) return;
          pendingDocument = null;
          settleCheckpointDrain(
            error instanceof Error
              ? error
              : new Error('The room could not confirm the pending edit.')
          );
          setStatus('offline');
        });
      return false;
    }
    try {
      // A plaintext frame of a project pinned as encrypted meanwhile is
      // refused here, at the send.
      sendProjectFrame({ projectId, payload: 'plaintext' }, socket, payload);
    } catch {
      // Refused by the write gate: the edit stays on this device.
      pendingDocument = null;
      lastSentVersionRef.current = sentBefore;
      return false;
    }
    lastSentVersionRef.current = current.version;
    return true;
  };

  /** The room's answer to a submission sent over HTTP. */
  const settleHttpReply = (
    socket: WebSocket,
    message: CollaborationServerMessage | null,
    ok: boolean
  ) => {
    if (!message) {
      pendingDocument = null;
      settleCheckpointDrain(
        new Error(
          'The room returned an unreadable response for the pending edit.'
        )
      );
      console.error('Collaboration returned an unreadable response.');
      return;
    }
    if (message.type === 'ack' && ok) {
      acknowledge(message);
      return;
    }
    if (
      message.type === 'conflict' &&
      (message.document.schemaVersion ?? 0) <=
        PROJECT_DOCUMENT_SCHEMA_VERSION &&
      mergeRoomConflict(socket, message)
    ) {
      return;
    }
    pendingDocument = null;
    settleCheckpointDrain(
      new Error(
        message.type === 'error'
          ? message.message
          : message.type === 'conflict'
            ? 'The pending edit conflicts with a newer room document.'
            : 'The room did not confirm the pending edit.'
      )
    );
    const rejected = rejectionStatus(message);
    if (rejected) {
      setStatus(rejected, message.type === 'error' ? message.message : null);
      return;
    }
    if (message.type === 'conflict') {
      serverVersionRef.current = message.document.version;
      setRoomVersion(message.document.version);
      retainConflict(message.document, true);
    }
  };

  /**
   * Seals and sends `normalized` to an encrypted room (ADR-024 slice 4-9),
   * on the room version `baseVersion` it descends from. The hook's own
   * bookkeeping (`pendingDocument`) was set before sealing began.
   */
  const sendEncrypted = async (
    socket: WebSocket,
    normalized: ProjectDocument,
    submitted: ProjectDocument,
    baseVersion: number | null
  ) => {
    const leaseId = leaseIdRef.current;
    const stillPending = () =>
      isCurrentRoom() &&
      socketRef.current === socket &&
      pendingDocument === submitted;
    try {
      const codec = await codecLoad!;
      const encoded = await codec.encode(normalized, baseVersion);
      if (!stillPending()) return;
      if (encoded.kind === 'same') {
        acknowledge({ type: 'ack', version: encoded.version });
        return;
      }
      const body = {
        clientId: id,
        version: encoded.submission,
        ...(leaseId ? { leaseId } : {})
      };
      const payload = JSON.stringify({ type: 'e2ee-document', ...body });
      if (new TextEncoder().encode(payload).byteLength <= MAX_MESSAGE_BYTES) {
        // Asked again here, after sealing: a reset or an unfinished
        // switch noted meanwhile sends nothing (the catch reports it).
        if (socket.readyState === WebSocket.OPEN) {
          sendProjectFrame(
            { projectId, payload: 'encrypted' },
            socket,
            payload
          );
        }
        return;
      }
      // Too large for a frame: the same submission over HTTP. A refusal
      // there (too large for the room too) reports `oversize`, and the
      // account's autosave takes the version instead.
      const response = await desktopFetch(
        `/api/projects/${encodeURIComponent(projectId)}/collaboration`,
        projectRequest(
          { projectId, payload: 'encrypted' },
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
          }
        )
      );
      const decoded = await codec.decode(await response.text());
      if (!stillPending()) return;
      settleHttpReply(socket, decoded.message, response.ok);
    } catch (error) {
      if (!stillPending()) return;
      console.error(
        `Encrypted collaboration edit not sent: ${error instanceof Error ? error.message : String(error)}`
      );
      pendingDocument = null;
      lastSentVersionRef.current = null;
      settleCheckpointDrain(
        new Error('This version cannot be shared with the room.')
      );
      if ((error as { readOnly?: unknown } | null)?.readOnly === true) {
        // This account's own MLS role no longer lets it write (slice
        // 5-6): read-only, as when the room says the role changed.
        leaseIdRef.current = null;
        leaseRef.current = null;
        setLease(null);
        roleRef.current = 'viewer';
        setRole('viewer');
        setStatus('read-only');
        return;
      }
      setStatus(
        'rejected',
        errorMessage(error, 'This version cannot be shared with the room.')
      );
    }
  };

  /**
   * The room orders versions but never merges them (ADR-024 Phase 1). A
   * stale submission comes back as a conflict carrying its base, and this
   * browser merges the room's latest document with its current one — edits
   * made while the submission was in flight included — then resubmits the
   * result on the latest version. False leaves the conflict to the caller.
   */
  function mergeRoomConflict(
    socket: WebSocket,
    message: Extract<CollaborationServerMessage, { type: 'conflict' }>
  ): boolean {
    const { base, document: latest } = message;
    const local = documentRef.current;
    if (
      !base ||
      !local ||
      local.projectId !== projectId ||
      base.version !== baseVersionRef.current ||
      conflictMerges >= MAX_CONFLICT_MERGES ||
      keepMinePendingRef.current ||
      conflictRef.current ||
      readUnresolvedConflict(projectId, 'room') ||
      roleRef.current === 'viewer' ||
      projectWriteBlocked(projectId, codecLoad ? 'encrypted' : 'plaintext') ||
      (checkpointRef.current && !checkpointDrainRef.current)
    ) {
      return false;
    }
    const merged = mergeCollaborationDocuments(base, latest, local);
    if (!merged) return false;
    conflictMerges += 1;
    pendingDocument = null;
    serverVersionRef.current = latest.version;
    setRoomVersion(latest.version);
    baseVersionRef.current = latest.version;
    documentRef.current = merged;
    // In an encrypted room this is not the account's until the room
    // acknowledges it: the account still holds `latest`.
    remoteHandlerRef.current(merged, {
      adopted: true,
      ...(codecLoad ? { accountVersion: latest.version } : {})
    });
    sendDocument(socket, 'document', merged, true);
    // Refused (say the lease lapsed): the merged document stays local on the
    // latest base and goes out with the next ordinary publication.
    if ((pendingDocument as ProjectDocument | null) !== merged) {
      settleCheckpointDrain(
        new Error('The room did not confirm the pending edit.')
      );
    }
    return true;
  }

  sendCurrentDocumentRef.current = (current) => {
    const socket = socketRef.current;
    if (isCurrentRoom() && socket?.readyState === WebSocket.OPEN) {
      sendDocument(socket, 'document', current);
    }
  };

  const scheduleReconnect = () => {
    if (!isCurrentRoom()) {
      return;
    }
    setStatus('offline');
    reconnectAttempt += 1;
    if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
    // While a session the room ended is unresolved, every retry renews it
    // (a browser re-checks its session before any upgrade) until it is
    // admitted again or refused for authentication.
    reconnectTimer = window.setTimeout(
      sessionRenewing ? renewSession : connect,
      Math.min(10_000, 750 * 2 ** reconnectAttempt)
    );
  };

  const connectToUrl = (url: string | URL) => {
    if (!isCurrentRoom()) {
      return;
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      scheduleReconnect();
      return;
    }
    socketRef.current = socket;
    socket.addEventListener('open', () => {
      if (!isCurrentRoom() || socketRef.current !== socket) return;
      reconnectAttempt = 0;
      pendingDocument = null;
      conflictMerges = 0;
      lastSentVersionRef.current = null;
      leaseIdRef.current = null;
      leaseRef.current = null;
      setLease(null);
      roleRef.current = null;
      setRole(null);
      sendDocument(socket, 'hello');
    });
    socket.addEventListener('message', (event) => {
      if (
        !isCurrentRoom() ||
        socketRef.current !== socket ||
        typeof event.data !== 'string'
      ) {
        return;
      }
      if (codecLoad) {
        const raw = event.data;
        // Opening a version takes a moment; frames still apply in order.
        inbound = inbound
          .then(async () => {
            if (!isCurrentRoom() || socketRef.current !== socket) return;
            const codec = await codecLoad;
            if (!isCurrentRoom() || socketRef.current !== socket) return;
            const { message } = await codec.decode(raw);
            if (isCurrentRoom() && socketRef.current === socket && message)
              handleMessage(message);
          })
          .catch((error: unknown) => {
            console.error(
              `Encrypted collaboration frame not handled: ${error instanceof Error ? error.message : String(error)}`
            );
          });
        return;
      }
      const message = parseServerMessage(event.data, projectId);
      if (!message) {
        return;
      }
      handleMessage(message);
    });
    const handleMessage = (message: CollaborationServerMessage) => {
      if (message.type === 'presence') {
        setMembers(message.members);
        return;
      }
      if (message.type === 'state') {
        sessionRenewing = false;
        setMembers(message.members);
        roleRef.current = message.role;
        setRole(message.role);
        if (message.role === 'viewer') {
          leaseIdRef.current = null;
          leaseRef.current = null;
          setLease(null);
          if (!readUnresolvedConflict(projectId, 'room')) {
            setStatus('read-only');
          }
        }
        if (message.document) {
          if (rejectsNewerSchema(message.document)) {
            return;
          }
          serverVersionRef.current = message.document.version;
          setRoomVersion(message.document.version);
          // Establish the merge base before requesting a lease. Otherwise an
          // unchanged observer looks like unsent work on every broadcast.
          // Content/lineage proves adoption safe; a genuinely divergent
          // offline edit still waits for the room's fenced submission.
          // A downgraded reconnect must not replace a known unconfirmed
          // edit with the older room head merely because it now reads only.
          const retained = retainConflict(
            message.document,
            message.role === 'viewer' && unconfirmedLeaseWorkRef.current
          );
          const local = documentRef.current;
          const choice = chooseProjectDocument(local, message.document);
          const canAdopt =
            message.role === 'viewer' || choice.choice === 'remote';
          if (codecLoad && !retained && !canAdopt) {
            if (
              choice.choice === 'local' ||
              previousBase === message.document.version
            ) {
              // The fresh codec verified this head. Either lineage proves
              // the local edit retains it, or it is the same pinned base
              // this account/project already acknowledged (including an
              // empty project's first edit). Keep the unsent local work.
              baseVersionRef.current = message.document.version;
            } else {
              // The codec cannot seal on an unknown base. Exposing the
              // divergence preserves both copies without publishing a
              // falsely rebased edit or falling back to a blind write.
              retainConflict(message.document, true);
            }
          }
          if (canAdopt && !retained) {
            lastSentVersionRef.current = message.document.version;
            baseVersionRef.current = message.document.version;
            documentRef.current = message.document;
            if (
              message.role === 'viewer' ||
              !local ||
              local.version !== message.document.version ||
              !projectsHaveSameCanonicalContent(local, message.document)
            ) {
              if (message.role === 'viewer') {
                remoteHandlerRef.current(message.document);
              } else {
                remoteHandlerRef.current(message.document, { adopted: true });
              }
            }
          }
        }
        if (message.role !== 'viewer' && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'lease-acquire', clientId: id }));
        }
        return;
      }
      if (message.type === 'lease-granted') {
        if (leaseRetryTimer !== undefined) {
          window.clearTimeout(leaseRetryTimer);
          leaseRetryTimer = undefined;
        }
        leaseIdRef.current = message.lease.leaseId;
        leaseRef.current = message.lease;
        setLease(message.lease);
        scheduleLeaseRenewal(leaseRenewIntervalMs(message));
        if (conflictRef.current || readUnresolvedConflict(projectId, 'room')) {
          setStatus('conflict');
        } else {
          setStatus('live');
          sendDocument(socket, 'document');
        }
        return;
      }
      if (message.type === 'lease-denied') {
        leaseIdRef.current = null;
        leaseRef.current = null;
        setLease(null);
        setStatus(
          conflictRef.current || readUnresolvedConflict(projectId, 'room')
            ? 'conflict'
            : message.reason === 'read-only'
              ? 'read-only'
              : 'lease-denied'
        );
        if (message.reason === 'held' && message.expiresAt) {
          if (leaseRetryTimer !== undefined) {
            window.clearTimeout(leaseRetryTimer);
          }
          leaseRetryTimer = window.setTimeout(
            () => {
              if (isCurrentRoom() && socket.readyState === WebSocket.OPEN) {
                socket.send(
                  JSON.stringify({ type: 'lease-acquire', clientId: id })
                );
              }
            },
            Math.max(250, message.expiresAt - Date.now() + 50)
          );
        }
        return;
      }
      if (message.type === 'lease-lost') {
        const checkpointPending = Boolean(
          checkpointRef.current || checkpointAckRef.current
        );
        settleCheckpointDrain(new Error('The edit lease was lost.'));
        checkpointRef.current?.abort(new Error('The edit lease was lost.'));
        settleKeepMine(
          new Error(
            'The edit lease was lost. Please retry after it is renewed.'
          )
        );
        leaseIdRef.current = null;
        leaseRef.current = null;
        setLease(null);
        if (message.reason === 'role-changed') {
          roleRef.current = 'viewer';
          setRole('viewer');
          setStatus(
            conflictRef.current || readUnresolvedConflict(projectId, 'room')
              ? 'conflict'
              : 'read-only'
          );
        } else if (
          roleRef.current !== 'viewer' &&
          socket.readyState === WebSocket.OPEN
        ) {
          if (
            checkpointPending ||
            conflictRef.current ||
            readUnresolvedConflict(projectId, 'room')
          ) {
            // Named saves can still receive their owned durable receipt;
            // explicit conflict decisions must also survive lease renewal.
            setStatus(
              conflictRef.current || readUnresolvedConflict(projectId, 'room')
                ? 'conflict'
                : 'connecting'
            );
            socket.send(
              JSON.stringify({ type: 'lease-acquire', clientId: id })
            );
          } else {
            // The previous write may have committed without its ack. Read the
            // room head on a new connection before retrying the current edit.
            if (
              pendingDocument ||
              (documentRef.current &&
                documentRef.current.version !== lastSentVersionRef.current)
            )
              unconfirmedLeaseWorkRef.current = true;
            restartConnection();
          }
        }
        return;
      }
      if (message.type === 'document') {
        if (rejectsNewerSchema(message.document)) {
          return;
        }
        // A validated own checkpoint echo confirms the clicked snapshot even
        // when newer local work prevents adopting that snapshot as the head.
        if (message.clientId === id)
          checkpointEchoRef.current?.(message.document);
        const local = documentRef.current;
        serverVersionRef.current = message.document.version;
        setRoomVersion(message.document.version);
        // Even equal version numbers can be independent edits. Keep the
        // original merge base until the room acknowledges our submission.
        const hasLocalEdits =
          local &&
          local.projectId === projectId &&
          local.version !== baseVersionRef.current &&
          !projectPreservesLocalWork(local, message.document);
        if (hasLocalEdits) {
          if (
            leaseRef.current &&
            leaseRef.current.expiresAt > Date.now() &&
            baseVersionRef.current !== null &&
            !conflictRef.current &&
            roleRef.current !== 'viewer'
          ) {
            sendDocument(socket, 'document');
          } else {
            retainConflict(message.document, true);
          }
          return;
        }
        lastSentVersionRef.current = message.document.version;
        if (!retainConflict(message.document)) {
          // Keeps a second broadcast arriving before the adoption has been
          // rendered from reading this client as divergent.
          documentRef.current = message.document;
          baseVersionRef.current = message.document.version;
          remoteHandlerRef.current(message.document);
        }
        return;
      }
      if (message.type === 'ack') {
        acknowledge(message);
        return;
      }
      if (message.type === 'conflict') {
        if (
          (message.document.schemaVersion ?? 0) <=
            PROJECT_DOCUMENT_SCHEMA_VERSION &&
          mergeRoomConflict(socket, message)
        ) {
          return;
        }
        settleCheckpointDrain(
          new Error('The room changed before the named save.')
        );
        pendingDocument = null;
        if (rejectsNewerSchema(message.document)) {
          settleKeepMine(
            new Error('Update the app before resolving this room version.')
          );
          return;
        }
        serverVersionRef.current = message.document.version;
        setRoomVersion(message.document.version);
        setStatus('conflict');
        retainConflict(message.document, true);
        if (conflictRef.current) {
          settleKeepMine(
            new Error(
              'The room changed before it took this browser’s version. Please retry.'
            )
          );
        }
        return;
      }
      if (
        codecLoad &&
        message.type === 'error' &&
        message.code === 'epoch-stale' &&
        !keepMinePendingRef.current &&
        epochRetries < MAX_EPOCH_RETRIES
      ) {
        // The group moved to a newer key epoch while this edit was sealed:
        // catch up, then seal it again under the new epoch.
        epochRetries += 1;
        pendingDocument = null;
        lastSentVersionRef.current = null;
        void codecLoad
          .then((codec) => codec.catchUp())
          .catch(() => undefined)
          .then(() => {
            if (isCurrentRoom() && socketRef.current === socket)
              sendDocument(socket, 'document', undefined, true);
          });
        return;
      }
      if (
        codecLoad &&
        message.type === 'error' &&
        message.code === 'blob-unknown' &&
        !keepMinePendingRef.current &&
        blobRestores < MAX_BLOB_RESTORES
      ) {
        // The account lost a blob this version names (slice 5-6): store
        // it again from this device's copy, then seal and send again.
        blobRestores += 1;
        pendingDocument = null;
        lastSentVersionRef.current = null;
        const blobIds = Array.isArray(message.blobIds)
          ? message.blobIds.filter(
              (blobId): blobId is string => typeof blobId === 'string'
            )
          : [];
        void codecLoad
          .then((codec) => codec.restoreBlobs(blobIds))
          .then(
            () => {
              if (isCurrentRoom() && socketRef.current === socket)
                sendDocument(socket, 'document', undefined, true);
            },
            (error: unknown) => {
              console.error(
                `Encrypted collaboration files not restored: ${error instanceof Error ? error.message : String(error)}`
              );
              if (isCurrentRoom() && socketRef.current === socket) {
                settleCheckpointDrain(new Error(message.message));
                setStatus(
                  'rejected',
                  errorMessage(
                    error,
                    'The project files could not be restored.'
                  )
                );
              }
            }
          );
        return;
      }
      const rejected = rejectionStatus(message);
      if (rejected) {
        settleCheckpointDrain(
          new Error(
            message.type === 'error'
              ? message.message
              : 'The room rejected the edit.'
          )
        );
        settleKeepMine(
          new Error(
            message.type === 'error'
              ? message.message
              : 'The room rejected this browser’s version.'
          )
        );
        pendingDocument = null;
        setStatus(rejected, message.type === 'error' ? message.message : null);
      }
    };
    socket.addEventListener('close', (event: { code?: number }) => {
      if (!isCurrentRoom()) return;
      // The project began moving to encrypted storage (ADR-024 Phase 7):
      // the room closed every plaintext connection and refuses new ones
      // while it is staged. The workspace locks editing at once, before
      // any save is refused (`projectMigrationWatch.ts`).
      if (event.code === ROOM_MIGRATING_CLOSE_CODE && !encrypted) {
        noteProjectMigrating(projectId);
      }
      const sessionEnded =
        event.code === COLLABORATION_SESSION_ENDED_CLOSE_CODE;
      if (socketRef.current === socket) {
        settleCheckpointDrain(
          new Error('The room disconnected before confirmation.')
        );
        checkpointRef.current?.abort(
          new Error('The room disconnected before confirmation.')
        );
        settleKeepMine(
          new Error(
            'The collaboration room disconnected before confirmation. Please retry.'
          )
        );
        socketRef.current = null;
      }
      if (sessionEnded) {
        // The credential the socket was opened with ended. A native token
        // that merely expired renews; anything else would only be refused
        // again, so after one renewal that is not admitted the room stays
        // local until the session changes (signing out and in again
        // restarts this effect) or the person retries.
        if (sessionRenewing) {
          sessionSignInRequired();
          return;
        }
        sessionRenewing = true;
        setStatus('connecting');
        reconnectTimer = window.setTimeout(
          renewSession,
          SESSION_RENEW_DELAY_MS
        );
        return;
      }
      scheduleReconnect();
    });
    socket.addEventListener('error', () => socket.close());
  };

  function sessionSignInRequired() {
    if (isCurrentRoom()) setStatus('rejected', ROOM_SESSION_ENDED_MESSAGE);
  }

  /**
   * After the room ended the socket's session: a fresh ticket from the
   * native app (which refreshes an expired access token), or in a browser
   * a check that the session cookie is still signed in. Only a refusal
   * for authentication asks the person to sign in; any other failure is
   * an ordinary reconnect.
   */
  function renewSession() {
    if (!isCurrentRoom()) return;
    // The native ticket request refreshes the access token itself.
    if (isDesktopApp() || isIosShell()) {
      connect();
      return;
    }
    void desktopFetch('/api/session', {
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(
      (response) => {
        if (!isCurrentRoom()) return;
        if (response.status === 401) sessionSignInRequired();
        else if (response.ok) connect();
        else scheduleReconnect();
      },
      () => scheduleReconnect()
    );
  }

  function connect() {
    if (!isCurrentRoom()) {
      return;
    }
    setStatus('connecting');
    openConnection();
  }

  /** Opens the socket; whoever calls it has reported `connecting`. */
  function openConnection() {
    if (isDesktopApp() || isIosShell()) {
      void desktopCollaborationUrl(projectId)
        .then(connectToUrl)
        .catch((error: unknown) => {
          // No credential left to refresh: retrying cannot succeed.
          if (error instanceof NativeSignInRequiredError) {
            sessionSignInRequired();
          } else {
            scheduleReconnect();
          }
        });
      return;
    }
    const url = new URL(
      `/api/projects/${encodeURIComponent(projectId)}/collaboration`,
      window.location.href
    );
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    connectToUrl(url);
  }

  // The hook reported `connecting` when it started this session, as
  // `connect()` does before it opens a socket.
  openConnection();
  return () => {
    if (reconnectTimer !== undefined) {
      window.clearTimeout(reconnectTimer);
    }
    if (leaseRetryTimer !== undefined) {
      window.clearTimeout(leaseRetryTimer);
    }
    if (leaseRenewTimer !== undefined) window.clearInterval(leaseRenewTimer);
  };
}
