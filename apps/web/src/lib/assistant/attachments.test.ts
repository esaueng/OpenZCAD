import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  attachmentsFromFile,
  discardSharedPdfWorker,
  sharedPdfWorkerPort
} from './attachments';

const { getDocument, render } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  render: vi.fn()
}));

vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: {} }));

const drawImage = vi.fn();
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    fillRect() {}
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,QUJD'
  );
});

afterEach(async () => {
  await discardSharedPdfWorker();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each([
  [5712, 4284],
  [8000, 6000]
])('requests a resized decode of a %d × %d JPEG', async (width, height) => {
  const file = new File(
    [
      Uint8Array.of(
        0xff,
        0xd8,
        0xff,
        0xc0,
        0,
        11,
        8,
        height >> 8,
        height & 255,
        width >> 8,
        width & 255,
        1,
        1,
        0x11,
        0
      )
    ],
    'drawing.jpg',
    { type: 'image/jpeg' }
  );
  const bitmap = { width: 2048, height: 1536, close: vi.fn() };
  const decode = vi.fn().mockResolvedValue(bitmap);
  vi.stubGlobal('createImageBitmap', decode);
  await expect(attachmentsFromFile(file, 'photo')).resolves.toMatchObject([
    { id: 'photo', mediaType: 'image/png', dataBase64: 'QUJD' }
  ]);
  expect(decode).toHaveBeenCalledExactlyOnceWith(file, {
    resizeWidth: 2048,
    resizeHeight: 1536,
    resizeQuality: 'high'
  });
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0, 2048, 1536);
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it('admits a 25 MiB PDF and turns an image budget error into a clear refusal', async () => {
  await sharedPdfWorkerPort(async () => ({ terminate() {} }) as Worker);
  const file = new File([], 'scans.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: 25 * 1024 * 1024 });
  getDocument.mockReturnValue({
    destroy: async () => {},
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        render,
        getViewport: () => ({ width: 1024, height: 768 })
      })
    })
  });
  render.mockImplementationOnce(() => ({ promise: Promise.resolve() }));
  await expect(attachmentsFromFile(file, 'pdf')).resolves.toMatchObject([
    { id: 'pdf_p1' }
  ]);
  expect(getDocument).toHaveBeenCalledWith(
    expect.objectContaining({
      stopAtErrors: true,
      maxImageSize: 8192 ** 2,
      canvasMaxAreaInBytes: 2048 ** 2 * 4
    })
  );
  render.mockImplementationOnce(() => ({
    promise: Promise.reject(
      new Error('Image exceeded maximum allowed size and was removed.')
    )
  }));
  await expect(attachmentsFromFile(file, 'pdf')).rejects.toThrow(
    /Page 1 of scans.pdf contains an image that is too large to render/
  );
});
