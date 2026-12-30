import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  toUserId,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import {
  CLOUD_FUNCTIONS_STORAGE_KEY,
  setCloudFunctionsEnabled
} from '../../lib/cloudMode';
import { modelAtPath } from '../../lib/publicModels';
import type { sendPrintOrder as SendPrintOrder } from '../../lib/printOrder';
import type { LibraryHost } from './ModelLibrary';

const saveCadTextFile = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock('../../lib/desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveCadTextFile
}));
vi.mock('./ModelStage', () => ({ default: () => null }));
// The hosted web app, where parts can be bought as prints.
const sendPrintOrder = vi.hoisted(() => vi.fn<typeof SendPrintOrder>());
vi.mock('../../lib/printOrder', () => ({
  printOrdersOpen: true,
  sendPrintOrder
}));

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
async function openPage(slug = 'spacer') {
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
      model={modelAtPath('/models/' + slug)!}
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

  describe('buying a print', () => {
    const buy = () => screen.getByRole('button', { name: /Buy this print/ });
    const page = 'https://esaulabs.com/print/custom?part=20261230-a1';
    const assign = vi.fn();
    beforeEach(() => {
      sendPrintOrder.mockReset();
      assign.mockReset();
      vi.spyOn(location, 'assign').mockImplementation(assign);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      setCloudFunctionsEnabled(true);
      localStorage.removeItem(CLOUD_FUNCTIONS_STORAGE_KEY);
      history.replaceState(null, '', '/');
    });

    it('sends the solid at the chosen size and opens its order page', async () => {
      const t = await openPage();
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Height' }), {
        target: { value: '23' }
      });
      await flush();
      const sent = deferred<string>();
      sendPrintOrder.mockReturnValue(sent.promise);
      fireEvent.click(buy());
      expect(buy()).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Sending your part to Esau Labs…'
      );
      t.exported.resolve(file);
      await flush();
      expect(t.exportModel.mock.calls[0]).toMatchObject([
        'step',
        {},
        [],
        { allShownBodies: true, units: 'mm', fileName: 'spacer.step' }
      ]);
      const [model, values, step] = sendPrintOrder.mock.calls[0]!;
      expect(model.slug).toBe('spacer');
      expect(values.height).toBe('23');
      expect(step).toBe(file.text);
      expect(assign).not.toHaveBeenCalled();
      sent.resolve(page);
      await flush();
      expect(assign).toHaveBeenCalledExactlyOnceWith(page);
      // Back from the shop finds the same part.
      expect(location.pathname + location.search).toBe(
        '/models/spacer?height=23'
      );
      expect(saveCadTextFile).not.toHaveBeenCalled();
    });

    it('stays as it was sent until the shop page arrives', async () => {
      const t = await openPage();
      sendPrintOrder.mockResolvedValue(page);
      fireEvent.click(buy());
      t.exported.resolve(file);
      await flush();
      expect(assign).toHaveBeenCalledOnce();
      const height = screen.getByRole('spinbutton', { name: 'Height' });
      expect(buy()).toBeDisabled();
      expect(height).toBeDisabled();
      fireEvent.click(buy());
      await flush();
      expect(sendPrintOrder).toHaveBeenCalledOnce();
      // Kept by the browser and woken on Back, it can be changed again.
      window.dispatchEvent(new Event('pagehide'));
      await flush();
      expect(buy()).toBeEnabled();
      expect(height).toBeEnabled();
      expect(screen.getByRole('status')).not.toHaveTextContent('did not open');
    });

    it('can try again when the shop page never opens', async () => {
      const t = await openPage();
      sendPrintOrder.mockResolvedValue(page);
      t.exported.resolve(file);
      vi.useFakeTimers();
      try {
        fireEvent.click(buy());
        await act(() => vi.advanceTimersByTimeAsync(14_000));
        expect(assign).toHaveBeenCalledOnce();
        expect(buy()).toBeDisabled();
        await act(() => vi.advanceTimersByTimeAsync(2_000));
      } finally {
        vi.useRealTimers();
      }
      expect(buy()).toBeEnabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'The Esau Labs page did not open. Try again.'
      );
    });

    it('does not send a solid that is not all there', async () => {
      const t = await openPage();
      fireEvent.click(buy());
      t.exported.resolve({ ...file, warnings: ['A face is missing.'] });
      await flush();
      expect(sendPrintOrder).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Check the model in the editor'
      );
    });

    it('says why a part could not be sent, and can try again', async () => {
      const t = await openPage();
      sendPrintOrder.mockRejectedValue(new Error('Esau Labs is busy.'));
      fireEvent.click(buy());
      t.exported.resolve(file);
      await flush();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Esau Labs is busy.'
      );
      expect(assign).not.toHaveBeenCalled();
      expect(buy()).toBeEnabled();
    });

    it('goes nowhere once its page was left', async () => {
      const t = await openPage();
      const sent = deferred<string>();
      sendPrintOrder.mockReturnValue(sent.promise);
      fireEvent.click(buy());
      t.exported.resolve(file);
      await flush();
      t.page.unmount();
      sent.resolve(page);
      await flush();
      expect(assign).not.toHaveBeenCalled();
    });

    it('stops when the browser leaves the page but keeps it for Back', async () => {
      const t = await openPage();
      fireEvent.click(buy());
      window.dispatchEvent(new Event('pagehide'));
      t.exported.resolve(file);
      await flush();
      expect(sendPrintOrder).not.toHaveBeenCalled();
      expect(assign).not.toHaveBeenCalled();
      // Back on the page, everything still works.
      sendPrintOrder.mockResolvedValue(page);
      fireEvent.click(buy());
      await flush();
      expect(assign).toHaveBeenCalledExactlyOnceWith(page);
    });

    it.each([
      ['here', () => setCloudFunctionsEnabled(false)],
      [
        'in another tab',
        () => localStorage.setItem(CLOUD_FUNCTIONS_STORAGE_KEY, 'false')
      ]
    ])('sends nothing once cloud features are off %s', async (_where, off) => {
      const t = await openPage();
      off();
      fireEvent.click(buy());
      await flush();
      expect(t.exportModel).not.toHaveBeenCalled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Cloud features are disabled'
      );
    });

    it('is not offered for an assembly', async () => {
      await openPage('spur-gear-drive');
      expect(screen.queryByRole('button', { name: /Buy/ })).toBeNull();
    });
  });
});
