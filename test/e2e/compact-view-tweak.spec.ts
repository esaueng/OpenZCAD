import {
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  locateEdge,
  stubAnonymousApi,
  stubApi,
  test,
  waitForStillViewport,
  waitForSurfacesToSettle
} from './openzcad-fixtures';
import { COMPACT_ENTRIES } from '../../apps/web/src/lib/actions/registry';
import {
  chooseCompactMode,
  compactModeItem,
  compactModeMenu,
  compactModePill,
  expectReachable,
  openCompactSearch,
  newCompactProject,
  waitForSheetToSettle
} from './compactHelpers';

/**
 * View and Tweak in the compact workspace (U12 slice 7): each mode's verbs
 * in the sheet's tray at peek, their pages in the sheet. Driven by taps
 * only, at the phone sizes the compact frame is built for. The model is a
 * shared Tweak link (a visitor sees View and Tweak only): a plate sized by
 * `width`, a lug and a tag, with Small and Large configurations.
 */
const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 844, height: 390 }
];

const LAYOUT_KEY = 'openzcad.layout:v1';

function bracket() {
  let document = createProjectDocument('Bracket', toUserId('owner'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = setParameter(document, { name: 'depth', expression: '4' });
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 'depth' }
  });
  document = addPrimitiveFeature(document, {
    name: 'Lug',
    primitiveKind: 'box',
    dimensions: { width: 4, height: 4, depth: 4 }
  });
  const [, lug] = document.bodyOrder;
  document = transformBody(document, {
    name: 'Lug placement',
    targetBodyId: lug!,
    translation: { x: 0, y: 0, z: 20 }
  }).document;
  const width = listParameters(document)[0]!.parameterId;
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: width }
  });
  document = addConfigurationRow(document, { rowId: 'large', name: 'Large' });
  document = setConfigurationCell(document, {
    rowId: 'large',
    column: { kind: 'parameter', parameterId: width },
    value: '45'
  });
  return document;
}

async function preferCompact(page: Page) {
  await page.addInitScript((key) => {
    if (!sessionStorage.getItem('compact-seeded')) {
      sessionStorage.setItem('compact-seeded', '1');
      localStorage.setItem(key, 'compact');
    }
  }, LAYOUT_KEY);
}

/**
 * Opens the shared bracket in the compact workspace: in Tweak by default, or
 * through a view-only link.
 */
async function openSharedBracket(page: Page, mode: 'tweak' | 'view' = 'tweak') {
  const document = bracket();
  await stubAnonymousApi(page);
  await page.route('**/api/share', (route) =>
    route.fulfill({
      json: {
        document,
        project: {
          projectId: document.projectId,
          name: document.name,
          mode
        }
      }
    })
  );
  await preferCompact(page);
  await page.goto(`/#share=${'a'.repeat(43)}`);
  await expect(page.locator('.app-shell[data-shell="compact"]')).toBeVisible({
    timeout: 60_000
  });
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 60_000
  });
}

const sheet = (page: Page) => page.locator('.compact-sheet');

/** The projects stored on this device, by id. */
function localProjectIds(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('openzcad-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('IndexedDB request failed'));
    });
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const request = db
          .transaction('projects')
          .objectStore('projects')
          .getAllKeys();
        request.onsuccess = () => resolve(request.result.map(String));
        request.onerror = () =>
          reject(request.error ?? new Error('IndexedDB request failed'));
      });
    } finally {
      db.close();
    }
  });
}

/** Switches mode from the header's mode menu, by taps. */
async function tapMode(page: Page, mode: 'View' | 'Tweak' | 'Build') {
  await chooseCompactMode(page, mode, { tap: true });
}

function trayButton(page: Page, tray: string, name: string): Locator {
  return page
    .getByRole('toolbar', { name: tray })
    .getByRole('button', { name, exact: true });
}

/**
 * Waits for a stage control to come to rest before a tap: the sheet's
 * height spring and the stage row riding on it both finished, and the
 * control's box the same on two reads in a row. `data-detent` changes as
 * the sheet starts moving, so a tap on that alone can land mid-glide.
 */
async function settledControl(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  await waitForSurfacesToSettle(page, [
    '.compact-sheet',
    '.compact-stage-controls'
  ]);
  let last = '';
  await expect
    .poll(async () => {
      const box = await control.boundingBox();
      const read = box
        ? [box.x, box.y, box.width, box.height]
            .map((value) => value.toFixed(1))
            .join(',')
        : 'none';
      const stable = read !== 'none' && read === last;
      last = read;
      return stable;
    })
    .toBe(true);
}

