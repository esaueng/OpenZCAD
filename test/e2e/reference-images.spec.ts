import { revealModelPanel, pressTool } from './openzcad-fixtures';
import { deflateSync } from 'node:zlib';
import type { Locator, Page } from '@playwright/test';
import {
  addDatumPlane,
  addReferenceImage,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type ArtifactId,
  type ProjectDocument,
  type ReferenceImageId
} from '@openzcad/shared';
import {
  clickGhostPlane,
  clickWorldPoint,
  createPrimitiveInPlace,
  enterCommandValue,
  expect,
  expectBodyCount,
  finishInPlaceCommand,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * I05: a reference image is placed in place (U09) on a plane or face where
 * it is clicked, scaled from two points clicked on it and their real
 * distance, turned and faded, moved onto a datum plane from its card, shown
 * and hidden from Objects — and never becomes a feature, a body or document
 * bytes. Its pixels live in the source blob store, by hash.
 */

/** An RGB PNG, 200 × 100 unless sized: dark left half, light right half. */
function testPng(width = 200, height = 100): Buffer {
  const rows: number[] = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(0);
    for (let x = 0; x < width; x += 1) {
      const light = x >= width / 2;
      rows.push(light ? 230 : 30, light ? 220 : 60, light ? 200 : 90);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

interface DrawnImage {
  imageId: string;
  center: { x: number; y: number; z: number };
  xAxis: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
  width: number;
  height: number;
  opacity: number;
  textured: boolean;
}

async function drawnImages(canvas: Locator): Promise<DrawnImage[]> {
  const raw = await canvas.getAttribute('data-e2e-reference-images');
  return raw ? (JSON.parse(raw) as DrawnImage[]) : [];
}

const rounded = (vector: { x: number; y: number; z: number }) => ({
  x: Math.round(vector.x * 1000) / 1000 + 0,
  y: Math.round(vector.y * 1000) / 1000 + 0,
  z: Math.round(vector.z * 1000) / 1000 + 0
});

interface StoredProject {
  name: string;
  nodes: Record<string, { kind: string }>;
  featureOrder: string[];
  bodyOrder: string[];
  commandLog: { kind: string }[];
  referenceImages?: {
    images: {
      imageId: string;
      artifactId: string;
      name: string;
      width: number;
      rotationDeg: number;
      opacity: number;
      center: { u: number; v: number };
      plane: Record<string, unknown>;
      source: { checksumSha256: string; logicalBytes: number };
    }[];
  };
}

async function storedProject(page: Page, name: string) {
  return page.evaluate(
    (projectName) =>
      new Promise<{ project: StoredProject; blobs: string[] }>(
        (resolve, reject) => {
          const request = indexedDB.open('openzcad-v2');
          request.onerror = () => reject(new Error('Could not open storage.'));
          request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction(
              ['projects', 'sourceBlobs'],
              'readonly'
            );
            const projects = transaction.objectStore('projects').getAll();
            const blobs = transaction.objectStore('sourceBlobs').getAllKeys();
            transaction.oncomplete = () => {
              db.close();
              const project = (projects.result as StoredProject[]).find(
                (candidate) => candidate.name === projectName
              );
              if (!project) reject(new Error(`No project ${projectName}.`));
              else resolve({ project, blobs: blobs.result as string[] });
            };
            transaction.onerror = () => {
              db.close();
              reject(new Error('Could not read storage.'));
            };
          };
        }
      ),
    name
  );
}

const IMAGE_ARTIFACT_ID = 'artifact_image_e2e';
const IMAGE_UPLOAD_ID = 'upload_image_e2e';

/**
 * The account side of a picture's archive: its upload is accepted, and its
 * artifact downloads the uploaded bytes back, as another device would.
 */
async function stubImageArchive(page: Page) {
  const archive = { uploaded: null as Buffer | null, downloads: 0 };
  await page.route('**/api/uploads', (route) => {
    const payload = route.request().postDataJSON() as {
      projectId: string;
      fileName: string;
      contentType: string;
      kind: string;
      metadata?: Record<string, string | number | boolean>;
    };
    if (payload.kind !== 'reference-image') return route.fallback();
    return route.fulfill({
      status: 201,
      json: {
        session: {
          uploadSessionId: IMAGE_UPLOAD_ID,
          artifactId: IMAGE_ARTIFACT_ID,
          projectId: payload.projectId,
          objectKey: `${payload.projectId}/uploads/image.png`,
          uploadUrl: `/api/uploads/${IMAGE_UPLOAD_ID}/content`,
          expiresAt: '2099-01-01T00:00:00.000Z',
          fileName: payload.fileName,
          contentType: payload.contentType,
          kind: payload.kind,
          metadata: payload.metadata ?? {}
        }
      }
    });
  });
  await page.route(`**/api/uploads/${IMAGE_UPLOAD_ID}/content`, (route) => {
    archive.uploaded = route.request().postDataBuffer();
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/artifacts/finalize', (route) =>
    (route.request().postDataJSON() as { artifactId?: string }).artifactId ===
    IMAGE_ARTIFACT_ID
      ? route.fulfill({ json: { artifactId: IMAGE_ARTIFACT_ID } })
      : route.fallback()
  );
  await page.route(`**/api/artifacts/${IMAGE_ARTIFACT_ID}`, (route) =>
    route.fulfill({ json: { artifact: null } })
  );
  await page.route(
    `**/api/artifacts/${IMAGE_ARTIFACT_ID}/download`,
    (route) => {
      archive.downloads += 1;
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: archive.uploaded ?? Buffer.alloc(0)
      });
    }
  );
  return archive;
}

async function forgetSourceBlobs(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('openzcad-v2');
        request.onerror = () => reject(new Error('Could not open storage.'));
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction('sourceBlobs', 'readwrite');
          transaction.objectStore('sourceBlobs').clear();
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onerror = () => {
            db.close();
            reject(new Error('Could not clear storage.'));
          };
        };
      })
  );
}

