import type { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  accountServerSettings,
  DEFAULT_APP_SETTINGS,
  holdsOnlyAccountServerSettings,
  SETTINGS_ENCRYPTION_REQUIRED_CODE,
  SETTINGS_SEAL_REQUIRED_CODE,
  toUserId,
  withAccountServerSettings,
  type AppSettings,
  type AppSettingsResponse
} from '@openzcad/shared';
import worker from '../apps/web/worker/index';
import { exportAccountData } from '../apps/web/worker/accountExport';
import { parseAssistantProposalRequest } from '../apps/web/worker/validation';
import { withRequestCustomInstructions } from '../apps/web/worker/settings';
import {
  deviceListEntryHash,
  signDeviceListEntry,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import { d1Database, migratedDatabase } from './d1-sqlite';
import {
  nextClassicalRevocation,
  seedClassicalAccount,
  seedClassicalEntry,
  type PqAccount
} from './support/e2ee-pq';

/**
 * ADR-024 amendment 2026-11-14: an account whose library is encrypted keeps
 * only what the Worker acts on readable, and the rest sealed under its
 * account key.
 */
const USER = 'user_beta_dev';
const NOW = '2026-11-14T12:00:00.000Z';
const projectsOn = { E2EE_KEYS_ENABLED: 'true', E2EE_PROJECTS_ENABLED: 'true' };

/**
 * A sealed record's layout as the Worker sees it: version, the commitment
 * of the account key that sealed it, the sequence, then IV and ciphertext
 * it cannot read (`sealed-records.ts`).
 */
function sealedRecord(commitment: Uint8Array, sequence = 1): string {
  const bytes = new Uint8Array(1 + 32 + 4 + 12 + 16 + 8);
  bytes[0] = 1;
  bytes.set(commitment, 1);
  new DataView(bytes.buffer).setUint32(33, sequence);
  bytes.fill(0xab, 37);
  return toBase64Url(bytes);
}

/** The account's current key, as its device-list head certifies it. */
const headCommitment = (account: PqAccount) =>
  account.entries.at(-1)!.accountKeyCommitment;

let db: DatabaseSync | undefined;
let account: PqAccount;
/** A record sealed under the account's current key. */
let SEALED: string;
afterEach(() => {
  db?.close();
  db = undefined;
});

async function seed(encryptedProject: boolean) {
  db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    USER,
    `${USER}@example.com`,
    NOW
  );
  account = await seedClassicalAccount(db, USER, ['dev_a', 'dev_b']);
  SEALED = sealedRecord(headCommitment(account));
  if (encryptedProject) {
    db.prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
       VALUES ('proj_sealed', ?, '', 'e2ee-v1:x', ?, 2)`
    ).run(USER, NOW);
  }
  return d1Database(db);
}

function env(d1: D1Database, extra: Record<string, string> = {}) {
  return {
    ENVIRONMENT: 'development' as const,
    AUTH_MODE: 'development' as const,
    DB: d1,
    ...extra
  } as never;
}

function privateSettings(): AppSettings {
  const settings = structuredClone(DEFAULT_APP_SETTINGS);
  settings.appearance.theme = 'light';
  settings.general.defaultUnits = 'inch';
  settings.assistant.customInstructions = 'Prefer 0.4 mm sliding clearances.';
  settings.collaboration.enabled = false;
  settings.assistant.model = 'owner-model';
  return settings;
}

const patch = (body: unknown) =>
  new Request('https://example.com/api/settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
const get = () => new Request('https://example.com/api/settings');

function storedRow() {
  return db!
    .prepare(
      'SELECT settings_json, sealed_settings FROM user_settings WHERE user_id = ?'
    )
    .get(USER) as { settings_json: string; sealed_settings: string | null };
}

describe('the server part of account settings', () => {
  it('keeps the sharing switch and the assistant route, and nothing else', () => {
    const full = privateSettings();
    const server = accountServerSettings(full);
    expect(server.collaboration.enabled).toBe(false);
    expect(server.assistant.model).toBe('owner-model');
    expect(server.assistant.customInstructions).toBe('');
    expect(server.appearance.theme).toBe(DEFAULT_APP_SETTINGS.appearance.theme);
    expect(server.general.defaultUnits).toBe(
      DEFAULT_APP_SETTINGS.general.defaultUnits
    );
    expect(holdsOnlyAccountServerSettings(server)).toBe(true);
    expect(holdsOnlyAccountServerSettings(full)).toBe(false);
    // The Worker's copy of what it acts on wins over a sealed copy's.
    const stale = structuredClone(full);
    stale.collaboration.enabled = true;
    stale.assistant.model = 'old-model';
    const merged = withAccountServerSettings(stale, server);
    expect(merged.collaboration.enabled).toBe(false);
    expect(merged.assistant.model).toBe('owner-model');
    expect(merged.assistant.customInstructions).toBe(
      full.assistant.customInstructions
    );
    expect(merged.appearance.theme).toBe('light');
  });
});

describe('PATCH /api/settings for an encrypted library', () => {
  it('stores only the server part readable and the rest sealed', async () => {
    const d1 = await seed(true);
    const full = privateSettings();

    // A client that sends everything readable is refused, and nothing changes.
    const readable = await worker.fetch(
      patch({ expectedRevision: 0, settings: full }),
      env(d1, projectsOn)
    );
    expect(readable.status).toBe(409);
    expect(await readable.json()).toMatchObject({
      code: SETTINGS_ENCRYPTION_REQUIRED_CODE
    });
    expect(storedRow()).toBeUndefined();

    const sealed = await worker.fetch(
      patch({
        expectedRevision: 0,
        settings: accountServerSettings(full),
        sealedSettings: SEALED
      }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    const row = storedRow();
    expect(row.sealed_settings).toBe(SEALED);
    expect(row.settings_json).not.toContain('sliding clearances');
    expect(row.settings_json).not.toContain('inch');
    expect(JSON.parse(row.settings_json)).toMatchObject({
      collaboration: { enabled: false },
      assistant: { model: 'owner-model', customInstructions: '' }
    });

    const read = (await (
      await worker.fetch(get(), env(d1, projectsOn))
    ).json()) as AppSettingsResponse;
    expect(read.sealedSettings).toBe(SEALED);
    expect(read.revision).toBe(1);

    // A device with locked keys saves the server part and keeps the record.
    const server = accountServerSettings(full);
    server.collaboration.enabled = true;
    const locked = await worker.fetch(
      patch({ expectedRevision: 1, settings: server }),
      env(d1, projectsOn)
    );
    expect(locked.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(SEALED);
    expect(JSON.parse(storedRow().settings_json)).toMatchObject({
      collaboration: { enabled: true }
    });
  });

  it('keeps readable settings from before until a device can seal them', async () => {
    const d1 = await seed(true);
    // Stored readable before the library was encrypted.
    db!
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
       VALUES (?, ?, 1, ?)`
      )
      .run(USER, JSON.stringify(privateSettings()), NOW);
    // A device with locked keys cannot seal them: its write would reset
    // them to defaults for every device, so it is refused.
    const locked = await worker.fetch(
      patch({
        expectedRevision: 1,
        settings: accountServerSettings(privateSettings())
      }),
      env(d1, projectsOn)
    );
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({
      code: SETTINGS_SEAL_REQUIRED_CODE
    });
    expect(storedRow().settings_json).toContain('sliding clearances');
    // A device holding the account key seals them.
    const sealed = await worker.fetch(
      patch({
        expectedRevision: 1,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED
      }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    expect(storedRow().settings_json).not.toContain('sliding clearances');
  });

  it('refuses a client that leaves fields to the stored copy', async () => {
    const d1 = await seed(true);
    const body = {
      expectedRevision: 0,
      settings: accountServerSettings(
        DEFAULT_APP_SETTINGS
      ) as Partial<AppSettings>
    };
    // A client from before shortcut remapping sends no keymap: the stored
    // one would be carried readable.
    delete body.settings.keymap;
    const response = await worker.fetch(patch(body), env(d1, projectsOn));
    expect(response.status).toBe(409);
  });

  it('never carries a stored reference display unit into the readable copy', async () => {
    const d1 = await seed(true);
    // Stored readable, with inches, before the library was encrypted.
    const before = privateSettings();
    before.sketching.referenceDisplayUnit = 'inch';
    db!
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
       VALUES (?, ?, 1, ?)`
      )
      .run(USER, JSON.stringify(before), NOW);
    // A client from before the setting seals first and omits it.
    const older = accountServerSettings(privateSettings()) as unknown as {
      sketching: Record<string, unknown>;
    };
    delete older.sketching.referenceDisplayUnit;
    const sealed = await worker.fetch(
      patch({ expectedRevision: 1, settings: older, sealedSettings: SEALED }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(SEALED);
    const readable = JSON.parse(storedRow().settings_json) as AppSettings;
    expect(readable.sketching.referenceDisplayUnit).toBe('document');
    expect(storedRow().settings_json).not.toContain('sliding clearances');
  });

  it('refuses a malformed sealed record', async () => {
    const d1 = await seed(true);
    const response = await worker.fetch(
      patch({
        expectedRevision: 0,
        settings: accountServerSettings(DEFAULT_APP_SETTINGS),
        sealedSettings: 'not base64url!'
      }),
      env(d1, projectsOn)
    );
    expect(response.status).toBe(400);
  });
});

describe('the account key a sealed settings record names (#2618)', () => {
  const sealedPatch = (expectedRevision: number, sealedSettings: string) =>
    patch({
      expectedRevision,
      settings: accountServerSettings(privateSettings()),
      sealedSettings
    });

  it('refuses a record not sealed under the key the device list certifies now', async () => {
    const d1 = await seed(true);
    const replaced = sealedRecord(new Uint8Array(32).fill(7), 2);
    const refused = await worker.fetch(
      sealedPatch(0, replaced),
      env(d1, projectsOn)
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_ACCOUNT_KEY_CHANGED'
    });
    expect(storedRow()).toBeUndefined();
    // A malformed record is refused as before, not as a key change.
    expect(
      (
        await worker.fetch(
          sealedPatch(0, 'not base64url!'),
          env(d1, projectsOn)
        )
      ).status
    ).toBe(400);
  });

  it('refuses a write under the key a device removal replaced', async () => {
    const d1 = await seed(true);
    const before = SEALED;
    expect(
      (await worker.fetch(sealedPatch(0, before), env(d1, projectsOn))).status
    ).toBe(200);
    // dev_b is removed: the account key rotates. dev_b still holds K₁ and
    // writes a record under it at the next sequence.
    await seedClassicalEntry(
      db!,
      account,
      await nextClassicalRevocation(account, 'dev_b')
    );
    const forged = sealedRecord(
      account.entries.at(-2)!.accountKeyCommitment,
      2
    );
    const refused = await worker.fetch(
      sealedPatch(1, forged),
      env(d1, projectsOn)
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_ACCOUNT_KEY_CHANGED'
    });
    expect(storedRow().sealed_settings).toBe(before);
    // Under the new key it is stored.
    const resealed = sealedRecord(headCommitment(account), 2);
    expect(
      (await worker.fetch(sealedPatch(1, resealed), env(d1, projectsOn))).status
    ).toBe(200);
    expect(storedRow().sealed_settings).toBe(resealed);
    // A device with locked keys still saves the readable part and keeps
    // the record: no commitment to check.
    expect(
      (
        await worker.fetch(
          patch({
            expectedRevision: 2,
            settings: accountServerSettings(privateSettings())
          }),
          env(d1, projectsOn)
        )
      ).status
    ).toBe(200);
    expect(storedRow().sealed_settings).toBe(resealed);
  });

  it('fences the write itself on the device-list head', async () => {
    const d1 = await seed(true);
    // A removal lands between the Worker's check and its write.
    const entry = await nextClassicalRevocation(account, 'dev_b');
    const signed = await signDeviceListEntry(
      account.identity.privateKey,
      entry
    );
    const hash = toHex(await deviceListEntryHash(signed.entry));
    let landed = false;
    const racing: D1Database = {
      ...d1,
      prepare: (sql: string) => {
        if (!landed && /INSERT OR IGNORE INTO user_settings/.test(sql)) {
          landed = true;
          db!
            .prepare(
              `INSERT INTO e2ee_device_list_entries
                 (user_id, generation, sequence, entry, signature, entry_hash, created_at)
               VALUES (?, 1, ?, ?, ?, ?, ?)`
            )
            .run(
              USER,
              entry.sequence,
              toBase64Url(signed.entry),
              toBase64Url(signed.signature),
              hash,
              NOW
            );
        }
        return d1.prepare(sql);
      }
    };
    const refused = await worker.fetch(
      sealedPatch(0, SEALED),
      env(racing, projectsOn)
    );
    expect(landed).toBe(true);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_ACCOUNT_KEY_CHANGED'
    });
    expect(storedRow()).toBeUndefined();
  });
});

describe('PATCH /api/settings for a readable account', () => {
  it('stores everything as before and drops any sealed record', async () => {
    const d1 = await seed(false);
    const full = privateSettings();
    db!
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at, sealed_settings)
       VALUES (?, ?, 1, ?, ?)`
      )
      .run(USER, JSON.stringify(DEFAULT_APP_SETTINGS), NOW, SEALED);
    const response = await worker.fetch(
      patch({ expectedRevision: 1, settings: full }),
      env(d1, projectsOn)
    );
    expect(response.status).toBe(200);
    const row = storedRow();
    expect(row.sealed_settings).toBeNull();
    expect(row.settings_json).toContain('sliding clearances');
    const read = (await (
      await worker.fetch(get(), env(d1, projectsOn))
    ).json()) as AppSettingsResponse;
    expect(read).not.toHaveProperty('sealedSettings');
    expect(read.settings.appearance.theme).toBe('light');
  });

  it('leaves an encrypted library alone while the rollout flag is off', async () => {
    const d1 = await seed(true);
    const response = await worker.fetch(
      patch({ expectedRevision: 0, settings: privateSettings() }),
      env(d1)
    );
    expect(response.status).toBe(200);
  });
});

