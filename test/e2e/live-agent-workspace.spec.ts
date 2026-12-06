import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  createProject,
  editExtrudeFromHistory,
  expect,
  expectBodyCount,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * L21 slices B1 and B6: the agent API runs inside the tab, against the open
 * project, over the in-process test pipe that only `VITE_E2E=1` builds
 * contain. The pipe carries the same JSON-RPC messages a relayed agent will
 * send. B6 adds the live-only tools: the selection, the view image and
 * undoing the agent's own change.
 */

type ToolResult = Record<string, unknown>;

let nextId = 1;

async function rpc(
  page: Page,
  method: string,
  params?: unknown
): Promise<Record<string, unknown>> {
  const message = JSON.stringify({
    jsonrpc: '2.0',
    id: nextId++,
    method,
    ...(params === undefined ? {} : { params })
  });
  const answer = await page.evaluate(
    (text) => window.__openzcadE2EAgent!.request(text),
    message
  );
  return JSON.parse(answer!) as Record<string, unknown>;
}

/** A tool call, retried while the tab answers `busy` (the user comes first). */
async function callTool(
  page: Page,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolResult> {
  let result: ToolResult = {};
  await expect
    .poll(
      async () => {
        const response = await rpc(page, 'tools/call', {
          name,
          arguments: args
        });
        result = (response.result as { structuredContent: ToolResult })
          .structuredContent;
        return result.error;
      },
      { timeout: 60_000, intervals: [250, 500, 1_000] }
    )
    .not.toBe('busy');
  return result;
}

async function connectAgent(page: Page, scope: 'read' | 'preflight' | 'edit') {
  await page.waitForFunction(() => window.__openzcadE2EAgent !== undefined);
  await page.evaluate((granted) => {
    window.__openzcadE2EAgent!.connect(granted);
  }, scope);
  const initialized = await rpc(page, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {}
  });
  expect(initialized.result).toMatchObject({
    serverInfo: { name: 'openzcad-live' },
    capabilities: { tools: { listChanged: false } }
  });
  await page.evaluate(() =>
    window.__openzcadE2EAgent!.request(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    )
  );
}

const CUBE_PROPOSAL = {
  proposalId: 'live_agent_cube',
  summary: 'Add a 10 mm cube.',
  assumptions: [],
  operations: [
    {
      kind: 'add_primitive',
      name: 'Agent Cube',
      localId: null,
      primitiveKind: 'box',
      dimensions: {
        width: 10,
        height: 10,
        depth: 10,
        radius: null,
        bottomRadius: null,
        topRadius: null,
        majorRadius: null,
        minorRadius: null
      }
    }
  ]
};

test(
  'an agent previews, applies and undoes one step in the open project',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await createProject(page, 'Live agent part');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);

    await connectAgent(page, 'edit');
    const listed = await callTool(page, 'list_projects');
    expect(listed).toMatchObject({
      scope: 'edit',
      projects: [{ alias: 'open', name: 'Live agent part' }]
    });
    expect(listed.projects).toHaveLength(1);

    const digest = await callTool(page, 'get_digest', { project: 'open' });
    const version = digest.version as number;
    expect(version).toBeGreaterThan(0);
    expect(JSON.stringify(digest.digest)).toContain('"bodies"');
    const original = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };

    // Preflight writes nothing and shows the candidate in the viewport.
    const checked = await callTool(page, 'preflight_patch', {
      project: 'open',
      expectedVersion: version,
      proposal: CUBE_PROPOSAL
    });
    expect(checked).toMatchObject({ ok: true, applied: false, version });
    expect(checked.bodies).toEqual([
      expect.objectContaining({ change: 'added' })
    ]);
    const status = page.getByRole('contentinfo');
    await expect(status).toContainText('Previewing exact proposed geometry.');
    await expectBodyCount(page, 1);

    const applied = await callTool(page, 'apply_patch', {
      project: 'open',
      expectedVersion: version,
      proposal: CUBE_PROPOSAL
    });
    expect(applied).toMatchObject({
      ok: true,
      applied: true,
      previousVersion: version,
      undoLabel: 'Apply agent patch'
    });
    await expectBodyCount(page, 2);

    // Exactly one undo step: one Undo removes the cube and keeps the box.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expectBodyCount(page, 1);
    const restored = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };
    expect(restored.text).toBe(original.text);
  }
);

