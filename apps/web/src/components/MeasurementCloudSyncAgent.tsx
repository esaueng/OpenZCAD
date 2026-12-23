import { useEffect, useRef, type RefObject } from 'react';
import type { StoredMeasurementRecord } from '../lib/measurementRecord';
import {
  measurementRecordId,
  projectMeasurementCloudApi,
  watchProjectMeasurements,
  type ProjectMeasurementWatcher
} from '../lib/measurementCloudSync';

export interface MeasurementCloudSyncAgentProps {
  projectId: string;
  /** The shown list, dated by the workbench when it was last edited. */
  record: StoredMeasurementRecord;
  /** The record the device holds; the workbench's `savedRef`. */
  savedRef: RefObject<StoredMeasurementRecord | null>;
  /** Shows a record that the device already holds. */
  applyRecord(record: StoredMeasurementRecord): void;
  loadLocal(projectId: string): Promise<StoredMeasurementRecord | null>;
  /** The conditional write, `replaceProjectMeasurements`. */
  saveLocal(
    record: StoredMeasurementRecord,
    known?: StoredMeasurementRecord
  ): Promise<unknown>;
}

/** Cloud-only sidecar; rendering and local IndexedDB remain usable without it. */
export function MeasurementCloudSyncAgent({
  projectId,
  record,
  savedRef,
  applyRecord,
  loadLocal,
  saveLocal
}: MeasurementCloudSyncAgentProps) {
  const recordRef = useRef(record);
  recordRef.current = record;
  /** The last record pushed or applied here. */
  const seenRef = useRef(savedRef.current ?? record);
  const watcherRef = useRef<ProjectMeasurementWatcher | null>(null);

  useEffect(() => {
    const watcher = watchProjectMeasurements({
      api: projectMeasurementCloudApi,
      projectId,
      loadLocal: () => loadLocal(projectId),
      saveLocal,
      onResult: (result) => {
        const shown = recordRef.current;
        // An edit rendered but not pushed yet: its push reconciles it.
        if (seenRef.current !== shown) return false;
        const { record: answer } = result;
        if (!answer) return true;
        // Nor is a later edit undone while the device does not hold it yet.
        if (Date.parse(answer.updatedAt) < Date.parse(shown.updatedAt))
          return false;
        if (measurementRecordId(answer) !== measurementRecordId(shown)) {
          seenRef.current = answer;
          applyRecord(answer);
        }
        return true;
      }
    });
    watcherRef.current = watcher;
    return () => {
      watcher.stop();
      watcherRef.current = null;
    };
  }, [applyRecord, loadLocal, projectId, saveLocal]);

  useEffect(() => {
    const previous = seenRef.current;
    seenRef.current = record;
    if (record === savedRef.current) {
      // Not an answer of the watcher's: the workbench took over a list
      // another tab saved on this device.
      if (record !== previous) watcherRef.current?.reload();
      return;
    }
    // The account may take this edit before the device does. Whatever comes
    // next is then a change, even back to what the device holds now.
    savedRef.current = null;
    // Any edit of the list has a new date (`measurementEditedAt`).
    const displayOnly =
      !record.measurements.length &&
      !previous.measurements.length &&
      record.updatedAt === previous.updatedAt;
    watcherRef.current?.push(record, displayOnly ? previous : undefined);
  }, [record, savedRef]);
  return null;
}
