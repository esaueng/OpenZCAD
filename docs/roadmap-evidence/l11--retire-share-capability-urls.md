---
row: L11
---

Anonymous plaintext and encrypted share reads now accept capabilities only in
the `x-openzcad-share-token` header on token-free routes. Retired token-in-path
requests return the normal opaque 404 before storage or request-body handling,
so ingress request URLs cannot retain a reusable share bearer.
