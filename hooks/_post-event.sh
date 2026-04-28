#!/usr/bin/env bash
# _post-event.sh — best-effort event poster.
#
# Reads JSON on stdin and POSTs to the dashboard. Fails silently in 0.3s
# if the dashboard isn't running, so it never blocks Claude Code.
#
# Override URL with: TEAM_DASHBOARD_URL=http://other:port/event
set -e

URL="${TEAM_DASHBOARD_URL:-http://127.0.0.1:4242/event}"
PAYLOAD="${1:-$(cat)}"

curl --silent --show-error \
     --max-time 0.3 \
     --connect-timeout 0.2 \
     -H 'content-type: application/json' \
     -X POST \
     -d "$PAYLOAD" \
     "$URL" \
     >/dev/null 2>&1 || true
