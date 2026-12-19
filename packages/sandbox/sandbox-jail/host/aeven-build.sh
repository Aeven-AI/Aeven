#!/bin/sh
# Build the app in the current folder into dist/, printing only warnings and
# errors. A phone app made with Expo is built as its browser version.
#
# Other apps are built with Vite. Starts Vite with Node directly, without npm, and does not
# check types: `npm run check` does. Node loads vite.config.ts itself: Vite's
# default loader writes a temporary file into node_modules, which here is the
# template's read-only shared folder, and fails.
#
# An app that arrived without its node_modules link, such as a copy someone
# sent, gets the link to the installed template version whose starting
# package.json declares exactly the app's packages and versions.
#
# With --android, a phone app is made into an Android file for the person's own
# phone instead, at the place that follows.
#
#   aeven-build [vite build or expo export options]
#   aeven-build --android <file.apk>
set -eu
if [ ! -e node_modules ] && [ ! -L node_modules ] && [ -f package.json ]; then
  IMAGE=$(cd "$(dirname "$0")/.." && pwd)
  # Newest version first; `current` and a version still being installed are skipped.
  TEMPLATE=$(node -e '
    const { existsSync, readFileSync, readdirSync } = require("node:fs")
    const { join } = require("node:path")
    const packages = (file) => {
      const json = JSON.parse(readFileSync(file, "utf8"))
      const sorted = (deps) => Object.entries(deps ?? {}).sort(([a], [b]) => a < b ? -1 : 1)
      return JSON.stringify([sorted(json.dependencies), sorted(json.devDependencies)])
    }
    const [app, ...roots] = process.argv.slice(1)
    const wanted = packages(app)
    const versions = roots.filter(root => existsSync(root)).flatMap(root => readdirSync(root)
      .filter(name => name !== "current" && !name.endsWith(".staging"))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true })).map(name => join(root, name)))
    const match = versions.find((version) => {
      try { return packages(join(version, "project", "package.json")) === wanted } catch { return false }
    })
    if (match !== undefined) process.stdout.write(match)
  ' package.json "$IMAGE/app-template" "$IMAGE/phone-template")
  [ -n "$TEMPLATE" ] || {
    echo "aeven-build: this app's packages differ from those Æven installed for every app; it can be built in Æven Desktop" >&2
    # app-preview reads this status as "not here".
    exit 3
  }
  ln -s "$TEMPLATE/node_modules" node_modules
fi
if [ "${1:-}" = --android ]; then
  [ $# -eq 2 ] || { echo "usage: aeven-build --android <file.apk>" >&2; exit 2; }
  # The Android app every phone app is put into stands beside the template's packages, which this app links.
  ANDROID=$(dirname "$(readlink -f node_modules)")/android
  [ -f app.json ] && [ -f "$ANDROID/base.apk" ] || {
    echo "aeven-build: no Android file can be made of this app here; it can be built in Æven Desktop" >&2
    exit 3
  }
  exec node "$ANDROID/make-android-app.mjs" "$2"
fi
if [ -f app.json ] && [ -f node_modules/expo/bin/cli ]; then
  # The bundler keeps what it compiled in its temporary folder, and /tmp is empty in every command: kept in the
  # app, in a folder that file sync and project copies leave out, it makes the next build take under a second instead of several.
  mkdir -p .cache/expo
  LOG=$(env CI=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 TMPDIR="$PWD/.cache/expo" \
    node node_modules/expo/bin/cli export --platform web --max-workers 2 "$@" 2>&1) || { printf '%s\n' "$LOG" >&2; exit 1; }
  printf '%s\n' "$LOG" | grep -i warn >&2 || true
elif [ -f node_modules/vite/bin/vite.js ]; then
  node node_modules/vite/bin/vite.js build --configLoader native --logLevel warn "$@"
else
  echo "aeven-build: no app here; run it in a folder made by aeven-new-app" >&2
  exit 1
fi
echo "aeven-build: built dist/. Check it in the preview. There is no deploy pipeline: nothing publishes it on its own, and the published site keeps its previous version until the person publishes it, so never wait for or check the live site."
