#!/bin/sh
# Build the app in the current folder with Vite into dist/, printing only
# warnings and errors. Starts Vite with Node directly, without npm, and does not
# check types: `npm run check` does. Node loads vite.config.ts itself: Vite's
# default loader writes a temporary file into node_modules, which here is the
# template's read-only shared folder, and fails.
#
# An app that arrived without its node_modules link, such as a copy someone
# sent, gets the link to the installed template version whose starting
# package.json declares exactly the app's packages and versions.
#
#   aeven-build [vite build options]
set -eu
if [ ! -e node_modules ] && [ ! -L node_modules ] && [ -f package.json ]; then
  IMAGE=$(cd "$(dirname "$0")/.." && pwd)
  # Newest version first; `current` and a version still being installed are skipped.
  TEMPLATE=$(node -e '
    const { readFileSync, readdirSync } = require("node:fs")
    const { join } = require("node:path")
    const packages = (file) => {
      const json = JSON.parse(readFileSync(file, "utf8"))
      const sorted = (deps) => Object.entries(deps ?? {}).sort(([a], [b]) => a < b ? -1 : 1)
      return JSON.stringify([sorted(json.dependencies), sorted(json.devDependencies)])
    }
    const [root, app] = process.argv.slice(1)
    const wanted = packages(app)
    const versions = readdirSync(root).filter(name => name !== "current" && !name.endsWith(".staging"))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    const match = versions.find((version) => {
      try { return packages(join(root, version, "project", "package.json")) === wanted } catch { return false }
    })
    if (match !== undefined) process.stdout.write(join(root, match))
  ' "$IMAGE/app-template" package.json)
  [ -n "$TEMPLATE" ] || {
    echo "aeven-build: this app's packages differ from those Æven installed for every app; it can be built in Æven Desktop" >&2
    exit 1
  }
  ln -s "$TEMPLATE/node_modules" node_modules
fi
[ -f node_modules/vite/bin/vite.js ] || { echo "aeven-build: no app here; run it in a folder made by aeven-new-app" >&2; exit 1; }
node node_modules/vite/bin/vite.js build --configLoader native --logLevel warn "$@"
echo "aeven-build: built dist/. Check it in the preview. There is no deploy pipeline: nothing publishes it on its own, and the published site keeps its previous version until the person publishes it, so never wait for or check the live site."
