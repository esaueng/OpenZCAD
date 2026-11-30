import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import {
  ASSISTANT_DATA_CONSENT_REQUIRED_CODE,
  toUserId
} from '@openzcad/shared';
import {
  ASSISTANT_OPT_IN_CHECKING,
  ASSISTANT_OPT_IN_PENDING
} from '../../lib/assistant/dataConsentCopy';
import { saveAssistantThread } from '../../lib/assistant/history';
import {
  AssistantStreamError,
  streamAssistantReply
} from '../../lib/assistantStream';
import { api } from '../../lib/api';
import {
  chooseBuiltInAssistantConsent,
  createBuiltInAssistantSendGate,
  reloadBuiltInAssistantConsent,
  resetBuiltInAssistantConsentStore
} from '../../lib/assistant/builtInAssistantConsent';
import { AssistantPanel } from './AssistantPanel';

/**
 * The built-in assistant's one-time, per-account opt-in: nothing leaves the
 * device until the account says "Use AI", and "Don't use AI" is as plain a
 * choice. The Worker enforces it too (test/assistant-free-zdr.test.ts).
 */

const doc = createProjectDocument('Bracket', toUserId('user_a'));

const ZDR_STATUS = {
  configured: true,
  source: 'deployment',
  provider: 'openrouter',
  model: 'thinkingmachines/inkling-2-mini',
  reasoningEffort: 'high',
  zeroDataRetention: true
};

function serve(status: Record<string, unknown> = ZDR_STATUS) {
  const proposals: string[] = [];
  const fetch = vi.fn(async (url: RequestInfo | URL) => {
    const target = String(url instanceof Request ? url.url : url);
    if (target.includes('/api/assistant/status')) return Response.json(status);
    if (target.includes('/api/assistant/proposals')) {
      proposals.push(target);
      return Response.json(
        {
          error:
            'Choose whether to use the built-in AI first, in the assistant panel or Settings › AI Assistant. Nothing was sent to the provider.',
          code: ASSISTANT_DATA_CONSENT_REQUIRED_CODE
        },
        { status: 403 }
      );
    }
    throw new Error(`unexpected ${target}`);
  });
  vi.stubGlobal('fetch', fetch);
  return { proposals };
}

