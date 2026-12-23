import type { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE,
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
import { d1Database, migratedDatabase } from './d1-sqlite';
import { makeAccount, type Account } from './support/e2ee-documents';
import {
  signedSettings,
  type RecordSigner
} from './support/account-record-writes';
import {
  accountKeyCommitment,
  exportPublicKey,
  generateSigningKeyPair
} from '@openzcad/crypto';

/**
 * ADR-024 amendment 2026-11-14: an account whose library is encrypted keeps
 * only what the Worker acts on readable, and the rest sealed under its
 * account key.
 */
const USER = 'user_beta_dev';
const NOW = '2026-11-14T12:00:00.000Z';
const projectsOn = { E2EE_KEYS_ENABLED: 'true', E2EE_PROJECTS_ENABLED: 'true' };
/**
 * The account `seed` sets up: one identity whose devices `dev_laptop` and
 * `dev_phone` are certified, and `dev_laptop`, which signs every sealed
 * write (#2667 question 4).
 */
let account: Account;
let signer: RecordSigner;
let current: Uint8Array;

/** Shaped like a sealed settings record at `sequence` (header only). */
function sealedShape(
  sequence: number,
  commitment: Uint8Array = current
): string {
  const bytes = new Uint8Array(1 + 32 + 4 + 12 + 16).fill(5);
  bytes[0] = 1;
  bytes.set(commitment, 1);
  new DataView(bytes.buffer).setUint32(33, sequence);
  return Buffer.from(bytes).toString('base64url');
}
/** A first record under the account's current key. */
const SEALED = () => sealedShape(1);

let db: DatabaseSync | undefined;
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
  account = await makeAccount(USER, ['dev_laptop', 'dev_phone']);
  account.seed(db);
  current = await accountKeyCommitment(account.accountKey);
  signer = deviceSigner('dev_laptop');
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

/** A device of `account` as a signer. */
function deviceSigner(deviceId: string): RecordSigner {
  return {
    signing: account.signingPairs.get(deviceId)!,
    signingRaw: account.list.entries[0]!.entry.devices.find(
      (device) => device.deviceId === deviceId
    )!.signingKey
  };
}

const unsignedPatch = (body: unknown) =>
  new Request('https://example.com/api/settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

/**
 * A PATCH as the browser sends it: a sealed record comes with `signer`'s
 * signature over it and the revision it replaces. A record the helper
 * cannot read is sent unsigned, for the Worker to refuse.
 */
async function patch(
  body: Record<string, unknown>,
  options: { signer?: RecordSigner } = {}
): Promise<Request> {
  if (typeof body.sealedSettings !== 'string') return unsignedPatch(body);
  try {
    return unsignedPatch(
      await signedSettings(
        db!,
        USER,
        options.signer ?? signer,
        body as { sealedSettings: string; expectedRevision: number }
      )
    );
  } catch {
    return unsignedPatch(body);
  }
}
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
      await patch({ expectedRevision: 0, settings: full }),
      env(d1, projectsOn)
    );
    expect(readable.status).toBe(409);
    expect(await readable.json()).toMatchObject({
      code: SETTINGS_ENCRYPTION_REQUIRED_CODE
    });
    expect(storedRow()).toBeUndefined();

    const sealed = await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(full),
        sealedSettings: SEALED()
      }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    const row = storedRow();
    expect(row.sealed_settings).toBe(SEALED());
    expect(row.settings_json).not.toContain('sliding clearances');
    expect(row.settings_json).not.toContain('inch');
    expect(JSON.parse(row.settings_json)).toMatchObject({
      collaboration: { enabled: false },
      assistant: { model: 'owner-model', customInstructions: '' }
    });

    const read = (await (
      await worker.fetch(get(), env(d1, projectsOn))
    ).json()) as AppSettingsResponse;
    expect(read.sealedSettings).toBe(SEALED());
    expect(read.revision).toBe(1);

    // A device with locked keys saves the server part and keeps the record.
    const server = accountServerSettings(full);
    server.collaboration.enabled = true;
    const locked = await worker.fetch(
      await patch({ expectedRevision: 1, settings: server }),
      env(d1, projectsOn)
    );
    expect(locked.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(SEALED());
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
      await patch({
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
      await patch({
        expectedRevision: 1,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED()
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
    const response = await worker.fetch(await patch(body), env(d1, projectsOn));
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
      await patch({
        expectedRevision: 1,
        settings: older,
        sealedSettings: SEALED()
      }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(SEALED());
    const readable = JSON.parse(storedRow().settings_json) as AppSettings;
    expect(readable.sketching.referenceDisplayUnit).toBe('document');
    expect(storedRow().settings_json).not.toContain('sliding clearances');
  });

  it('refuses a sealed record that does not move past the stored one (audit csf_6a502f01)', async () => {
    const d1 = await seed(true);
    const server = accountServerSettings(privateSettings());
    const write = async (expectedRevision: number, sealedSettings?: string) =>
      worker.fetch(
        await patch({
          expectedRevision,
          settings: server,
          ...(sealedSettings ? { sealedSettings } : {})
        }),
        env(d1, projectsOn)
      );
    const stored = () =>
      db!
        .prepare(
          'SELECT revision, sealed_settings FROM user_settings WHERE user_id = ?'
        )
        .get(USER);
    const older = sealedShape(4);
    const newer = sealedShape(5);
    expect((await write(0, older)).status).toBe(200);
    expect((await write(1, newer)).status).toBe(200);
    // A session puts back the older record (or the same one) at the
    // current revision: refused, and the newer record stays.
    for (const replay of [older, newer]) {
      const replayed = await write(2, replay);
      expect(replayed.status).toBe(409);
      expect(stored()).toMatchObject({ revision: 2, sealed_settings: newer });
    }
    // A write that keeps the record (a locked device) still lands.
    expect((await write(2)).status).toBe(200);
    expect(stored()).toMatchObject({ revision: 3, sealed_settings: newer });
    // One past the stored sequence lands.
    const next = sealedShape(6);
    expect((await write(3, next)).status).toBe(200);
    expect(stored()).toMatchObject({ revision: 4, sealed_settings: next });
  });

  it('bounds the rise, takes only the current key’s records, and starts again after a rotation (review of audit csf_6a502f01)', async () => {
    const d1 = await seed(true);
    const server = accountServerSettings(privateSettings());
    const revision = () =>
      (
        db!
          .prepare('SELECT revision FROM user_settings WHERE user_id = ?')
          .get(USER) as { revision: number } | undefined
      )?.revision ?? 0;
    const write = async (sequence: number, commitment = current) =>
      (
        await worker.fetch(
          await patch({
            expectedRevision: revision(),
            settings: server,
            sealedSettings: sealedShape(sequence, commitment)
          }),
          env(d1, projectsOn)
        )
      ).status;
    // A first record cannot start near the top of the range.
    expect(await write(0x80000000)).toBe(409);
    expect(await write(10)).toBe(200);
    // Nor be sealed under a key the account no longer names.
    expect(await write(11, new Uint8Array(32).fill(1))).toBe(409);
    // One write moves it by at most the step.
    expect(await write(10 + 65_536 + 1)).toBe(409);
    expect(await write(10 + 65_536)).toBe(200);
    // Pushed to the top, nothing under this key can follow it...
    db!
      .prepare('UPDATE user_settings SET sealed_settings = ? WHERE user_id = ?')
      .run(sealedShape(0xffffffff, current), USER);
    expect(await write(1)).toBe(409);
    // ...until a rotation: the old key's records stay refused, and the
    // first under the new key starts the floor again.
    const rotated = await accountKeyCommitment(
      await account.revoke(db!, 'dev_phone')
    );
    expect(await write(11)).toBe(409);
    expect(await write(11, rotated)).toBe(200);
    expect(storedRow().sealed_settings).toBe(sealedShape(11, rotated));
    expect(await write(11, rotated)).toBe(409);
    expect(await write(12, rotated)).toBe(200);
  });

  it('refuses a record under a key a rotation retired between the check and the write (review of audit csf_6a502f01)', async () => {
    const d1 = await seed(true);
    // The rotation's entry, signed ahead so it can land synchronously.
    const scratch = migratedDatabase();
    scratch
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
      .run(USER, 'scratch@example.com', NOW);
    account.seed(scratch);
    await account.revoke(scratch, 'dev_phone');
    const rotation = scratch
      .prepare(
        'SELECT * FROM e2ee_device_list_entries WHERE user_id = ? AND sequence = 1'
      )
      .get(USER) as Record<string, string | number>;
    scratch.close();
    const server = accountServerSettings(privateSettings());
    const write = async (
      target: D1Database,
      expectedRevision: number,
      sequence: number
    ) =>
      worker.fetch(
        await patch({
          expectedRevision,
          settings: server,
          sealedSettings: sealedShape(sequence, current)
        }),
        env(target, projectsOn)
      );
    expect((await write(d1, 0, 10)).status).toBe(200);
    let raced = false;
    const racing = new Proxy(d1, {
      get(target, property) {
        if (property === 'prepare') {
          return (sql: string) => {
            if (
              !raced &&
              /UPDATE user_settings[\s\S]*sealed_settings =/.test(sql)
            ) {
              raced = true;
              db!
                .prepare(
                  `INSERT INTO e2ee_device_list_entries
                     (user_id, generation, sequence, entry, signature, entry_hash, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  rotation.user_id!,
                  rotation.generation!,
                  rotation.sequence!,
                  rotation.entry!,
                  rotation.signature!,
                  rotation.entry_hash!,
                  rotation.created_at!
                );
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      }
    });
    expect((await write(racing, 1, 11)).status).toBe(409);
    expect(raced).toBe(true);
    expect(storedRow().sealed_settings).toBe(sealedShape(10, current));
  });

  it('refuses a malformed sealed record', async () => {
    const d1 = await seed(true);
    const response = await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(DEFAULT_APP_SETTINGS),
        sealedSettings: 'not base64url!'
      }),
      env(d1, projectsOn)
    );
    expect(response.status).toBe(400);
    // Base64url, but no sealed record header.
    const unsealed = await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(DEFAULT_APP_SETTINGS),
        sealedSettings: 'c2VhbGVkLXNldHRpbmdz'
      }),
      env(d1, projectsOn)
    );
    expect(unsealed.status).toBe(400);
    expect(storedRow()).toBeUndefined();
  });
});

describe('signed sealed settings writes (#2667 question 4)', () => {
  const server = () => accountServerSettings(privateSettings());
  const stored = () =>
    db!
      .prepare(
        'SELECT revision, sealed_settings FROM user_settings WHERE user_id = ?'
      )
      .get(USER) as { revision: number; sealed_settings: string } | undefined;
  const send = async (request: Request, d1: D1Database) => {
    const response = await worker.fetch(request, env(d1, projectsOn));
    return {
      status: response.status,
      code: ((await response.json()) as { code?: string }).code
    };
  };

  it('refuses an unsigned sealed record as a browser from before sends it, storing nothing of the request', async () => {
    const d1 = await seed(true);
    const signed = await send(
      await patch({
        expectedRevision: 0,
        settings: server(),
        sealedSettings: sealedShape(1)
      }),
      d1
    );
    expect(signed.status).toBe(200);
    const before = storedRow();
    // Owner decision on #2701 (option A): refused, not partly saved. Its
    // readable part does not save either, so the stored record, its
    // sequence and the revision stay, and the browser keeps its edit
    // pending until it reloads or updates.
    const changed = server();
    changed.collaboration.enabled = !changed.collaboration.enabled;
    expect(
      await send(
        unsignedPatch({
          expectedRevision: 1,
          settings: changed,
          sealedSettings: sealedShape(2)
        }),
        d1
      )
    ).toEqual({ status: 400, code: ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE });
    expect(storedRow()).toEqual(before);
    expect(stored()).toMatchObject({
      revision: 1,
      sealed_settings: sealedShape(1)
    });
    // Signed by a certified device, the same write lands.
    expect(
      (
        await send(
          await patch({
            expectedRevision: 1,
            settings: changed,
            sealedSettings: sealedShape(2)
          }),
          d1
        )
      ).status
    ).toBe(200);
    expect(stored()).toMatchObject({
      revision: 2,
      sealed_settings: sealedShape(2)
    });
  });

  it('refuses an unsigned record over readable settings no device has sealed, as before for a readable-only save', async () => {
    const d1 = await seed(true);
    // Stored readable before the library was encrypted, never sealed: a
    // readable-only save would reset them for every device.
    db!
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
         VALUES (?, ?, 4, ?)`
      )
      .run(USER, JSON.stringify(privateSettings()), NOW);
    const before = storedRow();
    expect(
      await send(
        unsignedPatch({
          expectedRevision: 4,
          settings: server(),
          sealedSettings: sealedShape(1)
        }),
        d1
      )
    ).toEqual({ status: 400, code: ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE });
    // A readable-only save keeps main's answer: seal them first.
    expect(
      await send(unsignedPatch({ expectedRevision: 4, settings: server() }), d1)
    ).toEqual({ status: 409, code: SETTINGS_SEAL_REQUIRED_CODE });
    expect(storedRow()).toEqual(before);
    expect(stored()!.revision).toBe(4);
  });

  it('never lets a session alone store a forged record, at the top of the range or anywhere', async () => {
    const d1 = await seed(true);
    expect(
      (
        await send(
          await patch({
            expectedRevision: 0,
            settings: server(),
            sealedSettings: sealedShape(10)
          }),
          d1
        )
      ).status
    ).toBe(200);
    // Under the old rule each of these landed: one step up, as far as the
    // bound allowed, repeated until the record reached the top.
    for (const sequence of [11, 10 + 65_536, 0xffffffff]) {
      expect(
        await send(
          unsignedPatch({
            expectedRevision: 1,
            settings: server(),
            sealedSettings: sealedShape(sequence)
          }),
          d1
        )
      ).toEqual({ status: 400, code: ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE });
      expect(stored()).toMatchObject({
        revision: 1,
        sealed_settings: sealedShape(10)
      });
    }
  });

  it('refuses a signature over another record, revision or device, or one that does not verify', async () => {
    const d1 = await seed(true);
    const body = {
      expectedRevision: 0,
      settings: server(),
      sealedSettings: SEALED()
    };
    const invalid = { status: 400, code: 'E2EE_SIGNATURE_INVALID' };
    // Signed for another record: the signature does not move to this one.
    const other = await signedSettings(db!, USER, signer, {
      ...body,
      sealedSettings: sealedShape(2)
    });
    expect(
      await send(
        unsignedPatch({ ...body, recordSignature: other.recordSignature }),
        d1
      )
    ).toEqual(invalid);
    // Signed for another revision.
    const later = await signedSettings(db!, USER, signer, {
      ...body,
      expectedRevision: 5
    });
    expect(
      await send(
        unsignedPatch({ ...body, recordSignature: later.recordSignature }),
        d1
      )
    ).toEqual(invalid);
    // Altered after signing.
    const good = await signedSettings(db!, USER, signer, body);
    const signature = Buffer.from(good.recordSignature.signature, 'base64url');
    signature[signature.length - 1]! ^= 1;
    expect(
      await send(
        unsignedPatch({
          ...good,
          recordSignature: {
            ...good.recordSignature,
            signature: signature.toString('base64url')
          }
        }),
        d1
      )
    ).toEqual(invalid);
    // Naming the phone, signed with the laptop's key.
    const misnamed = await signedSettings(
      db!,
      USER,
      {
        signing: account.signingPairs.get('dev_laptop')!,
        signingRaw: deviceSigner('dev_phone').signingRaw
      },
      body
    );
    expect(await send(unsignedPatch(misnamed), d1)).toEqual(invalid);
    // Not a statement at all.
    expect(
      (
        await send(
          unsignedPatch({
            ...body,
            recordSignature: { statement: 'AAAA', signature: 'AAAA' }
          }),
          d1
        )
      ).status
    ).toBe(400);
    expect(stored()).toBeUndefined();
  });

  it('refuses a device the newest device list does not certify, or no longer does', async () => {
    const d1 = await seed(true);
    const body = {
      expectedRevision: 0,
      settings: server(),
      sealedSettings: SEALED()
    };
    const outsiderPair = await generateSigningKeyPair(false);
    const outsider: RecordSigner = {
      signing: outsiderPair,
      signingRaw: await exportPublicKey(outsiderPair.publicKey)
    };
    expect(await send(await patch(body, { signer: outsider }), d1)).toEqual({
      status: 403,
      code: 'E2EE_DEVICE_NOT_CERTIFIED'
    });
    // The phone, removed: its signature no longer counts, whichever key
    // the record is sealed under.
    const phone = deviceSigner('dev_phone');
    const rotated = await accountKeyCommitment(
      await account.revoke(db!, 'dev_phone')
    );
    for (const commitment of [rotated, current]) {
      expect(
        await send(
          await patch(
            { ...body, sealedSettings: sealedShape(1, commitment) },
            { signer: phone }
          ),
          d1
        )
      ).toEqual({ status: 403, code: 'E2EE_DEVICE_NOT_CERTIFIED' });
    }
    expect(stored()).toBeUndefined();
    // The laptop, still certified, writes under the new key.
    expect(
      (
        await send(
          await patch({ ...body, sealedSettings: sealedShape(1, rotated) }),
          d1
        )
      ).status
    ).toBe(200);
  });
});

describe('PATCH /api/settings for a readable account', () => {
  it('stores everything as before, over a sealed record a device says it opened', async () => {
    const d1 = await seed(false);
    const full = privateSettings();
    db!
      .prepare(
        `INSERT INTO user_settings (user_id, settings_json, revision, updated_at, sealed_settings)
       VALUES (?, ?, 1, ?, ?)`
      )
      .run(USER, JSON.stringify(DEFAULT_APP_SETTINGS), NOW, SEALED());
    const response = await worker.fetch(
      await patch({
        expectedRevision: 1,
        settings: full,
        replacesSealedSettings: true
      }),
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

  /** Settings sealed while the account had an encrypted project, now gone. */
  async function leftEncryption() {
    const d1 = await seed(true);
    const sealed = await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED()
      }),
      env(d1, projectsOn)
    );
    expect(sealed.status).toBe(200);
    db!.prepare("DELETE FROM projects WHERE id = 'proj_sealed'").run();
    return d1;
  }

  it('keeps the sealed record when the write does not say it replaces it', async () => {
    const d1 = await leftEncryption();
    const before = storedRow();
    // A browser with locked keys, or a tab from before
    // `replacesSealedSettings`, has only its own private settings.
    const own = structuredClone(DEFAULT_APP_SETTINGS);
    own.general.defaultUnits = 'cm';
    const refused = await worker.fetch(
      await patch({ expectedRevision: 1, settings: own }),
      env(d1, projectsOn)
    );
    expect(refused.status).toBe(409);
    // The code every client since the 2026-11-14 amendment answers with the
    // readable part alone, or a new record.
    expect(await refused.json()).toMatchObject({
      code: SETTINGS_ENCRYPTION_REQUIRED_CODE
    });
    expect(storedRow()).toEqual(before);

    const server = accountServerSettings(privateSettings());
    server.collaboration.enabled = true;
    const locked = await worker.fetch(
      await patch({ expectedRevision: 1, settings: server }),
      env(d1, projectsOn)
    );
    expect(locked.status).toBe(200);
    expect(await locked.json()).toMatchObject({
      revision: 2,
      sealedSettings: SEALED(),
      settings: { collaboration: { enabled: true } }
    });
    expect(storedRow().sealed_settings).toBe(SEALED());
  });

  it('stores a record sealed again after the account stopped encrypting', async () => {
    // As a device does to carry its settings over a key rotation.
    const d1 = await leftEncryption();
    const resealed = await worker.fetch(
      await patch({
        expectedRevision: 1,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: sealedShape(2)
      }),
      env(d1, projectsOn)
    );
    expect(resealed.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(sealedShape(2));
  });

  it('never drops the record of an encrypted library, whatever the write says', async () => {
    const d1 = await seed(true);
    await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED()
      }),
      env(d1, projectsOn)
    );
    const readable = await worker.fetch(
      await patch({
        expectedRevision: 1,
        settings: privateSettings(),
        replacesSealedSettings: true
      }),
      env(d1, projectsOn)
    );
    expect(readable.status).toBe(409);
    const server = await worker.fetch(
      await patch({
        expectedRevision: 1,
        settings: accountServerSettings(privateSettings()),
        replacesSealedSettings: true
      }),
      env(d1, projectsOn)
    );
    expect(server.status).toBe(200);
    expect(storedRow().sealed_settings).toBe(SEALED());
    expect(storedRow().settings_json).not.toContain('sliding clearances');
  });

  /** Runs `change` right before the settings write reaches the database. */
  function beforeSettingsWrite(d1: D1Database, change: () => void) {
    let raced = false;
    const racing = new Proxy(d1, {
      get(target, property) {
        if (property === 'prepare') {
          return (sql: string) => {
            if (!raced && /(UPDATE|INTO) user_settings/.test(sql)) {
              raced = true;
              change();
            }
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      }
    });
    return { racing, raced: () => raced };
  }

  it.each([
    ['the first save', 0, false],
    ['a later save', 1, false],
    ['a save that replaces the sealed record', 1, true]
  ] as const)(
    'stores nothing readable when encryption is turned on before the write: %s',
    async (_, expectedRevision, replacesSealedSettings) => {
      const optIn = () =>
        db!
          .prepare(
            `INSERT INTO e2ee_project_preferences
               (user_id, encrypt_new_projects, record, record_mac, sequence, updated_at)
             VALUES (?, 1, 'record', ?, 1, ?)`
          )
          .run(USER, 'm'.repeat(43), NOW);
      const encryptProject = () =>
        db!
          .prepare(
            `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
             VALUES ('proj_new', ?, '', 'e2ee-v1:x', ?, 2)`
          )
          .run(USER, NOW);
      for (const encrypt of [optIn, encryptProject]) {
        const d1 = await seed(false);
        if (expectedRevision === 1) {
          db!
            .prepare(
              `INSERT INTO user_settings
                 (user_id, settings_json, revision, updated_at, sealed_settings)
               VALUES (?, ?, 1, ?, ?)`
            )
            .run(
              USER,
              JSON.stringify(accountServerSettings(privateSettings())),
              NOW,
              replacesSealedSettings ? SEALED() : null
            );
        }
        const before = storedRow();
        const { racing, raced } = beforeSettingsWrite(d1, encrypt);
        const response = await worker.fetch(
          await patch({
            expectedRevision,
            settings: privateSettings(),
            replacesSealedSettings
          }),
          env(racing, projectsOn)
        );
        expect(raced()).toBe(true);
        expect(response.status).toBe(409);
        expect(storedRow()).toEqual(before);
        db!.close();
      }
      db = undefined;
    }
  );

  it('replaces a record its device never opened only while the library is encrypted', async () => {
    const d1 = await seed(true);
    const write = async (
      target: D1Database,
      expectedRevision: number,
      sequence: number,
      extra: Record<string, unknown> = {},
      flags: Record<string, string> = projectsOn
    ) =>
      (
        await worker.fetch(
          await patch({
            expectedRevision,
            settings: accountServerSettings(privateSettings()),
            sealedSettings: sealedShape(sequence),
            ...extra
          }),
          env(target, flags)
        )
      ).status;
    const unopened = { replacesSealedSettings: false };
    expect(await write(d1, 0, 1)).toBe(200);
    expect(await write(d1, 1, 2, unopened)).toBe(200);
    expect(storedRow().sealed_settings).toBe(sealedShape(2));
    // Encryption ends between the check and the write.
    const { racing, raced } = beforeSettingsWrite(d1, () =>
      db!.prepare("DELETE FROM projects WHERE id = 'proj_sealed'").run()
    );
    expect(await write(racing, 2, 3, unopened)).toBe(409);
    expect(raced()).toBe(true);
    // Or before the request, or by the rollout flag.
    expect(await write(d1, 2, 3, unopened)).toBe(409);
    expect(await write(d1, 2, 3, unopened, {})).toBe(409);
    expect(storedRow().sealed_settings).toBe(sealedShape(2));
    // An account that encrypts by default needs no opt-in or project.
    expect(
      await write(d1, 2, 3, unopened, {
        ...projectsOn,
        E2EE_MIGRATION_ENABLED: 'true',
        E2EE_DEFAULT_ON: 'true'
      })
    ).toBe(200);
    // A device that opened it, or one from before the field, still reseals.
    expect(await write(d1, 3, 4)).toBe(200);
    expect(storedRow().sealed_settings).toBe(sealedShape(4));
  });

  it('leaves an encrypted library alone while the rollout flag is off', async () => {
    const d1 = await seed(true);
    const response = await worker.fetch(
      await patch({ expectedRevision: 0, settings: privateSettings() }),
      env(d1)
    );
    expect(response.status).toBe(200);
  });
});

describe('the account export', () => {
  it('carries the sealed record as stored', async () => {
    const d1 = await seed(true);
    await worker.fetch(
      await patch({
        expectedRevision: 0,
        settings: accountServerSettings(privateSettings()),
        sealedSettings: SEALED()
      }),
      env(d1, projectsOn)
    );
    const exportedResponse = await exportAccountData(
      { userId: toUserId(USER), displayName: 'Owner', mode: 'development' },
      { DB: d1 }
    );
    const exported = (await exportedResponse.json()) as {
      records: Record<string, unknown[]>;
    };
    const rows = exported.records.user_settings;
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ sealed_settings: SEALED() });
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
  it('takes every account copy through the merge that keeps this device’s edits', () => {
    // Startup, sign-in and the refresh behind opening Settings. One that set
    // the page itself, or left it alone, would let the next save put back
    // what another device changed (ADR-024 amendment 2026-12-22), and would
    // keep a merge base from a locked read (#1519 review).
    const source = readFileSync(
      new URL('../apps/web/src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(source).not.toContain('setAppSettings(remoteSettings.settings)');
    expect(
      source.match(/takeAccountSettings\(activeSession\.userId/g)
    ).toHaveLength(3);
  });
});
