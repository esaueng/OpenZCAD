import type { HeldInPlaceCommand } from '../hooks/useInPlaceCommand';
import type { ToastAction } from './toasts';

/**
 * The notice for a command another tool took over from, and its way back: a
 * shortcut pressed by mistake is undone with the picks and values as they
 * were. The notice outlives a change of workspace, so its Undo asks again
 * whether the model can be edited there: View showed a running command and
 * a preview it could never commit.
 */
export function droppedCommandNotice(
  { title, picks }: Pick<HeldInPlaceCommand, 'title' | 'picks'>,
  host: {
    /** False, having said why, where the model cannot be edited now. */
    canEdit(action: string): boolean;
    sketching(): boolean;
    /** False once the model is not the one the command was started on. */
    resume(): boolean;
    refuse(message: string): void;
    /** The way back is no longer offered: what was kept for it can go. */
    gone?(): void;
  }
): [message: string, action: ToastAction] {
  return [
    `${title} canceled · ${picks > 1 ? `${picks} picks` : 'its values were'} dropped`,
    {
      label: 'Undo',
      run: () => {
        if (!host.canEdit(`go back to ${title}`)) return;
        if (host.sketching())
          host.refuse(`Finish the sketch before going back to ${title}.`);
        else if (!host.resume())
          host.refuse(
            `${title} can’t be brought back: the model has changed since.`
          );
      },
      ...(host.gone ? { gone: host.gone } : {})
    }
  ];
}
