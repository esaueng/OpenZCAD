/**
 * Turning a file the user dropped into images the model can read.
 *
 * Two rules drive the shape of this module. Drawings are rasterized in the
 * browser — including PDFs — so the worker only ever handles a short image
 * allowlist and the user sees the exact pixels the model will see. And the long
 * edge is kept large, because the thing being read is dimension text: downscale
 * a drawing to a chat-sized thumbnail and "⌀12" becomes unreadable.
 */
import {
  MAX_ASSISTANT_ATTACHMENTS,
  MAX_ASSISTANT_ATTACHMENT_BYTES,
  type AssistantAttachmentMediaType
} from '@openzcad/ai-contracts';
import {
  MAX_REFERENCE_IMAGE_BYTES,
  MAX_REFERENCE_IMAGE_PIXELS,
  referenceImageHeaderSize,
  sniffReferenceImageType
} from '@openzcad/shared';
import { jpegExifOrientation } from '../drawing/sheetPictures';
import type { AssistantAttachmentPreview } from './conversation';
import { PDFJS_ASSET_BASE } from './pdfjsAssets';

/** Long-edge pixels kept for a drawing. Below ~1600 dimension text degrades. */
export const ATTACHMENT_MAX_EDGE = 2048;
/** Rasterization target for a PDF page, before the long-edge clamp. */
const PDF_RENDER_SCALE = 2.4;
const JPEG_QUALITY = 0.92;
let pdfWorkerPortPromise: Promise<Worker> | null = null;

export { ACCEPTED_ATTACHMENT_TYPES } from './promptKeys';

export class AttachmentError extends Error {}

/** How long a single PDF stage may take before it is called a failure. */
const PDF_STAGE_TIMEOUT_MS = 20_000;

/**
 * Bounds a pdf.js stage. Without this, a worker that cannot start leaves the
 * promise pending and the user sees a paperclip that silently did nothing —
 * strictly worse than an error they can act on.
 */
async function withTimeout<T>(work: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new AttachmentError(message)),
          PDF_STAGE_TIMEOUT_MS
        );
      })
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** Scale factor that brings the long edge down to the cap, never up. */
export function fitScale(
  width: number,
  height: number,
  maxEdge = ATTACHMENT_MAX_EDGE
): number {
  const longest = Math.max(width, height);
  return longest > maxEdge ? maxEdge / longest : 1;
}

/**
 * PNG keeps line art crisp but a photographed drawing can be enormous, so fall
 * back to JPEG when the lossless encoding would blow the per-image budget.
 */
async function encode(canvas: HTMLCanvasElement): Promise<{
  mediaType: AssistantAttachmentMediaType;
  dataBase64: string;
}> {
  for (const [mediaType, quality] of [
    ['image/png', undefined],
    ['image/jpeg', JPEG_QUALITY]
  ] as const) {
    const dataUrl = canvas.toDataURL(mediaType, quality);
    const dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if ((dataBase64.length / 4) * 3 <= MAX_ASSISTANT_ATTACHMENT_BYTES) {
      return { mediaType, dataBase64 };
    }
  }
  throw new AttachmentError(
    'That drawing is too large even re-encoded. Crop it or reduce its resolution.'
  );
}

// Multi-sheet 300 dpi scans can be tens of MiB before rasterization.
const MAX_PDF_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_PDF_IMAGE_PIXELS = MAX_REFERENCE_IMAGE_PIXELS ** 2;

