// team-dashboard — HTTP + WebSocket server.
//
// Project-agnostic. Roster is loaded from a JSON config (env / CLI flag /
// default.roster.json). Hooks POST events to /event; clients connect over
// WebSocket and receive live deltas (token-efficient).
//
// Wire protocol supports BOTH long form (kind/agent/tool/...) and a compact
// "AI-to-AI" form (k/a/T/...) — same semantics, ~60% smaller. See
// docs/PROTOCOL.md.
//
// Bound to localhost by default. In-memory state plus an append-only
// session archive on disk so past runs can be replayed.

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname, resolve, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { WebSocketServer } from 'ws';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, '..');

// ── Configuration ────────────────────────────────────────────────────────

const env = process.env;
const PORT = Number(env.TEAM_DASHBOARD_PORT ?? env.KRABKRUA_DASHBOARD_PORT ?? 4242);
const HOST = env.TEAM_DASHBOARD_HOST ?? '127.0.0.1';
const PUBLIC_DIR = join(PKG_ROOT, 'public');
const SESSIONS_DIR = resolve(env.TEAM_DASHBOARD_SESSIONS_DIR ?? join(process.cwd(), '.team-dashboard-sessions'));
const MAX_LOG = Number(env.TEAM_DASHBOARD_MAX_LOG ?? 200);
const MAX_EVENT_BUFFER = Number(env.TEAM_DASHBOARD_MAX_EVENTS ?? 5000);
const MAX_SPAWN_EDGES = 200;

const DEFAULT_ROSTER_PATH = join(PKG_ROOT, 'config', 'default.roster.json');

// Resolve roster path from CLI/env, falling back to project-local then default.
const resolveRosterPath = () => {
  const fromEnv = env.TEAM_DASHBOARD_ROSTER;
  const candidates = [
    fromEnv,
    join(process.cwd(), 'roster.json'),
    join(process.cwd(), '.team-dashboard.roster.json'),
    DEFAULT_ROSTER_PATH,
  ].filter(Boolean).map((p) => isAbsolute(p) ? p : resolve(p));
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return DEFAULT_ROSTER_PATH;
};

const loadRoster = async () => {
  const path = resolveRosterPath();
  try {
    const raw = await readFile(path, 'utf8');
    const data = JSON.parse(raw);
    validateRoster(data);
    return { data, path };
  } catch (err) {
    console.error(`Failed to load roster from ${path}: ${err.message}`);
    if (path !== DEFAULT_ROSTER_PATH) {
      console.error(`Falling back to default roster.`);
      const raw = await readFile(DEFAULT_ROSTER_PATH, 'utf8');
      return { data: JSON.parse(raw), path: DEFAULT_ROSTER_PATH };
    }
    process.exit(1);
  }
};

const validateRoster = (r) => {
  if (!r || typeof r !== 'object') throw new Error('roster must be an object');
  if (!Array.isArray(r.agents) || r.agents.length === 0) throw new Error('roster.agents must be a non-empty array');
  if (!Array.isArray(r.groups)) throw new Error('roster.groups must be an array');
  const seen = new Set();
  for (const a of r.agents) {
    if (!a.name) throw new Error(`agent missing "name"`);
    if (seen.has(a.name)) throw new Error(`duplicate agent name: ${a.name}`);
    seen.add(a.name);
    if (!a.group) throw new Error(`agent "${a.name}" missing "group"`);
  }
};

const { data: ROSTER_CONFIG, path: rosterPath } = await loadRoster();
const AGENTS = ROSTER_CONFIG.agents;
const AGENT_NAMES = AGENTS.map((a) => a.name);
const MANAGERS = AGENTS.filter((a) => a.role === 'manager').map((a) => a.name);
const PRIMARY_MANAGER = MANAGERS[0] ?? AGENT_NAMES[0];
const SECONDARY_MANAGER = MANAGERS[1] ?? null;

