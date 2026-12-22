import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  test,
  expect,
  stubApi,
  expectBodyCount,
  enableFullRender,
  bareCanvasDrags,
  locateEdge,
  pickPlanarFace,
  stubAnonymousApi,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * Viewer state must not replay or blink when something unrelated changes:
 * a normal-to-face glide is one camera move, not one per later update, and
 * an armed handle is not rebuilt (faded out and back in) because its card,
 * keypad or a preview re-derived the same target.
 */

declare global {
  interface Window {
    __handleLog?: { t: number; value: string | null }[];
    __holdFinal?: { hold: boolean; held: number; release(): void };
    __highlightShaderWork?: {
      links: number;
      initializations: number;
      warmDraws: number;
    };
  }
}

interface CameraState {
  position: number[];
  target: number[];
}

function camera(canvas: Locator): Promise<CameraState> {
  return canvas.evaluate(
    (element) =>
      new Promise<CameraState>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-input-state', {
            detail: {
              resolve: (state: { camera: CameraState }) => resolve(state.camera)
            }
          })
        );
      })
  );
}

async function newProject(page: Page, name: string) {
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
}

async function addBox(page: Page) {
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
}

test.describe('trackpad rendering at 1.5× display density', () => {
  test.use({ deviceScaleFactor: 1.5 });
  test('a slow trackpad pan reduces the canvas and preserves the full image export size', async ({
    page
  }) => {
    await enableFullRender(page);
    await newProject(page, 'Trackpad resolution');
    await addBox(page);
    await waitForStillViewport(page);
    const canvas = page.locator('.viewer-host canvas').first();
    const size = () =>
      canvas.evaluate((el: HTMLCanvasElement) => [el.width, el.height]);
    const full = await size();
    const before = await camera(canvas);

    // Drive one actual camera draw per slow interval on fast CI GPUs as well.
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    for (let i = 0; i < 5; i++) {
      await canvas.dispatchEvent('wheel', {
        deltaX: 6,
        deltaY: -9,
        deltaMode: 0,
        bubbles: true,
        cancelable: true
      });
      await page.clock.fastForward(45);
      // Let the camera damp for a draw without a new wheel packet.
      await page.clock.fastForward(45);
    }
    expect((await camera(canvas)).target).not.toEqual(before.target);
    const moving = await size();
    expect(moving[0]).toBeLessThan(full[0]!);
    expect(moving[1]).toBeLessThan(full[1]!);

    // Open the dialog before advancing the clock to the first still draw.
    const menu = page.locator('details.file-menu');
    await menu.locator('summary').dispatchEvent('click');
    await menu
      .getByRole('button', { name: /Export image/ })
      .dispatchEvent('click');
    const dialog = page.getByRole('dialog', { name: 'Export image' });
    await expect(dialog.getByLabel('Width (px)')).toHaveValue(String(full[0]));
    await expect(dialog.getByLabel('Height (px)')).toHaveValue(String(full[1]));
    await page.clock.runFor(500);
    expect(await size()).toEqual(full);
  });
});

