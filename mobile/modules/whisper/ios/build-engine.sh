#!/bin/bash
# Builds the pinned whisper.cpp source as one static library for iPhones and one for the simulator on Apple silicon.
# The podspec runs it when the result is missing; delete `.engine` to build again.
set -euo pipefail
cd "$(dirname "$0")"
NATIVE="$(cd ../../../../native/whisper-cpp && pwd)"
VERSION="$(sed -n 's/.*"version": "\(.*\)".*/\1/p' "$NATIVE/source.json")"
SOURCE="$NATIVE/.cache/whisper.cpp-$VERSION"
[ -f "$SOURCE/include/whisper.h" ] || { echo "whisper.cpp $VERSION is missing; fetch it with: pnpm --dir native/whisper-cpp run build:native" >&2; exit 1; }
rm -rf .engine && mkdir -p .engine/headers
cp "$SOURCE"/include/whisper.h "$SOURCE"/ggml/include/{ggml,ggml-alloc,ggml-backend,ggml-cpu}.h "$NATIVE/src/recognizer.hpp" .engine/headers/

build() { # sdk, more CMake arguments
  local sdk=$1; shift
  cmake -S "$SOURCE" -B ".engine/$sdk" -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_OSX_DEPLOYMENT_TARGET=16.4 -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=OFF -DWHISPER_BUILD_SERVER=OFF \
    -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_METAL_EMBED_LIBRARY=ON "$@" > /dev/null
  cmake --build ".engine/$sdk" --target whisper -j 6 > /dev/null
  libtool -static -no_warning_for_no_symbols -o ".engine/$sdk/libaeven-whisper.a" $(find ".engine/$sdk" -name 'lib*.a')
}
build iphoneos
# The simulator computes on the Mac's processor, which has these instructions.
build iphonesimulator -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16
xcodebuild -create-xcframework -library .engine/iphoneos/libaeven-whisper.a -library .engine/iphonesimulator/libaeven-whisper.a -output .engine/AevenWhisperEngine.xcframework > /dev/null
rm -rf .engine/iphoneos .engine/iphonesimulator
