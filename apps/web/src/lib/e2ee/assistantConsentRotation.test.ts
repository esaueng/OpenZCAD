import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateEncryptionKeyPair } from '@openzcad/crypto';
import {
  decodeAssistantConsent,
  encodeAssistantConsent,
  fromBase64Url,
  macAssistantConsent,
  toBase64Url
} from '@openzcad/crypto';
import {
  ASSISTANT_CONSENT_COPY_VERSION,
  type E2eeAssistantConsentRecord
} from '@openzcad/shared';
import {
  ASSISTANT_CONSENT_KEY_CHANGED_CODE,
  assistantConsentContext,
  loadAssistantConsent,
  memoryConsentPins,
  resealConsentsAfterRotation,
  saveAssistantConsent,
  type AssistantConsentApi,
  type AssistantConsentContext,
  type ConsentPinStore
} from './assistantConsent';
import { E2eeApiError } from './e2eeApi';
import { lockAccount, rememberUnlockedAccount } from './unlockedKeys';

import { withLockManager } from '../../test/fakeLockManager';
vi.mock('./accountRecordSigning', () => ({
  signAccountRecordWrite: async () => ({ statement: 'test', signature: 'test' })
}));
beforeEach(() => {
  localStorage.clear();
  withLockManager();
});
/**
 * #2618: consents are MAC'd under the account key, which every device or
 * passkey removal, recovery-key replacement and the post-quantum switch
 * replace. They must stay valid across a rotation, and a consent MAC'd
 * under a replaced key at a newer sequence must still be refused: it may
 * come from a removed device, or from a K₁ recovered from a Seal 1 copy.
 */
const USER = 'user_alice';
const PROJECT = 'proj_one';
const ROUTE = 'openrouter|model|https://openrouter.ai/api/v1';
const K1 = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const K2 = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);

/** The Worker's rule: the sequence moves forward; it cannot check the MAC. */
function memoryApi(): AssistantConsentApi & {
  rows: Map<string, E2eeAssistantConsentRecord>;
  saves: number;
} {
  const api = {
    rows: new Map<string, E2eeAssistantConsentRecord>(),
    saves: 0,
    list: async () => ({ consents: [...api.rows.values()] }),
    load: async (projectId: string) => ({
      consent: api.rows.get(projectId) ?? null
    }),
    async save(
      projectId: string,
      request: { record: string; recordMac: string }
    ) {
      const decoded = decodeAssistantConsent(fromBase64Url(request.record));
      const current = api.rows.get(projectId);
      if (
        current &&
        decodeAssistantConsent(fromBase64Url(current.record))
          .consentGeneration === decoded.consentGeneration &&
        current.sequence >= decoded.sequence
      ) {
        throw new E2eeApiError(409, 'stale');
      }
      api.saves += 1;
      const row: E2eeAssistantConsentRecord = {
        projectId,
        record: request.record,
        recordMac: request.recordMac,
        allowed: decoded.allowed,
        copyVersion: decoded.copyVersion,
        route: decoded.route,
        sequence: decoded.sequence,
        updatedAt: '2026-12-04T00:00:00.000Z',
        revokedAt: decoded.allowed ? null : '2026-12-04T00:00:00.000Z'
      };
      api.rows.set(projectId, row);
      return { consent: row };
    },
    members: async () => ({ consents: [] })
  };
  return api;
}

function device(
  api: AssistantConsentApi,
  accountKey: Uint8Array,
  options: {
    pins?: ConsentPinStore;
    older?: readonly Uint8Array[];
  } = {}
): AssistantConsentContext {
  return {
    userId: USER,
    accountKey,
    api,
    pins: options.pins ?? memoryConsentPins(),
    ...(options.older
      ? {
          olderAccountKeys: async function* () {
            for (const key of options.older!) yield key.slice();
          }
        }
      : {})
  };
}

/** A record anyone holding `key` can write, straight to the Worker. */
async function forge(
  api: ReturnType<typeof memoryApi>,
  key: Uint8Array,
  sequence: number
) {
  const record = encodeAssistantConsent({
    userId: USER,
    projectId: PROJECT,
    allowed: true,
    copyVersion: ASSISTANT_CONSENT_COPY_VERSION,
    route: 'attacker|route',
    sequence
  });
  await api.save(PROJECT, {
    record: toBase64Url(record),
    recordMac: toBase64Url(await macAssistantConsent(key, record))
  });
}