async function insertImage(page: Page, picture = testPng()) {
  const chooser = page.waitForEvent('filechooser');
  await pressTool(page, /^Image — /);
  await (
    await chooser
  ).setFiles({
    name: 'Bracket plan.png',
    mimeType: 'image/png',
    buffer: picture
  });
}

test('a reference image is placed, scaled from two points, moved, faded and hidden without touching the model', async ({
  page
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await stubApi(page);
  const archive = await stubImageArchive(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const projectName = 'Traced bracket';
  await page.goto('/');
  await page.getByLabel('Project name').fill(projectName);
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  const inspector = page.getByRole('region', { name: 'Feature inspector' });

  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '20', depth: '20', height: '20' }
  });
  await expectBodyCount(page, 1);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/, {
    timeout: 20_000
  });
  const before = (await storedProject(page, projectName)).project;

  // Insert: the file dialog opens, then the Image command asks for a plane.
  // A click on the Top (XY) ghost plane puts the picture there, centred
  // where it was clicked (on the sketch snap), 100 mm wide at
  // its own 2:1 aspect, drawn from its decoded pixels. Nothing is added yet.
  await insertImage(page);
  const imageBar = page.getByRole('group', { name: 'Image command' });
  await expect(imageBar).toContainText('Pick a plane or flat face');
  const clicked = await clickGhostPlane(page, 'XY');
  await expect(imageBar).toContainText('Click to move it');
  await expect
    .poll(async () => drawnImages(canvas))
    .toEqual([
      expect.objectContaining({
        normal: { x: 0, y: 0, z: 1 },
        width: 100,
        height: 50,
        textured: true
      })
    ]);
  // The sketch snap moves it at most one grid step from the click.
  const { center } = (await drawnImages(canvas))[0]!;
  expect(center.z).toBe(0);
  expect(Math.abs(center.x - clicked[0])).toBeLessThan(5);
  expect(Math.abs(center.y - clicked[1])).toBeLessThan(5);
  const objects = page.getByRole('list', { name: 'Objects' });
  await revealModelPanel(page, 'Objects');
  await expect(
    objects.getByRole('button', { name: /^Bracket plan/ })
  ).toHaveCount(0);

  // The corner handle's chip sizes it: 40 mm wide.
  await enterCommandValue(page, 'width', '40');
  await expect.poll(async () => (await drawnImages(canvas))[0]?.width).toBe(40);

  // Two-point scale: clicks 10 mm apart along the picture's middle row are
  // 50 px apart on the 200 px picture; 15 mm apart in reality makes the
  // image 60 mm wide (30 mm tall).
  const options = imageBar.locator('summary');
  await options.click();
  await imageBar.getByRole('radio', { name: 'Scale' }).click();
  await options.click();
  await expect(imageBar).toContainText('Click the first of two points');
  // (Both clear of the command bar along the canvas's bottom edge.)
  await clickWorldPoint(page, [center.x - 5, center.y, 0]);
  await expect(imageBar).toContainText('Click the second point');
  await clickWorldPoint(page, [center.x + 5, center.y, 0]);
  await expect(imageBar).toContainText('Click the distance');
  await enterCommandValue(page, 'span', '15');
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.width)
    .toBeCloseTo(60, 0);

  // Turn and fade it; the viewport follows before Done.
  await enterCommandValue(page, 'rotation', '90');
  await options.click();
  await imageBar.getByRole('combobox', { name: 'Opacity' }).selectOption('0.3');
  await options.click();
  await expect
    .poll(async () => drawnImages(canvas))
    .toEqual([
      expect.objectContaining({
        center,
        opacity: 0.3
      })
    ]);
  const [turned] = await drawnImages(canvas);
  expect(rounded(turned!.xAxis)).toEqual({ x: 0, y: 1, z: 0 });
  expect(turned!.height).toBeCloseTo(turned!.width / 2, 6);
  await finishInPlaceCommand(page, 'Image');
  await expect(
    objects.getByRole('button', { name: /^Bracket plan/ })
  ).toBeVisible();

  // A datum plane carries it: 8 above Top, it follows the plane.
  await pressTool(page, /^Plane — /);
  await clickGhostPlane(page, 'XY');
  await enterCommandValue(page, 'offset', '8');
  await finishInPlaceCommand(page, 'Plane');
  await expect(
    page.locator('.feature-row', { hasText: 'Plane 1' })
  ).toBeVisible();
  await objects.getByRole('button', { name: /^Bracket plan/ }).click();
  await inspector
    .getByRole('combobox', { name: 'Plane' })
    .selectOption({ label: 'Plane 1' });
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.center.z)
    .toBe(8);
  await inspector.getByRole('button', { name: 'Done' }).click();

  // Hidden and shown from Objects, as view state.
  await objects
    .getByRole('button', { name: 'Hide image Bracket plan' })
    .click();
  await expect.poll(async () => drawnImages(canvas)).toEqual([]);
  await objects
    .getByRole('button', { name: 'Show image Bracket plan' })
    .click();
  await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);

  // Never a feature or a body, and the document holds only the reference.
  await expectBodyCount(page, 1);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/, {
    timeout: 20_000
  });
  const { project, blobs } = await storedProject(page, projectName);
  expect(project.featureOrder).toHaveLength(before.featureOrder.length + 1);
  expect(project.bodyOrder).toEqual(before.bodyOrder);
  const [image] = project.referenceImages!.images;
  expect(image).toMatchObject({
    name: 'Bracket plan',
    rotationDeg: 90,
    opacity: 0.3,
    center: { u: center.x, v: center.y }
  });
  expect(image!.width).toBeCloseTo(60, 0);
  expect(image!.plane).toMatchObject({ type: 'datum' });
  expect(blobs).toContain(image!.source.checksumSha256);
  // Archived as its own artifact, byte for byte.
  expect(image).toMatchObject({ artifactId: IMAGE_ARTIFACT_ID });
  expect(archive.uploaded?.equals(testPng())).toBe(true);
  expect(JSON.stringify(project)).not.toMatch(/iVBORw0KGgo|data:image/);
  expect(
    project.commandLog
      .filter((command) => command.kind.startsWith('reference-image.'))
      .map((command) => command.kind)
  ).toEqual([
    // Placed in place: one add, however long it took to place; then the
    // card's move onto the datum.
    'reference-image.add',
    'reference-image.update'
  ]);

  // Undo puts it back on Top, and Redo reattaches it to the datum.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.center.z)
    .toBe(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.center.z)
    .toBe(8);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/, {
    timeout: 20_000
  });
  // Hide both references, then reload with no document edit in between.
  await objects.getByRole('button', { name: 'Hide plane Plane 1' }).click();
  await objects
    .getByRole('button', { name: 'Hide image Bracket plan' })
    .click();
  await page.reload();
  const showPlane = objects.getByRole('button', { name: 'Show plane Plane 1' });
  const showImage = objects.getByRole('button', {
    name: 'Show image Bracket plan'
  });
  await expect(showPlane).toBeVisible({ timeout: 20_000 });
  await expect(showImage).toBeVisible();
  await expect.poll(async () => drawnImages(canvas)).toEqual([]);
  await showPlane.click();
  await showImage.click();
  await expect
    .poll(async () => drawnImages(canvas), { timeout: 20_000 })
    .toEqual([expect.objectContaining({ textured: true })]);
  expect((await drawnImages(canvas))[0]!.width).toBeCloseTo(60, 0);
  expect(archive.downloads).toBe(0);
  // A device without the picture resolves it from the archived artifact.
  await forgetSourceBlobs(page);
  await page.reload();
  await expect(
    objects.getByRole('button', { name: 'Hide plane Plane 1' })
  ).toBeVisible({ timeout: 20_000 });
  // Reopening the project, then reading and decoding the picture, outlasts
  // the default poll on a loaded runner.
  await expect
    .poll(async () => drawnImages(canvas), { timeout: 20_000 })
    .toEqual([expect.objectContaining({ textured: true })]);
  expect((await drawnImages(canvas))[0]!.width).toBeCloseTo(60, 0);
  expect(archive.downloads).toBe(1);

  // Deleted from its card, and the delete undoes.
  await objects.getByRole('button', { name: /^Bracket plan/ }).click();
  await inspector.getByLabel('More actions').click();
  await inspector.getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(async () => drawnImages(canvas)).toEqual([]);
  await expect(
    objects.getByRole('button', { name: /^Bracket plan/ })
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);
  await expect(page.getByRole('contentinfo')).toContainText('warnings0');
  expect(errors).toEqual([]);
});

