import type { Locator, Page } from '@playwright/test';
import {
  chooseCompactMode,
  compactModeItem,
  compactModePill,
  preferCompact,
  waitForSheetToSettle
} from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * One row of chips at the foot (owner decisions, 5 Dec 2026): in Build,
 * View, Draw, Tweak and Assemble, each tray button is a chip with a short
 * word under its icon, the verbs sharing the row evenly; no two words run into
 * each other and none is cut off, on a 390pt and a 360pt-wide phone.
 * Outside Build the panel bar held Comments alone: Comments ends the
 * tray's row instead, opening and shutting its panel, and the bar goes, so
 * the foot is one row. The words are the ones the owner chose for View
 * after "Display mode" and "Standard views" ran together at 390pt.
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
    words: ['Measure', 'Section', 'Display', 'Views', 'Parts', 'Comments']
  },
  {
    mode: 'Tweak',
    tray: 'Tweak tools',
    // Config shows only for a document with configurations.
    words: ['Parameters', 'Export', 'Comments']
  },
  {
    mode: 'Assemble',
    tray: 'Assemble tools',
    words: ['Joints', 'Motion', 'Explode', 'Parts', 'Player', 'Comments']
  },
  {
    mode: 'Draw',
    tray: 'Draw tools',
    words: ['Annotate', 'Views', 'Sheets', 'Properties', 'Export', 'Comments']
  }
] as const;

/**
 * The most the foot may take from the screen, from the sheet's top at
 * peek to the screen's foot (no home indicator here): the 12px grip, a
 * 52px row of chips and its 8px foot. Build keeps its panel bar under it.
 */
const FOOT_MAX = 72;
const PANEL_BAR = 58;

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
  /**
   * Words cut off, each with the edge that cut it and by how much: an
   * ellipsis in its own box, its chip, the sheet or the screen.
   */
  clipped: string[];
  /** How far the row's verbs run past their room (they scroll if so). */
  rowOverflow: number;
  /** Words read out on their own (not hidden from assistive tech). */
  announced: string[];
  /** The widest gap between neighbouring chips, the rule left out. */
  widestGap: number;
  /** How far the first chip stands from the sheet's leading edge. */
  lead: number;
  /** From the sheet's top to the screen's foot. */
  foot: number;
  /** A panel bar is drawn under the sheet. */
  bar: boolean;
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
    const chips = buttons
      .map((button) => button.getBoundingClientRect())
      .sort((a, b) => a.left - b.left);
    // The mode's own chips, side by side; All tools and Comments stand at
    // the row's end.
    const own = buttons
      .filter(
        (button) => !button.matches('.compact-tray-all, .compact-tray-panel')
      )
      .map((button) => button.getBoundingClientRect())
      .sort((a, b) => a.left - b.left);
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
      rowOverflow: number;
      announced: string[];
      widestGap: number;
      lead: number;
      foot: number;
      bar: boolean;
    } = {
      buttons: [],
      overlaps: [],
      clipped: [],
      rowOverflow: Math.max(
        0,
        ...[
          ...element.querySelectorAll<HTMLElement>(
            '.compact-tray-tools, .compact-tray-verbs'
          )
        ].map((row) => row.scrollWidth - row.clientWidth)
      ),
      announced: [],
      widestGap: Math.max(
        0,
        ...own.slice(1).map((box, i) => box.left - own[i]!.right)
      ),
      lead: Math.round((chips[0]?.left ?? 0) - sheet.left),
      foot: Math.round(window.innerHeight - sheet.top),
      bar: document.querySelector('nav.compact-tabs') !== null
    };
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
    // What of each word is in view: a word in a scrolling row shows only
    // as far as the row's own edges.
    const boxes = words.filter(shown).map((word) => {
      const box = word.getBoundingClientRect();
      const row = word
        .closest('.compact-tray-tools, .compact-tray-verbs')
        ?.getBoundingClientRect();
      const left = row ? Math.max(box.left, row.left) : box.left;
      const right = row ? Math.min(box.right, row.right) : box.right;
      return {
        text: (word.textContent ?? '').trim(),
        box,
        seen: {
          left,
          right: Math.max(left, right),
          top: box.top,
          bottom: box.bottom
        },
        word
      };
    });
    for (let i = 0; i < boxes.length; i += 1) {
      const { text, box, seen, word } = boxes[i]!;
      // Half a pixel of slack on box edges, so a font's sub-pixel metrics
      // never decide it; an ellipsis is the box's own scroll width.
      const chip = word.closest('button')!.getBoundingClientRect();
      const past = (amount: number, edge: string) => {
        if (amount > 0.5) {
          report.clipped.push(`${text}: ${edge} by ${amount.toFixed(1)}px`);
        }
      };
      past(word.scrollWidth - word.clientWidth, 'its own box (ellipsis)');
      past(chip.left - box.left, "its chip's leading edge");
      past(box.right - chip.right, "its chip's trailing edge");
      past(sheet.top - box.top, "the sheet's top");
      past(box.bottom - sheet.bottom, "the sheet's foot");
      past(-box.left, "the screen's leading edge");
      past(box.right - window.innerWidth, "the screen's trailing edge");
      past(seen.left - box.left, "the scrolling row's leading edge");
      past(box.right - seen.right, "the scrolling row's trailing edge");
      if (!word.closest('[aria-hidden="true"]')) report.announced.push(text);
      for (let j = i + 1; j < boxes.length; j += 1) {
        const other = boxes[j]!;
        const apart =
          seen.right <= other.seen.left ||
          other.seen.right <= seen.left ||
          seen.bottom <= other.seen.top ||
          other.seen.bottom <= seen.top;
        if (!apart) report.overlaps.push(`${text} × ${other.text}`);
      }
    }
    return report;
  });
}

