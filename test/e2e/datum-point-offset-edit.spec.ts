import type { Locator, Page } from '@playwright/test';
import {
  clickGhostPlane,
  createPrimitiveInPlace,
  enterCommandValue,
  expect,
  expectBodyCount,
  expectConsumedBodyCount,
  finishInPlaceCommand,
  pickDatumRow,
  pickObjectsBody,
  pressTool,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * #2346: a datum point offset from an earlier named point reopens from
 * History in the in-place Point command, its source point held and its X, Y
 * and Z offsets on the chips. Editing its height keeps the source and moves
 * the Plane parallel through it and the Split on that plane.
 */

type Vec = { x: number; y: number; z: number };

interface StoredProject {
  name: string;
  nodes: Record<
    string,
    {
      kind: string;
      name: string;
      featureId?: string;
      bodyId?: string;
      data?: Record<string, unknown> & { featureKind: string };
    }
  >;
  derived?: {
    bodyRepresentations?: Record<string, { mesh?: { vertices?: number[] } }>;
  };
}

async function storedProject(page: Page, name: string): Promise<StoredProject> {
  const projects = await page.evaluate(
    () =>
      new Promise<StoredProject[]>((resolve, reject) => {
        const request = indexedDB.open('openzcad-v2');
        request.onerror = () => reject(new Error('Could not open storage.'));
        request.onsuccess = () => {
          const db = request.result;
          const all = db
            .transaction('projects', 'readonly')
            .objectStore('projects')
            .getAll();
          all.onerror = () => {
            db.close();
            reject(new Error('Could not read the saved project.'));
          };
          all.onsuccess = () => {
            db.close();
            resolve(all.result as StoredProject[]);
          };
        };
      })
  );
  const project = projects.find((candidate) => candidate.name === name);
  if (!project) throw new Error(`No stored project named ${name}.`);
  return project;
}

function storedFeature(project: StoredProject, name: string) {
  const node = Object.values(project.nodes).find(
    (candidate) => candidate.kind === 'feature' && candidate.name === name
  );
  if (!node?.featureId || !node.data) throw new Error(`No feature ${name}.`);
  return node as Required<Pick<typeof node, 'featureId' | 'data'>> &
    typeof node;
}

/** The z range of a stored body's display mesh, or null without one. */
function zRange(
  project: StoredProject,
  bodyId: string
): [number, number] | null {
  const vertices =
    project.derived?.bodyRepresentations?.[bodyId]?.mesh?.vertices;
  if (!vertices?.length) return null;
  let min = Infinity;
  let max = -Infinity;
  for (let index = 2; index < vertices.length; index += 3) {
    min = Math.min(min, vertices[index]!);
    max = Math.max(max, vertices[index]!);
  }
  return [Math.round(min * 1000) / 1000, Math.round(max * 1000) / 1000];
}

/** Chooses Edit properties from a History row's menu. */
async function editFromMenu(page: Page, row: Locator): Promise<void> {
  await row.hover();
  await row.getByRole('button', { name: /^More actions for / }).click();
  await page.getByRole('menuitem', { name: 'Edit properties' }).click();
}

async function drawn<T>(canvas: Locator, attribute: string): Promise<T[]> {
  const raw = await canvas.getAttribute(attribute);
  return raw ? (JSON.parse(raw) as T[]) : [];
}

test('a point offset from an earlier point reopens, edits its height and rebuilds what stands on it', async ({
  page
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const projectName = 'Offset point edit';
  await page.goto('/');
  await page.getByLabel('Project name').fill(projectName);
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');

  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '20', depth: '20', height: '20' }
  });
  await expectBodyCount(page, 1);

  // Point 1 at (10, 10, 0), typed from the world origin.
  await pressTool(page, /^Point — /);
  const pointBar = page.getByRole('group', { name: 'Point command' });
  await expect(pointBar).toContainText('Drag X, Y, Z');
  await enterCommandValue(page, 'x', '10');
  await enterCommandValue(page, 'y', '10');
  await finishInPlaceCommand(page, 'Point');
  await expect(
    page.locator('.feature-row', { hasText: 'Point 1' })
  ).toBeVisible({ timeout: 20_000 });

  // Point 2, 3.25 above Point 1, picked from its History row.
  await pressTool(page, /^Point — /);
  await expect(pointBar).toContainText('Drag X, Y, Z');
  await page.locator('.feature-row-main', { hasText: 'Point 1' }).click();
  await expect(pointBar).toContainText('from the picked point');
  await enterCommandValue(page, 'z', '3.25');
  await finishInPlaceCommand(page, 'Point');
  await expect(
    page.locator('.feature-row', { hasText: 'Point 2' })
  ).toBeVisible({ timeout: 20_000 });

  // A plane parallel to Top through Point 2, then a Split on it.
  await pressTool(page, /^Plane — /);
  const planeBar = page.getByRole('group', { name: 'Plane command' });
  await expect(planeBar).toContainText('Pick a plane');
  await clickGhostPlane(page, 'XY');
  await page.locator('.feature-row-main', { hasText: 'Point 2' }).click();
  await expect(planeBar).toContainText('Parallel, through the point');
  await finishInPlaceCommand(page, 'Plane');
  await expect(
    page.locator('.feature-row', { hasText: 'Plane 1' })
  ).toContainText('through point', { timeout: 20_000 });
  await expect
    .poll(
      async () =>
        (await drawn<{ origin: Vec }>(canvas, 'data-e2e-datum-planes'))[0]
          ?.origin.z
    )
    .toBeCloseTo(3.25, 6);

  await pressTool(page, /^Split — /);
  await pickObjectsBody(page, /./);
  await pickDatumRow(page, 'Plane 1');
  await finishInPlaceCommand(page, 'Split');
  await expectConsumedBodyCount(page, 1);
  await expectBodyCount(page, 2);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/);
  let stored = await storedProject(page, projectName);
  const first = storedFeature(stored, 'Point 1');
  expect(storedFeature(stored, 'Point 2').data.definition).toEqual({
    kind: 'offset',
    from: { type: 'datum-point', datumFeatureId: first.featureId },
    offset: { x: 0, y: 0, z: 3.25 }
  });
  const split = storedFeature(stored, 'Split');
  const halves = [split.bodyId!, split.data.secondBodyId as string];
  await expect
    .poll(async () => {
      stored = await storedProject(page, projectName);
      return halves.map((bodyId) => zRange(stored, bodyId)).sort();
    })
    .toEqual([
      [0, 3.25],
      [3.25, 20]
    ]);

  // Reopened from History: the Point command, on Point 1, with its offsets.
  await page.locator('.feature-row-main', { hasText: 'Point 2' }).click();
  const editBar = page.getByRole('group', { name: 'Edit Point 2 command' });
  await expect(editBar).toBeVisible();
  await expect(editBar).toContainText('from the picked point');
  await expect(page.getByTestId('command-handle-z')).toContainText('3.25');
  // Its own row is no source for it: refused, and Point 1 stays its pick.
  await page.locator('.feature-row-main', { hasText: 'Point 2' }).click();
  await expect(
    page.getByText(
      'Point 2 can only stand on a datum built before it in History.'
    )
  ).toBeVisible();
  await expect(editBar).toContainText('from the picked point');
  await enterCommandValue(page, 'z', '8');
  await finishInPlaceCommand(page, 'Edit Point 2');

  // The source is kept, and the plane and the split follow the new height.
  await expect
    .poll(
      async () =>
        (await drawn<{ origin: Vec }>(canvas, 'data-e2e-datum-planes'))[0]
          ?.origin.z,
      { timeout: 20_000 }
    )
    .toBeCloseTo(8, 6);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/);
  await expect
    .poll(async () => {
      stored = await storedProject(page, projectName);
      return halves.map((bodyId) => zRange(stored, bodyId)).sort();
    })
    .toEqual([
      [0, 8],
      [8, 20]
    ]);
  expect(storedFeature(stored, 'Point 2').data.definition).toEqual({
    kind: 'offset',
    from: { type: 'datum-point', datumFeatureId: first.featureId },
    offset: { x: 0, y: 0, z: 8 }
  });

  // Edit properties on Point 1's row while Point 2 is open edits Point 1:
  // it is never taken as Point 2's pick, which would drop its source. The
  // unsaved height goes with the editor it was typed in.
  await page.locator('.feature-row-main', { hasText: 'Point 2' }).click();
  await expect(editBar).toBeVisible();
  // On its own row it keeps Point 2's editor open, with its draft.
  await enterCommandValue(page, 'z', '9');
  await editFromMenu(
    page,
    page.locator('.feature-row', { hasText: 'Point 2' })
  );
  await expect(editBar).toBeVisible();
  await expect(page.getByTestId('command-handle-z')).toContainText('9');
  const firstRow = page.locator('.feature-row', { hasText: 'Point 1' });
  await editFromMenu(page, firstRow);
  const firstBar = page.getByRole('group', { name: 'Edit Point 1 command' });
  await expect(firstBar).toBeVisible();
  await expect(editBar).toHaveCount(0);
  await firstBar.getByRole('button', { name: /Cancel/ }).click();
  await expect(firstBar).toHaveCount(0);
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/);
  stored = await storedProject(page, projectName);
  expect(storedFeature(stored, 'Point 2').data.definition).toEqual({
    kind: 'offset',
    from: { type: 'datum-point', datumFeatureId: first.featureId },
    offset: { x: 0, y: 0, z: 8 }
  });
  await expect
    .poll(
      async () =>
        (await drawn<{ origin: Vec }>(canvas, 'data-e2e-datum-planes'))[0]
          ?.origin.z
    )
    .toBeCloseTo(8, 6);
  await expectBodyCount(page, 2);
  expect(errors).toEqual([]);
});
