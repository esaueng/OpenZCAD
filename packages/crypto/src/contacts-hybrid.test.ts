import { describe, expect, it, vi } from 'vitest';
import {
  contactsEntryHash,
  decodeContactsEntry,
  nextContactsEntry,
  openSealedContactsRecord,
  sealContactsEntries,
  sealContactsEntry,
  signContactsEntry,
  signSealedContactsRecord,
  verifyContactsList,
  verifySealedContactsChain,
  verifySealedContactsList,
  type ContactsChange,
  type ContactsEntry,
  type ContactsFloor,
  type SignedContactsEntry,
  type VerifiedContactsList
} from './contacts';
import {
  contactsFloorEntryCount,
  contactsFloorOf,
  sealContactsEntriesHybrid,
  signContactsEntryHybrid,
  signSealedContactsRecordHybrid,
  verifyContactsListHybrid,
  verifySealedContactsChainHybrid,
  verifySealedContactsListHybrid
} from './contacts-hybrid';
import { isE2eeError } from './errors';
import type { HybridSigningKey, HybridVerifyingKeys } from './hybrid-signature';
import { exportPublicKey, generateSigningKeyPair } from './keys';
import { generateMlDsa65KeyPair, mlDsa65 } from './ml-dsa';
import { patternBytes } from './test-support';

const ALICE = 'user_alice';
const BOB = 'user_bob';
const CAROL = 'user_carol';

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return isE2eeError(error) ? error.code : error;
  }
  return 'passed';
};

/** An identity pair: its P-256 ECDSA key and its ML-DSA-65 half. */
async function identityPair(): Promise<{
  ecdsa: CryptoKeyPair;
  signer: HybridSigningKey;
  keys: HybridVerifyingKeys;
}> {
  const ecdsa = await generateSigningKeyPair(false);
  const mlDsa = await generateMlDsa65KeyPair();
  return {
    ecdsa,
    signer: { ecdsaPrivateKey: ecdsa.privateKey, mlDsaSeed: mlDsa.seed },
    keys: {
      ecdsaPublicKey: await exportPublicKey(ecdsa.publicKey),
      mlDsaPublicKey: mlDsa.publicKey
    }
  };
}

const verifyContact = (contactUserId: string, fill: number) => ({
  action: 'verify' as const,
  contactUserId,
  identityKeyHash: patternBytes(32, fill),
  deviceListHead: { sequence: 0, entryHash: patternBytes(32, fill + 1) }
});

/** Plaintext entries, chained: each change after the previous. */
function entries(changes: readonly Omit<ContactsChange, 'issuedAt'>[]) {
  const out: ContactsEntry[] = [];
  let list: VerifiedContactsList | null = null;
  for (const [index, change] of changes.entries()) {
    const entry = nextContactsEntry(list, ALICE, {
      issuedAt: 1_760_000_000_000 + index,
      ...change
    });
    out.push(entry);
    // A stand-in list carrying only what `nextContactsEntry` reads.
    list = {
      userId: ALICE,
      head: entry,
      headHash: patternBytes(32),
      contacts: new Map(list?.contacts ?? [])
    } as unknown as VerifiedContactsList;
  }
  return out;
}

const CHANGES = [
  verifyContact(BOB, 0x10),
  verifyContact(CAROL, 0x20),
  {
    ...verifyContact(BOB, 0x10),
    action: 'untrust' as const,
    deviceListHead: null
  },
  verifyContact('user_dave', 0x30)
];

/**
 * Plaintext list across a floor: entries 0..1 signed version 1 before the
 * switch, 2..3 hybrid after it. Entry hashes are real, so the chain links.
 */
async function plaintextAcrossFloor() {
  const identity = await identityPair();
  const chain: SignedContactsEntry[] = [];
  let list: VerifiedContactsList | null = null;
  const append = async (
    change: Omit<ContactsChange, 'issuedAt'>,
    hybrid: boolean
  ) => {
    const entry = nextContactsEntry(list, ALICE, {
      issuedAt: 1_760_000_000_000 + chain.length,
      ...change
    });
    chain.push(
      hybrid
        ? await signContactsEntryHybrid(identity.signer, entry)
        : await signContactsEntry(identity.ecdsa.privateKey, entry)
    );
    return entry;
  };
  await append(CHANGES[0]!, false);
  list = await verifyContactsList(identity.keys.ecdsaPublicKey, chain);
  await append(CHANGES[1]!, false);
  list = await verifyContactsList(identity.keys.ecdsaPublicKey, chain);
  const floor = contactsFloorOf(list);
  const beforeFloor = list;
  await append(CHANGES[2]!, true);
  list = await verifyContactsListHybrid(identity.keys, chain, { floor });
  await append(CHANGES[3]!, true);
  list = await verifyContactsListHybrid(identity.keys, chain, { floor });
  return { identity, chain, floor, list, beforeFloor };
}

