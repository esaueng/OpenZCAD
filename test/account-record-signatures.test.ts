/**
 * #2667 question 4: the Worker stores the "Encrypt new projects" record
 * and the sealed settings record only with the signature of a device the
 * account's newest device list certifies, version 1 before the account's
 * post-quantum floor and hybrid after it. A session alone can no longer
 * store a forged record, a maximum-sequence one included.
 */
import { describe, expect, it } from 'vitest';
import {
  encodeProjectPreferences,
  fromBase64Url,
  toBase64Url
} from '@openzcad/crypto';
import {
  ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE,
  DEFAULT_APP_SETTINGS,
  accountServerSettings
} from '@openzcad/shared';
import { pqAccountKeyState } from '../apps/web/worker/e2eePqAccountKeys';
import { PQ_FLOOR_HYBRID_REQUIRED_CODE } from '../apps/web/worker/e2eePqKeys';
import { newServer, type Server } from './support/e2ee-documents';
import {
  announcementBody,
  appendPq,
  contactsChain,
  floorFor,
  nextClassicalRevocation,
  nextPqEntry,
  pqDevice,
  seedClassicalAccount,
  seedClassicalEntry,
  type PqAccount
} from './support/e2ee-pq';
import {
  headCommitment,
  signRecordWrite,
  signedPreference,
  type RecordSigner
} from './support/account-record-writes';

const USER = 'user_signed_records';
const PREFERENCES = '/api/e2ee/project-preferences';

async function setUp(devices: readonly string[] = ['dev_a', 'dev_b']) {
  const srv = newServer([], undefined, {
    E2EE_PQ_SWITCH_ENABLED: 'true',
    E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
  });
  const account = await seedClassicalAccount(srv.db, USER, devices);
  return { srv, account };
}

/** Switches the account; devices in `pending` have no post-quantum keys. */
async function recordFloor(
  srv: Server,
  account: PqAccount,
  pending: readonly string[] = []
): Promise<void> {
  for (const id of account.devices.keys()) {
    if (pending.includes(id)) continue;
    const announced = await srv.call('POST', '/api/e2ee/pq-key-announcements', {
      user: USER,
      body: await announcementBody(account, id)
    });
    expect(announced.status, await announced.clone().text()).toBe(201);
  }
  const floor = await appendPq(
    srv,
    account,
    await nextPqEntry(account, {
      floor: await floorFor(contactsChain()),
      pending
    })
  );
  expect(floor.status, await floor.clone().text()).toBe(200);
}

async function preference(srv: Server, sequence: number, on = true) {
  const state = await pqAccountKeyState(srv.env.DB as D1Database, USER);
  const named =
    state?.keySequence !== null && state?.keySequence !== undefined
      ? { generation: state.generation, keySequence: state.keySequence }
      : null;
  return {
    record: toBase64Url(
      encodeProjectPreferences({
        userId: USER,
        encryptNewProjects: on,
        sequence,
        ...(named ? { accountKey: named } : {})
      })
    ),
    recordMac: 'A'.repeat(43)
  };
}

const put = async (srv: Server, body: unknown) => {
  const response = await srv.call('PUT', PREFERENCES, { user: USER, body });
  return {
    status: response.status,
    code: ((await response.json()) as { code?: string }).code
  };
};

const storedSequence = (srv: Server) =>
  (
    srv.db
      .prepare(
        'SELECT sequence FROM e2ee_project_preferences WHERE user_id = ?'
      )
      .get(USER) as { sequence: number } | undefined
  )?.sequence ?? null;

/**
 * Signed `body` for the preference write, `hybrid` or not, for the account
 * key `commitment` (the one the newest entry of `srv` names by default).
 */
async function signedAs(
  signer: RecordSigner,
  body: { record: string; recordMac: string },
  hybrid: boolean,
  commitment?: Uint8Array,
  srv?: Server
) {
  return {
    ...body,
    recordSignature: await signRecordWrite(
      signer,
      {
        userId: USER,
        record: 'project-preferences',
        content: fromBase64Url(body.record),
        mac: fromBase64Url(body.recordMac),
        expectedRevision: 0,
        accountKeyCommitment: commitment ?? headCommitment(srv!.db, USER)
      },
      hybrid
    )
  };
}

