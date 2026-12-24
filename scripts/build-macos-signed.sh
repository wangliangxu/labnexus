#!/bin/bash
# Build the local app with the same keychain group as an existing development install.
set -euo pipefail
cd "$(dirname "$0")/.."
ref=${1:-/Applications/LabNexus.app}
app=src-tauri/target/release/bundle/macos/LabNexus.app
work=$(mktemp -d "${TMPDIR:-/tmp}/labnexus-build.XXXXXX")
trap 'rm -rf "$work"' EXIT
codesign --verify --strict "$ref"
ditto "$ref" "$work/LabNexus.app"
bash scripts/renew-macos.sh "$work/LabNexus.app"
ref="$work/LabNexus.app"
codesign -d --entitlements - --xml "$ref" > "$work/rights.plist"
(cd "$work" && codesign -d --extract-certificates "$ref")
identity=$(shasum -a 1 "$work/codesign0" | cut -d ' ' -f 1)
npm run tauri build -- --bundles app
cp "$ref/Contents/embedded.provisionprofile" "$app/Contents/"
codesign --force --options runtime --sign "$identity" --entitlements "$work/rights.plist" "$app"
codesign --verify --strict "$app"
codesign -d --entitlements - --xml "$app" | cmp - "$work/rights.plist"
echo "已签名 $app"