/** Taps the sheet's Close, returning to the tray at peek. */
async function back(page: Page) {
  await sheet(page)
    .getByRole('button', { name: 'Close sheet', exact: true })
    .tap();
  await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
}

interface LayoutReport {
  overCube: string[];
  smallTargets: string[];
  regularChrome: string[];
}

/**
 * What covers the view cube, the targets under 44 px in the compact chrome
 * (the sheet's page included), and any regular View or Tweak chrome drawn.
 */
function layoutReport(page: Page): Promise<LayoutReport> {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        box.width > 0 &&
        box.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden'
      );
    };
    const cube = document.querySelector('.viewer-rail-stack');
    const cubeBox = cube && shown(cube) ? cube.getBoundingClientRect() : null;
    const chrome = [
      ...document.querySelectorAll(
        '.compact-header, .compact-tabs, .compact-stage-controls > *, .compact-sheet:not([hidden])'
      )
    ].filter(shown);
    const overCube = cubeBox
      ? chrome
          .filter((element) => {
            const box = element.getBoundingClientRect();
            const x =
              Math.min(box.right, cubeBox.right) -
              Math.max(box.left, cubeBox.left);
            const y =
              Math.min(box.bottom, cubeBox.bottom) -
              Math.max(box.top, cubeBox.top);
            return x > 1 && y > 1;
          })
          .map((element) => element.className)
      : ['no cube'];
    const targets = [
      ...document.querySelectorAll<HTMLElement>(
        '.compact-chrome button, .compact-chrome select, .compact-chrome input, .compact-chrome [role="slider"], .compact-chrome summary'
      )
    ].filter(
      (element) => shown(element) && !element.closest('[hidden], [inert]')
    );
    const smallTargets = targets
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width < 43.5 || box.height < 43.5;
      })
      .map((element) => {
        const box = element.getBoundingClientRect();
        return `${element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.className} ${Math.round(box.width)}×${Math.round(box.height)}`;
      });
    const regularChrome = [
      '.view-mode-bar',
      '.view-rail',
      '.tweak-rail',
      '.tweak-flyouts.is-open',
      '.instrument-rail'
    ].filter((selector) =>
      [...document.querySelectorAll(selector)].some(shown)
    );
    return { overCube, smallTargets, regularChrome };
  });
}

async function expectTidy(page: Page) {
  // Read at rest: held landscape, the sheet stands at the stage's side at
  // half (U12 slice 4) and glides down to peek while the cube, no longer
  // beside it, is already back in its corner.
  await waitForSurfacesToSettle(page, ['.compact-sheet']);
  const report = await layoutReport(page);
  expect(report.overCube).toEqual([]);
  expect(report.smallTargets).toEqual([]);
  expect(report.regularChrome).toEqual([]);
}

/**
 * What the stage draws just above the sheet's top edge, along its width,
 * that is not the stage itself: a status line left under the sheet showed
 * a strip there, which took taps.
 */
function overSheetEdge(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sheet = document
      .querySelector('.compact-sheet:not([hidden])')!
      .getBoundingClientRect();
    const found = new Set<string>();
    for (let x = sheet.left + 8; x < sheet.right - 8; x += 12) {
      for (const dy of [1, 4, 7]) {
        const hit = document.elementFromPoint(x, sheet.top - dy);
        const status = hit?.closest('.workspace-toast');
        if (status) found.add(hit!.className || hit!.tagName);
      }
    }
    return [...found];
  });
}

/** The camera's direction from its target, as the viewer reports it. */
function cameraDirection(page: Page): Promise<number[]> {
  return page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<number[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-input-state', {
            detail: {
              resolve: (state: {
                camera: { position: number[]; target: number[] };
              }) => {
                const offset = state.camera.position.map(
                  (value, axis) => value - state.camera.target[axis]!
                );
                const length = Math.hypot(...offset);
                resolve(offset.map((value) => value / length));
              }
            }
          })
        );
      })
  );
}

