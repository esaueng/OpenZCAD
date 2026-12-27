import type {
  CreateProjectInvitationResponse,
  CreateProjectShareLinkResponse,
  ProjectDocument,
  ProjectMemberRole,
  ProjectShareLinkMode,
  UserId
} from '@openzcad/shared';
import { normalizeShareLinkLabel } from '@openzcad/shared';
import {
  FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX,
  type PersistenceService,
  type ProjectWriteOptions
} from '@openzcad/persistence';
import { normalizeEmail } from './auth';

export const PROJECT_INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();

export interface ProjectInvitationEmailConfig {
  sender: string;
  publicAppOrigin: string;
}

export interface ProjectInvitationEmailDetails {
  recipientEmail: string;
  inviterLabel: string;
  /**
   * The project's name, or null for an end-to-end encrypted project
   * (ADR-024): the server cannot read that name, and the invitation names
   * the sender, not the project.
   */
  projectName: string | null;
  role: ProjectMemberRole;
  /** Unix seconds. */
  expiresAt: number;
  token: string;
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

export function createProjectInvitationToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function hashProjectInvitationToken(
  token: string
): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * L08: the token hash of a link without history, in a domain of its own
 * (`FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX`). The digest is taken over a
 * labelled input and stored behind a prefix, so it can never equal the
 * bare hash above: the lookups that serve a live project, in this Worker
 * and in every earlier one, cannot resolve such a link's token.
 */
export async function hashFrozenShareLinkToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`openzcad/share-link/frozen/v1:${token}`)
  );
  return `${FROZEN_SHARE_LINK_TOKEN_HASH_PREFIX}${Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('')}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case "'":
        return '&#39;';
      default:
        return '&quot;';
    }
  });
}

export function projectInvitationUrl(
  publicAppOrigin: string,
  token: string,
  /** `encrypted-invite` for an encrypted project's invitation (5-3a). */
  fragment: 'invite' | 'encrypted-invite' = 'invite'
): string {
  let origin: URL;
  try {
    origin = new URL(publicAppOrigin);
  } catch {
    throw new SharingRequestError(
      503,
      'INVITATION_EMAIL_UNAVAILABLE',
      'Project invitation email is not configured.'
    );
  }
  const localDevelopmentOrigin =
    origin.protocol === 'http:' &&
    (origin.hostname === 'localhost' || origin.hostname === '127.0.0.1');
  if (
    (origin.protocol !== 'https:' && !localDevelopmentOrigin) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new SharingRequestError(
      503,
      'INVITATION_EMAIL_UNAVAILABLE',
      'Project invitation email is not configured.'
    );
  }
  origin.hash = `${fragment}=${encodeURIComponent(token)}`;
  return origin.toString();
}

export function buildProjectInvitationEmail(
  config: ProjectInvitationEmailConfig,
  details: ProjectInvitationEmailDetails
): EmailMessageBuilder {
  if (details.projectName === null) {
    return buildEncryptedProjectInvitationEmail(config, details);
  }
  const invitationUrl = projectInvitationUrl(
    config.publicAppOrigin,
    details.token
  );
  const roleLabel = details.role === 'editor' ? 'Editor' : 'Viewer';
  const expiresAt = new Date(details.expiresAt * 1_000).toUTCString();
  const escapedProjectName = escapeHtml(details.projectName);
  const escapedInviter = escapeHtml(details.inviterLabel);
  const escapedRole = escapeHtml(roleLabel);
  const escapedExpiry = escapeHtml(expiresAt);
  const escapedUrl = escapeHtml(invitationUrl);
  return {
    to: details.recipientEmail,
    from: { email: config.sender, name: 'OpenZCAD' },
    subject: 'You are invited to an OpenZCAD project',
    text: [
      `${details.inviterLabel} invited you to the OpenZCAD project “${details.projectName}” as a ${roleLabel.toLowerCase()}.`,
      '',
      `Open the project: ${invitationUrl}`,
      '',
      `Sign in with the email address that received this invitation. The link expires ${expiresAt}.`,
      '',
      'If you were not expecting this invitation, you can ignore this email.'
    ].join('\n'),
    html: [
      '<!doctype html><html><body style="margin:0;background:#f5f7fa;color:#172033;font-family:Arial,sans-serif">',
      '<div style="max-width:560px;margin:0 auto;padding:32px 20px">',
      '<div style="background:#fff;border:1px solid #dfe4ec;border-radius:12px;padding:28px">',
      '<p style="margin:0 0 8px;font-size:13px;color:#667085">OpenZCAD project invitation</p>',
      `<h1 style="margin:0 0 18px;font-size:24px">${escapedProjectName}</h1>`,
      `<p style="margin:0 0 18px;line-height:1.55"><strong>${escapedInviter}</strong> invited you as a <strong>${escapedRole}</strong>.</p>`,
      `<p style="margin:0 0 22px"><a href="${escapedUrl}" style="display:inline-block;padding:11px 18px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600">Open project</a></p>`,
      '<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#667085">Sign in with the email address that received this invitation.</p>',
      `<p style="margin:0;font-size:13px;line-height:1.5;color:#667085">This link expires ${escapedExpiry}. If you were not expecting it, you can ignore this email.</p>`,
      '</div></div></body></html>'
    ].join('')
  };
}

/**
 * The invitation to an end-to-end encrypted project (ADR-024, Sharing and
 * collaboration): it names the sender and the role, never the project,
 * whose name only members' browsers can read. The link carries the token
 * as `#encrypted-invite=`, which the invitee's browser accepts through the
 * encrypted route.
 */
