/**
 * What the user asked for, told apart from what runs on its own (re-check of
 * #2546). App's `executeCommand` and `executeTransaction` say a refused
 * command as a refusal (StatusEntry.refusal: it stays, with Why?) only when
 * they are told the user asked for it; a background or automatic run (a
 * first import's rename, a configuration refresh) leaves its failure an
 * ordinary status. These are the asking forms App's `requestCommand` and
 * `requestTransaction` are.
 */
export type CommandExecutor<Command, Derived, Permission> = (
  command: Command,
  derived: Derived | undefined,
  permission: Permission | undefined,
  asked: boolean
) => boolean;

export type TransactionExecutor<Command, Derived, Permission> = (
  label: string,
  commands: Command[],
  derived: Derived | undefined,
  permission: Permission | undefined,
  asked: boolean
) => boolean;

/** Runs `command` as the user's request. */
export function askedCommand<Command, Derived, Permission>(
  execute: CommandExecutor<Command, Derived, Permission>,
  command: Command,
  derived?: Derived,
  permission?: Permission
): boolean {
  return execute(command, derived, permission, true);
}

/** Runs the transaction as the user's request. */
export function askedTransaction<Command, Derived, Permission>(
  execute: TransactionExecutor<Command, Derived, Permission>,
  label: string,
  commands: Command[],
  derived?: Derived,
  permission?: Permission
): boolean {
  return execute(label, commands, derived, permission, true);
}
