---
row: L01
---

Plaintext STEP archives use gzip when it saves space. Account usage and
copy uploads use stored bytes, and downloads serve decoded STEP with length
checks. Portable backups compress canonical STEP sources in
version 2 and restore version 1. The [format notes](docs/data-download.md#step-source-formats)
describe the storage and compatibility contracts. Synthetic coverage exercises
authenticated and shared downloads, stored-byte accounting, independent
copies, corrupted input, encrypted blobs, and offline backup restore. Live
verification remains pending deployment.
