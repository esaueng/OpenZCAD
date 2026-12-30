import { assertCloudFunctionsEnabledOnDevice } from './cloudMode';
import { DEPLOYMENT_REALM } from './deploymentRealm';
import { desktopFetch, isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';
import {
  exactModelPath,
  type ModelValues,
  type PublicModel
} from './publicModels';

/**
 * Whether this page can send a part to Esau Labs to print: the hosted web app
 * can (docs/print-orders.md). Self-hosted copies have no shop behind them, and
 * the apps leave buying to the browser.
 */
export const printOrdersOpen =
  DEPLOYMENT_REALM !== null && !isDesktopApp() && !isIosShell();

/** Sends the part's STEP file to Esau Labs and returns the page to order it on. */
export async function sendPrintOrder(
  model: PublicModel,
  values: ModelValues,
  step: string,
  signal: AbortSignal
): Promise<string> {
  const path =
    '/api/print-orders?model=' +
    encodeURIComponent(exactModelPath(model, values));
  // Again here: another tab can turn them off while the part is exported.
  assertCloudFunctionsEnabledOnDevice();
  const response = await desktopFetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: step,
    signal
  });
  const answer = (await response.json().catch(() => null)) as {
    url?: unknown;
    error?: unknown;
  } | null;
  if (response.ok && typeof answer?.url === 'string') return answer.url;
  throw new Error(
    typeof answer?.error === 'string'
      ? answer.error
      : 'Esau Labs could not be reached. Try again.'
  );
}