describe('the account export', () => {
  it('carries the sealed record as stored', async () => {
    const d1 = await seed(true);
    await worker.fetch(
      patch({
        expectedRevision: 0,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED
      }),
      env(d1, projectsOn)
    );
    const exported = await exportAccountData(
      { userId: toUserId(USER), displayName: 'Owner', mode: 'development' },
      { DB: d1 }
    );
    const rows = (exported.records as Record<string, unknown[]>).user_settings;
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ sealed_settings: SEALED });
  });
});

describe('custom instructions with each assistant request', () => {
  const body = (extra: Record<string, unknown>) => ({
    prompt: 'Make it thicker',
    digest: {
      schemaVersion: 1,
      projectId: 'proj_1',
      name: 'x',
      units: 'mm',
      version: 1,
      parameters: [],
      features: [],
      warnings: []
    },
    ...extra
  });

  it('runs with the browser copy, or the stored one from an older client', () => {
    const runtime = {
      provider: 'openrouter' as const,
      apiKey: 'personal-key',
      model: 'owner-model',
      reasoningEffort: 'off' as const,
      maxOutputTokens: 24_000,
      timeoutMs: 30_000,
      customInstructions: 'stored'
    };
    expect(
      withRequestCustomInstructions(runtime, { customInstructions: 'sent' })
        ?.customInstructions
    ).toBe('sent');
    expect(
      withRequestCustomInstructions(runtime, { customInstructions: '' })
        ?.customInstructions
    ).toBe('');
    expect(withRequestCustomInstructions(runtime, {})).toBe(runtime);
    // The deployment's key runs no user runtime at all.
    expect(
      withRequestCustomInstructions(null, { customInstructions: 'sent' })
    ).toBeUndefined();
  });

  it('accepts the browser copy and refuses an oversized one', () => {
    expect(
      parseAssistantProposalRequest(body({ customInstructions: 'Use M3.' }))
        .customInstructions
    ).toBe('Use M3.');
    expect(
      parseAssistantProposalRequest(body({ customInstructions: '' }))
        .customInstructions
    ).toBe('');
    expect(parseAssistantProposalRequest(body({}))).not.toHaveProperty(
      'customInstructions'
    );
    expect(() =>
      parseAssistantProposalRequest(
        body({ customInstructions: 'x'.repeat(4_001) })
      )
    ).toThrow(/customInstructions/);
    expect(() =>
      parseAssistantProposalRequest(body({ customInstructions: 7 }))
    ).toThrow(/customInstructions/);
  });
});

describe('adopting account settings in the app', () => {
  it('ends the sealed-settings merge wherever the page adopts an account copy', () => {
    // An adoption that skipped it would keep a merge base from a locked
    // read, so adopted account values would later count as this device's
    // edits (ADR-024 amendment 2026-11-14, #1519 review).
    const source = readFileSync(
      new URL('../apps/web/src/App.tsx', import.meta.url),
      'utf8'
    );
    const lines = source.split('\n');
    const adoptions = lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) =>
        line.includes('setAppSettings(remoteSettings.settings)')
      );
    expect(adoptions.length).toBeGreaterThanOrEqual(2);
    for (const { index } of adoptions) {
      const near = lines.slice(index, index + 6).join('\n');
      expect(near, `App.tsx:${index + 1}`).toContain('accountSettingsAdopted(');
    }
  });
});
