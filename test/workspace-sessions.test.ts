import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectLiveAccessExistsSql } from '@openzcad/cloudflare-adapters';
import { ProjectNotFoundError } from '@openzcad/persistence';
import {
  loadWorkspaceSessions,
  parseWorkspaceSession,
  saveWorkspaceSession
} from '../apps/web/worker/workspaceSessions';

let sqlite: DatabaseSync;
let db: D1Database;
function input(sequence = 1, sessionId = 'session_a') {
  return parseWorkspaceSession(
    {
      schemaVersion: 1,
      projectId: 'project_a',
      deviceId: 'device_a',
      sessionId,
      deviceLabel: 'Desktop',
      documentVersion: 2,
      sequence,
      state: {
        camera: {
          position: [10, 20, 30],
          target: [0, 0, 0],
          orthographicZoom: 1
        },
        projection: 'orthographic',
        settings: { showGrid: false, displayMode: 'shaded' },
        hiddenBodyIds: ['body_a'],
        selectedBodyIds: ['body_b'],
        workspaceMode: 'build',
        panels: {
          sidebarSections: { history: false },
          assistantCollapsed: true,
          viewModeRailOpen: true
        }
      }
    },
    'project_a'
  );
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', document_version INTEGER);
    CREATE TABLE user_settings (user_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL);
    CREATE TABLE project_members (project_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL);
    INSERT INTO project_members VALUES ('project_a', 'user_b', 'viewer');
    INSERT INTO users VALUES ('user_a'), ('user_b');
    INSERT INTO projects VALUES ('project_a', 'user_a', 'active', 2), ('project_b', 'user_a', 'active', 2);`);
  sqlite.exec(
    readFileSync(
      new URL(
        '../apps/web/migrations/0018_workspace_sessions.sql',
        import.meta.url
      ),
      'utf8'
    )
  );
  db = {
    prepare(query: string) {
      let bindings: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bindings = values;
          return statement;
        },
        async first() {
          return sqlite.prepare(query).get(...(bindings as never[])) ?? null;
        },
        async all() {
          return {
            results: sqlite.prepare(query).all(...(bindings as never[]))
          };
        },
        async run() {
          const result = sqlite.prepare(query).run(...(bindings as never[]));
          return { meta: { changes: Number(result.changes) } };
        }
      };
      return statement;
    },
    async batch(statements: D1PreparedStatement[]) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    }
  } as unknown as D1Database;
});
afterEach(() => sqlite.close());

/** As the route saves it: under the caller's live read access. */
const save = (user: string, session: ReturnType<typeof input>) =>
  saveWorkspaceSession(
    db,
    user,
    session,
    projectLiveAccessExistsSql(
      { PROJECT_SHARING_ENABLED: 'true' },
      session.projectId,
      user,
      'read'
    )
  );

describe('private workspace sessions', () => {
  it('hides trashed sessions from members while preserving owner restore access', async () => {
    await save('user_a', input());
    await save('user_b', input());
    sqlite.exec("UPDATE projects SET status='deleted' WHERE id='project_a'");

    expect(await loadWorkspaceSessions(db, 'user_a', 'project_a')).toHaveLength(
      1
    );
    expect(await loadWorkspaceSessions(db, 'user_b', 'project_a')).toEqual([]);
    await expect(save('user_b', input(2))).rejects.toBeInstanceOf(
      ProjectNotFoundError
    );
    await save('user_a', input(2));

    sqlite.exec("UPDATE projects SET status='archived' WHERE id='project_a'");
    expect(await loadWorkspaceSessions(db, 'user_b', 'project_a')).toHaveLength(
      1
    );
  });

  it('isolates accounts and projects and ignores retries and out-of-order updates', async () => {
    await save('user_a', input(2));
    await save('user_a', input(1));
    await save('user_a', input(2));
    expect(await loadWorkspaceSessions(db, 'user_b', 'project_a')).toEqual([]);
    expect(await loadWorkspaceSessions(db, 'user_a', 'project_b')).toEqual([]);
    const sessions = await loadWorkspaceSessions(db, 'user_a', 'project_a');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sequence).toBe(2);
    expect(sessions[0]?.state.camera.position).toEqual([10, 20, 30]);
  });

  it('refuses a session ahead of the durable model and accepts it after model sync', async () => {
    await expect(
      save('user_a', { ...input(), documentVersion: 3 })
    ).rejects.toThrow('Sync the project');
    sqlite.exec("UPDATE projects SET document_version=3 WHERE id='project_a'");
    await save('user_a', {
      ...input(),
      documentVersion: 3
    });
    expect(await loadWorkspaceSessions(db, 'user_a', 'project_a')).toHaveLength(
      1
    );
  });

  it('bounds per-project sessions and removes them with project or account deletion', async () => {
    for (let n = 0; n < 25; n++) await save('user_a', input(1, `session_${n}`));
    expect(await loadWorkspaceSessions(db, 'user_a', 'project_a')).toHaveLength(
      20
    );
    await save('user_b', input());
    sqlite.exec("DELETE FROM users WHERE id='user_a'");
    expect(await loadWorkspaceSessions(db, 'user_a', 'project_a')).toHaveLength(
      0
    );
    expect(await loadWorkspaceSessions(db, 'user_b', 'project_a')).toHaveLength(
      1
    );
    sqlite.exec("DELETE FROM projects WHERE id='project_a'");
    expect(await loadWorkspaceSessions(db, 'user_b', 'project_a')).toHaveLength(
      0
    );
  });

  it('rejects invalid camera values and foreign identities while stripping unknown view fields', () => {
    expect(() =>
      parseWorkspaceSession({ ...input(), projectId: 'project_b' }, 'project_a')
    ).toThrow('Invalid workspace');
    const invalid = input();
    invalid.state.camera.position[0] = Infinity;
    expect(() => parseWorkspaceSession(invalid, 'project_a')).toThrow(
      'Invalid workspace'
    );
    const value = input();
    Object.assign(value.state, { secret: 'synthetic-test-value' });
    expect(parseWorkspaceSession(value, 'project_a').state).not.toHaveProperty(
      'secret'
    );
  });
});