function buildEncryptedProjectInvitationEmail(
  config: ProjectInvitationEmailConfig,
  details: ProjectInvitationEmailDetails
): EmailMessageBuilder {
  const invitationUrl = projectInvitationUrl(
    config.publicAppOrigin,
    details.token,
    'encrypted-invite'
  );
  const roleLabel = details.role === 'editor' ? 'Editor' : 'Viewer';
  const expiresAt = new Date(details.expiresAt * 1_000).toUTCString();
  const escapedInviter = escapeHtml(details.inviterLabel);
  const escapedRole = escapeHtml(roleLabel);
  const escapedExpiry = escapeHtml(expiresAt);
  const escapedUrl = escapeHtml(invitationUrl);
  return {
    to: details.recipientEmail,
    from: { email: config.sender, name: 'OpenZCAD' },
    subject: `${details.inviterLabel} invited you to an encrypted OpenZCAD project`,
    text: [
      `${details.inviterLabel} invited you to an end-to-end encrypted OpenZCAD project as a ${roleLabel.toLowerCase()}.`,
      '',
      `Open the invitation: ${invitationUrl}`,
      '',
      `Sign in with the email address that received this invitation and set up encryption if you have not. You will compare a code with ${details.inviterLabel} before you join. The link expires ${expiresAt}.`,
      '',
      'If you were not expecting this invitation, you can ignore this email.'
    ].join('\n'),
    html: [
      '<!doctype html><html><body style="margin:0;background:#f5f7fa;color:#172033;font-family:Arial,sans-serif">',
      '<div style="max-width:560px;margin:0 auto;padding:32px 20px">',
      '<div style="background:#fff;border:1px solid #dfe4ec;border-radius:12px;padding:28px">',
      '<p style="margin:0 0 8px;font-size:13px;color:#667085">OpenZCAD project invitation</p>',
      '<h1 style="margin:0 0 18px;font-size:24px">An end-to-end encrypted project</h1>',
      `<p style="margin:0 0 18px;line-height:1.55"><strong>${escapedInviter}</strong> invited you as a <strong>${escapedRole}</strong>.</p>`,
      `<p style="margin:0 0 22px"><a href="${escapedUrl}" style="display:inline-block;padding:11px 18px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600">Open invitation</a></p>`,
      `<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#667085">Sign in with the email address that received this invitation and set up encryption if you have not. You will compare a code with ${escapedInviter} before you join.</p>`,
      `<p style="margin:0;font-size:13px;line-height:1.5;color:#667085">This link expires ${escapedExpiry}. If you were not expecting it, you can ignore this email.</p>`,
      '</div></div></body></html>'
    ].join('')
  };
}

