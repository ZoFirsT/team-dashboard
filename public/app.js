// claude-team-dashboard · frontend
// Live pixel-art office driven by a config-loaded roster. Visuals (hair,
// shirt colors, accessories) are derived deterministically from each
// agent's name unless overridden in the roster.
//
//   GET /config  → { project, groups, agents } drives roster + branding
//   WS  /ws      → live state + event stream

// ── Bootstrap state (filled after /config loads) ───────────────────────

let CONFIG = null;
let ROSTER = []; // [name, label, group, hairStyle, hairColor, skinKey, shirt, accs[]]
let GROUPS = []; // [{ key, label }]
let MANAGERS = [];
let PRIMARY_MANAGER = null;
let SECONDARY_MANAGER = null;
let AGENT_COLORS = {};
let layout = {};

// ── Visual palettes (used to derive per-agent persona) ─────────────────

const HAIR_STYLES = ['short', 'medium', 'long', 'beanie', 'cap'];
const HAIR_COLORS = ['#1a0e08', '#2a1b10', '#3a2818', '#5a3825', '#7a5235'];
const SKIN_KEYS = ['light', 'medium', 'tan', 'dark'];
const SHIRT_COLORS = [
  '#3a8a8a', '#4060a8', '#c89058', '#3a8a4a', '#a85040',
  '#a83838', '#a05088', '#5a4080', '#608878', '#88683a',
  '#3d6f9a', '#c87598', '#5a4078', '#7048a0',
];
const ACCS_POOL = ['glasses', 'beard', 'headset', 'scarf', 'tie'];

const SKIN = {
  light:  { base: '#e8c8a0', shade: '#c4986e' },
  medium: { base: '#cca878', shade: '#a07050' },
  tan:    { base: '#a87850', shade: '#785030' },
  dark:   { base: '#7a4a2a', shade: '#502a18' },
};

// FNV-1a 32-bit hash — deterministic, fast, no deps.
const hash32 = (s) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const pick = (h, arr, salt = 0) => arr[(h + salt * 1009) % arr.length];

// Compute per-agent persona deterministically, allowing roster overrides.
function deriveVisuals(agent, isManager) {
  const h = hash32(agent.name);
  const v = agent.visual ?? {};
  const hair = v.hair ?? pick(h, HAIR_STYLES);
  const hairColor = v.hairColor ?? pick(h, HAIR_COLORS, 1);
  const skin = v.skin ?? pick(h, SKIN_KEYS, 2);
  const shirt = v.shirt ?? pick(h, SHIRT_COLORS, 3);
  const accs = Array.isArray(v.accs)
    ? v.accs
    : deriveAccs(h, isManager);
  return { hair, hairColor, skin, shirt, accs };
}

function deriveAccs(h, isManager) {
  const out = [];
  if (isManager) {
    out.push('glasses');
    if (((h >> 4) & 1) === 1) out.push('tie');
    if (((h >> 8) & 1) === 1) out.push('beard');
    return out;
  }
  if (((h >> 0) & 3) === 0) out.push('glasses');
  if (((h >> 5) & 7) === 0) out.push('beard');
  if (((h >> 9) & 7) === 0) out.push('headset');
  if (((h >> 11) & 7) === 0) out.push('scarf');
  return out;
}

// Per-agent log color — HSL constrained for readability on dark bg.
function deriveLogColor(name) {
  const h = hash32(name);
  const hue = h % 360;
  return `hsl(${hue}, 55%, 68%)`;
}

// Build runtime structures from a config payload.
function buildRoster(cfg) {
  CONFIG = cfg;
  GROUPS = (cfg.groups ?? []).map((g) => ({ key: g.key, label: g.label ?? g.key.toUpperCase() }));
  MANAGERS = (cfg.agents ?? []).filter((a) => a.role === 'manager').slice(0, 2).map((a) => a.name);
  PRIMARY_MANAGER = MANAGERS[0] ?? cfg.agents?.[0]?.name ?? null;
  SECONDARY_MANAGER = MANAGERS[1] ?? null;

  ROSTER = (cfg.agents ?? []).map((a) => {
    const isManager = MANAGERS.includes(a.name);
    const v = deriveVisuals(a, isManager);
    return [
      a.name,
      a.label ?? a.name,
      a.group,
      v.hair, v.hairColor, v.skin, v.shirt, v.accs,
    ];
  });

  AGENT_COLORS = Object.fromEntries(ROSTER.map(([n]) => [n, deriveLogColor(n)]));
  AGENT_COLORS.system = '#94a3b8';

  // Apply branding
  const project = cfg.project ?? {};
  if (project.name) {
    document.title = `${project.name} · Team Dashboard`;
    document.getElementById('brand-name').textContent = project.name;
  }
  if (project.subtitle) {
    document.getElementById('brand-sub').textContent = project.subtitle;
  }
  if (project.accent) {
    applyAccent(project.accent);
  }
}

function applyAccent(hex) {
  // Convert hex to rgb tuple for CSS rgba use elsewhere.
  const m = hex.replace('#', '').match(/.{2}/g);
  if (!m) return;
  const [r, g, b] = m.map((c) => parseInt(c, 16));
  document.documentElement.style.setProperty('--accent', hex);
  document.documentElement.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.12)`);
  document.documentElement.style.setProperty('--accent-ring', `rgba(${r}, ${g}, ${b}, 0.4)`);
}

// ── Canvas setup ───────────────────────────────────────────────────────

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const W = canvas.width;
const H = canvas.height;
const PIXEL = 4;
const SPRITE = 16;
const CELL = SPRITE * PIXEL;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let animPaused = false;
let selectedAgent = null;
let hoverAgent = null;

// ── Layout (config-driven) ─────────────────────────────────────────────

function computeLayout() {
  const positions = {};
  if (!ROSTER.length) return positions;

  // Managers: 0, 1, or 2 stacked at top
  if (PRIMARY_MANAGER) {
    positions[PRIMARY_MANAGER] = {
      x: W / 2 - CELL / 2,
      y: 100,
      scale: SECONDARY_MANAGER ? 1.15 : 1.30,
      label: (ROSTER.find(([n]) => n === PRIMARY_MANAGER)?.[1] ?? PRIMARY_MANAGER).toUpperCase(),
    };
  }
  if (SECONDARY_MANAGER) {
    positions[SECONDARY_MANAGER] = {
      x: W / 2 - CELL / 2,
      y: 230,
      scale: 1.30,
      label: (ROSTER.find(([n]) => n === SECONDARY_MANAGER)?.[1] ?? SECONDARY_MANAGER).toUpperCase(),
    };
  }

  // Groups: layout non-manager agents grouped by their `group` field.
  const groupAgents = new Map();
  for (const [name, , group] of ROSTER) {
    if (MANAGERS.includes(name)) continue;
    if (!groupAgents.has(group)) groupAgents.set(group, []);
    groupAgents.get(group).push(name);
  }

  // Group order: from config; skip groups with no agents.
  const groupKeys = GROUPS.map((g) => g.key).filter((k) => groupAgents.has(k));
  // Add any groups present in agents but not declared in groups[].
  for (const k of groupAgents.keys()) {
    if (!groupKeys.includes(k)) groupKeys.push(k);
  }

  const itemGap = 18;
  const groupGap = 64;
  const rowYStart = SECONDARY_MANAGER ? 420 : 320;
  const rowHeight = 180;
  const groupsPerRow = 2;
  const rows = [];
  for (let i = 0; i < groupKeys.length; i += groupsPerRow) {
    rows.push(groupKeys.slice(i, i + groupsPerRow));
  }

  rows.forEach((rowKeys, rowIdx) => {
    const y = rowYStart + rowIdx * rowHeight;
    let totalWidth = 0;
    for (const key of rowKeys) {
      const items = groupAgents.get(key) ?? [];
      totalWidth += items.length * CELL + Math.max(0, items.length - 1) * itemGap;
    }
    totalWidth += Math.max(0, rowKeys.length - 1) * groupGap;

    let cursor = (W - totalWidth) / 2;
    for (const key of rowKeys) {
      const items = groupAgents.get(key) ?? [];
      const sStart = cursor;
      for (const name of items) {
        positions[name] = { x: cursor, y, scale: 1, label: null };
        cursor += CELL + itemGap;
      }
      if (items.length) cursor -= itemGap;
      const sEnd = cursor;
      const groupCfg = GROUPS.find((g) => g.key === key);
      positions[`__group_${key}`] = {
        labelX: (sStart + sEnd) / 2,
        labelY: y - 22,
        label: groupCfg?.label ?? key.toUpperCase(),
      };
      cursor += groupGap;
    }
  });

  return positions;
}

// ── Background art ─────────────────────────────────────────────────────

const PAL = {
  wall:        '#1e293b',
  wallTop:     '#0f172a',
  wallTrim:    '#334155',
  wallTrimDk:  '#0a1020',
  floor:       '#0f172a',
  floorTile:   '#172033',
  panelDark:   '#0a1020',
  panelMid:    '#1e293b',
  panelLight:  '#334155',
  desk:        '#3a3024',
  deskTop:     '#5a4634',
  deskShadow:  '#1a1410',
  metal:       '#475569',
  metalDk:     '#334155',
  screen:      '#020617',
  screenLit:   '#0f3a2e',
  screenAcc:   '#22c55e',
  glass:       '#0a0f1e',
  glassLit:    '#1a2440',
  star:        '#e2e8f0',
  paper:       '#f8fafc',
  ink:         '#0f172a',
  accent:      '#22c55e',
  ok:          '#22c55e',
  warn:        '#f59e0b',
  err:         '#ef4444',
  info:        '#60a5fa',
  purple:      '#a78bfa',
  fontMono:    '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace',
  fontSans:    '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
};

let starField = null;
function initStars() {
  if (starField) return;
  starField = [];
  for (let i = 0; i < 24; i++) {
    starField.push({ x: 96 + Math.random() * 180, y: 80 + Math.random() * 120, size: Math.random() < 0.7 ? 1 : 2, twinkle: Math.random() * Math.PI * 2 });
    starField.push({ x: W - 276 + Math.random() * 180, y: 80 + Math.random() * 120, size: Math.random() < 0.7 ? 1 : 2, twinkle: Math.random() * Math.PI * 2 });
  }
}
let dustField = null;
function initDust() {
  if (dustField) return;
  dustField = [];
  for (let i = 0; i < 20; i++) {
    dustField.push({ x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - 0.5) * 0.08, vy: -0.05 - Math.random() * 0.1, life: Math.random(), size: Math.random() < 0.85 ? 1 : 2 });
  }
}

function drawBackground(t) {
  const wallGrad = ctx.createLinearGradient(0, 0, 0, 360);
  wallGrad.addColorStop(0, PAL.wallTop);
  wallGrad.addColorStop(1, PAL.wall);
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, 360);

  ctx.fillStyle = 'rgba(255,255,255,0.012)';
  for (let xx = 0; xx < W; xx += 64) ctx.fillRect(xx, 0, 1, 360);

  drawWallSign(W / 2, 32);
  drawWindow(96, 80, 180, 120, t);
  drawWindow(W - 276, 80, 180, 120, t);
  drawWhiteboard(W / 2 - 160, 96, 320, 96, t);

  ctx.fillStyle = PAL.wallTrimDk; ctx.fillRect(0, 360, W, 2);
  ctx.fillStyle = PAL.wallTrim;   ctx.fillRect(0, 362, W, 6);
  ctx.fillStyle = PAL.wallTrimDk; ctx.fillRect(0, 368, W, 1);

  ctx.fillStyle = PAL.floor;
  ctx.fillRect(0, 369, W, H - 369);
  ctx.fillStyle = PAL.floorTile;
  for (let yy = 369; yy < H; yy += 48) ctx.fillRect(0, yy, W, 1);
  for (let xx = 0; xx < W; xx += 48) ctx.fillRect(xx, 369, 1, H - 369);

  drawLightSpill(96, 200, 180, 200, t);
  drawLightSpill(W - 276, 200, 180, 200, t);

  drawServerRack(40, 510);
  drawBookshelf(W - 90, 510);
  drawDust(t);
  drawPlant(60, H - 110);
  drawPlant(W - 100, H - 110);
}

function drawWallSign(cx, cy) {
  const projectName = (CONFIG?.project?.name ?? 'TEAM').toUpperCase().slice(0, 16);
  ctx.fillStyle = PAL.panelDark;
  ctx.fillRect(cx - 110, cy - 14, 220, 28);
  ctx.fillStyle = PAL.panelMid;
  ctx.fillRect(cx - 109, cy - 13, 218, 26);
  ctx.font = `600 13px ${PAL.fontMono}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = PAL.accent;
  ctx.fillText(projectName, cx - 30, cy);
  ctx.fillStyle = PAL.paper;
  ctx.font = `400 11px ${PAL.fontSans}`;
  ctx.fillText('· HQ', cx + 60, cy);
  const blink = (Math.sin(performance.now() / 600) + 1) / 2;
  ctx.fillStyle = `rgba(86, 211, 100, ${0.4 + blink * 0.6})`;
  ctx.fillRect(cx - 100, cy - 4, 4, 4);
}

