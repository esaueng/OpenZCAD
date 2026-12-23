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
  saveLocal(record: StoredMeasurementRecord): Promise<void>;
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
  /** The last record the effect below has seen. */
  const seenRef = useRef(savedRef.current ?? record);
  /**
   * What the shown display change on an empty list came from: the records the
   * account may hold while nobody else has written there.
   */
  const fromRef = useRef<string[]>([]);
  const watcherRef = useRef<ProjectMeasurementWatcher | null>(null);

  useEffect(() => {
    const watcher = watchProjectMeasurements({
      api: projectMeasurementCloudApi,
      projectId,
      loadLocal: () => loadLocal(projectId),
      saveLocal,
      onResult: (result) => {
        // An edit rendered but not pushed yet: its push reconciles it.
        if (!result.record || seenRef.current !== recordRef.current) return;
        fromRef.current = [];
        if (
          measurementRecordId(result.record) !==
          measurementRecordId(recordRef.current)
        )
          applyRecord(result.record);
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
      fromRef.current = [];
      watcherRef.current?.drop();
      return;
    }
    // Any edit of the list has a new date (`measurementEditedAt`).
    fromRef.current =
      !record.measurements.length &&
      !previous.measurements.length &&
      record.updatedAt === previous.updatedAt
        ? [...fromRef.current, measurementRecordId(previous)]
        : [];
    // The account may take this edit before the device does. Whatever comes
    // next is then a change, even back to what the device holds now.
    savedRef.current = null;
    watcherRef.current?.push(record, fromRef.current);
  }, [record, savedRef]);
  return null;
}
