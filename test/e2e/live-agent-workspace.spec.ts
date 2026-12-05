import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  createProject,
  expect,
  expectBodyCount,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * L21 slice B1: the agent API runs inside the tab, against the open project,
 * over the in-process test pipe that only `VITE_E2E=1` builds contain. The
 * pipe carries the same JSON-RPC messages a relayed agent will send.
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
