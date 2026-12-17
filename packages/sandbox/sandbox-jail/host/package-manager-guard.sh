#!/bin/sh
# Installed as npm and pnpm ahead of the real ones on the jail's PATH: runs the
# real package manager, except that it refuses to change the packages of an app
# made by aeven-new-app, whose node_modules is the app template's shared,
# read-only one. Left alone, npm would replace that link with a private copy of
# every package.
set -eu
NAME=$(basename "$0")
HERE=$(cd "$(dirname "$0")" && pwd -P)

# The real package manager: the next one on PATH after this folder.
REAL=
IFS=:
for dir in $PATH; do
  [ -n "$dir" ] && [ -x "$dir/$NAME" ] || continue
  [ "$(cd "$dir" && pwd -P)" = "$HERE" ] && continue
  REAL="$dir/$NAME"
  break
done
unset IFS
[ -n "$REAL" ] || { echo "$NAME: not installed" >&2; exit 127; }

# The first argument that is not an option is the command.
COMMAND=
for arg in "$@"; do
  case "$arg" in -*) ;; *) COMMAND=$arg; break ;; esac
done
case "$COMMAND" in
  i|in|ins|inst|insta|instal|install|isnt|isnta|isntal|isntall|add|ci|clean-install|install-clean|it|install-test|cit|\
  update|up|upgrade|udpate|uninstall|un|unlink|remove|rm|r|dedupe|ddp|prune|link|ln|rebuild|rb|import)
    dir=$PWD
    while [ "$dir" != / ] && [ ! -f "$dir/package.json" ]; do dir=$(dirname "$dir"); done
    case "$(readlink "$dir/node_modules" 2>/dev/null || true)" in
      */app-template/*/node_modules|*/phone-template/*/node_modules)
        echo "$NAME: this app uses the packages Æven installed for every app, and no others can be added here." >&2
        echo "$NAME: build it with aeven-build; an app that needs other packages is built in Æven Desktop." >&2
        exit 1 ;;
    esac ;;
esac
exec "$REAL" "$@"
