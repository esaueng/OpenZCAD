import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  REFRESH_MS,
  refreshEncryptedMemberRole,
  useEncryptedMemberRole
} from './useEncryptedMemberRole';
import { rememberKnownProjectOwner } from './knownProjectOwners';

const encryptedMemberRole = vi.hoisted(() => vi.fn());
vi.mock('./memberships', () => ({ encryptedMemberRole }));

// Testing Library's waitFor polls with setInterval, which these tests fake;
// vi.waitFor keeps real timers.
let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  encryptedMemberRole.mockResolvedValue('editor');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
});

async function mounted() {
  const hook = renderHook(() => useEncryptedMemberRole('project_role', true));
  await vi.waitFor(() => expect(hook.result.current).toBe('editor'));
  expect(encryptedMemberRole).toHaveBeenCalledTimes(1);
  return hook;
}

it('reads the role on the timer while the tab is visible', async () => {
  await mounted();
  act(() => {
    vi.advanceTimersByTime(REFRESH_MS);
  });
  await vi.waitFor(() => expect(encryptedMemberRole).toHaveBeenCalledTimes(2));
});

// Cost regression: a hidden tab read the role every 20 s (three account
// requests a minute per open tab) although nobody could edit there.
it('skips the timer while the tab is hidden', async () => {
  await mounted();
  act(() => setVisibility('hidden'));
  act(() => {
    vi.advanceTimersByTime(REFRESH_MS * 9);
  });
  await settle();
  expect(encryptedMemberRole).toHaveBeenCalledTimes(1);
});

it('reads a demotion once as soon as the tab is shown again', async () => {
  const hook = await mounted();
  act(() => setVisibility('hidden'));
  act(() => {
    vi.advanceTimersByTime(REFRESH_MS * 3);
  });
  encryptedMemberRole.mockResolvedValue('viewer');
  act(() => setVisibility('visible'));
  await vi.waitFor(() => expect(hook.result.current).toBe('viewer'));
  expect(encryptedMemberRole).toHaveBeenCalledTimes(2);
});

it('still reads on focus and on a refused write', async () => {
  await mounted();
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await vi.waitFor(() => expect(encryptedMemberRole).toHaveBeenCalledTimes(2));
  act(() => setVisibility('hidden'));
  act(() => refreshEncryptedMemberRole('project_role'));
  await vi.waitFor(() => expect(encryptedMemberRole).toHaveBeenCalledTimes(3));
});

// #2618: the owner's own project opens editable at once on a later open,
// while a member's role, which may have moved, is read afresh.
it('knows an owner it read at once on a later open, for that account only', async () => {
  encryptedMemberRole.mockResolvedValue('owner');
  const first = renderHook(() =>
    useEncryptedMemberRole('project_owned', true, 'user_a')
  );
  await vi.waitFor(() => expect(first.result.current).toBe('owner'));
  first.unmount();
  encryptedMemberRole.mockReturnValue(new Promise(() => undefined));
  const again = renderHook(() =>
    useEncryptedMemberRole('project_owned', true, 'user_a')
  );
  expect(again.result.current).toBe('owner');
  const otherAccount = renderHook(() =>
    useEncryptedMemberRole('project_owned', true, 'user_b')
  );
  expect(otherAccount.result.current).toBeNull();
});

// #2912: right after New project the owner's own project waited for its
// role read, and an import made then was refused.
it('knows a project this page just created as its owner’s before any read', () => {
  rememberKnownProjectOwner('user_a', 'project_created');
  encryptedMemberRole.mockReturnValue(new Promise(() => undefined));
  const created = renderHook(() =>
    useEncryptedMemberRole('project_created', true, 'user_a')
  );
  expect(created.result.current).toBe('owner');
  const otherAccount = renderHook(() =>
    useEncryptedMemberRole('project_created', true, 'user_b')
  );
  expect(otherAccount.result.current).toBeNull();
  const otherProject = renderHook(() =>
    useEncryptedMemberRole('project_not_created', true, 'user_a')
  );
  expect(otherProject.result.current).toBeNull();
});

it('reads a member’s role afresh on a later open', async () => {
  encryptedMemberRole.mockResolvedValue('editor');
  const first = renderHook(() =>
    useEncryptedMemberRole('project_shared', true, 'user_a')
  );
  await vi.waitFor(() => expect(first.result.current).toBe('editor'));
  first.unmount();
  encryptedMemberRole.mockReturnValue(new Promise(() => undefined));
  const again = renderHook(() =>
    useEncryptedMemberRole('project_shared', true, 'user_a')
  );
  expect(again.result.current).toBeNull();
});

// #2618 review: an editor's read that resolved after the page switched to
// the owner's account recorded `owner` for the editor.
it('records nothing from a read abandoned by an account switch', async () => {
  let answerEditorRead!: (role: string) => void;
  encryptedMemberRole.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answerEditorRead = resolve;
      })
  );
  encryptedMemberRole.mockResolvedValue('owner');
  const hook = renderHook(
    ({ account }) => useEncryptedMemberRole('project_switch', true, account),
    { initialProps: { account: 'user_switch_editor' } }
  );
  await vi.waitFor(() => expect(encryptedMemberRole).toHaveBeenCalledTimes(1));
  hook.rerender({ account: 'user_switch_owner' });
  await vi.waitFor(() => expect(hook.result.current).toBe('owner'));
  expect(encryptedMemberRole).toHaveBeenNthCalledWith(
    1,
    'project_switch',
    'user_switch_editor'
  );
  // The abandoned read answers, as for the account now signed in.
  answerEditorRead('owner');
  await settle();
  encryptedMemberRole.mockReturnValue(new Promise(() => undefined));
  hook.rerender({ account: 'user_switch_editor' });
  expect(hook.result.current).toBeNull();
});
