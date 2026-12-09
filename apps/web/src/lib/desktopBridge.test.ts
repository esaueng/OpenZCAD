import { DOWNLOAD_URL_LIFETIME_MS } from './saveFile';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  createNativeDeviceKeys,
  createNativeDevicePqKeys,
  decapsulateWithNativeDeviceKey,
  deriveWithNativeDeviceKey,
  deleteNativeDeviceKeys,
  desktopCollaborationUrl,
  desktopExactExportMenuEnabled,
  desktopFetch,
  isDesktopApp,
  NativeDeviceKeysError,
  NativeSignInRequiredError,
  nativeCadFile,
  nativeDevicePqPublicKeys,
  openExternalUrl,
  DESKTOP_SLICERS,
  openInDesktopSlicer,
  protectDesktopClose,
  saveCadBinaryFile,
  saveCadTextFile,
  setDesktopMenuItemEnabled,
  signPqWithNativeDeviceKey,
  signWithNativeDeviceKey
} from './desktopBridge';
import {
  CLOUD_FUNCTIONS_STORAGE_KEY,
  setCloudFunctionsEnabled
} from './cloudMode';
import { readSharedSourceBytes } from './sharedSourceDownload';
import { sharedBlobPath } from './e2ee/sharedSnapshotLoader';
import { createContentBlobsApi } from './e2ee/encryptedContentBlobs';
import { LEGACY_PROJECT_FRAME_CONTENT_TYPE } from '@openzcad/shared';
import { projectRequest } from './projectWriteGate';
import type { BodyId } from '@openzcad/shared';
import type { ExactExportPlan } from '@openzcad/kernel-adapter/exact';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));

const BLOB_ID = '0123456789abcdef0123456789abcdef';

/**
 * A share blob's older path form, which a desktop build before the token
 * header used and the native host still streams.
 */
function sharedBlobUrl(token: string, blobId: string): string {
  return `/api/e2ee/share/${token}/blobs/${blobId}`;
}

type NativePiece = Uint8Array | Error | 'stall';

/**
 * Rust's blob stream as the WebView sees it: `desktop_blob_stream_open`
 * answers `start`, and each `desktop_blob_stream_read` takes the next piece
 * (an `ArrayBuffer`, a rejection, or a read that never answers), then the
 * empty end.
 */
function mockNativeBlobStream(
  pieces: NativePiece[],
  start: Record<string, unknown> = {}
) {
  const queue = [...pieces];
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === 'desktop_blob_stream_open') {
      return {
        status: 200,
        contentType: 'application/octet-stream',
        contentLength: null,
        streamId: 'stream-1',
        body: [],
        ...start
      };
    }
    if (command === 'desktop_blob_stream_read') {
      const piece = queue.shift() ?? new Uint8Array();
      if (piece === 'stall') return new Promise<never>(() => undefined);
      if (piece instanceof Error) throw piece;
      return piece.slice().buffer;
    }
    if (command === 'desktop_blob_stream_cancel') return undefined;
    throw new Error(`Unexpected native command ${command}`);
  });
}

function nativeCommands(): string[] {
  return vi.mocked(invoke).mock.calls.map(([command]) => command);
}

function markDesktopRuntime() {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
    {};
}

function mockDesktopWindow() {
  let closeHandler:
    ((event: { preventDefault(): void }) => Promise<void>) | undefined;
  const unlisten = vi.fn();
  const destroy = vi.fn().mockResolvedValue(undefined);
  const onCloseRequested = vi.fn(
    (handler: (event: { preventDefault(): void }) => Promise<void>) => {
      closeHandler = handler;
      return Promise.resolve(unlisten);
    }
  );
  vi.mocked(getCurrentWindow).mockReturnValue({
    destroy,
    onCloseRequested
  } as unknown as ReturnType<typeof getCurrentWindow>);
  return {
    destroy,
    handler: () => {
      if (!closeHandler) {
        throw new Error('The desktop close handler was not registered.');
      }
      return closeHandler;
    },
    onCloseRequested,
    unlisten
  };
}