test.describe('View and Tweak in the compact sheet', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const size of SIZES) {
    const smoke = size.width === 390 ? { tag: '@ci-smoke' } : {};

    test(
      `View's tray measures, cuts, shows and turns the model by taps at ${size.width}×${size.height}`,
      smoke,
      async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(size);
        await openSharedBracket(page);
        await tapMode(page, 'View');
        const view = (name: string) => trayButton(page, 'View tools', name);
        await expect(view('Measure')).toBeVisible();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
        await expectTidy(page);

        // Measure: two picks and Keep, in the sheet below the model.
        await view('Measure').tap();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
        await expect(
          sheet(page).getByRole('heading', { name: 'Measure' })
        ).toBeVisible();
        const workbench = sheet(page).getByLabel('Measurement workbench');
        await expect(workbench).toBeVisible();
        // Picks land on the exact model, where the camera has come to rest:
        // the sheet rising asks for the model above it, which turns the
        // view, and an edge located mid-glide is somewhere else by the tap.
        await expect(workbench).not.toHaveAttribute('data-busy', /.*/, {
          timeout: 30_000
        });
        await expect(workbench).toContainText('Pick an edge, face, hole', {
          timeout: 30_000
        });
        // The page has the room to be used at half, held either way: the
        // side sheet held landscape, where half once left the workbench
        // about 90 px. Measured as the sheet's room from the workbench's top
        // down: 180 px of it, or, now the sheet is as tall as what it holds,
        // the whole card.
        await expectTidy(page);
        const { room, whole } = await workbench.evaluate((element) => {
          const body = element
            .closest('.compact-sheet-body')!
            .getBoundingClientRect();
          const box = element.getBoundingClientRect();
          return {
            room: body.bottom - Math.max(box.top, body.top),
            whole: Math.floor(box.height)
          };
        });
        expect(room).toBeGreaterThanOrEqual(Math.min(180, whole));
        await expect(
          workbench.getByRole('group', { name: 'Picks' })
        ).toBeInViewport({ ratio: 1 });
        await waitForStillViewport(page);
        const first = await locateEdge(page);
        await page.touchscreen.tap(first.x, first.y);
        // The first pick reads before the second is looked for.
        await expect(
          workbench.getByRole('button', { name: 'Clear picks' })
        ).toBeVisible();
        await expect(
          workbench.locator('.measurement-live-value')
        ).toBeVisible();
        await waitForStillViewport(page);
        const second = await locateEdge(page, {
          exclude: [first.topologyId]
        });
        await page.touchscreen.tap(second.x, second.y);
        await expect(
          workbench.getByRole('group', { name: 'Picks' })
        ).not.toContainText('Compare…');
        const keep = workbench.getByRole('button', { name: /^Keep/ });
        await keep.tap();
        await expect(workbench.getByRole('listitem')).toHaveCount(1);
        await expectTidy(page);
        await back(page);
        await expect(view('Measure')).toHaveAttribute('aria-pressed', 'false');

        // Section: on, then moved.
        await view('Section view').tap();
        const cut = sheet(page).getByRole('switch', { name: 'Section cut' });
        // What it is leads its row and the switch ends it, on the edges of
        // the rows below: it floated a third of the way in (v-iphone-2).
        const edges = await cut.evaluate((element) => {
          const page = element.closest('.compact-sheet')!;
          const box = (selector: string) =>
            page.querySelector(selector)!.getBoundingClientRect();
          const slider = box('.rail-section-slider');
          return {
            lead: box('.rail-section-state').left - slider.left,
            end: slider.right - element.getBoundingClientRect().right
          };
        });
        expect(Math.abs(edges.lead)).toBeLessThanOrEqual(4);
        expect(Math.abs(edges.end)).toBeLessThanOrEqual(4);
        await cut.tap();
        await expect(cut).toHaveAttribute('aria-checked', 'true');
        const offset = sheet(page).getByRole('slider', {
          name: 'Section plane offset'
        });
        const before = Number(await offset.inputValue());
        await sheet(page)
          .getByRole('button', { name: 'Move the cut forward' })
          .tap();
        await expect
          .poll(async () => Number(await offset.inputValue()))
          .toBeGreaterThan(before);
        await expectTidy(page);
        await back(page);
        // The tray says the cut is on.
        await expect(view('Section view')).toHaveClass(/is-on/);
        // The tray's mark says so, not the stage's standing line: nothing
        // of it is drawn along the collapsed sheet's edge, where a strip
        // of it and its Turn off showed and a tap turned the cut back off.
        await waitForSurfacesToSettle(page, ['.compact-sheet']);
        const sectionLine = page.locator('.workspace-toast[data-section-line]');
        await expect(sectionLine).toHaveCount(1);
        // The rest of the footer is still read out: the warning count and
        // the sync status…
        const summary = page.getByRole('group', { name: 'Workspace status' });
        await expect(summary).toHaveCount(1);
        await expect(summary).toContainText('warnings');
        await expect(summary).toContainText('sync');
        // …while neither the line nor its Turn off is drawn.
        expect(
          await sectionLine
            .locator('.workspace-toast-pill')
            .evaluate((line) => {
              const box = line.getBoundingClientRect();
              return box.width <= 1 && box.height <= 1;
            })
        ).toBe(true);
        await expect(
          sectionLine.getByRole('button', { name: 'Turn off section view' })
        ).toBeHidden();
        expect(await overSheetEdge(page)).toEqual([]);
        await expect(view('Section view')).toHaveClass(/is-on/);

        // Display: another mode.
        await view('Display mode').tap();
        const wireframe = sheet(page)
          .getByRole('group', { name: 'Display mode' })
          .getByRole('button', { name: 'Wireframe' });
        await wireframe.tap();
        await expect(wireframe).toHaveAttribute('aria-pressed', 'true');
        // An analysis draws its panel in the page, not over the stage.
        const draft = sheet(page).getByRole('switch', {
          name: 'Draft analysis'
        });
        await draft.tap();
        await expect(draft).toBeChecked();
        await expect(
          sheet(page).locator('.compact-analysis-host .analysis-panel')
        ).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('.viewer-shell .analysis-panel')).toHaveCount(
          0
        );
        await expectTidy(page);
        // Left on, the analysis keeps colouring the model; away from
        // Display, a chip on the stage says so and turns it off.
        await back(page);
        const analysisChip = page.getByRole('button', {
          name: 'Turn off draft analysis'
        });
        await settledControl(page, analysisChip);
        await expectTidy(page);
        await analysisChip.tap();
        await expect(analysisChip).toHaveCount(0);
        // Off for real: Display's Draft is off again.
        await view('Display mode').tap();
        await expect(draft).not.toBeChecked();
        await back(page);

        // Views: a standard view, and the sheet steps back to the tray.
        await view('Standard views').tap();
        await sheet(page)
          .getByRole('button', { name: 'Top view', exact: true })
          .tap();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
        await expect
          .poll(async () => (await cameraDirection(page))[2]!)
          .toBeGreaterThan(0.999);

        // Parts: hide one and show it again.
        await view('Parts').tap();
        const parts = sheet(page).getByRole('list');
        const hide = parts.getByRole('button', { name: 'Hide Lug' });
        await hide.tap();
        await expect(
          parts.getByRole('button', { name: 'Show Lug' })
        ).toHaveAttribute('aria-pressed', 'true');
        await expectTidy(page);
        await parts.getByRole('button', { name: 'Show Lug' }).tap();
        await expect(hide).toHaveAttribute('aria-pressed', 'false');
        await back(page);
        await expectTidy(page);
      }
    );

    test(
      `Tweak's tray edits a parameter, switches a configuration and exports by taps at ${size.width}×${size.height}`,
      smoke,
      async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(size);
        await openSharedBracket(page);
        const tweak = (name: string) => trayButton(page, 'Tweak tools', name);
        await expect(tweak('Parameters')).toBeVisible();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
        await expectTidy(page);

        // A parameter, typed on the keypad.
        await tweak('Parameters').tap();
        const edit = sheet(page).getByRole('button', { name: 'Edit Width' });
        await expect(edit).toContainText('20');
        await edit.tap();
        const keypad = page.getByRole('dialog', { name: /value$/ });
        await expect(keypad).toBeVisible();
        // Its toggle, Apply, keys and Backspace each a finger's size.
        await waitForSurfacesToSettle(page, ['.compact-sheet']);
        expect((await layoutReport(page)).smallTargets).toEqual([]);
        // Over it the list keeps the edited row alone, and on a short phone
        // not even that: each row more hid more of the model being typed for.
        if (size.height > size.width) {
          const list = await sheet(page)
            .locator('.compact-sheet-body[data-page]')
            .boundingBox();
          expect(list?.height ?? 0).toBeLessThanOrEqual(
            size.height > 700 ? 64 : 0
          );
        }
        // The pad adds to what the field holds: clear it, then the value.
        for (const key of ['Backspace', 'Backspace', '3', '0']) {
          await keypad.getByRole('button', { name: key, exact: true }).tap();
        }
        await keypad.getByRole('button', { name: /^Apply/ }).tap();
        await expect(keypad).toHaveCount(0);
        await expect(edit).toContainText('30', { timeout: 30_000 });
        // And a step.
        await sheet(page).getByRole('button', { name: 'Increase Width' }).tap();
        await expect(edit).toContainText('31', { timeout: 30_000 });
        await expectTidy(page);
        await back(page);

        // A configuration.
        await tweak('Configuration').tap();
        const large = sheet(page).getByRole('button', { name: 'Large' });
        await large.tap();
        await expect(large).toHaveAttribute('aria-pressed', 'true', {
          timeout: 30_000
        });
        await expectTidy(page);
        await back(page);
        await tweak('Parameters').tap();
        await expect(edit).toContainText('45', { timeout: 30_000 });
        await back(page);

        // STEP.
        await tweak('Export').tap();
        const step = sheet(page).getByRole('button', {
          name: /^Export STEP/
        });
        await expect(step).toBeEnabled({ timeout: 30_000 });
        const download = page.waitForEvent('download');
        await step.tap();
        expect((await download).suggestedFilename()).toMatch(/\.step$/i);
        await expectTidy(page);
      }
    );
  }

  for (const size of SIZES.filter((each) => each.width < each.height)) {
    test(
      `an analysis chip keeps its target beside a long selection at ${size.width}×${size.height}`,
      size.width === 360 ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(size);
        const feature = 'Mounting bracket counterbore boss';
        let document = createProjectDocument(
          'Long names',
          toUserId('user_e2e')
        );
        document = addPrimitiveFeature(document, {
          name: feature,
          bodyName: 'Bracket',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 20, depth: 10 }
        });
        await stubApi(page);
        await page.route('**/api/projects', (route) =>
          route.request().method() === 'POST'
            ? route.fulfill({
                status: 201,
                json: {
                  project: {
                    projectId: document.projectId,
                    name: document.name,
                    revisionCount: 1,
                    updatedAt: new Date().toISOString()
                  },
                  document
                }
              })
            : route.fulfill({ json: { projects: [] } })
        );
        await preferCompact(page);
        await page.goto('/');
        // The stubbed create names the project after its document.
        await newCompactProject(page);

        // Draft analysis on, left on from View's Display page.
        await tapMode(page, 'View');
        await trayButton(page, 'View tools', 'Display mode').tap();
        const draft = sheet(page).getByRole('switch', {
          name: 'Draft analysis'
        });
        await draft.tap();
        await expect(draft).toBeChecked();
        await back(page);

        // Build, with the long-named feature picked from search.
        await tapMode(page, 'Build');
        await openCompactSearch(page, { tap: true });
        await page
          .getByRole('combobox', { name: 'Search commands' })
          .fill('Mounting');
        await page
          .getByRole('option', { name: `Go to ${feature} Feature` })
          .tap();
        const selection = page.getByRole('button', {
          name: `Selection: ${feature}`
        });
        const analysisChip = page.getByRole('button', {
          name: 'Turn off draft analysis'
        });
        await settledControl(page, selection);
        await settledControl(page, analysisChip);

        // Each chip a whole 44 px target, its words shown whole: none
        // squeezed, cut or clamped.
        const chips = await page
          .locator(
            '.compact-stage-controls > button:has(.compact-selection-text)'
          )
          .evaluateAll((elements) =>
            elements.map((element) => {
              const box = element.getBoundingClientRect();
              const text = element.querySelector('.compact-selection-text')!;
              return {
                label: element.getAttribute('aria-label'),
                width: box.width,
                height: box.height,
                clipped:
                  text.scrollWidth > text.clientWidth + 1 ||
                  text.scrollHeight > text.clientHeight + 1
              };
            })
          );
        expect(chips.map((chip) => chip.label).sort()).toEqual([
          `Selection: ${feature}`,
          'Turn off draft analysis'
        ]);
        for (const chip of chips) {
          expect(chip.width, chip.label!).toBeGreaterThanOrEqual(43.5);
          expect(chip.height, chip.label!).toBeGreaterThanOrEqual(43.5);
          expect(chip.clipped, chip.label!).toBe(false);
        }
        await expect(analysisChip).toContainText('Draft');
        await expect(selection).toContainText(feature);
        // Both chips clear of each other and of the stage's edges.
        const [a, b] = await Promise.all([
          analysisChip.boundingBox(),
          selection.boundingBox()
        ]);
        const overlap =
          Math.min(a!.x + a!.width, b!.x + b!.width) - Math.max(a!.x, b!.x) >
            0 &&
          Math.min(a!.y + a!.height, b!.y + b!.height) - Math.max(a!.y, b!.y) >
            0;
        expect(overlap).toBe(false);
        for (const box of [a!, b!]) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(size.width);
        }
        await analysisChip.tap();
        await expect(analysisChip).toHaveCount(0);
      }
    );
  }

  test(
    'a keypad left open on another field does not cancel an applied value',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await openSharedBracket(page);
      await trayButton(page, 'Tweak tools', 'Parameters').tap();
      const editWidth = sheet(page).getByRole('button', {
        name: 'Edit Width'
      });
      const editDepth = sheet(page).getByRole('button', {
        name: 'Edit Depth'
      });
      await expect(editDepth).toContainText('4');
      // A Width draft, left open.
      await editWidth.tap();
      const widthPad = page.getByRole('dialog', { name: /^width value$/i });
      await expect(widthPad).toBeVisible();
      for (const key of ['Backspace', 'Backspace', '3', '2']) {
        await widthPad.getByRole('button', { name: key, exact: true }).tap();
      }
      // Depth, opened by keyboard, takes 22 and applies it.
      await editDepth.focus();
      await page.keyboard.press('Enter');
      const depthPad = page.getByRole('dialog', { name: /^depth value$/i });
      await expect(depthPad).toBeVisible();
      await page.keyboard.type('22');
      // Apply, and Close in the same moment, while Depth is still being
      // checked: Width's keypad leaves with the page, and its draft, which
      // Depth's replaced, must cancel nothing.
      await page.evaluate(() => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
        document
          .querySelector<HTMLElement>(
            '.compact-sheet button[aria-label="Close sheet"]'
          )!
          .click();
      });
      await expect(depthPad).toHaveCount(0);
      await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
      await expect(widthPad).toHaveCount(0);
      await trayButton(page, 'Tweak tools', 'Parameters').tap();
      await expect(editDepth).toContainText('22', { timeout: 30_000 });
      await expect(editWidth).toContainText('20');
    }
  );

  // At the desktop's foot the player lay under the tablet's tray, half its
  // controls out of reach, and across the scale bar and the undo pair.
  for (const size of [...SIZES, { width: 1194, height: 834 }])
    test(`plays an assembly from View at ${size.width}×${size.height}`, async ({
      page
    }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(size);
      await stubAnonymousApi(page);
      await page.addInitScript(
        ([key, layout]) => localStorage.setItem(key!, layout!),
        [LAYOUT_KEY, size.width > 1000 ? 'tablet' : 'compact']
      );
      await page.goto('/');
      await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toBeVisible({ timeout: 60_000 });
      // A tablet's header has room for the modes themselves.
      if (size.width > 1000)
        await page.getByRole('button', { name: 'View', exact: true }).tap();
      else await tapMode(page, 'View');
      const player = page.getByRole('group', { name: 'Motion player' });
      await settledControl(page, player);
      await expect(page.locator('.assembly-player')).toHaveCount(1);
      await expectTidy(page);
      // Clear of the tray, the undo pair, Fit and the tool palette.
      const box = (await player.boundingBox())!;
      for (const other of [
        '.compact-sheet',
        '.compact-history',
        '.compact-fit',
        '.inspect-palette'
      ]) {
        const near = await page.locator(other).first().boundingBox();
        if (!near) continue;
        const across =
          Math.min(box.x + box.width, near.x + near.width) -
          Math.max(box.x, near.x);
        const down =
          Math.min(box.y + box.height, near.y + near.height) -
          Math.max(box.y, near.y);
        // The tray's pill is a surface of its own: never touching it.
        const apart = other === '.compact-sheet' ? -8 : 0;
        expect(Math.min(across, down), other).toBeLessThanOrEqual(apart);
      }
      const loop = player.getByRole('button', { name: 'Loop' });
      const looping = await loop.getAttribute('aria-pressed');
      await loop.tap();
      await expect(loop).not.toHaveAttribute('aria-pressed', looping!);
      await player.getByRole('button', { name: 'Play', exact: true }).tap();
      await expect(
        player.getByRole('button', { name: 'Pause', exact: true })
      ).toBeVisible();
      await player.getByRole('button', { name: 'Stop' }).tap();
    });

  test(
    'a view-only link’s visitor makes a copy from More',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await openSharedBracket(page, 'view');
      // A view-only link opens View alone: no Tweak to reach its Export,
      // and with one mode the header draws no mode pill at all.
      await expect(trayButton(page, 'View tools', 'Measure')).toBeVisible();
      await expect(compactModePill(page)).toHaveCount(0);
      await page.getByRole('button', { name: 'More', exact: true }).tap();
      const copy = sheet(page).getByRole('button', {
        name: 'Make a copy',
        exact: true
      });
      await expect(copy).toBeVisible();
      await copy.tap();
      // A signed-out visitor's copy lands on this device as a project of
      // their own, which opens with every mode.
      await expect
        .poll(() => localProjectIds(page), { timeout: 30_000 })
        .toHaveLength(1);
      await expect(compactModePill(page)).toBeVisible({ timeout: 30_000 });
      await compactModePill(page).tap();
      await expect(compactModeItem(page, 'Build')).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(compactModeMenu(page)).toHaveCount(0);
      await page.getByRole('button', { name: 'More', exact: true }).tap();
      await expect(
        sheet(page).getByRole('button', { name: 'Settings', exact: true })
      ).toBeVisible();
      await expect(
        sheet(page).getByRole('button', { name: 'Make a copy', exact: true })
      ).toHaveCount(0);
    }
  );

  test('opens every action it marks for View’s tray by taps alone', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page);
    await preferCompact(page);
    await page.goto('/');
    await newCompactProject(page, { tap: false });
    // A box to look at, placed from More › Search.
    await openCompactSearch(page, { tap: true });
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Box');
    await page.getByRole('option', { name: /^Box/ }).first().tap();
    const done = sheet(page)
      .getByRole('group', { name: 'Box command' })
      .getByRole('button', { name: /Done/ });
    await expect(done).toBeEnabled({ timeout: 30_000 });
    await done.tap();
    await tapMode(page, 'View');
    const view = (name: string) => trayButton(page, 'View tools', name);
    const open = async (verb: string) => {
      await view(verb).tap();
      await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
    };
    const inSheet = (name: string | RegExp) =>
      sheet(page).getByRole('button', {
        name,
        exact: typeof name === 'string'
      });
    const setting = (name: string) =>
      sheet(page).getByRole('switch', { name, exact: true });
    // Each entry and the taps that reach its control from the tray.
    const routes: Record<string, () => Promise<Locator>> = {
      'view-measure': async () => view('Measure'),
      'view-section': async () => {
        await open('Section view');
        return sheet(page).getByRole('switch', { name: 'Section cut' });
      },
      'view-section-pick': async () =>
        inSheet('Pick a face or plane to cut on'),
      'view-display': async () => {
        await back(page);
        await open('Display mode');
        return inSheet('Wireframe');
      },
      'view-xray': async () => setting('X-ray'),
      'view-grid': async () => setting('Grid'),
      'view-projection': async () => setting('Orthographic'),
      'view-orbit-mode': async () => setting('Turntable orbit'),
      'view-fit': async () => inSheet('Fit view'),
      'view-front': async () => {
        await back(page);
        await open('Standard views');
        return inSheet('Front view');
      },
      'view-back': async () => inSheet('Back view'),
      'view-left': async () => inSheet('Left view'),
      'view-right': async () => inSheet('Right view'),
      'view-top': async () => inSheet('Top view'),
      'view-bottom': async () => inSheet('Bottom view'),
      'view-iso': async () => inSheet('Isometric view'),
      'body-visibility': async () => {
        await back(page);
        await open('Parts');
        return inSheet(/^Hide /);
      },
      'view-isolate-body': async () => inSheet(/^Show only /),
      'view-show-all': async () => {
        await inSheet(/^Hide /).tap();
        return inSheet(/^Show all/);
      }
    };
    const marked = Object.entries(COMPACT_ENTRIES)
      .filter(([, surface]) => surface === 'view-tray')
      .map(([id]) => id);
    expect(marked.sort()).toEqual(Object.keys(routes).sort());
    for (const [id, reach] of Object.entries(routes)) {
      const control = await reach();
      await expect(control, id).toBeVisible();
      await expect(control, id).toBeEnabled();
      await control.scrollIntoViewIfNeeded();
      await expect(control, id).toBeInViewport();
    }
  });

  // Safari's own bars leave a phone held landscape about 330pt of page. The
  // pad's last row, with 0 and the decimal point, stood under the sheet's
  // foot, and nothing scrolled.
  for (const size of [
    { width: 667, height: 331 },
    { width: 568, height: 320 }
  ]) {
    test(`keeps every key of a parameter's keypad in reach at ${size.width}×${size.height}`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(size);
      await openSharedBracket(page);
      await tapMode(page, 'Tweak');
      await trayButton(page, 'Tweak tools', 'Parameters').tap();
      const width = sheet(page).getByRole('button', { name: 'Edit Width' });
      const before = (await width.textContent())!;
      await width.tap();
      const pad = sheet(page).locator('.numeric-keypad');
      await expect(pad).toBeVisible();
      await waitForSheetToSettle(page);
      const key = (text: string) =>
        pad.locator('.keypad-key').filter({ hasText: text }).first();
      for (const text of ['7', '1', '0', '.']) {
        await expectReachable(key(text));
      }
      // A refusal under the value makes the pad taller than the stage: the
      // keys scroll, and the value stays at the top of them.
      await key('+').tap();
      await key('+').tap();
      await expect(pad.locator('.keypad-value')).toHaveAttribute(
        'aria-invalid',
        'true'
      );
      await sheet(page)
        .locator('.compact-sheet-foot')
        .evaluate((foot) => {
          foot.scrollTop = foot.scrollHeight;
        });
      await expectReachable(key('0'));
      await expectReachable(pad.locator('.keypad-value'));
      // Close stays, clear of the row's own controls, and puts the old value
      // back: the head it stands in gave the pad its room and left no way
      // out but a valid value.
      const close = sheet(page).getByRole('button', { name: 'Close sheet' });
      await expectReachable(close);
      await expectReachable(pad.getByRole('button', { name: 'Keypad' }));
      await close.tap();
      await expect(pad).toHaveCount(0);
      await trayButton(page, 'Tweak tools', 'Parameters').tap();
      await expect(width).toHaveText(before);
    });
  }
});

