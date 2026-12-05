// The 2D map's connections (issue 1055): which units a graph edge joins, the lane it runs in, and what traffic it carried. Pure: no DOM, no fetch.
// Every connection gets its own lane in the channel between two columns of zones, so lines run side by side like a ribbon cable and never sit on
// top of each other; a link that goes past a column climbs into the channel over the map, a request to a service drops from the bus under it.
// Ports are spread along a box side, and the lane order is the one (of a few tried) with the fewest crossings.
export const LANE = 8;
export const COLUMNS = [['clients'], ['gate'], ['access'], ['control', 'kctl'], ['cpu', 'gpu', 'k8s']];
export const BAND = ['mgmt', 'mon'];
const PLANE_C = { access: 'access', management: 'management', telemetry: 'monitoring', tickets: 'management', faults: 'control' };
const DIRECT = { clients: 'c-clients', controller: 'a-ctld', 'k8s-api': 'a-apisrv', teleport: 'a-teleport', jump: 'a-jump' };

// The columns the horizontal map has for this model: {zone id: column index, or 'B' for the services band}.
export function columnsOf(model) {
  const has = new Set(model.zones.map(z => z.id)), out = {};
  COLUMNS.map(ids => ids.filter(id => has.has(id))).filter(ids => ids.length).forEach((ids, i) => ids.forEach(id => { out[id] = i; }));
  BAND.filter(id => has.has(id)).forEach(id => { out[id] = 'B'; });
  return out;
}

// The boxes a graph entity stands for: a unit, or the zone of a node group. The Slurm node group is both the CPU and the GPU zone.
function endsOf(id, units, zones) {
  if (DIRECT[id] && units.has(DIRECT[id])) return [DIRECT[id]];
  if (units.has('a-' + id)) return ['a-' + id];
  if (units.has('s-' + id)) return ['s-' + id];
  if (id === 'nodes') return ['cpu', 'gpu'].filter(z => zones.has(z)).map(z => 'z-' + z);
  if (id === 'k8s-nodes') return zones.has('k8s') ? ['z-k8s'] : [];
  return [];
}

// The connections of a model (or a plan: anything with zones of items or units) from the page's graph (webui/graph.py). An edge is `measured` only
// when something counts it; the fault injector is not a connection. A link to the Slurm nodes ends at both node zones: one edge, two `key`s.
export function logicalEdges(graph, model) {
  const zones = new Set(model.zones.map(z => z.id)), units = new Set((model.units || model.zones.flatMap(z => z.items || [])).map(u => u.id));
  const seen = new Set(), out = [];
  for (const e of (graph && graph.edges) || []) {
    if (e.plane === 'faults') continue;
    const a = endsOf(e.from, units, zones)[0], bs = endsOf(e.to, units, zones);
    for (const b of bs) {
      const k = a + '>' + b + ':' + e.kind;
      if (!a || a === b || seen.has(k)) continue;
      seen.add(k);
      out.push({ id: e.id, key: bs.length > 1 ? e.id + '@' + b : e.id, from: e.from, to: e.to, a, b, kind: e.kind, plane: PLANE_C[e.plane] || 'control', measured: !!e.measured, group: e.id });
    }
  }
  return out;
}

function classify(ca, cb, v) {
  if (v) return { type: 'spine', chans: ['spine'], sa: 'left', sb: 'left' };
  if (cb === 'B') return ca === 0 ? { type: 'bus0', chans: ['bot'], sa: 'bottom', sb: 'top' } : { type: 'bus', chans: ['g' + ca, 'bot'], sa: 'right', sb: 'top' };
  if (ca === cb) return { type: 'adj', chans: ['g' + ca], sa: 'right', sb: 'right' };  // two units of one column: a bracket in the channel on its right
  if (cb === ca + 1) return { type: 'adj', chans: ['g' + ca], sa: 'right', sb: 'left' };
  return { type: 'skip', chans: ['g' + ca, 'top', 'g' + Math.max(0, cb - 1)], sa: 'right', sb: 'left' };
}

