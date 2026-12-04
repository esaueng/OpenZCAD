import { admitDevelopmentE2eeWrite } from './e2eeWriteAuthorization';
import {
  isE2eeKeysEnabled,
  accountEntitlements
} from '@openzcad/cloudflare-adapters';
import { PROJECT_INVITATION_RATE_WINDOW_SECONDS } from '@openzcad/persistence';
import { toUserId, type AuthSession } from '@openzcad/shared';
import {
  isCloudflareFeatureEnabled,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import { requestClientAddressKey } from './clientAddress';
import { isDesktopAuthReady } from './readiness';
import {
  AppAttestError,
  appAttestClientDataHash,
  verifyAppAssertion,
  verifyAppAttestation
} from './appAttest';

import {
  SESSION_COOKIE_NAME,
  iosAppAttestPolicy,
  isNativeClientId,
  type IosAppAttestPolicy,
  type NativeClientId,
  readCookie,
  readBearerToken,
  readSessionCookie,
  sha256
} from './sessionCredentials';

const DEVELOPMENT_USER_ID = 'user_beta_dev';
const LOGIN_CODE_TTL_SECONDS = 10 * 60;
const LOGIN_CODE_MAX_ATTEMPTS = 5;
const LOGIN_RATE_WINDOW_SECONDS = 15 * 60;
// Codes sent per window to one email at the request of one address.
const LOGIN_REQUESTER_RATE_LIMIT = 3;
// Codes sent per window to one email across every requester.
const LOGIN_EMAIL_RATE_LIMIT = 10;
const LOGIN_IP_RATE_LIMIT = 10;
// Once an email collects this many wrong codes within the failure window,
// each of its codes allows one try instead of LOGIN_CODE_MAX_ATTEMPTS.
// A challenge's expiry bounds its latest possible failure. Count from that
// bound so late guesses cannot age out early; this conservatively retains
// failures for at most one extra code lifetime, without requiring a migration.
const LOGIN_EMAIL_FAILURE_LIMIT = 20;
const LOGIN_FAILURE_WINDOW_SECONDS = 24 * 60 * 60;
// Once an email collects this many wrong codes within the failure window it
// cools down: the shared per-email allowance sends nothing more until enough
// of those failures age out, so wrong guesses per day stay near this cap
// instead of growing with every code the shared allowance would send.
const LOGIN_EMAIL_DAILY_FAILURE_CAP = 50;
// Codes per window to one email for a browser that has signed in to it
// before (a valid known-device cookie). They come from the device's own
// allowance, never the email's shared one, so the email's owner can still
// get a code however other requesters spend the shared allowance, and while
// the email cools down. Each device's allowance is its own, and only a
// browser that once signed in to the email holds one.
const LOGIN_KNOWN_DEVICE_ALLOWANCE = 3;
// How long a known-device cookie lasts after the sign-in that set it.
const KNOWN_DEVICE_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;
const DEFAULT_SESSION_DAYS = 30;
// A browser session that keeps being used slides forward by one lifetime
// once it is past half-life, but never beyond this many days after the
// sign-in that created it. It is never shorter than the lifetime itself.
const SESSION_ABSOLUTE_CAP_DAYS = 90;
const TURNSTILE_ACTION = 'email-code';
const DESKTOP_AUTH_ATTEMPT_TTL_SECONDS = 10 * 60;
const DESKTOP_AUTH_USER_CODE_LENGTH = 8;
const DESKTOP_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const DESKTOP_AUTH_IP_RATE_LIMIT = 20;
/**
 * The iPhone and iPad app is approved without a typed code. Its approval
 * page hands a one-time proof to this scheme, which reaches the
 * `ASWebAuthenticationSession` that opened the page (the app registers no
 * URL scheme, so a link opened in Safari delivers it nowhere). The exchange
 * then needs that proof beside the PKCE verifier, so approving an attempt
 * someone else started, from a link they sent, signs nobody in. Any app can
 * open the page in its own sheet with this scheme, though, so the attempt
 * itself must come from the genuine app: see App Attest below.
 */
const IOS_CLIENT_ID = 'openzcad-ios';
const IOS_SIGN_IN_CALLBACK_SCHEME = 'openzcad-ios-sign-in';
/**
 * The client id alone proves nothing: any iOS app can send it, open the
 * real approval page in its own sheet and receive the callback above. So an
 * `openzcad-ios` attempt is created only with an Apple App Attest assertion
 * from a key Apple certified for `IOS_APP_ATTEST_APP_ID` (`<team ID>.<bundle
 * ID>`), signed over a one-time server challenge, the client id, the state
 * and the PKCE challenge (`iosStartClientData`). The key stays bound to the
 * attempt and to every token issued from it. Without the App ID configured
 * the server signs no iOS app in at all.
 */
const IOS_APP_ATTEST_CHALLENGE_TTL_SECONDS = 5 * 60;
const IOS_APP_ATTEST_IP_RATE_LIMIT = 20;
/** Base64 lengths: a key attestation is a few KiB, an assertion ~150 B. */
const IOS_APP_ATTESTATION_MAX_CHARS = 12 * 1024;
const IOS_APP_ASSERTION_MAX_CHARS = 1024;
/**
 * A code-less approval stores the proof's hash in `user_code_hash` with this
 * prefix. The typed code can no longer match it, and the exchange knows the
 * attempt needs the proof, without a schema change.
 */
const APPROVAL_PROOF_HASH_PREFIX = 'proof:';
const encoder = new TextEncoder();

type AuthenticationFailure = 'missing' | 'invalid' | 'configuration';

export class AuthenticationError extends Error {
  constructor(
    message = 'Authentication required.',
    readonly failure: AuthenticationFailure = 'missing'
  ) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export class AuthFlowError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'AuthFlowError';
  }
}

interface LoginChallengeRow {
  id: string;
  email: string;
  code_hash: string;
  attempts: number;
  expires_at: number;
  consumed_at: number | null;
  /** Wrong codes entered for this email within the failure window. */
  recent_failures?: number;
}

interface SessionRow {
  user_id: string;
  email: string | null;
  expires_at: number;
}

interface BrowserSessionRow extends SessionRow {
  created_at: number;
}

interface DesktopAuthAttemptRow {
  id: string;
  state_hash: string;
  code_challenge: string;
  client_id: string;
  user_id: string | null;
  email: string | null;
  expires_at: number;
  approved_at: number | null;
  exchanged_at: number | null;
  user_code_hash: string | null;
  /** The App Attest key an `openzcad-ios` attempt was started with. */
  app_attest_key_id?: string | null;
}

interface DesktopTokenRow extends SessionRow {
  session_id: string;
  app_attest_key_id?: string | null;
  client_id: string;
  revoked_at: number | null;
  rotated_at?: number | null;
}

export interface DesktopAuthTokenResponse {
  status: 'authorized';
  session: AuthSession;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
}

interface TurnstileResponse {
  success?: boolean;
  hostname?: string;
  action?: string;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function sha256Base64Url(value: string): Promise<string> {
  return bytesToBase64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
  );
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function hmac(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return bytesToHex(
    await crypto.subtle.sign('HMAC', key, encoder.encode(value))
  );
}

/** Opaque D1 rate-limit bucket corresponding to one sign-in email. */
export async function authEmailRateLimitBucket(
  email: string,
  pepper: string
): Promise<string> {
  return `email:${await hmac(`email:${email.trim().toLowerCase()}`, pepper)}`;
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AuthFlowError(400, 'AUTH_EMAIL_INVALID', 'Enter a valid email.');
  }
  const email = value.trim().toLowerCase();
  if (
    email.length === 0 ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new AuthFlowError(400, 'AUTH_EMAIL_INVALID', 'Enter a valid email.');
  }
  return email;
}

export function generateLoginCode(): string {
  const range = 1_000_000;
  const maximum = 0x1_0000_0000;
  const unbiasedLimit = maximum - (maximum % range);
  const random = new Uint32Array(1);
  do {
    crypto.getRandomValues(random);
  } while (random[0]! >= unbiasedLimit);
  return String(random[0]! % range).padStart(6, '0');
}

export async function hashLoginCode(
  challengeId: string,
  email: string,
  code: string,
  secret: string
): Promise<string> {
  return hmac(`openzcad-login-v1:${challengeId}:${email}:${code}`, secret);
}

async function stableUserId(email: string): Promise<AuthSession['userId']> {
  return hashedUserId('user', email);
}

async function hashedUserId(
  prefix: 'user' | 'user_anon',
  identity: string
): Promise<AuthSession['userId']> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(identity)
  );
  const suffix = Array.from(new Uint8Array(digest).slice(0, 12), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return toUserId(`${prefix}_${suffix}`);
}

async function hmacUserId(
  prefix: 'user_anon' | 'user_ai',
  identity: string,
  secret: string
): Promise<AuthSession['userId']> {
  const digest = await hmac(identity, secret);
  return toUserId(`${prefix}_${digest.slice(0, 24)}`);
}

function configuredSessionDays(env: CloudflareEnv): number {
  const requested = Number(env.AUTH_SESSION_DAYS ?? DEFAULT_SESSION_DAYS);
  return Number.isFinite(requested)
    ? Math.min(90, Math.max(1, Math.floor(requested)))
    : DEFAULT_SESSION_DAYS;
}

export function createSessionCookie(
  token: string,
  maxAgeSeconds: number
): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

/**
 * Browser sessions due a renewal on this request. Keyed by the request object
 * so the response wrapper decides, once the response is known, whether the
 * session slides at all; entries go with the request.
 */
interface RenewedBrowserSession {
  db: D1Database;
  tokenHash: string;
  threshold: number;
  expiresAt: number;
  cookie: string;
}

const renewedSessions = new WeakMap<Request, RenewedBrowserSession>();

/**
 * Slides the request's session, once, after its response is known to carry
 * the re-issued cookie, and returns that cookie. The stored expiry and the
 * browser cookie therefore move together: a response that cannot carry the
 * cookie (a 403, an upgrade) never advances the stored expiry alone. The
 * UPDATE matches only a row that still exists under the threshold, so a
 * session deleted while the request ran (sign-out in another tab, account
 * erasure) is not written back, and concurrent requests write it once. A
 * failed write never fails the response.
 */
