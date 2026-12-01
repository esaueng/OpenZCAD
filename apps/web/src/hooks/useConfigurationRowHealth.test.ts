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

/** Lets the check's own chunk load. */
async function loaded() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('useConfigurationRowHealth (#2463)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers for every row but the active one: checked, known or not checked', async () => {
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
    await loaded();
    expect(Object.fromEntries(result.current)).toEqual({
      large: { kind: 'checking' },
      wide: { kind: 'stand-in', waiting: false, features: [] },
      spare: { kind: 'unchecked' }
    });
    expect(evaluate).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS);
    });
    // Only the pinned row no other build answers for is built.
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0]![1]).toBe('large');
    expect(result.current.get('large')).toEqual({ kind: 'ok' });
  });

  it('checks the row View shows', async () => {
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
    await loaded();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS);
    });
    expect(evaluate.mock.calls.map((call) => call[1])).toEqual([
      'large',
      'wide',
      'spare'
    ]);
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
    await loaded();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS * 4);
    });
    expect(evaluate).not.toHaveBeenCalled();
    rerender({ ready: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS);
    });
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('loads and builds nothing for a model without a table', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>();
    const document = createProjectDocument('None', toUserId('user_row_hook'));
    const { result } = renderHook(() =>
      useConfigurationRowHealth(document, {
        viewerRowId: null,
        evaluate,
        ready: true
      })
    );
    await loaded();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ROW_VALIDATION_DEBOUNCE_MS * 2);
    });
    expect(result.current.size).toBe(0);
    expect(evaluate).not.toHaveBeenCalled();
  });
});
