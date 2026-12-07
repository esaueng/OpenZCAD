import { describe, expect, it } from 'vitest';
import type { WorkspaceMode } from './panelState';
import {
  knownDeviceOnlyProject,
  nextWorkspaceMode
} from './topBarPresentation';

describe('nextWorkspaceMode (I21)', () => {
  const open = () => null;

  it('steps through all five modes, wrapping round', () => {
    expect(nextWorkspaceMode('view', open)).toBe('tweak');
    expect(nextWorkspaceMode('tweak', open)).toBe('build');
    expect(nextWorkspaceMode('build', open)).toBe('assemble');
    expect(nextWorkspaceMode('assemble', open)).toBe('drawing');
    expect(nextWorkspaceMode('drawing', open)).toBe('view');
  });

  it('skips locked modes, and has nowhere to go when every other is locked', () => {
    const locked = (modes: WorkspaceMode[]) => (mode: WorkspaceMode) =>
      modes.includes(mode) ? 'Locked' : null;
    expect(nextWorkspaceMode('view', locked(['tweak', 'build']))).toBe(
      'assemble'
    );
    expect(
      nextWorkspaceMode(
        'view',
        locked(['tweak', 'build', 'assemble', 'drawing'])
      )
    ).toBeNull();
  });
});

// #2094: a signed-out local project read "Offline" on a reachable beta.
describe('knownDeviceOnlyProject', () => {
  const project = {
    signedIn: false,
    cloudFunctionsEnabled: true,
    inAccount: false,
    accountListReached: false
  };

  it('is device-only signed out, whatever the account list', () => {
    expect(knownDeviceOnlyProject(project)).toBe(true);
    expect(
      knownDeviceOnlyProject({ ...project, cloudFunctionsEnabled: false })
    ).toBe(true);
  });

  it('waits for the account list when signed in', () => {
    const signedIn = { ...project, signedIn: true };
    expect(knownDeviceOnlyProject(signedIn)).toBe(false);
    expect(
      knownDeviceOnlyProject({ ...signedIn, accountListReached: true })
    ).toBe(true);
    expect(
      knownDeviceOnlyProject({
        ...signedIn,
        accountListReached: true,
        cloudFunctionsEnabled: false
      })
    ).toBe(false);
  });

  it('never calls an account project device-only', () => {
    for (const signedIn of [false, true])
      expect(
        knownDeviceOnlyProject({
          ...project,
          signedIn,
          inAccount: true,
          accountListReached: true
        })
      ).toBe(false);
  });
});
