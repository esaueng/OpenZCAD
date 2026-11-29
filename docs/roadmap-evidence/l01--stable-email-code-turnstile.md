---
row: L01
---

Stable email-code sign-in has a dedicated Turnstile widget and required verification secret. Deployment tests reject the shared beta site key on stable and auth tests check secret selection and fail-closed behavior when the stable secret is missing.