function renderPanel(
  overrides: Partial<ComponentProps<typeof AssistantPanel>> = {}
) {
  const props: ComponentProps<typeof AssistantPanel> = {
    document: doc,
    selection: { bodyIds: [], featureIds: [], topologies: [] },
    onApply: vi.fn().mockResolvedValue(true),
    onPreview: vi.fn().mockResolvedValue({ ok: true }),
    collapsed: false,
    onCollapsedChange: vi.fn(),
    confirmDestructive: true,
    signedIn: true,
    ...overrides
  };
  const view = render(<AssistantPanel {...props} />);
  return {
    ...view,
    rerenderWith: (next: Partial<ComponentProps<typeof AssistantPanel>>) =>
      view.rerender(<AssistantPanel {...props} {...next} />)
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the built-in assistant’s opt-in', () => {
  it('asks before anything is sent, naming what goes and under what policy', async () => {
    serve();
    renderPanel({ optIn: { onChoose: vi.fn() } });
    const card = await screen.findByRole('region', {
      name: 'Use the built-in AI assistant?'
    });
    expect(card.textContent).toContain(
      'a summary of the open model (its parameters, features, bodies and selection), this project’s recent assistant conversation and any drawings you attach'
    );
    await waitFor(() =>
      expect(card.textContent).toContain(
        'It goes through OpenRouter, which processes it in transit, to a model host under zero data retention: the host doesn’t store your request or the reply, or train on them.'
      )
    );
    expect(card.textContent).not.toMatch(/may .*train/);
    expect(card.textContent).toContain('Settings › AI Assistant');
    expect(screen.getByRole('button', { name: 'Use AI' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Don’t use AI' })).toBeTruthy();
  });

  it('names the deployment’s own provider policy where there is no ZDR route', async () => {
    serve({
      ...ZDR_STATUS,
      model: 'nvidia/nemotron-3.5-super-vl:free',
      zeroDataRetention: undefined
    });
    renderPanel({ optIn: { onChoose: vi.fn() } });
    const card = await screen.findByRole('region', {
      name: 'Use the built-in AI assistant?'
    });
    await waitFor(() =>
      expect(card.textContent).toContain(
        'It goes to this deployment’s AI provider (OpenRouter, model nvidia/nemotron-3.5-super-vl:free). That provider’s data policy decides what it keeps and whether it trains on it'
      )
    );
    expect(card.textContent).not.toContain('zero data retention');
  });

  it('hands back the answer, either way', async () => {
    serve();
    const onChoose = vi.fn();
    const user = userEvent.setup();
    renderPanel({ optIn: { onChoose } });
    await user.click(await screen.findByRole('button', { name: 'Use AI' }));
    await user.click(screen.getByRole('button', { name: 'Don’t use AI' }));
    expect(onChoose.mock.calls).toEqual([[true], [false]]);
  });

  it('asks nothing while the account’s answer is still being read, and sends nothing', async () => {
    const { proposals } = serve();
    renderPanel({ optIn: { onChoose: vi.fn(), loading: true } });
    expect(await screen.findByText(ASSISTANT_OPT_IN_CHECKING)).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Use the built-in AI assistant?' })
    ).toBeNull();
    expect(proposals).toEqual([]);
  });

  it('shows why the answer could not be saved', async () => {
    serve();
    renderPanel({
      optIn: { onChoose: vi.fn(), error: 'Couldn’t save your answer.' }
    });
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Couldn’t save your answer.'
    );
  });

  // Review round 2, finding 2: one answer at a time.
  it('disables both choices while an answer is saving', async () => {
    serve();
    renderPanel({ optIn: { onChoose: vi.fn(), saving: true } });
    expect(
      (await screen.findByRole('button', { name: 'Use AI' })).hasAttribute(
        'disabled'
      )
    ).toBe(true);
    expect(
      screen
        .getByRole('button', { name: 'Don’t use AI' })
        .hasAttribute('disabled')
    ).toBe(true);
  });

  // Review round 2, finding 4: Try again resends the answer that failed.
  it('offers Try again with the save error, and hands the retry back', async () => {
    serve();
    const onChoose = vi.fn();
    const onRetry = vi.fn();
    const user = userEvent.setup();
    renderPanel({
      optIn: {
        onChoose,
        onRetry,
        error: 'Couldn’t save “Don’t use AI” to your account.'
      }
    });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  // Review round 4, finding 5: a failed read offers a way out.
  it('offers Reload when the answer could not be read, with both choices held', async () => {
    serve();
    const onReload = vi.fn();
    const user = userEvent.setup();
    renderPanel({
      optIn: {
        onChoose: vi.fn(),
        onReload,
        saving: true,
        error: 'Couldn’t check whether this account uses the built-in AI.'
      }
    });
    await user.click(await screen.findByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Use AI' }).hasAttribute('disabled')
    ).toBe(true);
  });

  it('sends nothing while unanswered, and hands a typed question back', async () => {
    const { proposals } = serve();
    const onDraft = vi.fn();
    const { rerenderWith } = renderPanel({
      optIn: { onChoose: vi.fn() },
      onDraft
    });
    await screen.findByRole('region', {
      name: 'Use the built-in AI assistant?'
    });
    rerenderWith({
      optIn: { onChoose: vi.fn() },
      onDraft,
      request: { id: 1, text: 'Make a box' }
    });
    await waitFor(() => expect(onDraft).toHaveBeenCalledWith('Make a box'));
    expect(
      await screen.findByText(
        `${ASSISTANT_OPT_IN_PENDING} Your question is back in the prompt line.`
      )
    ).toBeTruthy();
    expect(proposals).toEqual([]);
  });

  it('is gone once allowed, and the server’s refusal is shown if it still says no', async () => {
    const { proposals } = serve();
    const onDataConsentRefused = vi.fn();
    const { rerenderWith } = renderPanel({
      optIn: null,
      onDataConsentRefused
    });
    await screen.findByRole('region', { name: 'AI modeling assistant' });
    expect(
      screen.queryByRole('region', { name: 'Use the built-in AI assistant?' })
    ).toBeNull();
    // Another device declined, and this one has not synced yet: the
    // Worker refuses, and the panel says why instead of retrying.
    rerenderWith({
      optIn: null,
      onDataConsentRefused,
      request: { id: 2, text: 'Make a box' }
    });
    await waitFor(() =>
      expect(
        screen.getAllByText(/Choose whether to use the built-in AI first/)
          .length
      ).toBeGreaterThan(0)
    );
    // Refused before the provider: no automatic retry follows it, and the
    // account's answer is read again.
    expect(proposals).toHaveLength(1);
    expect(onDataConsentRefused).toHaveBeenCalledTimes(1);
  });
});

/**
 * Review round 6, finding 1: the Worker refuses a request whose stated
 * route the account's saved settings do not select. The panel shows why,
 * resends nothing, and has the settings and the opt-in read again.
 */
describe('a route the account no longer selects', () => {
  it('shows the refusal, sends nothing more, and reads the settings again', async () => {
    const proposals: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL) => {
        const target = String(url instanceof Request ? url.url : url);
        if (target.includes('/api/assistant/status')) {
          return Response.json({ ...ZDR_STATUS, source: 'personal' });
        }
        if (target.includes('/api/assistant/proposals')) {
          proposals.push(target);
          return Response.json(
            {
              error:
                'Your AI assistant settings changed in another tab or on another device. Check them before sending again. Nothing was sent to the provider.',
              code: 'ASSISTANT_ROUTE_MISMATCH'
            },
            { status: 409 }
          );
        }
        throw new Error(`unexpected ${target}`);
      })
    );
    resetBuiltInAssistantConsentStore();
    // This tab's copy of the account's settings says personal key.
    const builtInGate = createBuiltInAssistantSendGate(() => ({
      account: 'user_a',
      selected: 'personal',
      saved: 'personal'
    }));
    const onRouteMismatch = vi.fn();
    const { rerenderWith } = renderPanel({ builtInGate, onRouteMismatch });
    await screen.findByRole('region', { name: 'AI modeling assistant' });
    rerenderWith({
      builtInGate,
      onRouteMismatch,
      request: { id: 3, text: 'Make a box' }
    });
    await waitFor(() =>
      expect(
        screen.getAllByText(/settings changed in another tab/).length
      ).toBeGreaterThan(0)
    );
    expect(proposals).toHaveLength(1);
    expect(
      new URL(proposals[0]!, 'https://zcad.app').searchParams.get('route')
    ).toBe('personal');
    expect(onRouteMismatch).toHaveBeenCalledTimes(1);
  });
});

