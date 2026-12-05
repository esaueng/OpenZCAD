# @openzcad/crypto

End-to-end encryption primitives for
[ADR-024](../../docs/adrs/ADR-024-end-to-end-encrypted-projects.md),
end-to-end encrypted projects (roadmap L11). WebCrypto and web streams, so
the same code runs in browsers, Web Workers, the Tauri WKWebView and Node
20+. Its one dependency, `@noble/post-quantum` (pinned exactly, with the
`@noble/hashes`, `@noble/curves` and `@noble/ciphers` versions it pins),
supplies ML-KEM-768 for Seal 2 and ML-DSA-65 for hybrid signatures until
engines ship them in WebCrypto; each sits behind an internal interface
(`mlKem768` in `ml-kem.ts`, `mlDsa65` in `ml-dsa.ts`) so a WebCrypto
implementation can replace it without a format change. Phase 3's account
keys (device lists, unlock targets, device approval) are its first
application use; Phase 4 adds the project data formats below (new envelope
kinds, the version log, epoch bindings and bodies), and Phase 5 sharing
(contacts lists, share links and invitations).

All integers are big-endian. Every label below is UTF-8 and prefixed with
`OpenZCAD E2EE `, so `v1 wrap version-key` means the bytes of
`OpenZCAD E2EE v1 wrap version-key`. Each format starts with a version byte,
and a reader refuses a version it does not know (`unsupported-version`)
before doing any cryptography. A new algorithm, such as a hybrid post-quantum
seal, gets a new version byte; existing data never needs re-encrypting. Every
failure is an `E2eeError` with a stable `code`.

## Envelopes v1 and v2

Both classes share one layout:

```
"OZE" (4f 5a 45) | u8 version (1 or 2) | u32 header length | header | chunk 0 | chunk 1 | …
```

Every header starts with `u8 class | u8 kind | u8 compression | u32 chunk size | u64 plaintext length`:

| Field            | Encoding                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| class            | 1 project envelope, 2 content blob                                                                                                                                  |
| kind             | project: 1 document, 2 measurements, 3 view-state, 4 share-snapshot, 5 project-info, 6 key-archive; content: 1 import-source, 2 mesh-payload, 3 thumbnail, 4 export |
| compression      | 0 none, 1 gzip (applied before encryption; the default)                                                                                                             |
| chunk size       | 64 B to 16 MiB (default 1 MiB); at least the prefix length when the prefix exceeds 1 KiB; at most 65,536 chunks of plaintext                                        |
| plaintext length | the exact size after decompression; part of the header, so every chunk's AAD binds it                                                                               |

A **project envelope** header continues with `u32 schema version | u32 key
epoch | u64 document version | u8 previous-version
hash length (0 or 32) + hash | 32-byte epoch binding hash | u8 length +
project id | u16 count + blob ids (u8 length + id each)`. Ids are 1–128 bytes
of printable ASCII. A project lists at most 4096 blob ids, without
duplicates, in the order given. Kind codes are append-only: `project-info`
(5) and `key-archive` (6) came after the first four, whose codes never move.

Version 2 is restricted to document envelopes and appends a 32-byte
`shareLinkSetHash` after the blob ids. It commits to the entire canonical
share-link set, including an empty set and tombstones. Without that field,
encoding remains version 1. The signed prefix authenticates the commitment;
the application decoder (`decodeJobs.ts`) compares it with the decrypted
body's set, and `encryptedProjectStore.ts` checks owner authority and refuses
a v2-to-v1 downgrade in the authenticated history. The low-level envelope
reader authenticates the header and bytes; it does not interpret document
JSON or validate the link set on the caller's behalf.

The epoch binding hash (`epochBindingHash`) occupies the 32 bytes Phase 2
called the roster entry hash; only the name changed, not a byte of the
layout or of any vector. It holds `epochBinding(projectId, keyEpoch,
epochAuthenticator)` (Codes, below). The key epoch is a monotonic
project-key generation: it names the project key the version key is wrapped
under and keeps increasing across identity-authorized group resets, so it is
not the epoch number of any one MLS group.

A **content blob** header continues with only `u8 length + blob id`. It names
no project, so the server can copy it byte for byte into another project.

Call everything before chunk 0 the _prefix_.

### Keys and nonces

- **One key, one envelope.** Each envelope is encrypted under a fresh random
  256-bit `EnvelopeKey`, used directly as the AES-256-GCM key. The encoder
  consumes the key and refuses it a second time (`key-reused`). Decryption
  takes the raw 32 bytes.
- **STREAM chunks.** The payload is split into chunk-size pieces; the last may
  be shorter, and an empty payload is one empty chunk. Chunk _i_ uses the
  nonce `uint88_be(i) || last`, where `last` is `0x01` on the final chunk only,
  so a one-chunk body is chunk 0 with `last = 0x01`. Its AAD is the prefix
  followed by `u32 i`.
- Each chunk is ciphertext plus the 16-byte tag, so chunk _i_ starts at
  `prefix length + i × (chunk size + 16)`. Multipart parts and ranged reads
  need no alignment with chunks.

Changing any header byte, dropping, reordering or duplicating a chunk, cutting
the file short, or moving a chunk or body into another envelope fails
authentication. `parseEnvelope` checks structure without a key, which is all a
server can do; `parseEnvelopeShape(head, length)` runs the same checks from the
prefix and the total length, for a body held in an object store.

### Decompression limits

A small, highly compressible envelope from a buggy or hostile editor could
otherwise exhaust the browser before any validator runs. `decodePayload`,
which every decrypt path uses, prevents that:

- It inflates gzip as a stream and stops the moment output passes the
  smaller of the declared plaintext length and the kind's ceiling
  (`PLAINTEXT_CEILINGS`). That returns `limit-exceeded`.
- It fails with `malformed` unless the result is exactly the declared length.

The cap is checked for each chunk emitted by the platform decompressor,
before accepting that chunk into the decoded result. The decompressor may
allocate an emitted chunk first; this is not a zero-allocation bound on the
platform's internal inflater.

| Kind                                | Ceiling | Source                                                   |
| ----------------------------------- | ------- | -------------------------------------------------------- |
| document, share snapshot            | 24 MiB  | `MAX_CLOUD_PROJECT_DOCUMENT_BYTES`                       |
| measurements                        | 512 KiB | `MAX_PROJECT_MEASUREMENT_BYTES`                          |
| view state                          | 1 MiB   | judgment: camera and saved views only                    |
| project info, key archive           | 1 MiB   | judgment: names and references; keys and an epoch record |
| thumbnail                           | 512 KiB | `MAX_THUMBNAIL_BYTES`                                    |
| import source, mesh payload, export | 128 MiB | `MAX_SOURCE_IMPORT_BYTES`, `MAX_ARTIFACT_DOWNLOAD_BYTES` |

`MAX_ARTIFACT_UPLOAD_BYTES` (1 GiB) is a storage reservation and is never a
decompression limit. Both classes declare their exact length in the header,
and a content blob's `ContentBlobReference` must agree with it
(`context-mismatch` otherwise). Writers and the stream encryptor take the
size up front and refuse plaintext that ends up longer or shorter.
Encryption refuses anything above the ceiling, and a test pins the ceilings
to the constants they mirror.

### What authenticates what

- **Project envelopes** are decrypted with `decryptProjectEnvelope` and an
  `expect` object (project, kind, version, epoch, schema, previous-version
  hash, epoch binding hash); an authentic envelope that differs is refused
  with `context-mismatch`. Their version keys are wrapped under the project
  key (`version-key` below).
- **Content blobs** are authenticated by the project envelope that references
  them. Its encrypted body carries a `ContentBlobReference` for each blob:
  the blob id, kind, random key, ciphertext hash and plaintext length. The
  ciphertext hash is computed while streaming, with bounded state however
  many chunks the blob has: `h = SHA-256(label "v1 content blob hash")`, then
  for the prefix and each chunk in order `h = SHA-256(h | SHA-256(part))`.
  A blob swapped in from elsewhere fails decryption or the hash; one with the
  right key but the wrong id or kind fails with `context-mismatch`.
  `checkBlobReferences` checks that the header's blob ids and the body's
  references agree. `contentBlobReferenceToJson` gives a JSON form with
  base64url bytes. Copying a project re-encrypts only the project envelope,
  with the same references, while the server copies the blobs.

`createContentBlobWriter`, `createContentBlobReader` and the
`encryptContentBlobStream`/`decryptContentBlobStream` helpers process large
blobs incrementally. Streamed plaintext is unconfirmed until the stream
closes cleanly, because only the final chunk and the hash prove that nothing
was cut off or swapped. The `reference` promise from `encryptContentBlobStream` always
settles: it resolves when the envelope finishes, and it rejects with
`aborted` if the source fails or the consumer cancels.

A content blob's id is fresh and random. The one exception is
`ContentBlobOptions.blobId`, for storing again a blob the account lost or
collected while a document still names it by that id: the blob is encrypted
under a fresh key, so one key still encrypts exactly one envelope, and the
new reference (new key, new ciphertext hash) replaces the old one in the
next version that names the blob.

## Versions and signatures

- `versionHash(envelope)` is SHA-256 of a whole project envelope. The next
  version stores it as its previous-version hash.
