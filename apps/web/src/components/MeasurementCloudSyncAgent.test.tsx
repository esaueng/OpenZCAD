import 'fake-indexeddb/auto';
import { useLayoutEffect } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toBodyId, toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  loadProjectMeasurements,
  replaceProjectMeasurements,
  saveProjectMeasurements
} from '../lib/localProjectStore';
import {
  projectMeasurementCloudApi,
  type ProjectMeasurementSnapshot
} from '../lib/measurementCloudSync';
import type * as LocalProjectStore from '../lib/localProjectStore';
import {
  measurementEditedAt,
  type StoredMeasurementRecord
} from '../lib/measurementRecord';
import type { Measurement } from '../lib/measurements';
import { useMeasurementWorkbench } from '../hooks/useMeasurementWorkbench';
import { MeasurementCloudSyncAgent } from './MeasurementCloudSyncAgent';

vi.mock('../lib/localProjectStore', () => ({
  loadProjectMeasurements: vi.fn(),
  replaceProjectMeasurements: vi.fn(),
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
  // The rule of the real store, which the two-tab cases use.
  vi.mocked(replaceProjectMeasurements).mockImplementation(
    async (value, known = value) => {
      const heldAt = device ? Date.parse(device.updatedAt) : -Infinity;
      const written =
        heldAt < Date.parse(value.updatedAt) ||
        (heldAt === Date.parse(known.updatedAt) &&
          (!device?.measurements.length || known.measurements.length > 0));
      if (written) await store(value);
      return written;
    }
  );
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
  cloud = true,
  onCommit
}: {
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
  useLayoutEffect(() => onCommit?.());
  return cloud && workbench.measurementRecord ? (
    <MeasurementCloudSyncAgent
      projectId={document.projectId}
      record={workbench.measurementRecord}
      savedRef={workbench.savedMeasurementsRef}
      applyRecord={workbench.applyStoredMeasurements}
      loadLocal={loadProjectMeasurements}
      saveLocal={replaceProjectMeasurements}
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
      store.mockClear();
      act(() => workbench.setMeasurements(kept));
      await settle(100);
      expect(account.record?.measurements).toEqual(kept);
      expect(store).not.toHaveBeenCalled();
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
    expect(store.mock.calls).toEqual([[atPrecision(5)]]);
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
    vi.mocked(replaceProjectMeasurements).mockResolvedValue(false);
    render(<OpenProject />);
    await settle(DEBOUNCE_MS);
    expect(get).toHaveBeenCalledTimes(2);
  });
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
    vi.mocked(replaceProjectMeasurements).mockImplementation(
      actual.replaceProjectMeasurements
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