await mkdir(SESSIONS_DIR, { recursive: true }).catch(() => {});

// ── Compact wire protocol (AI-to-AI shorthand) ───────────────────────────
// Hooks may emit events in long form OR compact form. The compact form
// uses single-letter keys + single-letter kind codes, saving ~60% bytes
// on the wire and in the session archive.
//
//   long  { "kind": "tool_start", "agent": "backend", "tool": "Edit", "target": "x.ts" }
//   short { "k": "T",              "a": "backend",      "T": "Edit",   "g": "x.ts"      }
//
// Kind codes:
//   B session_start   p user_prompt   S agent_start   T tool_start
//   t tool_done       s agent_done    b session_done  n notification

const KIND_CODE_TO_KIND = {
  B: 'session_start',
  p: 'user_prompt',
  S: 'agent_start',
  s: 'agent_done',
  T: 'tool_start',
  t: 'tool_done',
  b: 'session_done',
  n: 'notification',
};

const expandEvent = (raw) => {
  if (!raw || typeof raw !== 'object') return raw;
  // Already long form?
  if (raw.kind && !raw.k) return raw;
  // Short form → expand.
  const out = {};
  if (raw.k) out.kind = KIND_CODE_TO_KIND[raw.k] ?? raw.k;
  if (raw.kind) out.kind = raw.kind;
  if (raw.a) out.agent = raw.a;
  if (raw.agent) out.agent = raw.agent;
  if (raw.T) out.tool = raw.T;
  if (raw.tool) out.tool = raw.tool;
  if (raw.g) out.target = raw.g;
  if (raw.target) out.target = raw.target;
  if (raw.d) out.detail = raw.d;
  if (raw.detail) out.detail = raw.detail;
  if (raw.x) out.text = raw.x;
  if (raw.text) out.text = raw.text;
  if (raw.p) out.spawner = raw.p;
  if (raw.spawner) out.spawner = raw.spawner;
  if (raw.m !== undefined) out.message = raw.m;
  if (raw.message !== undefined) out.message = raw.message;
  if (raw.o !== undefined) out.success = !!raw.o;
  if (raw.success !== undefined) out.success = raw.success;
  if (raw.ms !== undefined) out.ms = raw.ms;
  return out;
};

// ── State ────────────────────────────────────────────────────────────────

const initialAgent = (cfg) => ({
  name: cfg.name,
  label: cfg.label ?? cfg.name,
  role: cfg.role ?? null,
  group: cfg.group,
  state: 'idle',
  currentTool: null,
  currentTarget: null,
  currentToolStartedAt: null,
  lastUpdate: Date.now(),
  stats: {
    toolCalls: 0,
    spawns: 0,
    errors: 0,
    activeMs: 0,
    lastActiveStart: null,
    lastTool: null,
    lastToolMs: null,
    recentTools: [],
  },
});

const freshState = () => ({
  sessionId: randomUUID(),
  startedAt: Date.now(),
  endedAt: null,
  rosterPath,
  project: ROSTER_CONFIG.project ?? {},
  agents: Object.fromEntries(AGENTS.map((a) => [a.name, initialAgent(a)])),
  log: [],
  events: [],
  counters: {
    events: 0,
    toolCalls: 0,
    agentSpawns: 0,
    userPrompts: 0,
    errors: 0,
  },
  toolStats: {},
  spawnGraph: [],
  errorBus: [],
});

let state = freshState();

// ── Event handling ───────────────────────────────────────────────────────

const setAgent = (name, patch) => {
  const a = state.agents[name];
  if (!a) return;
  Object.assign(a, patch, { lastUpdate: Date.now() });
};

const pushLog = (entry) => {
  state.log.push({ t: Date.now(), ...entry });
  if (state.log.length > MAX_LOG) state.log.shift();
};

const pushEvent = (ev) => {
  state.events.push({ t: Date.now(), ...ev });
  if (state.events.length > MAX_EVENT_BUFFER) state.events.shift();
};

