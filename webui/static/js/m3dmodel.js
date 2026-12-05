// The 3D topology (issue 1052): the pure choices, no DOM. The Topology tab opens on 3D when the browser can draw it and the
// visitor has not picked another view; without WebGL it stays on the Circuit and says so once (W-10).
export const M3D_NOTE = 'The 3D view needs WebGL, which this browser does not offer. Showing the 2D map.';

export function canDraw3d(doc = document) {  // WebGL 2 is what the vendored three.js (r160) needs; asking for the context is the reliable test
  try { return !!doc.createElement('canvas').getContext('webgl2'); } catch (e) { return false; }
}

// The choice in force: only a remembered 'on' or 'off' counts.
export function prefOf(stored) { return stored === 'on' || stored === 'off' || stored === '2d' ? stored : null; }

// The view in force (issue 1055): '3d', '2d' (the flat map: the choice of a visitor who finds 3D hard to run or control, and what WebGL-less browsers get) or 'list'.
export function viewOf(webgl, pref) { return pref === 'off' ? 'list' : pref === '2d' || !webgl ? '2d' : '3d'; }

// pref: the remembered choice ('on', 'off', '2d' or null). 3D is the default; an explicit 'off' keeps the list.
export function want3d(webgl, pref) { return !!webgl && pref !== 'off'; }

// Whether the scene should be mounted: only while 3D is the view and the Topology tab shows, so the browser keeps one WebGL context at most and
// gives it back when the tab is left. A hidden page (another app or browser tab in front) keeps it: the browser stops its frames and the scene
// stops its timers, and coming back costs nothing, where tearing it down made the model rebuild (issue 1055).
export function frameWanted(on, tab) { return !!on && tab === 'nodes'; }

// The page's left navigation: an icon rail while the 3D Topology view needs the width, open elsewhere; a pinned choice ('rail' or 'open') wins.
export function navMode(pref, tab, on3d)  /* on3d: a map (3D or 2D) is the view */ { return pref === 'rail' || pref === 'open' ? pref : (tab === 'nodes' && on3d ? 'rail' : 'open'); }

// The 2D map and the 3D scene name their parts differently (issue 1055, 1066): the map's unit ids (topomodel.js) and the scene's object ids
// (model3d/app.js). The selection is kept in the map's ids (S.v2dSel) and translated 1:1 (including multi-login nodes), so switching layouts keeps the same part chosen.
const TO3D = { 'a-ctld': 'ctld', 'a-dbd': 'dbd', 'a-teleport': 'teleport', 'a-jump': 'jump', 'a-kubectl': 'kubectl', 'a-apisrv': 'apisrv',
  's-bmc-farm': 's-bmc', 's-bcm-mock': 's-bcm', 's-jira-mock': 's-jira', 's-jira-real': 's-jirareal',
  's-gpu-exporter': 's-gpuexp', 's-dcgm-exporter': 's-dcgm', 's-real-gpu': 's-realgpu' };
export function to3d(id) { if (!id) return null; if (id.startsWith('n-')) return id; if (/^a-login\d*$/.test(id)) return id.slice(2); return TO3D[id] || null; }
export function from3d(id) { if (!id) return null; if (id.startsWith('n-')) return id; if (/^login\d*$/.test(id)) return 'a-' + id; return Object.keys(TO3D).find(k => TO3D[k] === id) || null; }

// The scene's cable for a graph edge, where it draws one (webui/graph.py ids). Its own Slurm and Kubernetes control wiring and Prometheus's
// scrape have no graph edge: they are declared, never traffic.
const CABLE = { 'clients>teleport:api': 'c-tp', 'clients>jump:ssh': 'c-jump',
  'clients>bmc-farm:api': 'c-bmc', 'clients>bcm-mock:api': 'c-bcm', 'clients>jira-mock:api': 'c-jira', 'clients>jira-real:api': 'c-jirareal',
  'clients>gpu-exporter:api': 'c-gpuexp', 'clients>dcgm-exporter:api': 'c-dcgm', 'clients>real-gpu:api': 'c-realgpu' };
