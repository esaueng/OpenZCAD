import type { Page } from '@playwright/test';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  importStepBody,
  transformBody
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../../packages/kernel-adapter/src/remus-runtime';
import { transformMatrix } from '../../packages/kernel-adapter/src/exact-math';
import { steppedCylinderDocument } from '../support/stepped-cylinder';
import { splitRimCylinderDocument } from '../support/split-rim-cylinder';
import {
  createPrimitiveInPlace,
  test,
  expect,
  stubApi,
  expectConsumedBodyCount,
  waitForStillViewport,
  blendEdgesInPlace
} from './openzcad-fixtures';

for (const dimension of ['radius', 'height', 'bottom-height'] as const) {
  test(
    `rounded cylinder ${dimension} follows the drag without worker rebuilds and restores on cancel`,
    // The radius case broke twice with only full runs to see it: once when
    // the outline's cache outgrew the projection's budget, once when a
    // filleted wall was routed to a local resize. Both left every other
    // suite green, so it runs in PR CI.
    dimension === 'radius' ? { tag: '@ci-smoke' } : {},
    async ({ page }) => {
      // Three exact rebuilds (commit, undo, refused fillet) plus two preview
      // passes. On hosted 2-core software-GL runners the radius and height
      // cases ran out of 90 s at varying late steps after #430 and #433; the
      // no-rebuild and restore assertions are unchanged.
      test.setTimeout(180_000);
      const { canvas, errors } = await setupRoundedCylinder(
        page,
        dimension === 'bottom-height'
      );
      const select = () =>
        selectHandle(canvas, 'openzcad:e2e-select-cylinder', {
          surface:
            dimension === 'radius'
              ? 'wall'
              : dimension === 'bottom-height'
                ? 'bottom-cap'
                : 'top-cap'
        });
      const syncs = () =>
        page.evaluate(
          () => (window as typeof window & { editSyncs: number }).editSyncs
        );
      const proxyAttribute =
        dimension === 'radius'
          ? 'data-e2e-cylinder-proxy-radius'
          : 'data-e2e-height-proxy-offset';
      const axis = dimension === 'radius' ? 0 : 2;
      const original =
        dimension === 'radius' ? 70 : dimension === 'bottom-height' ? 0 : 22;
      const extent = dimension === 'bottom-height' ? 'min' : 'max';
      const expectedExtent = (value: number) =>
        dimension === 'radius'
          ? value
          : dimension === 'bottom-height'
            ? -value
            : original + value;
      await select();
      if (dimension === 'radius') {
        // The rail names the quantity the drag and keypad enter: Ø by
        // default, so the wall's edit reads Diameter, not Radius.
        const selection = page.getByRole('toolbar', { name: 'Feature tools' });
        await expect(
          selection.getByRole('button', {
            name: 'Selection: Diameter',
            exact: true
          })
        ).toBeVisible();
        await expect(
          selection.getByRole('button', {
            name: 'Selection: Radius',
            exact: true
          })
        ).toHaveCount(0);
      }
      await fitClearOfCard(page, canvas);
      const originalBounds = await rendered(canvas);

      for (const outcome of ['cancel', 'commit'] as const) {
        const handle = await select();
        const bounds = (await canvas.boundingBox())!;
        const count = await syncs();
        await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
        await page.mouse.down();
        for (const change of [4, 8, 10]) {
          await page.mouse.move(
            bounds.x + handle.x + handle.dx * handle.scale * change,
            bounds.y + handle.y + handle.dy * handle.scale * change,
            { steps: 4 }
          );
          await expect(canvas).toHaveAttribute(proxyAttribute, /.+/);
          const value = Number(await canvas.getAttribute(proxyAttribute));
          await expect
            .poll(async () => (await rendered(canvas))[extent][axis]!)
            .toBeCloseTo(expectedExtent(value), 3);
        }
        await expect(
          page.getByText('Preview · exact on release', { exact: true })
        ).toHaveCount(0);
        expect(await syncs()).toBe(count);
        if (dimension === 'radius')
          await expect(page.locator('.workspace-step-chip')).toHaveText(
            'Release to check'
          );
        if (outcome === 'cancel') {
          await page.keyboard.press('Escape');
          await page.mouse.up();
          await expect(canvas).not.toHaveAttribute(proxyAttribute, /.+/);
          expect(await rendered(canvas)).toEqual(originalBounds);
          expect(await syncs()).toBe(count);
        } else {
          const value = Number(await canvas.getAttribute(proxyAttribute));
          await page.mouse.up();
          await expect(page.getByRole('contentinfo')).toContainText(
            dimension === 'radius' ? 'Adjusted cylinder diameter' : 'height set'
          );
          await expect(canvas).not.toHaveAttribute(proxyAttribute, /.+/);
          await expect
            .poll(async () => (await rendered(canvas))[extent][axis]!)
            .toBeCloseTo(expectedExtent(value), 3);
          await expect(page.locator('.feature-row')).toHaveCount(
            dimension === 'bottom-height' ? 3 : 2
          );
          if (dimension === 'bottom-height')
            expect((await rendered(canvas)).max[2]).toBeCloseTo(22, 3);
          await page
            .getByRole('button', { name: 'Undo', exact: true })
            .evaluate((element) => (element as HTMLButtonElement).click());
          await expect
            .poll(async () => (await rendered(canvas))[extent][axis]!)
            .toBeCloseTo(original, 3);
        }
      }
      const handle = await select();
      const bounds = (await canvas.boundingBox())!;
      await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
      await page.mouse.down();
      await page.keyboard.down('Shift');
      // Enter the proxy first, then shrink through the rim's valid range.
      for (const change of [
        4,
        1 - (dimension === 'bottom-height' ? 22 : original)
      ]) {
        await page.mouse.move(
          bounds.x + handle.x + handle.dx * handle.scale * change,
          bounds.y + handle.y + handle.dy * handle.scale * change,
          { steps: 4 }
        );
      }
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(page.getByRole('contentinfo')).toContainText(
        'Fillet could not be created'
      );
      await expect(canvas).not.toHaveAttribute(proxyAttribute, /.+/);
      await expect
        .poll(async () => (await rendered(canvas))[extent][axis]!)
        .toBeCloseTo(original, 3);
      await expect(page.locator('.feature-row')).toHaveCount(2);
      await expect(page.getByTitle('Feature failed to build')).toHaveCount(0);
      expect(errors).toEqual([]);
    }
  );
}

