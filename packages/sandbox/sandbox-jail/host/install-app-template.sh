#!/bin/sh
# Add the app template to the hosted sandbox image: the packages every app made
# with aeven-new-app shares, installed once and read-only, those packages
# prebuilt for an import map, the aeven-new-app and aeven-build commands, and
# npm and pnpm wrappers that refuse to change such an app's packages.
# Run as root on the Host; safe to rerun.
#
#   sudo sh install-app-template.sh [image] [vendor-origin]
#
# image defaults to /opt/aeven-sandbox; vendor-origin, where the prebuilt
# packages are served, defaults to https://vendor.aeven.app. A version is
# installed into <image>/app-template/<version> and `current` moves to it; an
# app links the version it was made from, so older versions stay installed.
set -eu
IMAGE=${1:-/opt/aeven-sandbox}
VENDOR_ORIGIN=${2:-https://vendor.aeven.app}
HERE=$(cd "$(dirname "$0")" && pwd)
SOURCE="$HERE/app-template"

[ "$(id -u)" = 0 ] || { echo "install-app-template: run as root" >&2; exit 1; }
[ -d "$IMAGE/bin" ] || { echo "install-app-template: no image at $IMAGE" >&2; exit 1; }

VERSION=$(node -p "require('$SOURCE/package.json').version")
TARGET="$IMAGE/app-template/$VERSION"
STAGE="$TARGET.staging"
rm -rf "$STAGE"
mkdir -p "$STAGE"
# Jailed commands run as another user, so the folders must be readable whatever root's umask.
chmod 0755 "$IMAGE/app-template"
cp "$SOURCE/package.json" "$SOURCE/package-lock.json" "$STAGE/"
cp -R "$SOURCE/project" "$STAGE/project"
# Install scripts run here, as root outside every jail, and never inside one.
npm ci --prefix "$STAGE" --no-audit --no-fund --loglevel=error
node "$SOURCE/build-vendor.mjs" "$STAGE" "$VENDOR_ORIGIN/$VERSION/"
chmod -R a+rX,go-w "$STAGE"
rm -rf "$TARGET"
mv "$STAGE" "$TARGET"
ln -sfn "$VERSION" "$IMAGE/app-template/current"

install -m 0755 "$HERE/aeven-new-app.sh" "$IMAGE/bin/aeven-new-app"
install -m 0755 "$HERE/aeven-build.sh" "$IMAGE/bin/aeven-build"
install -m 0755 "$HERE/package-manager-guard.sh" "$IMAGE/bin/npm"
install -m 0755 "$HERE/package-manager-guard.sh" "$IMAGE/bin/pnpm"

echo "install-app-template: version $VERSION at $TARGET; serve $TARGET/vendor at $VENDOR_ORIGIN/$VERSION/"