test.describe('View in the compact sheet with a mouse', () => {
  // A narrow desktop window takes the compact layout too (U12): a fine
  // pointer, with hover, and none of the coarse-pointer touch layouts.
  test.use({ hasTouch: false, isMobile: false });

  test('keeps a kept measurement’s actions in the sheet at a phone’s width', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openSharedBracket(page);
    await chooseCompactMode(page, 'View');
    await trayButton(page, 'View tools', 'Measure').click();
    const workbench = sheet(page).getByLabel('Measurement workbench');
    await expect(workbench).toContainText('Pick an edge, face, hole', {
      timeout: 30_000
    });
    await waitForStillViewport(page);
    const first = await locateEdge(page);
    await page.mouse.click(first.x, first.y);
    await expect(
      workbench.getByRole('button', { name: 'Clear picks' })
    ).toBeVisible();
    await waitForStillViewport(page);
    const second = await locateEdge(page, { exclude: [first.topologyId] });
    await page.mouse.click(second.x, second.y);
    await expect(
      workbench.getByRole('group', { name: 'Picks' })
    ).not.toContainText('Compare…');
    await workbench.getByRole('button', { name: /^Keep/ }).click();
    await expect(workbench.getByRole('listitem')).toHaveCount(1);
    // The row's Hide, Copy, Edit and Delete stand in the sheet, each a
    // finger's size, and the page does not scroll sideways: squeezed into
    // the desktop row's 108 px track, Delete stood past the sheet's edge.
    const body = sheet(page).locator('.compact-sheet-body:not([hidden])');
    const widths = await body.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth
    }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    const row = workbench.getByRole('listitem');
    for (const action of ['Hide', 'Copy', 'Edit', 'Delete']) {
      const button = row.getByRole('button', {
        name: new RegExp(`^${action}`)
      });
      await button.scrollIntoViewIfNeeded();
      await expect(button, action).toBeInViewport({ ratio: 1 });
      const box = (await button.boundingBox())!;
      expect(box.width, action).toBeGreaterThanOrEqual(43.5);
      expect(box.height, action).toBeGreaterThanOrEqual(43.5);
    }
    await expectTidy(page);
  });
});
