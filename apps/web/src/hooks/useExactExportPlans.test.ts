import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  setParameter,
  updateAssemblyComponent
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import type {
  ExactExportPlan,
  ExactExportTarget
} from '@openzcad/kernel-adapter/exact';
import {
  useExactExportPlans,
  type ExactExportRequest,
  type PlanExactExport
} from './useExactExportPlans';

function model(name = 'Plate'): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_plans'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  return createConfigurations(document, { rowId: 'narrow', name: 'Narrow' });
}

/** 99 parts in 100 rows, each part pinned to its own other row. */
function ninetyNinePinned(): ProjectDocument {
  let document = model();
  for (let i = 0; i < 99; i += 1) {
    document = addConfigurationRow(document, {
      rowId: `row_${i}`,
      name: `Row ${i}`
    });
    if (i > 0)
      document = addPrimitiveFeature(document, {
        name: `Lug ${i}`,
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      });
  }
  const bodies = document.bodyOrder;
  document = addAssemblyComponents(document, {
    components: bodies.map((bodyId, i) => ({
      componentId: `c_${i}`,
      name: `Part ${i}`,
      bodyId,
      grounded: true
    }))
  });
  bodies.forEach((_bodyId, i) => {
    document = updateAssemblyComponent(document, {
      componentId: `c_${i}`,
      configurationId: `row_${i}`
    });
  });
  return document;
}

const plain: ExactExportPlan = {
  bodyIds: ['body_plate' as BodyId],
  meshReferences: [],
  note: null,
  refusal: null,
  rowName: null
};

/** A kernel stand-in that counts what it is asked for. */
function kernel(answer: (target: ExactExportTarget) => ExactExportPlan) {
  const asked: ExactExportTarget[] = [];
  const plan: PlanExactExport = vi.fn(
    async (_document: ProjectDocument, target: ExactExportTarget) => {
      asked.push(target);
      return answer(target);
    }
  );
  return { plan, asked };
}

function render(
  plan: PlanExactExport,
  initial: { wanted: ExactExportRequest[] }
) {
  return renderHook(
    ({ wanted }: { wanted: ExactExportRequest[] }) =>
      useExactExportPlans(plan, wanted, { debounceMs: 50 }),
    { initialProps: initial }
  );
}

async function settle(ms = 60) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('STEP and IGES plans read on demand (#2097, #2102)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads nothing while no entry point is open, however many rows are pinned (P2)', async () => {
    const { plan, asked } = kernel(() => plain);
    const { rerender } = render(plan, { wanted: [] });
    let document = ninetyNinePinned();
    expect(
      document.assembly!.components.filter((c) => c.configurationId)
    ).toHaveLength(99);
    for (const width of ['21', '22', '23', '24', '25']) {
      document = setParameter(document, { name: 'width', expression: width });
      rerender({ wanted: [] });
      await settle();
    }
    expect(asked).toEqual([]);
  });

  it('reads the open entry point once, debounced, and shows it as soon as it lands', async () => {
    const { plan, asked } = kernel(() => plain);
    const document = model();
    const request: ExactExportRequest = {
      document,
      rowId: null,
      bodyIds: ['body_plate' as BodyId]
    };
    const { result, rerender } = render(plan, { wanted: [request] });
    // Opened: a brief check, then the plan.
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    // Re-rendered with the same request while open: still one read.
    rerender({ wanted: [{ ...request }] });
    rerender({ wanted: [{ ...request }] });
    await settle();
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });
    expect(asked).toEqual([{ rowId: null, bodyIds: ['body_plate'] }]);
    // Closed, then opened again on the same content: read from the cache,
    // also for a new document object of the same content (a rebuild).
    rerender({ wanted: [] });
    const rebuilt = { ...document, derived: { ...document.derived } };
    rerender({ wanted: [{ ...request, document: rebuilt }] });
    await settle();
    expect(asked).toHaveLength(1);
    // The click reads the cached plan, not the kernel.
    await expect(result.current.ensure(request)).resolves.toBe(plain);
    expect(asked).toHaveLength(1);
  });

  it('treats a row id as opaque: a newline in it is never stuck checking (P2)', async () => {
    const rowId = 'wide\nvariant';
    const { plan, asked } = kernel((target) => ({
      ...plain,
      rowName: target.rowId === rowId ? 'Wide' : null
    }));
    let document = model();
    document = addConfigurationRow(document, { rowId, name: 'Wide' });
    const row: ExactExportRequest = { document, rowId, bodyIds: [] };
    const other: ExactExportRequest = {
      document,
      rowId: 'wide',
      bodyIds: []
    };
    const { result } = render(plan, { wanted: [row] });
    await settle();
    expect(asked).toEqual([{ rowId }]);
    expect(result.current.stateFor(row)).toEqual({
      status: 'ready',
      plan: { ...plain, rowName: 'Wide' }
    });
    // A row whose id is a prefix of it is another row.
    expect(result.current.stateFor(other)).toEqual({ status: 'unknown' });
  });

  it('never shows a refusal for a newer document state or another project (P3)', async () => {
    const refusal =
      'Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.';
    const { plan } = kernel(() => ({
      ...plain,
      bodyIds: [],
      refusal,
      rowName: 'Wide'
    }));
    const document = addConfigurationRow(model(), {
      rowId: 'wide',
      name: 'Wide'
    });
    const failed: ExactExportRequest = { document, rowId: 'wide', bodyIds: [] };
    const { result } = render(plan, { wanted: [failed] });
    await settle();
    expect(result.current.stateFor(failed)).toMatchObject({
      status: 'ready',
      plan: { refusal }
    });
    // An edit: the refusal was read for the state before it.
    const edited = setParameter(document, { name: 'width', expression: '30' });
    expect(result.current.stateFor({ ...failed, document: edited })).toEqual({
      status: 'unknown'
    });
    // Another project, though its content and row match.
    const elsewhere = {
      ...document,
      projectId: 'project_other'
    } as ProjectDocument;
    expect(result.current.stateFor({ ...failed, document: elsewhere })).toEqual(
      { status: 'unknown' }
    );
  });

  it('does not keep a read that failed, so the next ask reads again', async () => {
    let fail = true;
    const plan: PlanExactExport = vi.fn(async () => {
      if (fail) throw new Error('Geometry worker is unavailable.');
      return plain;
    });
    const document = model();
    const request: ExactExportRequest = { document, rowId: null, bodyIds: [] };
    const { result } = render(plan, { wanted: [] });
    await expect(act(() => result.current.ensure(request))).rejects.toThrow(
      'Geometry worker is unavailable.'
    );
    expect(result.current.stateFor(request)).toEqual({ status: 'unknown' });
    fail = false;
    await expect(act(() => result.current.ensure(request))).resolves.toBe(
      plain
    );
    expect(plan).toHaveBeenCalledTimes(2);
  });
});
