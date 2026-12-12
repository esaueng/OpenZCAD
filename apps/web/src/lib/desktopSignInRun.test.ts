import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '@openzcad/shared';
import type * as ApiModule from './api';
import type * as DesktopBridgeModule from './desktopBridge';

const startDesktopSignIn = vi.fn<() => Promise<unknown>>();
const pollDesktopSignIn = vi.fn<() => Promise<unknown>>();
const cancelDesktopSignIn = vi.fn<() => Promise<void>>();
const approveDesktopLogin = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('./desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopBridgeModule>()),
  startDesktopSignIn: () => startDesktopSignIn(),
  pollDesktopSignIn: () => pollDesktopSignIn(),
  cancelDesktopSignIn: () => cancelDesktopSignIn()
}));

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  api: {
    approveDesktopLogin: (...args: unknown[]) => approveDesktopLogin(...args)
  }
}));

const { startDesktopLogin, approveDesktopLogin: approve } =
  await import('./desktopSignInRun');

beforeEach(() => {
  vi.useFakeTimers();
  startDesktopSignIn.mockReset();
  pollDesktopSignIn.mockReset();
  cancelDesktopSignIn.mockReset().mockResolvedValue(undefined);
  approveDesktopLogin.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

const SESSION = { userId: 'user_desktop' } as AuthSession;

function host() {
  return {
    setSettingsMessage: vi.fn<(message: string) => void>(),
    activateCloudSession: vi.fn(async () => undefined)
  };
}

describe('desktop sign-in after its module loads', () => {
  it('shows the code, then signs in once the browser authorizes it', async () => {
    startDesktopSignIn.mockResolvedValue({
      expiresInSeconds: 60,
      userCode: 'ABCD-1234'
    });
    pollDesktopSignIn
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'authorized', session: SESSION });
    const workspace = host();
    const signingIn = startDesktopLogin(workspace);
    await vi.advanceTimersByTimeAsync(2_000);
    await signingIn;
    expect(workspace.setSettingsMessage).toHaveBeenCalledWith(
      'Finish the email sign-in in your browser, then enter desktop code ABCD-1234. OpenZCAD will reconnect automatically.'
    );
    expect(workspace.activateCloudSession).toHaveBeenCalledWith(SESSION);
    expect(cancelDesktopSignIn).not.toHaveBeenCalled();
  });

  it('says why, then cancels the attempt, when it cannot start', async () => {
    const order: string[] = [];
    startDesktopSignIn.mockRejectedValue(new Error('Cloud is off.'));
    cancelDesktopSignIn.mockImplementation(async () => {
      order.push('cancel');
    });
    const workspace = host();
    workspace.setSettingsMessage.mockImplementation((message) => {
      order.push(message);
    });
    await expect(startDesktopLogin(workspace)).rejects.toThrow(
      'Cloud is off.'
    );
    expect(order).toEqual(['Cloud is off.', 'cancel']);
    expect(workspace.activateCloudSession).not.toHaveBeenCalled();
  });
});

describe('approving a desktop sign-in after its module loads', () => {
  function approvalHost() {
    return {
      attempt: 'attempt_1',
      code: 'ABCD-1234',
      oneTap: false,
      setApproved: vi.fn(),
      setSettingsMessage: vi.fn<(message: string) => void>()
    };
  }

  it('approves the attempt with its code', async () => {
    approveDesktopLogin.mockResolvedValue({});
    const page = approvalHost();
    await approve(page);
    expect(approveDesktopLogin).toHaveBeenCalledWith('attempt_1', 'ABCD-1234');
    expect(page.setApproved).toHaveBeenCalledWith(true);
    expect(page.setSettingsMessage).toHaveBeenCalledWith(
      'The OpenZCAD app is connected. You can return to it.'
    );
  });

  it('lets a refused approval reach the page', async () => {
    approveDesktopLogin.mockRejectedValue(new Error('Wrong code.'));
    const page = approvalHost();
    await expect(approve(page)).rejects.toThrow('Wrong code.');
    expect(page.setApproved).not.toHaveBeenCalled();
    expect(page.setSettingsMessage).not.toHaveBeenCalled();
  });
});

describe('the workspace loads the module inside each sign-in’s failure path', () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');

  it.each([
    ['handleStartDesktopLogin', 'Desktop sign-in failed.'],
    ['handleApproveDesktopLogin', 'Could not connect the OpenZCAD app.']
  ])('%s reports a chunk that cannot load in its catch', (name, fallback) => {
    const start = app.search(new RegExp(`^ {2}async function ${name}\\(`, 'm'));
    expect(start).toBeGreaterThan(-1);
    const body = app.slice(start, app.indexOf('\n  }\n', start));
    const tryAt = body.indexOf('try {');
    const loadAt = body.indexOf("import('./lib/desktopSignInRun')");
    const catchAt = body.indexOf('} catch (error) {');
    expect(tryAt).toBeGreaterThan(-1);
    expect(loadAt).toBeGreaterThan(tryAt);
    expect(catchAt).toBeGreaterThan(loadAt);
    expect(body.slice(catchAt)).toContain(`'${fallback}'`);
    // The busy state ends on every path, a failed load included.
    expect(body).toContain('setSettingsBusy(false)');
  });

  it('loads it only on the gesture', () => {
    expect(app).not.toMatch(
      /^import (?!type )[^;]*from '\.\/lib\/desktopSignInRun'/m
    );
  });
});