test('first hover reuses prepared highlight shaders after a body rebuild', async ({
  page
}) => {
  await enableFullRender(page);
  await page.addInitScript(() => {
    const counts = (window.__highlightShaderWork = {
      links: 0,
      initializations: 0,
      warmDraws: 0
    });
    const prototype = WebGL2RenderingContext.prototype;
    for (const name of [
      'linkProgram',
      'getProgramInfoLog',
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'clear',
      'clearBufferiv',
      'clearBufferuiv',
      'clearBufferfv',
      'clearBufferfi'
    ] as const) {
      const original = prototype[name];
      Object.defineProperty(prototype, name, {
        configurable: true,
        writable: true,
        value: function (this: WebGL2RenderingContext, ...args: unknown[]) {
          if (
            this.canvas instanceof HTMLCanvasElement &&
            this.canvas.closest('.viewer-host')
          ) {
            if (name === 'linkProgram') counts.links++;
            else if (name === 'getProgramInfoLog') counts.initializations++;
            else if (
              performance.getEntriesByName(
                'oz:viewer.interactionShaderReflection:start'
              ).length
            )
              counts.warmDraws++;
          }
          return Reflect.apply(original, this, args) as unknown;
        }
      });
    }
  });
  await newProject(page, 'Prepared hover shaders');
  await addBox(page);
  await page.waitForFunction(
    () =>
      performance.getEntriesByName('oz:viewer.interactionShaders:ready')
        .length > 0
  );
  // A new exact result replaces edge materials. The warm-up owners must keep
  // their programs alive independently of that first body's material lifetime.
  await createPrimitiveInPlace(page, 'cylinder', { at: { x: 30 } });
  await expectBodyCount(page, 2);
  await page.keyboard.press('Escape');
  const canvas = page.locator('.viewer-host canvas').first();
  const before = await page.evaluate(() => ({
    ...window.__highlightShaderWork!
  }));
  const box = (await canvas.boundingBox())!;
  let sawFace = false;
  for (let row = 0; row < 5 && !sawFace; row++) {
    for (let column = 0; column < 7 && !sawFace; column++) {
      await page.mouse.move(
        box.x + box.width * (0.25 + column / 12),
        box.y + box.height * (0.3 + row / 12)
      );
      sawFace = await canvas.evaluate(
        (element) =>
          new Promise<boolean>((resolve) => {
            requestAnimationFrame(() =>
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-hover-face-state', {
                  detail: {
                    resolve: (state: {
                      slots: { visible: boolean; triangleCount: number }[];
                    }) =>
                      resolve(
                        state.slots.some(
                          (slot) => slot.visible && slot.triangleCount > 0
                        )
                      )
                  }
                })
              )
            );
          })
      );
    }
  }
  expect(sawFace).toBe(true);
  const edge = await locateEdge(page);
  const frames = Number(await canvas.getAttribute('data-e2e-frames'));
  await page.mouse.move(edge.x, edge.y);
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-e2e-frames')))
    .toBeGreaterThan(frames + 2);
  expect(await page.evaluate(() => window.__highlightShaderWork)).toEqual({
    ...before,
    warmDraws: 0
  });
});

test('failed highlight shaders still report their compiler diagnostics', async ({
  page
}) => {
  await enableFullRender(page);
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(() => {
    const source = WebGL2RenderingContext.prototype.shaderSource;
    let injected = false;
    WebGL2RenderingContext.prototype.shaderSource = function (shader, code) {
      if (
        !injected &&
        this.canvas instanceof HTMLCanvasElement &&
        this.canvas.closest('.viewer-host') &&
        performance.getEntriesByName('oz:viewer.interactionShaders:begin')
          .length > 0
      ) {
        injected = true;
        code += '\n__oz_shader_diagnostics_failure__\n';
      }
      source.call(this, shader, code);
    };
  });
  await newProject(page, 'Shader failure diagnostics');
  await addBox(page);
  await expect.poll(() => errors.join('\n')).toContain('Shader Error');
  await expect
    .poll(() => errors.join('\n'))
    .toContain('__oz_shader_diagnostics_failure__');
  await expectBodyCount(page, 1);
});

test('the activity lane yields the prompt placeholder to guidance only while no pill is present', async ({
  page
}) => {
  await newProject(page, 'Prompt lane styling');
  // The resting line: the guidance that reads in the field, where the
  // placeholder would be. (Guidance too long for the field stands on the
  // card over the bar and leaves the placeholder showing; a body's default
  // line is that long at this width.)
  const input = page.locator('.command-bar-input').first();
  await input.blur();
  await expect(page.locator('.workspace-hint')).toBeVisible({
    timeout: 15_000
  });
  const color = () =>
    input.evaluate(
      (element) => getComputedStyle(element, '::placeholder').color
    );
  await expect.poll(color).toBe('rgba(0, 0, 0, 0)');
  await page.evaluate(() => {
    const pill = document.createElement('div');
    pill.className = 'activity-pill';
    document.querySelector('.activity-lane')!.append(pill);
  });
  try {
    await expect.poll(color).not.toBe('rgba(0, 0, 0, 0)');
    await expect(page.locator('.workspace-hint')).toBeHidden();
  } finally {
    await page
      .locator('.activity-lane > .activity-pill')
      .evaluate((element) => element.remove());
  }
  await expect.poll(color).toBe('rgba(0, 0, 0, 0)');
});

