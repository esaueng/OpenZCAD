import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AppAttestError,
  appAttestClientDataHash,
  parseCertificate,
  verifyAppAssertion,
  verifyAppAttestation,
  verifyCertificateSignature
} from '../apps/web/worker/appAttest';
import type * as RootModule from '../apps/web/worker/appAttestRoot';
import {
  appAttestService,
  base64,
  DEVELOPMENT_AAGUID,
  sha256,
  type AppAttestDevice,
  type AppAttestService
} from './support/app-attest-fixture';

// The production verifier runs unchanged against a test root standing in
// for Apple's pinned one.
const pki = vi.hoisted(() => ({ root: new Uint8Array() }));
vi.mock('../apps/web/worker/appAttestRoot', () => ({
  appleAppAttestRootCertificate: () => pki.root.slice()
}));

const APP_ID = 'ABCDE12345.app.esau.openzcad.ios';
const NOW = Date.parse('2026-12-01T00:00:00Z') / 1000;

let service: AppAttestService;
let device: AppAttestDevice;

beforeAll(async () => {
  service = await appAttestService();
  pki.root = service.root;
  device = await service.device(APP_ID);
});

async function attest(
  overrides: Parameters<AppAttestDevice['attest']>[1] = {},
  input: Partial<Parameters<typeof verifyAppAttestation>[0]> = {}
) {
  const clientDataHash = await appAttestClientDataHash('challenge-1');
  return verifyAppAttestation({
    attestation: await device.attest(clientDataHash, overrides),
    keyId: device.keyIdBytes,
    clientDataHash,
    appId: APP_ID,
    allowDevelopment: false,
    now: NOW,
    ...input
  });
}

describe('Apple App Attestation Root CA (pinned)', () => {
  it('is the published root and verifies under its own key', async () => {
    const { appleAppAttestRootCertificate } = await vi.importActual<
      typeof RootModule
    >('../apps/web/worker/appAttestRoot');
    const der = appleAppAttestRootCertificate();
    expect(
      Array.from(await sha256(der), (byte) =>
        byte.toString(16).padStart(2, '0')
      ).join('')
    ).toBe('1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932');
    const root = parseCertificate(der);
    expect(root.curve).toBe('1.3.132.0.34');
    expect(root.notAfter).toBe(Date.parse('2045-03-15T00:00:00Z') / 1000);
    // A real P-384, ecdsa-with-SHA384 signature through the same code path
    // that checks Apple's intermediate.
    await expect(
      verifyCertificateSignature(root, root, NOW)
    ).resolves.toBeUndefined();
  });
});

