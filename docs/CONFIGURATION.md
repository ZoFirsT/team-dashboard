# Configuration

Everything has a sensible default. You can override it via env var or
CLI flag.

## Environment variables

| Env var                        | Default                                | Description                                       |
|--------------------------------|----------------------------------------|---------------------------------------------------|
| `TEAM_DASHBOARD_PORT`          | `4242`                                 | server port                                       |
| `TEAM_DASHBOARD_HOST`          | `127.0.0.1`                            | bind host (don't expose off-machine)              |
| `TEAM_DASHBOARD_ROSTER`        | `./roster.json` or built-in            | absolute or relative path to roster file          |
| `TEAM_DASHBOARD_SESSIONS_DIR`  | `<cwd>/.team-dashboard-sessions`       | where archived sessions go                        |
| `TEAM_DASHBOARD_MAX_LOG`       | `200`                                  | activity-log entries kept in memory               |
| `TEAM_DASHBOARD_MAX_EVENTS`    | `5000`                                 | events kept for replay (per session)              |
| `TEAM_DASHBOARD_URL`           | `http://127.0.0.1:4242/event`          | _(hooks)_ event-ingest URL                        |
| `TEAM_DASHBOARD_AGENT`         | _(unset)_                              | _(hooks)_ override the acting agent on tool events |

## CLI flags

```
team-dashboard [start]              start the server (default subcommand)

  --port <n>                        override TEAM_DASHBOARD_PORT
  --host <h>                        override TEAM_DASHBOARD_HOST
  --roster <path>                   override TEAM_DASHBOARD_ROSTER
  --version | -v
  --help    | -h
```

## Roster resolution

When the server starts it picks the first existing roster file from:

1. `--roster <path>` (CLI)
2. `TEAM_DASHBOARD_ROSTER` (env)
3. `./roster.json` (cwd)
4. `./.team-dashboard.roster.json` (cwd)
5. The bundled `config/default.roster.json`

If none of those exist, the bundled default is used.

## Sessions on disk

Each completed session is written as a JSON file:

```
.team-dashboard-sessions/
  session-2026-04-27T08-55-18-138Z-4c7b6e06.json
  session-2026-04-27T09-12-04-820Z-91ad32f1.json
  ...
```

Format: `session-<ISO timestamp>-<short id>.json`. Each file is
self-contained — events plus final state — so you can grep them, share
them, or re-import them via the Sessions tab.

To wipe history:

```bash
rm -rf .team-dashboard-sessions
```

## Long sessions

For very long sessions, raise the event buffer:

```bash
TEAM_DASHBOARD_MAX_EVENTS=20000 team-dashboard
```

The buffer caps memory; older events drop off the tail but the on-disk
archive is unaffected.

## Multiple instances

Run multiple servers on different ports for different projects:

```bash
TEAM_DASHBOARD_PORT=4242 team-dashboard --roster ./roster-a.json &
TEAM_DASHBOARD_PORT=4243 team-dashboard --roster ./roster-b.json &
```

Then point each project's hooks at the right URL:

```bash
# in project-a's shell, or .claude/settings.json env block:
export TEAM_DASHBOARD_URL=http://127.0.0.1:4242/event
```
