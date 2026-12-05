---
row: L11
---

Encrypted upload sessions now attribute committed ciphertext to their
initiating account. An editor has 1 GiB of pending encrypted files across
projects they edit for others. A retained document version, current project info or share snapshot that
names a file releases its pending charge. Existing blobs with no uploader
continue counting against project-owner storage.

Project owners can remove unused encrypted files from Project properties.
The hourly Worker sweep gives pending uploads 24 hours to become referenced.
Cleanup checks retained revisions, project info and share snapshots in the
SQL that claims and then detaches a file. Legacy envelopes are indexed
from their headers before collection can proceed. Detached R2 keys are
queued for retry if immediate removal fails.
