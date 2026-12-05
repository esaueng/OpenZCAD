/**
 * Seeded fuzzing of every parser that reads bytes the server hands back:
 * both envelope classes (structure and decryption, one-shot and
 * incremental), wrapped and sealed keys (Seal 1 and the hybrid Seal 2),
 * version signatures, hybrid statement signatures, version log
 * records, device-list entries (version 4 and switched lists included),
 * post-quantum key records, PQ key announcements, version 2 identity
 * transitions and version 3 approval grants, revocation cutoffs, contacts entries,
 * share delegations, share-authority statements, link grants and
 * tombstones, the live agent channel's handshake messages and frames, and
 * the document (versions 1 and 2),
 * project-info and key-archive bodies. Whatever
 * the input, each call either succeeds or throws an `E2eeError`; never a
 * TypeError, RangeError or a DOMException leaking out of WebCrypto.
 */
import { describe, expect, it } from 'vitest';
import { concatBytes, copyBytes, equalBytes, type Bytes } from './bytes';
import {
  EnvelopeKey,
  createContentBlobReader,
  decryptContentBlob,
  decryptProjectEnvelope,
  encryptContentBlob,
  encryptProjectEnvelope,
  parseEnvelope
} from './envelope';
import {
  deviceListEntryHash,
  nextDeviceListEntry,
  signDeviceListEntry,
  signRevocationCutoffs,
  signStatement,
  statementValid,
  verifyDeviceList,
  verifyRevocationCutoffs
} from './devices';
import {
  nextContactsEntry,
  signContactsEntry,
  verifyContactsList
} from './contacts';
import { E2eeError } from './errors';
import {
  decodeProjectInvitation,
  invitationEmailHash,
  signProjectInvitation,
  verifyProjectInvitation
} from './invitations';
import { publicKeyHash } from './codes';
import {
  decodeShareAuthority,
  decodeShareDelegation,
  decodeShareLinkGrant,
  decodeShareLinkTombstone,
  shareKeyHash,
  signShareAuthority,
  signShareDelegation,
  signShareLinkGrant,
  signShareLinkTombstone,
  verifyShareAuthority,
  verifyShareDelegation,
  verifyShareLinkSet
} from './share-links';
import {
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair
} from './keys';
import { signProjectEnvelope, verifyProjectEnvelopeSignature } from './signing';
import {
  TEST_EPHEMERAL_JWK,
  TEST_RECIPIENT_JWK,
  importFixedPair,
  patternBytes,
  queuedRandom,
  seededRandom
} from './test-support';
import {
  decodeEncryptedDocumentBody,
  decodeKeyArchiveBody,
  decodeMeasurementsBody,
  decodeProjectInfoBody,
  decodeViewStateBody,
  encodeEncryptedDocumentBody,
  encodeKeyArchiveBody,
  encodeMeasurementsBody,
  encodeProjectInfoBody,
  encodeViewStateBody
} from './bodies';
import {
  decodeVersionLogRecord,
  encodeVersionLogRecord,
  verifyVersionLog,
  versionLogRecord
} from './version-log';
import { signHybrid, verifyHybrid } from './hybrid-signature';
import {
  contactsFloorOf,
  signContactsEntryHybrid,
  verifyContactsListHybrid
} from './contacts-hybrid';
import { unwrapUnlockTargetKeyV2, wrapUnlockTargetKeyV2 } from './pq-account';
import {
  decodeHybridDeviceApprovalGrant,
  decodeHybridIdentityTransition,
  decodePqDeviceListEntry,
  decodePqKeyAnnouncement,
  encodeHybridDeviceApprovalGrant,
  encodeHybridIdentityTransition,
  encodePqKeyAnnouncement,
  encodePqPublicKeyRecord,
  pqPublicKeyHash,
  signPqDeviceListEntry,
  verifyPqDeviceList,
  verifyPqPublicKeyRecord,
  type PqDeviceListEntry
} from './devices-pq';
import { generateMlDsa65KeyPair } from './ml-dsa';
import { generateMlKem768KeyPair } from './ml-kem';
import {
  AgentChannelError,
  acceptAgentChannelTabWith,
  parseAgentChannelFragment,
  startAgentChannelShimWith,
  type AgentChannelPairing
} from './agent-channel';
import { openSealedKeyV2, sealKeyV2 } from './seal-v2';
import {
  openSealedKey,
  sealKey,
  unwrapKey,
  wrapKey,
  type SealContext,
  type WrapContext
} from './wrap';

const WRAP_CONTEXT: WrapContext = {
  purpose: 'version-key',
  projectId: 'p',
  keyEpoch: 0,
  kind: 'document',
  versionId: '1'
};
const SEAL_CONTEXT: SealContext = {
  purpose: 'project-key',
  userId: 'u1',
  projectId: 'p',
  keyEpoch: 0
};

type Mutator = (input: Bytes, next: () => number) => Bytes;

const int = (next: () => number, below: number) => Math.floor(next() * below);