describe('hybrid contacts lists under a PQ floor', () => {
  it('names the inner head at the switch, or an empty list', async () => {
    const { floor, beforeFloor } = await plaintextAcrossFloor();
    expect(floor).toEqual({
      head: { sequence: 1, innerEntryHash: beforeFloor.headHash }
    });
    expect(contactsFloorEntryCount(floor)).toBe(2);
    expect(contactsFloorOf(null)).toEqual({ head: null });
    expect(contactsFloorEntryCount({ head: null })).toBe(0);
    for (const bad of [
      null,
      {},
      { head: { sequence: 0, innerEntryHash: patternBytes(31) } },
      { head: { sequence: -1, innerEntryHash: patternBytes(32) } },
      { head: { sequence: 1024, innerEntryHash: patternBytes(32) } }
    ]) {
      expect(
        await code(
          Promise.resolve().then(() =>
            contactsFloorEntryCount(bad as ContactsFloor)
          )
        )
      ).toBe('invalid-argument');
    }
  });

  it('verifies version 1 up to the floor head and hybrid after it', async () => {
    const { identity, chain, floor, list } = await plaintextAcrossFloor();
    expect(chain.map((signed) => signed.signature[0])).toEqual([1, 1, 2, 2]);
    expect(list.head.sequence).toBe(3);
    expect(list.contacts.get(BOB)?.status).toBe('untrusted');
    expect(list.contacts.get('user_dave')?.status).toBe('verified');
    // The pin (inner entry hashes) works as for a version 1 list.
    const again = await verifyContactsListHybrid(identity.keys, chain, {
      floor,
      pin: list.pin
    });
    expect(again.headHash).toEqual(list.headHash);
    // An imported ECDSA public key works as well as raw bytes.
    expect(
      (
        await verifyContactsListHybrid(
          { ...identity.keys, ecdsaPublicKey: identity.ecdsa.publicKey },
          chain,
          { floor }
        )
      ).headHash
    ).toEqual(list.headHash);
    // A version 1 reader refuses the hybrid entries as a newer format.
    expect(
      await code(verifyContactsList(identity.keys.ecdsaPublicKey, chain))
    ).toBe('unsupported-version');
  });

  it('refuses a version 1 entry after the floor head', async () => {
    const { identity, chain, floor } = await plaintextAcrossFloor();
    // What an ECDSA forger could write: a genuine version 1 signature over
    // the same entry, after the floor.
    const downgraded = chain.slice();
    downgraded[2] = await signContactsEntry(
      identity.ecdsa.privateKey,
      decodeContactsEntry(chain[2]!.entry)
    );
    expect(
      await code(verifyContactsListHybrid(identity.keys, downgraded, { floor }))
    ).toBe('authentication-failed');
    // So is a version 1 entry appended after hybrid ones.
    const appended = chain.slice();
    appended[3] = await signContactsEntry(
      identity.ecdsa.privateKey,
      decodeContactsEntry(chain[3]!.entry)
    );
    expect(
      await code(verifyContactsListHybrid(identity.keys, appended, { floor }))
    ).toBe('authentication-failed');
    // The rule holds even for a prefix whose signatures a store skips.
    expect(
      await code(
        verifyContactsListHybrid(identity.keys, downgraded, {
          floor,
          signaturesFrom: 4
        })
      )
    ).toBe('authentication-failed');
    // A truncated hybrid signature in the prefix a store skips is refused
    // as a full read refuses it, before or after the floor head.
    for (const index of [0, 2]) {
      const signed =
        index === 0
          ? await signContactsEntryHybrid(
              identity.signer,
              decodeContactsEntry(chain[0]!.entry)
            )
          : chain[2]!;
      const truncated = chain.slice();
      truncated[index] = {
        entry: chain[index]!.entry,
        signature: signed.signature.subarray(0, 65)
      };
      for (const signaturesFrom of [0, 4]) {
        expect(
          await code(
            verifyContactsListHybrid(identity.keys, truncated, {
              floor,
              signaturesFrom
            })
          ),
          `entry ${index}, signaturesFrom ${signaturesFrom}`
        ).toBe('malformed');
      }
    }
    // So is a truncated version 1 signature before the floor head.
    const shortV1 = chain.slice();
    shortV1[0] = {
      entry: chain[0]!.entry,
      signature: chain[0]!.signature.subarray(0, 64)
    };
    expect(
      await code(
        verifyContactsListHybrid(identity.keys, shortV1, {
          floor,
          signaturesFrom: 4
        })
      )
    ).toBe('malformed');
    // An unknown signature version after the floor is a newer format.
    const v3 = chain.slice();
    const signature = chain[2]!.signature.slice();
    signature[0] = 3;
    v3[2] = { entry: chain[2]!.entry, signature };
    expect(
      await code(verifyContactsListHybrid(identity.keys, v3, { floor }))
    ).toBe('unsupported-version');
  });

  it('refuses a hybrid signature with either half stripped or replaced', async () => {
    const { identity, chain, floor } = await plaintextAcrossFloor();
    const hybrid = chain[2]!.signature;
    const other = await identityPair();
    const replaced = (signature: Uint8Array) => {
      const out = chain.slice();
      out[2] = { entry: chain[2]!.entry, signature };
      return out;
    };
    const ecdsaHalf = hybrid.subarray(1, 65);
    const mlDsaHalf = hybrid.subarray(65);
    const otherHybrid = (
      await signContactsEntryHybrid(
        other.signer,
        decodeContactsEntry(chain[2]!.entry)
      )
    ).signature;
    for (const [signature, expected] of [
      // The ML-DSA half stripped, as a version 1 signature: refused after
      // the floor, whatever its bytes.
      [Uint8Array.of(1, ...ecdsaHalf), 'authentication-failed'],
      // The ML-DSA half stripped, still marked hybrid: wrong length.
      [Uint8Array.of(2, ...ecdsaHalf), 'malformed'],
      // The ECDSA half stripped.
      [Uint8Array.of(2, ...mlDsaHalf), 'malformed'],
      // Either half replaced by another identity's.
      [
        Uint8Array.of(2, ...ecdsaHalf, ...otherHybrid.subarray(65)),
        'authentication-failed'
      ],
      [
        Uint8Array.of(2, ...otherHybrid.subarray(1, 65), ...mlDsaHalf),
        'authentication-failed'
      ],
      // Either half zeroed.
      [
        Uint8Array.of(2, ...new Uint8Array(64), ...mlDsaHalf),
        'authentication-failed'
      ],
      [
        Uint8Array.of(2, ...ecdsaHalf, ...new Uint8Array(3309)),
        'authentication-failed'
      ]
    ] as const) {
      expect(
        await code(
          verifyContactsListHybrid(identity.keys, replaced(signature), {
            floor
          })
        ),
        `${expected} for ${signature.byteLength} bytes`
      ).toBe(expected);
    }
    // Before the floor, a hybrid signature's ECDSA half presented as
    // version 1 does not verify either: its label is the hybrid one.
    const early = chain.slice();
    const early0 = await signContactsEntryHybrid(
      identity.signer,
      decodeContactsEntry(chain[0]!.entry)
    );
    early[0] = {
      entry: chain[0]!.entry,
      signature: Uint8Array.of(1, ...early0.signature.subarray(1, 65))
    };
    expect(
      await code(verifyContactsListHybrid(identity.keys, early, { floor }))
    ).toBe('authentication-failed');
    // Another identity ML-DSA key fails every hybrid entry.
    expect(
      await code(
        verifyContactsListHybrid(
          { ...identity.keys, mlDsaPublicKey: other.keys.mlDsaPublicKey },
          chain,
          { floor }
        )
      )
    ).toBe('authentication-failed');
  });

  it('accepts a hybrid signature at or before the floor head', async () => {
    const { identity, chain, floor } = await plaintextAcrossFloor();
    const resigned = await Promise.all(
      chain.map((signed) =>
        signContactsEntryHybrid(
          identity.signer,
          decodeContactsEntry(signed.entry)
        )
      )
    );
    const list = await verifyContactsListHybrid(identity.keys, resigned, {
      floor
    });
    expect(list.head.sequence).toBe(3);
  });

  it('refuses a list that rolls back before, or forks from, the floor head', async () => {
    const { identity, chain, floor } = await plaintextAcrossFloor();
    // Rolled back before the head the floor names.
    expect(
      await code(
        verifyContactsListHybrid(identity.keys, chain.slice(0, 1), { floor })
      )
    ).toBe('chain-broken');
    // Another inner head at the floor's sequence: a fork.
    const forked: ContactsFloor = {
      head: { sequence: 1, innerEntryHash: patternBytes(32, 0x77) }
    };
    expect(
      await code(
        verifyContactsListHybrid(identity.keys, chain, { floor: forked })
      )
    ).toBe('chain-broken');
    // A floor naming a head the list never reached.
    expect(
      await code(
        verifyContactsListHybrid(identity.keys, chain, {
          floor: {
            head: { sequence: 9, innerEntryHash: patternBytes(32, 0x77) }
          }
        })
      )
    ).toBe('chain-broken');
    // A floor is required: these verifiers are for switched accounts only.
    expect(
      await code(
        verifyContactsListHybrid(
          identity.keys,
          chain,
          {} as unknown as { floor: ContactsFloor }
        )
      )
    ).toBe('invalid-argument');
  });

  it('with an empty list at the floor, every entry must be hybrid', async () => {
    const identity = await identityPair();
    const floor = contactsFloorOf(null);
    const [first, second] = entries(CHANGES.slice(0, 2));
    // `entries` uses stand-in hashes; link the second to the real first.
    const signedFirst = await signContactsEntryHybrid(identity.signer, first!);
    const linked = {
      ...second!,
      previousEntryHash: await contactsEntryHash(signedFirst.entry)
    };
    const chain = [
      signedFirst,
      await signContactsEntryHybrid(identity.signer, linked)
    ];
    expect(
      (await verifyContactsListHybrid(identity.keys, chain, { floor })).head
        .sequence
    ).toBe(1);
    // A version 1 first entry is refused: nothing predates this floor.
    const v1First = [
      await signContactsEntry(identity.ecdsa.privateKey, first!),
      chain[1]!
    ];
    expect(
      await code(verifyContactsListHybrid(identity.keys, v1First, { floor }))
    ).toBe('authentication-failed');
  });

  it('copies the chain, keys and floor before the first await', async () => {
    const { identity, chain, floor, list } = await plaintextAcrossFloor();
    const copy = chain.map((signed) => ({
      entry: new Uint8Array(signed.entry),
      signature: new Uint8Array(signed.signature)
    }));
    const keys = {
      ecdsaPublicKey: new Uint8Array(
        identity.keys.ecdsaPublicKey as Uint8Array
      ),
      mlDsaPublicKey: new Uint8Array(identity.keys.mlDsaPublicKey)
    };
    const head = floor.head!;
    const ownFloor = {
      head: {
        sequence: head.sequence,
        innerEntryHash: new Uint8Array(head.innerEntryHash)
      }
    };
    const pending = verifyContactsListHybrid(keys, copy, { floor: ownFloor });
    for (const signed of copy) signed.signature.fill(0);
    keys.mlDsaPublicKey.fill(0);
    keys.ecdsaPublicKey.fill(0);
    ownFloor.head.innerEntryHash.fill(0);
    expect((await pending).headHash).toEqual(list.headHash);
  });
});

