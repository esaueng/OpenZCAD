import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  seedDismissedWorkspaceTour,
  revealModelPanel,
  modelPanel,
  seedOpenCommandFold,
  seedPanelLayout,
  finishInPlaceCommand
} from './openzcad-fixtures';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type SketchObjectData } from '@openzcad/shared';

interface LiveSketchState {
  objects: { id: string; data: SketchObjectData }[];
}

async function readLiveSketch(canvas: Locator): Promise<LiveSketchState> {
  return canvas.evaluate(
    (element) =>
      new Promise<LiveSketchState>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: { resolve }
          })
        );
      })
  );
}

function lineAngleDegrees(state: LiveSketchState): number {
  const lines = state.objects
    .map(({ data }) => data)
    .filter(
      (data): data is Extract<SketchObjectData, { objectKind: 'line' }> =>
        data.objectKind === 'line'
    );
  const [a, b] = lines;
  if (!a || !b) {
    throw new Error('Expected two rendered sketch lines.');
  }
  const ax = Number(a.x2) - Number(a.x1);
  const ay = Number(a.y2) - Number(a.y1);
  const bx = Number(b.x2) - Number(b.x1);
  const by = Number(b.y2) - Number(b.y1);
  const cosine = Math.max(
    -1,
    Math.min(1, (ax * bx + ay * by) / Math.hypot(ax, ay) / Math.hypot(bx, by))
  );
  return (Math.acos(cosine) * 180) / Math.PI;
}

async function stubApi(page: Page) {
  await seedDismissedWorkspaceTour(page);
  await seedPanelLayout(page);
  await seedOpenCommandFold(page);
  await page.route('**/api/health', (route) =>
    route.fulfill({
      json: {
        status: 'ok',
        environment: 'beta',
        time: new Date().toISOString()
      }
    })
  );
  await page.route('**/api/projects', (route) => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON() as {
        name: string;
        units?: string;
      };
      const document = createProjectDocument(
        payload.name,
        toUserId('user_e2e'),
        (payload.units as 'mm' | undefined) ?? 'mm'
      );
      return route.fulfill({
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
      });
    }
    return route.fulfill({ json: { projects: [] } });
  });
  await page.route('**/api/projects/*/revisions', (route) => {
    // GET lists save states when a project opens; only an explicit save POSTs
    // a document. Reading post data off the GET throws inside the handler and
    // strands the page, so the verb decides first.
    if (route.request().method() !== 'POST') {
      return route.fulfill({ json: { revisions: [], maxRevisions: 50 } });
    }
    const payload = route.request().postDataJSON() as { document: unknown };
    return route.fulfill({ json: payload.document });
  });
  await page.route('**/api/exports', (route) =>
    route.fulfill({ status: 404, json: { error: 'stub' } })
  );
  await page.route('**/api/uploads', (route) =>
    route.fulfill({ status: 404, json: { error: 'stub' } })
  );
}

async function createBoxProject(page: Page, name: string) {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();
}

async function findFacePoint(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  for (const yRatio of [0.4, 0.46, 0.52, 0.58, 0.64]) {
    for (const xRatio of [0.36, 0.43, 0.5, 0.57, 0.64]) {
      const candidate = {
        x: bounds!.x + bounds!.width * xRatio,
        y: bounds!.y + bounds!.height * yRatio
      };
      await page.mouse.move(candidate.x, candidate.y);
      // A change of hover target waits out a dwell (`HOVER_DWELL_MS`, 60 ms).
      // Read at once, the cursor still named the target before, and a sweep
      // that began on an edge outran the dwell to the end.
      const face = await expect(canvas)
        .toHaveCSS('cursor', 'grab', { timeout: 500 })
        .then(
          () => true,
          () => false
        );
      if (face) return candidate;
    }
  }
  throw new Error('no selectable face found');
}

test('exposes the full measurement workbench in View mode', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Measurement Workbench');
  await page.getByRole('button', { name: 'New project' }).click();

  const workspaceMode = page.getByRole('group', { name: 'Workspace mode' });
  await workspaceMode.getByRole('button', { name: 'View' }).click();
  await page
    .getByRole('toolbar', { name: 'View tools' })
    .getByRole('button', { name: 'Measure' })
    .click();

  // Exact: the project, named alike, is in the title and the status names.
  const workbench = page.getByLabel('Measurement workbench', { exact: true });
  await expect(workbench).toBeVisible();
  // No mode to choose first: the card asks for a pick.
  await expect(
    workbench.getByText(
      /Pick an edge, face, hole or body\. Pick a second to compare/
    )
  ).toBeVisible();
  await expect(workbench.getByText('Pick A empty')).toBeAttached();
  // Units, precision and Ø/R wait behind one menu named for the unit.
  const settings = workbench.getByRole('button', {
    name: 'Measurement settings'
  });
  await expect(settings).toHaveText('mm');
  await settings.click();
  await expect(workbench.getByLabel('Measurement units')).toHaveValue('mm');
  await expect(workbench.getByLabel('Measurement precision')).toHaveValue('2');
  await expect(
    workbench.getByRole('group', { name: 'Radial display' })
  ).toBeVisible();
});

