import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toBodyId, toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  loadProjectMeasurements,
  saveProjectMeasurements
} from '../lib/localProjectStore';
import {
  projectMeasurementCloudApi,
  type ProjectMeasurementSnapshot
} from '../lib/measurementCloudSync';
import type { StoredMeasurementRecord } from '../lib/measurementRecord';
import type { Measurement } from '../lib/measurements';
import { useMeasurementWorkbench } from '../hooks/useMeasurementWorkbench';
import { MeasurementCloudSyncAgent } from './MeasurementCloudSyncAgent';

vi.mock('../lib/localProjectStore', () => ({
  loadProjectMeasurements: vi.fn(),
  saveProjectMeasurements: vi.fn()
}));

const KEPT_AT = '2026-12-01T10:00:00.000Z';
const OPENED_AT = '2026-12-02T10:00:00.000Z';
/** Past the workbench's 400 ms write debounce. */
const DEBOUNCE_MS = 500;

const doc = createProjectDocument('Shared', toUserId('user_measure'), 'mm');

function measurement(id: string): Measurement {
  return {
    id,
    kind: 'edge-length',
    label: 'Edge 1',
    targets: [
      {
        bodyId: toBodyId('body-1'),
        bodyName: 'Box',
        kind: 'edge',
        label: 'Edge 1',
        semantic: 'edge-midpoint',
        quality: 'exact-kernel'
      }
    ],
    result: { value: 12, dimension: 'length' },
    quality: 'exact-kernel',
    status: 'current',
    sourceRevision: 1,
    sourceUnit: 'mm',
    visible: true
  };
}

function record(
  measurements: Measurement[],
  updatedAt = KEPT_AT
): StoredMeasurementRecord {
  return {
    projectId: doc.projectId,
    version: 1,
    updatedAt,
    measurements,
    display: { unit: 'mm', precision: 2, radialDisplay: 'diameter' }
  };
}

let device: StoredMeasurementRecord | null;
let account: ProjectMeasurementSnapshot;
let online: boolean;
/** Set while the account's answers are held back. */
let held: (() => void)[] | null;
const put = vi.spyOn(projectMeasurementCloudApi, 'saveProjectMeasurements');
const get = vi.spyOn(projectMeasurementCloudApi, 'loadProjectMeasurements');
const store = vi.mocked(saveProjectMeasurements);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(OPENED_AT);
  device = null;
  account = { revision: 0, record: null };
  online = true;
  held = null;
  vi.mocked(loadProjectMeasurements).mockImplementation(async () =>
    structuredClone(device)
  );
  store.mockReset().mockImplementation(async (value) => {
    device = structuredClone(value);
  });
  get.mockReset().mockImplementation(async () => {
    if (held) await new Promise<void>((resolve) => held!.push(resolve));
    if (!online) throw new Error('offline');
    return structuredClone(account);
  });
  put.mockReset().mockImplementation(async (input) => {
    if (!online) throw new Error('offline');
    if (input.expectedRevision !== account.revision)
      throw Object.assign(new Error('The account has newer measurements.'), {
        code: 'MEASUREMENT_REVISION_CONFLICT'
      });
    account = {
      revision: account.revision + 1,
      record: structuredClone(input.record)
    };
    return structuredClone(account);
  });
});

afterEach(() => vi.useRealTimers());

const settle = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function answer() {
  const waiting = held ?? [];
  held = null;
  await act(async () => {
    for (const release of waiting) release();
    await vi.advanceTimersByTimeAsync(0);
  });
}

let workbench: ReturnType<typeof useMeasurementWorkbench>;
const NO_BODIES = {};

/** The open project as the workspace wires it; `cloud` once it is listed. */
function OpenProject({
  document = doc,
  cloud = true
}: {
  document?: ProjectDocument;
  cloud?: boolean;
}) {
  workbench = useMeasurementWorkbench({
    doc: document,
    modelingLocked: false,
    exactGeometryReady: false,
    representations: NO_BODIES,
    renderedRepresentations: NO_BODIES,
    viewerBodies: [],
    setStatus: () => undefined
  });
  return cloud &&
    workbench.measurementHydratedProjectId === document.projectId ? (
    <MeasurementCloudSyncAgent
      projectId={document.projectId}
      measurements={workbench.measurements}
      display={workbench.measurementDisplay}
      setMeasurements={workbench.applyStoredMeasurements}
      setUnit={workbench.setMeasurementUnit}
      setPrecision={workbench.setMeasurementPrecision}
      setRadialDisplay={workbench.setRadialDisplay}
      loadLocal={loadProjectMeasurements}
      saveLocal={saveProjectMeasurements}
    />
  ) : null;
}