- `verifyVersionChain` checks that envelopes link by hash with rising
  versions in one project, and that they contain the newest version this
  browser has pinned. That refuses rollback and forks. One call takes at
  most 1,024 versions and 256 MiB (`MAX_CHAIN_ENVELOPES`, `MAX_CHAIN_BYTES`),
  since it copies what it checks; check a longer history in overlapping
  windows, pinning the newest hash of each.
- `signProjectEnvelope` signs, with ECDSA P-256 / SHA-256,
  `label "v1 version signature" | u32 prefix length | prefix | versionHash | u64 signedAt`.
  The signature is `u8 version = 1 | u64 signedAt (Unix ms) | r ‖ s`, and
  verification returns the signed timestamp. Which keys may sign is up to the
  caller.
  The version hash is SHA-256 over the serialized prefix followed by every
  chunk's ciphertext and tag. A signature over the header alone would not
  be enough: any member holding the symmetric key can re-encrypt altered
  content under the same header with valid tags, and a test shows such a
  forgery fails verification.

### Hybrid signatures

A hybrid signature (`signHybrid`, `verifyHybrid`) is ADR-024's post-quantum
form of an identity- or device-signed statement: an ECDSA P-256 signature
and an ML-DSA-65 (FIPS 204) signature by one signer over the same bytes,
both of which must verify.

```
u8 2 | 64-byte ECDSA P-256 r ‖ s | 3309-byte ML-DSA-65 signature
```

- Both halves sign `M' = label "v2 <kind> hybrid signature" | statement`,
  where `<kind>` names the statement as in version 1 (`device list`,
  `contacts list`, …). The ECDSA half is P-256 / SHA-256 as IEEE P1363
  `r ‖ s`; the ML-DSA half is pure `ML-DSA.Sign` with the FIPS 204 context
  string `OpenZCAD E2EE hybrid`.
- A version 1 statement signature is `u8 1 | r ‖ s` over
  `label "v1 <kind> signature" | statement`. The labels differ, so the ECDSA
  half stripped from a hybrid signature is not a version 1 signature over
  the same statement, and a version 1 `r ‖ s` grafted into a hybrid
  signature fails.
- `verifyHybrid` returns true only when both halves verify, so a signature
  holds while either ECDSA P-256 or ML-DSA-65 holds. It refuses any version
  byte but 2, a version 1 signature included (`unsupported-version`), and a
  signature that is not exactly 3374 bytes (`malformed`); the version 1
  verifiers refuse a hybrid signature as an unknown version, unchanged.
- The signer is a pair: a P-256 ECDSA private key (a `CryptoKey`, or an
  external host key as elsewhere) and an ML-DSA-65 private key, stored and
  handled as its 32-byte seed ξ (`ML-DSA.KeyGen_internal`), from which the
  signing key is expanded for each signature and then wiped. On desktop the
  seed stays in the native host instead, and `mlDsaSeed` is an
  `ExternalMlDsaSigningKey` that signs `M'` under the same context string
  with its own hedging randomness. Its signature is length-checked and
  verified against the public key the host key names before the hybrid
  signature is returned (`invalid-argument` otherwise). The
  verifier
  takes both public keys: the 65-byte P-256 key (raw or imported) and the
  1952-byte ML-DSA-65 key from `generateMlDsa65KeyPair` or
  `mlDsa65PublicKey(seed)`. An ML-DSA public key of the wrong size is
  `malformed`.
- Signing is hedged: each ML-DSA signature draws 32 fresh random bytes
  (`rnd`), as does WebCrypto's ECDSA.

The client and Worker use hybrid forms for post-floor account-scoped kinds
(Post-quantum account records and Contacts lists, below). Project-scoped
kinds stay version 1. The hybrid forms are exported from the separate
`@openzcad/crypto/post-quantum` entry so classical-only code does not pull
in ML-DSA. The ML-DSA implementation is the same
pure-JavaScript, not independently audited `@noble/post-quantum` release
as ML-KEM, and does not claim constant-time execution; the hybrid form is
what keeps a flaw there from forging a signature on its own.

### Version log

An autosave overwrites the previous envelope, so a browser cannot walk the
hash chain through versions the server no longer keeps. The server instead
keeps a version log: one record per signed envelope it ever accepted.

```
"OZV" (4f 5a 56) | u8 version = 1 | u32 prefix length | prefix | 32-byte versionHash | u8 signature length | signature
```

`versionLogRecord(envelope, signature)` builds a record and
`encodeVersionLogRecord`/`decodeVersionLogRecord` serialize it. The v1
signature covers exactly `label | prefix | versionHash | signedAt`, so a
record verifies without the envelope body. `verifyVersionLog(records,
{ pinnedVersionHash, projectId, resolveSigningKey })` checks, oldest first:
one project and one kind; strictly increasing document versions; each
record naming the previous record's version hash (a missing record breaks
this); key epochs that never decrease; the pinned version present (rollback
or fork otherwise); and each signature under the key the resolver returns
for that record's header. The v1 signature names no signer, so the caller
pairs each record with its author. Each refusal is a `VersionLogError` with a
`reason` (`empty`, `project-mismatch`, `kind-mismatch`,
`version-not-increasing`, `previous-hash-mismatch`, `epoch-decreased`,
`signer-unknown`, `signature-invalid`, `pinned-missing`) and the record
index; its `code` is `authentication-failed` for the two signature reasons
and `chain-broken` otherwise. One call takes at most 4,096 records and
64 MiB.

`verifyAuthoredEnvelope(envelope, signature, { deviceLists, cutoffs })` (and
`verifyAuthoredLogRecord` for a record) finds the device signing key, among
the live and revoked devices of the given verified device lists, that signed
the version. A revoked device is accepted only at or before its cutoff for
this project, which the caller passes in a map keyed by
`authorCutoffKey(userId, deviceId)`: below the cutoff's document version, or
the cutoff version itself by hash. Refusals are `AuthorshipError`s
(`unknown-signer`, `ambiguous-signer` when two lists certify the same key,
`revoked-without-cutoff`, `outside-cutoff`), all `authentication-failed`. Both copy and check the
record, the device keys and every cutoff (each hash buffer included) before
their first await, so a caller editing the map meanwhile changes nothing. A
stolen device picks its own version numbers, so a version below a cutoff is
trusted only once the caller also shows it is an ancestor of the cutoff
head, for example with a version log that contains both.

`VersionCutoff` also accepts `keyEpoch`, alone or alongside that exact head.
An epoch cutoff is exclusive: only versions with `header.keyEpoch < keyEpoch`
are eligible. When a head is present, both the epoch fence and head ancestry
must hold. A signed revocation with no accepted head supplies only the epoch
fence; it does not invent a document version or hash.

### Bodies

Project envelope bodies are UTF-8 JSON with `version: 1` (2 for a document
body that carries share links, below), written by the
encoders and read strictly by the decoders: unknown or missing fields, wrong
types and sizes are `malformed`, a newer `version` is `unsupported-version`,
and a body over its kind's ceiling, or nested past a lexical depth and
separator limit checked before `JSON.parse`, is `limit-exceeded`. Bytes are
unpadded canonical base64url. Every encoder and decoder runs
`checkBlobReferences` against the envelope header, so a body referencing a
blob the header omits, or the reverse, is refused (`context-mismatch`).

