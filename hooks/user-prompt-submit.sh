#!/usr/bin/env bash
# Claude Code → UserPromptSubmit event
#
# stdin payload from Claude is a JSON object that includes `prompt`.
# We extract it (best-effort, no jq dependency) and forward it.
set -e
DIR="$(dirname "$0")"

# Capture stdin if anything is piped
INPUT="$(cat || true)"

# Try to grab the user prompt — prefer jq if available, fallback to a simple regex.
TEXT=""
if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  TEXT="$(printf '%s' "$INPUT" | jq -r '.prompt // .text // ""' 2>/dev/null || true)"
fi
if [ -z "$TEXT" ] && [ -n "$INPUT" ]; then
  TEXT="$(printf '%s' "$INPUT" | sed -n 's/.*"prompt"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
fi

# Truncate to 200 chars and JSON-escape minimally
TEXT="${TEXT:0:200}"
TEXT="${TEXT//\\/\\\\}"
TEXT="${TEXT//\"/\\\"}"
TEXT="${TEXT//$'\n'/ }"
TEXT="${TEXT//$'\r'/}"

# Compact wire form: k=p (user_prompt), x=text
"$DIR/_post-event.sh" "{\"k\":\"p\",\"x\":\"${TEXT}\"}"
