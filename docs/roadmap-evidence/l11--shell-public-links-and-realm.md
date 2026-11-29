---
row: L11
---

In the desktop and iPhone and iPad apps, device approval QR codes and both
encrypted and plain share links name the hosted service
(`https://zcad.app`) instead of the shells' private origins, while browser
pages, self-hosted included, keep their own (`publicAppOrigin`); the
share-link dialog offers a passkey only where the app can prompt for one;
and the iPhone and iPad app binds the device lists it creates, and checks
the ones it reads, against the `stable` realm
(`apps/web/src/lib/publicOrigin.test.ts`,
`apps/web/src/components/encryption/qr.test.tsx`,
`test/e2ee-share-links.test.ts`,
`apps/web/src/components/EncryptedShareLinks.test.tsx`,
`apps/web/src/lib/deploymentRealm.test.ts`).