afterEach(() => {
  setCloudFunctionsEnabled(true);
  globalThis.localStorage.removeItem(CLOUD_FUNCTIONS_STORAGE_KEY);
  delete (window as Window & { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  vi.mocked(invoke).mockReset();
  vi.mocked(getCurrentWindow).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('desktop bridge', () => {
  it('does not start browser or native cloud requests in offline mode', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    setCloudFunctionsEnabled(false);

    await expect(desktopFetch('/api/session')).rejects.toThrow(
      'Cloud features are disabled on this device.'
    );
    expect(fetch).not.toHaveBeenCalled();

    markDesktopRuntime();
    await expect(desktopFetch('/api/session')).rejects.toThrow(
      'Cloud features are disabled on this device.'
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it('opens external pages natively only in the desktop app', async () => {
    await expect(openExternalUrl('https://zcad.app/privacy')).resolves.toBe(
      false
    );
    expect(invoke).not.toHaveBeenCalled();

    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue(undefined);
    await expect(openExternalUrl('https://zcad.app/privacy')).resolves.toBe(
      true
    );
    expect(invoke).toHaveBeenCalledWith('open_external_url', {
      url: 'https://zcad.app/privacy'
    });

    // The native allowlist refusal reaches the caller.
    vi.mocked(invoke).mockRejectedValue(
      'That link is not an approved OpenZCAD link.'
    );
    await expect(openExternalUrl('https://evil.example/')).rejects.toBe(
      'That link is not an approved OpenZCAD link.'
    );
  });

  it('detects the Tauri runtime without changing browser behavior', () => {
    expect(isDesktopApp()).toBe(false);
    markDesktopRuntime();
    expect(isDesktopApp()).toBe(true);
  });

  it('grants the native destroy permission required to finish a close request', () => {
    const capability = JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          '../desktop/src-tauri/capabilities/default.json'
        ),
        'utf8'
      )
    ) as { permissions: string[] };

    expect(capability.permissions).toContain('core:window:allow-destroy');
  });

  it('allows an idle desktop close request to finish normally', async () => {
    markDesktopRuntime();
    const appWindow = mockDesktopWindow();
    const preventDefault = vi.fn();

    const unlisten = await protectDesktopClose(() => false);
    await appWindow.handler()({ preventDefault });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(appWindow.destroy).not.toHaveBeenCalled();
    unlisten();
    expect(appWindow.unlisten).toHaveBeenCalledOnce();
  });

  it('destroys the window when a saving close is confirmed', async () => {
    markDesktopRuntime();
    const appWindow = mockDesktopWindow();
    const preventDefault = vi.fn();
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);

    await protectDesktopClose(() => true);
    await appWindow.handler()({ preventDefault });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(appWindow.destroy).toHaveBeenCalledOnce();
  });

  it('routes binary exports to Rust as plain byte arrays', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue(true);

    const saved = await saveCadBinaryFile(
      'bracket.3mf',
      '3mf',
      new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    );

    expect(saved).toBe(true);
    expect(invoke).toHaveBeenCalledWith('save_cad_binary_file', {
      suggestedName: 'bracket.3mf',
      format: '3mf',
      contents: [0x50, 0x4b, 0x03, 0x04]
    });
  });

  it('opens a 3MF in a desktop slicer only in the desktop app (L09)', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    await expect(
      openInDesktopSlicer('orcaslicer', 'gear.3mf', bytes)
    ).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();

    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue(undefined);
    await expect(
      openInDesktopSlicer('orcaslicer', 'gear.3mf', bytes)
    ).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith('open_in_slicer', {
      slicer: 'orcaslicer',
      suggestedName: 'gear.3mf',
      contents: [0x50, 0x4b, 0x03, 0x04]
    });
    vi.mocked(invoke).mockRejectedValueOnce(
      'OrcaSlicer did not open. Is it installed?'
    );
    await expect(
      openInDesktopSlicer('orcaslicer', 'gear.3mf', bytes)
    ).rejects.toThrow('OrcaSlicer did not open. Is it installed?');
  });

  it('offers exactly the slicers the shell accepts (L09)', () => {
    const shell = readFileSync(
      resolve(process.cwd(), '../desktop/src-tauri/src/slicer_handoff.rs'),
      'utf8'
    );
    const ids = [...shell.matchAll(/^\s+id: "([^"]+)",$/gm)].map(
      (match) => match[1]
    );
    expect(ids).toEqual(DESKTOP_SLICERS.map((slicer) => slicer.id));
    expect(
      readFileSync(
        resolve(process.cwd(), '../desktop/src-tauri/src/lib.rs'),
        'utf8'
      )
    ).toMatch(/generate_handler!\[[^\]]*\bopen_in_slicer\b/);
  });

  describe('the native File menu follows the STEP and IGES rule (#2459)', () => {
    function ready(overrides: Partial<ExactExportPlan>) {
      return {
        status: 'ready' as const,
        plan: {
          bodyIds: ['a'] as BodyId[],
          meshReferences: [],
          note: null,
          refusal: null,
          rowName: null,
          ...overrides
        }
      };
    }
    const meshOnly =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';

    it('turns Export STEP… off for a mesh reference alone', () => {
      expect(
        desktopExactExportMenuEnabled(
          null,
          ready({ bodyIds: [], meshReferences: ['Scan'], refusal: meshOnly })
        )
      ).toBe(false);
      // An exact solid beside the mesh reference writes a file.
      expect(
        desktopExactExportMenuEnabled(
          null,
          ready({
            meshReferences: ['Scan'],
            note: 'Mesh reference “Scan” is left out of STEP and IGES.'
          })
        )
      ).toBe(true);
      expect(desktopExactExportMenuEnabled(null, ready({}))).toBe(true);
    });

    it('turns it off for a reason known without the kernel', () => {
      expect(
        desktopExactExportMenuEnabled('Nothing to export', ready({}))
      ).toBe(false);
      expect(
        desktopExactExportMenuEnabled('Nothing to export', {
          status: 'unknown'
        })
      ).toBe(false);
    });

    it('leaves it on until a plan refuses, and for a refusal the click answers', () => {
      for (const state of [
        { status: 'unknown' as const },
        { status: 'checking' as const },
        { status: 'failed' as const, error: 'The worker restarted.' }
      ])
        expect(desktopExactExportMenuEnabled(null, state)).toBe(true);
      // A refusal of this device's moment (a source not reachable yet): the
      // native menu has no opening to read it again on, so the click does.
      expect(
        desktopExactExportMenuEnabled(
          null,
          ready({
            bodyIds: [],
            refusal: 'Show a body before exporting.',
            transient: true
          })
        )
      ).toBe(true);
      // #2463: the click asks which row the part uses, as the web rows do.
      expect(
        desktopExactExportMenuEnabled(
          null,
          ready({
            refusal: 'Part “Arm” is pinned to a row that cannot be built.',
            substitutable: [
              {
                componentId: 'arm',
                componentName: 'Arm',
                rowId: 'long',
                rowName: 'Long',
                activeRowName: 'Short',
                kind: 'failed',
                reason: 'Row “Long” cannot be built.'
              }
            ]
          })
        )
      ).toBe(true);
    });

    it('sets the item in the desktop app only', async () => {
      await setDesktopMenuItemEnabled('export-step', false);
      expect(invoke).not.toHaveBeenCalled();

      markDesktopRuntime();
      vi.mocked(invoke).mockResolvedValue(undefined);
      await setDesktopMenuItemEnabled('export-step', false);
      expect(invoke).toHaveBeenCalledWith('set_menu_item_enabled', {
        id: 'export-step',
        enabled: false
      });
      vi.mocked(invoke).mockRejectedValueOnce(
        'That menu item cannot be changed.'
      );
      await expect(
        setDesktopMenuItemEnabled('export-step', true)
      ).rejects.toThrow('That menu item cannot be changed.');
    });

    it('is a command the shell registers, for an item it lets the page toggle', () => {
      const shell = readFileSync(
        resolve(process.cwd(), '../desktop/src-tauri/src/lib.rs'),
        'utf8'
      );
      expect(shell).toMatch(
        /generate_handler!\[[^\]]*\bset_menu_item_enabled\b/
      );
      expect(shell).toMatch(
        /WORKSPACE_TOGGLED_MENU_ITEMS: \[&str; 1\] = \["export-step"\]/
      );
      // The toggled item is the built one, not a fixed `.text` entry.
      expect(shell).not.toMatch(/\.text\("export-step"/);
    });
  });

  it('downloads binary exports through a blob anchor in the browser', async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:mesh');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const saved = await saveCadBinaryFile(
      'bracket.stl',
      'stl',
      new Uint8Array([1, 2, 3])
    );

    expect(saved).toBe(true);
    expect(createObjectURL).toHaveBeenCalledOnce();
    const blob = createObjectURL.mock.calls[0]![0];
    expect(blob.type).toBe('model/stl');
    expect(blob.size).toBe(3);
    expect(click).toHaveBeenCalledOnce();
    // Released once the browser has read it, not at click time (WebKit).
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DOWNLOAD_URL_LIFETIME_MS);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mesh');
    vi.useRealTimers();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('downloads PLY exports with the generic mesh content type', async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:ply');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    // PLY has no registered media type, so it keeps the generic one — the
    // same mapping `inferContentType` uses for `.ply` files.
    const saved = await saveCadBinaryFile(
      'bracket.ply',
      'ply',
      new Uint8Array([0x70, 0x6c, 0x79, 0x0a])
    );

    expect(saved).toBe(true);
    const blob = createObjectURL.mock.calls[0]![0];
    expect(blob.type).toBe('application/octet-stream');
    expect(blob.size).toBe(4);
    expect(click).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  });

  /**
   * A touch browser that can share files (an iPad), whose share sheet
   * settles as `share` does. Returns the `share` spy.
   */
  function withShareSheet(share: (data: ShareData) => Promise<void>) {
    const spy = vi.fn(share);
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({ matches: query === '(pointer: coarse)' }) as MediaQueryList
    );
    Object.defineProperty(window.navigator, 'share', {
      configurable: true,
      value: spy
    });
    Object.defineProperty(window.navigator, 'canShare', {
      configurable: true,
      value: () => true
    });
    onTestFinished(() => {
      delete (window.navigator as { share?: unknown }).share;
      delete (window.navigator as { canShare?: unknown }).canShare;
    });
    return spy;
  }

  it('reports a dismissed share sheet as a cancelled browser export', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const share = withShareSheet(() =>
      Promise.reject(new DOMException('dismissed', 'AbortError'))
    );

    await expect(
      saveCadTextFile('bracket.step', 'step', 'ISO-10303-21;')
    ).resolves.toBe(false);
    await expect(
      saveCadBinaryFile('bracket.3mf', '3mf', new Uint8Array([1, 2]))
    ).resolves.toBe(false);

    expect(share).toHaveBeenCalledTimes(2);
    // Nothing falls back to a download once the person said no.
    expect(click).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reports a shared or downloaded browser export as saved', async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export');
    const share = withShareSheet(() => Promise.resolve());

    await expect(
      saveCadTextFile('bracket.step', 'step', 'ISO-10303-21;')
    ).resolves.toBe(true);
    await expect(
      saveCadBinaryFile('bracket.png', 'png', new Uint8Array([1, 2]))
    ).resolves.toBe(true);
    expect(share).toHaveBeenCalledTimes(2);
    expect(click).not.toHaveBeenCalled();

    // A refused sheet (not a dismissal) falls back to a download.
    share.mockImplementation(() =>
      Promise.reject(new DOMException('no gesture', 'NotAllowedError'))
    );
    await expect(
      saveCadTextFile('bracket.dxf', 'dxf', '0\nEOF\n')
    ).resolves.toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('converts native bytes into a browser File with CAD content type', async () => {
    const file = nativeCadFile({
      name: 'bracket.STEP',
      bytes: [73, 83, 79]
    });
    expect(file.name).toBe('bracket.STEP');
    expect(file.type).toBe('model/step');
    expect(await file.text()).toBe('ISO');
  });

  it('types a native DXF pick as a DXF drawing', () => {
    const file = nativeCadFile({ name: 'plate.DXF', bytes: [48] });
    expect(file.type).toBe('image/vnd.dxf');
  });

  it('types a native IGES pick as IGES, not STEP (#2430)', () => {
    expect(nativeCadFile({ name: 'plate.igs', bytes: [83] }).type).toBe(
      'model/iges'
    );
    expect(nativeCadFile({ name: 'plate.IGES', bytes: [83] }).type).toBe(
      'model/iges'
    );
  });

  // Safari before 17.4 combines signals by hand; every browser request with
  // a caller signal left a listener on the offline switch (#2816).
  describe('without AbortSignal.any', () => {
    function withoutAny() {
      vi.stubGlobal(
        'AbortSignal',
        new Proxy(AbortSignal, {
          get: (target, key) =>
            key === 'any' ? undefined : (Reflect.get(target, key) as unknown)
        })
      );
    }

    it('releases read-out requests from the offline switch', async () => {
      withoutAny();
      const fetch = vi.fn(async () => Response.json({ ok: true }));
      vi.stubGlobal('fetch', fetch);
      for (let index = 0; index < 20; index += 1) {
        const response = await desktopFetch('/api/settings', {
          signal: new AbortController().signal
        });
        expect(await response.json()).toEqual({ ok: true });
      }
      const failing = vi.fn(async () => {
        throw new TypeError('offline');
      });
      vi.stubGlobal('fetch', failing);
      await expect(
        desktopFetch('/api/settings', { signal: new AbortController().signal })
      ).rejects.toThrow('offline');
      const signals = [...fetch.mock.calls, ...failing.mock.calls].map(
        (call) => (call as unknown as [string, RequestInit])[1].signal!
      );

      setCloudFunctionsEnabled(false);

      expect(signals).toHaveLength(21);
      expect(signals.filter((signal) => signal.aborted)).toEqual([]);
    });

    it('still aborts a body being read when cloud features go off', async () => {
      withoutAny();
      let sent: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          sent = init!.signal!;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              sent!.addEventListener('abort', () =>
                controller.error(sent!.reason)
              );
              controller.enqueue(new TextEncoder().encode('first'));
            }
          });
          return new Response(body, { status: 200 });
        })
      );
      const response = await desktopFetch('/api/assistant', {
        signal: new AbortController().signal
      });
      const reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);

      setCloudFunctionsEnabled(false);

      expect(sent!.aborted).toBe(true);
      // A reader paused between reads learns at once, without reading again.
      await expect(reader.closed).rejects.toBeDefined();
      await expect(reader.read()).rejects.toBeDefined();
    });

    it('releases refused responses whose body is never read', async () => {
      withoutAny();
      const fetch = vi.fn(async () =>
        Response.json({ error: 'rate_limited' }, { status: 429 })
      );
      vi.stubGlobal('fetch', fetch);
      for (let index = 0; index < 20; index += 1) {
        const response = await desktopFetch('/api/assistant/status', {
          signal: new AbortController().signal
        });
        expect(response.status).toBe(429);
      }
      const signals = fetch.mock.calls.map(
        (call) => (call as unknown as [string, RequestInit])[1].signal!
      );

      setCloudFunctionsEnabled(false);

      expect(signals.filter((signal) => signal.aborted)).toEqual([]);
    });

    it('still follows the caller’s own abort', async () => {
      withoutAny();
      let sent: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          sent = init!.signal!;
          return new Promise<Response>(() => undefined);
        })
      );
      const caller = new AbortController();
      void desktopFetch('/api/settings', { signal: caller.signal });
      await vi.waitFor(() => expect(sent).toBeDefined());

      caller.abort(new Error('closed'));

      expect((sent!.reason as Error).message).toBe('closed');
    });
  });

  it('keeps cloud credentials in Rust while returning a fetch response', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue({
      status: 200,
      contentType: 'application/json',
      body: Array.from(new TextEncoder().encode('{"ok":true}'))
    });

    const response = await desktopFetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{"theme":"dark"}'
    });

    expect(await response.json()).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('desktop_api_request', {
      request: {
        method: 'PATCH',
        path: '/api/settings',
        contentType: 'application/json',
        body: Array.from(new TextEncoder().encode('{"theme":"dark"}'))
      }
    });
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain(
      'Bearer'
    );
  });

  it('does not invoke Rust when an upload is aborted while its body is read', async () => {
    markDesktopRuntime();
    const controller = new AbortController();
    const body = new Blob(['queued upload']);
    vi.spyOn(body, 'arrayBuffer').mockImplementation(async () => {
      controller.abort();
      return new TextEncoder().encode('queued upload').buffer;
    });

    await expect(
      desktopFetch(
        '/api/uploads',
        projectRequest(
          { projectId: 'proj_upload', payload: 'plaintext' },
          { method: 'POST', body, signal: controller.signal }
        )
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    '/api/projects/proj_legacy',
    '/api/projects/proj_legacy/revisions/rev_legacy?existing=kept'
  ])(
    'negotiates raw legacy storage through older native hosts: %s',
    async (path) => {
      markDesktopRuntime();
      vi.mocked(invoke).mockResolvedValue({ status: 200, body: [] });
      await desktopFetch(path, {
        headers: { accept: LEGACY_PROJECT_FRAME_CONTENT_TYPE }
      });
      const expected = new URL(path, 'https://zcad.app');
      expected.searchParams.set('storage', 'raw');
      expect(invoke).toHaveBeenLastCalledWith('desktop_api_request', {
        request: {
          method: 'GET',
          path: expected.pathname + expected.search,
          contentType: undefined,
          body: undefined
        }
      });
      await desktopFetch(path);
      expect(invoke).toHaveBeenLastCalledWith('desktop_api_request', {
        request: {
          method: 'GET',
          path,
          contentType: undefined,
          body: undefined
        }
      });
    }
  );

  it('accepts only a ticketed fixed-origin collaboration URL from Rust', async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    vi.mocked(invoke).mockResolvedValue(
      `wss://zcad.app/api/projects/proj_native/collaboration?ticket=${'t'.repeat(43)}`
    );

    await expect(desktopCollaborationUrl('proj_native')).resolves.toBe(
      `wss://zcad.app/api/projects/proj_native/collaboration?ticket=${'t'.repeat(43)}`
    );
    expect(invoke).toHaveBeenCalledWith('desktop_collaboration_url', {
      projectId: 'proj_native'
    });
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain(
      'Bearer'
    );

    vi.mocked(invoke).mockResolvedValue(
      `wss://attacker.example/api/projects/proj_native/collaboration?ticket=${'t'.repeat(43)}`
    );
    await expect(desktopCollaborationUrl('proj_native')).rejects.toThrow(
      /not allowed/i
    );
  });

  it('reports a room ticket Rust could not refresh as sign-in required, and other failures as they are', async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    // Rust's message when the access token was refused and no refresh
    // credential could replace it (`desktop_collaboration_url`).
    vi.mocked(invoke).mockRejectedValueOnce(
      'Sign in before starting live collaboration.'
    );
    await expect(desktopCollaborationUrl('proj_native')).rejects.toBeInstanceOf(
      NativeSignInRequiredError
    );

    vi.mocked(invoke).mockRejectedValueOnce(
      'Live collaboration is unavailable.'
    );
    const transient = desktopCollaborationUrl('proj_native');
    await expect(transient).rejects.toBe('Live collaboration is unavailable.');
  });

  it('keeps the key id a failed Keychain creation could not remove', async () => {
    markDesktopRuntime();
    const keyId = 'dk_' + 'a'.repeat(32);
    vi.mocked(invoke).mockRejectedValue({
      message: 'OpenZCAD could not save its device key to the Keychain.',
      keyId
    });
    const failed = await createNativeDeviceKeys().catch(
      (error: unknown) => error
    );
    expect(failed).toBeInstanceOf(NativeDeviceKeysError);
    expect(failed).toMatchObject({
      message: 'OpenZCAD could not save its device key to the Keychain.',
      keyId
    });
    expect(invoke).toHaveBeenCalledWith('create_device_keys', undefined);

    // A failure that left nothing behind names no key.
    vi.mocked(invoke).mockRejectedValue({
      message: 'No entropy.',
      keyId: null
    });
    await expect(createNativeDeviceKeys()).rejects.toMatchObject({
      name: 'NativeDeviceKeysError',
      keyId: null
    });
  });

  it('passes post-quantum device key calls to the host as byte arrays', async () => {
    markDesktopRuntime();
    const keyId = 'dk_' + 'b'.repeat(32);
    const bytes = (length: number, start: number) =>
      Array.from({ length }, (_, i) => (start + i) & 0xff);
    const mlKemPublicKey = bytes(1184, 1);
    const mlDsaPublicKey = bytes(1952, 2);
    vi.mocked(invoke).mockResolvedValueOnce({ mlKemPublicKey, mlDsaPublicKey });
    const created = await createNativeDevicePqKeys(keyId);
    expect(created.mlKemPublicKey).toBeInstanceOf(Uint8Array);
    expect(Array.from(created.mlKemPublicKey)).toEqual(mlKemPublicKey);
    expect(Array.from(created.mlDsaPublicKey)).toEqual(mlDsaPublicKey);
    expect(invoke).toHaveBeenLastCalledWith('create_device_pq_keys', {
      keyId
    });

    // A key created before post-quantum keys has none: null, not an error.
    vi.mocked(invoke).mockResolvedValueOnce(null);
    expect(await nativeDevicePqPublicKeys(keyId)).toBeNull();
    vi.mocked(invoke).mockResolvedValueOnce({ mlKemPublicKey, mlDsaPublicKey });
    const stored = await nativeDevicePqPublicKeys(keyId);
    expect(Array.from(stored!.mlDsaPublicKey)).toEqual(mlDsaPublicKey);
    expect(invoke).toHaveBeenLastCalledWith('device_pq_public_keys', {
      keyId
    });

    // The shared secret arrives as raw bytes, not a JSON array.
    vi.mocked(invoke).mockResolvedValueOnce(
      Uint8Array.from(bytes(32, 9)).buffer
    );
    const secret = await decapsulateWithNativeDeviceKey(
      keyId,
      new Uint8Array([1, 2])
    );
    expect(secret).toBeInstanceOf(Uint8Array);
    expect(Array.from(secret)).toEqual(bytes(32, 9));
    expect(invoke).toHaveBeenLastCalledWith('decapsulate_with_device_key', {
      keyId,
      ciphertext: [1, 2]
    });

    // Tauri's postMessage fallback (a WebView that blocks the custom IPC
    // scheme) delivers the same raw bytes as a JSON number array. It is
    // accepted, copied, and the host's array zeroed.
    const fallback = bytes(32, 11);
    vi.mocked(invoke).mockResolvedValueOnce(fallback);
    const fallbackSecret = await decapsulateWithNativeDeviceKey(
      keyId,
      new Uint8Array([1, 2])
    );
    expect(fallbackSecret).toBeInstanceOf(Uint8Array);
    expect(Array.from(fallbackSecret)).toEqual(bytes(32, 11));
    expect(fallback).toEqual(new Array<number>(32).fill(0));

    vi.mocked(invoke).mockResolvedValueOnce(bytes(3309, 8));
    const signature = await signPqWithNativeDeviceKey(
      keyId,
      new Uint8Array([3]),
      new TextEncoder().encode('ctx')
    );
    expect(Array.from(signature)).toEqual(bytes(3309, 8));
    expect(invoke).toHaveBeenLastCalledWith('sign_pq_with_device_key', {
      keyId,
      message: [3],
      context: [0x63, 0x74, 0x78]
    });

    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await deleteNativeDeviceKeys(keyId);
    expect(invoke).toHaveBeenLastCalledWith('delete_device_keys', { keyId });

    // Host refusals reach the caller unchanged.
    vi.mocked(invoke).mockRejectedValueOnce(
      "This device's post-quantum key is not in the Keychain."
    );
    await expect(
      decapsulateWithNativeDeviceKey(keyId, new Uint8Array(1088))
    ).rejects.toBe("This device's post-quantum key is not in the Keychain.");
  });

  it('refuses malformed post-quantum replies from the host', async () => {
    markDesktopRuntime();
    const keyId = 'dk_' + 'd'.repeat(32);
    const mlKem = new Array<number>(1184).fill(1);
    const mlDsa = new Array<number>(1952).fill(2);
    // A sparse array of the right length, one hole at `hole`: `every`
    // would skip it, and `Uint8Array.from` would turn it into a zero.
    const sparse = (array: number[], hole: number) => {
      const copy = new Array<unknown>(array.length);
      array.forEach((byte, index) => {
        if (index !== hole) copy[index] = byte;
      });
      return copy;
    };
    const withByte = (array: number[], value: unknown) => {
      const copy: unknown[] = [...array];
      copy[7] = value;
      return copy;
    };
    const malformedKeys: unknown[] = [
      undefined,
      'keys',
      { mlKemPublicKey: mlKem },
      { mlKemPublicKey: mlKem.slice(1), mlDsaPublicKey: mlDsa },
      { mlKemPublicKey: mlKem, mlDsaPublicKey: [...mlDsa, 0] },
      { mlKemPublicKey: withByte(mlKem, 256), mlDsaPublicKey: mlDsa },
      { mlKemPublicKey: mlKem, mlDsaPublicKey: withByte(mlDsa, -1) },
      { mlKemPublicKey: withByte(mlKem, 1.5), mlDsaPublicKey: mlDsa },
      { mlKemPublicKey: withByte(mlKem, '7'), mlDsaPublicKey: mlDsa },
      { mlKemPublicKey: Uint8Array.from(mlKem), mlDsaPublicKey: mlDsa },
      { mlKemPublicKey: new Array<number>(1184), mlDsaPublicKey: mlDsa }
    ];
    for (const reply of malformedKeys) {
      vi.mocked(invoke).mockResolvedValueOnce(reply);
      await expect(createNativeDevicePqKeys(keyId)).rejects.toThrow(
        /malformed/
      );
      vi.mocked(invoke).mockResolvedValueOnce(reply);
      await expect(nativeDevicePqPublicKeys(keyId)).rejects.toThrow(
        /malformed/
      );
    }

    const signature = new Array<number>(3309).fill(3);
    for (const reply of [
      sparse(signature, 100),
      signature.slice(1),
      [...signature, 0],
      withByte(signature, 256),
      withByte(signature, -1),
      withByte(signature, null),
      new Uint8Array(3309).buffer
    ]) {
      vi.mocked(invoke).mockResolvedValueOnce(reply);
      await expect(
        signPqWithNativeDeviceKey(keyId, new Uint8Array(1), new Uint8Array(0))
      ).rejects.toThrow(/malformed ML-DSA signature/);
    }

    const secretBytes = new Array<number>(32).fill(1);
    const malformedSecrets: unknown[] = [
      sparse(secretBytes, 7),
      new Array<number>(32),
      new ArrayBuffer(31),
      new ArrayBuffer(33),
      secretBytes.slice(1),
      [...secretBytes, 0],
      withByte(secretBytes, 256),
      withByte(secretBytes, -1),
      withByte(secretBytes, 1.5),
      withByte(secretBytes, '7'),
      new Uint8Array(32),
      '0'.repeat(32),
      null
    ];
    for (const reply of malformedSecrets) {
      vi.mocked(invoke).mockResolvedValueOnce(reply);
      await expect(
        decapsulateWithNativeDeviceKey(keyId, new Uint8Array(1088))
      ).rejects.toThrow(/malformed ML-KEM shared secret/);
      // A refused array reply is still wiped.
      if (Array.isArray(reply)) {
        expect(reply.every((byte) => byte === 0)).toBe(true);
      }
    }
  });

  it('keeps post-quantum device keys to the macOS app', async () => {
    const keyId = 'dk_' + 'c'.repeat(32);
    await expect(createNativeDevicePqKeys(keyId)).rejects.toThrow(
      /only available in the macOS app/
    );
    await expect(nativeDevicePqPublicKeys(keyId)).rejects.toThrow(
      /only available in the macOS app/
    );
    await expect(
      decapsulateWithNativeDeviceKey(keyId, new Uint8Array(1088))
    ).rejects.toThrow(/only available in the macOS app/);
    await expect(
      signPqWithNativeDeviceKey(keyId, new Uint8Array(1), new Uint8Array(0))
    ).rejects.toThrow(/only available in the macOS app/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('streams a share link blob from Rust piece by piece, only as it is read', async () => {
    markDesktopRuntime();
    mockNativeBlobStream([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])], {
      contentLength: 5
    });

    const response = await desktopFetch(sharedBlobPath(BLOB_ID), {
      credentials: 'omit',
      headers: { 'x-openzcad-share-token': 'AbC-12_x' }
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('5');
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_open', {
      path: `/api/e2ee/share/blobs/${BLOB_ID}`,
      shareToken: 'AbC-12_x'
    });
    // Nothing is read from Rust before the caller reads the body.
    expect(nativeCommands()).toEqual(['desktop_blob_stream_open']);
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([
      1, 2, 3, 4, 5
    ]);
    expect(nativeCommands()).not.toContain('desktop_api_request');
    expect(vi.mocked(invoke).mock.calls).toContainEqual([
      'desktop_blob_stream_read',
      { streamId: 'stream-1' }
    ]);
  });

  it("hands Rust a share read's token beside its path, never in it", async () => {
    markDesktopRuntime();
    mockNativeBlobStream([new Uint8Array([7])]);
    const streamed = await desktopFetch(sharedBlobPath(BLOB_ID), {
      credentials: 'omit',
      headers: { 'x-openzcad-share-token': 'AbC-12_x' }
    });
    await streamed.arrayBuffer();
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_open', {
      path: `/api/e2ee/share/blobs/${BLOB_ID}`,
      shareToken: 'AbC-12_x'
    });

    for (const path of [
      '/api/e2ee/share',
      '/api/share',
      '/api/share/sources/artifact_1',
      // Not streamed: only a 32-hex blob id is.
      '/api/e2ee/share/blobs/blob_1'
    ]) {
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockResolvedValue({ status: 200, body: [] });
      await desktopFetch(path, {
        headers: { 'x-openzcad-share-token': 'AbC-12_x' }
      });
      expect(vi.mocked(invoke).mock.calls).toEqual([
        [
          'desktop_api_request',
          {
            request: {
              method: 'GET',
              path,
              contentType: undefined,
              body: undefined,
              shareToken: 'AbC-12_x'
            }
          }
        ]
      ]);
    }

    // A malformed token is dropped, as the Worker would ignore it, and
    // nothing without one names a token at all.
    for (const headers of [
      { 'x-openzcad-share-token': 'AbC 12' },
      { 'x-openzcad-share-token': 'a'.repeat(257) },
      {}
    ] as Record<string, string>[]) {
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockResolvedValue({ status: 404, body: [] });
      await desktopFetch('/api/share', { headers });
      const [command, args] = vi.mocked(invoke).mock.calls[0]!;
      expect(command).toBe('desktop_api_request');
      expect(
        (args as { request: Record<string, unknown> }).request
      ).not.toHaveProperty('shareToken');
      expect((args as { request: { path: string } }).request.path).toBe(
        '/api/share'
      );
    }
  });

  it('streams only blob and archived artifact reads; everything else stays buffered', async () => {
    markDesktopRuntime();
    mockNativeBlobStream([new Uint8Array([9])]);
    const streamed = await desktopFetch(
      `/api/e2ee/projects/proj_1/blobs/${BLOB_ID}`,
      { credentials: 'same-origin' }
    );
    await streamed.arrayBuffer();
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_open', {
      path: `/api/e2ee/projects/proj_1/blobs/${BLOB_ID}`
    });

    for (const [path, init] of [
      ['/api/e2ee/share/AbC-12_x', {}],
      [`/api/e2ee/share/AbC-12_x/blobs/${BLOB_ID.toUpperCase()}`, {}],
      [`/api/e2ee/share/AbC-12_x/blobs/${BLOB_ID}?download=1`, {}],
      [`/api/e2ee/projects/proj_1/blobs?tag=${'a'.repeat(64)}`, {}],
      [
        '/api/e2ee/projects/proj_1/blobs/uploads',
        { method: 'POST', body: '{}' }
      ],
      [`/api/e2ee/projects/proj_1/blobs/${BLOB_ID}`, { method: 'DELETE' }],
      [`/api/projects/proj_1/assets/${BLOB_ID}`, {}],
      ['/api/artifacts/artifact_1/download?extra=1', {}],
      ['/api/artifacts/artifact_1/download', { method: 'DELETE' }],
      ['/api/artifacts/artifact_1/download', { method: 'POST', body: '{}' }]
    ] as const) {
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockResolvedValue({ status: 200, body: [] });
      await desktopFetch(path, init);
      // A project write readies its credential first (projectWriteGate.ts).
      expect(
        nativeCommands().filter(
          (command) => command !== 'desktop_prepare_access'
        ),
        path
      ).toEqual(['desktop_api_request']);
    }
  });

  it.each(['/api/artifacts/artifact_large/download', '/api/account/export'])(
    'streams an authenticated download above the buffered bridge limit: %s',
    async (path) => {
      markDesktopRuntime();
      const chunk = new Uint8Array(1024 * 1024).fill(17);
      const count = 51;
      mockNativeBlobStream(
        Array.from({ length: count }, () => chunk),
        {
          contentLength: count * chunk.byteLength
        }
      );
      const response = await desktopFetch(path);
      expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_open', {
        path
      });
      const reader = response.body!.getReader();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        expect(value[0]).toBe(17);
        total += value.byteLength;
      }
      expect(total).toBe(51 * 1024 * 1024);
      expect(nativeCommands()).not.toContain('desktop_api_request');
    }
  );

  it('carries a refused blob read back whole, with its status and words', async () => {
    markDesktopRuntime();
    mockNativeBlobStream([], {
      status: 404,
      contentType: 'application/json',
      streamId: null,
      body: Array.from(new TextEncoder().encode('{"error":"Not found."}'))
    });

    const response = await desktopFetch(sharedBlobUrl('AbC-12_x', BLOB_ID));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found.' });
    expect(nativeCommands()).toEqual(['desktop_blob_stream_open']);
  });

  it('ends the native download when the body is cancelled or the request aborted', async () => {
    markDesktopRuntime();
    mockNativeBlobStream([new Uint8Array([1]), new Uint8Array([2])]);
    const cancelled = await desktopFetch(sharedBlobUrl('AbC-12_x', BLOB_ID));
    const reader = cancelled.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });

    vi.mocked(invoke).mockClear();
    mockNativeBlobStream(['stall']);
    const controller = new AbortController();
    const aborted = await desktopFetch(sharedBlobUrl('AbC-12_x', BLOB_ID), {
      signal: controller.signal
    });
    const pending = aborted.body!.getReader().read();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });
  });

  it('cancels a stream opened after its request was aborted', async () => {
    markDesktopRuntime();
    const controller = new AbortController();
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'desktop_blob_stream_open') {
        controller.abort();
        return { status: 200, streamId: 'stream-1', body: [] };
      }
      return undefined;
    });

    await expect(
      desktopFetch(sharedBlobUrl('AbC-12_x', BLOB_ID), {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });
  });

  it('fails the body when Rust reports a broken download', async () => {
    markDesktopRuntime();
    mockNativeBlobStream([
      new Uint8Array([1]),
      new Error('The OpenZCAD cloud download stopped.')
    ]);
    const response = await desktopFetch(sharedBlobUrl('AbC-12_x', BLOB_ID));
    await expect(response.arrayBuffer()).rejects.toThrow(
      'The OpenZCAD cloud download stopped.'
    );
  });

  it('opens a share link blob larger than the buffered 50 MiB bridge cap', async () => {
    markDesktopRuntime();
    const MiB = 1024 * 1024;
    const pieces: Uint8Array[] = Array.from(
      { length: 60 },
      () => new Uint8Array(MiB)
    );
    pieces.push(new Uint8Array([7]));
    mockNativeBlobStream(pieces, { contentLength: 60 * MiB + 1 });

    const bytes = await readSharedSourceBytes(
      sharedBlobPath(BLOB_ID),
      'bracket.step',
      desktopFetch,
      128 * MiB,
      30_000,
      { 'x-openzcad-share-token': 'AbC-12_x' }
    );

    expect(bytes?.byteLength).toBe(60 * MiB + 1);
    expect(bytes?.[60 * MiB]).toBe(7);
    expect(nativeCommands()).not.toContain('desktop_api_request');
  });

  it("keeps the share reader's size cap and idle budget over the native stream", async () => {
    markDesktopRuntime();
    // Past the cap: the reader stops, and so does the native download.
    mockNativeBlobStream([new Uint8Array(6), new Uint8Array(6)]);
    await expect(
      readSharedSourceBytes(
        sharedBlobUrl('AbC-12_x', BLOB_ID),
        'bracket.step',
        desktopFetch,
        10,
        30_000
      )
    ).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });

    // A stalled native read fails within the idle budget and is cancelled.
    vi.mocked(invoke).mockClear();
    mockNativeBlobStream([new Uint8Array(1), 'stall']);
    await expect(
      readSharedSourceBytes(
        sharedBlobUrl('AbC-12_x', BLOB_ID),
        'bracket.step',
        desktopFetch,
        10,
        50
      )
    ).rejects.toThrow('stopped downloading');
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });
  });

  it("streams a member's encrypted project blob with its progress and cap", async () => {
    markDesktopRuntime();
    mockNativeBlobStream([new Uint8Array([1, 2]), new Uint8Array([3])]);
    const onProgress = vi.fn();
    const api = createContentBlobsApi(desktopFetch);

    const blob = await api.download(
      'proj_1',
      BLOB_ID,
      3,
      undefined,
      onProgress
    );

    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([
      1, 2, 3
    ]);
    expect(onProgress).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_open', {
      path: `/api/e2ee/projects/proj_1/blobs/${BLOB_ID}`
    });

    vi.mocked(invoke).mockClear();
    mockNativeBlobStream([new Uint8Array([1, 2]), new Uint8Array([3, 4])]);
    await expect(api.download('proj_1', BLOB_ID, 3)).rejects.toMatchObject({
      code: 'limit-exceeded'
    });
    expect(invoke).toHaveBeenCalledWith('desktop_blob_stream_cancel', {
      streamId: 'stream-1'
    });
  });

  /** Each native stream answers its own number, then its end. */
  function mockNumberedNativeStreams() {
    let opened = 0;
    const served = new Set<string>();
    vi.mocked(invoke).mockImplementation(
      async (command: string, args?: unknown) => {
        if (command === 'desktop_blob_stream_open') {
          opened += 1;
          return { status: 200, streamId: `stream-${opened}`, body: [] };
        }
        const { streamId } = args as { streamId: string };
        if (command === 'desktop_blob_stream_read') {
          if (served.has(streamId)) return new ArrayBuffer(0);
          served.add(streamId);
          return new Uint8Array([Number(streamId.slice(7))]).buffer;
        }
        return undefined;
      }
    );
    return () => opened;
  }

  /** Lets queued native calls run (the bridge imports Tauri lazily). */
  async function settle() {
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  it('queues blob reads past the native stream limit instead of failing them', async () => {
    markDesktopRuntime();
    const opened = mockNumberedNativeStreams();
    const fetches = Array.from({ length: 6 }, (_, index) =>
      desktopFetch(sharedBlobUrl(`token-${index}`, BLOB_ID))
    );
    await settle();
    // Four streams run; the rest wait for a slot rather than being refused.
    expect(opened()).toBe(4);

    const bodies: number[][] = [];
    for (const pending of fetches) {
      const response = await pending;
      bodies.push(Array.from(new Uint8Array(await response.arrayBuffer())));
    }
    expect(bodies).toHaveLength(6);
    expect(bodies.every((body) => body.length === 1)).toBe(true);
    expect(opened()).toBe(6);
  });

  it('rejects a request aborted during the Tauri await before queue registration', async () => {
    markDesktopRuntime();
    const opened = mockNumberedNativeStreams();
    const held = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        desktopFetch(sharedBlobUrl(`token-held-${index}`, BLOB_ID))
      )
    );
    const controller = new AbortController();
    const outcome = desktopFetch(
      sharedBlobUrl('token-abort-before-queue', BLOB_ID),
      {
        signal: controller.signal
      }
    ).then(
      () => 'resolved',
      (error: unknown) => (error instanceof Error ? error.name : 'unknown')
    );
    // desktopFetch checked the signal, then yielded to tauriCore(). Abort
    // before nativeBlobStreamSlot registers its waiter, with all slots held.
    controller.abort();
    try {
      expect(
        await Promise.race([outcome, settle().then(() => 'pending')])
      ).toBe('AbortError');
      expect(opened()).toBe(4);
    } finally {
      await Promise.all(held.map((response) => response.body!.cancel()));
      await outcome;
    }
    // The rejected request neither opened a stream nor left a queue entry.
    const later = await desktopFetch(
      sharedBlobUrl('token-after-abort', BLOB_ID)
    );
    expect(opened()).toBe(5);
    await later.arrayBuffer();
  });

  it('drops a queued blob read whose request is aborted', async () => {
    markDesktopRuntime();
    const opened = mockNumberedNativeStreams();
    const held = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        desktopFetch(sharedBlobUrl(`token-${index}`, BLOB_ID))
      )
    );
    const controller = new AbortController();
    const queued = desktopFetch(sharedBlobUrl('token-queued', BLOB_ID), {
      signal: controller.signal
    });
    await settle();
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(opened()).toBe(4);

    // The aborted caller took no slot: the next one opens once a body ends.
    const next = desktopFetch(sharedBlobUrl('token-next', BLOB_ID));
    await settle();
    expect(opened()).toBe(4);
    await held[0]!.arrayBuffer();
    const response = await next;
    expect(opened()).toBe(5);
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([
      5
    ]);

    // A cancelled body frees its slot too.
    await held[1]!.body!.cancel();
    await held[2]!.arrayBuffer();
    await held[3]!.arrayBuffer();
    const later = await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        desktopFetch(sharedBlobUrl(`token-later-${index}`, BLOB_ID))
      )
    );
    expect(opened()).toBe(9);
    await Promise.all(later.map((each) => each.arrayBuffer()));
  });
});