test('lists bodies in the model browser and selects them from the tree', async ({
  page
}) => {
  await createBoxProject(page, 'Bodies Tree Part');

  const bodies = page.getByRole('list', { name: 'Objects' });
  await expect(bodies.getByRole('button', { name: /^Box/ })).toBeVisible();

  await bodies.getByRole('button', { name: /^Box/ }).click();
  const chip = page.locator('.selection-readout');
  await expect(chip).toContainText('Box');
  await expect(bodies.getByRole('button', { name: /^Box/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  );

  // The visibility eye hides the body and the history eye restores it.
  await bodies.getByRole('button', { name: 'Hide body Box' }).click();
  await expect(page.locator('.body-row.hidden-body')).toHaveCount(1);
  await bodies.getByRole('button', { name: 'Show body Box' }).click();
  await expect(page.locator('.body-row.hidden-body')).toHaveCount(0);
});

test('names picked faces and edges without raw fingerprints', async ({
  page
}) => {
  await createBoxProject(page, 'Friendly Labels Part');

  const facePoint = await findFacePoint(page);
  await page.mouse.click(facePoint.x, facePoint.y);
  await expect(
    page.getByRole('region', { name: 'Resize Body operation' })
  ).toBeVisible();

  const chip = page.locator('.selection-readout');
  await expect(chip).toContainText('Box');
  await expect(chip).not.toContainText('face:');
  await expect(chip).toContainText(/face/i);

  // The rail carries the operation; no card says it again at the top of
  // the column. Armed is its resting state and the lit verb says so, so
  // there is no "Ready" pill — only a phase that is news gets a marker.
  const card = page.getByRole('region', { name: 'Resize Body operation' });
  await expect(card).toHaveClass(/selection-callout-chip/);
  await expect(card.locator('.selection-callout-phase')).toHaveCount(0);
  await expect(page.locator('.tool-card')).toHaveCount(0);

  // Dragging collapses the phase to a compact, accessible status marker.
  await page.mouse.down();
  await page.mouse.move(facePoint.x + 30, facePoint.y - 20, { steps: 3 });
  await expect(card.locator('.selection-callout-phase-dot')).toHaveAttribute(
    'aria-label',
    'Dragging'
  );
  await expect(card.locator('.selection-callout-phase')).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(1200);
});

test('a command started from the selection chip takes the face-drag rig down', async ({
  page
}) => {
  await createBoxProject(page, 'Rig Teardown Part');

  const facePoint = await findFacePoint(page);
  await page.mouse.click(facePoint.x, facePoint.y);
  const chip = page.locator('.selection-rail');
  await expect(page.locator('.selection-readout')).toContainText(/face/i);
  // The bare pick carries the box's span: a dashed line and its size pill.
  const sizePill = page.locator('.dimension-callout');
  await expect(sizePill).toHaveCount(1);

  // Hole from the chip starts in place on that face (U09), already past its
  // face step. The span belonged to the pick; it used to stay drawn next to
  // the hole preview.
  await chip.getByRole('button', { name: 'Selection: Hole' }).click();
  await expect(page.getByRole('group', { name: 'Hole command' })).toContainText(
    'drag the diameter'
  );
  await expect(sizePill).toHaveCount(0);
});

test('builds the size a decimal comma means, and keeps one it cannot read', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await createBoxProject(page, 'Comma Size Part');
  const facePoint = await findFacePoint(page);
  await page.mouse.click(facePoint.x, facePoint.y);
  const sizePill = page.locator('.dimension-callout');
  await sizePill.getByRole('button').click();
  const field = sizePill.getByRole('textbox');

  // Two readings, so neither is built.
  await field.fill('1,234');
  await field.press('Enter');
  await expect(field).toHaveValue('1,234');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(sizePill.getByRole('alert')).toHaveText(
    '1,234 could mean 1.234 or 1234. Type one of those.'
  );
  await field.fill('-3');
  await field.press('Enter');
  await expect(sizePill.getByRole('alert')).toContainText(
    'must be more than 0.'
  );

  // It read as far as it could and built 32.
  await field.fill('32,5');
  await field.press('Enter');
  await expect(sizePill.getByRole('button')).toContainText('32.5 mm');
});

test('fits the face pick on the rail and in the bar at every width', async ({
  page
}) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await createBoxProject(page, 'Tool Card Fit Part');

  const facePoint = await findFacePoint(page);
  await page.mouse.click(facePoint.x, facePoint.y);

  // The face's operation rides the rail (F11), and a direct pick opens no
  // inspector beside it: the rail and the bar's readout have to hold.
  const card = page.getByRole('region', { name: 'Resize Body operation' });
  const inspector = page.getByRole('region', { name: 'Feature inspector' });
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/selection-callout-chip/);
  await expect(inspector).toHaveCount(0);
  await expect(page.locator('.tool-card')).toHaveCount(0);

  const measure = () =>
    page.locator('.viewer-area').evaluate((viewer) => {
      const rail = viewer.querySelector<HTMLElement>('.selection-rail');
      const name = viewer.querySelector<HTMLElement>(
        '.selection-readout .selection-callout-name'
      );
      const cube = viewer.querySelector<SVGElement>('.orientation-cube');
      if (!rail || !name || !cube) {
        throw new Error('Expected the rail, the readout and the cube.');
      }

      const railBox = rail.getBoundingClientRect();
      const nameBox = name.getBoundingClientRect();
      const cubeBox = cube.getBoundingClientRect();
      const cubeHit = document.elementFromPoint(
        cubeBox.left + cubeBox.width / 2,
        cubeBox.top + cubeBox.height / 2
      );
      const intersects = (a: DOMRect, b: DOMRect) =>
        a.left < b.right &&
        a.right > b.left &&
        a.top < b.bottom &&
        a.bottom > b.top;
      // Every verb takes its own press: nothing lies over the switch.
      const verbsHitTestable = [
        ...rail.querySelectorAll<HTMLButtonElement>('button')
      ].every((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2
        );
        return Boolean(hit && button.contains(hit));
      });

      return {
        // The name is never squeezed out by the guidance beside it.
        nameWidth: nameBox.width,
        verbsHitTestable,
        phase:
          rail.querySelector('.selection-callout-phase')?.textContent ?? null,
        cubeIntersectsRail: intersects(cubeBox, railBox),
        cubeOwnsItsCentre: Boolean(cubeHit && cube.contains(cubeHit)),
        railBox: {
          left: railBox.left,
          right: railBox.right,
          top: railBox.top,
          bottom: railBox.bottom
        },
        cubeBox: {
          left: cubeBox.left,
          right: cubeBox.right,
          top: cubeBox.top,
          bottom: cubeBox.bottom
        }
      };
    });

  for (const width of [1440, 1100, 990, 900]) {
    await page.setViewportSize({ width, height: 700 });
    await page.waitForTimeout(150);
    const geometry = await measure();
    const where = `at ${width}px: ${JSON.stringify(geometry, null, 2)}`;

    expect(geometry.nameWidth, where).toBeGreaterThan(40);
    expect(geometry.verbsHitTestable, where).toBe(true);
    expect(geometry.phase, where).toBeNull();
    expect(geometry.cubeIntersectsRail, where).toBe(false);
    expect(geometry.cubeOwnsItsCentre, where).toBe(true);
  }
});

