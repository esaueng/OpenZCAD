import { describe, expect, it } from 'vitest';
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
  loadAssistantConsent,
  memoryConsentPins,
  resealConsentsAfterRotation,
  saveAssistantConsent,
  type AssistantConsentApi,
  type AssistantConsentContext,
  type ConsentPinStore
} from './assistantConsent';
import { E2eeApiError } from './e2eeApi';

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
      if (current && current.sequence >= decoded.sequence) {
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
  it('stays valid: the rotating page MACs each consent again under the new key', async () => {
    const api = memoryApi();
    const pins = memoryConsentPins();
    await saveAssistantConsent(
      device(api, K1, { pins }),
      PROJECT,
      { allowed: true, route: ROUTE },
      0
    );
    // A removal (or the post-quantum switch) replaces K₁ with K₂ on this
    // page, which still holds K₁ a moment.
    await resealConsentsAfterRotation(device(api, K2, { pins }), K1.slice());
    expect(api.rows.get(PROJECT)?.sequence).toBe(2);
    // Every device, even one that never saw K₁'s record, verifies it.
    const fresh = await loadAssistantConsent(device(api, K2), PROJECT);
    expect(fresh).toMatchObject({
      kind: 'verified',
      allowed: true,
      route: ROUTE,
      sequence: 2
    });
  });

  it('lets a device that missed the reseal use the record it last verified, and MACs it again', async () => {
    const api = memoryApi();
    const laptop = memoryConsentPins();
    await saveAssistantConsent(
      device(api, K1, { pins: laptop }),
      PROJECT,
      { allowed: true, route: ROUTE },
      0
    );
    // The rotation's reseal never ran; the laptop now holds K₂.
    const state = await loadAssistantConsent(
      device(api, K2, { pins: laptop, older: [K1] }),
      PROJECT
    );
    expect(state).toMatchObject({ kind: 'verified', allowed: true });
    expect(api.rows.get(PROJECT)?.sequence).toBe(2);
    expect(await loadAssistantConsent(device(api, K2), PROJECT)).toMatchObject({
      kind: 'verified',
      sequence: 2
    });
  });

  it('refuses a consent MAC’d under a replaced key at a newer sequence', async () => {
    const api = memoryApi();
    const laptop = memoryConsentPins();
    await saveAssistantConsent(
      device(api, K1, { pins: laptop }),
      PROJECT,
      { allowed: false, route: '' },
      0
    );
    // A removed device still holding K₁ allows the project for its own
    // route at the next sequence.
    await forge(api, K1, 2);
    for (const ctx of [
      device(api, K2, { pins: laptop, older: [K1] }),
      device(api, K2, { older: [K1] })
    ]) {
      expect(await loadAssistantConsent(ctx, PROJECT)).toMatchObject({
        kind: 'refused',
        reason: 'unverified'
      });
    }
    // Nothing was MAC'd again on its behalf.
    expect(api.saves).toBe(2);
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
      allowed: true
    });
  });
});
