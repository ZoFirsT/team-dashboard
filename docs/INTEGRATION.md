# Integration

This page walks through wiring up a Claude Code project so the
dashboard reflects the session live.

## TL;DR

```bash
cd /your/project
npx team-dashboard install      # copies hooks + edits .claude/settings.json
npx team-dashboard              # starts the server
```

Then use Claude Code as normal. Open <http://localhost:4242> to watch.

## What `install` does

1. Creates `.claude/hooks/` if it doesn't already exist.
2. Copies these scripts in and marks them executable:
   - `_post-event.sh` — the helper every other hook calls
   - `session-start.sh`, `session-stop.sh`
   - `user-prompt-submit.sh`
   - `pre-tool-use.sh`, `post-tool-use.sh`
   - `subagent-start.sh`, `subagent-stop.sh`
   - `notification.sh`
3. Patches `.claude/settings.json` so that each Claude Code event
   triggers the matching script:

```jsonc
{
  "hooks": {
    "SessionStart":     [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/session-start.sh" }]}],
    "Stop":             [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/session-stop.sh" }]}],
    "UserPromptSubmit": [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/user-prompt-submit.sh" }]}],
    "PreToolUse":       [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/pre-tool-use.sh" }]}],
    "PostToolUse":      [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/post-tool-use.sh" }]}],
    "SubagentStart":    [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/subagent-start.sh" }]}],
    "SubagentStop":     [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/subagent-stop.sh" }]}],
    "Notification":     [{ "matcher": "*", "hooks": [{ "type": "command", "command": ".claude/hooks/notification.sh" }]}]
  }
}
```

Already-installed hooks aren't duplicated. Pass `--force` to overwrite
the script files with the latest version.

## Event mapping

Each Claude Code hook is translated into one dashboard event:

| Claude Code        | Dashboard event   | What it draws                          |
|--------------------|-------------------|----------------------------------------|
| `SessionStart`     | `session_start`   | wipes state; manager returns to idle   |
| `Stop`             | `session_done`    | manager pops a check; session archived |
| `UserPromptSubmit` | `user_prompt`     | manager flips to thinking              |
| `SubagentStart`    | `agent_start`     | sub-agent character wakes up           |
| `SubagentStop`     | `agent_done`      | sub-agent fades back to idle           |
| `PreToolUse`       | `tool_start`      | acting agent flips to typing           |
| `PostToolUse`      | `tool_done`       | tool badge goes ✓ (or ✗ on failure)    |
| `Notification`     | `notification`    | toast in the corner                    |

The hooks parse Claude Code's stdin envelope using `jq` if it's
available, falling back to a simple `sed` extractor. Installing `jq`
(`brew install jq`) gives you better fidelity — file paths, error
messages, agent attribution.

## Verifying

After install, send a test event by hand:

```bash
curl -X POST http://127.0.0.1:4242/event \
  -H 'content-type: application/json' \
  -d '{"k":"S","a":"backend","d":"hello"}'
```

The `backend` character should briefly animate.

If nothing happens, check, in order:

- Server running? `curl http://127.0.0.1:4242/health`
- Hook scripts executable? `ls -l .claude/hooks/*.sh`
- Need `jq`? Optional. Without it, agent attribution is best-effort.
- Different port? Set `TEAM_DASHBOARD_URL` for the hooks.

## Multiple projects

Run one server, point hooks from multiple projects at it:

```bash
# In each project's shell, or in .claude/settings.json env block:
export TEAM_DASHBOARD_URL=http://127.0.0.1:4242/event
```

Each `session_start` wipes the previous session — the dashboard always
shows the most recent active one. Past sessions live in
`./.team-dashboard-sessions/` (relative to wherever you started the
server) and can be replayed from the **Sessions** tab.

## Going deeper

- Custom roster — see [ROSTER.md](ROSTER.md).
- Wire format — see [PROTOCOL.md](PROTOCOL.md).
- Architecture — see [ARCHITECTURE.md](ARCHITECTURE.md).
