# AI assistant (experimental)

An optional console assistant turns plain-language requests into reviewable document patches. It is experimental and entirely optional — the workspace is fully functional without it. Provider-backed requests stay dormant until a provider key is configured; verified local recipes remain available without one.

For agents you run yourself, see the local [agent API](../apps/agent-bridge/README.md) (`openzcad-mcp`) and [history text and scripts](scripting.md). Both submit the same validated patch operations and exact preflight the assistant uses.

## Using it

Enable the assistant in **Settings → AI**. Its conversation opens above the bottom prompt, leaving the model at full width; `Ctrl/Cmd+J` toggles it. Plain-language input asks the assistant, while `/` lists commands. Click outside the conversation to tuck it away; the prompt indicates work in progress and unread replies. Each project's thread — what was asked, what the assistant asked back, and which proposals were applied or rejected — is kept on the device and read back when the project reopens, so the scrollback is a record rather than a session.

The built-in assistant (NVIDIA Nemotron 3.5 Super VL, free, through OpenRouter) uses the Responses API with native schema enforcement; a model without it, such as MiniMax, uses Chat Completions in JSON mode. It sees compact feature history, live exact-topology summaries, and the active selection, so "fillet all edges" resolves stable edge fingerprints without manual picking. Output is constrained to a strict CAD patch schema; you preview, apply, or reject, and apply is one normal undoable transaction. PDF and image drawings can be attached as references. The AI can only propose an allowlisted command patch — it cannot directly mutate a document, viewport, or kernel.

## Provider-free recipes

**Fillet all edges** is available without a provider key. Ask "add a fillet on all edges" or "fillet all edges by 1 mm", or choose the matching assistant action. It uses the complete local edge inventory of the named, selected, or sole part, excludes periodic seams, and previews one fillet feature before Apply. Without a radius it uses the manual tool's default of 2 document units. Explicit radius units are converted to document units. Unsupported corner combinations refuse the entire proposal and preserve the original part; joined box corners are covered, while concave bracket corners remain a kernel limitation. The viewport fillet/chamfer card also offers **Select all edges**.

**Auto-parameterize model** is a provider-free verified recipe. It replaces independent literal native dimensions with named parameters, and binds kernel-proven imported through holes, blind holes, counterbores, and countersinks as one operation per physical feature. Counterbore bore diameter, outer diameter, and depth stay grouped; countersink bore diameter, opening diameter, and proof-authoritative included angle stay grouped. Exact preview must prove that body geometry is unchanged before Apply is enabled; sketch line/arc coordinates and unrecognized imported features remain untouched rather than guessing design intent.

## Configuration

OpenRouter is the default provider. For local development, export the key in the launching shell or set it in `apps/web/.dev.vars` (git-ignored):

```dotenv
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=your_key_here
AI_MODEL=nvidia/nemotron-3.5-super-vl:free
AI_DEPLOYMENT_FREE_ENABLED=true
```

Runtime bindings are configured as Wrangler vars or secrets:

