# Claude Code hooks

Drop these into `.claude/hooks/` and register them in `.claude/settings.json`.
The easy way:

```bash
cd /your/project
npx team-dashboard install
```

That copies the scripts and adds entries to `.claude/settings.json`.

## What each hook does

| File | Claude Code event | Dashboard event |
|---|---|---|
| `session-start.sh` | `SessionStart` | `session_start` |
| `session-stop.sh` | `Stop` | `session_done` |
| `user-prompt-submit.sh` | `UserPromptSubmit` | `user_prompt` (text) |
| `pre-tool-use.sh` | `PreToolUse` | `tool_start` (tool, target) |
| `post-tool-use.sh` | `PostToolUse` | `tool_done` (success) |
| `subagent-start.sh` | `SubagentStart` (Task) | `agent_start` |
| `subagent-stop.sh` | `SubagentStop` | `agent_done` |
| `notification.sh` | `Notification` | `notification` |
| `_post-event.sh` | _(helper)_ | POSTs JSON to the server |

## Configuration

All hooks honor a few env vars:

- `TEAM_DASHBOARD_URL` — full event URL (default `http://127.0.0.1:4242/event`)
- `TEAM_DASHBOARD_AGENT` — when set, emits this as the `agent` field on
  tool events. Useful when running a sub-agent manually and you want its
  activity attributed to the right character.

## Failure mode

Hooks are intentionally best-effort. Each `_post-event.sh` call:

- caps connect time at 200ms and total at 300ms
- swallows errors (`|| true`)
- sends to localhost only

If the dashboard isn't running, your Claude session is **not** affected.

## Optional: jq

The hooks try `jq` first for parsing Claude Code's JSON envelope and fall
back to a simple `sed` extractor. Installing `jq` (`brew install jq`)
gives you better field extraction (file paths, agent names, error text).