export async function takeRenewedSessionCookie(
  request: Request
): Promise<string | null> {
  const renewed = renewedSessions.get(request);
  renewedSessions.delete(request);
  if (!renewed) {
    return null;
  }
  try {
    const result = await renewed.db
      .prepare(
        `UPDATE auth_sessions SET expires_at = ?
       WHERE token_hash = ? AND token_hash NOT GLOB 'e2ee-write:*'
         AND expires_at < ? AND expires_at < ?`
      )
      .bind(
        renewed.expiresAt,
        renewed.tokenHash,
        renewed.threshold,
        renewed.expiresAt
      )
      .run();
    return (result.meta?.changes ?? 0) > 0 ? renewed.cookie : null;
  } catch (error) {
    console.error('Browser session renewal failed.', error);
    return null;
  }
}

/** Discard a pending renewal without touching the database. */
export function dropRenewedSessionCookie(request: Request): void {
  renewedSessions.delete(request);
}

/**
 * Renewal is limited to same-origin requests, decided as the worker's
 * same-origin check does: `Sec-Fetch-Site` when the browser sends it,
 * otherwise an `Origin` that, when present, matches the app. A cross-site
 * navigation (a link to `/api/session` or a share fallback) never renews.
 */
function isSameOriginRenewalRequest(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) {
    return site === 'same-origin';
  }
  const origin = request.headers.get('origin');
  return !origin || origin === new URL(request.url).origin;
}

/**
 * Marks a browser session past half-life for sliding forward by one lifetime,
 * capped at {@link SESSION_ABSOLUTE_CAP_DAYS} after it was created. The write
 * happens in {@link takeRenewedSessionCookie}, once the response is known.
 */
function renewBrowserSession(
  request: Request,
  db: D1Database,
  lifetimeSeconds: number,
  token: string,
  tokenHash: string,
  session: BrowserSessionRow,
  timestamp: number
): void {
  const threshold = timestamp + Math.floor(lifetimeSeconds / 2);
  if (session.expires_at >= threshold) {
    return;
  }
  // A WebSocket upgrade response cannot carry a re-issued cookie, so its
  // renewal waits for the next ordinary request.
  if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    return;
  }
  if (!isSameOriginRenewalRequest(request)) {
    return;
  }
  const capSeconds = Math.max(
    SESSION_ABSOLUTE_CAP_DAYS * 24 * 60 * 60,
    lifetimeSeconds
  );
  const renewedExpiresAt = Math.min(
    timestamp + lifetimeSeconds,
    Number(session.created_at) + capSeconds
  );
  if (renewedExpiresAt <= session.expires_at) {
    return;
  }
  renewedSessions.set(request, {
    db,
    tokenHash,
    threshold,
    expiresAt: renewedExpiresAt,
    cookie: createSessionCookie(token, renewedExpiresAt - timestamp)
  });
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function turnstileSecret(env: CloudflareEnv): string | undefined {
  return env.TURNSTILE_USE_STABLE_SECRET === 'true'
    ? env.TURNSTILE_STABLE_SECRET_KEY
    : env.TURNSTILE_SECRET_KEY;
}

function emailAuthConfigured(env: CloudflareEnv): boolean {
  return Boolean(
    env.AUTH_MODE === 'email-code' &&
    env.DB &&
    env.EMAIL &&
    env.AUTH_OTP_PEPPER?.trim() &&
    env.AUTH_EMAIL_FROM?.trim() &&
    env.TURNSTILE_SITE_KEY?.trim() &&
    turnstileSecret(env)?.trim()
  );
}

export function desktopAuthFlagEnabled(env: CloudflareEnv): boolean {
  return (
    emailAuthConfigured(env) &&
    isCloudflareFeatureEnabled(env, 'DESKTOP_AUTH_ENABLED')
  );
}

export function getAuthConfig(env: CloudflareEnv): {
  mode: 'development' | 'email-code' | 'unconfigured';
  emailCodeEnabled: boolean;
  turnstileSiteKey?: string;
} {
  const mode =
    env.AUTH_MODE === 'development' || env.AUTH_MODE === 'email-code'
      ? env.AUTH_MODE
      : 'unconfigured';
  return {
    mode,
    emailCodeEnabled: emailAuthConfigured(env),
    ...(env.TURNSTILE_SITE_KEY?.trim()
      ? { turnstileSiteKey: env.TURNSTILE_SITE_KEY.trim() }
      : {})
  };
}

const QA_EMAIL = 'qa@esau.bot';
const QA_COOKIE = '__Host-openzcad_qa_turnstile';
// Every issuance expires within seven days; renewal rotates the deployment secret.
const QA_MAX_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function qaCapability(request: Request, env: CloudflareEnv) {
  if (
    env.ENVIRONMENT !== 'beta' ||
    new URL(request.url).origin !== 'https://beta.zcad.app' ||
    !env.QA_TURNSTILE_BYPASS
  )
    return null;
  try {
    const config: unknown = JSON.parse(env.QA_TURNSTILE_BYPASS);
    if (!config || typeof config !== 'object') return null;
    const { token, issuedAt, expiresAt } = config as Record<string, unknown>;
    if (
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      typeof issuedAt !== 'string' ||
      typeof expiresAt !== 'string'
    )
      return null;
    const issued = Date.parse(issuedAt);
    const expiry = Date.parse(expiresAt);
    if (
      !Number.isFinite(issued) ||
      !Number.isFinite(expiry) ||
      issued > Date.now() ||
      expiry <= Date.now() ||
      expiry <= issued ||
      expiry - issued > QA_MAX_LIFETIME_MS
    )
      return null;
    return { token, issued, expiry };
  } catch {
    return null;
  }
}

async function hasQaCapability(request: Request, env: CloudflareEnv) {
  const config = qaCapability(request, env);
  const cookie = readCookie(request, QA_COOKIE);
  return Boolean(
    config &&
    cookie &&
    constantTimeEqual(
      cookie,
      await hmac(
        `qa-turnstile-cookie:${config.issued}:${config.expiry}`,
        config.token
      )
    )
  );
}

