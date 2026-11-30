/**
 * Review round 5 (decline-first): "Don't use AI" takes effect at once.
 * It aborts, through the account's send signal, every built-in request in
 * progress or queued, and nothing is dispatched after it: not once a
 * native credential has been readied (macOS, iPad), and not as the retry
 * after a 401. A switch to a personal key keeps the built-in gate in
 * force until the account's settings say so, since the Worker reads them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AppSettingsResponse,
  type AssistantCredentialSource,
  type AssistantDataConsentTicketedRecord,
  type UpdateAppSettingsRequest
} from '@openzcad/shared';
import type { CadDocumentDigest } from '@openzcad/ai-contracts';
import { api } from '../api';
import { streamAssistantReply } from '../assistantStream';
import { CloudSettingsAutosave } from '../cloudSettingsAutosave';
import { nativePrepare } from '../nativeShell';
import type * as NativeShell from '../nativeShell';
import {
  builtInAssistantMaySendNow,
  builtInAssistantSendSignal,
  chooseBuiltInAssistantConsent,
  createBuiltInAssistantSendGate,
  reloadBuiltInAssistantConsent,
  resetBuiltInAssistantConsentStore
} from './builtInAssistantConsent';
import {
  ASSISTANT_OPT_IN_DECLINED_HERE,
  ASSISTANT_PERSONAL_KEY_SWITCH_PENDING
} from './dataConsentCopy';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
// The iPhone and iPad shell, switched on per test.
const shell = vi.hoisted(() => ({ on: false }));
vi.mock('../nativeShell', async (importOriginal) => {
  const actual = await importOriginal<typeof NativeShell>();
  return {
    ...actual,
    isIosShell: () => shell.on,
    nativePrepare: vi.fn()
  };
});

const ACCOUNT = 'user_decline';
const ALLOWED: AssistantDataConsentTicketedRecord = {
  consent: 'allowed',
  version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
  updatedAt: 1,
  revision: 1,
  ticket: 'ticket-allowed'
};
const DECLINED: AssistantDataConsentTicketedRecord = {
  ...ALLOWED,
  consent: 'declined',
  revision: 2,
  ticket: 'ticket-declined'
};

const digest = {
  projectId: 'proj_decline',
  name: 'Bracket'
} as unknown as CadDocumentDigest;

/** Every request the page sends from the browser or the iPad shell. */
const network =
  vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** The panel's gate on the built-in AI, as App builds it. */
function builtInGate(
  selected: AssistantCredentialSource = 'deployment',
  saved: () => AssistantCredentialSource | null = () => 'deployment'
) {
  return createBuiltInAssistantSendGate(() => ({
    account: ACCOUNT,
    selected,
    saved: saved()
  }));
}

/** A turn sent as the panel sends it: under the gate and its signal. */
function sendTurn(gate = builtInGate()) {
  const signal = gate.signal();
  return streamAssistantReply(
    { prompt: 'Make the wall 3 mm', digest },
    {
      ...(signal ? { signal } : {}),
      sendBlocked: () => gate.refusal(),
      intendedRoute: () => gate.intendedRoute()
    }
  );
}

async function allowedAccount() {
  vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue(ALLOWED);
  await reloadBuiltInAssistantConsent(ACCOUNT);
  expect(builtInAssistantMaySendNow(ACCOUNT)).toBe(true);
}

const json401 = {
  status: 401,
  body: Array.from(new TextEncoder().encode('{"error":"expired"}')),
  contentType: 'application/json'
};