| Body                    | Kinds                    | Fields                                                                                                                                             |
| ----------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EncryptedDocumentBody` | document, share-snapshot | `document` (object), `blobs` (references), `revisionVersionHashes` (revision id → lowercase hex); version 2 adds `shareLinks` (document kind only) |
| `ProjectInfoBody`       | project-info             | `name`, optional `thumbnail` reference, `exports` (`ref`, `fileName`, `contentType`, flat `metadata`)                                              |
| `KeyArchiveBody`        | key-archive              | `previousKeys` (`keyEpoch`, `key`), `dedupeSecret`, `epochRecord`, `epochAuthenticator`; no blob refs                                              |
| `MeasurementsBody`      | measurements             | `record` (object: the app's stored measurement record); no blob refs                                                                               |
| `ViewStateBody`         | view-state               | `session` (object: one workspace session); no blob refs                                                                                            |

A document body is version 2 exactly when it carries the project's active
share-link set, `shareLinks: { grants: [{ grant, signature }], tombstones:
[{ tombstone, signature }] }` (base64url statement and signature bytes, see
[Share links](#share-links)), even an empty one; without it the encoder
writes version 1, byte for byte as before, and the version 1 decoder is
unchanged. Each list is sorted by link id with each id at most once, no id
is both granted and tombstoned (`context-mismatch`), and no entry names a
key epoch after the envelope's (`context-mismatch`). A share snapshot never
carries a link set: the encoder refuses one (`invalid-argument`) and the
decoder refuses a version 2 body under a share-snapshot header
(`context-mismatch`), so link visitors never see the other links. The body
codec checks structure only; `verifyShareLinkSet` checks the signatures.

Key-archive bodies are version 2 when they carry `authorityManifest`, a
`SignedStatement` encoded as base64url `statement` and `signature`. Version 1
archives have no manifest and retain their original encoding. The decoder
checks manifest structure; application admission verifies its signer,
independent owner intent, immutable generation roots and replay endpoint.
`previousKeys` remains sorted, unique, below the current key epoch and
bounded to 8,192 entries.

`revisionVersionHashes` lets a historical read prove that a retained
revision belongs to this history through the signed head, instead of a chain
walk through overwritten autosaves. A key archive's previous keys are
strictly ascending and older than its own key epoch (`context-mismatch` on
read). Project info and key archives also accept only their canonical
encoding; the document, the measurement record and the workspace session are
checked by the app's own validators after decoding.

Project info, measurements and view state are replaced as a whole. Their
header's document version is their sequence (the measurements' revision),
which the server stores in plaintext to fence writes. Project info and
measurements name the previous envelope's hash as their previous-version
hash (none for the first), so each forms its own chain; view state names
none.

Device lists and contacts lists live here (below). The custom roster is
parked on the `claude/e2ee-chains` branch: MLS (RFC 9420) replaces the
roster and epochs.

## Key wrapping

| Format       | Bytes                                                                                                     | Key                                                                                                                                                                             | Binding                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Wrap 2 (KW)  | `u8 2 \| 40-byte AES-KW output`                                                                           | AES-256-KW, KEK = HKDF-SHA256(parent key, empty salt, `v1 kw <purpose>` ‖ context)                                                                                              | context in the KEK; RFC 3394 integrity                             |
| Wrap 1 (GCM) | `u8 1 \| 12-byte random IV \| ciphertext+tag`                                                             | AES-256-GCM, KEK = HKDF-SHA256(parent key, empty salt, `v1 wrap <purpose>`)                                                                                                     | AAD `u8 1 \| context`                                              |
| Seal 1       | `u8 1 \| 65-byte ephemeral public key \| 12-byte IV \| ciphertext+tag`                                    | HKDF-SHA256(ECDH(ephemeral, recipient), ephemeral key ‖ recipient key, `v1 seal <purpose>`)                                                                                     | AAD `u8 1 \| ephemeral public key \| context`                      |
| Seal 2       | `u8 2 \| 65-byte ephemeral public key \| 1088-byte ML-KEM-768 ciphertext \| 12-byte IV \| ciphertext+tag` | HKDF-SHA256(ECDH(ephemeral, recipient) ‖ ML-KEM-768 shared secret, ephemeral key ‖ recipient ECDH key ‖ SHA-256(recipient ML-KEM key) ‖ ML-KEM ciphertext, `v2 seal <purpose>`) | AAD `u8 2 \| ephemeral public key \| ML-KEM ciphertext \| context` |

Symmetric 32-byte keys are wrapped with AES-KW, which takes no nonce. The
context is bound by deriving the KEK from it, so a wrap opens only for the
context it was made for. Private keys use AES-GCM with a fresh random 96-bit
IV, because PKCS #8 keys are not a multiple of 8 bytes, which AES-KW
requires. A known format used for the wrong purpose is `malformed`. Public
keys are raw uncompressed P-256 points (65 bytes). The context is a
`WrapContext`, encoded canonically: fields sorted by name, each as
`u8 name length | name | u8 type | value`, where type 1 is a `u16`-length
UTF-8 string and type 2 a u64.

| Purpose                  | Format | Fields                                    | Wrapped by                                                                                                               |
| ------------------------ | ------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `account-key`            | Seal   | userId, method, unlockId                  | sealed to each certified unlock target: device unlock key, recovery-key or passkey target; or to a device being approved |
| `identity-key`           | Seal   | userId, method, unlockId                  | sealed to the recovery-key or a passkey target only (PKCS #8 bytes)                                                      |
| `identity-pq-key`        | Seal 2 | userId, method, unlockId                  | Seal 2 only, to the recovery-key or a passkey target only: the identity's 32-byte ML-DSA-65 seed                         |
| `unlock-target-key`      | GCM    | userId, method, unlockId, identityKeyHash | a target's private half (PKCS #8) under its secret: the recovery key or a passkey PRF output                             |
| `unlock-target-key` v2   | GCM    | version 1's, plus three hashes (below)    | a migrated target's ML-KEM-768 seed and ECDH private half under its secret (below)                                       |
| `encryption-private-key` | GCM    | userId, keyId                             | account key (PKCS #8 bytes)                                                                                              |
| `project-key`            | KW     | userId, projectId, keyEpoch               | sealed to a member; then the member's account key                                                                        |
| `version-key`            | KW     | projectId, keyEpoch, kind, versionId      | project key                                                                                                              |
| `dedupe-secret`          | KW     | projectId, keyEpoch                       | project key: the dedupe secret, carried across epochs                                                                    |
| `share-key`              | KW     | projectId, keyEpoch, shareId              | project key; it never encrypts content                                                                                   |
| `share-version-key`      | KW     | projectId, keyEpoch, shareId, versionId   | share key: a share snapshot's version key, for link visitors                                                             |
| `rejoin-psk`             | KW     | userId, projectId, keyEpoch               | account key: an MLS epoch's rejoin PSK, for an External Commit after losing MLS state                                    |
| `archived-project-key`   | KW     | projectId, archivedEpoch, underEpoch      | a later epoch's project key: an earlier project key; `archivedEpoch` must be below `underEpoch`                          |
| `previous-account-key`   | KW     | userId, generation, keySequence           | the new account key: the account key it replaced, so older account-key wraps stay reachable                              |

`version-key` accepts every project envelope kind, `project-info` and
`key-archive` included. Integer fields are u32 values encoded as u64.

A `rejoin-psk` wrap binds
the key epoch of the MLS epoch the PSK was exported in (group key epoch
base plus MLS epoch), not the MLS epoch: MLS epochs restart at 0 after an
identity-authorized group reset, so two generations' PSKs of the same MLS
epoch would otherwise share a context, and a server could serve one as the
other. The MLS epoch follows from the key epoch and the group's base.
`rejoin-psk` bound the MLS epoch until Phase 5, before any rejoin-PSK wrap
was stored.

Every unlock method is a public-key target (ADR-024, Unlock and devices), so
a rotation can re-seal a new account key to every target without knowing any
method's secret. Sealing is therefore limited to three purposes
(`SealContext`): the account key to a certified unlock target or a device
being approved, the identity key to the recovery-key or a passkey target
(its context schema has no device method), and a project key to a member.
Any other purpose is refused (`invalid-argument`). A target's own private
half is wrapped under the method's secret as `unlock-target-key`, whose
context binds the identity key hash, so a server cannot pair a genuine
target with an identity of its own.

Seal 2 (`sealKeyV2`, `openSealedKeyV2`) is the hybrid post-quantum seal for
`account-key`, `identity-key`, and `identity-pq-key` (`SealV2Context`).
Project keys use Seal 1 during stage (b). A project-key context passed to
Seal 2 is refused with `invalid-argument`. Its
recipient has two key pairs: a P-256 ECDH pair, as for Seal 1, and an
ML-KEM-768 (FIPS 203) pair from `generateMlKem768KeyPair`. The ML-KEM
private key is stored and handled as its 64-byte seed `d ‖ z`
(`ML-KEM.KeyGen_internal`), from which the decapsulation key is expanded
for each use; `mlKem768PublicKey(seed)` recomputes the 1184-byte public
key. Sealing takes both public keys; opening takes the ECDH private key (a
`CryptoKey` or an external host key, as for Seal 1), the seed and both
public keys, and refuses an ML-KEM public key the seed does not produce
(`invalid-argument`). In place of the seed, `mlKemSeed` may be an
`ExternalDecapsulationKey` the native host decapsulates with. It names the
host's own public key, which must equal the recipient's `mlKemPublicKey`
(`invalid-argument` otherwise, before the host is asked), and its 32-byte
secret is length-checked and wiped once used. An ML-KEM public key of the wrong size, or one that
fails FIPS 203's modulus check, is `malformed`. A record is at most 1088
bytes longer than Seal 1's limit. A reader picks the opener from the
version byte: `openSealedKey` refuses a Seal 2 as an unknown version
(`unsupported-version`, unchanged), and `openSealedKeyV2` refuses a Seal 1
as a known format given to the wrong reader (`malformed`). The client uses
Seal 2 for the switch and for post-floor account-key delivery. It imports
the format through the separate `@openzcad/crypto/post-quantum` entry.

### Post-quantum switch formats

ADR-024's per-account switch (stage (b)) uses two wrap contexts and one
check, exported from `@openzcad/crypto/post-quantum`. `pqSwitch.ts` and
`pqPostFloor.ts` use them for the switch, historical unlock and post-floor
credential flows. Every earlier purpose encodes and wraps byte for byte
as before.

- **`identity-pq-key`** is the identity's 32-byte ML-DSA-65 seed. It is
  sealed with Seal 2 only, and only to the recovery-key or a passkey target
  (its context schema has no device method). The secret is exactly 32
  bytes. Seal 1 refuses the purpose on sealing and on opening, and
  `wrapKey` and `unwrapKey` refuse it too (`invalid-argument`).
- **`unlock-target-key` version 2** wraps a migrated credential's target
  under the credential's secret. Its context is version 1's plus
  `version = 2` (a u32 field), `identityMlDsaKeyHash` (the SHA-256 of the
  identity's ML-DSA-65 public key, as the floor entry certifies it) and
  `floorEntryHash` (the floor entry's `deviceListEntryHash`). In version 2
  all three hashes must be 64 lowercase hex digits. A context without
  `version` is version 1, encoded as before; `version` with any value but
  2, or on any other purpose, is `invalid-argument`.
  - The record is Wrap 1 (AES-256-GCM, KEK label `v1 wrap