for (const size of SIZES) {
  test(
    `shows one row of labelled chips in every mode at ${size.width}×${size.height}`,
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
      const metrics: string[] = [];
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
        // The verbs fit without scrolling, with room to spare for a wider
        // rendering of the font (CI's Linux Chromium runs wider than macOS).
        expect(report.rowOverflow, `${mode}: the verbs overflow`).toBe(0);
        // The full name is the button's; the word is not read twice.
        expect(report.announced, `${mode}: words read out`).toEqual([]);
        // Chips, left-aligned with Build's gap, not spread over the width.
        expect(report.widestGap, `${mode}: gap between chips`).toBeLessThan(8);
        expect(report.lead, `${mode}: first chip's inset`).toBeLessThanOrEqual(
          16
        );
        metrics.push(`${mode} ${size.width}: foot ${report.foot}px`);
        if (mode === 'Build') {
          // Build keeps its panel bar, under the same row of chips.
          expect(report.bar).toBe(true);
          expect(report.foot).toBeLessThanOrEqual(FOOT_MAX + PANEL_BAR);
          continue;
        }
        // One row: no bar holding Comments alone under it.
        expect(report.bar, `${mode}: a panel bar under the tray`).toBe(false);
        expect(report.foot, `${mode}: the foot's height`).toBeLessThanOrEqual(
          FOOT_MAX
        );
        // Comments ends the row, and opens and shuts its panel.
        const comments = root.getByRole('button', {
          name: 'Comments',
          exact: true
        });
        await expect(comments).toHaveAttribute('aria-pressed', 'false');
        await comments.tap();
        const sheet = page.locator('.compact-sheet');
        await expect(
          sheet.getByRole('heading', { name: 'Comments', exact: true })
        ).toBeVisible();
        const shut = sheet
          .locator('.compact-sheet-head')
          .getByRole('button', { name: 'Comments', exact: true });
        await expect(shut).toHaveAttribute('aria-pressed', 'true');
        if (shots && mode === 'View') {
          await waitForSheetToSettle(page);
          await page.screenshot({
            path: `${shots}/view-comments-${size.width}.png`
          });
        }
        if (mode === 'View') {
          // Raised to full over an inert stage, the head's twin is live and
          // still shuts Comments (#2524: the panel control stays live).
          const grabber = sheet.getByRole('slider', { name: 'Sheet height' });
          await grabber.focus();
          await grabber.press('End');
          await expect(sheet).toHaveAttribute('data-detent', 'full');
        }
        await shut.tap();
        await expect(sheet).toHaveAttribute('data-detent', 'peek');
        await expect(comments).toBeVisible();
        await expect(comments).toHaveAttribute('aria-pressed', 'false');
        if (mode === 'View') {
          // Escape and Close put Comments away too, back to the row. A
          // panel alone over the row has Close only: Back went to the same
          // row (the iPhone polish review).
          for (const leave of ['Escape', 'Close sheet'] as const) {
            await comments.tap();
            await expect(shut).toBeVisible();
            await expect(
              sheet.getByRole('button', { name: 'Back', exact: true })
            ).toHaveCount(0);
            if (leave === 'Escape') await page.keyboard.press('Escape');
            else {
              await sheet
                .getByRole('button', { name: 'Close sheet', exact: true })
                .tap();
            }
            await expect(sheet).toHaveAttribute('data-detent', 'peek');
            await expect(comments).toHaveAttribute('aria-pressed', 'false');
          }
        }
      }
      test.info().annotations.push({
        type: 'foot',
        description: metrics.join('; ')
      });
      if (process.env.TRAY_LABEL_METRICS) console.log(metrics.join('\n'));
    }
  );
}

