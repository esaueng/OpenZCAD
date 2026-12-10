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

  it('reads a rejected plan again while its entry point is open, then says it failed until reopened (P2)', async () => {
    // The worker restarts under the first reads.
    let failures = 3;
    const plan: PlanExactExport = vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('Geometry worker restarted.');
      }
      return plain;
    });
    const document = model();
    const request: ExactExportRequest = { document, rowId: null, bodyIds: [] };
    const { result, rerender } = renderHook(
      ({ wanted }: { wanted: ExactExportRequest[] }) =>
        useExactExportPlans(plan, wanted, { debounceMs: 50, retryMs: 100 }),
      { initialProps: { wanted: [request] } }
    );
    // The first read, then one retry: still checking, never stuck there.
    await settle(60);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    await settle(110);
    expect(plan).toHaveBeenCalledTimes(2);
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    // The retries are bounded: after the last one the control says why.
    await settle(110);
    expect(plan).toHaveBeenCalledTimes(3);
    expect(result.current.stateFor(request)).toEqual({
      status: 'failed',
      error: 'Geometry worker restarted.'
    });
    await settle(500);
    expect(plan).toHaveBeenCalledTimes(3);
    // Closed and reopened: read again, and this time it lands.
    rerender({ wanted: [] });
    await settle();
    expect(result.current.stateFor(request)).toEqual({ status: 'unknown' });
    rerender({ wanted: [{ ...request }] });
    await settle(60);
    expect(plan).toHaveBeenCalledTimes(4);
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });
  });

  it('shows a failed read once its retries land on a plan (P2)', async () => {
    let failures = 1;
    const plan: PlanExactExport = vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('Geometry worker restarted.');
      }
      return plain;
    });
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    const { result } = renderHook(
      ({ wanted }: { wanted: ExactExportRequest[] }) =>
        useExactExportPlans(plan, wanted, { debounceMs: 50, retryMs: 100 }),
      { initialProps: { wanted: [request] } }
    );
    await settle(60);
    await settle(110);
    expect(plan).toHaveBeenCalledTimes(2);
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });
  });

  it('never keeps a plan read while a source was unreachable (P2)', async () => {
    // The cloud-backed import is offline for the first read.
    const offline: ExactExportPlan = {
      bodyIds: [],
      meshReferences: [],
      note: null,
      refusal: 'Show a body before exporting.',
      rowName: null,
      transient: true
    };
    let reachable = false;
    const plan: PlanExactExport = vi.fn(async () =>
      reachable ? plain : offline
    );
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    const { result, rerender } = render(plan, { wanted: [request] });
    await settle();
    // Shown while the menu that read it is open.
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: offline
    });
    // The source is back. Closed and reopened on the same content: read
    // again, not served from the cache.
    reachable = true;
    rerender({ wanted: [] });
    await settle();
    expect(result.current.stateFor(request)).toEqual({ status: 'unknown' });
    rerender({ wanted: [{ ...request }] });
    await settle();
    expect(plan).toHaveBeenCalledTimes(2);
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });

    // A click on a transient refusal shown in an open menu reads it again.
    reachable = false;
    const other = render(plan, { wanted: [{ ...request, bodyIds: [] }] });
    const fresh: ExactExportRequest = {
      ...request,
      document: { ...request.document, name: 'Renamed' }
    };
    other.rerender({ wanted: [fresh] });
    await settle();
    expect(other.result.current.stateFor(fresh)).toEqual({
      status: 'ready',
      plan: offline
    });
    reachable = true;
    await expect(act(() => other.result.current.ensure(fresh))).resolves.toBe(
      plain
    );
    expect(plan).toHaveBeenCalledTimes(4);
  });

  it('reads a transient or failed plan again when an entry point opens over one that keeps it shown (#2459)', async () => {
    // The desktop app's native menu keeps the row on screen shown, so the
    // File menu opening adds no request: only `openings` says it opened.
    const offline: ExactExportPlan = {
      ...plain,
      bodyIds: [],
      refusal: 'Show a body before exporting.',
      transient: true
    };
    let answer: 'offline' | 'fail' | 'plain' = 'offline';
    const plan: PlanExactExport = vi.fn(async () => {
      if (answer === 'fail') throw new Error('The worker restarted.');
      return answer === 'plain' ? plain : offline;
    });
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    const { result, rerender } = renderHook(
      ({ openings }: { openings: number }) =>
        useExactExportPlans(plan, [request], {
          debounceMs: 50,
          retryMs: 10,
          openings
        }),
      { initialProps: { openings: 1 } }
    );
    await settle();
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: offline
    });
    // Kept while nothing opens: no read on its own.
    rerender({ openings: 1 });
    await settle();
    expect(plan).toHaveBeenCalledTimes(1);

    // The File menu opens: the transient plan is read again, and fails.
    answer = 'fail';
    rerender({ openings: 2 });
    await settle(200);
    expect(result.current.stateFor(request)).toEqual({
      status: 'failed',
      error: 'The worker restarted.'
    });
    const failedReads = vi.mocked(plan).mock.calls.length;

    // Opened again: the failed read is read again, and lands.
    answer = 'plain';
    rerender({ openings: 3 });
    await settle();
    expect(plan).toHaveBeenCalledTimes(failedReads + 1);
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });

    // A plan that stands is not read again by another opening.
    rerender({ openings: 4 });
    await settle();
    expect(plan).toHaveBeenCalledTimes(failedReads + 1);
  });

  it('drops a read the entry point closed on, so a refusal it lands with is never shown on reopening (P2)', async () => {
    // An import-backed plan: offline while File is first open.
    const offline: ExactExportPlan = {
      ...plain,
      bodyIds: [],
      refusal: 'Show a body before exporting.',
      transient: true
    };
    const pending: Array<(read: ExactExportPlan) => void> = [];
    let reachable = false;
    const plan: PlanExactExport = vi.fn(
      () =>
        new Promise<ExactExportPlan>((resolve) => {
          pending.push(resolve);
        })
    );
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    const { result, rerender } = render(plan, { wanted: [request] });
    await settle();
    expect(plan).toHaveBeenCalledTimes(1);
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    // File closes while the read is pending; the refusal lands after.
    rerender({ wanted: [] });
    await settle();
    await act(async () => pending.shift()!(offline));
    expect(result.current.stateFor(request)).toEqual({ status: 'unknown' });
    // The source is back. Reopened: read again, never the late refusal.
    reachable = true;
    rerender({ wanted: [{ ...request }] });
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    await settle();
    expect(plan).toHaveBeenCalledTimes(2);
    await act(async () => pending.shift()!(reachable ? plain : offline));
    expect(result.current.stateFor(request)).toEqual({
      status: 'ready',
      plan: plain
    });
  });

  it('cancels the retry of a closed opening, so a reopening gets all of its own (P3)', async () => {
    const plan: PlanExactExport = vi.fn(async () => {
      throw new Error('Geometry worker restarted.');
    });
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    const { result, rerender } = renderHook(
      ({ wanted }: { wanted: ExactExportRequest[] }) =>
        useExactExportPlans(plan, wanted, { debounceMs: 50, retryMs: 400 }),
      { initialProps: { wanted: [request] } }
    );
    // t=50: the first opening's read fails; its retry waits for t=450.
    await settle(60);
    expect(plan).toHaveBeenCalledTimes(1);
    // Closed and reopened before then: the reopening reads at t=160.
    rerender({ wanted: [] });
    await settle(50);
    rerender({ wanted: [{ ...request }] });
    await settle(60);
    expect(plan).toHaveBeenCalledTimes(2);
    // t=450 passes: the closed opening's retry never fires.
    await settle(300);
    expect(plan).toHaveBeenCalledTimes(2);
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    // The reopening's own retries, 400 ms apart, then it says it failed.
    await settle(110);
    expect(plan).toHaveBeenCalledTimes(3);
    expect(result.current.stateFor(request)).toEqual({ status: 'checking' });
    await settle(400);
    expect(plan).toHaveBeenCalledTimes(4);
    expect(result.current.stateFor(request)).toEqual({
      status: 'failed',
      error: 'Geometry worker restarted.'
    });
    await settle(1000);
    expect(plan).toHaveBeenCalledTimes(4);
  });
  it('renders again when closing drops a read waiting on its retry, so no control stays checking (round 7)', async () => {
    const plan: PlanExactExport = vi.fn(async () => {
      throw new Error('Geometry worker restarted.');
    });
    const request: ExactExportRequest = {
      document: model(),
      rowId: null,
      bodyIds: []
    };
    // What a control outside the open entry points (Tweak's STEP button)
    // shows, read while rendering.
    const { result, rerender } = renderHook(
      ({ wanted }: { wanted: ExactExportRequest[] }) =>
        useExactExportPlans(plan, wanted, {
          debounceMs: 50,
          retryMs: 400
        }).stateFor(request),
      { initialProps: { wanted: [request] } }
    );
    // The read fails and waits on its retry: checking.
    await settle(60);
    expect(result.current).toEqual({ status: 'checking' });
    // File closes before the retry: the dropped read is rendered away.
    rerender({ wanted: [] });
    await settle(0);
    expect(result.current).toEqual({ status: 'unknown' });
  });
});
