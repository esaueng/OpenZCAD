import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import {
  assistantDisabledReason,
  ENCRYPTED_PROJECT_ASSISTANT_NOTICE,
  UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE
} from '../../lib/assistant/encryptedProject';
import {
  ENCRYPTED_PROJECT_PIN_FAILED_KEY,
  localStorageEncryptedProjectPins
} from '../../lib/e2ee/encryptedProjectPins';
import { sendAssistantPromptFiles } from '../../lib/assistant/promptKeys';
import { AssistantPanel } from './AssistantPanel';

const doc = createProjectDocument('Bracket', toUserId('user_a'));
const configured = {
  configured: true,
  provider: 'openrouter',
  model: 'test-model',
  reasoningEffort: 'medium'
} as const;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * ADR-024 decision D7: the assistant stays off on an end-to-end encrypted
 * project until per-project consent (Phase 6), even with a provider ready.
 */
describe('the assistant on an encrypted project', () => {
  it('is disabled only for a project stored encrypted', () => {
    expect(assistantDisabledReason(undefined)).toBeNull();
    expect(assistantDisabledReason({})).toBeNull();
    expect(assistantDisabledReason({ storageFormat: 1 })).toBeNull();
    expect(assistantDisabledReason({ storageFormat: 2 })).toBe(
      ENCRYPTED_PROJECT_ASSISTANT_NOTICE
    );
  });

  it('opens to per-project consent only through a consent gate (Phase 6)', () => {
    const encrypted = { storageFormat: 2 } as const;
    // No gate (an older build path) or a gate that cannot store consent:
    // off exactly as before.
    expect(assistantDisabledReason(encrypted, null)).toBe(
      ENCRYPTED_PROJECT_ASSISTANT_NOTICE
    );
    expect(
      assistantDisabledReason(encrypted, {
        status: { kind: 'unavailable', reason: '' }
      })
    ).toBe(ENCRYPTED_PROJECT_ASSISTANT_NOTICE);
    // A gate that can ask: the panel runs and asks before sending.
    for (const kind of ['checking', 'locked', 'ready']) {
      expect(
        assistantDisabledReason(encrypted, { status: { kind } })
      ).toBeNull();
    }
    // A plaintext project ignores any gate.
    expect(
      assistantDisabledReason(
        { storageFormat: 1 },
        { status: { kind: 'unavailable', reason: 'x' } }
      )
    ).toBeNull();
  });

  it('explains itself, takes nothing and sends nothing', async () => {
    const onActivity = vi.fn();
    const onDraft = vi.fn();
    const props = {
      document: doc,
      selection: { bodyIds: [], featureIds: [], topologies: [] },
      onApply: vi.fn().mockResolvedValue(true),
      onPreview: vi.fn().mockResolvedValue({ ok: true }),
      collapsed: false,
      onCollapsedChange: vi.fn(),
      confirmDestructive: true,
      effectiveAssistant: configured,
      signedIn: true,
      onActivity,
      onDraft,
      disabledReason: ENCRYPTED_PROJECT_ASSISTANT_NOTICE
    };
    const { rerender } = render(<AssistantPanel {...props} />);
    await act(async () => {});
    expect(screen.getByText(ENCRYPTED_PROJECT_ASSISTANT_NOTICE)).toBeTruthy();
    // A drawing picked from the prompt line is left there, not taken.
    expect(
      sendAssistantPromptFiles([
        new File(['png'], 'drawing.png', { type: 'image/png' })
      ])
    ).toBe(false);
    expect(onActivity).toHaveBeenLastCalledWith(
      expect.objectContaining({ unavailable: true })
    );
    // A question typed into the prompt line is handed back, not sent.
    rerender(
      <AssistantPanel
        {...props}
        request={{ id: 1, text: 'Make the wall 3 mm' }}
      />
    );
    await act(async () => {});
    expect(onDraft).toHaveBeenCalledWith('Make the wall 3 mm');
    // Said once: the hand-back stands in for the reason it starts with.
    expect(
      screen.getAllByText(ENCRYPTED_PROJECT_ASSISTANT_NOTICE, { exact: false })
    ).toHaveLength(1);
    expect(
      screen.getByText(/Your question is back in the prompt line\./)
    ).toBeVisible();
    expect(fetch).not.toHaveBeenCalledWith(
      '/api/assistant/proposals',
      expect.anything()
    );
  });

  it('stays available on a plaintext project', async () => {
    render(
      <AssistantPanel
        document={doc}
        selection={{ bodyIds: [], featureIds: [], topologies: [] }}
        onApply={vi.fn().mockResolvedValue(true)}
        onPreview={vi.fn().mockResolvedValue({ ok: true })}
        collapsed={false}
        onCollapsedChange={vi.fn()}
        confirmDestructive
        effectiveAssistant={configured}
        disabledReason={null}
      />
    );
    await act(async () => {});
    expect(screen.queryByText(ENCRYPTED_PROJECT_ASSISTANT_NOTICE)).toBeNull();
    let taken = false;
    await act(async () => {
      taken = sendAssistantPromptFiles([
        new File(['png'], 'drawing.png', { type: 'image/png' })
      ]);
    });
    expect(taken).toBe(true);
  });
});

