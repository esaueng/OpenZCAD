import type { Page } from '@playwright/test';
import { test, expect, stubApi } from './openzcad-fixtures';

/*
 * A library card moves by pressing anywhere on it and dragging: there is no
 * grip. The press must stay a click when it does not travel, the drop must
 * not open the part it lands on, and Escape must put the order back.
 */
const names = ['Reorder alpha', 'Reorder bravo', 'Reorder charlie'];
const projects = names.map((name, index) => ({
  projectId: `reorder-${index}`,
  name,
  revisionCount: 1,
  updatedAt: '2026-10-21T12:00:00.000Z',
  organization: { status: 'active', pinned: false, sortOrder: index }
}));

const card = (page: Page, name: string) =>
  page.locator('.start-tile-project', { hasText: name });

async function cardOrder(page: Page) {
  return page.locator('.start-tile-name').allTextContents();
}

/** Where the shelf title line's first word is drawn, and in what type. */
async function leadingTitle(page: Page) {
  const lead = page
    .locator('.start-toolbar-title')
    .locator('.start-crumb, h2')
    .first();
  return lead.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const style = getComputedStyle(element);
    return {
      text: element.textContent,
      left: Math.round(range.getBoundingClientRect().left),
      fontSize: style.fontSize,
      fontWeight: style.fontWeight
    };
  });
}

/**
 * Presses on a card's preview and drags it to another card's far side, the
 * side it would land on: a card's middle is where a hold makes a folder.
 */
async function dragCard(
  page: Page,
  from: string,
  to: string,
  where: 'side' | 'middle' = 'side'
) {
  const source = await card(page, from)
    .locator('.start-tile-thumb')
    .boundingBox();
  const target = await card(page, to).boundingBox();
  if (!source || !target) {
    throw new Error('Cards have no layout box');
  }
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2
  );
  await page.mouse.down();
  const across = where === 'middle' ? 0.5 : target.x > source.x ? 0.9 : 0.1;
  await page.mouse.move(
    target.x + target.width * across,
    target.y + target.height / 2,
    { steps: 12 }
  );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects } })
  );
  await page.goto('/');
  await expect.poll(() => cardOrder(page)).toEqual(names);
});

test(
  'drags a library card from anywhere on it into a new place',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await expect(page.locator('.start-tile-grip')).toHaveCount(0);
    await dragCard(page, names[0]!, names[2]!);
    // The others reflow live while the card is held.
    await expect
      .poll(() => cardOrder(page))
      .toEqual([names[1], names[2], names[0]]);
    await expect(card(page, names[0]!)).toHaveClass(/is-dragging/);
    await page.mouse.up();

    await expect(card(page, names[0]!)).not.toHaveClass(/is-dragging/);
    await expect
      .poll(() => cardOrder(page))
      .toEqual([names[1], names[2], names[0]]);
    // The drop is not a click: the library is still on screen.
    await expect(page.locator('.start-tile-project')).toHaveCount(3);
  }
);

test(
  'holding a card over another makes a folder of the two',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await dragCard(page, names[0]!, names[2]!, 'middle');
    // A pass over the middle does nothing; the hold arms it.
    await expect(card(page, names[2]!)).toHaveClass(/is-drop-pending/);
    await expect(card(page, names[2]!)).toHaveClass(/is-drop-target/);
    // The hint rides above the dragged card, which would cover it on the
    // target, and clear of the pointer.
    const hint = card(page, names[0]!).locator('.start-tile-merge-hint');
    await expect(hint).toHaveText('Release to group');
    await expect(
      card(page, names[2]!).locator('.start-tile-merge-hint')
    ).toHaveCount(0);
    const hintBox = (await hint.boundingBox())!;
    const draggedBox = (await card(page, names[0]!).boundingBox())!;
    expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(draggedBox.y);
    await page.mouse.up();

    const field = page.getByRole('textbox', { name: 'Folder name' });
    await expect(field).toBeFocused();
    await field.fill('Reorder pair');
    await field.press('Enter');
    await expect
      .poll(() => cardOrder(page))
      .toEqual(['Reorder pair', names[1]]);

    const rootTitle = await leadingTitle(page);
    await page
      .getByRole('button', { name: 'Open folder Reorder pair, 2 projects' })
      .click();
    await expect.poll(() => cardOrder(page)).toEqual([names[2], names[0]]);
    // Opening a folder only appends to the title line: the way back out reads
    // as the same Projects heading, in the same place and type.
    const folderTitle = await leadingTitle(page);
    expect(folderTitle.text).toBe(rootTitle.text);
    expect(Math.abs(folderTitle.left - rootTitle.left)).toBeLessThanOrEqual(1);
    expect(folderTitle.fontSize).toBe(rootTitle.fontSize);
    expect(folderTitle.fontWeight).toBe(rootTitle.fontWeight);
    // The folder outlives a reload: it is kept on this device.
    await page.reload();
    await expect.poll(() => cardOrder(page)).toEqual([names[2], names[0]]);
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect
      .poll(() => cardOrder(page))
      .toEqual(['Reorder pair', names[1]]);
  }
);

