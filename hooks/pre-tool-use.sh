#!/usr/bin/env bash
# Claude Code → PreToolUse event
#
# Claude Code passes a JSON envelope with at least { tool_name, tool_input }.
# We translate that into a `tool_start` event for the dashboard.
set -e
DIR="$(dirname "$0")"

INPUT="$(cat || true)"

TOOL=""
TARGET=""
AGENT="${TEAM_DASHBOARD_AGENT:-}"

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  TOOL="$(printf '%s' "$INPUT" | jq -r '.tool_name // .tool // ""' 2>/dev/null || true)"
  # Best-effort target: file_path, path, command, url
  TARGET="$(printf '%s' "$INPUT" | jq -r '
    .tool_input.file_path
    // .tool_input.path
    // .tool_input.command
    // .tool_input.url
    // .tool_input.notebook_path
    // ""
  ' 2>/dev/null || true)"
  if [ -z "$AGENT" ]; then
    AGENT="$(printf '%s' "$INPUT" | jq -r '.agent // .subagent // ""' 2>/dev/null || true)"
  fi
fi

# Fallbacks if jq is missing
if [ -z "$TOOL" ] && [ -n "$INPUT" ]; then
  TOOL="$(printf '%s' "$INPUT" | sed -n 's/.*"tool_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
fi

# Truncate target
TARGET="${TARGET:0:200}"
TARGET="${TARGET//\\/\\\\}"
TARGET="${TARGET//\"/\\\"}"
TARGET="${TARGET//$'\n'/ }"

# Compact wire form: k=T (tool_start), T=tool name, g=target, a=agent
PAYLOAD="{\"k\":\"T\",\"T\":\"${TOOL}\",\"g\":\"${TARGET}\""
if [ -n "$AGENT" ]; then PAYLOAD="${PAYLOAD},\"a\":\"${AGENT}\""; fi
PAYLOAD="${PAYLOAD}}"

"$DIR/_post-event.sh" "$PAYLOAD"
