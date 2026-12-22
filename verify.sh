#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
swiftc -module-cache-path "$PWD/build/cache" ConnectionProfile.swift test_config.swift -o build/test-config
build/test-config
target="$(mktemp -d "$PWD/build/check.XXXXXX")/RemoteDeskCheck.app"
cp -R build/RemoteDesk.app "$target"
plutil -replace CFBundleIdentifier -string app.remotedesk.test "$target/Contents/Info.plist"
swiftc -module-cache-path "$PWD/build/cache" -D VERIFY ConnectionProfile.swift main.swift -o "$target/Contents/MacOS/RemoteDesk"
codesign --force --sign - "$target"
result=$("$target/Contents/MacOS/RemoteDesk")
printf '%s\n' "$result"
printf '%s' "$result" | node -e 'const s=JSON.parse(require("fs").readFileSync(0)); if (!s.setup || s.error || s.online || s.sessions || s.controls!==4) process.exit(1)'