unlock-target-key`, as for version 1). Its plaintext is
    `64-byte ML-KEM-768 seed | PKCS #8 ECDH private key`.
    `wrapUnlockTargetKeyV2` and `unwrapUnlockTargetKeyV2` build and split
    it. A raw wrap under a version 2 context must carry more than 64 bytes.
  - The field sets differ, so the AAD differs: a version 1 wrap does not
    open under a version 2 context or the reverse, and a wrap made after
    one floor does not open with another floor entry hash or another
    identity ML-DSA key hash (`authentication-failed`).
- **The historical unlock's key check.** `checkHistoricalAccountKey(K₁,
commitment)` checks an account key opened from an un-migrated
  credential's retained Seal 1 record against the `accountKeyCommitment`
  of the last entry before the floor. The caller finds that entry in the
  verified chain; it is not the current head, whose commitment is K₂'s.
  A mismatch is `authentication-failed`: anyone can seal to a target's
  public key, so a key the signed entry does not commit to is not the
  account's. Passing the check makes K₁ historical, never current.

`wrapShareSnapshotKey` wraps a share snapshot's fresh version key twice:
under the project key for members (`version-key`, kind `share-snapshot`) and
under the share key for link visitors. Both wraps bind the snapshot's key
epoch and `versionId`, so neither can be replayed onto another snapshot.
`share-version-key` gained `keyEpoch` in Phase 5, before any code wrote
one. A link's share key is wrapped under each key epoch's project key
(`share-key`, one wrap per epoch, since the epoch is bound); `openShareKey`
unwraps it and checks it against the `shareKeyHash` the owner's grant
names (`context-mismatch` otherwise). No share context uses a counter that
restarts: key epochs rise across group resets, and a link id is never
reused (a tombstone is permanent). Blob keys are not wrapped; they travel
inside the project envelope. Unlock secrets are imported as non-extractable
HKDF keys, so a device key in IndexedDB never exposes its bytes. The passkey
PRF input is `passkeyPrfInput()`, a fresh copy on each call.

### Security notes

- **Seal 2 is a hybrid: it holds while either half holds.** ECDH P-256
  falls to a large quantum computer, and ML-KEM-768 is young. Seal 2's KEK
  is HKDF-SHA256 over both shared secrets (ECDH first), so recovering the
  key needs both: a quantum attacker who breaks ECDH still faces ML-KEM,
  and a flaw in ML-KEM or its JavaScript implementation still leaves ECDH.
  Every public input is bound: the ephemeral key, both recipient keys (the
  ML-KEM key as its SHA-256) and the ML-KEM ciphertext form the HKDF salt,
  and the ephemeral key, the ML-KEM ciphertext and the context are also in
  the AAD, so neither half can be swapped, re-targeted or replayed. ML-KEM
  decapsulation never fails: a tampered ciphertext yields the implicit-
  rejection secret, and AES-GCM then refuses it (`authentication-failed`).
  The ML-KEM implementation is pure JavaScript and does not claim
  constant-time execution; its secret operations run only on the recipient's
  own device, on keys that never leave it.

- **AES-KW integrity does not rely on the engine.** Playwright's Windows
  WebKit build skips RFC 3394's integrity check: an AES-KW unwrap under the
  wrong KEK, or of a tampered wrap, returns a zeroed key instead of
  throwing. Since the KEK carries the context, such an engine could detect
  neither a wrong context nor tampering. AES-KW is deterministic, so
  `unwrapKey` wraps the unwrapped key again under the same KEK and compares
  the result with the input in constant time, refusing any difference with
  `authentication-failed`. This covers every KW purpose. The wire format and
  the KW vectors are unchanged, and a test stubs a non-verifying engine to
  prove the refusal.

## Codes

- **Asset de-duplication:** lowercase hex HMAC-SHA256 keyed by a random
  per-project dedupe secret (`generateAssetDedupeSecret`,
  `importAssetDedupeSecret`). The secret is not derived from the project key,
  so hashes stay stable across epochs: it is carried into each new epoch
  wrapped under that epoch's project key (`dedupe-secret`, AES-KW). The hash
  is an index value stored beside the blob, never inside an envelope.
- **Key hash:** `publicKeyHash` is the full
  `SHA-256(label "v1 public key hash" | u8 key count | keys)`. Over the
  identity key it is the user's fingerprint (`identityFingerprint`).
  `contactVerificationCode` covers an identity key together with a 32-byte
  device-list head hash. Nothing people compare is
  shorter than 128 bits: the comparison code is 40 digits in eight groups of
  five (132.9 bits).
- **Project state code:**
  `SHA-256(label "v1 project state" | newest versionHash | u64 version | signer identity key hash)`,
  shown with `formatComparisonCode`.
- **Epoch binding:** `epochBinding(projectId, keyEpoch, epochAuthenticator)`
  is `SHA-256(label "v1 epoch binding" | u8 length + project id | u32 key epoch | u8 length + epoch authenticator)`,
  where the authenticator is the MLS `epoch_authenticator` (RFC 9420 §8.7,
  32–64 bytes) of the epoch whose exported key the version is written
  under. Every project envelope header carries it as `epochBindingHash`.
- **Device approval, scan form:** the new device shows `pk_new =
deviceKeysHash(signing, unlock)`, the `publicKeyHash` of both its public
  keys, as a QR code, and the approver checks the pair the server delivered
  with `verifyScannedDeviceKey([signing, unlock], scanned)`. Every approval
  function takes the key pair as an array and binds `pk_new` (32 bytes); a
  single raw key (65 bytes) is still bound as itself, so the two never
  collide.
- **Device approval, compare form:** the new device sends
  `SHA-256(label "v1 device approval commitment" | pk_new | n_new)` first. Only
  after it receives the approver's key and nonce `n_app` does it reveal
  `n_new`, which the approver checks against the commitment. Both show six
  digits: `SHA-256(label "v1 device approval code" | pk_new | pk_app | n_new | n_app)`
  read as a u32 modulo 10⁶. The commitment must be checked after the peer's
  key/nonce are fixed and before accepting the comparison. The six digits
  provide about a one-in-a-million active substitution chance per visible
  comparison attempt; they are not a long fingerprint or a guarantee across
  unbounded attempts.
- **Recovery key:** the 32-byte secret plus the first 3 bytes of its SHA-256,
  as 56 Crockford base32 characters in hyphenated groups of four. Parsing
  ignores case, spaces and hyphens and reads O as 0 and I or L as 1.

## Device lists

A user's device list is a hash chain of entries signed by their identity key
(`v1 device list signature`, `u8 1 | r ‖ s`). Each entry is a full snapshot:

```
"OZD" | u8 1 | u32 sequence | u8 (0|32) + previous entry hash | u8 length + user id
| u64 issuedAt | u8 (0|32) + replaced identity key hash | 65-byte encryption key
| 32-byte account key commitment
| u16 count + devices by id (u8 length + id, u8 length + UTF-8 label, 65-byte signing key, 65-byte unlock key, u64 addedAt)
| u16 count + unlock targets by id (u8 kind 1 recovery-key / 2 passkey, u8 length + id, 65-byte key, u64 addedAt)
| u16 count + revocations by kind, then id (u8 kind 1 device / 2 unlock target, u8 length + id)
```

Version 2 adds `u8 length + replacement device id` (0 for none) after each
revocation id. A device revocation may name the device that replaces it
(`replacedBy`, which must be live in the same entry); an entry uses version
2 exactly when one does, so each entry has one encoding and version 1 lists
verify unchanged. `verifyDeviceList` reports the replacement on the revoked
record. `accountKeySequence` names an account key by the entry that first
committed to it, which is the `keySequence` of its `previous-account-key`
wrap.

`deviceListEntryHash` is `SHA-256(label "v1 device list entry hash" | entry)`.
`accountKeyCommitment` is `SHA-256(label "v1 account key commitment" | key)`;
every unlock checks the opened account key against it. `verifyDeviceList`
enforces, oldest first: canonical bytes, the identity signature, sequence 0
then +1 with the previous hash, one user, real P-256 points, exactly one
recovery-key target fixed for the life of the identity, an explicit
revocation for anything dropped, a rotated encryption key and account key in
any entry that revokes, and no revoked id or key (or replaced encryption or
account key) ever returning. With a pin (identity key hash, sequence, entry
hash) it refuses another identity (`context-mismatch`) and a list that does
not contain the pinned entry (`chain-broken`). `nextDeviceListEntry` builds
the next entry from a verified head.

Four statements travel beside lists. An identity transition (`"OZT"`) names
the old identity hash, the new identity key and its first entry's hash, and
is signed by the old identity or a device it certified; it proves nothing to
contacts. A device approval grant (`"OZG"`) is signed by the approving
device's key and names the approved device's `pk_new`, the identity and the
device-list head the new device should pin, and whether it was certified
(`"OZG" | u8 version | u8 length + user id | 32-byte pk_new | u8 length +
device id | 32-byte identity key hash | u32 head sequence | 32-byte head hash
| u8 certified | 32-byte approver key hash | u64 issuedAt`, signed with `v1
device approval grant signature`). Version 2 appends the approver's newest
contacts head, which the approved device pins so a server cannot show it an
older contacts list (ADR-024, verified pins): `u8 flags (1 head present, 2
confirmed) | head present only: u32 contacts sequence | 32-byte contacts
entry hash`. No head means the approver has seen the list only empty;
confirmed means the approver's own pin descends from a trusted start
(setting up the identity, or an earlier approval) rather than only from the
server, and the approved device inherits it. Version 1 grants from older
builds still decode, with no contacts head; a grant built without one is
encoded as version 1, byte for byte. Builds that know only version 1 refuse
a version 2 grant (`unsupported-version`), so an approving device on this
build cannot approve one still running an older page until it reloads.
Revocation cutoffs (`"OZR" | u8 1 | u8 length + user id | u32 generation |
u32 entry sequence | 32-byte entry hash | u64 issuedAt | u16 count + (u8
length + project id, u64 cutoff epoch) by project id`, signed with `v1
revocation cutoffs signature`) are signed by the identity key at a device
removal and name, per project, the first epoch the revoked device must not
know. `verifyRevocationCutoffs` requires the identity signature, the list's
user and generation, and an entry of that list, by sequence and hash, that
revokes a device. Phase 4 stores and enforces them. A solo group reset
(`"OZX" | u8 1 | u8 length + user id | u32 generation | u32 entry sequence
| 32-byte entry hash | u8 length + project id | u32 prior group generation
| u64 prior key epoch | u64 issuedAt`, signed with `v1 group reset
signature`; decision D9) is signed by the identity key and names the
replaced group's generation and newest key epoch, so the new group's key
epochs continue after it (decision D10).
Version 2 appends a 32-byte `authorityHash`, binding the prior immutable
MLS roots and exact terminal state approved by that identity. Omitting it
preserves version-1 bytes. Reset roots carry that signed proof and the
previous GroupInfo; ordinary historical reads do not trust a retired
device's unpinned record without the identity's explicit approval.

Revocation-cutoffs version 2 adds a fixed head slot after each cutoff epoch:
`u64 document version | 32-byte version hash`. A zero document version marks
an absent head and requires zero hash bytes. Version 1 has no head slots and still
decodes; an encoder uses v2 if any cutoff carries a head. `verifyRevocationCutoffs`
authenticates these slots with the same identity signature and device-list
entry checks as the epoch fence.

## Post-quantum account records

ADR-024's stage (b) formats (Hybrid signatures; Per-account switch and the
PQ floor; Per-credential migration), in `devices-pq.ts` and exported from
`@openzcad/crypto/post-quantum` only, because they verify hybrid signatures
and so reach ML-DSA. `devices.ts` stays in the index and imports nothing
post-quantum; it only exposes its codec helpers and a chain-verification
core (`verifyDeviceListChain`) internally. The client switch, post-floor
flows and device approvals (`pqSwitch.ts`, `pqPostFloor.ts` and
`pqDeviceApproval.ts`) and the Worker use these records.

**Post-quantum public keys.** A device list certifies each post-quantum key
by `pqPublicKeyHash` = `SHA-256(label "v1 <algorithm> public key hash" |
key)`, the algorithm being `ML-DSA-65` (1952-byte keys) or `ML-KEM-768`
(1184 bytes). The keys themselves are stored and served as content-addressed
records, addressed by that hash:

```
"OZQ" | u8 1 | u8 algorithm (1 ML-DSA-65, 2 ML-KEM-768) | public key
```

`verifyPqPublicKeyRecord(record, { algorithm, keyHash })` returns the key
only when the record is canonical, of that algorithm, and hashes to the
certified value (`context-mismatch` otherwise); an ML-KEM key must pass the
FIPS 203 modulus check (`malformed`).

**Device-list version 4.** Hybrid signed by the identity pair (`v2 device
list hybrid signature`), and a superset of versions 1–3:

```
"OZD" | u8 4 | u32 sequence | u8 (0|32) + previous entry hash | u8 length + user id
| u8 length + realm (0 for none) | u64 issuedAt | u8 (0|32) + replaced identity key hash
| 65-byte encryption key | 32-byte account key commitment | 32-byte identity ML-DSA key hash
| u16 count + devices by id (u8 length + id, u8 length + label, 65-byte signing key,
    65-byte unlock key, u64 addedAt, u8 0 pending | 1 + 32-byte ML-DSA key hash + 32-byte ML-KEM key hash)