function drawWindow(x, y, w, h, t) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, PAL.glass); g.addColorStop(1, PAL.glassLit);
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  initStars();
  for (const s of starField) {
    if (s.x < x || s.x > x + w || s.y < y || s.y > y + h) continue;
    const flick = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 1.5 + s.twinkle));
    ctx.globalAlpha = flick; ctx.fillStyle = PAL.star;
    ctx.fillRect(Math.floor(s.x), Math.floor(s.y), s.size, s.size);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = PAL.metal; ctx.lineWidth = 3;
  ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  ctx.beginPath();
  ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h);
  ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2);
  ctx.stroke();
  ctx.fillStyle = PAL.wallTrimDk; ctx.fillRect(x - 4, y + h, w + 8, 2);
  ctx.fillStyle = PAL.wallTrim;   ctx.fillRect(x - 4, y + h + 2, w + 8, 4);
}

function drawWhiteboard(x, y, w, h, t) {
  ctx.fillStyle = PAL.metalDk; ctx.fillRect(x - 6, y - 6, w + 12, h + 12);
  ctx.fillStyle = PAL.metal;   ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
  ctx.fillStyle = PAL.paper;   ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = PAL.ink; ctx.lineWidth = 1.5;
  ctx.strokeRect(x + 16, y + 16, 60, 24);
  ctx.strokeRect(x + 16, y + 56, 60, 24);
  ctx.strokeRect(x + w - 76, y + 36, 60, 24);
  ctx.font = `500 8px ${PAL.fontSans}`; ctx.fillStyle = PAL.ink;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('WEB', x + 46, y + 28);
  ctx.fillText('API', x + 46, y + 68);
  ctx.fillText('DB',  x + w - 46, y + 48);
  ctx.strokeStyle = PAL.accent; ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x + 76, y + 28); ctx.lineTo(x + w - 76, y + 44);
  ctx.moveTo(x + 76, y + 68); ctx.lineTo(x + w - 76, y + 56);
  ctx.moveTo(x + 46, y + 40); ctx.lineTo(x + 46, y + 56);
  ctx.stroke();
  if (!reducedMotion) {
    const tt = (t * 0.5) % 1;
    const ax = x + 76 + (x + w - 76 - (x + 76)) * tt;
    const ay = y + 28 + (y + 44 - (y + 28)) * tt;
    ctx.fillStyle = PAL.accent;
    ctx.beginPath(); ctx.arc(ax, ay, 2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = PAL.metalDk; ctx.fillRect(x, y + h, w, 4);
  ctx.fillStyle = PAL.err;    ctx.fillRect(x + 12, y + h + 1, 18, 2);
  ctx.fillStyle = PAL.accent; ctx.fillRect(x + 36, y + h + 1, 18, 2);
}

function drawLightSpill(wx, wy, ww, height, t) {
  const flicker = reducedMotion ? 0.05 : 0.05 + 0.02 * Math.sin(t * 0.8);
  const grad = ctx.createLinearGradient(0, 369, 0, 369 + height);
  grad.addColorStop(0, `rgba(34, 197, 94, ${flicker})`);
  grad.addColorStop(1, 'rgba(34, 197, 94, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(wx + 20, 369); ctx.lineTo(wx + ww - 20, 369);
  ctx.lineTo(wx + ww + 30, 369 + height); ctx.lineTo(wx - 30, 369 + height);
  ctx.closePath(); ctx.fill();
}

function drawServerRack(x, y) {
  ctx.fillStyle = PAL.metalDk; ctx.fillRect(x, y, 56, 200);
  ctx.fillStyle = PAL.panelDark; ctx.fillRect(x + 4, y + 4, 48, 192);
  for (let i = 0; i < 8; i++) {
    const uy = y + 8 + i * 24;
    ctx.fillStyle = PAL.metal;   ctx.fillRect(x + 6, uy, 44, 20);
    ctx.fillStyle = PAL.metalDk; ctx.fillRect(x + 6, uy + 18, 44, 2);
    for (let j = 0; j < 4; j++) {
      const blink = Math.sin(performance.now() / (300 + i * 50) + j) > 0;
      ctx.fillStyle = blink ? PAL.ok : PAL.metalDk;
      ctx.fillRect(x + 12 + j * 6, uy + 6, 3, 3);
    }
    ctx.fillStyle = PAL.screenLit; ctx.fillRect(x + 38, uy + 6, 8, 3);
  }
  ctx.fillStyle = PAL.panelDark;
  for (let i = 0; i < 8; i++) ctx.fillRect(x + 4 + i * 6, y, 4, 4);
  ctx.fillStyle = PAL.paper; ctx.fillRect(x + 8, y + 200 - 12, 40, 8);
  ctx.font = `600 7px ${PAL.fontMono}`; ctx.fillStyle = PAL.ink;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('RACK-01', x + 28, y + 200 - 8);
}

function drawBookshelf(x, y) {
  ctx.fillStyle = PAL.deskShadow; ctx.fillRect(x, y, 56, 200);
  ctx.fillStyle = PAL.desk;       ctx.fillRect(x + 2, y + 2, 52, 196);
  for (let s = 0; s < 4; s++) {
    const sy = y + 8 + s * 48;
    ctx.fillStyle = PAL.deskShadow; ctx.fillRect(x + 4, sy + 36, 48, 2);
    const bookColors = [PAL.accent, PAL.purple, PAL.warn, PAL.ok, PAL.err, '#608878'];
    let bx = x + 6;
    while (bx < x + 50) {
      const w = 4 + Math.floor((Math.sin(s * 7 + bx) + 1) * 3);
      const h = 26 + Math.floor((Math.cos(s * 11 + bx) + 1) * 6);
      ctx.fillStyle = bookColors[(s * 13 + bx) % bookColors.length];
      ctx.fillRect(bx, sy + 36 - h, w, h);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(bx + w - 1, sy + 36 - h, 1, h);
      bx += w + 1;
    }
  }
}

function drawPlant(x, y) {
  ctx.fillStyle = PAL.deskShadow; ctx.fillRect(x + 6, y + 50, 24, 18);
  ctx.fillStyle = PAL.desk;       ctx.fillRect(x + 7, y + 51, 22, 16);
  ctx.fillStyle = PAL.deskShadow; ctx.fillRect(x + 6, y + 50, 24, 2);
  const leafColors = ['#284a30', '#3a6240', '#4a7a4a', '#5a8a5a'];
  const leaves = [
    { ox: 18, oy: 32, r: 16, c: leafColors[0] },
    { ox: 12, oy: 26, r: 11, c: leafColors[1] },
    { ox: 24, oy: 28, r: 10, c: leafColors[1] },
    { ox: 18, oy: 22, r: 9,  c: leafColors[2] },
    { ox: 14, oy: 18, r: 6,  c: leafColors[3] },
    { ox: 22, oy: 16, r: 5,  c: leafColors[3] },
  ];
  for (const l of leaves) {
    ctx.fillStyle = l.c;
    ctx.beginPath(); ctx.arc(x + l.ox, y + l.oy, l.r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawDust(t) {
  initDust();
  for (const d of dustField) {
    if (!reducedMotion) { d.x += d.vx; d.y += d.vy; d.life += 0.005; }
    if (d.y < 0 || d.x < 0 || d.x > W) { d.x = Math.random() * W; d.y = H + 10; d.life = 0; }
    const alpha = Math.max(0, 0.4 - Math.abs(d.life - 0.5) * 0.6);
    ctx.fillStyle = `rgba(207, 212, 220, ${alpha * 0.4})`;
    ctx.fillRect(Math.floor(d.x), Math.floor(d.y), d.size, d.size);
  }
}

// ── Connections + glow + flashes (config-aware) ────────────────────────

function drawConnectionsAndZones(t) {
  if (!PRIMARY_MANAGER) return;
  const activeAgents = Object.values(currentState.agents ?? {})
    .filter((a) => a.state === 'typing' || a.state === 'thinking')
    .map((a) => a.name);

  const m1 = layout[PRIMARY_MANAGER];
  const m2 = SECONDARY_MANAGER ? layout[SECONDARY_MANAGER] : null;
  if (!m1) return;

  const m1X = m1.x + CELL * m1.scale / 2;
  const m1Y = m1.y + CELL * m1.scale;
  const m2X = m2 ? m2.x + CELL * m2.scale / 2 : m1X;
  const m2Y = m2 ? m2.y : m1Y;

  if (m2) {
    const m1Active = currentState.agents[PRIMARY_MANAGER]?.state !== 'idle';
    drawPulsedLine(m1X, m1Y, m2X, m2Y, t, m1Active ? 1.0 : 0.3);
  }

  // Manager → group label
  for (const g of GROUPS) {
    const gp = layout[`__group_${g.key}`];
    if (!gp) continue;
    const hasActive = ROSTER
      .filter(([n, , gg]) => gg === g.key && !MANAGERS.includes(n))
      .some(([n]) => activeAgents.includes(n));
    drawPulsedLine(m2 ? m2X : m1X, m2 ? m2.y + CELL * m2.scale : m1Y, gp.labelX, gp.labelY + 12, t, hasActive ? 1.0 : 0.25);
  }

  for (const g of GROUPS) {
    const gp = layout[`__group_${g.key}`];
    if (gp) drawGroupLabel(gp.labelX, gp.labelY, gp.label);
  }

  for (const name of activeAgents) {
    if (MANAGERS.includes(name)) continue;
    const pos = layout[name];
    if (!pos) continue;
    const px = pos.x + CELL / 2;
    const py = pos.y;
    drawPulsedLine(m2 ? m2X : m1X, m2 ? m2.y + CELL * m2.scale : m1Y, px, py, t, 0.7, true);
  }
}

function drawPulsedLine(x1, y1, x2, y2, t, intensity = 1, dotted = false) {
  const baseAlpha = 0.06 + 0.05 * intensity;
  ctx.strokeStyle = `rgba(34, 197, 94, ${baseAlpha})`;
  ctx.lineWidth = 1;
  if (dotted) ctx.setLineDash([3, 4]);
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.setLineDash([]);
  if (intensity < 0.5 || reducedMotion) return;
  const phase = ((t * 0.6) % 1);
  const px = x1 + (x2 - x1) * phase;
  const py = y1 + (y2 - y1) * phase;
  const pulseAlpha = Math.max(0, 1 - Math.abs(phase - 0.5) * 1.2);
  ctx.fillStyle = `rgba(34, 197, 94, ${0.7 * pulseAlpha * intensity})`;
  ctx.beginPath(); ctx.arc(px, py, 2.4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = `rgba(34, 197, 94, ${0.18 * pulseAlpha * intensity})`;
  ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
}

function drawGroupLabel(cx, cy, text) {
  ctx.font = `600 10px ${PAL.fontMono}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillStyle = PAL.panelDark; ctx.fillRect(cx - 60, cy - 2, 120, 14);
  ctx.fillStyle = PAL.panelMid;  ctx.fillRect(cx - 59, cy - 1, 118, 12);
  ctx.fillStyle = '#9aa9b8';     ctx.fillText(text.slice(0, 14), cx, cy + 1);
}

const spawnFlashes = [];
function pushSpawnFlash(agent) { spawnFlashes.push({ agent, t0: performance.now() }); }
function drawAgentGlow(name, x, y, scale, t) {
  const a = currentState.agents?.[name];
  if (!a || a.state === 'idle') return;
  const cx = x + CELL * scale / 2;
  const cy = y + CELL * scale / 2;
  const radius = CELL * scale * 0.9;
  let color, alpha;
  if (a.state === 'typing') { color = '34, 197, 94'; alpha = 0.18; }
  else if (a.state === 'thinking') { color = '210, 168, 255'; alpha = 0.15; }
  else if (a.state === 'done') { color = '86, 211, 100'; alpha = 0.25; }
  else if (a.state === 'error') { color = '248, 81, 73'; alpha = 0.25; }
  else return;
  const pulse = reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(t * 3);
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0, `rgba(${color}, ${alpha * pulse})`);
  grad.addColorStop(1, `rgba(${color}, 0)`);
  ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();
}

function drawSpawnFlashes(t) {
  const now = performance.now();
  for (let i = spawnFlashes.length - 1; i >= 0; i--) {
    const f = spawnFlashes[i];
    const age = (now - f.t0) / 1000;
    if (age > 0.8) { spawnFlashes.splice(i, 1); continue; }
    const pos = layout[f.agent]; if (!pos) continue;
    const cx = pos.x + CELL / 2;
    const cy = pos.y + CELL / 2;
    const r = age * 80;
    const alpha = Math.max(0, 1 - age / 0.8);
    ctx.strokeStyle = `rgba(210, 168, 255, ${alpha})`;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  }
}

const doneBursts = [];
function pushDoneBurst(agent) { doneBursts.push({ agent, t0: performance.now() }); }
function drawDoneBursts(t) {
  const now = performance.now();
  for (let i = doneBursts.length - 1; i >= 0; i--) {
    const b = doneBursts[i];
    const age = (now - b.t0) / 1000;
    if (age > 1.0) { doneBursts.splice(i, 1); continue; }
    const pos = layout[b.agent]; if (!pos) continue;
    const cx = pos.x + CELL / 2;
    const cy = pos.y + CELL / 2 - 8;
    const particleCount = 8;
    for (let p = 0; p < particleCount; p++) {
      const angle = (p / particleCount) * Math.PI * 2 + age;
      const dist = age * 36;
      const px = cx + Math.cos(angle) * dist;
      const py = cy + Math.sin(angle) * dist;
      const alpha = Math.max(0, 1 - age);
      ctx.fillStyle = `rgba(86, 211, 100, ${alpha})`;
      ctx.fillRect(Math.floor(px), Math.floor(py), 2, 2);
    }
  }
}

function drawStatusStrip() {
  const stripY = 5;
  const dotR = 3;
  const dotGap = 12;
  const totalWidth = ROSTER.length * dotGap;
  const startX = (W - totalWidth) / 2 + dotGap / 2;
  ctx.fillStyle = PAL.panelDark;
  ctx.fillRect(startX - 14, stripY, totalWidth + 16, 12);
  ctx.fillStyle = PAL.panelMid;
  ctx.fillRect(startX - 13, stripY + 1, totalWidth + 14, 10);
  for (let i = 0; i < ROSTER.length; i++) {
    const [name] = ROSTER[i];
    const a = currentState.agents?.[name];
    const cx = startX + i * dotGap;
    const cy = stripY + 6;
    let color = PAL.metalDk;
    if (a?.state === 'typing') color = PAL.accent;
    else if (a?.state === 'thinking') color = PAL.purple;
    else if (a?.state === 'done') color = PAL.ok;
    else if (a?.state === 'error') color = PAL.err;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(cx, cy, dotR, 0, Math.PI * 2); ctx.fill();
  }
}

// ── Character sprite ───────────────────────────────────────────────────

function drawCharacter(name, x, y, scale = 1) {
  const row = ROSTER.find(([n]) => n === name);
  if (!row) return;
  const [, , , hairStyle, hairColor, skinKey, shirt, accs] = row;
  const a = currentState.agents?.[name];
  if (!a) return;
  const skin = SKIN[skinKey] ?? SKIN.medium;
  const px = PIXEL * scale;
  const t = performance.now() / 1000;
  const breathe = a.state === 'idle' && !reducedMotion ? Math.floor(Math.sin(t * 1.5 + name.length) * 0.5) : 0;
  const wiggle = a.state === 'typing' && !reducedMotion ? Math.floor(Math.sin(t * 12) * 1.3) : 0;
  const hairShade = darken(hairColor, 0.25);
  const shirtShade = darken(shirt, 0.3);
  const p = (sx, sy, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(x + sx * px, y + (sy + breathe) * px, px, px);
  };
  drawChair(x, y, px);
  drawHair({ p, hairStyle, hairColor, hairShade });
  drawFace({ p, skin, accs, state: a.state });
  drawShirt({ p, shirt, shirtShade, accs });
  drawDesk(x, y, px, t);
  drawArms({ p, skin, shirt, state: a.state, wiggle });
  if (accs.includes('headset')) drawHeadset({ p });
  drawStateOverlay({ x, y, px, state: a.state, t });
  drawLabel(x + (SPRITE * px) / 2, y + SPRITE * px + 12, name);
  if (a.currentTool && (a.state === 'typing' || a.state === 'thinking')) {
    drawToolBadge(x + (SPRITE * px) / 2, y + SPRITE * px + 26, a.currentTool);
  }
}

function drawHair({ p, hairStyle, hairColor, hairShade }) {
  const h = hairColor, hs = hairShade;
  switch (hairStyle) {
    case 'short':
      [[5,1],[6,1],[7,1],[8,1],[9,1],[10,1]].forEach(([sx,sy]) => p(sx,sy,h));
      [[4,2],[5,2],[6,2],[7,2],[8,2],[9,2],[10,2],[11,2]].forEach(([sx,sy]) => p(sx,sy,h));
      p(6, 1, hs); p(9, 2, hs);
      p(4, 3, h); p(11, 3, h);
      break;
    case 'medium':
      [[5,0],[6,0],[7,0],[8,0],[9,0],[10,0]].forEach(([sx,sy]) => p(sx,sy,h));
      [[4,1],[5,1],[6,1],[7,1],[8,1],[9,1],[10,1],[11,1]].forEach(([sx,sy]) => p(sx,sy,h));
      [[4,2],[5,2],[10,2],[11,2]].forEach(([sx,sy]) => p(sx,sy,h));
      p(7, 1, hs); p(8, 1, hs);
      p(4, 3, h); p(11, 3, h);
      break;
    case 'long':
      [[5,0],[6,0],[7,0],[8,0],[9,0],[10,0]].forEach(([sx,sy]) => p(sx,sy,h));
      [[4,1],[5,1],[6,1],[7,1],[8,1],[9,1],[10,1],[11,1]].forEach(([sx,sy]) => p(sx,sy,h));
      [[3,2],[4,2],[11,2],[12,2]].forEach(([sx,sy]) => p(sx,sy,h));
      [[3,3],[12,3]].forEach(([sx,sy]) => p(sx,sy,h));
      [[3,4],[12,4]].forEach(([sx,sy]) => p(sx,sy,hs));
      [[3,5],[12,5]].forEach(([sx,sy]) => p(sx,sy,h));
      p(7, 1, hs);
      break;
    case 'beanie':
      [[4,1],[5,1],[6,1],[7,1],[8,1],[9,1],[10,1],[11,1]].forEach(([sx,sy]) => p(sx,sy,'#7a3a3a'));
      [[4,2],[5,2],[6,2],[7,2],[8,2],[9,2],[10,2],[11,2]].forEach(([sx,sy]) => p(sx,sy,'#5a2828'));
      [[5,0],[7,0],[9,0]].forEach(([sx,sy]) => p(sx,sy,'#7a3a3a'));
      p(7, -1, '#cfd4dc'); p(8, -1, '#cfd4dc');
      p(4, 3, h); p(11, 3, h);
      break;
    case 'cap':
      [[5,1],[6,1],[7,1],[8,1],[9,1],[10,1]].forEach(([sx,sy]) => p(sx,sy,'#3a2818'));
      [[4,2],[5,2],[6,2],[7,2],[8,2],[9,2],[10,2],[11,2]].forEach(([sx,sy]) => p(sx,sy,'#1a1108'));
      [[3,3],[4,3],[5,3],[6,3],[7,3]].forEach(([sx,sy]) => p(sx,sy,'#1a1108'));
      p(11, 3, h);
      break;
  }
}

function drawFace({ p, skin, accs, state }) {
  const sk = skin.base, ss = skin.shade, eye = PAL.ink;
  [[5,3],[6,3],[7,3],[8,3],[9,3],[10,3]].forEach(([sx,sy]) => p(sx,sy,sk));
  [[5,4],[7,4],[8,4],[10,4]].forEach(([sx,sy]) => p(sx,sy,sk));
  [[4,4],[11,4]].forEach(([sx,sy]) => p(sx,sy,ss));
  [[5,5],[6,5],[9,5],[10,5]].forEach(([sx,sy]) => p(sx,sy,sk));
  if (accs.includes('glasses')) {
    [[5,4],[6,4],[9,4],[10,4]].forEach(([sx,sy]) => p(sx,sy,PAL.ink));
    p(7, 4, PAL.ink); p(8, 4, PAL.ink);
    p(6, 4, eye); p(9, 4, eye);
  } else {
    p(6, 4, eye); p(9, 4, eye);
  }
  let mouth = '#7a4838';
  if (state === 'done') mouth = '#3aaa4a';
  else if (state === 'error') mouth = '#d44040';
  if (state === 'done') {
    p(6, 5, mouth); p(7, 5, mouth); p(8, 5, mouth); p(9, 5, mouth);
  } else if (state === 'error') {
    p(6, 5, mouth); p(9, 5, mouth);
  } else {
    p(7, 5, mouth); p(8, 5, mouth);
  }
  if (accs.includes('beard')) {
    [[5,5],[10,5],[5,6],[6,6],[7,6],[8,6],[9,6],[10,6]].forEach(([sx,sy]) => p(sx,sy,'#2a1810'));
  }
}

function drawShirt({ p, shirt, shirtShade, accs }) {
  const sk = '#c4986e';
  p(7, 6, sk); p(8, 6, sk);
  if (accs.includes('tie')) {
    p(7, 6, '#a83838');
    p(7, 7, '#a83838'); p(8, 7, '#a83838');
    p(7, 8, '#a83838'); p(8, 8, '#a83838');
    p(7, 9, '#882828');
  }
  if (accs.includes('scarf')) {
    [[4,6],[5,6],[6,6],[9,6],[10,6],[11,6]].forEach(([sx,sy]) => p(sx,sy,'#608878'));
    [[4,7],[5,7],[10,7],[11,7]].forEach(([sx,sy]) => p(sx,sy,'#3a5848'));
  }
  [5,6,7,8,9,10].forEach(sx => { if (!(accs.includes('tie') && (sx===7||sx===8))) p(sx, 7, shirt); });
  [4,5,6,7,8,9,10,11].forEach(sx => { if (!(accs.includes('tie') && (sx===7||sx===8))) p(sx, 8, shirt); });
  p(4, 9, shirtShade);
  [5,6,7,8,9,10].forEach(sx => p(sx, 9, shirt));
  p(11, 9, shirtShade);
  [5,6,7,8,9,10].forEach(sx => p(sx, 10, shirt));
  [5,6,9,10].forEach(sx => p(sx, 11, shirtShade));
  [7, 8].forEach(sx => p(sx, 11, shirt));
}

function drawArms({ p, skin, shirt, state, wiggle }) {
  const sk = skin.base ?? '#cca878';
  if (state === 'typing') {
    const off = wiggle;
    p(3, 10 + off, shirt); p(3, 11 + off, sk);
    p(12, 10 + off, shirt); p(12, 11 + off, sk);
    p(3, 12, sk); p(12, 12, sk);
  } else {
    p(3, 10, shirt); p(12, 10, shirt);
    p(3, 11, sk); p(12, 11, sk);
  }
}

function drawHeadset({ p }) {
  p(5, 0, PAL.ink); p(6, 0, PAL.ink); p(7, 0, PAL.ink);
  p(8, 0, PAL.ink); p(9, 0, PAL.ink); p(10, 0, PAL.ink);
  p(4, 3, PAL.metal); p(11, 3, PAL.metal);
  p(4, 4, PAL.ink); p(11, 4, PAL.ink);
  p(4, 5, PAL.ink); p(3, 5, PAL.ok);
}

function drawChair(x, y, px) {
  ctx.fillStyle = PAL.deskShadow;
  ctx.fillRect(x + 3 * px, y + 7 * px, 10 * px, 1 * px);
  ctx.fillRect(x + 3 * px, y + 3 * px, 1 * px, 5 * px);
  ctx.fillRect(x + 12 * px, y + 3 * px, 1 * px, 5 * px);
  ctx.fillStyle = PAL.metalDk;
  ctx.fillRect(x + 4 * px, y + 4 * px, 8 * px, 1 * px);
}

function drawDesk(x, y, px, t) {
  ctx.fillStyle = PAL.desk;       ctx.fillRect(x, y + 12 * px, SPRITE * px, 3 * px);
  ctx.fillStyle = PAL.deskTop;    ctx.fillRect(x, y + 12 * px, SPRITE * px, 1 * px);
  ctx.fillStyle = PAL.deskShadow; ctx.fillRect(x, y + 14 * px, SPRITE * px, 1 * px);
  ctx.fillStyle = PAL.metalDk; ctx.fillRect(x + 7 * px, y + 11 * px, 2 * px, 1 * px);
  ctx.fillStyle = PAL.screen;  ctx.fillRect(x + 5 * px, y + 8 * px, 6 * px, 4 * px);
  ctx.fillStyle = PAL.screenLit; ctx.fillRect(x + 6 * px, y + 9 * px, 4 * px, 2 * px);
  if (!reducedMotion) {
    const sx = Math.floor(t * 8) % 4;
    ctx.fillStyle = PAL.screenAcc;
    ctx.fillRect(x + 6 * px + sx * px, y + 9 * px, 1 * px, 1 * px);
  }
  ctx.fillStyle = PAL.paper;  ctx.fillRect(x + 1 * px, y + 11 * px, 2 * px, 2 * px);
  ctx.fillStyle = '#6a3a18';  ctx.fillRect(x + 1 * px, y + 11 * px, 2 * px, 1 * px);
  ctx.fillStyle = PAL.paper;  ctx.fillRect(x + 13 * px, y + 11 * px, 2 * px, 2 * px);
}

function drawStateOverlay({ x, y, px, state, t }) {
  if (state === 'thinking') {
    const bx = x + 11 * px, by = y - 18;
    const wob = 0.7 + 0.3 * Math.sin(t * 4);
    ctx.globalAlpha = wob;
    ctx.fillStyle = PAL.purple;
    ctx.fillRect(bx, y - 4, 4, 4);
    ctx.fillRect(bx + 4, y - 8, 5, 5);
    ctx.fillStyle = PAL.panelMid;
    ctx.fillRect(bx + 2, by, 28, 18);
    ctx.fillRect(bx + 5, by - 3, 22, 24);
    ctx.strokeStyle = PAL.purple; ctx.lineWidth = 1;
    ctx.strokeRect(bx + 2, by, 28, 18);
    ctx.globalAlpha = 1;
    ctx.fillStyle = PAL.purple;
    ctx.font = `600 14px ${PAL.fontMono}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', bx + 16, by + 9);
  } else if (state === 'done') {
    const pop = 1 + 0.15 * Math.sin(t * 5);
    ctx.save(); ctx.translate(x + 13 * px, y - 6); ctx.scale(pop, pop);
    ctx.fillStyle = PAL.ok;
    ctx.beginPath();
    ctx.moveTo(-7, 0); ctx.lineTo(-3, 5); ctx.lineTo(7, -7);
    ctx.lineTo(7, -3); ctx.lineTo(-3, 8); ctx.lineTo(-7, 3);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  } else if (state === 'error') {
    const pop = 1 + 0.15 * Math.sin(t * 6);
    ctx.save(); ctx.translate(x + 13 * px, y - 6); ctx.scale(pop, pop);
    ctx.strokeStyle = PAL.err; ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-6, -6); ctx.lineTo(6, 6);
    ctx.moveTo(6, -6); ctx.lineTo(-6, 6);
    ctx.stroke();
    ctx.restore();
  } else if (state === 'typing') {
    const baseY = y - 8;
    for (let i = 0; i < 3; i++) {
      const dy = Math.sin(t * 8 + i * 0.8) * 4;
      const alpha = 0.5 + 0.5 * Math.sin(t * 8 + i * 0.8);
      ctx.fillStyle = `rgba(34, 197, 94, ${alpha})`;
      ctx.fillRect(x + (10 + i * 3) * px, baseY + dy, 3, 3);
    }
  }
}

function darken(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, ((n >> 16) & 0xff) * (1 - amount));
  const g = Math.max(0, ((n >> 8) & 0xff) * (1 - amount));
  const b = Math.max(0, (n & 0xff) * (1 - amount));
  return `#${[r, g, b].map((v) => Math.floor(v).toString(16).padStart(2, '0')).join('')}`;
}

function drawLabel(cx, cy, text) {
  ctx.font = `500 10px ${PAL.fontMono}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillStyle = PAL.panelDark;
  ctx.fillText(text, cx + 1, cy + 1);
  ctx.fillStyle = '#9aa9b8';
  ctx.fillText(text, cx, cy);
}

function drawToolBadge(cx, cy, tool) {
  ctx.font = `500 9px ${PAL.fontSans}`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const text = tool.length > 20 ? tool.slice(0, 18) + '…' : tool;
  const tw = ctx.measureText(text).width;
  const padding = 6;
  ctx.fillStyle = 'rgba(10, 12, 17, 0.85)';
  ctx.fillRect(cx - tw / 2 - padding, cy - 6, tw + padding * 2, 12);
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.4)'; ctx.lineWidth = 1;
  ctx.strokeRect(cx - tw / 2 - padding, cy - 6, tw + padding * 2, 12);
  ctx.fillStyle = PAL.accent;
  ctx.fillText(text, cx, cy);
}

// ── State management ───────────────────────────────────────────────────

let currentState = {
  agents: {},
  log: [],
  counters: { events: 0, toolCalls: 0, agentSpawns: 0, userPrompts: 0, errors: 0 },
  startedAt: Date.now(),
};

let prevAgentStates = {};

function detectStateChanges(newState) {
  for (const [name, a] of Object.entries(newState.agents ?? {})) {
    const prev = prevAgentStates[name];
    if ((!prev || prev === 'idle') && (a.state === 'typing' || a.state === 'thinking')) {
      pushSpawnFlash(name);
    }
    if (prev !== 'done' && a.state === 'done') {
      pushDoneBurst(name);
    }
    prevAgentStates[name] = a.state;
  }
}

// ── Render loop ────────────────────────────────────────────────────────

function render() {
  if (!ROSTER.length) {
    requestAnimationFrame(render);
    return;
  }
  const t = performance.now() / 1000;
  drawBackground(t);
  drawConnectionsAndZones(t);

  for (const [name] of ROSTER) {
    const pos = layout[name];
    if (pos) drawAgentGlow(name, pos.x, pos.y, pos.scale, t);
  }

  for (const m of [PRIMARY_MANAGER, SECONDARY_MANAGER]) {
    if (!m) continue;
    const pos = layout[m];
    if (pos?.label) {
      ctx.font = `600 9px ${PAL.fontMono}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = PAL.accent;
      ctx.fillText(pos.label, pos.x + (SPRITE * PIXEL * pos.scale) / 2, pos.y - 16);
    }
  }

  for (const [name] of ROSTER) {
    const pos = layout[name];
    if (!pos) continue;
    drawCharacter(name, pos.x, pos.y, pos.scale);
  }

  drawSpawnFlashes(t);
  drawDoneBursts(t);
  drawStatusStrip();
  drawSelectionRings(t);

  if (!animPaused) requestAnimationFrame(render);
  else setTimeout(() => requestAnimationFrame(render), 200);
}

function drawSelectionRings(t) {
  const drawRing = (name, color, alpha, dashed) => {
    const pos = layout[name]; if (!pos) return;
    const w = CELL * pos.scale;
    ctx.save();
    ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = 2;
    if (dashed) ctx.setLineDash([4, 4]);
    ctx.strokeRect(pos.x - 4, pos.y - 4, w + 8, w + 8);
    ctx.setLineDash([]); ctx.restore();
  };
  if (hoverAgent && hoverAgent !== selectedAgent) drawRing(hoverAgent, '#cbd5e1', 0.5, true);
  if (selectedAgent) {
    const pulse = animPaused ? 0.8 : 0.55 + 0.25 * Math.sin(t * 4);
    drawRing(selectedAgent, CONFIG?.project?.accent ?? '#22c55e', pulse, false);
  }
}

// ── WebSocket ──────────────────────────────────────────────────────────

let connection = null;

function connect() {
  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  connection = new WebSocket(wsUrl);
  setStatus('connecting');
  connection.addEventListener('open', () => setStatus('connected'));
  connection.addEventListener('close', () => { setStatus('disconnected'); setTimeout(connect, 2000); });
  connection.addEventListener('error', () => setStatus('error'));
  connection.addEventListener('message', (msg) => {
    let data;
    try { data = JSON.parse(msg.data); } catch { return; }
    if (replayMode.active) return;
    if (data.type === 'snapshot') {
      currentState = data.state;
      currentState.startedAt = data.state.startedAt ?? Date.now();
      detectStateChanges(currentState);
      renderSidebar();
      renderCounters();
      renderStatsTab();
      renderAgentTab();
      ganttSync(currentState);
    } else if (data.type === 'delta') {
      // Token-efficient: server sends only what changed.
      const prevErrors = currentState.counters?.errors ?? 0;
      applyDelta(data);
      detectStateChanges(currentState);
      pushLogEntry({ ...data.event, t: Date.now() });
      renderCounters();
      renderStatsTab();
      renderAgentTab();
      ganttPush(data.event, currentState);
      if ((currentState.counters?.errors ?? 0) > prevErrors) onError(data.event);
    } else if (data.type === 'event') {
      // Backward compat: full-state event (older server).
      const prevErrors = currentState.counters?.errors ?? 0;
      currentState = data.state;
      detectStateChanges(currentState);
      pushLogEntry({ ...data.event, t: Date.now() });
      renderCounters();
      renderStatsTab();
      renderAgentTab();
      ganttPush(data.event, currentState);
      if ((currentState.counters?.errors ?? 0) > prevErrors) onError(data.event);
    }
  });
}

// Apply a server delta onto the local currentState. Mutates in place so
// references stay stable.
function applyDelta(d) {
  if (!currentState.agents) currentState.agents = {};
  // Agents: merge each patch
  for (const [name, patch] of Object.entries(d.agents ?? {})) {
    const a = currentState.agents[name] ?? (currentState.agents[name] = {});
    a.name = patch.name ?? name;
    a.state = patch.state;
    a.currentTool = patch.currentTool;
    a.currentTarget = patch.currentTarget;
    a.currentToolStartedAt = patch.currentToolStartedAt;
    a.lastUpdate = patch.lastUpdate;
    a.stats ??= { recentTools: [] };
    Object.assign(a.stats, patch.stats ?? {});
    // Append the new recentTools tail (server sends only the delta)
    if (patch.stats?.recentToolsTail?.length) {
      a.stats.recentTools = [...(a.stats.recentTools ?? []), ...patch.stats.recentToolsTail];
      if (a.stats.recentTools.length > 10) a.stats.recentTools = a.stats.recentTools.slice(-10);
      delete a.stats.recentToolsTail;
    }
  }
  // Counters: full replace (small)
  if (d.counters) currentState.counters = d.counters;
  // Log: append new entries (server sends 0-1 per delta)
  currentState.log ??= [];
  for (const e of d.log ?? []) currentState.log.push(e);
  if (currentState.log.length > 200) currentState.log = currentState.log.slice(-200);
  // ToolStats: merge changed tools
  currentState.toolStats ??= {};
  if (d.toolStats) Object.assign(currentState.toolStats, d.toolStats);
  // SpawnGraph: append edges
  currentState.spawnGraph ??= [];
  for (const edge of d.spawnGraph ?? []) currentState.spawnGraph.push(edge);
  if (currentState.spawnGraph.length > 200) currentState.spawnGraph = currentState.spawnGraph.slice(-200);
  // ErrorBus: append
  currentState.errorBus ??= [];
  for (const e of d.errorBus ?? []) currentState.errorBus.push(e);
  if (currentState.errorBus.length > 20) currentState.errorBus = currentState.errorBus.slice(-20);
  if (d.sessionId) currentState.sessionId = d.sessionId;
}

function setStatus(state) {
  const el = document.getElementById('conn-status');
  el.dataset.state = state;
  el.querySelector('.conn-text').textContent = state;
  const skeleton = document.getElementById('skeleton');
  if (skeleton) {
    if (state === 'connecting' || state === 'disconnected' || state === 'error') skeleton.classList.add('show');
    else skeleton.classList.remove('show');
  }
}

// ── Sidebar log ────────────────────────────────────────────────────────

function pushLogEntry(ev, opts = {}) {
  const list = opts.list ?? document.getElementById('log');
  const li = document.createElement('li');
  const kind = ev.kind ?? 'event';
  const isError = ev.success === false || (ev.detail ?? '').includes('failed');
  li.className = 'kind-' + (isError ? 'error' : kind);
  li.dataset.agent = ev.agent ?? '';
  li.dataset.kind = kind;
  const time = ev.t ? new Date(ev.t) : new Date();
  const t = time.toLocaleTimeString('en-US', { hour12: false });
  const agentColor = AGENT_COLORS[ev.agent] ?? '#a08868';
  const detailText = ev.detail ?? ev.text ?? ev.message ?? ev.tool ?? '';
  const msBadge = (ev.ms != null) ? `<span class="ms-badge"> ${ev.ms}ms</span>` : '';
  li.dataset.text = ((ev.agent ?? '') + ' ' + kind + ' ' + detailText).toLowerCase();
  li.innerHTML = `
    <span class="t">${t}</span>
    <span class="entry">
      <span class="who" style="color:${agentColor}">${escape(ev.agent ?? '·')}</span>
      <span class="what">${escape(kind.replace(/_/g, ' '))}</span>
      <span class="detail">${escape(detailText)}${msBadge}</span>
    </span>
  `;
  applyFilterToLi(li);
  list.prepend(li);
  const maxLen = opts.max ?? 80;
  while (list.children.length > maxLen) list.removeChild(list.lastChild);
}

function renderSidebar() {
  const list = document.getElementById('log');
  list.innerHTML = '';
  for (const entry of currentState.log ?? []) pushLogEntry(entry);
  refreshFilterMeta();
}

function renderCounters() {
  const c = currentState.counters ?? {};
  document.getElementById('c-events').textContent = c.events ?? 0;
  document.getElementById('c-tools').textContent = c.toolCalls ?? 0;
  document.getElementById('c-spawns').textContent = c.agentSpawns ?? 0;
  document.getElementById('c-prompts').textContent = c.userPrompts ?? 0;
  const errEl = document.getElementById('c-errors');
  if (errEl) {
    errEl.textContent = c.errors ?? 0;
    errEl.parentElement?.classList.toggle('zero', !c.errors);
  }
}

setInterval(() => {
  const sec = Math.floor((Date.now() - currentState.startedAt) / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  const h = Math.floor(m / 60);
  let str = h > 0 ? `${h}h ${m % 60}m` : (m > 0 ? `${m}m ${s}s` : `${s}s`);
  document.getElementById('c-uptime').textContent = str;
}, 1000);

function escape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── Filter ─────────────────────────────────────────────────────────────

const filter = { kind: 'all', text: '' };

function applyFilterToLi(li) {
  const kindOk = filter.kind === 'all'
    || li.dataset.kind === filter.kind
    || (filter.kind === 'error' && li.className.includes('kind-error'));
  const textOk = !filter.text || (li.dataset.text ?? '').includes(filter.text);
  const visible = kindOk && textOk;
  li.classList.toggle('dim', !visible);
  return visible;
}

function refilterAll() {
  const list = document.getElementById('log');
  let shown = 0;
  for (const li of list.children) if (applyFilterToLi(li)) shown += 1;
  refreshFilterMeta(shown);
}

function refreshFilterMeta(shown) {
  const el = document.getElementById('filter-meta');
  if (!el) return;
  if (filter.kind === 'all' && !filter.text) { el.hidden = true; return; }
  el.hidden = false;
  const total = document.getElementById('log').children.length;
  el.textContent = `${shown ?? total} / ${total} matching · ${filter.kind === 'all' ? 'any kind' : filter.kind}${filter.text ? ` · "${filter.text}"` : ''}`;
}

function initFilter() {
  const search = document.getElementById('log-search');
  const clear = document.getElementById('log-search-clear');
  search.addEventListener('input', () => {
    filter.text = search.value.trim().toLowerCase();
    clear.hidden = !search.value;
    refilterAll();
  });
  clear.addEventListener('click', () => {
    search.value = ''; filter.text = '';
    clear.hidden = true; refilterAll(); search.focus();
  });
  document.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      filter.kind = btn.dataset.chip;
      document.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
      refilterAll();
    });
  });
}

