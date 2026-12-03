/**
 * Anonymous share-link reads carry their capability token in this request
 * header, to a route without it, rather than in the URL path: request logs
 * record a request's URL, and a token there is enough to open the link.
 *
 *   GET /api/share                    (the shared project)
 *   GET /api/share/assets/:assetId
 *   GET /api/share/sources/:sourceId
 *   GET and POST /api/share/comments (L08: a commenter link's comments)
 *   GET /api/e2ee/share               (an encrypted link's snapshot)
 *   GET /api/e2ee/share/blobs/:blobId
 *   GET and POST /api/e2ee/share/comments (L08: an encrypted commenter link's)
 *
 * The Worker rejects the retired path forms that named the token,
 * `/api/share/:token…` and `/api/e2ee/share/:token…`. Current web, desktop,
 * and iPad builds send only the header form.
 */
export const SHARE_LINK_TOKEN_HEADER = 'x-openzcad-share-token';

const TOKEN_FREE_SHARE_ROUTES: readonly [RegExp, string][] = [
  [/^\/api\/share()$/, '/api/share/'],
  [/^\/api\/share(\/(?:assets|sources)\/[^/]+)$/, '/api/share/'],
  [/^\/api\/share(\/comments)$/, '/api/share/'],
  [/^\/api\/e2ee\/share()$/, '/api/e2ee/share/'],
  [/^\/api\/e2ee\/share(\/blobs\/[^/]+)$/, '/api/e2ee/share/'],
  [/^\/api\/e2ee\/share(\/comments)$/, '/api/e2ee/share/']
];

/**
 * The path form of a token-free share route (`pathname` without query),
 * with `tokenSegment` placed where the token goes; null for any other path.
 * `tokenSegment` must already be a single safe path segment.
 */
export function shareLinkTokenPath(
  pathname: string,
  tokenSegment: string
): string | null {
  for (const [route, prefix] of TOKEN_FREE_SHARE_ROUTES) {
    const match = route.exec(pathname);
    if (match) return `${prefix}${tokenSegment}${match[1] ?? ''}`;
  }
  return null;
}