| u16 count + unlock targets by id (u8 kind, u8 length + id, 65-byte key, u64 addedAt,
    u8 0 un-migrated | 1 + 32-byte ML-KEM key hash)
| u16 count + revocations by kind, then id (u8 kind, u8 length + id, u8 length + replacement id, 0 for none)
| u8 0, or 1 on the floor + (u8 0 empty contacts | 1 + u32 contacts sequence + 32-byte inner entry hash)
    + u16 count + historical wraps by target id (u8 length + id, 32-byte record hash)
```

- The **PQ floor** is an identity's first version 4 entry, and only it
  carries the floor fields. It names the contacts list's **inner** chain
  head at the switch (sequence and inner entry hash, as pins name it; no
  head means the list is empty) and one **historical wrap** per
  un-migrated unlock target: `historicalWrapHash` =
  `SHA-256(label "v1 historical wrap hash" | Seal 1 record)` of the
  retained `account-key` record. The floor's previous entry is the last
  pre-floor entry, whose account key commitment is K₁'s, so the wraps are
  bound to it through the chain rather than by a separate field.
- A **pending** device (flag 0) had not announced post-quantum keys at the
  switch: it stays listed, and `certifiedPqDevice` refuses it as a signer
  of new account-scoped data. An **un-migrated** target (flag 0) has only
  the historical unlock. The recovery-key target is migrated in every
  version 4 entry, since the switch requires it.
- The encryption key stays in the format, although nothing uses it, so the
  classical rule that it rotates with the account key keeps applying.
- Encoders: `encodePqDeviceListEntry`, `signPqDeviceListEntry(identityPair,
entry)`. The classical `encodeDeviceListEntry` refuses an entry carrying
  version 4 fields rather than silently drop them, and the classical
  decoder and `verifyDeviceList` refuse version 4 (`unsupported-version`),
  so a client that predates the floor fails closed.
- A version 4 device label may not start with U+FEFF: the UTF-8 decoder
  strips a leading byte-order mark, so such an entry would sign bytes that
  never decode canonically. The encoder refuses it (`invalid-argument`).
- A version 4 entry at the 64-device, 16-target cap with 128-byte ids,
  64-byte labels, 15 un-migrated targets and their historical wraps is
  31 474 bytes, inside `MAX_DEVICE_LIST_ENTRY_BYTES` (32 KiB).
- Both verifiers check every chain item's length before copying any of
  them: an entry over `MAX_DEVICE_LIST_ENTRY_BYTES` or a signature over
  4 KiB (above every signature version) is `limit-exceeded`. Each version's
  exact signature length is checked when it is verified, so the classical
  verifier still reports a hybrid signature as `unsupported-version`.

**Verifying a switched list.** `verifyPqDeviceList(identityKey, chain, {
pin?, realm?, marker?, identityMlDsaPublicKey?, replacement?,
markedIdentityPin? })` applies every
`verifyDeviceList` rule, verifies entries before the floor (versions 1–3)
under version 1 signatures and every entry from the floor on under a hybrid
signature, and adds:

- version 4 never reverts to a classical entry, and its first entry is a
  floor that rotates the account key; there is one floor per identity;
- the identity's ML-DSA key hash is the same in every version 4 entry, and
  the key passed must hash to it (`context-mismatch`; required once a
  version 4 entry appears, `invalid-argument`);
- a version 4 first entry (a new or replacement identity) is itself a
  floor, with an empty contacts list and nothing pending or un-migrated;
- a device or target first listed from the floor on carries post-quantum
  keys; a pending device or un-migrated target may later gain them in
  place (the returning device's new keys replace its pending row), and once
  certified a post-quantum key never changes, never moves to another
  device or target, and is never the identity's.

A client whose pin predates the floor therefore checks its pin to the floor
classically, then hybrid. The result carries `floor` (sequence, entry hash,
contacts head, historical wraps and the pre-floor entry), each device's
`pq` hashes (null before the floor or while pending), the certified identity
ML-DSA key, and the `marker` to persist.

**Anti-downgrade marker.** `PqFloorMarker` is `{ userId, floorSequence,
floorEntryHash, identityKeyHash, identityMlDsaKeyHash }`, kept apart from the
pin and keyed by user. `checkPqFloorMarker(list, marker)` refuses, with
`chain-broken`, a list of the marked identity that does not contain that
floor by sequence and hash with the same ML-DSA key, even when the pin was
lost, and a list of any other identity. It returns the marker to keep.

An identity change under a marker needs proof, or a server could replay a
retired identity's authentic chain (itself starting at a floor) to a
browser that kept the marker but lost its pin.
`checkPqIdentityReplacement(list, { marker, pin? }, replacement?)` (and
the `replacement` and `markedIdentityPin` options, applied with `marker`)
accepts a list of another identity only with `PqIdentityReplacement`
`{ transition, signer, previousList? }`: a version 2 identity transition,
verified by `verifyIdentityTransitionForFloor` against the marker, that
names the list's identity key, its ML-DSA key hash and its first entry's
hash, which must be a floor. It is signed by the marked identity pair, or
by a device that is live with certified post-quantum keys at the head of
the marked identity's list. `previousList` (`PqPreviousDeviceList`)
carries that list as raw signed data, `{ identityKey,
identityMlDsaPublicKey, chain }`, never a verified result: the check
verifies it itself with `verifyPqDeviceList`, through the trusted pin and
under the marker (the same user, identity key hash, ML-DSA key hash and
floor), and reads the signer's status only from that result. The marker says nothing about freshness, so
without the pin a server could show the prefix ending at the floor, before
the entry that revoked the signing device. A device-signed transition with
no pin is therefore refused, and the user re-verifies the account out of
band; a transition by the marked identity pair needs neither list nor pin.
Anything else is `chain-broken`; for the marked identity it is
`checkPqFloorMarker`.

Trusted and untrusted inputs stay apart. The marker and the pin
(`PqMarkedIdentityState`, or `marker` and `markedIdentityPin`) are this
client's own persisted state; the proof is untrusted, usually from the
server, and carries no pin (a `pin` field on it is ignored). The proof is
read once, before the first await: its transition statement (1 KiB),
signature (4 KiB), keys (65 and 1952 bytes) and previous list (the
device-list entry, count and size limits) are checked against fixed
ceilings and then copied. It is decoded and checked only on an identity
change, so a proof that cannot be read (a throwing getter, wrong types, an
oversized field) never affects a list of the marked identity; on an
identity change it is refused (`limit-exceeded` for an oversized
transition or signature, `malformed` for a key, `invalid-argument` for
wrong types, otherwise `chain-broken`).

**Historical unlock.** `verifyHistoricalWrap(list, targetId, record)` checks
a fetched Seal 1 record against the historical wrap the floor names for a
still live, un-migrated target and returns the pre-floor entry's account key
commitment, which the opened K₁ must match (not the head's).

**PQ key announcement** (classical by design, version 1 signature by the
device's existing ECDSA key, `v1 PQ key announcement signature`):

```
"OZP" | u8 1 | u8 length + user id | 32-byte identity key hash | u8 length + device id
| 32-byte device signing key hash | 32-byte ML-DSA key hash | 32-byte ML-KEM key hash | u64 issuedAt
```

`verifyPqKeyAnnouncement(signed, list)` requires a live device with that id
and signing key, and refuses any announcement once the list has a floor
(`context-mismatch`): after the switch a pending device upgrades only
through approval or its own unlock, both hybrid, so a classical signature
never chooses keys for new data. It carries no ML-DSA proof of possession;
the ADR makes the announcement classical.

**Hybrid forms of the account-scoped statements**, and the floor rule that
decides which form a reader accepts (version 1 only for data the floor does
not predate):

| Statement                       | Hybrid form                                                                                                                                                                                                                                    | Verifier and rule                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| device-list entry               | version 4, above                                                                                                                                                                                                                               | `verifyPqDeviceList`: classical before the floor, hybrid from it                                                                                                                                                                                                                                                                          |
| identity transition (`"OZT"`)   | version 2: version 1's fields, then `32-byte new identity ML-DSA key hash \| 32-byte signer ML-DSA key hash`; signed by the old identity pair or a device pair it certified                                                                    | `verifyIdentityTransitionForFloor(signed, signerKeys, oldMarker)`: version 1 only when the old identity never switched, version 2 only when it did; an identity signer must be the marked pair                                                                                                                                            |
| device approval grant (`"OZG"`) | version 3: version 2's fields with `pk_new` version 2 (`deviceKeysHashV2`), then `u32 floor sequence \| 32-byte floor entry hash \| 32-byte identity ML-DSA key hash \| 32-byte approver ML-DSA key hash`; signed by the approving device pair | `verifyDeviceApprovalGrantForFloor(signed, approverKeys, { marker, exchange, deviceKeysHash })`: version 3 after a hybrid exchange, versions 1–2 after a classical one; versions 1–2 also refused when the receiving device has a marker; a version 3 grant for the marked identity must carry the marked floor; `pqFloorMarkerFromGrant` |
| revocation cutoffs (`"OZR"`)    | the same statement bytes under a hybrid signature by the identity pair                                                                                                                                                                         | `verifyRevocationCutoffsForFloor(signed, list, expected)`: hybrid once the list has a floor; version 1 only for cutoffs naming an entry before the floor                                                                                                                                                                                  |

`pk_new` version 2 is `SHA-256(label "v2 device keys hash" |
publicKeyHash(signing key, unlock key) | pqPublicKeyHash(ML-DSA key) |
pqPublicKeyHash(ML-KEM key))`, so the comparison code covers all four keys
and its post-quantum parts are the hashes the list certifies. A version 3
grant's floor is at or before its head. Version 1 after the floor is
`authentication-failed`; a hybrid statement without a floor has no
certified ML-DSA key and is `context-mismatch`; a hybrid signature where a
version 1 one is due, or the reverse, is `unsupported-version`. The grant
version must match the approval exchange the device ran, marker or not:
after an exchange whose comparison code committed to all four keys
(`exchange: 'hybrid'`, `pk_new` version 2) a classical grant is
`authentication-failed`, and after a classical one a version 3 grant is
`context-mismatch`; the grant must name the exchange's `deviceKeysHash`.
A device that is approved fresh through a classical exchange has no
marker, so it cannot tell a classical grant from a downgrade: that is the
ADR's first-sight limit, narrowed by the comparison code.

Project-scoped kinds (group resets, MLS statements, share links,
invitations, envelopes and the version log) stay version 1 and are
untouched. Hybrid contacts lists and the `unlock-target-key` version 2
context are described with their formats. The stage (b) client and Worker
enforce Seal-2-only delivery of post-floor account keys.

## Contacts lists

A user's verified pins for other people's keys (ADR-024, Version integrity)
live in an identity-signed, hash-chained contacts list, so a server cannot
roll a verified pin back to a key that was since replaced:

```
"OZK" (4f 5a 4b) | u8 version = 1 | u32 sequence | u8 (0|32) + previous entry hash
| u8 length + user id | u64 issuedAt | u8 action | u8 length + contact user id
| 32-byte contact identity key hash
| verify and advance only: u32 device-list sequence | 32-byte device-list entry hash
```

Actions are 1 `verify` (the user compared `contactVerificationCode` over the
contact's identity key and device-list head, and pins both), 2 `advance`
(moves a verified contact's pinned head forward), 3 `key-changed` (the
verified identity was replaced; the contact is unverified again) and 4
`untrust`. Only a verified contact can advance, change or be untrusted, and
only under the identity it was verified with; a contact verified under one
identity must have its key change recorded before another identity is
verified. An entry's hash is `SHA-256(label "v1 contacts entry hash" |
entry)`, and the identity key signs `label "v1 contacts list signature" |
entry` (`u8 1 | r || s`). `verifyContactsList` checks the whole chain under
the identity key and, with a pin, refuses a rolled-back or forked list
(`chain-broken`) or another identity (`context-mismatch`).
`contactDeviceListPin` turns a verified contact into the `DeviceListPin`
their device list must extend.

The optional `signaturesFrom` index skips signature work only for an earlier
prefix the caller has already authenticated. The Worker uses this while
checking an append to stored, previously verified entries. It still checks
canonical entries, linkage and transitions across the full chain. A browser
must use the default zero for a server-provided chain; a positive index does
not authenticate an untrusted prefix.

### Hybrid contacts lists after the PQ floor

After an account's post-quantum floor (ADR-024, Per-account switch and the
PQ floor), every new contacts entry and sealed contacts record carries a
hybrid signature by the identity pair (Hybrid signatures, above), with kind
`contacts list` or `sealed contacts list`. The functions are
`signContactsEntryHybrid`, `signSealedContactsRecordHybrid` and
`sealContactsEntriesHybrid`.

- **Only the signature changes.** The entry and record layouts, their
  version bytes, `contactsEntryHash`, `sealedContactsRecordHash`, every pin
  and the device-approval contacts head are unchanged. The signature's
  version byte is the new form, and the hybrid label keeps a stripped ECDSA
  half from passing as version 1. A version 1 reader refuses a hybrid
  signature as an unknown version (`unsupported-version`), so an
  out-of-date client fails closed.
- **The floor binding.** `ContactsFloor` is `{ head: { sequence,
innerEntryHash } | null }`. It names the head of the inner entry chain
  at the switch, not a sealed record, so a reseal keeps it valid.
  `contactsFloorOf(list)` gives it for a verified list, or for no list.
- **Verification.** `verifyContactsListHybrid`,
  `verifySealedContactsChainHybrid` and `verifySealedContactsListHybrid`
  take both identity public keys and the floor.
  - Entries and records up to and including the floor's head may carry a
    version 1 or a hybrid signature. Every later one must be hybrid. A
    version 1 signature there is `authentication-failed`, since it is
    exactly what a forger of ECDSA alone could write. An unknown version
    is `unsupported-version`.
  - A sealed record's sequence is its entry's, so the Worker applies the
    same rule to records it cannot open. The rule, and each signature's
    exact length for its version, also apply to the prefix that
    `signaturesFrom` skips, so a list a store accepts is one a full read
    accepts too.
  - The list must contain the floor's head. A list that ends before it, or
    whose entry at that sequence has another hash, is `chain-broken`.
    Without the account key, `verifySealedContactsChainHybrid` checks only
    that the chain reaches the head's sequence; the Worker's fence checks
    the stored head record instead.
  - The identity ML-DSA key is the one the floor entry certifies by hash;
    the caller checks it against that hash.
- **An empty list at the floor** (`{ head: null }`) means nothing predates
  it: every entry, from sequence 0, must be hybrid. `contactsFloorEntryCount`
  gives the row count the floor append is fenced on: the head's
  `sequence + 1`, or 0 for an empty list.
- **Resealing.** A reseal after the floor (`sealContactsEntriesHybrid` with
  `previous: null` and every entry) writes hybrid records throughout,
  pre-floor positions included, and keeps verifying against the same floor
  and pin. A list whose pre-floor records were resealed with version 1
  signatures before the switch also verifies.
- These verifiers are for switched accounts only, so the floor is required
  (`invalid-argument` without one). An account without a floor keeps the
  version 1 verifiers.

## MLS authority manifests and account trust

`mls-authority.ts` encodes bounded canonical JSON (at most 768 KiB), refusing
unknown fields, noncanonical encodings and malformed group/reset metadata.
An owner device signs an `MlsAuthorityManifest` with the `mls authority manifest`
statement label. It binds the project, verified owner identity hash, immutable
generation roots (`generation`, `keyEpochBase`, `groupInfo`), optional reset
proofs and terminal predecessor GroupInfos, optional owner checkpoint, and
signer device id. `verifyMlsAuthorityManifest` authenticates the supplied
signing key; callers must establish that key's owner/device certification and
independent project-owner intent. `verifyMlsAuthorityReset` checks each
identity-authorized generation transition.

`MlsAuthorityTrust` additionally binds the account, monotonically increasing
sequence, account-key generation/sequence and exact accepted terminal MLS
state (`latestKeyEpoch`, `latestGroupInfo`). `signMlsAuthorityTrust` authenticates
its canonical record with an account-key-derived HMAC and a device signature;
`openMlsAuthorityTrust` verifies both, and `verifyMlsAuthorityTrustSigner`
allows signer verification before opening the account key. Authenticating
these records does not prove freshness: application compare-and-swap pins,
independent roots and exact native MLS transcript/tree replay remain required.

## Share links

`verifyShareAuthority` requires a delegation already authenticated by
`verifyShareDelegation` against the independently verified owner's identity
and the verifier's current time. Passing an unverified decoded delegation
does not establish its authority; application/visitor callers enforce that
ordering before using the authority's device keys.

ADR-024, Sharing and collaboration. A link is
`#share=<token>.<key>.<owner>`: `<key>` is the 32-byte share key and
`<owner>` the owner's `identityFingerprint` (`publicKeyHash` of the
identity key). The share key never encrypts content; it wraps each share
snapshot's version key (`share-version-key`). Its hash is
`shareKeyHash(key) = SHA-256(label "v1 share key hash" | key)`.