/** Provisioned out of band; this never grants a session or skips an email code. */
export async function provisionQaTurnstileCookie(
  request: Request,
  env: CloudflareEnv
) {
  requireEmailAuth(env);
  const config = qaCapability(request, env);
  const token = readBearerToken(request);
  if (
    !config ||
    !token ||
    !constantTimeEqual(token, config.token) ||
    request.headers.get('origin') !== new URL(request.url).origin
  ) {
    throw new AuthFlowError(
      403,
      'AUTH_QA_UNAVAILABLE',
      'QA access unavailable.'
    );
  }
  const cookie = await hmac(
    `qa-turnstile-cookie:${config.issued}:${config.expiry}`,
    config.token
  );
  const maxAge = Math.floor((config.expiry - Date.now()) / 1000);
  return `${QA_COOKIE}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

export async function getBrowserAuthConfig(
  request: Request,
  env: CloudflareEnv
) {
  return {
    ...getAuthConfig(env),
    ...((await hasQaCapability(request, env))
      ? { qaTurnstileBypassEmail: QA_EMAIL }
      : {})
  };
}

export async function getDesktopAuthConfig(
  env: CloudflareEnv
): Promise<ReturnType<typeof getAuthConfig> & { desktopAuthEnabled: boolean }> {
  return {
    ...getAuthConfig(env),
    desktopAuthEnabled:
      desktopAuthFlagEnabled(env) && (await isDesktopAuthReady(env.DB))
  };
}

async function requireDesktopAuth(env: CloudflareEnv): Promise<D1Database> {
  if (
    !desktopAuthFlagEnabled(env) ||
    !env.DB ||
    !(await isDesktopAuthReady(env.DB))
  ) {
    throw new AuthFlowError(
      503,
      'DESKTOP_AUTH_UNAVAILABLE',
      'Desktop sign-in is not configured.'
    );
  }
  return env.DB;
}

/** The App ID iPhone and iPad sign-ins are attested for, or null when off. */
function iosAppAttestConfig(env: CloudflareEnv): IosAppAttestPolicy | null {
  return iosAppAttestPolicy(env);
}

function requireIosAppAttest(env: CloudflareEnv): {
  appId: string;
  allowDevelopment: boolean;
} {
  const config = iosAppAttestConfig(env);
  if (!config) {
    throw new AuthFlowError(
      503,
      'IOS_APP_ATTEST_UNAVAILABLE',
      'Signing in from the iPhone and iPad app is not available on this server.'
    );
  }
  return config;
}

function appAttestInvalid(): AuthFlowError {
  return new AuthFlowError(
    400,
    'IOS_APP_ATTEST_INVALID',
    'This copy of the OpenZCAD app could not be verified. Install it from the App Store or TestFlight and try again.'
  );
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Standard, padded, canonical base64 (what Swift's `Data` produces). */
function parseBase64Bytes(
  value: unknown,
  maxChars: number,
  exactBytes?: number
): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxChars ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    throw appAttestInvalid();
  }
  const bytes = decodeBase64(value);
  if (
    encodeBase64(bytes) !== value ||
    (exactBytes !== undefined && bytes.length !== exactBytes)
  ) {
    throw appAttestInvalid();
  }
  return bytes;
}

/** The App Attest key identifier: base64 of the key's 32-byte SHA-256. */
function parseAppAttestKeyId(value: unknown): {
  keyId: string;
  bytes: Uint8Array;
} {
  const bytes = parseBase64Bytes(value, 44, 32);
  return { keyId: value as string, bytes };
}

/** What a key attestation (`attestKey`) signs: the challenge, once. */
export function iosAttestClientData(challenge: string): string {
  return ['openzcad-ios-attest/v1', challenge].join('\n');
}

/**
 * What an `openzcad-ios` start assertion (`generateAssertion`) signs: the
 * challenge and every value the attempt is created from. Each value is
 * base64url or a fixed id, so none can contain the separator.
 */
export function iosStartClientData(fields: {
  challenge: string;
  clientId: string;
  state: string;
  codeChallenge: string;
}): string {
  return [
    'openzcad-ios-start/v1',
    fields.challenge,
    fields.clientId,
    fields.state,
    fields.codeChallenge
  ].join('\n');
}

function parseIosClientId(value: unknown): typeof IOS_CLIENT_ID {
  if (parseDesktopClientId(value) !== IOS_CLIENT_ID) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_CLIENT_INVALID',
      'App Attest is only for the iPhone and iPad app.'
    );
  }
  return IOS_CLIENT_ID;
}

/**
 * A one-time challenge for the next attestation or assertion. Anonymous, so
 * it is limited per address before it writes anything.
 */
export async function createIosAppAttestChallenge(
  request: Request,
  input: { clientId: unknown },
  env: CloudflareEnv
): Promise<{ challenge: string; expiresInSeconds: number }> {
  const db = await requireDesktopAuth(env);
  parseIosClientId(input.clientId);
  requireIosAppAttest(env);
  const timestamp = nowSeconds();
  const ipBucket = await hmac(
    `ios-attest-ip:${requestClientAddressKey(request)}`,
    env.AUTH_OTP_PEPPER!
  );
  await consumeRateLimit(
    db,
    `ios-attest-ip:${ipBucket}`,
    IOS_APP_ATTEST_IP_RATE_LIMIT,
    timestamp
  );
  const challenge = randomToken();
  await db
    .prepare(
      `INSERT INTO ios_app_attest_challenges
         (challenge_hash, created_at, expires_at)
       VALUES (?, ?, ?)`
    )
    .bind(
      await sha256(challenge),
      timestamp,
      timestamp + IOS_APP_ATTEST_CHALLENGE_TTL_SECONDS
    )
    .run();
  return {
    challenge,
    expiresInSeconds: IOS_APP_ATTEST_CHALLENGE_TTL_SECONDS
  };
}

/**
 * Takes a challenge: true once, for an unexpired challenge this server
 * issued. It is gone whether or not what it was presented with verifies.
 */
async function takeIosAppAttestChallenge(
  db: D1Database,
  value: unknown,
  timestamp: number
): Promise<string> {
  const challenge = parseBase64Url(value, 'App Attest challenge', 43);
  const result = await db
    .prepare(
      `DELETE FROM ios_app_attest_challenges
       WHERE challenge_hash = ? AND expires_at >= ?`
    )
    .bind(await sha256(challenge), timestamp)
    .run();
  if (result.meta?.changes !== 1) {
    throw new AuthFlowError(
      400,
      'IOS_APP_ATTEST_CHALLENGE_INVALID',
      'The app verification expired. Try again.'
    );
  }
  return challenge;
}

/**
 * Registers a key Apple attested for the configured App ID. Each key is
 * attested once; the app keeps its key identifier and asserts with it from
 * then on.
 */
export async function registerIosAppAttestKey(
  input: {
    clientId: unknown;
    keyId: unknown;
    challenge: unknown;
    attestation: unknown;
  },
  env: CloudflareEnv
): Promise<{ ok: true }> {
  const db = await requireDesktopAuth(env);
  parseIosClientId(input.clientId);
  const config = requireIosAppAttest(env);
  const key = parseAppAttestKeyId(input.keyId);
  const attestation = parseBase64Bytes(
    input.attestation,
    IOS_APP_ATTESTATION_MAX_CHARS
  );
  const timestamp = nowSeconds();
  const challenge = await takeIosAppAttestChallenge(
    db,
    input.challenge,
    timestamp
  );
  let verified;
  try {
    verified = await verifyAppAttestation({
      attestation,
      keyId: key.bytes,
      clientDataHash: await appAttestClientDataHash(
        iosAttestClientData(challenge)
      ),
      appId: config.appId,
      allowDevelopment: config.allowDevelopment,
      now: timestamp
    });
  } catch (error) {
    if (error instanceof AppAttestError) throw appAttestInvalid();
    throw error;
  }
  const result = await db
    .prepare(
      `INSERT INTO ios_app_attest_keys
         (key_id, app_id, public_key, environment, sign_count,
          created_at, last_used_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(key_id) DO NOTHING`
    )
    .bind(
      key.keyId,
      config.appId,
      encodeBase64(verified.publicKeySpki),
      verified.environment,
      timestamp,
      timestamp
    )
    .run();
  if (result.meta?.changes !== 1) {
    // A key is attested once; a second attestation of it is a replay.
    throw appAttestInvalid();
  }
  return { ok: true };
}

/**
 * Verifies an `openzcad-ios` start's assertion and returns the key it was
 * made with. The challenge is taken first and the key's counter must rise,
 * so neither a challenge nor an assertion is ever accepted twice.
 */
async function verifyIosStartAssertion(
  db: D1Database,
  env: CloudflareEnv,
  appAttest: unknown,
  fields: { clientId: string; state: string; codeChallenge: string },
  timestamp: number
): Promise<string> {
  const config = requireIosAppAttest(env);
  if (!appAttest || typeof appAttest !== 'object') {
    throw new AuthFlowError(
      400,
      'IOS_APP_ATTEST_REQUIRED',
      'Update OpenZCAD on this device to sign in.'
    );
  }
  const proof = appAttest as Record<string, unknown>;
  const key = parseAppAttestKeyId(proof.keyId);
  const assertion = parseBase64Bytes(
    proof.assertion,
    IOS_APP_ASSERTION_MAX_CHARS
  );
  const challenge = await takeIosAppAttestChallenge(
    db,
    proof.challenge,
    timestamp
  );
  const stored = await db
    .prepare(
      `SELECT public_key, sign_count FROM ios_app_attest_keys
       WHERE key_id = ? AND app_id = ?
         AND (environment = 'production' OR ? = 1)`
    )
    .bind(key.keyId, config.appId, config.allowDevelopment ? 1 : 0)
    .first<{ public_key: string; sign_count: number }>();
  if (!stored) {
    throw new AuthFlowError(
      400,
      'IOS_APP_ATTEST_KEY_UNKNOWN',
      'This device needs to verify the app again. Try again.'
    );
  }
  let counter: number;
  try {
    ({ counter } = await verifyAppAssertion({
      assertion,
      publicKeySpki: decodeBase64(stored.public_key),
      clientDataHash: await appAttestClientDataHash(
        iosStartClientData({ challenge, ...fields })
      ),
      appId: config.appId,
      previousCounter: stored.sign_count
    }));
  } catch (error) {
    if (error instanceof AppAttestError) throw appAttestInvalid();
    throw error;
  }
  const advanced = await db
    .prepare(
      `UPDATE ios_app_attest_keys
       SET sign_count = ?, last_used_at = ?
       WHERE key_id = ? AND app_id = ? AND sign_count < ?`
    )
    .bind(counter, timestamp, key.keyId, config.appId, counter)
    .run();
  if (advanced.meta?.changes !== 1) {
    // Another request with this counter or a later one got there first.
    throw appAttestInvalid();
  }
  return key.keyId;
}

/**
 * An `openzcad-ios` row is only good with an App Attest key that the
 * server's current policy still accepts: registered for the configured App
 * ID, and a development key only while development keys are allowed. So
 * changing `IOS_APP_ATTEST_APP_ID` or leaving development mode ends the
 * attempts and sessions the old policy admitted. The macOS app's rows
 * carry no key.
 */
async function nativeRowAttested(
  db: D1Database,
  env: CloudflareEnv,
  clientId: string,
  appAttestKeyId: string | null | undefined
): Promise<boolean> {
  if (clientId !== IOS_CLIENT_ID) return true;
  const config = iosAppAttestConfig(env);
  if (!appAttestKeyId || !config) return false;
  const key = await db
    .prepare(
      `SELECT 1 AS current FROM ios_app_attest_keys
       WHERE key_id = ? AND app_id = ?
         AND (environment = 'production' OR ? = 1)`
    )
    .bind(appAttestKeyId, config.appId, config.allowDevelopment ? 1 : 0)
    .first<{ current: number }>();
  return key !== null;
}

function requireEmailAuth(env: CloudflareEnv): asserts env is CloudflareEnv & {
  DB: D1Database;
  EMAIL: SendEmail;
  AUTH_OTP_PEPPER: string;
  AUTH_EMAIL_FROM: string;
} {
  if (!emailAuthConfigured(env)) {
    throw new AuthFlowError(
      503,
      'AUTH_UNAVAILABLE',
      'Email sign-in is not configured.'
    );
  }
}

async function verifyTurnstile(
  request: Request,
  token: string,
  challengeId: string,
  env: CloudflareEnv
): Promise<void> {
  if (!token || token.length > 2048) {
    throw new AuthFlowError(
      400,
      'AUTH_CHALLENGE_REQUIRED',
      'Complete the security check.'
    );
  }
  const secret = turnstileSecret(env);
  if (!secret?.trim()) {
    throw new AuthFlowError(
      503,
      'AUTH_UNAVAILABLE',
      'Email sign-in is not configured.'
    );
  }
  const body = new URLSearchParams({
    secret,
    response: token,
    idempotency_key: challengeId
  });
  const connectingIp = request.headers.get('cf-connecting-ip')?.trim();
  if (connectingIp) {
    body.set('remoteip', connectingIp);
  }

  let response: Response;
  try {
    response = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(10_000)
      }
    );
  } catch {
    throw new AuthFlowError(
      503,
      'AUTH_CHALLENGE_UNAVAILABLE',
      'The security check is temporarily unavailable.'
    );
  }
  let result: TurnstileResponse;
  try {
    result = (await response.json()) as TurnstileResponse;
  } catch {
    throw new AuthFlowError(
      503,
      'AUTH_CHALLENGE_UNAVAILABLE',
      'The security check is temporarily unavailable.'
    );
  }
  const expectedHostname = new URL(request.url).hostname;
  if (
    !response.ok ||
    result.success !== true ||
    result.action !== TURNSTILE_ACTION ||
    (env.ENVIRONMENT !== 'development' && result.hostname !== expectedHostname)
  ) {
    throw new AuthFlowError(
      400,
      'AUTH_CHALLENGE_INVALID',
      'The security check expired. Try again.'
    );
  }
}

async function consumeRateLimit(
  db: D1Database,
  bucket: string,
  limit: number,
  timestamp: number
): Promise<void> {
  if (!(await takeRateLimit(db, bucket, limit, timestamp))) {
    throw new AuthFlowError(
      429,
      'AUTH_RATE_LIMITED',
      'Too many login attempts. Try again later.'
    );
  }
}

/**
 * Counts one request against the bucket; false once it is over the limit.
 * A request past the limit writes nothing: the upsert only counts while the
 * window has room, so a caller that keeps going after its 429 changes no
 * row.
 */
async function takeRateLimit(
  db: D1Database,
  bucket: string,
  limit: number,
  timestamp: number
): Promise<boolean> {
  const windowStart =
    Math.floor(timestamp / LOGIN_RATE_WINDOW_SECONDS) *
    LOGIN_RATE_WINDOW_SECONDS;
  const counted = await db
    .prepare(
      `INSERT INTO auth_rate_limits (bucket, window_start, request_count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         window_start = excluded.window_start,
         request_count = CASE
           WHEN auth_rate_limits.window_start = excluded.window_start
             THEN auth_rate_limits.request_count + 1
           ELSE 1
         END
       WHERE auth_rate_limits.window_start != excluded.window_start
         OR auth_rate_limits.request_count < ?
       RETURNING request_count`
    )
    .bind(bucket, windowStart, limit)
    .first<{ request_count: number }>();
  return counted !== null && counted.request_count <= limit;
}

/**
 * Charges one code to the email. A browser with a known-device cookie for
 * this email draws on that device's own allowance; every other requester
 * shares the email's allowance, which sends nothing while the email cools
 * down.
 */
async function takeEmailAllowance(
  db: D1Database,
  email: string,
  emailBucket: string,
  knownDeviceId: string | null,
  timestamp: number
): Promise<boolean> {
  if (knownDeviceId) {
    return takeRateLimit(
      db,
      authKnownDeviceAllowanceBucket(emailBucket, knownDeviceId),
      LOGIN_KNOWN_DEVICE_ALLOWANCE,
      timestamp
    );
  }
  const failures = await db
    .prepare(
      `SELECT COALESCE(SUM(attempts), 0) AS email_failures
       FROM auth_email_challenges
       WHERE email = ? AND expires_at >= ?`
    )
    .bind(email, timestamp - LOGIN_FAILURE_WINDOW_SECONDS)
    .first<{ email_failures: number }>();
  if ((failures?.email_failures ?? 0) >= LOGIN_EMAIL_DAILY_FAILURE_CAP) {
    return false;
  }
  return takeRateLimit(db, emailBucket, LOGIN_EMAIL_RATE_LIMIT, timestamp);
}

/** A known device's own allowance bucket under an email's rate-limit bucket. */
export function authKnownDeviceAllowanceBucket(
  emailBucket: string,
  deviceId: string
): string {
  return `${emailBucket}:device:${deviceId}`;
}

export const KNOWN_DEVICE_COOKIE_NAME = '__Host-openzcad_known_device';

async function knownDeviceMac(
  emailBucket: string,
  deviceId: string,
  expiresAt: number,
  pepper: string
): Promise<string> {
  return hmac(
    `openzcad-known-device-v1\n${emailBucket}\n${deviceId}\n${expiresAt}`,
    pepper
  );
}

/**
 * The known-device cookie a successful sign-in sets: a random device id and
 * expiry, signed with the pepper and bound to the email's opaque bucket, so
 * it names no email and works for no other one. Kept across sign-out; a
 * sign-in to another email replaces it.
 */
async function createKnownDeviceCookie(
  emailBucket: string,
  pepper: string,
  timestamp: number
): Promise<string> {
  const deviceId = randomToken(16);
  const expiresAt = timestamp + KNOWN_DEVICE_MAX_AGE_SECONDS;
  const mac = await knownDeviceMac(emailBucket, deviceId, expiresAt, pepper);
  return `${KNOWN_DEVICE_COOKIE_NAME}=${deviceId}.${expiresAt}.${mac}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${KNOWN_DEVICE_MAX_AGE_SECONDS}`;
}

/** The request's known-device id for this email, or null. */
async function knownDeviceId(
  request: Request,
  emailBucket: string,
  pepper: string,
  timestamp: number
): Promise<string | null> {
  const value = readCookie(request, KNOWN_DEVICE_COOKIE_NAME);
  const match =
    value && /^([A-Za-z0-9_-]{22})\.(\d{1,12})\.([0-9a-f]{64})$/.exec(value);
  if (!match) return null;
  const [, deviceId, expiry, mac] = match;
  const expiresAt = Number(expiry);
  if (expiresAt < timestamp) return null;
  const expected = await knownDeviceMac(
    emailBucket,
    deviceId!,
    expiresAt,
    pepper
  );
  return constantTimeEqual(mac!, expected) ? deviceId! : null;
}

/** Deletes up to one batch of each; true while a table may have more. */
async function cleanExpiredAuthRows(
  db: D1Database,
  timestamp: number
): Promise<boolean> {
  const staleWindow =
    timestamp -
    Math.max(
      LOGIN_RATE_WINDOW_SECONDS,
      PROJECT_INVITATION_RATE_WINDOW_SECONDS
    ) *
      2;
  const results = await db.batch([
    // Spent codes stay for a failure window: their attempt counts are the
    // email's record of recent wrong codes.
    db
      .prepare(
        `DELETE FROM auth_email_challenges
         WHERE id IN (
           SELECT id FROM auth_email_challenges
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp - LOGIN_FAILURE_WINDOW_SECONDS),
    db
      .prepare(
        `DELETE FROM auth_sessions
         WHERE token_hash IN (
           SELECT token_hash FROM auth_sessions
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp),
    db
      .prepare(
        `DELETE FROM auth_rate_limits
         WHERE bucket IN (
           SELECT bucket FROM auth_rate_limits
           WHERE window_start < ?
           LIMIT 100
         )`
      )
      .bind(staleWindow)
  ]);
  return results.some(
    (result) => (result.meta?.changes ?? 0) >= EXPIRED_ROW_BATCH
  );
}

const EMAIL_FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const EMAIL_MONO_FONT =
  "ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";

// The sign-in email has to read in light and dark mail apps alike. It is
// light by default, which clients that invert for dark mode (Gmail, Outlook)
// recolour cleanly because it carries no images and no tinted text; clients
// that honour prefers-color-scheme (Apple Mail, iOS Mail) get the dark
// overrides instead. The code is one unbroken run of digits — spacing comes
// from letter-spacing, never from characters — so a copy, a double-click or
// the user-select:all click always yields exactly the six digits.
export function loginEmail(code: string): {
  subject: string;
  text: string;
  html: string;
} {
  const minutes = Math.round(LOGIN_CODE_TTL_SECONDS / 60);
  const validity = `It expires in ${minutes} minutes and works once.`;
  const subject = `${code} is your OpenZCAD sign-in code`;
  const text = [
    'Your OpenZCAD sign-in code:',
    '',
    code,
    '',
    `Enter it in OpenZCAD to sign in. ${validity}`,
    '',
    'Didn’t request this? You can ignore this email.'
  ].join('\n');
  const html = [
    '<!doctype html><html lang="en"><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    '<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">',
    `<title>${subject}</title>`,
    '<style>',
    ':root{color-scheme:light dark;supported-color-schemes:light dark}',
    '@media (prefers-color-scheme:dark){',
    '.oz-page{background:#16181b!important}',
    '.oz-ink{color:#ebedef!important}',
    '.oz-muted{color:#a3aab3!important}',
    '.oz-code{background:#22262b!important;border-color:#3a4048!important;color:#ffffff!important}',
    '.oz-rule{border-color:#2e3339!important}',
    '}',
    '</style></head>',
    '<body class="oz-page" style="margin:0;padding:0;background:#ffffff">',
    // Inbox preview text, padded so the preview stops there instead of
    // running on into the body copy.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${validity}${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>`,
    '<table role="presentation" class="oz-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff">',
    '<tr><td align="center" style="padding:40px 24px">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:440px">',
    `<tr><td class="oz-ink" style="font:600 15px/1.4 ${EMAIL_FONT};color:#101215">OpenZCAD</td></tr>`,
    `<tr><td class="oz-muted" style="padding-top:32px;font:15px/1.5 ${EMAIL_FONT};color:#4c535d">Your sign-in code</td></tr>`,
    '<tr><td style="padding-top:10px">',
    `<div class="oz-code" style="display:inline-block;padding:14px 14px 14px 20px;background:#f2f4f7;border:1px solid #d9dde3;border-radius:6px;font:600 36px/1 ${EMAIL_MONO_FONT};letter-spacing:0.18em;color:#101215;-webkit-user-select:all;user-select:all">${code}</div>`,
    '</td></tr>',
    `<tr><td class="oz-muted" style="padding-top:16px;font:15px/1.5 ${EMAIL_FONT};color:#4c535d">Enter it in OpenZCAD to sign in. ${validity}</td></tr>`,
    '<tr><td class="oz-rule" style="padding-top:32px;border-bottom:1px solid #e3e6ea;font-size:0;line-height:0">&nbsp;</td></tr>',
    `<tr><td class="oz-muted" style="padding-top:16px;font:13px/1.5 ${EMAIL_FONT};color:#5d6570">Didn’t request this? You can ignore this email.</td></tr>`,
    '</table></td></tr></table></body></html>'
  ].join('');
  return { subject, text, html };
}

export async function startEmailLogin(
  request: Request,
  input: { email: unknown; turnstileToken: unknown },
  env: CloudflareEnv
): Promise<{ challengeId: string; expiresInSeconds: number }> {
  requireEmailAuth(env);
  const email = normalizeEmail(input.email);
  const turnstileToken =
    typeof input.turnstileToken === 'string' ? input.turnstileToken : '';
  const attemptId = crypto.randomUUID();
  if (email !== QA_EMAIL || !(await hasQaCapability(request, env))) {
    await verifyTurnstile(request, turnstileToken, attemptId, env);
  }

  const timestamp = nowSeconds();
  const connectingIp = requestClientAddressKey(request);
  const [emailBucket, ipBucket, requesterKey] = await Promise.all([
    authEmailRateLimitBucket(email, env.AUTH_OTP_PEPPER),
    hmac(`ip:${connectingIp}`, env.AUTH_OTP_PEPPER),
    hmac(`email-ip:${email}\n${connectingIp}`, env.AUTH_OTP_PEPPER)
  ]);
  // The challenge ID carries an opaque tag of who asked for it, so a
  // throttled repeat can hand that requester back its own pending code.
  const requesterTag = requesterKey.slice(0, 16);
  const challengeId = `${requesterTag}.${attemptId}`;
  await cleanExpiredAuthRows(env.DB, timestamp);
  const [requesterAllowed] = await Promise.all([
    takeRateLimit(
      env.DB,
      `${emailBucket}:ip:${requesterKey}`,
      LOGIN_REQUESTER_RATE_LIMIT,
      timestamp
    ),
    consumeRateLimit(env.DB, `ip:${ipBucket}`, LOGIN_IP_RATE_LIMIT, timestamp)
  ]);
  // A throttled request is answered like a sent code but sends nothing: a
  // repeat gets the requester's own pending code back, and nobody is told
  // that other people's requests used up the address's allowance. A
  // requester past its own limit is not charged to the email's shared
  // ceiling, and neither limit voids a pending code.
  if (
    !requesterAllowed ||
    !(await takeEmailAllowance(
      env.DB,
      email,
      emailBucket,
      await knownDeviceId(request, emailBucket, env.AUTH_OTP_PEPPER, timestamp),
      timestamp
    ))
  ) {
    const pending = await env.DB.prepare(
      `SELECT id, expires_at
       FROM auth_email_challenges
       WHERE email = ? AND id LIKE ?
         AND consumed_at IS NULL AND expires_at >= ?
         AND attempts < CASE
           WHEN (SELECT COALESCE(SUM(recent.attempts), 0)
                 FROM auth_email_challenges AS recent
                 WHERE recent.email = auth_email_challenges.email
                   AND recent.expires_at >= ?) >= ? THEN 1
           ELSE ?
         END
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`
    )
      .bind(
        email,
        `${requesterTag}.%`,
        timestamp,
        timestamp - LOGIN_FAILURE_WINDOW_SECONDS,
        LOGIN_EMAIL_FAILURE_LIMIT,
        LOGIN_CODE_MAX_ATTEMPTS
      )
      .first<{ id: string; expires_at: number }>();
    return pending
      ? {
          challengeId: pending.id,
          expiresInSeconds: pending.expires_at - timestamp
        }
      : { challengeId, expiresInSeconds: LOGIN_CODE_TTL_SECONDS };
  }

  const code = generateLoginCode();
  const codeHash = await hashLoginCode(
    challengeId,
    email,
    code,
    env.AUTH_OTP_PEPPER
  );
  const expiresAt = timestamp + LOGIN_CODE_TTL_SECONDS;
  await env.DB.prepare(
    `INSERT INTO auth_email_challenges
         (id, email, code_hash, attempts, created_at, expires_at, consumed_at)
       VALUES (?, ?, ?, 0, ?, ?, NULL)`
  )
    .bind(challengeId, email, codeHash, timestamp, expiresAt)
    .run();

  try {
    await env.EMAIL.send({
      to: email,
      from: { email: env.AUTH_EMAIL_FROM, name: 'OpenZCAD' },
      ...loginEmail(code)
    });
  } catch (error) {
    await env.DB.prepare(`DELETE FROM auth_email_challenges WHERE id = ?`)
      .bind(challengeId)
      .run();
    console.error(
      'Email code delivery failed.',
      error instanceof Error ? error.name : 'UnknownError'
    );
    throw new AuthFlowError(
      503,
      'AUTH_EMAIL_UNAVAILABLE',
      'The sign-in email could not be sent. Try again later.'
    );
  }

  return {
    challengeId,
    expiresInSeconds: LOGIN_CODE_TTL_SECONDS
  };
}

function parseLoginCode(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{6}$/.test(value.trim())) {
    throw new AuthFlowError(
      400,
      'AUTH_CODE_INVALID',
      'Enter the six-digit code from your email.'
    );
  }
  return value.trim();
}

function parseChallengeId(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 64) {
    throw new AuthFlowError(
      400,
      'AUTH_CODE_INVALID',
      'The login code is invalid or expired.'
    );
  }
  return value;
}

