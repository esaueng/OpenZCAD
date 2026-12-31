import { readFile } from 'node:fs/promises';
import { stepOccurrenceFrames } from './step-occurrence-frames';
import type { Page } from '@playwright/test';
import type { ProjectDocument } from '@openzcad/shared';
import {
  expect,
  expectBodyCount,
  stubAnonymousApi,
  stubApi,
  test,
  WORKSPACE_SESSION_STORAGE_KEY
} from './openzcad-fixtures';

test('visitors can browse, search and filter models on a phone', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Model library' }).click();
  const images = page.locator('.model-grid img');
  await expect(images).toHaveCount(50);
  // Exercise lazy loading right down to the last row.
  for (const image of await images.all()) await image.scrollIntoViewIfNeeded();
  await images.evaluateAll((nodes) =>
    Promise.all(nodes.map((node) => (node as HTMLImageElement).decode()))
  );
  expect(
    await page
      .locator('.model-library')
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  await page.getByRole('button', { name: 'Mounting' }).click();
  await expect(images).toHaveCount(7);
  const search = page.getByRole('searchbox');
  await search.fill('adapter plate');
  await expect(images).toHaveCount(1);
  await expect(page.getByRole('link', { name: /Adapter plate/ })).toBeVisible();
  await search.fill('tray');
  await page.getByRole('button', { name: 'Show all models' }).click();
  await expect(images).toHaveCount(50);
  await page.getByRole('link', { name: /Parts tray/ }).click();
  await expect(
    page.getByRole('button', { name: 'STL', exact: true })
  ).toBeEnabled({ timeout: 30_000 });
  expect(
    await page
      .locator('.model-library')
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  await page.goto('/models/unknown');
  await expect(
    page.getByRole('heading', { name: 'Model not found' })
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Model library' })
  ).toHaveAttribute('href', '/models');
});

test('a guest can find a new enclosure by its use and open a custom copy', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/models');
  await page.getByRole('button', { name: 'Electronics' }).click();
  await expect(page.locator('.model-grid img')).toHaveCount(4);
  await page.getByRole('searchbox').fill('cable  BOX');
  await expect(page.locator('.model-grid img')).toHaveCount(1);
  await page.getByRole('link', { name: /Project box/ }).click();
  await expect(page).toHaveURL(/\/models\/project-box$/);
  await page
    .getByRole('spinbutton', { name: 'Width', exact: true })
    .fill('112.5');
  await page.getByRole('spinbutton', { name: 'Port width' }).fill('25');
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expectBodyCount(page, 1, 30_000);
  expect(await savedModels(page)).toMatchObject([
    { width: '112.5', portWidth: '25' }
  ]);
});

async function download(
  page: Page,
  format: 'STL' | 'STEP',
  stem = 'parts-tray'
) {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: format, exact: true }).click()
  ]);
  expect(file.suggestedFilename()).toBe(stem + '.' + format.toLowerCase());
  return readFile(await file.path(), 'utf8');
}

const store = 'https://esaulabs.com/print/';

test('Printables designs link to their source and order pages', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 375, height: 812 });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await page.goto('/models');
  await button('Printables').click();
  await expect(page.locator('.model-grid img')).toHaveCount(6);
  await page.getByRole('searchbox').fill('Esau TPU');
  await expect(page.locator('.model-grid img')).toHaveCount(1);
  await page.getByRole('link', { name: /Walking Stick Foot/ }).click();
  await expect(button('25 mm')).toHaveAttribute('aria-pressed', 'true');
  const order = page.getByRole('link', { name: /Buy a print from Esau Labs/ });
  await expect(order).toHaveAttribute('target', '_blank');
  await expect(order).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(order).toHaveAttribute(
    'href',
    store + 'walking-stick-foot?size=25'
  );
  await button('30 mm').click();
  await expect(order).toHaveAttribute(
    'href',
    store + 'walking-stick-foot?size=30'
  );
  await expect(
    page.getByRole('link', { name: /Esau Labs on Printables/ })
  ).toHaveAttribute(
    'href',
    'https://www.printables.com/model/359908-walking-stick-foot'
  );
  await page.getByRole('link', { name: /Apple TV 4K Wall Mount/ }).click();
  await expect(button('STEP')).toBeEnabled({ timeout: 30000 });
  await expect(page.getByText(/3rd-generation/)).toBeVisible();
  await expect(order).toHaveAttribute(
    'href',
    store + 'apple-tv-4k-wall-mount?utm_source=openzcad-apple-tv'
  );
});

