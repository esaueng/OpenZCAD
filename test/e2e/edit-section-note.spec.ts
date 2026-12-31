import {
  addPrimitiveFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  enterCommandValue,
  expect,
  expectBodyCount,
  MODEL_ONLY,
  pickPlanarFace,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * The section note (#2450) on the edits it did not cover: an in-place tool
 * that rebuilds faces (Shell) and a radial face edit (a cylinder's radius).
 * Either shows the note only while the cut hides part of what is drawn for
 * the edit, follows the drawn preview, and its button turns the cut off.
 */

const ready = { timeout: 30_000 };

async function openDocument(page: Page, document: ProjectDocument, bodies = 1) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Import project' }).click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'section-note.openzcad',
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
  await expectBodyCount(page, bodies);
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute(
    'data-e2e-rendered-bodies',
    String(bodies),
    ready
  );
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  return canvas;
}

/** Every drawn body's world bounds. */
async function drawnBodyBounds(canvas: Locator) {
  return canvas.evaluate(
    (element) =>
      new Promise<{ min: number[]; max: number[] }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              resolve: (state: {
                bodyFaces: { worldBounds: { min: number[]; max: number[] } }[];
              }) => resolve(state.bodyFaces.map((body) => body.worldBounds))
            }
          })
        );
      })
  );
}

/** The first drawn body's world bounds. */
async function drawnBounds(canvas: Locator) {
  return (await drawnBodyBounds(canvas))[0]!;
}

/** Puts a section cut on `plane` at `position`, then puts the controls away. */
async function cutAt(
  page: Page,
  plane: 'Top (XY plane)' | 'Right (YZ plane)',
  position: number,
  flipped = false
) {
  const toggle = page.getByRole('button', { name: /^Section view — now:/ });
  const panel = page.getByRole('group', { name: 'Section view', exact: true });
  await toggle.click();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: plane }).click();
  const offset = panel.getByRole('spinbutton', { name: 'Cut position' });
  await offset.fill(String(position));
  await offset.press('Enter');
  if (flipped) {
    const flip = panel.getByRole('button', { name: 'Flip cut direction' });
    await flip.click();
    await expect(flip).toHaveAttribute('aria-pressed', 'true');
  }
  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

test(
  'Shell in place says when the cut hides its drawn wall, and only then',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    const canvas = await openDocument(
      page,
      addPrimitiveFeature(
        createProjectDocument('Section note shell', toUserId('user_e2e')),
        {
          name: 'Block',
          bodyName: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 40, height: 30, depth: 20 }
        }
      )
    );
    const bottom = (await drawnBounds(canvas)).min[2]!;
    // A flipped cut keeps z ≥ bottom + 1: it takes a sliver off the base,
    // and the base itself is not what a Shell opened at the top changes.
    await cutAt(page, 'Top (XY plane)', bottom + 1, true);

    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await page.getByRole('button', { name: /^Shell/ }).click();
    const bar = page.getByRole('group', { name: 'Shell command' });
    await expect(bar).toBeVisible();
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }))
      .not.toBeNull();
    await expect(bar).toContainText('1 open');
    const note = bar.locator('.section-hidden-notice');

    // A 3 mm wall: its floor at bottom + 3 stands clear of the cut.
    await enterCommandValue(page, 'thickness', '3');
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled(ready);
    await expect(note).toHaveCount(0);

    // A 0.5 mm wall puts the floor inside the cut away: the bar says so.
    await enterCommandValue(page, 'thickness', '0.5');
    await expect(note).toBeVisible(ready);
    await expect(note).toContainText('Section view hides part of this face');

    // A wall too thick to build is refused. A Shell refusal names no input
    // to change back, so its preview comes down and the block is drawn as
    // it is, whole above the cut: the note follows what is drawn and goes.
    await enterCommandValue(page, 'thickness', '25');
    await expect(bar).toHaveClass(/refused/, ready);
    await expect(note).toHaveCount(0, ready);
    await enterCommandValue(page, 'thickness', '0.5');
    await expect(note).toBeVisible(ready);

    // Back to a wall the cut keeps whole, and the note goes with it.
    await enterCommandValue(page, 'thickness', '3');
    await expect(note).toHaveCount(0, ready);

    // Its button turns the cut off; the command stays open.
    await enterCommandValue(page, 'thickness', '0.5');
    await expect(note).toBeVisible(ready);
    await note.getByRole('button', { name: 'Turn off section' }).click();
    await expect(note).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: /^Section view — now:/ })
    ).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toBeVisible();
  }
);

