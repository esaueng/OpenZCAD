---
row: F04
---

PLY files with CRLF or lone-CR line endings import and size the unit prompt like LF files (#2436): the header and an ASCII body are given line feeds before the pinned reader and the unit-scale rewrite read them, a binary body is kept byte for byte (`plyWithLineFeeds`; `test/ply-line-endings.test.ts`).