describe('an account write answered 401 by the native host (#2618)', () => {
  const ok = {
    status: 200,
    contentType: 'application/json',
    body: Array.from(new TextEncoder().encode('{}'))
  };
  const unauthorized = {
    status: 401,
    contentType: 'application/json',
    body: Array.from(new TextEncoder().encode('{"code":"AUTH_REQUIRED"}'))
  };

  async function approvalWrite(isActive: () => boolean) {
    const { writeRequest } = await import('./e2ee/accountKeys');
    const { createE2eeApi } = await import('./e2ee/e2eeApi');
    const api = createE2eeApi(desktopFetch);
    const ctx = {
      userId: 'user_bridge',
      assertActive: () => {
        if (!isActive())
          throw new DOMException('The encryption session ended.', 'AbortError');
      }
    } as unknown as Parameters<typeof writeRequest>[0];
    return writeRequest(ctx, () =>
      api.completeApproval('approval_1', {
        grant: { statement: 'AA', signature: 'AA' }
      })
    );
  }

  it('readies the credential so the host hands its 401 back, and sends nothing after a lock during the refresh', async () => {
    markDesktopRuntime();
    let active = true;
    let prepares = 0;
    const sent: unknown[] = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'desktop_prepare_access') {
        prepares += 1;
        // The renderer readies a fresh credential after the 401: the
        // account locks while that refresh runs.
        if (prepares === 2) active = false;
        return `handle_${prepares}`;
      }
      if (command === 'desktop_api_request') {
        sent.push(
          (args as { request: { prepared?: string } }).request.prepared
        );
        return unauthorized;
      }
      throw new Error(`unexpected ${command}`);
    });
    await expect(approvalWrite(() => active)).rejects.toHaveProperty(
      'name',
      'AbortError'
    );
    // Sent once, with the credential readied for it: the host answers its
    // 401 instead of refreshing and replaying it past the guard.
    expect(sent).toEqual(['handle_1']);
    expect(prepares).toBe(2);
  });

  it('retries once from the renderer, checked again, while the account stays unlocked', async () => {
    markDesktopRuntime();
    let checks = 0;
    const sent: unknown[] = [];
    let prepares = 0;
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'desktop_prepare_access') return `handle_${++prepares}`;
      if (command === 'desktop_api_request') {
        sent.push(
          (args as { request: { prepared?: string } }).request.prepared
        );
        return sent.length === 1 ? unauthorized : ok;
      }
      throw new Error(`unexpected ${command}`);
    });
    await approvalWrite(() => {
      checks += 1;
      return true;
    });
    expect(sent).toEqual(['handle_1', 'handle_2']);
    // At `writeRequest`, as the request starts, then before each send.
    expect(checks).toBeGreaterThanOrEqual(3);
  });

  /** A host that answers 401 and a lock during the renderer's refresh. */
  function lockDuringRefresh(lock: () => void) {
    let prepares = 0;
    const sent: unknown[] = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === 'desktop_prepare_access') {
        prepares += 1;
        if (prepares === 2) lock();
        return `handle_${prepares}`;
      }
      if (command === 'desktop_api_request') {
        sent.push(
          (args as { request: { prepared?: string } }).request.prepared
        );
        return unauthorized;
      }
      throw new Error(`unexpected ${command}`);
    });
    return sent;
  }

  it('keeps a write’s send check through a wrapper that copies its request (#2637 review 1)', async () => {
    markDesktopRuntime();
    let active = true;
    const sent = lockDuringRefresh(() => {
      active = false;
    });
    const { sendingWith } = await import('./sendChecks');
    const { createProjectPreferenceApi } =
      await import('./e2ee/projectPreferences');
    // As the automatic migration's fetcher did: `{ ...init, signal }`.
    const signal = new AbortController().signal;
    const api = createProjectPreferenceApi((path, init) =>
      desktopFetch(path, { ...init, signal })
    );
    await expect(
      sendingWith(
        () => {
          if (!active) throw new DOMException('ended', 'AbortError');
        },
        () => api.save({ record: 'AA', recordMac: 'AA' })
      )
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(sent).toEqual(['handle_1']);
  });

  it('checks the automatic migration’s key session before a retry of its preference write (#2637 review 1)', async () => {
    markDesktopRuntime();
    let active = true;
    const sent = lockDuringRefresh(() => {
      active = false;
    });
    const { sessionFetcher } = await import('./e2ee/automaticMigration');
    const { createProjectPreferenceApi } =
      await import('./e2ee/projectPreferences');
    const api = createProjectPreferenceApi(
      sessionFetcher(() => active, new AbortController().signal)
    );
    await expect(
      api.save({ record: 'AA', recordMac: 'AA' })
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(sent).toEqual(['handle_1']);
  });

  it('leaves an unchecked account request to the host’s own refresh', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue(ok);
    await desktopFetch('/api/e2ee/approvals/approval_1/complete', {
      method: 'POST',
      body: '{}'
    });
    expect(nativeCommands()).toEqual(['desktop_api_request']);
    expect(vi.mocked(invoke).mock.calls[0]![1]).not.toHaveProperty(
      'request.prepared'
    );
  });
});