/** Reads a still WebP's coded dimensions without opening an image decoder. */
function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => view.getUint32(at);
  const riffEnd = view.getUint32(4, true) + 8;
  // RIFF, WEBP
  if (
    tag(0) !== 0x52494646 ||
    tag(8) !== 0x57454250 ||
    riffEnd !== bytes.length
  )
    return null;
  let canvas: { width: number; height: number } | undefined;
  let image: { width: number; height: number } | undefined;
  for (let at = 12; at + 8 <= riffEnd;) {
    const kind = tag(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    at = start + size + (size % 2);
    if (at > riffEnd) return null;
    if (kind === 0x56503858) {
      // VP8X
      if (canvas || size !== 10 || bytes[start]! & 2) return null;
      const u24 = (offset: number) =>
        bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
      canvas = { width: 1 + u24(start + 4), height: 1 + u24(start + 7) };
    } else if (kind === 0x56503820) {
      // VP8
      if (
        image ||
        size < 10 ||
        bytes[start + 3] !== 0x9d ||
        bytes[start + 4] !== 1 ||
        bytes[start + 5] !== 0x2a
      )
        return null;
      image = {
        width: view.getUint16(start + 6, true) & 0x3fff,
        height: view.getUint16(start + 8, true) & 0x3fff
      };
    } else if (kind === 0x5650384c) {
      // VP8L
      if (image || size < 5 || bytes[start] !== 0x2f) return null;
      const packed = view.getUint32(start + 1, true);
      image = {
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1
      };
    } else if (kind === 0x414e494d || kind === 0x414e4d46) {
      // ANIM, ANMF
      return null;
    }
  }
  if (
    canvas &&
    (canvas.width !== image?.width || canvas.height !== image.height)
  )
    return null;
  return image ?? null;
}

async function fromImageFile(
  file: File,
  id: string
): Promise<AssistantAttachmentPreview[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size =
    file.type === 'image/webp'
      ? webpSize(bytes)
      : sniffReferenceImageType(bytes) === file.type
        ? referenceImageHeaderSize(bytes)
        : null;
  if (!size)
    throw new AttachmentError(
      `${file.name} could not be read as a still PNG, JPEG, or WebP image.`
    );
  if (
    Math.min(size.width, size.height) < 1 ||
    Math.max(size.width, size.height) > MAX_REFERENCE_IMAGE_PIXELS
  )
    throw new AttachmentError(`${file.name} exceeds the drawing pixel limit.`);
  const rotated = file.type === 'image/jpeg' && jpegExifOrientation(bytes) >= 5;
  const width = rotated ? size.height : size.width;
  const height = rotated ? size.width : size.height;
  const scale = fitScale(width, height);
  const image = await createImageBitmap(file, {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: 'high'
  }).catch(() => {
    throw new AttachmentError(`${file.name} could not be decoded.`);
  });
  try {
    const outputScale = fitScale(image.width, image.height);
    const canvas = canvasOf(
      image.width * outputScale,
      image.height * outputScale
    );
    const context = canvas.getContext('2d');
    if (!context)
      throw new AttachmentError('This browser cannot process images.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return [{ id, label: file.name, ...(await encode(canvas)) }];
  } finally {
    image.close();
  }
}

type PdfWorkerFactory = () => Promise<Worker>;

const createPdfWorker: PdfWorkerFactory = () =>
  import('pdfjs-dist/build/pdf.worker.min.mjs?worker').then(
    ({ default: PdfWorker }) => new PdfWorker()
  );

export function sharedPdfWorkerPort(
  factory: PdfWorkerFactory = createPdfWorker
): Promise<Worker> {
  pdfWorkerPortPromise ??= factory();
  return pdfWorkerPortPromise;
}

export async function discardSharedPdfWorker(): Promise<void> {
  const pending = pdfWorkerPortPromise;
  pdfWorkerPortPromise = null;
  if (!pending) {
    return;
  }
  const worker = await pending.catch(() => null);
  worker?.terminate();
}

async function fromPdfFile(
  file: File,
  id: string,
  pageBudget: number
): Promise<AssistantAttachmentPreview[]> {
  // Loaded on demand: a text-only conversation should never pay for the PDF
  // engine, which dwarfs the rest of this bundle.
  const pdfjs = await import('pdfjs-dist');
  // Hand pdf.js a live port from a bundler-built worker rather than a URL it has
  // to instantiate itself; a `workerSrc` URL it cannot start leaves rendering
  // pending forever instead of failing.
  pdfjs.GlobalWorkerOptions.workerPort = await sharedPdfWorkerPort();

  const data = new Uint8Array(await file.arrayBuffer());
  const loading = pdfjs.getDocument({
    data,
    // The worker resizes large images. Stop at its hard limit with a named
    // error, since the default behavior drops the image from the drawing.
    canvasMaxAreaInBytes: ATTACHMENT_MAX_EDGE ** 2 * 4,
    maxImageSize: MAX_PDF_IMAGE_PIXELS,
    stopAtErrors: true,
    // Served by the `openzcad-pdfjs-assets` Vite plugin. `standardFontDataUrl`
    // is not optional: a sheet using Helvetica renders forever without it.
    standardFontDataUrl: `${PDFJS_ASSET_BASE}standard_fonts/`,
    cMapUrl: `${PDFJS_ASSET_BASE}cmaps/`,
    cMapPacked: true,
    wasmUrl: `${PDFJS_ASSET_BASE}wasm/`
  });
  try {
    const pdf = await withTimeout(
      loading.promise,
      `${file.name} could not be opened as a PDF.`
    );
    const pages = Math.min(pdf.numPages, Math.max(1, pageBudget));
    if (pdf.numPages > pages) {
      throw new AttachmentError(
        `${file.name} has ${pdf.numPages} pages; only the first ${pages} fit in one request. Split it or attach the sheet you need.`
      );
    }
    const rendered: AssistantAttachmentPreview[] = [];
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await withTimeout(
        pdf.getPage(pageNumber),
        `Page ${pageNumber} of ${file.name} could not be opened.`
      );
      const base = page.getViewport({ scale: PDF_RENDER_SCALE });
      const viewport = page.getViewport({
        scale: PDF_RENDER_SCALE * fitScale(base.width, base.height)
      });
      const canvas = canvasOf(viewport.width, viewport.height);
      const context = canvas.getContext('2d');
      if (!context) {
        throw new AttachmentError('This browser cannot render PDF pages.');
      }
      // Drawings are line art on white; without this the transparent areas
      // encode as black and the dimensions disappear.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      // pdf.js takes `canvas` OR `canvasContext` — supplying both is the
      // documented conflicting case and never resolves.
      //
      // `intent: 'print'` matters more than it looks. The default display intent
      // drives pdf.js's paint loop with requestAnimationFrame, which a browser
      // stops entirely in a hidden tab — so a user who attached a drawing and
      // switched away would come back to nothing. Print intent uses a microtask
      // loop, and is the right intent for an offscreen raster anyway.
      try {
        await withTimeout(
          page.render({ canvas, viewport, intent: 'print' }).promise,
          `Page ${pageNumber} of ${file.name} could not be rendered.`
        );
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('Image exceeded maximum allowed size')
        )
          throw new AttachmentError(
            `Page ${pageNumber} of ${file.name} contains an image that is too large to render. Export that page at a lower scan resolution and try again.`
          );
        throw error;
      }
      rendered.push({
        id: `${id}_p${pageNumber}`,
        label: pdf.numPages > 1 ? `${file.name} page ${pageNumber}` : file.name,
        ...(await encode(canvas))
      });
    }
    return rendered;
  } finally {
    // The shared external worker stays alive; this releases only the document.
    await loading.destroy();
  }
}