const trackActiveStart = (name) => {
  const a = state.agents[name];
  if (!a) return;
  if (!a.stats.lastActiveStart) a.stats.lastActiveStart = Date.now();
};

const trackActiveStop = (name) => {
  const a = state.agents[name];
  if (!a || !a.stats.lastActiveStart) return;
  a.stats.activeMs += Date.now() - a.stats.lastActiveStart;
  a.stats.lastActiveStart = null;
};

const recordToolDuration = (agentName, tool, target, ms, ok) => {
  if (!tool) return;
  const ts = (state.toolStats[tool] ??= { count: 0, totalMs: 0, lastMs: 0, samples: [] });
  ts.count += 1;
  ts.totalMs += ms;
  ts.lastMs = ms;
  ts.samples.push(ms);
  if (ts.samples.length > 50) ts.samples.shift();

  const a = state.agents[agentName];
  if (a) {
    a.stats.lastTool = tool;
    a.stats.lastToolMs = ms;
    a.stats.recentTools.push({ tool, target: target ?? null, ms, ok: ok !== false, t: Date.now() });
    if (a.stats.recentTools.length > 10) a.stats.recentTools.shift();
  }
};

const persistSession = async () => {
  if (state.events.length === 0) return;
  const ended = { ...state, endedAt: state.endedAt ?? Date.now() };
  const fileName = `session-${new Date(state.startedAt).toISOString().replace(/[:.]/g, '-')}-${state.sessionId.slice(0, 8)}.json`;
  try {
    await writeFile(join(SESSIONS_DIR, fileName), JSON.stringify(ended), 'utf8');
  } catch (err) {
    console.warn('Failed to persist session:', err.message);
  }
};

const findMostRecentActive = () => {
  const active = Object.values(state.agents)
    .filter((a) => !MANAGERS.includes(a.name) && a.state === 'typing')
    .sort((a, b) => b.lastUpdate - a.lastUpdate);
  return active[0]?.name;
};

