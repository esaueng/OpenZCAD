/* global Buffer, URL, console, createImageBitmap, document, fetch, process, requestAnimationFrame, window */
/**
 * Takes the model library's pictures (apps/web/public/models/<slug>.webp)
 * from its own live 3D view, for the catalog's cards and to hold a model's
 * place until its page can draw it. Run it after a model's default look
 * changes, against a build of the current code:
 *
 *   pnpm --filter @openzcad/web build
 *   pnpm --filter @openzcad/web preview --port 5199
 *   node scripts/library-pictures.mjs http://localhost:5199 [slug ...]
 *
 * Without slugs it takes all but the Printables photos. The solid replaces
 * the picture in place, so nothing may move when it does. The live view
 * frames a model by the stage's height or its width, whichever runs out
 * first; a picture as wide and high as those two limits, fitted to the stage
 * with `object-fit: contain`, is framed the same at every stage size.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

/** CSS pixels, near the stage's own size so outlines weigh the same. */
const SIDE = 560;
const SCALE = 1.25;
const PAGES = 4;

const [base, ...asked] = process.argv.slice(2);
if (!base) throw new Error('Name the server: library-pictures.mjs <url>');

const folder = new URL('../apps/web/public/models/', import.meta.url);
const catalog = await readFile(
  new URL('../apps/web/src/lib/printablesModels.ts', import.meta.url),
  'utf8'
);
const browser = await chromium.launch({
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader'
  ]
});
const context = await browser.newContext({
  viewport: { width: 1300, height: 1300 },
  deviceScaleFactor: SCALE
});
// Drawing without a GPU is slow on a busy machine.
context.setDefaultTimeout(120_000);
await context.addInitScript(() => {
  // The production renderer, even from an end-to-end build.
  window.__ozFullRender = true;
});
await context.route('**/api/**', (route) =>
  route.fulfill({ status: 401, json: {} })
);

async function slugs() {
  const page = await context.newPage();
  await page.goto(base + '/models');
  await page.locator('.model-grid a').first().waitFor();
  const all = await page
    .locator('.model-grid a')
    .evaluateAll((links) => links.map((a) => a.pathname.split('/').at(-1)));
  await page.close();
  return all.filter((slug) => !catalog.includes(`'${slug}'`));
}

/** The solid alone on a stage this size, as the page would open it. */
async function shoot(page, width, height) {
  await page.locator('.live-stage').evaluate(
    (stage, [w, h]) => {
      stage.style.width = w + 'px';
      stage.style.height = h + 'px';
    },
    [width, height]
  );
  await page.locator('.live-stage canvas').evaluate(async (canvas) => {
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    await frame();
    document.querySelector('[aria-label="Reset view"]').click();
    await frame();
    await frame();
    if (!canvas.width) throw new Error('Nothing was drawn.');
  });
  const png = await page
    .locator('.live-stage')
    .screenshot({ omitBackground: true });
  return page.evaluate(async (data) => {
    const blob = await (await fetch('data:image/png;base64,' + data)).blob();
    const image = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const paint = canvas.getContext('2d');
    paint.drawImage(image, 0, 0);
    const { data: rgba } = paint.getImageData(0, 0, image.width, image.height);
    let top = image.height;
    let bottom = 0;
    for (let i = 3; i < rgba.length; i += 4)
      if (rgba[i] > 127) {
        const y = Math.floor(i / 4 / image.width);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + 1);
      }
    return {
      drawn: bottom - top,
      webp: canvas.toDataURL('image/webp', 0.86).split(',')[1]
    };
  }, png.toString('base64'));
}

async function take(page, slug) {
  await page.goto(base + '/models/' + slug);
  await page.locator('.is-live canvas').waitFor();
  await page.addStyleTag({
    content: `
      html, body, body * { background: none !important; }
      .model-library { visibility: hidden; }
      .model-detail .live-stage {
        position: fixed; inset: 0 auto auto 0; visibility: visible;
        border-radius: 0; padding: 0;
      }
      .model-detail .live-stage > canvas { height: 100%; }
      .live-stage > :not(canvas) { display: none !important; }
      *, .live-stage canvas { transition: none !important; }`
  });
  const wide = await shoot(page, SIDE * 2, SIDE);
  const tall = await shoot(page, SIDE, SIDE * 2);
  if (!wide.drawn || !tall.drawn) throw new Error(slug + ' was not drawn.');
  const aspect = wide.drawn / tall.drawn;
  const width = Math.round(SIDE * Math.sqrt(aspect));
  const height = Math.round(SIDE / Math.sqrt(aspect));
  const { webp } = await shoot(page, width, height);
  const file = Buffer.from(webp, 'base64');
  await writeFile(new URL(slug + '.webp', folder), file);
  console.log(
    slug,
    width + ' × ' + height,
    Math.round(file.length / 1024) + ' kB'
  );
}

const all = await slugs();
const others = asked.filter((slug) => !all.includes(slug));
if (others.length) {
  await browser.close();
  throw new Error('No picture to take of: ' + others.join(', '));
}
const queue = asked.length ? asked : all;
await Promise.all(
  Array.from({ length: PAGES }, async () => {
    const page = await context.newPage();
    for (let slug = queue.shift(); slug; slug = queue.shift())
      await take(page, slug);
  })
);
await browser.close();