// The lane a link takes in each channel, and the ports it leaves and enters by. Links from one unit in one plane share their lane (a comb: one
// line leaves the box and branches), so the clients' requests to the services are one trunk per plane; links of one kind into one box side share
// the port they enter by (one arrow). On the phone layout a link is its two zones.
function keysOf(e, t, ak, bk, group, v) {
  if (v) return { lane: { spine: group }, sp: group + '|' + ak + '|left', tp: group + '|' + bk + '|left' };
  const lane = {}; for (const c of t.chans) lane[c] = ak + '|' + e.plane + '|' + c;
  return { lane, sp: ak + '|' + t.sa + '|' + e.plane, tp: bk + '|' + t.sb + '|' + e.plane + '|' + e.kind };
}

// How many lanes each channel needs, before anything is placed: {g: [per column], top, bot, spine}.
export function laneDemand(logical, model, orient = 'h') {
  const col = columnsOf(model), zoneOf = {}, v = orient === 'v';
  for (const z of model.zones) for (const it of z.items || []) zoneOf[it.id] = z.id;
  const zid = b => (b.startsWith('z-') ? b.slice(2) : zoneOf[b]), sets = {};
  for (const e of logical) {
    const za = zid(e.a), zb = zid(e.b);
    if (za === undefined || zb === undefined || (v && za === zb)) continue;
    const t = classify(col[za], col[zb], v), k = keysOf(e, t, v ? 'z-' + za : e.a, v ? 'z-' + zb : e.b, 'z-' + za + '>z-' + zb, v);
    for (const c in k.lane) (sets[c] = sets[c] || new Set()).add(k.lane[c]);
  }
  const n = c => (sets[c] ? sets[c].size : 0);
  return { g: [0, 1, 2, 3, 4].map(i => n('g' + i)), top: n('top'), bot: n('bot'), spine: n('spine') };
}

const cen = b => [b.x + b.w / 2, b.y + b.h / 2];
const HEUR = [i => i.ty, i => -i.ty, i => i.sy, i => -i.sy, i => i.sy + i.ty, i => Math.abs(i.ty - i.sy), i => -Math.abs(i.ty - i.sy), i => i.tx, i => -i.tx, i => Math.abs(i.tx - i.sx), i => -Math.abs(i.tx - i.sx)];

function sidePoint(b, side, i, n) {
  const L = side === 'left' || side === 'right' ? b.h : b.w, s = n > 1 ? Math.min(LANE, (L - 14) / (n - 1)) : 0, o = (i - (n - 1) / 2) * s;
  if (side === 'left') return [b.x, b.y + b.h / 2 + o];
  if (side === 'right') return [b.x + b.w, b.y + b.h / 2 + o];
  if (side === 'top') return [b.x + b.w / 2 + o, b.y];
  return [b.x + b.w / 2 + o, b.y + b.h];
}

function laneAt(plan, chan, i, n) {
  if (chan === 'top') return plan.top.h - 8 - i * LANE;
  if (chan === 'bot') return plan.bot.y + 14 + i * LANE;
  if (chan === 'spine') return 7 + i * LANE;
  const g = plan.gut[+chan.slice(1)] || { x: 0, w: 0 };
  return g.x + g.w / 2 + (i - (n - 1) / 2) * LANE;
}

export function cleanPts(pts) {  // drops repeated points and the middle of three in a line
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q[0] - p[0]) < 0.01 && Math.abs(q[1] - p[1]) < 0.01) continue;
    const r = out[out.length - 2];
    if (q && r && ((Math.abs(r[0] - q[0]) < 0.01 && Math.abs(q[0] - p[0]) < 0.01) || (Math.abs(r[1] - q[1]) < 0.01 && Math.abs(q[1] - p[1]) < 0.01))) out.pop();
    out.push(p);
  }
  return out;
}