/** One account's sealed list across a floor, with rotating account keys. */
async function sealedAcrossFloor() {
  const identity = await identityPair();
  const keys = new Map<number, Uint8Array>([[0, patternBytes(32, 0xa0)]]);
  const openKey = async (sequence: number) => {
    const key = keys.get(sequence);
    if (!key) throw new Error(`no account key ${sequence}`);
    return new Uint8Array(key);
  };
  const chain: SignedContactsEntry[] = [];
  let list: VerifiedContactsList | null = null;
  const next = (change: Omit<ContactsChange, 'issuedAt'>) =>
    nextContactsEntry(list, ALICE, {
      issuedAt: 1_760_000_000_000 + chain.length,
      ...change
    });
  for (const change of CHANGES.slice(0, 2)) {
    chain.push(
      ...(await sealContactsEntries(identity.ecdsa.privateKey, keys.get(0)!, {
        userId: ALICE,
        accountKeySequence: 0,
        previous: list?.sealed ?? null,
        entries: [next(change)]
      }))
    );
    list = await verifySealedContactsList(identity.keys.ecdsaPublicKey, chain, {
      userId: ALICE,
      openKey
    });
  }
  const floor = contactsFloorOf(list);
  // The switch rotates the account key (K2 at sequence 5).
  keys.set(5, patternBytes(32, 0xc0));
  for (const change of CHANGES.slice(2)) {
    chain.push(
      ...(await sealContactsEntriesHybrid(identity.signer, keys.get(5)!, {
        userId: ALICE,
        accountKeySequence: 5,
        previous: list!.sealed,
        entries: [next(change)]
      }))
    );
    list = await verifySealedContactsListHybrid(identity.keys, chain, {
      userId: ALICE,
      openKey,
      floor
    });
  }
  return { identity, keys, openKey, chain, floor, list: list! };
}

