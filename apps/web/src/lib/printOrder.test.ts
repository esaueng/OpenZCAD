import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_FUNCTIONS_STORAGE_KEY } from './cloudMode';
import { defaultsFor, modelAtPath } from './publicModels';

const model = modelAtPath('/models/hammer-holder')!;
const values = { ...defaultsFor(model), opening: '40' };

async function load(page: { hostname: string; tauri?: boolean }) {
  vi.resetModules();
  vi.stubGlobal('location', {
    hostname: page.hostname,
    protocol: 'https:',
    origin: 'https://' + page.hostname
  });
  if (page.tauri) vi.stubGlobal('__TAURI_INTERNALS__', {});
  return import('./printOrder');
}

afterEach(() => vi.unstubAllGlobals());

describe('print orders', () => {
  it('are open on the hosted web app only', async () => {
    for (const hostname of ['zcad.app', 'stable.zcad.app', 'beta.zcad.app'])
      expect((await load({ hostname })).printOrdersOpen, hostname).toBe(true);
    for (const page of [
      { hostname: 'localhost' },
      { hostname: 'cad.example.com' },
      { hostname: 'tauri.localhost', tauri: true }
    ])
      expect((await load(page)).printOrdersOpen, page.hostname).toBe(false);
  });

  it('send the model’s own link and the STEP file', async () => {
    const { sendPrintOrder } = await load({ hostname: 'zcad.app' });
    const url = 'https://esaulabs.com/print/custom?part=20261230-a1';
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ url }, { status: 201 }))
    );
    vi.stubGlobal('fetch', fetcher);
    const { signal } = new AbortController();
    expect(await sendPrintOrder(model, values, 'ISO-10303-21;', signal)).toBe(
      url
    );
    const [input, init] = fetcher.mock.calls[0]!;
    // Every dimension, so a server with other defaults can't mistake the part.
    const sent = new URL(input as string, 'https://zcad.app').searchParams;
    const link = new URL(sent.get('model')!, 'https://zcad.app');
    expect(link.pathname).toBe('/models/hammer-holder');
    expect(Object.fromEntries(link.searchParams)).toEqual(values);
    expect(init).toMatchObject({ method: 'POST', body: 'ISO-10303-21;' });
  });

  it('are not sent once another tab turned cloud features off', async () => {
    const { sendPrintOrder } = await load({ hostname: 'zcad.app' });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    localStorage.setItem(CLOUD_FUNCTIONS_STORAGE_KEY, 'false');
    try {
      await expect(
        sendPrintOrder(model, values, 'ISO', new AbortController().signal)
      ).rejects.toThrow('Cloud features are disabled');
    } finally {
      localStorage.removeItem(CLOUD_FUNCTIONS_STORAGE_KEY);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('pass on what the server says went wrong', async () => {
    const { sendPrintOrder } = await load({ hostname: 'zcad.app' });
    const send = () =>
      sendPrintOrder(model, values, 'ISO', new AbortController().signal);
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json({ error: 'Esau Labs is busy.' }, { status: 429 })
      )
    );
    await expect(send()).rejects.toThrow('Esau Labs is busy.');
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('<html>', { status: 502 }))
    );
    await expect(send()).rejects.toThrow('Esau Labs could not be reached.');
  });
});
