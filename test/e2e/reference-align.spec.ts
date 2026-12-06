import type { Page } from '@playwright/test';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder,
  transformBody
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  clickWorldPoint,
  createProject,
  expect,
  expectBodyCount,
  finishInPlaceCommand,
  pressTool,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * M10 (schema v168): Align by references. With Placement set to Follows
 * picks, Align takes a face, edge or corner on the body to move and one of
 * the same kind on another body; Done adds a datum for each pick and a Move
 * aligned by them, in one step. The root suite
 * (`test/m10-reference-align.test.ts`) checks the exact placements, the
 * upstream edits it follows and the refusals; this one drives the picks,
 * the preview, Done and Undo in the workspace.
 */
const NAME = 'Reference align';

type Box = [number, number, number, number, number, number];
/** The target box, 40 × 30 × 10 from the origin. */
const TARGET: Box = [0, 0, 0, 40, 30, 10];
/** The small box, 10 × 8 × 6, placed off to the side and up. */
const MOVING: Box = [60, 5, 20, 70, 13, 26];

function twoBoxes(): ProjectDocument {
  let document = createProjectDocument(NAME, toUserId('user_e2e'));
  document = addPrimitiveFeature(document, {
    name: 'Target',
    bodyName: 'Target',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 30, depth: 10 }
  });
  document = addPrimitiveFeature(document, {
    name: 'Block',
    bodyName: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 8, depth: 6 }
  });
  return transformBody(document, {
    name: 'Place the block',
    targetBodyId: document.bodyOrder.at(-1) as BodyId,
    translation: { x: 60, y: 5, z: 20 },
    rotationDeg: { x: 0, y: 0, z: 0 }
  }).document;
}

async function openDocument(page: Page, document: ProjectDocument) {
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
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createProject(page, document.name);
}

const round = (value: number) => Math.round(value * 1000) / 1000 || 0;

/** A body's box as the workspace draws it now, preview included. */
async function boxOf(page: Page, bodyId: string): Promise<Box | null> {
  const boxes = await page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<Record<string, Box>>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              includeBodies: true,
              resolve: ({
                bodies
              }: {
                bodies: {
                  bodyId: string;
                  consumed?: boolean;
                  bbox: {
                    min: { x: number; y: number; z: number };
                    max: { x: number; y: number; z: number };
                  };
                }[];
              }) =>
                resolve(
                  Object.fromEntries(
                    bodies
                      .filter((body) => !body.consumed)
                      .map(({ bodyId, bbox: { min, max } }) => [
                        bodyId,
                        [min.x, min.y, min.z, max.x, max.y, max.z] as Box
                      ])
                  )
                )
            }
          })
        );
      })
  );
  const box = boxes[bodyId];
  return box ? (box.map(round) as Box) : null;
}

/** The saved project's features after the two boxes, kind and name. */
async function savedSteps(page: Page): Promise<string[]> {
  const projects = await page.evaluate(
    () =>
      new Promise<ProjectDocument[]>((resolve, reject) => {
        const request = indexedDB.open('openzcad-v2');
        request.onerror = () => reject(new Error('Could not open storage.'));
        request.onsuccess = () => {
          const db = request.result;
          const all = db
            .transaction('projects', 'readonly')
            .objectStore('projects')
            .getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result as ProjectDocument[]);
          };
          all.onerror = () => {
            db.close();
            reject(new Error('Could not read the saved project.'));
          };
        };
      })
  );
  const project = projects.find((candidate) => candidate.name === NAME);
  if (!project) return [];
  return listFeaturesInOrder(project)
    .slice(2)
    .map((feature: FeatureNode) => `${feature.featureKind}:${feature.name}`);
}

/** Opens the two boxes and starts Align with Placement: Follows picks. */
async function startLinkedAlign(page: Page) {
  const document = twoBoxes();
  const [targetId, blockId] = document.bodyOrder;
  await openDocument(page, document);
  await expectBodyCount(page, 2);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '2',
    { timeout: 30_000 }
  );
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  await expect.poll(() => boxOf(page, targetId!)).toEqual(TARGET);
  await expect.poll(() => boxOf(page, blockId!)).toEqual(MOVING);

  await pressTool(page, /^Align/);
  const bar = page.getByRole('group', { name: 'Align command' });
  await bar.locator('summary').click();
  await bar.getByRole('radio', { name: 'Follows picks' }).check();
  await bar.locator('summary').click();
  await expect(bar).toContainText(
    'Click a face, edge or corner on the body to move'
  );
  return { bar, targetId: targetId!, blockId: blockId! };
}

const BEFORE = ['transform:Place the block'];

async function doneAndUndo(
  page: Page,
  blockId: string,
  aligned: Box,
  steps: string[]
) {
  // The preview shows the block placed; nothing is committed yet.
  await expect
    .poll(() => boxOf(page, blockId), { timeout: 30_000 })
    .toEqual(aligned);
  expect(await savedSteps(page)).toEqual(BEFORE);

  await finishInPlaceCommand(page, 'Align');
  await expect
    .poll(() => savedSteps(page), { timeout: 30_000 })
    .toEqual([...BEFORE, ...steps]);
  await expect.poll(() => boxOf(page, blockId)).toEqual(aligned);
  await expect(page.getByRole('contentinfo')).toContainText('warnings0');

  // One Undo takes the Move and its datums back, and the block with them.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect
    .poll(() => savedSteps(page), { timeout: 30_000 })
    .toEqual(BEFORE);
  await expect.poll(() => boxOf(page, blockId)).toEqual(MOVING);
}

test(
  'Align by references puts a face on a face and follows the picks (M10)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const { bar, targetId, blockId } = await startLinkedAlign(page);
    // The block's top, then the target's top: the normals match, so it
    // turns half a turn about Y through the top's centre and lands flush.
    await clickWorldPoint(page, [65, 9, 26]);
    await expect(bar).toContainText(
      'Click the face or datum plane to align it to'
    );
    await clickWorldPoint(page, [20, 15, 10]);
    await expect(bar).toContainText('follows both picks');
    await doneAndUndo(
      page,
      blockId,
      [60, 5, 10, 70, 13, 16],
      ['datum-plane:Align from 1', 'datum-plane:Align to 1', 'transform:Align']
    );
    await expect.poll(() => boxOf(page, targetId)).toEqual(TARGET);
  }
);

test(
  'Align by references lines an edge up with an edge (M10)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const { bar, blockId } = await startLinkedAlign(page);
    // The block's top edge along +Y at x = 70, then the target's front top
    // edge along +X: +Y turns onto +X about the block edge's start
    // (70, 5, 26), then moves square onto the line y = 0, z = 10.
    await clickWorldPoint(page, [70, 9, 26]);
    await expect(bar).toContainText(
      'Click the edge or datum axis to line it up with'
    );
    await clickWorldPoint(page, [20, 0, 10]);
    await expect(bar).toContainText('follows both picks');
    await doneAndUndo(
      page,
      blockId,
      [70, 0, 4, 78, 10, 10],
      ['datum-axis:Align from 1', 'datum-axis:Align to 1', 'transform:Align']
    );
  }
);