const MUTATORS: Mutator[] = [
  // Flip one bit.
  (input, next) => {
    const out = new Uint8Array(input);
    if (out.length) out[int(next, out.length)]! ^= 1 << int(next, 8);
    return out;
  },
  // Overwrite a byte with an extreme value.
  (input, next) => {
    const out = new Uint8Array(input);
    if (out.length) {
      out[int(next, out.length)] = [0x00, 0x01, 0x02, 0x7f, 0x80, 0xff][
        int(next, 6)
      ]!;
    }
    return out;
  },
  // Truncate anywhere.
  (input, next) => input.slice(0, int(next, input.length + 1)),
  // Insert random bytes.
  (input, next) => {
    const at = int(next, input.length + 1);
    const noise = Uint8Array.from({ length: 1 + int(next, 40) }, () =>
      int(next, 256)
    );
    return concatBytes(input.subarray(0, at), noise, input.subarray(at));
  },
  // Delete a range.
  (input, next) => {
    const at = int(next, input.length + 1);
    return concatBytes(
      input.subarray(0, at),
      input.subarray(at + 1 + int(next, 30))
    );
  },
  // Duplicate a range in place.
  (input, next) => {
    const at = int(next, input.length + 1);
    const span = input.subarray(at, at + 1 + int(next, 100));
    return concatBytes(input.subarray(0, at), span, input.subarray(at));
  },
  // Overwrite a 32-bit length-sized field with a large value.
  (input, next) => {
    const out = new Uint8Array(input);
    if (out.length >= 4) {
      const at = int(next, out.length - 3);
      new DataView(out.buffer).setUint32(
        at,
        [0xffffffff, 0x7fffffff, 0x00100001][int(next, 3)]!
      );
    }
    return out;
  },
  // Pure random bytes, sometimes with a valid magic and version.
  (_input, next) => {
    const noise = Uint8Array.from({ length: int(next, 300) }, () =>
      int(next, 256)
    );
    if (noise.length >= 4 && next() < 0.5) noise.set([0x4f, 0x5a, 0x45, 0x01]);
    return noise;
  }
];

async function onlyTypedErrors(task: () => unknown): Promise<string> {
  try {
    await task();
    return 'ok';
  } catch (error) {
    if (error instanceof E2eeError) return error.code;
    throw new Error(`Untyped error escaped: ${String(error)}`, {
      cause: error
    });
  }
}

function mutate(seed: number, input: Bytes): Bytes {
  const next = seededRandom(seed);
  let out = input;
  for (let rounds = 1 + int(next, 3); rounds > 0; rounds -= 1) {
    out = MUTATORS[int(next, MUTATORS.length)]!(out, next);
  }
  return out;
}