describe('hybrid sealed contacts lists under a PQ floor', () => {
  it('verifies the record chain and the entries across the floor', async () => {
    const { identity, chain, floor, list, openKey } = await sealedAcrossFloor();
    expect(chain.map((signed) => signed.signature[0])).toEqual([1, 1, 2, 2]);
    expect(list.head.sequence).toBe(3);
    expect(list.sealed?.accountKeySequence).toBe(5);
    const outer = await verifySealedContactsChainHybrid(identity.keys, chain, {
      floor
    });
    expect(outer.head.recordHash).toEqual(list.sealed!.recordHash);
    // The Worker's append check, skipping the stored prefix.
    expect(
      (
        await verifySealedContactsChainHybrid(identity.keys, chain, {
          floor,
          signaturesFrom: 3
        })
      ).head.sequence
    ).toBe(3);
    // Version 1 readers refuse the hybrid records as a newer format.
    expect(
      await code(verifySealedContactsChain(identity.keys.ecdsaPublicKey, chain))
    ).toBe('unsupported-version');
    expect(
      await code(
        verifySealedContactsList(identity.keys.ecdsaPublicKey, chain, {
          userId: ALICE,
          openKey
        })
      )
    ).toBe('unsupported-version');
  });

  it('refuses a version 1 record after the floor head, in the Worker check too', async () => {
    const { identity, keys, chain, floor, openKey } = await sealedAcrossFloor();
    const downgraded = chain.slice();
    downgraded[2] = await signSealedContactsRecord(
      identity.ecdsa.privateKey,
      chain[2]!.entry
    );
    expect(
      await code(
        verifySealedContactsChainHybrid(identity.keys, downgraded, { floor })
      )
    ).toBe('authentication-failed');
    expect(
      await code(
        verifySealedContactsListHybrid(identity.keys, downgraded, {
          userId: ALICE,
          openKey,
          floor
        })
      )
    ).toBe('authentication-failed');
    // The Worker's append check refuses a truncated record signature in
    // the stored prefix it skips, as a full read does.
    const shortPrefix = chain.slice();
    shortPrefix[3] = {
      entry: chain[3]!.entry,
      signature: chain[3]!.signature.subarray(0, 100)
    };
    for (const signaturesFrom of [0, 4]) {
      expect(
        await code(
          verifySealedContactsChainHybrid(identity.keys, shortPrefix, {
            floor,
            signaturesFrom
          })
        )
      ).toBe('malformed');
    }
    // A hybrid record with its ML-DSA half stripped.
    const stripped = chain.slice();
    stripped[3] = {
      entry: chain[3]!.entry,
      signature: chain[3]!.signature.subarray(0, 65)
    };
    expect(
      await code(
        verifySealedContactsChainHybrid(identity.keys, stripped, { floor })
      )
    ).toBe('malformed');
    expect(keys.size).toBe(2);
  });

  it('keeps verifying after a reseal replaces every record', async () => {
    const { identity, keys, chain, floor, list, openKey } =
      await sealedAcrossFloor();
    // Reseal the whole list under a newer account key: new records, new
    // record hashes, the same inner entries.
    keys.set(7, patternBytes(32, 0xe0));
    const inner: ContactsEntry[] = [];
    for (const signed of chain) {
      const sequence = inner.length;
      const key = await openKey(sequence < 2 ? 0 : 5);
      inner.push(
        (await openSealedContactsRecord(key, ALICE, signed.entry)).entry
      );
    }
    const resealed = await sealContactsEntriesHybrid(
      identity.signer,
      keys.get(7)!,
      { userId: ALICE, accountKeySequence: 7, previous: null, entries: inner }
    );
    expect(resealed.map((signed) => signed.signature[0])).toEqual([2, 2, 2, 2]);
    expect(resealed[0]!.entry).not.toEqual(chain[0]!.entry);
    const after = await verifySealedContactsListHybrid(
      identity.keys,
      resealed,
      { userId: ALICE, openKey, floor, pin: list.pin }
    );
    // The inner chain, its hashes and the pin are unchanged; the record
    // chain is new.
    expect(after.headHash).toEqual(list.headHash);
    expect(after.pin).toEqual(list.pin);
    expect(after.sealed!.recordHash).not.toEqual(list.sealed!.recordHash);
    expect(after.sealed!.accountKeySequence).toBe(7);
    expect(
      (
        await verifySealedContactsChainHybrid(identity.keys, resealed, {
          floor
        })
      ).head.sequence
    ).toBe(3);
    // A pre-floor reseal (version 1 records) followed by hybrid records
    // also verifies: the floor names entries, not records.
    const mixed = [
      ...(await sealContactsEntries(identity.ecdsa.privateKey, keys.get(7)!, {
        userId: ALICE,
        accountKeySequence: 7,
        previous: null,
        entries: inner.slice(0, 2)
      }))
    ];
    const outer = await verifySealedContactsChain(
      identity.keys.ecdsaPublicKey,
      mixed
    );
    mixed.push(
      ...(await sealContactsEntriesHybrid(identity.signer, keys.get(7)!, {
        userId: ALICE,
        accountKeySequence: 7,
        previous: outer.head,
        entries: inner.slice(2)
      }))
    );
    expect(
      (
        await verifySealedContactsListHybrid(identity.keys, mixed, {
          userId: ALICE,
          openKey,
          floor
        })
      ).headHash
    ).toEqual(list.headHash);
    expect(inner.map((entry) => entry.sequence)).toEqual([0, 1, 2, 3]);
  });

  it('refuses a sealed list that ends before, or forks from, the floor head', async () => {
    const { identity, chain, floor, openKey } = await sealedAcrossFloor();
    const beyond: ContactsFloor = {
      head: { sequence: 3, innerEntryHash: floor.head!.innerEntryHash }
    };
    // The Worker can see a chain that ends before the floor's head...
    expect(
      await code(
        verifySealedContactsChainHybrid(identity.keys, chain.slice(0, 1), {
          floor
        })
      )
    ).toBe('chain-broken');
    // ...but not an inner fork, which only the account key reveals.
    const forked: ContactsFloor = {
      head: { sequence: 1, innerEntryHash: patternBytes(32, 0x55) }
    };
    expect(
      (
        await verifySealedContactsChainHybrid(identity.keys, chain, {
          floor: forked
        })
      ).head.sequence
    ).toBe(3);
    expect(
      await code(
        verifySealedContactsListHybrid(identity.keys, chain, {
          userId: ALICE,
          openKey,
          floor: forked
        })
      )
    ).toBe('chain-broken');
    // A floor at sequence 3 whose hash is entry 1's: a mismatch.
    expect(
      await code(
        verifySealedContactsListHybrid(identity.keys, chain, {
          userId: ALICE,
          openKey,
          floor: beyond
        })
      )
    ).toBe('chain-broken');
  });

  it('signs one sealed record with the identity pair', async () => {
    const { identity, chain } = await sealedAcrossFloor();
    const signed = await signSealedContactsRecordHybrid(
      identity.signer,
      chain[3]!.entry
    );
    expect(signed.signature.byteLength).toBe(1 + 64 + 3309);
    expect(
      await code(
        signSealedContactsRecordHybrid(identity.signer, patternBytes(40))
      )
    ).toBe('malformed');
  });
});

