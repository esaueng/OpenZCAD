import type { Locator, Page } from '@playwright/test';
import {
  chooseCompactMode,
  preferCompact,
  waitForSheetToSettle
} from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * A short word under every tray icon (owner decision, 5 Dec 2026): in
 * Build, View, Draw, Tweak and Assemble, each tray button shows its word,
 * no two words run into each other and none is cut off, on a 390pt and a
 * 360pt-wide phone. The words are the ones the owner chose for View after
 * "Display mode" and "Standard views" ran together at 390pt.
 */
const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 }
] as const;

/** Each mode's tray, by its toolbar's name, and the words it must show. */
const MODES = [
  { mode: 'Build', tray: null, words: null },
  {
    mode: 'View',
    tray: 'View tools',
    words: ['Measure', 'Section', 'Display', 'Views', 'Parts']
  },
  {
    mode: 'Tweak',
    tray: 'Tweak tools',
    // Configs shows only for a document with configurations.
    words: ['Parameters', 'Export']
  },
  {
    mode: 'Assemble',
    tray: 'Assemble tools',
    words: ['Joints', 'Motion', 'Explode', 'Parts', 'Player']
  },
  {
    mode: 'Draw',
    tray: 'Draw tools',
    words: ['Annotate', 'Views', 'Sheets', 'Properties', 'Export']
  }
] as const;

test.use({ hasTouch: true, isMobile: true });

/** The tray at peek for `mode`: Build's group, or the mode's toolbar. */
function tray(page: Page, name: string | null): Locator {
  const sheet = page.locator('.compact-sheet');
  return name
    ? sheet.getByRole('toolbar', { name })
    : sheet.getByRole('group', { name: 'Build tray' });
}

interface CaptionReport {
  /** Each tray button's accessible name and the word it shows. */
  buttons: {
    name: string;
    word: string | null;
    width: number;
    height: number;
  }[];
  /** Pairs of words whose boxes overlap. */
  overlaps: string[];
  /** Words cut off by their box, the sheet or the screen's edge. */
  clipped: string[];
  /** Words read out on their own (not hidden from assistive tech). */
  announced: string[];
}

function captions(root: Locator): Promise<CaptionReport> {
  return root.evaluate((element) => {
    const buttons = [
      ...element.querySelectorAll<HTMLElement>('.compact-tray-button')
    ];
    const words = [
      ...element.querySelectorAll<HTMLElement>(
        '.compact-tray-caption, .compact-tray-label'
      )
    ];
    const sheet = element.closest('.compact-sheet')!.getBoundingClientRect();
    const shown = (word: HTMLElement) => {
      const box = word.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        getComputedStyle(word).visibility !== 'hidden'
      );
    };
    const report: {
      buttons: CaptionReport['buttons'];
      overlaps: string[];
      clipped: string[];
      announced: string[];
    } = { buttons: [], overlaps: [], clipped: [], announced: [] };
    for (const button of buttons) {
      const word = button.querySelector<HTMLElement>(
        '.compact-tray-caption, .compact-tray-label'
      );
      const box = button.getBoundingClientRect();
      report.buttons.push({
        name: button.getAttribute('aria-label') ?? '',
        word: word && shown(word) ? (word.textContent ?? '').trim() : null,
        width: Math.round(box.width),
        height: Math.round(box.height)
      });
    }
    const boxes = words.filter(shown).map((word) => ({
      text: (word.textContent ?? '').trim(),
      box: word.getBoundingClientRect(),
      word
    }));
    for (let i = 0; i < boxes.length; i += 1) {
      const { text, box, word } = boxes[i]!;
      if (
        word.scrollWidth > word.clientWidth ||
        box.left < 0 ||
        box.right > window.innerWidth ||
        // Cut off by the sheet's foot at peek.
        box.bottom > sheet.bottom ||
        box.top < sheet.top
      ) {
        report.clipped.push(text);
      }
      if (!word.closest('[aria-hidden="true"]')) report.announced.push(text);
      for (let j = i + 1; j < boxes.length; j += 1) {
        const other = boxes[j]!;
        const apart =
          box.right <= other.box.left ||
          other.box.right <= box.left ||
          box.bottom <= other.box.top ||
          other.box.bottom <= box.top;
        if (!apart) report.overlaps.push(`${text} × ${other.text}`);
      }
    }
    return report;
  });
}

for (const size of SIZES) {
  test(
    `shows a short word under every tray icon at ${size.width}×${size.height}`,
    size.width === 390 ? { tag: '@ci-smoke' } : {},
    async ({ page }) => {
      await stubApi(page);
      await preferCompact(page);
      await page.setViewportSize(size);
      await page.goto('/');
      await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toBeVisible({ timeout: 60_000 });
      const shots = process.env.TRAY_LABEL_SHOTS;
      for (const { mode, tray: name, words } of MODES) {
        // The demo opens in Assemble; each mode is chosen from the menu.
        await chooseCompactMode(page, mode, { tap: true });
        const root = tray(page, name);
        await expect(root).toBeVisible({ timeout: 60_000 });
        if (mode === 'Draw') {
          // The demo has no sheet yet: the tray offers New sheet alone.
          const newSheet = root.getByRole('button', { name: 'New sheet' });
          if (await newSheet.isVisible()) await newSheet.tap();
          await expect(
            root.getByRole('button', { name: 'Annotate', exact: true })
          ).toBeVisible();
        }
        await waitForSheetToSettle(page);
        if (shots) {
          await page.screenshot({
            path: `${shots}/${mode.toLowerCase()}-${size.width}.png`
          });
        }
        const report = await captions(root);
        const shown = report.buttons.map((button) => button.word);
        // Every tray button carries its word, one or two short words.
        for (const button of report.buttons) {
          expect(button.word, `${mode}: ${button.name}`).toBeTruthy();
          expect(
            button.word!.split(/\s+/).length,
            `${mode}: ${button.word}`
          ).toBeLessThanOrEqual(2);
          // The 44pt target is kept.
          expect(
            button.width,
            `${mode}: ${button.name}`
          ).toBeGreaterThanOrEqual(44);
          expect(
            button.height,
            `${mode}: ${button.name}`
          ).toBeGreaterThanOrEqual(44);
        }
        if (words) expect(shown).toEqual(words);
        else expect(shown.length).toBeGreaterThan(1);
        expect(report.overlaps, `${mode}: words that overlap`).toEqual([]);
        expect(report.clipped, `${mode}: words cut off`).toEqual([]);
        // The full name is the button's; the word is not read twice.
        expect(report.announced, `${mode}: words read out`).toEqual([]);
      }
    }
  );
}