describe('signed preference writes before the post-quantum floor', () => {
  it('refuses a record without a signature, as a browser from before sends it', async () => {
    const { srv, account } = await setUp();
    expect(await put(srv, await preference(srv, 0xffffffff))).toEqual({
      status: 400,
      code: ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE
    });
    expect(storedSequence(srv)).toBeNull();
    // Signed by a certified device, it lands.
    expect(
      (
        await put(
          srv,
          await signedPreference(
            srv.db,
            USER,
            account.devices.get('dev_a')!,
            await preference(srv, 1)
          )
        )
      ).status
    ).toBe(200);
    expect(storedSequence(srv)).toBe(1);
    // And a session alone still cannot push it to the top.
    expect((await put(srv, await preference(srv, 0xffffffff))).status).toBe(
      400
    );
    expect(storedSequence(srv)).toBe(1);
  });

  it('binds the record and its MAC, and refuses a signature that does not verify', async () => {
    const { srv, account } = await setUp();
    const dev = account.devices.get('dev_a')!;
    const signed = await signedAs(
      dev,
      await preference(srv, 1),
      false,
      undefined,
      srv
    );
    const invalid = { status: 400, code: 'E2EE_SIGNATURE_INVALID' };
    // The MAC swapped: a reader could no longer verify the record.
    expect(await put(srv, { ...signed, recordMac: 'B'.repeat(43) })).toEqual(
      invalid
    );
    // Another record under the same signature.
    expect(
      await put(srv, {
        ...(await preference(srv, 2)),
        recordSignature: signed.recordSignature
      })
    ).toEqual(invalid);
    // A hybrid signature before the floor.
    expect(
      (
        await put(
          srv,
          await signedAs(dev, await preference(srv, 1), true, undefined, srv)
        )
      ).status
    ).toBe(400);
    expect(storedSequence(srv)).toBeNull();
  });

  it('refuses a device outside the list, and one the list has since removed', async () => {
    const { srv, account } = await setUp();
    const outsider = await pqDevice('dev_outsider');
    expect(
      await put(
        srv,
        await signedAs(
          outsider,
          await preference(srv, 1),
          false,
          undefined,
          srv
        )
      )
    ).toEqual({ status: 403, code: 'E2EE_DEVICE_NOT_CERTIFIED' });
    const removed = account.devices.get('dev_b')!;
    await seedClassicalEntry(
      srv.db,
      account,
      await nextClassicalRevocation(account, 'dev_b')
    );
    expect(
      await put(
        srv,
        await signedAs(removed, await preference(srv, 1), false, undefined, srv)
      )
    ).toEqual({ status: 403, code: 'E2EE_DEVICE_NOT_CERTIFIED' });
    expect(storedSequence(srv)).toBeNull();
    expect(
      (
        await put(
          srv,
          await signedAs(
            account.devices.get('dev_a')!,
            await preference(srv, 1),
            false,
            undefined,
            srv
          )
        )
      ).status
    ).toBe(200);
  });
});

describe('a write signed before an account-key rotation (review of #2701)', () => {
  it('is refused after it, though its signer is still certified', async () => {
    const { srv, account } = await setUp();
    const dev = account.devices.get('dev_a')!;
    // Signed under K₁, the record MAC'd under it, sent late.
    const before = await signedAs(
      dev,
      await preference(srv, 1),
      false,
      undefined,
      srv
    );
    // Removing dev_b rotates the account key; dev_a stays certified.
    await seedClassicalEntry(
      srv.db,
      account,
      await nextClassicalRevocation(account, 'dev_b')
    );
    expect(await put(srv, before)).toEqual({
      status: 409,
      code: 'E2EE_PQ_PREFERENCE_KEY_STALE'
    });
    expect(storedSequence(srv)).toBeNull();
    // Signed for the key the list now names, it lands.
    expect(
      (
        await put(
          srv,
          await signedAs(dev, await preference(srv, 1), false, undefined, srv)
        )
      ).status
    ).toBe(200);
  });

  it('is never admitted for a key the list does not name', async () => {
    const { srv, account } = await setUp();
    const stale = await signedAs(
      account.devices.get('dev_a')!,
      await preference(srv, 1),
      false,
      new Uint8Array(32).fill(7)
    );
    expect(await put(srv, stale)).toEqual({
      status: 409,
      code: 'E2EE_PQ_PREFERENCE_KEY_STALE'
    });
    expect(storedSequence(srv)).toBeNull();
  });
});