const handleEvent = async (ev) => {
  state.counters.events += 1;
  pushEvent(ev);

  switch (ev.kind) {
    case 'session_start': {
      await persistSession();
      state = freshState();
      state.counters.events = 1;
      pushEvent(ev);
      pushLog({ agent: PRIMARY_MANAGER, kind: 'session_start', detail: ev.detail ?? 'session started' });
      setAgent(PRIMARY_MANAGER, { state: 'idle' });
      break;
    }

    case 'user_prompt': {
      state.counters.userPrompts += 1;
      setAgent(PRIMARY_MANAGER, { state: 'thinking', currentTool: 'prompt', currentTarget: null });
      trackActiveStart(PRIMARY_MANAGER);
      pushLog({ agent: PRIMARY_MANAGER, kind: 'user_prompt', detail: ev.text?.slice(0, 120) ?? '' });
      break;
    }

    case 'agent_start': {
      state.counters.agentSpawns += 1;
      const spawner = (ev.spawner && state.agents[ev.spawner])
        ? ev.spawner
        : (SECONDARY_MANAGER ?? PRIMARY_MANAGER);
      if (state.agents[ev.agent]) {
        setAgent(ev.agent, {
          state: 'typing',
          currentTool: 'starting',
          currentTarget: ev.detail ?? null,
        });
        state.agents[ev.agent].stats.spawns += 1;
        trackActiveStart(ev.agent);
      }
      setAgent(spawner, { state: 'thinking' });
      trackActiveStart(spawner);
      state.spawnGraph.push({ from: spawner, to: ev.agent, t: Date.now() });
      if (state.spawnGraph.length > MAX_SPAWN_EDGES) state.spawnGraph.shift();
      pushLog({ agent: ev.agent, kind: 'agent_start', detail: ev.detail ?? '' });
      break;
    }

    case 'tool_start': {
      state.counters.toolCalls += 1;
      const caller = ev.agent ?? findMostRecentActive() ?? PRIMARY_MANAGER;
      const a = state.agents[caller];
      if (a) {
        setAgent(caller, {
          state: 'typing',
          currentTool: ev.tool,
          currentTarget: ev.target ?? null,
          currentToolStartedAt: Date.now(),
        });
        a.stats.toolCalls += 1;
        trackActiveStart(caller);
      }
      pushLog({
        agent: caller,
        kind: 'tool_start',
        tool: ev.tool,
        target: ev.target ?? null,
        detail: `${ev.tool ?? '?'}${ev.target ? ' ' + ev.target : ''}`,
      });
      break;
    }

    case 'tool_done': {
      const caller = ev.agent ?? findMostRecentActive() ?? PRIMARY_MANAGER;
      const a = state.agents[caller];
      const ok = ev.success !== false;
      let ms = null;
      if (a?.currentToolStartedAt) {
        ms = Date.now() - a.currentToolStartedAt;
        recordToolDuration(caller, a.currentTool, a.currentTarget, ms, ok);
      }
      setAgent(caller, {
        state: ok ? 'done' : 'error',
        currentTool: null,
        currentTarget: null,
        currentToolStartedAt: null,
      });
      if (!ok) {
        state.counters.errors += 1;
        if (a) a.stats.errors += 1;
        const errEntry = { t: Date.now(), agent: caller, detail: ev.detail ?? a?.stats.lastTool ?? 'tool failed' };
        state.errorBus.push(errEntry);
        if (state.errorBus.length > 20) state.errorBus.shift();
      }
      pushLog({
        agent: caller,
        kind: 'tool_done',
        tool: ev.tool ?? a?.stats.lastTool ?? null,
        ms,
        success: ok,
        detail: ms != null ? `${ev.tool ?? a?.stats.lastTool ?? ''} · ${ms}ms${ok ? '' : ' · failed'}` : '',
      });
      break;
    }

    case 'agent_done': {
      if (ev.agent && state.agents[ev.agent]) {
        trackActiveStop(ev.agent);
        setAgent(ev.agent, {
          state: 'idle',
          currentTool: null,
          currentTarget: null,
          currentToolStartedAt: null,
        });
      }
      pushLog({ agent: ev.agent ?? 'unknown', kind: 'agent_done', detail: ev.detail ?? '' });
      break;
    }

    case 'session_done': {
      Object.values(state.agents).forEach((a) => {
        trackActiveStop(a.name);
        if (a.state === 'typing' || a.state === 'thinking') a.state = 'idle';
      });
      setAgent(PRIMARY_MANAGER, { state: 'done' });
      state.endedAt = Date.now();
      pushLog({ agent: PRIMARY_MANAGER, kind: 'session_done', detail: ev.detail ?? '' });
      await persistSession();
      break;
    }

    case 'notification': {
      pushLog({ agent: 'system', kind: 'notification', detail: ev.message?.slice(0, 120) ?? ev.detail ?? '' });
      break;
    }

    default:
      pushLog({
        agent: ev.agent ?? 'system',
        kind: ev.kind ?? 'event',
        detail: ev.detail ?? '',
      });
  }
};

// ── Sessions on disk ─────────────────────────────────────────────────────

const listSessionFiles = async () => {
  try {
    const files = await readdir(SESSIONS_DIR);
    const out = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const p = join(SESSIONS_DIR, f);
      try {
        const s = await stat(p);
        const raw = await readFile(p, 'utf8');
        const data = JSON.parse(raw);
        out.push({
          file: f,
          id: data.sessionId ?? f,
          startedAt: data.startedAt ?? s.birthtimeMs,
          endedAt: data.endedAt ?? null,
          eventCount: data.events?.length ?? 0,
          counters: data.counters ?? {},
          project: data.project ?? null,
          size: s.size,
        });
      } catch {
        // skip bad files
      }
    }
    out.sort((a, b) => b.startedAt - a.startedAt);
    return out;
  } catch {
    return [];
  }
};