- `AI_PROVIDER` — `openrouter`, `openai`, or `responses-compatible`.
- `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `AI_API_KEY` — the server-side secret for the configured provider; `AI_API_KEY` is never sent to OpenRouter (see below). Never shipped to the browser or committed.
- `AI_BASE_URL` — optional endpoint override; required for `responses-compatible`.
- `AI_MODEL` — defaults to `nvidia/nemotron-3.5-super-vl:free` on OpenRouter or `gpt-6-luna` on direct OpenAI. Personal model settings remain independent; users can choose another exact provider model identifier with their own key.
- `AI_REASONING_EFFORT` — `low`/`medium`/`high`/`xhigh`, default `high`. Personal settings also offer the provider's default and, where the model allows, Off.
- `AI_MAX_OUTPUT_TOKENS` — default `32000`; reasoning shares the budget, and too low a ceiling truncates patches mid-stream as a normal incomplete response.
- `AI_SITE_URL` / `AI_APP_NAME` — optional OpenRouter attribution.
- `AI_ALLOWED_BASE_URL_HOSTS` — exact, comma-separated hostnames approved for saved Responses-compatible endpoints outside development. Redirects are never followed.
- `AI_MONTHLY_CREDITS` / `AI_PREMIUM_MONTHLY_CREDITS` — assistant credits per calendar month (UTC), default 25 for Free and 250 for Premium. See [credits](#credits).
- `AI_PREMIUM_MODEL` / `AI_PREMIUM_PROVIDER_ORDER` and `AI_PREMIUM_FALLBACK_MODEL` / `AI_PREMIUM_FALLBACK_PROVIDER_ORDER` — Premium's [zero-data-retention route](#premiums-private-route): each a paid OpenRouter model and exactly one endpoint tag. Unset, Premium uses `AI_MODEL` as before.
- `AI_PREMIUM_MAX_PROMPT_PRICE` / `AI_PREMIUM_MAX_COMPLETION_PRICE` — Premium's per-request OpenRouter price ceilings in US dollars per million tokens, default `0.10` and `0.40`.
- `AI_PREMIUM_MONTHLY_COST_CEILING_USD` — Premium's hidden monthly provider spend ceiling per account, default `1.50`.
- `AI_STREAM_IDLE_TIMEOUT_MS` — how long a provider stream may go without an event (before the first one, or between two) before the Worker ends it as stalled, default `45000` (1–300 s). `AI_TIMEOUT_MS` (default 90 s) still bounds the whole request, now on the Worker's own clock.
- `AI_ACCOUNT_RATE_LIMIT_REQUESTS` / `AI_ACCOUNT_COST_LIMIT_UNITS` / `AI_ACCOUNT_CONCURRENCY_LIMIT` — Free account burst guards behind the credits; defaults are 6 requests and 24 weighted units per 10 minutes, with 2 concurrent requests. Premium's default to 600 requests and 2,400 weighted units per 10 minutes, with 8 concurrent requests. See [account tiers](plans/account-tiers.md) for overrides.
- `AI_DEPLOYMENT_FREE_ENABLED` — opt in to built-in AI for every signed-in account, only with an OpenRouter `:free` model and the standard endpoint. Enabled in the checked-in configurations. A missing `OPENROUTER_API_KEY` leaves the public free assistant unavailable, without falling back to a paid provider.
- `AI_ENCRYPTED_FREE_TRAINING_ENABLED` — opt in to the built-in free model on encrypted projects after each user consents for the project to possible retention and training. This applies only to the public free OpenRouter deployment route. The hosted configurations enable it. Self-hosted deployments keep stricter encrypted routing by default.
- `AI_DEPLOYMENT_ALLOWED_EMAILS` — optional secret, comma-separated email allowlist for accounts permitted to use a paid or private deployment model. Premium membership also grants this access.

Funding AI from the deployment's own provider key needs the provider secret. The built-in free OpenRouter model admits every verified account with `AI_DEPLOYMENT_FREE_ENABLED`; paid or private models require Premium membership or `AI_DEPLOYMENT_ALLOWED_EMAILS`. Without the provider key, users supply their own tokens instead.

Signed-in users can instead store a personal provider token (Settings → AI) for OpenRouter, OpenAI, Anthropic (default model `claude-sonnet-5-5`; the deployment itself has no Anthropic key binding) or a Responses-compatible endpoint. Tokens are encrypted with AES-GCM by the Worker (`SETTINGS_ENCRYPTION_KEY`) and never enter project documents or browser storage. `GET /api/assistant/status` never exposes provider secrets or deployment availability to a signed-out or ineligible request. Public request identities use HMAC-SHA-256 values keyed by `AI_IDENTITY_PEPPER`.

## The built-in free model

The built-in assistant uses **NVIDIA Nemotron 3.5 Super VL (free)** through OpenRouter: it reads attached drawings and images, reasons, and enforces the CAD reply's JSON schema natively. (It replaced MiniMax M3.1 Flash (free), which OpenRouter withdrew on 2026-11-14.) It has no personal-key requirement or model usage charge, but account quotas, shared OpenRouter free-tier limits and provider availability apply; free access is not unlimited or guaranteed. Free-model requests keep the exact `:free` model identifier and cap prompt, completion and per-request provider prices at zero. They never substitute a paid model.

A model chosen in `AI_MODEL` or personal settings may lack native schema enforcement. MiniMax M3.1 Flash, for one, supports JSON output [without native JSON-schema enforcement](https://openrouter.ai/minimax/minimax-m3.1-flash:free). Its requests therefore include the exact capability-filtered CAD reply schema in the system prompt and use JSON mode on the Chat Completions endpoint. The Worker buffers the bounded response and checks every required field, value type, enum, numeric/array/pattern constraint and extra key against that schema, then runs the existing semantic CAD reply parser with the current digest. Only valid output is returned to the client. Invalid output becomes a sanitized failure event; the message's one free retry (below) makes at most one new request, with corrective schema instructions, a fresh burst-guard permit and the same model and price caps. A second invalid reply fails closed. Connection tests use the same validation. Native-schema providers retain strict structured output.

## Credits

The built-in assistant spends monthly credits: Free accounts get 25 and Premium 250, resetting on the 1st of each month at 00:00 UTC (billing periods come with billing). A message costs 1 credit, or 3 with drawings attached. A personal provider key pays for itself and spends none. The assistant panel shows "N of M credits left · resets <date>", the attachment tray says what the next ask costs, and an account out of credits is told when they reset; a Free one is pointed to About › Plans.

The Worker's D1 ledger (migration `0070_ai_credits.sql`) is the authority:

- **Charge at admission.** The charge runs in the same D1 batch as the 10-minute burst guard, and repeats its condition, so a request either guard refuses charges nothing. A month without enough credits answers `429` `AI_CREDITS_EXHAUSTED` with `resetsAt` and the balance. The burst guards and concurrency leases stay as internal limits.
- **One free retry per message.** Every response names its request id and whether it was charged, in headers (`x-openzcad-request-id`, `x-openzcad-credits`) and in the body (an `openzcad.attempt` stream event first, or `requestId` and `charge` in a JSON error), since the macOS bridge and the iPad proxy forward no response headers. The browser retries a message at most once, naming it in the query (`?retryOf=<that id>&retryReason=…`): an encrypted project's consent lists the body's fields exactly, and the native hosts forward the query but no request headers other than the content type. The Worker binds the retry to the charged row once, within 15 minutes, only when it sends the same request (a SHA-256 the Worker computes of the prompt without the appended failure text, the project digest, the history, the attachments and the operation kinds), only once the first attempt has settled, and only while Premium's spend in the month the retry is sent is under its ceiling; it charges the retry nothing, and its spend counts in that month while the credits stay with the month they were charged in. A retry sent while the first attempt is still settling answers `409` `AI_RETRY_PENDING` (`retry-after: 1`), and the browser asks again after 250 ms, 500 ms and 1 s before showing the first failure. Another retry of the same message, or of a different request, answers `409` `AI_RETRY_NOT_ALLOWED`; a Premium retry past the spend ceiling answers `429` `AI_CREDITS_EXHAUSTED`. A provider error, stall or timeout retries unchanged (Premium moves to its fallback model); an invalid reply, or a patch the browser's exact preflight refused (an unknown identifier, a build warning), retries on the primary model with "The previous reply failed: … Regenerate the complete reply." appended. That failure text is the caller's own: the Worker strips it from the CAD request, and passes it on only for a bound retry, cut to 800 characters and quoted to the provider as untrusted error text. The one free retry per charged message can therefore carry up to 800 characters the caller chose; Premium's spend ceiling bounds what that can cost. The user sees only the final result.
- **Refunds.** The Worker records each attempt's outcome, and whichever attempt settles last decides the refund. When both attempts failed at the provider and neither delivered a reply (provider error, stall, timeout, or an invalid reply the Worker withheld) the message is refunded automatically, without a cap, as is a first attempt refused before anything reached the provider; a delivered first reply that passed the contract is never refunded by its retry's failure. When either attempt delivered a complete reply the contract then refused (a schema-valid reply with duplicate question ids, say) and both failed, the automatic refund counts toward the same monthly cap as the browser's claims. When the retry's patch also fails the browser's preflight, the browser asks `POST /api/assistant/credits/refunds` with the charged request id. That refund needs the message to be the account's, charged this month within 30 minutes, its retry finished with a delivered reply and not yet refunded. The account has at most 20 capped refunds a month, the browser's claims and automatic refunds of delivered replies together. Each message is refunded at most once.
- **Premium's spend ceiling.** Each Premium attempt records OpenRouter's reported cost (`usage.cost` in the Responses `response.completed` event or the chat completion's `usage`; tokens at the price ceilings when only tokens are reported). Past `AI_PREMIUM_MONTHLY_COST_CEILING_USD` ($1.50) Premium stops for the month with the same `AI_CREDITS_EXHAUSTED` answer, whatever credits remain. There is no deployment-wide daily budget: the `ai_global_daily_usage` table from migration 0007 has been unused since limits became per account.

`GET /api/assistant/status` adds `credits: { used, total, remaining, resetsAt, plan }` for a signed-in account on the deployment's assistant. A database without migration 0070 keeps the burst guards and runs without credits.

## Premium's private route

Premium accounts on the built-in assistant go to `AI_PREMIUM_MODEL`, and the one retry after a provider failure to `AI_PREMIUM_FALLBACK_MODEL`. Every Premium request sends OpenRouter `provider: { order: [<one endpoint tag>], allow_fallbacks: false, zdr: true, data_collection: "deny", require_parameters: true, max_price: { prompt, completion } }`, so it reaches only that endpoint and only under zero data retention. A route the Worker cannot honor exactly (a model without an endpoint tag, more than one tag, a `:free` model, another provider or endpoint) makes Premium read as unconfigured rather than fall back to the Free route. An encrypted project's consent names one model, so its retry stays on the primary.

The checked-in configurations choose from live OpenRouter tests of CAD requests:

| Model                                              | Endpoint                                    | Result                                              |
| -------------------------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| Inkling 2 Mini (`thinkingmachines/inkling-2-mini`) | PrimeIntellect flex (`primeintellect/flex`) | 39 of 40 passed, including all 8 drawings; no hangs |
| MiniMax M3.1 Flash (`minimax/minimax-m3.1-flash`)  | Inferact (`inferact-vllm/nvfp4`)            | 13 of 20 passed, about 2 s a request                |

Every other host of those models did much worse, and several stalled mid-stream for longer than the request timeout, which is why the Worker now ends a stream after `AI_STREAM_IDLE_TIMEOUT_MS` without an event (`stream_stalled`; `AI_UPSTREAM_STALLED` before the first). The most common model failure was a patch using parameter names it never defines with `set_parameter`, which the exact preflight rejects with "Unknown identifier …": that is what the preflight retry feeds back. MiniMax goes through the existing prompted-JSON chat path. Free keeps the deployment model and its behaviour.

## Data handling

Settings → AI Assistant explains that prompts, conversation, compact model context and user-selected attachments go to the AI service. OpenRouter and its model providers may retain data or use it for training and service improvement according to their [data policies](https://openrouter.ai/docs/guides/privacy/provider-logging). Premium's built-in route is the exception: it asks OpenRouter for zero-data-retention endpoints with data collection denied (above). The notice does not claim zero retention or that a personal key prevents training; the selected provider’s policies and charges apply. Raw STEP files and meshes are not sent.

The assistant cannot read an end-to-end encrypted project's ciphertext. On an encrypted project it asks each user once per project, listing exactly what leaves the device, before any request reaches the AI provider.

## Limitations and gates

- **Assistant usage is bounded before provider dispatch** — beta requests require a verified account and server-granted hosted-AI access, D1-backed monthly credits, per-account request and token-weighted cost quotas, and per-account expiring concurrency leases; Premium also has a monthly spend ceiling. There is no shared deployment usage cap; provider-side billing controls remain separate.
- Deterministic contracts are implemented for face-attached sketches, multi-profile extrudes, mirror, shell, solid offset, transforms, edge modifiers, patterns, datum geometry, and the existing validated direct-edit subset. The checked-in configurations enable the mature operation families, partial revolve, and datum-plane and datum-geometry proposals behind independent `AI_PATCH_*_ENABLED` flags; client capability negotiation also limits the operations offered to each browser. Growing-holder hole controls remain disabled. Topology-dependent proposals must repeat the exact digest witness and are rejected when stale. Configuration describes rollout intent; it is not proof of a live deployment.
- Exact `add_direct_edit` coordination for proved imported blind holes, counterbores, and countersinks is enabled in `AI_CAD_OPERATION_CAPABILITIES`; the standalone `recognized_imported_feature` operation name remains unsupported. Diameter changes re-cut ordinary proved holes, while blind/counterbore depth changes, countersink angle changes, and diameter changes on a counterbore with an entry chamfer fail with an explicit not-yet-supported error. Proposals cannot import geometry or perform collaboration actions.