test(
  'a cylinder radius drag says when the cut hides its drawn wall, held or not',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // A pin of radius 10 about the Z axis, and a block standing off to +X:
    // the block takes the cut's range past the pin's wall, which a lone
    // pin's range ends at.
    const pinned = addPrimitiveFeature(
      createProjectDocument('Section note cylinder', toUserId('user_e2e')),
      {
        name: 'Pin',
        bodyName: 'Pin',
        primitiveKind: 'cylinder',
        dimensions: { radius: 10, height: 20 }
      }
    );
    const withBlock = addPrimitiveFeature(pinned, {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const canvas = await openDocument(
      page,
      transformBody(withBlock, {
        name: 'Place the block',
        targetBodyId: withBlock.bodyOrder.at(-1) as BodyId,
        translation: { x: 40, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      }).document,
      2
    );
    const pinBounds = async () =>
      (await drawnBodyBounds(canvas)).find((box) => box.min[0]! < 0)!;
    const bounds = await pinBounds();
    const centre = (bounds.min[0]! + bounds.max[0]!) / 2;
    expect(bounds.max[0]! - centre).toBeCloseTo(10, 3);
    // The cut keeps x ≤ centre + 13: the radius 10 wall is whole.
    await cutAt(page, 'Right (YZ plane)', centre + 13);

    let handle: { x: number; y: number; dx: number; dy: number; scale: number };
    await expect
      .poll(async () => {
        const read = await canvas.evaluate(
          (element) =>
            new Promise<typeof handle | null>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-cylinder', {
                  detail: { surface: 'wall' }
                })
              );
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
            })
        );
        if (read) handle = read;
        return read;
      }, ready)
      .not.toBeNull();
    await expect(canvas).toHaveAttribute(
      'data-e2e-chip-anchor-rig',
      'cylinder-radius'
    );
    const note = page.locator('.section-hidden-notice');
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    await expect(note).toHaveCount(0);

    const rect = (await canvas.boundingBox())!;
    const at = (units: number) => ({
      x: rect.x + handle.x + handle.dx * handle.scale * units,
      y: rect.y + handle.y + handle.dy * handle.scale * units
    });
    const proxyRadius = async () =>
      Number(await canvas.getAttribute('data-e2e-cylinder-proxy-radius'));
    await page.mouse.move(at(0).x, at(0).y);
    await page.mouse.down();
    // Held, never released: the proxy draws the wall past the cut.
    await page.mouse.move(at(10).x, at(10).y, { steps: 6 });
    await expect.poll(proxyRadius, ready).toBeGreaterThan(13.5);
    await expect(note).toBeVisible(ready);
    await expect(note).toContainText('Section view hides part of this face');

    // Drawn back inside the cut, still held: the note goes.
    await page.mouse.move(at(1).x, at(1).y, { steps: 6 });
    await expect.poll(proxyRadius, ready).toBeLessThan(12.5);
    await expect(note).toHaveCount(0, ready);

    // Past the cut again.
    await page.mouse.move(at(10).x, at(10).y, { steps: 6 });
    await expect.poll(proxyRadius, ready).toBeGreaterThan(13.5);
    await expect(note).toBeVisible(ready);

    // The cut turned off, the wall grown further with it off, then the cut
    // turned back on while the drag holds still: the proxy has no new
    // radius to draw, and the note must not wait for one.
    const toggle = page.getByRole('button', { name: /^Section view — now:/ });
    await note
      .getByRole('button', { name: 'Turn off section' })
      .dispatchEvent('click');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false', ready);
    await expect(note).toHaveCount(0);
    const before = await proxyRadius();
    await page.mouse.move(at(11).x, at(11).y, { steps: 3 });
    await expect.poll(proxyRadius, ready).toBeGreaterThan(before);
    const held = await proxyRadius();
    await toggle.dispatchEvent('click');
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
      await page
        .getByRole('switch', { name: 'Section cut' })
        .dispatchEvent('click');
    }
    await expect(toggle).toHaveAttribute('aria-pressed', 'true', ready);
    await expect(note).toBeVisible(ready);
    expect(await proxyRadius()).toBe(held);
    if (
      await page
        .getByRole('group', { name: 'Section view', exact: true })
        .isVisible()
    ) {
      await toggle.dispatchEvent('click');
    }

    // Then let go: the exact wall stands past the cut.
    await page.mouse.up();
    await expect
      .poll(async () => (await pinBounds()).max[0]! - centre, ready)
      .toBeGreaterThan(13.5);
    await expect(note).toBeVisible(ready);

    await note.getByRole('button', { name: 'Turn off section' }).click();
    await expect(note).toHaveCount(0);
  }
);
