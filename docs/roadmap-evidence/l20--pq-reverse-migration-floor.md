---
row: L20
---

Reverse migration follows the plaintext creation rule after the PQ floor
(#2618). Start and cutover require a stored “Encrypt new projects” off
record naming the current post-floor key. Both writes check that condition
inside D1, and a refused cutover leaves the encrypted head and staged data
in place. The browser surfaces the encryption-required message. A classical
account’s version 4 replacement genesis receives the same invalid-request
response whether the switch rollout is open or closed.
