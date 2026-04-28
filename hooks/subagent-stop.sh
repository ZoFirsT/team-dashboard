#!/usr/bin/env bash
# Claude Code → SubagentStop event
set -e
DIR="$(dirname "$0")"

INPUT="$(cat || true)"
AGENT=""

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  AGENT="$(printf '%s' "$INPUT" | jq -r '.tool_input.subagent_type // .tool_input.agent // .agent // ""' 2>/dev/null || true)"
fi

[ -z "$AGENT" ] && AGENT="agent"

# Compact wire form: k=s (agent_done), a=agent
"$DIR/_post-event.sh" "{\"k\":\"s\",\"a\":\"${AGENT}\"}"
