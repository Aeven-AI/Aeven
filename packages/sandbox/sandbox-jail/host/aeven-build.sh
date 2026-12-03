#!/bin/sh
# Build the app in the current folder with Vite into dist/, printing only
# warnings and errors. Starts Vite with Node directly, without npm, and does not
# check types: `npm run check` does.
#
#   aeven-build [vite build options]
set -eu
[ -f node_modules/vite/bin/vite.js ] || { echo "aeven-build: no app here; run it in a folder made by aeven-new-app" >&2; exit 1; }
node node_modules/vite/bin/vite.js build --logLevel warn "$@"
echo "aeven-build: built dist/"