export function cableOf(id) {
  if (CABLE[id]) return CABLE[id];
  const s = /^clients>(login\d*):ssh$/.exec(id || '');
  if (s) return 'c-' + s[1];
  const t = /^teleport>(login\d*):teleport$/.exec(id || '');
  return t ? 'tp-' + t[1] : null;
}
// The cables whose twin edge is measured in this cluster's graph: the scene draws those with a lit core, every other one dashed and dim.
export function measuredCables(graph) {
  const s = new Set();
  for (const e of ((graph && graph.edges) || [])) { const c = e.measured && cableOf(e.id); if (c) s.add(c); }
  return s;
}
// The scene's cables already pulse from its own /api/traffic poll for these: the page's flow feed must not pulse them twice.
export const SCENE_TRAFFIC = new Set(['c-bmc', 'c-bcm', 'c-jira']);
// The map's planes in the scene's words.
export const PLANE3D = { access: 'access', management: 'mgmt', monitoring: 'mon', control: 'control' };

// Coordinated 2D <-> 3D transition constants and planning (issue 1058, no DOM).
// At yaw=0, pitch=80 deg, the 3D scene's -X->+X (clients->nodes) and -Z->+Z (Slurm->K8s/services) align with the 2D map.
export const TOP_VIEW = Object.freeze({ yaw: 0, pitchDeg: 80 });
export const ISO_VIEW = Object.freeze({ yaw: Math.PI / 4, pitchDeg: 30 });

export function transitionPlan(from, to, reduced = false) {
  if (reduced || from === to) return 'cut';
  if (from === '2d' && to === '3d') return 'morph-in';
  if (from === '3d' && to === '2d') return 'morph-out';
  if (from === 'list' && to === '2d') return 'fade-in';
  return 'cut';
}

export function exitTimeoutMs(durMs) {
  return Math.max(0, Number(durMs) || 0) + 120;
}

// 3D viewport room, dynamic homeBox framing, and outer-page theme continuity.
export function pagePolarity(themeAttr, prefersDark = false) {
  if (themeAttr === 'light') return 'light';
  if (themeAttr === 'dark' || themeAttr === 'midnight' || themeAttr === 'dim') return 'dark';
  return prefersDark ? 'dark' : 'light';
}

export function default3dTheme(stored, polarity) {
  if (stored === 'studio' || stored === 'toon' || stored === 'term') return stored;
  return polarity === 'dark' ? 'studio' : 'toon';
}

export function dockCollapsed(stored, native) {
  if (stored === '1') return true;
  if (stored === '0') return false;
  return !!native;
}

export function computeHomeBox(boxes, pad = { x: 1.0, z: 1.3, maxY: 2.4, minSpanX: 12, minSpanZ: 10 }) {
  if (!Array.isArray(boxes) || !boxes.length) return { min: [-20, 0, -12], max: [14, 2.4, 12] };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const b of boxes) {
    if (!b) continue;
    if (Number.isFinite(b.minX) && b.minX < minX) minX = b.minX;
    if (Number.isFinite(b.maxX) && b.maxX > maxX) maxX = b.maxX;
    if (Number.isFinite(b.minZ) && b.minZ < minZ) minZ = b.minZ;
    if (Number.isFinite(b.maxZ) && b.maxZ > maxZ) maxZ = b.maxZ;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    return { min: [-20, 0, -12], max: [14, 2.4, 12] };
  }
  const px = pad?.x ?? 1.0, pz = pad?.z ?? 1.3, maxY = pad?.maxY ?? 2.4;
  const msx = pad?.minSpanX ?? 12, msz = pad?.minSpanZ ?? 10;
  minX -= px; maxX += px; minZ -= pz; maxZ += pz;
  if (maxX - minX < msx) { const cx = (minX + maxX) / 2; minX = cx - msx / 2; maxX = cx + msx / 2; }
  if (maxZ - minZ < msz) { const cz = (minZ + maxZ) / 2; minZ = cz - msz / 2; maxZ = cz + msz / 2; }
  return { min: [minX, 0, minZ], max: [maxX, maxY, maxZ] };
}

// 1:1 entity parity between 2D and 3D (issue 1066): built services only in live mode, and coordinates for multiple login nodes.
export function serviceFilter(allSvcs, liveData) {
  if (!liveData) return allSvcs.filter(s => !s.liveOnly);
  const sv = liveData.services || {}, hasMon = Array.isArray(liveData.alerts);
  return allSvcs.filter(s => (s.svk && s.svk in sv) || (s.monStack && hasMon));
}

