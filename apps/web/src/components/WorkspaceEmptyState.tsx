import type { ReactNode } from 'react';
import { LoaderCircle, Upload } from 'lucide-react';
import { cadImportTitle } from '../lib/appleTouch';
import type { IncomingJob } from '../lib/importProgress';
import { labelWithKey } from '../lib/keymap';
import { platformShortcutLabel } from '../lib/platformShortcut';

interface WorkspaceEmptyStateProps {
  /** The rail's own glyphs, so each button reads as the tool it starts. */
  boxIcon: ReactNode;
  sketchIcon: ReactNode;
  /** The live chords, as the user has them bound. */
  boxKey?: string | undefined;
  sketchKey?: string | undefined;
  onBox(): void;
  onSketch(): void;
  onImport(): void;
  /**
   * A file already on its way in (lib/importProgress incomingJob). The
   * invitation then gives way to a note that the stage is waiting for it:
   * offering Box, Sketch and Import while the first import runs asks for a
   * first step the user has already taken.
   */
  incoming?: IncomingJob | null | undefined;
}

/**
 * The stage's invitation while a project holds nothing (see
 * lib/workspaceEmptyState for when): one line and the three ways to begin,
 * each running the command the rail, the key and the File menu already run.
 *
 * Only the buttons take the pointer. The section around them is a layout
 * box over the viewport and passes every press, drag and wheel through, so
 * the empty stage still orbits and zooms under it.
 *
 * Their names say "Start…" rather than repeat the rail's "Box (B)" and
 * "Sketch (S)": two controls on one screen answering to the same name is
 * what a screen reader's button list, and a test's locator, cannot tell
 * apart.
 *
 * While a file is coming in, the stage says which and that the model lands
 * here, and nothing more: the progress, the clock and Cancel stay on the
 * activity pill below, the one notice about the run. That is also why this
 * is not a live region; the pill already speaks for the run.
 */
export function WorkspaceEmptyState({
  boxIcon,
  sketchIcon,
  boxKey,
  sketchKey,
  onBox,
  onSketch,
  onImport,
  incoming
}: WorkspaceEmptyStateProps) {
  if (incoming) {
    return (
      <section
        className="stage-empty is-incoming"
        aria-label={`${incoming.verb} ${incoming.fileName}`}
      >
        <p className="stage-empty-line">
          <LoaderCircle
            size={14}
            className="spin stage-empty-spinner"
            aria-hidden="true"
          />
          {incoming.verb}{' '}
          <strong className="stage-empty-file">{incoming.fileName}</strong>
        </p>
        <p className="stage-empty-note">It appears here once it’s built.</p>
      </section>
    );
  }
  const key = (chord: string | undefined) =>
    chord ? platformShortcutLabel(chord) : undefined;
  return (
    <section className="stage-empty" aria-label="Start modeling">
      <p className="stage-empty-line">
        Nothing here yet
        <span className="stage-empty-wide">
          {' '}
          — start with a shape, a sketch or a file.
        </span>
      </p>
      <div className="stage-empty-actions">
        <button
          type="button"
          className="stage-empty-action"
          aria-label="Start with a box"
          title={labelWithKey('Box', boxKey)}
          onClick={onBox}
        >
          {boxIcon}
          <span>Box</span>
          {boxKey && (
            <kbd className="stage-empty-key" aria-hidden="true">
              {key(boxKey)}
            </kbd>
          )}
        </button>
        <button
          type="button"
          className="stage-empty-action"
          aria-label="Start a sketch"
          title={labelWithKey('Sketch', sketchKey)}
          onClick={onSketch}
        >
          {sketchIcon}
          <span>Sketch</span>
          {sketchKey && (
            <kbd className="stage-empty-key" aria-hidden="true">
              {key(sketchKey)}
            </kbd>
          )}
        </button>
        <button
          type="button"
          className="stage-empty-action"
          aria-label="Import CAD files to start from"
          title={cadImportTitle({ shaprPair: false })}
          onClick={onImport}
        >
          <Upload size={16} aria-hidden="true" />
          <span>
            Import<span className="stage-empty-wide"> CAD files</span>
          </span>
        </button>
      </div>
    </section>
  );
}
