#!/usr/bin/env bash
# Claude Code → PostToolUse event
set -e
DIR="$(dirname "$0")"

INPUT="$(cat || true)"
TOOL=""
SUCCESS="true"
AGENT="${TEAM_DASHBOARD_AGENT:-}"

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  TOOL="$(printf '%s' "$INPUT" | jq -r '.tool_name // .tool // ""' 2>/dev/null || true)"
  ERR="$(printf '%s' "$INPUT" | jq -r '.tool_response.error // .error // ""' 2>/dev/null || true)"
  if [ -n "$ERR" ] && [ "$ERR" != "null" ]; then SUCCESS="false"; fi
  if [ -z "$AGENT" ]; then
    AGENT="$(printf '%s' "$INPUT" | jq -r '.agent // .subagent // ""' 2>/dev/null || true)"
  fi
fi

# Compact wire form: k=t (tool_done), T=tool, o=ok (success boolean)
PAYLOAD="{\"k\":\"t\",\"T\":\"${TOOL}\",\"o\":${SUCCESS}"
if [ -n "$AGENT" ]; then PAYLOAD="${PAYLOAD},\"a\":\"${AGENT}\""; fi
PAYLOAD="${PAYLOAD}}"

"$DIR/_post-event.sh" "$PAYLOAD"
