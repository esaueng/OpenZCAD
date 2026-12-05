---
row: L14
---

`openzcad-mcp` builds into a checkout-free Node.js bundle using the verified
Remus Node entries and WASM modules. Its CLI and MCP handshake report the app
version, and CI drives the packaged server through a real offline MCP edit
(`test/agent-bridge-e2e.test.ts`).