test('rounded cylinder rapid bottom, top, and radius edits survive reload', async ({
  page
}) => {
  // The drag specs' budget: this one also reframes clear of the lane's card
  // and reloads, about 100 s on a loaded runner.
  test.setTimeout(180_000);
  const { canvas, errors } = await setupRoundedCylinder(page, true);
  let framed = false;
  for (const [surface, change, minZ, maxZ, radius] of [
    ['bottom-cap', 5, -5, 22, 70],
    ['bottom-cap', 5, -10, 22, 70],
    ['top-cap', 5, -10, 27, 70],
    ['wall', 5, -10, 27, 75]
  ] as const) {
    await canvas.evaluate(
      (element, surface) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-cylinder', {
            detail: { surface }
          })
        ),
      surface
    );
    await expect(canvas).toHaveAttribute(
      'data-e2e-chip-anchor-rig',
      surface === 'wall' ? 'cylinder-radius' : 'offset-face'
    );
    // The Selection card names the pick; a pick opens no inspector.
    await expect(
      page.locator('.selection-readout .selection-callout-name')
    ).toContainText(
      surface === 'bottom-cap'
        ? 'Bottom face'
        : surface === 'top-cap'
          ? 'Top face'
          : 'Cylindrical face'
    );
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    // Each card stands in the same lane, so one Fit frames every step.
    if (framed) await expectHandleOnCanvas(canvas);
    else await fitClearOfCard(page, canvas);
    framed = true;
    const handle = await canvas.evaluate((element) => ({
      x: Number(element.dataset.e2eHandleX),
      y: Number(element.dataset.e2eHandleY),
      dx: Number(element.dataset.e2eHandleDx),
      dy: Number(element.dataset.e2eHandleDy),
      scale: Number(element.dataset.e2eHandlePixelsPerUnit)
    }));
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
    await page.mouse.down();
    await page.mouse.move(
      bounds.x + handle.x + handle.dx * handle.scale * change,
      bounds.y + handle.y + handle.dy * handle.scale * change
    );
    await page.mouse.up();
    await expect
      .poll(async () => (await rendered(canvas)).min[2]!)
      .toBeCloseTo(minZ, 2);
    await expect
      .poll(async () => (await rendered(canvas)).max[2]!)
      .toBeCloseTo(maxZ, 2);
    await expect
      .poll(async () => (await rendered(canvas)).max[0]!)
      .toBeCloseTo(radius, 2);
    await expect(page.locator('.feature-row')).toHaveCount(3);
    await expect(page.getByTitle('Feature failed to build')).toHaveCount(0);
    // A committed edit leaves what it moved selected and armed: the moved
    // cap, or the resized wall (handing the body back swapped the wall's
    // card for the body's the moment a radius drag applied).
    await expect(canvas).toHaveAttribute(
      'data-e2e-chip-anchor-rig',
      surface === 'wall' ? 'cylinder-radius' : 'offset-face'
    );
  }
  await page.getByTitle('Back to projects').click();
  await page
    .locator('.start-tile-open', { hasText: 'Rounded cylinder preview' })
    .click();
  await expect(page.locator('.feature-row')).toHaveCount(3);
  await page.reload();
  await expect(page.locator('.feature-row')).toHaveCount(3);
  // The rows come back before the reloaded viewer listens and draws the
  // body; until then a render probe would wait forever (#2756).
  await expect
    .poll(() => renderedOnceReady(canvas), { timeout: 30_000 })
    .not.toBeNull();
  await expect
    .poll(async () => (await rendered(canvas)).min[2]!)
    .toBeCloseTo(-10, 2);
  await expect
    .poll(async () => (await rendered(canvas)).max[2]!)
    .toBeCloseTo(27, 2);
  await expect
    .poll(async () => (await rendered(canvas)).max[0]!)
    .toBeCloseTo(75, 2);
  await test.info().attach('bottom-top-radius-after-reload', {
    body: await page.screenshot({
      path: test.info().outputPath('bottom-top-radius.png')
    }),
    contentType: 'image/png'
  });
  expect(errors).toEqual([]);
});

