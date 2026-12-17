#!/bin/bash
set -euo pipefail
cd "$RUNNER_TEMP/qwen"
app=Payload/QwenPhone.app
identity="$(security find-identity -v -p codesigning | awk '/Apple Distribution|iPhone Distribution/ {print $2; exit}')"
test -n "$identity"
printf '%s' "$PROFILE" | base64 -D > "$app/embedded.mobileprovision"
security cms -D -i "$app/embedded.mobileprovision" > profile.plist
python3 - <<'PY'
import plistlib,os
with open('profile.plist','rb') as f: ent=plistlib.load(f)['Entitlements']
assert ent['application-identifier'].endswith('.'+os.environ['BUNDLE_ID'])
with open('app.plist','wb') as f:
    plistlib.dump({k:ent[k] for k in ['application-identifier','com.apple.developer.team-identifier','get-task-allow'] if k in ent},f)
PY
for fw in "$app"/Frameworks/*.framework; do
    codesign --force --timestamp=none --sign "$identity" "$fw"
done
codesign --force --timestamp=none --sign "$identity" --entitlements app.plist "$app"
codesign --verify --deep --strict "$app"
zip -qr QwenPhone.ipa Payload
