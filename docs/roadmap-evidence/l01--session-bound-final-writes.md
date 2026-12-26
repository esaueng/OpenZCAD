---
row: L01
---

2026-12-25: a signed-in cloud write now carries the session that admitted it
into the statement that commits it, so signing out, expiry or token revocation
while the request is still being read stops the write and answers 401. This
covers project organization, creation, duplication and deletion, members and
invitations, share-link names and frozen models, uploads and artifacts, library
folders, workspace sessions, account choices and collaboration snapshots with a
valid lease (`plaintext-revocation-races.test.ts`). It also covers purging the
trash, the sources a duplicate copies after its project is created, deletion on
a database without the encrypted share-link tables, AI credential checks and the
plaintext a decryption stages (`e2ee-project-migration-reverse.test.ts`). A
workspace session is saved only while its account can still read the project
(`workspace-sessions.test.ts`), and a purge claims only projects still past
their time in the trash, so one restored meanwhile is kept. A data download also
has a ten-minute total limit, counted from the moment it takes its slot, beside
its one-minute idle limit (`account-export.test.ts`). Local tests only; live revocation acceptance is
still to be recorded.