export async function verifyEmailLogin(
  input: { challengeId: unknown; code: unknown },
  env: CloudflareEnv
): Promise<{
  session: AuthSession;
  cookie: string;
  knownDeviceCookie: string;
}> {
  requireEmailAuth(env);
  const challengeId = parseChallengeId(input.challengeId);
  const code = parseLoginCode(input.code);
  const timestamp = nowSeconds();
  const challenge = await env.DB.prepare(
    `SELECT id, email, code_hash, attempts, expires_at, consumed_at,
       (SELECT COALESCE(SUM(recent.attempts), 0)
        FROM auth_email_challenges AS recent
        WHERE recent.email = auth_email_challenges.email
          AND recent.expires_at >= ?) AS recent_failures
     FROM auth_email_challenges
     WHERE id = ?`
  )
    .bind(timestamp - LOGIN_FAILURE_WINDOW_SECONDS, challengeId)
    .first<LoginChallengeRow>();
  if (!challenge || challenge.consumed_at !== null) {
    throw new AuthFlowError(
      400,
      'AUTH_CODE_INVALID',
      'The login code is invalid or expired.'
    );
  }
  if (challenge.expires_at < timestamp) {
    await env.DB.prepare(
      `UPDATE auth_email_challenges SET consumed_at = ? WHERE id = ?`
    )
      .bind(timestamp, challengeId)
      .run();
    throw new AuthFlowError(
      400,
      'AUTH_CODE_EXPIRED',
      'The login code expired. Request a new one.'
    );
  }
  // Attempts only ever count wrong codes. Past the email's failure limit a
  // code allows one try: that still lets its owner, who reads the code, sign
  // in, while a guesser needs a fresh code, and an email to the owner, for
  // every guess.
  const maxAttempts =
    (challenge.recent_failures ?? 0) >= LOGIN_EMAIL_FAILURE_LIMIT
      ? 1
      : LOGIN_CODE_MAX_ATTEMPTS;
  if (challenge.attempts >= maxAttempts) {
    throw new AuthFlowError(
      429,
      'AUTH_CODE_LOCKED',
      'Too many incorrect codes. Request a new one.'
    );
  }

  const expectedHash = await hashLoginCode(
    challenge.id,
    challenge.email,
    code,
    env.AUTH_OTP_PEPPER
  );
  const codeMatches = constantTimeEqual(challenge.code_hash, expectedHash);
  if (!codeMatches) {
    await env.DB.prepare(
      `UPDATE auth_email_challenges
       SET attempts = attempts + 1
       WHERE id = ?
         AND consumed_at IS NULL
         AND attempts < ?
         AND expires_at >= ?`
    )
      .bind(challengeId, maxAttempts, timestamp)
      .run();
    throw new AuthFlowError(
      400,
      'AUTH_CODE_INVALID',
      'The login code is invalid or expired.'
    );
  }
  const legacyOwnerEmail = env.AUTH_LEGACY_OWNER_EMAIL?.trim().toLowerCase();
  const userId =
    legacyOwnerEmail && challenge.email === legacyOwnerEmail
      ? toUserId(DEVELOPMENT_USER_ID)
      : await stableUserId(challenge.email);
  const sessionTokenBytes = new Uint8Array(32);
  crypto.getRandomValues(sessionTokenBytes);
  const sessionToken = bytesToBase64Url(sessionTokenBytes);
  const tokenHash = await sha256(sessionToken);
  const maxAgeSeconds = configuredSessionDays(env) * 24 * 60 * 60;
  const expiresAt = timestamp + maxAgeSeconds;
  // Write the tier's limits with the row. The quota triggers read them, and
  // the column defaults (2 GiB) would otherwise hold until a refresh, which
  // a warm isolate's once-only bulk sync never repeats for a new account.
  const limits = accountEntitlements(env, challenge.email);
  const decision = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users
           (id, email, created_at, artifact_limit_bytes, project_limit,
            project_storage_limit_bytes)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email,
           artifact_limit_bytes = excluded.artifact_limit_bytes,
           project_limit = excluded.project_limit,
           project_storage_limit_bytes = excluded.project_storage_limit_bytes`
    ).bind(
      userId,
      challenge.email,
      new Date().toISOString(),
      limits.storageLimitBytes,
      limits.projectLimit,
      limits.storageLimitBytes
    ),
    env.DB.prepare(
      `INSERT INTO auth_sessions
           (token_hash, user_id, created_at, expires_at)
         SELECT ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM auth_email_challenges
           WHERE id = ? AND email = ? AND consumed_at IS NULL
             AND attempts < ? AND expires_at >= ?
         )`
    ).bind(
      tokenHash,
      userId,
      timestamp,
      expiresAt,
      challengeId,
      challenge.email,
      maxAttempts,
      timestamp
    ),
    // The session claim and every sibling's consumption share one transaction.
    // Another correct code can create no session after this batch commits.
    env.DB.prepare(
      `UPDATE auth_email_challenges
         SET consumed_at = ?
         WHERE email = ? AND consumed_at IS NULL
           AND EXISTS (
             SELECT 1 FROM auth_sessions WHERE token_hash = ?
           )`
    ).bind(timestamp, challenge.email, tokenHash)
  ]);
  if (decision[1]?.meta?.changes !== 1) {
    throw new AuthFlowError(
      400,
      'AUTH_CODE_INVALID',
      'The login code is invalid or expired.'
    );
  }
  const session: AuthSession = {
    userId,
    displayName: challenge.email.split('@')[0] || challenge.email,
    email: challenge.email,
    mode: 'email-code'
  };
  return {
    session,
    cookie: createSessionCookie(sessionToken, maxAgeSeconds),
    knownDeviceCookie: await createKnownDeviceCookie(
      await authEmailRateLimitBucket(challenge.email, env.AUTH_OTP_PEPPER),
      env.AUTH_OTP_PEPPER,
      timestamp
    )
  };
}

function parseDesktopClientId(value: unknown): NativeClientId {
  if (!isNativeClientId(value)) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_CLIENT_INVALID',
      'The desktop client is not supported.'
    );
  }
  return value;
}

function parseBase64Url(
  value: unknown,
  label: string,
  minimum: number,
  maximum = minimum
): string {
  if (
    typeof value !== 'string' ||
    value.length < minimum ||
    value.length > maximum ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      `The desktop ${label} is invalid.`
    );
  }
  return value;
}

function parseDesktopAttemptId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 16 ||
    value.length > 64 ||
    !/^[A-Za-z0-9-]+$/.test(value)
  ) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The desktop sign-in attempt is invalid.'
    );
  }
  return value;
}

function normalizeDesktopUserCode(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID_CODE',
      'Enter the code shown in the OpenZCAD app.'
    );
  }
  const normalized = value.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(normalized)) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID_CODE',
      'Enter the 8-character code shown in the OpenZCAD app.'
    );
  }
  return normalized;
}

function desktopUserCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(DESKTOP_AUTH_USER_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const byte of bytes) {
    code += alphabet[byte % alphabet.length];
  }
  return code;
}

function desktopSession(
  row: { user_id: string; email: string },
  env: CloudflareEnv
): AuthSession {
  return {
    userId: toUserId(row.user_id),
    displayName: row.email.split('@')[0] || row.email,
    email: row.email,
    entitlements: accountEntitlements(env, row.email),
    mode: 'email-code'
  };
}

/** The `LIMIT` of each expired-row cleanup statement below. */
const EXPIRED_ROW_BATCH = 100;
const EXPIRED_ROW_PURGE_BATCHES = 50;

/**
 * Reclaims expired sign-in rows from the scheduled handler: email codes,
 * sessions and stale login windows, and desktop sign-in attempts and tokens.
 * Desktop sign-in start no longer cleans these itself, so an anonymous
 * caller cannot cause D1 writes there. Bounded per run; anything left goes
 * on the next one.
 */
export async function purgeExpiredAuthRows(
  env: CloudflareEnv,
  timestamp = nowSeconds()
): Promise<void> {
  const db = env.DB;
  if (!db) return;
  const desktopTables = await isDesktopAuthReady(db);
  for (let batch = 0; batch < EXPIRED_ROW_PURGE_BATCHES; batch += 1) {
    const authMore = await cleanExpiredAuthRows(db, timestamp);
    const desktopMore = desktopTables
      ? await cleanExpiredDesktopAuthRows(db, timestamp)
      : false;
    if (!authMore && !desktopMore) return;
  }
}

/** Deletes up to one batch of each; true while a table may have more. */
async function cleanExpiredDesktopAuthRows(
  db: D1Database,
  timestamp: number
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `DELETE FROM desktop_auth_attempts
         WHERE id IN (
           SELECT id FROM desktop_auth_attempts
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp),
    db
      .prepare(
        `DELETE FROM desktop_access_tokens
         WHERE token_hash IN (
           SELECT token_hash FROM desktop_access_tokens
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp),
    db
      .prepare(
        `DELETE FROM desktop_refresh_tokens
         WHERE token_hash IN (
           SELECT token_hash FROM desktop_refresh_tokens
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp),
    db
      .prepare(
        `DELETE FROM ios_app_attest_challenges
         WHERE challenge_hash IN (
           SELECT challenge_hash FROM ios_app_attest_challenges
           WHERE expires_at < ?
           LIMIT 100
         )`
      )
      .bind(timestamp)
  ]);
  return results.some(
    (result) => (result.meta?.changes ?? 0) >= EXPIRED_ROW_BATCH
  );
}