test(
  'an agent cannot apply to a shared project the user only views',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { collaborationRole: 'viewer' });
    await page.goto('/');
    await page.getByLabel('Project name').fill('Viewed agent part');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: 'Open project sharing' })
    ).toContainText('Read-only');

    // The tab grants edit scope; the viewer role still refuses the write.
    await connectAgent(page, 'edit');
    const digest = await callTool(page, 'get_digest', { project: 'open' });
    const refused = await callTool(page, 'apply_patch', {
      project: 'open',
      expectedVersion: digest.version,
      proposal: CUBE_PROPOSAL
    });
    expect(refused).toMatchObject({ ok: false, error: 'refused' });
    expect(refused.message).toContain('This shared project is read-only');
    await expectBodyCount(page, 0);
    expect(
      await callTool(page, 'get_digest', { project: 'open' })
    ).toMatchObject({ version: digest.version });
  }
);

/** A plate and a post extruded from a sketch beside it. */
function postDocument(name: string): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 4 }
  });
  const sketched = addSketchFeature(document, {
    name: 'Post sketch',
    plane: 'XY',
    offset: 0,
    objects: [
      {
        objectKind: 'rectangle',
        width: 10,
        height: 6,
        centerX: 40,
        centerY: 0
      }
    ]
  });
  return extrudeSketch(sketched.document, {
    name: 'Post',
    sketchId: sketched.sketchId,
    distance: 10
  }).document;
}

test(
  'an agent waits while the user has an extrude open from History',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    const document = postDocument('Live agent extrude');
    await page.route('**/api/projects/*/artifacts', (route) =>
      route.fulfill({ json: { artifacts: [] } })
    );
    await page.route('**/api/projects/*/revisions/*', (route) =>
      route.fulfill({ status: 404, json: { error: 'Revision not stored' } })
    );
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
    await page.goto('/');
    await page.getByLabel('Project name').fill(document.name);
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
      'data-e2e-rendered-bodies',
      '2',
      { timeout: 30_000 }
    );

    await connectAgent(page, 'edit');
    const digest = await callTool(page, 'get_digest', { project: 'open' });

    // The pointer is up and no tool is armed, but the edit is still open.
    await revealModelPanel(page, 'History');
    const bar = await editExtrudeFromHistory(
      page,
      page.locator('.feature-row-main[title^="Post — "]'),
      'Post'
    );
    const response = await rpc(page, 'tools/call', {
      name: 'apply_patch',
      arguments: {
        project: 'open',
        expectedVersion: digest.version,
        proposal: CUBE_PROPOSAL
      }
    });
    const refused = (response.result as { structuredContent: ToolResult })
      .structuredContent;
    expect(refused).toMatchObject({ ok: false, error: 'busy' });
    expect(refused.retryAfterMs).toBeGreaterThan(0);
    await expect(bar).toBeVisible();

    await bar.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(bar).toHaveCount(0);
    expect(
      await callTool(page, 'get_digest', { project: 'open' })
    ).toMatchObject({ version: digest.version });
  }
);

test(
  'an agent waits while the user previews a saved version',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await createProject(page, 'Live agent saved version');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await page.keyboard.press('ControlOrMeta+s');
    const saved = page.locator('.revision-row', {
      has: page.locator('.revision-reason', { hasText: 'Manual save' })
    });
    await expect(saved).toBeVisible();
    await expect(
      page.getByRole('group', { name: 'Workspace status' })
    ).not.toContainText('Saving');
    // A version the model has moved on from offers its preview.
    await createPrimitiveInPlace(page, 'cylinder');
    await expectBodyCount(page, 2);

    await connectAgent(page, 'edit');
    const digest = await callTool(page, 'get_digest', { project: 'open' });
    await saved.hover();
    await saved.getByRole('button', { name: 'Preview Manual save' }).click();
    const notice = page.getByRole('region', { name: 'Save preview' });
    await expect(notice).toContainText('Previewing “Manual save”');

    // The agent's preview would replace the version the user is reading.
    const response = await rpc(page, 'tools/call', {
      name: 'preflight_patch',
      arguments: {
        project: 'open',
        expectedVersion: digest.version,
        proposal: CUBE_PROPOSAL
      }
    });
    expect(
      (response.result as { structuredContent: ToolResult }).structuredContent
    ).toMatchObject({ ok: false, error: 'busy' });
    await expect(notice).toContainText('Previewing “Manual save”');
    await expect(saved).toHaveClass(/is-previewing/);
  }
);

/** Selects one edge of the model through the viewer's E2E hook. */
async function selectOneEdge(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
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
}

