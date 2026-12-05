import type { Locator, Page } from '@playwright/test';
import type { GeometryBodyRepresentation } from '@openzcad/shared';
import {
  createPrimitiveInPlace,
  enterCommandValue,
  expect,
  expectBodyCount,
  pickBarChoice,
  pickObjectsBody,
  pressTool,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * M11 (schema v167): a Split by several tools in one step, through the real
 * workspace. A 10 mm cube is cut by the typed plane x = 5 and, as a second
 * tool added on the card, by the typed plane z = 5: four 5 × 5 × 10 pieces
 * of 250 mm³ each, 1000 in all. Root-test twin with the closed-form
 * oracles: `test/multi-tool-split.test.ts`.
 */

interface LiveBody {
  bodyId: string;
  volume: number;
}

/** The live bodies the viewport draws, preview frames included. */
async function drawnBodies(page: Page): Promise<LiveBody[]> {
  return page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<LiveBody[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              includeBodies: true,
              resolve: ({
                bodies
              }: {
                bodies: (GeometryBodyRepresentation & { volume?: number })[];
              }) =>
                resolve(
                  bodies
                    .filter((body) => !body.consumed)
                    .map((body) => ({
                      bodyId: body.bodyId,
                      volume: Math.round((body.volume ?? NaN) * 100) / 100
                    }))
                )
            }
          })
        );
      })
  );
}

async function drawnVolumes(page: Page): Promise<number[]> {
  return (await drawnBodies(page)).map((body) => body.volume).sort();
}

interface StoredSplit {
  tools?: unknown[];
  pieces?: { sides: string; bodyId: string }[];
}

/** The stored Split's tools and pieces, or null without one. */
async function storedSplit(
  page: Page,
  name: string
): Promise<StoredSplit | null> {
  const projects = await page.evaluate(
    () =>
      new Promise<
        {
          name: string;
          nodes: Record<
            string,
            { kind: string; data?: Record<string, unknown> }
          >;
        }[]
      >((resolve, reject) => {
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
            resolve(all.result as never);
          };
        };
      })
  );
  const project = projects.find((candidate) => candidate.name === name);
  const node = Object.values(project?.nodes ?? {}).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.data?.featureKind === 'split'
  );
  return node?.data ? (node.data as StoredSplit) : null;
}

const done = (bar: Locator) => bar.getByRole('button', { name: /Done/ });

async function openOptions(bar: Locator) {
  const options = bar.locator('details.in-place-command-parameters');
  if ((await options.getAttribute('open')) === null) {
    await options.locator('summary').click();
  }
  return options;
}

async function closeOptions(bar: Locator) {
  const options = bar.locator('details.in-place-command-parameters');
  if ((await options.getAttribute('open')) !== null) {
    await options.locator('summary').click();
  }
}

test(
  'Split adds a second tool on the card and cuts a cube into four pieces',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const projectName = 'M11 split several tools';
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByLabel('Project name').fill(projectName);
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '10', depth: '10', height: '10' },
      name: 'Cube'
    });
    await expectBodyCount(page, 1);
    await expect.poll(() => drawnVolumes(page)).toEqual([1000]);
    await revealModelPanel(page, 'History');
    const historyRows = page.locator('.feature-row:not(.is-sketch)');
    const rowsBefore = await historyRows.count();

    // 1. The first tool, typed: x = 5.
    await pressTool(page, /^Split — /);
    await pickObjectsBody(page, 'Cube');
    const bar = page.getByRole('group', { name: 'Split command' });
    await expect(bar).toContainText('Pick a plane or flat face');
    await openOptions(bar);
    await pickBarChoice(bar, 'Plane', 'Typed');
    await closeOptions(bar);
    await enterCommandValue(page, 'planeNZ', '0');
    await enterCommandValue(page, 'planeNX', '1');
    await enterCommandValue(page, 'planeOX', '5');
    await expect(done(bar)).toBeEnabled({ timeout: 30_000 });
    await expect
      .poll(() => drawnVolumes(page), { timeout: 30_000 })
      .toEqual([500, 500]);

    // 2. Add another tool: the slid plane is held as Tool 1, and the card
    // asks for the next one.
    const options = await openOptions(bar);
    await options.getByRole('button', { name: 'Add another tool' }).click();
    const tools = bar.getByRole('list', { name: 'Split tools' });
    await expect(tools).toContainText('Tool 1 · X = 5');
    await closeOptions(bar);
    await expect(bar.getByRole('status')).toContainText(
      '1 tool · Pick another plane'
    );

    // 3. The second tool, typed: z = 5.
    await openOptions(bar);
    await pickBarChoice(bar, 'Plane', 'Typed');
    await closeOptions(bar);
    await enterCommandValue(page, 'planeOZ', '5');
    await expect(done(bar)).toBeEnabled({ timeout: 30_000 });
    await expect
      .poll(() => drawnVolumes(page), { timeout: 30_000 })
      .toEqual([250, 250, 250, 250]);
    await openOptions(bar);
    await expect(bar.locator('.in-place-params-summary')).toHaveText(
      '4 pieces'
    );
    // The Keep original choice stays on the card beside the tools.
    await expect(
      bar.locator('details.in-place-command-parameters')
    ).toContainText('Original');
    await closeOptions(bar);

    // 4. Done: one History row, four bodies, the tools and pieces stored.
    await done(bar).click();
    await expect(bar).toHaveCount(0);
    await expect(historyRows).toHaveCount(rowsBefore + 1, { timeout: 20_000 });
    await expectBodyCount(page, 4);
    await expect.poll(() => drawnVolumes(page)).toEqual([250, 250, 250, 250]);
    await expect(page.locator('.save-state')).toHaveClass(/is-synced/);
    const stored = await storedSplit(page, projectName);
    expect(stored?.tools).toHaveLength(1);
    expect(stored?.pieces?.map((piece) => piece.sides)).toEqual([
      '++',
      '+-',
      '-+',
      '--'
    ]);

    // 5. One Undo takes the whole Split back; Redo restores the four.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expectBodyCount(page, 1);
    await expect.poll(() => drawnVolumes(page)).toEqual([1000]);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expectBodyCount(page, 4);
    await expect.poll(() => drawnVolumes(page)).toEqual([250, 250, 250, 250]);
    expect(errors).toEqual([]);
  }
);