beforeEach(() => {
  resetBuiltInAssistantConsentStore();
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  shell.on = false;
  network.mockReset();
  vi.unstubAllGlobals();
  delete (window as Window & { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  vi.mocked(invoke).mockReset();
  vi.mocked(nativePrepare).mockReset();
  vi.restoreAllMocks();
});

describe('review round 5: a decline stops what is on its way', () => {
  it('aborts the account’s send signal before the decline is saved, and blocks every send', async () => {
    await allowedAccount();
    const saved = deferred<AssistantDataConsentTicketedRecord>();
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => saved.promise
    );
    const gate = builtInGate();
    const signal = builtInAssistantSendSignal(ACCOUNT);
    const declined = chooseBuiltInAssistantConsent(ACCOUNT, false);
    // At once, with the save still on its way.
    expect(signal.aborted).toBe(true);
    expect(gate.refusal()).toBe(ASSISTANT_OPT_IN_DECLINED_HERE);
    expect(builtInAssistantMaySendNow(ACCOUNT)).toBe(false);
    // A turn started now is refused before it sends anything.
    await expect(sendTurn(gate)).rejects.toMatchObject({
      code: 'AI_SEND_BLOCKED'
    });
    expect(network).not.toHaveBeenCalled();
    saved.resolve(DECLINED);
    expect(await declined).toBe(true);
    expect(gate.refusal()).not.toBeNull();
  });

  it('keeps blocking every send after a decline whose save failed', async () => {
    await allowedAccount();
    vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValue(
      new Error('offline')
    );
    expect(await chooseBuiltInAssistantConsent(ACCOUNT, false)).toBe(false);
    // The server still holds "allowed"; this device never sends meanwhile.
    expect(builtInAssistantGateRefusal()).toBe(ASSISTANT_OPT_IN_DECLINED_HERE);
    await expect(sendTurn()).rejects.toMatchObject({
      code: 'AI_SEND_BLOCKED'
    });
    expect(network).not.toHaveBeenCalled();
  });

  it('sends nothing when the decline comes while the desktop app readies its credential', async () => {
    await allowedAccount();
    // The decline's save is still on its way when the send would go.
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => new Promise(() => {})
    );
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    const prepared = deferred<string>();
    const preparing = deferred<void>();
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'desktop_prepare_access') {
        preparing.resolve();
        return prepared.promise;
      }
      return {
        status: 200,
        body: Array.from(new TextEncoder().encode('{}')),
        contentType: 'application/json'
      };
    });
    const reply = sendTurn();
    await preparing.promise;
    void chooseBuiltInAssistantConsent(ACCOUNT, false);
    prepared.resolve('handle-before-decline');
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === 'desktop_api_request')
    ).toEqual([]);
  });

  it('sends nothing when the decline comes while the desktop app readies the retry after a 401', async () => {
    await allowedAccount();
    // The decline's save is still on its way when the send would go.
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => new Promise(() => {})
    );
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    const refreshed = deferred<string>();
    const retrying = deferred<void>();
    let prepares = 0;
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'desktop_prepare_access') {
        prepares += 1;
        if (prepares === 1) return 'handle-expired';
        retrying.resolve();
        return refreshed.promise;
      }
      // The credential the first send was readied with has expired.
      return json401;
    });
    const reply = sendTurn();
    await retrying.promise;
    void chooseBuiltInAssistantConsent(ACCOUNT, false);
    refreshed.resolve('handle-refreshed');
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
    // The first send went before the decline; the retry never does.
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === 'desktop_api_request')
    ).toHaveLength(1);
  });

  it('sends nothing when the decline comes while the iPad app readies its credential', async () => {
    await allowedAccount();
    // The decline's save is still on its way when the send would go.
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => new Promise(() => {})
    );
    shell.on = true;
    const prepared = deferred<string | null>();
    const preparing = deferred<void>();
    vi.mocked(nativePrepare).mockImplementation(() => {
      preparing.resolve();
      return prepared.promise;
    });
    network.mockResolvedValue(new Response('{}', { status: 200 }));
    const reply = sendTurn();
    await preparing.promise;
    void chooseBuiltInAssistantConsent(ACCOUNT, false);
    prepared.resolve('A'.repeat(43));
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
    expect(network).not.toHaveBeenCalled();
  });

  it('sends nothing when the decline comes while the iPad app readies the retry after a 401', async () => {
    await allowedAccount();
    // The decline's save is still on its way when the send would go.
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => new Promise(() => {})
    );
    shell.on = true;
    const refreshed = deferred<string | null>();
    const retrying = deferred<void>();
    vi.mocked(nativePrepare)
      .mockResolvedValueOnce('A'.repeat(43))
      .mockImplementationOnce(() => {
        retrying.resolve();
        return refreshed.promise;
      });
    network.mockResolvedValue(
      new Response('{"error":"expired"}', { status: 401 })
    );
    const reply = sendTurn();
    await retrying.promise;
    void chooseBuiltInAssistantConsent(ACCOUNT, false);
    refreshed.resolve('B'.repeat(43));
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
    expect(network).toHaveBeenCalledTimes(1);
  });
});