test('opens long selection-chip diagnostics in the Activity log', async ({
  page
}) => {
  await stubApi(page);
  await page.setViewportSize({ width: 640, height: 480 });
  await page.goto('/');

  await page.evaluate(() => {
    // The deterministic modeling fixtures return a plain refusal, so mount
    // the production selection-chip (lib/selectionCalloutView) and
    // Activity-log markup for this state.
    const card = document.createElement('div');
    card.className = 'selection-callout selection-callout-chip';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Edit Fillet operation');
    card.style.position = 'fixed';
    // The chip's own stacking rule is `!important` (it must win over the
    // label renderer's inline order), so standing alone over the start
    // screen it needs the same weight.
    card.style.setProperty('z-index', '9999', 'important');
    // Production hangs the chip over the pick; standing alone it needs a
    // place of its own.
    card.style.top = '14px';
    card.style.left = '14px';
    card.innerHTML = `
      <span class="selection-callout-name">Bracket · Fillet face</span>
      <span class="selection-callout-phase phase-failed">Failed</span>
      <span class="selection-callout-verbs">
        <button type="button" class="selection-callout-verb" aria-label="Selection: Edit Fillet" aria-pressed="true">Edit Fillet</button>
        <button type="button" class="selection-callout-verb" aria-label="Selection: Remove Fillet" aria-pressed="false">Remove Fillet</button>
      </span>
      <button type="button" class="selection-callout-clear" aria-label="Deselect all">×</button>
      <span class="selection-callout-diagnostic" role="alert">
        <span class="selection-callout-error">The exact kernel could not build this result.</span>
        <button type="button" class="selection-callout-recovery">View details</button>
      </span>
    `;
    document.body.append(card);

    const log = document.createElement('section');
    log.className = 'activity-log';
    log.setAttribute('role', 'region');
    log.setAttribute('aria-label', 'Activity log');
    log.hidden = true;
    log.innerHTML = `
      <ol class="activity-log-list">
        <li class="activity-log-entry warning current">
          <i class="warning"></i><time>02:28:17.104 AM</time>
          <span class="activity-log-copy">
            <span class="activity-log-message">The exact kernel could not build this result.</span>
            <span class="activity-log-detail">resize-blend-failed:resize_blend_exact_reconstruction_refused:planar_support_heal_failed:defeature:unsupported_configuration:kept_face_16_is_not_cylinder_surface</span>
          </span>
        </li>
      </ol>
    `;
    document.body.append(log);
    card
      .querySelector('.selection-callout-recovery')
      ?.addEventListener('click', () => {
        log.hidden = false;
      });
  });

  const card = page.getByRole('region', { name: 'Edit Fillet operation' });
  await expect(card).not.toContainText('resize-blend-failed');
  // The refusal wraps inside the chip rather than stretching it: the row
  // under the chip is exactly as wide as the chip.
  const widths = await card.evaluate((element) => ({
    chip: element.getBoundingClientRect().width,
    row: element
      .querySelector('.selection-callout-diagnostic')!
      .getBoundingClientRect().width,
    name: element
      .querySelector('.selection-callout-name')!
      .getBoundingClientRect().width
  }));
  expect(widths.row).toBeLessThanOrEqual(widths.chip);
  expect(widths.chip).toBeLessThan(640);
  await card.getByRole('button', { name: 'View details' }).click();
  const log = page.getByRole('region', { name: 'Activity log' });
  await expect(log).toBeVisible();
  await expect(log).toContainText('resize-blend-failed');
  expect(
    await card.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1
    )
  ).toBe(true);
});

