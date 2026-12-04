import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkSeal2Delivery } from '../apps/web/worker/e2eePqAccountKeys';
import {
  concatBytes,
  fromHex,
  toBase64Url
} from '../packages/crypto/src/bytes';
import { mlKem768 } from '../packages/crypto/src/ml-kem';
import { sha256 } from '../packages/crypto/src/primitives';
import { openSealedKeyV2, sealKeyV2With } from '../packages/crypto/src/seal-v2';
import {
  TEST_EPHEMERAL_JWK,
  TEST_RECIPIENT_JWK,
  importFixedPair,
  patternBytes,
  queuedRandom
} from '../packages/crypto/src/test-support';
import {
  encodeWrapContext,
  openSealedKey,
  sealKeyWith,
  type SealV2Context
} from '../packages/crypto/src/wrap';

const fixture = new URL(
  '../apps/desktop/device-keys/src/seal2_vectors.txt',
  import.meta.url
);
function readVectors() {
  return Object.fromEntries(
    readFileSync(fixture, 'utf8')
      .replace(/^#.*$/gm, '')
      .trim()
      .split(/\n{2,}/)
      .map((entry) => {
        const [name, ...hex] = entry.split('\n');
        return [
          name!.slice(0, -1),
          fromHex(hex.map((line) => line.trim()).join(''))
        ];
      })
  );
}

const account = {
  purpose: 'account-key',
  userId: 'usr_1',
  method: 'device',
  unlockId: 'dev_1'
} as const;
const identity = {
  purpose: 'identity-pq-key',
  userId: 'usr_1',
  method: 'recovery-key',
  unlockId: 'rk_1'
} as const;
const cases = [
  { name: 'account_key', context: account, plaintext: patternBytes(32, 0x30) },
  {
    name: 'identity_pq_key',
    context: identity,
    plaintext: patternBytes(32, 0x90)
  }
] as const;

const seed = patternBytes(64, 0x80);
const randomness = patternBytes(32, 0xe0);
const iv = patternBytes(12, 0xd0);
const kemStart = 1 + 65;
const ivStart = kemStart + 1088;
const payloadStart = ivStart + 12;
const truncationLengths = [
  0,
  1,
  kemStart,
  ivStart,
  payloadStart,
  payloadStart + 32,
  payloadStart + 32 + 15
];

const subtle = crypto.subtle;
const utf8 = (value: string) => new TextEncoder().encode(value);

async function keys() {
  const recipient = await importFixedPair(TEST_RECIPIENT_JWK, 'ECDH');
  const ephemeral = await importFixedPair(TEST_EPHEMERAL_JWK, 'ECDH');
  const { publicKey: mlKemPublicKey } = await mlKem768.keygen(seed);
  return {
    recipient,
    ephemeral,
    opener: {
      ecdhPrivateKey: recipient.privateKey,
      ecdhPublicKey: recipient.publicKey,
      mlKemSeed: seed,
      mlKemPublicKey
    },
    mlKemPublicKey
  };
}

type Keys = Awaited<ReturnType<typeof keys>>;

// Derive the published intermediate values directly with WebCrypto and ML-KEM.
async function derivation(
  { recipient, ephemeral }: Keys,
  record: Uint8Array<ArrayBuffer>,
  context: SealV2Context,
  mlKemPublicKeyHash: Uint8Array
) {
  const ephemeralRaw = new Uint8Array(
    await subtle.exportKey('raw', ephemeral.publicKey)
  );
  const recipientRaw = new Uint8Array(
    await subtle.exportKey('raw', recipient.publicKey)
  );
  const kemCiphertext = record.subarray(kemStart, ivStart);
  const ecdhSecret = new Uint8Array(
    await subtle.deriveBits(
      { name: 'ECDH', public: ephemeral.publicKey },
      recipient.privateKey,
      256
    )
  );
  const mlKemSecret = await mlKem768.decapsulate(kemCiphertext, seed);
  const input = await subtle.importKey(
    'raw',
    concatBytes(ecdhSecret, mlKemSecret),
    'HKDF',
    false,
    ['deriveBits']
  );
  const kek = new Uint8Array(
    await subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: concatBytes(
          ephemeralRaw,
          recipientRaw,
          mlKemPublicKeyHash,
          kemCiphertext
        ),
        info: utf8(`OpenZCAD E2EE v2 seal ${context.purpose}`)
      },
      input,
      256
    )
  );
  const encodedContext = encodeWrapContext(context);
  const gcm = {
    name: 'AES-GCM',
    iv: record.subarray(ivStart, payloadStart),
    additionalData: concatBytes(record.subarray(0, ivStart), encodedContext)
  };
  return {
    ephemeralRaw,
    recipientRaw,
    ecdhSecret,
    mlKemSecret,
    kek,
    encodedContext,
    gcm
  };
}

async function seal(
  { recipient, ephemeral, mlKemPublicKey }: Keys,
  plaintext: Uint8Array,
  context: SealV2Context,
  encapsulationRandomness = randomness
) {
  return sealKeyV2With(
    { ecdhPublicKey: recipient.publicKey, mlKemPublicKey },
    plaintext,
    context,
    ephemeral,
    queuedRandom(encapsulationRandomness, iv)
  );
}