test('the folder hint stays inside the shelf over the first row', async ({
  page
}) => {
  // Held by its top edge, a first-row card sits level with its row, where a
  // hint above it would be cut off by the top of the shelf.
  const source = (await card(page, names[0]!).boundingBox())!;
  const target = (await card(page, names[2]!).boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + 4);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + 4, {
    steps: 12
  });
  const hint = card(page, names[0]!).locator('.start-tile-merge-hint');
  await expect(hint).toHaveText('Release to group');
  const shelf = (await page.locator('.start-body').boundingBox())!;
  const hintBox = (await hint.boundingBox())!;
  expect(hintBox.y).toBeGreaterThanOrEqual(shelf.y);
  // Out of room above, it hangs under the dragged card instead.
  const draggedBox = (await card(page, names[0]!).boundingBox())!;
  expect(hintBox.y).toBeGreaterThanOrEqual(draggedBox.y + draggedBox.height);
  await page.keyboard.press('Escape');
});

test('a dragged card stays inside the shelf when the pointer leaves it', async ({
  page
}) => {
  // 1 Dec 2026 recording: dragged toward the edge, the card ran under the
  // shelf's clip and lost its border and corners.
  const shelf = await page.locator('.start-body').evaluate((element) => {
    const box = element.getBoundingClientRect();
    const left = box.left + element.clientLeft;
    const top = box.top + element.clientTop;
    return {
      left,
      top,
      right: left + element.clientWidth,
      bottom: top + element.clientHeight
    };
  });
  const source = (await card(page, names[1]!)
    .locator('.start-tile-thumb')
    .boundingBox())!;
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2
  );
  await page.mouse.down();
  const trash = page.getByRole('tab', { name: /Trash/ });
  for (const [x, towardColumn] of [
    [shelf.right + 120, false],
    [shelf.left - 120, true]
  ] as const) {
    await page.mouse.move(x, source.y + source.height / 2, { steps: 8 });
    const dragged = (await card(page, names[1]!).boundingBox())!;
    expect(dragged.x).toBeGreaterThanOrEqual(shelf.left);
    expect(dragged.x + dragged.width).toBeLessThanOrEqual(shelf.right);
    expect(dragged.y).toBeGreaterThanOrEqual(shelf.top);
    // Only past the edge toward the column do its targets say they take
    // the part.
    await expect(trash).toHaveCSS(
      'outline-style',
      towardColumn ? 'dashed' : 'none'
    );
  }
  await page.keyboard.press('Escape');
  await expect(trash).toHaveCSS('outline-style', 'none');
  await expect.poll(() => cardOrder(page)).toEqual(names);
});