test('notice offsets stay local without inheriting through model rows', async ({
  page
}) => {
  await newProject(page, 'Notice offsets');
  await addBox(page);
  await page.keyboard.press('Escape');
  const states = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.viewer-area')!;
    const originals = [
      ...root.querySelectorAll<HTMLElement>('.workspace-toast')
    ].map((node) => ({ node, className: node.className }));
    for (const { node } of originals) node.classList.add('hidden');
    const status = document.createElement('div');
    status.className = 'workspace-toast hidden';
    const action = document.createElement('div');
    action.className = 'toast closing';
    const activity = document.createElement('div');
    activity.className = 'activity-lane';
    const pill = document.createElement('div');
    pill.className = 'activity-pill';
    activity.append(pill);
    const command = document.createElement('div');
    command.className = 'in-place-command';
    // Read final offsets of these synthetic notices, without transition interpolation.
    for (const node of [action]) {
      node.style.transition = 'none';
      node.style.animation = 'none';
    }
    const read = () => ({
      action: parseFloat(getComputedStyle(action).bottom),
      row: getComputedStyle(root.querySelector('.body-row')!).getPropertyValue(
        '--lane-status'
      )
    });
    try {
      root.append(status, action);
      const base = read();
      status.className = 'workspace-toast running';
      const running = read();
      root.append(activity);
      const active = read();
      activity.remove();
      status.className = 'workspace-toast hidden';
      root.append(command);
      const commandHeight =
        parseFloat(
          getComputedStyle(command).getPropertyValue('--in-place-command-h')
        ) || 38;
      const inCommand = read();
      status.className = 'workspace-toast running';
      const commandAndStatus = read();
      command.remove();
      status.className = 'workspace-toast ready';
      action.className = 'toast';
      const settled = read();
      return {
        base,
        running,
        active,
        commandHeight,
        inCommand,
        commandAndStatus,
        settled
      };
    } finally {
      for (const node of [status, action, activity, command]) node.remove();
      for (const { node, className } of originals) node.className = className;
    }
  });
  for (const key of ['action'] as const) {
    expect(states.running[key] - states.base[key]).toBeCloseTo(40, 0);
    expect(states.active[key] - states.base[key]).toBeCloseTo(70, 0);
    expect(states.inCommand[key] - states.base[key]).toBeCloseTo(
      states.commandHeight + 10,
      0
    );
    expect(states.commandAndStatus[key] - states.base[key]).toBeCloseTo(
      states.commandHeight + 50,
      0
    );
    expect(states.settled[key]).toBeCloseTo(states.base[key], 0);
  }
  for (const state of [
    states.base,
    states.running,
    states.active,
    states.inCommand,
    states.commandAndStatus,
    states.settled
  ])
    expect(state.row).toBe('');
});