describe('the sealing guard (#2618)', () => {
  const locked = () =>
    new DOMException('The encryption session ended.', 'AbortError');

  it.each([
    ['the input', 'input'],
    ['the signer', 'signer']
  ] as const)(
    'signs nothing once the guard on %s fails during a record’s encryption',
    async (_where, where) => {
      const identity = await identityPair();
      const [first, second] = entries([
        verifyContact(BOB, 0x10),
        verifyContact(CAROL, 0x20)
      ]);
      let ended = false;
      const assertActive = () => {
        if (ended) throw locked();
      };
      const subtle = crypto.subtle;
      const encrypt = subtle.encrypt.bind(subtle);
      const encrypts = vi
        .spyOn(subtle, 'encrypt')
        .mockImplementation((...args) => {
          // The operation ends while the first record is encrypted.
          ended = true;
          return encrypt(...args);
        });
      const ecdsaSigns = vi.spyOn(subtle, 'sign');
      const mlDsaSigns = vi.spyOn(mlDsa65, 'sign');
      try {
        const error = await sealContactsEntriesHybrid(
          where === 'signer'
            ? { ...identity.signer, assertActive }
            : identity.signer,
          patternBytes(32, 0xa0),
          {
            userId: ALICE,
            accountKeySequence: 0,
            previous: null,
            entries: [first!, second!],
            ...(where === 'input' ? { assertActive } : {})
          }
        ).then(
          () => null,
          (e: unknown) => e
        );
        expect((error as DOMException | null)?.name).toBe('AbortError');
        // One record encrypted, then nothing: no signature half, no
        // second record.
        expect(encrypts).toHaveBeenCalledTimes(1);
        expect(ecdsaSigns).not.toHaveBeenCalled();
        expect(mlDsaSigns).not.toHaveBeenCalled();
      } finally {
        encrypts.mockRestore();
        ecdsaSigns.mockRestore();
        mlDsaSigns.mockRestore();
      }
    }
  );

  it('seals no further record once the guard fails after a signature', async () => {
    const identity = await identityPair();
    const [first, second] = entries([
      verifyContact(BOB, 0x10),
      verifyContact(CAROL, 0x20)
    ]);
    let ended = false;
    const mlDsaSign = mlDsa65.sign.bind(mlDsa65);
    const mlDsaSigns = vi
      .spyOn(mlDsa65, 'sign')
      .mockImplementation(async (...args) => {
        const signature = await mlDsaSign(...args);
        ended = true;
        return signature;
      });
    const encrypts = vi.spyOn(crypto.subtle, 'encrypt');
    try {
      const error = await sealContactsEntriesHybrid(
        identity.signer,
        patternBytes(32, 0xa0),
        {
          userId: ALICE,
          accountKeySequence: 0,
          previous: null,
          entries: [first!, second!],
          assertActive: () => {
            if (ended) throw locked();
          }
        }
      ).then(
        () => null,
        (e: unknown) => e
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(mlDsaSigns).toHaveBeenCalledTimes(1);
      expect(encrypts).toHaveBeenCalledTimes(1);
    } finally {
      mlDsaSigns.mockRestore();
      encrypts.mockRestore();
    }
  });

  it('encrypts nothing once the guard fails during the list key’s derivation', async () => {
    const [first] = entries([verifyContact(BOB, 0x10)]);
    let ended = false;
    const subtle = crypto.subtle;
    const deriveKey = subtle.deriveKey.bind(subtle);
    const derives = vi
      .spyOn(subtle, 'deriveKey')
      .mockImplementation((...args) => {
        // The operation ends while the list key is derived.
        ended = true;
        return deriveKey(...args);
      });
    const encrypts = vi.spyOn(subtle, 'encrypt');
    try {
      const error = await sealContactsEntry(patternBytes(32, 0xa0), {
        userId: ALICE,
        accountKeySequence: 0,
        previous: null,
        entry: first!,
        assertActive: () => {
          if (ended) throw locked();
        }
      }).then(
        () => null,
        (e: unknown) => e
      );
      expect((error as DOMException | null)?.name).toBe('AbortError');
      expect(derives).toHaveBeenCalledTimes(1);
      expect(encrypts).not.toHaveBeenCalled();
    } finally {
      derives.mockRestore();
      encrypts.mockRestore();
    }
  });

  it('refuses a guard that is not a function', async () => {
    const identity = await identityPair();
    expect(
      await code(
        sealContactsEntriesHybrid(identity.signer, patternBytes(32, 0xa0), {
          userId: ALICE,
          accountKeySequence: 0,
          previous: null,
          entries: entries([verifyContact(BOB, 0x10)]),
          assertActive: 1 as unknown as () => void
        })
      )
    ).toBe('invalid-argument');
  });
});