function buildRoutes(items, plan, portMode, order) {
  const sides = new Map();  // box|side -> Map(port key -> where the path goes from it)
  const toward = (it, end) => {  // what the port order on a side follows
    const side = end ? it.sb : it.sa, vert = side === 'left' || side === 'right';
    if (it.type === 'skip') return end ? -1e6 + it.sy : -1e6 + it.ty;
    if (it.type === 'bus' && !end) return 1e6;
    const o = end ? cen(it.A) : cen(it.B);
    return vert ? o[1] : o[0];
  };
  const boxOf = new Map();
  for (const it of items) for (const end of [0, 1]) {
    const k = (end ? it.bk : it.ak) + '|' + (end ? it.sb : it.sa), pk = end ? it.tp : it.sp;
    boxOf.set(k, end ? it.B : it.A);
    if (!sides.has(k)) sides.set(k, new Map());
    if (!sides.get(k).has(pk)) sides.get(k).set(pk, toward(it, end));
  }
  const pos = new Map();
  for (const [k, m] of sides) {
    const keys = [...m.keys()].sort((a, b) => (m.get(a) - m.get(b)) * (portMode === 'asc' ? 1 : -1) || (a < b ? -1 : 1)), side = k.slice(k.lastIndexOf('|') + 1);
    keys.forEach((pk, i) => pos.set(pk, sidePoint(boxOf.get(k), side, i, keys.length)));
  }
  const lanes = {}, byChan = {};  // chan -> lane key -> index
  for (const it of items) for (const c of it.chans) { const m = byChan[c] || (byChan[c] = new Map()); if (!m.has(it.lane[c])) m.set(it.lane[c], it); }
  for (const c in byChan) {
    const h = HEUR[order[c] || 0], ks = [...byChan[c].entries()].sort((a, b) => h(a[1]) - h(b[1]) || (a[0] < b[0] ? -1 : 1));
    lanes[c] = { n: ks.length, at: new Map(ks.map(([k], i) => [k, i])) };
  }
  const L = (it, c) => laneAt(plan, c, lanes[c].at.get(it.lane[c]), lanes[c].n);
  return items.map(it => {
    const p1 = pos.get(it.sp), p2 = pos.get(it.tp);
    let pts;
    if (it.type === 'bus0') { const by = L(it, 'bot'); pts = [p1, [p1[0], by], [p2[0], by], p2]; }
    else if (it.type === 'bus') { const lx = L(it, it.chans[0]), by = L(it, 'bot'); pts = [p1, [lx, p1[1]], [lx, by], [p2[0], by], p2]; }
    else if (it.type === 'skip') { const x1 = L(it, it.chans[0]), ty = L(it, 'top'), x2 = L(it, it.chans[2]); pts = [p1, [x1, p1[1]], [x1, ty], [x2, ty], [x2, p2[1]], p2]; }
    else { const lx = L(it, it.chans[0]); pts = [p1, [lx, p1[1]], [lx, p2[1]], p2]; }
    return { it, pts: cleanPts(pts) };
  });
}

const segs = pts => pts.slice(1).map((p, i) => [pts[i], p]);
const shares = (a, b) => a.sp === b.sp || a.tp === b.tp || Object.keys(a.lane).some(c => a.lane[c] === b.lane[c]);
// Crossings between routes; a stretch two unrelated routes share counts five (lines on top of each other hide each other). Routes that share a
// lane or a port are meant to run together.
export function crossings(routes) {
  let n = 0;
  const S = routes.map(r => ({ k: r.it || { sp: r.key, tp: r.key, lane: {} }, s: segs(r.pts) }));
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) {
    const same = shares(S[i].k, S[j].k);
    for (const [a, b] of S[i].s) for (const [c, d] of S[j].s) {
      const ah = Math.abs(a[1] - b[1]) < 0.01, ch = Math.abs(c[1] - d[1]) < 0.01;
      if (ah !== ch) {
        const [H1, H2, V1, V2] = ah ? [a, b, c, d] : [c, d, a, b];
        const x = V1[0], y = H1[1];
        if (x > Math.min(H1[0], H2[0]) + 0.5 && x < Math.max(H1[0], H2[0]) - 0.5 && y > Math.min(V1[1], V2[1]) + 0.5 && y < Math.max(V1[1], V2[1]) - 0.5) n++;
      } else if (same) continue;
      else if (ah && Math.abs(a[1] - c[1]) < 0.5) {
        if (Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) - Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) > 1) n += 5;
      } else if (!ah && Math.abs(a[0] - c[0]) < 0.5) {
        if (Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) > 1) n += 5;
      }
    }
  }
  return n;
}

