---
row: L14
---

The manual Release agent bridge workflow builds from a selected stable source
commit and publishes a version-matched tarball, MCP Bundle and SHA-256
checksum file in GitHub Releases. It checks the archived Remus bytes
against the verified build and confirms GitHub's uploaded asset digests.