const kept = [measurement('kept')];

describe('a device with no measurement record', () => {
  beforeEach(() => {
    account = { revision: 1, record: record(kept) };
  });

  it('stores and sends nothing while the account has not answered', async () => {
    held = [];
    render(<OpenProject />);
    await settle();
    await settle(DEBOUNCE_MS);
    expect(get).toHaveBeenCalledTimes(1);
    expect(store).not.toHaveBeenCalled();

    await answer();
    await settle(DEBOUNCE_MS);
    expect(workbench.measurements).toEqual(kept);
    expect(device).toEqual(record(kept));
    expect(put).not.toHaveBeenCalled();
  });

  it('takes the account list when sync starts after the write debounce', async () => {
    const { rerender } = render(<OpenProject cloud={false} />);
    await settle();
    await settle(DEBOUNCE_MS);
    rerender(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(put).not.toHaveBeenCalled();
    expect(account.record).toEqual(record(kept));
    expect(device).toEqual(record(kept));
    expect(workbench.measurements).toEqual(kept);
  });

  it('clears the account list when its last measurement is removed', async () => {
    render(<OpenProject />);
    await settle();
    await settle(DEBOUNCE_MS);
    expect(workbench.measurements).toEqual(kept);

    act(() => workbench.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    expect(account.record?.measurements).toEqual([]);
    expect(device?.measurements).toEqual([]);
  });

  it('clears the account list later when it was cleared offline', async () => {
    const { unmount } = render(<OpenProject />);
    await settle();
    await settle(DEBOUNCE_MS);
    online = false;
    act(() => workbench.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    unmount();
    expect(account.record?.measurements).toEqual(kept);

    online = true;
    render(<OpenProject />);
    await settle();
    await settle(DEBOUNCE_MS);
    expect(account.record?.measurements).toEqual([]);
    expect(account.record?.display.precision).toBe(4);
    expect(workbench.measurements).toEqual([]);
  });
});

describe('a display change on an empty list', () => {
  const inInches: ProjectDocument = { ...doc, displayUnits: 'inch' };

  it('saves on this device and in the account', async () => {
    render(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    act(() => workbench.setMeasurementUnit('cm'));
    await settle(DEBOUNCE_MS);
    for (const saved of [device, account.record])
      expect(saved).toMatchObject({
        measurements: [],
        display: { unit: 'cm', precision: 4 }
      });
  });

  it.each([
    ['before', 'none', null],
    ['after', 'an empty list', record([])],
    ['after', 'none', null]
  ])(
    'survives a reload when made offline %s the account answered with %s',
    async (when, _held, stored) => {
      account = { revision: stored ? 1 : 0, record: stored };
      online = when === 'after';
      const { unmount } = render(<OpenProject />);
      await settle();
      await settle(DEBOUNCE_MS);
      online = false;
      act(() => workbench.setMeasurementPrecision(4));
      await settle(DEBOUNCE_MS);
      unmount();
      expect(device?.display.precision).toBe(4);

      online = true;
      render(<OpenProject />);
      await settle();
      await settle(DEBOUNCE_MS);
      expect(account.record?.display.precision).toBe(4);
      expect(workbench.measurementPrecision).toBe(4);
    }
  );

  it.each([
    ['no record', null],
    ['an older empty record', record([], '2026-11-01T10:00:00.000Z')]
  ])(
    'never replaces a list the account holds, from a device with %s',
    async (_label, stored) => {
      device = stored;
      account = { revision: 1, record: record(kept) };
      held = [];
      const { rerender } = render(<OpenProject />);
      await settle();
      // The document arrives with the unit another device switched it to.
      rerender(<OpenProject document={inInches} />);
      await settle(DEBOUNCE_MS);
      expect(workbench.measurementUnit).toBe('inch');
      await answer();
      await settle(DEBOUNCE_MS);
      expect(put).not.toHaveBeenCalled();
      expect(account.record).toEqual(record(kept));
      expect(workbench.measurements).toEqual(kept);
    }
  );

  it('never replaces a list the account holds after a change made offline', async () => {
    account = { revision: 1, record: record(kept) };
    online = false;
    const { unmount } = render(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    unmount();

    online = true;
    render(<OpenProject />);
    await settle();
    await settle(DEBOUNCE_MS);
    expect(put).not.toHaveBeenCalled();
    expect(account.record).toEqual(record(kept));
    expect(workbench.measurements).toEqual(kept);
  });
});
