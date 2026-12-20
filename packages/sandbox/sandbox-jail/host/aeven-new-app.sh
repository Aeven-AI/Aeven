#!/bin/sh
# Start an app in a new folder from one of the image's templates: its starting
# source, and a link to the template's shared, read-only packages. Without an
# option the app is a React app built with Vite; `--phone` makes a phone app for
# iPhone and Android with Expo.
#
#   aeven-new-app [--phone] <folder>
set -eu
KIND=app-template
if [ "${1:-}" = --phone ]; then KIND=phone-template; shift; fi
[ $# -eq 1 ] || { echo "usage: aeven-new-app [--phone] <folder>" >&2; exit 2; }
FOLDER=$1
IMAGE=$(cd "$(dirname "$0")/.." && pwd)
if [ "$KIND" = phone-template ] && [ ! -d "$IMAGE/$KIND/current" ]; then
  echo "aeven-new-app: phone apps cannot be made here yet" >&2
  exit 1
fi
# The version `current` names now, so a later template version never changes this app.
TEMPLATE=$(cd "$IMAGE/$KIND/current" && pwd -P)

if [ -e "$FOLDER" ] && [ -n "$(ls -A "$FOLDER")" ]; then
  echo "aeven-new-app: $FOLDER is not empty" >&2
  exit 1
fi
mkdir -p "$FOLDER"
cp -R "$TEMPLATE/project/." "$FOLDER/"
ln -s "$TEMPLATE/node_modules" "$FOLDER/node_modules"
if [ "$KIND" = phone-template ]; then
  # The name under the icon, the address part and the link scheme, as the web-apps skill's new-app.mjs sets them.
  node -e '
    const { readFileSync, writeFileSync } = require("node:fs")
    const { basename, join, resolve } = require("node:path")
    const folder = resolve(process.argv[1])
    const name = basename(folder).toLowerCase().replace(/[^a-z0-9._~-]+/gu, "-").replace(/^[._-]+/u, "") || "app"
    const edit = (file, change) => {
      const path = join(folder, file)
      const json = JSON.parse(readFileSync(path, "utf8"))
      change(json)
      writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`)
    }
    edit("package.json", (json) => { json.name = name })
    edit("app.json", ({ expo }) => {
      expo.name = basename(folder)
      expo.slug = name.replace(/[^a-z0-9-]+/gu, "-")
      expo.scheme = name.replace(/[^a-z0-9]+/gu, "").replace(/^[0-9]+/u, "") || "app"
    })
  ' "$FOLDER"
fi
echo "aeven-new-app: made $FOLDER; build it with: cd $FOLDER && aeven-build"
if [ "$KIND" = phone-template ]; then echo "It has no icon yet: make it in this same go, as “The icon” in the phone guide says."; fi