export function roundPath(pts, r = 6) {  // an orthogonal polyline with rounded corners, as an SVG path
  if (pts.length < 2) return '';
  const f = v => Math.round(v * 10) / 10;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1], [x, y] = pts[i], [nx, ny] = pts[i + 1];
    const l1 = Math.hypot(x - px, y - py) || 1, l2 = Math.hypot(nx - x, ny - y) || 1, k = Math.min(r, l1 / 2, l2 / 2);
    d += ` L${f(x - (x - px) / l1 * k)} ${f(y - (y - py) / l1 * k)} Q${f(x)} ${f(y)} ${f(x + (nx - x) / l2 * k)} ${f(y + (ny - y) / l2 * k)}`;
  }
  const z = pts[pts.length - 1];
  return d + ` L${f(z[0])} ${f(z[1])}`;
}

export function polyMeasure(pts) { const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])); return cum; }
export function polyPointAt(pts, cum, dist) {
  const tot = cum[cum.length - 1], d = Math.min(Math.max(dist, 0), tot);
  let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1], k = seg ? (d - cum[i - 1]) / seg : 0, a = pts[i - 1], b = pts[i] || a;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}

// The routes of the connections on a laid-out plan: each logical edge gets `pts` (the polyline), `d` (rounded, for SVG), `lab` (where its counter
// sits: just before its last turn) and `len`. On the phone layout a link ends at the zones it joins, links between the same two zones share
// one route, and a link inside one zone has no route (it is still listed in the unit's panel).
export function routeEdges(logical, plan) {
  const box = new Map(), v = plan.orient === 'v';
  for (const z of plan.zones) box.set('z-' + z.id, z);
  for (const u of plan.units) box.set(u.id, u);
  const items = [], none = [];
  for (const e of logical) {
    let A = box.get(e.a), B = box.get(e.b), ak = e.a, bk = e.b, group = e.group;
    if (!A || !B) continue;
    if (v) {
      ak = 'z-' + (A.zone || A.id); bk = 'z-' + (B.zone || B.id); A = box.get(ak); B = box.get(bk); group = ak + '>' + bk;
      if (ak === bk) { none.push({ ...e, pts: [], d: '', lab: null, len: 0 }); continue; }
    }
    const t = classify(A.col, B.col, v), [sx, sy] = cen(A), [tx, ty] = cen(B);
    items.push({ e, A, B, ak, bk, group, sx, sy, tx, ty, ...t, ...keysOf(e, t, ak, bk, group, v) });
  }
  const chans = [...new Set(items.flatMap(it => it.chans))];
  let best = null;
  for (const mode of ['asc', 'desc']) {
    const order = {};
    let cur = buildRoutes(items, plan, mode, order), score = crossings(cur);
    for (let pass = 0; pass < 2; pass++) for (const c of chans) {
      for (let h = 0; h < HEUR.length; h++) {
        if ((order[c] || 0) === h) continue;
        const o = { ...order, [c]: h }, r = buildRoutes(items, plan, mode, o), s = crossings(r);
        if (s < score) { score = s; cur = r; order[c] = h; }
      }
    }
    if (!best || score < best.score) best = { score, routes: cur };
  }
  const placed = [];  // the counters already put down: a later one slides back along its own line until it stands clear of them
  const out = (best ? best.routes : []).map(({ it, pts }) => {
    const cum = polyMeasure(pts), n = pts.length;  // the counter sits just before the link's last turn, where it is its own (a trunk branches there)
    const at = d => polyPointAt(pts, cum, Math.max(0, Math.min(cum[n - 1], d)));
    const base = n < 3 ? cum[n - 1] / 2 : cum[n - 2] - Math.min(24, (cum[n - 2] - cum[n - 3]) / 2);
    let lab = at(base);
    for (let k = 0; k < 24 && placed.some(p => clashes(p, lab)); k++) lab = at(base - (k % 2 ? -1 : 1) * Math.ceil((k + 1) / 2) * LAB.step);
    if (placed.some(p => clashes(p, lab))) lab = at(base);
    placed.push(lab);
    return { ...it.e, pts, d: roundPath(pts), lab, len: cum[cum.length - 1] };
  });
  return [...out, ...none];
}