/**
 * Converts one dropped file into attachments. A PDF becomes one attachment per
 * page, which is why this returns a list.
 */
export async function attachmentsFromFile(
  file: File,
  id: string,
  remainingSlots = MAX_ASSISTANT_ATTACHMENTS
): Promise<AssistantAttachmentPreview[]> {
  const sourceLimit =
    file.type === 'application/pdf'
      ? MAX_PDF_SOURCE_BYTES
      : MAX_REFERENCE_IMAGE_BYTES;
  if (file.size > sourceLimit)
    throw new AttachmentError(
      `${file.name} exceeds the ${sourceLimit / (1024 * 1024)} MB drawing source limit.`
    );
  if (remainingSlots <= 0) {
    throw new AttachmentError(
      `A request carries at most ${MAX_ASSISTANT_ATTACHMENTS} drawings.`
    );
  }
  if (file.type === 'application/pdf') {
    try {
      return await fromPdfFile(file, id, remainingSlots);
    } catch (error) {
      await discardSharedPdfWorker();
      throw error;
    }
  }
  if (file.type.startsWith('image/')) {
    return fromImageFile(file, id);
  }
  throw new AttachmentError(
    `${file.name || 'That file'} is not a drawing. Attach a PNG, JPEG, WebP, or PDF.`
  );
}

export function attachmentDataUrl(
  attachment: AssistantAttachmentPreview
): string {
  return `data:${attachment.mediaType};base64,${attachment.dataBase64}`;
}