test('orbiting without a handle skips chip panel layout', async ({ page }) => {
  await newProject(page, 'Viewer frame work');
  await addBox(page);
  await page.keyboard.press('Escape');
  const canvas = page.locator('.viewer-host canvas').first();
  await expect(canvas).not.toHaveAttribute('data-e2e-handle-x', /.+/);
  await waitForStillViewport(page);
  const [start] = await bareCanvasDrags(page, { count: 1, dragX: 80 });
  await page.evaluate(() => {
    const scope = window as typeof window & { __chipPanelScans?: number };
    scope.__chipPanelScans = 0;
    const query = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (
      this: Element,
      selectors: string
    ) {
      if (selectors.includes('.stage-right > *')) scope.__chipPanelScans! += 1;
      return query.call(this, selectors);
    };
  });
  const before = Number(await canvas.getAttribute('data-e2e-frames'));
  await page.mouse.move(start!.x, start!.y);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(start!.x + 60, start!.y - 100, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-e2e-frames')))
    .toBeGreaterThan(before + 3);
  expect(
    await page.evaluate(
      () =>
        (window as typeof window & { __chipPanelScans: number })
          .__chipPanelScans
    )
  ).toBe(0);
});

test('a stationary cube hover stays asleep after another frame is requested', async ({
  page
}) => {
  await newProject(page, 'Cube hover settles');
  await addBox(page);
  const canvas = page.locator('.viewer-host canvas').first();
  const face = page.locator('.orientation-cube .cube-face:visible').first();
  // The centroid is inside the actual facet, rather than a bounding box that
  // may cover another facet of the projected cube.
  const point = await face.evaluate((element) => {
    const polygon = element as SVGPolygonElement;
    const matrix = polygon.getScreenCTM()!;
    const points = Array.from(polygon.points);
    const projected = new DOMPoint(
      points.reduce((sum, p) => sum + p.x, 0) / points.length,
      points.reduce((sum, p) => sum + p.y, 0) / points.length
    ).matrixTransform(matrix);
    return { x: projected.x, y: projected.y };
  });
  await page.mouse.move(point.x, point.y);
  await face.dispatchEvent('pointerover');
  await page.waitForTimeout(500);
  // Repaint while the fill is already at its target. The previous fade
  // stepped away from 1 again and requested redundant fade frames.
  await canvas.evaluate((element) =>
    element.dispatchEvent(
      new CustomEvent('openzcad:e2e-pixel-ratio', {
        detail: { value: devicePixelRatio }
      })
    )
  );
  await page.waitForTimeout(700);
  const settled = await canvas.getAttribute('data-e2e-frames');
  await page.waitForTimeout(350);
  expect(await canvas.getAttribute('data-e2e-frames')).toBe(settled);
});

/** Holds the worker's complete-rebuild replies, so a release stays validating. */
async function holdValidation(page: Page) {
  await page.addInitScript(() => {
    const finals: (() => void)[] = [];
    window.__holdFinal = {
      hold: false,
      held: 0,
      release() {
        this.hold = false;
        for (const deliver of finals.splice(0)) deliver();
      }
    };
    const descriptor = Object.getOwnPropertyDescriptor(
      Worker.prototype,
      'onmessage'
    )!;
    Object.defineProperty(Worker.prototype, 'onmessage', {
      ...descriptor,
      set(listener: (event: MessageEvent) => void) {
        descriptor.set!.call(this, (event: MessageEvent) => {
          const result = event.data as { type?: string; requestId?: string };
          const gate = window.__holdFinal!;
          if (
            gate.hold &&
            result.type === 'sync' &&
            typeof result.requestId === 'string'
          ) {
            gate.held += 1;
            finals.push(() => listener.call(this, event));
          } else listener.call(this, event);
        });
      }
    });
  });
}

test('the viewport goes back to sleep after a typed face offset is cancelled', async ({
  page
}) => {
  // Escape from the keypad restored the face-offset proxy, which cleared the
  // fade set under a highlight retired a moment before. That highlight never
  // finished fading, so the loop drew the still scene at full rate until the
  // page was closed, and a Fit after it never came to rest
  // (panel-dock.spec.ts, "Fit frames what is left").
  await newProject(page, 'Idle after typed offset');
  await addBox(page);
  await waitForStillViewport(page);
  expect(await pickPlanarFace(page, { x: 0, y: 0, z: 1 })).not.toBeNull();
  await page.getByTestId('direct-manipulation-value').click();
  const keypad = page.locator('.numeric-keypad');
  await expect(keypad).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(keypad).toHaveCount(0);
  await waitForStillViewport(page);
  // Clearing the pick retires its highlight too, and still comes to rest.
  await page.keyboard.press('Escape');
  await expect(page.locator('.selection-callout-chip')).toHaveCount(0);
  await waitForStillViewport(page);
});

test('a normal-to-face glide does not replay when the bodies change later', async ({
  page
}) => {
  await newProject(page, 'Normal to face once');
  await addBox(page);
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(() =>
      canvas.evaluate(
        (element) =>
          new Promise((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-select-planar-face', {
                detail: { normal: { x: 0, y: 0, z: 1 }, resolve }
              })
            );
          })
      )
    )
    .not.toBeNull();
  const viewDirection = (pose: CameraState) => {
    const direction = pose.position.map(
      (value, axis) => value - pose.target[axis]!
    );
    const length = Math.hypot(...direction);
    return direction.map((value) => value / length);
  };
  const faceOn = (pose: CameraState) => Math.abs(viewDirection(pose)[2]!);
  // The pick hook resolves before React commits its selection. Let the
  // initial framing and picked-face state settle before the shortcut.
  await expect(
    page.getByRole('group', { name: 'Picked', exact: true })
  ).toBeVisible();
  await waitForStillViewport(page);
  await page.keyboard.press('Space');
  // The glide ends looking straight down the face normal.
  await expect
    .poll(async () => faceOn(await camera(canvas)), { timeout: 15_000 })
    .toBeGreaterThan(0.999);
  await waitForStillViewport(page);

  // Turn away from the face, pressing on empty canvas (the armed face would
  // take the press as a push/pull).
  // The dock now covers the old fixed anchor near the canvas's left edge.
  const [start] = await bareCanvasDrags(page, { count: 1, dragX: 80 });
  const fromX = start!.x;
  const fromY = start!.y;
  await page.keyboard.down('Shift');
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + 30, fromY - 180, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  // Consecutive reads may see the same RAF while damping still runs.
  // Require a full quiet window before taking the reference pose.
  await waitForStillViewport(page);
  const turned = await camera(canvas);
  // Turned well away from looking straight down the face normal.
  expect(faceOn(turned)).toBeLessThan(0.99);

  // Hiding and showing the body hands the viewer new bodies, with the face
  // still in them: the camera must stay where the user turned it.
  await page.getByRole('button', { name: 'Hide body Box 1' }).click();
  await page.getByRole('button', { name: 'Show body Box 1' }).click();
  await expectBodyCount(page, 1);
  await waitForStillViewport(page);
  const after = await camera(canvas);
  // Not glided back to the face: still looking the way it was turned (a
  // re-frame may nudge the distance, not the direction).
  expect(faceOn(after)).toBeLessThan(0.99);
  const before = viewDirection(turned);
  const alignment = viewDirection(after).reduce(
    (sum, value, axis) => sum + value * before[axis]!,
    0
  );
  expect(alignment).toBeGreaterThan(0.9999);
});

