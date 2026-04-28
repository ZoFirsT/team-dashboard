# Wire protocol

Events flow one-way: hooks POST to the server, the server broadcasts
deltas to connected browsers. This document specifies the formats.

## Event ingestion (POST `/event`)

The server accepts JSON in two equivalent forms.

### Long form (human-readable)

```json
{
  "kind": "tool_start",
  "agent": "backend",
  "tool": "Edit",
  "target": "src/booking/service.ts",
  "spawner": "lead"
}
```

### Compact form (default for hooks)

```json
{ "k": "T", "a": "backend", "T": "Edit", "g": "src/booking/service.ts", "p": "lead" }
```

Same semantics, around 57% smaller. The compact form is the default
the bundled hooks emit, and it's what gets stored in session archives.
Useful when the archive sits on disk for a while and might be re-read
later by an LLM where every byte is a token.

### Kinds

| Long             | Compact | Meaning                              |
|------------------|:-------:|--------------------------------------|
| `session_start`  | `B`     | new session — wipes state            |
| `session_done`   | `b`     | session ended — archived to disk     |
| `user_prompt`    | `p`     | user submitted a prompt              |
| `agent_start`    | `S`     | sub-agent spawned (Task tool)        |
| `agent_done`     | `s`     | sub-agent completed                  |
| `tool_start`     | `T`     | a tool invocation started            |
| `tool_done`      | `t`     | a tool invocation completed          |
| `notification`   | `n`     | informational message                |

### Fields

| Long       | Compact | Type    | Notes                                          |
|------------|:-------:|---------|------------------------------------------------|
| `kind`     | `k`     | string  | required                                       |
| `agent`    | `a`     | string  | the acting agent's name                        |
| `tool`     | `T`     | string  | tool name (`Edit`, `Bash`, `Write`, …)         |
| `target`   | `g`     | string  | file path / URL / command                      |
| `detail`   | `d`     | string  | free-form context                              |
| `text`     | `x`     | string  | user prompt body, for `user_prompt`            |
| `spawner`  | `p`     | string  | parent agent for `agent_start`                 |
| `success`  | `o`     | bool    | tool ok? for `tool_done`                       |
| `message`  | `m`     | string  | notification body                              |

Unknown fields are ignored. You can mix forms in one payload (e.g.
`{"k":"T","agent":"backend"}`); long-form keys win on conflict.

### Examples

```bash
# Compact form (recommended for hooks)
curl -X POST http://127.0.0.1:4242/event \
  -d '{"k":"S","a":"db","d":"design booking schema","p":"lead"}'

# Long form (recommended for ad-hoc CLI use)
team-dashboard send '{"kind":"agent_start","agent":"db","spawner":"lead"}'
```

## WebSocket stream (`ws://…/ws`)

On connect, the server sends one `snapshot`:

```jsonc
{ "type": "snapshot", "state": { ... }, "config": { ... } }
```

After that, every ingested event produces one `delta`:

```jsonc
{
  "type": "delta",
  "sessionId": "…",
  "event": { /* original event, expanded to long form */ },
  "agents": {
    "backend": {
      "name": "backend", "state": "typing",
      "currentTool": "Edit", "currentTarget": "service.ts",
      "stats": { "toolCalls": 7, "lastTool": "Edit", "recentToolsTail": [ ... ] }
    }
  },
  "counters": { "events": 42, "toolCalls": 7, "agentSpawns": 2, "userPrompts": 1, "errors": 0 },
  "log": [ { "t": 1777..., "kind": "tool_start", "agent": "backend", ... } ],
  "toolStats": { "Edit": { "count": 7, "totalMs": 3120, "lastMs": 412 } },
  "spawnGraph": [ { "from": "lead", "to": "backend", "t": 1777... } ]
}
```

Only fields that changed are present. Clients merge deltas into their
local copy of state.

`session_start` is a special case: it wipes server state, so the server
falls back to a full `snapshot` instead of a `delta`. Clients should
handle both message types.

## Why compact?

There are two reasons the compact form exists, even though localhost
bandwidth is effectively free.

1. **Smaller archives.** Each session is JSON-serialised to disk on
   exit. Compact form roughly halves them.
2. **Fewer LLM tokens.** If you later replay or summarise a session
   with an LLM ("what did the team do today?"), every byte counts.
   Single-letter keys plus single-letter kind codes give roughly 60%
   fewer tokens with no loss of information.

You can always pretty-print on demand:

```bash
curl -s http://127.0.0.1:4242/export | jq .
```