// ── Tabs ───────────────────────────────────────────────────────────────

function initTabs() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => {
    t.setAttribute('aria-selected', t.dataset.tab === name ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    const on = p.id === `tab-${name}`;
    p.classList.toggle('active', on);
    p.hidden = !on;
  });
  if (name === 'stats') renderStatsTab();
  if (name === 'sessions') refreshSessions();
  if (name === 'agent') renderAgentTab();
}

// ── Agent detail panel ─────────────────────────────────────────────────

function selectAgent(name) {
  selectedAgent = name;
  switchTab('agent');
  renderAgentTab();
}

function fmtMs(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('en-US', { hour12: false });
}

function renderAgentTab() {
  const empty = document.getElementById('agent-empty');
  const detail = document.getElementById('agent-detail');
  if (!selectedAgent) { empty.hidden = false; detail.hidden = true; return; }
  empty.hidden = true; detail.hidden = false;
  const a = currentState.agents?.[selectedAgent];
  if (!a) return;
  const labelRow = ROSTER.find(([n]) => n === selectedAgent);
  const label = labelRow?.[1] ?? selectedAgent;
  document.getElementById('agent-name').textContent = label;
  document.getElementById('agent-name').style.color = AGENT_COLORS[selectedAgent] ?? '#fff';
  document.getElementById('agent-role').textContent = `${selectedAgent} · ${a.group ?? ''}`;
  const pill = document.getElementById('agent-state-pill');
  pill.textContent = a.state ?? 'idle';
  pill.dataset.state = a.state ?? 'idle';
  const s = a.stats ?? {};
  let activeMs = s.activeMs ?? 0;
  if (s.lastActiveStart) activeMs += Date.now() - s.lastActiveStart;
  document.getElementById('agent-tool-calls').textContent = s.toolCalls ?? 0;
  document.getElementById('agent-spawn-count').textContent = s.spawns ?? 0;
  document.getElementById('agent-error-count').textContent = s.errors ?? 0;
  document.getElementById('agent-active-time').textContent = fmtMs(activeMs);
  document.getElementById('agent-last-tool').textContent = s.lastTool ?? '—';
  document.getElementById('agent-last-ms').textContent = fmtMs(s.lastToolMs);
  const now = document.getElementById('agent-now');
  if (a.currentTool && (a.state === 'typing' || a.state === 'thinking')) {
    now.hidden = false;
    document.getElementById('agent-now-tool').textContent = a.currentTool;
    document.getElementById('agent-now-target').textContent = a.currentTarget ?? '';
  } else { now.hidden = true; }
  const recent = document.getElementById('recent-tools');
  recent.innerHTML = '';
  const tools = (s.recentTools ?? []).slice().reverse();
  if (!tools.length) {
    recent.innerHTML = '<li class="muted small" style="grid-template-columns:1fr;">no tool calls yet</li>';
  } else {
    for (const r of tools) {
      const li = document.createElement('li');
      if (!r.ok) li.classList.add('fail');
      li.innerHTML = `
        <span><span class="tool">${escape(r.tool ?? '?')}</span>${r.target ? `<span class="target">${escape(r.target.slice(0, 40))}</span>` : ''}</span>
        <span class="ms">${fmtMs(r.ms)}</span>
      `;
      recent.appendChild(li);
    }
  }
  const agentLog = document.getElementById('agent-log');
  agentLog.innerHTML = '';
  const events = (currentState.log ?? []).filter((e) => e.agent === selectedAgent).slice(-20);
  for (const e of events) pushLogEntry(e, { list: agentLog, max: 20 });
}

