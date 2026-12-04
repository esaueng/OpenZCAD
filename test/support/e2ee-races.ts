/**
 * Races for E2EE write tests: something that lands while a request the
 * Worker already let in is still on its way to its statement.
 */
import type { DatabaseSync } from 'node:sqlite';
import { OWNER } from './e2ee-documents';

/** What the races need of a test server. */
interface Server {
  db: DatabaseSync;
  env: Record<string, unknown>;
}

/**
 * The server's database, running `before` once just as the first
 * statement containing `marker` is prepared: something that lands while a
 * request that was already let in is still on its way.
 */
export function racingDb(
  srv: Server,
  marker: string | ((sql: string) => boolean),
  before: () => void
) {
  const db = srv.env.DB as D1Database;
  const matches =
    typeof marker === 'string' ? (sql: string) => sql.includes(marker) : marker;
  let raced = false;
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== 'prepare')
        return Reflect.get(target, key, receiver) as unknown;
      return (sql: string) => {
        if (!raced && matches(sql)) {
          raced = true;
          before();
        }
        return target.prepare(sql);
      };
    }
  });
}

/**
 * The owner's sessions expire now, and the database clock moves past them
 * before this returns: a request let in earlier is still within the second
 * it was admitted in, but its statement runs after the expiry.
 */
export function expireOwnerSessions(srv: Server) {
  const { second } = srv.db.prepare('SELECT unixepoch() AS second').get() as {
    second: number;
  };
  srv.db
    .prepare('UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?')
    .run(second, OWNER);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  while (
    (
      srv.db.prepare('SELECT unixepoch() > ? AS past').get(second) as {
        past: number;
      }
    ).past !== 1
  ) {
    Atomics.wait(pause, 0, 0, 20);
  }
}

/** Runs `run` with the server's database swapped for `db`. */
export async function withDb<T>(
  srv: Server,
  db: D1Database,
  run: () => Promise<T>
): Promise<T> {
  const original = srv.env.DB;
  srv.env.DB = db;
  try {
    return await run();
  } finally {
    srv.env.DB = original;
  }
}