test('keeps every chip a fingertip wide on a 320pt phone', async ({ page }) => {
  // The narrowest screen, or a larger one at its largest display zoom: the
  // chips lost their padding there and stood 38px wide.
  await stubApi(page);
  await preferCompact(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
  await expect(page.locator('.app-shell[data-shell="compact"]')).toBeVisible({
    timeout: 60_000
  });
  const narrow = (report: CaptionReport) =>
    report.buttons.filter(({ width, height }) => Math.min(width, height) < 44);
  for (const { mode, tray: name } of MODES) {
    await chooseCompactMode(page, mode, { tap: true });
    const root = tray(page, name);
    await expect(root).toBeVisible({ timeout: 60_000 });
    if (mode === 'Draw') {
      const newSheet = root.getByRole('button', { name: 'New sheet' });
      if (await newSheet.isVisible()) await newSheet.tap();
      await expect(
        root.getByRole('button', { name: 'Annotate', exact: true })
      ).toBeVisible();
    }
    await waitForSheetToSettle(page);
    const report = await captions(root);
    expect(narrow(report), mode).toEqual([]);
    expect(report.clipped, `${mode}: words cut off`).toEqual([]);
    expect(report.rowOverflow, `${mode}: the verbs overflow`).toBe(0);
  }
  // A face's verbs, more than fit, scroll at that width.
  await chooseCompactMode(page, 'Build', { tap: true });
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-planar-face', {
                  detail: {
                    normal: { x: 0, y: 0, z: 1 },
                    select: true,
                    resolve: (face: unknown) => resolve(face !== null)
                  }
                })
              );
            })
        ),
      { timeout: 60_000 }
    )
    .toBe(true);
  const verbs = tray(page, null);
  await expect(
    verbs.getByRole('button', { name: 'Selection: Shell', exact: true })
  ).toBeAttached();
  await waitForSheetToSettle(page);
  const report = await captions(verbs);
  expect(report.buttons.length).toBeGreaterThan(6);
  expect(narrow(report)).toEqual([]);
});

test('spends no row on Comments alone in a phone held landscape', async ({
  page
}) => {
  // It stood by itself in a 65px bar under the stage in View, Tweak,
  // Assemble and Draw; and Build's bar cut the mode menu's last row off.
  await stubApi(page);
  await preferCompact(page);
  const size = { width: 844, height: 390 };
  await page.setViewportSize(size);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .tap();
  const pill = compactModePill(page);
  await expect(pill).toBeVisible({ timeout: 60_000 });
  await pill.tap();
  const last = compactModeItem(page, 'Draw');
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(
    await last.evaluate((item) => {
      const rect = item.getBoundingClientRect();
      return item.contains(
        document.elementFromPoint(rect.left + 24, rect.bottom - 2)
      );
    })
  ).toBe(true);
  await page.keyboard.press('Escape');
  for (const { mode, tray: name } of MODES) {
    if (name === null) continue;
    await chooseCompactMode(page, mode, { tap: true });
    const root = tray(page, name);
    await expect(
      root.getByRole('button', { name: 'Comments', exact: true })
    ).toBeInViewport({ ratio: 1, timeout: 60_000 });
    await waitForSheetToSettle(page);
    await expect(page.locator('nav.compact-tabs')).toHaveCount(0);
    // The stage has the whole screen, and the header its whole width.
    const stage = (await page.locator('.workspace').boundingBox())!;
    expect(stage, mode).toEqual({ x: 0, y: 0, ...size });
    expect(
      (await page.locator('.compact-header').boundingBox())!.width,
      mode
    ).toBe(size.width);
  }
});

