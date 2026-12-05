#!/usr/bin/env bash
# Archives the universal iPhone and iPad app (apps/ipad) and uploads it to App
# Store Connect, where it becomes a TestFlight build. Used by
# .github/workflows/testflight.yml; it also runs locally on a Mac with Xcode.
#
# Signing is automatic and uses an App Store Connect API key: Xcode fetches or
# creates the profiles with the key. Archiving needs an Apple Development
# identity in the keychain (testflight.yml imports one from a secret); without
# one, Xcode creates a new certificate on every run.
#
# Required environment:
#   APPLE_TEAM_ID                  Apple Developer team ID
#   APP_STORE_CONNECT_KEY_ID       API key ID
#   APP_STORE_CONNECT_ISSUER_ID    API issuer ID
#   APP_STORE_CONNECT_KEY_PATH     path to the key's .p8 file
#   BUILD_NUMBER                   CFBundleVersion; must increase across uploads
# Optional:
#   MARKETING_VERSION              CFBundleShortVersionString; by default the
#                                  app version builds report (docs/versioning.md),
#                                  for example 2026.1.276
#   SKIP_PREPARE=1                 reuse the bundle `pnpm prepare:ipad` staged;
#                                  required in GitHub Actions so signing never
#                                  runs repository dependency or Web build code
#   UPLOAD=0                       export an .ipa instead of uploading it
#   WORK_DIR                       where the archive and logs go; it must be
#                                  new, empty, or an earlier run's directory
#   REQUIRE_STABLE_TIP=1           refuse to export unless HEAD is still
#                                  origin's stable tip and the commit zcad.app
#                                  serves (the workflow sets it)
#   PRODUCTION_BUILD_META_URL      where that served commit is read; defaults
#                                  to https://zcad.app/build-meta.json
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

: "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}"
: "${APP_STORE_CONNECT_KEY_ID:?set APP_STORE_CONNECT_KEY_ID}"
: "${APP_STORE_CONNECT_ISSUER_ID:?set APP_STORE_CONNECT_ISSUER_ID}"
: "${APP_STORE_CONNECT_KEY_PATH:?set APP_STORE_CONNECT_KEY_PATH}"
: "${BUILD_NUMBER:?set BUILD_NUMBER}"
test -f "$APP_STORE_CONNECT_KEY_PATH" || { echo "No key file at APP_STORE_CONNECT_KEY_PATH" >&2; exit 1; }
if [ "${GITHUB_ACTIONS:-}" = true ] && [ "${SKIP_PREPARE:-0}" != 1 ]; then
  echo "GitHub Actions must stage the TestFlight Web bundle in the secretless build job" >&2
  exit 1
fi

bundle_id="app.esau.openzcad.ios"

if [ -z "${MARKETING_VERSION:-}" ]; then
  # The same number the web bundle stamps into build-meta.json. It needs the
  # history back to the base version's commit, and fails rather than ship the
  # bare base.
  MARKETING_VERSION="$(node --input-type=module -e '
    import { buildAppVersion } from "./scripts/app-version.mjs";
    const build = buildAppVersion(process.cwd(), { fetch: true, required: true });
    console.log(build.version);
  ')"
fi
case "$MARKETING_VERSION" in
  *[!0-9.]* | "" ) echo "MARKETING_VERSION must be numeric (got $MARKETING_VERSION)" >&2; exit 1 ;;
esac

work="${WORK_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/openzcad-testflight}"
marker=".openzcad-testflight"
# Only clear a directory this script made: WORK_DIR pointed at an existing
# folder must not lose what is already there.
if [ -e "$work" ] && [ ! -d "$work" ]; then
  echo "WORK_DIR $work is not a directory" >&2
  exit 1
fi
if [ -d "$work" ] && [ -n "$(ls -A "$work")" ] && [ ! -f "$work/$marker" ]; then
  echo "WORK_DIR $work is not empty and not an earlier run's directory" >&2
  exit 1
fi
rm -rf "$work"
mkdir -p "$work"
touch "$work/$marker"

destination="upload"
if [ "${UPLOAD:-1}" = 0 ]; then destination="export"; fi