describe('signed writes after the post-quantum floor', () => {
  it('takes only a hybrid signature by a device with certified post-quantum keys', async () => {
    const { srv, account } = await setUp();
    await recordFloor(srv, account, ['dev_b']);
    const dev = account.devices.get('dev_a')!;
    const body = await preference(srv, 1);
    // A version 1 signature, as a classical-era signer would make.
    expect(
      await put(srv, await signedAs(dev, body, false, undefined, srv))
    ).toEqual({
      status: 400,
      code: PQ_FLOOR_HYBRID_REQUIRED_CODE
    });
    // The ML-DSA half by another key.
    const stranger = await pqDevice('dev_stranger');
    expect(
      await put(
        srv,
        await signedAs(
          { ...dev, mlDsa: stranger.mlDsa },
          body,
          true,
          undefined,
          srv
        )
      )
    ).toEqual({ status: 400, code: 'E2EE_SIGNATURE_INVALID' });
    // A device the switch left pending signs nothing new.
    expect(
      await put(
        srv,
        await signedAs(
          account.devices.get('dev_b')!,
          body,
          true,
          undefined,
          srv
        )
      )
    ).toEqual({ status: 403, code: 'E2EE_DEVICE_NOT_CERTIFIED' });
    expect(storedSequence(srv)).toBeNull();
    expect(
      (await put(srv, await signedAs(dev, body, true, undefined, srv))).status
    ).toBe(200);
    expect(storedSequence(srv)).toBe(1);
  });

  it('applies the same rule to a sealed settings write', async () => {
    const { srv, account } = await setUp(['dev_a']);
    await recordFloor(srv, account);
    const dev = account.devices.get('dev_a')!;
    // Opted in, so the library is encrypted and its settings are sealed.
    expect(
      (
        await put(
          srv,
          await signedAs(dev, await preference(srv, 1), true, undefined, srv)
        )
      ).status
    ).toBe(200);
    const bytes = new Uint8Array(1 + 32 + 4 + 12 + 16).fill(5);
    bytes[0] = 1;
    bytes.set(account.entries.at(-1)!.accountKeyCommitment, 1);
    new DataView(bytes.buffer).setUint32(33, 1);
    const sealedSettings = toBase64Url(bytes);
    const revision = () =>
      (
        srv.db
          .prepare('SELECT revision FROM user_settings WHERE user_id = ?')
          .get(USER) as { revision: number } | undefined
      )?.revision ?? 0;
    const patch = async (hybrid: boolean | null) => {
      const expectedRevision = revision();
      const response = await srv.call('PATCH', '/api/settings', {
        user: USER,
        body: {
          expectedRevision,
          settings: accountServerSettings(DEFAULT_APP_SETTINGS),
          sealedSettings,
          ...(hybrid === null
            ? {}
            : {
                recordSignature: await signRecordWrite(
                  dev,
                  {
                    userId: USER,
                    record: 'settings',
                    content: bytes,
                    expectedRevision,
                    accountKeyCommitment: headCommitment(srv.db, USER)
                  },
                  hybrid
                )
              })
        }
      });
      return {
        status: response.status,
        code: ((await response.json()) as { code?: string }).code
      };
    };
    // Unsigned, only the readable part saves (an older browser's save).
    expect((await patch(null)).status).toBe(200);
    const sealedNow = () =>
      (
        srv.db
          .prepare(
            'SELECT sealed_settings FROM user_settings WHERE user_id = ?'
          )
          .get(USER) as { sealed_settings: string | null }
      ).sealed_settings;
    expect(sealedNow()).toBeNull();
    expect(await patch(false)).toEqual({
      status: 400,
      code: PQ_FLOOR_HYBRID_REQUIRED_CODE
    });
    expect((await patch(true)).status).toBe(200);
  });
});
