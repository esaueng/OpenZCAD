---
row: K10
---

The Cloudflare version workflow now builds and verifies the Worker without
deployment credentials, packages the prebuilt Worker and assets as inert data,
and uploads them from a fresh environment-protected job. That job installs only
the pinned Wrangler deployment client with lifecycle scripts disabled, rebuilds
the upload configuration from its fresh trusted checkout, rejects unexpected
Wrangler fields and rechecks the transferred build digest. The API token exists
solely for the final no-bundle upload process, never dependency installation,
repository build hooks or application build tooling.