test('an image inserted with a flat face selected lies on that face', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Face image');
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '20', depth: '20', height: '20' }
  });
  await expectBodyCount(page, 1);
  await expect(page.getByRole('contentinfo')).not.toContainText('Rebuilding', {
    timeout: 60_000
  });
  await page.keyboard.press('Escape');
  await waitForStillViewport(page);

  // Click over the box until a face is selected.
  const bounds = (await canvas.boundingBox())!;
  let picked = false;
  for (let row = 3; row < 8 && !picked; row += 1) {
    for (let column = 3; column < 8 && !picked; column += 1) {
      await page.mouse.click(
        bounds.x + (bounds.width * column) / 10,
        bounds.y + (bounds.height * row) / 10
      );
      await page.waitForTimeout(150);
      picked = !!(await canvas.getAttribute('data-e2e-selected-face'));
    }
  }
  expect(picked).toBe(true);

  // U09: it starts in place, already on that face and centred on it.
  await insertImage(page);
  const imageBar = page.getByRole('group', { name: 'Image command' });
  await expect(imageBar).toContainText('Click to move it');
  await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);
  const [drawn] = await drawnImages(canvas);
  // On one of the box's six faces: centred on it, along its normal.
  const normal = rounded(drawn!.normal);
  const center = rounded(drawn!.center);
  expect(Math.abs(normal.x) + Math.abs(normal.y) + Math.abs(normal.z)).toBe(1);
  const along = (['x', 'y', 'z'] as const).find((axis) => normal[axis] !== 0)!;
  expect(center[along]).toBe(normal[along] > 0 ? 20 : 0);
  for (const axis of (['x', 'y', 'z'] as const).filter((a) => a !== along))
    expect(center[axis]).toBe(10);
  await finishInPlaceCommand(page, 'Image');
  await expect(
    page
      .getByRole('list', { name: 'Objects' })
      .getByRole('button', { name: /^Bracket plan/ })
  ).toBeVisible();
});