const loadSession = async (idOrFile) => {
  const files = await readdir(SESSIONS_DIR).catch(() => []);
  let target = files.find((f) => f === idOrFile);
  if (!target && idOrFile.length >= 8 && !idOrFile.includes('/') && !idOrFile.endsWith('.json')) {
    target = files.find((f) => f.includes(idOrFile.slice(0, 8)));
  }
  if (!target) return null;
  const raw = await readFile(join(SESSIONS_DIR, target), 'utf8');
  return JSON.parse(raw);
};

// ── HTTP server ──────────────────────────────────────────────────────────

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const sendJson = (res, code, body) => {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-cache',
    'access-control-allow-origin': '*',
  });
  res.end(JSON.stringify(body));
};

const serveStatic = async (req, res) => {
  const urlPath = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  const safe = normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const data = await readFile(filePath);
    const mime = MIME[extname(filePath)] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
};

const httpServer = createServer(async (req, res) => {
  const url = req.url ?? '/';

  // CORS preflight (in case the dashboard is opened via a different origin)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && url === '/health') {
    return sendJson(res, 200, { ok: true, uptime: Date.now() - state.startedAt, sessionId: state.sessionId, version: '1.0.0' });
  }

  if (req.method === 'GET' && url === '/config') {
    return sendJson(res, 200, ROSTER_CONFIG);
  }

  if (req.method === 'GET' && url === '/state') {
    return sendJson(res, 200, state);
  }

  if (req.method === 'GET' && url === '/stats') {
    const { events, log, ...rest } = state;
    return sendJson(res, 200, rest);
  }

  if (req.method === 'GET' && url === '/sessions') {
    const list = await listSessionFiles();
    return sendJson(res, 200, list);
  }

  if (req.method === 'GET' && url.startsWith('/sessions/')) {
    const id = decodeURIComponent(url.slice('/sessions/'.length).split('?')[0]);
    const data = await loadSession(id);
    if (!data) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    return sendJson(res, 200, data);
  }

  if (req.method === 'GET' && url === '/export') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="session-${state.sessionId.slice(0, 8)}.json"`,
    });
    res.end(JSON.stringify(state, null, 2));
    return;
  }

  if (req.method === 'POST' && url === '/event') {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) {
        res.writeHead(413);
        res.end();
        req.destroy();
      }
    });
    req.on('end', async () => {
      try {
        const raw = JSON.parse(body);
        const ev = expandEvent(raw);
        await handleEvent(ev);
        // session_start wipes state entirely; clients need a full reset.
        if (ev.kind === 'session_start') {
          broadcast({ type: 'snapshot', state, config: ROSTER_CONFIG });
        } else {
          const touched = collectTouched(ev);
          broadcastDelta(ev, touched);
        }
        res.writeHead(204, { 'access-control-allow-origin': '*' });
        res.end();
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
    return;
  }

  if (req.method === 'POST' && url === '/reset') {
    await persistSession();
    state = freshState();
    broadcast({ type: 'snapshot', state });
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET') {
    serveStatic(req, res);
    return;
  }

  res.writeHead(405);
  res.end();
});

// ── WebSocket ────────────────────────────────────────────────────────────

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'snapshot', state, config: ROSTER_CONFIG }));
  ws.on('error', () => {});
});

// ── Delta broadcasting (token-efficient) ─────────────────────────────────
//
// Instead of re-serializing the entire state on every event, we send small
// delta messages. The full state is sent only on initial WebSocket connect
// (`snapshot`) and after `/reset`. After that, only what changed.

function collectTouched(ev) {
  const set = new Set();
  if (!ev) return set;
  if (ev.agent && state.agents[ev.agent]) set.add(ev.agent);
  if (ev.spawner && state.agents[ev.spawner]) set.add(ev.spawner);
  if (ev.kind === 'user_prompt' || ev.kind === 'session_start' || ev.kind === 'session_done') {
    if (PRIMARY_MANAGER) set.add(PRIMARY_MANAGER);
  }
  if (ev.kind === 'agent_start') {
    const sp = (ev.spawner && state.agents[ev.spawner]) ? ev.spawner : (SECONDARY_MANAGER ?? PRIMARY_MANAGER);
    if (sp) set.add(sp);
  }
  if (ev.kind === 'tool_start' || ev.kind === 'tool_done') {
    // findMostRecentActive may apply when agent is missing; capture all currently-typing agents.
    if (!ev.agent) {
      for (const a of Object.values(state.agents)) {
        if (a.state === 'typing') set.add(a.name);
      }
    }
  }
  return set;
}

function buildAgentPatch(name) {
  const a = state.agents[name];
  if (!a) return null;
  // Slim payload: omit recentTools tail (sent only when agent panel is open via /state).
  return {
    name: a.name,
    state: a.state,
    currentTool: a.currentTool,
    currentTarget: a.currentTarget,
    currentToolStartedAt: a.currentToolStartedAt,
    lastUpdate: a.lastUpdate,
    stats: {
      toolCalls: a.stats.toolCalls,
      spawns: a.stats.spawns,
      errors: a.stats.errors,
      activeMs: a.stats.activeMs,
      lastActiveStart: a.stats.lastActiveStart,
      lastTool: a.stats.lastTool,
      lastToolMs: a.stats.lastToolMs,
      // Only the newest entry — the client's local copy already has the rest.
      recentToolsTail: a.stats.recentTools.slice(-1),
    },
  };
}

function broadcastDelta(ev, touched) {
  const agentPatches = {};
  for (const name of touched) {
    const p = buildAgentPatch(name);
    if (p) agentPatches[name] = p;
  }
  const latestLog = state.log[state.log.length - 1] ?? null;
  const toolStatUpdate = (ev.kind === 'tool_done' && ev.tool && state.toolStats[ev.tool])
    ? { [ev.tool]: state.toolStats[ev.tool] }
    : null;
  const spawnAdd = (ev.kind === 'agent_start')
    ? state.spawnGraph[state.spawnGraph.length - 1]
    : null;
  const errAdd = (ev.kind === 'tool_done' && ev.success === false)
    ? state.errorBus[state.errorBus.length - 1]
    : null;

  broadcast({
    type: 'delta',
    sessionId: state.sessionId,
    event: ev,
    agents: agentPatches,
    counters: state.counters,
    log: latestLog ? [latestLog] : [],
    toolStats: toolStatUpdate,
    spawnGraph: spawnAdd ? [spawnAdd] : null,
    errorBus: errAdd ? [errAdd] : null,
  });
}

const broadcast = (msg) => {
  const data = JSON.stringify(msg);
  wss.clients.forEach((c) => {
    if (c.readyState === 1) {
      try { c.send(data); } catch { /* ignore */ }
    }
  });
};

// ── Boot ─────────────────────────────────────────────────────────────────

httpServer.listen(PORT, HOST, () => {
  const display = HOST === '0.0.0.0' ? 'localhost' : HOST;
  const projectName = ROSTER_CONFIG.project?.name ?? 'Claude Team';
  console.log(`🏢 ${projectName} dashboard: http://${display}:${PORT}`);
  console.log(`   Roster      → ${rosterPath}`);
  console.log(`   Sessions    → ${SESSIONS_DIR}`);
  console.log(`   POST events → http://${display}:${PORT}/event`);
  console.log(`   WebSocket   → ws://${display}:${PORT}/ws`);
});

const shutdown = async () => {
  console.log('\nShutting down…');
  await persistSession();
  wss.clients.forEach((c) => c.close());
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 2000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
