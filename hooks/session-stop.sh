#!/usr/bin/env bash
# Claude Code → Stop event
# Compact wire form: { "k": "b" }
set -e
DIR="$(dirname "$0")"
"$DIR/_post-event.sh" '{"k":"b"}'
