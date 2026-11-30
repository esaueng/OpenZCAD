import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
