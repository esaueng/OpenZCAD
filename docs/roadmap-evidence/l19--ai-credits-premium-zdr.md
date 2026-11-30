---
row: L19
---

Monthly AI credits and Premium's private AI route: Free 25 and Premium 250
credits a month (UTC, 1 a message, 3 with drawings), charged at admission in
the burst guard's D1 batch (migration `0070_ai_credits.sql`), one free retry per
message bound by request id and enforced by the Worker, automatic refunds for
provider failures after the retry and a capped browser refund for a preflight
failure after it, Premium's hidden $1.50 monthly spend ceiling from reported
`usage.cost`, and Premium pinned to zero-data-retention endpoints (Inkling 2
Mini on `primeintellect/flex`, MiniMax M3.1 Flash on `inferact-vllm/nvfp4` for
the provider-failure retry) with a 45 s stream idle watchdog; the assistant
panel shows credits left and the reset date, and About › Plans gains the AI
credits and Private AI rows (`assistant-credits.test.ts`,
`assistant-premium-routing.test.ts`, `assistant-retry.test.ts`,
`plan-allowances.test.ts`, `AssistantPanel.credits.test.tsx`;
docs/ai-assistant.md).