test('an image canceled while it is placed adds nothing', async ({ page }) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Canceled image');
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  await insertImage(page);
  const imageBar = page.getByRole('group', { name: 'Image command' });
  await expect(imageBar).toContainText('Pick a plane or flat face');
  await clickGhostPlane(page, 'XY');
  await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(imageBar).toHaveCount(0);
  await expect.poll(async () => drawnImages(canvas)).toEqual([]);
  await expect(
    page
      .getByRole('list', { name: 'Objects' })
      .getByRole('button', { name: /^Bracket plan/ })
  ).toHaveCount(0);
});

test('an image another tool took over from comes back whole on Undo', async ({
  page
}) => {
  // Its bytes were let go with the command, so Undo and Done added an image
  // that stayed blank for good.
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Dropped image');
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  const storedPictures = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('openzcad-v2');
          request.onerror = () => reject(new Error('Could not open storage.'));
          request.onsuccess = () => {
            const db = request.result;
            const count = db
              .transaction('sourceBlobs', 'readonly')
              .objectStore('sourceBlobs')
              .count();
            count.onsuccess = () => {
              db.close();
              resolve(count.result);
            };
          };
        })
    );
  await insertImage(page);
  const imageBar = page.getByRole('group', { name: 'Image command' });
  await expect(imageBar).toContainText('Pick a plane or flat face');
  await clickGhostPlane(page, 'XY');
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.textured)
    .toBe(true);
  await enterCommandValue(page, 'width', '80');

  await pressTool(page, /^Box \(B\)/);
  await expect(imageBar).toHaveCount(0);
  const undo = page
    .locator('.toast', { hasText: 'Image canceled' })
    .getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  await expect.poll(storedPictures).toBe(1);
  await undo.click();
  await expect(imageBar).toBeVisible();
  await expect
    .poll(async () => (await drawnImages(canvas))[0])
    .toMatchObject({ width: 80, textured: true });
  await finishInPlaceCommand(page, 'Image');

  // Read again from this device's store, where the project names its file.
  await expect
    .poll(
      async () => {
        const { project, blobs } = await storedProject(page, 'Dropped image');
        const [image] = project.referenceImages?.images ?? [];
        return image ? blobs.includes(image.source.checksumSha256) : null;
      },
      { timeout: 30_000 }
    )
    .toBe(true);
  await page.reload();
  await expect
    .poll(async () => (await drawnImages(canvas))[0]?.textured, {
      timeout: 60_000
    })
    .toBe(true);

  // Dropped and not taken back, its bytes go once the notice does.
  await insertImage(page, testPng(120, 60));
  await expect(imageBar).toContainText('Pick a plane or flat face');
  await clickGhostPlane(page, 'XY');
  await enterCommandValue(page, 'width', '30');
  await pressTool(page, /^Box \(B\)/);
  await expect(undo).toBeVisible();
  await expect.poll(storedPictures).toBe(2);
  await expect(undo).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(storedPictures).toBe(1);
});

