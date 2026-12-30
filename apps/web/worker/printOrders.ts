import type { CloudflareEnv } from '@openzcad/cloudflare-adapters';
import {
  dimensionsFromSearch,
  exactModelPath,
  modelAtPath,
  validDimension
} from '../src/lib/publicModels';
import { readBoundedRequestBytes } from './requestBody';
import { HttpError } from './validation';

/**
 * Handing a library part to Esau Labs, who print and ship it
 * (docs/print-orders.md). Their Worker keeps the STEP file, works out the
 * price and answers with its order page. Only the hosted Workers have the
 * binding.
 */
export interface PrintOrderEnv extends Pick<
  CloudflareEnv,
  'PUBLIC_APP_ORIGIN'
> {
  ESAULABS?: unknown;
}

/** `ZcadParts` in esaulabs' src/worker.ts, which checks all of this again. */
interface PrintShop {
  createPart(part: {
    name: string;
    link: string;
    fileName: string;
    file: Uint8Array;
  }): Promise<{ ok: true; path: string } | { ok: false; reason: string }>;
}

const SHOP_ORIGIN = 'https://esaulabs.com';
const ORDER_PAGE = /^\/print\/custom\?part=[\w-]{1,80}$/;
/** The largest file `createPart` takes. */
export const MAX_PRINT_FILE_BYTES = 4 * 1024 * 1024;
const STEP_HEADER = 'ISO-10303-21';

const tooLarge = (): never => {
  throw new HttpError(
    413,
    'This part’s file is too large to order here. Download the STEP file and ask Esau Labs for a quote.'
  );
};

/** `POST /api/print-orders?model=<library path>`, with the STEP file as its body. */
export async function createPrintOrder(
  request: Request,
  env: PrintOrderEnv
): Promise<{ url: string }> {
  const shop = env.ESAULABS as PrintShop | undefined;
  if (!shop) throw new HttpError(503, 'Print orders are not available here.');

  const { searchParams, origin } = new URL(request.url);
  const [path = '', search = ''] = (searchParams.get('model') ?? '').split('?');
  const model = modelAtPath(path);
  // Printables have their own pages in the shop, and an assembly is several parts.
  if (
    !model ||
    model.category === 'Printables' ||
    model.category === 'Assemblies'
  )
    throw new HttpError(400, 'This model can’t be ordered as a print.');
  // A page from another version may know this part by other dimensions; filling
  // those in here would describe a different part from the file it sends.
  const sent = [...new URLSearchParams(search).keys()].sort().join();
  if (
    sent !==
    model.fields
      .map((f) => f.key)
      .sort()
      .join()
  )
    throw new HttpError(
      400,
      'This part has changed. Reload the page and try again.'
    );
  const values = dimensionsFromSearch(model, search);
  if (model.fields.some((f) => !validDimension(f, values[f.key] ?? '')))
    throw new HttpError(400, 'Check the dimensions and try again.');

  if (Number(request.headers.get('content-length')) > MAX_PRINT_FILE_BYTES)
    tooLarge();
  const file = await readBoundedRequestBytes(
    request,
    MAX_PRINT_FILE_BYTES,
    tooLarge
  );
  if (
    new TextDecoder().decode(file.subarray(0, STEP_HEADER.length)) !==
    STEP_HEADER
  )
    throw new HttpError(400, 'Send the part as a STEP file.');

  const link =
    (env.PUBLIC_APP_ORIGIN?.trim() || origin) + exactModelPath(model, values);
  let made: Awaited<ReturnType<PrintShop['createPart']>>;
  try {
    made = await shop.createPart({
      name: model.name,
      link,
      fileName: model.slug + '.step',
      file
    });
  } catch (error) {
    console.error('print order: Esau Labs did not answer', error);
    throw new HttpError(503, 'Esau Labs is not available. Try again later.');
  }
  if (!made.ok) {
    if (made.reason === 'busy')
      throw new HttpError(429, 'Esau Labs is busy. Try again in a minute.');
    console.error('print order: refused as ' + made.reason);
    throw new HttpError(503, 'Esau Labs could not take this part. Try again.');
  }
  if (!ORDER_PAGE.test(made.path)) {
    console.error('print order: unexpected order page');
    throw new HttpError(503, 'Esau Labs is not available. Try again later.');
  }
  return { url: SHOP_ORIGIN + made.path };
}
