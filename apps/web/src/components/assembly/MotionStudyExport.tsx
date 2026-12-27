import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Download } from 'lucide-react';
import type { AssemblyMotionStudy, AssemblySet } from '@openzcad/shared';
import type { ViewportImageSource } from '../viewer/viewportImage';
import type {
  AnimationFormat,
  AnimationSize
} from '../../lib/motionExport/animationExport';
import { saveFile } from '../../lib/saveFile';

import type * as ExportModule from '../../lib/motionExport/animationExport';

export interface MotionStudyExportTarget {
  projectName: string;
  source: RefObject<ViewportImageSource | null>;
}

export function MotionStudyExport(props: {
  assembly: AssemblySet;
  study: AssemblyMotionStudy;
  target: MotionStudyExportTarget;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="motion-icon-button"
        aria-label="Export animation"
        title="Export animation"
        onClick={() => setOpen(true)}
      >
        <Download size={14} aria-hidden="true" />
      </button>
      {open && <MotionExportDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function MotionExportDialog({
  assembly,
  study,
  target,
  close
}: {
  assembly: AssemblySet;
  study: AssemblyMotionStudy;
  target: MotionStudyExportTarget;
  close(): void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const [encoder, setEncoder] = useState<typeof ExportModule | null>(null);
  const [formats, setFormats] = useState<AnimationFormat[]>([]);
  const [format, setFormat] = useState<AnimationFormat>('gif');
  const [size, setSize] = useState<AnimationSize>('720');
  const [fps, setFps] = useState(15);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    let active = true;
    import('../../lib/motionExport/animationExport')
      .then((module) => {
        if (!active) return;
        const supported = module.animationFormats();
        setFormats(supported);
        setFormat(supported[0] ?? 'gif');
        setEncoder(module);
      })
      .catch(() => {
        if (active) setError('The animation exporter could not load.');
      });
    return () => {
      active = false;
      element?.close();
      controller.current?.abort();
    };
  }, []);

  const unavailable = encoder && !formats.length;

  function cancel() {
    controller.current?.abort();
    close();
  }

  async function start() {
    if (!encoder || controller.current) return;
    const source = target.source.current;
    if (!source) {
      setError('The assembly viewport is unavailable.');
      return;
    }
    const run = new AbortController();
    controller.current = run;
    setError(null);
    setProgress({ done: 0, total: 1 });
    try {
      const file = await encoder.encodeStudy(
        assembly,
        study,
        source,
        { format, size, fps },
        run.signal,
        (done, total) => setProgress({ done, total })
      );
      run.signal.throwIfAborted();
      // Dismissing an iPad's share sheet leaves the dialog up, its choices
      // as they were: nothing was saved, and Export offers it again.
      const saved = await saveFile(
        encoder.animationFileName(target.projectName, study.name, format),
        file
      );
      if (saved !== 'cancelled') close();
      else setProgress(null);
    } catch (cause) {
      if (!run.signal.aborted) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'The animation could not be exported.'
        );
        setProgress(null);
      }
    } finally {
      controller.current = null;
    }
  }

  return (
    <dialog
      ref={dialog}
      className="save-revision-dialog motion-export-dialog oz-dialog"
      aria-labelledby={title}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <h2 id={title}>Export {study.name}</h2>
      <p>One forward pass · {study.durationS} s</p>
      {unavailable && (
        <p role="alert">
          This browser cannot export “{study.name}” as WebM or GIF.
        </p>
      )}
      {!encoder && !error && <p role="status">Loading animation exporter…</p>}
      {encoder && !unavailable && (
        <fieldset
          className="motion-export-options"
          disabled={progress !== null}
        >
          <label>
            Format
            <select
              value={format}
              onChange={(event) =>
                setFormat(event.target.value as AnimationFormat)
              }
            >
              {formats.includes('webm') && (
                <option value="webm">WebM video</option>
              )}
              {formats.includes('gif') && (
                <option value="gif">Animated GIF</option>
              )}
            </select>
          </label>
          <label>
            Frame rate
            <select
              value={fps}
              onChange={(event) => setFps(Number(event.target.value))}
            >
              {[10, 15, 24, 30].map((rate) => (
                <option key={rate} value={rate}>
                  {rate} fps
                </option>
              ))}
            </select>
          </label>
          <label>
            Size
            <select
              value={size}
              onChange={(event) => setSize(event.target.value as AnimationSize)}
            >
              <option value="viewport">Viewport</option>
              <option value="720">720p</option>
              <option value="1080">1080p</option>
            </select>
          </label>
        </fieldset>
      )}
      {encoder && !unavailable && format === 'webm' && (
        <p>
          WebM timing depends on browser recording speed. Use GIF for exact
          frame timing.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {progress && (
        <label className="motion-export-progress">
          Frames exported {progress.done} / {progress.total}
          <progress value={progress.done} max={progress.total} />
        </label>
      )}
      <div className="oz-dialog-footer">
        <button className="secondary" type="button" onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary"
          type="button"
          disabled={!encoder || !!unavailable || progress !== null}
          onClick={() => void start()}
        >
          Download
        </button>
      </div>
    </dialog>
  );
}
