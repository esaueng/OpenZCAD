import { modelAtPath, modelPath, publicModels } from '../src/lib/publicModels';

/**
 * Answers the requests no static asset matched. The asset layer used to do
 * this itself (`not_found_handling: "single-page-application"`), which served
 * the app shell for every miss — `/assets/*` included. A tab left open across
 * a deploy then got HTML for a chunk the new deploy had renamed, and `_headers`
 * stamped that HTML `immutable` for a year under the chunk's URL, so the
 * browser kept failing the import even after a reload.
 *
 * A fingerprinted path that does not exist is now a 404 nothing may cache;
 * any other GET or HEAD still opens the app shell.
 */
export const HASHED_ASSET_PATH = /^\/assets\//;

const NO_STORE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin'
};

export function missingAssetResponse(): Response {
  return new Response('Not found', {
    status: 404,
    headers: {
      ...NO_STORE_HEADERS,
      'content-type': 'text/plain; charset=utf-8'
    }
  });
}

/** Null for the Worker's own routes, which handle their own misses. */
export async function serveAssetFallback(
  request: Request,
  // Read only for a miss: liveness and the API never touch the binding.
  assets: () => { fetch(request: Request): Promise<Response> } | undefined
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
    return null;
  }
  if (HASHED_ASSET_PATH.test(url.pathname)) return missingAssetResponse();
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, {
      status: 405,
      headers: { ...NO_STORE_HEADERS, allow: 'GET, HEAD' }
    });
  }
  const binding = assets();
  if (!binding) {
    return new Response('Asset service unavailable.', {
      status: 503,
      headers: NO_STORE_HEADERS
    });
  }
  // Landing pages have a distinct representation, so the root shell's
  // validators and byte ranges cannot describe them.
  const path = url.pathname.replace(/\/+$/, '');
  const library = path === '/models' || path.startsWith('/models/');
  const headers = new Headers(request.headers);
  if (library) {
    for (const name of [
      'if-none-match',
      'if-modified-since',
      'range',
      'if-range'
    ])
      headers.delete(name);
  }
  // The shell, with the `_headers` policy the asset layer applies to `/`.
  const shell = await binding.fetch(
    new Request(new URL('/', url), { method: request.method, headers })
  );
  if (
    !library ||
    shell.status !== 200 ||
    !shell.headers.get('content-type')?.includes('text/html')
  )
    return shell;

  const model = modelAtPath(path);
  const catalog = path === '/models';
  const output = new Headers(shell.headers);
  for (const name of [
    'content-length',
    'content-encoding',
    'etag',
    'last-modified',
    'accept-ranges'
  ])
    output.delete(name);
  const status = catalog || model ? 200 : 404;
  if (request.method === 'HEAD')
    return new Response(null, { headers: output, status });
  if (!model && !catalog)
    return new Response(shell.body, { headers: shell.headers, status });

  // Static catalog text and canonical paths only. No dimensions or arbitrary
  // URL parameters from a shared link go into the page preview.
  const title = (model?.name ?? 'Model library') + ' · OpenZCAD';
  const description =
    model?.category === 'Printables'
      ? model.description +
        ' By Esau Labs. Inspect the 3D model and download STL or STEP without an account.'
      : (model?.description ?? 'Browse editable CAD models.') +
        ' Change dimensions and export STL or STEP in your browser without an account.';
  const canonical = url.origin + (model ? modelPath(model) : '/models');
  const image =
    url.origin + '/models/' + (model ?? publicModels[0]).slug + '.webp';
  const html = (await shell.text())
    .replace(
      '<title>OpenZCAD</title>',
      () => `<title>${title}</title>
    <link rel="canonical" href="${canonical}" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${image}" />`
    )
    .replace(
      /<meta\s+name="description"[^>]*>/,
      () => `<meta name="description" content="${description}" />`
    );
  return new Response(html, { headers: output, status });
}
