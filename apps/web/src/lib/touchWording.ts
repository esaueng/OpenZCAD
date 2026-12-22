/**
 * A pointer instruction worded for a finger (U12): "click" becomes "tap",
 * keeping its case and its ending ("Click" → "Tap", "clicking" → "tapping",
 * "double-click" → "double-tap"). The compact workspace words its prompts
 * this way; the regular workspace keeps the text it was given.
 */
export function tapWording(text: string): string {
  return text.replace(
    /\b([Cc])lick(s|ed|ing)?\b/g,
    (_match, initial: string, ending: string | undefined) =>
      `${initial === 'C' ? 'T' : 't'}ap${
        ending === 'ed' ? 'ped' : ending === 'ing' ? 'ping' : (ending ?? '')
      }`
  );
}

/** A key named on its own: the start of what it does, or a chord with it. */
const KEY =
  '(?:Enter|Return|Esc|Escape|Tab|Space|Del|Delete|Shift|Ctrl|Cmd|Alt|Option|⌘|⇧|⌥)';
/** "Enter keeps", "Shift+Click totals edges", "Press Esc to cancel". */
const KEY_CLAUSE = new RegExp(
  `(?:^|\\s)(?:(?:[Pp]ress|or)\\s+)?${KEY}(?:\\s?\\+\\s?\\S+)?\\s+(?:to\\s+)?(?:\\w+s\\b|apply|cancel|finish|close|clear)|^\\S+ exits\\.?$`
);
/** "(Esc)", "(Ctrl+S)" after the thing the key does. */
const KEY_IN_BRACKETS = new RegExp(
  `\\s*\\((?:${KEY}(?:\\s?\\+\\s?\\S+?)?)\\)`,
  'g'
);

/**
 * A line of the workspace's status or guidance for a device with no keys and
 * no mouse: taps for clicks, and the parts that only name a key left out
 * ("Pick a face · Esc cancels" is "Pick a face"). A line that is nothing
 * but keys says what they do instead ("Enter keeps the reading" is "Keep
 * the reading"), so a step never goes blank.
 */
export function touchWording(text: string): string {
  if (text === '') return text;
  const parts = tapWording(text.replace(KEY_IN_BRACKETS, '')).split(' · ');
  const kept = parts.filter((part) => !KEY_CLAUSE.test(part));
  if (kept.length === 0) {
    return parts[0]!.replace(
      new RegExp(`^${KEY}\\s+(\\w)(\\w*?)s\\b`),
      (_match, first: string, rest: string) => `${first.toUpperCase()}${rest}`
    );
  }
  let line = kept.join(' · ');
  // The clause that led may be the one that went.
  if (kept[0] !== parts[0])
    line = `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
  return text.endsWith('.') && !/[.!?…]$/.test(line) ? `${line}.` : line;
}
