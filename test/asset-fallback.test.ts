import { describe, expect, it, vi } from 'vitest';
import worker from '../apps/web/worker/index';
import { serveAssetFallback } from '../apps/web/worker/assetFallback';

const shell = () =>
  new Response('<!doctype html><title>OpenZCAD</title>', {
    headers: {
      'content-type': 'text/html',
      'content-security-policy': "default-src 'self'"
    }
  });

describe('asset miss fallback', () => {
  it('answers a chunk a newer deploy renamed with an uncacheable 404', async () => {
    const fetch = vi.fn(async () => shell());
    const response = await worker.fetch(
      new Request('https://app.example/assets/ViewModeBar-OLDHASH.js'),
      { ASSETS: { fetch } }
    );
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).not.toMatch(/html/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['GET', 'HEAD'])(
    'opens the app shell for any other path (%s)',
    async (method) => {
      const fetch = vi.fn(async (_request: Request) => shell());
      const response = await worker.fetch(
        new Request('https://app.example/some/deep/link?project=1', {
          method,
          headers: { accept: 'text/html' }
        }),
        { ASSETS: { fetch } }
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/html');
      const asked = fetch.mock.calls[0]![0];
      expect(new URL(asked.url).pathname).toBe('/');
      expect(asked.method).toBe(method);
    }
  );

  it('refuses writes to a non-API path', async () => {
    const fetch = vi.fn();
    const response = await worker.fetch(
      new Request('https://app.example/somewhere', { method: 'POST' }),
      { ASSETS: { fetch } }
    );
    expect(response.status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['/api/definitely-not-a-route', '/healthz'])(
    'leaves %s to the Worker routes without reading the binding',
    async (path) => {
      const assets = vi.fn();
      expect(
        await serveAssetFallback(
          new Request(`https://app.example${path}`),
          assets
        )
      ).toBeNull();
      expect(assets).not.toHaveBeenCalled();
    }
  );
});

describe('model library landing pages', () => {
  const assets = () => ({
    fetch: async (request: Request) => {
      expect(request.headers.has('if-none-match')).toBe(false);
      const response = shell();
      response.headers.set('etag', 'root');
      return response;
    }
  });
  it.each(['/models', '/models/mounting-bracket'])(
    'serves share metadata for %s without client-only dimensions',
    async (path) => {
      const response = await serveAssetFallback(
        new Request(
          'https://app.example' + path + '?width=110&unrelated=value',
          { headers: { 'if-none-match': 'root' } }
        ),
        assets
      );
      expect(response?.status).toBe(200);
      expect(response?.headers.get('content-security-policy')).toBe(
        "default-src 'self'"
      );
      expect(response?.headers.has('etag')).toBe(false);
      const html = await response!.text();
      expect(html).toContain(
        '<link rel="canonical" href="https://app.example' + path + '"'
      );
      expect(html).toContain(
        path === '/models'
          ? '<meta property="og:image" content="https://app.example/models/hammer-holder-wall-mount.webp"'
          : '<meta property="og:image" content="https://app.example/models/mounting-bracket.webp"'
      );
      expect(html).toContain(
        path === '/models'
          ? 'Model library · OpenZCAD'
          : 'Mounting bracket · OpenZCAD'
      );
      expect(html).not.toMatch(/width=|unrelated/);
    }
  );
  it('uses the original Esau Labs cover and a size-independent canonical link', async () => {
    const url = 'https://app.example/models/walking-stick-foot';
    const response = await serveAssetFallback(
      new Request(url + '?size=28'),
      assets
    );
    expect(response?.status).toBe(200);
    const html = await response!.text();
    expect(html).toContain('<link rel="canonical" href="' + url + '"');
    expect(html).toContain(
      '<meta property="og:image" content="' + url + '.webp"'
    );
    expect(html).toContain('By Esau Labs.');
    expect(html).not.toContain('size=28');
  });

  it.each(['GET', 'HEAD'])(
    'returns a real 404 for unknown models on %s',
    async (method) => {
      const response = await serveAssetFallback(
        new Request('https://app.example/models/missing', { method }),
        assets
      );
      expect(response?.status).toBe(404);
      if (method === 'HEAD') expect(response?.body).toBeNull();
    }
  );
});
