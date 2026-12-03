/**
 * Collaboration sockets end with the session that admitted them (security
 * follow-up to the #2587 review). The Worker's room class
 * (`apps/web/worker/e2eeRoom.ts`) judges each ticket's and socket's session
 * with the predicate that fences encrypted writes, here over real SQLite with
 * every migration applied: signing out, expiry, desktop token revocation and
 * erasure refuse a ticket issued earlier and close an open socket within the
 * re-check interval, plaintext and encrypted rooms alike. Development auth,
 * which has no session rows, keeps working.
 */
import { createHash } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  COLLABORATION_SESSION_ENDED_CLOSE_CODE,
  toUserId,
  type CollaborationServerMessage
} from '@openzcad/shared';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  ProjectCollaborationRoom as AdapterRoom,
  type CloudflareEnv,
  type E2eeRoomAccount,
  type E2eeRoomCredential
} from '@openzcad/cloudflare-adapters';
import {
  ProjectCollaborationRoom,
  collaborationRoomHeaders
} from '../apps/web/worker/e2eeRoom';
import {
  createRoomContext,
  installWorkerSocketGlobals,
  type FakeWebSocket
} from './collaboration-room-harness';
import { fakeE2eeAccount } from './support/e2ee-room-fakes';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

const OWNER = 'user_session_owner';
const PROJECT = 'proj_session_room';
/** The room's re-check interval (SOCKET_SESSION_RECHECK_MS). */
const RECHECK_MS = 20_000;

let globals: ReturnType<typeof installWorkerSocketGlobals>;

beforeAll(() => {
  globals = installWorkerSocketGlobals();
});

