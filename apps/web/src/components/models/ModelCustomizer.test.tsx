import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  toUserId,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import { modelAtPath } from '../../lib/publicModels';
import type { LibraryHost } from './ModelLibrary';

const saveCadTextFile = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock('../../lib/desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveCadTextFile
}));
vi.mock('./ModelStage', () => ({ default: () => null }));

const { default: ModelCustomizer } = await import('./ModelCustomizer');

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve)));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** A settled spacer page whose exports and editor copies wait on the test. */
async function openPage() {
  const ready = (document: ProjectDocument) =>
    Promise.resolve({
      ...document.derived,
      featureWarnings: [],
      bodyRepresentations: {
        solid: { bodyId: 'solid' } as GeometryBodyRepresentation
      }
    });
  const exported = deferred<object>();
  const opened = deferred<boolean>();
  const exportModel = vi.fn(() => exported.promise);
  const onOpen = vi.fn<LibraryHost['onOpen']>(() => opened.promise);
  const page = render(
    <ModelCustomizer
      model={modelAtPath('/models/spacer')!}
      geometry={
        {
          previewGeometry: ready,
          syncOnce: ready,
          exportModel
        } as unknown as LibraryHost['geometry']
      }
      owner={toUserId('local')}
      ready
      onOpen={onOpen}
    />
  );
  await flush();
  return { page, exported, opened, exportModel, onOpen };
}

const file = { text: 'ISO-10303-21;', warnings: [], bodyCount: 1 };

describe('ModelCustomizer', () => {
  beforeEach(() => saveCadTextFile.mockClear());

  it('saves an export while its page is open', async () => {
    const t = await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'STEP' }));
    t.exported.resolve(file);
    await flush();
    expect(saveCadTextFile).toHaveBeenCalledExactlyOnceWith(
      'spacer.step',
      'step',
      file.text,
      expect.any(AbortSignal)
    );
  });

  it('drops an export its visitor has left', async () => {
    const t = await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'STEP' }));
    expect(t.exportModel).toHaveBeenCalledOnce();
    t.page.unmount();
    // The worker can answer before it hears about the cancellation.
    t.exported.resolve(file);
    await flush();
    expect(saveCadTextFile).not.toHaveBeenCalled();
  });

  it('tells a pending editor copy that its page was left', async () => {
    const t = await openPage();
    fireEvent.click(screen.getByRole('button', { name: /Open in editor/ }));
    const left = t.onOpen.mock.calls[0]![1];
    expect(left.aborted).toBe(false);
    t.page.unmount();
    expect(left.aborted).toBe(true);
    t.opened.resolve(false);
    await flush();
  });
});