test('a Printables link selects the published solid for inspection, export and editing', async ({
  page,
  context
}) => {
  await stubAnonymousApi(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 812 });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const order = page.getByRole('link', { name: /Buy a print from Esau Labs/ });
  const path = '/models/hammer-holder-wall-mount';
  await page.goto(path + '?size=41');
  await expect(page.getByText('Choose an available size.')).toBeVisible();
  await expect(button('STEP')).toBeDisabled();
  await expect(button('Copy link')).toBeDisabled();
  await expect(order).toHaveCount(0);
  await button('36 mm').click();
  await expect(order).toHaveAttribute(
    'href',
    store + 'hammer-holder-wall-mount?size=36&utm_source=openzcad-hammer'
  );
  const canvas = page.locator('.is-live canvas');
  await expect(canvas).toBeVisible({ timeout: 30000 });
  await expect(button('3D view')).toHaveAttribute('aria-pressed', 'true');
  await canvas.press('ArrowRight');
  await button('Reset view').click();
  await button('46 mm').click();
  await expect(button('STL')).toBeDisabled();
  await expect(canvas).toBeVisible({ timeout: 30000 });
  await button('Copy link').click();
  await expect(page.getByText('Model link copied.')).toBeVisible();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toBe(new URL(path + '?size=46', page.url()).href);
  await page.goto(url);
  await expect(button('46 mm')).toHaveAttribute('aria-pressed', 'true');
  await expect(order).toHaveAttribute(
    'href',
    store + 'hammer-holder-wall-mount?size=46&utm_source=openzcad-hammer'
  );
  const stem = 'hammer-holder-46mm-v4';
  const step = await download(page, 'STEP', stem);
  expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
  const mesh = await download(page, 'STL', stem);
  expect(mesh).toContain('facet normal');
  await button('Open in editor').click();
  await expectBodyCount(page, 1, 30000);
  expect(await savedModels(page)).toHaveLength(1);
});

test('the Esau Labs pages show the right revisions, fit notes and download names', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/models');
  await page.getByRole('searchbox').fill('LV-H128');
  await page.getByRole('link', { name: /DIY CORE One Filter/ }).click();
  for (const [slug, file, notes] of [
    ['diy-core-one-filter', 'core-one-lv-h128-mount-v7', /restricts airflow/],
    ['easy-classic-clothes-pin', 'easy-clothes-pin-v3', /four perimeters/],
    [
      'security-camera-weather-shield',
      'security-camera-weather-shield-v4',
      /3.5 mm mounting hole/
    ]
  ] as const) {
    await expect(page).toHaveURL(new RegExp('/models/' + slug + '$'));
    await expect(page.getByText(notes)).toBeVisible();
    if (slug === 'easy-classic-clothes-pin')
      await expect(
        page.getByRole('link', { name: /Buy a print from Esau Labs/ })
      ).toContainText('5-pack');
    await expect(
      page.getByRole('link', { name: /Buy a print from Esau Labs/ })
    ).toHaveAttribute('href', 'https://esaulabs.com/print/' + slug);
    await expect(
      page.getByRole('link', { name: /Esau Labs on Printables/ })
    ).toHaveAttribute('href', new RegExp('-' + slug + '$'));
    await expect(
      page.getByRole('button', { name: 'STEP', exact: true })
    ).toBeEnabled({ timeout: 30000 });
    const step = await download(page, 'STEP', file);
    expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
    if (slug === 'diy-core-one-filter')
      await page
        .getByRole('link', { name: /Easy Classic Clothes Pin/ })
        .click();
    if (slug === 'easy-classic-clothes-pin')
      await page
        .getByRole('link', { name: /Security Camera Weather Shield/ })
        .click();
  }
});

