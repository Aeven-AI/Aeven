#!/bin/sh
# Add the phone app template to the hosted sandbox image: the packages every
# phone app made with `aeven-new-app --phone` shares, installed once and
# read-only. The starting app is the web-apps skill's own Expo template, so the
# cloud and Æven Desktop start from the same project. Run as root on the Host,
# after install-app-template.sh; safe to rerun.
#
#   sudo sh install-phone-template.sh [image]
#
# image defaults to /opt/aeven-sandbox. A version, named after the template's
# content, is installed into <image>/phone-template/<version> and `current`
# moves to it; an app links the version it was made from, so older versions stay
# installed.
set -eu
IMAGE=${1:-/opt/aeven-sandbox}
HERE=$(cd "$(dirname "$0")" && pwd)
SOURCE=$(cd "$HERE/../../../preset/agent-presets/presets/aeven/skills/web-apps/templates/expo" && pwd)

[ "$(id -u)" = 0 ] || { echo "install-phone-template: run as root" >&2; exit 1; }
[ -d "$IMAGE/bin" ] || { echo "install-phone-template: no image at $IMAGE" >&2; exit 1; }

VERSION=$(cd "$SOURCE" && find . -type f ! -path './node_modules/*' | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-16)
TARGET="$IMAGE/phone-template/$VERSION"
STAGE="$TARGET.staging"
if [ ! -d "$TARGET" ]; then
  rm -rf "$STAGE"
  mkdir -p "$STAGE"
  # Jailed commands run as another user, so the folders must be readable whatever root's umask.
  chmod 0755 "$IMAGE/phone-template"
  cp -R "$SOURCE" "$STAGE/project"
  rm -rf "$STAGE/project/node_modules"
  # The template keeps its dotfiles under names that start with `_`, as new-app.mjs expects them.
  for file in "$STAGE/project"/_*; do
    [ ! -e "$file" ] || mv "$file" "$STAGE/project/.$(basename "$file" | cut -c2-)"
  done
  cp "$SOURCE/package.json" "$SOURCE/package-lock.json" "$STAGE/"
  # Install scripts run here, as root outside every jail, and never inside one.
  npm ci --prefix "$STAGE" --no-audit --no-fund --loglevel=error
  chmod -R a+rX,go-w "$STAGE"
  mv "$STAGE" "$TARGET"
fi
ln -sfn "$VERSION" "$IMAGE/phone-template/current"

install -m 0755 "$HERE/aeven-new-app.sh" "$IMAGE/bin/aeven-new-app"
install -m 0755 "$HERE/aeven-build.sh" "$IMAGE/bin/aeven-build"
install -m 0755 "$HERE/package-manager-guard.sh" "$IMAGE/bin/npm"
install -m 0755 "$HERE/package-manager-guard.sh" "$IMAGE/bin/pnpm"

echo "install-phone-template: version $VERSION at $TARGET"
