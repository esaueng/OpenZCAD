import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLiveAgentProjectEpoch } from './useLiveAgentProjectEpoch';

describe('live-agent project phase epochs', () => {
  it('invalidates work again when the encrypted copy arrives after the migration lock', () => {
    const { result, rerender } = renderHook(
      ({ projectId, encrypted, migrating }) =>
        useLiveAgentProjectEpoch(projectId, encrypted, migrating),
      {
        initialProps: {
          projectId: 'project-a',
          encrypted: false,
          migrating: false
        }
      }
    );
    const plaintext = result.current.current;
    rerender({ projectId: 'project-a', encrypted: false, migrating: true });
    const migrating = result.current.current;
    expect(migrating).toBeGreaterThan(plaintext);
    // Consent during migration does not make an old capture current in the
    // newly loaded encrypted format, even while the migration lock remains.
    rerender({ projectId: 'project-a', encrypted: true, migrating: true });
    expect(result.current.current).toBeGreaterThan(migrating);
  });

  it('preserves an unchanged phase and invalidates a migration ending or project switch', () => {
    const { result, rerender } = renderHook(
      ({ projectId, encrypted, migrating }) =>
        useLiveAgentProjectEpoch(projectId, encrypted, migrating),
      {
        initialProps: {
          projectId: 'project-a',
          encrypted: true,
          migrating: true
        }
      }
    );
    const current = result.current.current;
    rerender({ projectId: 'project-a', encrypted: true, migrating: true });
    expect(result.current.current).toBe(current);
    rerender({ projectId: 'project-a', encrypted: true, migrating: false });
    const settled = result.current.current;
    expect(settled).toBeGreaterThan(current);
    rerender({ projectId: 'project-b', encrypted: true, migrating: false });
    expect(result.current.current).toBeGreaterThan(settled);
  });
});
