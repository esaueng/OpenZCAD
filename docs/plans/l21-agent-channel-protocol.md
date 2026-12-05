# Live agent bridge: channel protocol, version 1

**Status:** implemented in `packages/crypto/src/agent-channel.ts`, slice B2 of
roadmap row [L21](../../ROADMAP.md#l21). The relay (B3) carries it,
`openzcad-mcp --live` and the tab's pipe (`relayAgentPipe.ts`, B4) speak it,
and the connect card (B5) shows its comparison code.
The design that motivates it is
[Agent API next steps](l14-live-agent-bridge-plan.md), sections "Pairing and
channel crypto", "Relay" and "Threat model". This note is the normative
description for review, including by the L11 outside reviewer. Where it and
the code disagree, that is a bug in one of them.

## Purpose and parties

The channel carries MCP JSON-RPC messages between two endpoints that belong
to one user:

- **shim**: `openzcad-mcp --live`, the Node process an agent host launches.
  It creates the pairing.
- **tab**: the signed-in OpenZCAD app tab that runs the tools.

A **relay** (a Durable Object on the Worker) forwards opaque bytes between
them. It must be unable to read, forge, replay, reorder, drop undetected or
reflect any message. It can still see metadata (who claimed the slot, timing,
sizes) and can always cut the connection (denial of service is out of scope).

## Primitives

Only primitives `@openzcad/crypto` already uses. No new dependency:

| Use                | Primitive                                              |
| ------------------ | ------------------------------------------------------ |
| Classical exchange | ECDH on P-256 (WebCrypto), ephemeral on both sides     |
| Post-quantum KEM   | ML-KEM-768 (FIPS 203, `@noble/post-quantum` 0.7.1)     |
| Key schedule       | HKDF-SHA256 (WebCrypto)                                |
| Transcript, code   | SHA-256 (WebCrypto)                                    |
| Frames             | AES-256-GCM, 96-bit IV, 128-bit tag (WebCrypto)        |
| Randomness         | `crypto.getRandomValues` (tests inject a fixed source) |

**Curve choice.** The plan text says "X25519 + ML-KEM-768 (as in L20)". L20's
Seal 2 actually pairs ML-KEM-768 with **ECDH P-256**
([ADR-024, post-quantum amendment](../adrs/ADR-024-end-to-end-encrypted-projects.md#amendment-2026-12-02-post-quantum-migration)),
and P-256 is the only curve the package uses. This protocol follows L20, so it
reuses the package's validated P-256 import and ECDH helpers and needs no
curve new to the package or to older WebKit. The hybrid's classical half is
replaceable only by a new protocol version.

## Notation

- `‖` is byte concatenation. Integers are big-endian.
- `L("x")` is the UTF-8 string `OpenZCAD E2EE x`, the package's
  domain-separation convention (`label()` in `bytes.ts`).
- `HKDF(ikm, salt, info, n)` is RFC 5869 HKDF-SHA256 (Extract, then Expand to
  `n` bytes).

## Pairing

The shim draws a pairing `P = (slot, secret)`:

- `slot`: 16 random bytes. It names the relay slot. The relay sees it.
- `secret`: 32 random bytes (256 bits). Only the two endpoints ever hold it.
  An all-zero secret is refused (a guard against an unfilled buffer).

The shim passes the pairing to the tab in a URL fragment, which browsers do
not send to servers:

```
https://<deployment>/agent-connect#<base64url(slot)>.<base64url(secret)>
```

Both parts are unpadded base64url: 22 and 43 characters. A parser accepts only
the canonical encoding (the unused low bits of the last character are zero),
an optional leading `#`, and exactly that length.

The one other way to pair is the fallback connect code (section
[Fallback pairing](#fallback-pairing)), where the secret is derived from the
slot and the comparison code authenticates the session instead.

## Handshake

Three messages, always in this order:

```
shim                                       tab
 hello  = 01 01 01 ‖ E_s ‖ ek        ──▶
                                     ◀──   reply  = 01 02 02 ‖ E_t ‖ ct ‖ C_tab
 finish = 01 03 01 ‖ C_shim          ──▶
```

### Messages

Every message starts with `version ‖ type ‖ sender role`, one byte each.
Version is `0x01`. The roles are shim `0x01` and tab `0x02`.

| Message  | Type   | Sender | Body after the 3-byte prefix                                                             | Total      |
| -------- | ------ | ------ | ---------------------------------------------------------------------------------------- | ---------- |
| `hello`  | `0x01` | shim   | `E_s` (65: uncompressed P-256 point) ‖ `ek` (1184: ML-KEM-768 encapsulation key)         | 1252 bytes |
| `reply`  | `0x02` | tab    | `E_t` (65: uncompressed P-256 point) ‖ `ct` (1088: ML-KEM-768 ciphertext) ‖ `C_tab` (32) | 1188 bytes |
| `finish` | `0x03` | shim   | `C_shim` (32)                                                                            | 35 bytes   |
| data     | `0x10` | either | `seq` (u64) ‖ AES-GCM ciphertext and tag                                                 | 27 + n     |
| close    | `0x11` | either | `seq` (u64) ‖ AES-GCM tag (empty plaintext)                                              | 27 bytes   |

`reply_body` is the first 1156 bytes of `reply`, everything before `C_tab`.

### Steps

1. **shim** generates an ephemeral P-256 pair `(e_s, E_s)` and an ML-KEM-768
   key pair from a fresh 64-byte seed `d ‖ z`, then sends `hello`.
2. **tab** checks `hello` (see [Processing order](#processing-order)), checks
   that `E_s` is a valid P-256 point and that `ek` passes the FIPS 203 §7.2
   encapsulation-key check. It generates `(e_t, E_t)`, computes
   `ss_ecdh = ECDH(e_t, E_s)` (32 bytes) and
   `(ct, ss_kem) = ML-KEM.Encaps(ek, m)` with fresh 32-byte `m`. It derives
   the keys below and sends `reply`.
3. **shim** checks `reply`, computes `ss_ecdh = ECDH(e_s, E_t)` and
   `ss_kem = ML-KEM.Decaps(ct)`, derives the keys and compares `C_tab` in
   constant time. On a match it sends `finish` and its session is open.
   Otherwise: `pairing-failed`.
4. **tab** compares `C_shim` in constant time. On a match its session is
   open. Otherwise: `pairing-failed`.

A decapsulation of a substituted `ct` yields ML-KEM's implicit-rejection
secret, so it surfaces as `pairing-failed` in step 3, not as a parse error.

Each handshake object is single use. A second `finish` or `confirm` call, or
any call after a refusal, is refused as `closed`.

### Key schedule

```
TH   = SHA-256( L("v1 agent channel transcript") ‖ slot ‖ hello ‖ reply_body )
IKM  = ss_ecdh ‖ ss_kem ‖ secret                                (96 bytes)

out(label, n) = HKDF(IKM, salt = TH, info = L("v1 agent channel " ‖ label) ‖ TH, n)

C_shim        = out("shim confirm", 32)
C_tab         = out("tab confirm", 32)
K_shim→tab    = out("shim to tab key", 32)     AES-256-GCM key
K_tab→shim    = out("tab to shim key", 32)     AES-256-GCM key
IV_shim→tab   = out("shim to tab iv", 12)
IV_tab→shim   = out("tab to shim iv", 12)
```

- IKM puts the two shared secrets in Seal 2's order (ECDH, then ML-KEM) and
  appends the pairing secret. The session stays confidential if either
  P-256 or ML-KEM-768 holds, and nobody without `secret` can derive any
  output even with both shared secrets.
- `TH` binds the slot (not sent, both sides know it), both ephemeral ECDH
  keys, the full encapsulation key and the ciphertext, all version, type
  and role bytes. It is both the salt and part of every `info`, so binding
  the transcript does not depend on HKDF-Extract's handling of a salt the
  peer partly chose; Expand under the secret PRK binds it as well (the
  TLS 1.3 pattern).
- Each output has its own label. The two confirmation tags differ by role,
  so neither side's tag can be reflected as the other's.
- AES keys are derived with `deriveKey` as non-extractable `CryptoKey`s.
  Confirmation tags and IV bases are byte arrays that the code wipes once
  they are no longer needed.

## Frames

After the handshake each side sends frames with its own direction's key.

```
header = 01 ‖ type ‖ sender role ‖ seq (u64)                   11 bytes
IV     = IV_dir XOR (00 00 00 00 ‖ seq)                       12 bytes
AAD    = L("v1 agent channel frame") ‖ header
frame  = header ‖ AES-256-GCM(K_dir, IV, AAD, payload)
```

- `seq` starts at 0 in each direction and increases by one for every frame,
  data and close alike. A key never sees an IV twice. The sender refuses to
  go past 2⁵³ − 1 (`closed`); a real session never gets near that.
- **Payload cap.** A data payload is at most 4 MiB (4 194 304 bytes). A
  frame is therefore at most 4 194 331 bytes
  (`AGENT_CHANNEL_MAX_FRAME_BYTES`). The relay (B3) must forward frames up to
  that size: the plan's "4 MiB frame cap" is the payload cap plus this
  overhead.
- **Close.** A close frame (type `0x11`) authenticates an empty plaintext
  and ends the sender's direction. After sending one, a side seals nothing
  more. After receiving one, a side accepts no more frames: a frame after
  the peer's close is refused as `closed` and, like any refusal of a
  received message, ends both directions. The session has ended once both
  directions have closed.
- **Truncation.** When the transport ends, the endpoint calls
  `transportEnded()`. Sending stops at once: a later `seal` or `close`, and
  a `seal` whose encryption is still in flight, is refused as `closed`.
  The truncation check is queued behind every `open` already called, so a
  close frame still being authenticated when the socket closes counts.
  Unless one of those frames was the peer's close, it is refused as
  `truncated`. An attacker who cuts the stream can therefore stop the
  session but cannot make a cut look like an orderly end.
- **Order.** `seal`/`close` assign sequence numbers in call order and
  `open` processes frames in call order, even when calls overlap, so
  concurrent use cannot reorder frames by itself. A `seal` whose encryption
  was in flight when a refusal ended the session is refused as `closed`:
  no frame produced after the end reaches the caller.

### Processing order

A received **handshake message** is checked in this order, and the first
failure is the refusal:

1. version byte is `0x01`, else `unsupported-version`;
2. type is the one expected at this step, else `unexpected-message`;
3. sender role is the peer's, else `wrong-role`;
4. exact length of that type, else `malformed`;
5. the public values are valid (a P-256 point; a FIPS 203 §7.2 key), else
   `malformed`;
6. key confirmation, else `pairing-failed`.

A received **frame** is checked in this order:

1. session not ended and the peer has not closed, else `closed`;
2. at most `AGENT_CHANNEL_MAX_FRAME_BYTES`, checked before anything is
   copied or decrypted, else `oversized`;
3. at least 3 bytes, else `malformed`;
4. version `0x01`, else `unsupported-version`;
5. type data or close, else `unexpected-message` (including a late
   handshake message);
6. sender role is the peer's, else `wrong-role` (a frame reflected back to
   its sender);
7. at least 27 bytes (header and tag), else `malformed`;
8. `seq` below the next expected value is `replayed`; above it is
   `reordered` (a dropped or reordered frame);
9. AES-GCM authentication, else `tampered`;
10. a close frame with a non-empty plaintext is `malformed`.

The checks before step 9 read only the unauthenticated header. A relay that
edits a header byte gets a refusal of one kind or another. All of them end
the session, so the label only helps diagnosis.

## Refusals

Every refusal is an `AgentChannelError`, a subclass of the package's
`E2eeError`. `refusal` holds the channel reason and `code` the closest
generic code. **Any refusal of a received message ends the session in both
directions.** Its keys are dropped, and every later call is refused as
`closed` with the original refusal as `cause`. The relay connection should
then be closed and a new pairing started.

| `refusal`             | `code`                  | Raised when                                                           | Ends the session                |
| --------------------- | ----------------------- | --------------------------------------------------------------------- | ------------------------------- |
| `malformed`           | `malformed`             | Wrong length or layout, invalid public value, bad fragment            | Yes                             |
| `unsupported-version` | `unsupported-version`   | Version byte other than `0x01`                                        | Yes                             |
| `unexpected-message`  | `context-mismatch`      | A message type out of place                                           | Yes                             |
| `wrong-role`          | `context-mismatch`      | A message that claims the receiver's own role                         | Yes                             |
| `pairing-failed`      | `authentication-failed` | Key confirmation mismatch: another secret, slot or transcript         | Yes (the handshake)             |
| `tampered`            | `authentication-failed` | AES-GCM refused the frame                                             | Yes                             |
| `replayed`            | `context-mismatch`      | `seq` already received                                                | Yes                             |
| `reordered`           | `context-mismatch`      | `seq` ahead of the next expected (a frame is missing or out of order) | Yes                             |
| `oversized`           | `limit-exceeded`        | A received frame over the cap; or `seal` of a payload over 4 MiB      | Received: yes. Local `seal`: no |
| `truncated`           | `aborted`               | Transport ended without the peer's close                              | Yes                             |
| `closed`              | `aborted`               | Use after the session, direction or handshake ended                   | (already ended)                 |

Refusing an oversized payload in `seal` sends nothing, so the session stays
open and the caller can answer with a tool error instead. A caller bug (a
non-`Uint8Array` argument, a pairing of the wrong size) is a plain
`E2eeError` with code `invalid-argument`, and nothing was sent or received.

## Comparison code

Each session exposes

```
H_cmp = SHA-256( L("v1 agent channel comparison") ‖ TH )
code  = formatComparisonCode(H_cmp)       40 digits in eight groups of five
```

The two ends show the same code exactly when they completed the handshake
with each other. The code depends only on public transcript values, not on
the secret. It is meant for the plan's fallback path, where the connect code
went through the agent's model and a party who knows `secret` might sit in
the middle:

- A man in the middle runs two handshakes, one with each end. Each transcript
  contains fresh ephemeral values that an honest end chose after the
  attacker's earlier messages were fixed. To make the two codes match, the
  attacker has to hit a fixed 133-bit value (a second preimage), not find a
  collision. That is why the code needs no commit-and-reveal step, unlike
  the 6-digit device approval code.
- On the fallback path the attacker may impersonate either end, and key
  confirmation succeeds against it because it knows `secret`. **Both ends
  therefore hold all tool traffic until the user has confirmed the code on
  that end.** The tab lists no tools and acts on no frame. The shim sends no
  MCP request, forwards no result and answers the agent host only with a
  "waiting for confirmation" state. Confirming on one end does not release
  the other.
- The shim's copy of the code must reach the user by a path the model does
  not control (stderr, the host's UI). Otherwise the attacker controls both
  what the user is shown and the shim's gate. B4/B5 implement these gates;
  this module provides the code but cannot enforce where it is displayed.

On the primary path (the OS opener, the fragment never leaves the user's
machine), only the two ends know `secret`. Key confirmation alone then
stops a relay man in the middle.

## Fallback pairing

When the shim cannot open a browser (a headless, remote or sandboxed host),
it pairs with a **connect code** instead of a link. The connect code is the
slot id alone, as the same 22 base64url characters. The shim returns it in
`connect_workspace`'s answer, the agent shows it to the user, and the user
enters it in the app. Both ends then use

```
secret_fb = SHA-256( L("v1 agent channel fallback secret") ‖ slot )
```

(`deriveAgentChannelFallbackPairing`) as the pairing secret, and the
handshake and frames are unchanged.

The connect code always passes through the agent's model provider, so on
this path a secret could not stay secret whatever it was. `secret_fb` is
public, and key confirmation then proves only that both ends ran the same
handshake, not who the other end is. **The comparison code is the only
authentication on this path**, and the rule of the previous section applies
without exception: each end holds all tool traffic until the user has
confirmed the code on that end.

- The tab (`openRelayAgentPipe` with `secret: null`) returns the code for
  the connect card, hands no message to the session and sends none until
  `confirm()`.
- The shim writes the code to stderr (the server log) and asks the user
  through an MCP `elicitation/create` request, which the host shows in its
  own interface and the model neither sees nor answers. It sends no MCP
  request to the tab, and so lists no tool, until the user accepts. A host
  without elicitation support gets a refusal instead of this path: the shim
  has no channel to the user that the model does not control.

What this costs, compared with a connect code that also carried a random
secret: a relay that also learns nothing from the model provider could run
the man in the middle by itself, rather than only together with the
provider. In both designs the comparison code is what stops it, and the
attacker still has to hit a 133-bit second preimage. The derived secret
differs from every link pairing's secret, so a link's handshake never
verifies against a fallback one on the same slot.

## Security properties

| Threat (plan, Threat model)                          | Property                                                                                                                                                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Worker operator or network observer reads traffic    | Keys depend on `secret`, which the server never receives, and on both ephemeral exchanges. Confidential while either P-256 or ML-KEM-768 holds ("harvest now, decrypt later" needs both broken _and_ the secret).  |
| Relay injects, forges, replays, reorders or reflects | AEAD under direction-separated keys, `seq` in the IV and the AAD, the role byte in the AAD, and strict sequence checks. Each is refused and ends the session.                                                      |
| Relay silently truncates                             | `transportEnded()` without an authenticated close is `truncated`.                                                                                                                                                  |
| Relay completes a handshake without the secret       | It cannot produce `C_tab` or `C_shim`: `pairing-failed` on the side that checks first.                                                                                                                             |
| Cross-session or cross-slot confusion                | `TH` binds the slot and both sides' fresh ephemerals. Keys and tags from one session do not verify in another (tested with the same secret).                                                                       |
| Secret later leaked                                  | Past sessions stay confidential (forward secrecy from the ephemeral ECDH and ML-KEM keys). A leaked secret together with an active relay attack allows a man in the middle, which the comparison code detects.     |
| Key material persisted                               | Session objects keep keys in private fields. `JSON.stringify` or `structuredClone` of a session yields only `role` and `comparisonCode`. AES keys are non-extractable. Secret bytes are wiped after the handshake. |

**Not covered by B2:** relay metadata (account, timing, sizes), denial of
service, a compromised endpoint (anything running as the user can already
read the user's files and browser profile), and the general web-E2EE caveat
that the server serves the tab's code (ADR-024). There is no rekeying within
a session: one key per direction, bounded by the relay's 30-minute idle
lifetime and the 4 MiB frame cap, stays far inside AES-GCM's limits for
counter IVs. A session that needs more re-pairs.

## API (`@openzcad/crypto/post-quantum`)

The channel uses ML-KEM, so it is exported from the post-quantum entry and
stays out of the package index.

```ts
generateAgentChannelPairing(): AgentChannelPairing          // shim
formatAgentChannelFragment(p): string                       // shim
parseAgentChannelFragment(text): AgentChannelPairing        // tab
deriveAgentChannelFallbackPairing(slot) → pairing           // both, fallback
startAgentChannelShim(p) → { hello, handshake }             // shim, step 1
acceptAgentChannelTab(p, hello) → { reply, handshake }      // tab, step 2
handshake.finish(reply) → { finish, session }               // shim, step 3
handshake.confirm(finish) → session                         // tab, step 4
session.seal(payload) / close() / open(frame) / transportEnded()
session.comparisonCode / comparisonHash() / role / ended
```

`startAgentChannelShimWith` and `acceptAgentChannelTabWith` take the
ephemeral P-256 pair and a random source for known-answer tests. They are
internal (`@internal`) and not exported from any entry, and
`public-api.test.ts` checks that.

## Evidence

- `agent-channel.test.ts`:
  - known-answer vectors from fixed ephemerals and randomness, re-derived
    independently from this note with raw WebCrypto and the ML-KEM library;
  - a wrong secret, a wrong slot and a foreign `finish`;
  - a man in the middle who knows the secret (different codes);
  - tampered, reflected, newer-version and out-of-place handshake messages;
  - replay, reorder and a dropped frame;
  - a cut frame and a transport end without a close;
  - reflection and relabelling;
  - every header bit and one bit per ciphertext byte;
  - the 4 MiB cap at both ends;
  - order under concurrent calls;
  - shutdown and refusal races: a close frame still opening when the
    transport ends, a seal in flight during a refusal, and a frame after
    the peer's close;
  - no key material in serialized sessions;
  - fragment canonicality;
  - the fallback pairing's derived secret, re-derived from this note, and a
    link handshake refused against a fallback one on the same slot.
- `fuzz.test.ts`, "agent channel fuzzing": seeded mutations of all three
  handshake messages, data and close frames, and fragments. Each is accepted
  only when unchanged and otherwise refused with an `AgentChannelError`.
- `browser/scenarios.ts`: a pairing scenario and the fixed vectors, run in
  Chromium, WebKit and Firefox (`pnpm --filter @openzcad/crypto test:browser`)
  and in Node by `test/crypto-browser-scenarios.test.ts`.
- `public-api.test.ts`: the export list, and the index never reaching
  `agent-channel`.

## Open items for later slices

- **B3 (relay):** forward frames up to `AGENT_CHANNEL_MAX_FRAME_BYTES` and
  handshake messages of 1252, 1188 and 35 bytes. Never store frames. The
  relay sees the slot id and must not be given the fragment.
- **B4 (shim), done:** the pairing stays in memory only (the secret's
  buffers are wiped after the handshake; the link string is passed only to
  the OS opener). `transportEnded()` runs when the relay socket closes. On
  the fallback path the code goes to stderr and an elicitation prompt, and
  no tool traffic flows until the user accepts it there.
- **B5 (tab):** list tools only after `confirm` resolves and, on the
  fallback path, only after the user confirms the comparison code.