/**
 * The lift is only for a project pinned and settled as encrypted here:
 * App mounts no consent gate, and shows why, for every other state that
 * holds a project as encrypted (`assistantHeldUnsettled`).
 */
describe('the assistant on a project held as encrypted but not settled', () => {
  const otherTab = () => localStorageEncryptedProjectPins(window.localStorage);

  it.each([
    [
      'its switch to encryption is unresolved',
      (projectId: string) => {
        otherTab().pin(projectId);
        otherTab().markCutoverUnresolved(projectId);
      }
    ],
    [
      'another tab reset it',
      (projectId: string, seen: (id: string) => void) => {
        otherTab().pin(projectId);
        seen(projectId);
        otherTab().resetProject(projectId);
      }
    ],
    [
      'it only carries an encryption requirement',
      (projectId: string) => {
        otherTab().requireEncryption(projectId);
      }
    ],
    [
      'the pins are degraded',
      (projectId: string) => {
        otherTab().pin(projectId);
        window.localStorage.setItem(ENCRYPTED_PROJECT_PIN_FAILED_KEY, '1');
      }
    ]
  ])('stays off when %s, and sends nothing', async (_state, hold) => {
    // A fresh page: its pins are read from storage, as after a reload.
    vi.resetModules();
    const api = await import('../../lib/api');
    const projectId = `proj_unsettled_${Math.random().toString(36).slice(2)}`;
    hold(projectId, (id) => api.encryptedProjectSettled(id));
    expect(api.assistantHeldUnsettled(projectId)).toBe(true);

    const onDraft = vi.fn();
    const { rerender } = render(
      <AssistantPanel
        document={doc}
        selection={{ bodyIds: [], featureIds: [], topologies: [] }}
        onApply={vi.fn().mockResolvedValue(true)}
        onPreview={vi.fn().mockResolvedValue({ ok: true })}
        collapsed={false}
        onCollapsedChange={vi.fn()}
        confirmDestructive
        effectiveAssistant={configured}
        signedIn
        onDraft={onDraft}
        disabledReason={UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE}
      />
    );
    await act(async () => {});
    expect(
      screen.getByText(UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE)
    ).toBeTruthy();
    rerender(
      <AssistantPanel
        document={doc}
        selection={{ bodyIds: [], featureIds: [], topologies: [] }}
        onApply={vi.fn().mockResolvedValue(true)}
        onPreview={vi.fn().mockResolvedValue({ ok: true })}
        collapsed={false}
        onCollapsedChange={vi.fn()}
        confirmDestructive
        effectiveAssistant={configured}
        signedIn
        onDraft={onDraft}
        request={{ id: 1, text: 'Make the wall 3 mm' }}
        disabledReason={UNSETTLED_ENCRYPTED_PROJECT_ASSISTANT_NOTICE}
      />
    );
    await act(async () => {});
    expect(onDraft).toHaveBeenCalledWith('Make the wall 3 mm');
    expect(fetch).not.toHaveBeenCalledWith(
      '/api/assistant/proposals',
      expect.anything()
    );
  });

  it('lifts for a pinned, settled project, which then asks for consent', async () => {
    vi.resetModules();
    const api = await import('../../lib/api');
    const projectId = `proj_settled_${Math.random().toString(36).slice(2)}`;
    otherTab().pin(projectId);
    expect(api.encryptedProjectSettled(projectId)).toBe(true);
    expect(api.assistantHeldUnsettled(projectId)).toBe(false);
    // Plaintext projects are not held at all.
    expect(api.assistantHeldUnsettled('proj_plain_lift')).toBe(false);
  });
});