/** The gate's refusal for the account on the built-in AI. */
function builtInAssistantGateRefusal() {
  return builtInGate().refusal();
}

function settingsWith(source: AssistantCredentialSource): AppSettings {
  const value = structuredClone(DEFAULT_APP_SETTINGS);
  value.assistant.enabled = true;
  value.assistant.credentialSource = source;
  return value;
}

function accountResponse(
  value: AppSettings,
  revision: number
): AppSettingsResponse {
  return {
    settings: value,
    revision,
    synced: true,
    credential: { stored: true, storageAvailable: true },
    effectiveAssistant: {
      configured: true,
      source: value.assistant.credentialSource,
      provider: value.assistant.provider,
      model: value.assistant.model,
      reasoningEffort: value.assistant.reasoningEffort
    }
  };
}

/**
 * The page's settings autosave as App wires it: the account's saved
 * settings are whatever the last server response held.
 */
function switchingToPersonal(
  save: (request: UpdateAppSettingsRequest) => Promise<AppSettingsResponse>
) {
  const update = vi.fn(save);
  const builtIn = settingsWith('deployment');
  let saved: AppSettingsResponse = accountResponse(builtIn, 1);
  const autosave = new CloudSettingsAutosave({
    initialSettings: builtIn,
    initialSyncedRevision: 1,
    api: {
      updateSettings: update,
      getSettings: async () => saved
    },
    connectivity: { isOnline: () => true, subscribe: () => () => undefined },
    autosaveDelayMs: 0,
    maxAutomaticRetries: 0,
    onAccountSettings: (response) => {
      saved = response;
    }
  });
  autosave.connectSession(ACCOUNT, saved);
  // The user picks a personal key on this device.
  autosave.schedule(settingsWith('personal'));
  const gate = builtInGate(
    'personal',
    () => saved.settings.assistant.credentialSource
  );
  return { autosave, gate, update };
}

describe('review round 5: a switch to a personal key', () => {
  it('keeps the built-in gate until the switch is saved, while the save stalls', async () => {
    await allowedAccount();
    const landed = deferred<AppSettingsResponse>();
    const { autosave, gate, update } = switchingToPersonal(
      () => landed.promise
    );
    // The save is on its way, and stalls there.
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    // The account allows the built-in AI and nothing is unresolved, but
    // the Worker would still use it: nothing is sent.
    expect(gate.refusal()).toBe(ASSISTANT_PERSONAL_KEY_SWITCH_PENDING);
    await expect(sendTurn(gate)).rejects.toMatchObject({
      code: 'AI_SEND_BLOCKED'
    });
    // A decline meanwhile still stops a built-in request in progress.
    expect(gate.signal()).not.toBeNull();
    landed.resolve(accountResponse(settingsWith('personal'), 2));
    // Saved: requests go to the personal key, and the gate steps aside.
    await vi.waitFor(() => expect(gate.refusal()).toBeNull());
    expect(gate.signal()).toBeNull();
    autosave.dispose();
  });

  it('keeps the built-in gate after a failed decline and a switch whose save fails', async () => {
    await allowedAccount();
    vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValue(
      new Error('offline')
    );
    expect(await chooseBuiltInAssistantConsent(ACCOUNT, false)).toBe(false);
    const { autosave, gate, update } = switchingToPersonal(async () => {
      throw new Error('offline');
    });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await autosave.whenIdle();
    expect(gate.refusal()).toBe(ASSISTANT_PERSONAL_KEY_SWITCH_PENDING);
    await expect(sendTurn(gate)).rejects.toMatchObject({
      code: 'AI_SEND_BLOCKED'
    });
    expect(network).not.toHaveBeenCalled();
    autosave.dispose();
  });
});

/** The URL a request was sent to, whichever form `fetch` was given. */
function sentUrl(input: RequestInfo | URL): string {
  return input instanceof Request
    ? input.url
    : input instanceof URL
      ? input.href
      : input;
}