test('a guest can share and export only the current valid dimensions', async ({
  page,
  context
}) => {
  await stubAnonymousApi(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/models/parts-tray?width=999&unrelated=value');
  const width = page.getByRole('spinbutton', { name: 'Width' });
  const stl = page.getByRole('button', { name: 'STL', exact: true });
  await expect(width).toHaveAttribute('aria-invalid', 'true');
  await expect(stl).toBeDisabled();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(width).toHaveValue('100');
  await expect(stl).toBeEnabled({ timeout: 30_000 });
  const size = page.locator('.stage-size');
  await expect(size).toHaveText(/^100 × /);
  await width.fill('25');
  await expect(stl).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Open in editor' })
  ).toBeDisabled();
  await width.fill('123.5');
  await expect(stl).toBeEnabled({ timeout: 30_000 });
  await expect(size).toHaveText(/^123.5 × /);
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(
    page.getByText('Link copied with these dimensions.')
  ).toBeVisible();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toBe(new URL('/models/parts-tray?width=123.5', page.url()).href);
  await page.goto(url);
  await expect(width).toHaveValue('123.5');
  const mesh = await download(page, 'STL');
  const xs = Array.from(mesh.matchAll(/vertex\s+(\S+)/g), (m) => Number(m[1]));
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(123.5, 5);
  const step = await download(page, 'STEP');
  expect(step).toContain('ISO-10303-21;');
  expect(step).toContain('MANIFOLD_SOLID_BREP');
});

function savedModels(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('openzcad-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('Cannot open local projects'));
    });
    try {
      const docs = await new Promise<ProjectDocument[]>((resolve, reject) => {
        const request = db
          .transaction('projects')
          .objectStore('projects')
          .getAll();
        request.onsuccess = () => resolve(request.result as ProjectDocument[]);
        request.onerror = () => reject(new Error('Cannot read local projects'));
      });
      return docs.map((doc) => {
        function parameter(name: string) {
          const node = Object.values(doc.nodes).find(
            (n) => n.kind === 'parameter' && n.name === name
          );
          return node?.kind === 'parameter' ? node.expression : null;
        }
        return {
          id: doc.projectId,
          width: parameter('width'),
          portWidth: parameter('port_w'),
          components: doc.assembly?.components.length,
          travel: doc.assembly?.joints.find(
            (joint) => joint.id === 'carriage-joint'
          )?.values[0]
        };
      });
    } finally {
      db.close();
    }
  });
}

test('opening the same recipe twice preserves both editable local projects', async ({
  page
}) => {
  await stubApi(page);
  async function openCopy(width: number) {
    await page.goto('/models/mounting-bracket?width=' + width);
    await page.getByRole('button', { name: 'Open in editor' }).click();
    await expectBodyCount(page, 1, 30_000);
    expect(new URL(page.url()).pathname).toBe('/');
  }
  await openCopy(92);
  const first = await savedModels(page);
  expect(first).toHaveLength(1);
  expect(first[0]?.width).toBe('92');
  await page.goto('/models/spacer');
  await expect(
    page.getByRole('button', { name: 'STL', exact: true })
  ).toBeEnabled({ timeout: 30_000 });
  expect(await savedModels(page)).toEqual(first);
  expect(
    await page.evaluate(
      (key) =>
        (
          JSON.parse(sessionStorage.getItem(key) ?? '{}') as {
            activeProjectId?: string;
          }
        ).activeProjectId,
      WORKSPACE_SESSION_STORAGE_KEY
    )
  ).toBe(first[0]?.id);
  await openCopy(120);
  const both = await savedModels(page);
  expect(both).toHaveLength(2);
  expect(both).toContainEqual(first[0]);
  expect(both.map((doc) => doc.width)).toContain('120');
  await page.reload();
  await expectBodyCount(page, 1, 30_000);
});

