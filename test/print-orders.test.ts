import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/web/worker/index';
import { MAX_PRINT_FILE_BYTES } from '../apps/web/worker/printOrders';
import {
  defaultsFor,
  dimensionsFromSearch,
  exactModelPath,
  modelAtPath,
  publicModels
} from '../apps/web/src/lib/publicModels';

const STEP = 'ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n';
const ORDER_PAGE = '/print/custom?part=20261230-' + 'a1'.repeat(16);

/** What a page sends for a part: every dimension, `change` over the defaults. */
function sentPath(slug: string, change: Record<string, string> = {}) {
  const model = modelAtPath('/models/' + slug)!;
  return exactModelPath(model, { ...defaultsFor(model), ...change });
}

type Part = { name: string; link: string; fileName: string; file: Uint8Array };

function hosted(answer: unknown = { ok: true, path: ORDER_PAGE }) {
  const createPart = vi.fn<(part: Part) => Promise<unknown>>(() =>
    Promise.resolve(answer)
  );
  const limit = vi.fn(() => Promise.resolve({ success: true }));
  const env = {
    ENVIRONMENT: 'beta',
    AUTH_MODE: 'email-code',
    AUTH_OTP_PEPPER: 'test-pepper',
    PUBLIC_APP_ORIGIN: 'https://zcad.app',
    // Print orders never touch the database.
    DB: {},
    DESKTOP_START_LIMITER: { limit },
    ESAULABS: { createPart }
  };
  return { env, createPart, limit };
}

async function order(
  env: object,
  {
    model = sentPath('hammer-holder', { opening: '40' }),
    body = STEP,
    headers = {}
  }: {
    model?: string;
    body?: BodyInit;
    headers?: Record<string, string>;
  } = {}
) {
  const response = await worker.fetch(
    new Request(
      'https://zcad.app/api/print-orders?model=' + encodeURIComponent(model),
      {
        method: 'POST',
        headers: {
          origin: 'https://zcad.app',
          'cf-connecting-ip': '203.0.113.9',
          ...headers
        },
        body
      }
    ),
    env
  );
  return {
    status: response.status,
    cache: response.headers.get('cache-control'),
    body: (await response.json()) as { url?: string; error?: string }
  };
}

describe('POST /api/print-orders', () => {
  afterEach(() => vi.restoreAllMocks());

  it('hands the part over and answers with its order page', async () => {
    const { env, createPart, limit } = hosted();
    expect(await order(env)).toEqual({
      status: 201,
      cache: 'no-store',
      body: { url: 'https://esaulabs.com' + ORDER_PAGE }
    });
    expect(createPart).toHaveBeenCalledOnce();
    const part = createPart.mock.calls[0]![0];
    expect(part).toMatchObject({
      name: modelAtPath('/models/hammer-holder')!.name,
      fileName: 'hammer-holder.step'
    });
    expect(new TextDecoder().decode(part.file)).toBe(STEP);
    // The link names every dimension, the ones left at their defaults too.
    const link = new URL(part.link);
    const model = modelAtPath(link.pathname)!;
    expect(link.origin).toBe('https://zcad.app');
    expect([...link.searchParams.keys()]).toEqual(
      model.fields.map((f) => f.key)
    );
    expect(dimensionsFromSearch(model, link.search)).toEqual(
      dimensionsFromSearch(model, '?opening=40')
    );
    // Counted against the address, never as the address itself.
    expect(limit).toHaveBeenCalledExactlyOnceWith({
      key: expect.stringMatching(/^print-order:[0-9a-f]{64}$/) as string
    });
  });

  it('gives every orderable part a link and name Esau Labs accepts', async () => {
    const { env, createPart } = hosted();
    const parts = publicModels.filter(
      ({ category }) => category !== 'Printables' && category !== 'Assemblies'
    );
    expect(parts).toHaveLength(38);
    for (const { slug } of parts)
      expect((await order(env, { model: sentPath(slug) })).status).toBe(201);
    for (const [{ name, link }] of createPart.mock.calls) {
      expect(name.length).toBeLessThanOrEqual(80);
      expect(link.length).toBeLessThanOrEqual(480);
      expect(new URL(link).pathname).toMatch(/^\/models\/[a-z0-9-]+$/);
    }
  });

  it.each([
    ['an unknown model', '/models/nope'],
    ['a missing model', ''],
    ['another site', 'https://example.com/models/spacer'],
    ['a Printables design', '/models/walking-stick-foot'],
    ['an assembly', '/models/spur-gear-drive'],
    ['a size out of range', sentPath('hammer-holder', { opening: '9999' })],
    ['an ambiguous size', sentPath('hammer-holder') + '&opening=50'],
    // From a page of another version, whose defaults may be others.
    ['sizes left out', '/models/hammer-holder?opening=40'],
    [
      'a made-up name covering two missing sizes',
      sentPath('hammer-holder').replace(
        /opening=[^&]+&reach=[^&]+/,
        'opening%2Creach=40'
      )
    ],
    ['a size this version does not have', sentPath('hammer-holder') + '&tilt=5']
  ])('refuses %s', async (_case, model) => {
    const { env, createPart } = hosted();
    expect((await order(env, { model })).status).toBe(400);
    expect(createPart).not.toHaveBeenCalled();
  });

  it('refuses a file that is not STEP or is too large', async () => {
    const { env, createPart } = hosted();
    expect((await order(env, { body: 'solid model' })).status).toBe(400);
    expect((await order(env, { body: '' })).status).toBe(400);
    const large = new Uint8Array(MAX_PRINT_FILE_BYTES + 1);
    expect((await order(env, { body: large })).status).toBe(413);
    expect(
      (
        await order(env, {
          headers: { 'content-length': String(MAX_PRINT_FILE_BYTES + 1) }
        })
      ).status
    ).toBe(413);
    expect(createPart).not.toHaveBeenCalled();
  });

  it('refuses other sites and an address over its limit', async () => {
    const { env, createPart, limit } = hosted();
    expect(
      (await order(env, { headers: { origin: 'https://example.com' } })).status
    ).toBe(403);
    limit.mockResolvedValue({ success: false });
    expect((await order(env)).status).toBe(429);
    expect(createPart).not.toHaveBeenCalled();
  });

  it('says when there is no shop, or the shop cannot take the part', async () => {
    const logged = vi.spyOn(console, 'error').mockReturnValue();
    const { env } = hosted();
    expect((await order({ ...env, ESAULABS: undefined })).status).toBe(503);
    const status = async (answer: unknown) =>
      (await order(hosted(answer).env)).status;
    expect(await status({ ok: false, reason: 'busy' })).toBe(429);
    expect(await status({ ok: false, reason: 'invalid' })).toBe(503);
    expect(await status({ ok: false, reason: 'unavailable' })).toBe(503);
    expect(await status({ ok: true, path: '//example.com/' })).toBe(503);
    const down = hosted();
    down.createPart.mockRejectedValue(new Error('no such entrypoint'));
    expect(await order(down.env)).toMatchObject({
      status: 503,
      body: { error: 'Esau Labs is not available. Try again later.' }
    });
    expect(logged).toHaveBeenCalled();
  });
});
