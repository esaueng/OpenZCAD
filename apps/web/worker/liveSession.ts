/**
 * The session a write was admitted under, carried into the write's own
 * statement. A route authenticates a request once, then awaits a body its
 * sender paces or storage work; signing out, revoking a desktop token or
 * deleting the profile in that gap must stop the write, as it stops every
 * request that starts afterwards. Encrypted writes already do this
 * (`e2eeWriteAuthorization`); this is the same condition for plaintext ones.
 */
import type { ProjectLiveAccessPredicate } from '@openzcad/cloudflare-adapters';
import type { WriteSessionGuard } from '@openzcad/persistence';
import type { AuthSession } from '@openzcad/shared';
import { AuthenticationError } from './auth';
import {
  liveCredentialRowSql,
  liveCredentialSql
} from './e2eeWriteAuthorization';
import {
  iosAppAttestPolicy,
  roomCredentialHeader,
  sessionWriteCredential
} from './sessionCredentials';

/**
 * The admitting session as a SQL condition (`liveCredentialSql`): it holds
 * while that session or desktop token is live, unexpired by the database's
 * clock as the statement runs, and no erasure is under way.
 */
export interface SessionLiveCondition {
  readonly sql: string;
  readonly binds: readonly unknown[];
  /** The session as a collaboration room is told of it. */
  readonly roomCredential?: string;
}

/**
 * The live condition of the session this request was admitted with, or
 * null under development authentication, which has no session rows.
 */
export async function admittedSession(
  request: Request,
  session: AuthSession,
  env: { IOS_APP_ATTEST_APP_ID?: string; IOS_APP_ATTEST_ENVIRONMENT?: string }
): Promise<SessionLiveCondition | null> {
  if (session.mode === 'development') return null;
  const credential = await sessionWriteCredential(request);
  if (!credential) throw new AuthenticationError();
  return {
    ...liveCredentialSql(credential, session.userId, iosAppAttestPolicy(env)),
    roomCredential: roomCredentialHeader(credential)
  };
}

/**
 * {@link admittedSession} without the condition that no erasure is under
 * way, for the erasure routes themselves: a retry joins the open request.
 */
export async function admittedErasureSession(
  request: Request,
  session: AuthSession,
  env: { IOS_APP_ATTEST_APP_ID?: string; IOS_APP_ATTEST_ENVIRONMENT?: string }
): Promise<SessionLiveCondition | null> {
  if (session.mode === 'development') return null;
  const credential = await sessionWriteCredential(request);
  if (!credential) throw new AuthenticationError();
  return liveCredentialRowSql(
    credential,
    session.userId,
    iosAppAttestPolicy(env)
  );
}

/** The condition as the persistence layer's writes take it. */
export function sessionWriteGuard(
  session: SessionLiveCondition | null | undefined
): WriteSessionGuard | undefined {
  return session
    ? {
        sql: session.sql,
        bindings: session.binds,
        ...(session.roomCredential
          ? { roomCredential: session.roomCredential }
          : {})
      }
    : undefined;
}

/** `access` and, with a session, that the session is still live. */
export function withLiveSession(
  access: ProjectLiveAccessPredicate,
  session: SessionLiveCondition | null | undefined
): ProjectLiveAccessPredicate {
  return session
    ? {
        sql: `(${access.sql} AND ${session.sql})`,
        bindings: [...access.bindings, ...session.binds]
      }
    : access;
}

/** Whether `session` is still live; true without one (development). */
export async function sessionStillLive(
  db: D1Database,
  session: SessionLiveCondition | null | undefined
): Promise<boolean> {
  if (!session) return true;
  const row = await db
    .prepare(`SELECT 1 AS live WHERE ${session.sql}`)
    .bind(...session.binds)
    .first<{ live: number }>();
  return row?.live === 1;
}

/** What a write refused because its session ended answers: 401. */
export function sessionEnded(): AuthenticationError {
  return new AuthenticationError(
    'Your session expired. Sign in again.',
    'invalid'
  );
}