test('a radius taken again while its release validates lands once, and Escape keeps the let-go radius', async ({
  page
}) => {
  test.setTimeout(180_000);
  // Holds each exact check (a tagged sync) in the page, so the hand provably
  // takes the handle again before the release's check has answered.
  await page.addInitScript(() => {
    const scope = window as typeof window & {
      holdChecks: boolean;
      heldChecks: (() => void)[];
    };
    scope.holdChecks = false;
    scope.heldChecks = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      const posted = message as { type?: string; requestId?: string } | null;
      const forward = () =>
        send.call(this, message, transfer as StructuredSerializeOptions);
      if (
        scope.holdChecks &&
        posted?.type === 'sync' &&
        posted.requestId !== undefined
      ) {
        scope.heldChecks.push(forward);
        return;
      }
      return forward();
    };
  });
  // A plain wall: the viewport draws its radius proxy (a rounded one is
  // drawn by the exact preview instead).
  await stubApi(page, { commandFoldClosed: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByLabel('Project name').fill('Retaken cylinder radius');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '70', height: '22' }
  });
  const canvas = page.locator('.viewer-host canvas');
  const select = () =>
    selectHandle(canvas, 'openzcad:e2e-select-cylinder', { surface: 'wall' });
  await select();
  await fitClearOfCard(page, canvas);
  const contentinfo = page.getByRole('contentinfo');
  const proxyRadius = async () =>
    Number(await canvas.getAttribute('data-e2e-cylinder-proxy-radius'));
  const wallRadius = async () => (await rendered(canvas)).max[0]!;
  const holdChecks = () =>
    page.evaluate(() => {
      (window as typeof window & { holdChecks: boolean }).holdChecks = true;
    });
  const heldChecks = () =>
    page.evaluate(
      () =>
        (window as typeof window & { heldChecks: unknown[] }).heldChecks.length
    );
  const answerChecks = () =>
    page.evaluate(() => {
      const scope = window as typeof window & {
        holdChecks: boolean;
        heldChecks: (() => void)[];
      };
      scope.holdChecks = false;
      for (const forward of scope.heldChecks.splice(0)) forward();
    });
  /** Presses `handle` and drags it out by `change`, returning the radius. */
  const pull = async (handle: Handle, change: number) => {
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
    await page.mouse.down();
    await page.mouse.move(
      bounds.x + handle.x + handle.dx * handle.scale * change,
      bounds.y + handle.y + handle.dy * handle.scale * change,
      { steps: 4 }
    );
    await expect(canvas).toHaveAttribute(
      'data-e2e-cylinder-proxy-radius',
      /.+/
    );
    return proxyRadius();
  };

  // Let go at one radius while its check is held, take the handle again
  // before that check answers, and let go further out: one edit.
  await holdChecks();
  const first = await pull(await select(), 4);
  await page.mouse.up();
  await expect.poll(heldChecks).toBeGreaterThan(0);
  const second = await pull(await drawnHandle(canvas), 4);
  expect(second).toBeGreaterThan(first);
  await page.mouse.up();
  await answerChecks();
  await expect(contentinfo).toContainText('Adjusted cylinder diameter', {
    timeout: 30_000
  });
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeCloseTo(second, 3);
  await page
    .getByRole('button', { name: 'Undo', exact: true })
    .evaluate((element) => (element as HTMLButtonElement).click());
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeCloseTo(70, 3);

  // Escape on the retaken drag: the let-go radius stays drawn while its own
  // check finishes, then lands, and no second check is asked for.
  await holdChecks();
  const letGo = await pull(await select(), 4);
  await page.mouse.up();
  await expect.poll(heldChecks).toBeGreaterThan(0);
  const checks = await heldChecks();
  await pull(await drawnHandle(canvas), 4);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(proxyRadius).toBeCloseTo(letGo, 3);
  await page.waitForTimeout(300);
  expect(await proxyRadius()).toBeCloseTo(letGo, 3);
  expect(await heldChecks()).toBe(checks);
  await answerChecks();
  await expect(contentinfo).toContainText('Adjusted cylinder diameter', {
    timeout: 30_000
  });
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeCloseTo(letGo, 3);
  await page
    .getByRole('button', { name: 'Undo', exact: true })
    .evaluate((element) => (element as HTMLButtonElement).click());
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeCloseTo(70, 3);
  expect(errors).toEqual([]);
});

