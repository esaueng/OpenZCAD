import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  updateAssemblyComponent
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type {
  ConfigurationRowHealth,
  EvaluateRowHealth
} from '../lib/configurationRowHealth';
import { ROW_VALIDATION_DEBOUNCE_MS } from '../lib/rowValidation';
import { useConfigurationRowHealth } from './useConfigurationRowHealth';

/** Small (active), Large, Wide and Spare; parts pinned to Large and Wide. */
function table(): ProjectDocument {
  let document = createProjectDocument('Rows', toUserId('user_row_hook'));
  for (const name of ['Plate', 'Stop'])
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: 20, height: 4, depth: 4 }
    });
  const [plate, stop] = document.bodyOrder;
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  for (const [rowId, name] of [
    ['large', 'Large'],
    ['wide', 'Wide'],
    ['spare', 'Spare']
  ] as const)
    document = addConfigurationRow(document, { rowId, name });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'a', name: 'A', bodyId: plate!, grounded: true },
      { componentId: 'b', name: 'B', bodyId: stop!, grounded: true }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'a',
    configurationId: 'large'
  });
  return updateAssemblyComponent(document, {
    componentId: 'b',
    configurationId: 'wide'
  });
}

/** Lets a settled build reach the hook. */
async function flushed() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function quiet() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS);
  });
}

describe('useConfigurationRowHealth (#2463)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers for every row but the active one, checking each one no other build answers for', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>().mockResolvedValue({
      kind: 'ok'
    });
    const known = new Map<string, ConfigurationRowHealth>([
      ['wide', { kind: 'stand-in', waiting: false, features: [] }]
    ]);
    const document = table();
    const { result } = renderHook(() =>
      useConfigurationRowHealth(document, {
        viewerRowId: null,
        evaluate,
        ready: true,
        known
      })
    );
    await flushed();
    expect(Object.fromEntries(result.current)).toEqual({
      large: { kind: 'checking' },
      wide: { kind: 'stand-in', waiting: false, features: [] },
      spare: { kind: 'checking' }
    });
    expect(evaluate).not.toHaveBeenCalled();
    await quiet();
    // The pinned row first, then Spare, which nothing shows: every row is
    // checked, one at a time, but never one another build answers for.
    expect(evaluate.mock.calls.map((call) => call[1])).toEqual([
      'large',
      'spare'
    ]);
    expect(Object.fromEntries(result.current)).toEqual({
      large: { kind: 'ok' },
      wide: { kind: 'stand-in', waiting: false, features: [] },
      spare: { kind: 'ok' }
    });
  });

  it('checks the row View shows among the first', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>().mockResolvedValue({
      kind: 'ok'
    });
    const document = table();
    renderHook(() =>
      useConfigurationRowHealth(document, {
        viewerRowId: 'spare',
        evaluate,
        ready: true
      })
    );
    await quiet();
    expect(evaluate.mock.calls.map((call) => call[1])).toEqual([
      'large',
      'wide',
      'spare'
    ]);
  });

  it('never shows a row’s answer for the model before an edit', async () => {
    const failed: ConfigurationRowHealth = {
      kind: 'failed',
      failure: { stage: 'solve', reason: 'Boss is Over-constrained.' }
    };
    let large: ConfigurationRowHealth = { kind: 'ok' };
    const evaluate = vi.fn<EvaluateRowHealth>(async (_document, rowId) =>
      rowId === 'large' ? large : { kind: 'ok' }
    );
    const before = table();
    const { result, rerender } = renderHook(
      ({ document, ready }) =>
        useConfigurationRowHealth(document, {
          viewerRowId: null,
          evaluate,
          ready
        }),
      { initialProps: { document: before, ready: true } }
    );
    await quiet();
    expect(result.current.get('large')).toEqual({ kind: 'ok' });
    // A cell edit leaves Large unsolvable: from the edit on, through its
    // rebuild and the quiet spell after it, Large is checking, never OK.
    large = failed;
    const edited = { ...table(), name: 'Rows edited' };
    rerender({ document: edited, ready: false });
    expect(result.current.get('large')).toEqual({ kind: 'checking' });
    rerender({ document: edited, ready: true });
    expect(result.current.get('large')).toEqual({ kind: 'checking' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS - 1);
    });
    expect(result.current.get('large')).toEqual({ kind: 'checking' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.get('large')).toEqual(failed);
  });

  it('gives a row another build is still on the answer the check already has', async () => {
    const failure = {
      stage: 'solve' as const,
      reason: 'Boss is Over-constrained.'
    };
    const evaluate = vi.fn<EvaluateRowHealth>(async (_document, rowId) =>
      rowId === 'large' ? { kind: 'failed', failure } : { kind: 'ok' }
    );
    const document = table();
    const { result, rerender } = renderHook(
      ({ known }) =>
        useConfigurationRowHealth(document, {
          viewerRowId: null,
          evaluate,
          ready: true,
          known
        }),
      {
        initialProps: {
          known: undefined as
            ReadonlyMap<string, ConfigurationRowHealth> | undefined
        }
      }
    );
    // Build: the check finds Large failing.
    await quiet();
    expect(result.current.get('large')).toEqual({ kind: 'failed', failure });
    // Assemble opens: its own build of Large has not landed, yet the part
    // is named failing at once, and Large is not built again for it.
    const calls = evaluate.mock.calls.length;
    rerender({ known: new Map([['large', { kind: 'checking' }]]) });
    expect(result.current.get('large')).toEqual({ kind: 'failed', failure });
    await quiet();
    expect(evaluate.mock.calls.length).toBe(calls);
  });

  it('builds nothing while the model is being built', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>().mockResolvedValue({
      kind: 'ok'
    });
    const document = table();
    const { rerender } = renderHook(
      ({ ready }) =>
        useConfigurationRowHealth(document, {
          viewerRowId: null,
          evaluate,
          ready
        }),
      { initialProps: { ready: false } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS * 4);
    });
    expect(evaluate).not.toHaveBeenCalled();
    rerender({ ready: true });
    await quiet();
    expect(evaluate).toHaveBeenCalledTimes(3);
  });

  it('builds nothing for a model without a table', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>();
    const document = createProjectDocument('None', toUserId('user_row_hook'));
    const { result } = renderHook(() =>
      useConfigurationRowHealth(document, {
        viewerRowId: null,
        evaluate,
        ready: true
      })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS * 2);
    });
    expect(result.current.size).toBe(0);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
