import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * L13: a 3Dconnexion SpaceMouse over WebHID. The browser's device is
 * replaced by a fake that this browser already allows (as after an earlier
 * Connect), so the workspace reopens it on load with no chooser, and the
 * test sends the SpaceMouse Pro's own reports: report 1 translation, report
 * 2 rotation (three little-endian int16 each), report 3 buttons.
 */

declare global {
  interface Window {
    __spaceMouse?: {
      report(reportId: number, values: number[]): void;
      buttons(mask: number): void;
    };
  }
}

async function installFakeSpaceMouse(page: Page) {
  await page.addInitScript(() => {
    class FakeDevice extends EventTarget {
      opened = false;
      readonly vendorId = 0x046d;
      readonly productId = 0xc62b;
      readonly productName = 'SpaceMouse Pro';
      readonly collections = [{ usagePage: 0x01, usage: 0x08 }];
      async open() {
        this.opened = true;
      }
      async close() {
        this.opened = false;
      }
      send(reportId: number, data: DataView) {
        this.dispatchEvent(
          Object.assign(new Event('inputreport'), {
            device: this,
            reportId,
            data
          })
        );
      }
    }
    const device = new FakeDevice();
    const hid = Object.assign(new EventTarget(), {
      getDevices: async () => [device],
      requestDevice: async () => [device]
    });
    Object.defineProperty(Navigator.prototype, 'hid', {
      configurable: true,
      get: () => hid
    });
    window.__spaceMouse = {
      report(reportId, values) {
        const data = new DataView(new ArrayBuffer(values.length * 2));
        values.forEach((value, index) => data.setInt16(index * 2, value, true));
        device.send(reportId, data);
      },
      buttons(mask) {
        const data = new DataView(new ArrayBuffer(4));
        data.setUint32(0, mask >>> 0, true);
        device.send(3, data);
      }
    };
  });
}

async function openBlock(page: Page) {
  await stubApi(page, { commandFoldClosed: true });
  const sketch = addSketchFeature(
    createProjectDocument('SpaceMouse fixture', toUserId('user_e2e')),
    {
      name: 'Sketch 01',
      plane: 'XY',
      offset: 0,
      objects: [
        {
          objectKind: 'rectangle',
          width: 40,
          height: 30,
          centerX: 0,
          centerY: 0
        }
      ]
    }
  );
  const document = extrudeSketch(sketch.document, {
    name: 'Extrude',
    sketchId: sketch.sketchId,
    distance: '20'
  }).document;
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
  await page.goto('/');
  await page.getByLabel('Project name').fill(document.name);
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas').first();
  await expect(canvas).toHaveAttribute('data-e2e-camera-distance', /.+/, {
    timeout: 30_000
  });
  // Start from the revealed workspace with the view at rest. Under the
  // startup cover the opening fit keeps framing the stage as it settles, and
  // on a slow runner a fixed 800 ms wait still left the cover up ("Building
  // the model"): the twist then read the fit's own frames as its turn and
  // let go after one step (0.04 rad).
  await expect(page.locator('.workspace-reveal')).toHaveClass(/\bis-ready\b/, {
    timeout: 60_000
  });
  await waitForStillViewport(page);
  return canvas;
}

async function recordOrientation(canvas: Locator) {
  await canvas.evaluate((element) => {
    const camera = element as HTMLCanvasElement & {
      __orientations?: number[][];
    };
    camera.__orientations = [];
    element.addEventListener('openzcad:e2e-camera-frame', (event) => {
      camera.__orientations!.push(
        (event as CustomEvent<{ orientation: number[] }>).detail.orientation
      );
    });
  });
}

async function cameraState(canvas: Locator) {
  return canvas.evaluate((element) => {
    const camera = element as HTMLCanvasElement & {
      __orientations?: number[][];
    };
    return {
      distance: Number(element.dataset.e2eCameraDistance),
      orientations: [...(camera.__orientations ?? [])]
    };
  });
}

/** Whether the camera's last orientation holds still for `ms`. */
async function stillFor(page: Page, canvas: Locator, ms: number) {
  const first = (await cameraState(canvas)).orientations.at(-1);
  await page.waitForTimeout(ms);
  const last = (await cameraState(canvas)).orientations.at(-1);
  return !!first && !!last && angleBetween(first, last) < 1e-6;
}

const angleBetween = (a: number[], b: number[]) =>
  2 *
  Math.acos(
    Math.min(
      1,
      Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!)
    )
  );

