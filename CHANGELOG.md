# Changelog

All notable changes to this project are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/) and this
project adheres to [Semantic Versioning](https://semver.org/).

## 1.0.0 — 2026-04-27

First public release.

### Added
- Config-driven roster — `roster.json` defines team, groups, and
  branding. Per-agent visuals (hair, shirt, accessories) are derived
  deterministically from the agent name; explicit overrides are
  supported.
- Compact wire protocol — single-letter event codes and field keys
  reduce hook payloads by roughly 60% versus the long form. The server
  accepts both forms transparently.
- Delta-based WebSocket broadcasts — only the agents that changed plus
  the new log entry are sent on each event, not the full state.
- CLI — `team-dashboard` with `start`, `install`, `init`, `send`, and
  `open` subcommands.
- Hook auto-installer — copies the bash hooks into `.claude/hooks/`
  and registers them in `.claude/settings.json`.
- Session persistence — every session is archived to disk as JSON.
- Replay — open any past session and scrub through it at 0.5× to 8×.
- Agent detail panel — live tool, duration history, error count,
  recent tools, active time.
- Stats — top tools (with average ms), top agents, spawn graph.
- Mini-Gantt timeline — last 60 seconds of activity per agent.
- Filterable activity log — chips per kind, free-text search.
- Error alerts — full-screen flash, audio beep (mutable), toast.
- Keyboard shortcuts: `/`, `?`, `1`–`4`, `t`, `p`, `m`, `e`, `r`.
- Resizable sidebar, persisted to localStorage.
- Reduced-motion support, visible focus rings, screen-reader live
  regions.

### Notes
- Single runtime dependency: `ws`.
- Node 22+.
- Server binds to `127.0.0.1` only.
- Hooks fail silently within 300 ms if the dashboard is down — your
  Claude Code session is unaffected.
- All visual assets are drawn programmatically. No sprite sheets, no
  asset licensing.
