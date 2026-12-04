---
row: L11
---

Encrypted commenter links now end with everything that ends the link's
snapshot: the owner's Project sharing switch, and a profile deletion that
erases the owner's identity and share delegation. A new owner identity does
not revive them, and the insert fence re-checks all of this as a comment
lands. The owner's comment grant and comment deletion are fenced by the
admitting session, the owned project and the signer's device list. A
collaboration room no longer evicts another member's pending socket ticket,
and the self-host template turns invocation logs off.