export async function sendProjectInvitationEmail(
  email: SendEmail,
  config: ProjectInvitationEmailConfig,
  details: ProjectInvitationEmailDetails
): Promise<void> {
  await email.send(buildProjectInvitationEmail(config, details));
}

export function parseProjectMemberRole(value: unknown): ProjectMemberRole {
  if (value !== 'editor' && value !== 'viewer') {
    throw new SharingRequestError(
      400,
      'SHARING_ROLE_INVALID',
      'Project role must be editor or viewer.'
    );
  }
  return value;
}

export function parseCreateInvitation(value: unknown): {
  email: string;
  role: ProjectMemberRole;
} {
  const record = asRecord(value);
  return {
    email: normalizeEmail(record.email),
    role: parseProjectMemberRole(record.role)
  };
}

export function parseInvitationAcceptance(value: unknown): string {
  const token = asRecord(value).token;
  if (
    typeof token !== 'string' ||
    token.length < 40 ||
    token.length > 128 ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    throw new SharingRequestError(
      400,
      'INVITATION_TOKEN_INVALID',
      'Project invitation token is invalid.'
    );
  }
  return token;
}

export async function createInvitation(
  persistence: PersistenceService,
  ownerUserId: UserId,
  projectId: string,
  value: unknown,
  now = Math.floor(Date.now() / 1000),
  sessionGuard?: ProjectWriteOptions['sessionGuard']
): Promise<CreateProjectInvitationResponse> {
  const request = parseCreateInvitation(value);
  const token = createProjectInvitationToken();
  const invitation = await persistence.createProjectInvitation(
    ownerUserId,
    projectId,
    {
      invitationId: `invite_${crypto.randomUUID()}`,
      email: request.email,
      role: request.role,
      tokenHash: await hashProjectInvitationToken(token),
      createdAt: now,
      expiresAt: now + PROJECT_INVITATION_TTL_SECONDS,
      ...(sessionGuard ? { sessionGuard } : {})
    }
  );
  return { invitation, token };
}

export function parseProjectShareLinkMode(
  value: unknown
): ProjectShareLinkMode {
  if (value !== 'tweak' && value !== 'view') {
    throw new SharingRequestError(
      400,
      'SHARE_LINK_MODE_INVALID',
      'Share link mode must be tweak or view.'
    );
  }
  return value;
}

/** An optional owner's label: absent, null and blank all mean unnamed. */
export function parseShareLinkLabel(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new SharingRequestError(
      400,
      'SHARE_LINK_LABEL_INVALID',
      'A link name must be text.'
    );
  }
  try {
    return normalizeShareLinkLabel(value);
  } catch (error) {
    throw new SharingRequestError(
      400,
      'SHARE_LINK_LABEL_INVALID',
      error instanceof RangeError ? error.message : 'A link name is invalid.'
    );
  }
}

export function parseCreateShareLink(value: unknown): {
  mode: ProjectShareLinkMode;
  label: string | null;
  comments: boolean;
  /** L08: the frozen model of a link without history, as received. */
  frozenDocument?: unknown;
} {
  const record = asRecord(value);
  if (record.comments !== undefined && typeof record.comments !== 'boolean')
    throw new SharingRequestError(
      400,
      'SHARE_LINK_COMMENTS_INVALID',
      'comments must be true or false.'
    );
  if (record.history !== undefined && typeof record.history !== 'boolean')
    throw new SharingRequestError(
      400,
      'SHARE_LINK_HISTORY_INVALID',
      'history must be true or false.'
    );
  const mode = parseProjectShareLinkMode(record.mode);
  const withoutHistory = record.history === false;
  // A link without history serves the frozen model sent with it instead of
  // the project; persistence holds its mode to that model (view for
  // imported solids, tweak for the parameters). A document sent with any
  // other link is refused rather than ignored, so a client can never
  // believe it shared a frozen model while the link serves the live one.
  if (withoutHistory !== (record.document !== undefined))
    throw new SharingRequestError(
      400,
      'SHARE_LINK_SNAPSHOT_INVALID',
      withoutHistory
        ? 'A link without history needs the model to share.'
        : 'Only a link without history takes a model.'
    );
  return {
    mode,
    label: parseShareLinkLabel(record.label),
    comments: record.comments === true,
    ...(withoutHistory ? { frozenDocument: record.document } : {})
  };
}

