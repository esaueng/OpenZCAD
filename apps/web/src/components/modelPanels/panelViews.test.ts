import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FeatureId } from '@openzcad/shared';
import {
  useHistoryFind,
  useHistorySettled,
  useHistoryText,
  useObjectsView
} from './panelViews';

describe('model panel view state', () => {
  it('keeps the Objects view within a project and starts it afresh for another', () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useObjectsView(scope),
      { initialProps: { scope: 'project-a' } }
    );
    act(() => {
      result.current.setQuery('rib');
      result.current.setFilter('sketches');
      result.current.setShowConsumed(true);
    });
    rerender({ scope: 'project-a' });
    expect(result.current.query).toBe('rib');

    // Home (no project) and then another project: nothing carries over.
    rerender({ scope: null as unknown as string });
    rerender({ scope: 'project-b' });
    expect(result.current.query).toBe('');
    expect(result.current.filter).toBe('all');
    expect(result.current.showConsumed).toBe(false);
  });

  it("keeps History's settled verdict within a project, not across projects", () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useHistorySettled(scope),
      { initialProps: { scope: 'project-a' } }
    );
    const held = result.current;
    const step = 'feature-2' as FeatureId;
    held.repair.current = { needsRepair: new Set([step]), blocked: new Map() };
    held.rows.current = new Map([[step, 'root']]);
    rerender({ scope: 'project-a' });
    expect(result.current).toBe(held);
    rerender({ scope: 'project-b' });
    expect(result.current.repair.current).toBeNull();
    expect(result.current.rows.current.size).toBe(0);
  });

  it('closes the History Find field for another project', () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useHistoryFind(scope),
      { initialProps: { scope: 'project-a' } }
    );
    act(() => result.current.toggle());
    expect(result.current.open).toBe(true);
    rerender({ scope: 'project-b' });
    expect(result.current.open).toBe(false);
  });

  it('drops History as text and its edit for another project', () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useHistoryText(scope),
      { initialProps: { scope: 'project-a' } }
    );
    act(() => {
      result.current.toggle();
      result.current.setDraft({
        text: 'edited',
        baseVersion: 3,
        baseText: 'printed'
      });
    });
    rerender({ scope: 'project-a' });
    expect(result.current.open).toBe(true);
    expect(result.current.draft).toMatchObject({
      text: 'edited',
      baseVersion: 3
    });
    rerender({ scope: 'project-b' });
    expect(result.current.open).toBe(false);
    expect(result.current.draft).toBeNull();
  });

  it('keeps an edit typed after an Apply began when that Apply commits', () => {
    const { result } = renderHook(() => useHistoryText('project-a'));
    let finish!: (applied: boolean, outcome: string) => void;
    act(() => {
      result.current.setDraft({
        text: 'applied',
        baseVersion: 3,
        baseText: 'printed'
      });
    });
    act(() => {
      finish = result.current.startApply('applied');
    });
    expect(result.current.applying).toBe(true);
    act(() => {
      result.current.setDraft({
        text: 'newer',
        baseVersion: 3,
        baseText: 'printed'
      });
    });
    act(() => finish(true, 'done'));
    expect(result.current.applying).toBe(false);
    expect(result.current.draft?.text).toBe('newer');

    // An Apply of the text still shown clears it once it commits.
    act(() => {
      finish = result.current.startApply('newer');
    });
    act(() => finish(true, 'done'));
    expect(result.current.draft).toBeNull();
  });

  it('ends an Apply of another project without touching this one', () => {
    const { result, rerender } = renderHook(
      ({ scope }) => useHistoryText(scope),
      { initialProps: { scope: 'project-a' } }
    );
    let finish!: (applied: boolean, outcome: string) => void;
    act(() => {
      finish = result.current.startApply('a');
    });
    rerender({ scope: 'project-b' });
    expect(result.current.applying).toBe(false);
    let current!: (applied: boolean, outcome: string) => void;
    act(() => {
      current = result.current.startApply('b');
    });
    act(() => finish(true, 'done'));
    expect(result.current.applying).toBe(true);
    // Project A's outcome never reaches project B's dialog.
    expect(result.current.status).toBe('');
    act(() => current(false, 'refused'));
    expect(result.current.applying).toBe(false);
    expect(result.current.status).toBe('refused');
  });

  it('keeps how an Apply ended for a dialog opened again', () => {
    const { result } = renderHook(() => useHistoryText('project-a'));
    let finish!: (applied: boolean, outcome: string) => void;
    act(() => result.current.toggle());
    act(() => {
      finish = result.current.startApply('a');
    });
    act(() => result.current.close());
    act(() => result.current.toggle());
    expect(result.current.applying).toBe(true);
    act(() => finish(false, 'Not applied.'));
    expect(result.current.status).toBe('Not applied.');
    // Closing retires it.
    act(() => result.current.close());
    expect(result.current.status).toBe('');
  });
});