async function setupRoundedCylinder(page: Page, bottomView: boolean) {
  // Fit (`fitClearOfCard`) frames the model between the left column and the
  // right lane, and the open "More tools" fold reaches past the column over
  // the wall's arrow. These specs need no tool from the fold.
  await stubApi(page, { commandFoldClosed: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    const scope = window as typeof window & { editSyncs: number };
    scope.editSyncs = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      if ((message as { type?: string } | null)?.type === 'sync')
        scope.editSyncs += 1;
      return post.call(this, message, transfer as StructuredSerializeOptions);
    };
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByLabel('Project name').fill('Rounded cylinder preview');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '70', height: '22' }
  });
  await blendEdgesInPlace(page, {
    tool: 'Fillet',
    allEdges: 2,
    size: '2'
  });
  await expect(page.locator('.feature-row')).toHaveCount(2);
  // The body before the blend is an earlier state of the same body, a step
  // in History rather than a source body: nothing goes behind the toggle.
  await expectConsumedBodyCount(page, 0);
  // The body keeps its own name through the fillet; only History says Fillet.
  await expect(
    page.locator('.body-row', { hasText: 'Cylinder 1' })
  ).toBeVisible();
  if (bottomView) {
    await page
      .getByRole('button', {
        name: 'Bottom front right isometric view',
        exact: true
      })
      .click();
  }
  const canvas = page.locator('.viewer-host canvas');
  return { canvas, errors };
}

/**
 * The selection's card stands in the right lane, inside the docked panels,
 * over the right of a model framed before it opened: from below, the cap's
 * arrow lands under it. Fit frames what the card leaves, so the arrow is on
 * the open canvas, and the press then reaches it.
 */
async function fitClearOfCard(page: Page, canvas: ReturnType<Page['locator']>) {
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  await expectHandleOnCanvas(canvas);
}

/** Nothing stands over the armed arrow: a press there reaches the canvas. */
async function expectHandleOnCanvas(canvas: ReturnType<Page['locator']>) {
  await expect
    .poll(() =>
      canvas.evaluate((element) => {
        const data = element.dataset;
        const box = element.getBoundingClientRect();
        return (
          document.elementFromPoint(
            box.x + Number(data.e2eHandleX),
            box.y + Number(data.e2eHandleY)
          ) === element
        );
      })
    )
    .toBe(true);
}

interface Handle {
  x: number;
  y: number;
  dx: number;
  dy: number;
  scale: number;
}

/**
 * Dispatches a selection hook and reads the drag handle it arms. The render
 * loop writes the handle's screen position, so a read straight after a
 * cancelled drag still sees where that drag left it until the next frame
 * draws — on a slow software-GL frame the test then pressed empty canvas.
 * Two frames: the loop's own callback may already be queued ahead of the
 * first, and the second runs after it either way.
 */
test('a radius let go while another pick validates waits and lands after it', async ({
  page
}) => {
  test.setTimeout(240_000);
  // Exact checks and the wall's exact frames are both tagged syncs. Holds
  // the one check a release posts (`holdChecks` arms the next one only) and,
  // separately, every later tagged sync (`holdPreviews`), so the test
  // decides when each reaches the worker.
  await page.addInitScript(() => {
    const scope = window as typeof window & {
      holdChecks: boolean;
      heldChecks: (() => void)[];
      holdPreviews: boolean;
      heldPreviews: (() => void)[];
    };
    scope.holdChecks = false;
    scope.heldChecks = [];
    scope.holdPreviews = false;
    scope.heldPreviews = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      const posted = message as { type?: string; requestId?: string } | null;
      const forward = () =>
        send.call(this, message, transfer as StructuredSerializeOptions);
      if (posted?.type === 'sync' && posted.requestId !== undefined) {
        if (scope.holdChecks) {
          scope.holdChecks = false;
          scope.heldChecks.push(forward);
          return;
        }
        if (scope.holdPreviews) {
          scope.heldPreviews.push(forward);
          return;
        }
      }
      return forward();
    };
  });
  // A rounded wall: its radius is drawn by the exact preview, not the
  // viewport proxy, so a frame left behind would show the refused radius.
  const { canvas, errors } = await setupRoundedCylinder(page, false);
  const pick = async (
    surface: 'top-cap' | 'wall',
    rig: 'offset-face' | 'cylinder-radius'
  ) => {
    await canvas.evaluate(
      (element, surface) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-cylinder', {
            detail: { surface }
          })
        ),
      surface
    );
    await expect(canvas).toHaveAttribute('data-e2e-chip-anchor-rig', rig);
    return selectHandle(canvas, 'openzcad:e2e-select-cylinder', { surface });
  };
  const press = async (handle: Handle, change: number) => {
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
    await page.mouse.down();
    await page.mouse.move(
      bounds.x + handle.x + handle.dx * handle.scale * change,
      bounds.y + handle.y + handle.dy * handle.scale * change,
      { steps: 4 }
    );
  };
  const wallRadius = async () => (await rendered(canvas)).max[0]!;
  const queued = page.locator('.toast', { hasText: 'Queued' });
  const expectQueuedShown = async () => {
    await expect(queued).toBeVisible();
    await expect
      .poll(() =>
        queued.evaluate((element) => getComputedStyle(element).opacity)
      )
      .toBe('1');
  };
  const set = (key: 'holdChecks' | 'holdPreviews', value: boolean) =>
    page.evaluate(
      ({ key, value }) => {
        (window as unknown as Record<string, boolean>)[key] = value;
      },
      { key, value }
    );
  const held = (key: 'heldChecks' | 'heldPreviews') =>
    page.evaluate(
      (key) => (window as unknown as Record<string, unknown[]>)[key]!.length,
      key
    );
  const forward = (key: 'heldChecks' | 'heldPreviews') =>
    page.evaluate((key) => {
      for (const send of (window as unknown as Record<string, (() => void)[]>)[
        key
      ]!.splice(0))
        send();
    }, key);

  await pick('top-cap', 'offset-face');
  await fitClearOfCard(page, canvas);
  // The top's release validates, held, for the rest of the test.
  await press(await pick('top-cap', 'offset-face'), 4);
  await set('holdChecks', true);
  await page.mouse.up();
  await expect.poll(() => held('heldChecks')).toBe(1);
  // The stage says the step as a chip (U13 decision 7); the whole sentence
  // stays in the status summary for assistive tech.
  await expect(
    page.locator('.workspace-step-chip', { hasText: 'Checking…' })
  ).toBeVisible();

  // The radius drawn under the hand. Any exact frame the drag asked for is
  // held, to be let through late.
  await set('holdPreviews', true);
  const wall = await pick('wall', 'cylinder-radius');
  await press(wall, 4);
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeGreaterThan(72);
  await page.mouse.up();
  // Let go while the top is checked: it waits its turn instead of being
  // dropped (it used to snap back with "Another edit is still being
  // checked"), and nothing of it is rebuilt before the top answers.
  await expectQueuedShown();
  expect(await held('heldChecks')).toBe(1);
  await set('holdPreviews', false);
  await forward('heldPreviews');

  // The top lands, then the wall, in the order let go.
  await forward('heldChecks');
  await expect
    .poll(async () => (await rendered(canvas)).max[2]!, { timeout: 30_000 })
    // Moved up by the snapped drag; the exact step is not this test's.
    .toBeGreaterThan(22.5);
  await expect.poll(wallRadius, { timeout: 30_000 }).toBeGreaterThan(72);
  // Planned again on the document the top left, not replayed as built for
  // the one before it: replayed, the wall's resize put the old height back.
  expect((await rendered(canvas)).max[2]!).toBeGreaterThan(22.5);
  expect(errors).toEqual([]);
});

