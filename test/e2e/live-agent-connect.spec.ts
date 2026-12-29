import {
  encodeLiveAgentConsent,
  macLiveAgentConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  LIVE_AGENT_CONSENT_COPY_VERSION,
  LIVE_AGENT_CONSENT_ROUTE
} from '@openzcad/shared';
import { unlockedAccount } from '../../apps/web/src/lib/e2ee/unlockedKeys';
import type { Page } from '@playwright/test';
import { withEncryptedProjectInfo } from '../../apps/web/worker/e2eeProjectDocuments';
import { d1Database } from '../d1-sqlite';
import {
  createPrimitiveInPlace,
  expect,
  promptField,
  stubApi,
  test
} from './openzcad-fixtures';
import {
  createE2eeServer,
  E2E_USER_ID,
  installE2eeServer,
  openEncryptionSettings,
  seedE2eeDevice,
  type E2eeServer
} from './e2ee-fixtures';

/**
 * L21 slice B5: connecting a local agent to the open project from the app.
 * The relay channel (B4) is replaced by an in-page stand-in with its
 * contract; behind it run the real connect card, scope, consent and the
 * B1 live session over the open workspace.
 */

interface TestRelay {
  input: { slotId: string; secretBytes: number | null };
  sent: string[];
  closed: boolean;
  confirmed: boolean;
  server: { receive(message: string): Promise<void> } | null;
}

declare global {
  interface Window {
    __agentRelayTest?: { relays: TestRelay[] };
  }
}

const SLOT = 'A'.repeat(22);
const FRAGMENT = `${SLOT}.${'B'.repeat(42)}A`;
const CONNECT_CODE = 'C'.repeat(22);

async function installRelay(page: Page) {
  await page.addInitScript(() => {
    const relays: TestRelay[] = [];
    window.__agentRelayTest = { relays };
    window.__openzcadE2ERelayPipe = {
      parseAgentConnectCode: (text) =>
        /^[A-Za-z0-9_-]{22}$/.test(text.trim()) ? text.trim() : null,
      openRelayAgentPipe: async (input) => {
        const record: TestRelay = {
          input: {
            slotId: input.slotId,
            secretBytes: input.secret ? input.secret.length : null
          },
          sent: [],
          closed: false,
          confirmed: false,
          server: null
        };
        relays.push(record);
        let end: (value: { reason: string }) => void = () => undefined;
        const closed = new Promise<{ reason: string }>((resolve) => {
          end = resolve;
        });
        return {
          comparisonCode: input.secret
            ? null
            : '11111 22222 33333 44444 55555 66666 77777 88888',
          confirm: () => {
            record.confirmed = true;
          },
          serve: (server) => {
            record.server = server;
          },
          closed,
          clientInfo: Promise.resolve({ name: 'E2E Agent', version: '1.0' }),
          pipe: {
            get closed() {
              return record.closed;
            },
            close() {
              record.closed = true;
              end({ reason: 'aborted' });
            },
            async receive(message: string) {
              if (!record.closed) record.sent.push(message);
            }
          }
        };
      }
    };
  });
}

let nextId = 1;

/** The agent sends one request; resolves with the tab's answer. */
async function agentRequest(
  page: Page,
  method: string,
  params?: unknown
): Promise<Record<string, unknown>> {
  const id = nextId++;
  const message = JSON.stringify({
    jsonrpc: '2.0',
    id,
    method,
    ...(params === undefined ? {} : { params })
  });
  await page.evaluate(
    (text) => window.__agentRelayTest!.relays[0]!.server!.receive(text),
    message
  );
  const sent = await page.evaluate(
    () => window.__agentRelayTest!.relays[0]!.sent
  );
  const answer = sent
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .find((value) => value.id === id);
  expect(answer).toBeTruthy();
  return answer!;
}

const relay = (page: Page) =>
  page.evaluate(() => {
    const value = window.__agentRelayTest!.relays[0];
    return value
      ? {
          input: value.input,
          sent: value.sent.length,
          closed: value.closed,
          confirmed: value.confirmed
        }
      : null;
  });

