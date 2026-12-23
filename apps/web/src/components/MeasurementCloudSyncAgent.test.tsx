import 'fake-indexeddb/auto';
import { useLayoutEffect } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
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
import type * as LocalProjectStore from '../lib/localProjectStore';
import {
  measurementEditedAt,
  measurementRecordAfterWrite,
  type StoredMeasurementRecord
} from '../lib/measurementRecord';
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
  store.mockReset().mockImplementation(async (value, known) => {
    // The rule of the real store.
    const next = measurementRecordAfterWrite(device ?? undefined, value, known);
    device = structuredClone(next);
    return next === value;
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
/** The same per tab, in tests that open two on one device. */
const tabs: Record<string, typeof workbench> = {};
const NO_BODIES = {};

/** The open project as the workspace wires it; `cloud` once it is listed. */
function OpenProject({
  tab = 'a',
  document = doc,
  cloud = true,
  onCommit
}: {
  tab?: string;
  document?: ProjectDocument;
  cloud?: boolean;
  onCommit?: () => void;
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
  tabs[tab] = workbench;
  useLayoutEffect(() => onCommit?.());
  return cloud && workbench.measurementRecord ? (
    <MeasurementCloudSyncAgent
      projectId={document.projectId}
      record={workbench.measurementRecord}
      savedRef={workbench.savedMeasurementsRef}
      applyRecord={workbench.applyStoredMeasurements}
      loadLocal={loadProjectMeasurements}
      saveLocal={saveProjectMeasurements}
    />
  ) : null;
}

const kept = [measurement('kept')];

function atPrecision(precision: number): StoredMeasurementRecord {
  const empty = record([]);
  return { ...empty, display: { ...empty.display, precision } };
}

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

  it('may give way to the display the account holds after a reload', async () => {
    // The accepted gap: a later visit cannot tell whose display is newer.
    device = record([]);
    account = { revision: 1, record: record([]) };
    const { unmount } = render(<OpenProject />);
    await settle();
    online = false;
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    unmount();
    expect(device?.display.precision).toBe(4);

    online = true;
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(account.revision).toBe(1);
    expect(account.record).toEqual(record([]));
    expect(workbench.measurementPrecision).toBe(2);
  });

  it('is retried in the same visit once the account can be reached', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    online = false;
    for (const precision of [3, 4]) {
      act(() => workbench.setMeasurementPrecision(precision));
      await settle(DEBOUNCE_MS);
    }
    online = true;
    act(() => void window.dispatchEvent(new Event('online')));
    await settle(DEBOUNCE_MS);
    expect(account.record).toEqual(atPrecision(4));
    expect(workbench.measurementPrecision).toBe(4);
  });

  it('is not sent again after its answer was lost', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    const { unmount } = render(<OpenProject />);
    await settle();
    put.mockImplementationOnce(async (input) => {
      account = { revision: 2, record: structuredClone(input.record) };
      throw new Error('answer lost');
    });
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    unmount();
    expect(account.record).toEqual(atPrecision(4));

    account = { revision: 3, record: atPrecision(6) };
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(account).toEqual({ revision: 3, record: atPrecision(6) });
    expect(workbench.measurementPrecision).toBe(6);
  });

  it('is not sent again in the same visit after its answer was lost', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    put.mockImplementationOnce(async () => {
      // Taken, then changed back by another device.
      account = { revision: 3, record: record([]) };
      throw new Error('answer lost');
    });
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle(DEBOUNCE_MS);
    expect(put).toHaveBeenCalledTimes(1);
    expect(account).toEqual({ revision: 3, record: record([]) });
    expect(workbench.measurementPrecision).toBe(2);
    expect(device).toEqual(record([]));
  });

  it('is not sent again when it never reached the account either', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    put.mockRejectedValueOnce(new Error('connection lost'));
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle(DEBOUNCE_MS);
    expect(put).toHaveBeenCalledTimes(1);
    expect(account).toEqual({ revision: 1, record: record([]) });
    expect(workbench.measurementPrecision).toBe(2);
    expect(device).toEqual(record([]));
  });

  it('is sent after an earlier one the account turns out to hold', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    // Another device chose the same precision.
    account = { revision: 2, record: atPrecision(3) };
    held = [];
    act(() => workbench.setMeasurementPrecision(3));
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await answer();
    await settle(DEBOUNCE_MS);
    expect(account).toEqual({ revision: 3, record: atPrecision(4) });
    expect(device).toEqual(atPrecision(4));
  });

  it('is not sent over a record that only looks like the one it came from', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    // Another device changed the display and changed it back.
    account = { revision: 3, record: record([]) };
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    expect(put).not.toHaveBeenCalled();
    expect(workbench.measurementPrecision).toBe(2);
    expect(device).toEqual(record([]));
  });

  it('is sent after an earlier one that is still on its way', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    held = [];
    act(() => workbench.setMeasurementPrecision(3));
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await answer();
    await settle(DEBOUNCE_MS);
    expect(account).toEqual({ revision: 3, record: atPrecision(4) });
    expect(device).toEqual(atPrecision(4));
  });

  it('yields to another display the account took meanwhile', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    account = { revision: 2, record: atPrecision(6) };
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    expect(account).toEqual({ revision: 2, record: atPrecision(6) });
    expect(device).toEqual(atPrecision(6));
    expect(workbench.measurementPrecision).toBe(6);
  });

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