export async function startDesktopAuthorization(
  request: Request,
  input: {
    clientId: unknown;
    state: unknown;
    codeChallenge: unknown;
    /** `'callback'`: an iOS build that takes the one-tap approval's callback. */
    approval?: unknown;
    /**
     * `openzcad-ios` only, and required for it: `{ keyId, challenge,
     * assertion }`, an App Attest assertion over `iosStartClientData`.
     */
    appAttest?: unknown;
  },
  env: CloudflareEnv
): Promise<{
  attemptId: string;
  browserUrl: string;
  expiresInSeconds: number;
  userCode: string;
}> {
  const db = await requireDesktopAuth(env);
  const clientId = parseDesktopClientId(input.clientId);
  const state = parseBase64Url(input.state, 'state', 43);
  const codeChallenge = parseBase64Url(
    input.codeChallenge,
    'PKCE challenge',
    43
  );
  const timestamp = nowSeconds();
  const connectingIp = requestClientAddressKey(request);
  const ipBucket = await hmac(
    `desktop-ip:${connectingIp}`,
    env.AUTH_OTP_PEPPER!
  );
  // Expired rows are reclaimed by the scheduled `purgeExpiredAuthRows`, so
  // an anonymous caller past its allowance causes no D1 write here.
  await consumeRateLimit(
    db,
    `desktop-ip:${ipBucket}`,
    DESKTOP_AUTH_IP_RATE_LIMIT,
    timestamp
  );
  // The genuine iPhone and iPad app, proven before any attempt exists.
  const appAttestKeyId =
    clientId === IOS_CLIENT_ID
      ? await verifyIosStartAssertion(
          db,
          env,
          input.appAttest,
          { clientId, state, codeChallenge },
          timestamp
        )
      : null;
  const attemptId = crypto.randomUUID();
  const userCode = desktopUserCode();
  await db
    .prepare(
      `INSERT INTO desktop_auth_attempts
         (id, state_hash, code_challenge, client_id, user_id, user_code_hash,
          created_at, expires_at, approved_at, exchanged_at,
          app_attest_key_id)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?)`
    )
    .bind(
      attemptId,
      await sha256(state),
      codeChallenge,
      clientId,
      await sha256(userCode),
      timestamp,
      timestamp + DESKTOP_AUTH_ATTEMPT_TTL_SECONDS,
      appAttestKeyId
    )
    .run();

  const browserUrl = new URL('/', request.url);
  browserUrl.searchParams.set('desktopAuth', attemptId);
  // Tells the page to offer the one-tap approval, only to an iOS build that
  // asked for it: an older build shows a code and polls without a proof.
  // The flag only picks the page's form; the server decides from the
  // attempt's own client which approval counts.
  if (clientId === IOS_CLIENT_ID && input.approval === 'callback') {
    browserUrl.searchParams.set('nativeApp', 'ios');
  }
  return {
    attemptId,
    browserUrl: browserUrl.toString(),
    expiresInSeconds: DESKTOP_AUTH_ATTEMPT_TTL_SECONDS,
    userCode
  };
}