test(
  'an agent link connects with the scope the user picks, and disconnects',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await installRelay(page);
    await page.goto(`/agent-connect#${FRAGMENT}`);
    // The secret leaves the address bar before anything else reads it.
    await expect(page).toHaveURL(/\/$/);
    expect(await page.evaluate(() => location.hash)).toBe('');
    // No project is open yet: the request waits for one.
    await expect(
      page.getByText(/Open a project, and the agent’s request/)
    ).toBeVisible();

    await page.getByLabel('Project name').fill('Agent link part');
    await page.getByRole('button', { name: 'New project' }).click();
    const card = page.getByRole('dialog', { name: 'Connect an agent' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Connect an agent to Agent link part?');
    await expect(card).toContainText('E2E Agent');
    await expect(card).toContainText('not verified');
    await expect(card.getByRole('radio', { name: /Preflight/ })).toBeChecked();
    expect(await relay(page)).toMatchObject({
      input: { slotId: SLOT, secretBytes: 32 },
      sent: 0
    });

    await card.getByRole('radio', { name: /Edit/ }).check();
    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(card).toHaveCount(0);
    const pill = page.locator('.live-agent-pill');
    await expect(pill).toContainText('E2E Agent · Edit');

    const initialized = await agentRequest(page, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'E2E Agent', version: '1.0' }
    });
    expect(initialized.result).toMatchObject({
      serverInfo: { name: 'openzcad-live' }
    });
    const listed = await agentRequest(page, 'tools/list');
    const names = (listed.result as { tools: { name: string }[] }).tools.map(
      (tool) => tool.name
    );
    expect(names).toContain('apply_patch');
    expect(names).toContain('get_view_image');
    const projects = await agentRequest(page, 'tools/call', {
      name: 'list_projects',
      arguments: {}
    });
    expect(
      (projects.result as { structuredContent: unknown }).structuredContent
    ).toMatchObject({
      scope: 'edit',
      projects: [{ alias: 'open', name: 'Agent link part' }]
    });

    await page.getByRole('button', { name: 'Disconnect E2E Agent' }).click();
    await expect(pill).toContainText('Disconnected.');
    expect((await relay(page))?.closed).toBe(true);
  }
);

/** The shelf as the Worker lists it: format-2 rows and their project info. */
async function listing(server: E2eeServer) {
  const rows = server.db
    .prepare(
      `SELECT id, document_version, revision_count, last_revision_id, updated_at
       FROM projects WHERE user_id = ? AND storage_format = 2`
    )
    .all(E2E_USER_ID) as {
    id: string;
    document_version: number;
    revision_count: number;
    last_revision_id: string | null;
    updated_at: string;
  }[];
  return withEncryptedProjectInfo(d1Database(server.db), E2E_USER_ID, {
    projects: rows.map((row) => ({
      projectId: row.id as never,
      name: 'Encrypted project',
      revisionCount: row.revision_count,
      ...(row.last_revision_id
        ? { lastRevisionId: row.last_revision_id as never }
        : {}),
      updatedAt: row.updated_at,
      documentVersion: row.document_version,
      organization: { status: 'active', pinned: false, sortOrder: 0 },
      storageFormat: 2
    }))
  });
}

