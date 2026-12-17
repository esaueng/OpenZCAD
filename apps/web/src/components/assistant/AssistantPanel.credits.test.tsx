import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { formatCreditReset } from '../../lib/assistantStream';
import { sendAssistantPromptFiles } from '../../lib/assistant/promptKeys';
import { AssistantPanel } from './AssistantPanel';
import type * as attachments from '../../lib/assistant/attachments';
import type * as NativeShell from '../../lib/nativeShell';

type AttachmentsModule = typeof attachments;
type NativeShellModule = typeof NativeShell;

const host = vi.hoisted(() => ({ ios: false }));

vi.mock('../../lib/nativeShell', async (importOriginal) => ({
  ...(await importOriginal<NativeShellModule>()),
  isIosShell: () => host.ios
}));

// Decoding an image needs a real canvas; the tray only needs one entry.
vi.mock('../../lib/assistant/attachments', async (importOriginal) => {
  const actual = await importOriginal<AttachmentsModule>();
  return {
    ...actual,
    attachmentsFromFile: vi.fn(async (file: File, id: string) => [
      {
        id,
        mediaType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        label: file.name
      }
    ])
  };
});

/**
 * L19: the panel says how many of the month's credits are left and when
 * they reset, what a message with drawings costs, and what happens when
 * the month is used up.
 */

const doc = createProjectDocument('Bracket', toUserId('user_a'));
const RESETS = '2026-12-01T00:00:00.000Z';

function status(credits: Record<string, unknown> | undefined) {
  return {
    configured: true,
    source: 'deployment',
    provider: 'openrouter',
    model: 'nvidia/nemotron-3.5-super-vl:free',
    reasoningEffort: 'high',
    ...(credits ? { credits } : {})
  };
}

