import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runner = vi.hoisted(() => ({
  passes: new Set<() => void>(),
  sync: vi.fn(async () => null)
}));
vi.mock('../lib/e2ee/invitationRunner', () => ({
  syncInvitationsNow: runner.sync,
  subscribeInvitationPasses: (listener: () => void) => {
    runner.passes.add(listener);
    return () => runner.passes.delete(listener);
  }
}));
vi.mock('../lib/e2ee/encryptedProjects', () => ({
  encryptedInvitations: vi.fn(async () => ({}))
}));
const projectInvitations = vi.hoisted(() => vi.fn());
vi.mock('../lib/e2ee/invitations', () => ({ projectInvitations }));

const { pageEncryptedSharingClient, SHARING_POLL_MS } =
  await import('./ProjectSharingDialog');

const pass = () => {
  for (const listener of runner.passes) listener();
};

describe('the open sharing dialog’s watch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    runner.sync.mockClear();
    projectInvitations.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for a pass only while it waits, on a visible page, until it stops', () => {
    let waiting = true;
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    const stop = pageEncryptedSharingClient.watch!('proj', {
      waiting: () => waiting,
      heard: vi.fn()
    });
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('hidden');
    vi.advanceTimersByTime(SHARING_POLL_MS);
    visibility.mockReturnValue('visible');
    waiting = false;
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(1);
    waiting = true;
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(3 * SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(2);
    expect(runner.passes.size).toBe(0);
  });

  it('says what each pass left, newest read only, and nothing for a failed one', async () => {
    const heard = vi.fn();
    const stop = pageEncryptedSharingClient.watch!('proj', {
      waiting: () => false,
      heard
    });
    projectInvitations.mockRejectedValueOnce(new Error('Offline.'));
    pass();
    await vi.advanceTimersByTimeAsync(0);
    expect(projectInvitations).toHaveBeenCalledWith({}, 'proj');
    expect(heard).not.toHaveBeenCalled();

    let slow: (value: string[]) => void = () => undefined;
    projectInvitations
      .mockImplementationOnce(() => new Promise((done) => (slow = done)))
      .mockResolvedValueOnce(['newer']);
    pass();
    await vi.advanceTimersByTimeAsync(0);
    pass();
    await vi.advanceTimersByTimeAsync(0);
    slow(['older']);
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.mock.calls).toEqual([[['newer']]]);

    projectInvitations.mockImplementationOnce(
      () => new Promise((done) => (slow = done))
    );
    pass();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    slow(['after it closed']);
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveBeenCalledTimes(1);
    // Hearing a pass never asks for another.
    expect(runner.sync).not.toHaveBeenCalled();
  });
});