test('a model opens in live 3D and follows a slider while it moves', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.goto('/models');
  let loads = 0;
  page.on('load', () => loads++);
  await page.getByRole('button', { name: 'Storage' }).click();
  await page.getByRole('searchbox').fill('tray');
  await page.getByRole('link', { name: /Parts tray/ }).click();
  await expect(page.locator('.is-live canvas')).toBeVisible({
    timeout: 30_000
  });
  const size = page.locator('.stage-size');
  await expect(size).toHaveText(/^100 × /);

  const slider = page.getByRole('slider', { name: 'Adjust width' });
  const track = (await slider.boundingBox())!;
  const y = track.y + track.height / 2;
  await page.mouse.move(track.x + track.width / 2, y);
  await page.mouse.down();
  // The button stays down: each new size is drawn during the drag.
  await page.mouse.move(track.x + 1, y, { steps: 4 });
  const width = page.getByRole('spinbutton', { name: 'Width', exact: true });
  await expect(size).toHaveText(
    new RegExp('^' + (await width.inputValue()) + ' × ')
  );
  const small = await size.textContent();
  await page.mouse.move(track.x + track.width - 1, y, { steps: 4 });
  await expect(size).toHaveText(
    new RegExp('^' + (await width.inputValue()) + ' × ')
  );
  expect(await size.textContent()).not.toBe(small);
  await page.mouse.up();
  await expect(
    page.getByRole('button', { name: 'STL', exact: true })
  ).toBeEnabled({ timeout: 30_000 });

  // The library's own pages share one document, and one geometry kernel.
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveValue('tray');
  await expect(page.getByRole('button', { name: 'Storage' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Parts tray' })).toBeVisible();
  expect(loads).toBe(0);
  await expect(page.locator('.is-live canvas')).toBeVisible({
    timeout: 30_000
  });
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expectBodyCount(page, 1, 30_000);
  await page.goBack();
  await expect(
    page.getByRole('heading', { name: 'Model library' })
  ).toBeVisible();
});

test('a model page opens without a flash of another screen or an empty stage', async ({
  page
}) => {
  await stubAnonymousApi(page);
  // Looks at every frame, from the first one.
  await page.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seen });
    const look = () => {
      if (document.body?.innerText.includes('Restoring workspace'))
        seen.add('workspace');
      const [canvas, picture] = ['canvas', 'img'].map((tag) => {
        const layer = document.querySelector('.live-stage.is-live ' + tag);
        return layer && getComputedStyle(layer);
      });
      if (canvas?.opacity === '1') seen.add('solid');
      else if (canvas)
        seen.add(picture?.visibility === 'visible' ? 'both' : 'empty');
      requestAnimationFrame(look);
    };
    look();
  });
  const open = page.locator('.is-live canvas');
  await page.goto('/models/hammer-holder');
  await expect(open).toHaveCSS('opacity', '1', { timeout: 30_000 });
  await expect(page.locator('.live-stage img')).toBeHidden();
  // Everything is at hand the second time, as in a visitor's own reload.
  await page.reload();
  await expect(open).toHaveCSS('opacity', '1', { timeout: 30_000 });
  const seen = await page.evaluate(() => [
    ...(window as unknown as { seen: Set<string> }).seen
  ]);
  expect(seen).toContain('solid');
  expect(seen).not.toContain('workspace');
  expect(seen).not.toContain('empty');
});

test('the settings arrive without moving the picture or dimming a control', async ({
  page
}) => {
  await stubAnonymousApi(page);
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/assets/ModelCustomizer*.js', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/models/linear-slide');
  const picture = page.locator('.live-stage img');
  await expect(picture).toBeVisible();
  await expect(page.locator('.model-views')).toHaveCount(0);
  const before = await picture.boundingBox();
  arrive();
  await expect(page.locator('.model-views')).toBeVisible();
  expect(await picture.boundingBox()).toEqual(before);
  // Each is off until the model is drawn, which is usually sooner than this.
  const dimmed = await page
    .locator('.model-library :is(button, select)')
    .evaluateAll((controls) =>
      controls
        .filter((control) => {
          const twin = control.cloneNode(true) as HTMLButtonElement;
          const at = (disabled: boolean, ms: number) => {
            twin.disabled = disabled;
            getComputedStyle(twin).getPropertyValue('opacity');
            for (const fade of twin.getAnimations()) fade.currentTime = ms;
            return getComputedStyle(twin).opacity;
          };
          control.after(twin);
          const seen = [at(true, 300), at(false, 5000), at(true, 300)];
          twin.remove();
          return seen.some((opacity) => opacity !== '1');
        })
        .map((control) => control.textContent)
    );
  expect(dimmed).toEqual([]);
});