test('keeps a chained line anchored across committed sketch entities', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Continuous Line Chain');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  // The sketch rail owns the session: the modeling palette must not stay
  // mounted and live beside it.
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toHaveCount(0);
  // Screen-space clicks must wait until the head-on entry tween settles.
  await page.waitForTimeout(800);

  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const center = {
    x: bounds!.x + bounds!.width / 2,
    y: bounds!.y + bounds!.height / 2
  };
  const corners = [
    { x: center.x - 80, y: center.y - 60 },
    { x: center.x + 80, y: center.y - 60 },
    { x: center.x + 80, y: center.y + 60 },
    { x: center.x - 80, y: center.y + 60 },
    { x: center.x - 80, y: center.y - 60 }
  ];
  for (const corner of corners) {
    await page.mouse.click(corner.x, corner.y);
  }

  const sketchTools = page.getByRole('toolbar', { name: 'Sketch tools' });
  await sketchTools.getByRole('button', { name: 'Extrude' }).click();
  // Extrude stays in place: the profile arms the drag-arrow rig directly (no
  // create form), which only happens once the chain closed into one region.
  await expect(page.getByRole('contentinfo')).toContainText(
    'Closed sketch profile selected',
    { timeout: 20_000 }
  );
});

test('places, retypes, solves, and undoes a driving angle dimension', async ({
  page
}) => {
  test.setTimeout(60_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Driving Angle');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('New parameter name').fill('angle_target');
  await page.getByLabel('New parameter expression').fill('60');
  await page.getByRole('button', { name: 'Add parameter' }).click();
  await expect(page.getByLabel('Expression for angle_target')).toHaveValue(
    '60'
  );
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);

  // The sketch settings open beside the rail, closed to begin with.
  if (
    !(await page.getByRole('checkbox', { name: 'Snap to grid' }).isVisible())
  ) {
    await page.getByRole('button', { name: /Sketch palette/ }).click();
  }
  const gridSnap = page.getByRole('checkbox', { name: 'Snap to grid' });
  if (await gridSnap.isChecked()) {
    await gridSnap.uncheck();
  }
  // The palette is a flyout over the canvas now; close it before drawing.
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  await expect(gridSnap).toBeHidden();
  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const p0 = {
    x: bounds!.x + bounds!.width * 0.22,
    y: bounds!.y + bounds!.height * 0.62
  };
  const p1 = {
    x: bounds!.x + bounds!.width * 0.4,
    y: p0.y
  };
  const p2 = {
    x: bounds!.x + bounds!.width * 0.52,
    y: bounds!.y + bounds!.height * 0.42
  };
  await page.mouse.click(p0.x, p0.y);
  await page.mouse.click(p1.x, p1.y);
  await page.mouse.click(p2.x, p2.y);

  const relations = page.getByRole('toolbar', { name: 'Relations' });
  const angleTool = relations.getByRole('button', {
    name: 'Angle',
    exact: true
  });
  await expect(angleTool).toBeEnabled();
  await angleTool.click();
  await page.mouse.click((p0.x + p1.x) / 2, (p0.y + p1.y) / 2);
  await page.mouse.click((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
  await expect(page.getByRole('contentinfo')).toContainText(
    'Angle: click to place the value.'
  );
  await page.mouse.click(p1.x - 20, p1.y - 120);

  const initialEditor = page.getByRole('dialog', { name: 'Angle value' });
  await expect(initialEditor).toBeVisible();
  await initialEditor.getByRole('button', { name: 'Apply angle' }).click();
  await expect(page.getByRole('contentinfo')).toContainText(
    'Angle dimension added',
    { timeout: 30_000 }
  );
  const baseline = await readLiveSketch(canvas);

  const canvasDimension = page.getByRole('button', {
    name: /^Edit driving angle:/
  });
  await expect(canvasDimension).toBeVisible();
  await expect(canvasDimension).toHaveText(/^-?[\d.]+°$/);
  await canvasDimension.click();
  const editor = page.getByRole('dialog', { name: 'Angle value' });
  const input = editor.getByRole('textbox');
  await input.fill('angle_target');
  await editor.getByRole('button', { name: 'Apply angle' }).click();
  await expect(page.getByRole('contentinfo')).toContainText(
    'Angle dimension updated',
    { timeout: 30_000 }
  );

  const solved = await readLiveSketch(canvas);
  expect(lineAngleDegrees(solved)).toBeCloseTo(60, 6);
  await expect(canvasDimension).toContainText('angle_target = 60°');
  expect(solved.objects).not.toEqual(baseline.objects);

  // The sketch has the stage; the Parameters rail button brings the table.
  await revealModelPanel(page, 'Parameters');
  const parameter = page.getByLabel('Expression for angle_target');
  await parameter.fill('45');
  await parameter.press('Enter');
  await expect(page.getByRole('contentinfo')).toContainText(
    'Parameter Angle target updated',
    { timeout: 30_000 }
  );
  const rebound = await readLiveSketch(canvas);
  expect(lineAngleDegrees(rebound)).toBeCloseTo(45, 6);
  await expect(canvasDimension).toContainText('angle_target = 45°');
  expect(rebound.objects).not.toEqual(solved.objects);

  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => JSON.stringify((await readLiveSketch(canvas)).objects))
    .toBe(JSON.stringify(solved.objects));
  await expect(parameter).toHaveValue('60');
  await expect(canvasDimension).toContainText('angle_target = 60°');
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => JSON.stringify((await readLiveSketch(canvas)).objects))
    .toBe(JSON.stringify(baseline.objects));
  await expect(canvasDimension).not.toContainText('angle_target');
  await page.keyboard.press('Control+Shift+z');
  await expect(canvasDimension).toContainText('angle_target = 60°');

  // A large persisted offset may project below the orientation rail after a
  // cold reopen. Drag it there, save the document, and verify the presentation
  // clamp keeps the label reachable without changing the stored dimension.
  const railStack = page.locator('.viewer-rail-stack');
  // Undo/redo can replace the projected label between a visibility check and
  // the next protocol call. Capture the visible box in the retried read.
  let beforeDrag = await canvasDimension.boundingBox();
  await expect
    .poll(async () => {
      beforeDrag = await canvasDimension.boundingBox();
      return beforeDrag;
    })
    .not.toBeNull();
  const railBounds = await railStack.boundingBox();
  expect(beforeDrag).not.toBeNull();
  expect(railBounds).not.toBeNull();
  await page.mouse.move(
    beforeDrag!.x + beforeDrag!.width / 2,
    beforeDrag!.y + beforeDrag!.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    railBounds!.x + railBounds!.width / 2,
    railBounds!.y + railBounds!.height / 2,
    { steps: 6 }
  );
  await page.mouse.up();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(
    page.getByRole('group', { name: 'Workspace status' })
  ).not.toContainText('Saving', { timeout: 30_000 });

  await page.reload();
  // The panels come back docked as the device left them.
  await expect(page.getByRole('toolbar', { name: 'Model panels' })).toBeVisible(
    { timeout: 30_000 }
  );
  await revealModelPanel(page, 'History');
  // Objects lists the sketch as well; the row to open is History's.
  await expect(
    modelPanel(page, 'History').getByRole('button', {
      name: 'Sketch 01',
      exact: true
    })
  ).toBeVisible({
    timeout: 30_000
  });
  await page
    .locator('.feature-row-main')
    .filter({ hasText: 'Sketch 01' })
    .click();
  await page
    .getByRole('button', { name: 'Edit sketch in viewport', exact: true })
    .click();
  const reopenedDimension = page.getByRole('button', {
    name: /^Edit driving angle:/
  });
  await expect(reopenedDimension).toBeVisible({ timeout: 30_000 });
  await expect(reopenedDimension).toContainText('angle_target = 60°');
  // The clamp runs on the render loop: poll until a frame has applied it to
  // the reopened label, rather than reading the first frame it is visible.
  await expect
    .poll(async () => {
      const reopenedBounds = await reopenedDimension.boundingBox();
      const reopenedRailBounds = await railStack.boundingBox();
      if (!reopenedBounds || !reopenedRailBounds) return false;
      return (
        reopenedBounds.x + reopenedBounds.width <= reopenedRailBounds.x ||
        reopenedBounds.x >= reopenedRailBounds.x + reopenedRailBounds.width ||
        reopenedBounds.y + reopenedBounds.height <= reopenedRailBounds.y ||
        reopenedBounds.y >= reopenedRailBounds.y + reopenedRailBounds.height
      );
    })
    .toBe(true);
  await reopenedDimension.click();
  await expect(page.getByRole('dialog', { name: 'Angle value' })).toBeVisible();

  await page.screenshot({ path: '/tmp/openzcad-sketch-driving-dimension.png' });
  await page
    .getByRole('button', { name: 'Finish sketch', exact: true })
    .click();
  await expect(canvasDimension).toHaveCount(0);
});