/** The route each request the page sent stated, in order. */
function statedRoutes(): (string | null)[] {
  return network.mock.calls.map(([input]) =>
    new URL(sentUrl(input), 'https://zcad.app').searchParams.get('route')
  );
}

const routeMismatch = () =>
  Response.json(
    {
      error: 'Your AI assistant settings changed.',
      code: 'ASSISTANT_ROUTE_MISMATCH'
    },
    { status: 409 }
  );

/**
 * Review round 6, finding 1: the Worker routes by the account's saved
 * settings, and every request states the route this page means; one the
 * settings do not select is refused, and nothing is resent.
 */
describe('review round 6: every request states its route', () => {
  it('states route=builtin for the built-in AI', async () => {
    await allowedAccount();
    network.mockResolvedValue(routeMismatch());
    await expect(sendTurn()).rejects.toMatchObject({
      code: 'ASSISTANT_ROUTE_MISMATCH'
    });
    expect(statedRoutes()).toEqual(['builtin']);
  });

  it('sends nothing to the built-in AI from a stale tab after another tab switched the account back', async () => {
    // A decline's save failed, so the record still says "Use AI".
    await allowedAccount();
    vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValue(
      new Error('offline')
    );
    expect(await chooseBuiltInAssistantConsent(ACCOUNT, false)).toBe(false);
    // This tab saved a switch to a personal key; its copy of the account's
    // settings still says so after another tab switched back.
    const gate = builtInGate('personal', () => 'personal');
    expect(gate.refusal()).toBeNull();
    // The Worker reads the newer settings: built-in AI.
    network.mockResolvedValue(routeMismatch());
    await expect(sendTurn(gate)).rejects.toMatchObject({
      code: 'ASSISTANT_ROUTE_MISMATCH'
    });
    // One request, stating the personal key, and no resend or retry.
    expect(statedRoutes()).toEqual(['personal']);
  });

  it.each([
    ['deployment', 'deployment'],
    ['personal', 'deployment'],
    ['personal', null],
    ['personal', 'personal']
  ] as const)(
    'never states route=builtin with a decline unconfirmed (selected %s, saved %s)',
    async (selected, saved) => {
      await allowedAccount();
      vi.spyOn(api, 'saveAssistantDataConsent').mockRejectedValue(
        new Error('offline')
      );
      expect(await chooseBuiltInAssistantConsent(ACCOUNT, false)).toBe(false);
      network.mockResolvedValue(routeMismatch());
      await sendTurn(builtInGate(selected, () => saved)).catch(() => null);
      expect(statedRoutes().filter((route) => route !== 'personal')).toEqual(
        []
      );
    }
  );

  it('carries the route through the desktop app’s native request', async () => {
    await allowedAccount();
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    vi.mocked(invoke).mockImplementation(async (command: string) =>
      command === 'desktop_prepare_access'
        ? 'handle'
        : {
            status: 409,
            body: Array.from(
              new TextEncoder().encode(
                '{"code":"ASSISTANT_ROUTE_MISMATCH","error":"changed"}'
              )
            ),
            contentType: 'application/json'
          }
    );
    await expect(sendTurn()).rejects.toMatchObject({
      code: 'ASSISTANT_ROUTE_MISMATCH'
    });
    const sent = vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === 'desktop_api_request');
    expect(sent).toHaveLength(1);
    expect((sent[0]![1] as { request: { path: string } }).request.path).toBe(
      '/api/assistant/proposals?route=builtin'
    );
  });

  it('carries the route through the iPad app’s proxied request', async () => {
    await allowedAccount();
    shell.on = true;
    vi.mocked(nativePrepare).mockResolvedValue('A'.repeat(43));
    network.mockResolvedValue(routeMismatch());
    await expect(sendTurn()).rejects.toMatchObject({
      code: 'ASSISTANT_ROUTE_MISMATCH'
    });
    expect(network).toHaveBeenCalledTimes(1);
    expect(sentUrl(network.mock.calls[0]![0])).toContain(
      '/api/assistant/proposals?route=builtin'
    );
  });
});