test('a model is drawn where its picture was, with hidden lines on request', async ({
  page
}) => {
  await stubAnonymousApi(page);
  /** The outer edges of whatever the stage shows, in pixels. */
  const outline = async () => {
    const png = await page
      .locator('.live-stage')
      .screenshot({ omitBackground: true });
    return page.evaluate(async (data) => {
      const file = await fetch('data:image/png;base64,' + data);
      const image = await createImageBitmap(await file.blob());
      const { width, height } = image;
      const paint = new OffscreenCanvas(width, height).getContext('2d')!;
      paint.drawImage(image, 0, 0);
      const { data: rgba } = paint.getImageData(0, 0, width, height);
      const box = [width, height, 0, 0];
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i]! < 128) continue;
        const x = ((i - 3) / 4) % width;
        const y = Math.floor((i - 3) / 4 / width);
        box[0] = Math.min(box[0]!, x);
        box[1] = Math.min(box[1]!, y);
        box[2] = Math.max(box[2]!, x);
        box[3] = Math.max(box[3]!, y);
      }
      return box;
    }, png.toString('base64'));
  };
  // One framed by the stage's height, and one by its width.
  for (const slug of ['hammer-holder', 'linear-slide']) {
    await page.goto('/models/' + slug);
    await expect(page.locator('.is-live canvas')).toBeVisible({
      timeout: 30_000
    });
    // The model alone: the switch looks different when it is on.
    await page.addStyleTag({
      content: `.live-stage * { transition: none !important; }
        .live-stage > :not(canvas, img) { opacity: 0 !important; }`
    });
    const toggle = page.getByRole('button', { name: 'Hidden lines' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    const stage = page.locator('.live-stage');
    const plain = await stage.screenshot();
    const isPlain = async () => (await stage.screenshot()).equals(plain);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(isPlain).toBe(false);
    await toggle.click();
    await expect.poll(isPlain).toBe(true);
    await page.addStyleTag({
      content: `html, body, body * { background: none !important; }
        .live-stage > :not(canvas, img) { display: none !important; }`
    });
    const solid = await outline();
    await page.addStyleTag({
      content: `.live-stage canvas { opacity: 0 !important; }
        .live-stage img { visibility: visible !important; }`
    });
    const picture = await outline();
    for (const [side, at] of solid.entries())
      expect(Math.abs(picture[side]! - at)).toBeLessThanOrEqual(3);
  }
});

test('a count slider keeps up with the pointer and settles on a notch', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/models/gridfinity-bin');
  const slider = page.getByRole('slider', {
    name: 'Adjust width in grid units'
  });
  const width = page.getByRole('spinbutton', { name: 'Width in grid units' });
  await expect(page.locator('.is-live canvas')).toBeVisible({
    timeout: 30_000
  });
  const row = page.locator('.model-field').filter({ has: slider });
  const middle = async (selector: string, nth = 0) => {
    const box = (await row.locator(selector).nth(nth).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const from = await middle('.slider-handle');
  const next = await middle('.slider-notch', 2);
  const gap = next.x - from.x;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + gap * 0.45, from.y, { steps: 6 });
  // Between two notches: the handle is under the pointer, the size is not yet.
  await expect
    .poll(async () => (await middle('.slider-handle')).x)
    .toBeGreaterThan(from.x + gap * 0.3);
  await expect(width).toHaveValue('2');
  await page.mouse.move(from.x + gap * 0.7, from.y, { steps: 4 });
  await expect(width).toHaveValue('3');
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs((await middle('.slider-handle')).x - next.x))
    .toBeLessThan(1);
  // Focused for the arrow keys, with no ring until one is used.
  await expect(slider).toBeFocused();
  const ring = () =>
    row
      .locator('.slider-handle')
      .evaluate((el) => getComputedStyle(el).boxShadow.split('rgb').length - 1);
  await expect.poll(ring).toBe(1);
  await page.keyboard.press('ArrowRight');
  await expect(width).toHaveValue('4');
  await expect.poll(ring).toBe(2);
  await row.locator('.slider-mark', { hasText: '1' }).click();
  await expect(width).toHaveValue('1');
});