export function loginPositions(count) {
  const n = Math.max(1, Number(count) || 1), out = [{ x: -10.6, z: -7, scale: 1 }];
  if (n === 1) return out;
  if (n <= 4) {
    const zs = [-7, -4.2, -1.4];
    for (let i = 1; i < n; i++) out.push({ x: -7.2, z: zs[i - 1], scale: 1 });
    return out;
  }
  const cols = [-8.1, -6.1], zs = [-8.2, -5.8, -3.4, -1.0];
  for (let i = 1; i < n && out.length < 8; i++) {
    const k = i - 1;
    out.push({ x: cols[Math.floor(k / 4)], z: zs[k % 4], scale: 0.72 });
  }
  return out;
}

// 3D traffic layout and signal helpers (#1076): island-separated services row, zero-crossing front-apron plane trunks,
// elevated overhead traffic arcs, and distance-aware pulse / wire LOD scaling.
export function serviceLayout(sv, step = 3.6, islandGap = 1.8) {
  if (!Array.isArray(sv) || !sv.length) return { xs: [], runs: [] };
  const raw = [], runs = [];
  let x = 0;
  sv.forEach((s, i) => {
    const last = runs[runs.length - 1];
    if (i > 0) x += step + (last && last.pl !== s.pl ? islandGap : 0);
    raw.push(x);
    if (last && last.pl === s.pl) last.end = i;
    else runs.push({ pl: s.pl, start: i, end: i });
  });
  const mid = (raw[0] + raw[raw.length - 1]) / 2;
  return { xs: raw.map(v => +(v - mid).toFixed(4)), runs };
}

export function serviceTrunks(runs, xs, dz) {
  const trunks = [], taps = [];
  if (!Array.isArray(runs) || !runs.length) return { trunks, taps };
  const n = runs.length;
  runs.forEach((run, idx) => {
    const xLane = n === 1 ? -16.2 : -16.6 + (n - 1 - idx) * 0.9;
    const zLane = +(12.15 + dz + idx * 0.8).toFixed(4);
    const zJoin = +(11.15 + dz).toFixed(4);
    const pts = [[xLane, 4.95], [xLane, zLane], [xs[run.end], zLane]];
    const junctions = [];
    for (let i = run.start; i <= run.end; i++) {
      const sx = xs[i];
      junctions.push([sx, zLane]);
      taps[i] = {
        runIdx: idx,
        pl: run.pl,
        pts: [[xLane, 4.95], [xLane, zLane], [sx, zLane], [sx, zJoin]],
        tapPts: [[sx, zLane], [sx, zJoin]],
        junction: [sx, zLane],
      };
    }
    trunks.push({ pl: run.pl, start: run.start, end: run.end, xLane, zLane, pts, junctions });
  });
  return { trunks, taps };
}

export function pulseArcPoints(start, end, lift) {
  const pt = p => (Array.isArray(p) ? p : [p.x, p.y, p.z]);
  const [sx, sy, sz] = pt(start), [ex, ey, ez] = pt(end);
  const span = Math.hypot(ex - sx, ez - sz);
  const arcLift = Number.isFinite(lift) ? lift : Math.min(3.8, Math.max(2.0, 1.7 + span * 0.08));
  return [[sx, sy, sz], [(sx + ex) / 2, Math.max(sy, ey) + arcLift, (sz + ez) / 2], [ex, ey, ez]];
}

export function pulseScaleForDist(dist, homeDist) {
  if (!Number.isFinite(dist) || !Number.isFinite(homeDist) || homeDist <= 0) return 1;
  const v = 0.95 + Math.max(0, dist / homeDist - 0.7) * 0.95;
  return Math.min(2.3, Math.max(0.85, +v.toFixed(4)));
}

export function wireLodScale(decl, dist, homeDist) {
  if (!decl || !Number.isFinite(dist) || !Number.isFinite(homeDist) || homeDist <= 0) return 1;
  return dist > homeDist * 1.35 ? 0.5 : 1;
}