test(
  'an agent fillets the edge the user selected, then undoes its own change',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await createProject(page, 'Live agent fillet');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await selectOneEdge(page);

    await connectAgent(page, 'edit');
    const selected = (await callTool(page, 'get_selection', {
      project: 'open'
    })) as {
      version: number;
      selection: {
        bodyIds: string[];
        topologies: { bodyId: string; kind: string; hash: number | null }[];
      };
    };
    expect(selected.selection.topologies).toHaveLength(1);
    const [edge] = selected.selection.topologies;
    expect(edge).toMatchObject({ kind: 'edge', hash: expect.any(Number) });
    // The same hash the digest lists for that body's edges.
    const digest = (await callTool(page, 'get_digest', {
      project: 'open'
    })) as { version: number; digest: unknown };
    expect(digest.version).toBe(selected.version);
    expect(JSON.stringify(digest.digest)).toContain(String(edge!.hash));
    const original = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };

    const applied = await callTool(page, 'apply_patch', {
      project: 'open',
      expectedVersion: digest.version,
      proposal: {
        proposalId: 'live_agent_fillet',
        summary: 'Round the selected edge by 1 mm.',
        assumptions: [],
        operations: [
          {
            kind: 'add_edge_modifier',
            name: 'Agent Fillet',
            localId: null,
            modifier: 'fillet',
            targetBodyId: edge!.bodyId,
            edgeHashes: [edge!.hash],
            edgeSelector: null,
            size: 1
          }
        ]
      }
    });
    expect(applied).toMatchObject({
      ok: true,
      applied: true,
      undoLabel: 'Apply agent patch'
    });
    const filleted = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };
    expect(filleted.text).toContain('Agent Fillet');

    const undone = await callTool(page, 'undo_agent_change', {
      project: 'open'
    });
    expect(undone).toMatchObject({
      ok: true,
      undone: true,
      undoLabel: 'Apply agent patch'
    });
    // The rebuild after a fillet repairs its topology references as a
    // normalization: a version, but no history step of its own.
    expect(undone.previousVersion).toBeGreaterThanOrEqual(
      applied.version as number
    );
    const restored = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };
    expect(restored.text).toBe(original.text);
    // Nothing of the session's is left to undo.
    expect(
      await callTool(page, 'undo_agent_change', { project: 'open' })
    ).toMatchObject({ ok: false, error: 'conflict' });
    await expectBodyCount(page, 1);
  }
);

test(
  'an agent cannot undo its change once the user edited after it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await createProject(page, 'Live agent undo refusal');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);

    await connectAgent(page, 'edit');
    const digest = await callTool(page, 'get_digest', { project: 'open' });
    expect(
      await callTool(page, 'apply_patch', {
        project: 'open',
        expectedVersion: digest.version,
        proposal: CUBE_PROPOSAL
      })
    ).toMatchObject({ ok: true, applied: true });
    await expectBodyCount(page, 2);

    // The user's own edit is now the newest step in History.
    await createPrimitiveInPlace(page, 'cylinder');
    await expectBodyCount(page, 3);
    const edited = (await callTool(page, 'get_history_text', {
      project: 'open'
    })) as { text: string };
    const refused = await callTool(page, 'undo_agent_change', {
      project: 'open'
    });
    expect(refused).toMatchObject({ ok: false, error: 'conflict' });
    await expectBodyCount(page, 3);
    expect(
      (
        (await callTool(page, 'get_history_text', { project: 'open' })) as {
          text: string;
        }
      ).text
    ).toBe(edited.text);
  }
);

test(
  'an agent gets the view as a bounded PNG without moving it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await createProject(page, 'Live agent view');

    await connectAgent(page, 'read');
    const empty = await callTool(page, 'get_view_image', { project: 'open' });
    expect(empty).toMatchObject({ ok: false, error: 'refused' });

    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    const canvas = page.locator('.viewer-host canvas');
    const sizeBefore = await canvas.evaluate((element) => ({
      width: (element as HTMLCanvasElement).width,
      height: (element as HTMLCanvasElement).height
    }));
    let answer: Record<string, unknown> = {};
    await expect
      .poll(
        async () => {
          answer = await rpc(page, 'tools/call', {
            name: 'get_view_image',
            arguments: { project: 'open' }
          });
          return (answer.result as { structuredContent: ToolResult })
            .structuredContent.error;
        },
        { timeout: 60_000, intervals: [250, 500, 1_000] }
      )
      .toBeUndefined();
    const result = answer.result as {
      content: { type: string; data?: string; mimeType?: string }[];
      structuredContent: {
        width: number;
        height: number;
        bytes: number;
        mimeType: string;
      };
    };
    const { width, height, bytes } = result.structuredContent;
    expect(Math.max(width, height)).toBe(1024);
    expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    const image = result.content.find((item) => item.type === 'image')!;
    expect(image.mimeType).toBe('image/png');
    const png = Buffer.from(image.data!, 'base64');
    expect(png.length).toBe(bytes);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
      width,
      height
    ]);
    // Drawn offscreen: the user's canvas keeps its size.
    expect(
      await canvas.evaluate((element) => ({
        width: (element as HTMLCanvasElement).width,
        height: (element as HTMLCanvasElement).height
      }))
    ).toEqual(sizeBefore);
  }
);