test('edits a canvas radius with expressions, refuses zero, and undoes the solve', async ({
  page
}) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Driving Radius');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('New parameter name').fill('radius_target');
  await page.getByLabel('New parameter expression').fill('7');
  await page.getByRole('button', { name: 'Add parameter' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
  await expect(rail).toBeVisible();
  await page.waitForTimeout(800);
  // The sketch settings open beside the rail, closed to begin with.
  if (
    !(await page.getByRole('checkbox', { name: 'Snap to grid' }).isVisible())
  ) {
    await page.getByRole('button', { name: /Sketch palette/ }).click();
  }
  const gridSnap = page.getByRole('checkbox', { name: 'Snap to grid' });
  if (await gridSnap.isChecked()) await gridSnap.uncheck();
  // The palette is a flyout over the canvas now; close it before drawing.
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  await expect(gridSnap).toBeHidden();
  await rail.getByRole('button', { name: /^Circle/ }).click();
  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const center = {
    x: bounds!.x + bounds!.width * 0.35,
    y: bounds!.y + bounds!.height * 0.65
  };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 72, center.y, { steps: 6 });
  await page.mouse.up();
  // The sketch has the stage, so History asks for its rail button.
  await revealModelPanel(page);
  await expect(
    page.locator('.feature-row-main', { hasText: 'Sketch 01' })
  ).toBeVisible();
  await page
    .getByRole('toolbar', { name: 'Relations' })
    .getByRole('button', { name: 'Radius', exact: true })
    .click();
  await page.mouse.click(center.x + 72, center.y);
  const label = page.getByRole('button', { name: /^Edit driving radius:/ });
  await expect(label).toBeVisible();
  const baseline = await readLiveSketch(canvas);
  const constraintId = await label.getAttribute('data-constraint-id');
  await label.click();
  const editor = page.getByRole('dialog', { name: 'Radius value' });
  await editor.getByRole('textbox').fill('radius_target');
  await editor.getByRole('button', { name: 'Apply radius' }).click();
  await expect(label).toContainText('R radius_target = 7 mm');
  await expect(label).toHaveAttribute('data-constraint-id', constraintId!);
  const solved = await readLiveSketch(canvas);
  const radial = solved.objects[0]!.data;
  expect(radial.objectKind).toBe('circle');
  if (radial.objectKind !== 'circle') throw new Error('Expected a circle');
  expect(Number(radial.radius)).toBeCloseTo(7, 8);
  // The panels came back for the row above; the table is among them.
  await revealModelPanel(page, 'Parameters');
  const parameter = page.getByLabel('Expression for radius_target');
  await parameter.fill('9');
  await parameter.press('Enter');
  await expect(label).toContainText('R radius_target = 9 mm');
  const rebound = (await readLiveSketch(canvas)).objects[0]!.data;
  if (rebound.objectKind !== 'circle') throw new Error('Expected a circle');
  expect(Number(rebound.radius)).toBeCloseTo(9, 8);
  await page.keyboard.press('Control+z');
  await expect(label).toContainText('R radius_target = 7 mm');
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => JSON.stringify((await readLiveSketch(canvas)).objects))
    .toBe(JSON.stringify(baseline.objects));
  await page.keyboard.press('Control+Shift+z');
  await expect(label).toContainText('R radius_target = 7 mm');
  await label.click();
  // A radial value is refused at its field (S07: the editor takes R or Ø),
  // and Enter does not commit it.
  await editor.getByRole('textbox').fill('0');
  await expect(editor.getByRole('alert')).toHaveText(
    'Radius must be more than 0 mm.'
  );
  await expect(
    editor.getByRole('button', { name: 'Apply radius' })
  ).toBeDisabled();
  await editor.getByRole('textbox').press('Enter');
  await expect(editor).toBeVisible();
  await editor.getByRole('textbox').press('Escape');
  await expect(editor).toBeHidden();
  expect((await readLiveSketch(canvas)).objects).toEqual(solved.objects);
  await expect(label).toContainText('R radius_target = 7 mm');
  await page.screenshot({ path: '/tmp/openzcad-sketch-radius.png' });
  await page
    .getByRole('button', { name: 'Finish sketch', exact: true })
    .click();
  await expect(label).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test('clears every transient sketch HUD overlay when finishing a sketch', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Sketch HUD Cleanup');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);

  // The sketch settings open beside the rail, closed to begin with.
  if (
    !(await page.getByRole('checkbox', { name: 'Snap to grid' }).isVisible())
  ) {
    await page.getByRole('button', { name: /Sketch palette/ }).click();
  }
  const gridSnap = page.getByRole('checkbox', { name: 'Snap to grid' });
  if (await gridSnap.isChecked()) {
    await gridSnap.uncheck();
  }
  // The palette is a flyout over the canvas now; close it before drawing.
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  await expect(gridSnap).toBeHidden();
  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const start = {
    x: bounds!.x + bounds!.width / 2 + 100,
    y: bounds!.y + bounds!.height / 2 + 100
  };

  await page.mouse.click(start.x, start.y);
  await page.mouse.move(start.x + 2, start.y - 200);
  const marker = page.locator('.sketch-snap-marker');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('data-kind', 'vertical');
  await expect(marker).toHaveAttribute('data-label', 'Vertical');

  // Exact: the sketch status names this control, and the activity-log button
  // folds the status into its own accessible name.
  await page
    .getByRole('button', { name: 'Finish sketch', exact: true })
    .click();
  await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toHaveCount(
    0
  );
  await expect(marker).toBeHidden();
  await expect(page.locator('.sketch-dim-label')).toBeHidden();
  await expect(page.locator('.sketch-center-target')).toBeHidden();
});