test(
  'a previewed version shows no picture the project added after it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // #2422: the save has no reference image; the project adds one. Over
    // the version the viewport draws the version's pictures, on screen and
    // in a PNG of the view.
    test.setTimeout(180_000);
    await stubApi(page);
    await stubImageArchive(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByLabel('Project name').fill('Preview Pictures');
    await page.getByRole('button', { name: 'New project' }).click();
    const canvas = page.locator('.viewer-host canvas');
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '20', depth: '20', height: '20' }
    });
    await expectBodyCount(page, 1);
    await page.keyboard.press('ControlOrMeta+s');
    await revealModelPanel(page, 'Revisions');
    const saved = page.locator('.revision-row', {
      has: page.locator('.revision-reason', { hasText: 'Manual save' })
    });
    await expect(saved).toBeVisible();

    await insertImage(page);
    const imageBar = page.getByRole('group', { name: 'Image command' });
    await expect(imageBar).toContainText('Pick a plane or flat face');
    await clickGhostPlane(page, 'XY');
    await expect(imageBar).toContainText('Click to move it');
    await finishInPlaceCommand(page, 'Image');
    await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);

    await revealModelPanel(page, 'Revisions');
    await saved.hover();
    await saved.getByRole('button', { name: 'Preview Manual save' }).click();
    const notice = page.getByRole('region', { name: 'Save preview' });
    await expect(notice).toContainText('Previewing “Manual save”');
    await expect.poll(async () => drawnImages(canvas)).toEqual([]);

    await notice.getByRole('button', { name: 'Close preview' }).click();
    await expect(notice).toHaveCount(0);
    await expect.poll(async () => (await drawnImages(canvas)).length).toBe(1);
  }
);

