import { GifEncoder } from './gifEncoder';

export type GifRequest =
  | { kind: 'start'; width: number; height: number; loop: boolean }
  | { kind: 'frame'; rgba: Uint8Array; delayCs: number }
  | { kind: 'finish' };

export type GifReply =
  | { kind: 'ready' }
  | { kind: 'done'; blob: Blob }
  | { kind: 'error'; message: string };

let encoder: GifEncoder | undefined;

self.onmessage = (event: MessageEvent<GifRequest>) => {
  const request = event.data;
  try {
    if (request.kind === 'start') {
      encoder = new GifEncoder(request.width, request.height, request.loop);
    } else if (!encoder) {
      throw new Error('The GIF encoder was not started.');
    } else if (request.kind === 'frame') {
      encoder.addFrame(request.rgba, request.delayCs);
    } else {
      self.postMessage({
        kind: 'done',
        blob: encoder.finish()
      } satisfies GifReply);
      encoder = undefined;
      return;
    }
    self.postMessage({ kind: 'ready' } satisfies GifReply);
  } catch (error) {
    self.postMessage({
      kind: 'error',
      message: error instanceof Error ? error.message : 'GIF encoding failed.'
    } satisfies GifReply);
  }
};
