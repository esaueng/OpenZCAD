import { useEffect, useRef, type RefObject } from 'react';
import type { StoredMeasurementRecord } from '../lib/measurementRecord';
import {
  measurementRecordContentKey,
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
  /** The last edit handed to the watcher, until the account has answered it. */
  const pushedRef = useRef<StoredMeasurementRecord | null>(null);
  /** The last record the effect below has seen. */
  const seenRef = useRef(record);
  const watcherRef = useRef<ProjectMeasurementWatcher | null>(null);

  useEffect(() => {
    const watcher = watchProjectMeasurements({
      api: projectMeasurementCloudApi,
      projectId,
      // A retry sends the edit the account has not taken: the device may not
      // hold it yet.
      loadLocal: async () => pushedRef.current ?? loadLocal(projectId),
      saveLocal,
      onResult: (result) => {
        // An edit rendered but not pushed yet: its push reconciles it.
        if (!result.record || seenRef.current !== recordRef.current) return;
        pushedRef.current = null;
        if (
          result.record.updatedAt !== recordRef.current.updatedAt ||
          measurementRecordContentKey(result.record) !==
            measurementRecordContentKey(recordRef.current)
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
    seenRef.current = record;
    if (record === savedRef.current) return;
    // The account may take this edit before the device does. Whatever comes
    // next is then a change, even back to what the device holds now.
    savedRef.current = null;
    pushedRef.current = record;
    watcherRef.current?.push(record);
  }, [record, savedRef]);
  return null;
}