/** The handle where it is drawn now, locked or not. */
const drawnHandle = (canvas: ReturnType<Page['locator']>) =>
  canvas.evaluate((element) => {
    const data = element.dataset;
    return {
      x: Number(data.e2eHandleX),
      y: Number(data.e2eHandleY),
      dx: Number(data.e2eHandleDx),
      dy: Number(data.e2eHandleDy),
      scale: Number(data.e2eHandlePixelsPerUnit)
    };
  });

async function selectHandle(
  canvas: ReturnType<Page['locator']>,
  event: string,
  detail: unknown
): Promise<Handle> {
  let handle: Handle | null = null;
  await expect
    .poll(async () => {
      handle = await canvas.evaluate(
        (element, { event, detail }) =>
          new Promise<Handle | null>((resolve) => {
            element.dispatchEvent(new CustomEvent(event, { detail }));
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const data = element.dataset;
                resolve(
                  data.e2eHandleX
                    ? {
                        x: Number(data.e2eHandleX),
                        y: Number(data.e2eHandleY),
                        dx: Number(data.e2eHandleDx),
                        dy: Number(data.e2eHandleDy),
                        scale: Number(data.e2eHandlePixelsPerUnit)
                      }
                    : null
                );
              })
            );
          }),
        { event, detail }
      );
      return handle;
    })
    .not.toBeNull();
  return handle!;
}

const rendered = (canvas: ReturnType<Page['locator']>) =>
  canvas.evaluate(
    (element) =>
      new Promise<{ min: number[]; max: number[] }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              resolve: (state: {
                bodyFaces: { bounds: { min: number[]; max: number[] } }[];
              }) => resolve(state.bodyFaces[0]!.bounds)
            }
          })
        );
      })
  );

/**
 * The first body's bounds, or null while the viewer has not yet attached its
 * render probe or drawn a body: the probe event then has no listener, so
 * this gives up after a short wait instead of hanging a poll.
 */
const renderedOnceReady = (canvas: ReturnType<Page['locator']>) =>
  canvas.evaluate(
    (element) =>
      new Promise<{ min: number[]; max: number[] } | null>((resolve) => {
        setTimeout(() => resolve(null), 500);
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              resolve: (state: {
                bodyFaces: { bounds: { min: number[]; max: number[] } }[];
              }) => resolve(state.bodyFaces[0]?.bounds ?? null)
            }
          })
        );
      })
  );