test('snaps sketch drawing to existing endpoints', async ({ page }) => {
  await createBoxProject(page, 'Snap Sketch Part');

  const facePoint = await findFacePoint(page);
  await page.mouse.click(facePoint.x, facePoint.y);
  const card = page.getByRole('region', { name: 'Resize Body operation' });
  await card.getByRole('button', { name: 'Selection: Sketch' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  // Screen-space clicks must wait until the head-on entry tween settles.
  await page.waitForTimeout(800);
  // Grid snapping is on by default and would move the endpoint off the
  // release point; this test is about geometry snapping, so turn it off.
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  await page.getByLabel('Snap to grid').uncheck();
  await page.getByRole('button', { name: /Sketch palette/ }).click();

  const canvas = page.locator('.viewer-host canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const center = {
    x: bounds!.x + bounds!.width / 2,
    y: bounds!.y + bounds!.height / 2
  };

  // Draw the first line.
  await page.mouse.click(center.x - 60, center.y - 40);
  await page.mouse.click(center.x + 60, center.y - 40);
  await page.keyboard.press('Escape');
  // The sketch has the stage, so History asks for its rail button.
  await revealModelPanel(page);
  await expect(
    page.locator('.feature-row-main', { hasText: 'Sketch' })
  ).toBeVisible();

  // Hovering near the first endpoint arms the endpoint snap marker.
  const marker = page.locator('.sketch-snap-marker');
  await expect(marker).toBeHidden();
  await page.mouse.move(center.x - 62, center.y - 42);
  await page.mouse.move(center.x - 59, center.y - 39, { steps: 3 });
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('data-kind', 'endpoint');

  // Clicking there chains exactly onto the endpoint; moving away hides it.
  await page.mouse.click(center.x - 60, center.y - 40);
  await page.mouse.move(center.x + 150, center.y + 120, { steps: 4 });
  await expect(marker).toBeHidden();
});

test('empty-state copy points at the tool rail beside the history', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Empty Copy');
  await page.getByRole('button', { name: 'New project' }).click();

  // Several panels carry a .sidebar-hint; match the History one by text.
  const hint = page.locator('.sidebar-hint', { hasText: 'No features yet' });
  await expect(hint).toContainText('Pick a tool on the left');

  // The rail it names is on screen, and it is the other side of the stage
  // from the history in its panel.
  const tools = page.getByRole('toolbar', { name: 'Feature tools' });
  await expect(tools).toBeVisible();
  const toolsBounds = await tools.boundingBox();
  const hintBounds = await hint.boundingBox();
  expect(toolsBounds!.x + toolsBounds!.width).toBeLessThanOrEqual(
    hintBounds!.x + 0.5
  );

  // Selecting an edge points at the same place, and neither tool it names has
  // a keyboard shortcut, so the rail is the only route.
  await createPrimitiveInPlace(page, 'box');
  await expect(hint).toHaveCount(0);
});

test('shows profile readiness and preserves exact entity edits through extrude and undo', async ({
  page
}) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Predictable plate');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  // The overview heads the palette flyout beside the rail.
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  const overview = page.getByRole('region', { name: 'Sketch overview' });
  await expect(overview).toContainText('Draw a closed outline');
  await expect(overview).toContainText('XY plane');
  const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
  await expect(
    rail.getByRole('button', { name: 'Extrude', exact: true })
  ).toBeDisabled();
  await page.waitForTimeout(800);
  const canvas = page.locator('.viewer-host canvas');
  const bounds = (await canvas.boundingBox())!;
  const corner = {
    x: bounds.x + bounds.width * 0.5,
    y: bounds.y + bounds.height * 0.6
  };
  await rail.getByRole('button', { name: /^Rectangle/ }).click();
  await page.mouse.click(corner.x, corner.y);
  await page.mouse.move(corner.x + 120, corner.y - 80, { steps: 5 });
  await page.keyboard.type('40');
  await page.keyboard.press('Tab');
  await page.keyboard.type('20');
  await page.keyboard.press('Enter');
  await expect(overview).toContainText('1 closed profile ready to extrude');
  // The rectangle is four held sides; selecting one opens the shape's card,
  // which resizes all four as one object.
  const first = (await readLiveSketch(canvas)).objects[0]!;
  const rectangleSize = async () => {
    const [bottom, right] = (await readLiveSketch(canvas)).objects as {
      data: { x1: number; y1: number; x2: number; y2: number };
    }[];
    return {
      width: Math.abs(bottom!.data.x2 - bottom!.data.x1),
      height: Math.abs(right!.data.y2 - right!.data.y1)
    };
  };
  await overview.getByLabel('Selected geometry').selectOption(first.id);
  const editor = page.getByRole('form', { name: 'Resize rectangle' });
  await expect(editor.getByLabel('Width', { exact: true })).toHaveValue('40');
  await editor.getByLabel('Width', { exact: true }).fill('50');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(rectangleSize).toEqual({ width: 50, height: 20 });
  await page.keyboard.press('Control+z');
  await expect(editor.getByLabel('Width', { exact: true })).toHaveValue('40');
  await page.keyboard.press('Control+Shift+z');
  await expect(editor.getByLabel('Width', { exact: true })).toHaveValue('50');
  await rail.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.getByTestId('direct-manipulation-value').click();
  const keypad = page.getByRole('dialog', { name: 'Distance value' });
  await keypad.getByRole('textbox').fill('4');
  await keypad.getByRole('button', { name: 'Apply distance' }).click();
  await finishInPlaceCommand(page, 'Extrude');
  await expect(page.getByRole('contentinfo')).toContainText(
    'Extruded region by 4 mm'
  );
  await page.keyboard.press('Escape');
  await page
    .locator('.feature-row-main')
    .filter({ hasText: 'Sketch 01' })
    .click();
  await page
    .getByRole('button', { name: 'Edit sketch in viewport', exact: true })
    .click();
  await expect(
    page.getByRole('region', { name: 'Feature inspector' })
  ).toHaveCount(0);
  await overview.getByLabel('Selected geometry').selectOption(first.id);
  await editor.getByLabel('Width', { exact: true }).fill('60');
  await editor.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(rectangleSize).toEqual({ width: 60, height: 20 });
  await expect(overview).toContainText('1 closed profile ready to extrude');
  await page.screenshot({
    path: test.info().outputPath('sketch-overview.png')
  });
  await page
    .getByRole('button', { name: 'Finish sketch', exact: true })
    .click();
  await expect(overview).toHaveCount(0);
  await expect(page.getByText('Editing Sketch:', { exact: false })).toHaveCount(
    0
  );
  expect(pageErrors).toEqual([]);
});