for (const replay of [false, true])
  test(
    replay
      ? 'an account Allow still asks on a fresh browser before listing any tools'
      : 'an encrypted project sends the agent nothing when its consent is refused',
    { tag: '@ci-smoke' },
    async ({ page, context }) => {
      test.setTimeout(150_000);
      await stubApi(page);
      await installRelay(page);
      const server = createE2eeServer({ projectsEnabled: true });
      await installE2eeServer(context, server);
      await page.route('**/api/projects', async (route) => {
        if (route.request().method() !== 'GET') {
          return route.fulfill({
            status: 409,
            json: {
              error: 'Plaintext projects are refused for this account.',
              code: 'ENCRYPTED_PROJECTS_REQUIRED'
            }
          });
        }
        return route.fulfill({ json: await listing(server) });
      });
      await page.route(/\/api\/projects\/proj_[^/]+(\/.*)?$/, (route) =>
        route.fulfill({
          status: 409,
          json: {
            error: 'This project is end-to-end encrypted.',
            code: 'PROJECT_FORMAT_UNSUPPORTED'
          }
        })
      );

      await page.goto('/');
      await seedE2eeDevice(page, server);
      const settings = await openEncryptionSettings(page);
      const toggle = settings.getByRole('checkbox', {
        name: 'Encrypt new projects'
      });
      await expect(toggle).toBeEnabled();
      await toggle.click();
      await expect(toggle).toBeChecked();
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      await page.getByLabel('Project name').fill('Secret bracket');
      await page.getByRole('button', { name: 'New project' }).click();
      await createPrimitiveInPlace(page, 'box');
      await expect(
        page.getByRole('status', { name: 'Saved', exact: true })
      ).toBeVisible({ timeout: 30_000 });

      if (replay) {
        const { id: projectId } = server.db
          .prepare('SELECT id FROM projects')
          .get() as { id: string };
        const choice = {
          userId: E2E_USER_ID,
          projectId,
          allowed: true,
          sequence: 1,
          copyVersion: LIVE_AGENT_CONSENT_COPY_VERSION,
          route: LIVE_AGENT_CONSENT_ROUTE
        };
        const bytes = encodeLiveAgentConsent(choice);
        const mac = await macLiveAgentConsent(
          unlockedAccount(E2E_USER_ID)!.accountKey,
          bytes
        );
        await page.route(
          '**/api/e2ee/live-agent-consents/' + projectId,
          (route) =>
            route.fulfill({
              json: {
                consent: {
                  ...choice,
                  record: toBase64Url(bytes),
                  recordMac: toBase64Url(mac),
                  updatedAt: new Date().toISOString(),
                  revokedAt: null
                }
              }
            })
        );
      }

      // The fallback: the Agent menu's connect code, then the comparison.
      await promptField(page).fill('Connect an agent with a code');
      await page
        .getByRole('option')
        .filter({ hasText: /^Connect an agent with a code/ })
        .first()
        .click();
      const form = page.getByRole('dialog', {
        name: 'Connect an agent with a code'
      });
      await form.getByLabel('Connect code').fill(CONNECT_CODE);
      await form.getByRole('button', { name: 'Connect' }).click();
      const card = page.getByRole('dialog', { name: 'Connect an agent' });
      await expect(card.getByLabel('Comparison code')).toHaveText(
        '11111 22222 33333 44444 55555 66666 77777 88888'
      );
      await expect(card.getByRole('button', { name: 'Approve' })).toHaveCount(
        0
      );
      await card.getByRole('button', { name: 'Codes match' }).click();
      expect(await relay(page)).toMatchObject({
        input: { slotId: CONNECT_CODE, secretBytes: null },
        confirmed: true,
        sent: 0
      });
      // The agent's first message waits, unanswered, for the user.
      void page.evaluate(() =>
        window.__agentRelayTest!.relays[0]!.server!.receive(
          JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        )
      );
      await card.getByRole('button', { name: 'Approve' }).click();

      const consent = page.getByRole('dialog', {
        name: 'Let a local agent read this encrypted project?'
      });
      await expect(consent).toBeVisible();
      await expect(consent).toContainText('A picture of the view');
      await expect(consent).toContainText('cannot be recalled');
      if (replay) {
        expect(await relay(page)).toMatchObject({ sent: 0 });
        await consent
          .getByRole('button', { name: 'Allow for this project' })
          .click();
        // A replayed response cannot settle our signed renewal or release
        // the already queued tool request.
        await expect(consent).toContainText('The renewal was not stored');
        expect(await relay(page)).toMatchObject({ sent: 0 });
        expect(
          server.db
            .prepare('SELECT COUNT(*) AS n FROM e2ee_live_agent_consents')
            .get()
        ).toEqual({ n: 0 });
        await page.unroute(
          '**/api/e2ee/live-agent-consents/' +
            (
              server.db.prepare('SELECT id FROM projects').get() as {
                id: string;
              }
            ).id
        );
        await consent
          .getByRole('button', { name: 'Allow for this project' })
          .click();
        await expect(consent).toContainText('Access remains stopped');
        expect(await relay(page)).toMatchObject({ sent: 0 });
        await consent
          .getByRole('button', { name: 'Allow for this project' })
          .click();
        await expect.poll(async () => (await relay(page))?.sent).toBe(1);
        expect(
          server.db
            .prepare('SELECT allowed,sequence FROM e2ee_live_agent_consents')
            .get()
        ).toEqual({ allowed: 1, sequence: 2 });
        return;
      }
      await consent.getByRole('button', { name: 'Don’t allow' }).click();
      await expect(consent).toHaveCount(0);

      expect(await relay(page)).toMatchObject({ sent: 0, closed: true });
      // Neither consent was written: the agent's, nor the assistant's.
      expect(
        server.db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM e2ee_live_agent_consents)
                + (SELECT COUNT(*) FROM e2ee_assistant_consents) AS n`
          )
          .get()
      ).toEqual({ n: 0 });
      await expect(page.locator('.live-agent-pill')).toHaveCount(0);
    }
  );