for (const { name, build, sense } of [
  { name: 'stepped rounded', build: steppedCylinderDocument },
  { name: 'split-rim imported', build: splitRimCylinderDocument }
].flatMap((fixture) => [1, -1].map((sense) => ({ ...fixture, sense })))) {
  test(`${name} cap ${sense} previews without worker work and keeps the other end fixed`, async ({
    page
  }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.addInitScript(() => {
      const scope = window as typeof window & {
        editSyncs: number;
        holdEdits: boolean;
        releaseEdits: () => void;
      };
      scope.editSyncs = 0;
      const pending: (() => void)[] = [];
      scope.releaseEdits = () => {
        scope.holdEdits = false;
        pending.splice(0).forEach((send) => send());
      };
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, transfer) {
        if ((message as { type?: string })?.type === 'sync') {
          scope.editSyncs++;
          if (scope.holdEdits) {
            pending.push(() =>
              send.call(this, message, transfer as StructuredSerializeOptions)
            );
            return;
          }
        }
        send.call(this, message, transfer as StructuredSerializeOptions);
      };
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { document } = await build();
    await page.goto('/');
    await page.getByRole('button', { name: 'Import project' }).click();
    // The chooser is driven through the same input used by the File menu.
    await page.getByLabel('Import project backup').setInputFiles({
      name: 'terminal-cap.openzcad',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'openzcad-project',
          version: 1,
          document,
          files: []
        })
      )
    });
    await expect(page.locator('.feature-row')).toHaveCount(1);
    const canvas = page.locator('.viewer-host canvas');
    await page
      .getByRole('button', {
        name:
          sense < 0
            ? 'Bottom front right isometric view'
            : 'Top front right isometric view',
        exact: true
      })
      .click();
    await page
      .getByRole('button', { name: 'Fit view (F)', exact: true })
      .click();
    const select = () =>
      canvas.evaluate(
        (element, z) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-planar-face', {
              detail: { normal: { x: 0, y: 0, z } }
            })
          ),
        sense
      );
    await expect
      .poll(async () => {
        await select();
        return canvas.getAttribute('data-e2e-handle-x');
      })
      .not.toBeNull();
    const before = await rendered(canvas);
    const moving = sense > 0 ? 'max' : 'min',
      fixed = sense > 0 ? 'min' : 'max';
    const syncs = () =>
      page.evaluate(
        () => (window as typeof window & { editSyncs: number }).editSyncs
      );
    for (const outcome of ['cancel', 'commit'] as const) {
      const handle = await selectHandle(
        canvas,
        'openzcad:e2e-select-planar-face',
        { normal: { x: 0, y: 0, z: sense } }
      );
      const bounds = (await canvas.boundingBox())!;
      const count = await syncs();
      await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
      await page.mouse.down();
      for (const delta of [2, 5, 3, -1, 4]) {
        await page.mouse.move(
          bounds.x + handle.x + handle.dx * handle.scale * delta,
          bounds.y + handle.y + handle.dy * handle.scale * delta,
          { steps: 4 }
        );
        await expect(canvas).toHaveAttribute(
          'data-e2e-height-proxy-offset',
          /.+/
        );
        const value = Number(
          await canvas.getAttribute('data-e2e-height-proxy-offset')
        );
        await expect
          .poll(async () => (await rendered(canvas))[moving][2]!)
          .toBeCloseTo(before[moving][2]! + sense * value, 3);
        expect((await rendered(canvas))[fixed][2]).toBeCloseTo(
          before[fixed][2]!,
          4
        );
      }
      expect(await syncs()).toBe(count);
      // The panels stay put through the drag.
      await expect(page.locator('.feature-row').first()).toBeVisible();
      await expect(
        page.getByText('Preview · exact on release', { exact: true })
      ).toHaveCount(0);
      if (outcome === 'cancel') {
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await expect(canvas).not.toHaveAttribute(
          'data-e2e-height-proxy-offset',
          /.+/
        );
        expect(await rendered(canvas)).toEqual(before);
        expect(await syncs()).toBe(count);
        // Nothing was committed, and History says so.
        await expect(page.locator('.feature-row')).toHaveCount(1);
      } else {
        const held = await rendered(canvas);
        await page.evaluate(() => {
          (window as typeof window & { holdEdits: boolean }).holdEdits = true;
        });
        await page.mouse.up();
        await expect(
          page.getByText('Checking geometry…', { exact: true }).first()
        ).toBeVisible();
        expect(await rendered(canvas)).toEqual(held);
        await page.evaluate(() =>
          (
            window as typeof window & { releaseEdits: () => void }
          ).releaseEdits()
        );
        await expect(page.locator('.feature-row')).toHaveCount(2);
        await expect(canvas).not.toHaveAttribute(
          'data-e2e-height-proxy-offset',
          /.+/
        );
        await expect
          .poll(async () => (await rendered(canvas))[moving][2]!)
          .toBeCloseTo(held[moving][2]!, 3);
        expect((await rendered(canvas))[fixed][2]).toBeCloseTo(
          before[fixed][2]!,
          4
        );
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        await expect(page.locator('.feature-row')).toHaveCount(1);
        await expect
          .poll(async () => (await rendered(canvas))[moving][2]!)
          .toBeCloseTo(before[moving][2]!, 3);
      }
    }
    expect(errors).toEqual([]);
  });
}

