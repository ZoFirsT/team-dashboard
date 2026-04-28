# team-dashboard

[![CI](https://github.com/ZoFirsT/team-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/ZoFirsT/team-dashboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen.svg)](.nvmrc)
[![Dependencies](https://img.shields.io/badge/runtime%20deps-1-brightgreen.svg)](package.json)

A live, pixel-art office that visualises a Claude Code session in real
time. Each character on the canvas is one of your sub-agents; tool
calls, prompts, and spawns animate the right character as they happen.
Drop it into any project — install hooks, point it at a roster, open
the page.

```
┌─────────────────────────────────────────────────────────────────────┐
│  TEAM-DASHBOARD HQ          12 events · 3 tools · 1 spawn · 1m 42s  │
├─────────────────────────────────────────────────────────┬───────────┤
│                                                         │ 14:32:01  │
│              [ CHIEF ]                                  │ chief     │
│              [ LEAD  ]                                  │   prompt  │
│                                                         │ "implement│
│  LEADERSHIP   ENGINEERING   QUALITY   SUPPORT           │  step 4…" │
│  PD  PM       BE  FE  DB    SEC QA    i18n             │           │
│                DO            CR        TW              │ 14:32:02  │
│                                                         │ db        │
│   idle   thinking   typing   done   error               │   spawn   │
└─────────────────────────────────────────────────────────┴───────────┘
```

## Why

If you're driving Claude Code with sub-agents and tool calls, you spend
half your time wondering which agent is doing what. This is the
observability layer: every prompt, spawn, and tool call shows up on the
canvas the moment it happens. You can see it stall, see it succeed, see
it fail — and replay any past session at 0.5–8× when you need to.

It's a single Node process, one runtime dependency (`ws`), and a few
shell scripts. No database. No build step. No accounts. It runs on
localhost.

## Install

```bash
# 1. Run the dashboard.
npx team-dashboard

# 2. Inside any Claude Code project, wire up the hooks.
cd /path/to/your/project
npx team-dashboard install

# 3. Optionally, define your team.
npx team-dashboard init        # writes ./roster.json
$EDITOR roster.json
npx team-dashboard --roster ./roster.json
```

Open http://localhost:4242. Use Claude Code as normal — characters
animate as hooks fire.

## Roster

`roster.json` controls who's on your team and how the office is
branded. It's the only file most users will touch.

```json
{
  "project": {
    "name": "MyApp",
    "subtitle": "Team Dashboard",
    "accent": "#22c55e"
  },
  "groups": [
    { "key": "leadership",  "label": "LEADERSHIP" },
    { "key": "engineering", "label": "ENGINEERING" },
    { "key": "quality",     "label": "QUALITY" }
  ],
  "agents": [
    { "name": "chief",   "label": "Chief",   "group": "leadership", "role": "manager" },
    { "name": "lead",    "label": "Lead",    "group": "leadership", "role": "manager" },
    { "name": "backend", "label": "Backend", "group": "engineering" },
    { "name": "frontend","label": "Frontend","group": "engineering" },
    { "name": "qa",      "label": "QA",      "group": "quality" }
  ]
}
```

The first one or two `manager` agents sit top-centre. Everyone else
groups by their `group` field. Visual attributes (hair, shirt,
accessories) are derived deterministically from the agent's name; you
can override per agent — see [docs/ROSTER.md](docs/ROSTER.md). Four
ready-to-go rosters live in [`examples/`](examples/).

## How it works

```
Claude Code session
        │
        │  hooks fire (.claude/hooks/*.sh)
        ▼
   POST /event              {"k":"T","a":"backend","T":"Edit"}
        │                   compact form, ~60% smaller than long-form JSON
        ▼
  ┌──────────────────────────────────────────┐
  │  server (Node 22+, ~600 LOC)             │
  │  • parse event (long or compact)         │
  │  • update in-memory state                │
  │  • compute delta (only what changed)     │
  │  • broadcast over WebSocket              │
  │  • append to session archive on disk     │
  └──────────────────────────────────────────┘
        │
        ▼
  ┌──────────────────────────────────────────┐
  │  browser (canvas at 60 fps)              │
  │  • merge delta into local state          │
  │  • render the pixel-art office           │
  │  • activity log + stats + replay UI      │
  └──────────────────────────────────────────┘
```

Hooks POST events to the server. The server keeps state in memory,
broadcasts deltas over WebSocket, and writes each session to disk on
exit so you can replay it later. The browser maintains its own copy of
state by applying those deltas, and renders everything to a canvas.

Two design choices worth calling out:

**Compact wire format.** Every event is also accepted in single-letter
form: `{"k":"T","a":"backend","T":"Edit","g":"x.ts"}` instead of
`{"kind":"tool_start","agent":"backend","tool":"Edit","target":"x.ts"}`.
The hooks emit compact form by default. Same semantics, half the
bytes. Matters when sessions get long, sit on disk, and might later be
re-read by an LLM where every byte is a token.

**Delta broadcasts.** A typical event affects one agent, bumps a few
counters, and adds one log entry. We send only that, not the full
state. Idle sessions push ~120 bytes per event vs ~6 KB for a full
snapshot.

## CLI

```
team-dashboard [start]            start the server (default subcommand)
team-dashboard install            copy hooks into .claude/hooks/
                                  and register them in settings.json
team-dashboard init [--force]     scaffold roster.json in cwd
team-dashboard send '<json>'      POST a single event
team-dashboard open               open the dashboard in your browser
team-dashboard --version | --help

Flags (start):
  --port  <n>                     override port (default 4242)
  --host  <h>                     override host (default 127.0.0.1)
  --roster <path>                 override roster file
```

## Configuration

| Env var                         | Default                            | Used by |
|---------------------------------|------------------------------------|---------|
| `TEAM_DASHBOARD_PORT`           | `4242`                             | server  |
| `TEAM_DASHBOARD_HOST`           | `127.0.0.1`                        | server  |
| `TEAM_DASHBOARD_ROSTER`         | `./roster.json` or built-in        | server  |
| `TEAM_DASHBOARD_SESSIONS_DIR`   | `./.team-dashboard-sessions`       | server  |
| `TEAM_DASHBOARD_MAX_LOG`        | `200`                              | server  |
| `TEAM_DASHBOARD_MAX_EVENTS`     | `5000`                             | server  |
| `TEAM_DASHBOARD_URL`            | `http://127.0.0.1:4242/event`      | hooks   |
| `TEAM_DASHBOARD_AGENT`          | _(unset)_                          | hooks   |

## Endpoints

| Method | Path           | Returns                              |
|--------|----------------|--------------------------------------|
| GET    | `/`            | dashboard HTML                       |
| GET    | `/health`      | `{ok, uptime, sessionId, version}`   |
| GET    | `/config`      | roster + project config              |
| GET    | `/state`       | full in-memory state                 |
| GET    | `/stats`       | trimmed state (no event buffer)      |
| GET    | `/sessions`    | list of archived sessions            |
| GET    | `/sessions/:f` | one archived session (for replay)    |
| GET    | `/export`      | current session as a JSON download   |
| POST   | `/event`       | ingest an event (long or compact)    |
| POST   | `/reset`       | wipe state, archive current session  |
| WS     | `/ws`          | snapshot on connect, then deltas     |

See [docs/PROTOCOL.md](docs/PROTOCOL.md) for the full event schema.

## Keyboard

```
/         focus the log filter        t   toggle timeline drawer
Esc       clear filter / close        p   pause animations
1–4       switch sidebar tab          m   mute error alerts
?         show keyboard shortcuts     e   export current session
click     inspect agent on canvas     r   refresh sessions list
```

## What you get

- Pixel-art office, drawn entirely from code (no sprite sheets)
- Activity log with chips + free-text filter
- Agent panel: tool durations, recent tools, error counts, active time
- Stats: top tools (with average ms), top agents, spawn graph
- Mini-Gantt timeline of the last 60 seconds
- Session archive on disk + replay UI with a 0.5×–8× scrubber
- Resizable sidebar, error toasts with audio alert (mutable)
- Reduced-motion support, focus rings, screen-reader live regions

## Layout

```
team-dashboard/
├── README.md                LICENSE  CHANGELOG.md
├── package.json             .editorconfig  .nvmrc
├── bin/team-dashboard.js    CLI entry point
├── server/index.js          HTTP + WebSocket server
├── public/                  index.html, styles.css, app.js, favicon.svg
├── config/                  default.roster.json
├── hooks/                   bash scripts to install into .claude/hooks/
├── examples/                minimal / dev-team / research / large rosters
├── docs/                    PROTOCOL  INTEGRATION  CONFIGURATION  ROSTER  ARCHITECTURE
├── test/                    smoke.js
└── .github/                 CI workflow, dependabot, issue / PR templates
```

## Performance

| Metric                                | Budget   | Measured |
|---------------------------------------|----------|----------|
| Idle CPU (canvas + WS open)           | < 3%     | ~1.5%    |
| Memory (15 agents, 200 events)        | < 20 MB  | ~6 MB    |
| Wire bytes per event (delta)          | < 200    | ~120     |
| Wire bytes per event (full snapshot)  | < 8 KB   | ~6 KB    |
| First paint (cold)                    | < 200 ms | ~80 ms   |

## Status

Production-ready for personal and team use. Localhost only by design —
it's a developer tool, not a service.

## License

[MIT](LICENSE).