export async function approveDesktopAuthorization(
  input: { attemptId: unknown; userCode: unknown },
  session: AuthSession,
  env: CloudflareEnv
): Promise<{ ok: true; callbackUrl?: string }> {
  const db = await requireDesktopAuth(env);
  const attemptId = parseDesktopAttemptId(input.attemptId);
  if (input.userCode === undefined || input.userCode === null) {
    return approveIosAuthorization(db, env, attemptId, session);
  }
  const userCodeHash = await sha256(normalizeDesktopUserCode(input.userCode));
  const timestamp = nowSeconds();
  const result = await db
    .prepare(
      `UPDATE desktop_auth_attempts
       SET user_id = ?, approved_at = ?
       WHERE id = ?
         AND client_id != ?
         AND user_code_hash = ?
         AND expires_at >= ?
         AND exchanged_at IS NULL
         AND approved_at IS NULL AND user_id IS NULL`
    )
    .bind(
      session.userId,
      timestamp,
      attemptId,
      // An iOS attempt is approved only by its one-time proof, below.
      IOS_CLIENT_ID,
      userCodeHash,
      timestamp
    )
    .run();
  if (result.meta?.changes !== 1) {
    // The same browser can retry after losing a successful response.
    const approved = await db
      .prepare(
        `SELECT 1 AS approved FROM desktop_auth_attempts
       WHERE id = ? AND client_id != ? AND user_code_hash = ?
         AND user_id = ? AND approved_at IS NOT NULL
         AND expires_at >= ? AND exchanged_at IS NULL`
      )
      .bind(attemptId, IOS_CLIENT_ID, userCodeHash, session.userId, timestamp)
      .first<{ approved: number }>();
    if (approved) return { ok: true };
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The desktop sign-in attempt is invalid or expired.'
    );
  }
  return { ok: true };
}

/**
 * The iPhone and iPad app's approval: no typed code, a one-time proof sent
 * back to the app's sign-in sheet instead. An attempt is approved once, by
 * one account, and its proof never changes afterwards.
 *
 * Only an attempt started with an App Attest assertion qualifies (see
 * `IOS_CLIENT_ID`), so the proof is only ever minted for the genuine app.
 *
 * It sets `user_id` and the proof's hash but leaves `approved_at` empty, so
 * a Worker from before this flow (a rollback) sees the attempt as still
 * pending and can never redeem it without the proof. The exchange below
 * treats a proof-marked attempt with a `user_id` as approved.
 */
