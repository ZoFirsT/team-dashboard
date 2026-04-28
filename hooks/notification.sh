#!/usr/bin/env bash
# Claude Code → Notification event
set -e
DIR="$(dirname "$0")"

INPUT="$(cat || true)"
MSG=""

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  MSG="$(printf '%s' "$INPUT" | jq -r '.message // .text // ""' 2>/dev/null || true)"
fi

MSG="${MSG:0:120}"
MSG="${MSG//\\/\\\\}"
MSG="${MSG//\"/\\\"}"
MSG="${MSG//$'\n'/ }"

# Compact wire form: k=n (notification), m=message
"$DIR/_post-event.sh" "{\"k\":\"n\",\"m\":\"${MSG}\"}"
