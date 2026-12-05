---
row: L21
---

B3 relay: `apps/web/worker/agentRelay.ts`, an `AgentRelay` Durable Object per slot and an `AgentRelayAccount` per account, in Durable Object storage. The shim opens `GET /api/agent-relay/slots/<slot>/shim` without an account (rate-limited per address, refused with `Origin`), bound to its first socket. One signed-in same-origin tab claims it within 5 minutes. Frames up to the protocol's 4 194 331-byte cap are forwarded unchanged and in order over hibernatable WebSockets, never stored or logged. The session ends on either close, 30 minutes idle, sign-out or a spent budget. D5 budgets: one concurrent session and 1 GiB a month on Free, three and 10 GiB on Premium. The server sees the slot id, the opening address, the claiming account, times and frame sizes. Tests: `test/agent-relay.test.ts`, `test/agent-relay-routes.test.ts` (PR #2720).