function serveStatus(...answers: Record<string, unknown>[]) {
  const fetch = vi.fn(async (url: RequestInfo | URL) => {
    const target = String(url instanceof Request ? url.url : url);
    if (target.includes('/api/assistant/status')) {
      return Response.json(answers.length > 1 ? answers.shift() : answers[0]);
    }
    if (target.includes('/api/assistant/proposals')) {
      return Response.json(
        {
          error: 'Out of credits.',
          code: 'AI_CREDITS_EXHAUSTED',
          credits: {
            used: 25,
            total: 25,
            remaining: 0,
            resetsAt: RESETS,
            plan: 'free'
          },
          resetsAt: RESETS
        },
        { status: 429 }
      );
    }
    throw new Error(`unexpected ${target}`);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderPanel(
  overrides: Partial<ComponentProps<typeof AssistantPanel>> = {}
) {
  return render(
    <AssistantPanel
      document={doc}
      selection={{ bodyIds: [], featureIds: [], topologies: [] }}
      onApply={vi.fn().mockResolvedValue(true)}
      onPreview={vi.fn().mockResolvedValue({ ok: true })}
      collapsed={false}
      onCollapsedChange={vi.fn()}
      confirmDestructive
      signedIn
      {...overrides}
    />
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('assistant credits', () => {
  it('shows how many credits are left and when they reset', async () => {
    serveStatus(
      status({
        used: 4,
        total: 25,
        remaining: 21,
        resetsAt: RESETS,
        plan: 'free'
      })
    );
    renderPanel();
    expect(
      await screen.findByText(
        `21 of 25 credits left · resets ${formatCreditReset(RESETS)}`
      )
    ).toBeTruthy();
  });

  it('shows none for a personal key, which pays for itself', async () => {
    serveStatus({ ...status(undefined), source: 'personal' });
    renderPanel();
    await screen.findByRole('region', { name: 'AI modeling assistant' });
    await act(async () => {});
    expect(screen.queryByText(/credits left/)).toBeNull();
  });

  it('says what a message with drawings costs', async () => {
    serveStatus(
      status({
        used: 0,
        total: 25,
        remaining: 25,
        resetsAt: RESETS,
        plan: 'free'
      })
    );
    renderPanel();
    await screen.findByText(/25 of 25 credits left/);
    await act(async () => {
      sendAssistantPromptFiles([
        new File(['png'], 'drawing.png', { type: 'image/png' })
      ]);
    });
    expect(
      await screen.findByText(
        'attached to the next ask · 3 credits · Enter sends without words'
      )
    ).toBeTruthy();
  });

  it('points Free to Plans when the month is used up', async () => {
    serveStatus(
      status({
        used: 25,
        total: 25,
        remaining: 0,
        resetsAt: RESETS,
        plan: 'free'
      })
    );
    const user = userEvent.setup();
    renderPanel();
    expect(
      await screen.findByText(
        new RegExp(
          `used this month's assistant credits\\. They reset on ${formatCreditReset(RESETS)}\\.`
        )
      )
    ).toBeTruthy();
    expect(screen.queryByText(/credits left/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'See plans' }));
    const plans = await screen.findByRole('tab', { name: 'Plans' });
    expect(plans.getAttribute('aria-selected')).toBe('true');
    // Free's card, with its monthly credits, is what the panel points to.
    const free = await screen.findByRole('listitem', { name: 'Free' });
    expect(free.textContent).toContain('AI credits per month');
  });

  // Premium is sold only on the web: the iPhone and iPad app says when the
  // credits come back and makes no offer (App Store Review Guidelines
  // 3.1.1 and 3.1.3(f)).
  it('offers no Premium to Free in the iPhone and iPad app', async () => {
    host.ios = true;
    try {
      serveStatus(
        status({
          used: 25,
          total: 25,
          remaining: 0,
          resetsAt: RESETS,
          plan: 'free'
        })
      );
      renderPanel();
      const notice = await screen.findByText(
        /used this month's assistant credits/
      );
      expect(notice.textContent).not.toMatch(/Premium/);
      expect(screen.queryByRole('button', { name: 'See plans' })).toBeNull();
    } finally {
      host.ios = false;
    }
  });

  it('does not offer Plans to Premium', async () => {
    serveStatus(
      status({
        used: 250,
        total: 250,
        remaining: 0,
        resetsAt: RESETS,
        plan: 'premium'
      })
    );
    renderPanel();
    await screen.findByText(/used this month's assistant credits/);
    expect(screen.queryByRole('button', { name: 'See plans' })).toBeNull();
  });

  it('says so when a send is refused for credits, and refreshes the count', async () => {
    const fetch = serveStatus(
      status({
        used: 24,
        total: 25,
        remaining: 1,
        resetsAt: RESETS,
        plan: 'free'
      }),
      status({
        used: 25,
        total: 25,
        remaining: 0,
        resetsAt: RESETS,
        plan: 'free'
      })
    );
    const { rerender } = renderPanel();
    await screen.findByText(/1 of 25 credits left/);
    const props = {
      document: doc,
      selection: { bodyIds: [], featureIds: [], topologies: [] },
      onApply: vi.fn().mockResolvedValue(true),
      onPreview: vi.fn().mockResolvedValue({ ok: true }),
      collapsed: false,
      onCollapsedChange: vi.fn(),
      confirmDestructive: true,
      signedIn: true
    };
    rerender(
      <AssistantPanel {...props} request={{ id: 1, text: 'Make a box' }} />
    );
    await waitFor(() =>
      expect(
        screen.getAllByText(/used this month's assistant credits/).length
      ).toBeGreaterThan(0)
    );
    // The turn reached the Worker, so the line was read again after it.
    await waitFor(() =>
      expect(
        fetch.mock.calls.filter(([url]) =>
          (url instanceof Request ? url.url : url.toString()).includes(
            '/api/assistant/status'
          )
        ).length
      ).toBeGreaterThanOrEqual(2)
    );
    expect(screen.getByRole('button', { name: 'See plans' })).toBeTruthy();
  });
});
