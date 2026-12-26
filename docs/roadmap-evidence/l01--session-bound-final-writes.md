---
row: L01
---

2026-12-25: a signed-in cloud write now carries the session that admitted it
into the statement that commits it, so signing out, expiry or token revocation
while the request is still being read stops the write and answers 401. This
covers project organization, creation, duplication and deletion, members and
invitations, share-link names and frozen models, uploads and artifacts, library
folders, workspace sessions, account choices and collaboration snapshots with a
valid lease (`plaintext-revocation-races.test.ts`). A data download also has a
ten-minute total limit beside its one-minute idle limit
(`account-export.test.ts`). Local tests only; live revocation acceptance is
still to be recorded.