test('Back to projects shows the shelf even with a remembered editor', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.goto('/models/spacer');
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expectBodyCount(page, 1, 30_000);
  const saved = await savedModels(page);
  expect(saved).toHaveLength(1);

  await page.goto('/models');
  await page.getByText('Back to projects', { exact: true }).click();
  await expect(page.getByLabel('Project name')).toBeVisible();
  await expect(page.locator('.start-tile-project')).toContainText('Spacer');
  expect(new URL(page.url()).pathname).toBe('/');
  await page.reload();
  await expect(page.locator('.start-tile-project')).toContainText('Spacer');
  expect(await savedModels(page)).toEqual(saved);
});

test('a guest can pose, explode, export and open a complete linear slide', async ({
  page,
  context
}) => {
  await stubAnonymousApi(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 850 });
  await page.goto('/models');
  await page.getByRole('button', { name: 'Assemblies' }).click();
  await expect(page.locator('.model-grid img')).toHaveCount(6);
  await page.getByRole('searchbox').fill('assembly rod');
  await expect(page.locator('.model-grid img')).toHaveCount(1);
  await page.getByRole('link', { name: /Linear slide/ }).click();
  const step = page.getByRole('button', { name: 'STEP', exact: true });
  await expect(step).toBeEnabled({ timeout: 30_000 });
  const canvas = page.locator('.is-live canvas');
  await expect(canvas).toBeVisible();
  const initial = await canvas.screenshot();
  const travel = page.getByRole('spinbutton', { name: 'Travel' });
  await travel.fill('61');
  await expect(step).toBeDisabled();
  await page.getByRole('slider', { name: 'Adjust travel' }).press('End');
  await expect(travel).toHaveValue('60');
  await expect(step).toBeEnabled();
  await expect
    .poll(async () => (await canvas.screenshot()).equals(initial))
    .toBe(false);
  const extended = await canvas.screenshot();
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(
    page.getByText('Link copied with these dimensions.')
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    new URL('/models/linear-slide?position=60', page.url()).href
  );

  await page.getByRole('button', { name: 'Exploded' }).click();
  await expect(step).toBeEnabled();
  await expect
    .poll(async () => (await canvas.screenshot()).equals(extended))
    .toBe(false);
  expect(
    await page
      .locator('.model-library')
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  const whole = await download(page, 'STEP', 'linear-slide');
  expect(whole.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(5);
  expect(whole.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE/g)).toHaveLength(5);
  expect(stepOccurrenceFrames(whole).map((frame) => frame.origin)).toEqual([
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [-60, 0, 0]
  ]);
  await page
    .getByRole('combobox', { name: 'Download scope' })
    .selectOption('carriage');
  const single = await download(page, 'STEP', 'linear-slide-carriage');
  expect(single.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
  const mesh = await download(page, 'STL', 'linear-slide-carriage');
  const xs = Array.from(mesh.matchAll(/vertex\s+(\S+)/g), (m) => Number(m[1]));
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(40, 5);
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expect(
    page.getByRole('button', { name: 'Assemble', exact: true })
  ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await expect(
    page.getByRole('complementary', { name: 'Assembly' })
  ).toContainText('Carriage');
  expect(await savedModels(page)).toMatchObject([
    { components: 5, travel: 60 }
  ]);
});

test('turning a gear leaves the plate it runs on in place', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.goto('/models/spur-gear-drive');
  const canvas = page.locator('.is-live canvas');
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'STEP' })).toBeEnabled({
    timeout: 30_000
  });
  const { x, y, width, height } = (await canvas.boundingBox())!;
  const look = (left: number, top: number, w: number, h: number) =>
    page.screenshot({
      // Past the view's fade in.
      animations: 'disabled',
      clip: {
        x: Math.round(x + left * width),
        y: Math.round(y + top * height),
        width: Math.round(w * width),
        height: Math.round(h * height)
      }
    });
  // Below the lowest teeth.
  const corner = () => look(0.45, 0.78, 0.35, 0.1);
  // On the wheel's face, clear of its teeth, where only its mark passes.
  const face = () => look(0.48, 0.408, 0.045, 0.03);
  const before = { corner: await corner(), face: await face() };
  // One whole tooth on from 18, which looks the same but for the marks.
  await page.getByRole('spinbutton', { name: 'Pinion angle' }).fill('36');
  await expect.poll(async () => (await face()).equals(before.face)).toBe(false);
  expect((await corner()).equals(before.corner)).toBe(true);
});