// Export and reimport a synthetic tee. The main pipe is Ø30 with a Ø24
// bore. Its branch crosses the wall, so the pinned kernel refuses a resize.
async function importedWall(cut: boolean, copy: boolean) {
  const kernel = new RemusKernel();
  try {
    const io = await loadRemusTranslators();
    function main(radius: number, length: number) {
      const solid = kernel.makeCylinder(radius, length);
      kernel.transformSolid(
        solid,
        transformMatrix({ x: -length / 2, y: 0, z: 0 }, { x: 0, y: 90, z: 0 })
      );
      return solid;
    }
    function tee() {
      const outer = kernel.fuseAll(
        Uint32Array.of(main(15, 80), kernel.makeCylinder(10, 40))
      );
      return kernel.cut(
        kernel.cut(outer, main(12, 82)),
        kernel.makeCylinder(7, 41)
      );
    }
    const solid = cut ? kernel.makeCylinder(15, 40) : tee();
    const imported = importStepBody(
      createProjectDocument('Pipe tee', toUserId('user_test')),
      {
        name: 'Pipe tee',
        artifactId: 'artifact_tee',
        sourceName: 'tee.step',
        stepText: new TextDecoder().decode(
          io.exportStep(kernel.serializeSolid(solid))
        )
      }
    );
    if (!cut) return imported.document;
    // Bore an imported cylinder off centre. Its wall belongs to a Boolean
    // result, with the STEP source recorded only in its face lineage.
    const wall = copy
      ? transformBody(imported.document, {
          name: 'Copy pipe',
          targetBodyId: imported.bodyId,
          translation: { x: -40, y: 0, z: 0 },
          copy: true
        })
      : imported;
    const tool = addPrimitiveFeature(wall.document, {
      name: 'Bore cutter',
      primitiveKind: 'cylinder',
      dimensions: { radius: 5, height: 50 }
    });
    const placed = transformBody(tool, {
      name: 'Position cutter',
      targetBodyId: tool.bodyOrder.at(-1)!,
      translation: { x: copy ? -32 : 8, y: 0, z: -5 }
    }).document;
    return booleanBodies(placed, {
      name: 'Bore cut',
      operation: 'subtract',
      targetBodyIds: [wall.bodyId, placed.bodyOrder.at(-1)!]
    }).document;
  } finally {
    kernel.free();
  }
}

interface TeeTrace {
  frames: (() => void)[];
  checks: (() => void)[];
  full: number;
  holdDisplay: boolean;
}
type TeeWindow = typeof window & { tee: TeeTrace };