test('the edge radius handle is not rebuilt when its keypad opens or a preview lands', async ({
  page
}) => {
  test.setTimeout(process.env.CI ? 240_000 : 120_000);
  await newProject(page, 'Edge handle steady');
  await addBox(page);
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              setTimeout(() => resolve(false), 1500);
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  await expect(canvas).toHaveAttribute('data-e2e-edge-rig-builds', /\d+/);
  const builds = () =>
    canvas.evaluate((element) => Number(element.dataset.e2eEdgeRigBuilds));
  const armed = await builds();

  await page.getByTestId('direct-manipulation-value').click();
  const keypad = page.getByRole('dialog', { name: 'Radius value' });
  await expect(keypad).toBeVisible();
  await page.waitForTimeout(300);
  expect(await builds()).toBe(armed);

  await keypad.getByRole('textbox').fill('2');
  await expect
    .poll(() =>
      canvas.evaluate((element) =>
        Number(element.dataset.e2ePreviewBlendCount ?? 0)
      )
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await builds()).toBe(armed);
});

test('hiding a body takes its armed edge handle with it', async ({ page }) => {
  test.setTimeout(process.env.CI ? 240_000 : 120_000);
  await newProject(page, 'Edge handle hidden body');
  await addBox(page);
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              setTimeout(() => resolve(false), 1500);
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  await expect(canvas).toHaveAttribute(
    'data-e2e-chip-anchor-rig',
    'edge-radius'
  );
  await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();

  await page.getByRole('button', { name: 'Hide body Box 1' }).click();
  await expectBodyCount(page, 0);
  // No handle left floating where the hidden body was, to edit it unseen.
  await expect(page.getByTestId('direct-manipulation-value')).toBeHidden();
  await expect(canvas).not.toHaveAttribute('data-e2e-handle-x', /.+/);
});

