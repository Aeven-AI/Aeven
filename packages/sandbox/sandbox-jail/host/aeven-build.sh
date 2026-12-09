#!/bin/sh
# Build the app in the current folder with Vite into dist/, printing only
# warnings and errors. Starts Vite with Node directly, without npm, and does not
# check types: `npm run check` does. Node loads vite.config.ts itself: Vite's
# default loader writes a temporary file into node_modules, which here is the
# template's read-only shared folder, and fails.
#
#   aeven-build [vite build options]
set -eu
[ -f node_modules/vite/bin/vite.js ] || { echo "aeven-build: no app here; run it in a folder made by aeven-new-app" >&2; exit 1; }
node node_modules/vite/bin/vite.js build --configLoader native --logLevel warn "$@"
echo "aeven-build: built dist/"