describe('changes made before the 400 ms device write', () => {
  it.each([
    ['no record', null],
    ['an empty record', record([])]
  ])(
    'keeps a list cleared offline just after the account took it, from a device with %s',
    async (_label, stored) => {
      device = stored;
      account = { revision: stored ? 1 : 0, record: stored };
      const { unmount } = render(<OpenProject />);
      await settle();
      act(() => workbench.setMeasurements(kept));
      await settle(100);
      expect(account.record?.measurements).toEqual(kept);
      online = false;
      act(() => workbench.setMeasurements([]));
      await settle(DEBOUNCE_MS);
      unmount();
      expect(device?.measurements).toEqual([]);

      online = true;
      render(<OpenProject />);
      await settle(DEBOUNCE_MS);
      expect(workbench.measurements).toEqual([]);
      expect(account.record?.measurements).toEqual([]);
    }
  );

  it('keeps a reading removed offline just after the account took it', async () => {
    device = record(kept);
    account = { revision: 1, record: record(kept) };
    const { unmount } = render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    act(() => workbench.setMeasurements([...kept, measurement('second')]));
    await settle(100);
    expect(account.record?.measurements).toHaveLength(2);
    online = false;
    act(() => workbench.setMeasurements(kept));
    await settle(DEBOUNCE_MS);
    unmount();

    online = true;
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(workbench.measurements).toEqual(kept);
    expect(account.record?.measurements).toEqual(kept);
  });

  it('keeps a clear of a list dated ahead of the clock', async () => {
    const ahead = '2027-01-01T00:00:00.000Z';
    device = record(kept, ahead);
    account = { revision: 1, record: record(kept, ahead) };
    online = false;
    const { unmount } = render(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    unmount();
    const cleared = record([], '2027-01-01T00:00:00.001Z');
    expect(device).toEqual(cleared);

    online = true;
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(account.record).toEqual(cleared);
    expect(workbench.measurements).toEqual([]);
  });

  it('writes a clear that a display change follows at once', async () => {
    device = record(kept);
    render(<OpenProject cloud={false} />);
    await settle();
    act(() => workbench.setMeasurements([]));
    await settle(100);
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    expect(device?.measurements).toEqual([]);
    expect(device?.display.precision).toBe(4);
    expect(workbench.measurements).toEqual([]);
  });

  it.each([
    ['', false],
    [', also when the account is read again before that', true]
  ])(
    'keeps the date of a clear the account matches before the device write%s',
    async (_label, readAgain) => {
      device = record([]);
      account = { revision: 1, record: record([]) };
      online = false;
      render(<OpenProject />);
      await settle();
      act(() => workbench.setMeasurements(kept));
      await settle(100);
      act(() => workbench.setMeasurements([]));
      const clearedAt = new Date().toISOString();
      await settle(50);
      online = true;
      const reconnect = () =>
        act(() => void window.dispatchEvent(new Event('online')));
      reconnect();
      await settle(50);
      if (readAgain) {
        reconnect();
        await settle(50);
      }
      await settle(DEBOUNCE_MS);
      expect(device).toEqual(record([], clearedAt));

      // Device B syncs a reading it kept before that clear.
      const before = new Date(Date.parse(clearedAt) - 50).toISOString();
      account = { revision: 5, record: record(kept, before) };
      reconnect();
      await settle(DEBOUNCE_MS);
      expect(workbench.measurements).toEqual([]);
      expect(account.record).toEqual(record([], clearedAt));
    }
  );

  it('does not write a clear later because the display changed after it', async () => {
    device = record(kept);
    render(<OpenProject />);
    await settle();
    online = false;
    act(() => workbench.setMeasurements([]));
    await settle(300);
    act(() => workbench.setMeasurementPrecision(4));
    await settle(150);
    // Another tab stores a reading it kept after the clear.
    const byOtherTab = record(
      [measurement('later')],
      new Date(Date.now() - 100).toISOString()
    );
    device = byOtherTab;
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(byOtherTab);
  });

  it('sends a display change made while the clear before it is sent', async () => {
    device = record(kept);
    account = { revision: 1, record: record(kept) };
    render(<OpenProject />);
    await settle();
    held = [];
    act(() => workbench.setMeasurements([]));
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await answer();
    await settle(DEBOUNCE_MS);
    expect(account.record).toMatchObject({
      measurements: [],
      display: { precision: 4 }
    });
    expect(device).toEqual(account.record);
  });

  it('are still written together after an earlier write', async () => {
    device = record([]);
    render(<OpenProject cloud={false} />);
    await settle();
    act(() => workbench.setMeasurementPrecision(3));
    await settle(DEBOUNCE_MS);
    store.mockClear();
    act(() => workbench.setMeasurementPrecision(4));
    await settle(100);
    act(() => workbench.setMeasurementPrecision(5));
    await settle(DEBOUNCE_MS);
    expect(store.mock.calls).toEqual([[atPrecision(5), atPrecision(3)]]);
  });

  it('does not bring back rows the device still holds after a clear', async () => {
    // The account matches the clear; the device record it read is older.
    device = record(kept);
    account = { revision: 1, record: record([], '2026-11-01T10:00:00.000Z') };
    online = false;
    render(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurements([]));
    await settle(50);
    online = true;
    for (let i = 0; i < 2; i += 1) {
      act(() => void window.dispatchEvent(new Event('online')));
      await settle(50);
      expect(workbench.measurements).toEqual([]);
    }
    await settle(DEBOUNCE_MS);
    act(() => void window.dispatchEvent(new Event('online')));
    await settle(DEBOUNCE_MS);
    expect(workbench.measurements).toEqual([]);
    expect(device?.measurements).toEqual([]);
    expect(account.record?.measurements).toEqual([]);
  });

  it('does not date a list that is back as stored before sync starts', async () => {
    const newer = [...kept, measurement('elsewhere')];
    device = record(kept);
    account = { revision: 2, record: record(newer, OPENED_AT) };
    const { rerender } = render(<OpenProject cloud={false} />);
    await settle();
    act(() =>
      workbench.setMeasurements([{ ...kept[0]!, status: 'unresolved' }])
    );
    act(() => workbench.setMeasurements(kept));
    await settle(DEBOUNCE_MS);
    expect(store).not.toHaveBeenCalled();
    rerender(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(put).not.toHaveBeenCalled();
    expect(workbench.measurements).toEqual(newer);
  });
});

describe('display changes on an empty list', () => {
  const at = (ms: number) => new Date(Date.parse(KEPT_AT) + ms).toISOString();

  it('never add up to outrank a list kept 1 ms after it', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    online = false;
    // Twice in one session, then once more after a reload.
    const first = render(<OpenProject />);
    await settle();
    for (const precision of [3, 4]) {
      act(() => workbench.setMeasurementPrecision(precision));
      await settle(DEBOUNCE_MS);
      expect(device?.display.precision).toBe(precision);
    }
    first.unmount();
    const second = render(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurementPrecision(5));
    await settle(DEBOUNCE_MS);
    second.unmount();
    expect(device?.display.precision).toBe(5);
    expect(device?.updatedAt).toBe(KEPT_AT);

    account = { revision: 2, record: record(kept, at(1)) };
    online = true;
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(put).not.toHaveBeenCalled();
    expect(account.record).toEqual(record(kept, at(1)));
    expect(workbench.measurements).toEqual(kept);
  });

  it('reach the account however many are made, with the date of the list', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    for (const precision of [3, 4, 5]) {
      act(() => workbench.setMeasurementPrecision(precision));
      await settle(DEBOUNCE_MS);
      expect(account.record).toEqual({
        ...record([]),
        display: { ...record([]).display, precision }
      });
      expect(device).toEqual(account.record);
    }
  });

  it('reach the account when made before the first device read ends', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    const { rerender } = render(<OpenProject cloud={false} />);
    await settle();
    let release!: () => void;
    vi.mocked(loadProjectMeasurements).mockImplementationOnce(async () => {
      const read = structuredClone(device);
      await new Promise<void>((resolve) => (release = resolve));
      return read;
    });
    rerender(<OpenProject />);
    await settle();
    act(() => workbench.setMeasurementPrecision(4));
    await settle();
    await act(async () => release());
    await settle(DEBOUNCE_MS);
    expect(workbench.measurementPrecision).toBe(4);
    expect(account.record?.display.precision).toBe(4);
    expect(device?.display.precision).toBe(4);
  });

  it.each(['+275760-09-13T00:00:00.000Z', '-271821-04-20T00:00:00.000Z'])(
    'save on a record dated %s',
    async (updatedAt) => {
      device = record([], updatedAt);
      account = { revision: 1, record: record([], updatedAt) };
      render(<OpenProject />);
      await settle();
      act(() => workbench.setMeasurementPrecision(4));
      await settle(DEBOUNCE_MS);
      expect(device?.display.precision).toBe(4);
      expect(account.record).toMatchObject({
        updatedAt,
        display: { precision: 4 }
      });
    }
  );

  it.each([
    ['at the same time', KEPT_AT],
    ['with a clock behind the list', '2027-01-01T00:00:00.000Z']
  ])(
    'show and send a reading another tab kept %s',
    async (_label, updatedAt) => {
      const empty = record([], updatedAt);
      device = empty;
      account = { revision: 1, record: empty };
      online = false;
      render(<OpenProject />);
      await settle();
      const byTabA = record(kept, measurementEditedAt(empty, kept));
      device = byTabA;
      act(() => workbench.setMeasurementPrecision(4));
      await settle(DEBOUNCE_MS);
      expect(device).toEqual(byTabA);
      expect(workbench.measurements).toEqual(kept);

      online = true;
      act(() => void window.dispatchEvent(new Event('online')));
      await settle(DEBOUNCE_MS);
      expect(account.record).toEqual(byTabA);
      expect(workbench.measurements).toEqual(kept);
    }
  );

  it('do not cost a reading another tab kept when the account moved on', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    render(<OpenProject />);
    await settle();
    const byTabA = record(kept, OPENED_AT);
    device = byTabA;
    account = { revision: 2, record: atPrecision(6) };
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(byTabA);
    expect(account.record).toEqual(byTabA);
    expect(workbench.measurements).toEqual(kept);
  });
});

