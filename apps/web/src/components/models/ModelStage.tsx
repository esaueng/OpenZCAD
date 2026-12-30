import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { ModelScene, type ModelView } from './modelScene';

/** A cube with its far edges dashed, as a drawing shows them. */
function HiddenLinesIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7zM3.5 7l8.5 5 8.5-5M12 12v9.5" />
      <path strokeDasharray="1.6 3" d="M12 12V2.5M12 12l-8.5 5M12 12l8.5 5" />
    </svg>
  );
}

/**
 * The live 3D view of a library model. `still` holds its place until the
 * first solid has faded in over it, and stays on top while `showStill` is set.
 */
export default function ModelStage({
  view,
  fitKey,
  reverse = false,
  still,
  showStill = false,
  status,
  busy,
  unmatched,
  size,
  children
}: {
  view: ModelView | null;
  /** A new key frames the model again: another part of it is shown. */
  fitKey: string;
  reverse?: boolean;
  still?: { src: string; alt: string } | undefined;
  showStill?: boolean;
  /** Said on the stage before there is a model, or when it needs a change. */
  status: string | null;
  /** The solid drawn is behind the settings. */
  busy: boolean;
  /** The solid drawn is not what the settings ask for, and will not be. */
  unmatched: boolean;
  size?: string | null;
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ModelScene | null>(null);
  const fitted = useRef(fitKey);
  const [drawn, setDrawn] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [hiddenLines, setHiddenLines] = useState(false);

  useEffect(() => {
    if (!canvas.current) return;
    try {
      scene.current = new ModelScene(canvas.current, reverse, () =>
        setDrawn(true)
      );
    } catch {
      setUnavailable(true);
      return;
    }
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, [reverse]);

  useEffect(() => {
    scene.current?.showHiddenLines(hiddenLines);
  }, [hiddenLines, reverse]);

  useEffect(() => {
    if (!view) return;
    scene.current?.show(view, fitted.current !== fitKey);
    fitted.current = fitKey;
  }, [view, fitKey, reverse]);

  const live = drawn && !unavailable;
  const covered = showStill || !live;
  const note = unavailable
    ? '3D view unavailable. You can still download the model.'
    : status;
  return (
    <div
      className={
        'model-stage live-stage' +
        (live ? ' is-live' : '') +
        (showStill ? ' shows-still' : '') +
        (unmatched ? ' is-unmatched' : '')
      }
      aria-busy={busy}
    >
      <canvas
        ref={canvas}
        tabIndex={covered ? -1 : 0}
        aria-hidden={covered}
        aria-label="3D model. Drag or use arrow keys to rotate. Scroll or pinch to zoom."
        onKeyDown={(e) => {
          const turns: Record<string, [number, number]> = {
            ArrowLeft: [0.15, 0],
            ArrowRight: [-0.15, 0],
            ArrowUp: [0, 0.15],
            ArrowDown: [0, -0.15]
          };
          const turn = turns[e.key];
          if (turn) scene.current?.turn(...turn);
          else if (e.key === 'Home') scene.current?.reset();
          else return;
          e.preventDefault();
        }}
      />
      {still && <img src={still.src} alt={still.alt} decoding="sync" />}
      {note ? (
        <span
          // Most models are up before a word about loading could be read.
          className={'stage-note' + (view || unmatched ? '' : ' is-late')}
          role={unavailable ? 'status' : undefined}
        >
          {note}
        </span>
      ) : (
        busy && <span className="stage-note is-late">Updating…</span>
      )}
      {!covered && (
        <div className="stage-tools">
          <button
            type="button"
            aria-label="Hidden lines"
            aria-pressed={hiddenLines}
            title="Show the edges behind the model"
            onClick={() => setHiddenLines(!hiddenLines)}
          >
            <HiddenLinesIcon />
            <span>Hidden lines</span>
          </button>
          <button
            type="button"
            aria-label="Reset view"
            title="Reset view"
            onClick={() => scene.current?.reset()}
          >
            <RotateCcw size={17} />
          </button>
        </div>
      )}
      {size && !covered && <p className="stage-size">{size}</p>}
      {children}
    </div>
  );
}