describe('parser fuzzing', () => {
  it('envelope parsing and decryption only throw E2eeError', async () => {
    const versionKey = EnvelopeKey.generate();
    const versionKeyBytes = versionKey.bytes;
    const project = await encryptProjectEnvelope(
      versionKey,
      {
        kind: 'document',
        projectId: 'p',
        documentVersion: 1,
        previousVersionHash: patternBytes(32),
        epochBindingHash: patternBytes(32, 1),
        schemaVersion: 1,
        keyEpoch: 0,
        blobIds: ['a', 'b'],
        chunkSize: 64
      },
      patternBytes(500)
    );
    const blob = await encryptContentBlob(
      EnvelopeKey.generate(),
      'mesh-payload',
      patternBytes(300),
      { compression: 'none', chunkSize: 64 }
    );
    const outcomes = new Map<string, number>();
    const record = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    for (let seed = 1; seed <= 1500; seed += 1) {
      const isProject = seed % 2 === 0;
      const input = mutate(seed, isProject ? project : blob.envelope);
      record(await onlyTypedErrors(() => parseEnvelope(input)));
      record(
        await onlyTypedErrors(() =>
          isProject
            ? decryptProjectEnvelope(versionKeyBytes, input, {
                maxPlaintextBytes: 1 << 20
              })
            : decryptContentBlob(blob.reference, input)
        )
      );
      record(
        await onlyTypedErrors(async () => {
          const reader = createContentBlobReader(blob.reference);
          for (let at = 0; at < input.length; at += 37) {
            await reader.push(input.subarray(at, at + 37));
          }
          await reader.finish();
        })
      );
    }
    // The corpus reaches the interesting refusals, not just one of them.
    for (const code of [
      'malformed',
      'authentication-failed',
      'unsupported-version'
    ]) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });

  it('version log records and bodies only throw E2eeError', async () => {
    const author = await generateSigningKeyPair();
    const envelope = await encryptProjectEnvelope(
      EnvelopeKey.generate(),
      {
        kind: 'document',
        projectId: 'p',
        documentVersion: 2,
        previousVersionHash: patternBytes(32),
        epochBindingHash: patternBytes(32, 1),
        schemaVersion: 1,
        keyEpoch: 1,
        blobIds: ['b1']
      },
      patternBytes(30)
    );
    const record = encodeVersionLogRecord(
      await versionLogRecord(
        envelope,
        await signProjectEnvelope(author.privateKey, envelope)
      )
    );
    const reference = (
      await encryptContentBlob(
        EnvelopeKey.generate(),
        'import-source',
        patternBytes(10)
      )
    ).reference;
    const blobHeader = {
      kind: 'document' as const,
      keyEpoch: 1,
      blobIds: [reference.blobId]
    };
    const documentBody = encodeEncryptedDocumentBody(
      {
        document: { nodes: { a: { x: [1, 2, { y: 'z' }] } } },
        blobs: [reference],
        revisionVersionHashes: new Map([['r1', patternBytes(32)]])
      },
      blobHeader
    );
    const thumbnail = (
      await encryptContentBlob(
        EnvelopeKey.generate(),
        'thumbnail',
        patternBytes(5)
      )
    ).reference;
    const infoHeader = {
      kind: 'project-info' as const,
      keyEpoch: 1,
      blobIds: [thumbnail.blobId]
    };
    const infoBody = encodeProjectInfoBody(
      { name: 'Part', thumbnail, exports: [] },
      infoHeader
    );
    const archiveHeader = {
      kind: 'key-archive' as const,
      keyEpoch: 2,
      blobIds: []
    };
    const archiveBody = encodeKeyArchiveBody(
      {
        previousKeys: [{ keyEpoch: 0, key: patternBytes(32) }],
        dedupeSecret: patternBytes(32, 1),
        epochRecord: patternBytes(40, 2),
        epochAuthenticator: patternBytes(32, 3)
      },
      archiveHeader
    );
    const recordHeader = (kind: 'measurements' | 'view-state') => ({
      kind,
      keyEpoch: 0,
      blobIds: []
    });
    const measurementsBody = encodeMeasurementsBody(
      { record: { projectId: 'p', measurements: [{ id: 'm', value: 1.5 }] } },
      recordHeader('measurements')
    );
    const viewStateBody = encodeViewStateBody(
      {
        session: { projectId: 'p', state: { camera: { position: [1, 2, 3] } } }
      },
      recordHeader('view-state')
    );
    const outcomes = new Map<string, number>();
    const count = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    for (let seed = 1; seed <= 600; seed += 1) {
      count(
        await onlyTypedErrors(async () => {
          const decoded = decodeVersionLogRecord(mutate(seed, record));
          await verifyVersionLog([decoded], {
            resolveSigningKey: () => author.publicKey
          });
        })
      );
      count(
        await onlyTypedErrors(() =>
          decodeEncryptedDocumentBody(mutate(seed, documentBody), blobHeader)
        )
      );
      count(
        await onlyTypedErrors(() =>
          decodeProjectInfoBody(mutate(seed, infoBody), infoHeader)
        )
      );
      count(
        await onlyTypedErrors(() =>
          decodeKeyArchiveBody(mutate(seed, archiveBody), archiveHeader)
        )
      );
      count(
        await onlyTypedErrors(() =>
          decodeMeasurementsBody(
            mutate(seed, measurementsBody),
            recordHeader('measurements')
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          decodeViewStateBody(
            mutate(seed, viewStateBody),
            recordHeader('view-state')
          )
        )
      );
    }
    for (const code of ['malformed', 'authentication-failed']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });

  it('device list entries and revocation cutoffs only throw E2eeError', async () => {
    const identity = await generateSigningKeyPair(false);
    const identityRaw = await exportPublicKey(identity.publicKey);
    const raw = async (algorithm: 'ECDH' | 'ECDSA') =>
      exportPublicKey(
        (algorithm === 'ECDH'
          ? await generateEncryptionKeyPair()
          : await generateSigningKeyPair()
        ).publicKey
      );
    const listed = async (deviceId: string) => ({
      deviceId,
      label: deviceId,
      signingKey: await raw('ECDSA'),
      unlockKey: await raw('ECDH'),
      addedAt: 1
    });
    const genesis = await signDeviceListEntry(identity.privateKey, {
      userId: 'u1',
      sequence: 0,
      previousEntryHash: null,
      issuedAt: 1,
      previousIdentityKeyHash: null,
      encryptionKey: await raw('ECDH'),
      accountKeyCommitment: patternBytes(32),
      devices: [await listed('d1'), await listed('d2')],
      unlockTargets: [
        {
          kind: 'recovery-key',
          targetId: 'rk',
          publicKey: await raw('ECDH'),
          addedAt: 1
        }
      ],
      revoked: []
    });
    const list = await verifyDeviceList(identityRaw, [genesis]);
    const removal = await signDeviceListEntry(
      identity.privateKey,
      nextDeviceListEntry(list, {
        issuedAt: 2,
        removeDeviceIds: ['d2'],
        replacedBy: 'd1',
        encryptionKey: await raw('ECDH'),
        accountKeyCommitment: patternBytes(32, 1)
      })
    );
    expect(removal.entry[3]).toBe(2);
    const revoked = await verifyDeviceList(identityRaw, [genesis, removal]);
    const cutoffs = await signRevocationCutoffs(identity.privateKey, {
      userId: 'u1',
      generation: 1,
      entrySequence: 1,
      entryHash: revoked.headHash,
      issuedAt: 3,
      cutoffs: [
        { projectId: 'p1', cutoffEpoch: 2 },
        { projectId: 'p2', cutoffEpoch: 5 }
      ]
    });
    const outcomes = new Map<string, number>();
    const count = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    for (let seed = 1; seed <= 400; seed += 1) {
      count(
        await onlyTypedErrors(() =>
          verifyDeviceList(identityRaw, [
            genesis,
            {
              entry: mutate(seed, new Uint8Array(removal.entry)),
              signature: removal.signature
            }
          ])
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyRevocationCutoffs(
            {
              statement: mutate(seed, new Uint8Array(cutoffs.statement)),
              signature: cutoffs.signature
            },
            revoked,
            { generation: 1 }
          )
        )
      );
    }
    for (const code of ['malformed', 'authentication-failed']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });

  it('contacts entries only throw E2eeError', async () => {
    const identity = await generateSigningKeyPair(false);
    const identityRaw = await exportPublicKey(identity.publicKey);
    const verify = await signContactsEntry(
      identity.privateKey,
      nextContactsEntry(null, 'u1', {
        issuedAt: 1,
        action: 'verify',
        contactUserId: 'u2',
        identityKeyHash: patternBytes(32, 1),
        deviceListHead: { sequence: 3, entryHash: patternBytes(32, 2) }
      })
    );
    const list = await verifyContactsList(identityRaw, [verify]);
    const outcomes = new Map<string, number>();
    const count = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    for (const action of ['advance', 'key-changed'] as const) {
      const next = await signContactsEntry(
        identity.privateKey,
        nextContactsEntry(list, 'u1', {
          issuedAt: 2,
          action,
          contactUserId: 'u2',
          identityKeyHash: patternBytes(32, 1),
          deviceListHead:
            action === 'advance'
              ? { sequence: 4, entryHash: patternBytes(32, 3) }
              : null
        })
      );
      for (let seed = 1; seed <= 300; seed += 1) {
        count(
          await onlyTypedErrors(() =>
            verifyContactsList(
              identityRaw,
              [
                verify,
                {
                  entry: mutate(seed, new Uint8Array(next.entry)),
                  signature: next.signature
                }
              ],
              { pin: list.pin }
            )
          )
        );
        count(
          await onlyTypedErrors(() =>
            verifyContactsList(identityRaw, [
              {
                entry: verify.entry,
                signature: mutate(seed, new Uint8Array(verify.signature))
              }
            ])
          )
        );
      }
    }
    for (const code of ['malformed', 'authentication-failed']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });

  it('key and signature parsing only throw E2eeError', async () => {
    const kek = patternBytes(32, 0x01);
    const recipient = await generateEncryptionKeyPair();
    const author = await generateSigningKeyPair();
    const symmetric = await wrapKey(kek, patternBytes(32), WRAP_CONTEXT);
    const privateKey = await wrapKey(kek, patternBytes(140), {
      purpose: 'encryption-private-key',
      userId: 'u1',
      keyId: 'k1'
    });
    const sealed = await sealKey(
      recipient.publicKey,
      patternBytes(32),
      SEAL_CONTEXT
    );
    const mlKem = await generateMlKem768KeyPair();
    const hybrid = {
      ecdhPrivateKey: recipient.privateKey,
      ecdhPublicKey: recipient.publicKey,
      mlKemSeed: mlKem.seed,
      mlKemPublicKey: mlKem.publicKey
    };
    const accountContext = {
      purpose: 'account-key',
      userId: 'u1',
      method: 'device',
      unlockId: 'device-1'
    } as const;
    const sealedV2 = await sealKeyV2(hybrid, patternBytes(32), accountContext);
    const envelope = await encryptProjectEnvelope(
      EnvelopeKey.generate(),
      {
        kind: 'document',
        projectId: 'p',
        documentVersion: 1,
        previousVersionHash: null,
        epochBindingHash: patternBytes(32),
        schemaVersion: 1,
        keyEpoch: 0
      },
      patternBytes(10)
    );
    const signature = await signProjectEnvelope(author.privateKey, envelope);
    for (let seed = 1; seed <= 400; seed += 1) {
      await onlyTypedErrors(() =>
        unwrapKey(kek, mutate(seed, symmetric), WRAP_CONTEXT)
      );
      await onlyTypedErrors(() =>
        unwrapKey(kek, mutate(seed, privateKey), {
          purpose: 'encryption-private-key',
          userId: 'u1',
          keyId: 'k1'
        })
      );
      await onlyTypedErrors(() =>
        openSealedKey(recipient, mutate(seed, sealed), SEAL_CONTEXT)
      );
      await onlyTypedErrors(() =>
        openSealedKeyV2(hybrid, mutate(seed, sealedV2), accountContext)
      );
      // Either reader may be handed the other version's bytes.
      await onlyTypedErrors(() =>
        openSealedKey(recipient, mutate(seed, sealedV2), SEAL_CONTEXT)
      );
      await onlyTypedErrors(() =>
        openSealedKeyV2(hybrid, mutate(seed, sealed), accountContext)
      );
      // A recipient's published ML-KEM key comes from the server.
      await onlyTypedErrors(() =>
        sealKeyV2(
          { ...hybrid, mlKemPublicKey: mutate(seed, mlKem.publicKey) },
          patternBytes(32),
          accountContext
        )
      );
      await onlyTypedErrors(() =>
        verifyProjectEnvelopeSignature(
          author.publicKey,
          envelope,
          mutate(seed, signature)
        )
      );
      await onlyTypedErrors(() =>
        verifyProjectEnvelopeSignature(
          author.publicKey,
          mutate(seed, envelope),
          signature
        )
      );
    }
  });
});

describe('hybrid signature fuzzing', () => {
  it('hybrid signatures only throw E2eeError and never verify once altered', async () => {
    const ecdsa = await generateSigningKeyPair(false);
    const mlDsa = await generateMlDsa65KeyPair();
    const keys = {
      ecdsaPublicKey: await exportPublicKey(ecdsa.publicKey),
      mlDsaPublicKey: mlDsa.publicKey
    };
    const statement = patternBytes(120, 3);
    const signature = await signHybrid('device list', statement, {
      ecdsaPrivateKey: ecdsa.privateKey,
      mlDsaSeed: mlDsa.seed
    });
    const v1 = await signStatement(ecdsa.privateKey, 'device list', statement);
    const verifiesOnlyUnaltered = async (
      altered: boolean,
      task: () => Promise<boolean>
    ) => {
      try {
        const valid = await task();
        if (altered) expect(valid).toBe(false);
      } catch (error) {
        if (!(error instanceof E2eeError)) {
          throw new Error(`Untyped error escaped: ${String(error)}`, {
            cause: error
          });
        }
      }
    };
    for (let seed = 1; seed <= 200; seed += 1) {
      const badSignature = mutate(seed, signature);
      await verifiesOnlyUnaltered(!equalBytes(badSignature, signature), () =>
        verifyHybrid('device list', statement, badSignature, keys)
      );
      const badStatement = mutate(seed, statement);
      await verifiesOnlyUnaltered(!equalBytes(badStatement, statement), () =>
        verifyHybrid('device list', badStatement, signature, keys)
      );
      // A signer's published public keys come from the server.
      const badMlDsaKey = mutate(seed, mlDsa.publicKey);
      await verifiesOnlyUnaltered(
        !equalBytes(badMlDsaKey, mlDsa.publicKey),
        () =>
          verifyHybrid('device list', statement, signature, {
            ...keys,
            mlDsaPublicKey: badMlDsaKey
          })
      );
      const badEcdsaKey = mutate(seed, keys.ecdsaPublicKey);
      await verifiesOnlyUnaltered(
        !equalBytes(badEcdsaKey, keys.ecdsaPublicKey),
        () =>
          verifyHybrid('device list', statement, signature, {
            ...keys,
            ecdsaPublicKey: badEcdsaKey
          })
      );
      // Either verifier may be handed the other version's bytes.
      await verifiesOnlyUnaltered(true, () =>
        verifyHybrid('device list', statement, mutate(seed, v1), keys)
      );
      await verifiesOnlyUnaltered(true, () =>
        statementValid(
          ecdsa.publicKey,
          'device list',
          statement,
          mutate(seed, signature)
        )
      );
    }
  });
});

describe('post-quantum floor fuzzing', () => {
  it('hybrid contacts lists only throw E2eeError and never verify once a post-floor entry is altered', async () => {
    const ecdsa = await generateSigningKeyPair(false);
    const mlDsa = await generateMlDsa65KeyPair();
    const keys = {
      ecdsaPublicKey: await exportPublicKey(ecdsa.publicKey),
      mlDsaPublicKey: mlDsa.publicKey
    };
    const first = await signContactsEntry(
      ecdsa.privateKey,
      nextContactsEntry(null, 'u1', {
        issuedAt: 1,
        action: 'verify',
        contactUserId: 'u2',
        identityKeyHash: patternBytes(32, 1),
        deviceListHead: { sequence: 3, entryHash: patternBytes(32, 2) }
      })
    );
    const list = await verifyContactsList(keys.ecdsaPublicKey, [first]);
    const floor = contactsFloorOf(list);
    const second = await signContactsEntryHybrid(
      { ecdsaPrivateKey: ecdsa.privateKey, mlDsaSeed: mlDsa.seed },
      nextContactsEntry(list, 'u1', {
        issuedAt: 2,
        action: 'untrust',
        contactUserId: 'u2',
        identityKeyHash: patternBytes(32, 1),
        deviceListHead: null
      })
    );
    const outcomes = new Map<string, number>();
    for (let seed = 1; seed <= 150; seed += 1) {
      for (const chain of [
        [
          first,
          { ...second, entry: mutate(seed, new Uint8Array(second.entry)) }
        ],
        [
          first,
          {
            ...second,
            signature: mutate(seed, new Uint8Array(second.signature))
          }
        ],
        [
          {
            ...first,
            signature: mutate(seed, new Uint8Array(first.signature))
          },
          second
        ]
      ]) {
        const altered =
          !equalBytes(chain[0]!.signature, first.signature) ||
          !equalBytes(chain[1]!.entry, second.entry) ||
          !equalBytes(chain[1]!.signature, second.signature);
        const outcome = await onlyTypedErrors(() =>
          verifyContactsListHybrid(keys, chain, { floor })
        );
        if (altered) expect(outcome).not.toBe('ok');
        outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      }
    }
    for (const code of ['malformed', 'authentication-failed']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });

  it('unlock-target-key version 2 and identity-pq-key records only throw E2eeError', async () => {
    const secret = patternBytes(32, 0x44);
    const context = {
      purpose: 'unlock-target-key',
      version: 2,
      userId: 'u1',
      method: 'recovery-key',
      unlockId: 'rk',
      identityKeyHash: '11'.repeat(32),
      identityMlDsaKeyHash: '22'.repeat(32),
      floorEntryHash: '33'.repeat(32)
    } as const;
    const wrapped = await wrapUnlockTargetKeyV2(
      secret,
      { ecdhPrivateKey: patternBytes(138), mlKemSeed: patternBytes(64, 9) },
      context
    );
    const ecdh = await generateEncryptionKeyPair();
    const mlKem = await generateMlKem768KeyPair();
    const recipient = {
      ecdhPrivateKey: ecdh.privateKey,
      ecdhPublicKey: ecdh.publicKey,
      mlKemSeed: mlKem.seed,
      mlKemPublicKey: mlKem.publicKey
    };
    const pqContext = {
      purpose: 'identity-pq-key',
      userId: 'u1',
      method: 'passkey-prf',
      unlockId: 'pk'
    } as const;
    const sealed = await sealKeyV2(recipient, patternBytes(32, 5), pqContext);
    for (let seed = 1; seed <= 150; seed += 1) {
      const badWrap = mutate(seed, wrapped);
      const outcome = await onlyTypedErrors(() =>
        unwrapUnlockTargetKeyV2(secret, badWrap, context)
      );
      if (!equalBytes(badWrap, wrapped)) expect(outcome).not.toBe('ok');
      const badSeal = mutate(seed, sealed);
      const opened = await onlyTypedErrors(() =>
        openSealedKeyV2(recipient, badSeal, pqContext)
      );
      if (!equalBytes(badSeal, sealed)) expect(opened).not.toBe('ok');
    }
  });
});

describe('share-link parser fuzzing', () => {
  it('delegations, statements, grants, tombstones and v2 bodies only throw E2eeError', async () => {
    const identity = await generateSigningKeyPair(false);
    const device = await generateSigningKeyPair(false);
    const identityRaw = await exportPublicKey(identity.publicKey);
    const deviceRaw = await exportPublicKey(device.publicKey);
    const identityHash = await publicKeyHash(identityRaw);
    const deviceHash = await publicKeyHash(deviceRaw);
    const shareKey = patternBytes(32, 9);
    const keyHash = await shareKeyHash(shareKey);
    const T = 1_760_000_000_000;
    const delegation = await signShareDelegation(identity.privateKey, {
      identityKeyHash: identityHash,
      sequence: 1,
      issuedAt: T,
      expiresAt: T + 20 * 86_400_000,
      deviceKeys: [deviceRaw]
    });
    const authority = await signShareAuthority(device.privateKey, {
      projectId: 'p',
      shareId: 's1',
      shareKeyHash: keyHash,
      mode: 'view',
      ownerIdentityKeyHash: identityHash,
      sequence: 1,
      issuedAt: T,
      expiresAt: T + 5 * 86_400_000,
      signerKeyHash: deviceHash,
      authorKeyHashes: [deviceHash]
    });
    const grant = await signShareLinkGrant(device.privateKey, {
      projectId: 'p',
      shareId: 's1',
      shareKeyHash: keyHash,
      mode: 'tweak',
      keyEpoch: 1,
      issuedAt: T,
      signerKeyHash: deviceHash
    });
    const tombstone = await signShareLinkTombstone(device.privateKey, {
      projectId: 'p',
      shareId: 's0',
      keyEpoch: 1,
      issuedAt: T,
      signerKeyHash: deviceHash
    });
    const header = { kind: 'document' as const, keyEpoch: 1, blobIds: [] };
    const body = encodeEncryptedDocumentBody(
      {
        document: {},
        blobs: [],
        revisionVersionHashes: new Map(),
        shareLinks: { grants: [grant], tombstones: [tombstone] }
      },
      header
    );
    const now = T + 86_400_000;
    const verifiedDelegation = await verifyShareDelegation(
      delegation,
      identityRaw,
      { now }
    );
    const outcomes = new Map<string, number>();
    const count = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    const resolveOwnerKey = () => deviceRaw;
    for (let seed = 1; seed <= 250; seed += 1) {
      const m = (bytes: Uint8Array) => mutate(seed, new Uint8Array(bytes));
      count(
        await onlyTypedErrors(() =>
          decodeShareDelegation(m(delegation.statement))
        )
      );
      count(
        await onlyTypedErrors(() =>
          decodeShareAuthority(m(authority.statement))
        )
      );
      count(
        await onlyTypedErrors(() => decodeShareLinkGrant(m(grant.statement)))
      );
      count(
        await onlyTypedErrors(() =>
          decodeShareLinkTombstone(m(tombstone.statement))
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyShareDelegation(
            {
              statement: m(delegation.statement),
              signature: delegation.signature
            },
            identityRaw,
            { now }
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyShareDelegation(
            {
              statement: delegation.statement,
              signature: m(delegation.signature)
            },
            identityRaw,
            { now }
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyShareAuthority(
            {
              statement: m(authority.statement),
              signature: authority.signature
            },
            verifiedDelegation,
            { now }
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyShareAuthority(
            {
              statement: authority.statement,
              signature: m(authority.signature)
            },
            verifiedDelegation,
            { now }
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyShareLinkSet(
            {
              grants: [
                { statement: m(grant.statement), signature: grant.signature }
              ],
              tombstones: [tombstone]
            },
            { projectId: 'p', keyEpoch: 1, resolveOwnerKey }
          )
        )
      );
      count(
        await onlyTypedErrors(async () => {
          const decoded = decodeEncryptedDocumentBody(m(body), header);
          if (decoded.shareLinks) {
            await verifyShareLinkSet(decoded.shareLinks, {
              projectId: 'p',
              keyEpoch: 1,
              resolveOwnerKey
            });
          }
        })
      );
    }
    for (const code of ['malformed', 'authentication-failed', 'ok']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });
});

describe('invitation parser fuzzing', () => {
  it('invitation statements only throw E2eeError', async () => {
    const device = await generateSigningKeyPair(false);
    const deviceRaw = await exportPublicKey(device.publicKey);
    const T = 1_760_000_000_000;
    const signed = await signProjectInvitation(device.privateKey, {
      projectId: 'p',
      invitationId: 'inv_1',
      inviterUserId: 'u_owner',
      inviteeEmailHash: await invitationEmailHash('bob@example.com'),
      role: 'editor',
      issuedAt: T,
      expiresAt: T + 3 * 86_400_000,
      signerDeviceId: 'd1',
      signerKeyHash: await publicKeyHash(deviceRaw)
    });
    const now = T + 86_400_000;
    const outcomes = new Map<string, number>();
    const count = (outcome: string) =>
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    for (let seed = 1; seed <= 300; seed += 1) {
      const m = (bytes: Uint8Array) => mutate(seed, new Uint8Array(bytes));
      count(
        await onlyTypedErrors(() =>
          decodeProjectInvitation(m(signed.statement))
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyProjectInvitation(
            { statement: m(signed.statement), signature: signed.signature },
            deviceRaw,
            { now }
          )
        )
      );
      count(
        await onlyTypedErrors(() =>
          verifyProjectInvitation(
            { statement: signed.statement, signature: m(signed.signature) },
            deviceRaw,
            { now }
          )
        )
      );
    }
    for (const code of ['malformed', 'authentication-failed', 'ok']) {
      expect(outcomes.get(code) ?? 0).toBeGreaterThan(0);
    }
  });
});

describe('post-quantum account record fuzzing', () => {
  it('version 4 entries, switched lists, key records and the new statements only throw E2eeError', async () => {
    const identity = await generateSigningKeyPair(false);
    const identityRaw = await exportPublicKey(identity.publicKey);
    const identityMlDsa = await generateMlDsa65KeyPair();
    const mlKem = await generateMlKem768KeyPair();
    const identityMlDsaKeyHash = await pqPublicKeyHash(
      'ML-DSA-65',
      identityMlDsa.publicKey
    );
    const raw = async (algorithm: 'ECDH' | 'ECDSA') =>
      exportPublicKey(
        (algorithm === 'ECDH'
          ? await generateEncryptionKeyPair()
          : await generateSigningKeyPair()
        ).publicKey
      );
    const genesis = {
      userId: 'u1',
      sequence: 0,
      previousEntryHash: null,
      issuedAt: 1,
      previousIdentityKeyHash: null,
      encryptionKey: await raw('ECDH'),
      accountKeyCommitment: patternBytes(32, 1),
      devices: [
        {
          deviceId: 'd1',
          label: 'one',
          signingKey: await raw('ECDSA'),
          unlockKey: await raw('ECDH'),
          addedAt: 1
        }
      ],
      unlockTargets: [
        {
          kind: 'recovery-key' as const,
          targetId: 'r1',
          publicKey: await raw('ECDH'),
          addedAt: 1
        }
      ],
      revoked: []
    };
    const first = await signDeviceListEntry(identity.privateKey, genesis);
    const floorEntry: PqDeviceListEntry = {
      ...genesis,
      sequence: 1,
      previousEntryHash: await deviceListEntryHash(first.entry),
      issuedAt: 2,
      encryptionKey: await raw('ECDH'),
      accountKeyCommitment: patternBytes(32, 2),
      identityMlDsaKeyHash,
      devices: [{ ...genesis.devices[0]!, pq: null }],
      unlockTargets: [
        { ...genesis.unlockTargets[0]!, mlKemKeyHash: patternBytes(32, 3) }
      ],
      floor: {
        contactsHead: { sequence: 0, entryHash: patternBytes(32, 4) },
        historicalWraps: []
      }
    };
    const signedFloor = await signPqDeviceListEntry(
      { ecdsaPrivateKey: identity.privateKey, mlDsaSeed: identityMlDsa.seed },
      floorEntry
    );
    // Owned copies, typed as the parsers' input.
    const floor = {
      entry: copyBytes(signedFloor.entry),
      signature: copyBytes(signedFloor.signature)
    };
    const options = { identityMlDsaPublicKey: identityMlDsa.publicKey };
    await expect(
      verifyPqDeviceList(identityRaw, [first, floor], options)
    ).resolves.toMatchObject({ floor: { sequence: 1 } });
    const record = encodePqPublicKeyRecord('ML-KEM-768', mlKem.publicKey);
    const recordHash = await pqPublicKeyHash('ML-KEM-768', mlKem.publicKey);
    const announcement = encodePqKeyAnnouncement({
      userId: 'u1',
      identityKeyHash: patternBytes(32, 5),
      deviceId: 'd1',
      signingKeyHash: patternBytes(32, 6),
      mlDsaKeyHash: patternBytes(32, 7),
      mlKemKeyHash: patternBytes(32, 8),
      issuedAt: 3
    });
    const transition = encodeHybridIdentityTransition({
      userId: 'u1',
      oldIdentityKeyHash: patternBytes(32, 5),
      newIdentityKey: await raw('ECDSA'),
      newGenesisHash: patternBytes(32, 9),
      signer: 'device',
      signerKeyHash: patternBytes(32, 6),
      signedAt: 4,
      newIdentityMlDsaKeyHash: patternBytes(32, 10),
      signerMlDsaKeyHash: patternBytes(32, 7)
    });
    const grant = encodeHybridDeviceApprovalGrant({
      userId: 'u1',
      deviceKeysHash: patternBytes(32, 11),
      deviceId: 'd2',
      identityKeyHash: patternBytes(32, 5),
      headSequence: 4,
      headHash: patternBytes(32, 12),
      certified: false,
      approverKeyHash: patternBytes(32, 6),
      issuedAt: 5,
      contacts: { head: null, confirmed: false },
      floor: {
        sequence: 1,
        entryHash: patternBytes(32, 13),
        identityMlDsaKeyHash
      },
      approverMlDsaKeyHash: patternBytes(32, 7)
    });
    const parsers: [Bytes, (bytes: Bytes) => unknown][] = [
      [floor.entry, decodePqDeviceListEntry],
      [announcement, decodePqKeyAnnouncement],
      [transition, decodeHybridIdentityTransition],
      [grant, decodeHybridDeviceApprovalGrant]
    ];
    const onlyE2ee = async (task: () => unknown): Promise<boolean> => {
      try {
        await task();
        return true;
      } catch (error) {
        if (!(error instanceof E2eeError)) {
          throw new Error(`Untyped error escaped: ${String(error)}`, {
            cause: error
          });
        }
        return false;
      }
    };
    for (let seed = 1; seed <= 150; seed += 1) {
      for (const [input, parse] of parsers) {
        await onlyE2ee(() => parse(mutate(seed, input)));
      }
      const badRecord = mutate(seed, record);
      const opened = await onlyE2ee(() =>
        verifyPqPublicKeyRecord(badRecord, {
          algorithm: 'ML-KEM-768',
          keyHash: recordHash
        })
      );
      if (!equalBytes(badRecord, record)) expect(opened).toBe(false);
      // Any altered byte of a switched list is refused.
      const badEntry = mutate(seed, floor.entry);
      const badSignature = mutate(seed + 1000, floor.signature);
      for (const chain of [
        [first, { entry: badEntry, signature: floor.signature }],
        [first, { entry: floor.entry, signature: badSignature }]
      ]) {
        const altered =
          !equalBytes(chain[1]!.entry, floor.entry) ||
          !equalBytes(chain[1]!.signature, floor.signature);
        const verified = await onlyE2ee(() =>
          verifyPqDeviceList(identityRaw, chain, options)
        );
        if (altered) expect(verified).toBe(false);
      }
    }
  });
});

describe('agent channel fuzzing', () => {
  it('handshake messages, frames and fragments only refuse with AgentChannelError', async () => {
    // Fixed ephemerals and randomness: every run of the handshake yields
    // the same messages and keys, so one recorded transcript is valid
    // against each fresh (never refused) session below.
    const pairing: AgentChannelPairing = {
      slotId: patternBytes(16, 7),
      secret: patternBytes(32, 9)
    };
    const shimPair = await importFixedPair(TEST_EPHEMERAL_JWK, 'ECDH');
    const tabPair = await importFixedPair(TEST_RECIPIENT_JWK, 'ECDH');
    const startShim = () =>
      startAgentChannelShimWith(
        pairing,
        shimPair,
        queuedRandom(patternBytes(64, 1))
      );
    const acceptTab = (hello: Uint8Array) =>
      acceptAgentChannelTabWith(
        pairing,
        hello,
        tabPair,
        queuedRandom(patternBytes(32, 2))
      );
    const { hello } = await startShim();
    const { reply } = await acceptTab(hello);
    const { finish, session: shim } = await (
      await startShim()
    ).handshake.finish(reply);
    const frame = await shim.seal(patternBytes(200, 3));
    const close = await shim.close();
    const freshTab = async () =>
      (await acceptTab(hello)).handshake.confirm(finish);

    const outcomes = new Map<string, number>();
    const channelOnly = async (
      original: Uint8Array,
      input: Bytes,
      task: () => Promise<unknown>
    ) => {
      let outcome = 'ok';
      try {
        await task();
      } catch (error) {
        if (!(error instanceof AgentChannelError)) {
          throw new Error(`Untyped error escaped: ${String(error)}`, {
            cause: error
          });
        }
        outcome = error.refusal;
      }
      // Only the unaltered bytes may pass (a mutated hello can carry
      // another valid key, which only changes the transcript).
      if (outcome === 'ok' && original !== hello) {
        expect(equalBytes(input, original)).toBe(true);
      }
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    };
    for (let seed = 1; seed <= 120; seed += 1) {
      const badHello = mutate(seed, hello);
      await channelOnly(hello, badHello, () => acceptTab(badHello));
      const badReply = mutate(seed + 1000, reply);
      await channelOnly(reply, badReply, async () =>
        (await startShim()).handshake.finish(badReply)
      );
      const badFinish = mutate(seed + 2000, finish);
      await channelOnly(finish, badFinish, async () =>
        (await acceptTab(hello)).handshake.confirm(badFinish)
      );
      const original = seed % 2 === 0 ? frame : close;
      const badFrame = mutate(seed + 3000, original);
      const tab = await freshTab();
      await channelOnly(original, badFrame, () =>
        seed % 2 === 0
          ? tab.open(badFrame)
          : tab.open(frame).then(() => tab.open(badFrame))
      );
      const text = new TextDecoder().decode(
        mutate(
          seed + 4000,
          new TextEncoder().encode(
            'AAAAAAAAAAAAAAAAAAAAAA.QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE'
          )
        )
      );
      try {
        parseAgentChannelFragment(text);
      } catch (error) {
        expect(error).toBeInstanceOf(AgentChannelError);
      }
    }
    // The run reached the deep checks, not only the length test.
    expect(outcomes.get('pairing-failed') ?? 0).toBeGreaterThan(0);
    expect(outcomes.get('tampered') ?? 0).toBeGreaterThan(0);
    expect(outcomes.get('malformed') ?? 0).toBeGreaterThan(0);
  }, 60_000);
});