for (const scenario of [
  'desktop',
  'compact',
  'Boolean cut',
  'copy then Boolean cut',
  'retake and return',
  'retake, return, move and Escape',
  'retake and Escape'
] as const) {
  const compact = scenario === 'compact';
  const copy = scenario === 'copy then Boolean cut';
  const cut = copy || scenario === 'Boolean cut';
  test(
    cut
      ? `imported cylinder radius validation after a ${scenario}`
      : `imported tee radius validation on ${scenario}`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page);
      await page.setViewportSize(
        compact ? { width: 390, height: 844 } : { width: 1440, height: 1000 }
      );
      // Hold actual requests rather than racing the kernel or sleeping. The
      // pointer can move while display geometry is behind, then rest while a
      // complete refusal is harvested for exactly the held size.
      await page.addInitScript((small) => {
        if (small) localStorage.setItem('openzcad.layout:v1', 'compact');
        const trace: TeeTrace = {
          frames: [],
          checks: [],
          full: 0,
          holdDisplay: true
        };
        (window as TeeWindow).tee = trace;
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, transfer) {
          const forward = () =>
            send.call(this, message, transfer as StructuredSerializeOptions);
          const request = message as {
            type?: string;
            requestId?: string;
            document?: { name: string };
          };
          if (request.requestId && request.document?.name === 'Pipe tee') {
            if (request.type === 'preview-geometry' && trace.holdDisplay)
              return void trace.frames.push(forward);
            if (request.type === 'sync') {
              trace.full++;
              return void trace.checks.push(forward);
            }
          }
          forward();
        };
      }, compact);
      const document = await importedWall(cut, copy);
      await page.goto('/');
      await page.getByLabel('Import project backup').setInputFiles({
        name: 'tee.openzcad',
        mimeType: 'application/json',
        buffer: Buffer.from(
          JSON.stringify({
            format: 'openzcad-project',
            version: 1,
            document,
            files: []
          })
        )
      });
      const canvas = page.locator('.viewer-host canvas');
      await expect(canvas).toHaveAttribute(
        'data-e2e-rendered-bodies',
        copy ? '2' : '1',
        {
          timeout: 30_000
        }
      );
      await waitForStillViewport(page);
      const drag = async () => {
        const h = await selectHandle(canvas, 'openzcad:e2e-select-cylinder', {
          bodyId: document.bodyOrder.at(-1)!,
          surface: 'wall',
          radius: 15
        });
        const bounds = (await canvas.boundingBox())!;
        const move = (distance: number) =>
          page.mouse.move(
            bounds.x + h.x + h.dx * h.scale * distance,
            bounds.y + h.y + h.dy * h.scale * distance
          );
        await move(0);
        await page.mouse.down();
        await move(2);
        return move;
      };
      const step = page.locator(
        compact ? '.compact-command-row .oz-step-chip' : '.workspace-step-chip'
      );
      const why = page.locator('.edit-refusal-why');
      const save = page
        .locator('.edit-refusal-card')
        .getByRole('button', { name: 'Save reproduction' });
      const checks = () => page.evaluate(() => (window as TeeWindow).tee.full);
      const releaseCheck = () =>
        page.evaluate(() => (window as TeeWindow).tee.checks.shift()!());
      const releaseFrames = () =>
        page.evaluate(() => {
          const trace = (window as TeeWindow).tee;
          trace.holdDisplay = false;
          trace.frames.splice(0).forEach((send) => send());
        });
      const move = await drag();
      if (compact)
        await expect(page.locator('.compact-sheet')).toHaveAttribute(
          'data-detent',
          'peek'
        );
      // The Boolean wall can grow. On the tee cross the original size
      // while a frame is in flight and hold a size inside the bore.
      await move(cut ? 4 : -5);
      await expect(step).toBeVisible();
      await expect(step).toHaveText('Checking this size…');
      expect(await checks()).toBe(0);
      // Release before the display frame can start a rest check. This
      // pending check belongs to the release itself.
      const moveAgain = scenario === 'retake, return, move and Escape';
      const returning = moveAgain || scenario === 'retake and return';
      const size = page.getByTestId('direct-manipulation-value');
      if (returning) {
        await expect(size).toContainText('20');
        await page.mouse.up();
      }
      await releaseFrames();
      await expect.poll(checks, { timeout: 30_000 }).toBe(1);
      if (cut) {
        await expect(step).toHaveText('Checking this size…');
        await releaseCheck();
        await expect(step).toHaveText('Release to apply', { timeout: 30_000 });
        await page.mouse.up();
        await expect(page.locator('.feature-row')).toHaveCount(copy ? 6 : 5);
        expect(await checks()).toBe(1);
        return;
      }
      if (!returning) await expect(why).toBeVisible();
      // Keyboard activation leaves pointer capture with the handle.
      const explain = async () => {
        await expect(why).toBeInViewport({ ratio: 1 });
        await why.evaluate((button) =>
          (button as HTMLElement).focus({ preventScroll: true })
        );
        await page.keyboard.press('Space');
        await expect(why).toHaveAttribute('aria-expanded', 'true');
        await expect(page.locator('.edit-refusal-card')).toBeInViewport({
          ratio: 1
        });
      };
      const checkReproduction = async () => {
        const download = page.waitForEvent('download');
        await save.press('Space');
        const stream = await (await download).createReadStream();
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(chunk as Buffer);
        expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({
          document: null,
          documentOmitted: 'imported-source',
          edit: {
            op: 'feature-build',
            operationKind: 'resize-cylindrical-face'
          },
          observed: { outcome: 'refused' }
        });
      };
      if (returning || scenario === 'retake and Escape') {
        if (!returning) await page.mouse.up();
        await page.evaluate(() => {
          (window as TeeWindow).tee.holdDisplay = true;
        });
        const checking = page.getByText('Validating', { exact: true });
        await expect(checking).toBeVisible();
        const bounds = (await canvas.boundingBox())!;
        const h = await drawnHandle(canvas);
        await page.mouse.move(bounds.x + h.x, bounds.y + h.y);
        await page.mouse.down();
        await page.mouse.move(
          bounds.x + h.x - h.dx * h.scale * 2,
          bounds.y + h.y - h.dy * h.scale * 2
        );
        await expect(step).toHaveText('Checking this size…');
        await expect(size).toContainText('16');
        if (returning) {
          await page.mouse.move(bounds.x + h.x, bounds.y + h.y);
          await expect(size).toContainText('20');
          await releaseFrames();
          // Hold beyond the 250 ms rest timer after display settles.
          await expect(why).toBeVisible();
          await page.waitForTimeout(750);
          expect(await checks()).toBe(1);
          if (moveAgain) {
            // A is still held by the worker shim. Its borrower must yield
            // the rest check to B without cancelling the release Escape owns.
            await page.mouse.move(
              bounds.x + h.x - h.dx * h.scale * 2,
              bounds.y + h.y - h.dy * h.scale * 2
            );
            await expect(size).toContainText('16');
            await expect.poll(checks, { timeout: 10_000 }).toBe(2);
            await page.keyboard.press('Escape');
          }
        } else {
          await page.keyboard.press('Escape');
        }
        await page.mouse.up();
        await expect(checking).toBeVisible();
        await releaseCheck();
        await expect(checking).toHaveCount(0, { timeout: 30_000 });
        await explain();
        await expect(save).toBeVisible();
        await checkReproduction();
        if (moveAgain) await releaseCheck();
        expect(await checks()).toBe(moveAgain ? 2 : 1);
        return;
      }
      await explain();
      await expect(save).toHaveCount(0);
      await releaseCheck();
      await expect(save).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press('Escape');
      await move(-8);
      await expect.poll(checks, { timeout: 30_000 }).toBe(2);
      await explain();
      await expect(save).toHaveCount(0);
      await page.keyboard.press('Escape');
      if (compact) {
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await releaseCheck();
        await expect(why).toHaveCount(0);
        await expect(step).toHaveCount(0);
      } else {
        await releaseCheck();
        await explain();
        await expect(save).toBeVisible({ timeout: 30_000 });
        await checkReproduction();
        await page.mouse.up();
        await expect(
          page.locator('.save-state[data-phase="checking"]')
        ).toHaveCount(0);
        await expect(why).toBeVisible();
        await expect(page.locator('.feature-row')).toHaveCount(1);
      }
      expect(await checks()).toBe(2);
    }
  );
}
