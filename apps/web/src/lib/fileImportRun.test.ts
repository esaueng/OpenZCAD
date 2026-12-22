import { describe, expect, it, vi } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { FileImportHost } from './fileImportRun';
import type { ImportProgressSink } from './importProgress';

/**
 * Importing a DXF, STL or mesh, and applying a Shapr3D pair, load this
 * module on the gesture (App.tsx). The workspace loads it with `import()`
 * as the import's first step, where it already loaded the DXF or mesh
 * reader, so these drive its first use through that same dynamic import.
 */
const run = () => import('./fileImportRun');

const DXF_MM_LINE = [
  '0',
  'SECTION',
  '2',
  'HEADER',
  '9',
  '$INSUNITS',
  '70',
  '4',
  '0',
  'ENDSEC',
  '0',
  'SECTION',
  '2',
  'ENTITIES',
  '0',
  'LINE',
  '10',
  '0',
  '20',
  '0',
  '11',
  '10',
  '21',
  '0',
  '0',
  'ENDSEC',
  '0',
  'EOF'
].join('\n');

function host(manager: CommandManager) {
  const setStatus = vi.fn();
  const readUnitlessImportAs = vi.fn(async () => null);
  const shaprApplyCouldNotStart = vi.fn();
  const fake = {
    document: manager.document,
    manager: () => manager,
    setStatus,
    readUnitlessImportAs,
    requestCommand: (command) => {
      manager.execute(command);
      return true;
    },
    newFeatureName: (name: string) => name,
    shaprApplyCouldNotStart
  } as Partial<FileImportHost> as FileImportHost;
  return { fake, setStatus, readUnitlessImportAs, shaprApplyCouldNotStart };
}

const project = () =>
  createProjectDocument('Imports', toUserId('user_import'), 'mm');

describe('file import run', () => {
  it('imports a DXF that states its unit as one sketch, on first load', async () => {
    const manager = new CommandManager(project());
    const { fake, setStatus, readUnitlessImportAs } = host(manager);
    const { importDxfFile } = await run();
    await importDxfFile(
      fake,
      new File([DXF_MM_LINE], 'plate.dxf', { type: 'image/vnd.dxf' }),
      manager
    );
    expect(readUnitlessImportAs).not.toHaveBeenCalled();
    const features = listFeaturesInOrder(manager.document);
    expect(features.map((feature) => feature.name)).toEqual(['plate']);
    expect(setStatus).toHaveBeenCalledWith(
      expect.stringContaining('from plate.dxf')
    );
  });

  it('commits nothing once another project replaced the importing one', async () => {
    const manager = new CommandManager(project());
    const { fake, setStatus } = host(manager);
    const elsewhere = { ...fake, manager: () => null };
    const { importDxfFile } = await run();
    await importDxfFile(
      elsewhere,
      new File([DXF_MM_LINE], 'plate.dxf'),
      manager
    );
    expect(listFeaturesInOrder(manager.document)).toHaveLength(0);
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('says in plain words that an STL cannot be read, with the figures as detail', async () => {
    const raw =
      'Binary STL declares 1629514868 triangles requiring 81475743484 bytes, but the file has 480.';
    vi.doMock('./meshImportWorkerClient', () => ({
      importStlInDisposableWorker: () => Promise.reject(new Error(raw))
    }));
    const manager = new CommandManager(project());
    const { fake, setStatus } = host(manager);
    const progress = { start: vi.fn(), finish: vi.fn() };
    const input = (abort: AbortController) => ({
      file: new File(['not an stl'], 'bad.stl'),
      contentType: 'model/stl',
      importManager: manager,
      abort,
      progress: progress as unknown as ImportProgressSink,
      cleanup: { failure: null }
    });
    try {
      const { importStlFile } = await run();
      await importStlFile(fake, input(new AbortController()));
      const message = 'The file is damaged or is not an STL.';
      expect(progress.finish).toHaveBeenCalledExactlyOnceWith({
        tone: 'error',
        message
      });
      expect(setStatus).toHaveBeenCalledExactlyOnceWith(message, {
        detail: raw
      });
      expect(listFeaturesInOrder(manager.document)).toHaveLength(0);

      // A cancelled read is the workspace's to report.
      const canceled = new AbortController();
      canceled.abort();
      await expect(importStlFile(fake, input(canceled))).rejects.toThrow(raw);
    } finally {
      vi.doUnmock('./meshImportWorkerClient');
    }
  });

  it('keeps watching an import name, as the naming helper it now carries', async () => {
    const { watchImportNaming } = await run();
    expect(watchImportNaming).toBeTypeOf('function');
  });
});
