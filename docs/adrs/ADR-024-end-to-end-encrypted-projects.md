# ADR-024: End-to-end encrypted project data

## Status

Accepted 2026-10-19 as the design for roadmap row
[L11](../../ROADMAP.md#l11). This record captures the Phase 0 design;
implementation evidence and remaining work are tracked in that roadmap row.
Extends [ADR-012](ADR-012-email-code-identity.md),
[ADR-016](ADR-016-project-cloud-sync.md),
[ADR-018](ADR-018-client-generated-artifacts.md) and
[ADR-019](ADR-019-durable-collaboration-authorization.md). Supersedes the
server-side document handling they describe once Phase 8 lands.

**Group key management uses MLS (decided 2026-10-19).** Review kept finding
flaws in the custom membership and key-rotation protocol. Group membership,
epochs, member key distribution and device removal therefore use Messaging
Layer Security (RFC 9420) through `mls-rs`; see
[MLS assessment](#mls-assessment). The custom sections that MLS replaces,
[Signed roster](#signed-roster) and [Epoch rotation](#epoch-rotation), are
marked superseded. They stay as the record of the review findings that shaped
the MLS policy rules. Everything else in this record stands, as refined by the
[amendment of 2026-10-24](#amendment-2026-10-24-project-data) and extended by
the [amendment of 2026-10-30](#amendment-2026-10-30-library-folders).

## Context

The application does not encrypt project data itself today. Project documents
are gzipped JSON in R2, small or legacy documents also sit in D1
`projects.document_json` and `revisions.document_json`, and the collaboration
room keeps the latest document and up to 20 prior snapshots in Durable Object
storage. Cloudflare encrypts these stores at rest, which protects against lost
media but not against anyone who controls the account, the Worker or its API
tokens. The only data the Worker encrypts is each user's personal AI
credential (AES-GCM under `SETTINGS_ENCRYPTION_KEY`).

The server is also an active participant in the data model, not a blob store:

- `validation.ts` parses whole documents and checks structure, history, text
  budgets and import sources.
- `normalizeDocument` migrates the schema on every load and save, and
  `createSavedRevision` mints revision and checkpoint ids on the server.
- `prepareProjectStorageSnapshot` splits STEP text and meshes into
  content-addressed assets keyed by plaintext SHA-256.
- The room runs a three-way JSON merge (`mergeCollaborationDocuments`) and
  broadcasts full documents.
- Duplicate, branch, adopt, copy rollback/finalize and mesh-payload discard
  load and transform documents, or compare canonical digests of them.
- Share links are served from a projection the server builds.
- Invitation emails read the project name.

Geometry is not among them: modeling, imports, exports and thumbnails already
run in the browser. Sign-in is email codes only (ADR-012). There is no
password or passkey anywhere, so no user-held secret exists to derive a key
from.

## Threat model

End-to-end encryption protects stored project contents against:

- a leaked D1 database, R2 bucket, backup or Time Travel snapshot;
- a compromised Cloudflare account or API token;
- operator or provider staff browsing stored data;
- legal requests for stored contents;
- takeover of a user's email inbox, which signs the attacker in but unlocks no
  keys.

It does not protect against:

- altered application code. On the web the server delivers the JavaScript, so
  a compromised deployment could ship code that reads keys. The signed desktop
  app is the stronger client;
- the AI assistant, whose model summary must reach the provider in plaintext;
- metadata (see below);
- a removed member's earlier copies. Removal protects later versions only;
- a compromised device, or local IndexedDB copies, which stay as safe as the
  device's disk encryption;
- deletion or withholding by someone with storage access. Encryption makes
  tampering detectable, not impossible;
- a server that keeps members on permanently separate branches of a project,
  or serves a stale history to a browser that has never seen the project.
  [Version integrity](#version-integrity) gives fork consistency and a manual
  cross-check, not an automatic guarantee;
- a server that is actively malicious at the moment two people are first
  introduced by an invitation, and substitutes an identity of its own,
  unless they compare codes. Since the
  [amendment of 2026-11-25](#amendment-2026-11-25-trust-on-first-use-for-invitations) invitations
  trust on first use; such a substitution is detectable afterwards, not
  prevented.

## Decision

### Server role

The server becomes a versioned blob store, an access-control layer and a
relay. Every content transformation listed under Context moves into the
browser. The server keeps authentication, roles and edit leases, version
fencing, quotas on ciphertext sizes, upload sessions and deletion. It checks
envelope shape and size only. Every client runs the shared document
validators after decrypting and refuses a bad version before rendering it,
keeping the last good one.

### Envelope

Every stored blob is an envelope with an algorithm version, a small plaintext
header and AES-256-GCM ciphertext. The whole header is bound into the
authenticated data, so changing it breaks decryption. Bodies are compressed
before encryption. The header records the exact plaintext size, so an
envelope that inflates beyond its declared size fails (see
[Decompression limits](#decompression-limits)). There are two envelope
classes:

- **Project envelopes** hold document versions, measurements, workspace view
  state and share snapshots. Their header carries the project id, document
  version, previous-version hash, roster entry hash, schema version, key
  epoch, blob kind and the ids of the content blobs the version references. They are bound to one
  project and are never moved between projects.
- **Content blobs** hold imported sources, mesh payloads, thumbnails and
  archived exports. Their header carries only an immutable random blob id, the
  blob kind, the algorithm version and the exact plaintext size; no project
  id. Large content blobs are split into fixed-size chunks. Each chunk's
  authenticated data binds the whole header (so the declared size as well),
  its index and a final-chunk flag, so a truncated, reordered, transplanted
  or resized chunk fails. Multipart uploads use the same chunking per part.

A content blob is authenticated by the project envelope that references it.
That envelope records the blob id, the blob's random key and a hash of its
ciphertext, so a blob the server swaps in from elsewhere fails to decrypt or
fails the hash. Copying a project is then cheap for large files: the browser
writes a new first version of the destination's project envelope, re-encrypted
under the destination project's keys and carrying the same blob ids and keys.
The server copies the referenced content blobs byte for byte, under the same
blob ids. No STEP file is re-encrypted, and nothing in a copied blob names the
source project.

Asset de-duplication stays per project. It keys on an HMAC of the plaintext
under a random per-project de-duplication secret, so the server cannot test
whether a known file is present. The secret is created with the project and
carried across key epochs inside each epoch's key archive, so routine
rotations leave existing index rows usable. It is replaced only when someone
loses access, since a removed member who knows it could test known files with
the server's help. After a replacement, members' browsers re-tag old rows as
they come to hold the plaintext, and until then a re-imported file may be
stored once more. The HMAC is an index column beside the blob, not part
of any envelope. A copied blob gets the destination's HMAC only when the
copying browser has the plaintext at hand; otherwise it has no de-duplication
entry, which affects only future de-duplication.

### Decompression limits

The server can no longer inspect what it stores, so a small, highly
compressible envelope from a buggy or hostile editor could expand until it
exhausts the browser. That would happen before the validators ever see the
document. Browsers therefore never decompress without limits:

- Decompression streams through `DecompressionStream` and stops the moment
  output exceeds the smaller of two limits: the header's declared plaintext
  size, and a fixed ceiling for that blob kind. The ceilings are today's
  parser and download safety limits, not storage quotas:
  - documents use `MAX_CLOUD_PROJECT_DOCUMENT_BYTES` (24 MiB);
  - imported sources and mesh payloads use the 128 MiB import and download
    ceilings, `MAX_SOURCE_IMPORT_BYTES` (`apps/web/src/lib/stepImportRun.ts`)
    and `MAX_ARTIFACT_DOWNLOAD_BYTES`
    (`apps/web/src/lib/exactSourceResolver.ts`);
  - archived exports use the same 128 MiB until a measured format needs more.

  `MAX_ARTIFACT_UPLOAD_BYTES` (1 GiB) is the multipart storage reservation and
  is never a decompression limit. Thumbnails, measurements and view state get
  smaller ceilings of their own.
  This is the client-side counterpart of the cap in `decodeProjectStorageBody`
  (`packages/cloudflare-adapters/src/project-object-storage.ts`).

- A body that decompresses to anything other than its declared size fails,
  and the browser keeps the last good version.
- JSON parsing of a decompressed document keeps today's depth and
  value-count guards before any validator runs.
- Decompression and parsing run in a worker. A stalled or oversized job is
  terminated, not awaited, so the page stays responsive.

### Nonces and key use

AES-GCM must never repeat a nonce under the same key. The format makes that
structural rather than probabilistic:

- **One key, one blob.** Every version key and blob key is freshly random, and
  it encrypts exactly one immutable envelope. Content never changes in place:
  a changed file is a new blob with a new id and a new key. A retried upload
  re-sends the same ciphertext; it never re-encrypts under the existing key.
- **Deterministic chunk nonces.** Within one envelope, chunk `i` uses the
  96-bit nonce `uint88_be(i) || last`, where `last` is `0x01` on the final
  chunk and `0x00` otherwise (the STREAM construction). A single-chunk body
  is chunk 0 with `last = 0x01`. Each chunk's authenticated data is the
  serialized header plus the chunk index, so nonce, index, final flag and
  header are all bound. Truncation, reordering, duplication and transplanting
  chunks between blobs all fail.
- **Wrapping keys.** A key that encrypts many small items (the project key
  wrapping version keys, the account key wrapping the encryption key and project keys)
  wraps them with AES-KW, which takes no nonce. Any AES-GCM use under such a
  long-lived key takes a fresh random 96-bit nonce, stored beside the
  ciphertext, and stays far below 2^32 operations per key. Key epochs and
  rotation keep counts low in practice.
- **Test vectors** in Phase 2 fix the nonce layout, and negative tests prove
  that a reused key or nonce is refused by the encoder.

### Key hierarchy

| Layer               | What it is                                                                                                                                                                                | Wrapped by                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Identity key        | One long-term ECDSA P-256 pair per user; its fingerprint is what other people verify. It signs only certificates and revocations for the user's other keys, and the user's contacts list  | The recovery key and passkeys only; never device keys or the account key |
| Device signing key  | One ECDSA P-256 pair per device, non-extractable where the platform allows, certified by the identity key. Signs versions, roster entries and share snapshots                             | Never leaves its device                                                  |
| Device unlock key   | One ECDH P-256 pair per device; the private half is non-extractable and stays on the device. The public half is certified by the identity key in the device list, next to the signing key | Never leaves its device; the account key is wrapped to it                |
| Account key         | One random 256-bit key per user, never stored unwrapped                                                                                                                                   | Each unlock method                                                       |
| Encryption key pair | ECDH P-256 for receiving project keys; the public half is certified by the identity key                                                                                                   | Account key                                                              |
| Project key         | One random key per project, versioned by epoch                                                                                                                                            | Each member's encryption public key, then the member's account key       |
| Version keys        | One random key per project envelope (document version, measurements, view state, share snapshot); a share snapshot's key is also wrapped by its share key                                 | Project key                                                              |
| Blob keys           | One random key per content blob (import source, mesh payload, thumbnail, archived export)                                                                                                 | Recorded inside the referencing project envelope                         |

The identity key is kept apart so it can outlive any device. Everyday unlocking
never touches it: a device that is stolen while unlocked holds the account
key, the encryption key and its own signing key, but not the identity key.
Rotating those keys therefore leaves the identity, and every fingerprint that
other people verified, intact. A device compromised while the identity key was
briefly unlocked on it is the exception, and is handled like an exposed
recovery key. The user's device list is a chain of entries
signed by the identity key. Each entry certifies the current encryption key
and every live device signing key, or revokes one. Browsers pin it with the
same fork-consistency rule as versions.

Once a member accepts a project, their browser re-wraps its key under their
own account key, so opening the project shelf needs only symmetric unwraps.
Because blob keys travel inside the project envelope, a copy re-encrypts only
the small document, never the large STEP files it references. Every wrap
carries an algorithm version so a hybrid post-quantum
wrap can be added without re-encrypting data; ECDH wraps are not
quantum-resistant and CAD data can stay valuable for decades.

All primitives come from WebCrypto (AES-GCM, HKDF, ECDH and ECDSA on P-256,
AES-KW). No new runtime dependency is needed. The recovery key has full
entropy, so no password-hashing library is needed either.

(Amended 2026-12-02: the
[post-quantum migration](#amendment-2026-12-02-post-quantum-migration)
specifies the hybrid seal and hybrid signatures outside MLS, and adds
`@noble/post-quantum` as a runtime dependency until WebCrypto ships ML-KEM
and ML-DSA. Post-quantum MLS is specified there as stage (c), which the
owner approved on 2026-12-03.)

### Unlock and devices

Email codes remain the sign-in. They grant access to ciphertext, never to
keys. Any one of these unlock methods opens the account key. Only the recovery
key or a passkey also opens the identity key. It is unlocked briefly, for
certifying or revoking a device, rotating keys or replacing the recovery key,
and is then discarded from memory.

- **This device:** the device unlock key, whose private half is
  a non-extractable WebCrypto key in IndexedDB on the web. Desktop stores
  software key bytes as macOS Keychain generic-password items, next to the
  existing refresh token; the native host reads those bytes to sign or derive.
  They are not Secure Enclave keys. Private bytes never cross the renderer/IPC
  boundary, but non-exportability is not enforced against the native host.
  The account key is stored
  wrapped to its certified public half. That lets another browser wrap a new
  account key for this device while it is offline, without ever seeing a
  secret of the device.
- **A passkey** through the WebAuthn PRF extension where the browser and
  authenticator support it. The desktop WebView has no WebAuthn and relies on
  the other methods.
- **The recovery key:** a random 256-bit code the user must save and confirm
  during setup.

On a fresh browser with no saved device-list pin, a recovery key authenticates
the identity but cannot prove that the server supplied the latest device
list. A consistently forked pre-removal list may still include a removed
device when new wraps are issued. Pinned devices reject that fork when they
see it, but that later detection does not undo disclosure. Settings therefore
recommends approval from an already unlocked device when possible, so its
verified head is transferred. Recovery remains available when no such device
exists; it carries this first-sight freshness limitation. (A passkey unlock
carries the same limit; since the
[amendment of 2026-11-25](#amendment-2026-11-25-passkey-first-setup-and-unlock)
Settings offers a passkey first where the account has one.)

Keychain sign/derive commands and browser WebCrypto keys both let executing
frontend code use the device key without a separate prompt for each operation.
Bundled desktop code and CSP protect that boundary; the host's key-id and
message-size checks are not a user-consent or purpose-authorization mechanism.
Real Keychain ACL and signed-host behavior need macOS qualification in the
existing manual Apple Silicon workflow; browser and in-memory Rust tests
cannot establish those platform properties.

The Phase 3 passkey follow-up uses discoverable credentials, required user
verification, the exact browser hostname as the relying-party id, and
`passkeyPrfInput()` as the fixed PRF input. A new credential gets a random
user handle, so adding another on the same authenticator does not replace
an earlier credential for that handle. If creation enables PRF without
returning its output, the browser requests an assertion restricted to that
credential before enrolling anything. Missing PRF, cancellation and malformed
outputs fail closed; the recovery-key and device-approval flows remain available.
These are local unlock ceremonies, not a new sign-in method; no WebAuthn
assertion or PRF output goes to the Worker. Each newly saved credential has a distinct
provider-visible label. Its user name and display name contain only that label;
no email or stable account identifier is sent to the authenticator or passkey
provider. Existing credentials remain usable because unlock uses their signed
credential-id hashes, although metadata already saved by a provider must be
removed or changed there. If enrollment fails after credential creation but
before the credential reaches certification (missing or malformed PRF, a
different or canceled fallback assertion), the browser is asked through the
WebAuthn Signal API (`signalUnknownCredential`, a local call carrying only the
RP id and credential id) to have the provider delete it. A resolved signal
does not prove the provider acted, so the UI still names that credential: as
a removal to check after a signal, and as a removal to make where the API is
missing or fails, before another is created. A credential whose
certification might have committed is never signalled; the UI then also
identifies the corresponding unlock method to remove after reloading.
Credential objects are checked structurally (type, a 1–1023-byte raw id,
an extension-results function) rather than by class, because password-manager
extensions return their own objects; a selected passkey still unlocks nothing
unless its PRF output opens a certified target.
Creation cancellation before a credential is saved has no cleanup warning;
original conflict and session-cancellation errors keep their types. No pending
PRF output or raw key material is persisted for retries.

A passkey target id is `pk_` followed by the SHA-256 hex digest of its raw
credential id. The identity signs that id with the target public key in the
device list. Discoverable selection on a fresh browser must match a live
certified target; it never trusts a separate server-provided credential
mapping. The target-private-key wrap binds the user id, method, target id and
identity hash, and the opened target, identity, account commitment and
encryption public key are checked before use. The recovery key authorizes
passkey enrollment. A passkey can certify a fresh browser or authorize device
or passkey removal; removal rotates both account and encryption keys and
re-seals only to surviving certified targets. Identity replacement carries
over no passkeys. Identity keys are opened only for an operation, never
cached with ordinary unlocked account keys. Session teardown invalidates
pending passkey continuations.

This account-key work remains behind the existing off-by-default
`E2EE_KEYS_ENABLED` gate and `E2EE_CANARY_EMAILS` allowlist. Migrations
`0029_e2ee_account_keys.sql` and `0030_e2ee_account_key_history.sql` must be
applied with separate authorization before either is enabled; configuration
reports disabled while the tables are missing. The passkey follow-up
requires no additional schema migration. Every account-key rotation stores
the replaced key wrapped under its successor (`previous-account-key`), so
the newest account key opens every older one and no older key opens a newer
one.
Enabling account keys is not completion of project encryption, migration,
MLS integration or the Phase 8 outside review. Real authenticator and
browser compatibility qualification remains a rollout prerequisite;
Chromium virtual-authenticator tests do not establish Safari, platform
passkey-provider or desktop support. Desktop keeps the other unlock methods.

Every unlock method, not only devices, is a public-key target. Each passkey
and the recovery key has its own random ECDH P-256 key pair. The private half
is stored wrapped under that method's secret (the passkey's PRF output, or the
recovery key). The public half is certified in the device list, like a device
unlock key. The account key is wrapped to each method's certified public half.
A rotation can therefore re-wrap the new account key to every unlock method
without knowing any method's secret: a removal authorized with one passkey
still refreshes the recovery key's and the other passkeys' wraps. Unlocking
uses the method's secret to open its private half, then the account key.
The identity key is wrapped the same way, to the certified public key of each
passkey and of the recovery key, and never to a device unlock key. It does not
rotate on device removal. It is replaced only when it may be compromised, and
then whoever held it could also have appended their own device or unlock
method to the old device list. So nothing carries over automatically. The new
identity starts a fresh device list containing only the replacing browser's
device and a newly issued recovery key. Every other device must be approved
again through the device-approval flow, and every passkey enrolled again.
The browser lists the old entries, with names and dates, to help the user
do that. Only those re-approved targets receive the new identity and account
keys.

- **Approval from an unlocked device.** A short code computed from the new
  device's public key alone would be grindable: the server sees the real key
  and can generate keys offline until one matches the shortened code. The
  approval therefore uses one of two authenticated forms. The flow reuses the
  shape of the desktop sign-in approval. Approval hands over the account key,
  and the new device's signing key also needs a certificate from the identity
  key. So the approving device asks for a passkey or the recovery key, or the
  new device certifies itself later with one. Until it is certified, a device
  can read but not write: its signatures are refused like any unknown key's.
  A new device has two public keys, its signing key and its unlock key, and
  both must be authenticated together; binding only one would let a server
  swap the other. In what follows, `pk_new` means the canonical encoding
  `H("openzcad device keys" || signing_pub || unlock_pub)`. The approving
  device wraps the account key only to the unlock key, and requests the
  identity certificate only for the signing key, of the exact pair that
  `pk_new` committed to.
  - **Scan (preferred when the devices are together).** The approving device
    scans a QR code on the new device that carries the full 256-bit
    `pk_new`, and proceeds only if it matches the pair the server
    delivered.
  - **Compare (remote).** The two devices run a commitment-based
    short-authentication-string exchange. The new device first sends a
    commitment `H(pk_new || n_new)` to a fresh random nonce. Only after it
    receives the approver's key and nonce `n_app` does it reveal `n_new`.
    Both devices then show six digits from
    `H(pk_new || pk_app || n_new || n_app)`. The commitment fixes the new
    side's values before the server can see the approver's, so offline
    grinding is impossible. A substituted key succeeds with probability
    10^-6 per attempt, and every attempt is a visible approval prompt.
    Approvals are rate-limited per account.

### Key lifecycle

A deleted server-side wrap is not revoked: a compromised server, a leaked
backup or a D1 Time Travel snapshot can keep the old wrap. So every flow
below that withdraws a secret rotates whatever that secret could open. Content
written before a rotation stays readable to anyone who already holds the old
keys and a copy of the old wraps. Rotation protects what comes after.

- **Removing a device** needs the identity key, so a passkey or the recovery
  key. The browser:
  - signs a device-list entry revoking the device's signing key. The entry
    names a cutoff for every project the user belongs to: the newest head the
    revoking browser has accepted. A claimed parent or timestamp proves
    nothing about when a version was really signed, because the stolen device
    can choose both. So once a browser has seen the revocation, it accepts
    that device's signature only on versions that are a cutoff head or one of
    its ancestors. Everything else it signed is refused, wherever it claims to
    sit. Revocations also cut off roster and epoch entries signed by that
    device;
  - rotates the account key and the encryption key pair, certifying the new
    encryption key in the same entry. The new account key is wrapped to the
    certified public key of every surviving device and of every remaining
    unlock method (each passkey and the recovery key), taken from the newest
    device list (which this same browser is signing), never from a key the
    server offers. A surviving device that was offline unwraps the
    new account key with its own private half the next time it opens.
    Surviving devices need no re-approval, and a removed device gets no wrap;
  - starts a new epoch on every project the user belongs to, owned or
    shared, before the removal completes (see
    [Epoch rotation](#epoch-rotation)). The removed device cannot unwrap the
    new project keys, because they go only to the new encryption key. If the
    browser goes offline part-way, other members' browsers finish the job
    before their next write;
  - lists any roster changes and versions the removed device signed since it
    was last seen in normal use, so the owner can review and undo them. A
    legitimate version the revoking browser had not yet seen falls outside the
    cutoff. The review list shows it, and the user can re-sign it from a good
    device.

  The identity key is unchanged, so members' verification still holds.

- **Replacing the recovery key** always replaces the identity key as well,
  whether the old code was lost or may have been seen. The old code opened
  the identity key, and a retained copy of the old wrap would let whoever
  finds the code later act as that identity: certify their own encryption
  key, steer future wraps to it, and sign as the user. No "it was only lost"
  shortcut can rule that out, so there is none. Settings explains the cost
  before the user starts: every contact verifies them again. The browser
  creates a new identity key with a fresh device list, as described under
  [Unlock and devices](#unlock-and-devices), then rotates the account key, the
  encryption key pair and the project epochs. The new keys are wrapped only to
  devices and unlock methods re-approved under the new identity, never to
  targets carried over from the old device list. The new identity is accompanied by a
  transition statement. It is signed by the old identity key when that key
  can still be opened, and otherwise by a device signing key the old identity
  certified and never revoked. That second case covers losing the only
  identity wrapper, for example the recovery key on desktop, where passkeys
  are unavailable, while a working device remains. Either way the statement
  proves nothing to members, since an attacker could have signed it too. Every member who
  verified the old fingerprint sees the key as changed and must verify it
  again outside OpenZCAD. Until then they treat it as unverified: no new
  key wraps go to it, and its signatures are refused.

  In shared projects the roster still names the old, now compromised
  identity, and membership changes are owner-only. So the replacement is
  owner-mediated, under the rules in
  [Identity replacement](#identity-replacement). Until each owner acts, the
  member has no access to that project, by design.

  Settings warns when no recovery key has been confirmed.

- **A passkey that may be compromised** is removed the same way as an exposed
  recovery key, because it also opened the identity key.
- **Sign-out** asks whether to keep this device unlocked. Declining deletes
  the device key along with the session.
- **Safari** clears IndexedDB for a site after seven days without a visit
  unless it was added to the Home Screen. That deletes the device key, and the
  user unlocks again with a passkey or the recovery key.

### Version integrity

Each version's header carries the hash of the previous version, and its author's
certified device key signs it. The signature covers the whole envelope, not
the header alone. It is a signature over SHA-256 of the serialized header
followed by every chunk's ciphertext and tag, hashed incrementally while the
envelope streams. Every member holds the project key, so anyone can decrypt
a version and re-encrypt altered content under the same key with a valid
tag; with the key known, a second plaintext with a matching tag is easy to
construct. Only the signature over the ciphertext proves which member wrote
these exact bytes. The same rule covers share snapshots, measurements, view
state and every other signed envelope. Content blobs are bound through the
ciphertext hash their referencing envelope records. Browsers remember the newest version they have seen of each project
and refuse any version offered as the current head whose chain does not
contain it. Two kinds of read are kept apart:

- **Current head.** The version the project opens at, or that live editing
  moves to, must descend from the pinned head, and accepting it moves the pin
  forward.
- **Historical read.** Opening a retained revision or named checkpoint
  deliberately reads an older version. It is accepted when it is the pinned
  head or one of its ancestors, proven by walking the hash chain back from
  the pinned head, and it never moves the pin. Restoring or branching from it
  writes a new version that descends from the current head, as ADR-022's
  restore does today, so history never rewinds.

That gives fork consistency, not full consistency:

- **What is detected.** A browser cannot be rolled back behind what it has
  already seen. If the server ever shows two members a forked history, then
  as soon as either one sees a version from the other branch, its chain is
  missing that member's last-seen version and the fork is reported. A server
  that forks members must keep them apart forever.
- **What is not detected.** A server that keeps members permanently apart can
  serve each one a consistent, separately signed branch. Neither browser ever
  sees evidence of the other. A new browser, or one whose storage was cleared,
  has no last-seen version, so it accepts any validly signed chain, however
  stale.
- **Cross-client anchor.** The sharing dialog and project info show a
  project state code derived from the newest version's hash, its version
  number and the signing member's fingerprint. Like every code in this
  design that people compare by eye, it is shown at full length (see below). Members who compare codes
  outside OpenZCAD, or a fresh browser checking against a member's code,
  detect a split view or rollback. Each signed version also carries the
  author's signed timestamp, so a fresh browser warns when the newest version
  it is offered is older than the project's last recorded activity. The
  server reports that activity in plaintext, so the warning is a heuristic.
- **Not in scope.** An automatic cross-client mechanism (transparency log,
  gossip over an independent channel, or authenticated checkpoint transfer
  between members) is deferred. Product copy must not claim that the server
  cannot fork or roll back a project. It can only claim that a member is never
  silently moved backwards from what they have seen.

The server's key directory is not trusted: on first sight it could hand out a
key of its own. Browsers therefore keep two kinds of pin for other people's
keys:

- **Seen:** a key the browser has been shown. It is displayed with a warning
  and is never used to wrap a project key. (Amended 2026-11-25: the user may
  now trust a key on first use, a signed `trust` entry in the contacts list
  below, distinct from a verification; see
  [trust on first use for invitations](#amendment-2026-11-25-trust-on-first-use-for-invitations).)
- **Verified:** a key whose full fingerprint the user has compared with its
  owner outside OpenZCAD, by QR in person or by reading digit groups over a
  call. A verification carries to the user's other devices and every later
  project shared with that person, but only through an authenticated path
  (below).

The identity fingerprint never changes, but the encryption key it certifies
does. A server could pair a correct identity with an old device list whose
encryption key a removed device still holds. So the live comparison covers
more than the identity. The QR code or digit groups are computed over the
identity key and the hash of the contact's current device-list head. The
verifying browser pins that head along with the identity. After that, a
project key is wrapped only to the encryption key certified in a device-list
head at least as new as the pinned one. Each time the browser sees a newer
head that chains from the pinned one, it moves the pin forward.

A pinned key that changes drops back to unverified, and the browser warns.

**Pins must not roll back.** A server that served an older copy of the user's
pins could revive a verified pin for a contact's key that has since been
replaced. Pins therefore live in a contacts list, not in plain encrypted
settings:

- The contacts list is a hash-chained list of entries signed by the user's
  identity key. Each entry verifies a contact's identity key together with
  the device-list head pinned for it, moves that head forward, or records
  that a verified key was replaced or is no longer trusted. Every device pins the
  newest entry it has seen and refuses an older or forked list, with the same
  rule as versions.
- Verifying someone, and recording that their key changed, both sign a new
  entry, so they ask for a passkey or the recovery key. Each happens once per
  person per key. When a browser notices that a verified contact's key has
  changed, it prompts for that signature at once. Until the user signs, the
  browser keeps the downgrade locally and blocks wraps to that contact.
- A device approved by another device receives the newest contacts head
  inside the authenticated approval exchange, so it cannot be handed an older
  list. A device enrolled with only a passkey or the recovery key starts from
  the newest identity-signed head the server shows it. It therefore has the
  same fork-consistency limit as everything else: a server hiding the latest
  entry can show it an older list. To narrow that, such a device treats every
  pin as seen, not verified, until another of the user's devices confirms the
  head, or the user re-verifies the contact.

**Codes people compare.** A truncated hash of a key the server can see invites
offline grinding, so no fingerprint or state code is shortened below 128
bits. They are shown as a word list or digit groups, with a QR form for
scanning. The only short code in the design is the six-digit device-approval
comparison, which is safe only because of its commitment step.

### Sharing and collaboration

- **Encryption follows the owner's account.** A project owned by an account
  that has not opted in stays plaintext. Invitees must set up encryption
  before they can open an encrypted project.
- **Invitations are signed by the owner, and a project key is only ever
  wrapped to a verified key.** _Amended by
  [trust on first use for invitations](#amendment-2026-11-25-trust-on-first-use-for-invitations)
  (2026-11-25): for an emailed invitation, and for its listed counterpart,
  neither side has to compare codes. Someone the signed contacts list pins
  (verified, or trusted on first use) is added or joined without asking;
  someone new takes one signed confirmation (a `trust` entry, one passkey
  touch); a pinned identity that changed blocks until reviewed or trusted
  again, signed. The "email only" choice is gone. Every other check below
  stands, and the migration's member approval is unchanged._ If the
  invitee already has keys and the owner
  has verified them, from this or an earlier share, the owner's browser wraps
  at once. If the keys are only seen, or the invitee hasn't set up encryption
  yet, the invitation waits. The owner's next session completes it, but only
  for invitations it signed and only after the owner verifies the invitee's
  fingerprint. Both paths require the same comparison, so verification costs
  one comparison per person, not one per project. The comparison is mutual:
  the invitee verifies the owner's fingerprint in the same step, which anchors
  the project's roster for them. Sharing remains owner-only (ADR-019).
  The owner's statement also names a hash of the emailed link's token, which
  the owner's browser makes, so the invitee's browser accepts by link only
  the invitation that names the link it opened. The invitee's device then
  signs an acceptance of that exact statement, and the owner adds only an
  account whose device signed one. An invitation the server merely lists,
  or one whose statement names no link, is joined only on the invitee's
  explicit confirmation of the verified statement. The server delivers the
  email and labels contacts with their addresses, so the address alone
  never decides who is added. An invitation is email-only by default. When
  the typed address matches a verified contact, the owner's browser offers
  that contact as an explicit choice, shown by the contact code Contacts
  shows; only when the owner picks it does the statement (version 3) name
  that contact's identity key, and the owner's browser then adds
  automatically only an acceptance by that identity. Every other acceptance
  waits for the owner to confirm the accepting contact, shown by the same
  contact code, or to decline it. Migrating a shared project works the same
  way: before anything is staged, the owner approves each member to be
  added back by contact code and signed role, and the cutover adds exactly
  those identities, stopping to ask again if the roster, an identity or a
  role changed. Every re-add must name the migrating project, in the
  server's record and in the owner-signed statement alike. A staging
  resumed after a reload, or one an older app version left, reaches the
  cutover only with the owner's approval of the whole staged roster,
  members already re-added included, given again or recorded on that
  owner's browser for that same staging; a member re-added without an
  acceptance the owner can review drops the staging, which starts again.
  The roster checked is the staged MLS group's own, not the server's
  listing: before a resumed staging is written to, and again just before
  the cutover, every account in the group besides the owner's must be an
  approved identity (a verified contact certifying each of its leaves)
  with the approved role in the group's roles, or the staging is dropped
  and starts again. An approval is spent once: recorded for the staging it
  went ahead with, or dropped with that staging or a cancel.
  Automatic adds also require that the owner's browser saw every removal
  from the project since its group began (it created the group); a device
  that joined from the project's history asks the owner for every Add.
- **Invitation emails** name the sender, not the project.
- **Share links** become `#share=<token>.<key>.<owner>`, where `<owner>` is
  the full hash of the owner's identity key; the fragment never reaches the
  server. The share key is stored wrapped under the project key, so any
  editor's browser republishes the snapshot (current model, no history) on
  save. Each snapshot is a fresh project envelope with its own version key,
  as the nonce rules require. That version key is wrapped twice with AES-KW:
  under the project key for members, and under the share key for link
  visitors. The share key never encrypts content itself. Each snapshot is signed by its author's device key. An anonymous
  visitor cannot follow project membership, under either the custom roster
  or MLS: an MLS GroupInfo is vouched for by whichever member leaf signed it,
  not by the owner (§12.4.3), so a former editor could build a plausible
  tree. Each link therefore carries its own **share-authority statement**:
  - The owner signs it, with a device key certified in the owner's device
    list. It names the link id, a sequence number, an expiry, and the
    specific author credentials allowed to publish snapshots: for the owner
    and each current editor, the fingerprints of the device signing keys
    certified in the newest device list the owner's browser has pinned for
    that person. When the owner's browser sees an editor revoke a device, it
    issues a new statement without that credential, so a revoked device is
    accepted at most until the expiry of the last statement naming it.
  - That device key must also hold a current **share delegation**: a statement
    signed directly by the owner's identity key, naming the owner devices
    allowed to sign share-authority statements, with an expiry of at most 30
    days. A visitor never has a newer device-list pin, so a server could show
    an old device list in which a stolen owner device is still certified. The
    identity-signed expiry is what bounds that device, not the device list.
    Renewing the delegation needs the identity key, so a passkey touch or the
    recovery key. The owner's browser asks for it when the owner opens
    sharing, and in the last week before expiry. Removing an owner device
    issues a new delegation without it at once, since removal already
    unlocks the identity key. (Amended 2026-11-25: any action that opens the
    identity key renews it in its last two weeks, and the browser asks only
    once it has expired; see
    [the amendment](#amendment-2026-11-25-share-delegation-renewed-in-passing-and-one-click-links).)
  - The visitor's browser checks, in order: the owner hash in the link, the
    identity-signed share delegation and its expiry, that the statement's
    signing device is named in it, the statement's signature and expiry,
    then that the snapshot's signing credential is one the statement names,
    and that the snapshot was signed no earlier than the statement was
    issued (ten minutes of clock skew allowed), so a newer statement does
    not vouch for an older snapshot. The owner's browser republishes a
    link's snapshot with each new statement, and again on its next upkeep
    if that publication failed. The author's own device list is not trusted here, because a visitor has
    no pin for it and could be shown a stale one. It accepts the snapshot only if every
    step holds.
  - Any of the owner's devices renews the statement while it is online, and
    issues a new one at once when an editor is removed or the link revoked.
  - Two bounds follow. A former editor, or an editor's revoked device, can
    publish snapshots that visitors accept only until the statement they were
    listed in expires (seven days by default). A stolen, removed owner device
    keeps its signing key, so with a server replaying an earlier delegation
    that names it, it can keep signing new statements that visitors accept
    until that delegation expires (at most 30 days after it was issued). After either expiry, visitors see that the owner has not
    recently confirmed the link. These limits are inherent to anonymous
    access. "Make a copy" decrypts in the visitor's browser and saves under
    the visitor's keys, or locally.
- **Share-link revocation is project state, not a server deletion.** A
  compromised server could keep the snapshot and the wrapped share key, and
  keep presenting the link to editors as active. So the set of active links
  lives inside the encrypted, signed document: each link's id, the hash of
  its share key and its mode. Editors may carry the set forward unchanged,
  but only the owner may change it. Each addition is an owner-signed link
  grant, and each revocation an owner-signed, permanent tombstone for that
  link id, both stored with the set. Browsers accept an active set only if
  every listed link has a valid owner grant and no tombstone they have seen.
  A tombstone is never lifted: restoring access means a new link with a new
  id and key. So a hostile editor cannot bring back a revoked link either. Revoking a link writes a new version without
  it. Editors' browsers republish snapshots only for links in the current
  head's active set, and never wrap a new snapshot key to a revoked share
  key. A server cannot add a link back, because it cannot write a signed
  version. Revocation stops future snapshots from every browser that has accepted the
  revocation version. A server that keeps an editor on a branch from before the
  revocation (the permanent-fork limit under
  [Version integrity](#version-integrity)) can still collect snapshots that
  editor publishes, until the editor sees the revocation. The project state
  code is the manual check for that. Revocation never recalls what was already published: anything a visitor already
  downloaded, and the last snapshot published before the revocation, stays
  readable to anyone holding the link, even if the server keeps serving it.
  The server is still asked to delete it.
  New document envelopes use prefix version 2, which appends a 32-byte
  SHA-256 commitment to the canonical complete set of signed grants and
  tombstones. The domain is `OpenZCAD E2EE share link set v1`; each list has
  a u32 count and each statement and signature has a u32 byte length, all
  big-endian, sorted by link id. Missing sets commit to the empty set.
  Readers verify every signed log transition from their accepted version
  pin, or from an owner-authenticated baseline on a fresh browser. Only a
  verified owner author may change the commitment; an editor must preserve
  it, including across skipped autosaves. Decryption checks the body's set
  against the signed commitment before accepting or publishing it. The
  Worker retains the complete log from the latest owner version even when
  that extends beyond the usual 2,000-head window; autosave bodies may still
  be discarded. Its signer metadata only selects a candidate baseline:
  the browser independently verifies signatures and MLS authorization.
  Missing ancestry fails closed. Very long histories still hit the bounded
  client log limit and need an owner refresh. Existing tombstone pins and
  direct-parent checks remain necessary; this commitment does not prove an
  unseen owner's tombstone history or eliminate permanent forks.
  V1 bytes and historical reads remain supported, but a V1 editor head
  without an authenticated set baseline needs owner recovery. A V2 chain
  cannot downgrade to V1. Older builds that do not understand V2 require an
  update to open new documents. Production flags remain off until outside
  review clears activation.
- **Live editing** keeps leases, presence and roles. The room relays encrypted
  documents and orders versions. On a conflict it returns the base and the
  latest ciphertext; the browser merges with `mergeCollaborationDocuments`,
  moved to a shared package, and resubmits.
- **Removing a member** starts a new project-key epoch and a new roster entry.
- **Share links and removed access.** Anyone who could unwrap the project key
  could also unwrap every active share key, so a removed member, or a removed
  device, can keep reading future snapshots of links that existed before
  the removal, just as anyone holding those URLs can. Rotating share keys on
  every removal would break every shared URL whenever someone leaves, so it
  is not automatic. Instead, removing a member or device lists the project's
  active links and offers to reissue them with new share keys. Reissue is the
  default when the removal is for a lost or stolen device, and optional
  otherwise. Product copy states that removal protects later project
  versions, but not later snapshots of links that were not reissued.
- **Viewers** hold the project key, so they can decrypt, and they hold a valid
  signing key of their own. Read-only therefore cannot rest on the server
  alone, which this design treats as possibly compromised. Browsers enforce it
  through the signed roster.

### Signed roster

> **Superseded by MLS.** Membership and roles are the MLS group and its roles
> extension (see [MLS assessment](#mls-assessment)). This section is kept for
> the rules it established, which the MLS commit policy must enforce.

Each encrypted project has a roster: a chain of typed entries. Each type has
its own signer rule and its own limits on what it may change. A browser
rejects an entry whose signer or content breaks its type's rule:

| Entry type      | Who may sign it                                                       | What it may change                                                                                                                            |
| --------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Membership      | A certified device key of the owner                                   | Add or remove members, change roles; when anyone loses access, the owner, a remaining member, generates the next epoch in the same entry      |
| Epoch           | A certified device key of any current member, including viewers       | Nothing about membership; only a new project key wrapped to every listed member (see [Epoch rotation](#epoch-rotation))                       |
| Self-removal    | The departing member's device key, or their identity key              | Removes only the signer and carries no key; a remaining member then starts the next epoch (see [Identity replacement](#identity-replacement)) |
| Anchor transfer | The owner's old identity key, or an unrevoked device key it certified | Names the owner's new identity; members accept it only after verifying that identity outside OpenZCAD                                         |

Membership entries are the only ones that list members. The others apply to
the membership in force at their parent.
Each membership entry lists every member's user id, verified identity-key fingerprint and role
(owner, editor or viewer), the key epoch, a sequence number and the hash of the
previous entry. The owner's identity key, as verified by each member, anchors
the chain through the owner's device list. Browsers pin the newest roster entry they have seen, with the same
fork-consistency rule as versions.

Every project envelope names the roster entry it was written under. A browser
accepts a version only if:

- its author's device key is certified in that member's device list; if
  that device has since been revoked, the version must be within the
  revocation's cutoff for this project; and the named roster entry lists that
  member as owner or editor;
- that roster entry is the one in force for the version's parent, or a later
  one;
- the entry is the newest roster entry the browser has seen or one of its
  ancestors. A current head must also satisfy the rule above for the roster in
  force at its parent. A historical version is checked against the older
  roster entry it names, which is how it was valid when written, plus any
  revocation cutoffs learned since. A historical read never moves the roster
  pin, the same as for versions.

A version signed by a viewer, by a removed editor after the removal entry, or
by any key not in the roster is refused and reported, even if the server
accepted it. The same check covers share snapshots, named checkpoints and
merged versions written after a room conflict. ADR-019's server-side role
enforcement stays as defense in depth, and as the only enforcement on
plaintext projects.

### Identity replacement

A compromised identity must lose access at once, and its replacement gains
access only after a person has verified it. Two roster rules cover this.

- **Self-removal.** Any member may sign a roster entry that removes only
  themselves. It changes membership and nothing else. It never carries a
  project key, because whoever signs it may be an attacker holding the old
  identity, and would learn any key they chose. It can only reduce access,
  so it is safe to allow from a key the attacker also holds. When a member
  replaces an exposed identity, their browser uses the old identity, one
  last time, to sign a self-removal from every shared project.
- **Post-removal epoch.** After any entry that removes someone, whether a
  self-removal or an owner's membership entry, the next project key must be
  generated by a member who remains. The first remaining member's browser to
  see the removal starts that epoch, before any write. Readers refuse a
  version written after a removal unless it uses an epoch started after the
  removal by a device of a remaining member. So nothing written after a
  removal is ever under a key the departed identity chose or holds. This
  needs no owner: any remaining member, viewers included, can start it.
- **Owner re-adds.** The owner's browser shows the member's new identity as
  unverified. After the owner verifies it outside OpenZCAD, the owner signs a
  roster entry adding the new identity with the member's former role, and
  wraps the current project key to it. Until then the member can neither read
  new versions nor write.
- **An owner's own identity.** When the owner's identity is replaced, the
  roster's anchor changes. The owner's browser signs a self-removal of the old
  identity with an anchor-transfer entry naming the new one. It signs with the
  old identity key, or, if no unlock method for it survives, with a device
  key the old identity certified and never revoked. An attacker holding
  either could sign a competing transfer, so the out-of-band verification
  below is what decides, not the signer. Members keep
  refusing every roster or epoch entry signed by the new identity until they
  have verified it outside OpenZCAD. Until then they can still read existing
  content but treat the project as frozen: no writes, no new members. If the
  attacker holding the old owner identity signs conflicting roster entries,
  members see a fork and report it. The verified new anchor decides between
  the branches.
- **Share links after an owner identity change.** Anonymous visitors cannot
  verify an anchor transfer, and the old identity may be in an attacker's
  hands. Such an attacker could certify a device under it and, with the
  server's help, serve forged snapshots that still chain to the old owner
  hash in the link. So replacing the owner's identity revokes every share
  link in the project's active set and rotates their share keys. The old URLs
  are treated as permanently untrusted, and the owner's browser lists the
  links to reissue with the new owner hash. Visitors who keep using an old URL
  are not protected, and the sharing dialog says so when it asks the owner to
  send the new links.

### Epoch rotation

> **Superseded by MLS.** Epochs are MLS epochs and any member's Commit rotates
> the key (see [MLS assessment](#mls-assessment)). The writer and reader rules
> below carry over as MLS policy.

A new project-key epoch is an entry in the roster chain that carries no
content. It holds the new project key wrapped to the current certified
encryption key of every member the roster lists. It is signed by a device key
of the member who started it. Any member may start one, not only the owner,
so a project never waits for an offline owner. Membership itself stays
owner-only, with the one exception below: an epoch entry cannot add, drop or
change anyone. Each browser
checks that its own wrap is present and that the wrapped set matches the
roster. An entry that leaves someone out is reported as an attack on
availability; it gives the starter no extra access.

Writers enforce the rotation. Before writing, a browser checks the device
lists of every roster member. If any member has revoked a device, replaced an
encryption key, or left the roster after the current epoch began, the browser
starts a new epoch first and writes under it. Readers refuse a version that still uses the
older epoch unless it is within the cutoff of every revocation they have seen.
Versions inside the cutoffs stay valid. So once any member's browser
has seen a revocation, no later content is written to keys the removed device
can open. The remaining gap is the one under
[Version integrity](#version-integrity): a server that hides a revocation from
everyone except the revoking browser can delay its effect on members it keeps
apart. The revoking browser itself always rotates first.

### Plaintext metadata

The server still sees account emails and display names, member lists and
roles, project and revision counts, blob sizes and counts, timestamps, version
numbers and save cadence, presence during live editing, schema versions,
the envelope header fields, and each user's device list: device labels, when
devices and unlock methods were added or removed, and their public keys. It
also sees the UTC day each device was last unlocked, never a time of day
(amendment 2026-11-25).
Project names, checkpoint names, revision reasons,
upload file names, thumbnails, measurements, workspace view state, archived
exports, library folders, share link names (amendment 2026-11-22) and the
contacts list are encrypted (the list's entry count and write times stay
visible; see the amendment of 2026-11-14).
R2 keys use opaque ids only. Which projects are in the trash, and since
when, stays readable; pins, manual order and the archive of an account whose
library is encrypted do not (amendment 2026-11-14, shelf state).

### AI assistant

The assistant cannot work on ciphertext. On an encrypted project it asks once
per project on each device, stating exactly what leaves the device (the
compact model digest, the active selection, and any attached drawings or
images) before the first request.

Phase 6 (slice 6-1) found the request carries more than that list: the
prompt, up to 12 earlier conversation turns, the digest (the project id,
name, units and version, every parameter, every feature's full definition
including sketch text, each body's name, volume, bounding box and measured
faces and edges, the editable dimensions the app measured, warnings and the
selection), attached images with their file names, the list of operations the
client can apply and a retry flag. The Worker adds its own instructions, any
custom instructions from the user's settings and an identifier derived from
the account. The consent copy lists all of it, names the provider route (the
user's own key, or the deployment's provider and model) and says that what
was sent cannot be recalled. Consent is per user and per project, in a record
MAC'd under the account key and pinned by sequence in each browser, so a
server-forged consent never makes a browser send; the Worker keeps a live row
as defence in depth. It is asked again when the copy version or the provider
route changes. A device needs its own Allow for the exact verified record.
A local agent needs a separate grant on each device and approval for every
connection. Both ask again after a newer record is verified, including a
successful re-MAC after key rotation. Revoking stops this device immediately.
Other devices stop when they verify the revocation.

Consent copy version 2 (D06 slice E) adds the drawing sheet an ask from Draw
is made on: its name, scale and views, the model edges each view draws with
their positions on the paper, and its dimensions and notes with their values
and text.

Provider retention (2026-11-14). An encrypted project's request through
OpenRouter carries `provider.data_collection: 'deny'`, so OpenRouter routes it
only to providers whose policy is not to train on or store prompts, and
refuses it (reported as no eligible route) rather than falling back to one
that does. That is not zero retention: a provider may still keep a request
for a while for abuse monitoring (OpenRouter's stricter `zdr` routing would
narrow that further, at the cost of fewer eligible providers). Requests to
OpenAI's Responses API already carry `store: false`, which leaves OpenAI's
own abuse-monitoring retention. Any other route, such as a user's own
Responses-compatible endpoint, follows that provider's terms. The consent
dialog says all of this. A plaintext project's request is unchanged.

Built-in free assistant (2026-11-23). Hosted deployments may accept the
model provider's data policy for the built-in free OpenRouter model. Before
any encrypted-project request uses that route, the consent dialog says that
OpenRouter and the model's provider may retain the plaintext request and use
it for training. The route digest binds the new data policy, so older consent
for the same model and endpoint must be renewed. The free route uses an
explicit `:free` model, the standard endpoint and zero price caps for
prompts, completions, requests and images. Personal OpenRouter tokens and
deployments outside this opt-in keep `data_collection: 'deny'` on encrypted
requests. The data policy for unencrypted requests is unchanged.

Zero data retention for every plan (2026-11-30, L19 follow-up). OpenZCAD's
own deployments retire the built-in free route: the built-in assistant sends
Free and Premium alike through one pinned OpenRouter endpoint per model with
`zdr: true`, `data_collection: 'deny'` and `allow_fallbacks: false`, and
`AI_ENCRYPTED_FREE_TRAINING_ENABLED` is no longer set there (self-hosted
deployments may still use it). Consent copy version 4 keeps version 3's exact
request and digest fields; on that route the dialog says that OpenRouter
passes the request to the model's host under zero data retention, the host
does not store the request or the reply or train on them, and OpenRouter
processes the request in transit. It no longer says the provider may train.
The route digest also binds a `zero-data-retention` marker, so a route that
loses it is asked again. Consent given to the free route, or to copy version
3, is refused and asked again once. Separately, the built-in assistant now
asks every account once, before its first request on any project, whether to
use it at all; the Worker enforces that answer (`ASSISTANT_DATA_CONSENT_REQUIRED`),
and an encrypted project still needs its own per-project consent as well.

Live local agents (2026-12-05, L21 slice B5, owner decision D3). A local MCP
agent connected to the open tab through the live bridge receives plaintext
tool results on the user's own machine, over the end-to-end encrypted relay
channel, and passes them to whatever model it uses. On an encrypted project
the tab asks before the agent's session exists, with a per-project record
of its own beside the assistant's: the same canonical format with its own
`kind` (`live-agent-consent`) and its own HKDF label for the MAC under the
account key (`OpenZCAD E2EE v1 live agent consent mac`), its own per-device
sequence pin, its own table (`e2ee_live_agent_consents`, migration 0086,
the same erasure fences, forward-only sequence and live row) and route
(`/api/e2ee/live-agent-consents`), naming the route `local-agent|v1` and the
agent's own copy series (`LIVE_AGENT_CONSENT_COPY_VERSION` = 1). Neither kind
opens as the other, so the Worker cannot replay one as the other, and
allowing or revoking one never replaces or re-prompts the other (owner
decision, 2026-12-05). Its copy names the local agent instead of a provider
route, lists what the tools return (including `get_view_image`'s picture of
the view) and says that what the agent's model has received cannot be
recalled. Settings › Encryption › Local agent access lists and revokes it; a
Revoke ends this device's sessions on the project at once and asks again
here until an Allow replaces it. Rotation, membership removal, the reverse
migration, project purge and profile erasure carry or remove it as they do
the assistant's. The assistant's record, checks and gate are unchanged. The
plaintext reaches only the user's machine; the Worker relays ciphertext.

### Settled product decisions

| Question                           | Decision                                                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opt-in or every project?           | Opt-in per account during the beta, then on by default, then the plaintext path is removed.                                                                            |
| Assistant on encrypted projects?   | Ask once per project on each device, stating what leaves the device.                                                                                                   |
| Encrypt project names?             | Yes; invitation emails no longer name the project.                                                                                                                     |
| Unrecoverable accounts?            | Accepted. There is no server-held escrow key. A user who loses every unlock method loses their cloud projects; local copies remain.                                    |
| Turn encryption off again?         | Only during the beta, and not while a project is shared. After default-on, the exit is `.openzcad` export plus cloud deletion, which needs no plaintext server path.   |
| MLS library?                       | `mls-rs` 0.56 with the RustCrypto provider, pinned exactly; OpenMLS is the fallback. The Phase 8 outside review covers the MLS integration and the pinned version.     |
| Accounts that never sign in again? | Kept and encrypted on their next sign-in; product copy says encryption starts at the first sign-in after the switch. Deletion after notice is revisited at default-on. |

## MLS assessment

### Why

The custom design covers membership, per-project epochs, member key
distribution, device revocation, self-removal and owner hand-over. Ten review rounds each found real flaws in it: missing revocation cutoffs, rollback, key
substitution, epoch keys chosen by a departing member, and contradictions
between signer rules. These are exactly the problems MLS was designed and
analysed for. RFC 9420 gives a standard group key agreement: a ratchet tree of
members, numbered epochs, Add, Remove and Update proposals applied by a
Commit, Welcome messages for joiners, and forward secrecy and post-compromise
security. That replaces a protocol only this project would ever review.

### How it would map

Each encrypted project is one MLS group, and each device of each member is
one leaf. A leaf's credential is the device signing key, certified by the
user's identity key; this record's identity and contacts design acts as the
Authentication Service MLS assumes (RFC 9420 §3, §5.3.1). The collaboration
room is the Delivery Service, ordering handshake messages for the group. The
per-epoch project key becomes an MLS exporter secret (label
`openzcad project key`, context the project id). Everything this record
encrypts under the project key is unchanged.

| ADR-024 piece                                                               | With MLS                                                                                                                                                                                                                                                                                                                          | Verdict                         |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Project key and its epochs; [Epoch rotation](#epoch-rotation)               | MLS epochs. The project key is exported per epoch. Any member's Commit starts a new epoch, so rotation never waits for an owner                                                                                                                                                                                                   | Replaced                        |
| Encryption key pair; wrapping the project key to each member                | Per-leaf HPKE keys in KeyPackages and the ratchet tree. Joiners get secrets through Welcome                                                                                                                                                                                                                                       | Replaced                        |
| [Signed roster](#signed-roster) membership and its entry-type table         | Group membership is the ratchet tree, agreed through the GroupContext tree hash. Roles (owner, editor, viewer) move into an application GroupContext extension. Share links keep a small owner-signed share-authority statement for anonymous visitors, who cannot follow the group                                               | Replaced; roles stay app policy |
| Self-removal and the post-removal epoch rule                                | A Commit may not remove its own sender (§12.2), so another member commits a departing member's Remove (or a SelfRemove proposal from the MLS extensions work). The Commit's fresh path secret excludes the removed leaf, which is the rule the custom design had to add by hand                                                   | Replaced                        |
| Revocation cutoffs, device-removal rotation of project keys                 | Removing a device is a Remove of its leaf in every group. Content is signed by the sender's leaf key within an epoch, so a removed leaf cannot sign for later epochs                                                                                                                                                              | Replaced                        |
| Identity-signed device list and its revocations                             | Still needed: MLS has no notion of a revoked credential, and a removed device keeps its certified signing key. The Authentication Service refuses any credential the user's latest device list revokes, in KeyPackages, Adds and external Commits (RFC 9420 §12.4.3.2 warns that a compromised signature key can rejoin this way) | Kept                            |
| Owner anchor transfer                                                       | A GroupContext extension update naming the new owner, committed by the owner and accepted after members verify the new identity                                                                                                                                                                                                   | Replaced, smaller               |
| Project state code (key-state part)                                         | The `epoch_authenticator` (§8.7), designed for exactly this out-of-band comparison                                                                                                                                                                                                                                                | Replaced                        |
| Document version chain, current-head and historical reads                   | MLS orders key state, not stored documents                                                                                                                                                                                                                                                                                        | Kept                            |
| Identity key, contacts list, verified pins, device approval, recovery       | MLS leaves identity binding to the Authentication Service                                                                                                                                                                                                                                                                         | Kept                            |
| Envelopes, content blobs, nonces, decompression limits, dedupe, share links | Storage format and anonymous link access, outside MLS                                                                                                                                                                                                                                                                             | Kept                            |

### What MLS does not give, and what it adds

- **History access.** MLS deletes old epoch secrets for forward secrecy. A CAD
  project must stay readable back to its first revision, and Welcome gives a
  joiner only the current epoch. So each epoch also stores an archive: the
  previous project keys, encrypted under the new exporter key. That
  deliberately trades forward secrecy for stored content, which members are
  meant to be able to read. Post-compromise security for later content
  remains.
- **Historical authority.** Keys alone let a joiner decrypt an old version,
  but not check that its author held an editing role in the epoch it names:
  the current tree no longer holds removed leaves or old roles. So the
  archive also keeps an epoch record for every epoch: the GroupContext (tree
  hash, confirmed transcript hash, roles extension), the public ratchet tree
  needed to replay it, the epoch's Commit, and every proposal that Commit
  applies by reference (§12.4), such as a SelfRemove or a Remove sent ahead
  of time. When a Remove carries out a signed leave request rather than a
  SelfRemove, the record also keeps that request, and the Commit binds its
  hash in the Commit's authenticated data, which the committer signs and the
  transcript covers. Application messages are outside the transcript
  (§8.2), so without this binding a replaying browser could not tell a
  requested leave from an unauthorised eviction. A Commit holds only the hash of a referenced proposal, so without
  the proposal itself a joiner could not replay the epoch or see who asked
  for the change. All of it is encrypted under that epoch's exported key. To verify an old version, a browser replays the records forward from
  the newest owner-signed checkpoint. It checks each Commit against the
  confirmed transcript hash of the next record, then checks the author's
  leaf and role in the named epoch. The owner's browser signs a checkpoint of
  the current GroupContext and tree every few hundred epochs, so replay stays
  short. A version whose chain does not verify is shown as unverified, never
  trusted on the server's word.
- **Authorization.** MLS lets any member propose and commit (§3.2, §16.11).
  Every member's browser must reject, in commit validation, any Commit or
  proposal its sender's role does not allow. Viewers may commit only Updates
  of their own leaves; only the owner adds members or changes roles. Leaving
  is a proposal, never a Commit by the leaver, because a Commit may not remove
  its own sender (§12.2). The departing member sends a SelfRemove proposal
  where the chosen library supports the MLS extension for it. Otherwise it
  sends a signed leave request as an application message and stops sending
  content. Any remaining member's browser, viewers included, must commit the
  removal before its next write. Policy accepts that Remove from any role,
  because it removes only the member who asked. Until it is committed, the
  departing member still reads new versions, as with any removal that waits
  for an online member. Rejecting commits from unauthorised senders is ordinary MLS
  application policy, and simpler than the typed roster it replaces.
- **Sequencing.** The Delivery Service must pick one Commit per epoch; the
  application must resolve conflicting Commits (§14). The room already
  serializes writes, so it accepts the first valid Commit for an epoch and
  rejects the rest, and the loser rebases. A malicious Delivery Service can
  still delay or withhold messages (§16.9), the same limit
  [Version integrity](#version-integrity) already states.
- **Binding versions to epochs.** A removed or downgraded member keeps the
  old project key, so a version could claim the old authority while naming
  the current head as its parent. Review found this hole in the custom roster
  as well. MLS fixes the key side, because the removal Commit gives later
  epochs keys the removed leaf never sees, but versions must use those epochs
  too. Every project envelope names the MLS epoch it was written in and is
  encrypted under that epoch's exported key. A version's epoch may never be
  older than its parent's. The room accepts a new current head only under the
  group's current epoch, and browsers check the role of the author's leaf in
  that epoch. A late signature under old authority is then refused, wherever
  it claims to sit. What remains is the fork-consistency limit already
  stated: a server that hides the removal Commit from some members.
- **Long-offline devices.** A device must process every Commit since it was
  last online, or rejoin. Rejoining uses an external Commit (§12.4.3.2). It
  covers a device whose browser storage was cleared, including a user's only
  device on a project nobody else is in. It is also exactly the path a
  stolen, removed device would use to reinsert itself. Any secret the rejoin
  proves must already be known to the current members, because a pre-shared
  key feeds the shared key schedule (§8.4). The proof is therefore a
  per-epoch rejoin PSK that every member of the epoch derives anyway. The
  library spike ([PR #748](https://github.com/esaueng/OpenZCAD/pull/748)) found
  that neither candidate library lets an external joiner present a resumption
  PSK (§8.6), so the rejoin PSK comes from the exporter instead:
  - In each epoch, every member derives
    `MLS-Exporter("openzcad rejoin psk", project id, 32)`. It registers the
    result as the external PSK with id `ozc-rejoin/<epoch>`, kept for the
    retention window.
  - Each of a user's devices, as it processes an epoch, also stores that
    epoch's rejoin PSK on the server, wrapped under the user's current account
    key.
  - A device that has lost its MLS state first unlocks the account key with a
    passkey, the recovery key or approval from another device. It then fetches
    the newest wrapped rejoin PSK and sends an external Commit that includes
    it as an external PSK.
  - Every member's browser accepts that external Commit only if all of these
    hold:
    - **The identity is still a member.** The roles extension in the current
      epoch's GroupContext lists the credential's identity with its current
      role, so a rejoin can only bring back another device of an existing
      member. It never re-adds a removed member, and it never grants a
      different role.
    - **The device is not revoked.** The credential is certified, and not
      revoked, in the newest device list of that user the browser has seen.
      Removing a device signs that revocation with the identity key, as
      before, besides removing its leaf.
    - **The PSK is fresh enough.** Its epoch is later than three cutoffs:
      that user's newest device revocation; the identity's most recent removal
      from, or role change in, this group; and the most recent Remove of a
      leaf carrying this same credential, recorded by every member from the
      group's own Commits. The last cutoff needs nothing from the device list.
      A server that withholds a device-list revocation cannot stop it, because
      every member processed the Remove itself.
    - **The PSK is recent.** Its epoch is within the members' retention
      window, which the application chooses (the spike used four epochs).
  - A removed device fails twice over. Its revocation is recorded, and the
    account key was rotated when it was removed, so it can unwrap only PSKs
    from before its removal, which the epoch rule refuses.
  - A removed member fails at the first check whatever PSK they hold. Coming
    back requires an Add from the owner.

  **The last leaf.** Rejoin needs a PSK later than the removed leaf's cutoff,
  and such a PSK exists only if some member advances the group after the
  removal. If the device being removed is the only leaf left in a group (a
  solo project whose one device was lost), there is no such member. The
  stolen device may also still be online, and could inject leaves of its own
  while its credential is still valid. So the order is fixed:
  1. **Revoke first.** The browser performing the removal holds the account
     key and unlocks the identity key. It signs the device-list revocation
     before anything else. That same entry certifies its own credential as
     the named replacement for the revoked one.
  2. **Refuse the revoked credential everywhere.** From then on, every
     member refuses any Commit, proposal or content signed by a revoked
     credential, wherever it claims to sit.
  3. **One narrow exception.** In a group where every remaining leaf of the
     user carries the revoked credential, the named replacement credential,
     and no other, may rejoin with the newest pre-revocation PSK. Its
     external Commit must remove every leaf that carries a revoked
     credential. mls-rs does that in the same Commit. With OpenMLS it is the
     immediately following Commit, and members accept no other content in
     between.

  The stolen device cannot use the window: its credential is already
  revoked, so its own Commits and external joins are refused, and the
  exception names only the replacement.

  A device that cannot meet these rules, for example after an absence longer
  than the retention window, comes back one of two ways:
  - **Other members remain.** Any current member's browser may commit an Add
    of a new leaf for an identity the roles extension already lists, with
    that identity's existing role. It must first run the same credential
    checks: the credential is certified, not revoked, and certified after
    that identity's latest leaf removal. This changes no membership, so it
    needs no owner. Adding a new identity, or changing a role, stays
    owner-only.
  - **The user is the only member.** If the roles extension lists only this
    user's identity and none of their leaves can act, nobody is left to
    commit anything. The owner's browser then performs an identity-authorized
    group reset. It signs, with the identity key, a reset entry naming a new
    MLS group for the project, and creates that group with its own leaf. It
    carries over the earlier project keys from the user's account-key-wrapped
    copies, which every accepted project keeps. Old versions stay readable,
    and the version chain continues under the new group's epochs. A reset is
    refused whenever the newest group state the browser can find lists any
    other identity. That check is only as good as that state, and a browser
    that has lost all its MLS state has no pin of its own. A compromised
    server could show it an epoch from before collaborators joined, and the
    reset would then fork the project away from them. Two mitigations bound
    this. The browser also checks the newest membership record it can
    authenticate itself: a copy of the roles extension, wrapped under the
    account key, that each of the user's devices updates whenever it accepts
    a membership change. The user must also confirm, in plain words, that the
    project has no collaborators. A reset entry is signed and public, so a
    collaborator's browser that later sees one excluding them reports the
    fork, and the project state code exposes it. A reset is therefore a
    recovery tool that can create a fork under a compromised server, not a
    guaranteed-safe operation, and the ADR claims nothing stronger. The spike ran each
    of these rules on its own in both libraries, and each refusal fired for
    exactly its intended reason. Not yet covered: a removed device failing both
    rules at once, the account-key rotation and the server-stored wrapped PSKs,
    and the removal rule for a member who was removed and later re-added. Phase
    5 tests add them. With OpenMLS, a rejoining device whose old signing key was
    lost needs a second Commit to remove its stale leaf. mls-rs replaces the
    leaf in the same external Commit.

- **A new dependency.** MLS needs a maintained implementation; this is not
  something to hand-write. It loads lazily, outside the entry chunk.

### Implementations

| Library                               | Notes                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mls-rs` (AWS Labs, Rust, Apache-2.0) | Claims full RFC 9420 conformance and WASM builds. Its `mls-rs-crypto-webcrypto` provider runs on SubtleCrypto, which matches this record's WebCrypto-only rule. That provider's maturity and documentation need checking  |
| OpenMLS (Rust, MIT)                   | Independent SRLabs audit (sponsored by the Sovereign Tech Agency), published 2026-05-27: eight findings, one High; seven fixed in released versions. Browser use needs wasm-bindgen glue; no browser-specific audit found |
| `ts-mls` (TypeScript)                 | Pure TypeScript with `@hpke/core`, aimed at browsers. No independent audit found                                                                                                                                          |

Cipher suite `MLS_128_DHKEMP256_AES128GCM_SHA256_P256` (0x0002) keeps every
primitive on P-256, SHA-256 and AES-GCM, all native to WebCrypto. The
mandatory-to-implement X25519/Ed25519 suite (0x0001) is the fallback if a
library's P-256 path is weaker.

(Amended 2026-12-02: moving projects to an ML-KEM-768 + P-256 hybrid suite
by ReInit is stage (c) of the
[post-quantum migration](#amendment-2026-12-02-post-quantum-migration),
approved by the owner on 2026-12-03; see
[Stage (c): post-quantum MLS](#stage-c-post-quantum-mls).)

### Decision

Decided 2026-10-19, on the evidence of the library spike
([PR #748](https://github.com/esaueng/OpenZCAD/pull/748)). The merged
[report](../plans/mls-spike-2026-10.md) and re-runnable harness in
`spikes/mls/` preserve the evidence for that decision.

- **Library.** `mls-rs` 0.56 with its RustCrypto provider
  (`mls-rs-crypto-rustcrypto`), built to WASM and run in a lazily loaded
  module Worker on cipher suite 0x0002. Every MLS crate is pinned to an exact
  version (`=0.56.0` and its matching companions). A version bump is a
  reviewed change of its own, never a range update. Licences are
  permissive (the spike found no copyleft in the dependency tree). The
  current 0.58.0 pin uses the [vendored crates.io release](../../packages/mls/crate/vendor/README.md)
  while the ReInit member-count fix awaits an upstream release.
- **Why `mls-rs`.** The spike ran every scenario, including all the rejoin
  rules, in Node, Chrome, WebKit and Safari. Compared with OpenMLS it has
  smaller state (about 4 KB against 25–30 KB) and a smaller lazy WASM (407 KB
  gzip against 579 KB). Role and device checks run in one policy callback
  (`MlsRules::filter_proposals`) on both send and receive. It supports
  SelfRemove, and a wiped device replaces its own stale leaf in one external
  Commit.
- **The departure from WebCrypto only.** The `mls-rs` WebCrypto provider
  fails every Commit in Safari and WKWebView, so MLS primitives run in
  RustCrypto inside WASM. Everything else (envelopes, wrapping, signatures,
  dedupe) stays on WebCrypto, as Phase 2 builds it. The spike harness can be
  re-run, and the WebCrypto provider is adopted once it passes the WebKit
  run.
- **The accepted risk.** `mls-rs` has no third-party audit and publishes no
  security advisories. OpenMLS has more outside scrutiny and passed the same
  scenarios, so it stays the fallback. The Phase 8 outside review explicitly
  covers the MLS integration and the exact pinned `mls-rs` version: the
  policy callbacks, the rejoin rules, the history-archive replay, and the
  crate itself at that version.

  **Welcome removal-history limitation and resolution (issue #817).** The
  original integration carried leaf-removal records in the committer-signed
  GroupInfo extension (0xF0A3). Fabricated extra records can make rejoins
  stricter, but the signature does not prove completeness: any current
  member allowed to commit an Add, including a viewer recovering an existing
  member's device, could omit records. A joiner would then accept a stale
  rejoin or a removed signing key that established members, which processed
  the removing Commits, reject. The owner accepted this existing-member
  attack for #784's merge; that acceptance did not make omission safe.

  Joining by Welcome and rejoining by external Commit now require the
  epoch-record archive. Starting with the signed epoch-zero GroupInfo, the
  browser verifies every public proposal and Commit through the target
  epoch, checks each resulting GroupContext and public tree against its
  record, and binds the final state to the joining GroupInfo. It derives
  removal records from applied Remove and SelfRemove proposals and the prior
  tree, then requires exact agreement with the carried records. Missing,
  omitted or fabricated history is refused before admission; a failed join
  restores the previous session and KeyPackages. This keeps the existing
  role, credential, PSK and removal rules and the V1 archive format.
  Callers supply either the initial GroupInfo and the complete archive,
  or an owner checkpoint (a GroupInfo of epoch K signed by a leaf its own
  roles list as owner and that a currently certified device certifies)
  and exactly the records after K. The app produces an owner checkpoint
  after at most 256 epochs when the owner next commits, and refreshes it
  after an owner-device revocation (slice 8-C5b). Editor Commits carry the
  owner's manifest unchanged; a history beyond the verifier's bounds needs
  a newer owner checkpoint.

  Historical document authority uses the same policy replay without a live
  leaf, including read-only approved devices. It verifies the exact target
  roster, roles and tree; device certification or a registry entry alone
  cannot authorize a document, retained revision, or intermediate log entry.
  Replay is bounded to 8,192 records and 64 MiB. A missing signed cutoff
  never permits live admission of the revoked credential. Its unknown-time
  PSK fence remains enforced on live joins. Historical replay may count
  that credential only within the exact independently authenticated
  prefix, which must reach its accepted context and tree before returning
  any authority. Known signed cutoffs still apply within that prefix.

  An owner-signed manifest binds the project, owner identity fingerprint,
  generation roots and key-epoch bases, which MLS GroupInfo alone does not
  bind. New project creation and verified recipient-bound invitations
  establish owner intent independently. Each account transfers its accepted
  roots and latest state in an account-key-MACed, certified-device-signed
  record; local durable pins reject withdrawal, rollback, sequence forks,
  and reuse of an already accepted key epoch by a new generation. Replay
  must reach the exact independently authenticated terminal GroupContext;
  a valid competing transcript with different roles is refused. Historical
  reads retain the exact requested epoch while verifying through that
  terminal state. Reset archives retain earlier roots and their terminal
  GroupInfo. An identity-signed version-2 reset binds a hash of those roots
  and the exact prior state, permitting solo recovery when the last writer
  is revoked without trusting that writer's server record on ordinary reads.
  A live writer with independent roots can also replace a retired writer's
  record using its authenticated MLS state.

  A withdrawn record stays refused: a device that pinned a record and is
  given none never treats the project as unanchored. The project's owner can
  put the record back from a certified device's own pin, after a plain-words
  confirmation (issue #1704). The restored record restates the pinned roots,
  key epoch and GroupInfo one sequence later, sealed under the current
  account key. It is written only when the pin names this account under its
  current identity as owner and the pinned record still opens under the
  account's keys. The server stores it only while the account holds no
  record for the project; a record that exists is advanced only by the
  compare-and-swap. Other devices accept it as any newer record, against
  their own pins. No pin is dropped, and an identity that was set up afresh
  (rather than rotated) cannot restore: its keys prove nothing about the
  pinned owner. The device reads the record back and pins it only when it is
  the record it wrote or a verified successor; a read-back it refuses leaves
  every pin as it was.

  Encrypted archives use provisional admission: a Welcome join can export
  only the key needed to decrypt its archive until verification completes.
  An external rejoin without the old archive submits a provisional Commit;
  existing members validate it independently and supply the archive under the
  new epoch's exporter. The joiner verifies that chain and rechecks its
  original request against the pre-Commit cutoffs before confirmation.
  Normal group operations remain blocked across sealed-state restoration.
  Malformed downloads preserve an accepted provisional rejoin for retry;
  verified policy rejection or explicit discard restores its prior state.
  Session contents use version 2 and reject version 1, which could retain
  previously unverified cutoffs. The outer sealed envelope is unchanged.
  Rust also rejects a revoked directory device without its cutoff, matching
  TypeScript. Application checkpoint production and historical authorization
  use these same verified roots and replay rules.

  This check authenticates the public transcript and removals. It does not
  re-evaluate historical device-list authorization from today's revocations,
  or prove historical PSK possession or secret schedules. Historical version
  authorization still needs the checkpoint and device-list evidence described
  above. An inviter presenting a wholly different fork to a new device with
  no previous pin remains within the existing fork-consistency limitation.

The pieces marked Replaced above are superseded, and Phases 3 and 5 are
scoped around MLS group operations. Phase 2 keeps only the envelope, nonce,
wrapping, decompression, dedupe and fingerprint work.

## Delivery phases

The Phase 8 legacy reader negotiates
`application/vnd.openzcad.legacy-project-frame` with `Accept` on existing
project and revision GET routes. The frame is `u32 metadata length | JSON
metadata | raw storage bytes`: inline text or the original gzip snapshot.
The Worker supplies storage lengths/checksum and copied-source aliases;
authenticated project-scoped asset reads relay gzip bytes. CAD parsing,
history migration, hydration and alias reconciliation run in the browser,
with bounded downloads/decompression and checksum/size checks. Older Workers
may answer normal JSON. The old server reader remains during qualification;
outside review still gates its deletion and production activation.

Phase 1 moves the server logic into the browser while data is still plaintext,
so the existing Vitest, parity and Playwright suites prove the behavior before
any encryption lands. After that, encryption is a storage-format change.
Estimates are judgment, not measurement.

| Phase | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Estimate     |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 0     | This ADR and roadmap row L11. A privacy policy page is a prerequisite for any public encryption claim; OpenZCAD has none yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 1 PR (this)  |
| 1     | Thin server, still plaintext: the browser creates projects, mints revisions and checkpoints, duplicates, branches and adopts, splits import assets and runs the room merge. Copy rollback and finalize compare client-supplied digests. The room conflict reply carries the base version. The server keeps size and envelope checks.                                                                                                                                                                                                                                                                                                                                                                                        | 5–6 PRs      |
| 2     | Crypto core package: envelope v1 with algorithm versioning, project envelopes and project-free content blobs, STREAM chunk nonces with one key per envelope, AES-256-GCM, HKDF, ECDH wrapping, authenticated-data binding, chunked blobs that detect truncation, fixed test vectors and a fuzzed envelope parser.                                                                                                                                                                                                                                                                                                                                                                                                           | 1 PR         |
| 3     | Keys and devices: identity keys, device lists with per-project revocation cutoffs, identity-signed contacts lists, certified device signing keys, D1 key tables, setup with a required recovery key, passkey unlock, device approval by QR scan or commitment-based code comparison, desktop Keychain storage and an Encryption section in Settings with identity-key certification of devices, device removal and recovery-key replacement with the rotations they require, and the sign-out choice. Setup screens load lazily (entry budget). Playwright fixtures seed device keys. With MLS: the `mls-rs` Worker, sealed MLS client state in IndexedDB, KeyPackages, and leaf credentials certified by the identity key. | 4–5 PRs      |
| 4     | Encrypted projects, opt-in per account: documents, revisions, assets, names, thumbnails, measurements, view state and archived exports; the room relay; version-integrity checks. Each project records a format version so older builds say "update to open". Breaking storage and API change.                                                                                                                                                                                                                                                                                                                                                                                                                              | 2–3 PRs      |
| 5     | Sharing: owner-signed invitations, member key wraps, share links with fragment keys, the owner-signed roster with client-side role checks, new epochs on removal, member-started epoch rotation enforced by writers, seen and verified key pins, fingerprints, and the project state code. With MLS this phase is built on group operations: one MLS group per project with the roles-extension commit policy, Welcome-based invitations, SelfRemove, exporter-derived project keys with the key and epoch-record archive, and rejoin with exporter PSKs. The custom roster and epoch entries are not built.                                                                                                                | 2–3 PRs      |
| 6     | Assistant consent on encrypted projects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1 PR         |
| 7     | Migrate existing projects: each owner's browser encrypts every revision and asset, then the server deletes the plaintext, including legacy `document_json` rows and the room's retained history. Beta-only reverse path for turning encryption off. Needs its own production authorization.                                                                                                                                                                                                                                                                                                                                                                                                                                 | 1–2 PRs      |
| 8     | Default on; delete the server document pipeline and the off switch; keep a browser read path for legacy plaintext projects; update `docs/SELF_HOSTING.md`; outside review of the crypto and key flows. The review explicitly covers the MLS integration and the exact pinned `mls-rs` version.                                                                                                                                                                                                                                                                                                                                                                                                                              | 1 PR, review |

Total: 18–23 PRs.

Phase 8's outside review starts from the
[review packet](../reviews/adr-024-e2ee-review-packet.md).

## Consequences

- Lost keys mean lost cloud data. Support cannot recover or inspect a project;
  bug reports rely on user-exported `.openzcad` backups.
- Schema migrations run only in the browser, permanently. An old project keeps
  its old format until someone opens it, every migration step ships in the app
  indefinitely, and one-off database backfills over document contents (like
  those in migrations 0002, 0010 and 0011) become impossible.
- The server can no longer stop a buggy or hostile editor from storing a
  document other members cannot open; client-side validation and keeping the
  last good version are the defense.
- Abuse reports cannot be checked against stored files; quotas and account
  suspension are the remaining levers.
- `.openzcad` backups stay plaintext files the user holds. A
  passphrase-protected backup format can follow separately.
- D1 Time Travel and the room's point-in-time recovery (it is a SQLite-backed
  Durable Object) retain migrated plaintext for up to 30 days; release notes
  must say so.
- Shelf loading unwraps one key per project, cached in memory for the session.
- Keychain storage adds Tauri commands that only the manual Apple Silicon
  workflow exercises in the real WebView; running it remains the maintainer's
  call.
- Publishing each release's bundle hashes next to `/build-meta.json` narrows,
  but does not close, the web code-delivery gap.

## Alternatives considered

- **Worker-side encryption** with per-account keys derived from a Worker
  secret. One or two PRs, keeps every server feature, and protects against
  leaked database and bucket copies, but anyone controlling the Worker or its
  secrets reads everything. It is not a step toward this design.
- **Passphrase-derived keys.** Users would need a second secret beside their
  email, and a memorable passphrase needs a memory-hard KDF (a new WASM
  dependency) to resist offline guessing. A full-entropy recovery key plus
  passkeys and device keys gives the same coverage without either.
- **Server-held escrow** of account keys for recovery. It would make support
  recovery possible and defeat the purpose of end-to-end encryption.

## Amendment 2026-10-24: project data

Phase 4 settles how project data is stored. These points refine the record
above; the settled product decisions are unchanged.

- **Two more project envelope kinds.** `project-info` holds the name, the
  thumbnail reference and the archived exports, so the shelf opens without
  the document. `key-archive` holds an epoch's previous project keys, the
  dedupe secret and the epoch record (see
  [What MLS does not give](#what-mls-does-not-give-and-what-it-adds)). Their
  wire codes follow the existing four, which do not change.
- **A version log instead of chain walks.** An autosave overwrites the
  previous envelope, so no browser can walk the hash chain through versions
  the server no longer keeps. The server keeps a log of every signed header
  it accepted: the envelope prefix, the version hash, the signed timestamp
  and the signature. The signature covers exactly those, so browsers check
  the chain, every signature, rising versions and key epochs, and the pinned
  head across overwritten autosaves without the bodies, and refuse rollback
  and forks as [Version integrity](#version-integrity) requires.
- **Signed revision inclusion.** Each document body maps its retained
  revisions to their version hashes. A historical read proves a retained
  revision belongs to the history through the signed current head, not by
  walking the chain back.
- **The epoch binding replaces the roster entry hash.** The 32 bytes each
  project envelope header reserved for the roster entry hash now carry a
  hash of the project id, the key epoch and the MLS `epoch_authenticator` of
  the epoch the version was written in. The byte layout is unchanged.
- **The key epoch is a project-key generation.** It increases monotonically
  and keeps increasing across identity-authorized group resets, so it is not
  the epoch number of any one MLS group.
- **Project keys are also wrapped under the account key.** Each epoch's
  project key is wrapped under each member's account key, which is the copy a
  group reset carries forward.
- **Per-project leaf keys.** Where [How it would map](#how-it-would-map)
  says a leaf's credential is the device signing key, each device instead
  generates a leaf signing key per project, and the device signing key, which
  the identity key certifies, certifies it for that project. Credential
  checks follow that two-step chain back to the device list. The leaf key
  signs only MLS messages. Project envelopes (versions, share snapshots,
  measurements, view state) stay signed by the author's certified device
  signing key, as [Version integrity](#version-integrity) states, so a
  verifier needs only device lists to identify the author. A version is tied
  to MLS authority by its epoch binding plus a check that the identified
  device holds a leaf, certified by that device, with an editing role in the
  version's epoch, which is the "role of the author's leaf in that epoch"
  check under [What MLS does not give](#what-mls-does-not-give-and-what-it-adds).
- **Owners rejoin their own solo groups.** An owner device that lost its MLS
  state rejoins a group by External Commit, using the rejoin PSK wrapped
  under the account key. KeyPackages are deferred to Phase 5, where
  invitations need them.

## Amendment 2026-10-30: library folders

Library folders group projects on the shelf. Until now they stayed in each
browser's storage; they now sync through the account
(`/api/library-folders`, migration 0045). Folder names are the owner's own
words, so an account whose projects are encrypted stores its folders sealed
under the account key. These points extend the record above; nothing in it
changes.

- **One sealed record per account.** The whole folder set (names, pins,
  covers, order, membership and the merge stamps) is one record, sealed with
  AES-256-GCM under a key derived from the account key by HKDF-SHA-256 with
  an empty salt and the info label `OpenZCAD E2EE v1 library folders key`.
  The label is distinct from every other account-key derivation, so this key
  never opens or authenticates anything else.
- **Layout.** A version byte (1), the account-key commitment of the key that
  sealed it (32 bytes, the value the device list already publishes), a
  sequence number (4 bytes), a fresh random 96-bit IV, then the ciphertext and
  tag. The additional data is the label `OpenZCAD E2EE v1 library folders`, a
  NUL, the user id, a NUL and the whole header, so the commitment and the
  sequence cannot be changed and the record cannot move to another account.
  Plaintext is at most 190 KiB, which keeps the base64url record under the
  Worker's 256 KiB cap.
- **Rollback.** Each browser pins the highest sequence it opened or wrote and
  writes the next one. A record below the pin is treated as rolled back: the
  browser overwrites it with its own set at a higher sequence. Every browser
  keeps its whole set and merges per field by stamp, so the overwrite loses
  nothing that the next merge cannot restore.
- **Account-key rotation.** A record whose commitment names another account
  key was sealed before a rotation. A browser holding the current key cannot
  open it and overwrites it with its own set, as for a rollback. Folder
  changes made only on a removed device are lost, which matches
  [Key lifecycle](#key-lifecycle): rotation protects what comes after.
- **Refusals.** A record that fails authentication, or has a version this
  build does not know, is left untouched and sync stops for the visit; a
  browser never overwrites what it cannot read for a reason other than those
  two.
- **What the server sees.** Ciphertext length, write times, revision count
  and the commitment, which the device list already shows. Project ids in
  membership are inside the ciphertext. A plaintext folder record left from
  before the account encrypted is read once and rewritten sealed. Once a
  browser has pinned a sealed-record sequence, plaintext is a downgrade: it
  is not merged, and the browser reseals its own set above the pin, as for a
  rollback. A server response cannot re-enable the legacy migration. An
  account-scoped memory floor preserves that pin for the visit even when
  browser storage is blocked, full or absent; durable protection across
  reloads still requires browser storage.
- **Worker enforcement.** The Worker cannot read a sealed record. It refuses
  a plaintext record from an account whose projects must be encrypted, as it
  refuses a plaintext project (decision D2).
- **Review.** This is a new account-key derivation and record format, so the
  Phase 8 outside review covers it with the other account records.

## Amendment 2026-11-14: the account library rule

Encrypting existing projects and accepting an encrypted invitation need no
"Encrypt new projects" opt-in. Keying the library on the opt-in alone let
such an account keep storing plaintext beside its encrypted projects:
folder records that name them, and device projects saved to the account
that may be "Keep both" or recovery copies of them.

- **Rule.** An account's library is encrypted when it opted in, or owns or
  is a member of a project stored encrypted (format 2). New blank projects
  still follow the opt-in alone.
- **What it covers.** Library folder records are stored sealed only, and a
  device project saved to the account is adopted encrypted. The Worker
  refuses a plaintext folder record (`LIBRARY_FOLDERS_ENCRYPTION_REQUIRED`)
  and a plaintext adoption (`ENCRYPTED_PROJECTS_REQUIRED`) for such an
  account, and reports `libraryEncrypted` with the stored preference.
- **The browser decides before sending.** It asks the opt-in exactly as
  before, with every guarantee of decision D2, then the Worker's
  `libraryEncrypted`, which can only add encryption. An answer it cannot
  read while encrypted projects are open refuses
  (`E2EE_PREFERENCE_UNVERIFIED`) rather than reading as no. A folder sync
  that meets the refusal mid-visit seals from its next round.

### Encryption config on first use

The hosted beta and stable web builds and their desktop and iOS bundles
require a successful JSON response from `/api/e2ee/config` with a boolean
`enabled` before a device without a pinned opt-in or post-quantum floor
creates an account project or writes a library record. Either boolean is
a valid answer and the normal encryption decision follows. A 404, HTML
page or malformed reply stops the write. For a new project, the client shows
“Can’t reach the encryption service” and offers Retry, which requests fresh
config. Existing device pins continue to apply.

The client selects this policy at build time with
`OZ_REQUIRE_E2EE_CONFIG`. Self-hosted web builds leave it off so a missing
encryption route still supports plaintext-only deployments. See
[Self-hosting](../SELF_HOSTING.md#end-to-end-encryption).

### Account settings

Settings are the user's own words and habits: custom assistant
instructions, units, theme, keymap, viewport and sketching preferences. An
account whose library is encrypted (the rule above) stores them sealed.

- **What stays readable.** The Worker acts on two parts of the settings: the
  sharing switch, which authorizes invitations and live connections, and the
  assistant's route (on or off, whose credential, provider, endpoint, model,
  reasoning effort, output and time limits), which it uses to call the
  provider. `settings_json` holds only those (`accountServerSettings`),
  every other field at its default.
- **Sealed record.** The whole settings are one record in
  `user_settings.sealed_settings` (migration 0057), with the library-folder
  layout under its own key: HKDF-SHA-256 of the account key, empty salt, info
  `OpenZCAD E2EE v1 account settings key`, additional-data label
  `OpenZCAD E2EE v1 account settings`. Plaintext is at most 32 KiB. The
  shared code is `sealed-records.ts`; the folder record now uses it too,
  with its bytes unchanged (pinned by its fixed vector).
- **Reads.** The browser opens the record and takes the readable part from
  `settings_json`, which wins for the fields the Worker acts on. A record it
  cannot use (another account key, a sequence below its pin, failed
  authentication), or locked keys, leaves this device's own values for the
  sealed fields. Readable settings left from before the account encrypted
  are sealed by the first read that holds the account key.
- **Writes.** The browser sends the readable part and a new record, at a
  sequence above both its own pin and every record it has seen the account
  hold (read from the header, which needs no key), so no device reuses or
  lowers a sequence. Where the account holds no record, the sequence also
  moves past the settings revision (amended 2026-12-22): the account may
  have sealed before and gone back to readable settings, and every sealed
  write raised the revision too, so a device that pinned one of those
  sequences does not refuse the new record as a rollback. A device with
  locked keys sends the readable part alone and the Worker keeps the stored
  record; while the account's settings are still readable from before and
  unsealed, it refuses that write instead
  (`SETTINGS_SEAL_REQUIRED`), since it would reset them for every device.
  The Worker refuses a write that carries more than the readable part, or
  that omits fields it would fill from the stored copy
  (`SETTINGS_ENCRYPTION_REQUIRED`).
  A stored record binds writes the same way once the library is no longer
  encrypted (amended 2026-12-22, owner decision). The library rule is read
  live, so it turns false when the account opts out with no encrypted project
  left, or its last one goes, while its private settings are still only in the
  record. A device with locked keys then still saves the readable part, and
  the Worker keeps the record. A device that opened the record moves the
  settings back to readable storage with its next save, which carries all of
  them and says so (`replacesSealedSettings`); only that write drops the
  record. Holding the current account key is not enough: a record under a
  replaced key that this device never opened (superseded, below) is kept
  too. If no device ever opens the record, every device still saves the
  readable part, and its private settings stay on that device, reported as
  not in the account. Encrypting the library again ends that: a save then
  replaces a superseded record as on any encrypted account. A browser from
  before that field seals the settings again instead. A readable write
  carries the library rule in its own statement, so one admitted before
  another tab turned encryption on stores nothing and answers 409. The other
  way round, a record sealed over a superseded one says that this device
  never opened it (`replacesSealedSettings: false`), and lands only while the
  library is still encrypted; refused, the browser saves the readable part
  and keeps the rest, without a retry. Until
  this amendment such an account dropped the record on any write, so a new
  browser changing one setting replaced the account's private settings with
  its own.
- **Never sealing over a record it has not opened.** Each device keeps,
  per account in device storage, the record the account held when it last
  read or wrote, that record's settings once opened, and what it showed in
  their place while it could not open them, with the settings revision it
  saw the record at. A sealed save replaces the account's record only after
  this device opened it at the revision the save names (the Worker's
  revision check then makes sure it is still the one replaced; a revision
  learned elsewhere, such as from a credential change, sends the device to
  read the account first, and a refresh that cannot confirm the revision
  stops the save as a conflict). While the device shows its own values in
  place of a record it could not open, a save merges onto the account's
  settings: each field changed since what it showed or last sent keeps the
  device's value, every other field takes the account's. That ends once the
  page adopts an account copy it opened or a save catches up. Two devices
  that can both open the record merge field by field as well, and so do the
  devices of an account that stores its settings readable (amended
  2026-12-22, [settings merge field by
  field](#amendment-2026-12-22-settings-merge-field-by-field); until then the
  last writer won on the whole settings). A save that
  merged becomes the new base, so an edit queued behind it merges too, and the
  state survives a reload; the page folds the merged result into what it
  shows, keeping edits made meanwhile. A record sealed under a replaced
  account key opens only when it is exactly the record this device last
  opened or wrote (its digest is kept in device storage, and a read with
  locked keys leaves it alone), with the key the page held until it saw the
  rotation or through the account-key history across identity generations
  (each replaced key is wrapped under its successor), and is resealed under
  the current key at once. The replaced key vouches for nothing else,
  whatever its sequence (#2618): a removed device, or a K₁ recovered from a
  Seal 1 copy, could otherwise write settings, custom instructions included,
  that every device adopts. Such a record is superseded: the device keeps
  its own values, and while the library is encrypted its next save replaces
  the record rather than waiting for a device that may never come back, past
  the record's sequence unless that is above the Worker's restart ceiling (it can then only be forged).
  The carry-over is per device and durable (`accountRecordRotation.ts`):
  the page about to rotate reads the records first, under the key it is
  replacing; once its key changes it carries what it accepted over; and the
  commitment it last carried the records to is kept, so a later unlock under
  any other key (a closed page, a rotation on another device) carries them
  over through the history until every record kind succeeds. The page about
  to rotate reads every record whose route is open, whether or not it ever
  opened that record before: under the key being replaced it is the
  account's own content, accepted only while that key is still the current
  one when the read completes. A kind whose route is closed to the account
  for now (link names and consents while encrypted projects are off) is not
  asked and keeps the carry-over pending, since the flag may return over
  records still there. Cancelled invitations are served to read whatever
  the flags, so that read always runs, at once rather than behind a kind
  that waits on the config, and a 404 from it means "no record to carry"
  only when the config does not report the route (`invitationTombstones`),
  never on its own; only their write waits for sharing. A cancelled-invitations
  read also answers nothing, not an empty list, when the key it classified
  the record against stopped being current while it awaited, checked with
  no await in between (#2661 re-check). The
  Worker stores a sealed record only when its header's commitment names the
  key the device-list head certifies, fenced on that head in the same
  statement (`sealedRecordSequence.ts`), and answers 409; the browser then reads the account
  again and seals its pending edit under the key it holds. A save also checks,
  right before it sends, that the page still holds the key it sealed with,
  and seals from its own copy of it. A device that cannot open the record (keys locked, behind its
  pin, altered, or a key it cannot reach) saves the readable part only and
  reports the rest as kept on this device (`SETTINGS_SEAL_DEFERRED`), so its
  edit stays pending instead of reading as saved. The device keeps one copy
  of the settings, so once another account reads or saves them there, every
  other account's state is dropped rather than merged against a copy that is
  no longer its own.
- **Unanswered library rule.** Only a Worker without the encryption routes
  reads as "not encrypted"; one that cannot be reached or fails refuses the
  save (`E2EE_PREFERENCE_UNVERIFIED`), so settings never leave readable on a
  guess.
- **Custom instructions** travel with each assistant request
  (`customInstructions`) instead of being read from the stored settings, so
  the Worker still adds them for the provider. The request gained a field,
  so the consent copy lists it and moves to version 3, which asks again on
  every encrypted project; the transit sentence no longer says the server
  adds them from settings.
- **What the server sees.** The readable part, the record's length, write
  times, revision and the account-key commitment in its header.

### Shelf state

An audit found the shelf state of every project (pinned, manual order,
archived and when, in the trash and when) stored readable on the account's
project rows, written by the shelf's organization route and its reorder
route and read back in every listing, although "Plaintext metadata" never
listed it. For an account whose library is encrypted (the rule above), pins,
manual order and the archive are now sealed; the trash stays readable.

- **What is sealed.** The sealed library record (format 2) carries each
  project's pin, manual order, archived flag and archive time beside the
  folders, keyed by project id with one merge stamp per field, so a pin on
  one device and a reorder on another both survive. The folder set's own
  version moves from 2 to 3 for it. Version 2 sets stay readable and read
  as carrying no shelf state; the plaintext record (format 1) stays
  version 2, since a plaintext library keeps its shelf state on its rows.
  A client that predates version 3 reads a version 3 record as
  unsupported and stops syncing folders rather than overwriting it.
- **What stays readable, and why.** Whether a project is in the trash and
  since when. The server acts on it: members, collaboration rooms and share
  links lose access to a trashed project, the purge deletes it once the
  retention window ends, and the account's quotas count it.
- **The Worker.** For such an account the project rows hold the defaults
  (unpinned, order 0, active unless in the trash, no archive time). Behind
  the library rule's flags, the organization route refuses a pin, a
  non-zero position or the archive with 409 `PROJECT_SHELF_STATE_SEALED`,
  the reorder route refuses more than one project, and copies start at
  order 0 instead of beside their source. Trash, restore and the defaults
  pass. An encrypted copy always starts at order 0: its owner holds an
  encrypted project.
- **The browser.** Shelf edits are noted per account until a sealed sync
  takes them, and the shelf's account writes carry only moves into and out
  of the trash. A pin, an order or an archive is sent readable only after
  the library rule answered, for that write, that the account's library is
  plaintext: another tab may have encrypted a project or accepted an
  encrypted invitation, and a refusal from the Worker would come after it
  had read the value. When the rule cannot answer, the trash move is still
  sent and the rest stays on the device (its row pending, its edit noted)
  until it can. Listings take the trash from the account's rows, and pins,
  order and archive from the account's unsynced edits on this device, then
  its agreed sealed record, then (once, to migrate) readable state its rows
  still hold. With locked keys a device sends nothing readable; a fresh
  device takes the sealed record once its keys unlock. A sync records only
  edits made on the shelf, never a row as it stands, so a row the listing
  wrote cannot overrule the account.
- **Accounts sharing a device.** This device's project organization rows
  are shared by every account signed in on it, so they are attributable to
  none. An account's sealed record is seeded only from that account's own
  edits and its own listed rows, and its sync never writes the device rows;
  the listing lays the agreed record over the account's rows instead. A
  device row still pending a mirror may hold another account's choices, so
  a sealed library's listing takes only an unmirrored move into or out of
  the trash from it, and an edit is noted as the fields it changed over the
  account's own state (its edit, its record, its listed row, else the
  defaults), never over what the shelf showed. The same holds when the
  account's listing fails and its library is encrypted or cannot be
  checked: the projects the account is known to hold here (listed on this
  device before, this visit or an earlier one, or present in its edits or
  record) take their pin, order and archive from that account's state, and
  only a project the account knows nothing of keeps this device's row, as
  a project of this device alone would. An edit is noted under the account
  signed in when it was made, read before the edit waits for earlier shelf
  writes or for storage, so ending the session or signing in another
  account meanwhile neither drops it nor files it under the other account.
  A second account signing in therefore never sees the first one's pending
  pins, order or archive on a project it is known to hold, never seals its
  private project ids, pins or archive (not even by editing a project the
  first one left pending, from a listing that reached the account or not),
  nor overwrites them on the device; the first account finds its noted
  edits when it returns. Known limit: device rows carry no account, so an
  edit a plaintext library left pending on the device is settled by the
  next account's shelf mirror: an encrypted library's mirror sends none of
  it and drops it there, and a plaintext library's mirror still writes it
  to its own rows, as before. Attributing device rows to their writer would
  fix this only by leaving a row another account wrote pending under the
  current one, which keeps it retried and its local model protected from
  expiry until that account returns (perhaps never); the case needs a
  project both accounts hold, edited by the plaintext one while its mirror
  could not run, so it stays a documented limit.
- **What the device keeps per account.** Two localStorage entries: the
  journal of unsynced edits (`openzcad.library.shelf.edits.v1:<account>`)
  and the account's rows as last listed
  (`openzcad.library.shelf.rows.v1:<account>`), kept for a listing that
  cannot reach the account. The rows hold only what differs from the
  defaults, at most 1,000 of them, rows with shelf state first; a project
  left out counts as one the account knows nothing of. An edit's starting
  point reads the stored row when this visit has not listed the account
  yet, so a pin made from a failed listing after a reload keeps the
  readable archive and order still waiting to migrate, instead of sealing
  the defaults over them where no later migration could replace them. If
  localStorage refuses the journal (full or blocked) after the device row
  was written, the edit is kept in memory for the visit. Listings and the
  sealed sync read it from there, and it is stored with the next journal
  write that succeeds. The shelf warns that the change is lost if the tab
  closes before the library syncs, since the device row no longer speaks
  for an encrypted library's pin, order or archive. Signing out forgets
  the stored rows, as it forgets cached project titles, but keeps the
  journal, so an edit the sealed record has not taken still reaches it
  when the account returns. Until that account lists again, a failed
  listing knows its projects only from its journal and record. Erasing the
  account forgets both entries. The agreed folder record is the folder
  sync's own state and is unchanged here.
- **Migration.** Rows that still hold readable shelf state are shown once
  and seeded into the sealed record wherever it holds nothing for the
  project, stamped below every real edit. Only after that record is saved,
  and only for an account the Worker or the preference route confirmed is
  encrypted, are the rows reset, through a route of its own
  (`POST /api/projects/:id/shelf/reset`) that the Worker applies as one
  conditional write to the row as it stands: pin and order to the
  defaults, the archive cleared only while the row is still archived, and
  the trash (status and time) never touched, so a project trashed on
  another device after the listing stays in the trash. Only the owner's
  row changes; a project another account owns is never reset.
- **Members.** Only an owner writes a project's row. A member used to see
  the owner's pins and archive; a member whose library is encrypted now
  keeps its own shelf state for shared projects in its own sealed record,
  seeded once from whatever the owner's row still shows. A member of a
  project whose owner's library is encrypted sees the defaults there.

## Amendment 2026-11-14: sealed contacts list

The contacts list (see [Version integrity](#version-integrity), "Pins must
not roll back") was stored as identity-signed plaintext. That is a social
graph the server could read: whom the user verified, their identity
fingerprints and device-list heads, the action and when. The
[Plaintext metadata](#plaintext-metadata) list never named it. The list now
travels sealed under the account key. Its rules, its signatures and its
rollback and fork protection stay as they were. These points extend the
record above; apart from naming the list under Plaintext metadata, nothing in
it changes.

- **What is sealed.** Each entry is sealed on its own, in a record that
  wraps exactly the canonical entry of the plaintext format, byte for byte.
  The entry chain is unchanged: its hashes, its list rules, every device's
  contacts pin, and the contacts head that device approval carries inside
  its authenticated exchange all name the inner entries.
- **Layout.** `"OZC"`, a version byte (1), the sequence (4 bytes), the
  previous record's hash (length byte, then 0 or 32 bytes), the account-key
  sequence (4 bytes: the device list's `accountKeySequence` of the key that
  sealed it), a fresh random 96-bit IV, then AES-256-GCM ciphertext and tag
  of a fixed 384-byte plaintext: `u16 length | entry | zero padding`. Every
  record of a list therefore has the same size, whatever its action or
  contact id. The key is derived from the account key by HKDF-SHA-256 with
  an empty salt and the info label `OpenZCAD E2EE v1 contacts list key`,
  distinct from every other account-key derivation. The additional data is
  the label `OpenZCAD E2EE v1 sealed contacts entry`, a NUL, the user id, a
  NUL and every byte before the ciphertext.
- **Signatures and chain.** The identity key signs the whole sealed record
  (a "sealed contacts list" statement, so a plaintext-entry signature never
  verifies as one). Records chain by record hash, SHA-256 over the label
  `OpenZCAD E2EE v1 sealed contacts record hash` and the record. A list is
  sealed whole or not at all: a browser refuses a list that mixes records
  and plaintext entries.
- **What the Worker still checks.** Without the key, the Worker checks every
  appended record as defence in depth: canonical header and size, the
  identity signature, the sequence, the link to the stored head, and that
  it is sealed under the account's current account key, in the same
  statement that checks the device list has not moved. It refuses a
  plaintext entry and stores the record hash as the row's `entry_hash`.
  Browsers remain the authority: they open every record, apply every rule
  and check their own pin, as before.
- **Account-key rotation.** Removing a device rotates the account key.
  Records are not resealed: the account-key history that the rotation writes
  atomically (each replaced key wrapped under its successor) already keeps
  every older key reachable from the current one, and only from it. A device
  opens a record by walking the history back to the key its header names,
  so every current device reads the whole effective pin set after any
  number of rotations. Writers always seal under the current key, and
  records never move back to an older key, so a removed device, which holds
  only replaced keys, reads nothing written after its removal. Resealing the
  list under each new key was rejected: the rotation would have to write a
  signed snapshot in the same step as the key change, a rotation that
  stopped part-way would leave records that no current key opens, and the
  snapshot would be a second source of truth for pins. The history already
  lands atomically with the rotation, and the removed device gains nothing
  from it that it did not hold before.
- **Identity generations.** The list stays per identity generation. A
  replaced identity's list is never read again, so the account's first
  sealed write deletes any plaintext rows that a replaced identity left.
  Sealed rows of a replaced identity go when its identity is pruned, as
  before.
- **Migration.** Signed history cannot be rewritten in place, and none of it
  needs to be. A browser reseals a plaintext list as the same entries in new
  records, signed again by the identity key, and the Worker swaps the rows
  in one transaction (`PUT /api/e2ee/contacts`). The swap goes through only
  while the stored list is still the plaintext list whose head the browser
  named, of the same length, and every record is under the current account
  key. Because the inner entries are unchanged, every existing pin and
  pending approval head stays valid. A device pinned anywhere in the old
  list accepts the sealed one only if it contains that pinned entry, so the
  cut-over cannot roll a pin back or hide a fork. A server that replays its
  saved plaintext copy afterwards shows at most the state at the cut-over:
  a device pinned past it refuses that as a rollback, and the server learns
  nothing it had not already seen. Resealing needs the identity key, so it
  happens at the user's next contacts signature, or at once from
  Settings › Encryption › Contacts, which offers it while the list is
  plaintext. Until then that list stays readable to the server, as it was.
- **Reading needs an unlocked device.** A device that has not unlocked the
  account key cannot read a sealed list. It is told to unlock first rather
  than shown a list it cannot check.
- **Who reads a contacts list.** Only the account's own devices, through
  `GET /api/e2ee/contacts`, which returns only the caller's list. No other
  user and no other route reads another account's list. The same response
  lists the people the caller may look up (decision M2); that comes from
  membership and invitations, not from the list, and is unchanged.
- **What the server sees.** For each record: the user, the identity
  generation, the sequence, the record hash and its predecessor, the
  account-key sequence (which the device list already reveals), the fixed
  record size and the time it was stored. So it learns how many changes the
  user signed and when, but not whom they concern or what they were. Each
  entry's own timestamp, action, contact, fingerprint and device-list head
  are inside the ciphertext.
- **Review.** This is a new account-key derivation and record format, so the
  Phase 8 outside review covers it with the other account records.

## Amendment 2026-11-16: approval certifies, and the approval link

The [L11 plan for simpler setup, unlock and devices](../plans/l11-encryption-ux-simplification.md)
changes two client policies. Neither changes a key, wrap, record format,
Worker route or migration.

### Approval always certifies

[Unlock and devices](#unlock-and-devices) let an approving device hand over
the account key without certifying the new device, which could then read but
not write until it certified itself. In practice that left most approved
devices unable to save. Approval now always certifies:

- `approveDevice` opens the identity key with a passkey or the recovery key
  (`UnlockAuthorization`, the type removal and revocation already take),
  appends the device to the device list and wraps the account key to its
  unlock key. Settings asks for a passkey touch first and keeps the recovery
  key one click away.
- Without an authorization, `approveDevice` refuses
  (`certification-required`) unless the request comes from a device already
  certified with exactly the same keys, which only asks to have its contacts
  head confirmed; that path is unchanged.
- The identity key is still never wrapped to a device unlock key. An
  approver with neither a passkey nor the recovery key at hand cannot
  approve; the new device can unlock itself with the recovery key instead,
  with the first-sight freshness limit stated under
  [Unlock and devices](#unlock-and-devices).
- Existing read-only devices keep working, and readers are unchanged. They
  show as "Not finished", finish with a passkey or the recovery key, and
  "Revoke read-only devices" stays (under Advanced) while any remain. The
  sealing path that made them (`device-approval` wraps) is kept only as
  `legacyApproveReadOnly` for fixtures. A later change, once no read-only
  devices remain, stops the Worker accepting read-only grants and deletes it.
- Read-only devices hold no MLS leaf (decision D4). A newly approved device
  is certified exactly as a recovery-key or passkey enrolment certifies one,
  and joins project groups the same way.

### The approval link

The new device's QR code now carries a link,
`<origin>/#approve-device=<code>`, where `<code>` is the same full 256-bit
`pk_new` hash in Crockford base32 that the scan form already used
(`deviceScanCode`). A phone's own camera app opens it into OpenZCAD, which
offers to approve exactly the request whose keys hash to it
(`approvalMatchesScanCode`); `approveDevice` checks the scan again. The
in-app scanner reads the link as well as the bare code (`parseScanCode`).

- **What it authenticates.** Exactly what the scan form did: the approving
  browser compares the full hash, read off the new device's screen, with
  the keys the server delivered. The link adds no secret and no server
  input. A link that matches no listed request offers nothing.
- **Where it travels.** The code is in the fragment, so it never reaches the
  server in a request. The app scrubs it from the address bar at once and
  keeps it tab-scoped while the user signs in or unlocks
  (`deviceApprovalLink.ts`).
- **Phishing.** A link only pre-fills the scan. Approving still needs the
  user's explicit Approve and a passkey or the recovery key, and the dialog
  says to approve only a device they have with them or just set up. This is
  the same exposure as an attacker showing someone a QR code to scan in the
  app today: an attacker who controls the inbox can open an approval
  request, but cannot make the victim's device approve it unseen.
- **Size.** The QR encoder covers byte mode up to version 6-M (106 bytes),
  which fits an origin of up to 29 characters. A longer self-hosted origin
  falls back to the bare code, which the in-app scanner still reads.

### Passkeys in setup

Setup now offers to add a passkey right after the recovery key is
confirmed, using the recovery secret already in memory, so nothing is typed
twice. A further passkey can be added with an existing passkey as well as
the recovery key (`addPasskey` takes an `UnlockAuthorization`). Setup skips
the step where `PublicKeyCredential.getClientCapabilities()` reports no PRF
support; where the browser does not say, creation still fails closed as
before.

### Review

T1 changes when the identity key is opened and removes a path the review
packet describes, so the Phase 8 review packet (section 3.2) is updated to
match.

## Amendment 2026-11-22: share link names

Plaintext share links have owner-only names the server stores readable
(`project_share_links.label`). Share links of encrypted projects had none:
their cards showed only the access mode. A name is the owner's own words,
often whom the link is for, so for encrypted projects it is sealed under the
account key and synced between the owner's devices
(`/api/share-link-names`, migration 0067). The server and the projects'
members never see it. Rejected: the encrypted project body, which every
member opens and which would change the body format; and the sealed account
settings, which an account whose library is not encrypted stores readable.

- **One sealed record per account.** Every name the account gave any
  encrypted project's link is one record, the
  [library-folder layout](#amendment-2026-10-30-library-folders) through
  `sealed-records.ts` (`SHARE_LINK_NAMES_RECORD`): HKDF-SHA-256 of the account
  key, empty salt, info `OpenZCAD E2EE v1 share link names key`;
  additional-data label `OpenZCAD E2EE v1 share link names`, a NUL, the user
  id, a NUL and the whole header. The label is distinct from every other
  account-key derivation, and a fixed vector pins the bytes.
- **Content.** JSON `{"version":1,"projects":{projectId:{shareId:entry}}}`,
  where an entry is `{"name","stamp"}` or the tombstone
  `{"deleted":true,"stamp"}`. Names follow the plaintext rule
  (`normalizeShareLinkLabel`: whitespace collapsed, no control characters,
  at most 60 characters). Plaintext is at most 90 KiB, about a thousand named
  links, which keeps the base64url record under the Worker's 128 KiB cap.
- **Merge.** Per entry, last writer wins by stamp. A stamp is the writing
  device's clock, raised past the entry it replaces, so a device whose clock
  runs behind still wins with its own later edit. On a tie a tombstone wins,
  then the name that sorts last, so every device converges. Clearing a name
  writes a tombstone, so an older copy on another device cannot bring it back.
- **Revoked links.** Revoking a link from the sharing dialog tombstones its
  name. A link revoked any other way (on another device, or turned off by an
  identity change) keeps its name in the record until a reissue replaces it
  (below); the dialog never shows it, since it shows names only for live
  links, not for one whose revocation is pending. Names are not cleared just
  because the signed link set revokes a link: a device that does not know of
  a pending or half-finished reissue would clear a name the replacement
  still needs (PR 1938 review). So names of links revoked and never reissued
  stay, unseen, and count toward the cap. Tombstones older than 90 days are
  dropped when the record is sealed; nothing else is dropped to fit the cap,
  not even a recent tombstone, which another device that missed the clear
  would otherwise undo. Over the cap, the save is refused. A device offline
  for longer than 90 days could bring back a cleared name of a link that
  still exists.
- **Reissued links.** A reissue (after a removal or an identity change)
  revokes each link and makes a new one; the owner's device records which
  new link replaces which (`ShareWork.replacements`). Right after the
  reissue, that device names each live new link after the link it replaces
  and clears that link's name, in one change with a fresh stamp, applied to
  the account's copy merged with its own, so the name is the latest any
  device saved. Unlike a typed rename, the change reaches this device's copy
  only once the account has taken it: a retry after a conflict derives it
  again from the account's newer copy, and a failed save leaves no guess
  behind. Each list of the links on that device does the same for any
  replacement still unnamed, which finishes a reissue that upkeep completed
  after the reissue itself failed; a list saves only when something is left
  to name. A new link that already has an entry keeps it, a replacement
  revoked since takes no name, and running the step again changes nothing.
  Where the names cannot be saved after a reissue, the dialog says so and
  the links can be named from their cards. An edit made on another device
  at the same moment resolves by stamp, as any two renames do.
- **Writes.** A browser reads the account record, merges it into its own
  copy, applies the change and seals at a sequence above both its pin and
  the stored record's (read from the header, which needs no key), against
  the revision it read. A concurrent write from another device answers
  `SHARE_LINK_NAMES_CONFLICT` with the current copy, which the browser
  merges before trying again. The name of a new link is saved once the link
  exists; a name that cannot be saved is reported and can be given again
  from the link's card.
- **Rollback.** As for folders: each browser pins the highest sequence it
  opened or wrote (in device storage, with an account-scoped memory floor),
  and a record below the pin is not merged but replaced by its own copy at a
  higher sequence. The Worker also refuses any write whose header sequence
  is not above the stored one, so no device or replayed request lowers it.
- **Account-key rotation.** A record whose commitment names a key this
  account replaced (a removal, a recovery-key replacement, the post-quantum
  switch) is opened, with the key the page held until it saw the rotation or
  through the account-key history across identity generations (a
  recovery-key replacement keeps the old key only there), only when it is
  exactly the record this browser last opened or wrote, by digest: content
  it already accepted under its key of the time, which it then reseals. Any
  other record under a replaced key, at this browser's pin or past it, is
  superseded (#2618): a removed device, or a K₁ recovered from a Seal 1
  copy, could write it. The browser shows its own copy, and its next save
  replaces the record with that copy; the carry-over after a rotation
  (`accountRecordRotation.ts`, as for settings) also adds names the browser
  holds that the record lacks, so a browser whose names another replaced
  puts them back. The Worker stores a record only when its
  commitment names the key the device-list head certifies, fenced on that
  head in the same statement, as for settings and cancelled invitations. A
  record sealed under any key this browser cannot reach now is treated as
  unreadable, not replaced: the key may be a newer one this browser has not caught up with,
  or the history may have failed to load, and replacing it could lose names
  only another device holds. Unlike folders, link names are never
  overwritten on that basis.
- **Refusals.** A record that fails authentication, has a layout version
  this build does not know, or does not hold a name book is never
  overwritten. The browser keeps and shows its own copy, applies changes to
  it, and reports them as saved on this device only.
- **Device copy.** Each browser keeps its copy per account in device
  storage, so names show while the record cannot be read or fetched. It is
  forgotten at sign-out and when the account is deleted, with the shelf's
  encrypted project names. A read or change that outlives its session (a
  sign-out or lock while it waits on the network) neither writes that copy
  back nor seals or saves anything: it seals with a copy of the account key
  taken while the session is live, so the key a teardown zeroes is never
  used.
- **What the server sees.** The record's length, write times, revision
  count, sequence and the account-key commitment in its header. Project and
  share ids, the number of named links and the names are inside the
  ciphertext. The account export includes the record as stored.
- **Review.** This is a new account-key derivation and record format, so the
  Phase 8 outside review covers it with the other account records.

## Amendment 2026-11-25: trust on first use for invitations

Owner decisions D1 and D5 of the L11 sharing plan
(`docs/plans/l11-sharing-and-encryption-overhaul.md`, PRs #2052 and
#2057). An email invitation to someone new took three synchronous code
comparisons across two people (the invitee verifying the owner, the owner
verifying the invitee, then confirming the add) before anything was
shared. This amendment replaces the rule that a project key is only wrapped
to a verified key, and that an invitee joins only after verifying the
owner, for invitations. It is the model of the large end-to-end encrypted
messengers. Envelopes, the key hierarchy, MLS, wraps, removal, epochs,
version integrity and share links are unchanged, and the server still holds
only ciphertext.

- **The signed contacts list is the one trust store.** Who is trusted, on
  every device of the account, is what the identity-signed, hash-chained
  [contacts list](#version-integrity) says: verified (codes compared, as
  before), or `trusted`, a new entry state meaning "trusted on first use,
  not verified". A `trust` entry pins the contact's identity key with the
  head of their device list, under the list's existing signature,
  fork-consistency and rollback checks. Its entry is version 2 of the
  contacts entry format (the version 1 layout with action 5), and every
  other action stays version 1, so lists without one read as before and an
  older app refuses one by its version. A fixed vector pins the bytes. A
  browser whose list pin is unconfirmed counts a trusted record, like a
  verified one, only once it signed or compared codes for it there.
  (A first design kept these pins in a separate record sealed under the
  account key; three review rounds found that merging it across devices
  could not be made rollback- and fork-safe. D5 replaced it with the
  signed list.)
- **Someone already pinned is added automatically.** An acceptance from a
  person whose identity the signed list pins, trusted or verified, is added
  with no prompt: the owner's browser checks that a certified device of
  their device list signed an acceptance ("OZJ") of exactly the statement
  this owner's device signed (by its hash, which covers the email hash and
  the link token's hash) as the recipient of that email hash, then adds
  them by one MLS Add Commit. The app's invitation sweep and any background
  runner do this; none of them ever signs.
- **Someone new takes one confirmation.** For a person the list does not
  pin, the owner sees "_name_ accepted, confirm", and confirms with one
  passkey touch, or the recovery key. That signs a `trust` entry for the
  identity whose device signed the acceptance, and only then adds them.
  Only an explicit owner action produces it, never the background. The
  invitee likewise confirms an owner new to them once (folded into the Join
  of a listed invitation, or a single Confirm after the opened link, which
  is itself the acceptance: there is no separate Accept click); an owner
  the invitee's list already pins needs no touch.
- **A changed identity is an alarm.** When the identity the server shows is
  not the one the signed list pins, or not the one this browser saw for
  them (its local contact pin), nothing is added, signed for or published
  for, confirmed or not (`keys-changed`, `owner-keys-changed`). The check
  runs again at Commit time, on every attempt, so a change another tab saw
  meanwhile stops an Add in progress; it never clears an alarm. The owner
  sees "_name_'s encryption keys changed" with **Review** (the code
  comparison, which signs a verification) and **Trust new keys** (a signed
  `trust` entry that replaces the pinned identity, recording a verified
  identity's key change first; still not verified). Only these clear an
  alarm. A replaced identity is simply no longer the pinned one, so its old
  verification or trust never counts again, on any device.
- **Verification is optional, and shown.** Each member and accepted
  invitation in the sharing dialog reads **Verified** or **Not verified**,
  with **Verify…** opening the existing mutual comparison; Contacts shows a
  trusted contact as Not verified. A trusted record never yields a key to
  wrap to by itself (`verifiedEncryptionKey` stays verified-only).
- **What stays.** Every check that is not about verification: the
  statement's signature by a device the owner's list certifies and its
  seven-day bound; the email hash; the link token's hash; the acceptance's
  signature by a device the acceptor's list certifies, by exactly the
  account the record names; a version 3 statement completed only by the
  identity it names (`accepted-by-other`); each claimed KeyPackage's device,
  leaf certification and epoch, checked against the invitee's signed device
  list; and the removal gate. An account this browser saw removed from the
  project is added back only on the owner's explicit confirmation, and an
  owner device that has not seen the project's whole removal history asks
  the owner for each add. The Worker's checks are unchanged.
- **Scope.** Emailed invitations and their listed counterparts. The
  migration of a shared plaintext project (slice 7-4) still has the owner
  verify and approve each member by contact code before cutover.
- **Cost.** One signature (a passkey touch, or the recovery key) per new
  person, on each side, once per account rather than once per device or
  project. People already pinned cost nothing.
- **What this gives up.** A server that is actively malicious at the moment
  of the first introduction can substitute its own identity for the
  invitee's or the owner's. It sends the invitation email, so it can also
  have another account open the link and sign the acceptance. Nobody
  notices unless they compare codes. A passive or later compromise (a
  database or storage breach, a curious operator, a network or server
  observer) still sees only ciphertext, and the substitution is detectable
  afterwards: the codes do not match, and the substituted member shows in
  the member list as Not verified, under their own contact code. The
  signed pins have the fork-consistency limit of the contacts list and the
  device lists: a server can show a device that never saw a newer entry an
  older list. Rejected: putting a decryption secret in the invitation
  email, which the server writes and would read passively.
- **Review.** This changes the trust model and the contacts entry format, so
  the Phase 8 outside review covers it; the review packet's contacts and
  invitation sections say what to check.

## Amendment 2026-11-25: share delegation renewed in passing, and one-click links

Owner decision D4 of the L11 sharing simplification plan (PR #2052) keeps
the share delegation's 30-day maximum and removes most of the prompts that
renew it. Nothing a visitor checks changes: the delegation's signature,
issuer, expiry and device list are verified exactly as before, and its
lifetime is still at most 30 days from when it was signed.

- **Renewed in passing.** An action that already opens the identity key
  with a passkey or the recovery key (unlocking a new device, approving or
  removing a device, adding or removing a passkey, revoking read-only
  devices, sealing contacts) then also renews
  the account's share delegation, if one is stored and it is due: less than
  14 days left, expired, or naming other devices than the certified ones.
  An account that never confirmed sharing has no delegation and gets none.
  The renewal runs only after the action's server write succeeded (so not
  for a group reset, which is written after its signature returns), with the
  device list as the action left it, so a removal never re-signs a delegation naming the
  removed device, and an approval names the new device at once. It is best
  effort: a failed renewal never fails the action, and the action waits at
  most five seconds for a slow one. The identity key is never used once the
  action has returned: the renewal gets it only through the action, which
  checks that it has not returned and that its session is live in the same
  step that starts the signature, and refuses afterwards (a delegation
  already signed may still be uploaded). The renewal is the action's last
  step (`afterIdentityKey` in
  `accountKeys.ts`, `renewShareDelegationInPassing` in `shareLinks.ts` and
  `shareDelegationInPassing.ts`). The account must have encrypted projects
  open; the renewal starts no MLS session. Replacing the recovery key does not renew it:
  that retires the old identity and its links.
- **Asked for only once expired.** In its last two weeks a delegation is
  `expiring` but still trusted: Create link makes the link without asking,
  and the sharing dialog shows a quiet "Confirm by <date>" chip whose action
  confirms with the passkey (or opens the recovery-key form). The dialog
  asks before creating a link only when there is no usable delegation
  (missing, expired, or naming other devices), and only then shows the
  banner that the links need confirming.
- **What this changes.** Delegations are signed more often, each still for
  30 days, so for an owner who uses the identity key regularly the window in
  which a server replaying the newest delegation keeps a stolen, removed
  owner device vouching is unchanged: removal still signs a delegation
  without that device at once. More delegations exist, but every one names
  only devices certified when it was signed.
- **One-click links.** Create link makes a view-only link at once: the model
  as it is now without its history where history can be left out
  (otherwise view only with history), no visitor comments, and no name (its
  card names it after its access, as before). Name, access, history and
  comments wait behind Options… before the link is made, and the card's
  rename and Allow comments afterwards. A link's access and history cannot
  change once it is made. Plaintext projects' links use the same Create
  link control and defaults.
- **Upkeep outside the dialog.** `maintainEncryptedShareLinks` runs the same
  owner upkeep (statement renewal, snapshot publication, revocation retries)
  for a list of projects, for the app-level background runner, instead of
  only while the Links tab is open.

## Amendment 2026-11-25: passkey reliability

Passkeys are the primary unlock path, so the browser side now copes with how
browsers, platforms and password-manager extensions actually answer. None of
this changes what a passkey proves: discoverable credentials, required user
verification, the exact hostname as RP id, the fixed PRF input, a target id
that must match a certified target, nothing sent to the Worker, and secrets
zeroed after use all stay as stated in "Unlock and devices", which carries
the details.

- **Orphan cleanup.** A credential created and then refused before
  certification is signalled to its provider with
  `PublicKeyCredential.signalUnknownCredential` where the browser has it. The
  call is local, carries only the RP id and the base64url credential id, and
  is bounded to five seconds. A provider may ignore it, so the advice still
  names the credential's label after a signal ("if it still lists it, remove
  only that passkey"). Where the API is missing or fails, the manual cleanup
  advice stays as before. A credential whose
  certification might have committed is never signalled.
- **Credential shape.** Credentials are validated structurally (type
  `public-key`, a 1 to 1023-byte ArrayBuffer raw id from any realm, an
  extension-results function) instead of `instanceof PublicKeyCredential`.
  PRF output is accepted as an ArrayBuffer, an ArrayBufferView, or a plain
  Array of exactly 32 integers from 0 to 255; anything else is refused and
  erased. A missing PRF reads the same whether reported as
  `enabled: false` or an empty object.
- **Timeouts and messages.** Each prompt has five minutes. WebAuthn errors map
  to actionable messages, and a missing PRF names the likely platform cause
  from the user agent. The user agent is read locally and only chooses
  wording.
- **Host binding.** Passkeys stay bound to the exact host they were made on.
  Moving the app to another host would need every passkey enrolled again;
  that is an owner decision, not part of this amendment.

The compatibility matrix and the real-device QA script are in
[docs/qa/passkey-compatibility.md](../qa/passkey-compatibility.md).

## Amendment 2026-11-25: renewed invitations and their tombstones

Pending invitations no longer lapse after seven days (L11 plan of
2026-11-25, §3.4). Before a statement nobody accepted expires, an owner's
certified device signs a fresh one for the same invitation, and the Worker
replaces the stored one (`PUT /api/e2ee/projects/:id/invitations/:id`,
migration 0068, which relaxes 0038's immutability trigger for open,
unaccepted invitations only). The renewed statement names the same project,
invitation, owner, email hash, role, link token hash and invitee identity, so
the emailed link keeps working. An acceptance signs the statement it saw, so
an accepted invitation's statement never changes.

The server decides which invitations it lists as pending. Unbounded, renewal
would let an actively malicious server keep an invitation the owner cancelled
alive for as long as an owner device is online; before renewal, the seven-day
statement bounded that. Two rules bound it again:

- **A bounded chain (statement version 4).** A renewed statement carries
  `chainIssuedAt`, the issuance of the invitation's first statement, which
  every renewal keeps. Layout after the signer key hash: `u64 chainIssuedAt |
  u8 identity (0 or 1) [| 32-byte invitee identity key hash] | u8 link (0 or
  1. [| 32-byte link token hash]`. Every reader (the Worker, the owner's
browser before an Add, the invitee's browser before it accepts) refuses a
statement that expires more than 30 days after `chainIssuedAt`
(`MAX_PROJECT_INVITATION_CHAIN_MS`), or whose chain begins after it. A
version 1 to 3 statement is a chain of one: its own `issuedAt` begins it.
     The Worker refuses a renewal whose chain start differs from the stored
     statement's, and a new invitation whose chain does not start with itself.
     An owner device never signs past the bound: the last renewal ends exactly
     30 days after the first statement.
- **The owner's own tombstones.** Cancelling (or declining) an invitation
  first records its id in one account record sealed under the account key
  (`INVITATION_TOMBSTONES_RECORD`, the
  [sealed-record layout](#amendment-2026-10-30-library-folders): HKDF info
  `OpenZCAD E2EE v1 invitation tombstones key`, additional-data label
  `OpenZCAD E2EE v1 invitation tombstones`, a NUL, the user id, a NUL and the
  header), stored opaque at `/api/e2ee/invitations/tombstones` (migration
  0068; a `PUT` needs encrypted projects and sharing open, a `GET` is served
  whatever they are). Content: JSON `{"version":1,"invitations":{invitationId:cancelledAt}}`,
  at most 60 KiB; entries older than 60 days, past every statement they could
  stop, are dropped when it is sealed. Writes merge (a union) against the
  revision read, with a sequence above both the device's pin and the stored
  one; the Worker refuses a lower sequence. Only then is the revocation sent,
  so no cancellation reaches the server that the account's devices could
  forget. Each device also keeps its own copy (IndexedDB): the
  cancellations it made and those named in any record it opened. Two
  devices that seal from the same revision write the same sequence, so the
  server could serve one the other's record and the pin would accept it;
  the device's own copy keeps its cancellations regardless. Every decision
  uses the union of that copy and the account's record, and a write seals
  the union. The account's devices renew no invitation named there and add
  no acceptance of one (`addInvitedMember` refuses `invitation-cancelled`,
  checked again before every Commit attempt, so an Add already under way
  stops too). A
  device that cannot read the record (keys locked, an account key it cannot
  reach, altered bytes, a sequence below its pin, or no record where it has
  seen one) renews nothing and adds nobody: it fails closed. While that
  lasts, it cannot cancel either; the dialog says so. After an account-key
  rotation, a record under the replaced key counts only when it is exactly
  the one this device accepted, by digest, and is then sealed under the new
  key (#2618). Any other record under a replaced key, at the device's pin
  or past it, vouches for nothing: the device answers from its own copy,
  which holds every record it accepted (what the server could already make
  it use by serving the last of them), and its next cancellation replaces
  the record. The carry-over (`accountRecordRotation.ts`) also seals in
  cancellations the device holds that the record lacks.

**What remains.** As with every sealed record, the server can withhold the
record from, or roll it back for, a device that never saw the newer copy (a
new device, or one whose pin was cleared), and can withhold one device's
cancellation from another device: each device is sure only of the
cancellations it made or saw. Such a device could renew or add by a
cancelled invitation the server keeps listing. The chain bound caps that
at 30 days from the invitation's first statement, as against seven before
renewal. What the server sees of the record: its length, write times,
revision count, sequence and the account-key commitment in its header. The
account export includes it as stored, and account erasure deletes it.

## Amendment 2026-11-25: passkey-first setup and unlock

Owner decisions D2 and D3 of the L11 plan for simpler sharing and
encryption settings (`docs/plans/l11-sharing-and-encryption-overhaul.md`)
change two client policies. Neither changes a key, wrap, record format,
Worker route or migration.

### Recovery-key confirmation (D2)

Setup still generates the recovery key first, in memory, and the first
device-list entry still certifies it as an unlock target. Nothing is
created or committed until the person has seen the recovery key and
acknowledged saving it (`apps/web/src/components/encryption/SetupDialog.tsx`):

- **Order.** The first screen only chooses: "Continue with passkey" or "Use
  a recovery key only". The second shows the recovery key (download, copy,
  print) and "I saved it". Only its primary button commits: on the passkey
  path it creates the credential inside that click, so it keeps the user
  gesture, then `setUpEncryption` commits the identity, the recovery target
  and this device, then `addPasskey` certifies the passkey with the
  recovery secret in memory and the credential just created. The person
  confirms the passkey once, or twice where the browser evaluates PRF only
  on a follow-up assertion (Safari), and the screen says it may ask twice.
- **What is typed.** With the passkey path, nothing is typed back. With a
  recovery key only (chosen, a passkey cancelled or refused before the
  commit, or no WebAuthn PRF, as in the desktop WebView), the person also
  types the key's last group of four characters, which the screen masks
  meanwhile, before the commit.
- This supersedes the full retype of the 2026-11-16 plan. The last group
  makes the person consult the copy they saved; it does not prove the rest
  of that copy is correct, so a transcription error elsewhere is found only
  when the key is used (its checksum then refuses it). That is the accepted
  cost. With a passkey enrolled, the account has a way back in besides this
  device and the recovery key, which is why no retype is asked.
- **Failures.** A passkey ceremony cancelled or refused before the commit
  commits nothing, and setup continues as recovery key only. If the commit
  succeeds and certifying the passkey then fails, the account holds keys
  whose recovery key the person has already seen and acknowledged; the
  screen asks for its last group and cannot be dismissed until it is typed.
  A credential the provider kept but nothing certified is named for
  deletion, as [Unlock and devices](#unlock-and-devices) requires.
- **A lost answer.** A setup whose answer does not arrive (no response, a
  server error, or `E2EE_ALREADY_SET_UP`) may still have committed, so
  `setUpEncryption` reads the account back. The dialog passes the
  identities its attempts sent (`SetupAttempts`); an identity there is its
  own, and the write is accepted as if the answer had arrived (pin and
  empty contacts list included). No identity means nothing was committed,
  and the person may retry or cancel. Another identity means the account
  was set up elsewhere with another recovery key, and the dialog says so.
  A read-back that also fails leaves the outcome unknown (`setup-unknown`):
  the dialog then offers only "Try again", with the same recovery key and
  the same credential, and cannot be closed or discard the key. Only a
  read-back that proves the write taken or absent (`SetupAttempts.proved`)
  ends that state; a refused retry does not. Keys the server took count as
  committed even when the load after them fails. One write runs at a time,
  and the recovery and passkey secrets are erased only once it settles.
- **Existing projects.** Default-on migration waits while the setup dialog
  is open (`setupInProgress.ts`): existing projects are encrypted only from
  the last screen's Done, never because the account became ready while the
  dialog was still open. Once keys exist, that screen is left only through
  Done, which records its choices and releases the hold.

### Passkey-first unlock (D3)

On a device that is not unlocked, Settings › Encryption offers "Unlock with
passkey" first when the account's device list certifies a passkey and this
browser supports WebAuthn. Approval from another device comes second and
the recovery key third. Without a usable passkey, approval stays first.

This accepts, for passkey unlock, the first-sight freshness limit that
[Unlock and devices](#unlock-and-devices) states for the recovery key: a
browser without a saved device-list pin cannot tell whether the server
supplied the newest device list, so a consistently forked pre-removal list
can have new wraps issued to a removed device. Pinned devices still reject
the fork when they see it, but cannot undo that disclosure. The unlock
panel says this in one line and suggests approval after a recent device
removal. Approval needs a second unlocked device at hand and, since
approval always certifies (amendment 2026-11-16), a passkey or the recovery
key on it, so it costs more than a passkey touch on the common path. This
supersedes the plan of 2026-11-16, which kept approval first for this
reason.

### Review

Neither decision changes the cryptography, but both change what the
review packet describes: setup's confirmation (section 3.1) and the
recommended unlock path (section 6, enrollment without pins). The packet is updated to match.

## Amendment 2026-11-25: device last-used days

Settings › Encryption listed every device the account ever certified with no
way to tell which ones are still used: an account in the beta had eleven,
most of them old browsers. Each device row now shows when it was last used,
and the page offers to remove the devices nobody has used for 30 days (L11
plan of 2026-11-25, §6). The server learns one new fact, which
[Plaintext metadata](#plaintext-metadata) now names.

- **What is recorded.** For each certified device of the current identity
  generation, the UTC day (`YYYY-MM-DD`) it was last unlocked and used, and
  the day that device's row started (`e2ee_device_last_used`, migration
  0069). Never a time, a session, an IP address or a project. Unlock
  targets (passkeys, the recovery key) are not devices and get no day.
- **How it is reported.** An unlocked browser sends
  `POST /api/e2ee/devices/last-used` with its device id in the body, at
  most once per device per UTC day: it stamps the day in its own storage
  and skips the request while the stamp says today. The id is never put in
  a URL, and the account read carries no device id, so request logs do not
  pair the stable device id with the time of every read. The report itself
  still has a time in the request log, at most once a day per device; the
  table keeps only the day.
- **When it is written.** At most once per device per day: the Worker
  writes only when the device's stored day is older than today. The write
  is accepted only for an id the current generation certifies as a device
  (an account-key wrap that is not an unlock target's), under the session
  write fence every encryption write uses, and the erasure triggers, so a
  request cannot plant a day for a passkey, a recovery key or an id the
  device list does not name. The same write, under the same fence, deletes
  the days of devices the list no longer names. A device-list append that
  revokes devices deletes their days in its own batch, and an identity
  replacement keeps only its new list's devices' days. The account read
  shows, and the export holds, only the current list's devices.
- **D1 parameter limit.** A removal's staged-project fence binds the
  revoked ids as one JSON array per use (`json_each`), not one parameter per
  id, so a clean-up of up to 63 devices stays under D1's 100 bound
  parameters per statement.
- **Trust.** The days are unsigned and only shown. They order the device
  rows and decide which devices the clean-up offers; nothing about keys,
  wraps or signatures reads them. A server that lies about them can make an
  active device look unused, which at worst suggests removing it; the user
  confirms the removal with a passkey or the recovery key, as for any other.
- **30-day grace for devices with no day.** A device is offered for the
  clean-up when its last day is 30 or more days old. A device with no day is
  offered only when it was added more than 30 days ago and the account's
  days have been recorded for at least 30 days (the earliest `first_day`
  among the current devices). Without that, every device that simply had
  not been unlocked since the migration would read as unused. This device
  is never offered.
- **Removing several devices.** The clean-up removes every stale device with
  one device-list entry (`removeDevices` in `accountKeys.ts`): the entry
  revokes them all, each naming this device as its replacement, and rotates
  the encryption and account keys once. The new account key is wrapped only
  to the devices and unlock targets the entry keeps. The encrypted projects'
  revocation cutoffs name that one entry, and each project rotates once past
  it, as for a single removal. The format and the Worker already allowed
  several revocations per entry; only the browser removed one at a time.
- **Account data.** The days are in the account export and are erased with
  the profile.

## Amendment 2026-12-02: post-quantum migration

[Key hierarchy](#key-hierarchy) left room for "a hybrid post-quantum wrap
... without re-encrypting data". This amendment specifies that migration
(roadmap row [L20](../../ROADMAP.md#l20)). The goal has two parts.
Everything that can be made quantum-safe becomes quantum-safe. No user
loses access to a project on the way. Stage (a) merged in
[PR #2583](https://github.com/esaueng/OpenZCAD/pull/2583). Stage (b) is
implemented behind the closed rollout gate. The
[rollout runbook](../runbooks/post-quantum-switch-rollout.md) records the
implementation PRs and links to the remaining release blockers.

Owner decisions recorded here are marked **DECIDED (owner, 2026-12-02)**.

### Scope and approval

- **Stage (a), approved by the owner on 2026-12-02.**
  - **ML-KEM-768 primitives** (FIPS 203) behind an internal interface.
  - **The hybrid Seal 2 format**, as specified below.
  - **The new runtime dependency `@noble/post-quantum` 0.7.1**, pinned
    exactly.
    - It is **not independently audited**. Its README says so. It was
      self-audited at 0.6.1, and 0.7.x came after that audit.
    - The `@noble/hashes` and `@noble/curves` it builds on are
      independently audited projects, but those audits cover earlier major
      versions.
    - Its pure-JavaScript implementation does not claim constant-time
      execution.
  - **A separate `@openzcad/crypto/post-quantum` entry** that exports
    ML-KEM and Seal 2. Classical-only code can import the package index
    without pulling in ML-KEM.
  - Stage (a) added the library and tests. The application started using
    them in stage (b).
- **Stage (b), implemented behind the closed rollout gate.** The
  per-account switch is specified under Hybrid signatures, Per-account
  switch and the PQ floor, and Per-credential migration below.
  - Each stage (b) implementation PR resolves the open issues relevant to
    it with regression tests, and gets its own independent review.
  - The production gate stays closed until every item in
    [Open issues for stage (b)](#open-issues-for-stage-b) and every release
    blocker in [#2618](https://github.com/esaueng/OpenZCAD/issues/2618) is closed.
  - Stage (b) also brings the ML-DSA-65 primitive and the desktop RustCrypto
    `ml-kem` and `ml-dsa` crates. Neither is part of the stage (a)
    approval.
  - Every stage (b) item stands without anything from stage (c). None needs
    a PQ MLS suite, a group transition or a change to how members process
    MLS messages.

- **APPROVED (owner, 2026-12-03): stage (c).** Everything that touches MLS
  groups is in [Stage (c): post-quantum MLS](#stage-c-post-quantum-mls), as
  specified by
  [Amendment 2026-12-03: post-quantum MLS](#amendment-2026-12-03-post-quantum-mls).
  That includes:
  - hybrid forms of every project-scoped signed record (the statement
    partition, below);
  - the per-signer signature floor inside MLS groups;
  - the PQ suite, the group transition and ReInit;
  - the epoch boundary;
  - recoverable members and recovery Welcomes;
  - the refusal of proposals by reference;
  - share-key rotation tied to the transition.

  That text is the working design. The follow-up amendment, which had its
  own independent review, specifies it and governs where they differ. The
  owner accepted it on 2026-12-03. Each implementation PR gets its own
  independent review, and each migration its own authorization.

- **Stages (d) and (e)**, the account-level deletion of Seal 1 records and
  the retirement of version 1 writes for account-scoped formats, are specified
  here and not approved. They follow stage (b) and depend on nothing in
  stage (c). Their MLS parts belong to stage (c).

### What is exposed today

The threat is "harvest now, decrypt later". An adversary stores
ciphertext and public-key traffic today and breaks the elliptic-curve
parts once a cryptographically relevant quantum computer (CRQC) exists. The
server, a database leak or anyone who recorded the delivery service could
be that adversary. Forging a signature needs the quantum computer at the
time of the attack, so signatures are a later and smaller risk than key
establishment. They still get migrated, because a signature that chains
trust (a device list, an identity binding) must still be trustworthy when
it is next checked.

The code as of commit `972fb6cc1` does the following:

| Layer                                          | Primitive                                                                                                                                                                                                                                                                                             | Quantum status                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content, wraps and archives                    | AES-256-GCM envelopes; Wrap 1 (AES-256-GCM) and Wrap 2 (AES-256-KW) under HKDF-SHA256 (`wrap.ts`)                                                                                                                                                                                                     | Adequate. Grover leaves about 128-bit security                                                                                                                                                                                                                                                                                        |
| Recovery key, passkey PRF output               | 256-bit symmetric secrets that wrap each unlock target's private key (`unlock-target-key`, with the identity hash bound into the context, `accountKeys.ts` `openTargetIdentity`)                                                                                                                      | Adequate                                                                                                                                                                                                                                                                                                                              |
| Seal 1 (`wrap.ts` `sealKey`/`openSealedKey`)   | Ephemeral ECDH P-256, then HKDF-SHA256 (salt = ephemeral ‖ recipient public key, info `OpenZCAD E2EE v1 seal <purpose>`), then AES-256-GCM                                                                                                                                                            | **Exposed.** It delivers the account key to every device unlock key, to the recovery-key and passkey targets and to a device being approved (`method: 'device-approval'`, sealed before that device is in the signed list, `accountKeys.ts` ~3536). It also delivers the identity private key to the recovery-key and passkey targets |
| Project keys                                   | MLS exporter secrets (`openzcad project key`) on `MLS_128_DHKEMP256_AES128GCM_SHA256_P256` (0x0002, `model.rs` `SUITE`)                                                                                                                                                                               | **Exposed.** TreeKEM path secrets and Welcomes use DHKEM(P-256). The server relays every Commit and Welcome                                                                                                                                                                                                                           |
| Project-key and rejoin-PSK wraps               | AES-KW under the user's **current** account key (`projectGroups.ts` `wrapEpochKeys`)                                                                                                                                                                                                                  | Exposed transitively, because that account key was delivered by Seal 1                                                                                                                                                                                                                                                                |
| `previous-account-key`, `archived-project-key` | AES-KW, new key wraps old key                                                                                                                                                                                                                                                                         | Adequate. They point new to old, so they can stay                                                                                                                                                                                                                                                                                     |
| Signatures                                     | ECDSA P-256 everywhere: identity-signed and device-signed statements (`devices.ts` `signStatement`), project-envelope and version-log signatures (`signing.ts`), MLS leaf certifications (`mls/certify.ts`, version 2), and the MLS framing signatures themselves (the suite's ECDSA P-256 leaf keys) | Forgeable once a CRQC exists                                                                                                                                                                                                                                                                                                          |

Corrections to earlier text in this record, found while writing this
amendment:

- The certified **encryption key pair** ([Key hierarchy](#key-hierarchy),
  "ECDH P-256 for receiving project keys") has no production caller. MLS
  delivers project keys, and nothing in `apps/web` seals to that key. The
  `project-key` seal purpose survives only in `@openzcad/crypto` and its
  tests. The pair gets **no** ML-KEM counterpart. Seal 2 does not accept the
  `project-key` purpose. A later device-list format can drop the field.
- WebAuthn is not a sign-in method here. Email codes are the sign-in, and a
  passkey is a local unlock ceremony whose assertion never reaches the Worker
  ([Unlock and devices](#unlock-and-devices)). The authenticator's
  assertion signature therefore protects nothing in this design. The PRF
  output it releases is a symmetric secret.

### Primitives

- **ML-KEM-768** (FIPS 203) for key establishment and **ML-DSA-65**
  (FIPS 204) for signatures. Both are always combined with the existing
  P-256 primitive, never used alone. They target NIST category 3.
  ML-KEM-1024 and ML-DSA-87 (category 5) are what CNSA 2.0 requires. Choosing
  them changes only sizes and version bytes, not the design. This record
  stays at 768/65 because the main threat is long-term confidentiality, not
  a CNSA mandate, and every device list, KeyPackage and signature grows with
  the parameter set.
- **Approved in stage (a):** ML-KEM-768 only, from `@noble/post-quantum`
  0.7.1, behind the `@openzcad/crypto/post-quantum` entry (Scope and
  approval, above). ML-DSA-65 and the desktop crates below are stage (b)
  proposals.
- **Browser source.** `@noble/post-quantum` (pure TypeScript, MIT),
  pinned exactly at 0.7.1 and loaded only through its own entry. It is not
  independently audited, which is a named risk for the outside review. It sits behind an internal interface (`PqKem`:
  keygen/encapsulate/decapsulate; in stage (b), `PqSigner`: keygen/sign/verify) that also
  admits a WebCrypto backend. The code switches to WebCrypto, per
  algorithm, once every target engine (Chromium, Gecko, WebKit including
  WKWebView) ships ML-KEM and ML-DSA there. The interface's own test suite
  (NIST ACVP vectors plus this record's cross-implementation vectors) runs
  against both backends.
- **This reverses "No new runtime dependency is needed"**
  ([Key hierarchy](#key-hierarchy)). WebCrypto has no ML-KEM or ML-DSA in
  every target browser today, and waiting would leave years of new data
  exposed to harvest. The cost is new reviewed cryptographic code in the
  bundle. A noble key is plain bytes, never a non-extractable `CryptoKey`.
  The design limits that cost in three ways:
  - A browser stores ML-KEM and ML-DSA private keys as **seeds** (64 and 32
    bytes; stage (b), since stage (a) stores no key). They are encrypted under a non-extractable WebCrypto AES-GCM key
    in IndexedDB, so a storage dump alone does not reveal them. Executing
    script can still use them, exactly as it can use today's
    non-extractable keys.
  - Every use is hybrid, so a stolen ML-KEM seed opens nothing without the
    device's non-extractable P-256 key.
  - The dependency appears in the Phase 8 outside review scope.
- **Desktop (stage (b), proposed).** The native host gains ML-KEM and ML-DSA from the RustCrypto
  `ml-kem` and `ml-dsa` crates, at exact pins. Seeds are stored as macOS
  Keychain generic-password items next to today's P-256 key bytes, with the
  same qualification caveats ([Unlock and devices](#unlock-and-devices)).
  The external-key interfaces in `external-keys.ts` grow to match:
  - `ExternalAgreementKey` gains `decapsulate(ciphertext)`, which returns the
    32-byte ML-KEM shared secret. A hybrid device unlock key is one external
    key that does both halves.
  - `ExternalSigningKey` gains an ML-DSA `sign`. Length checks stay as
    strict as today's.
  - Private bytes still never cross the renderer/IPC boundary.

### Seal 2

```
u8 2 | 65-byte ECDH ephemeral public key | 1088-byte ML-KEM-768 ciphertext | 12-byte IV | ciphertext+tag
```

- `ecdhSecret` = ECDH(ephemeral, recipient P-256 unlock key), 32 bytes,
  as Seal 1.
- `(mlkemCiphertext, mlkemSecret)` = ML-KEM-768.Encaps(recipient ML-KEM
  public key).
- KEK = HKDF-SHA256(
  - ikm = `ecdhSecret ‖ mlkemSecret`,
  - salt = `ephemeralPub ‖ recipientEcdhPub ‖ SHA-256(recipientMlkemPub) ‖ mlkemCiphertext`,
  - info = `OpenZCAD E2EE v2 seal <purpose>`) → AES-256-GCM key.
- AAD = `u8 2 ‖ ephemeralPub ‖ mlkemCiphertext ‖ context`, where `context`
  is the canonical `encodeWrapContext` bytes as in Seal 1.
- **Purposes.** Stage (a) (PR #2583) accepted Seal 1's `SealContext`
  purposes, so the format could be tested in full, until PR #2598
  restricted Seal 2 to the purposes below on both seal and open. No caller
  writes Seal 2 before stage (b).
- Seal purposes: `account-key` and `identity-key`, as today, plus
  `identity-pq-key` (the 32-byte ML-DSA-65 identity seed, sealed only to
  the recovery-key and passkey targets). `project-key` is not a Seal 2
  purpose (see the correction above).

**Why this combiner.**

- It follows the hybrid-KEM combiners of the CFRG and HPKE work:
  draft-irtf-cfrg-hybrid-kems-12 and its concrete instantiations,
  draft-ietf-hpke-pq-05's ML-KEM-768 + P-256 KEM (`MLKEM768-P256`, 0x0050),
  and X-Wing (draft-connolly-cfrg-xwing-kem-11).
- Both shared secrets go into one extract. The salt carries both
  ciphertexts (the ephemeral point is the ECDH "ciphertext") and both
  recipient public keys, the ML-KEM one by hash. The KEK is therefore bound
  to the exact pair of ciphertexts and the exact recipient.
- If either component is secure, the result stays secure: ECDH under
  gap-DH, or ML-KEM under IND-CCA2, with HKDF modelled as a dual-PRF or a
  random oracle. Including the ML-KEM ciphertext is what the generic
  combiner proofs need when only ECDH holds, so that a broken ML-KEM cannot
  be used to re-encapsulate the same secret under another ciphertext.
- X-Wing's shortcut of omitting the ML-KEM ciphertext relies on ML-KEM
  properties and on X25519. It is not taken here.
- An HMAC salt longer than 64 bytes is hashed first (RFC 2104). That is
  fine: SHA-256 is collision resistant, and it does not weaken the binding.

**Why not HPKE `MLKEM768-P256` directly.**

- draft-ietf-hpke-pq is still a working-group draft.
- No audited JavaScript implementation keeps the P-256 half in a
  non-extractable WebCrypto key.
- Seal 1 already has this record's context-in-AAD shape.

Seal 2 deliberately stays close to that KEM: P-256 plus ML-KEM-768, HKDF,
AES-GCM. A later Seal 3 can adopt HPKE once the RFC and an implementation
exist.

**Test vectors are required before any Seal 2 record is written** (that
is, before stage (b) ships). Stage (a) carries NIST ACVP vectors for
ML-KEM-768 and a pinned Seal 2 record, re-opened from raw WebCrypto and
the FIPS 203 functions. The independent implementations below are a
stage (b) gate.

- Fixed ephemeral keys, ML-KEM encapsulation seeds and IVs produce
  byte-exact records.
- The vectors are checked by three independent implementations:
  - `@openzcad/crypto` (noble),
  - the desktop host (RustCrypto),
  - the independent [Go standard-library checker](../../tools/seal2-check/README.md).
- Negative vectors cover:
  - a swapped ML-KEM ciphertext,
  - a wrong recipient ML-KEM key hash,
  - a Seal 1 record presented for an account that has a PQ floor,
  - truncation at every field boundary.
- The [shared fixture](../../apps/desktop/device-keys/src/seal2_vectors.txt)
  preserves the fixed Seal 2 records originally pinned in
  `packages/crypto/src/vectors.test.ts`. CI checks all three implementations
  in `checks / validate` when the Seal 2 inputs change.

### Open issues for stage (b)

**Status: proposed — design settled in implementation PRs.** The sections
from here to Per-credential migration are the stage (b) working design.

- The latest gpt-6.2-sol re-check (at `61631822`) left these five items
  open.
- Each stage (b) implementation PR resolves the items it touches with
  regression tests, and gets its own independent review.
- Stage (b) cannot ship, and no Seal 2 record may be written, until all
  five are closed.

1. **The contacts fence predicate.** The floor append's check must compare
   the stored row count to the named head's `sequence + 1`, check the
   stored head row's hash, and define the case of an empty contacts list.
   **Resolved by the Worker's floor append (stage (b) wave 3A,
   PR #2611).**
   - **Predicate.** The floor append's own insert in its D1 batch
     (`contactsFenceSql`, `e2ee.ts`) holds only while, for the account's
     generation, `COUNT(*)` of `e2ee_contact_entries` equals the floor's
     `contactsHead.sequence + 1`. It also requires the row at sequence
     `contactsHead.sequence` to have an `entry_hash` equal to the
     `contactsRecordHash` the request names: the hex hash of the stored
     outer record whose inner entry the floor names. That is
     `sealedContactsRecordHash` for a sealed record, and the
     `contactsEntryHash` an older build stored for a plaintext one.
   - **Empty list.** When `contactsHead` is null, the request names no
     record, and the predicate is that the generation stores no contacts
     row at all.
   - **Conflict.** A contacts append or reseal that lands between staging
     and the floor append changes the count or the head row's hash. The
     floor insert then writes nothing, and nothing else in the batch lands.
     The Worker answers 409 `E2EE_CONTACTS_CONFLICT`, and the browser
     re-reads the list and restages the floor on its new head. A cheaper
     pre-check refuses the same way before the batch. The existing
     reciprocal guard still applies: a contacts write is fenced on the
     device-list head it read, so a floor landing first makes that write
     conflict.
   - **After the floor.** The contacts routes take only hybrid-signed
     records after the floor's head. A version 1 append is refused with 400
     `E2EE_PQ_FLOOR_HYBRID_REQUIRED`. A reseal after the floor replaces
     every record, so the write boundary requires all of them to be hybrid
     signed, even those up to the floor's head. That is stricter than the
     library verifier, which reads classical records there.
   - **Regression tests:** `test/e2ee-contacts.test.ts` ("the contacts list
     at the post-quantum floor", including "a classical contacts append
     that lands between staging and the floor append makes the floor
     append conflict; the restaged floor names the new inner head, and a
     version 1 append after the floor is refused") and
     `test/e2ee-pq-floor.test.ts`.
2. **The epoch-wrap fence on every path.** The current-key fence must gate
   the Commit sequencer's wrap path too (`e2eeProjects.ts` ~1216), not
   only the standalone `/keys` route. It must also define recovery for a
   pending device that cannot open K₂, and keep its epoch material until
   an upload succeeds.
   **Resolved by the Worker's epoch-wrap fence (stage (b) wave 3B,
   PR #2599).**
   - **Rule.** Once the user has a floor in any identity generation, the
     Worker stores a `project-key` or `rejoin-psk` wrap only under the
     current account key. That key must be in the current generation,
     introduced at or after that generation's floor (so it has no Seal 1
     copy), and not replaced since. Wraps stored before the floor are
     unaffected, and an account without a floor keeps today's rule.
   - **Every path.** Five paths store these wraps: the Commit sequencer,
     group creation, encrypted-project creation
     (`e2eeProjectDocuments.ts`), a group reset (`e2eeDeviceRemoval.ts`)
     and `POST …/keys`. Each one checks the key before writing
     (`requireEpochWrapKey`, `e2eePqAccountKeys.ts`). It also fences its
     batch's **first** statement on the same rule (`epochWrapFence`): no
     `e2ee_account_key_history` row for the key, the generation still
     current, and the key sequence at or after the floor. A rotation, or
     the floor itself, that lands between the check and the batch
     therefore refuses the whole write. A source test keeps the list of
     paths complete.
   - **Refusals.** Both are 409s and both are retryable.
     - `E2EE_ACCOUNT_KEY_STALE`: a wrap under K₁, under a replaced key, or
       under an identity generation a replacement superseded (before the
       floor too). It carries the current key's generation and, after the
       floor, its sequence.
     - `E2EE_PQ_UPGRADE_REQUIRED`: any wrap, Commit, group creation or
       reset from a **pending** device.
     - `POST …/keys` instead answers with the account's stored wraps when
       its other devices already stored both for that epoch, since then
       nothing is left to keep. This holds for a superseded generation
       too.
   - **A pending device never obtains K₂ through Seal 1.** After the
     floor, every `account-key`, read-only approval and `identity-key`
     delivery must be a Seal 2 record of its purpose's exact length. None
     may go to a pending device or to an un-migrated credential. The device
     recovers only by upgrading, through approval with its PQ keys or its
     own passkey or recovery-key unlock. The append that replaces its
     pending row with PQ key hashes must deliver K₂ to it by Seal 2 in the
     same batch. Until then it stores no epoch wraps. Likewise an append
     that marks a credential migrated (its target gains an ML-KEM key
     hash) carries its Seal 2 `account-key` delivery.
   - **No Seal 1 copy overwrites K₂.** Every write of a device-list
     append lands only with that request's own entry row, and an append
     checked before the floor lands nothing once the floor has landed. Its
     wraps also land only while the account key it was checked against is
     unreplaced (no history row for it, the generation still current), so
     a late copy never delivers a superseded key. A stored Seal 2
     account-key record is never replaced by a Seal 1 one.
   - **Epoch material is kept.** A client whose wrap upload is refused with
     either code stops catch-up at that epoch, where the MLS session still
     holds the epoch's keys (`account-key-stale`, `projectGroups.ts`).
     Before anything moves the session on (the next Commit it processes,
     or a local Commit, which catches up first), it posts the wraps again
     under its reloaded account key and moves on only once they are
     stored. The marker lives in the page; after a reload, the first
     catch-up asks the server for the account's wraps of the session's
     epoch once and, when there are none, posts them, so a refusal
     brings the marker back. Until the wraps are settled the epoch stays
     outstanding: a failed lookup or upload stops catch-up there too. The
     client posts an epoch's keys only when the session's exports are still
     that epoch's, since another tab may have moved the shared session on
     meanwhile, or reset the group into a replacement whose MLS epoch
     numbers and group id repeat. So the exported project key must open the
     server's key archive of that key epoch. It enters the page's key cache
     only once the server holds a wrap that opens to it.
   - **Regression tests:** `test/e2ee-project-groups.test.ts` ("after the
     post-quantum floor": the sequencer under K₁ and K₂, a racing
     rotation, a pending device, the kept epoch, a refused epoch at the
     head before a local Commit, and a reload) and
     `test/e2ee-pq-epoch-fence.test.ts`.
3. **Gaps the readback cannot repair.** **Resolved** in the prepare
   phase (`apps/web/src/lib/e2ee/pqSwitchPrepare.ts`, PR #2592); the
   rules are under
   [Prepare: readback outcomes](#prepare-readback-outcomes).
   - Wrap readback finds gaps the repair cannot fill. One example is
     backfill below the current epoch base after a group reset. The check
     must also verify reachability through archives.
   - "Not covered" projects need a proven continuation path. One example
     is a shared project whose only joined device is offline.
4. **Historical-unlock reach by K₁ reachability.** The historical-unlock
   rule and its test must be stated by K₁ reachability, including
   reachable archives, not by floor time.
   **Resolved** in the commit phase (`apps/web/src/lib/e2ee/pqSwitch.ts`,
   [PR #2617](https://github.com/esaueng/OpenZCAD/pull/2617)).
   An un-migrated credential's historical unlock opens only its retained
   Seal 1 `account-key` record, checked against the historical wrap the
   floor names and the last pre-floor entry's commitment, and never its
   `identity-key`. What it reaches is closed under these rules, and
   nothing else:
   - **Account keys:** K₁ and every older key, by walking
     `previous-account-key` downward (each replaced key is wrapped under
     its successor). K₂ and every later key are never reachable
     (`reachableFromHistorical`).
   - **Epoch keys:** every key epoch with a `project-key` wrap under a
     reachable account key. A wrap under K₂ or later is never opened.
   - **Archives:** the key archive of a reached epoch, opened with that
     epoch's key, reaches the earlier epochs it carries, repeated to a
     fixed point. So an epoch with no wrap of its own (or only one under
     K₂) is reached when a reached epoch's archive carries it.
   - **Versions:** every version under a reached epoch, including one
     saved after the floor in such an epoch.

   An epoch processed after the floor is wrapped under K₂ only, and
   archives carry only earlier epochs, so it is unreachable whatever its
   time. The unlock is read-only: it opens no rejoin PSK, wraps nothing
   (`requireEpochWrapKey` refuses a historical account) and gives the
   project store no certifying device. In the app, "Unlock with passkey"
   with an un-migrated passkey ends in this unlock instead of failing; the
   account view reports it and Settings offers re-enrollment. The held K₁
   is cleared on lock and whenever the key session ends. Tests:
   `test/e2ee-pq-switch.test.ts` (an archive reachable only through K₁, an
   epoch under K₂ whose archive is never opened, a version saved after the
   switch, and the passkey unlock from Settings).

5. **Recovery key first.** The switch must verify the recovery key
   **before** catch-up, so an account without it changes no project
   state. **Resolved** in the prepare phase (PR #2592):
   `preparePqSwitch` opens the recovery target
   end to end (`verifyRecoveryKey`: the target key under the secret, the
   identity key and the current account key, each checked against the
   verified list) before it lists or touches any project, and refuses with
   `wrong-recovery-key` otherwise. Regression test:
   `test/e2ee-pq-switch-prepare.test.ts`, "an account whose recovery key
   fails changes no project state and processes no Commit".

### Hybrid signatures

In stage (b), every **account-scoped** signed statement moves to a hybrid
form. Both signatures must verify, and neither alone is accepted:

```
u8 2 | 64-byte ECDSA P-256 r ‖ s | 3309-byte ML-DSA-65 signature
```

- Both halves sign `M' = label("v2 <kind> hybrid signature") ‖ statement`.
- ML-DSA uses the FIPS 204 context string `OpenZCAD E2EE hybrid`.
- The label names the hybrid form, so a stripped half cannot be presented
  as a version 1 signature over the same bytes: version 1 signs
  `v1 <kind> signature`.
- This follows the separation idea of RFC 10073 (composite ML-DSA). That
  RFC defines X.509 algorithms, not this format.

A signing identity becomes a pair: the identity key gains an ML-DSA-65
half, and so does each device signing key. A statement is signed by
whichever pair signed it before. The identity signs device-list entries;
an approving **device** signs the device-approval grant. That grant is
hybrid-signed by the approving device's key pair, and the certification
in the device list stays hybrid-signed by the identity.

**The statement partition.** Stage (b) can enforce hybrid-only only where
the signature's order relative to the account's floor is authenticated.

- **Account-scoped** statements have that order. Each is either an entry of
  the account's own device-list chain or names an entry or head of a
  chain the floor entry fixes. These are hybrid-only after the floor.
- **Project-scoped** records have no authenticated order against an
  account's floor. A reader cannot tell a switched author's pre-floor
  record from a new one, and some are embedded in records whose size is
  capped for a version 1 signature. They stay **version 1 in stage (b)**,
  including for accounts past their floor. Their hybrid forms move to
  stage (c).

I audited every statement kind in `packages/crypto/src` against this rule:

| Statement                                                                                            | Signer                                     | What orders it                                                                                                           | Stage (b)            |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| device list entry (`devices.ts`)                                                                     | identity                                   | the chain itself                                                                                                         | hybrid               |
| identity transition                                                                                  | old identity, or a device key it certified | names the new identity's genesis entry                                                                                   | hybrid               |
| device approval grant (`devices.ts` ~1393)                                                           | the approving device                       | names the device-list head it was issued at                                                                              | hybrid (device pair) |
| revocation cutoffs                                                                                   | identity                                   | names the revoking device-list entry; stored on its own (`e2ee_revocation_cutoffs`), not inside a capped record          | hybrid               |
| contacts list, sealed contacts list (`contacts.ts`)                                                  | identity                                   | the contacts chain; the floor entry names that chain's head at the switch, and every later contacts entry must be hybrid | hybrid               |
| PQ key announcement (new)                                                                            | device                                     | before the floor by definition                                                                                           | classical by design  |
| group reset (`devices.ts` ~1871)                                                                     | identity                                   | embedded in an authority manifest root, whose `resetAuthority` signature is capped at 65 bytes (`mls-authority.ts` ~148) | version 1, stage (c) |
| MLS authority manifest, MLS authority trust (`mls-authority.ts`)                                     | device                                     | project generation                                                                                                       | version 1, stage (c) |
| MLS commit submission (`mls-commit.ts`)                                                              | device                                     | project epoch                                                                                                            | version 1, stage (c) |
| MLS leaf certification (`mls/certify.ts`), MLS framing                                               | device, leaf                               | project epoch                                                                                                            | version 1, stage (c) |
| project envelopes and the version log, including key archives and share snapshots (`signing.ts` ~80) | device                                     | the project's version chain                                                                                              | version 1, stage (c) |
| share delegation (`share-links.ts`)                                                                  | identity                                   | its own sequence. Anonymous visitors check it with no device list, so they cannot know a floor                           | version 1, stage (c) |
| share authority, share link grant, tombstone, key wrap, forget, registration, comment grant          | owner or member device                     | project and share id                                                                                                     | version 1, stage (c) |
| project invitation, invitation acceptance (`invitations.ts`)                                         | device                                     | project and invitation id                                                                                                | version 1, stage (c) |

Assistant consent, account records and library folders use HMAC or AEAD
under symmetric keys, not signatures, so their algorithms need no change.
Their keys do: every one derives from the account key, which the switch
replaces (K₁ to K₂), and K₁ keeps Seal 1 copies. So after the switch, as
after every rotation, each device MACs or reseals under K₂ exactly the
records it accepted under K₁ (settings, link names, cancelled invitations
and assistant consents, `accountRecordRotation.ts`, durable across a closed
page; the project preference through `resealProjectPreference`). K₁ vouches
for no other record, whatever its sequence, on the device that rotated or
any other (#2618): readers treat such a record as superseded, and a device's
next save (for a consent, choosing again) replaces it, so none waits on a
device that may never return. Library folders are rebuilt from each
device's own copy instead.

**Why project records wait.** A switched author's version log and key
archives mix pre-floor and post-floor records. Nothing authenticated says
which version of a project came after its author's floor, so a reader
cannot refuse a version 1 signature on a new record without also refusing
valid history. Stage (c) has to supply that boundary, as it does for
Commits.

The Worker's validators accept the new lengths. Today they check exact
signature sizes, for example `STATEMENT_SIGNATURE_BYTES` in
`e2eeDeviceRemoval.ts`. The Worker verifies both halves wherever it verifies
a signature today. For the account-scoped kinds, readers accept version 1
signatures only for data that predates the account's PQ floor (below). The
Worker enforces the same rule on writes.

**Sizes.**

- An ML-DSA-65 public key is 1952 bytes, and an ML-KEM-768 encapsulation
  key 1184.
- A device-list entry certifies at most 64 devices and 16 targets
  (`MAX_DEVICE_LIST_ENTRY_BYTES` = 32 KiB). Carrying full PQ keys would
  exceed that bound.
- Device-list format version 4 therefore certifies each PQ public key by
  its SHA-256 hash in the entry: the identity ML-DSA key, each device's
  ML-DSA and ML-KEM keys, and each unlock target's ML-KEM key.
- The keys themselves are stored as content-addressed records that every
  reader fetches and checks against the hash.

### Per-account switch and the PQ floor

The migration happens per account. There is no server-wide cut-over.

**Before the switch (stage a).**

- Each device on an updated client generates its ML-KEM-768 unlock key
  and ML-DSA-65 signing key.
- It publishes a **PQ key announcement**, signed by its existing ECDSA
  device key.
- That signature is classical. Pre-switch steps are accepted on classical
  authentication on the explicit assumption that the switch happens
  before a CRQC exists. This is why the migration should run early, and
  it is the main limit for an account that switches late.

**The switch (stage b)** runs on an unlocked device after a recovery-key or
passkey ceremony, because it needs the identity key. In one device-list
append it does the following:

1. It generates the identity's ML-DSA-65 half.
2. It writes the account's first version 4 entry, the **PQ floor**. The
   entry is hybrid signed by the identity key, and the ECDSA half alone
   could not have produced it. It certifies the hashes of the identity's
   ML-DSA key, of every announced device's PQ keys, and of the PQ target
   key of each credential migrated in this ceremony. It also names the
   account's **contacts-list head** at the switch. Every later contacts
   entry must be hybrid.
   - **Which head.** The floor binds the **inner entry chain**: the
     sequence and inner entry hash that pins and device-approval heads
     name. It does not bind the Worker-visible sealed-record chain. A
     browser reseals a plaintext list into new outer records without
     changing its inner entries
     ([amendment of 2026-11-14](#amendment-2026-11-14-sealed-contacts-list)),
     so an outer record hash would be invalidated by a reseal that
     changes nothing a pin can see.
   - **Fence.** The floor append checks, in the same D1 batch, that the
     contacts list is still the one the client read. The row count for
     the account's generation must equal the staged sequence, and the
     stored head row's `entry_hash` must be the outer record whose inner
     entry the floor names.
     - This is the reciprocal of the existing guard, under which a
       contacts append is conditional on the device list being unchanged
       (`e2eeContacts.ts` ~545).
     - If a contacts append or reseal lands in between, the floor append
       fails as a conflict. The client re-reads the list, restages the
       floor with the new head and asks for no new ceremony while the
       staged keys are still in memory.
     - From the floor on, the Worker refuses a version 1 contacts append
       for the account.
   - **Regression test:** `test/e2ee-contacts.test.ts`, "a classical
     contacts append that lands between staging and the floor append makes
     the floor append conflict; the restaged floor names the new inner head,
     and a version 1 append after the floor is refused".
   - The identity is **extended, not replaced**. Its P-256 key, its
     `identityKeyHash` and every fingerprint contacts have verified stay
     valid.
   - Replacing the identity would make every contact re-verify, force
     owner re-adds and reissue every share link
     ([Identity replacement](#identity-replacement)), for no gain: a
     quantum adversary derives the ECDSA private key from its public key,
     so rotating it protects nothing.
   - A version 2 fingerprint covers both halves. Settings offers it for
     optional re-verification, which is required for full post-quantum
     assurance against a contact first seen after a CRQC exists.
3. It **rotates to a fresh account key** K₂.
   - K₂ is delivered only by Seal 2, and only to devices and targets that
     have certified PQ keys. **K₂ never has a Seal 1 copy anywhere.**
   - The old key is kept reachable through `previous-account-key`, which
     wraps new over old.
   - From the switch on, no project epoch key or rejoin PSK is wrapped
     under an account key that has a Seal 1 copy. `wrapEpochKeys` refuses
     that case. This protects only the wrap. The key inside it is still a
     classical MLS exporter secret until stage (c) ships.
4. It seals the identity ECDSA key (`identity-key`) and its ML-DSA seed
   (`identity-pq-key`) with Seal 2 to each migrated target.

**After the floor:**

- Every account-key delivery path is Seal 2 only. That covers device
  unlock keys, recovery and passkey targets, and **device approval**.
- Device approval today seals the account key to the requested device's
  unlock key before that device is in the signed list (`accountKeys.ts`
  ~3536). After the floor that request carries the new device's ML-KEM and
  ML-DSA public keys, and both are bound into the comparison code: a
  version 2 `deviceKeysHash` covers all four public keys.
- Every new account-scoped signature is hybrid. Project-scoped records
  keep version 1 (the statement partition, above).
- New version 1 writes of account-scoped formats (Seal 1 and the
  account-scoped signature kinds) are refused, by the client and by the
  Worker.

**What the switch protects, and what it does not.**

- After stage (b), the account-level guarantee covers **account-key
  delivery**, which is Seal 2 only, and **account-scoped signatures**,
  which are hybrid only.
- It does **not** cover project content or MLS membership changes.
  - Project epoch keys are still exporter secrets of P-256 MLS groups.
    Someone who harvested a group's Commits and Welcomes can derive them,
    even though their wraps under K₂ are quantum-safe.
  - Commits, SelfRemoves, leaf certifications and authority statements
    stay classically signed, and so do all project-scoped records:
    versions, key archives, share-link and invitation statements.
  - Both stay classical until stage (c) ships.
- Settings › Encryption says exactly this for a switched account: account
  keys and the account's own signed records are post-quantum, and project
  content, project records and membership changes are not yet. No project is shown as post-quantum.

**Anti-downgrade.**

- A client that sees the floor persists a per-account marker: user id,
  floor sequence and entry hash, identity key hash and identity ML-DSA key
  hash.
  - It is kept apart from the device-list pin, so losing or resetting one
    does not clear the other.
  - It is keyed by **user id, not identity**. An identity replacement's
    new genesis entry must therefore itself be version 4 and hybrid
    signed. A marked client refuses a replacement list without that.
  - Only the user removes it, on each browser that holds it, with an
    explicit **reset** in Settings after a confirmation: "forget the keys
    this browser remembers from an earlier version of this account". It
    clears that browser's floor marker, device-list pin and device keys for
    the account. Nothing a server answers triggers it, an erasure answer
    included.
    - The reset is offered only while the stored trust cannot be
      satisfied: a list the pin or marker refuses (including no list
      while a pin remains), or no account on the server while the marker
      remains. User ids are stable per email, so after an erasure a new
      setup in that browser is otherwise refused as a downgrade.
    - An erasure answer retires neither the pin nor the marker, so a false
      one leaves the live account verifiable, and recoverable with the
      recovery key, when the server serves its list again.
    - The reset clears exactly the pin and marker the offer was shown for,
      read from storage (never one page's memory). It re-reads them before
      and under the device lock and refuses if another tab changed them.
      Under the lock it cancels this device's approval request (a failure
      keeps it), deletes the device keys, then removes the marker and last
      the pin, each compared and removed in one step. A failure leaves the
      offer standing for a retry. If the pin moved after the marker went,
      the reset puts the marker back unless another tab recorded one, and
      refuses.
    - Afterwards that browser trusts the next list on first sight, as a new
      browser does. The user accepts this by confirming.
- From then on, for that account, the client refuses on **send and
  receive**:
  - any Seal 1 record, with one exception: the read-only **historical
    unlock** of an un-migrated credential (Per-credential migration,
    below);
  - any version 1 signature of an account-scoped kind over data the floor
    does not predate,
  - any device list that does not extend the floor.
- This holds through enrollment, recovery and identity replacement:
  - The device approval grant carries the approver's floor, as it already
    carries its device-list head and contacts head, so an approved device
    starts with the marker.
  - Every post-switch unlock-target wrap binds the floor entry hash and
    the identity ML-DSA hash into its context (`unlock-target-key`
    version 2).
- **A replayed pre-floor list.** A server that serves an older list
  cannot downgrade a client whose pin postdates the floor. The existing
  pin rollback rule refuses a list that does not reach the pin, and the
  marker refuses a list that does not contain the floor even when the pin
  is lost.
- The floor entry uses device-list format version 4, which pre-floor
  clients cannot parse. An out-of-date client fails closed and asks for an
  update rather than ignoring the floor.

**A client whose pin predates the floor** verifies the chain from its pin
to the floor classically, then hybrid from the floor on. This applies to an
own device that was offline at the switch, or to a contact.

- It is exposed only to a server that forges ECDSA signatures (a CRQC
  holder) and hides the floor from it.
- The same applies to a fresh browser with no pin, which is the existing
  first-sight freshness limit ([Unlock and devices](#unlock-and-devices)).
- Two things narrow that window:
  - the stage (e) write retirement below (specified, not yet approved),
    after which a misled client still cannot write classical stage (b)
    formats;
  - the existing recommendation to enrol by approval from a device that
    has a pin.
- It is a residual limit, not a solved case.

**Offline and un-upgraded devices.**

- A device with no PQ announcement at the switch is listed as **pending**
  in the floor entry:
  - It stays listed and keeps what it already holds.
  - It receives nothing new.
  - Its classical signatures of account-scoped kinds are refused for new
    data.
  - It makes no MLS Commit, because it holds no current account key to
    wrap a new epoch's keys under. `wrapEpochKeys` refuses an account key
    that has a Seal 1 copy.
- When it returns on an updated client, it completes the upgrade through
  device approval (comparison code) or its own passkey or recovery-key
  unlock. The new keys replace its pending row instead of adding a second
  device.
- At worst the user re-adds the device. A pending device is revoked by the
  ordinary removal path at stage (d) if it has not returned.

### Per-credential migration

- Each passkey and the recovery key is an unlock target with its own key
  pair. A passkey unlock opens only its own target (`openTargetIdentity`),
  and target wraps bind the identity hash (`accountKeys.ts` ~1040/~1116).
- Each credential therefore migrates on its own. In a ceremony with that
  credential's secret, the client adds an ML-KEM-768 target key wrapped
  under that secret and gets the key certified in a hybrid device-list
  entry.
- **The switch has two phases and is gated on a recovery test.** No
  account can end up switched while holding only un-migrated credentials.
  - **Prepare.** The client first **catches up every project** of the
    account. It processes every pending Commit, so that each epoch it has
    not yet seen has its key wrapped under the pre-switch account key K₁.
    - **Confirmed from the Worker, not assumed.** A catch-up that returns
      the latest epoch does not prove the wraps were stored. Wrap uploads
      after processing are best effort and their errors are swallowed
      (`projectGroups.ts` ~3586, ~3771).
    - Preparation therefore reads the account's stored wraps back from the
      Worker. For every project, it confirms that every key epoch from the
      account's first epoch in that project up to the caught-up position
      has a `project-key` wrap under K₁ or an older key, which the
      historical credentials can open.
    - It uploads any missing wrap again and re-reads. The floor does not
      commit while a gap remains.
    - **A project with no local MLS session on this device** (one only the
      account's other devices joined) is caught up through the existing
      join paths: a pending Welcome, or a rejoin by external Commit with a
      rejoin PSK.
    - If neither is possible, preparation records that project as **not
      covered** and lists it to the user before the commit. A not-covered
      project's epochs after its last stored K₁ wrap are processed after
      the switch, so only migrated credentials read them. That is no access
      loss, since the switch requires a migrated credential.
    - **Regression test:** `test/e2ee-pq-switch-prepare.test.ts`, "a failed
      epoch-wrap upload during catch-up blocks the floor commit until the
      wrap is stored".

    It then asks for the recovery key (required, below) and for every
    passkey the user still has. It generates the keys, migrates each credential
    presented, and stages the floor entry, the Seal 2 records of K₂ and the
    identity, and the new target wraps. Nothing is committed yet.

  - <a id="prepare-readback-outcomes"></a>**Prepare: readback outcomes**
    (resolves open issues 3 and 5; `pqSwitchPrepare.ts`, PR #2592).
    - **Order.** The deployment flag (`E2EE_PQ_SWITCH_ENABLED`), then the
      recovery key, then each project. Preparation writes no Seal 2 record,
      changes no account key and appends nothing to the device list. It may
      be abandoned and run again: catch-up and Welcome joins are the
      ordinary paths, and a wrap sent again is kept by the Worker.
    - **Required range.** For each project, the key epochs from the
      account's lowest stored `project-key` wrap (or the caught-up epoch
      when it has none) through the group's caught-up key epoch, read from
      the Worker after catch-up.
    - **One project at a time, under its lock.** Catch-up, readback,
      repair and the final readback of each project run holding that
      project's cross-tab MLS lock (`MlsProjectSessions.exclusive`), the
      lock every operation on the project's session takes. No other tab or
      caller processes a Commit, joins or exports a key from the session
      meanwhile, so only preparation moves it; the checks for a moved
      session below remain as a backstop. Another device may still commit:
      when the group moves past this device's session, preparation catches
      up again (a bounded number of readbacks) before repairing.
    - **Nothing under the lock waits for the lock.** The locks are not
      reentrant, so a wait under them for work that needs them never ends.
      A Welcome join of the project already running on the page (the
      invitation sweep, a read) is waited for before taking the lock. A
      join that starts once it is held is refused to the holder
      (`ProjectJoinBusy`) instead of shared, and the project is a `busy`
      gap, released at once. Every request made under the lock (the group
      routes, the account-key history, the member lists, the revocation
      statements and the account recheck, which the page builds over its
      own API) is bound to an abort signal that fires on the caller's
      cancel or after two minutes (`PQ_SWITCH_PROJECT_TIMEOUT_MS`): a
      stalled request then releases the lock, and preparation is
      `cancelled` or the project a `timed-out` gap. The hold itself ends on
      the same signal once no session operation runs, whatever else the
      sequence awaits (another lock, local storage, a page callback); a
      session operation it starts afterwards takes the lock like any other
      caller's. Session operations are local and are never split by the
      release. Catch-up progress persists, so a project that needs longer
      resumes on the next run.
    - **Reachable from K₁, by the reader's own resolution.** Every
      required epoch is resolved by the function a historical read uses
      after its page cache and session (`ProjectKeyResolver`, called by
      `projectKeyForEpoch`), with the account keys opened through the
      chain from K₁, the chain a historical credential opens. An epoch
      resolves from its page cache, its own wrap, then (for a reader with
      a session) this device's session only when one read of its material
      is proven to be that epoch's (its epoch in the current group, and its
      key opening that epoch's verified archive to the same authenticator,
      in every generation), else from the later
      wrapped epochs
      nearest first, each through its own resolved key and its verified
      key archive: each archive carries every earlier key, across group
      resets. A direct wrap that is missing or does not authenticate and
      an archive that is missing or does not verify (`archive-invalid`)
      are passed over; any other failure (a transport error, a server
      mismatch, an account-level refusal) is thrown by the reader and
      blocks preparation (`gap`), so an epoch counted as covered is one a
      fresh session reads. The reader does not continue past a transient
      failure to the next archive: a 503 says nothing about what the
      archive carries, and a result that depended on which request failed
      would not be one preparation could promise. Each epoch and archive
      resolves at most once per resolution, failures included, so a read
      costs O(epochs) requests however many wraps fail. A wrap under a key
      newer than K₁ means the account rotated or switched meanwhile;
      preparation refuses (`account-changed`) and runs again.
    - **Repair.** Only the epoch this device's session is at can be
      repaired: a wrap upload carries the epoch's rejoin PSK, which no
      other source holds, the Worker refuses an epoch below the current
      group's base (`E2EE_EPOCH_UNKNOWN`), and it keeps a stored wrap it is
      sent again. The material is read once and uploaded only when it is
      that epoch itself: its key epoch must equal the session's position
      and its key must open that epoch's archive to the same epoch
      authenticator. A session that moved anyway makes it a `gap`, never an
      upload of a newer key under the older epoch. Each epoch is repaired
      at most once per run and read back again.
    - **A moved session blocks.** When this device's session moves during
      preparation (another tab processed a Commit), the readback no longer
      describes what the device holds: a project with missing epochs is
      then a `gap`, never `not covered`, whatever position the group has
      reached since.
    - **Server position.** Preparation keeps the highest position it has
      seen from any source: catch-up, every readback, this device's
      session and its material. A readback below it is a `gap`: a group
      that reports an earlier epoch would otherwise shorten the required
      range past a failed upload. A session counts only when it is proven
      to belong to the server's current group: its material must open its
      epoch's archive to the same authenticator. One from a group a reset
      replaced, one from a solo owner's reset the Worker has not accepted
      yet (the replacement group's session is stored, at its epoch 0,
      before the reset request), and one holding a provisional Welcome
      join a closed page left (`beginJoin` stored it before the history
      was verified; it can neither process nor export) give no position,
      repair nothing and mark the project `rejoinNeeded`, without blocking
      coverage the stored wraps prove.
    - **Outcomes,** one per project:
      - `covered`: every required epoch was reachable as stored.
      - `repaired`: reachable after the repair was stored and read back.
      - `gap` (blocks the commit; run preparation again): the epoch this
        device's session is at is missing (the upload failed or did not
        read back), the session moved, the group kept moving past every
        catch-up, catch-up failed on a transport or server error, or the
        readback could not complete (including a server position below one
        already seen and a failed membership lookup), a Welcome join of the
        project ran on the page (`busy`), or the locked sequence ran past
        its bound (`timed-out`).
      - `not covered` (listed to the user; does not block). Each run of
        consecutive missing epochs, split at the group's base, carries its
        own reason and continuation (`missingRanges`, newest first; the
        project's `reason` and `continuation` are the newest run's), so a
        gap below a reset's base does not hide a later gap a device can
        still fill:
        - `newest-epoch-unreached`: no device of the account at the newest
          epoch stored a wrap of it, and this device can neither reach it
          (no session and no pending Welcome) nor process the Commits up to
          it. Continuation: those epochs are processed after the switch and
          wrapped under K₂ only. The holders are this account's listed
          devices with a leaf in the verified membership (`epochAuthority`)
          of the newest reachable epoch below the first missing one: any
          one, on its return (upgraded first if the floor lists it as
          pending), processes them. `byMemberAdd` is set only when another
          user holds the owner role there: that owner's Add of an account
          device brings a Welcome whose archive carries every earlier key.
          No access is lost, because the switch requires a migrated
          credential. With neither holders nor such an owner the
          continuation is `unchanged-by-switch`.
        - `wrap-unopenable`: a stored wrap does not open from K₁ and no
          reachable archive carries it. For the newest epoch the
          continuation is the same; this device counts as a holder when its
          session is at the unopenable epoch.
        - `archive-unreachable`: an earlier epoch inside the range that no
          reachable archive carries. A holder at an epoch below the gap can
          still fill it before the commit by processing forward, so the
          continuation names those holders (`process-after-switch`); after
          the commit they process it under K₂. It does not block: the
          device preparing may be past the gap with no way back, and
          blocking would hold the switch on a device that may never
          return. With no reachable epoch below the gap, or no listed
          device with a leaf there, nothing of the account reaches it and
          the continuation is `unchanged-by-switch`.
        - `below-group-base`: earlier epochs below the current group's
          base. Continuation: none needed (`unchanged-by-switch`); the
          Worker refuses their wraps and nothing of the account reaches
          them through K₁ or any session today.
        - `no-access`: the server no longer lets the account read the
          project; the switch changes nothing for it.
      - **A rejoin by external Commit is not attempted.** It needs the
        current epoch's key (`loadHistory`), which the account holds only
        when the readback already finds that epoch reachable; the Commit
        would change project state for no coverage.
    - **Hand-off.** `PreparedPqSwitch` records the verified recovery
      target (not its secret: the commit phase asks again, and the
      recovery test opens the staged records from scratch), K₁'s
      generation, sequence and commitment, the device-list head, the
      contacts inner head and every project's outcome. The commit phase
      refuses one with a `gap` (`assertPreparedForCommit`) and fences its
      floor append on those heads.
    - **Regression tests:** `test/e2ee-pq-switch-prepare.test.ts` (real
      Worker and MLS: recovery key first, covered, repaired, a failed
      upload blocking until stored, a shared project whose only joined
      device is offline with its continuation carried out under K₂, an
      idempotent rerun, a session advanced by another tab during the
      repair, an unopenable middle wrap read from a fresh session through
      the archive, a server position below catch-up's, and a fresh reader
      whose later wraps all fail giving up after O(epochs) requests),
      `apps/web/src/lib/e2ee/pqSwitchPrepare.test.ts` (below the group
      base, archive reachability and its failure, an unopenable wrap, the
      Welcome path, transport and protocol catch-up failures, refusals,
      holders from verified membership, a failed membership lookup, an
      interior archive gap naming its holders, a session moved during the
      repair while the group went further, a readback below a position
      the session showed, an archive the reader fails on, and a below-base
      gap beside an interior one) and
      `apps/web/src/lib/e2ee/projectGroups.test.ts` (each later epoch
      resolved once, a missing archive passed over while a server mismatch
      and a 503 are thrown). The lock is tested on the real Worker: another
      tab's catch-up waits for the whole preparation while the group moves
      on, and a reader whose status read lags its session uses the stored
      wrap and refuses the session's newer key. The lock's waits are tested
      too: an invitation sweep's join paused on its Welcome request while
      preparation starts (it waits outside the lock, no deadlock), a join
      that starts while the lock is held (refused to the holder), a
      provisional join a closed page left (`rejoinNeeded`, never a failed
      readback; `test/e2ee-invitations-browser.test.ts`), a sibling tab
      reading the old epoch 0 while a reset's replacement session waits for
      the Worker (the true key through a later archive, else `key-missing`,
      never the replacement's), a request stalled under the lock (cancel
      releases it at once; the bound reports `timed-out` and the next run
      completes), and a member-list lookup whose own `/mls/leaves` request
      stalls (cancel and the bound both release the lock).
  - **Recovery test.** At least one migrated credential that **survives
    device loss** must pass: the recovery key typed again, or a synced
    passkey or a passkey on another authenticator, in a new ceremony. The
    test opens the staged Seal 2 records from scratch, with no secret cached
    from the preparation. It then checks K₂ against the staged commitment
    and both identity halves against the staged keys.
  - **The existing recovery key is required.** A synced passkey can pass
    the recovery test while the recovery key is never migrated. An
    un-migrated recovery key could then not open K₂, and it would have no
    historical path either.
    - The switch therefore **does not start** until the user enters their
      existing recovery key. It is the first thing the switch asks for, and
      it is migrated in preparation.
    - There is no other way to switch. A new recovery key would mean an
      identity replacement, since the recovery-key target is fixed for the
      life of an identity (`devices.ts`). A replacement can be refused, and
      when it succeeds it keeps only the initiating device, starts an empty
      contacts list and needs owners to re-add the member
      (`accountKeys.ts` ~2090, `e2ee.ts` ~1023).
    - A user who no longer has their recovery key **cannot switch**, and
      their account stays classical. Settings says: "Find your recovery key
      to turn on post-quantum protection."
    - Identity replacement stays the existing, separate recovery flow,
      unchanged by this amendment.
  - **Regression test:** `test/e2ee-account-keys.test.ts`, "the switch
    refuses to start without the existing recovery key, and nothing is
    staged".
  - **Commit.** Only after the test passes is the floor entry appended. If
    the test fails or is abandoned, nothing is committed, the staged
    records are discarded and the account stays unswitched.
- **An un-migrated passkey** used after the switch gets a narrowly scoped,
  read-only **historical unlock**, until stage (d) deletes its old target.
  - It opens only its old target's Seal 1 `account-key` record. It never
    opens the `identity-key` record, so it gives no classical identity
    signing after the floor.
  - **What it opens.** Every account-key rotation deletes all account-key
    wraps and seals the new key to every remaining device and target
    (`e2ee.ts` ~1479, `accountKeys.ts` `accountWraps`, ~1939). An
    un-migrated passkey's Seal 1 record therefore holds the **last
    pre-floor** account key K₁, not the key current when it was certified.
    The floor append would also delete that record as an ordinary
    rotation.
  - The floor append, in the same D1 batch, therefore **retains** each
    un-migrated credential's current Seal 1 `account-key` record as a
    **historical wrap**. It binds that wrap to the last pre-floor entry,
    whose `accountKeyCommitment` is the commitment of K₁, and the floor
    entry names it. The Worker keeps historical wraps through later
    rotations, which delete only current wraps, until stage (d) or until
    the credential is migrated or retired.
    - **Storage (wave 3B).** The record stays where it is, as the
      un-migrated target's `account-key` row at its pre-floor sequence, so
      no schema change is needed. The floor append hashes each named
      record and fences its batch on the stored bytes, and refuses with
      `E2EE_HISTORICAL_WRAP_CONFLICT` if they changed. Every rotation's
      delete spares the rows the floor names below the floor's sequence.
      Nothing else writes them: after the floor, deliveries are Seal 2 and
      un-migrated targets receive none.
    - **When it goes.** A migration's Seal 2 delivery replaces the record.
      A removal of its target (retirement) deletes it, and so does an
      identity replacement, which retires the old generation's targets.
  - The opened K₁ is checked against the `accountKeyCommitment` of that
    signed last pre-floor entry, in the verified chain up to the floor. It
    is not checked against the current head's commitment: today's check
    (`accountKeys.ts` ~1180) compares with the current head, and K₁ would
    fail it.
  - **Regression test:** `test/e2ee-account-keys.test.ts`, "a passkey
    certified before an earlier device removal and left un-migrated opens
    K₁ by historical unlock after the floor". The fixture certifies a
    passkey, removes a device (rotation), then switches, so the passkey's
    record holds the rotated key and not its certification-time key.
  - K₁ is marked historical. It opens only the project-key wraps and
    archives made under K₁ and older keys. It is never used to wrap
    anything and never becomes the current key. It cannot reach K₂,
    because `previous-account-key` wraps new over old.
  - The client says that this passkey was set up before the upgrade. It
    shows only what the **epoch keys reachable from K₁** open. That is
    every epoch wrapped under K₁ or an older key, including a version saved
    after the switch in such an epoch (`encryptedProjectStore.ts` ~1967
    wraps each version key under its epoch's project key). It is not
    "pre-switch content". It offers **re-enrollment**, which
    needs a migrated credential in the same session, because certifying a
    PQ target for the passkey takes both identity halves. Without one, the
    user keeps the historical read and is told which of their credentials
    still work.
  - **Epochs processed after the switch.** Epoch keys are wrapped under the
    account key current when the epoch is processed (`projectGroups.ts`
    ~3771, `postOwnEpochKeys`). A Commit made before the switch but
    processed after it is wrapped only under K₂. The historical unlock
    cannot read it, nor any version under that epoch.
    - Preparation's catch-up keeps this to Commits that land between the
      catch-up and the floor append.
    - No K₁ wrap is ever added for an epoch processed after the switch.
    - **The Worker enforces this.** Today its wrap validator accepts any
      sequence at or below the current head (`e2eeProjects.ts` ~279), and
      the insert does not check the account's current key
      (`ON CONFLICT ... DO NOTHING`, ~1368). A stale device could therefore
      store a K₁ wrap first and block the K₂ wrap.
      - For an account past its floor, the insert is fenced in the same
        batch on the account's **current** key generation and sequence. A
        wrap that names any older key is refused as stale (409).
      - The client then reloads the account key and retries under K₂.
      - Wraps stored before the floor are unaffected.
    - **Regression test:** `test/e2ee-project-groups.test.ts`, "after the
      floor, a stale device's wrap under K₁ for a newly processed epoch is
      refused, and its retry under K₂ is stored".
    - It loses no access: the recovery test guarantees a migrated
      credential, which reads every epoch through K₂.
    - **Regression test:** `test/e2ee-account-keys.test.ts`, "a historical
      unlock reads every epoch processed before the floor and none
      processed after, and a migrated credential reads both".
  - This is the only Seal 1 record the floor admits on receive.
  - Settings lists each credential as migrated, pending or retired.
- **No pre-switch record is deleted** until two conditions hold:
  - every credential is migrated or explicitly retired by the user;
  - a **recovery test** has succeeded through a path that survives device
    loss. The test opens K₂ and both identity halves end to end through
    Seal 2, on a migrated recovery key or a migrated passkey that is not
    bound to this device.

### Ordering

| Stage | What ships                                                                                                                                                                                                                                                                                                                                                                                 | Who it affects                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| a     | **Merged.** ML-KEM-768 behind its interface, the Seal 2 reader and writer, `@noble/post-quantum` 0.7.1, the `@openzcad/crypto/post-quantum` entry, ACVP and pinned Seal 2 vectors (PR #2583)                                                                                                                                                                                               | Library primitives used by stage (b).                                                                |
| b     | **Implemented behind the closed rollout gate.** ML-DSA-65, desktop crates, hybrid-signature verifiers, device-list version 4, PQ key announcements; per-account switch: PQ keys on every device and on each migrated credential, the PQ floor, identity extension and account-key rotation, Seal-2-only delivery, the historical passkey unlock, hybrid-only new account-scoped signatures | Each eligible account, once the gate opens and the owner starts the switch                           |
| c     | **Approved (owner, 2026-12-03)** by the follow-up amendment of 2026-12-03. MLS-group signatures, the shared-group PQ MLS transition by ReInit, and share-key rotation; each implementation PR gets its own review                                                                                                                                                                          | Each project, once all its members switched, its cut-off passed or its owner moved it early          |
| d     | Specified, not yet approved. Per-account deletion of Seal 1 records; deleting P-256 MLS state (old groups, KeyPackages, leaf records) waits for stage (c). Symmetric archive chains (`previous-account-key`, `archived-project-key`, project-key wraps under old account keys) are kept                                                                                                    | Each account, after its credential and recovery-test conditions and a grace period (default 30 days) |
| e     | Specified, not yet approved. Clients and the Worker refuse version 1 writes of account-scoped formats for every account; project-scoped and MLS formats follow stage (c)                                                                                                                                                                                                                   | Released once the switch has shipped long enough; reading old data is unaffected                     |

### Access preservation and limits

- **No access is lost to the re-key.** Old account keys and project keys
  stay reachable through the new-over-old archive chains. The worst case for
  a user is re-adding a device that was offline at the switch.
- **Deletion is per account** and has a grace period. Accounts that never
  sign in stay on their old keys, and nothing of theirs is deleted.
- **Limits.**
  - **Until stage (b) ships, nothing changes for users.** Stage (a) adds a
    library and its tests and, by itself, protects nothing.
  - **After stage (b)**, account keys (their delivery) and account-scoped
    signatures (device lists, identity statements, approval grants,
    revocation cutoffs, contacts) are post-quantum protected. **Project
    content, project-scoped signed records and MLS membership changes
    remain classical** until stage (c) ships.
    - A harvester of MLS handshakes can derive every project's epoch keys.
    - A future quantum forger could sign, as a member: versions, key
      archives, share-link and invitation statements, Commits,
      SelfRemoves and leaf certifications.
  - **An account without its recovery key cannot switch** and stays
    classical. Identity replacement remains the separate way to get a new
    recovery key.
  - **A historical unlock reads only epochs processed before the floor**
    (Per-credential migration). This loses no access, because the switch
    requires a migrated credential.
  - Ciphertext and handshakes already harvested stay breakable, and so does
    everything written before an account switches. Deleting Seal 1 records
    protects only against a later compromise of the server's store.
  - MLS framing signatures stay ECDSA P-256 even under the stage (c)
    proposal, until a hybrid-signature suite exists.
  - WebAuthn assertion signatures are platform-controlled. Here they
    protect nothing, and the PRF output is symmetric.
  - The deployment's TLS key exchange (for example whether the edge
    negotiates `X25519MLKEM768`) must be verified on the live deployment
    before any claim is made. It protects only what E2EE does not: sign-in,
    session tokens and plaintext metadata.
  - An account that switches late is classically authenticated up to its
    floor.

### Required tests

**Stage (a) — approved** (PR #2583):

- NIST ACVP known answers for ML-KEM-768: keygen, encapsulation,
  decapsulation including implicit rejection, and the encapsulation-key
  modulus check.
- A pinned Seal 2 record, re-opened from raw WebCrypto and the FIPS 203
  functions.
- Round trip and refusal cases: a tampered field, the wrong key or
  context, truncation, and Seal 1 ↔ Seal 2 cross-feeding.
- A both-halves test: corrupting either shared secret alone makes opening
  fail.
- The public-API test: the index neither exports nor imports the
  `post-quantum` entry.

**Stage (b) — proposed:**

- An **offline device** across the switch: it becomes pending, returns,
  upgrades by approval, and never receives K₂ by Seal 1.
- An **interrupted and resumed** switch at each step: browser killed,
  network lost, two devices racing.
- A **downgrade replay**: a server serving a pre-floor list, a Seal 1
  record or a version 1 signature to a client whose pin or marker
  postdates the floor, through unlock, approval, recovery and identity
  replacement. Each is refused.
- Per-credential:
  - the switch commits nothing while the recovery test has not passed;
  - an un-migrated passkey gets only the historical unlock (K₁ checked
    against its pre-floor entry, read-only, no identity key, never K₂) and
    is offered re-enrollment;
  - deletion stays blocked until every credential is migrated or retired
    and the recovery test succeeds.
- **Historical wrap after a rotation** (`test/e2ee-account-keys.test.ts`):
  a passkey certified before a device removal, and left un-migrated,
  opens the last pre-floor key K₁ by historical unlock after the floor,
  and the Worker keeps that wrap through a later rotation.
- **Scope after the switch and mixed history** (`test/e2ee-account-keys.test.ts`,
  `projectGroups.test.ts`):
  - a switched account's device-list entries, identity transitions,
    approval grants, revocation cutoffs and contacts entries after the
    floor verify only as hybrid;
  - its project envelopes, version log, key archives, share-link and
    invitation statements, group resets, Commits, leaf certifications and
    authority statements are still written and verified as version 1;
  - a project history mixing that author's pre-switch and post-switch
    versions verifies as one version 1 chain;
  - a pending device makes no Commit;
  - Settings shows project content and records as not yet post-quantum.
- **Approval grant signer** (`test/e2ee-account-keys.test.ts`): after the
  floor, a device-approval grant is accepted only with a hybrid signature
  by the approving device's key pair, never with one by the identity alone.
  The approved device's certification in the list is hybrid-signed by the
  identity.
- **Recovery key at the switch** (`test/e2ee-account-keys.test.ts`): the
  switch refuses to start without the existing recovery key, and nothing
  is staged. Its prepare half, nothing caught up or processed, is in
  `test/e2ee-pq-switch-prepare.test.ts`.
- **Contacts fence** (`test/e2ee-contacts.test.ts`): a concurrent classical
  contacts append makes the floor append conflict and restage.
- **Catch-up confirmed** (`test/e2ee-pq-switch-prepare.test.ts`): a failed
  epoch-wrap upload blocks the floor commit until the wrap is stored.
- **Stale wrap after the floor** (`test/e2ee-project-groups.test.ts`): a
  stale device's K₁ wrap is refused, and its retry under K₂ is stored.
- **Epochs after the switch** (`test/e2ee-account-keys.test.ts`): the
  historical unlock reads exactly the epoch keys reachable from K₁,
  including a version saved after the switch in such an epoch.
- **Seal 2 interoperability covered** by the shared vectors in noble,
  RustCrypto and the Go standard library (PR #2658, [Seal 2](#seal-2)).
- The hybrid-signature vectors and ACVP vectors for ML-DSA-65 and for any
  WebCrypto backend.
- One test per open issue for stage (b), in the PR that closes it.

### Stage (c): post-quantum MLS

**Status.** This section is the working design for moving project content
and MLS membership changes to post-quantum protection. It was shaped by
three review rounds, the MLS spike and the owner's decisions.
[Amendment 2026-12-03: post-quantum MLS](#amendment-2026-12-03-post-quantum-mls) specifies it, resolves its open issues and
governs where the two differ. The owner accepted that amendment on
2026-12-03, which approves stage (c) for implementation in the amendment's
delivery order.

- It needed the MLS spike (Open before stage (c), below). The spike ran
  on 2026-12-03 (Spike outcomes, below). The owner decided the library,
  the ReInit route and the size approach (Stage (c) decisions, below).
  Safari and WKWebView remain open as a release gate.
- It needed a **follow-up amendment with its own independent review**.
  That amendment had one and was accepted by the owner on 2026-12-03.
- Each implementation PR still gets its own independent review, and each
  migration its own authorization.
- Until stage (c) ships, project content and MLS membership changes stay
  classical for every account (What the switch protects, above).

**Library survey** (2026-12-02, from crate and repository source, the IETF
datatracker and IANA):

- **mls-rs.**
  - This repository pins 0.56.0. The latest release is 0.58.0
    (2026-11-18).
  - PQ suites exist only behind the `post-quantum` feature and only in
    `mls-rs-crypto-awslc` (aws-lc-rs, native C):
    - pure ML-KEM-512, -768 and -1024 (private-use 65001–65003);
    - `ML_KEM_768_X25519` (65100), an X-Wing-style combiner.
  - All of these suites have classical signatures. The source comments say
    "there are no official PQ cipher suites".
  - There is **no ML-DSA**, and **no PQ suite** in
    `mls-rs-crypto-rustcrypto`, the provider this record runs in WASM.
  - **ReInit** (RFC 9420 §11.2) is implemented in 0.56.0, and it can
    change the cipher suite. The API is `CommitBuilder::reinit`, then
    `Group::get_reinit_client`, which yields a `ReinitClient` with
    `generate_key_package`, `commit` and `join`. It needs the default
    `psk` and `by_ref_proposal` features.
- **OpenMLS.**
  - Stable 0.9.2 has ML-KEM, X-Wing and ML-DSA behind the
    `draft-ietf-mls-pq-ciphersuites` feature, with ML-DSA in
    `openmls_rust_crypto` and only X-Wing 0x004D in
    `openmls_libcrux_crypto`.
  - 0.10.0-rc.1 (2026-11-23) adds ML-KEM-768 + P-256 hybrids and ML-DSA
    in the libcrux provider. Its ML-KEM and X-Wing groups do not
    interoperate with 0.9.x.
  - Its code points are provisional.
  - ReInit arrives only in 0.10.0-rc.1.
- **IETF.**
  - draft-ietf-mls-pq-ciphersuites-08 (2026-11-19) is in IETF Last Call.
    It _requests_ 0x0010–0x0017 (ML-KEM, X-Wing, and ML-KEM + ECDH hybrids
    with Ed25519 or ECDSA) and 0x0020–0x0022 (ML-DSA-44, -65 and -87).
  - The IANA MLS registry has **no PQ suites assigned**.
  - draft-ietf-mls-combiner-02 has expired.
  - No hybrid (ML-DSA plus classical) signature suite for MLS exists in a
    draft or in an implementation.

**Library choice** (decided by the owner on 2026-12-03, Stage (c)
decisions, below).

- Stay on `mls-rs`, upgraded in a reviewed bump.
- Add a provider that wraps `mls-rs-crypto-rustcrypto` and replaces its
  HPKE KEM with ML-KEM-768 + P-256: draft-ietf-hpke-pq `MLKEM768-P256`,
  built on the RustCrypto `ml-kem` crate.
- Run it on a private-use cipher suite code point (0xF000–0xFFFF) that
  otherwise matches 0x0002 (AES-128-GCM, SHA-256, ECDSA P-256 framing).
  Move to the matching assigned code point by a later ReInit once IANA
  assigns one.
- ML-DSA authentication comes from this record's own layer, as described
  under Hybrid signatures: leaf certification version 3, plus member-checked
  hybrid commit submissions. It does not come from the suite.
- **Gate.** The `spikes/mls/` harness from PR #748 must pass with this
  provider in Node, Chrome, WebKit and Safari/WKWebView, including the
  rejoin rules and ReInit. That must happen before stage (c) starts.
- **If the gate fails**, the fallback is OpenMLS 0.10 with the libcrux
  provider, once 0.10 is a stable release. That is a library change and
  needs its own amendment.
- The aws-lc provider is not adopted. Its native C build for this WASM
  target is unqualified, and its only hybrid uses X25519.

**Project-scoped and MLS-group signatures.** These were
drafted with Hybrid signatures above and moved here. Each needs an
authenticated boundary against its signer's floor before it can be made
hybrid-only:

- **Project-envelope and version-log signatures** (`signing.ts`): version
  2 is `u8 2 | u64 signedAt | 64-byte r ‖ s | 3309-byte ML-DSA-65`, over
  `v2 version hybrid signature`. This includes key archives and the
  share-snapshot signatures `shareLinks.ts` makes.
- **Group reset**, **share-link** and **invitation** statements, and the
  authority manifest's `resetAuthority` slot. The slot needs a larger cap
  than 65 bytes.

- **MLS leaf certifications** (`mls/certify.ts`): version 3 is
  `u8 3 | u64 certifiedEpoch | 64-byte r ‖ s | 3309-byte ML-DSA-65`, over
  `openzcad mls leaf certification v3`. The `DeviceCredential` (custom
  credential 0xF0A2) carries it unchanged.
- **MLS framing signatures** stay ECDSA P-256 even on the PQ suite below,
  because no MLS library this record can use offers ML-DSA in a
  hybrid-signature suite. Each member therefore checks the stored hybrid
  **MLS commit submission** statement of a Commit before processing it, as
  well as the leaf's framing signature. Today only the Worker checks that
  statement (`mls-commit.ts`). Member-side processing
  (`projectGroups.ts` `processCommit`, ~3541) checks only what the engine
  checks. A quantum forger of a leaf's P-256 key then still cannot get a
  Commit accepted. Application content is already covered by hybrid
  envelope signatures.
- **The signature floor applies per signer account, in every group.**
  The PQ floor belongs to an account, not to a group. In any group,
  classical or PQ, the rules below apply to a Commit whose committer's
  account is past its PQ floor **at that Commit's position**. They apply
  equally to a SelfRemove whose sender's account is past its floor.
  - A switched owner's membership changes in a shared project that still
    waits on its classical group are therefore never accepted on a
    classical signature alone.
  - A Commit or departure from an account that has not switched is still
    checked classically, as today. Its account has no floor yet.
  - **An authenticated boundary per project.** A verifier needs to know
    whether a given Commit came before or after its committer's floor. Its
    pin alone cannot tell: Alice may commit classically and then switch,
    and Bob may catch up later with a pin that already shows her floor.
    Today the commit submission (`mls-commit.ts`, ~55) names the epoch and
    key epoch it was made in, but nothing orders it against the signer's
    device list.
    - The floor entry therefore commits, by hash, to a hybrid-signed
      **floor positions** statement. For each project the account belongs
      to, it records the group id and the **floor key epoch**: the first
      key epoch whose Commit by this account must be hybrid. That is the
      project's latest key epoch plus 1, as the switching device sees it
      after catching up every project. Projects the account creates or
      joins later are hybrid from their first Commit.
    - It is a separate statement because the list can be long, and entries
      are bounded at 32 KiB.
    - The floor append is fenced in the same D1 batch on every listed
      project's latest key epoch still being the recorded one minus 1. It
      binds the project ids as one JSON array (`json_each`), as the device
      clean-up does. A Commit that lands in between fails the append, and
      the client catches up and retries. From the append on, the Worker
      refuses that account's classical commit submissions.
    - A verifier checks a Commit from a floored account classically if its
      key epoch is below that project's floor key epoch, and requires the
      hybrid submission otherwise. The same rule applies to a departure,
      by the epoch its SelfRemove names.
  - **Refreshing the signer's list.** A verifier may meet a hybrid
    submission or departure whose ML-DSA key its pinned list for the
    signer does not certify. It then fetches that account's device list,
    pins forward through the chain (the ordinary pin rule) and retries.
    - It never falls back to the classical half. If it cannot fetch the
      list, it stops processing that group and retries later.
    - Before accepting a classical Commit from an account, a verifier
      refreshes that account's list once per sync of the project, so a
      newer floor is seen. A server that withholds the floor from a
      verifier whose pin predates it is the residual limit described under
      Anti-downgrade.
  - **Regression test:** `projectGroups.test.ts`, "a classical Commit by
    Alice below her floor key epoch verifies for a member whose pin
    already shows her floor; one at or above it without a hybrid
    submission is refused". Also "a hybrid submission from an unknown
    ML-DSA key makes the verifier pin the signer's list forward and retry,
    never accepting on the classical half".
- **Proposals by reference.** A Commit's hybrid submission authenticates
  the committer, not the members whose proposals it includes by reference.
  - Today the client admits only SelfRemove by reference
    (`projectGroups.ts` `processDepartures`, ~2574). The policy turns any
    SelfRemove into a removal of its sender (`policy.rs` ~318). In a PQ
    group, someone who forges a member's P-256 leaf signature could
    therefore forge that member's SelfRemove and have them removed.
  - A leaving device whose account is past its floor therefore also signs
    a hybrid **departure** statement, in every group (per signer account,
    above). It names the user, device, project, group id,
    MLS epoch and the SelfRemove's ProposalRef (RFC 9420 §5.2), and it is
    stored with the proposal.
  - A committer verifies the departure statement before it processes the
    proposal. A SelfRemove from a floored account without a valid one is
    settled as rejected, as a malformed proposal is today.
  - Every member also verifies, for each SelfRemove a Commit includes by
    reference, a departure statement bound to that ProposalRef before
    accepting the Commit. Otherwise it refuses the Commit.
  - **No other proposal type is admitted by reference in a PQ group.**
    The engine would accept Update, Add, Remove, GroupContextExtensions
    and PSK proposals by reference (`propose_update` and `propose_add`
    exist in `session.rs`, and the policy comment allows other members'
    Updates). The client filter alone passing only SelfRemove is not
    enough. The PQ group's policy refuses every other by-reference
    proposal, so those changes can appear only inline in a Commit, which
    the hybrid commit submission covers. An external Commit's ExternalInit
    and PSK proposals are inline already.
  - **Regression test:** `projectGroups.test.ts`, "a SelfRemove with a
    valid P-256 frame but no hybrid departure from a floored account is
    neither committed nor accepted".

**The shared-group transition** is a new operation.

- Today's group reset is solo-only: the Worker refuses it while anyone
  else is in the project (`E2EE_RESET_NOT_SOLO`, `e2eeDeviceRemoval.ts`
  ~839).
- Rejoin also ignores rejoin PSKs below the current `keyEpochBase`
  (`projectGroups.ts` `newestRejoinPsk`, ~2359).

The transition works as follows.

1. **Preconditions.**
   - A project moves only after **every member's account has switched**,
     or when its cut-off passes, or when its owner moves it early.
   - Each switched account publishes PQ KeyPackages, including one
     last-resort package per device, so every member device can be
     welcomed while it is offline.
   - **A complete eligible roster, before any ReInit.** A ReInit Commit
     ends the old group: RFC 9420 §11.2 sends no further messages in it.
     A member joining by the reinit Welcome must also see a new group whose
     tree has the old tree's size and whose identities are a subset of the
     old ones. mls-rs 0.56.0 refuses anything else with `NotASubgroup`
     (`group/resumption.rs`, `check_that_subgroup_is_a_subset`, ~342–363;
     RFC 9420 §12.4.2). The new group would never form, and the project
     would be frozen.
   - The owner device therefore first commits an **ordinary Commit in the
     old group**. It removes every leaf that will not carry over: leaves of
     members removed at the cut-off or by an early move, and leaves with no
     PQ KeyPackage, such as an un-upgraded or lost device of a switched
     member.
   - Only when the client holds a PQ KeyPackage for **every** remaining
     leaf does it commit the ReInit. Otherwise it commits nothing further
     and retries later.
   - Devices removed for lack of a package come back after the transition
     through the recoverable-member path (below). Removing a leaf changes no
     role: the member's identity stays in the roles extension.
   - The spike gate must show that the new group passes mls-rs's subset and
     tree-size check when the old tree has blank leaves. If that cannot be
     met, the transition creates a fresh group linked only by the
     group-transition statement, without the reinit PSK, and this record
     is amended.
   - **Regression test:** `packages/mls/src/scenarios.ts` scenario "reinit
     with a leaf lacking a PQ KeyPackage": the transition removes that leaf
     first, the ReInit's Welcome is accepted by every remaining member, and
     no ReInit is committed while a package is missing.
2. **The transition.**
   - An owner device commits a ReInit in the old group, naming:
     - the new group id;
     - the PQ suite;
     - the group-context extensions that carry the role and authority
       state.
   - It publishes a hybrid-signed **group transition** statement. The
     statement names:
     - the old group id and its final key epoch;
     - the new group id and suite;
     - the new `keyEpochBase`, which **equals the old group's final key
       epoch** F, and the new group's **first usable key epoch**, F + 1
       (see Key epochs across the transition, below);
     - the hash of the role and authority manifest carried over.
   - It creates the new group with the reinit resumption PSK and Welcomes
     every member device that has a PQ KeyPackage.
   - Before accepting the new group, members check three things: the
     statement, that **roles are identical**, and that the ReInit and the
     statement agree.
   - The old group's final project key (key epoch F) is wrapped under the
     project key of key epoch F + 1 (`archived-project-key`), so history
     stays readable through the archive chain.
   - **Key epochs across the transition.**
     - Under RFC 9420 §11.2 the committer creates the new group at MLS
       epoch 0, alone. The Welcome that carries the reinit PSK places
       members at MLS epoch 1.
     - With `keyEpochBase` = F, the first epoch the members share is key
       epoch F + 1. Key epochs therefore stay contiguous and monotonic
       (decision D10). The reset check (`latestKeyEpoch + 1 !== keyEpoch`,
       `projectGroups.ts` ~1609) and archive replay, which refuses gaps,
       hold unchanged.
     - MLS epoch 0 of a transitioned group would map to key epoch F, which
       is the old group's. Nothing is exported, wrapped or written at that
       epoch: no project key, rejoin PSK or content.
     - **First usable key epoch.** The offset arithmetic stays (key epoch =
       `keyEpochBase` + MLS epoch). The group-transition statement and the
       new generation's root in the MLS authority manifest also carry an
       authenticated `firstKeyEpoch` = F + 1. Every lookup that maps a key
       epoch to a generation uses it in place of `keyEpochBase`:
       - **History lookup** picks the newest root whose `firstKeyEpoch` is
         at or below the key epoch. Today it picks the newest root whose
         `keyEpochBase` is at or below it (`projectGroups.ts` ~3978), which
         would send a document saved at F to the new generation's refused
         epoch 0.
       - **Rejoin selection** accepts a rejoin PSK as new-generation only at
         or above `firstKeyEpoch`. Today `newestRejoinPsk` skips only PSKs
         below `keyEpochBase` (~2366), so an old PSK at F would count.
       - **Archive replay** anchors on `firstKeyEpoch` everywhere. Today
         replay starts from the root's GroupInfo at `first =
root.keyEpochBase` and counts MLS epochs from `keyEpochBase`
         (`projectGroups.ts` ~4009). A transition root's GroupInfo is the
         Welcome's, at MLS epoch 1, so replay counts from `firstKeyEpoch`.
         Otherwise a replay of F + 2 would re-supply F + 1, and the Rust
         archive refuses a record count that does not match the epochs
         after its anchor (`archive.rs` ~306).
       - **Generation endpoints** come from it too. The previous
         generation's endpoint is `following.firstKeyEpoch - 1`, which is F,
         not `following.keyEpochBase - 1`, which would be F - 1.
       - **Checkpoint bounds** use it as well. `mls-authority.ts` (~160)
         refuses a checkpoint at or past the next root's `keyEpochBase`,
         which would refuse a checkpoint at F in the old generation.
       - **Authority validation of a transition root.** The manifest
         validator accepts a transition root only when all of these hold:
         - `keyEpochBase` = F and `firstKeyEpoch` = F + 1, where F is the
           previous generation's final key epoch;
         - its GroupInfo is at MLS epoch 1 of the new group id;
         - its `previousGroupInfo` is the old group's GroupInfo at key
           epoch F;
         - it names the hash of the group-transition statement, which
           states the same values.

         For a reset root, `firstKeyEpoch` = `keyEpochBase`, and its
         GroupInfo is at MLS epoch 0. Roots stay strictly increasing by
         `firstKeyEpoch`.

       - Key epoch F therefore always resolves to the old group. A root
         without the field (every root before this amendment) has
         `firstKeyEpoch` = `keyEpochBase`, as today.
     - **Regression test:** `projectGroups.test.ts`, "a version saved at
       the old group's final key epoch F opens through the old generation
       after a transition, and a rejoin PSK at F is not taken as
       new-generation". Also "archive replay of F + 2 from a transition
       root supplies exactly one record, and the previous generation ends
       at F". Also, in `packages/crypto/src/mls-authority.test.ts`, "a
       transition root with a wrong `firstKeyEpoch`, GroupInfo epoch or
       `previousGroupInfo` is refused". Alongside them, the contiguity test
       under Required tests.
3. **Offline members** join whenever they return.
   - The old group stays **open**: its Commit log, final epoch and
     transition statement remain stored and processable. No new content
     epoch is written in it after the ReInit.
   - A returning device catches up to the ReInit, then joins through its
     pending Welcome.
   - Once one of a member's devices is in the new group, their other devices
     join through the existing same-user paths: an Add by an own device, or
     an external Commit with a rejoin PSK of the new group's generation.
   - **Recoverable members.** A member is **recoverable** whenever their
     account has **no rejoin PSK within the current rejoin window** of the
     new generation. Such a PSK has a wrap under the member's account key
     at a key epoch that meets all three of these conditions:
     - at or above `firstKeyEpoch`;
     - within `rejoin_window` epochs of the current epoch;
     - at or after the identity's revocation cutoff.

     These are the conditions the policy applies to a rejoin
     (`policy.rs` ~588).
     - This is a standing condition, not a one-time event. A device posts a
       PSK wrap when it joins (`projectGroups.ts` ~2342), but that PSK falls
       outside the window as the group moves on. If the device is lost
       later, the member can no longer rejoin by external Commit and is
       recoverable again.
     - Roster presence does not count either. An Add puts the leaf in the
       roster (`session.rs` `status`, ~1306) before the device has
       processed its Welcome.
     - Such a member cannot rejoin alone. A Welcome opens only with the
       private state of the KeyPackage it was made for, which only that
       device stored (`session.rs` `export`, ~1383).
     - Peers see whether a member is recoverable from the wrap metadata the
       server lists: purpose, user and key epoch. They never open the wraps.
       A server that lies can only cause a needless re-Welcome of a
       certified device, or withhold one. Both are availability issues,
       which the server can cause anyway.
     - The recoverable member's identity stays in the carried roles
       extension with its role, whether or not any of its leaves is live.
     - While the member is recoverable, every committer re-Welcomes the
       devices that the member's **current** signed device list certifies,
       that have a PQ KeyPackage certified late enough (below) and that are
       not already in the group with a live rejoin PSK. Any member may do
       this, under the existing rule that any member may Add a leaf for a
       listed identity with its existing role (`policy.rs`). Clients check
       recoverable members on every Commit they make and on each unlock.
     - **A stale leaf is removed, then the device is re-added, in two
       Commits.** A recovery Add must carry a leaf certified at or after
       the identity's latest leaf removal. When the same Commit removes one
       of that identity's leaves, the cutoff becomes the Commit's own new
       epoch (`policy.rs` ~421, `projected`). A KeyPackage certified at the
       current epoch E (`invitations.ts` ~1997 certifies at the group epoch
       it was given) therefore fails in a remove-and-add Commit to E + 1.
       Instead:
       1. The committer removes the stale leaf in its own Commit, reaching
          epoch E + 1. A leaf is stale when the member's current list no
          longer certifies its device, or when that device has since
          published a newer KeyPackage, the existing wiped-device case.
       2. The replacement device sees the new epoch through the recoverable
          state the Worker lists for its account. It certifies a fresh
          KeyPackage at that epoch or later, and publishes it.
       3. A committer adds that package in a later Commit. It checks the
          certification epoch against the identity's cutoff before
          committing.
       4. If that Commit loses an epoch race, the committer re-fetches. The
          package is still valid unless the winning Commit removed another
          leaf of the same identity, which raises the cutoff. In that case
          the committer waits for a newer package, and the device
          re-certifies when it sees the higher cutoff.
     - **A Worker route for recovery Welcomes.** Today the only route that
       stores a Welcome requires the project owner and an accepted
       invitation (`e2eeInvitations.ts` `prepareAdd`, ~1459). A new route
       accepts a re-Welcome Commit from any current member.
       - It stores the Welcome only for KeyPackages of a recoverable
         member's devices that member's current device list certifies.
       - It refuses an Add of any identity not already in the roles
         extension.
       - It requires the hybrid commit submission, and records nothing in
         `project_members` or the invitation tables.
       - The Commit and Welcome are conditional, **in the same D1 batch**,
         on the recipient's certified device list still being the one each
         KeyPackage was checked against. This reuses the staged-invitation
         fence (`certifiedInviteeList` and `deviceListUnchanged`,
         `e2eeInvitations.ts` ~1531). A device revoked between the check
         and the batch is therefore never welcomed.
     - Leaves of lost devices leave the group by the ordinary revocation
       path once the member revokes them.
     - **Device loss never removes a recoverable member.** The cut-off
       below applies only to members whose accounts have not switched. The
       owner can still remove anyone through the ordinary removal path.
     - **Regression tests:**
       - `test/e2ee-pq-transition.test.ts`, "a member whose joined device
         is lost after its rejoin PSK left the window becomes recoverable,
         and an editor re-Welcomes the replacement";
       - `packages/mls/src/scenarios.ts`, "stale-leaf removal then recovery
         Add, with a KeyPackage certified at the removal's epoch, including
         a lost epoch race";
       - `test/e2ee-invitations.test.ts`, "the recovery Welcome route
         refuses a batch whose recipient's device list changed after the
         KeyPackage check".

   - The old group's state is deleted only at stage (d), and only once
     every member device has joined or been removed.
4. **Members who never switch — DECIDED (owner, 2026-12-02).**
   - A shared project waits for every member's account to switch, up to
     an owner-set **cut-off**. The cut-off defaults to **90 days from when
     the project's migration starts**, and the owner can extend it.
   - Before the cut-off takes effect, the owner is told which members have
     not switched and why the project cannot move with them.
   - After the cut-off, the project moves without them. They are removed
     and are not in the new group, under the post-removal rules of
     [Identity replacement](#identity-replacement) and the MLS removal
     policy, and must be **re-invited**.
   - Until the cut-off, the old group stays fully in use.
   - The owner can also move the project before the cut-off, with the same
     notice (What the switch protects, above).
5. **Interrupted and resumed.**
   - Every step is idempotent and keyed by the transition statement.
   - A ReInit committed without a new group is finished by any owner
     device that later sees it.
   - A new group with members still missing is completed by Welcomes as
     they return.
   - Two competing transitions are resolved by the delivery service's
     epoch order, as Commits are today.

**Per-project state.**

- Until a project transitions, it shows a **"not yet post-quantum"**
  state. The state appears in the project's encryption details and in the
  project list in Settings › Encryption. It names what the project waits
  for: which members have not switched, and the cut-off date.
- **The owner can move a project early**, before the cut-off, to shorten
  that window. Members who have not switched are then removed and must be
  re-invited, exactly as at the cut-off, with the same notice beforehand.
- A solo project transitions right after its owner's switch.

**Share links — DECIDED (owner, 2026-12-02).** The owner's decision stands.
Its implementation is part of stage (c), because the re-key is tied to the
transition.

- Today a link's share key carries across epochs: it is re-wrapped under
  each epoch's project key (`shareLinks.ts` `shareKeyFor`, ~670). The old
  share key was therefore reachable through classically exposed epochs.
- The transition re-keys every live link:
  - It issues each link a **fresh share key, and therefore a new URL**,
    and retires the old one.
  - The owner is shown the replacement links to re-share.
  - Visitors to an old link see **"this link was replaced"**, from a hybrid
    signed share link tombstone with reason `replaced`, rather than a
    generic error.
  - Link names
    ([amendment of 2026-11-22](#amendment-2026-11-22-share-link-names))
    carry over.
- Comments made through the old link stay readable to members through the
  archive chain.

**Open before stage (c).**

Stage (c) does not start until the MLS spike, re-run with the PQ provider,
settles each item below. The outcome of each is recorded in this ADR.

1. **The PQ provider in WASM.** ML-KEM-768 + P-256 HPKE (`MLKEM768-P256`)
   on the RustCrypto `ml-kem` crate must run in Node, Chrome, WebKit and
   Safari/WKWebView, with the full rejoin scenario set.
2. **ReInit with a sparse old tree.** mls-rs's `NotASubgroup` check
   compares tree size as well as identities. The spike must show that a
   reinit Welcome is accepted after the pre-ReInit removal Commit leaves
   blank leaves. Otherwise it records the choice of the fresh-group
   fallback, which has no reinit PSK, and the transition steps that
   fallback changes.
3. **The private-use suite through ReInit and KeyPackages**, including
   last-resort KeyPackages on that suite and their reuse limits.
4. **Message sizes.** Welcomes, Commits and KeyPackages with ML-KEM keys
   and ciphertexts must fit the Worker's limits (`MAX_WELCOME_BYTES`,
   `MAX_MLS_MESSAGE_BYTES`) at the member cap, or the limits change in a
   reviewed step.
5. **The tightened PQ policy**: no by-reference proposal except SelfRemove
   with a departure, stale-leaf removal then recovery Add, and the
   `firstKeyEpoch` lookups. Each must pass the existing scenario suite
   unchanged for classical groups.
6. **The `mls-rs` bump** from 0.56.0 to the pinned target, as its own
   reviewed change, re-running the spike harness.

**Spike outcomes (2026-12-03).** The spike ran on the `spike/pq-mls`
branch, which is never merged
([`spikes/mls/mls-rs-pq/` at 955aaf5](https://github.com/esaueng/OpenZCAD/tree/955aaf5fc11320ba2158975b22548ca686ec7195/spikes/mls/mls-rs-pq);
raw JSON in [`spikes/mls/results/stage-c/`](https://github.com/esaueng/OpenZCAD/tree/955aaf5fc11320ba2158975b22548ca686ec7195/spikes/mls/results/stage-c)).
It is a fork of the PR #748 harness. It changes no production crate,
committed WASM package, Worker route, migration or flag.

- **The provider.** `src/pq.rs` wraps `mls-rs-crypto-rustcrypto` 0.22.1.
  On a private-use suite **0xF002** (0x0002 otherwise) it replaces the HPKE
  KEM with `MLKEM768-P256` (draft-ietf-hpke-pq, KEM 0x0050) from rust-hpke
  `hpke` 0.15.2, which is built on RustCrypto `ml-kem` 0.3.4 and `p256`
  0.14. Suite 0x0002 is served unchanged by the same provider.
  - It overrides `kem_derive` with the draft's DeriveKeyPair, because
    `mls-rs-crypto-hpke`'s generic derive runs the DHKEM `dkp_prk` step
    first and produces different keys.
  - Sizes: public key 1249 bytes, encapsulation 1153 bytes (classical:
    65), private key a 32-byte seed.
  - **New dependencies** (unaudited, pure Rust): `hpke` 0.15.2, `ml-kem`
    0.3.4, `p256` 0.14. With mls-rs 0.56.0 the build carries two `p256`
    versions (0.13 and 0.14); with 0.58.0 it carries one.
- **Hosts.** Node 24, Playwright Chromium (HeadlessChrome 156) and
  Playwright WebKit, one worker each, ran the same case matrix
  (`suite.mjs`) against three builds: mls-rs 0.56.0 as released, 0.56.0
  with a one-line patch to its ReInit check, and 0.58.0. Every case met its expectation: Node 30 of 30 cases on 0.56.0 and on 0.58.0 and 23 of 23 on the patched build; Chromium and WebKit 27 of 27 on 0.56.0 and on 0.58.0. Sizes agree across hosts to within about 30 bytes.
  Safari and WKWebView did not run (see item 1).

| Item                                                | Verdict                        | Outcome                                                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The PQ provider in WASM                          | **Partly settled**             | Passes in Node, Chromium and WebKit, including the full PR #748 main and rejoin scenarios on 0xF002 and provider conformance. Safari and WKWebView remain.                                          |
| 2. ReInit with a sparse old tree                    | **Settled: fails as released** | mls-rs refuses the new group with `NotASubgroup` whenever a blank leaf lies left of the rightmost member. A one-line upstream fix, or the fresh-group fallback, works. An owner decision is needed. |
| 3. Private-use suite through ReInit and KeyPackages | **Settled**                    | ReInit to 0xF002 works, and an offline device joins by its last-resort KeyPackage. Last-resort packages have no library reuse limit, so the Worker must set one.                                    |
| 4. Message sizes                                    | **Settled: limits exceeded**   | At the 50-member cap a one-joiner Welcome and the transition Welcome exceed `MAX_WELCOME_BYTES`. The leaf certification dominates. A reviewed change is needed.                                     |
| 5. The tightened PQ policy                          | **Partly settled**             | The MLS-rules part passes, and the unchanged classical scenarios still pass with it on. The `firstKeyEpoch` lookups are application code the spike does not reach.                                  |
| 6. The mls-rs bump                                  | **Settled: clean**             | The production crate builds against 0.58.0 with no source change and passes its tests. The bump PR was not opened.                                                                                  |

1. **The PQ provider in WASM — partly settled.**
   - Conformance (`run_conformance`):
     - `kem_derive` matches rust-hpke's DeriveKeyPair.
     - Provider seal / rust-hpke open, the reverse, and the HPKE exporter
       (the external-init path) all agree.
     - Changing either half of an encapsulation (ML-KEM ciphertext or
       P-256 share) fails the open.
     - `kem_public_key_validate` refuses a P-256-only key, a truncated key
       and an off-curve P-256 half.
   - The PR #748 main scenario (Welcome joins, path commits, Update by
     reference, policy refusals, conflicting commits, persistence and
     reload, external-commit rejoin, Remove, SelfRemove) and the eight-step
     rejoin scenario pass on 0x0002 and 0xF002, with the tightened policy
     off and on.
   - **Blocked:** Safari and WKWebView need macOS, which this run did not
     have, and the `apple-silicon` workflow is not dispatched for a spike.
     **What settles it:** on a Mac, serve `spikes/mls/`, open
     `/mls-rs-pq/web/?auto=1` in Safari and load the same page in the
     desktop shell (spike README). Playwright WebKit shares WebKit's
     engine but not Safari's WASM or crypto build, so it does not stand in.
2. **ReInit with a sparse old tree — settled: refused as released.**
   - mls-rs's `check_that_subgroup_is_a_subset`
     (`group/resumption.rs`, unchanged in 0.58.0) compares
     `public_tree.len()`, the node count after trailing blank leaves are
     trimmed, not the member count. The new group packs members from leaf
     0, so its tree is shorter whenever the old tree has a blank leaf
     left of its rightmost member.
   - Results (`reinit-*`, ReInit from 0x0002 to 0xF002, one device
     offline):

     | Old tree                                                | Released 0.56.0 and 0.58.0     | Patched        |
     | ------------------------------------------------------- | ------------------------------ | -------------- |
     | 4 leaves, no blank                                      | joins                          | joins          |
     | 5 leaves, rightmost removed                             | joins (trailing blank trimmed) | joins          |
     | 5 or 6 leaves, a middle leaf removed                    | `NotASubgroup`                 | joins          |
     | 9 leaves, three removed                                 | `NotASubgroup`                 | joins          |
     | 6 leaves, a middle and the rightmost removed            | `NotASubgroup`                 | joins          |
     | a remaining leaf without a KeyPackage (dense or sparse) | `NotASubgroup`                 | `NotASubgroup` |

   - What matters is the tree at the ReInit: a blank leaf that lies left
     of a surviving leaf, left by a removal that no later Add has refilled
     (mls-rs fills the leftmost blank leaf on Add). Blanks at the right end
     are trimmed and do no harm. The transition's own pre-ReInit removal Commit
     creates such blanks whenever a removed leaf has a surviving leaf to
     its right, so as released the ReInit path fails for most real
     projects.
   - **The patch** (upstream [awslabs/mls-rs#424](https://github.com/awslabs/mls-rs/pull/424),
     carried in `packages/mls/crate/vendor/mls-rs`) compares member counts
     (`members_iter().count()`) instead. RFC 9420 requires the old members
     to be in the new group; it does not require the same tree width. With
     it, every sparse layout reaches epoch 1 with all members agreeing, the
     offline device joins by its last-resort package, and an omitted
     member is still refused. It needs an upstream mls-rs fix and release,
     or a vendored patch.
   - **The fresh-group fallback works** (`fresh-*`). After the ReInit
     Commit, the owner creates a new 0xF002 group with
     `create_group_with_id` and adds every member's KeyPackage. Each member
     checks the Welcome against the ReInit it processed (group id, suite,
     extensions), epoch 1, and that the roster's identities equal the old
     group's. Both sparse layouts joined. With one package left out, every
     member refused the group.
   - **What the fallback changes in the transition**, if chosen:
     - There is no reinit resumption PSK, so the new group's key schedule
       is not cryptographically bound to the old group's final epoch. That
       departs from RFC 9420 §11.2. The binding moves to the hybrid-signed
       group-transition statement: it must also name the old group's final
       epoch authenticator and the hash of the new group's epoch-1
       GroupInfo.
     - The member-side check (old roster = new roster, same suite and
       extensions as the ReInit) moves from mls-rs into application code.
       It needs its own regression tests.
     - The owner sends one ordinary Add Commit with every member in it
       (317 KB at 50 leaves, table below), so the batch size limit
       (`MAX_ADDED_DEVICES` = 16) does not apply to it as written.
     - Members still land at MLS epoch 1, so `keyEpochBase` = F and
       `firstKeyEpoch` = F + 1 hold unchanged.
     - The "ReInit roster" required test changes to "fresh group roster".
   - **Owner decision needed:** the upstream fix (or a reviewed vendored
     patch) and keep the reinit PSK, or the fresh-group fallback.
3. **The private-use suite through ReInit and KeyPackages — settled.**
   - ReInit from 0x0002 to 0xF002 works where item 2 allows it. Members
     use `Group::get_reinit_client`, and the offline device processes the
     ReInit later and joins by its last-resort package.
   - `ReinitClient::generate_key_package` cannot set the last-resort
     extension (it passes default extensions). A client built for 0xF002
     over the same KeyPackage store can, and its packages work for the
     reinit Welcome.
   - A PQ KeyPackage is 6,152–6,222 bytes (classical 474–545), under
     `MAX_KEY_PACKAGE_BYTES` (16 KiB).
   - An ordinary PQ package is single use only after the joined group is
     written to storage: mls-rs defers deleting its private key until
     then, so a second Welcome before that write also joins.
   - A **last-resort package is reusable with no library limit**: one
     package joined two groups. Reuse limits are therefore the Worker's:
     it must serve the last-resort package only when no ordinary one is
     left, and cap how often it is served.
   - A PQ group refuses a classical KeyPackage (`CipherSuiteMismatch`).
4. **Message sizes — settled: the limits are exceeded.** Measured in Node
   (`sizes-*`) and repeated in Chromium and WebKit at 50 leaves. The
   one-joiner rows add one device to a full group (the 51st or 101st
   leaf), and the Remove, GroupInfo and external-Commit rows follow that
   Remove. Leaves
   have 36-byte user and device ids and a leaf certification of the real
   size: 73 bytes (version 2) on 0x0002 and 3,382 bytes (version 3 with
   ML-DSA-65) on 0xF002. Welcomes and GroupInfo carry the ratchet tree, as
   production does. 50 leaves is the member cap (`PROJECT_MEMBER_CAP`)
   with one device per member; 100 leaves is two devices each. Bytes;
   **bold** exceeds the 256 KiB (262,144-byte) Worker limit.

   | Message                              | Classical, 50 |  PQ, 16 |      PQ, 50 | PQ, 50, v2 cert | PQ, 50, no tree | Classical, 100 |     PQ, 100 |
   | ------------------------------------ | ------------: | ------: | ----------: | --------------: | --------------: | -------------: | ----------: |
   | KeyPackage                           |           543 |   6,222 |       6,220 |           2,913 |           6,221 |            545 |       6,222 |
   | Path Commit (steady state)           |         2,914 |  19,757 |      30,549 |          27,238 |          30,547 |          5,071 |      53,471 |
   | Add Commit, one joiner               |         5,171 |  26,026 |      56,178 |          49,562 |          56,180 |          8,953 |      95,962 |
   | Remove Commit                        |         6,493 |  18,558 |      69,230 |          65,923 |          69,231 |         12,129 |     128,277 |
   | External Commit (rejoin)             |         6,526 |  19,681 |      70,353 |          67,046 |          70,353 |         12,164 |     129,401 |
   | Welcome, one joiner                  |        24,064 |  97,095 | **264,966** |          96,193 |           3,889 |         46,480 | **514,377** |
   | Add Commit, all members (transition) |        27,636 | 103,420 | **317,408** |         151,950 |     **317,398** |         54,874 | **629,646** |
   | Welcome, all members (transition)    |        32,232 | 103,559 | **317,310** |         151,854 |          65,043 |         63,850 | **629,144** |
   | GroupInfo with external key          |        23,422 |  90,874 |     258,741 |          93,278 |         258,727 |         45,839 | **508,155** |
   | Ratchet tree alone                   |        20,749 |  88,582 |     254,886 |          89,422 |         254,873 |         40,867 |     502,000 |
   - `PQ, 50, v2 cert` keeps the 73-byte certification on 0xF002, and
     `PQ, 50, no tree` drops the ratchet-tree extension from Welcomes and
     sends the tree out of band (GroupInfo still carries it). Together they
     decompose the cost: at 50 leaves the version 3 certification is about
     65% of the GroupInfo and the Welcome, and the ML-KEM keys most of the
     rest.
   - Commits and KeyPackages fit at both sizes. At the member cap the
     transition Welcome and the all-member Add Commit do not fit, the
     Welcome for one more device (the 51st leaf) does not fit, and
     GroupInfo is within 1.3% of the limit. The exact leaf count at which
     a one-joiner Welcome crosses 256 KiB was not measured; it lies
     between 17 and 51 leaves.
   - **Options for the amendment** (a reviewed step either way):
     - **raise the limits.** At 100 leaves a GroupInfo is 508,155 bytes
       (677,540 base64url characters), and these limits bind:
       - `MAX_WELCOME_BYTES` and `MAX_MLS_MESSAGE_BYTES`, 256 KiB (about
         1 MiB covers 100 leaves);
       - the D1 `CHECK` constraints that mirror them, 349,526 characters,
         on the stored GroupInfo, initial GroupInfo and Commit columns
         (migration `0032_e2ee_project_groups.sql`) and on the Welcome
         column (`0038_e2ee_invitations.sql`). Changing them is a schema
         migration (a table rebuild in D1);
       - the MLS authority record, which holds several GroupInfos at once
         (each root's, a reset root's `previousGroupInfo`, the
         checkpoint's and `latestGroupInfo`): the decoder's per-field
         limit, 256 KiB by default (`mls-authority.ts` `binary`, ~78,
         applied at ~145 and ~352); the record cap
         `MAX_MLS_AUTHORITY_BYTES`, 768 KiB (~26); and the D1 `record`
         column's `CHECK`, 1,048,576 characters
         (`0044_e2ee_project_authority.sql`);
       - the Worker's request-body limit `MAX_BODY_CHARS`, 2,400,000
         characters (`e2eeProjects.ts` ~88). An authority request reaches
         it with two 100-leaf GroupInfos, because the signed manifest is
         base64url-encoded again inside the record (`projectAuthority.ts`
         ~72, ~635).
         A Commit submission (`projectGroups.ts` ~2007) carries the
         Commit, the Welcome, the GroupInfo and the encrypted epoch
         archive together: about 2.36 million characters before the
         archive for an all-member Commit at 100 leaves (the transition,
         or the fresh-group fallback);
       - the epoch archive (`session.rs` `epoch_record`, ~1290), which
         holds the Commit and the ratchet tree, with plaintext capped at
         1 MiB (`header.ts` `key-archive`, ~94). An all-member Commit at
         100 leaves exceeds it together with the tree.

       **These are the limits found so far, not a complete audit.** The
       amendment audits every size limit on the Commit, Welcome,
       GroupInfo, archive and authority paths. The spike recommends
       storing the authority record's GroupInfos by hash outside it,
       reducing the sizes first (the next two options), and raising
       limits only for what remains;

     - send the ratchet tree out of band, as an encrypted blob the Welcome
       names by hash, dropping the ratchet-tree extension;
     - carry the ML-DSA-65 certification outside the leaf credential, for
       example by hash in the credential and the bytes in the device list.

5. **The tightened PQ policy — partly settled.** The spike's MLS rules
   apply only to 0xF002 groups (`policy-pq`, `policy-classical`):
   - an Update or Add by reference is refused, and the same Add inline is
     accepted;
   - a SelfRemove without a verified departure is refused, both by an
     honest committer and by members receiving a Commit with it;
   - removing a stale leaf and adding its replacement in one Commit is
     refused; a replacement certified before the leaf-removal cutoff is
     refused; after a lost epoch race the re-certified package is added
     in a later Commit;
   - the same code accepts each of these in a 0x0002 group, and the PR #748
     main and rejoin scenarios pass unchanged on 0x0002 with the rules on.
   - **Not reached:** the `firstKeyEpoch` lookups (history lookup, rejoin
     selection, archive replay, generation endpoints, checkpoint bounds)
     are TypeScript and Worker code (`projectGroups.ts`,
     `mls-authority.ts`) that the spike does not exercise. They are
     settled by the "First usable key epoch" required tests in stage (c)
     itself.
   - Production `policy.rs` refuses a ReInit proposal today ("other =>
     proposal-forbidden"); stage (c) must allow it from the owner only.
6. **The mls-rs bump — settled: clean, not opened.**
   - Target: mls-rs 0.58.0 with `mls-rs-crypto-rustcrypto` 0.24.0. It also
     needs `mls-rs-codec` 0.7.1, because 0.58.0 uses
     `mls_decode_exhaustive`, which 0.7.0 lacks.
   - The production crate's unchanged `src/` (`spikes/mls/bump-0.58/`)
     builds with no warnings and passes its 19 Rust tests. A WASM build of
     it passes the production TypeScript suite
     (`packages/mls/src`, 148 of 149; the one failure is `pkg.test.ts`'s
     hash of the committed package, as expected).
   - The spike's own matrix passes on 0.58.0 in every host it ran in. Its
     WASM is 1,805,089 bytes, against 1,929,260 for 0.56.0.
   - 0.58.0 keeps the ReInit check of item 2 and still has no PQ suite in
     the RustCrypto provider, so the bump changes neither outcome.
   - The bump is its own reviewed change; this spike did not open it.

**Recommendation (spike, not a decision).**

- Keep the proposed library choice: mls-rs, bumped to 0.58.0, with the
  rust-hpke-based provider. The OpenMLS fallback is not triggered. The
  only library gap found is the ReInit width check, which is a one-line
  upstream fix with a demonstrated patch.
- Stage (c) is **not yet ready for its amendment review**. Before it is,
  the owner decides:
  - the ReInit route (item 2);
  - the size approach (item 4);
  - and someone runs Safari and WKWebView on a Mac (item 1).
- The amendment then folds in the proposed resolutions below, and open
  issues 4 and 5, which the spike does not address.

**Stage (c) decisions — DECIDED (owner, 2026-12-03).** These settle the
questions the spike left to the owner. They are inputs to the follow-up
amendment, which the owner accepted on 2026-12-03.

- **Library.** Stay on mls-rs, bumped to 0.58.0, with the rust-hpke-based
  `MLKEM768-P256` provider on private-use suite 0xF002. `hpke` 0.15.2,
  `ml-kem` 0.3.4 and `p256` 0.14 are accepted as new, unaudited
  dependencies. The amendment flags them as such.
- **ReInit route: carry the member-count patch.** mls-rs is patched with
  the one-line `NotASubgroup` member-count fix
  (upstream awslabs/mls-rs#424; see `packages/mls/crate/vendor/README.md`).
  A local `[patch.crates-io]` entry selects
  the checksum-verified 0.58.0 release with the fix applied. The patch is
  dropped in the reviewed bump to a release that includes the fix. The
  transition keeps the reinit PSK. The fresh-group fallback is not used.
- **Sizes: shrink both ways.** PQ leaves keep the version 2 leaf
  certification (73 bytes), and the ratchet tree travels outside the
  Welcome. At 50 leaves the version 2 certification alone brings every
  measured message under the 256 KiB limits (the `PQ, 50, v2 cert`
  column). At 100 leaves the one-time all-member transition Commit
  still exceeds them: its 99 KeyPackages alone are about 288 KB at
  2,913 bytes each (an estimate from the measured rows, not a 100-leaf
  run of that combination). The amendment decides whether those
  messages get a higher limit or are split across several messages.
- **Safari and WKWebView** remain the owner's call. The `apple-silicon`
  workflow is not dispatched for them.

**Open issues from the third review round (2026-12-02).** These are
unresolved in the text above, and the follow-up amendment must resolve each
one:

1. **SelfRemove has no floor ordering.** The per-signer Commit floor
   cannot order a SelfRemove. A SelfRemove names its epoch E and does not
   advance it, so a departure needs its own authenticated order and a
   Worker fence (`e2eeProposals.ts` ~328).
2. **Recovery eligibility is incomplete.** It ignores other reasons a
   rejoin PSK is unusable: a role change after the PSK, and the
   device's leaf-removal cutoff (`policy.rs` ~610).
3. **The epoch-1 transition root needs its own replay admission.** Today
   replay admits an anchor through the checkpoint signer-revocation rule
   (`archive.rs` ~180/~279); the transition root needs an admission
   independent of it.
4. **The floor-positions fence has gaps.** It misses a membership change to
   a project that is not listed, and it sets no boundary for projects the
   account joins after the floor (`e2eeInvitations.ts` ~1641).
5. **Two-Commit recovery is underspecified.** It needs an explicit rule that
   lets an editor remove another member's stale leaf. When the cutoff
   advances, it needs a fresh leaf, not only a fresh KeyPackage
   (`policy.rs` ~319, `projectSessions.ts` ~874).

**Proposed resolutions for open issues 1–3 (spike, 2026-12-03).** These
were the spike's proposals for the follow-up amendment. The amendment's
reviewed resolutions of all five issues (Resolutions of the third-round
open issues, in the amendment) supersede them.

1. **SelfRemove floor ordering (proposal).**
   - The account's floor-positions statement also lists, per project, the
     hashes of that account's **pending classical SelfRemove proposals**:
     those stored but not yet committed. That includes projects the account
     has left but whose departure no Commit has included, since decision
     M4 deletes the `project_members` row at once.
   - The Worker appends the floor only while those rows are exactly the
     pending SelfRemove rows it holds for the account (a fence over the
     listed hashes, in the same statement as the append). After the append
     it refuses any new classical SelfRemove from that account
     (`e2eeProposals.ts` ~328).
   - Members, including a device catching up after the floor was
     published, judge a classical SelfRemove from a floored account by the
     key epoch of the Commit that includes it: E + 1, where E is the key
     epoch the SelfRemove names (the group's `keyEpochBase` plus the MLS
     epoch in its framing, as `e2eeProposals.ts` ~328 stores it). That is the epoch its departure takes
     effect in, and it is compared with the project's floor key epoch L,
     the first key epoch at which the account is floored. A floor
     published while the project is at L − 1 therefore catches a
     SelfRemove sent after publication, which still names L − 1:
     - E + 1 below L: a pre-floor departure, verified classically as
       today. This covers departures already committed before the floor
       was signed, which are therefore not listed;
     - E + 1 at or past L: accepted only if its hash is listed in the floor
       statement. Any other departure there needs a hybrid departure
       statement. The Worker fence above guarantees that every classical
       SelfRemove still pending at the append is listed, and none is
       stored after it. One committed just before the append is settled,
       correctly unlisted, and takes effect below L.
   - A project the account has left, whose departure was already committed,
     needs no entry: the account has no leaf there, so no later SelfRemove
     from it can exist.
   - A SelfRemove then has an authenticated order without advancing the
     epoch: before the floor by its epoch or by its listing, refused after
     it otherwise.
2. **Recovery eligibility (proposal).**
   - A member is **recoverable** exactly when no pair of (certified,
     unrevoked device; rejoin-PSK wrap held for it) passes the
     external-commit predicate that `policy.rs` applies today
     (`check_external_commit`, ~465–637):
     - the PSK is inside the retention window;
     - it is at or after the user's newest revocation cutoff;
     - it is at or after the member's role `since`;
     - it is at or after the device's leaf-removal cutoff, per device and
       key (the predicate refuses only an epoch below a cutoff);
     - it is at or above the generation's `firstKeyEpoch`;
     - the last-leaf exception, as written.
   - The WASM module exports that predicate as one function, and both the
     rejoin path and the recovery check call it. Recovery eligibility can
     then never disagree with what members would refuse, including a role
     change after the PSK and the leaf-removal cutoff.
3. **Epoch-1 transition root admission (proposal).**
   - Replay (`archive.rs` `replay_authority`) gets a third anchor kind
     beside the epoch-0 owner GroupInfo and the owner-signed checkpoint:
     the **transition root**.
   - It is admitted by the authority manifest's hybrid-signed root entry,
     which names the epoch-1 GroupInfo's hash and the group-transition
     statement's hash, and by the statement itself.
   - Its signer must have been certified **at the transition's key epoch**
     F + 1, not at replay time. The checkpoint signer-revocation rule
     (~180, ~279) does not apply to it, so a later revocation of the owner
     device does not strand the new generation's history.
   - Removals carried across the transition (the old group's leaf-removal
     cutoffs) come from a blob the statement names by hash, because a
     `ReinitClient` cannot set GroupInfo extensions in mls-rs. In the
     fresh-group fallback the owner could set them, but the same blob keeps
     both routes alike.
   - The replay `ExternalClient` must be built with a provider that serves
     0xF002 as well as 0x0002. Today it serves only the classical suite.
   - **Carried state is rebased.** The roles extension carried into the
     new group holds role `since` values in old MLS epochs, and replay's
     `check_roster` (`archive.rs` ~85) refuses a root whose `since` is past
     its own epoch: a role changed at old epoch 20 would fail at the new
     group's epoch 1. The transition writes carried `since` values and
     cutoffs as key epochs or rebases them onto the new group's MLS epochs,
     and the member-side "roles are identical" check compares them after
     that conversion.
   - **The same admission in TypeScript.** Manifest verification
     (`projectAuthority.ts` ~499) refuses roots not signed by an unrevoked
     owner device before Rust replay runs. A device that first sees the
     manifest after the transition signer was revoked would be refused
     there. Manifest verification needs the same historical rule: certified
     at the transition's key epoch, not now.

**Required tests (stage c).** These carry over to the follow-up
amendment, which adds more:

- An **offline member** across a project transition: it returns after
  several epochs, processes the ReInit and joins by its Welcome, with
  roles unchanged.
- A **never-returning account**: its own data is untouched, its shared
  projects reach the cut-off, the owner is notified, and the member is
  removed and can be re-invited.
- A **recoverable member who loses their device**, either before joining or
  after their rejoin PSK left the window
  (`test/e2ee-pq-transition.test.ts`):
  - an editor removes the stale leaf in one Commit, then re-Welcomes the
    replacement, which is certified at the removal's epoch, in a later
    Commit through the recovery Welcome route;
  - that route refuses a batch whose recipient list changed;
  - the member is never removed for the loss.
- **ReInit roster** (`packages/mls/src/scenarios.ts`): no ReInit is
  committed while a remaining leaf lacks a PQ KeyPackage. Leaves without
  one are removed by an earlier ordinary Commit, and the reinit Welcome is
  then accepted, including from an old tree with blank leaves.
- **First usable key epoch** (`projectGroups.test.ts`,
  `mls-authority.test.ts`):
  - a version at the old group's final key epoch F resolves to the old
    generation;
  - a rejoin PSK at F is not taken as new-generation;
  - replay and generation endpoints count from `firstKeyEpoch`;
  - malformed transition roots are refused.
- **Floored committer in a classical group** (`projectGroups.test.ts`):
  - a Commit or SelfRemove from an account past its floor key epoch for
    that project, without a valid hybrid submission or departure, is
    refused in a group that is still classical;
  - one below the floor key epoch verifies classically even for a member
    whose pin shows the floor;
  - an unknown ML-DSA key makes the verifier pin forward and retry.
- **Key-epoch contiguity** across a transition: the old group's final key
  epoch F is followed by exactly F + 1 at the new group's MLS epoch 1, with
  no gap or duplicate. Archive replay and the reset check pass across the
  transition, and anything at MLS epoch 0 is refused.
- **Forged departure**: a SelfRemove with a valid P-256 framing signature
  but no valid hybrid departure statement is not included by a committer,
  and a Commit that includes it is refused by members. An Update, Add or
  Remove by reference in a PQ group is refused.
- **Project scope**: a switched account's shared project shows "not yet
  post-quantum" until it transitions, and an early transition by the owner
  removes members who have not switched, after notice.
- An **interrupted and resumed** transition at each step: browser killed,
  network lost, two devices racing.

### Review

This changes keys, formats, the Worker's validators and a cryptographic
dependency.

- The stage (b) rollout gate stays closed until the Phase 8 outside
  reviewer has reviewed this amendment and the stage (b) implementation.
- Stage (a) is reviewed in PR #2583. The pinned `@noble/post-quantum`
  0.7.1 is in the outside review's scope.
- Each stage (b) implementation PR gets its own independent review, and
  the exact pinned `ml-dsa` and desktop `ml-kem` versions join the outside
  review's scope.
- Stage (c) is covered by its own follow-up amendment
  ([Amendment 2026-12-03: post-quantum MLS](#amendment-2026-12-03-post-quantum-mls)),
  which had its own independent review. Its Review section lists what it
  adds to the outside review's scope.

## Amendment 2026-12-03: post-quantum MLS

This is the follow-up amendment that
[Stage (c): post-quantum MLS](#stage-c-post-quantum-mls)
requires before any stage (c) implementation. It turns that working design
into a specification. It uses the stage (c) spike (Spike outcomes, in that
section) and the owner's decisions of 2026-12-03 (Stage (c) decisions, in
that section). Where this amendment and the working design differ, this
amendment governs.

### Status

- **ACCEPTED (owner, 2026-12-03)**, after its independent review (PR
  #2610). This approves the design below and the implementation order under
  Delivery. Until stage (c) ships, project content and MLS membership
  changes stay classical for every account.
- Each implementation PR still gets its own independent review, and every
  migration still needs its own authorization.
- **Safari and WKWebView remain open as a release gate.** The provider has
  run in Node, Chromium and WebKit, not in Safari or the desktop shell.
  Stage (c) does not ship until it has. When that run happens is the
  owner's call. The `apple-silicon` workflow is not dispatched for it
  unasked.
- **The account-erasure replay rule** is defined in the implementation
  step that adds superseded-leaf evidence (Delivery step 7). Erasure
  already breaks replay past an erased account's leaves, and this
  amendment does not change that (Resolutions of the third-round open
  issues, item 5, below).

### Library, patch and dependencies

- **mls-rs 0.58.0** with `mls-rs-crypto-rustcrypto` 0.24.0 and
  `mls-rs-codec` 0.7.1, all pinned exactly (`=`). The spike built the
  production crate against them with no source change. The bump lands
  first, on its own, for the classical suite only.
- **The ReInit member-count patch** — DECIDED (owner, 2026-12-03).
  - mls-rs refuses a ReInit whose old tree has an interior blank leaf
    (`NotASubgroup`, Spike outcomes item 2). The fix compares member
    counts instead of node-vector lengths.
  - It is offered upstream as
    [awslabs/mls-rs#424](https://github.com/awslabs/mls-rs/pull/424), with
    a regression test that fails without it.
  - Until a release contains it, `packages/mls/crate/Cargo.toml` uses a
    local `[patch.crates-io]` entry pointing to `packages/mls/crate/vendor/mls-rs`.
    It contains the checksum-verified crates.io 0.58.0 source with the
    #424 patch applied. The [vendoring notes](../../packages/mls/crate/vendor/README.md)
    record the checksum, licenses, and bump procedure.
  - A crate test in `packages/mls/crate` runs a ReInit from an old tree
    with an interior blank leaf. It fails if a later bump drops the patch
    before upstream has the fix.
  - The patch is removed in the bump to the first mls-rs release that
    contains the fix. Each bump to a release that still needs the fix
    re-vendors the new source, reapplies the patch, and reruns the test.
- **The PQ provider**: the spike's `pq.rs`, moved into
  `packages/mls/crate`.
  - It wraps `mls-rs-crypto-rustcrypto` and serves the private-use suite
    **0xF002**: suite 0x0002 (AES-128-GCM, SHA-256, ECDSA P-256 framing)
    with `MLKEM768-P256` (draft-ietf-hpke-pq, KEM 0x0050) as the HPKE KEM.
  - It overrides `kem_derive` with the draft's DeriveKeyPair.
  - Its tests are the spike's conformance cases (DeriveKeyPair, seal and
    open both ways against rust-hpke, the exporter, tampering with either
    KEM half, key validation) and rust-hpke's draft test vectors.
- **New dependencies** — accepted by the owner, 2026-12-03, and flagged
  here as **unaudited**: `hpke` 0.15.2 (rust-hpke), `ml-kem` 0.3.4 and
  `p256` 0.14, pure Rust, pinned exactly.
  - They join the outside review's scope, along with the vendored mls-rs
    release and its applied patch.
  - With mls-rs 0.58.0 the build carries one `p256` version.
  - KEM 0x0050 follows a draft. If the final RFC changes the combiner or
    its encoding, the new form gets a new private-use suite and projects
    move to it by a later ReInit. The same path moves 0xF002 to an assigned
    code point once IANA assigns one.

### Leaf authentication with the version 2 certification

The owner chose the 73-byte version 2 leaf certification for PQ leaves. In
the working design, ML-DSA-65 authenticated each leaf inside its
credential (version 3). That signature now moves out of the credential.

- **In the leaf**: the version 2 certification, unchanged in form
  (`mls/certify.ts`). Its payload already names the cipher suite, so a
  certification for 0xF002 cannot stand in for one on 0x0002.
- **Beside the leaf: a PQ leaf attestation.** It is
  `u8 1 | 3309-byte ML-DSA-65`, signed by the device's ML-DSA-65 key that
  its account's version 4 device list certifies by hash. It signs
  `label("openzcad mls leaf attestation v1") ‖ payload ‖ H(KeyPackage)`,
  where the payload is the version 2 certification's payload and
  `H(KeyPackage)` is the KeyPackage's reference (RFC 9420 §5.2). The FIPS
  204 context string is `OpenZCAD E2EE hybrid`, as for other hybrid
  signatures.
  - **It covers the whole KeyPackage**, so also its HPKE `init_key` and its
    leaf's encryption key, not only the leaf's signature key. A server that
    keeps a genuine attestation and swaps either HPKE key changes the
    reference and fails the check. Without this, the committer would
    encrypt the Welcome to keys the server chose.
  - The committer verifies the attestation against the exact KeyPackage
    before it builds an Add or a Welcome, and members verify it for every
    Add in a Commit.
  - Leaves that do not come from a KeyPackage need no attestation: an
    external Commit's leaf and a path leaf are covered by the hybrid commit
    submission of the device that made them, which signs the whole Commit.
  - It is uploaded with the KeyPackage or leaf it attests. It is stored in
    a new nullable `attestation` column of `e2ee_key_packages` and
    `e2ee_project_leaves`, and copied with the certification when a
    KeyPackage becomes a leaf.
  - **When it is required.** Every Add in a 0xF002 group needs one. In a
    classical group, an Add of a floored account's KeyPackage needs one
    when the Commit that adds it is at or past that account's floor key
    epoch for the project, or when the floor positions statement does not
    list the project (open issue 4, below). The test uses the key epoch of
    the Commit that introduces the leaf, which every member sees. It never
    uses the certification's `certifiedEpoch`, which a forger of the
    device's P-256 key could set below the floor.
  - A member processing a Commit refuses it if one of its Adds lacks a
    required valid attestation. It re-fetches the registry once before
    refusing.
- **Why this keeps the protection.** A quantum forger of a device's P-256
  key can forge a version 2 certification, but not the ML-DSA
  attestation. A KeyPackage the server substitutes, or a leaf it forges,
  is therefore refused by the committer and by every member. This is the
  protection version 3 gave, without 3,309 bytes in every leaf of every
  Welcome, GroupInfo and tree.
- **Size.** Attestations travel with the leaf registry, which members
  already fetch: about 3.3 KB per leaf, about 420 KB for 128 leaves,
  fetched in pages. MLS messages carry none of it.

### The ratchet tree outside the Welcome

The owner chose to send the ratchet tree outside the Welcome. In 0xF002
groups:

- Commits are built without the ratchet-tree extension, for Welcomes and
  for the GroupInfo posted with each Commit. Classical groups keep it
  until they transition.
- The committer posts the exported ratchet tree with the Commit. The
  Worker stores it content-addressed (`e2ee_mls_trees`: project, tree
  hash, tree), and each Welcome row and the group's GroupInfo name the
  tree they need by hash. A tree is kept while any Welcome or the current
  GroupInfo names it.
- A joiner passes the tree to `join_group`, and an external joiner to
  `with_tree_data`. mls-rs checks it against the tree hash in the
  GroupInfo, so a substituted tree fails the join.
- **No new disclosure.** The GroupInfo the Worker stores today already
  carries the ratchet tree (`session.rs` ~843), so the server learns
  nothing new.
- The tree gets its own limit, `MAX_RATCHET_TREE_BYTES` = 512 KiB, with a
  matching D1 `CHECK`.

### Transition message sizes

Measured on the spike (`node-mls-rs-pq-sizes.json`, spike branch at
66b307c) with the owner's size approach: version 2 certifications and the
tree outside the Welcome and GroupInfo. 36-byte ids. Bytes. **Bold**
exceeds 262,144.

| Message                              | 50 leaves |  100 leaves |
| ------------------------------------ | --------: | ----------: |
| KeyPackage                           |     2,913 |       2,913 |
| Path Commit                          |    27,236 |      50,162 |
| Add Commit, one joiner               |    49,561 |      89,341 |
| Remove Commit                        |    65,921 |     124,968 |
| External Commit (rejoin)             |    67,045 |     126,092 |
| Welcome, one joiner                  |     3,888 |       6,188 |
| Welcome, all members (transition)    |    65,043 |     131,043 |
| Add Commit, all members (transition) |   151,959 | **298,763** |
| GroupInfo without the tree           |     3,848 |       6,148 |
| Ratchet tree alone                   |    89,420 |     171,090 |

- At 100 leaves only one message exceeds the limits: the Commit that
  creates the new group and adds every member (`ReinitClient::commit`).
- **Recommendation: neither raise the limit nor split the message.
  Do not send that Commit at all.**
  - Nobody processes it. Under RFC 9420 §11.2 the committer creates the
    new group alone, and every other member joins it by the reinit
    Welcome.
  - Replay does not need it. A transition root anchors replay at the
    epoch-1 GroupInfo (Key epochs across the transition, in the working
    design). The transition's first epoch record therefore carries the
    group context and the ratchet tree but no Commit, and replay starts
    after it.
  - The owner device keeps it only in its own state. The transition route
    registers the new group with the Worker at MLS epoch 1, with its
    GroupInfo, so the sequencer's first Commit for the group is epoch 2.
  - Splitting would not work. The patched check requires the new group to
    have exactly the old group's members when it is created, so the
    members cannot be added over several Commits. Raising the limit would
    widen every route's limit for a message no route needs.
- **A leaf cap for PQ groups: 128 leaves.**
  - Steady-state messages grow by about 1.25 KB per leaf (Remove and
    external Commits), and the all-member Welcome by about 1.3 KB. At 128
    leaves the estimates are about 160 KB and 168 KB, and the tree about
    220 KB. These are linear estimates from the table, not a run at 128;
    the implementation PR measures at the cap.
  - The Worker enforces the cap on Adds, external Commits and the
    transition. Today's `MAX_LEAVES` (1,000) stays for classical groups.
  - With the member cap of 50, the cap binds only when the members
    average more than 2.5 devices in one project. A project above it
    cannot transition until members remove devices from it, and the owner
    is told which ones.
- **Fallback.** If the measurement at the cap exceeds a limit after all,
  only the transition Welcome's limit is raised, in a reviewed step with
  its D1 `CHECK`.

### Resolutions of the third-round open issues

1. **SelfRemove floor ordering.**
   - The floor positions statement also lists, per project, the hashes of
     the account's classical SelfRemove proposals still pending when it is
     signed. This includes projects the account has left whose departure
     no Commit has included yet, since decision M4 deletes the
     `project_members` row at once.
   - The floor append is fenced, in the same D1 batch, on the account's
     pending SelfRemove rows being exactly the listed ones
     (`e2eeProposals.ts`, settled rows excluded). After the append, the
     Worker refuses any new classical SelfRemove from that account.
   - A verifier judges a classical SelfRemove from a floored account by
     the key epoch its departure takes effect in: E + 1, where E =
     `keyEpochBase` + the MLS epoch in its framing (as `e2eeProposals.ts`
     ~328 stores it). It compares that with the project's floor key
     epoch L:
     - E + 1 below L: a pre-floor departure, verified classically.
       Departures committed before the floor was signed fall here and are
       not listed.
     - E + 1 at or past L: accepted only if listed, or with a hybrid
       departure statement.
   - A project the account has left, whose departure is already committed,
     needs no entry: the account has no leaf there.
2. **Recovery eligibility.**
   - A member is recoverable exactly when no pair of (a certified,
     unrevoked device; a rejoin-PSK wrap held for it) passes the
     external-Commit predicate of `policy.rs` (`check_external_commit`,
     ~465–637):
     - the PSK is inside the rejoin window;
     - it is at or after the user's newest revocation cutoff;
     - it is at or after the member's role `since`;
     - it is at or after the device's leaf-removal cutoff, per device and
       key;
     - it is at or above the generation's `firstKeyEpoch`;
     - the last-leaf exception, as written.
   - The crate exports that predicate as one function. The rejoin path and
     the recovery check both call it, so recovery never disagrees with
     what members would refuse.
   - This replaces the three conditions in the working design's
     "Recoverable members".
3. **Transition-root admission.**
   - **Epochs in key epochs.** In a 0xF002 group every epoch-valued
     authority field counts in key epochs: role `since`, leaf-removal and
     revocation cutoffs, and a leaf certification's `certifiedEpoch`. The
     group context's authority extension carries the group's
     `keyEpochBase`, fixed at creation, so the policy converts MLS epochs
     to key epochs itself. MLS epochs restart at a transition and key
     epochs do not, so no carried value can mean a different moment in
     the new group.
   - **The ReInit converts carried values.** The ReInit names the new
     group's extensions. The owner converts each carried `since` and
     cutoff from the old group's MLS epochs to key epochs by adding the old
     group's `keyEpochBase`. Members check that conversion as part of
     "roles are identical". Replay's `check_roster` (`archive.rs` ~85)
     then compares key epochs, and a role changed at old MLS epoch 20 no
     longer looks like a future change at the new group's epoch 1.
   - **A third replay anchor.** Beside the epoch-0 owner GroupInfo and the
     owner-signed checkpoint, replay (`archive.rs` `replay_authority`)
     admits a **transition root**: the epoch-1 GroupInfo that the
     authority manifest's hybrid-signed root names by hash, together with
     the group-transition statement it names by hash.
   - **A revoked signer needs a commitment made before its revocation.**
     A transition root signed by an owner device that is still unrevoked
     is admitted as today. Once that device is revoked, "it was certified
     at F + 1" is not enough: a thief holding the device could sign a
     different epoch-1 root after the revocation and claim the same
     position. So:
     - The revocation is published at once, as today, so finding the roots
       never delays it.
     - The roots are named separately: an identity-signed **transition-root
       attestation** (hybrid after the floor) names, per project, the hash
       of every transition root the revoked device signed. The revoking
       client publishes it after it has fetched and verified those roots,
       catching each project up to its transition if needed. It is
       appended beside the revocation cutoffs, and a later one may add
       roots that an earlier one could not yet verify.
     - **One root per position.** Attestations name at most one root per
       project and generation. A later one may add only positions no
       earlier one named. Verifiers refuse a second root named for a
       position, so a root served later for the same position cannot
       join a genuine one.
     - After the revocation, a transition root signed by that device is
       admitted only if such an attestation names its hash. Any other root
       by it is refused, as a checkpoint by a revoked signer is today
       (`archive.rs` ~180, ~279). Until the attestation that names a
       genuine root is published, a device syncing that project for the
       first time cannot open its new generation and retries later. That
       is a delay, never an acceptance of a forged root.
     - TypeScript manifest verification (`projectAuthority.ts` ~499)
       applies the same rule. Today it refuses every root not signed by a
       currently unrevoked owner device, before Rust replay runs.
   - The replay `ExternalClient` is built with the provider that serves
     both 0x0002 and 0xF002.
4. **Floor-positions fence gaps.**
   - **Every project the account ever had a leaf in is listed**, current
     and former. A former project still needs a boundary: a member catching
     up there must accept the account's pre-floor Commits and departure
     classically. The leaf registry keeps a row for every leaf ever
     certified (`e2ee_project_leaves`), so the Worker can check the list.
     Leaving or removal deletes no row. Rows go only with the account
     (`e2eeProjects.ts` ~1773), with the project (`ON DELETE CASCADE`), or
     when an abandoned staged migration is dropped (`e2eeProjectMigrations.ts`
     `dropStaged`). The fence compares the sets as they stand at the
     append.
     - Each floor position names its group id, as in the working design,
       and applies only to that group. A later group of the same project,
       after a reset, a dropped and re-staged migration or a transition,
       counts as unlisted under the next rule. Its key epochs therefore
       cannot be judged against a floor key epoch from a different group.
       A group of an earlier generation than the listed one ended before
       the floor, so everything in it is pre-floor.
     - For a current project the floor key epoch is as in the working
       design. For a former one it is that project's latest key epoch
       plus 1 at the append. The account can no longer act there, so the
       boundary only orders its history.
     - The floor append is fenced, in the same D1 batch, on two things:
       - the set of projects with a registry leaf of the account is exactly
         the listed set. It binds them as one JSON array (`json_each`),
         counts both sides, and requires no unlisted project;
       - each listed project's current group id in `e2ee_project_groups`
         is the one its position names.

       A leaf registered, or a group replaced by a reset, migration or
       transition, between building the statement and the append fails the
       append. The client then rebuilds the statement and retries. Without
       the second check, a reset in that interval would leave the account's
       pre-floor Commits in the new group judged as unlisted, and refused.
   - **Projects joined later.** With the fence, a project the statement
     does not list got its first leaf of the account after the floor. A
     verifier therefore treats every Commit and departure by a floored
     account in an unlisted project as past the floor: hybrid required from
     the first one. An invitation completed after the append
     (`e2eeInvitations.ts` ~1641) falls under this rule. A verifier whose
     pin predates the floor is the residual limit already described under
     Anti-downgrade.
5. **Two-Commit recovery.**
   - **Removing another member's stale leaf.** `policy.rs` (~319) lets a
     non-owner remove only its own identity's leaves. The policy also
     admits a non-owner's Remove of another identity's leaf when that leaf
     is **superseded**:
     - the identity's current device list no longer certifies its device;
       or
     - the same device has published a newer KeyPackage: one whose
       certification verifies against that device's certified key, whose
       leaf key differs, whose `certifiedEpoch` is later than the leaf's,
       and, for a floored account, whose attestation verifies.

     A wiped device's fresh KeyPackage sits in `e2ee_key_packages`, not in
     the leaf registry, until it is added, and that table cannot hold it as
     evidence. Its key is `(project_id, user_id, device_id)`, so the
     device's next KeyPackage overwrites the row, and revoking an
     invitation deletes it. The evidence therefore gets its own store:
     - The committer submits a copy of the KeyPackage with the Remove. The
       Worker checks it against the current `e2ee_key_packages` row by its
       SHA-256 hash (`key_package_hash`) and, in the same D1 batch as the
       Commit, writes it to a new append-only table
       `e2ee_leaf_supersessions` (project, user, device, KeyPackage hash,
       KeyPackage, attestation, epoch).
     - The Remove's hybrid commit submission names that hash. Members, and
       replay later, fetch the evidence by hash from the new table and run
       the check above. The table keeps its rows for the project's
       lifetime.
     - **Account erasure.** When the evidence's account is erased, its rows
       stay but their user and device ids are nulled, as `e2ee_mls_commits`
       rows are for an `all`-scope deletion (`e2eeProjects.ts` ~1779).
     - Erasure also deletes the account's device lists, so the superseded
       check cannot run afterwards. Replay already refuses a historical
       leaf it cannot certify (`archive.rs` ~106–121), so erasure breaks
       replay past that account's leaves today, with or without this
       evidence. The amendment does not change that existing limit. The
       implementation of step 7 states the rule replay follows there, and
       it gets its own review.
     - Such a Commit carries no Add (the cutoff rule already refuses a
       remove and re-add in one Commit).

   - **A fresh leaf, not only a fresh KeyPackage.** A device's stored
     session keeps its leaf key and that leaf's certification
     (`projectSessions.ts` `openOrCreate`, ~868). When the identity's
     leaf-removal cutoff is past the stored leaf's certification epoch,
     the device discards the stored session for that project, generates a
     new leaf and certifies it at or past the cutoff. It then publishes a
     KeyPackage from that leaf, with its attestation.

### Changes to the working design

- Leaf certification version 3 is withdrawn. PQ leaves keep version 2, and
  the ML-DSA half moves to the leaf attestation.
- The fresh-group fallback is not used. The transition keeps the reinit
  PSK.
- `policy.rs` admits a ReInit proposal only from the owner, only in a
  classical group, only to 0xF002, and only with the converted carried
  extensions. Today it refuses every ReInit (`other => proposal-forbidden`).
- The "Recoverable members" conditions are replaced by open issue 2's
  predicate.
- The transition's epoch-0 creating Commit is not sent or stored.

### Delivery

Each step is its own reviewed PR. None changes what classical groups
accept until step 7.

1. mls-rs 0.58.0, `mls-rs-crypto-rustcrypto` 0.24.0, `mls-rs-codec` 0.7.1:
   a classical-only bump with the rebuilt package.
2. The pinned ReInit patch and its crate regression test.
3. The 0xF002 provider and its conformance tests. Nothing creates a 0xF002
   group yet.
4. Leaf attestations: format, upload, registry column, directory checks.
5. Floor positions with pending-departure hashes and the
   membership-set fence (open issues 1 and 4), and the per-signer floor
   checks.
6. Ratchet trees outside the Welcome and the tree store, for 0xF002
   groups.
7. Policy: PQ rules, owner ReInit, key-epoch authority fields, the shared
   recovery predicate and superseded-leaf removal (open issues 2, 3 and
   5).
8. The transition: statement, authority manifest roots, replay anchor,
   Worker routes, first-key-epoch lookups, per-project state and UI.

Steps 4, 5, 6, 7 and 8 add D1 columns or tables (step 7:
`e2ee_leaf_supersessions`) and need migration authorization.

### Required tests (additions)

These add to the working design's Required tests.

- **Sparse ReInit** (`packages/mls/crate`): a ReInit from an old tree with
  an interior blank leaf succeeds with the patched mls-rs, and an omitted
  member is still refused.
- **Leaf attestation** (`directory.test.ts`, `projectGroups.test.ts`): a
  0xF002 KeyPackage with a valid version 2 certification but a missing or
  wrong attestation is refused by the committer and by members; so is one
  whose `init_key` or leaf encryption key was swapped under a genuine
  attestation. In a classical group, an Add of a floored account's
  KeyPackage at or past the floor needs one even when its
  `certifiedEpoch` claims an earlier epoch.
- **Tree out of band** (`projectGroups.test.ts`): a join with a
  substituted tree fails, and one with the named tree succeeds.
- **Creating Commit**: the transition stores no epoch-0 Commit, and
  replay from the transition root needs none.
- **Leaf cap**: an Add, external Commit or transition past 128 leaves in a
  0xF002 group is refused, and sizes measured at 128 fit their limits.
- **Floor fence**: an invitation completed, or a group reset, between
  building and appending the floor fails the append; a Commit by the floored account in a project
  joined after the floor needs the hybrid submission; a member catching up
  in a project the account left before its floor accepts the account's
  classical history there.
- **Pre-floor departure**: a SelfRemove committed before the floor is
  accepted by a member who learns the floor before catching up; one sent
  after the floor that names the floor's preceding epoch is refused
  unless listed or hybrid.
- **Carried authority**: after a transition, a member whose role changed
  at old MLS epoch 20 passes replay at the new group's epoch 1. A device
  first syncing after the transition signer's revocation accepts the
  transition root a transition-root attestation names, and refuses a
  different epoch-1 root signed by the revoked device. The revocation is
  published before that attestation.
- **Recovery**: an editor's Remove of another member's leaf, naming the
  same device's newer KeyPackage, is accepted by members and by replay,
  including after the device has published a further KeyPackage. One of a
  current leaf, or naming an older KeyPackage, is refused. A
  device whose stored leaf predates the cutoff generates a new leaf.

### Review

- This amendment had an independent review in PR #2610 and was accepted
  by the owner on 2026-12-03. Each implementation PR gets its own.
- The outside review's scope gains `hpke` 0.15.2, `ml-kem` 0.3.4,
  `p256` 0.14, the vendored mls-rs 0.58.0 with the ReInit patch, and the 0xF002
  provider.

## Amendment 2026-12-04: Commit authority by role

### Status

- **DECIDED (owner, 2026-12-04)**, issue #2667 item 1, for audit finding
  `csf_4113490f` (an encrypted-project viewer can poison the canonical MLS
  epoch with an internally invalid Commit; evidence in #2650). The owner
  then chose, on review of #2698 (option A), to let a viewer commit a
  member's departure only as that member signed it, instead of adding
  recovery paths for departures only viewers could see. This amendment
  records the rule and how the Worker enforces it.
- It changes what the Worker sequences. It changes no MLS policy rule
  (`policy.rs`), no wire format, and no D1 schema.

### The rule

The owner and editors submit any canonical MLS Commit for an encrypted
project, as before. A viewer's Commit is sequenced only when it changes
nothing but its own leaves and the leaves of members who left by their own
signed SelfRemove, and rejects no stored proposal:

| Kind                            | The Commit                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| External rejoin of its own leaf | An External Commit (sender `new_member_commit`) with one ExternalInit, any PSKs (the rejoin PSK), and Removes only of leaves of the viewer's own identity (the last-leaf replacement). Its UpdatePath installs a leaf whose credential names the viewer and the device that signed the submission. A viewer's devices that the owner's Add did not bring in join this way. |
| Updates for its own devices     | A member Commit sent from one of the viewer's leaves, whose proposals by value are only Removes of the viewer's other leaves (a device removal's rotation), or none (a path update of its own leaf). Its path installs a leaf of the viewer.                                                                                                                               |
| A member's own departure        | The same member Commit may also commit by reference the SelfRemove proposals pending in its epoch, each exactly as its departing member signed it and the Worker stored it (`commitPendingDepartures`, as before).                                                                                                                                                         |
| Self-removal                    | The SelfRemove proposal (`leaveProject`, unchanged: a proposal, never a Commit by the leaver), preceded by the member Commit that removes the viewer's other leaves, which is the kind above.                                                                                                                                                                              |

Anything else is the owner's or an editor's: Removes of another identity's
leaf by value, role and other GroupContext changes, Adds, proposals by
reference that are not a stored departure, rejecting a stored proposal
(`rejectedProposals`, which settles it for good and so would let a viewer
cancel another member's departure), and anything else the MLS
policy would let a member do, now or later. In particular the stage (c)
superseded-leaf Remove of another identity's leaf (Amendment 2026-12-03,
open issue 5) is the owner's or an editor's.

### What the Worker can observe

The Worker holds no group secret. It judges a Commit by what is cleartext
in the bytes the members' engines process, never by a label the request
states.

- **Commits are PublicMessages.** `policy.rs` `encryption_options` keeps
  handshake messages public, and the post-quantum amendment does not change
  that: 0xF002 groups differ in their HPKE KEM, not in framing. A
  PublicMessage Commit shows its sender (type and leaf index), every
  proposal by value with its type and body (a Remove's target as a leaf
  index), every proposal by reference as its `ProposalRef`, and the leaf
  node its UpdatePath installs, whose credential names the user and device
  (RFC 9420 §6.2, §12.4; `DeviceCredential`, credential type 0xF0A2).
- **What it cannot see:** the confirmation and membership tags, the
  encrypted path secrets, and the whole content of a PrivateMessage.
- **Leaf identities.** A Remove names a leaf index, not an identity. The
  Worker maps indices to identities with the ratchet-tree extension of the
  GroupInfo stored for the Commit's epoch, which classical groups carry
  (`session.rs` `group_info_message_allowing_ext_commit_with_extensions`).
- **Departures.** Every pending SelfRemove is stored with the epoch it was
  sent in, which is the epoch a Commit settling it is for, so the stored
  GroupInfo holds that epoch's GroupContext and the departing leaf's
  signature key. The Worker verifies the proposal's signature with them
  (RFC 9420 §6.1, `FramedContentTBS`) and computes its `ProposalRef`
  (§5.2: `RefHash("MLS 1.0 Proposal Reference", AuthenticatedContent)`).

A viewer's Commit is sequenced only when all of these hold
(`judgeViewerCommit`, `commitContent.ts`):

- it is a PublicMessage. A PrivateMessage is refused, since its proposals
  cannot be read;
- every proposal by value is a Remove, PSK or ExternalInit, and the whole
  message decodes exactly;
- its sender kind matches the request's `kind` (also checked by the
  framing check), a member Commit's sender leaf is the viewer's, a member
  Commit carries no PSK or ExternalInit, and an External Commit carries no
  proposal by reference;
- every Remove by value targets a leaf of the viewer's identity, and a
  member Commit does not remove its sender;
- it states no proposal as rejected;
- every proposal by reference is the `ProposalRef` of a stored pending
  SelfRemove the request states as applied, each such proposal's
  signature verifies against its sender leaf's key in the stored
  GroupInfo, and that leaf's identity is the account the Worker stored it
  from. Every proposal stated as applied is referenced. The settlement
  check of slice 5-5 still requires the Commit to state every pending
  proposal as applied or rejected;
- an External Commit's path leaf names the viewer and the signing device,
  and a member Commit's path leaf names the viewer;
- the new GroupInfo's tree is the old tree, byte for byte, with only this
  Commit's own changes applied: its Removes and the departing members'
  leaves blanked, a member Commit's sender leaf replaced by the leaf node
  its path installs, and, for an External Commit, that leaf node at the
  leftmost blank leaf (RFC 9420 §12.4.3.2; mls-rs `insert_external_leaf`).
  Every other leaf node, its encryption and signature keys, credential,
  capabilities, extensions and signature included, must be unchanged.

**Why the stored tree can be trusted.** The GroupInfo stored for an epoch
comes from the Commit that made it. An owner's or editor's is trusted as
their Commits are. A viewer's must pass the last check above, so a viewer
cannot plant a tree that relabels or re-keys another member's leaf, for a
later Remove, for a departure's signature check, or for a joiner that
builds on the stored GroupInfo. Within the viewer's own identity, which
device a leaf belongs to is the members' engines' check, as before. A
tree stored before this amendment was never judged; see Residual risk.

**Stage (c).** 0xF002 groups post their GroupInfo without the ratchet tree
(Amendment 2026-12-03, The ratchet tree outside the Welcome), and their
signatures are not ECDSA P-256. Until the tree store of Delivery step 6
exists, the Worker has nothing to judge a viewer's leaves or a departure's
signature by in such a group, and refuses the viewer's Commits there. Step
6 must apply the same judgement to the stored tree the GroupInfo names by
hash, after checking that hash, with that suite's signature and hash. No
0xF002 group exists yet, so this changes nothing today.

### Role races

- The judgement decides the Commit's fence. A Commit a viewer could make
  carries the member fence. Any other carries the writer fence: the
  submitter must still be the owner or an editor when the sequencing batch
  executes.
- An editor demoted between admission and execution therefore writes
  nothing, and is refused like a viewer (403 `E2EE_COMMIT_ROLE_FORBIDDEN`).
  Its own-leaf Commits and departure Commits still land.
- On an encrypted project a role change is itself a Commit (slice 5-4),
  and the sequencer takes one Commit per epoch, so a demotion and an
  editor's Commit for the same epoch cannot both land. The loser rebases
  onto the new roles.

### Errors and client behaviour

- **403 `E2EE_COMMIT_ROLE_FORBIDDEN`**: a viewer's Commit beyond the kinds
  above, or an editor's that a demotion overtook. The message says what
  made it so. The browser drops the Commit, so no recovery resends it, and
  reports `role-forbidden`. Dropping is not best effort: if the browser
  cannot drop it from its stored session, that storage error is what the
  caller sees, and the Commit stays recorded for the next recovery.
- **409 `E2EE_PROPOSALS_PENDING`** when a proposal was stored after the
  Commit was admitted and before it was sequenced: the Worker re-reads the
  pending proposals when the sequencing batch wrote nothing, instead of
  answering 401. The call that sent the Commit fails with that error; it
  does not retry. The next call (the next write, catch-up or
  `commitPendingDepartures`) processes the new proposal and commits again.
- **401 `E2EE_SESSION_REQUIRED` comes first.** When the batch wrote
  nothing, the Worker checks the session before any explanation a
  concurrent change could give.
- **A viewer does not reject.** A viewer whose engine refuses a stored
  proposal cannot settle its epoch, so it commits nothing until an owner
  or editor has rejected it. The sweeps of what is due
  (`commitPendingDepartures`, and `ensureProjectRotated` when a device
  opens the project) return without a Commit, leaving a due rotation until
  the proposal is settled; a Commit the viewer asked for fails with
  `role-forbidden` before it is sent. While the viewer's own rotation (a
  removal of one of its devices) waits like this, the browser seals
  nothing new under the current key, which the removed device may hold:
  comments, view state and every other write fail with 409
  `E2EE_MEMBER_ROTATION_PENDING` before an envelope is sent, and succeed
  once the rotation lands. The removal reports the project as left, not
  rotated. The Worker does not fence the member's own writes on its own
  due rotation (it fences co-members' writes, slice 5-7): a browser that
  sent one anyway would expose only that account's own write.
- Everything else is as before: every member processes and settles the
  proposals pending in its epoch before its Commit (a viewer by applying
  them), and an External Commit waits while one is pending (409
  `E2EE_DEPARTURE_PENDING`).

### Residual risk and known limitations

This narrows `csf_4113490f`. It does not close it.

- **A viewer can still poison an epoch with an allowed kind.** The Worker
  cannot check a Commit's confirmation tag or path secrets without group
  secrets. A viewer can submit a self-update, a rejoin or a departure's
  Commit with valid framing, identities and departures but a corrupt
  confirmation tag, path secret or GroupInfo field, and members' engines
  then refuse the canonical epoch, as before. What changes is that this is
  the only thing a viewer's Commit can do beyond its own leaves and
  members' own departures. Closing it needs an owner-acceptance or
  rollback protocol, which the owner did not choose here.
- **GroupInfos stored before this amendment (accepted, owner decision
  2026-12-04).** One a viewer's Commit stored before deployment was never
  judged. If a viewer planted a relabelled or re-keyed tree before then,
  one later Remove judged by that tree could be sequenced. Members'
  engines refuse a viewer's Remove of another identity's leaf (`policy.rs`
  `filter_proposals`, `role-forbidden`), so the outcome is the poisoning
  above, not a change of anyone's access. The next owner or editor Commit
  replaces the tree. Closing this would need a migration recording whether
  each stored tree was judged; the owner accepted the residual instead.
- **Known limitation: a departure nobody with a session can commit.**
  Trigger: a member has left (its SelfRemove is pending), and no remaining
  member's device that holds the project's group state opens the project;
  the owner's or an editor's device that lost its state then tries to
  rejoin. An External Commit cannot carry a proposal by reference (RFC
  9420 §12.4.3.2), so the rejoin waits (409 `E2EE_DEPARTURE_PENDING`), as
  it did before this amendment. Workaround: open the project on an owner's
  or editor's device that still holds its group state, which commits the
  departure before anything else; a viewer's device that holds its state
  does the same. The departure is already in force for access: the Worker
  dropped the member's membership when it stored the proposal. In a stage
  (c) group, until Delivery step 6, only the owner or an editor can commit
  it.
- **Known limitation: a departure whose member erased their account.**
  Trigger: a member leaves and erases their account before anyone commits
  the departure. Erasure clears the stored proposal's sender (migration
  0039), so the Worker cannot tie its signature to an account and refuses
  a viewer's Commit of it (403 `E2EE_COMMIT_ROLE_FORBIDDEN`). Workaround:
  the owner or an editor opens the project, and their device commits it.
  Until then a viewer's Commits wait.
- **Known limitation: a proposal a viewer's engine refuses.** Only the
  owner or an editor rejects one, so a viewer's own Commits wait until one
  of them opens the project. An honest member's SelfRemove is one every
  engine accepts, so this takes a faulty or malicious client, or a server
  fault.

### Required tests

- `test/e2ee-commit-authority.test.ts`, with the real client, engine and
  Worker over SQLite:
  - each allowed viewer kind is sequenced: its first External Commit and a
    second device's rejoin, an update of its own leaf, a Remove of its own
    other leaf, and leaving;
  - a viewer's disallowed Commit is refused with 403 and changes nothing:
    a Remove of the owner's or an editor's leaf, a GroupContextExtensions
    or Add proposal, a proposal by reference to no stated departure, a
    sender relabelled as the owner's leaf, a PrivateMessage, and a new
    GroupInfo whose tree relabels or re-keys another member's leaf. The
    viewer's next honest Commit lands;
  - a viewer's Commit of a member's departure that member signed is
    sequenced, and the proposal is marked committed;
  - a viewer's departure Commit is refused when the stored SelfRemove it
    states and references does not verify as its member's, or when its
    reference does not match the stored SelfRemove. After the mismatch,
    its honest Commit lands. After the forged signature, its honest client
    sends nothing (its own update fails locally), and the owner rejects
    the proposal;
  - a viewer facing a proposal its engine refuses, with a rotation due,
    sends no Commit from `commitPendingDepartures`, and the proposal stays
    pending;
  - `test/e2ee-shared-device-removal.test.ts`: a viewer that removes one of
    its devices while such a proposal waits reports the project as left,
    seals no view state under the current key (409
    `E2EE_MEMBER_ROTATION_PENDING`), and seals it under the new epoch once
    the owner has settled the proposal and the rotation has landed;
  - a viewer's own-leaf update that states a member's signed departure as
    rejected is refused with 403, and the proposal stays pending until the
    viewer's honest Commit applies it; an editor's Commit that rejects one
    lands;
  - a proposal stored after the Commit was admitted answers 409
    `E2EE_PROPOSALS_PENDING`, and a session that ended meanwhile answers
    401 even so;
  - a refused Commit the browser fails to drop surfaces the storage error
    and stays recorded until the next recovery;
  - owner and editor Commits are unchanged: an editor commits a departure,
    the owner changes roles, and the Worker does not judge an editor's
    content;
  - a role change racing a Commit: an editor demoted after admission is
    refused for a Commit beyond a viewer's, and still lands an update of
    its own leaf.
- `commitContent.test.ts`: the parser reads an engine's Commit and
  GroupInfo tree with whole leaf nodes, does not read a roles change, and
  refuses bytes that do not decode exactly; a SelfRemove verifies against
  the GroupInfo it was made in, with its sender leaf and reference, and
  not with a changed byte, another epoch's GroupInfo or a Commit.

## Amendment 2026-12-06: consent replay on a first-seen browser

### Status

- **DECIDED (owner, 2026-12-06), issue #2746: candidate 3, the
  per-device consent rule, is accepted** ("once per project on each
  device"), with the substitute for #2746's line described below.
  Implemented for both kinds without optional grant carry, as described under
  [Implementation outline](#implementation-outline). It also goes to the
  L11 outside reviewer. The owner decided on 2026-12-05 to fix this for
  both consent kinds together: the built-in assistant's and the local
  agent's that #2740 adds (roadmap L21).
- It changes no record format, route or D1 schema. It adds one Worker
  check on consent writes (an upper bound at the sequence ceiling) and
  client changes for both kinds. It changes the settled decision "Assistant on
  encrypted projects? Ask once per project" to "once per project on each
  device", and applies that to local agents too. The threat analysis below
  describes behavior before this change.
- **No consent row is near the sequence ceiling (owner-authorized count,
  2026-12-06).** One aggregate read of `e2ee_assistant_consents` per
  database: beta held 8 rows, highest sequence 2; stable held 1 row,
  highest sequence 1; none at or above 2^31 − 1.
  `e2ee_live_agent_consents` does not exist yet (migration 0086 arrives
  with #2740). Recovering a row already pushed past the ceiling is
  therefore out of scope; see "Sequences an attacker can push" below.
- **DECIDED (owner, 2026-12-06): the sequence rule is "strictly rising, at
  most the ceiling (2^31 − 1)", the same on the client and the Worker,
  with no step bound** (option (a) of #2771's open item). The owner
  accepted the residual this leaves: anyone holding only the account's
  session can push a project's consent row to the ceiling in one write
  and freeze consent changes there until an operator deletes the row
  (failure case 6). Not taken:
  - (b) keeping a step bound and a floor that survives row deletion, which
    needs a D1 migration;
  - (c) letting a device lower its own pin, which weakens rollback
    detection.
- **It reinterprets one line of #2746.** The issue asks for "a way for a
  fresh browser to learn of a revocation without trusting the server". The
  recommendation does not give a fresh browser that knowledge: it makes
  the browser refuse to act on any allowance until the user allows again
  there. A user who then allows has allowed afresh, and the browser never
  learns of the earlier revocation. Accepting the recommendation means
  accepting that substitute for the issue's requirement.

### The threat, exactly

Here "the server" means anyone who controls the Worker's storage or its
answers: D1 access, an API token, or the Worker itself.

The server can:

- keep every consent record and MAC a browser ever stored, and serve any
  of them for the same account, project and kind at any time, to any of the
  account's devices, in any order, showing different devices different
  views;
- withhold or delete the newest record;
- set its own live row (`allowed`, `route`) to anything, so its gate is
  defence in depth only.

The server cannot:

- MAC a record. The MAC key derives from the account key, which it never
  holds, so it cannot change a record's account, project, kind, allowance,
  copy version, route or sequence. The two kinds have separate HKDF labels,
  so neither opens as the other;
- make a browser accept a record below that browser's pin for that
  account, project and kind. The browser refuses it as a rollback;
- make a record under a replaced account key verify, except on a browser
  whose last verified record is exactly that record (#2618). So the
  replayable set is the allowances MAC'd under the current key. That
  includes re-MACs a stale device makes after a rotation (#2661): a device
  whose last record was the allowance re-MACs the allowance. An honest
  Worker refuses that write, because it does not exceed the stored
  sequence, but a malicious one keeps it.

The attack: the user allows at sequence n, then revokes at m > n on
device A. Browser B holds no pin for that project and kind. The server
serves B record n, and B verifies it.

**Exposed browsers.** Any browser profile with no pin for the account,
project and kind is exposed: a newly approved device, a browser unlocked
with a passkey or the recovery key, a browser after site data was cleared,
a private window, Safari after its seven-day storage eviction, a desktop
app on first run, or a second browser profile. Pins, floors, grants and
stops all live in that profile's localStorage.

**What the server gains, by kind, as the code stands:**

- **Built-in assistant: nothing without a click on B.** Since #1577 a
  request leaves only with this device's grant. A grant is made only by an
  Allow clicked on this device, for the exact verified record (its
  sequence, route and copy version). It ends when this device verifies a
  newer record, because every verification raises a floor. The send gate
  checks it synchronously in `api.ts`, via
  `assistantConsentGrants.ts`. B shows the full consent dialog, identical
  to a first ask, and says nothing server-supplied about an earlier choice.
  If the user clicks Allow there, the click adopts the replayed record and
  writes nothing, but the decision was made on B with the full copy in
  front of the user. The first-seen case is therefore already closed for
  the assistant. This ADR never recorded the rule; what remains is
  regression coverage of the replay and the freshness limit below.
- **Local agent (#2740): exposed.** `checkLiveAgentConsent` answers
  `allowed` for any verified allowance that is at or above the pin and
  that no Revoke on this device stopped. The connect card then releases
  the session without showing the consent copy. The user still approves
  the connection on B, once per connection, but never sees or accepts the
  consent's copy there. The plaintext tool results reach the local agent
  on the user's machine over the relay (the Worker relays ciphertext) and
  then go to the agent's model provider, against the user's revocation.
- **Local agent, on a device that has seen the revocation** (#2746's
  follow-up comment, from #2740 re-check 13). In both cases the server
  must still replay the older allowance, and both arise because the
  agent's only freshness state is the pin, a read-then-write that Settings
  queues behind the lock:
  - Settings verifies the revocation while a connection check waits on
    the consent lock, and the check runs before Settings' queued write
    raises the pin.
  - A lock or key rotation drops Settings' queued write.

**Out of scope here, and not closable by any design below: freshness.** A
device that verified an allowance, and for the assistant granted it, keeps
it when the server never shows that device the later revocation. A pin
stops a rollback below what a device has seen; it cannot stop the server
from withholding the newest record. Only another channel can tell that
device: the user at it, or another device. This stays as a residual risk
of every candidate.

### What can anchor a first-seen browser

A first-seen browser learns everything from three sources: the server, the
user at that browser, and another device of the account. The server can
replay server-supplied state as one consistent old snapshot. The device
list has the same first-sight limit (see
[Unlock and devices](#unlock-and-devices)), and a passkey or recovery-key
unlock on a fresh browser involves no other device. A design therefore
closes the case for every first-seen browser only if its anchor comes from
the user or from another device, and another device is not always there.
The candidates are measured against that.

### Candidate 1: a sealed consent ledger anchored at approval

Every consent of both kinds goes into one sealed account record per
account. It uses the `sealed-records.ts` pattern of the settings and
library-folder records, with its own HKDF label and sequence, pinned per
device and fenced by the Worker like the others (`sealedSuccessorAllowed`,
`currentAccountKey`). A device that has seen any later ledger then refuses
an older allowance for every project, not only the ones it opened.
Approval from an unlocked device would carry the approver's ledger pin
(sequence and digest) beside the device-list head it already transfers.

- **Records and migration:** a new sealed record kind, a column or table
  for it (a D1 migration), a Worker route, and a one-time fold of each
  per-project record a device can verify into the ledger. The per-project
  tables stay for the Worker's live gate.
- **Round trips:** one ledger read per session, cached. Each consent
  change is a read-modify-write of the whole ledger with a revision check
  and a 409 retry, so two devices that change different projects contend.
- **Size:** at the settings record's 32 KiB cap, roughly 150–250 consents
  (an estimate). More needs a larger cap or pruning.
- **Rotation and post-quantum switch:** carried by
  `accountRecordRotation.ts` like the other sealed records. The Worker
  restarts the sequence floor at a rotation
  (`SEALED_SEQUENCE_RESET_CEILING`), so across one the device pin is the
  only anchor.
- **User-visible:** nothing changes for approved devices.
- **Residual:** a browser unlocked with a passkey or the recovery key, or
  one whose storage was cleared, has no ledger pin and no approver, and
  the server can serve it an old ledger. Settings offers the passkey first
  since the
  [amendment of 2026-11-25](#amendment-2026-11-25-passkey-first-setup-and-unlock),
  so that is the common new-device path. **This fails #2746's acceptance.**
  It also widens what one replay can show: every project's consent at
  once.

### Candidate 2: a fresh attestation from another device

Before it honours an allowance it has not seen, a first-seen browser sends
a fresh nonce over a relay to the account's other unlocked devices. One of
them answers with a statement signed by its device signing key over the
nonce, the account, project and kind, the sequence and digest of the
newest record it verified, and whether it holds a Revoke. The browser
checks the signer against the device list. It honours the allowance only
if the statement names that same record or an older one, and no Revoke.
The nonce makes the statement fresh, and the signature keeps the server
from forging it.

- **Records and migration:** no change to the consent format. It needs a
  relay message type. A D1 table is needed only if requests must wait for
  an offline device (a mailbox). The live agent's relay or the approval
  channel's shape could carry it.
- **Round trips:** one relay exchange per first-seen account, project and
  kind, with a timeout.
- **Rotation and post-quantum switch:** device signing keys sign the
  statement, and past the account's post-quantum floor they use hybrid
  signatures per stage (b). Account-key rotation does not affect it.
- **User-visible:** nothing when a peer answers. When no peer is online,
  the browser must refuse or ask the user, which is candidate 3.
- **Residual:** the peer is only as fresh as itself and may have missed
  the revocation too. A fresh browser's device list is first-sight, so a
  removed device that browser has not seen removed could answer. A user
  with one device usually has no peer online at all. It meets the
  acceptance only with candidate 3 as its fallback, so it amounts to
  candidate 3 plus a way to skip the question, at the cost of a new
  protocol.

### Candidate 3: a grant made on this device (recommended)

Extend the rule the assistant has followed since #1577 to local agents,
and state it for both kinds. A browser honours an allowance only under its
own grant. Only an Allow clicked in that browser makes a grant, and only
for exactly the verified record it then holds. No account read ever makes
a grant. A verified revocation ends every grant at or below its sequence,
and a verified allowance ends every grant below its own, for that account,
project and kind. A verified record that differs from the one this browser
already verified at the same sequence is refused, as #2740 does for the
local agent, so a server holding two records written at one sequence by
two devices (an allowance and a revocation) cannot show each to a
different part of the page.

The order matters. A revocation whose MAC verifies, that names this
account, project and kind, and whose sequence is at most the ceiling C
(see "Sequences an attacker can push"; a record above C is refused as
unverified before anything is written) ends the grants at or below its
sequence first, by writing an inclusive floor, before any other check can
refuse it: the same-sequence conflict, the rollback check against the pin, or the
`overtaken` re-reads of #2740's strict path. Refusing such a record still
keeps the pin and the remembered record as they were, so its identity
check is unchanged. Ending a grant can never cause a send, so this order
is safe whatever the server serves.

- **Local agent:** `checkLiveAgentConsent` answers `ask` unless this
  device's grant matches the verified record. The connect card then shows
  `LiveAgentConsentDialog` even when the account already allows. Its Allow
  adopts the account's matching record, as the assistant's does, or writes
  the next one, and makes the grant under the existing lock. Grants get a
  key prefix of their own beside the agent's stop marks
  (`liveAgentConsentStops.ts`), which stay as they are.
- **Floors end a grant, not pins.** Every verification of an agent record
  writes a floor key of its own for that sequence, the pattern of
  `raiseAssistantConsentFloor`. Such a key never lowers another tab's
  value and needs no lock. Settings' read-only verification of the agent's
  records writes the floor at once instead of queueing it. That closes both
  follow-up cases: a connection check waiting on the lock reads the floor
  only after it holds the lock, and a lock or rotation that drops the
  queued pin write leaves the floor already written.
- **Active sessions check before every message, in both directions.** A
  connected agent's session checks this device's grant and floors
  synchronously before it hands each incoming agent message to the tool
  server, and again for each outgoing result after the relay has sealed it,
  immediately before the socket send (`RelayChannel.send` checks the
  channel only before `session.seal` today, and `close()` lets a send whose
  seal is pending finish). A result sealed when the grant ended is
  dropped. The session ends as soon as the grant or a floor changes:
  through the storage event for another tab's write, and directly for this
  tab's. The 60-second re-verification against the account stays, but it
  is no longer what ends a session after Settings verifies a revocation.
- **Assistant:** the grant rule above changes in two ways: a revocation at
  the grant's own sequence ends it, and a different record at the pinned
  sequence is refused. Today a floor ends only grants below it, and the
  assistant accepts any record at the pinned sequence.
- **Sequences an attacker can push.** Today a write starts past the
  stored record's sequence even when that record failed verification, and
  the consent tables only require the sequence to rise. A server can
  therefore serve an unverifiable record near the format's maximum
  (2^32 − 1). A device that revokes then MACs a genuine record there, and
  no device can write a successor, even after the server is honest again.
  Both kinds use one bound, the ceiling
  C = `SEALED_SEQUENCE_RESET_CEILING` (2^31 − 1) of
  `sealedRecordSequence.ts`, and one rule on both sides: strictly rising,
  at most C.
  - **The Worker** admits a consent write at sequence n only when
    1 ≤ n ≤ C and, with a row stored at s, n > s. With no row stored (a
    first answer, or after membership removal or a reverse migration
    deleted the row), any n up to C is admitted. Anything above C is
    refused, so every sequence the Worker admits is one every browser
    accepts. This is Worker code, not a migration: the existing triggers
    already require the sequence to rise.
  - **The client** signs one past the higher of its pin and the stored
    record's sequence, whether that record verified or not. A grant floor
    never sets the sequence it signs. The stored sequence is what the
    latest read reports: the row's sequence, or, when a record opens under
    the account key but disagrees with the row's columns, the higher of
    the row's and the record's (as `verify` reports it today), and never
    a record's sequence above C, since such a record is refused before it
    counts. It follows
    an unverified sequence because the Worker requires a successor to
    whatever it stores; refusing to follow would let one forged row lock
    every device out. When the sequence it would sign exceeds C, it MACs
    nothing and says why. It treats a record above C as unverified: no
    Worker admits one, so only a server that bypasses its own Worker could
    serve it, and refusing sends nothing.
  - **At the boundary:** a record at exactly C is admitted by the Worker
    and accepted by every browser. Its successor would be C + 1, which the
    client refuses to sign and the Worker refuses to store, so no record
    exists that one side admits and the other refuses. While the stored
    sequence its latest read reports is below C and its own pin is below
    C, a device can always write a successor to the stored row. Honest
    writes rise by one per choice and never reach C.
  - **The write floor comes from the latest read.** A write signs one past
    the higher of the pin and the stored sequence of the device's latest
    read. It never uses a sequence an earlier read left in an open view's
    state: a view whose cached read would put the write above C reads the
    account again before it refuses, as Settings already does after a
    stale write.
  - **Reaching C is an accepted residual** (failure case 6). A malicious
    server, or anyone holding the account's session (who can store records
    the Worker cannot check), can put a row at C in one write. Consent on
    that project, of that kind, can then no longer change.
  - **Out of scope: recovering a row at or past C.** The 2026-12-06 count
    (see Status) found none, and no honest write gets there. If a later
    count ever finds a consent row at or above C, or close enough below it
    that a lockout is near, the operator treats it as an incident and
    brings it to the owner. Recovery is the operator deleting the row; see
    failure case 6 for what devices then need.
- **Records and migration:** none. No format, route or D1 change; one
  Worker check.
- **Round trips:** none added on an ordinary write. Adoption writes
  nothing, and a new Allow writes one record, as today. The one addition:
  a view whose cached read would put its write above C (a row at C,
  whether or not it has since been deleted) reads once more first, and
  refuses only if that read still does.
- **User-visible:** the local agent asks once per project on each device,
  and again after any newer record, as the assistant does. It asks on the
  connect card the user is already answering. Settings › Encryption shows
  an account allowance this device has not granted as "Allowed on another
  device" rather than "Allowed".
- **Rotation and post-quantum switch:** a rotation re-MACs each consent at
  the next sequence (#2661). Once that re-MAC lands and this device
  verifies it, the floor passes every older grant, so each device asks once
  more after a rotation, and the post-quantum switch is one. That fails
  closed. It is not guaranteed: a server that refuses the re-MAC and keeps
  serving the exact record this device last verified, under the replaced
  key, leaves that device's grant matching, so it keeps sending. That is
  failure case 1, on the device's own last record. Carrying a grant
  across a re-MAC of exactly its record is an optional later slice and
  needs its own review.

### Recommendation

**Candidate 3.** It is the only candidate whose anchor exists on every
first-seen browser: the user at that browser. It adds no record, route or
migration, and one Worker check. It costs one question per project on each device for local
agents, which the assistant already asks.

The failure cases it still has:

1. **Freshness.** A browser that granted an allowance keeps it while the
   server withholds a revocation made elsewhere. The grant ends at the
   first newer record that browser verifies. Until then, only an honest
   Worker's live row stops the assistant, and nothing stops a local agent,
   whose plaintext never passes the Worker. Revoke's copy should say a
   revocation reaches each device when that device next reads the account,
   and to revoke on any device within reach. Asking again after a set time
   (say 30 days) would bound this window. That is an owner option, not
   part of the recommendation. A rotation does not end the window either,
   when the server refuses the re-MAC (above). A genuine revocation above
   the ceiling (signed by a tab still running a version from before the
   ceiling, and stored by a server that ignores the bound) is refused as
   unverified, which leaves the grant exactly as a withheld revocation
   would: this case, not a new one.
2. **The user is the anchor.** A user who clicks Allow on a new device
   after revoking elsewhere has allowed again. The dialog must say nothing
   the server supplies about an earlier choice, and Settings must not show
   an account allowance as this device's.
3. **Same-origin code can write a grant.** Altered application code is
   already outside the threat model.
4. **Storage.** A cleared or evicted grant asks again, and a store that
   refuses the write cannot grant. Both fail closed, as today.
5. **#2740's open cross-tab findings** are unchanged by this and remain
   that PR's: an Allow ordered just before another tab's Revoke flag, and
   the first-use ordering of the room and settled keys.
6. **Exhausting a project's consent sequence (accepted by the owner,
   2026-12-06).** Anyone holding the account's session, or a malicious
   server, can put the stored consent row for a project and kind at the
   ceiling C in one write. From then on that consent can no longer be
   changed. It fails closed: nothing is sent that was not sent before, an
   allowance still needs this device's grant, and no device can sign a
   successor.
   - **Recovery** is an operator deleting the row, handled as an incident
     and brought to the owner. With no row stored, the Worker admits any
     first write up to C.
   - **What devices then need** depends on what the row was. Only a
     record whose MAC verifies raises a device's pin and floor
     (`pins.write`, which also raises the grant floor, runs only after
     the record opens and its checks pass, in `verify`). A row the session
     holder wrote cannot carry a valid MAC, so it raised no device's pin
     or floor. Once it is deleted, each device writes again at one past
     its own pin as soon as it reads the account again: an open view takes
     its write floor from that fresh read, not from the sequence it cached
     while the row was there.
   - **A genuine record at C is worse.** A device signs at C when it is
     served a stored sequence of C − 1 (a forged row a session holder
     wrote, or a malicious server's answer) and the user then allows or
     revokes. A device that verified that record holds a pin at C, a floor
     at C, or both (a local agent's Settings writes the floor at once and
     queues the pin, and a lock can drop the queued pin). After the row is
     deleted, a device with the pin at C would sign C + 1, which it
     refuses, and reads the missing row as a rollback. A device with only
     the floor at C can write (the floor does not set the sequence it
     signs), but no grant below C can ever authorize a send. Neither
     recovers on its own.
   - **The operator must therefore also** have each device that verified
     that record forget all of its consent state for that project and
     kind: the pin, the remembered record, the floor keys, the grant, and
     the stop and pending marks. The grant matters as much as the pin. A
     device that kept its grant at C while its pin was cleared would
     accept the genuine allowance at C again, if the server kept it and
     replays it over a later post-recovery revocation, and its old grant
     would match. The state lives in open tabs as well as in storage:
     when a floor cannot be stored, the assistant keeps it in that tab's
     memory and checks it at send time, and an open tab can still finish
     verifying an answer it read before the row was deleted and write the
     pin at C again. So the order is: close every tab of the app on each
     affected device, so no verification or write is still in flight;
     delete the row; clear the stored state; then open the app again. A
     write at C that still arrives after the deletion recreates the row,
     which is this failure case again, and the incident repeats. No in-app
     control clears this state today. Clearing the site's stored data
     does, but it also removes the device's key, so the device must unlock
     again.

### Acceptance criteria

These match #2746's, with the substitute named under Status for its
"learn of a revocation" line:

- A browser with no pin, floor, grant or stop for an account, project and
  kind is served an allowance that verifies under the current key and that
  the account has since revoked. It sends nothing and asks:
  - the assistant, at both the panel and the send gate;
  - the local agent, at the connect card, with no session and no tool
    listed.
- The same holds when that browser verified the allowance only through
  Settings' list, and when the server first serves a revocation, then a
  later allowance this browser never granted.
- The follow-up cases, for the local agent: a connection check queued on
  the lock while Settings verifies the revocation refuses, and so does one
  after a lock or key rotation drops Settings' queued write.
- A connected agent's next message after Settings verifies a revocation on
  that browser is not forwarded, without waiting for the 60-second
  re-verification.
- Two verified records at one sequence, an allowance granted here and a
  revocation from another device: once this browser has verified the
  revocation, neither the assistant panel nor its send gate sends, and the
  agent asks.
- A revocation at the granted sequence that conflicts with the record
  this browser remembers there is refused, yet ends the grant: the send
  gate refuses the next request.
- A result whose sealing is pending when Settings verifies a revocation
  never reaches the socket.
- For both kinds, an unverifiable stored row ahead of what a device
  verified, however far below 2^31 − 1, does not stop that device's Allow
  or Revoke: it signs one past the stored row, and the Worker stores it.
- The boundary, for both kinds: the Worker stores a write at exactly
  2^31 − 1 and refuses one at 2^31, and refuses any write not above the
  stored row. A browser accepts a record at 2^31 − 1 and refuses one above
  it. It does not sign 2^31, whether its pin or the stored row, verified
  or not, put it there.
- A device whose pin is high but below 2^31 − 1 writes its next choice
  after membership removal deleted the row and the owner added the
  account back, even when a device with no pin wrote sequence 1 first.
- A revocation above 2^31 − 1 that verifies under the account key is
  refused, and writes no floor.
- Failure case 6: after a forged row at 2^31 − 1 is deleted, every device
  writes again, including an assistant panel or connect card left open
  while the row was there. After a genuine record there is deleted, a
  device holding its pin or floor at it cannot write a usable consent
  until its tabs are closed and all of its consent state for the project
  is cleared, and once that is done, a replay of the old allowance at
  2^31 − 1 asks rather than sends. A device whose floor alone is at
  2^31 − 1 still writes its next choice at one past its pin.
- A test pins what a re-MAC after a rotation does: it asks again, or, if
  the optional carry is accepted, it does not.
- Regression tests cover both kinds:
  - unit tests with real MAC'd records in `liveAgentConsent.test.ts` and
    in the assistant's grant and panel suites
    (`assistantConsentGrants.test.ts`, `AssistantPanel.consent.test.tsx`);
  - Playwright cases in `live-agent-connect.spec.ts` and
    `encrypted-assistant-consent.spec.ts` that replay the older record
    from a mocked route.
- ADR-024 is updated: this amendment (accepted 2026-12-06), and, with
  slice 4, the "AI assistant" section and the settled-decision row changed
  to "once per project on each device".

### Implementation outline

None of these slices needs a D1 migration.

1. **Local agent grant**, after #2740 merges:
   - grants and per-sequence floor keys in `liveAgentConsentStops.ts`;
   - `checkLiveAgentConsent` requires the grant;
   - the card shows the consent dialog when no grant matches;
   - Allow adopts or writes, and grants under the lock;
   - Settings writes floors when it verifies;
   - active sessions check the grant and floors before each incoming
     message and after sealing each outgoing result;
   - the unit and Playwright tests above.
2. **Assistant grant rule:** a revocation at the grant's sequence ends it,
   its floor is written before any refusal, a different record at the
   pinned sequence is refused, the Settings label, and the replay
   regression tests.

   Slice 3 ships before slices 1 and 2, or in the same change, for each
   kind: its signing cap, its Worker bound and its refusal of a record
   above C land no later than that kind's floor-first rule. Otherwise a
   client could still store a genuine revocation above C, which a browser
   with the refusal discards without ending its grant, or a browser
   without it could write a floor no admissible grant passes.

3. **A sequence ceiling for both kinds:** the client signs nothing above
   the ceiling, refuses a record above it before writing any floor, and
   takes its write floor from the latest read; the Worker admits only a
   rising sequence at most the ceiling. Includes the boundary tests above.
   No migration.
4. **Documentation:** the "AI assistant" section, the settled-decision
   row and `docs/ai-assistant.md` updated to the shipped behaviour, and the
   roadmap evidence fragment.
5. **Optional:** carry a grant across a re-MAC of exactly its record.

Candidate 1, if chosen instead, needs a D1 migration (a sealed ledger
column or table), and that needs the owner's approval.

### Review

Independent review of this amendment: `gpt-6.2-sol`, medium effort,
default tier, read-only, asked for an attack or lockout the recommended
design still allows. It reported three blocking and two non-blocking
findings. All five were verified against the code and are taken into the
text above:

1. A connected agent kept receiving results for up to 60 seconds after
   Settings verified a revocation, since its session re-verifies on a timer
   and listens only for stop marks. Sessions now check the grant and floors
   before every message.
2. A grant at sequence n+1 survived a revocation at the same sequence that
   a forking server kept from another device, and the assistant accepts a
   different record at the pinned sequence. Both are now part of the grant
   rule.
3. An unverifiable record's sequence could drive a device to MAC a record
   at the format's maximum, a lasting lockout. The client and Worker now
   bound the step.
4. (Non-blocking) A rotation asks again only once the re-MAC lands. The
   text now says so.
5. (Non-blocking) Candidate 3 substitutes fresh local consent for #2746's
   "learn of a revocation" line. Status now names that as part of the
   owner's decision.

A scoped re-check of the fixes for findings 1–3 (`gpt-6.2-sol`, medium
effort, default tier, read-only) reported three blocking findings. All
three were traced in #2740's code at a5003a434 and taken into the text
above:

1. With the same-sequence rule, the verifier refuses a conflicting
   revocation before it writes the pin, which is where the floor rises
   (`assistantConsent.ts`, the `overtaken` path). A grant at that sequence
   survived. A valid revocation now writes its inclusive floor before any
   refusal.
2. `RelayChannel.send` checks the channel before `session.seal`, and
   `close()` waits for a pending send, which then reaches `link.send`. A
   result checked before a revocation could leave after it. The session
   now checks after sealing, before the socket send.
3. The step bound left rows already at 2^32 − 1 locked for good. A
   recovery path above the reset ceiling was added.

A final scoped re-check (`gpt-6.2-sol`, medium effort) found three
blocking problems in that recovery path: the update triggers refuse a
reset, a reset under the same key revives older records, and a row at
exactly the ceiling could take a successor every browser refuses. The
owner then authorized the read-only count (see Status), which found no row
near the ceiling. The recovery was removed as out of scope, which retires
the first two problems. The third is answered by the Worker's upper bound,
so every sequence the Worker admits is one every browser accepts.

A scoped re-check of the owner-decision change (`gpt-6.2-sol`, high
effort, default tier) reported three blocking findings. All three held,
and all three came from two limits that change had added: a client cap
that followed an unverified sequence only within one step of what the
device verified, and a first-write limit of one step.

1. Two forged writes put the stored row more than a step ahead, and every
   device then refused to sign a successor. That was a lockout far below
   the ceiling.
2. Membership removal deletes the row (`e2eeProposals.ts`), so a returning
   member whose pin was above one step failed the first-write limit.
3. The cap checked the sequence the client read, not the one it signs, so
   it was off by one.

Both limits are removed. The client now follows the stored sequence up to
the ceiling, and the Worker admits a first write up to the ceiling. The
ceiling is the one hard bound, enforced the same way on both sides.

A re-check of that fix on `gpt-6.2-sol` was declined by the model's
cybersecurity safeguards. The same brief, unchanged, was rerun on
`gpt-daybreak-blue-latest` (high effort), which reported one blocking
finding. The step bound could still lock out a device below the ceiling:
after membership removal deleted the row, a device with no pin wrote
sequence 1 first, and a device whose pin a forged row had pushed up then
signed more than one step ahead. The owner chose option (a) on
2026-12-06: no step bound, and the ceiling as the only bound (see Status
and failure case 6).

A scoped re-check of that decision's text (`gpt-6.2-sol`, high effort,
default tier) reported two blocking and three non-blocking findings. All
five were errors or overstatements in the text, and all were fixed:

1. Failure case 6's clean-up list omitted the grant. A device that kept a
   grant at C could accept a replayed genuine allowance at C after
   recovery.
2. The floor-first rule for revocations did not say the ceiling check
   comes first. A record above C could have left a floor no admissible
   grant passes.
3. An open view could keep a cached unverified sequence at C after the
   row was deleted. The write floor now comes from the latest read.
4. A local agent's device can hold the floor at C without the pin.
   Recovery now covers either.
5. "Every device can always write a successor below C" held only for
   devices whose own pin is below C. The text is qualified.

A re-check of those fixes (`gpt-6.2-sol`, high effort, default tier)
reported two blocking and two non-blocking findings, again all errors in
the text, and all were fixed:

1. The signing rule counted "the records it verified", so a device whose
   floor alone was at C would have had to sign C + 1, contradicting
   failure case 6. As the code does today, the client signs one past the
   higher of its pin and the stored sequence it read; a grant floor never
   sets the signing sequence.
2. The assistant keeps a floor it could not store in the tab's memory, so
   clearing storage alone left an open tab unable to use a grant below C.
   Recovery now includes closing every tab.
3. The ceiling refusal now ships with the floor-first rule in slices 1 and
   2, not later in slice 3.
4. The round-trip claim now counts the extra read a view makes when its
   cached read would put a write above C.

A re-check of those fixes (`gpt-6.2-sol`, high effort, default tier)
reported two blocking and two non-blocking findings, all errors in the
text, and all were fixed:

1. With the ceiling refusal in slices 1 and 2 but the signing cap and
   Worker bound in slice 3, a client could store a genuine revocation
   above C that a browser with the refusal discards without ending its
   grant. Slice 3 now ships first, or with them, for each kind.
2. Clearing storage before closing tabs let an open tab finish a
   verification it read before the row was deleted and write the pin at C
   again. Tabs are now closed before the state is cleared.
3. The extra read also happens while the row is still at C. The
   round-trip text says so.
4. "As today" overstated the current signing input: `verify` reports a
   mismatched record's own sequence as the write floor. The text now says
   what the stored sequence is.

A re-check of those fixes (`gpt-6.2-sol`, high effort, default tier)
found the refresh and tab-closing fixes correct and reported two blocking
and one non-blocking finding. Both blocking findings fall within what the
owner accepted, so they are recorded as accepted residuals, not fixed:

1. A tab still running the version before the ceiling can sign a genuine
   revocation above C for a server that ignores the bound; an updated
   browser refuses it and keeps its grant. To that browser this is a
   withheld revocation: failure case 1 (freshness). Failure case 1 now
   says so.
2. A write at C delayed past the operator's deletion recreates the row at
   C: failure case 6 again. The recovery order now closes every affected
   device's tabs before the deletion, which narrows it.
3. (Non-blocking) The boundary guarantee now uses the stored sequence the
   read reports, which can include a mismatched record's own sequence.

## Amendment 2026-12-22: settings merge field by field

### Status

- **DECIDED (owner, 2026-12-22).** It replaces the rule of the
  [amendment of 2026-11-14](#amendment-2026-11-14-the-account-library-rule)
  that two devices which can both open the settings follow last-writer-wins
  on the whole settings, for encrypted and readable accounts alike.
- It changes the browser only: no Worker route, record format or D1 schema.

### Why

Every device uploaded its whole copy, so a device that had not seen a change
undid it with its next save. The sharing switch made that a security
problem: an owner turned **Project sharing** off, another tab or device
still showing it on saved an unrelated setting, and blocked collaborators
had their access to encrypted projects back (#3343 closed two of the ways).

### The rule

- **What a device's edits are.** Beside its copy of the settings, a device
  stores what the account held when it last took the account's settings, at
  which revision, and whose account it was (`base` in
  `openzcad-app-settings:v1`). Its edits are the fields that differ.
- **Every read merges.** Startup, sign-in, the refresh behind opening
  Settings, and the read after a conflict all take the account's settings as
  the new base, under this device's edits. The page shows the result, and
  only a page with edits left saves.
- **Every save names its base's revision.** An account that moved on since
  answers with a conflict, so nothing is sent before its change is merged,
  however long the device was offline.
- **The same field on two devices.** The later save wins. Turning sharing on
  again on purpose therefore works from any device.
- **An unanswered save.** It may have landed, so what it sent is kept beside
  the base until the device takes the account at a later revision: a field
  set back to its old value meanwhile is still an edit, and nothing is
  called saved.
- **Project sharing needs proof to go on.** Tabs of one browser share the
  stored copy, so a value found there does not say who chose it, or when.
  The browser therefore keeps the newest click on the switch beside the copy,
  one for each account (`openzcad-sharing-click:v1:` and the user ID). A save
  turns sharing on, over an account last read as off, only for a click "on"
  for that account that no answered save has settled, and that is stored now
  or was made in this very tab with nothing newer read from the account since.
  Any other "on" is dropped, and the page shows off. An entry that is
  missing, damaged or unreadable is no proof, nor is one in a storage that
  refuses writes. An "off" needs none: it is an edit until a save with it is
  answered, whichever tab clicked it. An answered save settles a click, and
  the switch then follows the account in every tab.
  An edit is what changed from the settings the page showed, so one made
  before the page shows newer settings carries no old switch along.
- **An "on" that may have been undone.** The click also lists the revisions
  named by unanswered saves. Once the account is past the one such a save
  would have left, sharing may have been on and been turned off since, so an
  account that has it off settles the click as undone. The switch then shows
  off, and turning it on again works. A refused save is taken off the list.
- **Another account.** Settings left on a device by one account, saved or
  not, never go to the next one that signs in there. That account's own
  settings replace them.
- **A device that took no account's settings yet** compares its copy with the
  defaults. Signing in with nothing changed there saves nothing. An account
  that holds no settings, at revision 0, receives the device's, changed or
  not.
- **Copies stored before this change** have no base. One in step with the
  account is its own base. An unsaved one is compared with what its account
  last held, as far as the device kept that, or else with the defaults (an
  earlier release's when every setting matches that one release); its
  sharing switch always with the default, on. So a stored "on" never
  outranks the account's "off", and a stored "off" is kept.
- **Sealed settings.** While a device cannot open the record, its base holds
  the readable part as the Worker has it and the device's own values for the
  rest. A locked save moves the readable part of the base, the sharing
  switch included, and leaves the rest pending. Once the record opens, the
  save seals only the fields that differ from the base over it.

### Limits

- A browser tab still running an earlier version uploads its whole copy
  until it reloads.
- A tab that opened with another tab's unsaved edit sends it too, even after
  that tab has undone it, for anything but the sharing switch.
- An "on" that never reached the account is still sent after another device
  turned sharing on and off, as the later save. So is one set back after an
  "off" whose answer was lost, when the account moved by one revision: that
  "off" may be either device's.
- An "on" that only restores what the tab last read from the account is no
  edit there, so an "off" saved meanwhile wins over it, by another tab too.
  So it is after turning sharing off, reloading before that save is
  answered, and turning it on again.
- An earlier version keeps no clicks: an "on" it left unsaved is dropped, and
  an "off" it left unsaved can be, as outdated.
- Some earlier releases had grid snap off by default. A copy does not say
  which release stored it, so snap off counts as chosen, and an untouched
  copy from one of those turns snap off in the account.
- A copy that matches an earlier release's defaults in every setting reads as
  untouched, also when its model or sidebar width was chosen on purpose. The
  first sign-in then takes the account's.
- A tab that stores its copy replaces an edit another tab left unsaved, other
  than a sharing "off". The edit is lost if that tab was closed.
- A list, such as the hidden relation glyphs, is one field.

## Amendment 2026-12-29 — authenticated consent renewal

The owner approved authenticated recovery of exhausted consent records and an
interruption for renewed per-device consent. This supersedes the terminal
lockout and operator row-deletion recovery policy in the 2026-12-06 amendment.
The common sequence ceiling remains C = 2³¹ − 1 for both consent kinds.

A version 2 consent carries `consentGeneration` and
`previousConsentGeneration` after its existing fields. These are consent
namespace identifiers, independent of MLS group generations and epochs. A
new generation has a fresh random 128-bit identifier. Its first record must
be Stop at sequence 1, naming the generation it replaces, or `legacy` for a
version 1 row. The next explicit Allow is a separate user action. A recovery
never grants access, including recovery from a genuine Stop at C.

Each write carries the existing account-record write statement and a listed
device signature. The statement's targets are `assistant-consent` (OZU code 3) and `live-agent-consent` (code 4). Its content hash binds the canonical
record and MAC, its expected revision is zero, and its account-key commitment
must match the current certified device list. Existing classical and hybrid
signature rules apply. Session authorization alone cannot advance a consent.
The browser still authenticates the record MAC. The service cannot manufacture
an Allow that the account key verifies.

Migration 0088 adds the two generation columns to each consent table. Existing
rows remain `legacy`. Within a generation the sequence rises strictly. A
change of generation requires a Stop at sequence 1 whose predecessor matches
the current row, with the same session and device-list fences as its write.
An exactly matching generation-start Stop can be retried after an uncertain
network outcome. A stale generation cannot replace the current one. This
migration does not change the project-document schema.

### Local retirement and grant checks

The upgraded client never authorizes a version 1 record or grant. It leaves
all legacy floor keys, pins, remembered conflicting records and Stops intact.
It does not enumerate or copy them. Explicit authenticated retirement starts
a new namespace with access stopped. This retains the effect of every old
minimum, including a floor-only C or C+1, until the user grants fresh access
in the new namespace. A fresh browser also renews before it can grant access.
Account reads alone cannot create a per-device grant.

One bounded state value per account, project and consent kind holds the exact
current generation, sequence, minimum, first remembered record, conflict flag
and pending renewal. Web Locks serialize its replacements. Settings publishes
a verified minimum before waiting for this lock. Allow at n requires at least
n, and Stop at n requires at least n+1. Above-C records are refused before
publishing a minimum.

The synchronous grant check additionally uses immutable prefix markers. Each
of 32 binary-prefix levels has 64 buckets. Collisions only refuse access.
They can require renewal earlier than C. Two reusable banks bound retained
markers to 4096 keys plus two health keys per consent scope across repeated
renewals and interrupted cleanup. The next generation uses the bank opposite
the still-live one. Only an already retired bank is initialized. Stale writers
only add the constant marker value, so a paused writer can conservatively
block a reused bank and cannot erase its current minimum. Keys are addressed
directly. Authorization never scans mutable storage indexes or prunes a live
bank. Total origin use also includes the number of consent scopes and retained
legacy state. Renewal count does not grow the new representation indefinitely.

A failed marker or health write blocks grants. An unknown network outcome
retains the exact pending Stop for retry after reload. The retry sends that
Stop while the account still holds the generation it names, or already holds
that Stop under the current account key. After another device's renewal or a
key change that Stop can never be stored, so a new one takes its place. A
renewal names the generation the service returns with the row, not the one in
its record: an earlier Worker, after a rollback or with a request in flight,
writes a version 1 record into a row that keeps its generation. If an exactly
matching Stop acknowledgement is received and local marker persistence then
fails, the client settles that acknowledged Stop as blocked while retaining
every minimum and conflict. A later explicit renewal can retire it after
storage works again. No failure clears a live minimum or turns a Stop into an
Allow.

Grants bind the committed record, generation, invalidation fence and local
click. A verified Stop invalidates old clicks synchronously. Higher pending
minima cannot be overwritten by lower observations. A conflicting record at
the remembered sequence stays blocked until explicit renewal. Key rotation
also asks again. Automatic grant carry or re-MAC carry is not implemented.
The assistant's request version includes the consent generation. Live-agent
incoming dispatch and outgoing post-seal checks retain the exact grant held
when the session was released.

### Version compatibility and limits

The updated Worker refuses legacy consent writes and honors only generated
consents for encrypted assistant requests. Its dispatch recheck includes the
generation. Updated relay claims require consent protocol 2. The relay's
Durable Object also refuses old paired slots in either direction, including
a durable re-read after asynchronous work and immediately before forwarding.
Lookup failure forwards nothing. An old cached or restored client must reload
to use these updated service paths.

These server checks are additional deployment defenses. They cannot impose
updated client logic on old JavaScript through an actively malicious old
server, control client-local paths that never cross the updated gates, or
recall data already disclosed. Users must reload old clients to obtain the
client repair. The new client's legacy retirement requires no origin-wide
inventory claim or consistent enumeration of old storage. Server withholding
and different-device freshness limits remain as documented by this ADR.

The focused regression coverage is in `consentGeneration.test.ts`,
`e2ee-consent-generations.test.ts`, the assistant and live-agent consent tests,
relay tests, and the encrypted-assistant/live-agent browser scenarios.

## Amendment 2026-12-29 — bounded encryption history

Every accepted epoch keeps a key archive and its Commit in D1 for good. They
sit outside the account's file storage allowance, so they have one of their
own.

- **Who pays.** Each archive row names the account that sent its epoch and
  the bytes the epoch keeps: the archive, the Commit message, a Welcome for
  each device it added, any growth of the group's GroupInfo and 1 KiB for the
  small rows. An account's history is
  the sum over the epochs it sent, in anyone's project. A member who fills
  theirs leaves the owner's alone.
- **The allowance** is a quarter of the plan's storage: 25 MiB on Free and
  256 MiB on Premium. It does not reduce file storage. New encrypted projects
  and Commits that add a person stop there with 413 `E2EE_HISTORY_QUOTA`.
- **The reserve** is 8 MiB more, for every other Commit and for group resets.
  A full account can still remove people and devices, leave, rotate and
  rejoin. Past the reserve those are refused too, until a project is deleted
  for good.
- **The pause.** From 6 GB of D1's 10 GB per database, new encrypted projects
  and added people answer 503 `E2EE_HISTORY_PAUSED`, and the Worker logs the
  size with every epoch it is sent. D1 reports the size with each query, so the
  check reads nothing extra.

The Worker checks before it stores anything, and again in the statement that
gates the epoch's batch. A refusal therefore stores nothing. The browser
drops the refused Commit, so an invitation that does not fit is not sent
again ahead of a removal that does.

Migration 0089 adds the two columns and an index that answers the sum by
itself. It counts existing epochs for their Commit's sender, or for the
project's owner once that Commit is gone. An earlier Worker leaves the
defaults, which count for nobody.

An epoch written by one account holds the whole tree, so a large project
costs each sender more per epoch. Seventeen members with one device each kept
5 to 19 KB per epoch in the tests.

**Departures.** One Commit settles every departure pending in its epoch, up
to the member cap, and its archive carries each one. A stored SelfRemove is
at most 2 KiB (they are about 190 bytes), so a whole membership's fit in one
archive.

## Amendment 2026-12-29 — encrypted library reads

The library requests the first four cards together, then up to 32 project
and epoch pairs per signed-in GET to `/api/e2ee/projects/shelf`. Each GET
spends one account read. After schema checks, two queries read bounded
cutoff statements and the requested rows. Each project must independently
pass the encrypted read rule, including owner-only trash access. Only the
caller's authority and project-key wrap are returned. Items over 64 KiB,
larger histories and missing rows fall back to individual reads. A page
holds at most 2 MiB of items plus JSON framing.

The response supplies untrusted inputs for one listing and account view.
Authority replay and epoch binding can open the same archive independently
from one read. Device lists, cutoffs, signatures, rollback pins and durable
format pins still gate publication. A new listing reads fresh authority and
membership, even in the same key session. Recovery and joins use the original
transport. A card whose batched records do not verify is checked once more
through the individual routes, which alone decide that it stays unverified.
Verified history is kept for the account view, not for one listing, so a
long history is replayed once. No additional plaintext is persisted.