// The room a counter pill takes (about 34 x 18) and how far it moves per try; two counters closer than that overlap.
export const LAB = { w: 36, h: 20, step: 22 };
export const clashes = (a, b) => Math.abs(a[0] - b[0]) < LAB.w && Math.abs(a[1] - b[1]) < LAB.h;

// ---- traffic ----
// The words on a packet: the protocol the part speaks. Unknown parts say "request", never a guess.
export const PROTO = { 'bmc-farm': 'Redfish', 'bcm-mock': 'CMDaemon', 'gpu-exporter': 'metrics', 'dcgm-exporter': 'DCGM', 'real-gpu': 'DCGM', 'jira-mock': 'REST', 'jira-real': 'REST', 'k8s-api': 'kubectl', teleport: 'tsh' };

// The connection one /api/flow event travelled, or null: the counters say `ssh:NAME` for a key login on NAME (the jump host too), `hop:NAME` for the
// jump host's hop to NAME, and a service's name for requests to it. Only a measured connection can carry traffic: a declared one is never lit.
export function flowEdgeId(ev, edges) {
  const to = String((ev && ev.to) || ''), from = ev && ev.from;
  let a, b;
  if (from === 'clients' && to.startsWith('ssh:')) [a, b] = ['clients', to.slice(4)];
  else if (from === 'jump' && to.startsWith('hop:')) [a, b] = ['jump', to.slice(4)];
  else if (from === 'clients' && to && !to.includes(':')) [a, b] = ['clients', to];
  else return null;
  const e = (edges || []).find(x => x.from === a && x.to === b && x.measured);
  return e ? e.id : null;
}

// What each connection carried in the last `win` ms of the page's memory (S.trHist): {edge id: {n, err, ms}} (ms: the slowest answer seen).
export function edgeRates(hist, edges, now, win = 10000) {
  const out = {}, cut = now - win;
  for (const h of hist || []) {
    if (!(h.t > cut)) continue;
    const id = flowEdgeId(h, edges);
    if (!id) continue;
    const r = out[id] || (out[id] = { n: 0, err: 0, ms: 0 });
    r.n += h.n || 0; r.err += h.err || 0; if (h.ms) r.ms = Math.max(r.ms, h.ms);
  }
  return out;
}
export const heat = n => (n >= 20 ? 3 : n >= 5 ? 2 : n >= 1 ? 1 : 0);

// The packets one event sends: [{kind: 'req' | 'err', text}], words and a mark, never colour alone.
export function packetsFor(ev) {
  const to = String(ev.to || ''), n = Math.max(ev.n | 0, 0), err = Math.min(Math.max(ev.err | 0, 0), n), ok = n - err;
  const proto = to.startsWith('hop:') ? 'ssh -J' : to.startsWith('ssh:') ? 'ssh' : PROTO[to] || 'request', x = k => (k > 1 ? ' ×' + k : ''), out = [];
  if (ok) out.push({ kind: 'req', text: proto + x(ok) });
  if (err) out.push({ kind: 'err', text: '✗ ' + proto + x(err) });
  return out;
}

// What a selected unit depends on and what it reaches: every link on a way from the clients to it, and every link from it onwards.
// unit: the selected unit ({id, zone}); returns {keys: Set of edge keys, ids: Set of unit and zone ids on the way}.
export function wayOf(unit, edges) {
  const keys = new Set(), ids = new Set();
  if (!unit) return { keys, ids };
  const start = [unit.id, ...(unit.zone ? ['z-' + unit.zone] : [])];
  start.forEach(i => ids.add(i));
  for (const dir of ['up', 'down']) {
    const seen = new Set(start), todo = [...start];
    while (todo.length) {
      const at = todo.pop();
      for (const e of edges) {
        const [here, next] = dir === 'up' ? [e.b, e.a] : [e.a, e.b];
        if (here !== at) continue;
        keys.add(e.key); ids.add(next);
        if (!seen.has(next)) { seen.add(next); todo.push(next); }
      }
    }
  }
  return { keys, ids };
}

// The planes the connections use, in a fixed order, for the filter chips.
export const PLANE_ORDER = ['access', 'control', 'management', 'monitoring'];
export const planesOf = edges => PLANE_ORDER.filter(p => (edges || []).some(e => e.plane === p));
