import { Redo2, Undo2 } from 'lucide-react';
import { useKeymap } from '../lib/keymap';
import { Tooltip } from './Tooltip';

export interface HistoryStepButtonsProps {
  canUndo: boolean;
  canRedo: boolean;
  /**
   * Why a spent step is spent, where that is more than an empty stack: the
   * next entry belongs to another workspace (#2114), older steps were
   * dropped to keep the history within its limits, or the mode changes
   * nothing.
   */
  undoNote?: string | null;
  redoNote?: string | null;
  onUndo(): void;
  onRedo(): void;
}

/**
 * Undo and Redo, the first two buttons of every mode's bar (U13 decision 1:
 * always on screen): Build's viewer bar, the bar View, Tweak and Assemble
 * share, and Draw's sheet bar. The host passes its own button class.
 *
 * Greyed by aria, not `disabled`: a disabled button cannot take the
 * keyboard, so the arrow keys skipped it and its reason was never read out,
 * and Undo dropped the focus the moment the last step was undone under it.
 * The press is refused here instead.
 */
export function HistoryStepButtons({
  canUndo,
  canRedo,
  undoNote,
  redoNote,
  onUndo,
  onRedo,
  className,
  size = 16
}: HistoryStepButtonsProps & { className: string; size?: number }) {
  const keymap = useKeymap();
  return (
    <>
      <Tooltip
        label="Undo"
        shortcut={keymap.label('edit-undo')}
        {...(!canUndo ? { description: undoNote ?? 'Nothing to undo' } : {})}
      >
        <button
          type="button"
          className={className}
          onClick={() => {
            if (canUndo) onUndo();
          }}
          aria-label="Undo"
          aria-disabled={!canUndo}
        >
          <Undo2 size={size} aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip
        label="Redo"
        shortcut={keymap.label('edit-redo')}
        {...(!canRedo ? { description: redoNote ?? 'Nothing to redo' } : {})}
      >
        <button
          type="button"
          className={className}
          onClick={() => {
            if (canRedo) onRedo();
          }}
          aria-label="Redo"
          aria-disabled={!canRedo}
        >
          <Redo2 size={size} aria-hidden="true" />
        </button>
      </Tooltip>
    </>
  );
}