if [ "${SKIP_PREPARE:-0}" != 1 ]; then
  echo "Building and verifying the web bundle"
  pnpm prepare:ipad > "$work/prepare.log" 2>&1 || { tail -40 "$work/prepare.log" >&2; exit 1; }
fi
test -f apps/ipad/Resources/Web/index.html \
  || { echo "No staged web bundle; run pnpm prepare:ipad" >&2; exit 1; }

auth=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$APP_STORE_CONNECT_KEY_PATH"
  -authenticationKeyID "$APP_STORE_CONNECT_KEY_ID"
  -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
)

archive="$work/OpenZCAD.xcarchive"
echo "Archiving version $MARKETING_VERSION ($BUILD_NUMBER)"
xcodebuild archive \
  -project apps/ipad/OpenZCAD.xcodeproj \
  -scheme ZCADiPad \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$archive" \
  "${auth[@]}" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  MARKETING_VERSION="$MARKETING_VERSION" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  > "$work/archive.log" 2>&1 || true
grep -E '(error|warning):|\*\* ARCHIVE' "$work/archive.log" || true
if ! grep -q '\*\* ARCHIVE SUCCEEDED \*\*' "$work/archive.log"; then
  echo "Archive failed; see $work/archive.log" >&2
  exit 1
fi

# Fail before uploading an app without its workspace or with the wrong identity.
app="$archive/Products/Applications/ZCADiPad.app"
test -f "$app/Web/index.html" || { echo "The archived app has no web bundle" >&2; exit 1; }
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Info.plist"; }
[ "$(plist CFBundleIdentifier)" = "$bundle_id" ] \
  || { echo "Archived bundle ID is $(plist CFBundleIdentifier), not $bundle_id" >&2; exit 1; }
[ "$(plist CFBundleShortVersionString)" = "$MARKETING_VERSION" ] \
  || { echo "Archived version is $(plist CFBundleShortVersionString)" >&2; exit 1; }
[ "$(plist CFBundleVersion)" = "$BUILD_NUMBER" ] \
  || { echo "Archived build number is $(plist CFBundleVersion)" >&2; exit 1; }

if [ "${REQUIRE_STABLE_TIP:-0}" = 1 ]; then
  head="$(git rev-parse HEAD)"
  # TestFlight builds sign in to zcad.app. Promoting stable starts its deploy,
  # which can still be running or have failed, so ship only once production
  # serves this commit; otherwise the app could need APIs or migrations
  # production does not have yet. The commit is compared JSON-encoded, since
  # command substitution would drop a trailing newline inside it.
  served="$(curl -fsSL --max-time 30 "${PRODUCTION_BUILD_META_URL:-https://zcad.app/build-meta.json}" \
    | node -e '
      let text = "";
      process.stdin.on("data", (chunk) => (text += chunk));
      process.stdin.on("end", () => {
        try {
          const commit = JSON.parse(text).commit;
          if (typeof commit === "string") process.stdout.write(JSON.stringify(commit));
        } catch {}
      });
    ')" || served=""
  if [ "$served" != "\"$head\"" ]; then
    echo "zcad.app serves ${served:-an unknown commit}, not $head; wait for the stable deploy to finish, then run the workflow again" >&2
    exit 1
  fi
  # Checked last, after the production lookup, so a promotion during it
  # cannot slip through.
  tip="$(git ls-remote origin refs/heads/stable | awk '$2 == "refs/heads/stable" { print $1 }')"
  if [ -z "$tip" ] || [ "$head" != "$tip" ]; then
    echo "stable moved to ${tip:-an unknown commit} during the build; run the workflow again on stable" >&2
    exit 1
  fi
fi

cat > "$work/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$destination</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST

echo "Exporting ($destination)"
xcodebuild -exportArchive \
  -archivePath "$archive" \
  -exportOptionsPlist "$work/ExportOptions.plist" \
  -exportPath "$work/export" \
  "${auth[@]}" \
  > "$work/export.log" 2>&1 || true
grep -E '(error|warning):|\*\* EXPORT|Upload' "$work/export.log" || true
if ! grep -q '\*\* EXPORT SUCCEEDED \*\*' "$work/export.log"; then
  echo "Export failed; see $work/export.log" >&2
  exit 1
fi
echo "Version $MARKETING_VERSION ($BUILD_NUMBER): $destination done"
