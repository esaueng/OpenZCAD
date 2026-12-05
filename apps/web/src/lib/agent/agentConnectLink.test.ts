import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agentConnectState,
  captureAgentConnectLink,
  clearAgentConnectRequest,
  requestAgentConnectCode,
  startAgentConnectLink
} from './agentConnectLink';
import {
  handOffAgentConnect,
  listenForAgentConnect
} from './agentConnectHandoff';

const SLOT = 'A'.repeat(22);
const SECRET = 'B'.repeat(42) + 'A';
const FRAGMENT = `${SLOT}.${SECRET}`;

function history() {
  return { state: { kept: true }, replaceState: vi.fn() };
}

afterEach(() => {
  const request = agentConnectState().request;
  if (request) clearAgentConnectRequest(request.id);
});

describe('captureAgentConnectLink', () => {
  it('takes the secret off the address bar and out of history at once', () => {
    const h = history();
    const fragment = captureAgentConnectLink(
      { pathname: '/agent-connect', hash: `#${FRAGMENT}` },
      h
    );
    expect(fragment).toBe(FRAGMENT);
    // Replaced, not pushed: Back cannot return to the secret.
    expect(h.replaceState).toHaveBeenCalledTimes(1);
    expect(h.replaceState).toHaveBeenCalledWith({ kept: true }, '', '/');
  });

  it('scrubs a malformed link too, and keeps nothing from it', () => {
    const h = history();
    expect(
      captureAgentConnectLink(
        { pathname: '/agent-connect/', hash: '#short.secret' },
        h
      )
    ).toBeNull();
    expect(h.replaceState).toHaveBeenCalledWith({ kept: true }, '', '/');
  });

  it('leaves every other URL alone', () => {
    const h = history();
    expect(
      captureAgentConnectLink({ pathname: '/', hash: `#${FRAGMENT}` }, h)
    ).toBeNull();
    expect(h.replaceState).not.toHaveBeenCalled();
  });
});

describe('the BroadcastChannel handoff', () => {
  it('hands the link to one open tab with a project, which queues it', async () => {
    const stopOpen = listenForAgentConnect(() => true, 'open-tab');
    const stopBusy = listenForAgentConnect(() => false, 'busy-tab');
    try {
      await expect(
        handOffAgentConnect(FRAGMENT, 1_000, 'new-tab')
      ).resolves.toBe(true);
      expect(agentConnectState().request).toMatchObject({
        kind: 'link',
        fragment: FRAGMENT
      });
    } finally {
      stopOpen();
      stopBusy();
    }
  });

  it('keeps the link when no tab takes it', async () => {
    const stop = listenForAgentConnect(() => false, 'empty-tab');
    try {
      await expect(handOffAgentConnect(FRAGMENT, 50, 'new-tab')).resolves.toBe(
        false
      );
      expect(agentConnectState().request).toBeNull();
    } finally {
      stop();
    }
  });

  it('takes one of two simultaneous offers; the other tab keeps its link', async () => {
    const stop = listenForAgentConnect(() => true, 'open-tab');
    try {
      const results = await Promise.all([
        handOffAgentConnect(FRAGMENT, 300, 'first-tab'),
        handOffAgentConnect(FRAGMENT.replace('A', 'C'), 300, 'second-tab')
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(agentConnectState().request).toMatchObject({ kind: 'link' });
    } finally {
      stop();
    }
  });

  it('a tab the sender did not choose stays free for the next offer', async () => {
    // Both answer the first offer; the sender takes the first answer, tab A.
    let aFree = true;
    const stopA = listenForAgentConnect(() => aFree, 'tab-a');
    const stopB = listenForAgentConnect(() => true, 'tab-b');
    try {
      await expect(handOffAgentConnect(FRAGMENT, 300, 'first')).resolves.toBe(
        true
      );
      aFree = false;
      clearAgentConnectRequest(agentConnectState().request!.id);
      // Tab B was passed over, so it takes the next link at once.
      await expect(handOffAgentConnect(FRAGMENT, 300, 'second')).resolves.toBe(
        true
      );
    } finally {
      stopA();
      stopB();
    }
  });

  it('does not answer its own offer', async () => {
    const stop = listenForAgentConnect(() => true, 'same-tab');
    try {
      await expect(handOffAgentConnect(FRAGMENT, 50, 'same-tab')).resolves.toBe(
        false
      );
    } finally {
      stop();
    }
  });
});

describe('startAgentConnectLink', () => {
  it('never replaces a request that came while the handoff loaded', async () => {
    window.history.replaceState(null, '', `/agent-connect#${FRAGMENT}`);
    let loaded!: () => void;
    const loading = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    let offered = false;
    startAgentConnectLink(async () => {
      await loading;
      return {
        handOffAgentConnect: async () => {
          offered = true;
          return false;
        }
      };
    });
    // Scrubbed at once, before anything loads.
    expect(window.location.pathname).toBe('/');
    // The user enters a code while the handoff is still loading.
    requestAgentConnectCode();
    const code = agentConnectState().request;
    loaded();
    await vi.waitFor(() => expect(offered).toBe(true));
    await Promise.resolve();
    expect(agentConnectState().request).toBe(code);
  });

  it('keeps the link here when no tab takes it and nothing waits', async () => {
    window.history.replaceState(null, '', `/agent-connect#${FRAGMENT}`);
    startAgentConnectLink(async () => ({
      handOffAgentConnect: async () => false
    }));
    await vi.waitFor(() =>
      expect(agentConnectState().request).toMatchObject({
        kind: 'link',
        fragment: FRAGMENT
      })
    );
  });
});
