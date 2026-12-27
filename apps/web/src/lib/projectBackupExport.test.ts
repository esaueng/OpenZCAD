import { Blob as NodeBlob } from 'node:buffer';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCheckpoint,
  createProjectDocument,
  importStepBody
} from '@openzcad/document-core';
import { documentNodesWithHistory, toUserId } from '@openzcad/shared';
import type { ImportProgressSink } from './importProgress';
import { putSourceBlob, saveLocalProject } from './localProjectStore';

const saveFile = vi.fn<(name: string, blob: Blob) => Promise<unknown>>();

vi.mock('./saveFile', () => ({
  saveFile: (name: string, blob: Blob) => saveFile(name, blob)
}));

/**
 * File → Export project loads `projectBackupTransfer` on the gesture
 * (App.tsx), as it always did, and runs `exportProjectBackup` from it: the
 * tests load it the same way, with this device's store and nothing else.
 */
const { exportProjectBackup } = await import('./projectBackupTransfer');

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('Blob', NodeBlob);
  saveFile.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const snapshot = () =>
  createProjectDocument('Bracket', toUserId('user_export'), 'mm');

function sink() {
  const progress = { start: vi.fn(), update: vi.fn(), finish: vi.fn() };
  return { progress, sink: progress as unknown as ImportProgressSink };
}

async function savedBackup(): Promise<{ format: string; document: unknown }> {
  const blob = saveFile.mock.calls[0]![1];
  return JSON.parse(await blob.text()) as {
    format: string;
    document: unknown;
  };
}

describe('exportProjectBackup', () => {
  it('downloads the complete project as one backup and says so', async () => {
    const setStatus = vi.fn();
    const { progress, sink: progressSink } = sink();
    const document = snapshot();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: document,
        inAccount: false,
        localOnly: false,
        fileName: 'Bracket.openzcad',
        sink: progressSink,
        analyticsStarted: null
      }
    );
    expect(saveFile.mock.calls[0]![0]).toBe('Bracket.openzcad');
    const backup = await savedBackup();
    expect(backup.format).toBe('openzcad-project');
    expect(backup.document).toMatchObject({ projectId: document.projectId });
    expect(progress.update).toHaveBeenCalledWith({
      phase: 'writing',
      fraction: null
    });
    expect(setStatus.mock.calls[0]![0]).toMatch(
      /^Exported complete project Bracket\./
    );
    expect(progress.finish).toHaveBeenCalledWith({
      tone: 'ok',
      message: 'complete project',
      landed: true
    });
  });

  // An iPad's share sheet dismissed: the card said the project was exported.
  it('says nothing was saved when the person dismisses the save', async () => {
    saveFile.mockResolvedValue('cancelled');
    const setStatus = vi.fn();
    const { progress, sink: progressSink } = sink();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: snapshot(),
        inAccount: false,
        localOnly: false,
        fileName: 'Bracket.openzcad',
        sink: progressSink,
        analyticsStarted: null
      }
    );
    expect(setStatus.mock.calls).toEqual([['Project export cancelled.']]);
    expect(progress.finish.mock.calls).toEqual([
      [{ tone: 'cancelled', message: 'nothing was written' }]
    ]);
  });

  it('names the demo as its title does', async () => {
    const setStatus = vi.fn();
    const { sink: progressSink } = sink();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: { ...snapshot(), name: 'Demo · Mounting Bracket' },
        inAccount: false,
        localOnly: false,
        fileName: 'Mounting Bracket.openzcad',
        sink: progressSink,
        analyticsStarted: null
      }
    );
    expect(setStatus.mock.calls[0]![0]).toMatch(
      /^Exported complete project Mounting Bracket\./
    );
  });

  it('says a device-only export leaves out what only the account holds', async () => {
    const setStatus = vi.fn();
    const { progress, sink: progressSink } = sink();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: snapshot(),
        inAccount: true,
        localOnly: true,
        fileName: 'Bracket.openzcad',
        sink: progressSink,
        analyticsStarted: null
      }
    );
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(setStatus.mock.calls[0]![0]).toMatch(
      /^Exported this device’s copy of Bracket\. Files stored only in your account are not included\./
    );
    expect(progress.finish).toHaveBeenCalledWith({
      tone: 'ok',
      message: 'this device’s copy',
      landed: true
    });
  });

  it('names an IGES import kept only in a save state, as the backup holds it (#2430)', async () => {
    const base = snapshot();
    const ref = await putSourceBlob(
      new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;')
    );
    // Saved with the IGES import...
    const saved = createCheckpoint(
      importStepBody(base, {
        name: 'Plate',
        sourceName: 'plate.igs',
        artifactId: 'artifact_local_plate',
        stepSourceRef: ref
      }).document,
      'With plate'
    );
    await saveLocalProject(saved);
    // ...then the import deleted and out of undo history: the open project
    // has no trace of it, only its save state does.
    const current = {
      ...base,
      version: saved.version,
      revisions: saved.revisions,
      checkpoints: saved.checkpoints
    };
    expect(
      [...documentNodesWithHistory(current)].some(
        (node) => node.kind === 'feature'
      )
    ).toBe(false);
    const setStatus = vi.fn();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: current,
        inAccount: false,
        localOnly: false,
        fileName: 'Bracket.openzcad',
        sink: sink().sink,
        analyticsStarted: null
      }
    );
    const backup = (await savedBackup()) as unknown as {
      saveStates: unknown[];
      sources: { translatedFrom?: unknown }[];
    };
    expect(backup.saveStates).toHaveLength(1);
    expect(backup.sources.map((source) => source.translatedFrom)).toEqual([
      { format: 'iges', sourceName: 'plate.igs' }
    ]);
    expect(setStatus).toHaveBeenCalledWith(
      'Exported complete project Bracket. plate.igs is included as its exact STEP translation; the original IGES file is not stored.'
    );
  });

  it('throws a backup it cannot build for the workspace to report, downloading nothing', async () => {
    const { progress, sink: progressSink } = sink();
    const failure = new Error('measurements unreadable');
    await expect(
      exportProjectBackup(
        {
          setStatus: vi.fn(),
          measurementRecord: () => {
            throw failure;
          }
        },
        {
          snapshot: snapshot(),
          inAccount: false,
          localOnly: false,
          fileName: 'Bracket.openzcad',
          sink: progressSink,
          analyticsStarted: null
        }
      )
    ).rejects.toBe(failure);
    expect(saveFile).not.toHaveBeenCalled();
    expect(progress.finish).not.toHaveBeenCalled();
  });
});
