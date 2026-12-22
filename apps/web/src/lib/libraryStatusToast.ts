import { noticeName } from './noticeName';
import type { StatusEntry } from './statusLifetime';

/** What the app said last in a toast, for telling a repeat from news. */
export interface RaisedNotice {
  message: string;
  at: number;
  repeatsStatusAt?: number;
}

/**
 * The library's answer to a status text: the toast to raise for it, or null
 * when a toast already said it. The page has no status bar, so a result that
 * reached the status alone was never seen.
 */
export function libraryStatusToast(
  text: string,
  entry: Pick<StatusEntry, 'at' | 'tone'>,
  last: RaisedNotice | null,
  /** Names the text may hold, shortened in the toast (not in the log). */
  names: Iterable<string>
): { message: string; tone?: 'warning' } | null {
  if (
    last &&
    (last.repeatsStatusAt === entry.at ||
      (last.message === text && last.at >= entry.at))
  )
    return null;
  const failed =
    entry.tone === undefined
      ? /could not|couldn[’']t|fail|error|invalid|unable|denied|not supported/i.test(
          text
        )
      : entry.tone === 'warning';
  let message = text;
  for (const name of new Set(names)) {
    const short = noticeName(name);
    if (short !== name) message = message.replaceAll(name, short);
  }
  return { message, ...(failed ? { tone: 'warning' } : {}) };
}