for (const [where, parkY] of [
  ['in the column', 600],
  // In the top auto-scroll band of a shelf with nothing to scroll: the
  // frame loop must still keep the card in.
  ['at the top edge', 4]
] as const) {
  test(`a card that grows back off a target stays inside the shelf ${where}`, async ({
    page
  }) => {
    // Shrunk over Trash, then held still past the shelf: it grows back to
    // full size with no pointer event, and must not grow past the shelf.
    const trash = page.getByRole('tab', { name: /Trash/ });
    const source = (await card(page, names[1]!)
      .locator('.start-tile-thumb')
      .boundingBox())!;
    const target = (await trash.boundingBox())!;
    await page.mouse.move(
      source.x + source.width / 2,
      source.y + source.height / 2
    );
    await page.mouse.down();
    await page.mouse.move(
      target.x + target.width / 2,
      target.y + target.height / 2,
      { steps: 12 }
    );
    await expect(card(page, names[1]!)).toHaveClass(/is-over-target/);
    // One event: nothing after it re-clamps the card as it grows.
    await page.mouse.move(target.x + target.width / 2, parkY);
    await expect(card(page, names[1]!)).not.toHaveClass(/is-over-target/);
    await page.waitForTimeout(400);
    const shelfLeft = await page
      .locator('.start-body')
      .evaluate(
        (element) => element.getBoundingClientRect().left + element.clientLeft
      );
    const dragged = (await card(page, names[1]!).boundingBox())!;
    expect(dragged.x).toBeGreaterThanOrEqual(shelfLeft);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
}

test('a card held over another shrinks so the target shows', async ({
  page
}) => {
  await dragCard(page, names[0]!, names[2]!, 'middle');
  await expect(card(page, names[2]!)).toHaveClass(/is-drop-target/);
  const dragged = card(page, names[0]!);
  await expect(dragged).toHaveClass(/is-over-target/);
  const target = (await card(page, names[2]!).boundingBox())!;
  await expect
    .poll(async () => (await dragged.boundingBox())!.width)
    .toBeLessThan(target.width * 0.6);
  // The hint keeps its size, clear above the shrunk card.
  const hint = dragged.locator('.start-tile-merge-hint');
  await expect
    .poll(async () => (await hint.boundingBox())!.height)
    .toBeGreaterThan(20);
  const hintBox = (await hint.boundingBox())!;
  const draggedBox = (await dragged.boundingBox())!;
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(draggedBox.y);
  // It shrinks about the point it is held by, so it stays under the pointer
  // (dragCard holds it at its preview's centre, over the target's middle).
  const pointer = {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2
  };
  expect(draggedBox.x).toBeLessThan(pointer.x);
  expect(draggedBox.x + draggedBox.width).toBeGreaterThan(pointer.x);
  expect(draggedBox.y).toBeLessThan(pointer.y);
  expect(draggedBox.y + draggedBox.height).toBeGreaterThan(pointer.y);
  await page.keyboard.press('Escape');
  await expect(dragged).not.toHaveClass(/is-over-target/);
});

test('selects several cards and trashes them together', async ({ page }) => {
  await page.getByRole('checkbox', { name: `Select ${names[0]}` }).click();
  await page
    .getByRole('checkbox', { name: `Select ${names[2]}` })
    .click({ modifiers: ['Shift'] });
  const bar = page.getByRole('toolbar', { name: '3 projects selected' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Move to trash' }).click();
  await expect(page.locator('.start-tile-project')).toHaveCount(0);
  await page.getByRole('tab', { name: /Trash/ }).click();
  await expect.poll(() => cardOrder(page)).toHaveLength(3);
});

test('Move to trash offers Undo, and Empty trash asks in-page', async ({
  page
}) => {
  // Every destructive confirm is in-page: a native one fails this test.
  const native: string[] = [];
  page.on('dialog', (dialog) => {
    native.push(dialog.message());
    void dialog.dismiss();
  });
  await card(page, names[1]!).hover();
  await page
    .getByRole('button', { name: `Actions for ${names[1]}` })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await expect(card(page, names[1]!)).toHaveCount(0);
  const toast = page.locator('.toast');
  await expect(toast).toContainText(`Moved ${names[1]} to the trash.`);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, names[1]!)).toHaveCount(1);
  await expect.poll(() => cardOrder(page)).toEqual(names);

  await page.getByRole('checkbox', { name: `Select ${names[0]}` }).click();
  await page
    .getByRole('toolbar', { name: '1 project selected' })
    .getByRole('button', { name: 'Move to trash' })
    .click();
  await page.getByRole('tab', { name: /Trash/ }).click();
  await page.getByRole('button', { name: 'Empty trash' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Empty the trash?' });
  await expect(confirm).toContainText('1 project is deleted forever.');
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(confirm).toHaveCount(0);
  await expect.poll(() => cardOrder(page)).toEqual([names[0]]);
  expect(native).toEqual([]);
});

test(
  'Empty trash asks over the library and takes a pointer answer',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // The confirm used to paint under the start screen while its backdrop
    // inerted the page: the dialog was in the DOM and focused but hidden, so
    // the library looked frozen. Neither a keyboard answer nor a click sees
    // that, because hit testing skips an inert element and reaches the dialog
    // beneath it; only a hit test with the page's inert lifted shows what is
    // actually drawn on top.
    const destroyed: string[] = [];
    await page.route('**/api/projects/*', (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      destroyed.push(
        decodeURIComponent(
          new URL(route.request().url()).pathname.split('/').at(-1)!
        )
      );
      return route.fulfill({ status: 204 });
    });
    await page.route('**/api/projects', (route) =>
      route.fulfill({
        json: {
          projects: projects.filter(
            (project) => !destroyed.includes(project.projectId)
          )
        }
      })
    );
    await page.getByRole('checkbox', { name: `Select ${names[2]}` }).click();
    await page
      .getByRole('toolbar', { name: '1 project selected' })
      .getByRole('button', { name: 'Move to trash' })
      .click();
    await page.getByRole('tab', { name: /Trash/ }).click();
    await expect.poll(() => cardOrder(page)).toEqual([names[2]]);
    await page.getByRole('button', { name: 'Empty trash' }).click();

    const confirm = page.getByRole('alertdialog', { name: 'Empty the trash?' });
    const answer = confirm.getByRole('button', { name: 'Empty trash' });
    await expect(answer).toBeVisible();
    // Whatever is painted at the answer's centre must be the answer itself.
    await expect
      .poll(() =>
        answer.evaluate((button) => {
          const inert = [...document.querySelectorAll('[inert]')];
          inert.forEach((element) => element.removeAttribute('inert'));
          try {
            const box = button.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2
            );
            return hit !== null && button.contains(hit);
          } finally {
            inert.forEach((element) => element.setAttribute('inert', ''));
          }
        })
      )
      .toBe(true);
    await answer.click();

    await expect(confirm).toHaveCount(0);
    await expect.poll(() => cardOrder(page)).toEqual([]);
    expect(destroyed).toEqual(['reorder-2']);
    await expect(page.locator('.start-screen')).not.toHaveAttribute('inert');
    await page.getByRole('tab', { name: /Projects/ }).click();
    await expect.poll(() => cardOrder(page)).toEqual([names[0], names[1]]);
  }
);

test('drops a dragged card on Trash', async ({ page }) => {
  const trash = page.getByRole('tab', { name: /Trash/ });
  const source = await card(page, names[1]!)
    .locator('.start-tile-thumb')
    .boundingBox();
  const target = await trash.boundingBox();
  if (!source || !target) throw new Error('No layout box');
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(source.x + source.width / 2 + 20, source.y + 20, {
    steps: 4
  });
  // Mid-drag, Archive and Trash say they take the part, but show it only
  // once the pointer leaves the shelf: a reorder inside it stays quiet.
  await expect(trash).toHaveClass(/is-drop-ready/);
  await expect(trash).toHaveCSS('outline-style', 'none');
  await page.mouse.move(
    target.x + target.width / 2,
    target.y + target.height / 2,
    { steps: 12 }
  );
  await expect(trash).toHaveClass(/is-drop-target/);
  await page.mouse.up();

  await expect.poll(() => cardOrder(page)).toEqual([names[0], names[2]]);
  await expect(page.locator('.toast')).toContainText(
    `Moved ${names[1]} to the trash.`
  );
  await trash.click();
  await expect.poll(() => cardOrder(page)).toEqual([names[1]]);
});

test('reorders under Last edited and keeps the arrangement', async ({
  page
}) => {
  const sort = page.getByLabel('Sort projects');
  await sort.selectOption('edited');
  await dragCard(page, names[0]!, names[2]!);
  await page.mouse.up();
  await expect
    .poll(() => cardOrder(page))
    .toEqual([names[1], names[2], names[0]]);
  // A hand arrangement is a custom order, so the shelf now shows that. The
  // sort menu says so on its own: no notice pushes the grid down.
  await expect(sort).toHaveValue('custom');
  await expect(page.getByText(/Now sorted by/)).toHaveCount(0);
});

test('Escape puts a dragged card back', async ({ page }) => {
  await dragCard(page, names[2]!, names[0]!);
  await expect
    .poll(() => cardOrder(page))
    .toEqual([names[2], names[0], names[1]]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => cardOrder(page)).toEqual(names);
  await expect(page.locator('.start-tile-project')).toHaveCount(3);
});

test.describe('with a pinned part', () => {
  test.beforeEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await stubApi(page);
    const pinned = projects.map((project, index) =>
      index === 0
        ? {
            ...project,
            organization: { ...project.organization, pinned: true }
          }
        : project
    );
    await page.route('**/api/projects', (route) =>
      route.fulfill({ json: { projects: pinned } })
    );
    await page.reload();
    await expect(
      page.getByRole('button', { name: `Unpin ${names[0]}`, exact: true })
    ).toBeVisible();
  });

  test('a card moved into Pinned still shrinks about its grab point', async ({
    page
  }) => {
    // Moved into another group, the dragged card is a new element: the
    // grab point it shrinks about must not be left on the old one.
    const thumb = (await card(page, names[2]!)
      .locator('.start-tile-thumb')
      .boundingBox())!;
    const box = (await card(page, names[2]!).boundingBox())!;
    const grab = { x: thumb.x + 16, y: thumb.y + thumb.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    const target = (await card(page, names[0]!).boundingBox())!;
    await page.mouse.move(
      target.x + target.width * 0.9,
      target.y + target.height / 2,
      {
        steps: 12
      }
    );
    const dragged = page.locator('[data-tile-group="pinned"] .is-dragging');
    await expect(dragged).toHaveCount(1);
    const origin = (
      await dragged.evaluate(
        (element) => getComputedStyle(element).transformOrigin
      )
    )
      .split(' ')
      .map((value) => Number.parseFloat(value));
    expect(origin[0]).toBeCloseTo(grab.x - box.x, 1);
    expect(origin[1]).toBeCloseTo(grab.y - box.y, 1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });

  test('pins a part dropped onto a pinned one', async ({ page }) => {
    await dragCard(page, names[2]!, names[0]!);
    await page.mouse.up();
    await expect(
      page.getByRole('button', { name: `Unpin ${names[2]}`, exact: true })
    ).toBeAttached();
    await expect(
      page.locator('.toast').getByText(`Pinned ${names[2]}.`, { exact: true })
    ).toBeVisible();
    const pinnedGrid = page.locator('[data-tile-group="pinned"]');
    await expect(pinnedGrid.locator('.start-tile-name')).toHaveText([
      names[2]!,
      names[0]!
    ]);
  });

  test('keeps both pins when two parts are dropped in quick succession', async ({
    page
  }) => {
    await dragCard(page, names[1]!, names[0]!);
    await page.mouse.up();
    // Only long enough for the cards to finish easing into place (a drop
    // onto a card mid-animation is ignored), not for the save to land.
    await page.waitForTimeout(250);
    await dragCard(page, names[2]!, names[0]!);
    await page.mouse.up();
    // Every part is pinned now, so the shelf shows one ungrouped grid.
    const unpin = (name: string) =>
      page.getByRole('button', { name: `Unpin ${name}`, exact: true });
    for (const name of names) {
      await expect(unpin(name)).toBeAttached();
    }
  });

  test('ends unpinned when a part is dragged into Pinned and straight back', async ({
    page
  }) => {
    await dragCard(page, names[2]!, names[0]!);
    await page.mouse.up();
    await page.waitForTimeout(250);
    await dragCard(page, names[2]!, names[1]!);
    await page.mouse.up();
    await expect(
      page.getByRole('button', { name: `Pin ${names[2]}`, exact: true })
    ).toBeAttached();
    await expect(
      page.locator('[data-tile-group="pinned"] .start-tile-name')
    ).toHaveText([names[0]!]);
  });

  test('the pin button follows a drop even while the account is slow', async ({
    page
  }) => {
    // The account never answers the reorder: only the device save counts.
    await page.route('**/api/projects/reorder', () => undefined);
    await dragCard(page, names[2]!, names[0]!);
    await page.mouse.up();
    const unpin = page.getByRole('button', {
      name: `Unpin ${names[2]}`,
      exact: true
    });
    await expect(unpin).toBeAttached();
    await card(page, names[2]!).hover();
    await unpin.click();
    await expect(
      page.getByRole('button', { name: `Pin ${names[2]}`, exact: true })
    ).toBeAttached();
  });

  test('unpins a part dragged out of a fully pinned shelf', async ({
    page
  }) => {
    // The account stub never takes writes, so a fully pinned shelf is
    // seeded rather than built by drops and a reload.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await stubApi(page);
    const allPinned = projects.map((project) => ({
      ...project,
      organization: { ...project.organization, pinned: true }
    }));
    await page.route('**/api/projects', (route) =>
      route.fulfill({ json: { projects: allPinned } })
    );
    await page.reload();
    for (const name of names) {
      await expect(
        page.getByRole('button', { name: `Unpin ${name}`, exact: true })
      ).toBeAttached();
    }
    // With every project pinned, the unpinned group is still there to drag
    // one back into; its drop target appears only mid-drag.
    await expect(page.locator('[data-tile-group="parts"]')).toHaveCount(0);
    await dragCard(page, names[0]!, names[2]!);
    const partsZone = page.locator('[data-tile-group="parts"]');
    await expect(partsZone).toContainText('Drop here to unpin');
    const zone = await partsZone.boundingBox();
    if (!zone) {
      throw new Error('Parts drop zone has no layout box');
    }
    await page.mouse.move(zone.x + zone.width / 2, zone.y + zone.height / 2, {
      steps: 10
    });
    await page.mouse.up();
    await expect(
      page.getByRole('button', { name: `Pin ${names[0]}`, exact: true })
    ).toBeAttached();
  });

  test('pins a part dropped into the pinned row’s empty space', async ({
    page
  }) => {
    const source = await card(page, names[1]!)
      .locator('.start-tile-thumb')
      .boundingBox();
    const row = await page.locator('[data-tile-group="pinned"]').boundingBox();
    if (!source || !row) {
      throw new Error('Library has no layout box');
    }
    await page.mouse.move(source.x + 40, source.y + 40);
    await page.mouse.down();
    await page.mouse.move(row.x + row.width - 60, row.y + row.height / 2, {
      steps: 14
    });
    await page.mouse.up();
    await expect(
      page.getByRole('button', { name: `Unpin ${names[1]}`, exact: true })
    ).toBeAttached();
    await expect(
      page.locator('[data-tile-group="pinned"] .start-tile-name')
    ).toHaveText([names[0]!, names[1]!]);
  });
});

test('returns to the same scroll position after a reload', async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubApi(page);
  const many = Array.from({ length: 60 }, (_, index) => ({
    projectId: `scroll-memory-${index}`,
    name: `Scroll memory ${index}`,
    revisionCount: 1,
    updatedAt: '2026-10-21T12:00:00.000Z',
    organization: { status: 'active', pinned: false, sortOrder: index }
  }));
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects: many } })
  );
  await page.reload();
  await expect(page.locator('.start-tile-project')).toHaveCount(60);
  const body = page.locator('.start-body');
  await body.evaluate((element) =>
    element.scrollTo({ top: 700, behavior: 'instant' })
  );
  const top = await body.evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(600);
  // Let the throttled save land.
  await page.waitForTimeout(100);
  await page.reload();
  await expect(page.locator('.start-tile-project')).toHaveCount(60);
  // Within a few pixels: scroll anchoring may nudge it as late content
  // (status notices, previews) settles above the fold.
  await expect
    .poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(top - 12);
  expect(await body.evaluate((element) => element.scrollTop)).toBeLessThan(
    top + 12
  );
});
