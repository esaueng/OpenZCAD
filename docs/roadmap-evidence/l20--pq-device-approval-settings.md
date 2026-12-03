---
row: L20
---

Wave 4C, behind `E2EE_PQ_SWITCH_ENABLED`: per-device ML-KEM-768 and ML-DSA-65
keys (browser: seeds sealed under a non-extractable AES-GCM key in their own
IndexedDB database; macOS: Keychain through the host) with their
announcement signed by the ECDSA device key, idempotent at every load
(`apps/web/src/lib/e2ee/pqDeviceKeys.ts`, `test/e2ee-pq-device-keys.test.ts`);
device approval version 3, whose request carries the PQ public keys, whose
codes bind all four keys through the version 2 `deviceKeysHash`, and whose
grant must match the exchange version, with K₂ delivered by Seal 2 only after
the floor and today's flow unchanged before it
(`apps/web/src/lib/e2ee/pqDeviceApproval.ts`,
`test/e2ee-pq-device-approval.test.ts`); the version 2 identity fingerprint
(`packages/crypto/src/fingerprint-v2.ts`); and Settings › Encryption ›
Post-quantum protection with status, the ADR's text for a switched account,
the switch (prepare, coverage, recovery test, commit), per-passkey upgrades
and pending devices
(`apps/web/src/components/encryption/PostQuantumSettings.tsx`). The Worker
routes it needs (relayed approval PQ keys, stored announcements, version 3
grants) are wave 3; until they land a hybrid request fails closed.
