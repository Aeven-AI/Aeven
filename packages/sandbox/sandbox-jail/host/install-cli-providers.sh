#!/usr/bin/env bash
# Install read-only Claude Code (`claude`), Antigravity (`agy`), and the
# Antigravity stdio-to-UDS MCP bridge relay into /opt/aeven-sandbox so
# hosted-app can run both subscription providers inside per-account jails.
set -euo pipefail

SANDBOX_ROOT="${AVN_SANDBOX_ROOT:-/opt/aeven-sandbox}"
BIN_DIR="${SANDBOX_ROOT}/bin"
SHIM_DIR="${SANDBOX_ROOT}/shim"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CLAUDE_VERSION="${CLAUDE_AGENT_SDK_VERSION:-0.3.334}"
AGY_MANIFEST_BASE="${AGY_MANIFEST_BASE_URL:-https://antigravity-cli-auto-updater-974169037036.us-central1.run.app}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64)
    CLAUDE_ARCH="x64"
    AGY_PLATFORM="linux_amd64"
    ;;
  aarch64|arm64)
    CLAUDE_ARCH="arm64"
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

# 1. Install pinned Claude Code CLI binary (SHA-512 verified against npm metadata)
CLAUDE_PKG="@anthropic-ai/claude-agent-sdk-linux-${CLAUDE_ARCH}"
CLAUDE_META="${TMP_DIR}/claude-meta.json"
curl -fsSL "https://registry.npmjs.org/$(node -e "console.log(encodeURIComponent(process.argv[1]))" "${CLAUDE_PKG}")/${CLAUDE_VERSION}" -o "${CLAUDE_META}"
CLAUDE_URL="$(node -e "const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.dist.tarball)" "${CLAUDE_META}")"
CLAUDE_SHA512_B64="$(node -e "const m = JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log(m.dist.integrity.replace(/^sha512-/,''))" "${CLAUDE_META}")"
curl -fsSL "${CLAUDE_URL}" -o "${TMP_DIR}/claude.tgz"
ACTUAL_CLAUDE_B64="$(openssl dgst -sha512 -binary "${TMP_DIR}/claude.tgz" | openssl base64 -A)"
if [ "${ACTUAL_CLAUDE_B64}" != "${CLAUDE_SHA512_B64}" ]; then
  echo "Claude Code SHA-512 verification failed!" >&2
  exit 1
fi
tar -xzf "${TMP_DIR}/claude.tgz" -C "${TMP_DIR}" package/claude
install -m 0755 "${TMP_DIR}/package/claude" "${BIN_DIR}/claude"
echo "Installed ${BIN_DIR}/claude (${CLAUDE_VERSION})"

# 2. Install official Antigravity CLI binary (SHA-512 verified against Google's release manifest)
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