describe('an answer of the account', () => {
  const byTabA = record(kept, OPENED_AT);

  it('that matches a display change leaves a reading another tab kept', async () => {
    device = record([]);
    account = { revision: 2, record: atPrecision(4) };
    online = false;
    render(<OpenProject />);
    await settle();
    device = byTabA;
    online = true;
    act(() => workbench.setMeasurementPrecision(4));
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(byTabA);
    expect(account.record).toEqual(byTabA);
    expect(workbench.measurements).toEqual(kept);
  });

  it('leaves a reading another tab kept while it was on its way', async () => {
    device = record([]);
    account = { revision: 2, record: atPrecision(6) };
    held = [];
    render(<OpenProject />);
    await settle();
    device = byTabA;
    await answer();
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(byTabA);
    expect(account.record).toEqual(byTabA);
    expect(workbench.measurements).toEqual(kept);
  });

  it('is read once when it replaces the shown list', async () => {
    device = record([]);
    account = { revision: 2, record: byTabA };
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(workbench.measurements).toEqual(kept);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not become the source of a change rendered before it', async () => {
    device = record([]);
    account = { revision: 2, record: atPrecision(6) };
    let release = () => undefined as void;
    get.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return structuredClone(account);
    });
    // The answer lands between the commit and the effect that sends.
    const onCommit = () => {
      if (workbench.measurementPrecision === 4) release();
    };
    render(<OpenProject onCommit={onCommit} />);
    await settle();
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false;
    vi.useRealTimers();
    workbench.setMeasurementPrecision(4);
    await vi.waitFor(() => expect(workbench.measurementPrecision).toBe(6));
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    env.IS_REACT_ACT_ENVIRONMENT = true;
    // It was made from another display than the account's, so that one stays.
    expect(put).not.toHaveBeenCalled();
    expect(device).toEqual(atPrecision(6));
  });

  it('that the device keeps refusing is not asked for without end', async () => {
    device = record([]);
    account = { revision: 2, record: atPrecision(6) };
    store.mockResolvedValue(false);
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('two tabs and the account', () => {
  const wake = (type: 'online' | 'focus') =>
    act(() => void window.dispatchEvent(new Event(type)));
  const ids = (list?: readonly Measurement[]) =>
    (list ?? [])
      .map(({ id }) => id)
      .sort()
      .join();
  /** What page, device and account hold; they must agree in the end. */
  const lists = () => [
    ids(tabs.a!.measurements),
    ids(tabs.b!.measurements),
    ids(device?.measurements),
    ids(account.record?.measurements)
  ];

  it('keep a clear over a reading kept before it but stored after it', async () => {
    device = record([]);
    account = { revision: 1, record: record([]) };
    online = false;
    render(<OpenProject tab="a" />);
    render(<OpenProject tab="b" />);
    await settle();
    // Tab B's writes take long to land.
    let land!: () => void;
    const slow = new Promise<void>((resolve) => (land = resolve));
    const write = store.getMockImplementation()!;
    store.mockImplementation(async (value, known) => {
      if (value.measurements.length) await slow;
      return write(value, known);
    });
    act(() => tabs.b!.setMeasurements([measurement('b')]));
    await settle(50);
    act(() => tabs.a!.setMeasurements([measurement('a')]));
    await settle(50);
    act(() => tabs.a!.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    const cleared = structuredClone(device);
    expect(cleared?.updatedAt).not.toBe(KEPT_AT);
    await act(async () => land());
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(cleared);

    online = true;
    wake('online');
    await settle(DEBOUNCE_MS);
    wake('focus');
    await settle(DEBOUNCE_MS);
    expect(lists()).toEqual(['', '', '', '']);
    expect(device).toEqual(cleared);
  });

  it('store a clear on the next check when the device failed to', async () => {
    device = record(kept);
    account = { revision: 1, record: record([], '2026-11-01T10:00:00.000Z') };
    online = false;
    render(<OpenProject tab="a" />);
    await settle();
    online = true;
    // Both the sync and the workbench fail to write it.
    store.mockRejectedValueOnce(new Error('busy'));
    store.mockRejectedValueOnce(new Error('busy'));
    act(() => workbench.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(record(kept));
    wake('focus');
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(record([], OPENED_AT));
    expect(account.record?.measurements).toEqual([]);
    expect(workbench.measurements).toEqual([]);
  });

  it('do not date a stored edit again when it is retried', async () => {
    const ahead = '2027-01-01T00:00:00.000Z';
    device = record(kept, ahead);
    account = { revision: 1, record: record(kept, ahead) };
    online = false;
    render(<OpenProject tab="a" />);
    await settle();
    act(() => workbench.setMeasurements([]));
    await settle(DEBOUNCE_MS);
    // Another tab goes on from the clear.
    const next = record([measurement('b')], '2027-01-01T00:00:00.002Z');
    device = next;
    online = true;
    wake('online');
    await settle(DEBOUNCE_MS);
    expect(device).toEqual(next);
    expect(account.record).toEqual(next);
    expect(workbench.measurements).toEqual([measurement('b')]);
  });

  /** A small seeded generator (mulberry32), so that a failure repeats. */
  function randomFrom(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Two tabs and a second device edit at random, with slow or lost answers,
   * slow device writes, reloads and offline spells. Returns what is wrong in
   * the end, with the steps that led there.
   */
  async function run(seed: number): Promise<string | null> {
    const random = randomFrom(seed);
    const chance = (part: number) => random() < part;
    const upTo = (max: number) => Math.floor(random() * max);
    const log: string[] = [];
    const lag = async (part: number, max: number) => {
      if (chance(part))
        await new Promise((resolve) => setTimeout(resolve, upTo(max)));
    };
    const note = (text: string) =>
      log.push(`${Date.now() - Date.parse(OPENED_AT)} ${text}`);
    vi.setSystemTime(OPENED_AT);
    // Dates ahead of the clock may tie: then only the agreement counts.
    const ahead = chance(0.15);
    const startAt = ahead ? '2027-01-01T00:00:00.000Z' : KEPT_AT;
    const start = record(chance(0.5) ? kept : [], startAt);
    device = chance(0.3) ? null : start;
    account = chance(0.3)
      ? { revision: 0, record: null }
      : {
          revision: 1,
          record: chance(0.5) ? start : record([], '2026-11-01T10:00:00.000Z')
        };
    online = chance(0.7);
    /** The last list edit made anywhere. */
    let last = ids((device ?? account.record)?.measurements);
    get.mockImplementation(async () => {
      await lag(0.6, 300);
      if (!online) throw new Error('offline');
      const read = structuredClone(account);
      await lag(0.6, 300);
      return read;
    });
    put.mockImplementation(async ({ expectedRevision, record: sent }) => {
      await lag(0.6, 300);
      if (!online) throw new Error('offline');
      if (expectedRevision !== account.revision)
        throw Object.assign(new Error('conflict'), {
          code: 'MEASUREMENT_REVISION_CONFLICT'
        });
      account = {
        revision: account.revision + 1,
        record: structuredClone(sent)
      };
      note(`account [${ids(sent.measurements)}]`);
      const saved = structuredClone(account);
      await lag(0.6, 300);
      if (chance(0.2)) throw new Error('answer lost');
      return saved;
    });
    store.mockImplementation(async (value, known) => {
      await lag(0.5, 900);
      const next = measurementRecordAfterWrite(
        device ?? undefined,
        value,
        known
      );
      device = structuredClone(next);
      note(`device [${ids(next.measurements)}]`);
      return next === value;
    });
    vi.mocked(loadProjectMeasurements).mockImplementation(async () => {
      await lag(0.3, 40);
      return structuredClone(device);
    });
    /** A list of the second device; the account takes only a later one. */
    const elsewhere = (sent: StoredMeasurementRecord) => {
      const at = account.record ? Date.parse(account.record.updatedAt) : -1;
      if (at < Date.parse(sent.updatedAt))
        account = { revision: account.revision + 1, record: sent };
    };
    note(`start [${last}] device ${device?.updatedAt} online ${online}`);
    const open = {
      a: render(<OpenProject tab="a" />),
      b: render(<OpenProject tab="b" />)
    };
    await settle(100);
    let count = 0;
    let unsent: StoredMeasurementRecord | null = null;
    for (let steps = 4 + upTo(10); steps > 0; steps -= 1) {
      const tab = chance(0.5) ? 'a' : 'b';
      const { measurements: shown, measurementRecord } = tabs[tab]!;
      const step = random();
      const now = new Date().toISOString();
      if (step < 0.35) {
        if (!measurementRecord) continue;
        const next =
          shown.length && chance(0.6)
            ? shown.slice(chance(0.7) ? shown.length : 1)
            : [...shown, measurement(`${tab}${(count += 1)}`)];
        act(() => tabs[tab]!.setMeasurements(next));
        last = ids(next);
        note(`${tab} edits [${last}]`);
      } else if (step < 0.55) {
        if (!measurementRecord || shown.length) continue;
        const precision = 1 + upTo(4);
        act(() => tabs[tab]!.setMeasurementPrecision(precision));
        note(`${tab} precision ${precision}`);
      } else if (step < 0.7) {
        online = !online;
        note(`online ${online}`);
        if (online) wake('online');
      } else if (step < 0.76) {
        note('focus');
        wake('focus');
      } else if (step < 0.86) {
        if (unsent) elsewhere(unsent);
        unsent = record(
          chance(0.4) ? [] : [measurement(`c${(count += 1)}`)],
          now
        );
        last = ids(unsent.measurements);
        note(`second device edits [${last}]`);
        if (chance(0.5)) {
          elsewhere(unsent);
          unsent = null;
        }
      } else {
        await settle(2000);
        open[tab].unmount();
        open[tab] = render(<OpenProject tab={tab} />);
        note(`${tab} reloads`);
        await settle(100);
      }
      await settle(1 + upTo(chance(0.5) ? 120 : 900));
    }
    if (unsent) elsewhere(unsent);
    online = true;
    for (let check = 0; check < 6; check += 1) {
      wake(check % 2 ? 'focus' : 'online');
      await settle(3000);
    }
    const ended = lists();
    const displays = [
      tabs.a!.measurementPrecision,
      tabs.b!.measurementPrecision,
      (device ?? tabs.a!.measurementRecord)?.display.precision,
      (account.record ?? tabs.a!.measurementRecord)?.display.precision
    ];
    open.a.unmount();
    open.b.unmount();
    const want = ahead ? ended[0] : last;
    return ended.every((list) => list === want) && new Set(displays).size === 1
      ? null
      : [
          `seed ${seed}: want [${want}], got ${JSON.stringify([ended, displays])}`,
          ...log
        ].join('\n');
  }

  it('agree in the end on the last list edit, in seeded random runs', async () => {
    const wrong: string[] = [];
    for (let seed = 1; seed <= 100; seed += 1) {
      const result = await run(seed);
      if (result) wrong.push(result);
    }
    expect(wrong.join('\n\n')).toBe('');
  }, 20_000);
});

describe('two tabs on one device store', () => {
  const later = '2027-01-01T00:00:00.000Z';
  let actual: typeof LocalProjectStore;

  beforeEach(async () => {
    actual = await vi.importActual<typeof LocalProjectStore>(
      '../lib/localProjectStore'
    );
    vi.useRealTimers();
    vi.mocked(loadProjectMeasurements).mockImplementation(
      actual.loadProjectMeasurements
    );
    store.mockImplementation(actual.saveProjectMeasurements);
    online = false;
  });
  afterEach(cleanup);

  async function editInTabB(
    loaded: StoredMeasurementRecord,
    byTabA: StoredMeasurementRecord,
    edit: () => void
  ) {
    await actual.saveProjectMeasurements(loaded);
    render(<OpenProject />);
    await waitFor(() =>
      expect(workbench.measurementHydratedProjectId).toBe(doc.projectId)
    );
    await actual.saveProjectMeasurements(byTabA);
    act(edit);
    await act(async () => {
      expect(await workbench.flushMeasurementPersistence(doc.projectId)).toBe(
        true
      );
    });
  }

  it('takes over the reading the other tab kept on a display change', async () => {
    const byTabA = record(kept, later);
    await editInTabB(record([]), byTabA, () =>
      workbench.setMeasurementPrecision(4)
    );
    expect(await actual.loadProjectMeasurements(doc.projectId)).toEqual(byTabA);
    expect(workbench.measurements).toEqual(kept);
  });

  it('writes a clear over a list dated later', async () => {
    await editInTabB(
      record(kept),
      record([...kept, measurement('second')], later),
      () => workbench.setMeasurements([])
    );
    expect(
      (await actual.loadProjectMeasurements(doc.projectId))?.measurements
    ).toEqual([]);
    expect(workbench.measurements).toEqual([]);
  });
});
