/** What a search found, as `revealSetting` looks for it on the page. */
export interface SettingToReveal {
  /** The closed group (`MoreGroups`) it sits in. */
  fold?: string | null;
  /** The setting's, or the remappable command's, own name. */
  title?: string | null;
  /** The search itself, for the first row whose words hold it. */
  words?: string;
}

const ROWS = '.setting-row, [data-keymap-command]';
const FOUND = 'found';

function rowNamed(content: HTMLElement, title: string) {
  return [
    ...content.querySelectorAll<HTMLElement>(
      '.setting-title, [data-keymap-command] dt > strong'
    )
  ]
    .find((element) => element.textContent?.trim() === title)
    ?.closest<HTMLElement>(ROWS);
}

function rowSaying(content: HTMLElement, words: string) {
  const wanted = words.trim().toLowerCase();
  if (!wanted) return undefined;
  return [...content.querySelectorAll<HTMLElement>(ROWS)].find(
    (row) =>
      row.textContent?.toLowerCase().includes(wanted) &&
      // A closed group is opened by its own words, never by a guess here.
      !row.closest('details.settings-more:not([open])')
  );
}

/** Takes the mark off the row the last search found. */
export function clearFoundSetting(content: HTMLElement | null) {
  for (const row of content?.querySelectorAll<HTMLElement>('[data-found]') ??
    [])
    delete row.dataset[FOUND];
}

/** Puts focus on the found row's first control, for Enter in the search. */
export function focusFoundSetting(content: HTMLElement | null) {
  content
    ?.querySelector<HTMLElement>(
      '[data-found] :is(.setting-control, .keymap-actions) :is(input, select, button, a, textarea):not(:disabled)'
    )
    ?.focus();
}

/**
 * Brings a found setting into view and marks it (`data-found`): opens the
 * closed group named `fold`, and any group around the row, then scrolls to
 * the row named `title`, or else the first that says `words`, or else the
 * group. With none of them on the page, the page starts at its top, so a
 * search never leaves a section scrolled to wherever the last one ended.
 */
export function revealSetting(
  content: HTMLElement | null,
  { fold = null, title = null, words = '' }: SettingToReveal,
  scroll = true
): HTMLElement | null {
  if (!content) return null;
  clearFoundSetting(content);
  const group = fold
    ? [
        ...content.querySelectorAll<HTMLDetailsElement>('details.settings-more')
      ].find((element) => element.dataset.fold === fold)
    : undefined;
  if (group) group.open = true;
  const row =
    (title ? rowNamed(content, title) : undefined) ??
    rowSaying(group ?? content, words);
  for (
    let around = row?.parentElement?.closest('details');
    around;
    around = around.parentElement?.closest('details')
  ) {
    around.open = true;
  }
  if (row) row.dataset[FOUND] = '';
  if (scroll) {
    const target = row ?? group;
    if (target) target.scrollIntoView?.({ block: 'center' });
    else content.scrollTop = 0;
  }
  return row ?? null;
}