test('the cylinder radius handle stays on screen while its release validates', async ({
  page
}) => {
  test.setTimeout(process.env.CI ? 240_000 : 120_000);
  await holdValidation(page);
  await newProject(page, 'Cylinder handle steady');
  await createPrimitiveInPlace(page, 'cylinder');
  await expectBodyCount(page, 1);
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(async () => {
      await canvas.evaluate((element) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-cylinder', {
            detail: { surface: 'wall' }
          })
        )
      );
      return canvas.getAttribute('data-e2e-chip-anchor-rig');
    })
    .toBe('cylinder-radius');
  await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    pixels: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + handle.x;
  const y = bounds.y + handle.y;

  await canvas.evaluate((element) => {
    const log: { t: number; value: string | null }[] = [];
    window.__handleLog = log;
    new MutationObserver(() =>
      log.push({
        t: performance.now(),
        value: element.getAttribute('data-e2e-handle-x')
      })
    ).observe(element, {
      attributes: true,
      attributeFilter: ['data-e2e-handle-x']
    });
  });
  await page.evaluate(() => {
    window.__holdFinal!.hold = true;
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    x + handle.dx * handle.pixels * 2,
    y + handle.dy * handle.pixels * 2,
    { steps: 12 }
  );
  const released = await page.evaluate(() => performance.now());
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__holdFinal!.held))
    .toBeGreaterThan(0);
  await page.waitForTimeout(500);
  // Held where it was let go for the whole validation.
  expect(
    await page.evaluate(
      (from) =>
        (window.__handleLog ?? []).filter(
          (entry) => entry.t >= from && !entry.value
        ).length,
      released
    )
  ).toBe(0);
  await page.evaluate(() => window.__holdFinal!.release());
});

/** The camera once the viewport has stopped drawing. */
async function restingCamera(page: Page): Promise<CameraState> {
  await waitForStillViewport(page);
  return camera(page.locator('.viewer-host canvas'));
}

function expectSameCamera(actual: CameraState, expected: CameraState) {
  for (const key of ['position', 'target'] as const) {
    expected[key].forEach((value, axis) =>
      expect(actual[key][axis], `${key}[${axis}]`).toBeCloseTo(value, 6)
    );
  }
}

/** The drawn bodies' box on the screen. */
const modelOnScreen = (page: Page) =>
  page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<{ top: number; bottom: number } | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-bodies-in-view', {
            detail: {
              resolve: (state: {
                screen: { top: number; bottom: number } | null;
              }) => resolve(state.screen)
            }
          })
        );
      })
  );