afterAll(() => {
  globals.restore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The Worker's room, with a fake encrypted account when one is given. */
class SessionTestRoom extends ProjectCollaborationRoom {
  constructor(
    ctx: unknown,
    env: unknown,
    private readonly fake: E2eeRoomAccount | null
  ) {
    super(ctx, env);
  }

  protected override e2eeAccount(env: CloudflareEnv): E2eeRoomAccount | null {
    return this.fake ?? super.e2eeAccount(env);
  }
}

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

interface Fixture {
  db: DatabaseSync;
  room: ProjectCollaborationRoom;
  /** The room's environment; changes reach its next session check. */
  env: Record<string, unknown>;
  /** Liveness reads the room made. */
  livenessReads(): number;
}

/** The App ID the iOS app is attested for in these rooms. */
const IOS_APP_ID = 'ABCDE12345.app.openzcad.test';

function fixture(
  options: { encrypted?: boolean; development?: boolean } = {}
): Fixture {
  const db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    OWNER,
    'owner@example.com',
    '2026-12-01'
  );
  db.prepare(
    'INSERT INTO projects (id, user_id, name, document_json, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(PROJECT, OWNER, 'Session room', '{}', '2026-12-01');
  let reads = 0;
  const env: Record<string, unknown> = {
    IOS_APP_ATTEST_APP_ID: IOS_APP_ID,
    ...(options.development
      ? { ENVIRONMENT: 'development', AUTH_MODE: 'development' }
      : { ENVIRONMENT: 'production', AUTH_MODE: 'email' }),
    PROJECT_SHARING_ENABLED: 'true',
    PROJECT_PERSONAL_SYNC_ENABLED: 'true',
    ...(options.encrypted
      ? { E2EE_KEYS_ENABLED: 'true', E2EE_PROJECTS_ENABLED: 'true' }
      : {}),
    DB: sqliteD1(db, {
      onStatement(sql) {
        if (sql.startsWith('SELECT 1 AS live')) reads += 1;
      }
    })
  };
  const { context } = createRoomContext();
  const room = new SessionTestRoom(
    context,
    env,
    options.encrypted ? fakeE2eeAccount(PROJECT) : null
  );
  context.activate(room);
  return { db, room, env, livenessReads: () => reads };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function browserSession(db: DatabaseSync, token: string): string {
  db.prepare(
    'INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(hash(token), OWNER, nowSeconds(), nowSeconds() + 3600);
  return `auth_sessions:${hash(token)}`;
}

function desktopToken(db: DatabaseSync, token: string): string {
  db.prepare(
    `INSERT INTO desktop_access_tokens
      (token_hash, session_id, user_id, client_id, created_at, expires_at)
     VALUES (?, ?, ?, 'openzcad-macos', ?, ?)`
  ).run(
    hash(token),
    `session_${token}`,
    OWNER,
    nowSeconds(),
    nowSeconds() + 3600
  );
  return `desktop_access_tokens:${hash(token)}`;
}

/** An `openzcad-ios` token bound to a production App Attest key. */
function iosToken(db: DatabaseSync, token: string): string {
  db.prepare(
    `INSERT INTO ios_app_attest_keys
      (key_id, app_id, public_key, environment, sign_count, created_at, last_used_at)
     VALUES (?, ?, 'cHVibGlj', 'production', 0, ?, ?)`
  ).run(`key_${token}`, IOS_APP_ID, nowSeconds(), nowSeconds());
  db.prepare(
    `INSERT INTO desktop_access_tokens
      (token_hash, session_id, user_id, client_id, created_at, expires_at,
       app_attest_key_id)
     VALUES (?, ?, ?, 'openzcad-ios', ?, ?, ?)`
  ).run(
    hash(token),
    `session_${token}`,
    OWNER,
    nowSeconds(),
    nowSeconds() + 3600,
    `key_${token}`
  );
  return `desktop_access_tokens:${hash(token)}`;
}

const signOut = (db: DatabaseSync, token: string) =>
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hash(token));

function roomHeaders(
  credential: string | null,
  encrypted: boolean
): Record<string, string> {
  return {
    'x-openzcad-user-id': OWNER,
    'x-openzcad-display-name': 'Owner',
    'x-openzcad-user-email': 'owner@example.com',
    'x-openzcad-project-role': 'owner',
    ...(encrypted ? { 'x-openzcad-project-format': '2' } : {}),
    ...(credential ? { 'x-openzcad-write-credential': credential } : {})
  };
}

async function issueTicket(
  room: ProjectCollaborationRoom,
  credential: string | null,
  encrypted = false
): Promise<string> {
  const response = await room.fetch(
    new Request(`https://room.test/?projectId=${PROJECT}`, {
      method: 'PUT',
      headers: {
        'x-openzcad-internal-ticket-request': 'v1',
        ...roomHeaders(credential, encrypted)
      }
    })
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { ticket: string }).ticket;
}

function redeem(room: ProjectCollaborationRoom, ticket: string) {
  return room.fetch(
    new Request(
      `https://room.test/?projectId=${PROJECT}&ticket=${encodeURIComponent(ticket)}`,
      { headers: { upgrade: 'websocket' } }
    )
  );
}

/** A socket the Worker forwarded directly (the browser's cookie route). */
async function openDirect(
  room: ProjectCollaborationRoom,
  credential: string | null,
  clientId: string,
  encrypted = false
): Promise<FakeWebSocket> {
  const response = await room.fetch(
    new Request(`https://room.test/?projectId=${PROJECT}`, {
      headers: { upgrade: 'websocket', ...roomHeaders(credential, encrypted) }
    })
  );
  expect(response.status).toBe(101);
  const socket = globals.serverSockets.at(-1)!;
  await socket.receive(
    JSON.stringify({
      type: 'hello',
      clientId,
      displayName: 'Owner',
      baseVersion: null,
      document: null
    })
  );
  return socket;
}

const presence = (clientId: string) =>
  JSON.stringify({ type: 'presence', clientId, status: 'idle' });

function advance(ms: number): void {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + ms);
}

const ended = {
  code: COLLABORATION_SESSION_ENDED_CLOSE_CODE,
  reason: 'Your session ended. Sign in again to keep collaborating.'
};

describe('socket tickets are bound to the session that requested them', () => {
  for (const encrypted of [false, true]) {
    const kind = encrypted ? 'an encrypted' : 'a plaintext';

    it(`refuses ${kind} room ticket redeemed after its browser session signed out`, async () => {
      const { db, room } = fixture({ encrypted });
      const credential = browserSession(db, 'browser-token');
      const ticket = await issueTicket(room, credential, encrypted);
      signOut(db, 'browser-token');

      const response = await redeem(room, ticket);
      expect(response.status).toBe(401);
    });

    it(`refuses ${kind} room ticket redeemed after its desktop token was revoked`, async () => {
      const { db, room } = fixture({ encrypted });
      const credential = desktopToken(db, 'desktop-token');
      const ticket = await issueTicket(room, credential, encrypted);
      db.prepare(
        'UPDATE desktop_access_tokens SET revoked_at = ? WHERE token_hash = ?'
      ).run(nowSeconds(), hash('desktop-token'));

      expect((await redeem(room, ticket)).status).toBe(401);
    });

    it(`opens ${kind} room for a ticket whose session is live`, async () => {
      const { db, room } = fixture({ encrypted });
      const credential = desktopToken(db, 'desktop-live');
      const ticket = await issueTicket(room, credential, encrypted);

      const response = await redeem(room, ticket);
      expect(response.status).toBe(101);
      const socket = globals.serverSockets.at(-1)!;
      await socket.receive(
        JSON.stringify({
          type: 'hello',
          clientId: `client_${encrypted}`,
          displayName: 'Owner',
          baseVersion: null,
          document: null
        })
      );
      expect(socket.closed).toBeNull();
      expect(socket.frames()[0]?.type).toBe(encrypted ? 'e2ee-state' : 'state');
    });
  }

  it('refuses a ticket stored without a session (issued before the check)', async () => {
    const { room } = fixture();
    const ticket = await issueTicket(room, null);
    expect((await redeem(room, ticket)).status).toBe(401);
  });

  it('refuses a ticket after the account began erasure or its session expired', async () => {
    const erased = fixture();
    const first = await issueTicket(
      erased.room,
      browserSession(erased.db, 'erased-token')
    );
    erased.db
      .prepare(
        "INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, 'all', 1, 1)"
      )
      .run(OWNER);
    expect((await redeem(erased.room, first)).status).toBe(401);

    const expired = fixture();
    const second = await issueTicket(
      expired.room,
      browserSession(expired.db, 'expiring-token')
    );
    expired.db
      .prepare('UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?')
      .run(nowSeconds() - 1, hash('expiring-token'));
    expect((await redeem(expired.room, second)).status).toBe(401);
  });

  it('keeps development auth working without session rows', async () => {
    const { room } = fixture({ development: true });
    const ticket = await issueTicket(room, null);
    expect((await redeem(room, ticket)).status).toBe(101);
    const socket = await openDirect(room, null, 'client_dev');
    advance(RECHECK_MS + 1);
    await socket.receive(presence('client_dev'));
    expect(socket.closed).toBeNull();
  });
});

describe('open sockets end with their session', () => {
  it('closes a socket on its next frame after sign-out, once the re-check interval passed', async () => {
    const { db, room, livenessReads } = fixture();
    const socket = await openDirect(
      room,
      browserSession(db, 'browser-token'),
      'client_a'
    );
    const readsAfterHello = livenessReads();
    expect(readsAfterHello).toBe(1);

    // Within the interval the verdict is reused: no read, no close.
    signOut(db, 'browser-token');
    await socket.receive(presence('client_a'));
    expect(socket.closed).toBeNull();
    expect(livenessReads()).toBe(readsAfterHello);

    advance(RECHECK_MS + 1);
    await socket.receive(presence('client_a'));
    expect(socket.closed).toEqual(ended);
    expect(livenessReads()).toBe(readsAfterHello + 1);
  });

  it('withholds fan-out from a socket whose desktop token was revoked', async () => {
    const { db, room } = fixture();
    const revoked = await openDirect(
      room,
      desktopToken(db, 'desktop-token'),
      'client_desktop'
    );
    const other = await openDirect(
      room,
      browserSession(db, 'browser-token'),
      'client_browser'
    );
    db.prepare(
      'UPDATE desktop_access_tokens SET revoked_at = ? WHERE token_hash = ?'
    ).run(nowSeconds(), hash('desktop-token'));
    advance(RECHECK_MS + 1);
    revoked.sent.length = 0;

    // The other socket's presence change fans out to every socket.
    await other.receive(presence('client_browser'));

    expect(revoked.closed).toEqual(ended);
    expect(revoked.sent).toEqual([]);
    expect(other.closed).toBeNull();
    expect(other.frames().at(-1)).toMatchObject({ type: 'presence' });
  });

  it('closes an encrypted room socket whose session expired', async () => {
    const { db, room } = fixture({ encrypted: true });
    const socket = await openDirect(
      room,
      browserSession(db, 'browser-token'),
      'client_e2ee',
      true
    );
    expect(socket.frames()[0]?.type).toBe('e2ee-state');
    db.prepare(
      'UPDATE auth_sessions SET expires_at = ? WHERE token_hash = ?'
    ).run(nowSeconds() - 1, hash('browser-token'));
    advance(RECHECK_MS + 1);

    await socket.receive(presence('client_e2ee'));
    expect(socket.closed).toEqual(ended);
  });

  it('closes a socket once its account begins erasure', async () => {
    const { db, room } = fixture();
    const socket = await openDirect(
      room,
      browserSession(db, 'browser-token'),
      'client_erased'
    );
    db.prepare(
      "INSERT INTO account_erasure_requests (user_id, scope, started_at, updated_at) VALUES (?, 'all', 1, 1)"
    ).run(OWNER);
    advance(RECHECK_MS + 1);

    await socket.receive(presence('client_erased'));
    expect(socket.closed).toEqual(ended);
  });

  it('keeps a socket whose session stays live, checking at most once per interval', async () => {
    const { db, room, livenessReads } = fixture();
    const socket = await openDirect(
      room,
      browserSession(db, 'browser-token'),
      'client_live'
    );
    for (let index = 0; index < 5; index += 1) {
      await socket.receive(presence('client_live'));
    }
    expect(livenessReads()).toBe(1);
    advance(RECHECK_MS + 1);
    await socket.receive(presence('client_live'));
    expect(socket.closed).toBeNull();
    expect(livenessReads()).toBe(2);
  });

  it('asks a socket admitted before sessions were recorded to reconnect', async () => {
    const { room } = fixture();
    const socket = await openDirect(room, null, 'client_legacy');
    expect(socket.closed).toEqual({
      code: 1012,
      reason: 'Reconnect to keep collaborating.'
    });
  });
});

describe('the Worker names the requesting session to every room', () => {
  const access = (storageFormat: 1 | 2) => ({
    projectId: PROJECT,
    role: 'owner' as const,
    storageFormat
  });

  it('sends a plaintext room the browser session by its hash, never the token', async () => {
    const headers = await collaborationRoomHeaders(
      new Request('https://example.com/', {
        headers: { cookie: '__Host-openzcad_session=browser-token' }
      }),
      access(1),
      true
    );
    expect(headers).toEqual({
      'x-openzcad-write-credential': `auth_sessions:${hash('browser-token')}`
    });
  });

  it('sends an encrypted room the format and the desktop token by its hash', async () => {
    const token = 'd'.repeat(43);
    const headers = await collaborationRoomHeaders(
      new Request('https://example.com/', {
        headers: { authorization: `Bearer ${token}` }
      }),
      access(2),
      true
    );
    expect(headers).toEqual({
      'x-openzcad-project-format': '2',
      'x-openzcad-write-credential': `desktop_access_tokens:${hash(token)}`
    });
  });
});

/**
 * The adapter room with sessions judged in memory, and a way to hold its
 * operation queue so a frame's work runs after its admission check.
 */
class QueuedSessionRoom extends AdapterRoom {
  readonly live = new Set<string>();

  constructor(
    ctx: unknown,
    env: unknown,
    private readonly fake: E2eeRoomAccount | null
  ) {
    super(ctx, env);
  }

  protected override e2eeAccount(): E2eeRoomAccount | null {
    return this.fake;
  }

  protected override sessionLive(
    _env: CloudflareEnv,
    credential: E2eeRoomCredential
  ): Promise<boolean> {
    return Promise.resolve(this.live.has(credential.tokenHash));
  }

  /** Occupies the room's queue until the returned release is called. */
  holdQueue(): () => void {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    void (
      this as unknown as {
        enqueueLeaseOperation(operation: () => Promise<void>): Promise<void>;
      }
    ).enqueueLeaseOperation(() => gate);
    return release;
  }
}

describe('queued work re-checks the session when it runs', () => {
  const QUEUED_PROJECT = 'proj_queued_session';
  const env = {
    ENVIRONMENT: 'production',
    AUTH_MODE: 'email',
    PROJECT_SHARING_ENABLED: 'true',
    PROJECT_PERSONAL_SYNC_ENABLED: 'true',
    E2EE_KEYS_ENABLED: 'true',
    E2EE_PROJECTS_ENABLED: 'true'
  };
  const tokenHash = (name: string) => hash(name);

  function queuedRoom(encrypted = false): QueuedSessionRoom {
    const { context } = createRoomContext();
    const room = new QueuedSessionRoom(
      context,
      env,
      encrypted ? fakeE2eeAccount(QUEUED_PROJECT) : null
    );
    context.activate(room);
    return room;
  }

  async function open(
    room: QueuedSessionRoom,
    token: string,
    projectId: string,
    encrypted = false
  ): Promise<FakeWebSocket> {
    room.live.add(tokenHash(token));
    const response = await room.fetch(
      new Request(`https://room.test/?projectId=${projectId}`, {
        headers: {
          upgrade: 'websocket',
          ...roomHeaders(`auth_sessions:${tokenHash(token)}`, encrypted)
        }
      })
    );
    expect(response.status).toBe(101);
    return globals.serverSockets.at(-1)!;
  }

  const types = (socket: FakeWebSocket) =>
    socket.frames().map((frame: CollaborationServerMessage) => frame.type);

  it('does not commit or acknowledge a plaintext edit whose session ended while it waited', async () => {
    const room = queuedRoom();
    const base = createProjectDocument('Queued edit', toUserId(OWNER));
    const editor = await open(room, 'editor-token', base.projectId);
    await editor.receive(
      JSON.stringify({
        type: 'hello',
        clientId: 'client_editor',
        displayName: 'Owner',
        baseVersion: null,
        document: base
      })
    );
    const observer = await open(room, 'observer-token', base.projectId);
    await observer.receive(
      JSON.stringify({
        type: 'hello',
        clientId: 'client_observer',
        displayName: 'Owner',
        baseVersion: null,
        document: null
      })
    );
    expect(observer.frames().find((f) => f.type === 'state')).toMatchObject({
      document: { version: base.version }
    });
    editor.sent.length = 0;
    observer.sent.length = 0;

    // The frame passes its check on the fresh verdict, then waits.
    const release = room.holdQueue();
    const edited = addPrimitiveFeature(base, {
      name: 'After sign-out',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    await editor.receive(
      JSON.stringify({
        type: 'document',
        clientId: 'client_editor',
        baseVersion: base.version,
        document: edited
      })
    );
    room.live.delete(tokenHash('editor-token'));
    advance(RECHECK_MS + 1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(editor.closed).toEqual(ended);
    expect(types(editor)).not.toContain('ack');
    expect(types(observer)).not.toContain('document');

    // The room still holds the version from before the edit.
    const late = await open(room, 'late-token', base.projectId);
    await late.receive(
      JSON.stringify({
        type: 'hello',
        clientId: 'client_late',
        displayName: 'Owner',
        baseVersion: null,
        document: null
      })
    );
    expect(late.frames().find((f) => f.type === 'state')).toMatchObject({
      document: { version: base.version }
    });
  });

  it('does not send the encrypted head to a hello whose session ended while it waited', async () => {
    const room = queuedRoom(true);
    const socket = await open(room, 'reader-token', QUEUED_PROJECT, true);
    const release = room.holdQueue();
    await socket.receive(
      JSON.stringify({
        type: 'hello',
        clientId: 'client_reader',
        displayName: 'Owner',
        baseVersion: null,
        document: null
      })
    );
    room.live.delete(tokenHash('reader-token'));
    advance(RECHECK_MS + 1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(socket.closed).toEqual(ended);
    expect(types(socket)).not.toContain('e2ee-state');
  });

  it('still serves queued work whose session stays live', async () => {
    const room = queuedRoom(true);
    const socket = await open(room, 'reader-token', QUEUED_PROJECT, true);
    const release = room.holdQueue();
    await socket.receive(
      JSON.stringify({
        type: 'hello',
        clientId: 'client_reader',
        displayName: 'Owner',
        baseVersion: null,
        document: null
      })
    );
    advance(RECHECK_MS + 1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(socket.closed).toBeNull();
    expect(types(socket)).toContain('e2ee-state');
  });
});

describe('iOS tokens stay live only under the App Attest policy', () => {
  it('refuses an iOS ticket once the policy no longer accepts its key, and keeps macOS tickets', async () => {
    const { db, room, env } = fixture();
    const ios = await issueTicket(room, iosToken(db, 'ios-token'));
    const mac = await issueTicket(room, desktopToken(db, 'mac-token'));
    // The deployment moved to another App ID.
    env.IOS_APP_ATTEST_APP_ID = 'ZYXWV54321.app.openzcad.other';

    expect((await redeem(room, ios)).status).toBe(401);
    expect((await redeem(room, mac)).status).toBe(101);
  });

  it('opens an iOS ticket whose key the policy accepts', async () => {
    const { db, room } = fixture();
    const ticket = await issueTicket(room, iosToken(db, 'ios-token'));
    expect((await redeem(room, ticket)).status).toBe(101);
  });

  it('closes an open iOS socket when the policy stops accepting its key, and keeps macOS sockets', async () => {
    const { db, room, env } = fixture();
    const ios = await openDirect(room, iosToken(db, 'ios-token'), 'client_ios');
    const mac = await openDirect(
      room,
      desktopToken(db, 'mac-token'),
      'client_mac'
    );
    expect(ios.closed).toBeNull();
    delete env.IOS_APP_ATTEST_APP_ID;
    advance(RECHECK_MS + 1);

    await ios.receive(presence('client_ios'));
    await mac.receive(presence('client_mac'));
    expect(ios.closed).toEqual(ended);
    expect(mac.closed).toBeNull();
  });
});
