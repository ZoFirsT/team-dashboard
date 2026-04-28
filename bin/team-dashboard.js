#!/usr/bin/env node
// team-dashboard CLI
//
//   team-dashboard [start]              start the server (default subcommand)
//   team-dashboard install              install hooks into ./.claude/hooks/
//   team-dashboard init                 scaffold a roster.json in cwd
//   team-dashboard send '<json>'        POST a single event to a running server
//   team-dashboard open                 open the dashboard in your browser
//   team-dashboard --version | -v       print version
//   team-dashboard --help    | -h       print help
//
// All flags can be passed via env vars instead:
//   TEAM_DASHBOARD_PORT, TEAM_DASHBOARD_HOST, TEAM_DASHBOARD_ROSTER,
//   TEAM_DASHBOARD_URL, TEAM_DASHBOARD_SESSIONS_DIR

import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, copyFile, chmod, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, isAbsolute } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, '..');
const PKG = JSON.parse(await readFile(join(PKG_ROOT, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const flag = (name, short) =>
  args.findIndex((a) => a === `--${name}` || (short && a === `-${short}`));
const arg = (name, short) => {
  const i = flag(name, short);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name, short) => flag(name, short) >= 0;

if (has('version', 'v')) {
  console.log(PKG.version);
  process.exit(0);
}

const HELP = `team-dashboard ${PKG.version}
Live pixel-art office dashboard for Claude Code agent sessions.

Usage:
  team-dashboard [start]              start the server (default)
  team-dashboard install              install hooks into ./.claude/hooks/
  team-dashboard init [--force]       scaffold roster.json in cwd
  team-dashboard send '<json>'        POST a single event to a running server
  team-dashboard open                 open dashboard in browser
  team-dashboard --version
  team-dashboard --help

Flags (start):
  --port  <n>      port (default 4242, env TEAM_DASHBOARD_PORT)
  --host  <h>      host (default 127.0.0.1, env TEAM_DASHBOARD_HOST)
  --roster <path>  roster file (default ./roster.json or built-in)

Examples:
  team-dashboard --port 5050 --roster ./my-roster.json
  team-dashboard install
  team-dashboard send '{"kind":"agent_start","agent":"backend"}'
`;

if (has('help', 'h') || args[0] === 'help') {
  console.log(HELP);
  process.exit(0);
}

const cmd = (args[0] && !args[0].startsWith('-')) ? args[0] : 'start';

switch (cmd) {
  case 'start':   await start(); break;
  case 'install': await install(); break;
  case 'init':    await init(); break;
  case 'send':    await send(args[1]); break;
  case 'open':    await openBrowser(); break;
  default:
    console.error(`Unknown command: ${cmd}`);
    console.error(HELP);
    process.exit(1);
}

// ── start ────────────────────────────────────────────────────────────────

async function start() {
  const port = arg('port') ?? process.env.TEAM_DASHBOARD_PORT ?? '4242';
  const host = arg('host') ?? process.env.TEAM_DASHBOARD_HOST ?? '127.0.0.1';
  const roster = arg('roster') ?? process.env.TEAM_DASHBOARD_ROSTER;

  const env = { ...process.env };
  env.TEAM_DASHBOARD_PORT = String(port);
  env.TEAM_DASHBOARD_HOST = host;
  if (roster) {
    env.TEAM_DASHBOARD_ROSTER = isAbsolute(roster) ? roster : resolve(process.cwd(), roster);
  }

  const child = spawn(process.execPath, [join(PKG_ROOT, 'server', 'index.js')], {
    stdio: 'inherit',
    env,
  });
  const forward = (sig) => () => child.kill(sig);
  process.on('SIGINT', forward('SIGINT'));
  process.on('SIGTERM', forward('SIGTERM'));
  child.on('exit', (code) => process.exit(code ?? 0));
}

// ── install hooks ────────────────────────────────────────────────────────

async function install() {
  const targetDir = resolve(process.cwd(), '.claude', 'hooks');
  await mkdir(targetDir, { recursive: true });
  const srcDir = join(PKG_ROOT, 'hooks');

  const files = [
    '_post-event.sh',
    'session-start.sh',
    'session-stop.sh',
    'user-prompt-submit.sh',
    'pre-tool-use.sh',
    'post-tool-use.sh',
    'subagent-start.sh',
    'subagent-stop.sh',
    'notification.sh',
  ];

  console.log(`Installing hooks → ${targetDir}`);
  let installed = 0;
  let skipped = 0;
  for (const f of files) {
    const src = join(srcDir, f);
    const dst = join(targetDir, f);
    if (!existsSync(src)) continue;
    if (existsSync(dst) && !has('force', 'f')) {
      console.log(`  ↩  skip ${f} (exists; use --force to overwrite)`);
      skipped += 1;
      continue;
    }
    await copyFile(src, dst);
    await chmod(dst, 0o755);
    console.log(`  ✓  ${f}`);
    installed += 1;
  }

  // Patch .claude/settings.json to register the hooks (if not already)
  const settingsPath = resolve(process.cwd(), '.claude', 'settings.json');
  let settings = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(await readFile(settingsPath, 'utf8')); } catch {}
  }
  settings.hooks = settings.hooks ?? {};
  const events = {
    SessionStart:     '.claude/hooks/session-start.sh',
    Stop:             '.claude/hooks/session-stop.sh',
    UserPromptSubmit: '.claude/hooks/user-prompt-submit.sh',
    PreToolUse:       '.claude/hooks/pre-tool-use.sh',
    PostToolUse:      '.claude/hooks/post-tool-use.sh',
    SubagentStart:    '.claude/hooks/subagent-start.sh',
    SubagentStop:     '.claude/hooks/subagent-stop.sh',
    Notification:     '.claude/hooks/notification.sh',
  };
  let registered = 0;
  for (const [event, path] of Object.entries(events)) {
    const list = (settings.hooks[event] ??= []);
    const exists = Array.isArray(list)
      ? list.some((h) => (typeof h === 'string' ? h === path : h?.command === path))
      : false;
    if (!exists && Array.isArray(list)) {
      list.push({ matcher: '*', hooks: [{ type: 'command', command: path }] });
      registered += 1;
    }
  }
  await writeFile(settingsPath, JSON.stringify(settings, null, 2));

  console.log(`\nInstalled ${installed} hooks (skipped ${skipped}). Registered ${registered} new entries in .claude/settings.json.`);
  console.log(`\nNext: \`team-dashboard\` to start the server, then open http://localhost:4242`);
}

// ── init roster ──────────────────────────────────────────────────────────

async function init() {
  const dst = resolve(process.cwd(), 'roster.json');
  if (existsSync(dst) && !has('force', 'f')) {
    console.error(`roster.json already exists. Use --force to overwrite.`);
    process.exit(1);
  }
  const src = join(PKG_ROOT, 'config', 'default.roster.json');
  await copyFile(src, dst);
  console.log(`Created ${dst}`);
  console.log(`Edit it to define your team, then run \`team-dashboard\`.`);
}

// ── send event ───────────────────────────────────────────────────────────

async function send(payload) {
  if (!payload) {
    console.error('Usage: team-dashboard send \'<json>\'');
    process.exit(1);
  }
  let json;
  try { json = JSON.parse(payload); }
  catch { console.error('Invalid JSON.'); process.exit(1); }

  const url = process.env.TEAM_DASHBOARD_URL ?? 'http://127.0.0.1:4242/event';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(json),
    });
    if (!res.ok) {
      console.error(`Server returned ${res.status}`);
      process.exit(1);
    }
    console.log('OK');
  } catch (err) {
    console.error(`Could not reach ${url}: ${err.message}`);
    process.exit(1);
  }
}

// ── open browser ─────────────────────────────────────────────────────────

async function openBrowser() {
  const port = process.env.TEAM_DASHBOARD_PORT ?? '4242';
  const url = `http://localhost:${port}`;
  const opener = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'start'
    : 'xdg-open';
  spawn(opener, [url], { stdio: 'ignore', detached: true }).unref();
  console.log(`Opening ${url}`);
}
