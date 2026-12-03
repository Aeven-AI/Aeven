#!/bin/sh
# Start a React app built with Vite in a new folder, from the image's app template:
# its starting source, and a link to the template's shared, read-only packages.
#
#   aeven-new-app <folder>
set -eu
[ $# -eq 1 ] || { echo "usage: aeven-new-app <folder>" >&2; exit 2; }
FOLDER=$1
IMAGE=$(cd "$(dirname "$0")/.." && pwd)
# The version `current` names now, so a later template version never changes this app.
TEMPLATE=$(cd "$IMAGE/app-template/current" && pwd -P)

if [ -e "$FOLDER" ] && [ -n "$(ls -A "$FOLDER")" ]; then
  echo "aeven-new-app: $FOLDER is not empty" >&2
  exit 1
fi
mkdir -p "$FOLDER"
cp -R "$TEMPLATE/project/." "$FOLDER/"
ln -s "$TEMPLATE/node_modules" "$FOLDER/node_modules"
echo "aeven-new-app: made $FOLDER; build it with: cd $FOLDER && aeven-build"