/**
 * A project with a tilted three-point datum ("Tilt plane", normal
 * (0, −√½, √½)) and an offset datum 3 off it ("Sheet plane"), with a
 * picture on the datum `imageOn` names, opened from the account as created.
 */
async function openImageOnDatum(
  page: Page,
  name: string,
  imageOn: 'tilt' | 'sheet'
) {
  await stubApi(page);
  let document: ProjectDocument = createProjectDocument(
    name,
    toUserId('user_e2e')
  );
  const tilt = addDatumPlane(document, {
    name: 'Tilt plane',
    definition: {
      kind: 'three-point',
      points: [
        { type: 'point', point: { x: 0, y: 0, z: 0 } },
        { type: 'point', point: { x: 10, y: 0, z: 0 } },
        { type: 'point', point: { x: 0, y: 10, z: 10 } }
      ]
    }
  });
  document = tilt.document;
  const sheet = addDatumPlane(document, {
    name: 'Sheet plane',
    definition: {
      kind: 'offset',
      source: { type: 'datum', datumFeatureId: tilt.featureId },
      offset: 3
    }
  });
  document = addReferenceImage(sheet.document, {
    image: {
      imageId: 'rimg_marked' as ReferenceImageId,
      name: 'Marked plan',
      contentType: 'image/png',
      source: {
        marker: 'openzcad-source-ref',
        version: 1,
        hashAlgorithm: 'sha256',
        checksumSha256: 'c'.repeat(64),
        logicalBytes: 10
      },
      artifactId: 'artifact_marked' as ArtifactId,
      pixelWidth: 200,
      pixelHeight: 100,
      plane: {
        type: 'datum',
        datumFeatureId: imageOn === 'tilt' ? tilt.featureId : sheet.featureId
      },
      center: { u: 5, v: 2 },
      rotationDeg: 0,
      width: 40,
      opacity: 0.8
    }
  });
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
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  return { tiltId: tilt.featureId, sheetId: sheet.featureId };
}

interface DrawnDatum {
  featureId: string;
  origin: { x: number; y: number; z: number };
}

async function drawnDatums(canvas: Locator): Promise<DrawnDatum[]> {
  const raw = await canvas.getAttribute('data-e2e-datum-planes');
  return raw ? (JSON.parse(raw) as DrawnDatum[]) : [];
}