/** L08: the body of an owner's Update of a link without history. */
export function parseShareLinkSnapshot(value: unknown): unknown {
  const record = asRecord(value);
  if (record.document === undefined)
    throw new SharingRequestError(
      400,
      'SHARE_LINK_SNAPSHOT_INVALID',
      'An update needs the model to share.'
    );
  return record.document;
}

export function parseRenameShareLink(value: unknown): { label: string | null } {
  const record = asRecord(value);
  if (!('label' in record)) {
    throw new SharingRequestError(
      400,
      'SHARE_LINK_LABEL_INVALID',
      'A rename needs a label (null clears it).'
    );
  }
  return { label: parseShareLinkLabel(record.label) };
}

/**
 * Accepts exactly the shape of tokens this Worker mints (32 random bytes as
 * base64url). Anything else resolves to null so the public routes can answer
 * with the same opaque 404 as an unknown token.
 */
export function parseShareLinkToken(value: string): string | null {
  return value.length >= 40 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/.test(value)
    ? value
    : null;
}

export async function createShareLink(
  persistence: PersistenceService,
  ownerUserId: UserId,
  projectId: string,
  value: unknown,
  now = Math.floor(Date.now() / 1000),
  sessionGuard?: ProjectWriteOptions['sessionGuard']
): Promise<CreateProjectShareLinkResponse> {
  const request = parseCreateShareLink(value);
  const token = createProjectInvitationToken();
  const shareLink = await persistence.createProjectShareLink(
    ownerUserId,
    projectId,
    {
      shareLinkId: `share_${crypto.randomUUID()}`,
      mode: request.mode,
      // A link without history is stored where no lookup of a bare token
      // hash finds it.
      tokenHash:
        request.frozenDocument !== undefined
          ? await hashFrozenShareLinkToken(token)
          : await hashProjectInvitationToken(token),
      createdAt: now,
      label: request.label,
      ...(sessionGuard ? { sessionGuard } : {}),
      ...(request.comments ? { comments: true } : {}),
      // Persistence stores it only if it is a frozen model of this project
      // (`frozenShareSnapshot`); anything else refuses the whole link.
      ...(request.frozenDocument !== undefined
        ? { frozenDocument: request.frozenDocument as ProjectDocument }
        : {})
    }
  );
  return { shareLink, token };
}

export async function acceptInvitation(
  persistence: PersistenceService,
  userId: UserId,
  authenticatedEmail: string | undefined,
  value: unknown,
  now = Math.floor(Date.now() / 1000),
  sessionGuard?: ProjectWriteOptions['sessionGuard']
): Promise<{ projectId: string; role: ProjectMemberRole }> {
  if (!authenticatedEmail) {
    throw new SharingRequestError(
      400,
      'INVITATION_EMAIL_REQUIRED',
      'An authenticated email is required to accept an invitation.'
    );
  }
  const email = normalizeEmail(authenticatedEmail);
  const token = parseInvitationAcceptance(value);
  return persistence.acceptProjectInvitation(
    userId,
    email,
    await hashProjectInvitationToken(token),
    now,
    { sessionGuard }
  );
}

export class SharingRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SharingRequestError';
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SharingRequestError(
      400,
      'SHARING_REQUEST_INVALID',
      'Sharing request must be a JSON object.'
    );
  }
  return value as Record<string, unknown>;
}
