import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { D1R2PersistenceService } from '@openzcad/cloudflare-adapters';
import {
  encodeAssistantConsent,
  encodeLiveAgentConsent,
  macAssistantConsent,
  macLiveAgentConsent,
  toBase64Url,
  fromBase64Url
} from '@openzcad/crypto';
import {
  CONSENT_SEQUENCE_CEILING as C,
  toUserId,
  type E2eeAssistantConsentResponse
} from '@openzcad/shared';
import {
  loadAssistantConsent,
  localStorageConsentPins,
  saveAssistantConsent,
  type AssistantConsentContext
} from '../apps/web/src/lib/e2ee/assistantConsent';
import {
  handleAssistantConsentRequest,
  handleLiveAgentConsentRequest,
  liveAssistantConsent
} from '../apps/web/worker/e2eeAssistantConsents';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';
import {
  seedRecordSigner,
  headCommitment,
  signRecordWrite
} from './support/account-record-writes';

const userId = 'user_consent';
const G = '1'.repeat(32);
const H = '2'.repeat(32);
const key = new Uint8Array(32).fill(9);

afterEach(() => vi.unstubAllGlobals());

/** One browser's localStorage, kept across its reloads. */
function browserStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name)
  };
}
describe.each(['assistant', 'live-agent'] as const)(
  '%s authenticated consent generation',
  (kind) => {
    const table =
      kind === 'assistant'
        ? 'e2ee_assistant_consents'
        : 'e2ee_live_agent_consents';
    async function fixture() {
      const sqlite = migratedDatabase();
      sqlite
        .prepare('INSERT INTO users (id,email,created_at) VALUES (?,?,?)')
        .run(userId, 'consent@example.test', '2026-12-29');
      const signer = await seedRecordSigner(sqlite, userId);
      const db = sqliteD1(sqlite);
      const service = new D1R2PersistenceService({ DB: db });
      const project = (
        await service.createProject(toUserId(userId), {
          name: 'p',
          initialDocument: withoutDerivedProjection(
            createProjectDocument('p', toUserId(userId))
          )
        })
      ).document.projectId;
      sqlite
        .prepare('UPDATE projects SET storage_format=2 WHERE id=?')
        .run(project);
      const encode =
        kind === 'assistant' ? encodeAssistantConsent : encodeLiveAgentConsent;
      const mac =
        kind === 'assistant' ? macAssistantConsent : macLiveAgentConsent;
      const handle =
        kind === 'assistant'
          ? handleAssistantConsentRequest
          : handleLiveAgentConsentRequest;
      const body = async (
        sequence: number,
        allowed = false,
        gen: string | undefined = G,
        parent = 'legacy',
        signed = true
      ) => {
        const bytes = encode({
          userId,
          projectId: project,
          sequence,
          allowed,
          route: allowed ? 'route' : '',
          copyVersion: 4,
          ...(gen
            ? { consentGeneration: gen, previousConsentGeneration: parent }
            : {})
        });
        const recordMac = await mac(key, bytes);
        return {
          record: toBase64Url(bytes),
          recordMac: toBase64Url(recordMac),
          ...(signed
            ? {
                recordSignature: await signRecordWrite(signer, {
                  userId,
                  record:
                    kind === 'assistant'
                      ? 'assistant-consent'
                      : 'live-agent-consent',
                  content: bytes,
                  mac: recordMac,
                  expectedRevision: 0,
                  accountKeyCommitment: headCommitment(sqlite, userId)
                })
              }
            : {})
        };
      };
      const put = async (input: Awaited<ReturnType<typeof body>>) =>
        handle(
          new Request(
            `https://test/api/e2ee/${kind === 'assistant' ? 'assistant' : 'live-agent'}-consents/${project}`,
            { method: 'PUT' }
          ),
          db,
          userId,
          { sql: '1', binds: [] },
          async () => input
        );
      const route = `https://test/api/e2ee/${kind}-consents/${project}`;
      const answer = async (response: Response) => {
        const value = (await response.json()) as E2eeAssistantConsentResponse;
        if (!response.ok)
          throw Object.assign(new Error('refused'), value, {
            status: response.status
          });
        return value;
      };
      /** A browser of this account, against the real handlers. */
      const browser = (storage = browserStorage(), accountKey = key) => {
        // Another device's work that lands between a read and its write.
        const race: { beforeSave?: () => Promise<unknown> } = {};
        const ctx: AssistantConsentContext = {
          userId,
          accountKey: accountKey.slice(),
          kind,
          pins: localStorageConsentPins(storage, kind),
          signWrite: async ({ content, mac, ...write }) =>
            signRecordWrite(signer, {
              ...write,
              content,
              ...(mac ? { mac } : {}),
              accountKeyCommitment: headCommitment(sqlite, userId)
            }),
          api: {
            list: () => Promise.reject(new Error('unused')),
            members: () => Promise.reject(new Error('unused')),
            load: async () =>
              answer(
                await handle(
                  new Request(route),
                  db,
                  userId,
                  { sql: '1', binds: [] },
                  () => Promise.reject(new Error('unused'))
                )
              ),
            save: async (_project, input) => {
              const { beforeSave } = race;
              delete race.beforeSave;
              await beforeSave?.();
              return answer(
                await handle(
                  new Request(route, { method: 'PUT' }),
                  db,
                  userId,
                  { sql: '1', binds: [] },
                  async () => ({ ...input })
                )
              );
            }
          }
        };
        return {
          storage,
          race,
          choose: (allowed: boolean) =>
            saveAssistantConsent(
              ctx,
              project,
              { allowed, route: allowed ? 'route' : '' },
              0
            ),
          load: () => loadAssistantConsent(ctx, project)
        };
      };
      return { sqlite, db, project, body, put, browser };
    }
    it('lets a browser whose renewal lost to another device renew again', async () => {
      vi.stubGlobal('navigator', {
        locks: { request: (_name: string, work: () => unknown) => work() }
      });
      const f = await fixture();
      const winner = f.browser();
      const loser = f.browser();
      loser.race.beforeSave = async () => {
        await winner.choose(true);
        await winner.choose(true);
      };
      await expect(loser.choose(true)).rejects.toMatchObject({ status: 409 });
      expect(await winner.load()).toMatchObject({ allowed: true, sequence: 2 });
      // Reloaded: only its storage is left, with the Stop nobody stored.
      const reloaded = f.browser(loser.storage);
      expect(await reloaded.choose(true)).toMatchObject({
        kind: 'verified',
        allowed: false,
        sequence: 1
      });
      expect(await winner.load()).toMatchObject({ kind: 'refused' });
      expect(await reloaded.choose(true)).toMatchObject({
        allowed: true,
        sequence: 2
      });
    });
    it.each([
      ['sends the same Stop again when only its answer was lost', key],
      [
        'replaces a stored Stop whose answer was lost before a key change',
        new Uint8Array(32).fill(8)
      ]
    ])('%s', async (_name, laterKey) => {
      vi.stubGlobal('navigator', {
        locks: { request: (_name: string, work: () => unknown) => work() }
      });
      const f = await fixture();
      const first = f.browser();
      const request = vi
        .spyOn(Response.prototype, 'json')
        .mockResolvedValueOnce({ consent: null })
        .mockRejectedValueOnce(new Error('offline'));
      await expect(first.choose(true)).rejects.toThrow('offline');
      request.mockRestore();
      const read = () =>
        f.sqlite
          .prepare(`SELECT record FROM ${table} WHERE user_id = ?`)
          .get(userId);
      const stored = read();
      expect(stored).toBeDefined();
      const reloaded = f.browser(first.storage, laterKey);
      expect(await reloaded.choose(true)).toMatchObject({
        allowed: false,
        sequence: 1
      });
      if (laterKey === key) expect(read()).toEqual(stored);
      else expect(read()).not.toEqual(stored);
      expect(await reloaded.choose(true)).toMatchObject({
        allowed: true,
        sequence: 2
      });
    });
    it('renews a row an older Worker wrote after the migration', async () => {
      vi.stubGlobal('navigator', {
        locks: { request: (_name: string, work: () => unknown) => work() }
      });
      const f = await fixture();
      const device = f.browser();
      await device.choose(true);
      expect(await device.choose(true)).toMatchObject({ sequence: 2 });
      const generation = () =>
        f.sqlite
          .prepare(
            `SELECT consent_generation AS generation FROM ${table} WHERE user_id = ?`
          )
          .get(userId);
      const before = generation();
      // The released Worker's upsert, as it was before migration 0088.
      const old = await f.body(3, true, '');
      f.sqlite
        .prepare(
          `INSERT INTO ${table}
             (user_id, project_id, allowed, copy_version, route, record,
              record_mac, sequence, updated_at, revoked_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE 1
           ON CONFLICT(user_id, project_id) DO UPDATE SET
             allowed = excluded.allowed,
             copy_version = excluded.copy_version,
             route = excluded.route,
             record = excluded.record,
             record_mac = excluded.record_mac,
             sequence = excluded.sequence,
             updated_at = excluded.updated_at,
             revoked_at = excluded.revoked_at
           WHERE excluded.sequence > ${table}.sequence`
        )
        .run(
          userId,
          f.project,
          1,
          4,
          'route',
          old.record,
          old.recordMac,
          3,
          'now',
          null
        );
      // A version 1 record in a row that kept its generation.
      expect(generation()).toEqual(before);
      for (const browser of [device, f.browser()]) {
        expect(await browser.load()).toMatchObject({ kind: 'refused' });
        expect(await browser.choose(true)).toMatchObject({
          kind: 'verified',
          allowed: false,
          sequence: 1
        });
        expect(await browser.choose(true)).toMatchObject({
          allowed: true,
          sequence: 2
        });
      }
    });
    it('requires a signed Stop before fresh Allow, and recovers genuine terminal Stops', async () => {
      const f = await fixture();
      expect((await f.put(await f.body(1, true))).status).toBe(409);
      const stop = await f.body(1);
      expect((await f.put(stop)).status).toBe(200);
      expect((await f.put(stop)).status).toBe(200);
      expect((await f.put(await f.body(2, true))).status).toBe(200);
      expect((await f.put(await f.body(C))).status).toBe(200);
      expect((await f.put(await f.body(C + 1))).status).toBe(400);
      expect((await f.put(await f.body(1, false, H, G))).status).toBe(200);
      expect((await f.put(await f.body(C, true, G))).status).toBe(409);
      expect((await f.put(await f.body(2, true, H, G))).status).toBe(200);
      if (kind === 'assistant')
        expect(
          await liveAssistantConsent(f.db, userId, f.project)
        ).toMatchObject({ consentGeneration: H, sequence: 2 });
    });
    it('refuses forged session-only terminal writes, signature substitution and legacy clients', async () => {
      const f = await fixture();
      expect(
        (await f.put(await f.body(C, true, G, 'legacy', false))).status
      ).toBe(400);
      expect((await f.put(await f.body(1, false, ''))).status).toBe(409);
      const signed = await f.body(1);
      const other = await f.body(1, false, H);
      expect(
        (await f.put({ ...other, recordSignature: signed.recordSignature }))
          .status
      ).toBe(400);
      expect((await f.put(signed)).status).toBe(200);
      const damaged = {
        ...(await f.body(C, true)),
        recordMac: toBase64Url(new Uint8Array(32))
      };
      expect(fromBase64Url(damaged.recordMac)).toHaveLength(32);
      expect((await f.put(damaged)).status).toBe(400);
      expect((await f.put(await f.body(2, true))).status).toBe(200);
    });
  }
);