test('a stock holder opens a custom rack, with nothing to buy off the hosted app', async ({
  page
}) => {
  await stubAnonymousApi(page);
  await page.goto('/models/hammer-holder-wall-mount?size=46');
  await page.getByRole('link', { name: /Customize the fit/ }).click();
  const setting = (name: string) => page.getByRole('spinbutton', { name });
  await expect(setting('Handle clearance')).toHaveValue('46');
  await expect(setting('Clear depth')).toHaveValue('44');
  await expect(setting('Screw spacing')).toHaveValue('40');
  await expect(page.locator('.print-order')).toHaveCount(0);
  await setting('Hammer count').fill('2');
  await setting('Handle clearance').fill('38.5');
  await expect(page.getByText(/Hammer centers are 161.5/)).toBeVisible();
  const step = await download(page, 'STEP', 'hammer-holder');
  expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expectBodyCount(page, 1, 30000);
});

test('a visitor buys a custom part as a print from the hosted app', async ({
  page,
  baseURL
}) => {
  // Only the hosted hostnames offer prints, so serve this build as one.
  const site = 'https://zcad.app';
  await page.route(site + '/**', async (route) => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({
      response: await route.fetch({ url: baseURL + pathname + search })
    });
  });
  await stubAnonymousApi(page);
  const orders: { model: string | null; file: string }[] = [];
  const orderPage = 'https://esaulabs.com/print/custom?part=20261230-a1';
  await page.route('**/api/print-orders?*', async (route) => {
    orders.push({
      model: new URL(route.request().url()).searchParams.get('model'),
      file: route.request().postData() ?? ''
    });
    await route.fulfill({ status: 201, json: { url: orderPage } });
  });
  await page.route('https://esaulabs.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Order</h1>' })
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(site + '/models/hammer-holder?opening=40');
  const opening = page.getByRole('spinbutton', { name: 'Handle clearance' });
  const buy = page.getByRole('button', { name: /Buy this print/ });
  // The solid itself; the lines before it carry the time.
  const solid = (step: string) => step.slice(step.indexOf('DATA;'));
  await expect(buy).toBeEnabled({ timeout: 30_000 });
  const first = solid(await download(page, 'STEP', 'hammer-holder'));
  await opening.fill('38.5');
  await expect(buy).toBeEnabled({ timeout: 30_000 });
  const chosen = solid(await download(page, 'STEP', 'hammer-holder'));
  expect(chosen).not.toBe(first);
  expect((await buy.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(
    page
      .locator('p', { hasText: 'sends the part’s STEP file' })
      .getByRole('link')
  ).toHaveAttribute('href', '/privacy#printed-parts');
  await buy.click();
  await expect(page).toHaveURL(orderPage);
  expect(orders).toHaveLength(1);
  expect(orders[0]!.model).toMatch(
    /^\/models\/hammer-holder\?opening=38\.5&reach=[\d.]+&/
  );
  expect(orders[0]!.file).toMatch(/^ISO-10303-21;/);
  expect(orders[0]!.file.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(1);
  expect(solid(orders[0]!.file)).toBe(chosen);
  await page.goBack();
  await expect(opening).toHaveValue('38.5');
  // The Printables designs keep their own shop pages, and assemblies have none.
  await page.goto(site + '/models/walking-stick-foot');
  await expect(
    page.getByRole('link', { name: /Buy a print from Esau Labs/ })
  ).toBeVisible();
  await expect(buy).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('guests can inspect, share and export a divided magnetic bin with optional counts', async ({
  page,
  context
}) => {
  await stubAnonymousApi(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 812 });
  const metrics: string[] = [];
  await page.route('**/api/glimpse/usage', async (route) => {
    const { event, bucket } = route.request().postDataJSON() as {
      event: string;
      bucket: string;
    };
    metrics.push(event + ' ' + bucket);
    await route.fulfill({ status: 204 });
  });
  await page.goto('/models/gridfinity-bin?magnets=2');
  const stl = page.getByRole('button', { name: 'STL', exact: true });
  await expect(stl).toBeDisabled();
  const magnets = page
    .getByRole('radiogroup', { name: 'Magnet pockets' })
    .getByRole('radio', { name: 'Include' });
  await magnets.check();
  await expect(stl).toBeEnabled({ timeout: 30000 });
  expect(metrics).toEqual([]);
  await page
    .getByRole('checkbox', { name: 'Share anonymous library counts' })
    .check();
  await page.getByRole('spinbutton', { name: 'Depth in grid units' }).fill('2');
  await page.getByRole('spinbutton', { name: 'Compartment rows' }).fill('3');
  await expect(page.locator('.stage-size')).toHaveText('83.5 × 83.5 × 42 mm');
  await page.locator('.is-live canvas').press('ArrowUp');
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByText(/Link copied with/)).toBeVisible();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toContain('/models/gridfinity-bin?deep=2&rows=3&magnets=1');
  expect(await download(page, 'STL', 'gridfinity-bin')).toContain(
    'facet normal'
  );
  await expect.poll(() => metrics).toContain('library_custom_export bin');
  expect(metrics).toContain('library_view bin');
  expect(metrics).toContain('library_stl bin');
  expect(
    metrics.filter((event) => event === 'library_customize bin')
  ).toHaveLength(1);
  expect(
    await page
      .locator('.model-library')
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  await page.goto(url);
  await expect(magnets).toBeChecked();
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expectBodyCount(page, 1, 30000);
  await expect.poll(() => metrics).toContain('library_editor bin');
});

test('leaving a model stops its pending editor copy', async ({ page }) => {
  await stubAnonymousApi(page);
  await page.goto('/models');
  await page.getByRole('link', { name: /Parts tray/ }).click();
  const open = page.getByRole('button', { name: 'Open in editor' });
  await expect(open).toBeEnabled({ timeout: 30_000 });
  // Back in the same task as the click, so the copy cannot be saved first.
  await open.evaluate((button: HTMLButtonElement) => {
    button.click();
    history.back();
  });
  const catalog = page.getByRole('heading', { name: 'Model library' });
  await expect(catalog).toBeVisible();
  // Long enough for the copy to have opened over the catalog.
  await page.waitForTimeout(1_500);
  await expect(catalog).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/models');
  await page.getByRole('link', { name: /Spacer/ }).click();
  await expect(page.getByRole('heading', { name: 'Spacer' })).toBeVisible();
});

test('the categories make whole rows at every width', async ({ page }) => {
  await stubAnonymousApi(page);
  await page.goto('/models');
  const tabs = page.locator('.model-filters button');
  await expect(tabs).toHaveCount(9);
  const rows = () =>
    tabs.evaluateAll((nodes) => {
      const tops = nodes.map((node) =>
        Math.round(node.getBoundingClientRect().top)
      );
      return [...new Set(tops)].map(
        (top) => tops.filter((other) => other === top).length
      );
    });
  for (const [width, expected] of [
    [360, [3, 3, 3]],
    [390, [3, 3, 3]],
    [768, [9]],
    [1440, [9]]
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(rows, `${width}px`).toEqual(expected);
  }
});

test('a model’s values share a column and its end marks meet the rail', async ({
  page
}) => {
  await stubAnonymousApi(page);
  // Units of no, two and one character.
  await page.goto('/models/spur-gear-drive');
  const values = page.locator('.model-value');
  await expect(values.first()).toBeVisible();
  const boxes = (selector: string) =>
    page.locator(selector).evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, right } = node.getBoundingClientRect();
        return { left: Math.round(left), right: Math.round(right) };
      })
    );
  const columns = await boxes('.model-value');
  expect(columns.length).toBeGreaterThan(2);
  expect(new Set(columns.map(({ left }) => left)).size).toBe(1);
  const [track] = await boxes('.slider-track');
  const marks = await boxes('.slider-scale.is-ends .slider-mark');
  expect(marks[0]!.left).toBe(track!.left);
  expect(marks[1]!.right).toBe(track!.right);

  // Held upright, a tablet has the model over its settings, two to a row.
  await page.setViewportSize({ width: 768, height: 1024 });
  const stage = (await page.locator('.live-stage').boundingBox())!;
  const settings = (await page.locator('.model-settings').boundingBox())!;
  expect(stage.y + stage.height).toBeLessThanOrEqual(settings.y);
  expect(
    new Set((await boxes('.model-field')).map(({ left }) => left)).size
  ).toBe(2);
});