describe('App Attest key attestation', () => {
  it('accepts a genuine attestation and returns the attested key', async () => {
    const key = await attest();
    expect(key.environment).toBe('production');
    const imported = await crypto.subtle.importKey(
      'spki',
      key.publicKeySpki as Uint8Array<ArrayBuffer>,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', imported));
    expect(base64(await sha256(raw))).toBe(device.keyId);
  });

  it('rejects an attestation for another App ID (team or bundle)', async () => {
    await expect(
      attest({ appId: 'ZZZZZ99999.app.esau.openzcad.ios' })
    ).rejects.toThrow('attestation is for another app');
    await expect(
      attest({ appId: 'ABCDE12345.com.lookalike.openzcad' })
    ).rejects.toThrow('attestation is for another app');
  });

  it('rejects other client data, key ids, counters and environments', async () => {
    await expect(
      attest({}, { clientDataHash: await appAttestClientDataHash('other') })
    ).rejects.toThrow('nonce does not match');
    await expect(attest({ nonce: new Uint8Array(32) })).rejects.toThrow(
      'nonce does not match'
    );
    await expect(
      attest({}, { keyId: new Uint8Array(32).fill(7) })
    ).rejects.toThrow('key identifier does not match');
    await expect(attest({ counter: 1 })).rejects.toThrow(
      'attestation counter is not zero'
    );
    await expect(attest({ aaguid: DEVELOPMENT_AAGUID })).rejects.toThrow(
      'attestation environment is not accepted'
    );
    await expect(
      attest({ aaguid: DEVELOPMENT_AAGUID }, { allowDevelopment: true })
    ).resolves.toMatchObject({ environment: 'development' });
  });

  it('rejects a chain that does not end at the pinned root', async () => {
    const stranger = await appAttestService();
    const foreign = await stranger.device(APP_ID);
    const clientDataHash = await appAttestClientDataHash('challenge-1');
    await expect(
      verifyAppAttestation({
        attestation: await foreign.attest(clientDataHash),
        keyId: foreign.keyIdBytes,
        clientDataHash,
        appId: APP_ID,
        allowDevelopment: false,
        now: NOW
      })
    ).rejects.toThrow(AppAttestError);
    // Our intermediate cannot be swapped for theirs, nor left out.
    await expect(
      attest({ chain: [service.intermediate, stranger.intermediate] })
    ).rejects.toThrow(AppAttestError);
    await expect(attest({ chain: [service.intermediate] })).rejects.toThrow(
      'certificate chain must hold two certificates'
    );
    // Outside the certificates' validity.
    await expect(
      attest({}, { now: Date.parse('2050-01-01T00:00:00Z') / 1000 })
    ).rejects.toThrow('validity');
  });
});

describe('App Attest assertion', () => {
  async function assertion(
    clientData: string,
    overrides: Parameters<AppAttestDevice['assert']>[1] = {}
  ) {
    return device.assert(await appAttestClientDataHash(clientData), overrides);
  }

  it('accepts a signed assertion with a rising counter only', async () => {
    const { publicKeySpki } = await attest();
    const verify = async (
      bytes: Uint8Array,
      clientData: string,
      previousCounter: number,
      appId = APP_ID
    ) =>
      verifyAppAssertion({
        assertion: bytes,
        publicKeySpki,
        clientDataHash: await appAttestClientDataHash(clientData),
        appId,
        previousCounter
      });
    const first = await assertion('start-1');
    await expect(verify(first, 'start-1', 0)).resolves.toEqual({
      counter: device.counter
    });
    // Replaying it once the counter moved on.
    await expect(verify(first, 'start-1', device.counter)).rejects.toThrow(
      'counter did not increase'
    );
    // Over other client data.
    await expect(
      verify(await assertion('start-2'), 'start-3', 0)
    ).rejects.toThrow('signature is invalid');
    // Signed for another App ID by the same key.
    await expect(
      verify(
        await assertion('start-4', {
          appId: 'ZZZZZ99999.app.esau.openzcad.ios'
        }),
        'start-4',
        0
      )
    ).rejects.toThrow('assertion is for another app');
    // Verified for another App ID than the one it signed.
    await expect(
      verify(
        await assertion('start-5'),
        'start-5',
        0,
        'ABCDE12345.com.lookalike.openzcad'
      )
    ).rejects.toThrow('assertion is for another app');
    // By a key that was never attested.
    const other = await service.device(APP_ID);
    await expect(
      verify(
        await other.assert(await appAttestClientDataHash('start-6')),
        'start-6',
        0
      )
    ).rejects.toThrow('signature is invalid');
  });

  it('rejects malformed CBOR', async () => {
    const { publicKeySpki } = await attest();
    for (const bytes of [
      new Uint8Array(),
      new Uint8Array([0xa1]),
      new Uint8Array([0x5f, 0xff]),
      new Uint8Array([0xa0, 0x00])
    ]) {
      await expect(
        verifyAppAssertion({
          assertion: bytes,
          publicKeySpki,
          clientDataHash: new Uint8Array(32),
          appId: APP_ID,
          previousCounter: 0
        })
      ).rejects.toThrow(AppAttestError);
    }
  });
});
