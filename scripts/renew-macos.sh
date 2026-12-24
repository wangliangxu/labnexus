#!/bin/bash
# Renew an existing, locally signed LabNexus development build.
set -euo pipefail
app=${1:-/Applications/LabNexus.app}
[[ "$app" = /* ]] || app="$PWD/$app"
if [[ ! -f "$app/Contents/embedded.provisionprofile" ]]; then
  echo "需要带开发描述文件的 LabNexus.app" >&2
  exit 1
fi
if pgrep -x labnexus >/dev/null && [[ "$app" == /Applications/LabNexus.app ]]; then
  echo "请先退出 LabNexus 再续签" >&2
  exit 1
fi
codesign --verify --strict "$app"
work=$(mktemp -d "${TMPDIR:-/tmp}/labnexus-renew.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"
codesign -d --entitlements - --xml "$app" > original.plist
team=$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.team-identifier' original.plist)
identifier=$(/usr/libexec/PlistBuddy -c 'Print :com.apple.application-identifier' original.plist)
[[ "$team" =~ ^[A-Z0-9]{10}$ && "$identifier" == "$team.com.labnexus.app" ]] || exit 1
codesign -d --extract-certificates "$app"
identity=$(shasum -a 1 codesign0 | cut -d ' ' -f 1)
echo 'int main(void) { return 0; }' > main.c
cat > project.yml <<'YAML'
name: LabNexusSigning
targets:
  LabNexusSigning:
    type: application
    platform: macOS
    sources: [main.c]
    settings:
      PRODUCT_BUNDLE_IDENTIFIER: com.labnexus.app
      CODE_SIGN_STYLE: Automatic
      GENERATE_INFOPLIST_FILE: YES
      ENABLE_HARDENED_RUNTIME: YES
    entitlements:
      path: LabNexusSigning.entitlements
      properties:
        keychain-access-groups:
          - $(AppIdentifierPrefix)com.labnexus.app
YAML
xcodegen generate
xcodebuild -quiet -scheme LabNexusSigning -configuration Debug -destination "platform=macOS,arch=$(uname -m)" \
  -derivedDataPath build -allowProvisioningUpdates DEVELOPMENT_TEAM="$team" build
profile=build/Build/Products/Debug/LabNexusSigning.app/Contents/embedded.provisionprofile
security cms -D -i "$profile" -o profile.plist
expires=$(plutil -extract ExpirationDate raw profile.plist)
echo "描述文件到期时间（UTC） $expires"
[[ "$expires" > "$(date -u +%FT%TZ)" ]] || exit 1
if cmp -s "$profile" "$app/Contents/embedded.provisionprofile"; then
  echo "Xcode 仍在使用当前有效的描述文件，无需替换。"
  exit 0
fi
backup=$(mktemp -d "$(dirname "$app")/.labnexus-backup.XXXXXX")
echo "备份目录 $backup"
ditto "$app" "$backup/new.app"
cp "$profile" "$backup/new.app/Contents/embedded.provisionprofile"
codesign --force --options runtime --sign "$identity" --entitlements original.plist "$backup/new.app"
codesign --verify --strict "$backup/new.app"
mv "$app" "$backup/original.app"
mv "$backup/new.app" "$app" || { mv "$backup/original.app" "$app"; exit 1; }
echo "已续签 $app"
