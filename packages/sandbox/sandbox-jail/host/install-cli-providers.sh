#!/usr/bin/env bash
# Install read-only Antigravity (`agy`) and its stdio-to-UDS MCP bridge relay
# into /opt/aeven-sandbox so hosted-app can run it inside per-account jails.
set -euo pipefail

SANDBOX_ROOT="${AVN_SANDBOX_ROOT:-/opt/aeven-sandbox}"
BIN_DIR="${SANDBOX_ROOT}/bin"
SHIM_DIR="${SANDBOX_ROOT}/shim"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

AGY_MANIFEST_BASE="${AGY_MANIFEST_BASE_URL:-https://antigravity-cli-auto-updater-974169037036.us-central1.run.app}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64)
    AGY_PLATFORM="linux_amd64"
    ;;
  aarch64|arm64)
    AGY_PLATFORM="linux_arm64"
    ;;
  *)
    echo "Unsupported architecture: ${ARCH}" >&2
    exit 1
    ;;
esac

mkdir -p "${BIN_DIR}" "${SHIM_DIR}"

install -m 0644 "${SCRIPT_DIR}/aeven-mcp-relay.mjs" "${SHIM_DIR}/aeven-mcp-relay.mjs"
echo "Installed ${SHIM_DIR}/aeven-mcp-relay.mjs"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

# Install official Antigravity CLI binary (SHA-512 verified against Google's release manifest)
AGY_META="${TMP_DIR}/agy-manifest.json"
curl -fsSL "${AGY_MANIFEST_BASE}/manifests/${AGY_PLATFORM}.json" -o "${AGY_META}"
AGY_URL="$(node -e "const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.url)" "${AGY_META}")"
AGY_SHA512_HEX="$(node -e "const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.sha512)" "${AGY_META}")"
AGY_VER="$(node -e "const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.version)" "${AGY_META}")"
curl -fsSL "${AGY_URL}" -o "${TMP_DIR}/agy.tar.gz"
ACTUAL_AGY_HEX="$(sha512sum "${TMP_DIR}/agy.tar.gz" | awk '{print $1}')"
if [ "${ACTUAL_AGY_HEX}" != "${AGY_SHA512_HEX}" ]; then
  echo "Antigravity CLI SHA-512 verification failed!" >&2
  exit 1
fi
mkdir -p "${TMP_DIR}/agy-extract"
tar -xzf "${TMP_DIR}/agy.tar.gz" -C "${TMP_DIR}/agy-extract"
# The release archive ships the CLI as `antigravity`; it is installed as `agy`.
AGY_BIN="$(find "${TMP_DIR}/agy-extract" -type f \( -name agy -o -name antigravity \) | head -n 1)"
if [ -z "${AGY_BIN}" ]; then
  echo "Could not find agy binary in archive!" >&2
  exit 1
fi
install -m 0755 "${AGY_BIN}" "${BIN_DIR}/agy"
echo "Installed ${BIN_DIR}/agy (${AGY_VER})"
