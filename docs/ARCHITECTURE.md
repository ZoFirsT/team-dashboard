# Architecture

A short tour of how the pieces fit. About 2,000 lines of code total,
one runtime dependency, one process.

## Data flow

```
┌─────────────────┐  POST /event   ┌──────────────┐    WS delta    ┌─────────────┐
│  Claude Code    │ ─────────────▶ │   server     │ ─────────────▶ │   browser   │
│  hooks (bash)   │  compact JSON  │  (Node 22)   │   compact      │   (canvas)  │
└─────────────────┘                └──────────────┘                └─────────────┘
                                          │
                                    ┌─────┴─────┐
                                    │ sessions/ │  archived JSON per session
                                    └───────────┘
```

## Server (`server/index.js`)

A single Node process, around 600 lines.

| Concern              | Functions                                                  |
|----------------------|------------------------------------------------------------|
| Roster + branding    | `loadRoster`, `validateRoster`                             |
| State + counters     | `freshState`, `setAgent`, `pushLog`, `recordToolDuration`  |
| Wire protocol        | `expandEvent` (compact ↔ long)                             |
| Event semantics      | `handleEvent` — one switch, one case per kind              |
| Persistence          | `persistSession`, `listSessionFiles`, `loadSession`        |
| HTTP routing         | inline router in `createServer(...)`                       |
| WebSocket            | snapshot on connect, then deltas                           |
| Delta computation    | `collectTouched`, `buildAgentPatch`, `broadcastDelta`      |

Architectural choices worth flagging:

**No database.** State lives in memory; sessions are written to JSON
files on disk. Restarting wipes the live view, which is what you want
— the dashboard is a window onto a single live session, not a service.

**Same compact wire format on the wire and on disk.** The archive is
literally `JSON.stringify(state)` with the events array intact. There
is no schema migration to think about.

**Delta over snapshot.** Each event broadcast carries only the agents
it actually touched, plus the new log entry, plus the original event.
An idle session pushes ~120 bytes per event versus ~6 KB for a full
state snapshot.

**No build step.** ESM, top-level `await` for the roster load, no
transpilation, no bundler.

## Frontend (`public/app.js`)

A single ES module, around 1,300 lines.

| Layer                | Responsibility                                                  |
|----------------------|-----------------------------------------------------------------|
| Bootstrap            | `boot()` fetches `/config`, builds roster, computes layout      |
| Visual derivation    | `deriveVisuals` — hair / skin / shirt / accs from name hash    |
| Layout               | `computeLayout` — managers up top, groups in rows               |
| Render loop          | `render()` at 60 fps via `requestAnimationFrame`                |
| Pixel art            | `drawCharacter`, `drawHair`, `drawFace`, `drawShirt`, etc.      |
| Background art       | windows, whiteboard, server rack, bookshelf, plants, dust       |
| Effects              | glow, spawn flashes, done bursts, pulsed connection lines       |
| WebSocket client     | `connect()`, `applyDelta()`                                     |
| UI panels            | `renderAgentTab`, `renderStatsTab`, `refreshSessions`           |
| Replay engine        | `applyEventClient` walks the event log up to the playhead       |
| Filter / search / shortcuts / resize / mute |                                          |

The frontend speaks only to the server. It knows about three things:

1. The WebSocket message types — `snapshot`, `delta`, and a legacy `event`.
2. The HTTP endpoints `/config`, `/sessions/*`, `/export`.
3. The roster shape returned by `/config`.

## Hooks (`hooks/*.sh`)

Each script is around 30 lines. They:

1. Read the Claude Code stdin envelope (JSON).
2. Use `jq` (or a `sed` fallback) to extract the relevant fields.
3. Build a compact JSON event.
4. Pass it to `_post-event.sh`, which `curl`s the dashboard.

`_post-event.sh` is the only network-touching script. It has a 200 ms
connect timeout and a 300 ms total timeout, and swallows all errors.
If the dashboard isn't running, your Claude Code session is unaffected.

## Why no framework

The dashboard is glue between Claude Code's hook system and a canvas
renderer. The state machine is small, the DOM work is small, and the
performance-sensitive bit is the canvas — which doesn't benefit from a
component framework. Pulling in React/Vue/Svelte plus a bundler would
add more code than the project itself.

## Performance budget

| Metric                                | Budget   | Measured |
|---------------------------------------|----------|----------|
| Idle CPU (canvas + WS open)           | < 3%     | ~1.5%    |
| Memory (15 agents, 200 events)        | < 20 MB  | ~6 MB    |
| Wire bytes per event (delta)          | < 200    | ~120     |
| Wire bytes per event (full snapshot)  | < 8 KB   | ~6 KB    |
| First paint (cold)                    | < 200 ms | ~80 ms   |

## Extending

| You want to…                          | Touch                                                         |
|---------------------------------------|---------------------------------------------------------------|
| Add a new event kind                  | `KIND_CODE_TO_KIND` + `handleEvent` + `applyEventClient`      |
| Add a stat to the agent panel         | `buildAgentPatch` + `renderAgentTab`                          |
| Change the office layout              | `computeLayout`                                               |
| Skin a character differently          | `roster.json` `agents[].visual`                               |
| Push to a remote dashboard            | hooks: `TEAM_DASHBOARD_URL=https://…/event`                   |
| Persist somewhere other than disk     | replace `persistSession`                                      |

## Non-goals

- Multi-user / multi-machine. Localhost only by design.
- Authentication. Single-user dev tool.
- Production-grade error reporting. It's a local visualiser.
- Color-only state cues. We add icons and animations alongside colour.
