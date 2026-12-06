# iPhone and iPad builds on TestFlight

The universal app in [`apps/ipad`](../apps/ipad/README.md) goes to TestFlight
from GitHub Actions ([`testflight.yml`](../.github/workflows/testflight.yml)).
It uses `xcodebuild` and automatic signing with an App Store Connect API key,
so there are no profiles or fastlane setup to maintain. The one certificate it
needs is a long-lived Apple Development identity stored as a secret.

The Release configuration ships as **OpenZCAD** with bundle ID
`app.esau.openzcad.ios` (the identity recorded in ADR-026). Debug builds keep
the prototype identity, `app.esau.openzcad.ipad.prototype` and the name ZCAD
Prototype, so simulator and Xcode runs never replace an installed TestFlight
build or its projects. The app declares exempt encryption
(`ITSAppUsesNonExemptEncryption` false), so uploads skip the export-compliance
question.

TestFlight builds sign in to `zcad.app` with App Attest (see
[App Attest](../apps/ipad/README.md#app-attest)); the Worker must have
`IOS_APP_ATTEST_APP_ID` set, or sign-in fails closed.

## Shipping a build

Actions → TestFlight → Run workflow, on the `stable` branch (needs write
access), or `gh workflow run testflight.yml --ref stable`. It uses a paid macOS
runner, so it is manual only and never runs on pull requests.

TestFlight builds sign in to `zcad.app`, which serves `stable`
([Release channels](release-channels.md)), so the app ships the web build of
the commit stable runs. To ship newer work, promote stable first.

The workflow first builds and verifies the Web resources on a secretless Linux
runner. A fresh macOS runner accepts only the commit-bound regular-file
artifact, stages it into a clean checkout, and introduces Apple credentials
only after that boundary passes. The signing runner does not restore a pnpm
cache, install dependencies or run the Web build.

- **Version** (`CFBundleShortVersionString`): the app version builds report,
  for example `2026.1.276` ([App versioning](versioning.md)). It matches the
  version the bundled web app shows in Settings.
- **Build number** (`CFBundleVersion`): the UTC time of the build
  (`20261127.91530` for 09:15:30), so it always increases, even when an older
  run is re-run.

The workflow uploads only stable's current tip and stops otherwise: `main`,
another branch, or a re-run of an older run would ship a web app zcad.app does
not serve, or a lower version than one already uploaded. `stable` only
fast-forwards along `main`, so a promotion never lowers the version; one that
adds no `feat`/`fix`/`perf`/`revert` merge keeps it, and the build number
still increases. Just before uploading, it also checks that
`zcad.app/build-meta.json` reports the same commit, so wait for the stable
deploy a promotion starts to finish before running it.

Apple processes an upload in about 10–30 minutes. Testers in an internal
TestFlight group with automatic distribution get it without further steps.

## One-time setup

1. In App Store Connect, create the iOS app: Apps → + → New App, platform iOS,
   name **OpenZCAD**, bundle ID `app.esau.openzcad.ios`. If the bundle ID is not
   in the list, register it first in Certificates, Identifiers & Profiles →
   Identifiers (an explicit App ID). Its only capability is **App Attest**,
   which the native sign-in needs (`apps/ipad/OpenZCAD.entitlements`,
   `production` for Release). Automatic signing with the Admin key below
   should enable it on the App ID; if an archive fails on the
   `com.apple.developer.devicecheck.appattest-environment` entitlement, tick
   App Attest on the identifier and run again. Debug builds on a device need
   it on `app.esau.openzcad.ipad.prototype` too, which Xcode adds when it
   signs for you.
2. In the app's TestFlight tab, add an internal group, turn on automatic
   distribution, and add yourself as a tester.
3. In Users and Access → Integrations → App Store Connect API, use a team key
   with the **Admin** role (one key serves every app in the team). Admin is
   required: Xcode signs with a cloud-managed distribution certificate, and App
   Store Connect refuses that to App Manager keys ("Cloud signing permission
   error").
4. Create a `testflight` Actions environment, restrict its deployment branches
   to `stable`, and add these environment secrets (Settings → Environments →
   testflight):

   | Secret                        | Value                                            |
   | ----------------------------- | ------------------------------------------------ |
   | `APPLE_TEAM_ID`               | Team ID (developer.apple.com → Membership)       |
   | `APP_STORE_CONNECT_KEY_ID`    | The key's ID                                     |
   | `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID shown above the keys                   |
   | `APP_STORE_CONNECT_API_KEY`   | Contents of the `.p8`                            |
   | `APPLE_SIGNING_P12`           | Base64 of an Apple Development identity's `.p12` |
   | `APPLE_SIGNING_P12_PASSWORD`  | That `.p12`'s password                           |

   ```sh
   gh secret set --env testflight APP_STORE_CONNECT_API_KEY < AuthKey_XXXX.p8
   base64 -i signing.p12 | gh secret set --env testflight APPLE_SIGNING_P12
   gh secret set --env testflight APPLE_SIGNING_P12_PASSWORD
   ```

   Each runner starts with an empty keychain, and without an identity automatic
   signing creates a new Apple Development certificate on every run, until the
   account reaches Apple's limit. Create the certificate once (Xcode → Settings
   → Accounts → Manage Certificates → + → Apple Development), export it with its
   private key as a password-protected `.p12`, and store it as above. It
   expires after a year: make a new one, update both secrets, and revoke the
   old one.

5. Register at least one iPhone or iPad under Certificates, Identifiers &
   Profiles → Devices. Archiving signs for development first, and Xcode cannot
   create a development provisioning profile for a team with no devices, so
   the archive fails until one is registered.

The repository is public: the workflow masks the certificate holder's name in
the console and redacts the team, key and issuer IDs from failure logs before
uploading them. Keep the `.p8` in a password manager, never in the repository.

If these values previously ran through the older single-job workflow, rotate
the App Store Connect key and the signing certificate after this boundary is
deployed, then remove the old key and certificate. The old workflow ran
dependency lifecycle and Web build code on the same runner before using those
reusable credentials.

After the rotated values are present in the environment, delete every
repository-level `APP_STORE_CONNECT_*`, `APPLE_TEAM_ID`, `APPLE_SIGNING_P12`
and `APPLE_SIGNING_P12_PASSWORD` secret. Leaving a repository copy would let a
workflow that does not use the protected environment read the same credential.

## Building locally

The same script runs on a Mac with Xcode and the repository's dependencies
installed:

```sh
APPLE_TEAM_ID=… APP_STORE_CONNECT_KEY_ID=… APP_STORE_CONNECT_ISSUER_ID=… \
APP_STORE_CONNECT_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_….p8 \
BUILD_NUMBER="$(date -u +%Y%m%d).$((10#$(date -u +%H%M%S)))" UPLOAD=0 \
scripts/testflight-ios.sh
```

It runs `pnpm prepare:ipad` first (set `SKIP_PREPARE=1` to reuse a staged
bundle). `UPLOAD=0` exports a signed `.ipa` without uploading. Leave it out to
upload, with a build number higher than any already in App Store Connect. Set
`MARKETING_VERSION` to override the computed version.
