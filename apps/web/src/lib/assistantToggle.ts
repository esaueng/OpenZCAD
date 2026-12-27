/**
 * Whether the command bar stands open after Ctrl+J. It is the assistant's
 * composer, so showing the assistant opens it, and hiding the assistant puts
 * an empty one away: its field kept the focus, and the next shortcut was
 * typed there instead of run. Words in it keep it, since closing drops them.
 */
export function commandBarOpenAfterToggle(assistantShown: boolean): boolean {
  return (
    assistantShown ||
    Boolean(
      document.querySelector<HTMLInputElement>('.command-bar-input')?.value
    )
  );
}
