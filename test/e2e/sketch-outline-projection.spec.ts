import type { Locator, Page } from '@playwright/test';
import { PROJECT_DOCUMENT_SCHEMA_VERSION } from '@openzcad/shared';
import {
  createPrimitiveInPlace,
  expect,
  expectBodyCount,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * I01 (schema v168) through the real rail and viewport: with Project armed
 * on a Front (XZ) sketch, a click on a cylinder's wall projects the wall's
 * outline — its two lines at ±r across the axis — linked to the face, not
 * its rims (which the sketch sees edge-on). The stored document proves the
 * face source, the two outline pieces and the radius. Kernel oracles live in
 * test/sketch-projection-curves-exact.test.ts.
 */

interface StoredProject {
  name: string;
  schemaVersion: number;
  nodes: Record<
    string,
    {
      kind: string;
      objectIds?: string[];
      data?: {
        objectKind?: string;
        x1?: number;
        x2?: number;
        y1?: number;
        y2?: number;
        projection?: {
          mode: string;
          source?: { faceReference?: unknown; silhouettePart?: number };
        };
      };
    }
  >;
  derived?: { sketchProjections?: Record<string, { status: string }> };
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

async function screenPoints(
  canvas: Locator,
  points: { x: number; y: number }[]
): Promise<{ x: number; y: number }[]> {
  return canvas.evaluate(
    (element, project) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: {
              project,
              resolve: (state: { screen: { x: number; y: number }[] } | null) =>
                resolve(state?.screen ?? [])
            }
          })
        );
      }),
    points
  );
}

test(
  'Project on a cylinder wall draws its outline lines, linked to the face',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const projectName = 'Outline projection';
    await page.goto('/');
    await page.getByLabel('Project name').fill(projectName);
    await page.getByRole('button', { name: 'New project' }).click();
    const canvas = page.locator('.viewer-host canvas');
    const status = page.getByRole('contentinfo');

    // A post of radius 6 standing 20 tall on the origin.
    await createPrimitiveInPlace(page, 'cylinder', {
      sizes: { radius: '6', height: '20' }
    });
    await expectBodyCount(page, 1);

    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await page.getByRole('button', { name: 'Front (XZ)' }).click();
    const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
    await expect(rail).toBeVisible();
    await waitForStillViewport(page);
    await page.keyboard.press('u');
    await expect(
      rail
        .getByRole('radiogroup', { name: 'Projection link' })
        .getByRole('radio', { name: 'Linked', exact: true })
    ).toBeChecked();

    // The wall in front of the axis, halfway up, clear of the seam.
    const [onWall] = await screenPoints(canvas, [{ x: -1, y: 10 }]);
    await page.mouse.click(onWall!.x, onWall!.y);
    await expect(status).toContainText(
      'Projected the face outline (2 linked pieces).',
      { timeout: 30_000 }
    );
    await expect(page.locator('.save-state')).toHaveClass(/is-synced/);

    const stored = await storedProject(page, projectName);
    expect(stored.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    const sketch = Object.values(stored.nodes).find(
      (node) => node.kind === 'sketch'
    );
    const projected = (sketch?.objectIds ?? []).flatMap((id) => {
      const data = stored.nodes[id]?.data;
      return data?.projection ? [{ id, data }] : [];
    });
    expect(projected).toHaveLength(2);
    for (const { data } of projected) {
      expect(data.objectKind).toBe('line');
      expect(data.projection?.mode).toBe('linked');
      expect(data.projection?.source?.faceReference).toBeTruthy();
      // Vertical lines at ±6 across the axis, as tall as the wall.
      expect(Math.abs(Number(data.x1))).toBeCloseTo(6, 6);
      expect(Number(data.x2)).toBeCloseTo(Number(data.x1), 6);
      expect(Math.abs(Number(data.y2) - Number(data.y1))).toBeCloseTo(20, 6);
    }
    expect(
      projected
        .map(({ data }) => data.projection?.source?.silhouettePart)
        .sort()
    ).toEqual([0, 1]);
    expect(
      projected.map(({ data }) => Math.sign(Number(data.x1))).sort()
    ).toEqual([-1, 1]);
    await expect
      .poll(async () => {
        const project = await storedProject(page, projectName);
        return projected.map(
          ({ id }) => project.derived?.sketchProjections?.[id]?.status
        );
      })
      .toEqual(['current', 'current']);
  }
);
