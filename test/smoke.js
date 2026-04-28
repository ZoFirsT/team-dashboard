// Tiny smoke test: starts the server in a subprocess, posts a few compact-form
// events, verifies state, then exits. Used by `npm run test:smoke` and CI.
//
// Pass --keep to leave the server running after the test.

import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const PORT = 4445;
const BASE = `http://127.0.0.1:${PORT}`;

const server = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, TEAM_DASHBOARD_PORT: String(PORT) },
  stdio: process.argv.includes('--verbose') ? 'inherit' : 'ignore',
});

let exitCode = 0;

const finish = async () => {
  if (!process.argv.includes('--keep')) server.kill('SIGTERM');
  process.exit(exitCode);
};

const fail = (msg) => { console.error('✗', msg); exitCode = 1; };
const ok = (msg) => console.log('✓', msg);

// Wait for server ready
for (let i = 0; i < 25; i++) {
  try {
    const r = await fetch(`${BASE}/health`);
    if (r.ok) break;
  } catch {}
  await wait(150);
}

const post = (body) => fetch(`${BASE}/event`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

try {
  ok('server up');
  await post({ k: 'B' });
  await post({ k: 'p', x: 'smoke' });
  await post({ k: 'S', a: 'backend', p: 'lead' });
  await post({ k: 'T', a: 'backend', T: 'Edit', g: 'x.ts' });
  await wait(60);
  await post({ k: 't', a: 'backend', T: 'Edit', o: true });
  ok('events posted');

  const stats = await (await fetch(`${BASE}/stats`)).json();
  if (stats.counters.events < 4) fail(`expected events>=4 got ${stats.counters.events}`);
  if (stats.counters.toolCalls < 1) fail('expected toolCalls>=1');
  if (stats.counters.agentSpawns < 1) fail('expected agentSpawns>=1');
  if (!stats.toolStats.Edit) fail('expected toolStats.Edit');
  if (!stats.spawnGraph.length) fail('expected spawnGraph entry');
  ok(`counters=${JSON.stringify(stats.counters)}`);

  const cfg = await (await fetch(`${BASE}/config`)).json();
  if (!Array.isArray(cfg.agents) || cfg.agents.length === 0) fail('expected /config.agents');
  ok(`config loaded: ${cfg.agents.length} agents`);
} catch (err) {
  fail(`error: ${err.message}`);
}

await finish();