// Opening or closing a panel, a menu or a workbench, or changing mode, used
// to Fit the model again into whatever stage the panels left clear: the
// model jumped sideways each time Parts or Parameters opened, and back when
// they closed. The view is the user's: only Fit and other explicit framing
// move it. A phone's sheet covers the model's half of the stage, so there
// the model slides above it once, as it first comes up; from then on the
// view stays, the sheet closing included, until View's parts list comes up
// over it.
for (const viewport of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 }
]) {
  test(
    `opening panels and changing mode leave the camera where it was (${viewport.name})`,
    viewport.name === 'desktop' ? { tag: '@ci-smoke' } : {},
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(viewport);
      await stubAnonymousApi(page);
      await page.goto('/');
      await page
        .getByRole('button', { name: /Open demo: Mounting Bracket/ })
        .click();
      const tweak = page.getByRole('button', { name: 'Tweak', exact: true });
      await expect(tweak).toBeVisible({ timeout: 90_000 });
      await expectBodyCount(page, 1);
      let start = await restingCamera(page);

      await tweak.click();
      const parameters = page
        .getByRole('toolbar', { name: 'Tweak tools' })
        .getByRole('button', { name: 'Parameters', exact: true });
      await expect(parameters).toBeVisible({ timeout: 30_000 });
      if (viewport.name === 'phone') {
        start = await restingCamera(page);
        // The one move a phone makes: the model above the sheet, not under.
        const model = await modelOnScreen(page);
        const sheet = await page.locator('.tweak-flyouts').boundingBox();
        expect(model, 'the model is drawn').not.toBeNull();
        expect(sheet, 'the sheet is up').not.toBeNull();
        expect(model!.bottom).toBeLessThanOrEqual(sheet!.y + 1);
      } else {
        expectSameCamera(await restingCamera(page), start);
      }

      // Each toggle of the Parameters table and the parts list, both ways.
      for (let step = 0; step < 2; step += 1) {
        await parameters.click();
        expectSameCamera(await restingCamera(page), start);
        await page
          .getByRole('button', { name: /^(Show|Hide) the parts list$/ })
          .first()
          .click();
        expectSameCamera(await restingCamera(page), start);
      }

      await page.getByRole('button', { name: 'View', exact: true }).click();
      if (viewport.name === 'phone') {
        // Left open, the parts list heads View's stage, right where the model
        // stood above Tweak's sheet: the model comes out from under it.
        start = await restingCamera(page);
        const model = await modelOnScreen(page);
        const list = await page.locator('.view-mode-rail').boundingBox();
        expect(model, 'the model is drawn').not.toBeNull();
        expect(list, 'the parts list is up').not.toBeNull();
        expect(model!.top).toBeGreaterThanOrEqual(list!.y + list!.height - 1);
      } else {
        expectSameCamera(await restingCamera(page), start);
      }
      await page.getByRole('button', { name: 'Build', exact: true }).click();
      expectSameCamera(await restingCamera(page), start);
    }
  );
}

// View's and Tweak's panels were centred on their rail, so they stood at a
// different height for every model, and a refused value's extra line moved
// every row under the pointer. Enter let go of the field it committed.
test('View’s and Tweak’s panels hold their place while a value is edited', async ({
  page
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await stubAnonymousApi(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /Open demo: Mounting Bracket/ })
    .click();
  const mode = (name: string) =>
    page.getByRole('button', { name, exact: true }).click();
  const top = async (panel: Locator) => {
    await expect(panel).toBeVisible({ timeout: 90_000 });
    return Math.round((await panel.boundingBox())!.y);
  };
  const parts = page.getByRole('complementary', { name: 'Parts' });
  await expect(
    page.getByRole('button', { name: 'Tweak', exact: true })
  ).toBeVisible({ timeout: 90_000 });
  await expectBodyCount(page, 1);
  await mode('View');
  const place = await top(parts);
  await mode('Tweak');
  expect(await top(parts)).toBe(place);
  // Both fit the window, the list whole: only the table gives up height.
  const rows = parts.locator('.view-mode-rail-list');
  expect(
    await rows.evaluate((list) => list.scrollHeight - list.clientHeight)
  ).toBe(0);

  const table = page.locator('.tweak-panel');
  const width = page.getByLabel('Expression for width', { exact: true });
  const tableTop = await top(table);
  const row = (await width.boundingBox())!.y;
  await width.fill('nope+');
  await width.press('Enter');
  await expect(table.getByRole('alert')).toBeVisible();
  expect(await top(table)).toBe(tableTop);
  expect((await width.boundingBox())!.y).toBe(row);
  await expect(width).toBeFocused();

  // The caret stays through a commit, and undo there is the document's.
  await width.fill('90');
  await width.press('Enter');
  await expect(page.getByText('Parameter width updated.')).toBeVisible();
  await expect(table.getByRole('alert')).toHaveCount(0);
  await expect(width).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(width).toHaveValue('80');
  await expect(width).toBeFocused();

  // Close hands the keyboard back to the rail's own button.
  await parts.getByRole('button', { name: 'Close parts' }).press('Enter');
  await expect(parts).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Show the parts list' })
  ).toBeFocused();
});