async function generatedVectors() {
  const fixed = await keys();
  const publicKeyHash = await sha256(fixed.mlKemPublicKey);
  const accountRecord = await seal(fixed, cases[0].plaintext, account);
  const identityRecord = await seal(fixed, cases[1].plaintext, identity);
  const a = await derivation(fixed, accountRecord, account, publicKeyHash);
  const i = await derivation(fixed, identityRecord, identity, publicKeyHash);
  const wrongHash = await sha256(
    (await mlKem768.keygen(patternBytes(64, 0x40))).publicKey
  );
  const bad = await derivation(fixed, accountRecord, account, wrongHash);
  const wrongKey = await subtle.importKey('raw', bad.kek, 'AES-GCM', false, [
    'encrypt'
  ]);
  const swapped = await seal(
    fixed,
    cases[0].plaintext,
    account,
    patternBytes(32, 0x60)
  );
  return {
    recipient_ecdh_private_key: Uint8Array.from(
      Buffer.from(TEST_RECIPIENT_JWK.d, 'base64url')
    ),
    recipient_ecdh_public_key: a.recipientRaw,
    ephemeral_ecdh_private_key: Uint8Array.from(
      Buffer.from(TEST_EPHEMERAL_JWK.d, 'base64url')
    ),
    ephemeral_ecdh_public_key: a.ephemeralRaw,
    ml_kem_seed: seed,
    ml_kem_public_key_hash: publicKeyHash,
    ml_kem_randomness: randomness,
    iv,
    ecdh_shared_secret: a.ecdhSecret,
    ml_kem_shared_secret: a.mlKemSecret,
    account_key_context: a.encodedContext,
    account_key_plaintext: cases[0].plaintext,
    account_key_kek: a.kek,
    account_key_record: accountRecord,
    identity_pq_key_context: i.encodedContext,
    identity_pq_key_plaintext: cases[1].plaintext,
    identity_pq_key_kek: i.kek,
    identity_pq_key_record: identityRecord,
    swapped_ml_kem_ciphertext: swapped.subarray(kemStart, ivStart),
    wrong_recipient_hash_payload: new Uint8Array(
      await subtle.encrypt(bad.gcm, wrongKey, cases[0].plaintext)
    ),
    seal1_account_key_record: await sealKeyWith(
      fixed.recipient.publicKey,
      cases[0].plaintext,
      account,
      fixed.ephemeral,
      queuedRandom(iv)
    ),
    truncation_lengths: Uint8Array.from(
      truncationLengths.flatMap((n) => [n >> 8, n & 0xff])
    )
  };
}

describe('shared Seal 2 vectors', () => {
  it('reproduces records and intermediates byte for byte', async () => {
    const generated = await generatedVectors();
    expect(readVectors()).toEqual(generated);
  });

  it.each(cases)(
    'opens the $name record with the public API and raw WebCrypto',
    async ({ name, context, plaintext }) => {
      const vectors = readVectors();
      const fixed = await keys();
      const record = vectors[`${name}_record`]!;
      const raw = await derivation(
        fixed,
        record,
        context,
        vectors.ml_kem_public_key_hash!
      );
      expect(raw.ecdhSecret).toEqual(vectors.ecdh_shared_secret);
      expect(raw.mlKemSecret).toEqual(vectors.ml_kem_shared_secret);
      const kek = await subtle.importKey('raw', raw.kek, 'AES-GCM', false, [
        'decrypt'
      ]);
      expect(
        new Uint8Array(
          await subtle.decrypt(raw.gcm, kek, record.subarray(payloadStart))
        )
      ).toEqual(plaintext);
      expect(await openSealedKeyV2(fixed.opener, record, context)).toEqual(
        plaintext
      );
    }
  );

  it('rejects a swapped ML-KEM ciphertext and a payload sealed with the wrong recipient hash', async () => {
    const v = readVectors();
    const { opener } = await keys();
    const swapped = v.account_key_record!.slice();
    swapped.set(v.swapped_ml_kem_ciphertext!, kemStart);
    const wrongHash = v.account_key_record!.slice();
    wrongHash.set(v.wrong_recipient_hash_payload!, payloadStart);
    for (const record of [swapped, wrongHash]) {
      await expect(
        openSealedKeyV2(opener, record, account)
      ).rejects.toMatchObject({
        code: 'authentication-failed'
      });
    }
  });

  it('rejects Seal 1 delivery at the PQ floor', async () => {
    const v = readVectors();
    const { recipient } = await keys();
    const seal1 = v.seal1_account_key_record!;
    expect(await openSealedKey(recipient, seal1, account)).toEqual(
      cases[0].plaintext
    );
    expect(() =>
      checkSeal2Delivery(
        account.purpose,
        toBase64Url(v.account_key_record!),
        'wrapped'
      )
    ).not.toThrow();
    expect(() =>
      checkSeal2Delivery(account.purpose, toBase64Url(seal1), 'wrapped')
    ).toThrow(
      expect.objectContaining({ status: 409, code: 'E2EE_PQ_SEAL_REQUIRED' })
    );
  });

  it('rejects truncation at every recorded field boundary', async () => {
    const v = readVectors();
    const { opener } = await keys();
    const lengths = Buffer.from(v.truncation_lengths!);
    for (let offset = 0; offset < lengths.length; offset += 2) {
      const length = lengths.readUInt16BE(offset);
      for (const { name, context } of cases) {
        await expect(
          openSealedKeyV2(
            opener,
            v[`${name}_record`]!.subarray(0, length),
            context
          ),
          `${name} at ${length} bytes`
        ).rejects.toMatchObject({ code: 'malformed' });
      }
    }
  });
});
