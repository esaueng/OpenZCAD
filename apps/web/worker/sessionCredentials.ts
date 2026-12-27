export const SESSION_COOKIE_NAME = '__Host-openzcad_session';

/**
 * Native apps admitted to the PKCE device authorization (`/api/auth/desktop/*`)
 * and to the bearer tokens it issues: the macOS app and, under ADR-026, the
 * iPhone and iPad app. Every layer that checks a native client reads this one
 * list (the request parser, the access-token validator, the refresh path and
 * the E2EE write guard), so a client admitted at one is admitted at all.
 * An id is public, so it proves nothing about the caller: `openzcad-ios`
 * additionally needs Apple App Attest at every layer (`auth.ts`).
 */
export const NATIVE_CLIENT_IDS = ['openzcad-macos', 'openzcad-ios'] as const;

export type NativeClientId = (typeof NATIVE_CLIENT_IDS)[number];

const IOS_APP_ID_PATTERN = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/**
 * The App Attest policy `openzcad-ios` is held to right now: the App ID
 * (`<team ID>.<bundle ID>`) its keys must be registered for, and whether
 * development keys count. Null when the App ID is unset or malformed,
 * which admits no iOS credential anywhere.
 */
export interface IosAppAttestPolicy {
  appId: string;
  allowDevelopment: boolean;
}

export function iosAppAttestPolicy(env: {
  IOS_APP_ATTEST_APP_ID?: string;
  IOS_APP_ATTEST_ENVIRONMENT?: string;
}): IosAppAttestPolicy | null {
  const appId = env.IOS_APP_ATTEST_APP_ID?.trim();
  if (!appId || !IOS_APP_ID_PATTERN.test(appId)) return null;
  return {
    appId,
    allowDevelopment: env.IOS_APP_ATTEST_ENVIRONMENT === 'development'
  };
}

export function isNativeClientId(value: unknown): value is NativeClientId {
  return (NATIVE_CLIENT_IDS as readonly unknown[]).includes(value);
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) {
    return null;
  }
  for (const part of header.split(';')) {
    const [candidate, ...value] = part.trim().split('=');
    if (candidate === name) {
      return value.join('=') || null;
    }
  }
  return null;
}

export function readSessionCookie(request: Request): string | null {
  const token = readCookie(request, SESSION_COOKIE_NAME);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export function readBearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization');
  if (!authorization) {
    return null;
  }
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
  return match?.[1] ?? null;
}

/** The session or desktop token a request is authenticated with. */
export interface SessionWriteCredential {
  table: 'auth_sessions' | 'desktop_access_tokens';
  tokenHash: string;
}

/** A session as a collaboration room is told of it: a hash, never a token. */
export function roomCredentialHeader(
  credential: SessionWriteCredential
): string {
  return `${credential.table}:${credential.tokenHash}`;
}

/** Private write authority; never attach credential hashes to public AuthSession. */
export async function sessionWriteCredential(
  request: Request
): Promise<SessionWriteCredential | null> {
  const bearer = readBearerToken(request);
  const cookie = readSessionCookie(request);
  const token = bearer ?? cookie;
  return token
    ? {
        table: bearer ? 'desktop_access_tokens' : 'auth_sessions',
        tokenHash: await sha256(token)
      }
    : null;
}
