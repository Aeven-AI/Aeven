#!/bin/bash
# Fetches the iPhone and simulator slices of Ghostty's official libghostty-vt XCFramework, the revision the Android
# libraries and the web's WebAssembly build are made from. The podspec runs it when `.engine` is missing.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=1.0.2
SHA256=15477209ce86ad1c944f217e925c84acf796ecc51aba7a935aaa1a7769890bd6
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
curl -fsSL "https://release.files.ghostty.org/libghostty-vt/$VERSION/ghostty-vt-$VERSION.xcframework.zip" -o "$SCRATCH/ghostty.zip"
printf '%s  %s\n' "$SHA256" "$SCRATCH/ghostty.zip" | shasum -a 256 -c
unzip -q "$SCRATCH/ghostty.zip" 'ghostty-vt.xcframework/*' -d "$SCRATCH"
rm -r "$SCRATCH/ghostty-vt.xcframework/macos-arm64_x86_64"
/usr/libexec/PlistBuddy -c 'Delete :AvailableLibraries:0' "$SCRATCH/ghostty-vt.xcframework/Info.plist"
rm -rf .engine && mkdir -p .engine
mv "$SCRATCH/ghostty-vt.xcframework" .engine/