Four stored signed statements, each `magic | u8 version = 1 | …`, canonical (one
encoding; lists sorted and without duplicates), with a signature
`u8 1 | r || s` over `label "v1 <kind> signature" | statement`:

| Statement (kind)                                | Signed by                            | Bytes after `magic \| u8 1`                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"OZS"` share delegation (`share delegation`)   | the owner's identity key             | 32-byte owner identity key hash \| u32 sequence \| u64 issuedAt \| u64 expiresAt \| u8 count (1–64) + 65-byte device signing keys, bytewise sorted                                                                                                                                                                                                   |
| `"OZA"` share-authority (`share authority`)     | an owner device the delegation names | u8 len + project id \| u8 len + link id \| 32-byte share key hash \| u8 mode (1 view, 2 tweak, 3 frozen: view only, the snapshot is the finished model without its history) \| 32-byte owner identity key hash \| u32 sequence \| u64 issuedAt \| u64 expiresAt \| 32-byte signer key hash \| u16 count (1–2048) + 32-byte author key hashes, sorted |
| `"OZL"` link grant (`share link grant`)         | an owner device                      | u8 len + project id \| u8 len + link id \| 32-byte share key hash \| u8 mode \| u32 key epoch \| u64 issuedAt \| 32-byte signer key hash                                                                                                                                                                                                             |
| `"OZY"` link tombstone (`share link tombstone`) | an owner device                      | u8 len + project id \| u8 len + link id \| u32 key epoch \| u64 issuedAt \| 32-byte signer key hash                                                                                                                                                                                                                                                  |

A fifth, `"OZW"` share-key wrap (`share key wrap`), is never stored: a
certified owner or editor device signs `u8 len + project id | u8 len + link
id | u32 key epoch | u8 len + wrap` when it stores a link's share key under
an epoch's project key, and the server rebuilds the bytes from the request
and checks the signature against that device's current certified key
before keeping the first wrap for the epoch.

A sixth, `"OZF"` link forget (`share link forget`), is never stored either:
a certified owner device signs `u8 len + project id | u8 len + link id |
u32 key epoch` (the project's current key epoch) when it asks the server to
forget a link it tombstoned, and the server rebuilds the bytes from the
request, refuses any other epoch than the current one and checks the
signature against that device's current certified key before dropping the
link's snapshot, key wraps and statement, so an owner device removed while
its session stays signed in cannot break the links. The link id binds the
signature to one link (ids are never reused).

A seventh, `"OZN"` link registration (`share link registration`), is never
stored either: a certified owner device signs `u8 len + project id |
u8 len + link id | 32-byte token hash | u8 mode | 32-byte share key hash |
32-byte owner identity key hash | u32 key epoch | u8 len + wrap` (the token
hash the server keeps, the project's current key epoch and the share key
wrapped under its project key) when it asks the server to register a link
it granted, and the server rebuilds the bytes from the request, refuses any
other epoch than the current one and checks the signature against that
device's current certified key, fenced on that device list's head, before
storing the link and its first wrap. An owner device removed while its
session stays signed in cannot register links, nor fill the project's
live-link limit.

Key hashes are `publicKeyHash` of a device signing key, as
`DeviceRecord.signingKeyHash` names it. Statements a visitor sees name no
user id. Times are Unix milliseconds:

- A **delegation** lasts at most 30 days (`expiresAt - issuedAt`), a
  **share-authority statement** at most 7. Encoding refuses longer
  (`invalid-argument`), decoding too (`malformed`). A verifier refuses one
  at or past `expiresAt`, or issued more than `SHARE_CLOCK_SKEW_MS` (10
  minutes) after its `now`.
- The delegation carries the device keys whole, so a visitor needs no
  device list; the statement names its signer and the authors by hash.
- A **grant**'s key epoch is the project key epoch it was made in; a set
  never holds an entry from a later epoch than its version, and a resolver
  can judge a revoked owner device's entries against its revocation cutoff.

`verifySharedSnapshot` is the visitor's check, in the ADR's order: the
served identity key hashes to `<owner>`; the delegation is identity-signed
and valid now; the statement's signer is a delegated key; the statement's
signature, validity now, owner, and share key hash (it must be the link's
key); the snapshot's signing key is one the statement names; the snapshot
signature; and the envelope is a `share-snapshot` of the statement's
project. Only then does the visitor unwrap the version key with the share
key and call `decryptProjectEnvelope`. The snapshot comes with its author's
public key, since the statement names authors only by hash.

`verifyShareLinkSet(set, { projectId, keyEpoch, resolveOwnerKey,
seenTombstones, previous, authorIsOwner })` checks a document's link set:
each grant and tombstone is for this project, from no later epoch than the
version, and signed by the owner key `resolveOwnerKey` returns for its
signer hash; no granted id is tombstoned, in the set or among
`seenTombstones`; with `previous` (the parent's verified set), no
tombstone is dropped and, unless `authorIsOwner`, the set is unchanged
(`sameShareLinkSet`). Refusals are `ShareLinkError`s with a `reason`
(`owner-mismatch`, `delegation-signature`, `delegation-expired`,
`delegation-not-yet-valid`, `signer-not-delegated`, `authority-signature`,
`authority-expired`, `authority-not-yet-valid`, `link-mismatch`,
`author-not-named`, `author-not-owner`, `snapshot-signature`, `snapshot-mismatch`,
`unknown-signer`, `grant-signature`, `tombstone-signature`,
`grant-mismatch`, `tombstoned`, `tombstone-dropped`, `changed-by-editor`).
Their `code` is `authentication-failed` for a bad signature or an
unauthorized signer, `chain-broken` for a dropped tombstone, and
`context-mismatch` otherwise, expiry included.

## Project invitations

An invitation to an encrypted project (ADR-024, Sharing and collaboration;
Phase 5) is a statement the owner's certified device signs with
`v1 project invitation signature`:

```
"OZI" (4f 5a 49) | u8 version = 1 | u8 length + project id | u8 length + invitation id
| u8 length + inviter user id | 32-byte invitee email hash | u8 role (1 editor, 2 viewer)
| u64 issuedAt | u64 expiresAt | u8 length + signer device id | 32-byte signer key hash
```

`invitationEmailHash(email)` is `SHA-256(label "v1 invitation email hash" |
UTF-8(lowercase(trim(email))))`, so the statement and the server's stored
invitation hold a hash, not the address. An invitation lasts at most seven
days. `verifyProjectInvitation(signed, signerKey, { now, expected })` takes
the signing device's key from the owner's verified device list and checks,
in order, canonical bytes, that the key's `publicKeyHash` is the named
signer, the signature, `now` within `[issuedAt - 10 min, expiresAt)`, then
the expected project, invitation, inviter and email hash. Refusals are
`ProjectInvitationError`s with a `reason` (`signature`, `signer-mismatch`,
`expired`, `not-yet-valid`, `context-mismatch`).

Version 4 is a renewal (ADR-024 amendment 2026-11-25): after the signer key
hash it carries `u64 chainIssuedAt | u8 identity flag [| identity key hash] |
u8 link flag [| link token hash]`. `chainIssuedAt` is the first statement's
issuance, kept by every renewal; no statement may expire more than 30 days
after it (`MAX_PROJECT_INVITATION_CHAIN_MS`), which encoding and decoding
both enforce. Versions 1 to 3 are a chain of one
(`invitationChainIssuedAt(value)` is their `issuedAt`).

## Live agent channel

`agent-channel.ts` (on the `@openzcad/crypto/post-quantum` entry) is the end-to-end
encrypted pipe between `openzcad-mcp --live` and the app tab for the live
agent bridge (roadmap L21). Its three-message handshake is a hybrid of
ephemeral ECDH P-256 and ML-KEM-768, combined as in Seal 2, with a 256-bit pairing
secret from the connect link's fragment and the transcript hash mixed into
the key schedule. Both sides confirm the keys. Frames use direction-separated AES-256-GCM
keys and strict sequence numbers, with an authenticated close. Any replayed,
reordered, truncated, oversized, reflected or altered frame ends the session
with an `AgentChannelError`. The
[protocol specification](../../docs/plans/l21-agent-channel-protocol.md)
gives the message formats, key schedule, labels and refusal order.

## Tests

`vectors.test.ts` holds fixed vectors built from injected keys, blob ids, IVs,
ephemeral keys and timestamps, including version 1 and 2 device-list
entries, a recorded revocation-cutoffs signature, a contacts entry with a
recorded identity signature, a paired approval commitment, the project-info and key-archive kinds, the three
project-data wraps, an epoch binding, a version log record, a key archive
body, and the share-link formats: a share key hash, a delegation, a
share-authority statement, a grant and a tombstone with recorded signatures
checked by raw WebCrypto, a version 2 document body, and the `share-key` and
`share-version-key` wraps, and an invitation email hash and statement with a
recorded signature. It also re-derives the nonce layout, both envelope classes, the content
blob hash, the wrap and the epoch binding with raw WebCrypto. A
change to a vector is a format change and needs a new version byte.
The [shared Seal 2 vectors](../../apps/desktop/device-keys/src/seal2_vectors.txt)
pin the account-key and identity-PQ-key records and their intermediate
values. The noble and WebCrypto checks in
[`test/seal2-interop.test.ts`](../../test/seal2-interop.test.ts),
the desktop device-key crate's RustCrypto test, and the
[standard-library Go checker](../../tools/seal2-check/README.md) open the
same records and reject the same negative cases. Run the Go checker with
`pnpm check:seal2-interop` from the repository root. `ml-kem.test.ts` checks
the ML-KEM-768 dependency
against NIST ACVP known answers (key generation from the seed,
encapsulation with fixed randomness, decapsulation including implicit
rejection, and the encapsulation-key check), trimmed from the ACVP-Server
`ML-KEM-keyGen-FIPS203` and `ML-KEM-encapDecap-FIPS203` files into
`ml-kem-768-acvp.json`. `vectors.test.ts` pins a hybrid signature too (a
recorded ECDSA half by the fixed identity key, and the ML-DSA half for a
fixed seed and signing randomness) and checks both halves with raw
WebCrypto and the FIPS 204 functions. `ml-dsa.test.ts` checks the ML-DSA-65
dependency against NIST ACVP known answers (key generation from the seed,
deterministic and hedged signing through the internal and the pure
interface with a context string, and verification of valid and modified
signatures), trimmed from the ACVP-Server `ML-DSA-keyGen-FIPS204`,
`ML-DSA-sigGen-FIPS204` and `ML-DSA-sigVer-FIPS204` files into
`ml-dsa-65-acvp.json`.
`vectors.test.ts` also pins the post-quantum account records: key hashes
and a key record, a version 4 floor entry re-derived field by field, a
version 4 genesis verified under a hybrid signature by the fixed identity
pair, a PQ key announcement, a version 2 identity transition, `pk_new`
version 2 and a version 3 approval grant. `devices-pq.test.ts` covers their
round trips and refusals (version 1 after the floor, a stripped or altered
half, the wrong signer pair, a missing or uncertified post-quantum key, a
list that does not extend the floor, a marker without a pin, a replacement
genesis that is not version 4, an identity change without a verified
transition or with a forged, foreign or mismatched one, a device-signed
transition without a pin or with a list that stops before the signer's
revocation, a pin on the untrusted proof, an oversized, detached or
unreadable replacement proof, a replay of a retired identity, a grant that does not match its exchange, a pending
signer, an oversized entry or signature, a label starting with a
byte-order mark) and the entry size at the device and target cap.
`vectors.test.ts` also pins a hybrid contacts entry (the contacts v1 vector
entry, unchanged, with a recorded ECDSA half and a fixed ML-DSA half, both
checked with raw WebCrypto and the FIPS 204 functions), the canonical
`identity-pq-key` and `unlock-target-key` version 2 contexts (computed
from the documented layout in Python), a fixed `unlock-target-key` version
2 wrap opened with raw WebCrypto, and a fixed Seal 2 of an identity ML-DSA
seed re-opened from raw WebCrypto and the FIPS 203 functions.
`fuzz.test.ts` mutates valid inputs, hybrid signatures and their public
keys, version 4 entries and switched lists, post-quantum key records and
the new statements, hybrid contacts lists under a floor,
`unlock-target-key` version 2 wraps and `identity-pq-key` seals, version
log records, contacts entries,
share-link statements and bodies (version 2 included) and invitation
statements, and requires every parser to fail only with `E2eeError`. Functions that inject keys or randomness (`…With`,
`envelopeKeyFromBytes`) are test-only and are not exported from the package
entry.

### Real browsers

The Vitest suites run on Node's WebCrypto. `browser/scenarios.ts` runs the
package on each browser engine's own WebCrypto and web streams instead:
project envelopes and content blobs over many chunks (one-shot, incremental
writer and reader, and streams, with and without gzip), tampering, truncation
and a gzip bomb; AES-KW and AES-GCM wraps, including a PKCS #8 private key
and a non-extractable unlock key, and the refusals of every AES-KW purpose;
sealing and opening, Seal 1 and the hybrid Seal 2; project-envelope,
version-chain, device-list, approval-grant and identity-transition
signatures, and hybrid signatures; the project data formats (`project-info` and `key-archive` envelopes with their bodies, the epoch
binding, the document body's revision hashes, the `rejoin-psk`,
`archived-project-key` and `previous-account-key` wraps, and
`verifyVersionLog` and `verifyAuthoredLogRecord` with their refusals); the
external-key seam (`ecdsaSign`, `ecdhDeriveBits` through a host stand-in);
and the fixed vectors from `vectors.test.ts`, which must come out
byte-identical in every engine.

```bash
pnpm exec playwright install chromium webkit firefox   # once
pnpm --filter @openzcad/crypto test:browser            # Chromium, WebKit, Firefox
pnpm --filter @openzcad/crypto test:browser -- --chromium-only
pnpm --filter @openzcad/crypto test:browser -- --browsers=chromium,firefox --verbose
```

It builds the page with the web app's Vite, serves it on `127.0.0.1` (a
secure context, so `crypto.subtle` exists) and prints pass, warning and
failure counts per browser; only failures fail the run. It needs downloaded
browsers, so it is not part of `pnpm test`;
`test/crypto-browser-scenarios.test.ts` runs the same steps in Node there so
they cannot go stale, and requires that none of them warns.

Every step goes through the package and must pass on every engine, except
the `engine` probe, which calls raw WebCrypto: does an AES-KW unwrap under a
wrong key, or of altered bytes, fail as RFC 3394 requires? Playwright's
Windows WebKit build does not (it returns a zeroed key), and the probe then
reports a warning, not a failure, because the package does not rely on the
engine here (see Security notes). The `wrap` steps show that directly: every
AES-KW purpose refuses a wrong parent key, another context and altered bytes
on the engine as it is, and again with `crypto.subtle.unwrapKey` replaced by
a stand-in that hands back a zeroed key for whatever the engine would refuse.
Each of those refusals follows an unwrap that returned a key, so it is the
package's re-wrap check that refuses.