/** The camera's view direction, (0, 0, −1) turned by its quaternion. */
function viewDirection([x, y, z, w]: number[]) {
  const [qx, qy, qz, qw] = [x!, y!, z!, w!];
  return [
    -2 * (qx * qz + qw * qy),
    -2 * (qy * qz - qw * qx),
    -(1 - 2 * (qx * qx + qy * qy))
  ];
}

/** The camera's screen up, (0, 1, 0) turned by its quaternion. */
function screenUp([x, y, z, w]: number[]) {
  const [qx, qy, qz, qw] = [x!, y!, z!, w!];
  return [
    2 * (qx * qy - qw * qz),
    1 - 2 * (qx * qx + qz * qz),
    2 * (qy * qz + qw * qx)
  ];
}

const angle3 = (a: number[], b: number[]) =>
  Math.acos(
    Math.min(1, Math.max(-1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))
  );

const sendButtons = (page: Page, mask: number) =>
  page.evaluate((bits) => window.__spaceMouse!.buttons(bits), mask);

/** Bits of the SpaceMouse Pro's keys (3Dconnexion's key number − 1). */
const KEY = { top: 2, roll: 8, shift: 24 } as const;

const sendReport = (page: Page, reportId: number, values: number[]) =>
  page.evaluate(([id, data]) => window.__spaceMouse!.report(id, data), [
    reportId,
    values
  ] as const);

/**
 * Holds the cap at `axes` (report 2, rotation) until the recorded view has
 * turned more than `past` radians from `from` (the first recorded frame when
 * null), read as `measure`, and lets go on that very frame. Returns how many
 * frames were recorded when it let go: the neutral report replaces the held
 * axes at once, so no later frame may turn the view.
 *
 * The page decides the release, frame by frame. A runner-side poll held the
 * cap for as long as its round took, so how far the view turned depended on
 * the runner's speed (2.4 rad/s at full deflection), and past half a turn
 * the angle between two orientations reads smaller again.
 */
async function holdUntilTurned(
  canvas: Locator,
  axes: number[],
  {
    measure,
    past,
    minFrames = 0,
    from = null
  }: {
    /** The whole camera turn, or the turn of the screen's up only. */
    measure: 'orientation' | 'screen-up';
    past: number;
    /** Frames that must be recorded before the turn counts. */
    minFrames?: number;
    from?: number[] | null;
  }
): Promise<number> {
  return canvas.evaluate(
    (element, { axes, measure, past, minFrames, from }) =>
      new Promise<number>((resolve, reject) => {
        const frames = (
          element as HTMLCanvasElement & { __orientations: number[][] }
        ).__orientations;
        const up = ([x, y, z, w]: number[]) => [
          2 * (x! * y! - w! * z!),
          1 - 2 * (x! * x! + z! * z!),
          2 * (y! * z! + w! * x!)
        ];
        const dot = (a: number[], b: number[]) =>
          a.reduce((sum, value, index) => sum + value * b[index]!, 0);
        const turned = (a: number[], b: number[]) =>
          measure === 'orientation'
            ? 2 * Math.acos(Math.min(1, Math.abs(dot(a, b))))
            : Math.acos(Math.min(1, Math.max(-1, dot(up(a), up(b)))));
        const finish = (outcome: () => void) => {
          element.removeEventListener('openzcad:e2e-camera-frame', onFrame);
          window.clearTimeout(timer);
          window.__spaceMouse!.report(2, [0, 0, 0]);
          outcome();
        };
        // Registered after `recordOrientation`'s listener, so the frame is
        // already recorded when this reads it.
        const onFrame = () => {
          const first = from ?? frames[0];
          const last = frames.at(-1);
          if (
            frames.length > minFrames &&
            first &&
            last &&
            turned(first, last) > past
          )
            finish(() => resolve(frames.length));
        };
        const timer = window.setTimeout(
          () =>
            finish(() =>
              reject(new Error(`The view did not turn past ${past} rad.`))
            ),
          15_000
        );
        element.addEventListener('openzcad:e2e-camera-frame', onFrame);
        window.__spaceMouse!.report(2, axes);
      }),
    { axes, measure, past, minFrames, from }
  );
}

