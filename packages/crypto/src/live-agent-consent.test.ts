import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_CONSENT_MAC_INFO,
  decodeAssistantConsent,
  encodeAssistantConsent,
  macAssistantConsent,
  openAssistantConsent
} from './assistant-consent';
import {
  LIVE_AGENT_CONSENT_MAC_INFO,
  decodeLiveAgentConsent,
  encodeLiveAgentConsent,
  macLiveAgentConsent,
  openLiveAgentConsent
} from './live-agent-consent';
import { toHex } from './bytes';
import { isE2eeError } from './errors';
import { patternBytes } from './test-support';

const ACCOUNT_KEY = patternBytes(32);
const RECORD =
  '{"v":1,"kind":"live-agent-consent","userId":"user_alice","projectId":"proj_bracket","allowed":true,"copyVersion":1,"route":"local-agent|v1","sequence":2}';
/**
 * Fixed vector, derived with raw WebCrypto outside this module:
 * HKDF-SHA-256(account key 00..1f, empty salt, info "OpenZCAD E2EE v1 live
 * agent consent mac") as an HMAC-SHA-256 key over the record bytes above.
 * A change here is a storage-format change.
 */
const MAC_HEX =
  '5961fec6672d1c3ff83e8c6d38f8b56a09cba4b406d45ca6be9b56a30beb166f';

const consent = {
  userId: 'user_alice',
  projectId: 'proj_bracket',
  allowed: true,
  copyVersion: 1,
  route: 'local-agent|v1',
  sequence: 2
};

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error
  );
}

describe('live agent consent records (L21 B5)', () => {
  it('encodes canonically and matches the fixed vector', async () => {
    const encoded = encodeLiveAgentConsent(consent);
    expect(new TextDecoder().decode(encoded)).toBe(RECORD);
    expect(toHex(await macLiveAgentConsent(ACCOUNT_KEY, encoded))).toBe(
      MAC_HEX
    );
    await expect(
      openLiveAgentConsent(
        ACCOUNT_KEY,
        encoded,
        await macLiveAgentConsent(ACCOUNT_KEY, encoded)
      )
    ).resolves.toEqual(consent);
  });

  it('has a MAC label of its own', () => {
    expect(LIVE_AGENT_CONSENT_MAC_INFO).toBe(
      'OpenZCAD E2EE v1 live agent consent mac'
    );
    expect(LIVE_AGENT_CONSENT_MAC_INFO).not.toBe(ASSISTANT_CONSENT_MAC_INFO);
  });

  it('never opens as an assistant consent, nor an assistant one as this', async () => {
    const agent = encodeLiveAgentConsent(consent);
    const agentMac = await macLiveAgentConsent(ACCOUNT_KEY, agent);
    const assistant = encodeAssistantConsent(consent);
    const assistantMac = await macAssistantConsent(ACCOUNT_KEY, assistant);

    // The kind field refuses the other kind's bytes outright.
    expect(() => decodeAssistantConsent(agent)).toThrow(
      /Not an assistant consent record/
    );
    expect(() => decodeLiveAgentConsent(assistant)).toThrow(
      /Not a live agent consent record/
    );
    for (const caught of [
      await refusal(openAssistantConsent(ACCOUNT_KEY, agent, agentMac)),
      await refusal(openLiveAgentConsent(ACCOUNT_KEY, assistant, assistantMac))
    ]) {
      expect(isE2eeError(caught) && caught.code).toBe('context-mismatch');
    }

    // The label refuses a MAC from the other kind over these exact bytes:
    // the same key, but not the same MAC key.
    const crossMac = new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        await crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new Uint8Array(),
            info: new TextEncoder().encode(ASSISTANT_CONSENT_MAC_INFO)
          },
          await crypto.subtle.importKey('raw', ACCOUNT_KEY, 'HKDF', false, [
            'deriveKey'
          ]),
          { name: 'HMAC', hash: 'SHA-256', length: 256 },
          false,
          ['sign']
        ),
        agent
      )
    );
    const caught = await refusal(
      openLiveAgentConsent(ACCOUNT_KEY, agent, crossMac)
    );
    expect(isE2eeError(caught) && caught.code).toBe('authentication-failed');
  });

  it('refuses another key, altered bytes and a zeroed key', async () => {
    const encoded = encodeLiveAgentConsent(consent);
    const mac = await macLiveAgentConsent(ACCOUNT_KEY, encoded);
    const wrong = await refusal(
      openLiveAgentConsent(patternBytes(32, 1), encoded, mac)
    );
    expect(isE2eeError(wrong) && wrong.code).toBe('authentication-failed');
    const altered = encodeLiveAgentConsent({ ...consent, sequence: 3 });
    const tampered = await refusal(
      openLiveAgentConsent(ACCOUNT_KEY, altered, mac)
    );
    expect(isE2eeError(tampered) && tampered.code).toBe(
      'authentication-failed'
    );
    await expect(
      macLiveAgentConsent(new Uint8Array(32), encoded)
    ).rejects.toThrow(/needs an account key/);
  });
});