describe('a credential write whose key session ends while the bridge prepares (#2619 final 2b)', () => {
  it('re-checks the operation guard immediately before the native send', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue({
      status: 200,
      contentType: 'application/json',
      body: Array.from(new TextEncoder().encode('{}'))
    });
    const { writeRequest } = await import('./e2ee/accountKeys');
    const { createE2eeApi } = await import('./e2ee/e2eeApi');
    const api = createE2eeApi(desktopFetch);
    let active = true;
    const ctx = {
      userId: 'user_bridge',
      assertActive: () => {
        if (!active)
          throw new DOMException('The encryption session ended.', 'AbortError');
      }
    } as unknown as Parameters<typeof writeRequest>[0];
    // The check at `writeRequest` passes; the account locks while the
    // bridge loads Tauri and reads the body.
    const sent = writeRequest(ctx, () =>
      api.completeApproval('approval_1', {
        grant: { statement: 'AA', signature: 'AA' }
      })
    );
    active = false;
    await expect(sent).rejects.toHaveProperty('name', 'AbortError');
    expect(nativeCommands()).not.toContain('desktop_api_request');
  });

  it('re-checks the switch reseal’s guard immediately before its native send', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValue({
      status: 200,
      contentType: 'application/json',
      body: Array.from(new TextEncoder().encode('{}'))
    });
    const { sendingWith } = await import('./sendChecks');
    const { createProjectPreferenceApi } =
      await import('./e2ee/projectPreferences');
    const api = createProjectPreferenceApi(desktopFetch);
    let active = true;
    const sent = sendingWith(
      () => {
        if (!active) throw new DOMException('ended', 'AbortError');
      },
      () => api.save({ record: 'AA', recordMac: 'AA' })
    );
    active = false;
    await expect(sent).rejects.toHaveProperty('name', 'AbortError');
    expect(nativeCommands()).not.toContain('desktop_api_request');
  });
});