test('keeps every word whole where the words need more room than the row has', async ({
  page
}) => {
  // Draw's six words, the longest row, at 360pt with every word drawn 1px
  // wider a letter: far wider than any font's own metrics run. The verbs
  // scroll rather than shrinking a chip under its word, and Comments keeps
  // its place, whole, at the row's end.
  await stubApi(page);
  await preferCompact(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '.compact-tray-caption { letter-spacing: 1px; }';
      document.head.append(style);
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
  await expect(page.locator('.app-shell[data-shell="compact"]')).toBeVisible({
    timeout: 60_000
  });
  await chooseCompactMode(page, 'Draw', { tap: true });
  const root = tray(page, 'Draw tools');
  const newSheet = root.getByRole('button', { name: 'New sheet' });
  const annotate = root.getByRole('button', { name: 'Annotate', exact: true });
  // The demo has no sheet yet: the tray offers New sheet alone.
  await expect(newSheet.or(annotate)).toBeVisible({ timeout: 60_000 });
  if (await newSheet.isVisible()) await newSheet.tap();
  await expect(annotate).toBeVisible();
  await waitForSheetToSettle(page);
  const report = await captions(root);
  expect(report.rowOverflow, 'the verbs scroll').toBeGreaterThan(0);
  // A word scrolled out of view stands past the screen's edge; none is
  // squeezed under its word or out of its chip.
  expect(
    report.clipped.filter(
      (line) => !/the screen's|the scrolling row's/.test(line)
    ),
    'words cut off'
  ).toEqual([]);
  expect(report.overlaps).toEqual([]);
  await expect(
    root.getByRole('button', { name: 'Comments', exact: true })
  ).toBeInViewport({ ratio: 1 });
});

test(
  'keeps a chip’s focus ring whole and its press still under reduced motion',
  {
    tag: '@ci-smoke'
  },
  async ({ page }) => {
    await stubApi(page);
    await preferCompact(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
    await expect(page.locator('.app-shell[data-shell="compact"]')).toBeVisible({
      timeout: 60_000
    });
    await chooseCompactMode(page, 'View', { tap: true });
    const root = tray(page, 'View tools');
    const measure = root.getByRole('button', { name: 'Measure', exact: true });
    await expect(measure).toBeVisible({ timeout: 60_000 });
    await waitForSheetToSettle(page);

    // Every container that clips (the verbs' scroller, the sheet's body,
    // the sheet) must hold each chip's whole focus ring, as the keyboard
    // draws it (review of #2737: the scroller cut it on three sides, then
    // the body, flush with the row at peek, cut its top).
    await page.keyboard.press('Shift');
    const chips = root.locator('.compact-tray-button');
    const cut: string[] = [];
    for (let i = 0; i < (await chips.count()); i += 1) {
      const chip = chips.nth(i);
      await chip.focus();
      cut.push(
        ...(await chip.evaluate((element) => {
          const name = element.getAttribute('aria-label');
          if (!element.matches(':focus-visible'))
            return [`${name}: no :focus-visible`];
          const style = getComputedStyle(element);
          // A ring to see at all: an outline of no width passes any clip.
          if (
            style.outlineStyle === 'none' ||
            parseFloat(style.outlineWidth) < 2
          )
            return [`${name}: no ring`];
          const reach = Math.max(
            0,
            parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
          );
          const own = element.getBoundingClientRect();
          const ring = {
            left: own.left - reach,
            right: own.right + reach,
            top: own.top - reach,
            bottom: own.bottom + reach
          };
          const sides: string[] = [];
          for (
            let parent = element.parentElement;
            parent && parent !== document.body;
            parent = parent.parentElement
          ) {
            const clip = getComputedStyle(parent);
            const box = parent.getBoundingClientRect();
            const where = parent.className || parent.tagName;
            if (clip.overflowX !== 'visible') {
              if (ring.left < box.left - 0.5)
                sides.push(`${name}: leading, ${where}`);
              if (ring.right > box.right + 0.5)
                sides.push(`${name}: trailing, ${where}`);
            }
            if (clip.overflowY !== 'visible') {
              if (ring.top < box.top - 0.5)
                sides.push(`${name}: top, ${where}`);
              if (ring.bottom > box.bottom + 0.5)
                sides.push(`${name}: bottom, ${where}`);
            }
          }
          return sides;
        }))
      );
    }
    expect(cut, 'focus ring sides a container cuts').toEqual([]);

    // A held press sinks the chip, except under reduced motion: the
    // system's preference or the app's own setting. Transitions off, so the
    // pressed value reads at once rather than partway.
    await page.addStyleTag({
      content: '.compact-tray-button { transition: none !important; }'
    });
    const held = async () => {
      const box = (await measure.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const transform = await measure.evaluate(
        (chip) => getComputedStyle(chip).transform
      );
      await page.mouse.up();
      // The press opened Measure's page; shut it for the next press.
      await page.keyboard.press('Escape');
      await expect(measure).toBeVisible();
      return transform;
    };
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await held(), 'a press, motion allowed').toMatch(/^matrix\(0\.96/);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await held(), 'a press, system reduced motion').toBe('none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      document.documentElement.dataset.reducedMotion = 'true';
    });
    expect(await held(), 'a press, the app’s reduced motion').toBe('none');
  }
);