test(
  'an image on an oblique offset datum rides with its Offset preview, back on Cancel and kept on Apply',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // #2342: the plane ghost moved with the card's draft Offset while the
    // picture on it stayed on the built frame until Apply.
    test.setTimeout(120_000);
    const { sheetId } = await openImageOnDatum(page, 'Datum preview', 'sheet');
    const canvas = page.locator('.viewer-host canvas');
    const sheetOrigin = async () =>
      (await drawnDatums(canvas)).find((plane) => plane.featureId === sheetId)
        ?.origin;
    await expect
      .poll(async () => (await drawnImages(canvas)).length, {
        timeout: 30_000
      })
      .toBe(1);
    const [built] = await drawnImages(canvas);
    const root = Math.SQRT1_2;
    expect(rounded(built!.normal)).toEqual(
      rounded({ x: 0, y: -root, z: root })
    );
    const planeBuilt = (await sheetOrigin())!;
    // 7 further along the tilted normal: Offset 3 → 10.
    const moved = (point: { x: number; y: number; z: number }) =>
      rounded({
        x: point.x,
        y: point.y - 7 * root,
        z: point.z + 7 * root
      });
    const imageCenter = async () =>
      rounded((await drawnImages(canvas))[0]!.center);

    await page.locator('.feature-row-main', { hasText: 'Sheet plane' }).click();
    const offset = page.getByLabel('Offset', { exact: true });
    await offset.fill('10');
    // The plane ghost and the picture move together, before Apply.
    await expect
      .poll(async () => rounded((await sheetOrigin())!))
      .toEqual(moved(planeBuilt));
    await expect.poll(imageCenter).toEqual(moved(built!.center));

    // Cancel puts both back on the built frame.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(imageCenter).toEqual(rounded(built!.center));
    await expect
      .poll(async () => rounded((await sheetOrigin())!))
      .toEqual(rounded(planeBuilt));

    // Apply lands the picture where the preview showed it.
    await page.locator('.feature-row-main', { hasText: 'Sheet plane' }).click();
    await offset.fill('10');
    await expect.poll(imageCenter).toEqual(moved(built!.center));
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    // Apply preflights a rebuild before it commits and closes the card; until
    // then the draft alone would satisfy the checks below.
    await expect(offset).toHaveCount(0, { timeout: 60_000 });
    await expect
      .poll(async () => rounded((await sheetOrigin())!), { timeout: 30_000 })
      .toEqual(moved(planeBuilt));
    await expect.poll(imageCenter).toEqual(moved(built!.center));
    await page.keyboard.press('Escape');
    await expect.poll(imageCenter).toEqual(moved(built!.center));
  }
);

test(
  'an image on a suppressed datum keeps that datum named in its card and flagged in Objects',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // #2343: the card's Plane selector showed Top (XY) for it, and the
    // Objects row offered only Hide image.
    test.setTimeout(120_000);
    await openImageOnDatum(page, 'Suppressed datum', 'tilt');
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(async () => (await drawnImages(canvas)).length, {
        timeout: 30_000
      })
      .toBe(1);
    const [built] = await drawnImages(canvas);

    const tiltRow = page.locator('.feature-row', { hasText: 'Tilt plane' });
    await tiltRow.hover();
    await tiltRow
      .getByRole('button', { name: 'Suppress Tilt plane', exact: true })
      .click();
    await page
      .getByRole('alertdialog', { name: 'Suppress “Tilt plane”?' })
      .getByRole('button', { name: /^Suppress (them|it) too$/ })
      .click();
    await expect(tiltRow).toHaveClass(/\bsuppressed\b/, { timeout: 60_000 });
    await expect.poll(async () => drawnImages(canvas)).toEqual([]);

    await revealModelPanel(page, 'Objects');
    const objects = page.getByRole('list', { name: 'Objects' });
    const imageRow = objects.getByRole('button', { name: /^Marked plan/ });
    await expect(imageRow).toContainText('plane suppressed');
    await expect(
      objects.getByRole('button', { name: 'Hide image Marked plan' })
    ).toBeVisible();
    await imageRow.click();
    const inspector = page.getByRole('region', { name: 'Feature inspector' });
    const plane = inspector.getByRole('combobox', { name: 'Plane' });
    await expect(plane.locator('option:checked')).toHaveText(
      'Tilt plane (suppressed)'
    );
    await expect(inspector).toContainText(
      'Tilt plane is suppressed, so the image isn’t drawn until it is unsuppressed.'
    );
    await inspector.getByRole('button', { name: 'Cancel' }).click();

    // Undoing the suppression puts the picture back on its own datum.
    await page.getByLabel('Undo', { exact: true }).click();
    await expect
      .poll(async () => drawnImages(canvas), { timeout: 30_000 })
      .toEqual([
        expect.objectContaining({
          center: built!.center,
          normal: built!.normal
        })
      ]);
    await expect(imageRow).not.toContainText('plane suppressed');
  }
);

