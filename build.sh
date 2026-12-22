#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app=build/RemoteDesk.app
out="$app/Contents/Resources"
mkdir -p "$out" "$app/Contents/MacOS" build/RemoteDesk.iconset
export MACOSX_DEPLOYMENT_TARGET=13.0
cp Info.plist "$app/Contents/"
cp index.html bridge.py chat_worker.py "$out/"
node_modules/.bin/esbuild app.js --bundle --minify --target=safari16 --legal-comments=eof --outfile="$out/app.js"
for mod in @xterm/xterm @xterm/addon-fit lucide dompurify marked highlight.js diff
do
  for license in node_modules/"$mod"/LICENSE*
  do
    cp "$license" "$out/${mod##*/}-${license##*/}.txt"
  done
done
swiftc -module-cache-path "$PWD/build/cache" -o build/icon icon.swift
build/icon "$out/icon.png"
for dim in 16 32 128 256 512
do
  sips -Z "$dim" "$out/icon.png" --out "build/RemoteDesk.iconset/icon_${dim}x${dim}.png" >/dev/null
  sips -Z "$((dim*2))" "$out/icon.png" --out "build/RemoteDesk.iconset/icon_${dim}x${dim}@2x.png" >/dev/null
done
iconutil -c icns build/RemoteDesk.iconset -o "$out/RemoteDesk.icns"
swiftc -module-cache-path "$PWD/build/cache" -O -file-prefix-map "$PWD"=. ConnectionProfile.swift main.swift -o "$app/Contents/MacOS/RemoteDesk"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