describe('assistant consents across an account-key rotation', () => {
  it('asks again after rotation and authenticates a new Stop before a fresh Allow', async () => {
    const api = memoryApi();
    const pins = memoryConsentPins();
    const old = device(api, K1, { pins });
    await saveAssistantConsent(
      old,
      PROJECT,
      { allowed: true, route: ROUTE },
      0
    );
    await saveAssistantConsent(
      old,
      PROJECT,
      { allowed: true, route: ROUTE },
      0
    );
    const first = decodeAssistantConsent(
      fromBase64Url(api.rows.get(PROJECT)!.record)
    );
    expect(
      await resealConsentsAfterRotation(device(api, K2, { pins }), K1.slice())
    ).toBe(true);
    expect(api.saves).toBe(2);
    expect(
      await loadAssistantConsent(device(api, K2, { pins }), PROJECT)
    ).toMatchObject({ kind: 'refused' });
    const renewed = await saveAssistantConsent(
      device(api, K2, { pins }),
      PROJECT,
      { allowed: true, route: ROUTE },
      2
    );
    expect(renewed).toMatchObject({
      kind: 'verified',
      allowed: false,
      sequence: 1
    });
    if (renewed.kind !== 'verified') throw new Error('Expected renewed Stop');
    expect(renewed.consentGeneration).not.toBe(first.consentGeneration);
    expect(
      await saveAssistantConsent(
        device(api, K2, { pins }),
        PROJECT,
        { allowed: true, route: ROUTE },
        1
      )
    ).toMatchObject({ allowed: true, sequence: 2 });
  });

  it('never implicitly re-MACs an old-key record even when this device remembers it', async () => {
    const api = memoryApi();
    const pins = memoryConsentPins();
    await saveAssistantConsent(
      device(api, K1, { pins }),
      PROJECT,
      { allowed: false, route: '' },
      0
    );
    const row = api.rows.get(PROJECT)!;
    await pins.remember!(USER, PROJECT, row.sequence, row.record);
    expect(
      await loadAssistantConsent(
        device(api, K2, { pins, older: [K1] }),
        PROJECT
      )
    ).toMatchObject({ kind: 'refused' });
    expect(api.saves).toBe(1);
    expect(api.rows.get(PROJECT)).toEqual(row);
  });

  it('refuses newer records forged under a replaced key, including the page previous key', async () => {
    const api = memoryApi();
    const pins = memoryConsentPins();
    await saveAssistantConsent(
      device(api, K1, { pins }),
      PROJECT,
      { allowed: false, route: '' },
      0
    );
    await forge(api, K1, 2);
    for (const ctx of [
      device(api, K2, { pins, older: [K1] }),
      device(api, K2, { older: [K1] }),
      { ...device(api, K2, { pins }), previousKey: K1 }
    ]) {
      expect(await loadAssistantConsent(ctx, PROJECT)).toMatchObject({
        kind: 'refused',
        reason: 'unverified'
      });
      expect(await resealConsentsAfterRotation(ctx, K1.slice())).toBe(true);
    }
    expect(api.saves).toBe(2);
    expect(
      await saveAssistantConsent(
        device(api, K2, { pins }),
        PROJECT,
        { allowed: true, route: ROUTE },
        2
      )
    ).toMatchObject({ allowed: false, sequence: 1 });
    expect(
      await saveAssistantConsent(
        device(api, K2, { pins }),
        PROJECT,
        { allowed: true, route: ROUTE },
        1
      )
    ).toMatchObject({ allowed: true, sequence: 2 });
  });

  it('refuses a save whose context outlived a rotation, and never MACs under zeros (#2618 review)', async () => {
    const api = memoryApi();
    const userId = `${USER}_rotating`;
    const pins = memoryConsentPins();
    const { privateKey } = await generateEncryptionKeyPair(false);
    const cached = K1.slice();
    rememberUnlockedAccount(userId, {
      generation: 1,
      commitment: 'k1',
      accountKey: cached,
      encryptionPrivateKey: privateKey
    });
    try {
      const ctx = assistantConsentContext(userId, api, pins)!;
      const saved = await saveAssistantConsent(
        ctx,
        PROJECT,
        { allowed: true, route: ROUTE },
        0
      );
      expect(saved).toMatchObject({ kind: 'verified' });
      // The gate reads the consent, and the page rotates meanwhile: K₁'s
      // cached buffer is zeroed in place, K₂ takes its place.
      rememberUnlockedAccount(userId, {
        generation: 1,
        commitment: 'k2',
        accountKey: K2.slice(),
        encryptionPrivateKey: privateKey
      });
      expect(cached.every((byte) => byte === 0)).toBe(true);
      await expect(
        saveAssistantConsent(ctx, PROJECT, { allowed: false, route: '' }, 1)
      ).rejects.toMatchObject({ code: ASSISTANT_CONSENT_KEY_CHANGED_CODE });
      // Nothing was stored over the valid consent.
      expect(api.saves).toBe(1);
      // A context without a live source refuses a zeroed key too.
      await expect(
        saveAssistantConsent(
          device(api, new Uint8Array(32), { pins }),
          PROJECT,
          { allowed: false, route: '' },
          1
        )
      ).rejects.toMatchObject({ code: ASSISTANT_CONSENT_KEY_CHANGED_CODE });
      // The next action makes its context from the key the page holds now.
      expect(
        await saveAssistantConsent(
          assistantConsentContext(userId, api, pins)!,
          PROJECT,
          { allowed: false, route: '' },
          1
        )
      ).toMatchObject({ kind: 'verified', allowed: false, sequence: 1 });
    } finally {
      lockAccount(userId);
    }
  });

  it('MACs from its own copy: a key zeroed in place mid-save is not read', async () => {
    const api = memoryApi();
    const cached = K1.slice();
    const pending = saveAssistantConsent(
      device(api, cached),
      PROJECT,
      { allowed: true, route: ROUTE },
      0
    );
    // A lock or a rotation zeroes the page's cached buffer meanwhile.
    cached.fill(0);
    await pending.catch(() => undefined);
    expect(await loadAssistantConsent(device(api, K1), PROJECT)).toMatchObject({
      kind: 'verified',
      allowed: false
    });
    expect(
      await saveAssistantConsent(
        device(api, K1),
        PROJECT,
        { allowed: true, route: ROUTE },
        1
      )
    ).toMatchObject({ allowed: true, sequence: 2 });
  });
});