// ── Stats tab ──────────────────────────────────────────────────────────

function renderStatsTab() {
  const ts = currentState.toolStats ?? {};
  const tools = Object.entries(ts)
    .map(([name, v]) => ({ name, count: v.count, totalMs: v.totalMs, avgMs: v.totalMs / Math.max(1, v.count) }))
    .sort((a, b) => b.count - a.count).slice(0, 8);
  const maxCount = Math.max(1, ...tools.map((t) => t.count));
  const toolList = document.getElementById('top-tools');
  toolList.innerHTML = '';
  for (const t of tools) {
    const li = document.createElement('li');
    const pct = (t.count / maxCount) * 100;
    li.innerHTML = `
      <div class="bar-row" style="width:100%;">
        <div class="bar-label">
          <span class="bar-name">${escape(t.name)}</span>
          <span class="bar-meta">${t.count}× · avg ${fmtMs(t.avgMs)}</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
      </div>
    `;
    toolList.appendChild(li);
  }
  if (!tools.length) toolList.innerHTML = '<li class="muted small">no tool calls yet</li>';

  const agents = Object.values(currentState.agents ?? {})
    .map((a) => ({ name: a.name, calls: a.stats?.toolCalls ?? 0, spawns: a.stats?.spawns ?? 0 }))
    .filter((a) => a.calls > 0 || a.spawns > 0)
    .sort((a, b) => b.calls - a.calls).slice(0, 8);
  const maxAgent = Math.max(1, ...agents.map((a) => a.calls));
  const agentList = document.getElementById('top-agents');
  agentList.innerHTML = '';
  for (const a of agents) {
    const li = document.createElement('li');
    const pct = (a.calls / maxAgent) * 100;
    const color = AGENT_COLORS[a.name] ?? '#a08868';
    li.innerHTML = `
      <div class="bar-row" style="width:100%;">
        <div class="bar-label">
          <span class="bar-name" style="color:${color}">${escape(a.name)}</span>
          <span class="bar-meta">${a.calls} calls · ${a.spawns} spawns</span>
        </div>
        <div class="bar-track"><div class="bar-fill alt" style="width:${pct.toFixed(1)}%"></div></div>
      </div>
    `;
    li.addEventListener('click', () => selectAgent(a.name));
    li.style.cursor = 'pointer';
    agentList.appendChild(li);
  }
  if (!agents.length) agentList.innerHTML = '<li class="muted small">no agent activity yet</li>';

  const spawnList = document.getElementById('spawn-list');
  spawnList.innerHTML = '';
  const edges = (currentState.spawnGraph ?? []).slice().reverse().slice(0, 50);
  for (const e of edges) {
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="from" style="color:${AGENT_COLORS[e.from] ?? '#aaa'}">${escape(e.from)}</span>
      <span class="arr">→</span>
      <span class="to" style="color:${AGENT_COLORS[e.to] ?? '#aaa'}">${escape(e.to)}</span>
      <span class="t">${fmtTime(e.t)}</span>
    `;
    spawnList.appendChild(li);
  }
  if (!edges.length) spawnList.innerHTML = '<li class="muted small">no spawns yet</li>';
}

// ── Sessions ───────────────────────────────────────────────────────────

async function refreshSessions() {
  const list = document.getElementById('sessions-list');
  const count = document.getElementById('sessions-count');
  list.innerHTML = '<li class="muted small" style="grid-template-columns:1fr;border:none;background:transparent;">loading…</li>';
  try {
    const res = await fetch('/sessions');
    const data = await res.json();
    count.textContent = `${data.length} session${data.length === 1 ? '' : 's'}`;
    list.innerHTML = '';
    if (!data.length) {
      list.innerHTML = '<li class="muted small" style="grid-template-columns:1fr;border:none;background:transparent;">no past sessions yet</li>';
      return;
    }
    for (const s of data) {
      const li = document.createElement('li');
      const dur = s.endedAt ? fmtMs(s.endedAt - s.startedAt) : 'live';
      const projectLabel = s.project?.name ? `<span class="muted small"> · ${escape(s.project.name)}</span>` : '';
      li.innerHTML = `
        <span>
          <span class="s-time">${new Date(s.startedAt).toLocaleString()}</span>
          <span class="s-meta">${dur} · ${s.counters?.toolCalls ?? 0} tools · ${s.counters?.agentSpawns ?? 0} spawns${projectLabel}</span>
        </span>
        <span class="s-events">${s.eventCount}</span>
      `;
      li.addEventListener('click', () => loadReplay(s.file));
      list.appendChild(li);
    }
  } catch {
    list.innerHTML = '<li class="muted small" style="grid-template-columns:1fr;border:none;background:transparent;">failed to load</li>';
  }
}

// ── Replay ─────────────────────────────────────────────────────────────

const replayMode = {
  active: false, events: [], startedAt: 0, endedAt: 0, position: 0,
  playing: false, speed: 1, liveSnapshot: null, rafId: null, lastTick: 0,
};

async function loadReplay(file) {
  try {
    const res = await fetch('/sessions/' + encodeURIComponent(file));
    const data = await res.json();
    enterReplay(data);
  } catch {
    toast('Failed to load session', 'err');
  }
}

function enterReplay(session) {
  replayMode.liveSnapshot = JSON.parse(JSON.stringify(currentState));
  replayMode.active = true;
  replayMode.events = (session.events ?? []).slice().sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  replayMode.startedAt = session.startedAt ?? replayMode.events[0]?.t ?? Date.now();
  replayMode.endedAt = session.endedAt ?? replayMode.events[replayMode.events.length - 1]?.t ?? Date.now();
  replayMode.position = 0;
  replayMode.playing = true;
  replayMode.lastTick = performance.now();
  document.body.classList.add('replay-mode');
  document.getElementById('replay-bar').hidden = false;
  buildReplayState();
  toast(`Replaying ${replayMode.events.length} events`, 'info');
  if (!replayMode.rafId) replayMode.rafId = requestAnimationFrame(replayTick);
}

function exitReplay() {
  if (!replayMode.active) return;
  replayMode.active = false;
  replayMode.playing = false;
  if (replayMode.rafId) cancelAnimationFrame(replayMode.rafId);
  replayMode.rafId = null;
  if (replayMode.liveSnapshot) currentState = replayMode.liveSnapshot;
  replayMode.liveSnapshot = null;
  document.body.classList.remove('replay-mode');
  document.getElementById('replay-bar').hidden = true;
  renderSidebar(); renderCounters(); renderStatsTab(); renderAgentTab();
}

function replayTick(now) {
  if (!replayMode.active) return;
  const dt = now - replayMode.lastTick;
  replayMode.lastTick = now;
  if (replayMode.playing) {
    replayMode.position = Math.min(replayMode.endedAt - replayMode.startedAt, replayMode.position + dt * replayMode.speed);
    if (replayMode.position >= replayMode.endedAt - replayMode.startedAt) {
      replayMode.playing = false;
      document.getElementById('replay-play').textContent = '▶';
    }
    buildReplayState();
  }
  updateReplayUI();
  replayMode.rafId = requestAnimationFrame(replayTick);
}

function buildReplayState() {
  const cutoff = replayMode.startedAt + replayMode.position;
  const fresh = JSON.parse(JSON.stringify(replayMode.liveSnapshot));
  for (const a of Object.values(fresh.agents)) {
    a.state = 'idle'; a.currentTool = null; a.currentTarget = null;
    a.stats = { toolCalls: 0, spawns: 0, errors: 0, activeMs: 0, lastActiveStart: null, lastTool: null, lastToolMs: null, recentTools: [] };
  }
  fresh.log = [];
  fresh.counters = { events: 0, toolCalls: 0, agentSpawns: 0, userPrompts: 0, errors: 0 };
  fresh.toolStats = {}; fresh.spawnGraph = [];
  fresh.startedAt = replayMode.startedAt;
  for (const ev of replayMode.events) {
    if ((ev.t ?? 0) > cutoff) break;
    applyEventClient(fresh, ev);
  }
  currentState = fresh;
  renderSidebar(); renderCounters(); renderStatsTab(); renderAgentTab();
}

function applyEventClient(s, ev) {
  s.counters.events += 1;
  const setA = (n, p) => { if (s.agents[n]) Object.assign(s.agents[n], p, { lastUpdate: ev.t }); };
  switch (ev.kind) {
    case 'session_start':
      s.log.push({ t: ev.t, agent: PRIMARY_MANAGER, kind: 'session_start', detail: '' });
      break;
    case 'user_prompt':
      s.counters.userPrompts += 1;
      setA(PRIMARY_MANAGER, { state: 'thinking', currentTool: 'prompt' });
      s.log.push({ t: ev.t, agent: PRIMARY_MANAGER, kind: 'user_prompt', detail: (ev.text ?? '').slice(0, 120) });
      break;
    case 'agent_start': {
      s.counters.agentSpawns += 1;
      const spawner = (ev.spawner && s.agents[ev.spawner]) ? ev.spawner : (SECONDARY_MANAGER ?? PRIMARY_MANAGER);
      if (s.agents[ev.agent]) {
        setA(ev.agent, { state: 'typing', currentTool: 'starting' });
        s.agents[ev.agent].stats.spawns += 1;
      }
      setA(spawner, { state: 'thinking' });
      s.spawnGraph.push({ from: spawner, to: ev.agent, t: ev.t });
      s.log.push({ t: ev.t, agent: ev.agent, kind: 'agent_start', detail: ev.detail ?? '' });
      break;
    }
    case 'tool_start': {
      s.counters.toolCalls += 1;
      const caller = ev.agent ?? PRIMARY_MANAGER;
      if (s.agents[caller]) {
        setA(caller, { state: 'typing', currentTool: ev.tool, currentTarget: ev.target ?? null, currentToolStartedAt: ev.t });
        s.agents[caller].stats.toolCalls += 1;
      }
      s.log.push({ t: ev.t, agent: caller, kind: 'tool_start', tool: ev.tool, detail: `${ev.tool ?? ''}${ev.target ? ' ' + ev.target : ''}` });
      break;
    }
    case 'tool_done': {
      const caller = ev.agent ?? PRIMARY_MANAGER;
      const a = s.agents[caller];
      const ok = ev.success !== false;
      let ms = null;
      if (a?.currentToolStartedAt) ms = ev.t - a.currentToolStartedAt;
      if (a) {
        const ts = (s.toolStats[a.currentTool ?? ev.tool ?? 'unknown'] ??= { count: 0, totalMs: 0, lastMs: 0, samples: [] });
        ts.count += 1; if (ms) { ts.totalMs += ms; ts.lastMs = ms; }
        a.stats.lastTool = a.currentTool ?? ev.tool;
        a.stats.lastToolMs = ms;
        if (ms != null) {
          a.stats.recentTools.push({ tool: a.currentTool ?? ev.tool, target: a.currentTarget, ms, ok, t: ev.t });
          if (a.stats.recentTools.length > 10) a.stats.recentTools.shift();
        }
        if (!ok) { s.counters.errors += 1; a.stats.errors += 1; }
        setA(caller, { state: ok ? 'done' : 'error', currentTool: null, currentTarget: null, currentToolStartedAt: null });
      }
      s.log.push({ t: ev.t, agent: caller, kind: 'tool_done', tool: a?.stats.lastTool, ms, success: ok, detail: ms ? `${a?.stats.lastTool ?? ''} · ${ms}ms` : '' });
      break;
    }
    case 'agent_done':
      if (ev.agent && s.agents[ev.agent]) setA(ev.agent, { state: 'idle', currentTool: null });
      s.log.push({ t: ev.t, agent: ev.agent, kind: 'agent_done', detail: '' });
      break;
    case 'session_done':
      Object.values(s.agents).forEach((a) => { if (a.state === 'typing' || a.state === 'thinking') a.state = 'idle'; });
      setA(PRIMARY_MANAGER, { state: 'done' });
      s.log.push({ t: ev.t, agent: PRIMARY_MANAGER, kind: 'session_done', detail: '' });
      break;
    default:
      s.log.push({ t: ev.t, agent: ev.agent ?? 'system', kind: ev.kind ?? 'event', detail: ev.detail ?? '' });
  }
  if (s.log.length > 200) s.log.shift();
}

function updateReplayUI() {
  const total = replayMode.endedAt - replayMode.startedAt;
  document.getElementById('replay-scrub').value = total > 0 ? (replayMode.position / total) * 100 : 0;
  document.getElementById('replay-time').textContent = `${fmtClock(replayMode.position)} / ${fmtClock(total)}`;
}

function fmtClock(ms) {
  const sec = Math.floor(ms / 1000);
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function initReplayBar() {
  document.getElementById('replay-play').addEventListener('click', () => {
    replayMode.playing = !replayMode.playing;
    document.getElementById('replay-play').textContent = replayMode.playing ? '⏸' : '▶';
    if (replayMode.playing && replayMode.position >= replayMode.endedAt - replayMode.startedAt) {
      replayMode.position = 0; buildReplayState();
    }
    replayMode.lastTick = performance.now();
  });
  document.getElementById('replay-scrub').addEventListener('input', (e) => {
    const total = replayMode.endedAt - replayMode.startedAt;
    replayMode.position = (Number(e.target.value) / 100) * total;
    buildReplayState();
  });
  document.getElementById('replay-speed').addEventListener('change', (e) => {
    replayMode.speed = Number(e.target.value);
  });
  document.getElementById('replay-exit').addEventListener('click', exitReplay);
}

// ── Mini-Gantt ─────────────────────────────────────────────────────────

const ganttEvents = [];
const GANTT_WINDOW_MS = 60_000;

function ganttPush(ev) {
  ganttEvents.push({ ...ev, t: Date.now() });
  while (ganttEvents.length && ganttEvents[0].t < Date.now() - GANTT_WINDOW_MS * 2) ganttEvents.shift();
}
function ganttSync(snap) {
  ganttEvents.length = 0;
  for (const e of snap.log ?? []) ganttEvents.push(e);
}

function renderGantt() {
  const drawer = document.getElementById('gantt-drawer');
  if (drawer.hidden) return;
  const c = document.getElementById('gantt-canvas');
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== c.clientWidth * dpr) {
    c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr;
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W2 = c.clientWidth, H2 = c.clientHeight;
  g.clearRect(0, 0, W2, H2);
  const rows = ROSTER.map(([n]) => n);
  if (!rows.length) return;
  const rowH = (H2 - 24) / rows.length;
  const now = Date.now();
  const t0 = now - GANTT_WINDOW_MS;
  g.fillStyle = '#0f172a'; g.fillRect(0, 0, W2, H2);
  for (let i = 0; i <= 12; i++) {
    const x = (i / 12) * (W2 - 96);
    g.strokeStyle = '#1e293b';
    g.beginPath(); g.moveTo(96 + x, 0); g.lineTo(96 + x, H2); g.stroke();
    if (i % 2 === 0) {
      g.fillStyle = '#475569'; g.font = '9px JetBrains Mono, monospace';
      g.textBaseline = 'top';
      g.fillText(`-${(60 - i * 5)}s`, 96 + x + 2, 2);
    }
  }
  g.font = '9px JetBrains Mono, monospace';
  g.textBaseline = 'middle'; g.textAlign = 'right';
  rows.forEach((name, i) => {
    const y = 18 + rowH * (i + 0.5);
    g.fillStyle = AGENT_COLORS[name] ?? '#94a3b8';
    g.fillText(name.slice(0, 12), 90, y);
    g.fillStyle = '#1e293b';
    g.fillRect(96, 18 + rowH * i + rowH * 0.4, W2 - 96, rowH * 0.2);
  });
  const xFor = (t) => 96 + Math.max(0, Math.min(1, (t - t0) / GANTT_WINDOW_MS)) * (W2 - 96);
  const evs = ganttEvents.filter((e) => (e.t ?? 0) >= t0);
  const stack = {};
  for (const e of evs) {
    if (!e.agent) continue;
    const rowIdx = rows.indexOf(e.agent);
    if (rowIdx < 0) continue;
    const y = 18 + rowH * (rowIdx + 0.5);
    if (e.kind === 'tool_start') (stack[e.agent] ??= []).push(e);
    else if (e.kind === 'tool_done') {
      const start = stack[e.agent]?.pop();
      if (start) {
        const x1 = xFor(start.t); const x2 = xFor(e.t);
        const ok = e.success !== false;
        g.fillStyle = ok ? 'rgba(34, 197, 94, 0.7)' : 'rgba(239, 68, 68, 0.8)';
        g.fillRect(x1, y - rowH * 0.25, Math.max(1, x2 - x1), rowH * 0.5);
      }
    } else if (e.kind === 'agent_start') {
      g.fillStyle = '#a78bfa';
      g.fillRect(xFor(e.t) - 1, 18 + rowH * rowIdx, 2, rowH);
    } else if (e.kind === 'user_prompt') {
      g.fillStyle = '#60a5fa';
      g.fillRect(xFor(e.t) - 1, 18 + rowH * rowIdx, 2, rowH);
    }
  }
  g.strokeStyle = '#22c55e'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(W2 - 1, 0); g.lineTo(W2 - 1, H2); g.stroke();
  requestAnimationFrame(renderGantt);
}

function toggleGantt() {
  const drawer = document.getElementById('gantt-drawer');
  drawer.hidden = !drawer.hidden;
  document.getElementById('btn-gantt').setAttribute('aria-pressed', drawer.hidden ? 'false' : 'true');
  if (!drawer.hidden) requestAnimationFrame(renderGantt);
}

// ── Error alert ────────────────────────────────────────────────────────

let muted = false;
let audioCtx = null;

function beep() {
  if (muted) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, audioCtx.currentTime);
    o.frequency.exponentialRampToValueAtTime(220, audioCtx.currentTime + 0.18);
    g.gain.setValueAtTime(0.15, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.2);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.22);
  } catch {}
}

function flashError() {
  const el = document.getElementById('alert-flash');
  el.classList.remove('fire');
  void el.offsetWidth;
  el.classList.add('fire');
}

function onError(ev) {
  flashError(); beep();
  toast(`${ev.agent ?? 'agent'}: ${ev.detail ?? 'tool failed'}`, 'err');
}

// ── Toasts ─────────────────────────────────────────────────────────────

function toast(message, kind = 'info', ttl = 3500) {
  const wrap = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => { el.classList.add('fade'); setTimeout(() => el.remove(), 240); }, ttl);
}

// ── Canvas interactions ────────────────────────────────────────────────

function findAgentAt(x, y) {
  for (const [name] of ROSTER) {
    const pos = layout[name]; if (!pos) continue;
    const w = CELL * pos.scale;
    if (x >= pos.x && x <= pos.x + w && y >= pos.y && y <= pos.y + w) return name;
  }
  return null;
}

function getCanvasCoords(evt) {
  const rect = canvas.getBoundingClientRect();
  const sx = canvas.width / rect.width;
  const sy = canvas.height / rect.height;
  return { x: (evt.clientX - rect.left) * sx, y: (evt.clientY - rect.top) * sy };
}

function initCanvas() {
  canvas.style.cursor = 'default';
  canvas.addEventListener('click', (e) => {
    const { x, y } = getCanvasCoords(e);
    const name = findAgentAt(x, y);
    if (name) selectAgent(name);
  });
  canvas.addEventListener('mousemove', (e) => {
    const { x, y } = getCanvasCoords(e);
    const name = findAgentAt(x, y);
    hoverAgent = name;
    canvas.style.cursor = name ? 'pointer' : 'default';
    showTooltip(e, name);
  });
  canvas.addEventListener('mouseleave', () => {
    hoverAgent = null;
    document.getElementById('canvas-tooltip').hidden = true;
  });
}

function showTooltip(evt, name) {
  const tt = document.getElementById('canvas-tooltip');
  if (!name) { tt.hidden = true; return; }
  const a = currentState.agents?.[name];
  const labelRow = ROSTER.find(([n]) => n === name);
  const label = labelRow?.[1] ?? name;
  const stateLabel = a?.state ?? 'idle';
  const tool = a?.currentTool ? ` · ${a.currentTool}` : '';
  tt.innerHTML = `
    <span class="tt-name">${escape(label)}</span>
    <span class="tt-meta">${escape(stateLabel)}${escape(tool)} · ${a?.stats?.toolCalls ?? 0} calls</span>
  `;
  const rect = canvas.parentElement.getBoundingClientRect();
  tt.style.left = `${evt.clientX - rect.left + 12}px`;
  tt.style.top = `${evt.clientY - rect.top + 12}px`;
  tt.hidden = false;
}

// ── Resize ─────────────────────────────────────────────────────────────

function initResize() {
  const handle = document.getElementById('resize-handle');
  if (!handle) return;
  let dragging = false, startX = 0, startW = 380;
  const apply = (w) => {
    const clamped = Math.max(280, Math.min(720, w));
    document.documentElement.style.setProperty('--sidebar-w', clamped + 'px');
    localStorage.setItem('ctd-sidebar-w', String(clamped));
  };
  const stored = Number(localStorage.getItem('ctd-sidebar-w'));
  if (stored) apply(stored);
  handle.addEventListener('pointerdown', (e) => {
    dragging = true; handle.classList.add('dragging');
    startX = e.clientX;
    startW = document.getElementById('sidebar').getBoundingClientRect().width;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    apply(startW + (startX - e.clientX));
  });
  handle.addEventListener('pointerup', () => {
    dragging = false; handle.classList.remove('dragging');
  });
  handle.addEventListener('keydown', (e) => {
    const cur = Number(localStorage.getItem('ctd-sidebar-w')) || 380;
    if (e.key === 'ArrowLeft') apply(cur + 24);
    else if (e.key === 'ArrowRight') apply(cur - 24);
  });
}

// ── Keyboard shortcuts ─────────────────────────────────────────────────

function initShortcuts() {
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName ?? '').toUpperCase();
    const inField = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable;
    if (e.key === 'Escape') {
      const search = document.getElementById('log-search');
      if (search.value) {
        search.value = ''; filter.text = '';
        document.getElementById('log-search-clear').hidden = true;
        refilterAll();
      } else if (!document.getElementById('help-modal').hidden) {
        document.getElementById('help-modal').hidden = true;
      } else if (selectedAgent) {
        selectedAgent = null; renderAgentTab();
      }
      return;
    }
    if (inField) return;
    if (e.key === '/') { e.preventDefault(); document.getElementById('log-search').focus(); return; }
    if (e.key === '?') { document.getElementById('help-modal').hidden = false; return; }
    if (e.key === 't') { toggleGantt(); return; }
    if (e.key === 'p') { togglePause(); return; }
    if (e.key === 'm') { toggleMute(); return; }
    if (e.key === 'e') { window.location.href = '/export'; return; }
    if (e.key === 'r') { refreshSessions(); toast('Sessions refreshed'); return; }
    if (e.key === '1') { switchTab('activity'); return; }
    if (e.key === '2') { switchTab('agent'); return; }
    if (e.key === '3') { switchTab('stats'); return; }
    if (e.key === '4') { switchTab('sessions'); return; }
  });
}

function togglePause() {
  animPaused = !animPaused;
  document.body.classList.toggle('anim-paused', animPaused);
  document.getElementById('btn-pause').setAttribute('aria-pressed', animPaused ? 'true' : 'false');
  if (!animPaused) requestAnimationFrame(render);
}

function toggleMute() {
  muted = !muted;
  document.getElementById('btn-mute').setAttribute('aria-pressed', muted ? 'true' : 'false');
  toast(muted ? 'Muted' : 'Unmuted');
}

function initActions() {
  document.getElementById('btn-mute').addEventListener('click', toggleMute);
  document.getElementById('btn-pause').addEventListener('click', togglePause);
  document.getElementById('btn-gantt').addEventListener('click', toggleGantt);
  document.getElementById('btn-export').addEventListener('click', () => window.location.href = '/export');
  document.getElementById('btn-help').addEventListener('click', () => document.getElementById('help-modal').hidden = false);
  document.getElementById('btn-help-close').addEventListener('click', () => document.getElementById('help-modal').hidden = true);
  document.getElementById('btn-gantt-close').addEventListener('click', toggleGantt);
  document.getElementById('help-modal').addEventListener('click', (e) => {
    if (e.target.id === 'help-modal') e.target.hidden = true;
  });
  document.getElementById('sessions-refresh').addEventListener('click', refreshSessions);
}

// ── Boot ───────────────────────────────────────────────────────────────

async function boot() {
  try {
    const res = await fetch('/config');
    const cfg = await res.json();
    buildRoster(cfg);
    layout = computeLayout();
  } catch (err) {
    console.error('Failed to load /config:', err);
    setStatus('error');
    return;
  }
  initFilter();
  initTabs();
  initActions();
  initShortcuts();
  initResize();
  initCanvas();
  initReplayBar();
  connect();
  render();
}

boot();