/**
 * Review round 4, finding 2: while the account's own "Don't use AI" is
 * unresolved (it lost a 409, say), the composer is off and so is every
 * other way the panel can send: one gate decides for all of them.
 */
describe('the one send gate', () => {
  /** An unresolved decline, as App hands it to the panel. */
  const UNRESOLVED_DECLINE = {
    onChoose: vi.fn(),
    onRetry: vi.fn(),
    error:
      'AI was turned on from another tab or device. Your choice wasn’t saved.'
  };

  /** A thread with an unsent question card and a failed ask with remedies. */
  function seedTranscript() {
    saveAssistantThread(
      doc.projectId,
      [
        {
          kind: 'user',
          id: 'ask',
          text: 'Make a bracket',
          attachments: [],
          answers: [],
          at: 1
        },
        {
          kind: 'questions',
          id: 'card',
          preamble: 'One thing first.',
          questions: [
            {
              id: 'width',
              prompt: 'Width',
              options: [{ label: '40 mm', value: '40 mm' }],
              allowFreeText: true,
              unit: 'mm'
            }
          ],
          answers: { width: '40 mm' },
          sent: false,
          at: 2
        },
        {
          kind: 'user',
          id: 'u2',
          text: 'Fillet all edges at 2 mm',
          attachments: [],
          answers: [],
          at: 3
        },
        {
          kind: 'message',
          id: 'm1',
          tone: 'error',
          text: 'This verified recipe did not pass exact geometry preflight. Nothing was changed.\n\nFillet could not be created on 12 selected edges with radius 2. Try a smaller radius.',
          at: 4
        }
      ],
      4
    );
  }

  // Every way the panel can send, by the call that sends it. A new one
  // fails here until it is routed through the gate and listed.
  it('routes every send entry point through the gate', () => {
    const source = readFileSync(
      resolve(__dirname, 'AssistantPanel.tsx'),
      'utf8'
    );
    // One request to the provider, inside `send`, after the gate and with
    // the gate handed to the stream for every attempt.
    expect(source.match(/\bstreamAssistantReply\(/g)).toHaveLength(1);
    const sendBody = source.slice(
      source.indexOf('const send = useCallback('),
      source.indexOf('const handledRequestId')
    );
    expect(sendBody).toMatch(
      /const refusal = builtInSendRefusal\(\);\s*if \(refusal\) throw new Error\(refusal\);[\s\S]*streamAssistantReply\(/
    );
    expect(sendBody).toContain('sendBlocked: builtInSendRefusal');
    // The callers of `send`: the composer's request, a question card's
    // Send, the transcript's Try again (answers and words), the drawing
    // sent from the keyboard, and the smaller retry.
    const callers = [...source.matchAll(/void send\(/g)].map((match) => {
      const before = source.slice(0, match.index);
      const owner = [
        ...before.matchAll(
          /(?:function (\w+)\(|const (\w+) = useCallback\(|useEffect\(\(\) => \{\s*if \(!(request)\b|if \(key === '(apply)'\)|const (smallerRetry) = )/g
        )
      ].at(-1);
      return owner?.slice(1).find(Boolean);
    });
    expect(callers).toEqual([
      'request',
      'sendAnswers',
      'retry',
      'retry',
      'apply',
      'smallerRetry'
    ]);
  });

  it('sends nothing from the transcript, a question card or the composer while a decline is unresolved', async () => {
    const { proposals } = serve();
    seedTranscript();
    const onDraft = vi.fn();
    const { rerenderWith } = renderPanel({
      optIn: UNRESOLVED_DECLINE,
      onDraft
    });
    await screen.findByRole('region', {
      name: 'Use the built-in AI assistant?'
    });
    // The transcript's Try again and the smaller retry.
    const tryAgain = screen.getByTitle('Send "Fillet all edges at 2 mm" again');
    expect(tryAgain.hasAttribute('disabled')).toBe(true);
    fireEvent.click(tryAgain);
    const card = tryAgain.closest('.assistant-card') as HTMLElement;
    for (const button of within(card).getAllByRole('button')) {
      expect(button.hasAttribute('disabled')).toBe(true);
      fireEvent.click(button);
    }
    // The question card's Send.
    const send = screen.getByTitle('Send these answers');
    expect(send.hasAttribute('disabled')).toBe(true);
    fireEvent.click(send);
    // The composer hands its question back.
    rerenderWith({
      optIn: UNRESOLVED_DECLINE,
      onDraft,
      request: { id: 7, text: 'Make a box' }
    });
    await waitFor(() => expect(onDraft).toHaveBeenCalledWith('Make a box'));
    expect(proposals).toEqual([]);
  });

  it('sends again from the same entry points once the gate opens', async () => {
    const { proposals } = serve();
    seedTranscript();
    renderPanel({ optIn: null });
    const tryAgain = await screen.findByTitle(
      'Send "Fillet all edges at 2 mm" again'
    );
    expect(tryAgain.hasAttribute('disabled')).toBe(false);
    // The question card's answers go to the provider.
    const send = screen.getByTitle('Send these answers');
    expect(send.hasAttribute('disabled')).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(proposals).toHaveLength(1));
  });

  it('stops the stream’s own attempts while the gate refuses', async () => {
    const { proposals } = serve();
    await expect(
      streamAssistantReply(
        {
          prompt: 'Make a box',
          digest: {
            schemaVersion: 3,
            projectId: 'proj_gate',
            name: 'Box',
            units: 'mm',
            version: 1,
            parameters: [],
            features: [],
            warnings: []
          },
          history: [],
          attachments: []
        },
        { sendBlocked: () => 'Answer the opt-in first.' }
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof AssistantStreamError &&
        error.code === 'AI_SEND_BLOCKED'
    );
    expect(proposals).toEqual([]);
  });
});

/**
 * Review round 5 (decline-first): "Don't use AI" stops a turn already on
 * its way, through the gate's signal, and nothing more is sent for it.
 */
describe('a decline during a turn', () => {
  it('aborts the turn in progress the moment the account declines, and sends no retry', async () => {
    resetBuiltInAssistantConsentStore();
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue({
      consent: 'allowed',
      version: 1,
      updatedAt: 1,
      revision: 1,
      ticket: 'ticket-allowed'
    });
    // The decline's save is still on its way throughout.
    vi.spyOn(api, 'saveAssistantDataConsent').mockImplementation(
      () => new Promise(() => {})
    );
    await reloadBuiltInAssistantConsent('user_a');
    const sent: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = String(url instanceof Request ? url.url : url);
        if (target.includes('/api/assistant/status')) {
          return Response.json(ZDR_STATUS);
        }
        if (target.includes('/api/assistant/proposals')) {
          const signal = init?.signal as AbortSignal;
          sent.push(signal);
          // The reply is slow; an abort ends it, as fetch does.
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            )
          );
        }
        throw new Error(`unexpected ${target}`);
      })
    );
    const builtInGate = createBuiltInAssistantSendGate(() => ({
      account: 'user_a',
      selected: 'deployment',
      saved: 'deployment'
    }));
    const { rerenderWith } = renderPanel({ optIn: null, builtInGate });
    await screen.findByRole('region', { name: 'AI modeling assistant' });
    rerenderWith({
      optIn: null,
      builtInGate,
      request: { id: 3, text: 'Make a box' }
    });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.aborted).toBe(false);
    void chooseBuiltInAssistantConsent('user_a', false);
    expect(sent[0]?.aborted).toBe(true);
    await waitFor(() =>
      expect(screen.getAllByText('Stopped.').length).toBeGreaterThan(0)
    );
    expect(sent).toHaveLength(1);
  });
});