describe('a Keychain command whose key session ends while the bridge loads Tauri (#2618 re-check)', () => {
  const keyId = 'dk_' + 'c'.repeat(32);
  const bytes = new Uint8Array([1, 2, 3]);
  const calls: [string, (guard: () => void) => Promise<unknown>][] = [
    ['sign', (guard) => signWithNativeDeviceKey(keyId, bytes, guard)],
    ['derive', (guard) => deriveWithNativeDeviceKey(keyId, bytes, guard)],
    ['create PQ keys', (guard) => createNativeDevicePqKeys(keyId, guard)],
    ['read PQ public keys', (guard) => nativeDevicePqPublicKeys(keyId, guard)],
    [
      'decapsulate',
      (guard) => decapsulateWithNativeDeviceKey(keyId, bytes, guard)
    ],
    [
      'sign with ML-DSA',
      (guard) => signPqWithNativeDeviceKey(keyId, bytes, bytes, guard)
    ]
  ];

  it.each(calls)(
    'never dispatches %s once the guard fails after the import',
    async (_name, call) => {
      markDesktopRuntime();
      vi.mocked(invoke).mockResolvedValue([]);
      let active = true;
      const guard = vi.fn(() => {
        if (!active) throw new DOMException('The session ended.', 'AbortError');
      });
      // The call starts while the session is live; it ends during the
      // dynamic Tauri import, before the command is dispatched.
      const sent = call(guard);
      active = false;
      await expect(sent).rejects.toHaveProperty('name', 'AbortError');
      expect(guard).toHaveBeenCalledTimes(1);
      expect(invoke).not.toHaveBeenCalled();
    }
  );

  it('dispatches after a passing guard', async () => {
    markDesktopRuntime();
    vi.mocked(invoke).mockResolvedValueOnce([7, 8]);
    const guard = vi.fn();
    const signature = await signWithNativeDeviceKey(keyId, bytes, guard);
    expect(Array.from(signature)).toEqual([7, 8]);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(invoke).mock.invocationCallOrder[0]!
    );
  });
});