async function openBracketDemo(page: Page) {
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('contentinfo')).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  await expect(page.locator('.model-panel .feature-row')).toHaveCount(17, {
    timeout: 60_000
  });
  return canvas;
}

/**
 * A face click with no tool running used to raise five surfaces: the tool
 * card, the drag handle, a name-only label, a bottom-lane chip with the
 * area, and an inspector that said no one feature owned the face. Now the
 * verbs take over the rail and the name and measurement lead the bar's
 * guidance line: no surface of its own at all.
 */
test('a face click gives the rail its verbs and the bar its name, no other surface', async ({
  page
}) => {
  test.setTimeout(150_000);
  const canvas = await openBracketDemo(page);
  const bounds = (await canvas.boundingBox())!;
  const chip = page.locator('.selection-rail');
  const readout = page.locator('.selection-readout');
  // The demo frames the part in the middle of the canvas; walk a few spots
  // until one lands on a face.
  for (const [fx, fy] of [
    [0.5, 0.5],
    [0.45, 0.55],
    [0.55, 0.45],
    [0.5, 0.6]
  ] as const) {
    await page.mouse.click(
      bounds.x + bounds.width * fx,
      bounds.y + bounds.height * fy
    );
    if (
      (await canvas.getAttribute('data-e2e-selected-face')) &&
      (await chip.count()) === 1
    ) {
      break;
    }
  }
  await expect(canvas).toHaveAttribute('data-e2e-selected-face', /.+/);
  await expect(chip).toHaveCount(1);
  await expect(readout.locator('.selection-callout-name')).toContainText(
    'Mounting Bracket'
  );
  // The key measurement reads beside it: an area or a diameter.
  await expect(readout.locator('.selection-callout-detail')).toContainText(
    /mm²|Ø/
  );
  // The rail is the pick's: its verbs in place of the fixed tools.
  const verbs = chip.locator('.selection-rail-verb');
  expect(await verbs.count()).toBeGreaterThanOrEqual(1);
  await expect(
    page.getByRole('group', { name: 'Sketch', exact: true })
  ).toHaveCount(0);
  await expect(
    chip.getByRole('button', { name: 'Deselect all' })
  ).toBeVisible();
  // Nothing in the bottom lane, and no inspector opened for the pick alone.
  await expect(page.locator('.selection-chip')).toHaveCount(0);
  await expect(
    page.getByRole('region', { name: 'Feature inspector' })
  ).toHaveCount(0);

  await page.screenshot({
    path: test.info().outputPath('selection-chip.png')
  });
  // The chip's clear is the deselect.
  await chip.getByRole('button', { name: 'Deselect all' }).click();
  await expect(chip).toHaveCount(0);
  await expect(readout).toHaveCount(0);
  await expect(canvas).not.toHaveAttribute('data-e2e-selected-face', /.+/);
});

