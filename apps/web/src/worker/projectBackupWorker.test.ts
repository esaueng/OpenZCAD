import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createProjectDocument, importStepBody } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { api } from '../lib/api';
import { putSourceBlob } from '../lib/localProjectStore';
import { createProjectBackup } from '../lib/projectBackupTransfer';
import type { ProjectBackupWorkerResult } from './projectBackupWorker';

type Handler = (event: MessageEvent) => Promise<void>;
/** The worker module's own message handler. */
let handler: Handler;

beforeAll(async () => {
  const scope = self as unknown as { onmessage: unknown };
  const previous = scope.onmessage;
  await import('./projectBackupWorker');
  handler = scope.onmessage as Handler;
  scope.onmessage = previous;
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('Blob', NodeBlob);
  vi.spyOn(api, 'loadRevision').mockResolvedValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function restore(text: string): Promise<ProjectBackupWorkerResult> {
  const posted = vi.spyOn(self, 'postMessage').mockImplementation(() => {});
  await handler({
    data: {
      file: new NodeFile([text], 'project.openzcad'),
      ownerUserId: toUserId('new-owner')
    }
  } as MessageEvent);
  expect(posted).toHaveBeenCalledOnce();
  return posted.mock.calls[0]![0] as ProjectBackupWorkerResult;
}

it('hands the page each source already decoded and verified', async () => {
  const bytes = new TextEncoder().encode(
    `ISO-10303-21;\n/* ${'large import '.repeat(1024)} */\nEND-ISO-10303-21;`
  );
  const ref = await putSourceBlob(bytes);
  const document = importStepBody(
    createProjectDocument('Large import', toUserId('owner')),
    {
      name: 'STEP source',
      sourceName: 'part.step',
      artifactId: 'worker_source',
      stepSourceRef: ref
    }
  ).document;
  const result = await restore(
    await createProjectBackup(document, false, undefined, { localOnly: true })
  );
  if (!result.ok) throw new Error(result.error);
  expect(result.backup.document.projectId).not.toBe(document.projectId);
  expect(result.sourceBodies.map(({ sha256 }) => sha256)).toEqual([
    ref.checksumSha256
  ]);
  expect(
    new Uint8Array(await result.sourceBodies[0]!.body.arrayBuffer())
  ).toEqual(bytes);
});

it('hands over nothing for a backup it refuses', async () => {
  const result = await restore('{"format":"something-else"}');
  expect(result.ok).toBe(false);
  expect(Object.keys(result).sort()).toEqual(['error', 'ok']);
});
