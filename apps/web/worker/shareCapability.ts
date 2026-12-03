import { SHARE_LINK_TOKEN_HEADER, shareLinkTokenPath } from '@openzcad/shared';

/**
 * A token segment no share link can have, so a token-free share request
 * without a usable token reaches the share handlers' own opaque 404.
 */
const UNUSABLE_TOKEN = '!';

function retiredCapabilityPath(pathname: string): string | null {
  const match = /^(\/api\/(?:e2ee\/)?share\/)[^/]+(\/.*)?$/.exec(pathname);
  return match ? `${match[1]}${UNUSABLE_TOKEN}${match[2] ?? ''}` : null;
}

/**
 * The path the share handlers should see for this request. A share-link
 * read may send its capability in `SHARE_LINK_TOKEN_HEADER` to a token-free
 * route (see packages/shared/src/share-link-token.ts), which keeps the token
 * out of the URL that Cloudflare's request logs record; it is mapped onto
 * the path form the handlers parse. Legacy requests that put the bearer in
 * the URL are mapped to an impossible token, preserving the handlers' opaque
 * 404 without ever authorizing from a capability upstream logs can retain.
 * Any other request's path is returned unchanged.
 */
export function shareCapabilityPathname(
  request: Request,
  pathname: string
): string {
  // L08: a commenter link's visitor also writes, to the comments route only.
  const headerRoute =
    request.method === 'GET' ||
    (request.method === 'POST' &&
      (pathname === '/api/share/comments' ||
        pathname === '/api/e2ee/share/comments'));
  if (headerRoute) {
    const token = request.headers.get(SHARE_LINK_TOKEN_HEADER) ?? '';
    const mapped = shareLinkTokenPath(
      pathname,
      /^[A-Za-z0-9_-]{1,256}$/.test(token) ? token : UNUSABLE_TOKEN
    );
    if (mapped) return mapped;
  }
  if (request.method === 'GET' || request.method === 'POST') {
    return retiredCapabilityPath(pathname) ?? pathname;
  }
  return pathname;
}
