#!/usr/bin/env bash
set -euo pipefail

PORT="${PORT:-18140}"
if [ -z "${BRIDGE_TOKEN:-}" ]; then
  ENV_FILE="${ENV_FILE:-$HOME/.config/rakazo-opencode-bridge/env}"
  if [ -f "$ENV_FILE" ]; then
    # shellcheck disable=SC1090
    . "$ENV_FILE"
  fi
fi
: "${BRIDGE_TOKEN:?BRIDGE_TOKEN not set and env file not found}"

BASE="http://127.0.0.1:${PORT}"
HDR=(-H "Authorization: Bearer ${BRIDGE_TOKEN}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream")

echo "== initialize =="
curl -sS -m 30 -X POST "${BASE}/mcp" "${HDR[@]}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}' >/dev/null

echo "== tools/list =="
curl -sS -m 30 -X POST "${BASE}/mcp" "${HDR[@]}" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' | head -c 300
echo

echo "== tools/call =="
MODEL="${MODEL:-opencode/big-pickle}"
OUT="$(curl -sS -m 300 -X POST "${BASE}/mcp" "${HDR[@]}" \
  -d "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"opencode_run\",\"arguments\":{\"prompt\":\"Reply with exactly: BRIDGE_OK\",\"model\":\"${MODEL}\"}}}")"
printf '%s\n' "$OUT"

if printf '%s' "$OUT" | grep -q "BRIDGE_OK"; then
  echo "SMOKE OK"
else
  echo "SMOKE FAIL: BRIDGE_OK not found" >&2
  exit 1
fi