/**
 * Whether the focused control is on screen and takes a click at its middle:
 * inside the inspector's scroller and not under anything drawn over it.
 */
function focusedIsHittable(page: Page) {
  return page.evaluate(() => {
    const focused = document.activeElement as HTMLElement | null;
    const scroller = focused?.closest('.panel-body');
    if (!focused || !scroller) return 'no focused control in the inspector';
    const box = focused.getBoundingClientRect();
    const port = scroller.getBoundingClientRect();
    if (box.top < port.top || box.bottom > port.bottom) {
      return `${focused.textContent} outside its scroller`;
    }
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    );
    return hit && focused.contains(hit)
      ? 'hittable'
      : `${focused.textContent} covered by ${hit?.textContent ?? 'nothing'}`;
  });
}

// #2340: a tall picture's Scale image, reached by Tab from Known distance,
// was focused but covered: its row stuck under the card's sticky Done
// footer, or the scroll left it at the fold behind that footer.
for (const size of [
  { width: 820, height: 1180 },
  { width: 1280, height: 800 }
]) {
  test(
    `Tab from Known distance reaches a Scale image in sight at ${size.width}×${size.height}`,
    size.width === 820 ? { tag: '@ci-smoke' } : {},
    async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page);
      await page.setViewportSize(size);
      await page.goto('/');
      await page.getByLabel('Project name').fill('Tall picture');
      await page.getByRole('button', { name: 'New project' }).click();
      await insertImage(page, testPng(240, 480));
      await clickGhostPlane(page, 'XY');
      await finishInPlaceCommand(page, 'Image');
      await revealModelPanel(page, 'Objects');
      await page
        .getByRole('list', { name: 'Objects' })
        .getByRole('button', { name: /^Bracket plan/ })
        .click();
      const inspector = page.getByRole('region', {
        name: 'Feature inspector'
      });
      await inspector
        .getByRole('button', { name: 'Scale from two points…' })
        .click();
      const picture = inspector.getByRole('img', {
        name: /click two points/
      });
      await picture.click({ position: { x: 60, y: 10 } });
      await picture.click({ position: { x: 60, y: 110 } });
      const distance = inspector.getByLabel(/^Known distance/);
      await distance.fill('50');
      const scaleImage = inspector.getByRole('button', {
        name: 'Scale image'
      });
      await expect(scaleImage).toBeEnabled();
      const scroller = inspector.locator('.panel-body');

      // From the top of the card, and with Known distance just above the
      // footer, as a scroll to the nearest edge leaves it.
      for (const start of ['top', 'fold'] as const) {
        await scroller.evaluate((body, at) => {
          body.scrollTop = 0;
          if (at === 'fold') {
            const field = body
              .querySelector('.reference-image-calibration input')!
              .getBoundingClientRect();
            const footer = body
              .querySelector('.form-footer')!
              .getBoundingClientRect();
            body.scrollTop += field.bottom - (footer.top - 4);
          }
        }, start);
        await distance.evaluate((field: HTMLElement) =>
          field.focus({ preventScroll: true })
        );
        await page.keyboard.press('Tab');
        await expect(scaleImage).toBeFocused();
        expect(await focusedIsHittable(page), start).toBe('hittable');
      }

      // Space on it applies the scale, back to the image's card.
      await page.keyboard.press('Space');
      await expect(scaleImage).toHaveCount(0);
      await expect(inspector.getByLabel(/^Width/)).not.toHaveValue('100');
    }
  );
}
