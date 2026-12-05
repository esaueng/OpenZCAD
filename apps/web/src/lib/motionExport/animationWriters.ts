import type { GifReply, GifRequest } from './gif.worker';

interface AnimationWriter {
  add(
    rgba: Uint8Array,
    frame: { delayCs: number; holdMs: number }
  ): Promise<void>;
  finish(): Promise<Blob>;
  dispose(): void;
}

export function frameScheduleYield(
  ms: number,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      window.clearTimeout(timer);
      reject(new DOMException('Animation export cancelled.', 'AbortError'));
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function gifWriter(
  width: number,
  height: number,
  loop: boolean,
  signal: AbortSignal
): AnimationWriter {
  let activeWorker: Worker | undefined;
  function send(
    request: GifRequest,
    transfer: Transferable[] = []
  ): Promise<GifReply> {
    signal.throwIfAborted();
    const worker = (activeWorker ??= new Worker(
      new URL('./gif.worker.ts', import.meta.url),
      { type: 'module' }
    ));
    return new Promise((resolve, reject) => {
      function cleanup() {
        signal.removeEventListener('abort', abort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
      }
      function abort() {
        cleanup();
        reject(new DOMException('Animation export cancelled.', 'AbortError'));
      }
      function fail(error: Error) {
        cleanup();
        reject(error);
      }
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = (event: MessageEvent<GifReply>) => {
        cleanup();
        if (event.data.kind === 'error') reject(new Error(event.data.message));
        else resolve(event.data);
      };
      worker.onerror = worker.onmessageerror = () =>
        fail(new Error('The GIF worker could not encode this animation.'));
      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        fail(
          error instanceof Error
            ? error
            : new Error('The GIF worker could not receive the frame.')
        );
      }
    });
  }
  let started = false;
  return {
    async add(rgba, frame) {
      if (!started) {
        await send({ kind: 'start', width, height, loop });
        started = true;
      }
      await send({ kind: 'frame', rgba, delayCs: frame.delayCs }, [
        rgba.buffer
      ]);
    },
    async finish() {
      const reply = await send({ kind: 'finish' });
      if (reply.kind !== 'done')
        throw new Error('The GIF worker returned no file.');
      return reply.blob;
    },
    dispose: () => activeWorker?.terminate()
  };
}

export function webmType(): string | undefined {
  if (
    typeof MediaRecorder !== 'function' ||
    typeof HTMLCanvasElement.prototype.captureStream !== 'function' ||
    typeof CanvasCaptureMediaStreamTrack === 'undefined' ||
    typeof CanvasCaptureMediaStreamTrack.prototype.requestFrame !== 'function'
  )
    return undefined;
  return ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'].find(
    (mime) => MediaRecorder.isTypeSupported(mime)
  );
}

export function webmWriter(
  width: number,
  height: number,
  signal: AbortSignal
): AnimationWriter {
  const mimeType = webmType();
  if (!mimeType)
    throw new Error(
      'This browser does not support WebM recording. Choose GIF.'
    );
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context)
    throw new Error('This browser could not create a recording canvas.');
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as
    CanvasCaptureMediaStreamTrack | undefined;
  const stopTracks = () => stream.getTracks().forEach((entry) => entry.stop());
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { mimeType });
    if (!track?.requestFrame)
      throw new Error(
        'This browser does not support manual recording frames. Choose GIF.'
      );
  } catch (error) {
    stopTracks();
    throw error;
  }
  const chunks: Blob[] = [];
  let failure: Error | undefined;
  let nextFrameAt = 0;
  recorder.ondataavailable = ({ data }) => {
    if (data.size) chunks.push(data);
  };
  recorder.onerror = () => {
    failure = new Error(
      'The browser could not finish recording WebM. Try GIF.'
    );
  };
  return {
    async add(rgba, frame) {
      if (nextFrameAt > 0)
        await frameScheduleYield(
          Math.max(0, nextFrameAt - performance.now()),
          signal
        );
      if (document.hidden)
        throw new Error(
          'Keep this tab visible while recording WebM, or choose GIF.'
        );
      if (failure) throw failure;
      if (recorder.state === 'inactive') recorder.start();
      track.requestFrame();
      context.putImageData(
        new ImageData(new Uint8ClampedArray(rgba), width, height),
        0,
        0
      );
      // Render the next sample during this hold. A slow render can extend
      // it, but a fast render still leaves each frame its own paint.
      nextFrameAt = performance.now() + frame.holdMs;
    },
    async finish() {
      await frameScheduleYield(
        Math.max(0, nextFrameAt - performance.now()),
        signal
      );
      if (failure) throw failure;
      await new Promise<void>((resolve, reject) => {
        const abort = () =>
          reject(new DOMException('Animation export cancelled.', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        recorder.onstop = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        recorder.stop();
      });
      if (failure || !chunks.length)
        throw (
          failure ?? new Error('The browser recorded no WebM frames. Try GIF.')
        );
      return new Blob(chunks, { type: 'video/webm' });
    },
    dispose() {
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
      stopTracks();
    }
  };
}
