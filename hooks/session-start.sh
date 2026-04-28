#!/usr/bin/env bash
# Claude Code → SessionStart event
# Compact wire form: { "k": "B" } — see docs/PROTOCOL.md
set -e
DIR="$(dirname "$0")"
"$DIR/_post-event.sh" '{"k":"B"}'
