#!/usr/bin/env bash
# Claude Code → SubagentStart event (Task tool spawns a sub-agent).
#
# Claude Code passes the agent name in the Task tool input. We surface it
# as `agent_start` for the dashboard.
set -e
DIR="$(dirname "$0")"

INPUT="$(cat || true)"
AGENT=""
DETAIL=""
SPAWNER="${TEAM_DASHBOARD_AGENT:-}"

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  AGENT="$(printf '%s' "$INPUT" | jq -r '.tool_input.subagent_type // .tool_input.agent // .agent // ""' 2>/dev/null || true)"
  DETAIL="$(printf '%s' "$INPUT" | jq -r '.tool_input.description // .description // ""' 2>/dev/null || true)"
fi

DETAIL="${DETAIL:0:120}"
DETAIL="${DETAIL//\\/\\\\}"
DETAIL="${DETAIL//\"/\\\"}"
DETAIL="${DETAIL//$'\n'/ }"

[ -z "$AGENT" ] && AGENT="agent"

# Compact wire form: k=S (agent_start), a=agent, d=detail, p=spawner
PAYLOAD="{\"k\":\"S\",\"a\":\"${AGENT}\",\"d\":\"${DETAIL}\""
if [ -n "$SPAWNER" ]; then PAYLOAD="${PAYLOAD},\"p\":\"${SPAWNER}\""; fi
PAYLOAD="${PAYLOAD}}"

"$DIR/_post-event.sh" "$PAYLOAD"