test.describe('3D mouse', () => {
  test(
    'a held twist turns the view until the cap is let go',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await installFakeSpaceMouse(page);
      const canvas = await openBlock(page);
      await recordOrientation(canvas);
      const before = await cameraState(canvas);

      // Twist at full deflection (report 2, Z rotation), held until the
      // view has turned, then let go on that frame. Holding for a fixed time
      // instead turned too little on a loaded runner, which draws fewer
      // frames; counting the frames at the release means no frame recorded
      // after it may turn the view, however fast or slow the runner draws.
      const held = await holdUntilTurned(canvas, [0, 0, 350], {
        measure: 'orientation',
        past: 0.3,
        minFrames: 5
      });
      await expect
        .poll(() => stillFor(page, canvas, 400), { timeout: 15_000 })
        .toBe(true);
      const turned = await cameraState(canvas);
      const frames = turned.orientations;
      expect(frames.length).toBeGreaterThan(5);
      expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeGreaterThan(0.3);
      // A turn about the orbit target keeps the viewing distance.
      expect(turned.distance).toBeCloseTo(before.distance, 1);

      // Still released a while later. The loop may sleep while nothing
      // moves, so draw fresh frames with a small pull (a zoom, which does
      // not turn the view) after 800 ms.
      await page.waitForTimeout(800);
      const seen = (await cameraState(canvas)).orientations.length;
      await sendReport(page, 1, [0, 60, 0]);
      await expect
        .poll(async () => (await cameraState(canvas)).orientations.length, {
          timeout: 15_000
        })
        .toBeGreaterThan(seen + 1);
      await sendReport(page, 1, [0, 0, 0]);
      // Every frame since the release, through the fresh ones, faces as the
      // last frame before it did.
      const all = (await cameraState(canvas)).orientations;
      const atRelease = all[held - 1]!;
      for (const frame of all.slice(held)) {
        expect(angleBetween(atRelease, frame)).toBeLessThan(1e-6);
      }
    }
  );

  test('pulling the cap zooms in; T and Shift+T show top and bottom', async ({
    page
  }) => {
    await installFakeSpaceMouse(page);
    const canvas = await openBlock(page);
    const before = await cameraState(canvas);

    // Pull toward you (report 1, +Y), held until the view has zoomed in
    // (a fixed hold zoomed too little on a loaded runner), then let go.
    await sendReport(page, 1, [0, 350, 0]);
    await expect
      .poll(async () => (await cameraState(canvas)).distance, {
        timeout: 15_000
      })
      .toBeLessThan(before.distance * 0.9);
    await sendReport(page, 1, [0, 0, 0]);
    await page.waitForTimeout(400);
    const zoomed = await cameraState(canvas);
    expect(zoomed.distance).toBeLessThan(before.distance * 0.9);

    await recordOrientation(canvas);
    const lastViewZ = async () => {
      const last = (await cameraState(canvas)).orientations.at(-1);
      return last ? viewDirection(last)[2]! : 0;
    };
    await sendButtons(page, 1 << KEY.top);
    await sendButtons(page, 0);
    await expect.poll(lastViewZ).toBeLessThan(-0.999);

    // With the device's own Shift held, T shows the bottom instead.
    await sendButtons(page, 1 << KEY.shift);
    await sendButtons(page, (1 << KEY.shift) | (1 << KEY.top));
    await sendButtons(page, 0);
    await expect.poll(lastViewZ).toBeGreaterThan(0.999);
  });

  test('the cap rolls the view, and the roll key turns it a quarter', async ({
    page
  }) => {
    await installFakeSpaceMouse(page);
    const canvas = await openBlock(page);
    await recordOrientation(canvas);
    const start = (await cameraState(canvas)).orientations.at(-1) ?? null;

    // Roll the cap (report 2, Y rotation: about the axis toward you), held
    // until the picture has turned, then let go on that frame (a fixed hold
    // turned too little on a loaded runner, and a polled one could roll on
    // past a half turn, where the screen's up reads as turned less).
    await holdUntilTurned(canvas, [0, 350, 0], {
      measure: 'screen-up',
      past: 0.2,
      from: start
    });
    await page.waitForTimeout(400);
    const rolled = (await cameraState(canvas)).orientations;
    const first = start ?? rolled[0]!;
    const last = rolled.at(-1)!;
    // The view still looks the same way; only the picture has turned.
    expect(angle3(viewDirection(first), viewDirection(last))).toBeLessThan(
      0.02
    );
    expect(angle3(screenUp(first), screenUp(last))).toBeGreaterThan(0.2);

    // The roll key: a quarter turn of the screen up, view unchanged.
    await sendButtons(page, 1 << KEY.roll);
    await sendButtons(page, 0);
    await expect
      .poll(async () => {
        const now = (await cameraState(canvas)).orientations.at(-1)!;
        return angle3(screenUp(last), screenUp(now));
      })
      .toBeGreaterThan(Math.PI / 2 - 0.01);
    const settled = (await cameraState(canvas)).orientations.at(-1)!;
    expect(angle3(screenUp(last), screenUp(settled))).toBeLessThan(
      Math.PI / 2 + 0.01
    );
    expect(angle3(viewDirection(last), viewDirection(settled))).toBeLessThan(
      0.01
    );
  });
});