async function approveIosAuthorization(
  db: D1Database,
  env: CloudflareEnv,
  attemptId: string,
  session: AuthSession
): Promise<{ ok: true; callbackUrl: string }> {
  const timestamp = nowSeconds();
  const attempt = await db
    .prepare(
      `SELECT app_attest_key_id FROM desktop_auth_attempts
       WHERE id = ? AND client_id = ?`
    )
    .bind(attemptId, IOS_CLIENT_ID)
    .first<{ app_attest_key_id: string | null }>();
  if (
    !attempt ||
    !(await nativeRowAttested(
      db,
      env,
      IOS_CLIENT_ID,
      attempt.app_attest_key_id
    ))
  ) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The app sign-in attempt is invalid or expired. Start again in the app.'
    );
  }
  const proof = randomToken();
  const result = await db
    .prepare(
      `UPDATE desktop_auth_attempts
       SET user_id = ?, user_code_hash = ?
       WHERE id = ?
         AND client_id = ?
         AND app_attest_key_id IS NOT NULL
         AND expires_at >= ?
         AND exchanged_at IS NULL
         AND approved_at IS NULL
         AND user_id IS NULL`
    )
    .bind(
      session.userId,
      APPROVAL_PROOF_HASH_PREFIX + (await sha256(proof)),
      attemptId,
      IOS_CLIENT_ID,
      timestamp
    )
    .run();
  if (result.meta?.changes !== 1) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The app sign-in attempt is invalid or expired. Start again in the app.'
    );
  }
  const callback = new URL(`${IOS_SIGN_IN_CALLBACK_SCHEME}://approved`);
  callback.searchParams.set('attempt', attemptId);
  callback.searchParams.set('proof', proof);
  return { ok: true, callbackUrl: callback.toString() };
}

function issueDesktopTokens(
  row: { user_id: string; email: string },
  env: CloudflareEnv,
  timestamp: number
): DesktopAuthTokenResponse & { sessionId: string } {
  const maxAgeSeconds = configuredSessionDays(env) * 24 * 60 * 60;
  return {
    status: 'authorized',
    session: desktopSession(row, env),
    sessionId: crypto.randomUUID(),
    accessToken: randomToken(),
    accessExpiresAt: timestamp + DESKTOP_ACCESS_TOKEN_TTL_SECONDS,
    refreshToken: randomToken(),
    refreshExpiresAt: timestamp + maxAgeSeconds
  };
}

export async function exchangeDesktopAuthorization(
  input: {
    attemptId: unknown;
    clientId: unknown;
    state: unknown;
    verifier: unknown;
    proof?: unknown;
  },
  env: CloudflareEnv
): Promise<{ status: 'pending' } | DesktopAuthTokenResponse> {
  const db = await requireDesktopAuth(env);
  const attemptId = parseDesktopAttemptId(input.attemptId);
  const clientId = parseDesktopClientId(input.clientId);
  const state = parseBase64Url(input.state, 'state', 43);
  const verifier = parseBase64Url(input.verifier, 'PKCE verifier', 43, 128);
  const proof =
    input.proof === undefined || input.proof === null
      ? null
      : parseBase64Url(input.proof, 'approval proof', 43);
  const timestamp = nowSeconds();
  const row = await db
    .prepare(
      `SELECT a.id, a.state_hash, a.code_challenge, a.client_id, a.user_id,
              u.email, a.expires_at, a.approved_at, a.exchanged_at,
              a.user_code_hash, a.app_attest_key_id
       FROM desktop_auth_attempts a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.id = ?`
    )
    .bind(attemptId)
    .first<DesktopAuthAttemptRow>();
  if (
    !row ||
    row.client_id !== clientId ||
    !(await nativeRowAttested(db, env, clientId, row.app_attest_key_id)) ||
    !constantTimeEqual(row.state_hash, await sha256(state)) ||
    !constantTimeEqual(row.code_challenge, await sha256Base64Url(verifier))
  ) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The desktop sign-in attempt is invalid.'
    );
  }
  if (row.expires_at < timestamp) {
    throw new AuthFlowError(
      410,
      'DESKTOP_AUTH_EXPIRED',
      'The desktop sign-in attempt expired. Start again.'
    );
  }
  const needsProof =
    row.user_code_hash?.startsWith(APPROVAL_PROOF_HASH_PREFIX) === true;
  // A one-tap approval leaves `approved_at` empty (see
  // `approveIosAuthorization`); its `user_id` is the approval.
  const approved = needsProof ? row.user_id !== null : row.approved_at !== null;
  if (!approved || !row.user_id || !row.email) {
    return { status: 'pending' };
  }
  if (needsProof && proof === null) {
    // Approved on a page the app's sheet did not see: whoever polls without
    // the proof learns nothing more than that the attempt is still waiting.
    return { status: 'pending' };
  }
  if (
    proof !== null &&
    (!needsProof ||
      !constantTimeEqual(
        row.user_code_hash!,
        APPROVAL_PROOF_HASH_PREFIX + (await sha256(proof))
      ))
  ) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_INVALID',
      'The desktop sign-in attempt is invalid.'
    );
  }
  if (row.exchanged_at !== null) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_CONSUMED',
      'The desktop sign-in attempt was already used.'
    );
  }

  const issued = issueDesktopTokens(
    { user_id: row.user_id, email: row.email },
    env,
    timestamp
  );
  const accessHash = await sha256(issued.accessToken);
  const refreshHash = await sha256(issued.refreshToken);
  const results = await db.batch([
    db
      .prepare(
        `UPDATE desktop_auth_attempts
         SET exchanged_at = ?
         WHERE id = ? AND exchanged_at IS NULL AND expires_at >= ?
           AND user_id = ? AND user_code_hash IS ?
           AND (approved_at IS NOT NULL OR user_code_hash LIKE 'proof:%')`
      )
      // Consumes only the approval this exchange checked.
      .bind(timestamp, attemptId, timestamp, row.user_id, row.user_code_hash),
    // Chain both inserts to the single winning consume in this transaction.
    db
      .prepare(
        `INSERT INTO desktop_access_tokens
           (token_hash, session_id, user_id, client_id,
            created_at, expires_at, revoked_at, app_attest_key_id)
         SELECT ?, ?, ?, ?, ?, ?, NULL, ? WHERE changes() = 1`
      )
      .bind(
        accessHash,
        issued.sessionId,
        row.user_id,
        clientId,
        timestamp,
        issued.accessExpiresAt,
        row.app_attest_key_id ?? null
      ),
    db
      .prepare(
        `INSERT INTO desktop_refresh_tokens
           (token_hash, session_id, user_id, client_id,
            created_at, expires_at, rotated_at, revoked_at,
            app_attest_key_id)
         SELECT ?, ?, ?, ?, ?, ?, NULL, NULL, ? WHERE changes() = 1`
      )
      .bind(
        refreshHash,
        issued.sessionId,
        row.user_id,
        clientId,
        timestamp,
        issued.refreshExpiresAt,
        row.app_attest_key_id ?? null
      )
  ]);
  if (results[0]?.meta?.changes !== 1) {
    throw new AuthFlowError(
      400,
      'DESKTOP_AUTH_CONSUMED',
      'The desktop sign-in attempt was already used.'
    );
  }
  const { sessionId: _, ...response } = issued;
  return response;
}

async function revokeDesktopSession(
  db: D1Database,
  sessionId: string,
  timestamp: number,
  accessTokenHash?: string
): Promise<void> {
  // A logout carries its live access token into the transaction. Revoke
  // refresh tokens first so that the second statement can check it too.
  const liveCredential = accessTokenHash
    ? `AND EXISTS (
         SELECT 1 FROM desktop_access_tokens credential
         JOIN users ON users.id = credential.user_id
         WHERE credential.token_hash = ? AND credential.session_id = ?
           AND credential.expires_at >= ? AND credential.revoked_at IS NULL
           AND users.email IS NOT NULL
       )`
    : '';
  const binds = accessTokenHash ? [accessTokenHash, sessionId, timestamp] : [];
  const results = await db.batch([
    db
      .prepare(
        `UPDATE desktop_refresh_tokens SET revoked_at = ?
       WHERE session_id = ? AND revoked_at IS NULL ${liveCredential}`
      )
      .bind(timestamp, sessionId, ...binds),
    db
      .prepare(
        `UPDATE desktop_access_tokens SET revoked_at = ?
       WHERE session_id = ? AND revoked_at IS NULL ${liveCredential}`
      )
      .bind(timestamp, sessionId, ...binds)
  ]);
  if (accessTokenHash && !results[1]?.meta?.changes) {
    throw new AuthenticationError();
  }
}