/**
 * Picking a consumed feature in History used to select every body
 * downstream of it, so the whole bracket lit up and the label named the
 * bracket. The faces the feature made are lit instead, and the chip names
 * the feature.
 */
test('a consumed History feature lights its own faces and is named on its card', async ({
  page
}) => {
  test.setTimeout(150_000);
  const canvas = await openBracketDemo(page);
  await page
    .locator('.feature-row-main', { hasText: /^Boss$/ })
    .first()
    .click();
  // The row's own card names the feature; neither a Selection card nor a
  // label over the faces repeats it.
  await expect(
    page.getByRole('region', { name: 'Feature inspector' })
  ).toContainText('Boss');
  await expect(page.locator('.selection-callout-chip')).toHaveCount(0);
  await expect(page.locator('.selection-callout')).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('history-focus.png')
  });
  // No body is selected: the part is not lit whole.
  await expect(canvas).not.toHaveAttribute('data-e2e-selected-bodies', /.+/);
  // Its faces are lit as a selected face is, or its consumed body is a
  // ghost; never with the accent film of a blend preview (F8).
  await expect
    .poll(async () =>
      Number(
        (await canvas.getAttribute('data-e2e-focus-faces')) ??
          (await canvas.getAttribute('data-e2e-focus-ghosts')) ??
          '0'
      )
    )
    .toBeGreaterThan(0);
  await expect(canvas).not.toHaveAttribute('data-e2e-preview-blend-count');
  // The rest of the part recedes behind them.
  await expect(canvas).toHaveAttribute('data-e2e-selection-recedes', 'true');
});
