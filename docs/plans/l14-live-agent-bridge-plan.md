# Agent API next steps: packaging, the live bridge and a hosted connector

**Status:** accepted 2026-12-04. The owner approved the recommended default
for each [decision](#owner-decisions) (D1–D5). Track A lands under
[L14](../../ROADMAP.md#l14); Track B is [L21](../../ROADMAP.md#l21). It builds
on the [L14 agent API design](l14-agent-api-design.md), whose Phase 1 shipped
as `openzcad-mcp` ([apps/agent-bridge](../../apps/agent-bridge/README.md)).

## Summary

Phase 1 works and is well guarded, but few people can use it: it runs from a
repository checkout, edits an exported file instead of the open project, and
the edited file comes back as a copy. This plan proposes three tracks.

| Track                    | What it delivers                                                                                     | Security-posture change                                                   | Recommendation                |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------- |
| A. Packaged file server  | `openzcad-mcp` as a single download per release, with no checkout, `pnpm install` or Vite needed.    | None. Same process, same grants.                                          | Do it now.                    |
| B. Live workspace bridge | An agent works on the project open in the app: the user's selection, the preview, one undo step.     | Yes. A new relay route on the Worker that carries only ciphertext.        | Do it after A, via the relay. |
| C. Hosted connector      | A remote MCP endpoint for agent hosts that cannot launch a local process (web and mobile chat apps). | Yes. OAuth, and the Worker sees plaintext in transit (ADR-024 amendment). | Defer until B is measured.    |

The main design choice is in Track B. **The app tab runs the tools, and the
local process only carries messages.** `@openzcad/agent-api` is already
transport-free. Running it in the tab gives the agent the same preview, apply
path, edit lease and version fence the assistant uses. The process the agent
host launches becomes a small shim that relays MCP messages to the tab over a
paired, end-to-end encrypted channel. The recommended channel goes through a
Durable Object relay on the Worker. It needs no loopback listener and no CSP
change, it works in every browser including iPad, and the Worker only ever
sees ciphertext.

## What Phase 1 leaves unsolved

Each gap below comes from the Phase 1 README and design note:

1. **Install.** The launcher (`apps/agent-bridge/bin/openzcad-mcp.mjs`) runs
   TypeScript sources through Vite's module runner, so a user needs a clone,
   Node, pnpm and `pnpm install`. Almost no CAD user will do that.
2. **Round trip.** The user exports a `.openzcad` file, the agent edits it,
   and the user imports it back. The import opens as a project copy, so the
   edit leaves the cloud project, its collaborators and its version list
   behind.
3. **No context.** The agent cannot see what the user selected or what the
   viewport shows, so "fillet these edges" has to be spelled out in
   fingerprints.
4. **Missing operations.** Drawing-sheet operations need the Draw workspace
   state that only the app holds. Text features need the app's fonts.
5. **No undo through the API.** The user can undo only after importing the
   file.
6. **Platforms.** Windows is refused because the bridge cannot enforce its
   POSIX ownership checks there. iPad and phone users cannot run a local
   process at all.
7. **Version skew.** The server writes its own schema version, so the server
   and the app must be on the same release.

Track A fixes 1 and softens 7. Track B fixes 2–7 for users with the app open.
File mode stays the offline, no-account path.

## Track A: packaged file server

Keep the server unchanged and change only how it ships.

- **Build.** Add `pnpm --filter @openzcad/agent-bridge build`, a Vite SSR
  build that bundles the workspace packages into `dist/openzcad-mcp.mjs` and
  copies the pinned Remus WASM files beside it. Like every Vite build, it
  checks the installed Remus files against `remus-checksums.json` and refuses
  a `+local` overlay. The bundle loads the kernel through `remus-wasm`'s Node
  entry, as the launcher does today.
- **Guard.** `test/agent-bridge-e2e.test.ts` gains a variant that spawns the
  built bundle instead of the sources, under the same network tripwire. This
  catches a browser-only import pulled in through `aiPatchPreflight.ts` (the
  risk the design note names) in the artifact users actually run.
- **Identity.** `initialize` reports the app version
  (`YYYY.RELEASE.PATCH`, from [App versioning](../versioning.md)) in
  `serverInfo.version`. `openzcad-mcp --version` prints it, and the README
  tells users to match it to the app's About panel.
- **Distribution** (owner decision D1). Recommended: a release asset per app
  version, as a tarball and as an MCP Bundle (`.mcpb`) that hosts with bundle
  support install in one click. Publishing to npm (`npx openzcad-mcp`) is
  easier still, but it adds a public package name and a registry account to
  protect. Neither is set up today, and each is a new outward-facing channel.
- **Unchanged.** Scope flags, grants, limits, the no-network guarantee and the
  Windows refusal stay as they are.

Size: one PR for the build and test, one for the release wiring once D1 is
answered.

## Track B: live workspace bridge

### Shape

```
agent host ──stdio──▶ openzcad-mcp --live ══ encrypted frames ══▶ relay (Worker DO) ══▶ app tab
 (MCP JSON-RPC)          (shim: no kernel,                         (sees ciphertext,      (runs @openzcad/agent-api
                          no document)                              sizes and timing)       on the open project)
```

- **The tab is the tool server.** A `LiveAgentWorkspace` implements
  `AgentWorkspace` over the open project. `load` reads the command manager's
  document, `derive` uses the app's kernel worker, and `commit` goes through
  `commitCheckedPatch`, the path behind `applyPatch` in `App.tsx`. Viewer
  role, edit lease, Draw/Build mode and the version fence therefore apply
  unchanged, as the Phase 2 requirements in the design note demand. Because
  the tab runs the app's own code, version skew cannot happen.
- **Interface change.** `AgentWorkspace.commit(project, revision, next)`
  takes a finished document, which fits a file. The live adapter must commit
  a checked proposal through the app's path instead. Slice B1 changes the
  interface to `commit(project, revision, plan)`, where `plan` holds the
  preflight's commands and label. The file workspace keeps its own
  `CommandManager.runTransaction` inside its implementation. This changes an
  internal interface only.
- **The shim.** `openzcad-mcp --live` speaks MCP on stdio and encrypted
  frames to the relay. It loads no kernel and holds no document or account
  credentials, so it is a small bundle and needs no file grants. Windows works
  in live mode.
- **One project per session.** A session is bound to the project that was
  open when the user approved it. Switching projects pauses it: calls answer
  `paused`, and the agent cannot follow or open another project.

### Transport choice (owner decision D2)

| Option                                  | Reach                                                                                                                                                                          | New surface                                                                                                                                                      | Cost                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B-relay: encrypted relay via a DO** ★ | Every browser the app supports, including iPad Safari and the iPad and macOS shells. Agent host on any OS.                                                                     | A Worker route and Durable Object that forward opaque frames. `connect-src 'self'` already covers it.                                                            | Needs to be online. Relay traffic counts against L10 limits. A new channel protocol that needs crypto review. The server sees metadata (account, timing, frame sizes). |
| B-loopback: shim listens on 127.0.0.1   | Desktop browsers only, and per-browser behaviour must be verified: Chrome's Local Network Access permission prompt, Safari's handling of loopback from an HTTPS page. No iPad. | A loopback WebSocket listener, a CSP `connect-src` widening, origin checks, and port discovery. Any local process or web page can probe the port before pairing. | Works offline. Needs the same pairing crypto as the relay anyway.                                                                                                      |
| B-desktop: socket in the Tauri shell    | macOS desktop builds only, and [L06](../../ROADMAP.md#l06) distribution is Deferred.                                                                                           | A Unix socket in the app container, protected by file permissions.                                                                                               | Strongest local story, smallest audience. Only worth doing once L06 ships.                                                                                             |

Recommended: **B-relay**. It is the only option that reaches the platforms the
product is targeting now (browser beta, iPad), and it keeps ADR-024's rule
that the Worker holds only ciphertext. The tab executor and shim are
transport-agnostic, so B-desktop can be added later as a second pipe without
touching tools or crypto.

### Pairing and channel crypto

No new primitives. Everything below is built from `@openzcad/crypto`:
hybrid P-256 ECDH + ML-KEM-768 (as in [L20](../../ROADMAP.md#l20)), HKDF and
AES-256-GCM.

1. The agent calls `connect_workspace`, the only tool listed before pairing.
   The shim opens an unpaired relay slot. It gets a random 128-bit slot id
   and generates a 256-bit pairing secret that stays in memory.
2. The shim opens `https://<deployment>/agent-connect#<slot>.<secret>` with
   the OS opener. The secret is in the URL fragment, so it is never sent to
   the server or to the agent's model. A `BroadcastChannel` hands the request
   to an already open app tab when there is one.
3. The tab shows a connect card naming the project and the client's
   self-reported `clientInfo.name` (marked unverified). The user picks the
   scope there: Read, Preflight or Edit, defaulting to Preflight, as in file
   mode. The agent never chooses its scope.
4. The signed-in tab claims the slot. Both ends run a hybrid key exchange
   whose key schedule mixes in the pairing secret and the transcript. Without
   the fragment, the relay or anyone else cannot complete the handshake or
   read or forge frames.
5. Frames use direction-separated AES-256-GCM keys with strict sequence
   numbers. A replayed, reordered or truncated frame ends the session.
   Session keys exist only in memory on both ends, and no long-lived token is
   written to disk (a Phase 2 requirement in the design note).
6. **Fallback when the opener fails** (headless, remote or sandboxed host).
   `connect_workspace` answers with a short connect code (the slot id), the
   agent shows it, and the user enters it in the app's **Connect with a
   code**. That code passes through the model provider, so both ends derive
   a public pairing secret from the slot, and the user confirms a comparison
   code (`formatComparisonCode` over the transcript) in the app and in the
   agent host's own prompt (MCP elicitation) before any tool is listed. The
   protocol note's "Fallback pairing" section is normative. The pattern is
   the same as device approval.

After pairing, the shim sends `notifications/tools/list_changed`, and
`tools/list` returns the tools the user's chosen scope allows.

### Relay (Durable Object)

Implemented in B3 (`apps/web/worker/agentRelay.ts`): an `AgentRelay` object
per slot and an `AgentRelayAccount` object per account, both in Durable
Object storage (no D1 migration).

- **Unpaired slots** need no account. The shim draws the 128-bit slot id
  with the pairing (B2) and opens `GET /api/agent-relay/slots/<slot>/shim`
  as a WebSocket. Opening is rate-limited per client address with the
  existing API limiter (10 slots a minute) and refused to any request that
  carries `Origin`, so a web page cannot open a slot. A slot lives at most
  5 minutes unclaimed and is bound to the first shim socket. A second shim
  connection is refused, and an ended slot id stays refused for 24 hours so
  a leaked link cannot be replayed through a new shim.
- **The claim** (`GET /api/agent-relay/slots/<slot>/tab`) needs the app
  session from the app's own origin and the slot id from the fragment.
  Signed-out, cross-site and erasing-account requests are refused. One tab
  per slot. The relay then tells the shim `{"type":"paired"}` (the only text
  message it sends); the shim sends its `hello` only after that. Viewer and
  scope checks stay in the tab, which alone knows the project.
- **Forwarding only.** Hibernatable WebSockets. Binary messages go to the
  other end unchanged and in order; a text message or a frame before the
  claim ends the slot. No frame is stored or logged: storage holds the slot's
  lifecycle record and the account's live slot ids and monthly byte count.
  The frame cap is `AGENT_CHANNEL_MAX_FRAME_BYTES`, 4 194 331 bytes (the
  4 MiB payload cap plus the 27-byte header and tag), and a message shorter
  than the protocol's smallest (27 bytes) ends the slot. The session ends when
  either end closes, after 30 minutes without a frame, when the claiming
  sign-in ends (re-checked every 2 minutes) or when a budget runs out. The
  relay's close codes: 1000 peer closed, 4400 protocol, 4401 signed out,
  4408 expired or idle, 4413 frame too large, 4429 byte budget spent, 4503
  overloaded.
- **Budgets under [L10](../../ROADMAP.md#l10)** (D5), from the account tier:
  one concurrent session on Free and three on Premium, and a relay byte
  budget per UTC calendar month of 1 GiB on Free and 10 GiB on Premium, both
  directions counted, each frame at least 1 KiB so tiny frames are not free.
  A session reserves bytes from its account 8 MiB at a time and returns what
  it did not use when it ends. A reservation is never refunded into a month
  that has closed. The slot records each refund it owes in its own storage
  before offering it, and retries one its account does not acknowledge from
  its alarm (after one minute, doubling up to an hour) until the account
  does or the month closes; the slot's tombstone lasts until then. Each
  refund carries a random id the account applies once, so a retry never
  credits twice. If the runtime resets the slot's object and the tab
  socket's state is lost with it, that session's unspent reservation (at
  most 8 MiB plus one frame) still stays charged: what the session spent
  lives only with the socket, so the slot cannot know how much to return.
  Deleting the cloud profile or all cloud data clears the account's record
  at once, and nothing its ending sessions report starts it again.
- **Visible to the server:** the slot id, the address that opened the slot,
  the account that claimed it, connection times, and frame sizes and timing.
  The pairing secret never reaches the server. The privacy copy says so.

### In the app

- **Connected indicator.** A pill shows scope and client name, with a
  one-click Disconnect. Settings › AI lists active sessions.
- **Preflight is a preview.** `preflight_patch` runs through the app's own
  preview path, so the user sees the proposed geometry ghosted in the
  viewport while the agent reasons about it.
- **The user comes first.** While the user is in a gesture, an edit session
  or a kernel job, agent calls answer `busy` with `retryAfterMs`. Agent work
  never queues ahead of the user's own edits. The existing per-session token
  buckets and one-job gate stay.
- **Encrypted projects** (owner decision D3). Recommended: the live bridge
  requires the same per-project consent the assistant uses
  (`assistant-consent.ts`, MAC'd under the account key). The consent copy
  names the local agent instead of a provider route and says that what the
  agent's model receives cannot be recalled. Plaintext reaches only the
  user's own machine, never the Worker.
- **Collaboration.** An agent change is the user's change: one
  "Apply agent patch" step under the user's edit lease. Collaborators see it
  as they see any edit.

### Live-only tools

Each of these needs the open workspace, so file mode does not get it:

| Tool                | Scope     | Does                                                                                                                                                                                    |
| ------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_selection`     | read      | The active selection as the digest's stable face and edge fingerprints, so the agent can resolve "these edges".                                                                         |
| `get_view_image`    | read      | The current viewport as a bounded PNG (MCP image content): longer side at most 1024 px, at most 2 MiB, refused rather than exceeded (B6). An encrypted project's consent copy lists it. |
| `undo_agent_change` | edit      | Undoes the agent's own last transaction, and only while it is still the newest history entry. Otherwise refuses with `conflict`.                                                        |
| Drawing operations  | preflight | The drawing-sheet proposals Phase 1 refuses. They run through `preflightDrawingPatch` with the Draw workspace state the tab holds.                                                      |

### Threat model

| Who                                                              | Could try                                                          | Stopped by                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Worker operator or a network observer                        | Read or inject tool traffic.                                       | Keys come from a secret the server never sees. It sees metadata only. The general web-E2EE caveat that the server serves the app's code is unchanged ([ADR-024](../adrs/ADR-024-end-to-end-encrypted-projects.md)). |
| A web page                                                       | Probe or drive the bridge.                                         | There is no loopback listener. A claim needs the app session and the fragment secret.                                                                                                                               |
| A leaked connect link                                            | Attach to the user's project.                                      | Single use, a 5-minute unpaired lifetime, bound to the first shim socket, and the tab's connect card still needs the user's approval.                                                                               |
| The agent's model, or text in the project that prompt-injects it | Widen scope, reach another project, or make a large silent change. | Scope is chosen in the app. The session is bound to one project. Exact preflight, one undo step, the visible indicator, and `undo_agent_change` limited to the agent's own newest step.                             |
| The model provider, on the fallback code path                    | Learn the connect code.                                            | The comparison-code confirmation, and the slot is bound to the first shim.                                                                                                                                          |
| Another local process running as the user                        | Join the session.                                                  | It needs the in-memory secret. Like file mode, anything running as the user can already read that user's files and browser profile, so this is not a goal.                                                          |

### Slices

Each slice is its own PR. B2 and B3 also need the independent security review
under the repository's review rules, and the channel protocol belongs in the
L11 outside reviewer's scope.

| Slice | Delivers                                                                                                                                                                  | Evidence                                                                                                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0    | Spike, not merged as product: relay round-trip latency, hibernation behaviour, the `BroadcastChannel` handoff, and WebSocket behaviour in iPad Safari and the iPad shell. | Measurements written into this note.                                                                                                                                                                  |
| B1    | `LiveAgentWorkspace`, the `commit(plan)` interface change, and an in-process test pipe compiled only into `VITE_E2E=1` builds.                                            | `agent-api.test.ts`. A `@ci-smoke` Playwright spec over the test pipe: digest, preflight shown as a preview, apply, one undo, and a viewer-role refusal.                                              |
| B2    | `packages/crypto/src/agent-channel.ts`: handshake, frame keys, sequence checks and the comparison code.                                                                   | Known-answer vectors, tamper, replay and reorder refusals, and a fuzz test in the style of `fuzz.test.ts`.                                                                                            |
| B3    | Relay Durable Object and Worker routes: slots, claim, caps and budgets.                                                                                                   | Worker tests: an expired or double-bound slot, an unauthenticated claim, the frame cap, a test that no frame is persisted, and the account budget.                                                    |
| B4    | `openzcad-mcp --live`, `connect_workspace` and `tools/list_changed`. Packaged by Track A.                                                                                 | An end-to-end test that spawns the shim against a local `wrangler dev` and a Playwright tab, pairs through the fragment URL, and runs a real edit under a tripwire that allows only the relay origin. |
| B5    | Connect card, scope choice, indicator, Disconnect, the session list, and encrypted-project consent (a new copy version).                                                  | Component tests, CSS class coverage, and a consent test that the tab sends nothing before consent.                                                                                                    |
| B6    | `get_selection`, `get_view_image`, `undo_agent_change` and drawing operations. README and `docs/ai-assistant.md` updated.                                                 | `agent-api.test.ts` and a Playwright spec for selection, the image bound and undo refusal after a user edit.                                                                                          |

## Track C: hosted connector (deferred)

Agent hosts that run in a browser or on a phone cannot launch a local
process. They expect a remote MCP endpoint (Streamable HTTP) with OAuth 2.1
under the MCP authorization specification. OpenZCAD could serve one at
`https://<deployment>/mcp` and execute tools in the user's open tab through
the Track B relay. Two things make this a separate decision (D4):

- **ADR-024.** The Worker would terminate the MCP connection and see tool
  results in plaintext in transit. The built-in assistant already does this
  for its provider route, under per-project consent, so there is precedent,
  but it needs a written ADR-024 amendment and the outside reviewer's
  agreement.
- **Authorization server.** OpenZCAD's identity is email-code
  ([ADR-012](../adrs/ADR-012-email-code-identity.md)). Acting as an OAuth
  authorization server for third-party clients (dynamic registration or
  client metadata documents, consent screens, token revocation) is a new
  authentication surface.

Recommended: decide C after B has users and measurements. B's tab executor
and relay are the parts C would reuse.

## Owner decisions

Answered 2026-12-04: the owner approved every recommendation below.

| ID  | Decision                                         | Recommendation (default)                                                                                                                          |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | How the packaged file server ships               | A release asset and `.mcpb` per app version. npm publishing stays off until asked for.                                                            |
| D2  | Live-bridge transport (the L14 Phase 2 decision) | B-relay through a Durable Object. B-desktop later, with L06.                                                                                      |
| D3  | Live bridge on encrypted projects                | Allowed with per-project consent, as the assistant does.                                                                                          |
| D4  | Hosted connector                                 | Deferred until B ships.                                                                                                                           |
| D5  | Plan limits for live sessions                    | Available on Free and Premium, as file mode is. One concurrent session on Free, three on Premium, plus a relay byte budget per account under L10. |

With D2 answered, the live bridge is roadmap row [L21](../../ROADMAP.md#l21),
and the Phase 2 decision has left the owner's waiting list. Track A lands
under L14 as evidence fragments, without a new row.

## Open questions for the spike

- Whether hibernatable WebSockets on the relay keep request latency low
  enough for an agent loop that makes many small calls. The target is under
  150 ms added per round trip on a typical connection.
- Whether the OS opener and the `BroadcastChannel` handoff reliably reach an
  existing tab. This depends on which browser is the user's default. In the
  iPad and macOS shells, a universal link may be needed instead.
- How large `get_view_image` can be before hosts reject it, and whether a
  fixed 1024 px long edge is enough for models to read the geometry. B6
  fixed the bound at a 1024 px longer side and 2 MiB of PNG (about 2.7 MiB
  as base64, inside the relay's 4 MiB frame); what hosts accept is still to
  be checked in B4's end-to-end test.