export async function refreshDesktopAuthorization(
  input: { clientId: unknown; refreshToken: unknown },
  env: CloudflareEnv
): Promise<DesktopAuthTokenResponse> {
  const db = await requireDesktopAuth(env);
  const clientId = parseDesktopClientId(input.clientId);
  const refreshToken = parseBase64Url(
    input.refreshToken,
    'refresh credential',
    43
  );
  const timestamp = nowSeconds();
  const tokenHash = await sha256(refreshToken);
  const row = await db
    .prepare(
      `SELECT t.session_id, t.user_id, t.client_id, t.expires_at,
              t.revoked_at, t.rotated_at, t.app_attest_key_id, u.email
       FROM desktop_refresh_tokens t
       INNER JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`
    )
    .bind(tokenHash)
    .first<DesktopTokenRow>();
  if (
    !row ||
    !row.email ||
    row.client_id !== clientId ||
    !(await nativeRowAttested(db, env, clientId, row.app_attest_key_id)) ||
    row.expires_at < timestamp ||
    row.revoked_at !== null ||
    row.rotated_at !== null
  ) {
    if (row?.session_id) {
      await revokeDesktopSession(db, row.session_id, timestamp);
    }
    throw new AuthenticationError(
      'Your desktop session expired. Sign in again.',
      'invalid'
    );
  }

  const issued = issueDesktopTokens(
    { user_id: row.user_id, email: row.email },
    env,
    timestamp
  );
  issued.sessionId = row.session_id;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE desktop_refresh_tokens
         SET rotated_at = ?, revoked_at = ?
         WHERE token_hash = ? AND rotated_at IS NULL AND revoked_at IS NULL`
      )
      .bind(timestamp, timestamp, tokenHash),
    db
      .prepare(
        `INSERT INTO desktop_access_tokens
           (token_hash, session_id, user_id, client_id,
            created_at, expires_at, revoked_at, app_attest_key_id)
         SELECT ?, ?, ?, ?, ?, ?, NULL, ? WHERE changes() = 1`
      )
      .bind(
        await sha256(issued.accessToken),
        row.session_id,
        row.user_id,
        clientId,
        timestamp,
        issued.accessExpiresAt,
        row.app_attest_key_id ?? null
      ),
    db
      .prepare(
        `INSERT INTO desktop_refresh_tokens
           (token_hash, session_id, user_id, client_id,
            created_at, expires_at, rotated_at, revoked_at,
            app_attest_key_id)
         SELECT ?, ?, ?, ?, ?, ?, NULL, NULL, ? WHERE changes() = 1`
      )
      .bind(
        await sha256(issued.refreshToken),
        row.session_id,
        row.user_id,
        clientId,
        timestamp,
        issued.refreshExpiresAt,
        row.app_attest_key_id ?? null
      )
  ]);
  if (results[0]?.meta?.changes !== 1) {
    await revokeDesktopSession(db, row.session_id, timestamp);
    throw new AuthenticationError(
      'Your desktop session expired. Sign in again.',
      'invalid'
    );
  }
  const { sessionId: _, ...response } = issued;
  return response;
}

async function liveDesktopToken(
  db: D1Database,
  env: CloudflareEnv,
  tokenHash: string,
  timestamp: number
): Promise<(DesktopTokenRow & { email: string }) | null> {
  const row = await db
    .prepare(
      `SELECT t.session_id, t.user_id, t.client_id, t.expires_at,
              t.revoked_at, t.app_attest_key_id, u.email
       FROM desktop_access_tokens t
       INNER JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`
    )
    .bind(tokenHash)
    .first<DesktopTokenRow>();
  if (
    !row ||
    !row.email ||
    !isNativeClientId(row.client_id) ||
    row.expires_at < timestamp ||
    row.revoked_at !== null ||
    !(await nativeRowAttested(db, env, row.client_id, row.app_attest_key_id))
  ) {
    return null;
  }
  return { ...row, email: row.email };
}

async function authenticateDesktopBearer(
  token: string,
  env: CloudflareEnv
): Promise<AuthSession> {
  const db = await requireDesktopAuth(env);
  const row = await liveDesktopToken(
    db,
    env,
    await sha256(token),
    nowSeconds()
  );
  if (!row) {
    throw new AuthenticationError(
      'Your desktop session expired. Sign in again.',
      'invalid'
    );
  }
  return desktopSession({ user_id: row.user_id, email: row.email }, env);
}

export async function destroyDesktopAuthorization(
  request: Request,
  env: CloudflareEnv
): Promise<void> {
  const token = readBearerToken(request);
  if (!token) throw new AuthenticationError();
  const db = await requireDesktopAuth(env);
  const tokenHash = await sha256(token);
  const timestamp = nowSeconds();
  const row = await liveDesktopToken(db, env, tokenHash, timestamp);
  if (!row) throw new AuthenticationError();
  await revokeDesktopSession(db, row.session_id, nowSeconds(), tokenHash);
}

async function deleteExpiredBrowserSession(
  db: D1Database,
  tokenHash: string,
  timestamp: number
): Promise<void> {
  await db
    .prepare(
      `DELETE FROM auth_sessions WHERE token_hash = ? AND expires_at < ?`
    )
    .bind(tokenHash, timestamp)
    .run();
}

/**
 * The clearing cookie for a request whose session was rejected, or null when
 * the submitted session is live after all. Unlike sign-out it deletes the row
 * only while it is expired, so a session a concurrent request has just
 * renewed survives, and its cookie is not cleared by this late 401.
 */
export async function clearRejectedEmailSession(
  request: Request,
  env: CloudflareEnv
): Promise<string | null> {
  const token = readSessionCookie(request);
  if (token && env.DB) {
    const tokenHash = await sha256(token);
    const timestamp = nowSeconds();
    await deleteExpiredBrowserSession(env.DB, tokenHash, timestamp);
    const live = await env.DB.prepare(
      `SELECT 1 AS live FROM auth_sessions s INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at >= ? AND u.email IS NOT NULL`
    )
      .bind(tokenHash, timestamp)
      .first<{ live: number }>();
    if (live) return null;
  }
  return clearSessionCookie();
}

export async function destroyEmailSession(
  request: Request,
  env: CloudflareEnv
): Promise<string> {
  const token = readSessionCookie(request);
  if (token && env.DB) {
    await env.DB.prepare(
      `DELETE FROM auth_sessions WHERE token_hash = ? AND expires_at >= ?`
    )
      .bind(await sha256(token), nowSeconds())
      .run();
  }
  return clearSessionCookie();
}

export async function authenticateRequest(
  request: Request,
  env: CloudflareEnv
): Promise<AuthSession> {
  const mode = env.AUTH_MODE;
  if (mode === 'development') {
    if (env.ENVIRONMENT !== 'development') {
      throw new AuthenticationError(
        'Development authentication is disabled in this environment.',
        'configuration'
      );
    }
    const requestedUser = request.headers.get('x-openzcad-development-user');
    const userId = toUserId(requestedUser?.trim() || DEVELOPMENT_USER_ID);
    const session: AuthSession = {
      userId,
      displayName:
        request.headers.get('x-openzcad-development-name')?.trim() ||
        'Beta developer',
      mode
    };
    if (
      env.DB &&
      isE2eeKeysEnabled(env) &&
      new URL(request.url).pathname.startsWith('/api/e2ee/') &&
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
    ) {
      await admitDevelopmentE2eeWrite(env.DB, session);
    }
    return session;
  }

  if (mode !== 'email-code' || !env.DB) {
    throw new AuthenticationError(
      'Authentication mode is not configured.',
      'configuration'
    );
  }
  const bearerToken = readBearerToken(request);
  if (bearerToken) {
    return authenticateDesktopBearer(bearerToken, env);
  }
  return authenticateBrowserSession(request, env);
}

/** Browser authorization requires the hosted session cookie, even when a bearer is present. */
export async function authenticateBrowserSession(
  request: Request,
  env: CloudflareEnv
): Promise<AuthSession> {
  if (env.AUTH_MODE !== 'email-code' || !env.DB) {
    throw new AuthenticationError(
      'Authentication mode is not configured.',
      'configuration'
    );
  }
  const token = readSessionCookie(request);
  if (!token) {
    if (readCookie(request, SESSION_COOKIE_NAME)) {
      throw new AuthenticationError(
        'Your session expired. Sign in again.',
        'invalid'
      );
    }
    throw new AuthenticationError();
  }
  const tokenHash = await sha256(token);
  const session = await env.DB.prepare(
    `SELECT s.user_id, s.created_at, s.expires_at, u.email
     FROM auth_sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<BrowserSessionRow>();
  const timestamp = nowSeconds();
  if (!session || session.expires_at < timestamp || !session.email) {
    if (session && !session.email) {
      await env.DB.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`)
        .bind(tokenHash)
        .run();
    } else if (session) {
      // Only a row that is still expired: a concurrent request may just have
      // renewed it.
      await deleteExpiredBrowserSession(env.DB, tokenHash, timestamp);
    }
    throw new AuthenticationError(
      'Your session expired. Sign in again.',
      'invalid'
    );
  }
  renewBrowserSession(
    request,
    env.DB,
    configuredSessionDays(env) * 24 * 60 * 60,
    token,
    tokenHash,
    session,
    timestamp
  );
  return {
    userId: toUserId(session.user_id),
    displayName: session.email.split('@')[0] || session.email,
    email: session.email,
    mode: 'email-code'
  };
}

/**
 * The modeling assistant remains available to local-first users. Signed-in
 * users retain their personal provider selection; public users receive a
 * secret-keyed, IP-derived identifier so D1 and providers never receive the
 * raw address as the user identifier.
 */
export interface AssistantRequestIdentity {
  userId: AuthSession['userId'];
  email?: string;
  /** A caller with no session, identified only by its address. */
  anonymous?: true;
}

export async function identifyAssistantIdentity(
  request: Request,
  env: CloudflareEnv
): Promise<AssistantRequestIdentity> {
  if (env.AUTH_MODE !== 'email-code') {
    const session = await authenticateRequest(request, env);
    return {
      userId: session.userId,
      ...(session.email ? { email: session.email } : {})
    };
  }
  if (
    readCookie(request, SESSION_COOKIE_NAME) ||
    readBearerToken(request) !== null
  ) {
    const session = await authenticateRequest(request, env);
    return {
      userId: session.userId,
      ...(session.email ? { email: session.email } : {})
    };
  }
  if (!request.headers.get('cf-connecting-ip')?.trim()) {
    throw new AuthenticationError();
  }
  const connectingIp = requestClientAddressKey(request);
  const pepper = env.AI_IDENTITY_PEPPER?.trim();
  if (!pepper) {
    throw new AuthFlowError(
      503,
      'AI_IDENTITY_UNAVAILABLE',
      'The modeling assistant identity service is unavailable.'
    );
  }
  return {
    userId: await hmacUserId(
      'user_anon',
      `openzcad-ai-user-v1:${connectingIp}`,
      pepper
    ),
    anonymous: true
  };
}

export async function identifyAssistantRequest(
  request: Request,
  env: CloudflareEnv
): Promise<AuthSession['userId']> {
  return (await identifyAssistantIdentity(request, env)).userId;
}

/**
 * The pseudonym the assistant hands its model provider for a caller (OpenAI's
 * `safety_identifier`, OpenRouter's `user`).
 *
 * A signed-in user id is `user_` plus an unsalted SHA-256 prefix of the email,
 * so forwarding it let anyone holding provider logs confirm an address by
 * hashing candidates. Keyed with the Worker-only pepper anonymous identities
 * already use, it stays stable per user — provider abuse tracking and sticky
 * routing keep working — without being computable from the email.
 */
export async function assistantProviderIdentity(
  userId: AuthSession['userId'],
  env: CloudflareEnv
): Promise<string> {
  const pepper = env.AI_IDENTITY_PEPPER?.trim();
  if (!pepper) {
    // Development identities are not derived from an email, and a hosted
    // email-code deployment refuses to publish without the pepper.
    if (env.AUTH_MODE !== 'email-code') {
      return userId;
    }
    throw new AuthFlowError(
      503,
      'AI_IDENTITY_UNAVAILABLE',
      'The modeling assistant identity service is unavailable.'
    );
  }
  return hmacUserId('user_ai', `openzcad-ai-provider-v1:${userId}`, pepper);
}
