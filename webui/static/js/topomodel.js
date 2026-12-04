// The Topology layouts' shared model (issue 1055): what the cluster has, and where the 2D plan puts it. Pure: no DOM, no fetch.
// Only parts the cluster really has are described (a cluster without Kubernetes, Teleport or the jump host has none of them), and the
// arrangement is computed from what is there, so each architecture gets its own plan and no empty zone.
export const TILE = { w: 104, h: 46, gap: 10, pad: 14, title: 26, zoneGap: 16, maxW: 1040 };
// How a unit is drawn (the visitor picks one): cards say the most, badges say what a unit is at a glance, compact fits a large cluster.
export const STYLES = { card: { w: 104, h: 46 }, badge: { w: 86, h: 84 }, dense: { w: 92, h: 30 } };
export const styleOf = s => (s in STYLES ? s : 'card');

const KINDS = { compute: 'cpu', gpu: 'gpu', 'real-gpu': 'gpu', k8s: 'k8s' };
const MGMT = ['bmc-farm', 'bcm-mock', 'jira-mock', 'jira-real'], MON = ['gpu-exporter', 'dcgm-exporter', 'real-gpu'];
export const SERVICE_NAME = {
  'bmc-farm': 'BMC farm', 'bcm-mock': 'BCM', 'jira-mock': 'Jira (mock)', 'jira-real': 'Jira (real)', 'gpu-exporter': 'GPU exporter',
  'dcgm-exporter': 'DCGM exporter', 'real-gpu': 'Real GPU', teleport: 'Teleport', jump: 'Jump host', controller: 'Controller', 'k8s-api': 'kube-apiserver',
};
export const WHAT = {  // one line on what each kind of unit is, shown when it is selected
  cpu: 'Slurm CPU node', gpu: 'Slurm GPU node', k8s: 'Kubernetes node (KWOK)', login: 'Login node', teleport: 'Teleport proxy: certificate SSH gateway',
  jump: 'Jump host: a bastion in front of the cluster', ctld: 'slurmctld: the Slurm controller', dbd: 'slurmdbd: accounting', kubectl: 'kubectl, run from the login node',
  apisrv: 'kube-apiserver: the Kubernetes API', svc: 'Service', clients: 'Your client: what asks the cluster questions',
};

const stateOfNode = n => (['ok', 'warn', 'fault', 'down', 'unknown'].includes(n.state) ? n.state : 'unknown');
const unit = (id, kind, name, state, extra = {}) => ({ id, kind, name, state, ...extra });

// cl: the page's cluster snapshot ({nodes, services, logins}); anything missing means that part is not there.
export function describeTopology(cl) {
  const c = cl || {}, sv = c.services || {}, nodes = c.nodes || [], by = { cpu: [], gpu: [], k8s: [] };
  for (const n of nodes) (by[KINDS[n.kind] || 'cpu']).push(unit('n-' + n.name, KINDS[n.kind] || 'cpu', n.name, stateOfNode(n),
    { label: n.label || '', temp: n.temp ?? null, load: n.gpu_util ?? null, gpus: n.gpus || 0, node: n.name }));
  const hasK8s = by.k8s.length > 0 || 'k8s-api' in sv;
  const logins = (c.logins && c.logins.length ? c.logins : [{ name: 'login' }]).map(l => unit('a-' + l.name, 'login', l.name, 'up' in l ? (l.up ? 'ok' : 'down') : 'unknown', { sub: l.mode || '' }));
  const access = [...logins, ...('teleport' in sv ? [unit('a-teleport', 'teleport', 'Teleport', sv.teleport ? 'ok' : 'fault')] : []),
    ...('jump' in sv ? [unit('a-jump', 'jump', 'Jump host', sv.jump ? 'ok' : 'fault')] : [])];
  const control = [unit('a-ctld', 'ctld', 'slurmctld', 'controller' in sv ? (sv.controller ? 'ok' : 'fault') : 'unknown'), unit('a-dbd', 'dbd', 'slurmdbd', 'unknown')];
  const kctl = hasK8s ? [unit('a-kubectl', 'kubectl', 'kubectl', 'unknown'), unit('a-apisrv', 'apisrv', 'kube-apiserver', 'k8s-api' in sv ? (sv['k8s-api'] ? 'ok' : 'fault') : 'unknown')] : [];
  const svc = names => names.filter(k => k in sv).map(k => unit('s-' + k, 'svc', SERVICE_NAME[k] || k, sv[k] ? 'ok' : 'fault'));
  const known = new Set([...MGMT, ...MON, 'teleport', 'jump', 'controller', 'k8s-api']);
  const other = Object.keys(sv).filter(k => !known.has(k));
  return {
    zones: [
      { id: 'clients', title: 'Clients', plane: 'access', items: [unit('c-clients', 'clients', 'Clients', 'unknown', { sub: 'your client' })] },
      { id: 'access', title: 'Access', plane: 'access', items: access },
      { id: 'control', title: 'Slurm control', plane: 'control', items: control },
      { id: 'cpu', title: 'CPU nodes', plane: 'data', items: by.cpu },
      { id: 'gpu', title: 'GPU nodes', plane: 'data', items: by.gpu },
      { id: 'kctl', title: 'Kubernetes control', plane: 'k8s', items: kctl },
      { id: 'k8s', title: 'Kubernetes nodes', plane: 'k8s', items: by.k8s },
      { id: 'mgmt', title: 'Management', plane: 'management', items: svc([...MGMT, ...other]) },
      { id: 'mon', title: 'Monitoring', plane: 'monitoring', items: svc(MON) },
    ].filter(z => z.items.length),
    hasK8s,
  };
}

const cols = z => Math.max(1, Math.min(z.id === 'cpu' || z.id === 'k8s' ? 4 : z.id === 'gpu' ? 3 : z.id === 'mgmt' ? 3 : 2, z.items.length));

// Zones flow left to right and wrap at maxW; a row is as tall as its tallest zone. Returns the box and every zone and unit with its position.
export function layout(model, style = 'card') {
  const { w, h, pad, gap, title, zoneGap, maxW } = { ...TILE, ...STYLES[styleOf(style)] };
  const sized = model.zones.map(z => { const c = cols(z), r = Math.ceil(z.items.length / c); return { z, c, W: pad * 2 + c * w + (c - 1) * gap, H: title + pad * 2 + r * h + (r - 1) * gap }; });
  const rows = []; let cur = [], used = 0;
  for (const s of sized) { if (cur.length && used + s.W > maxW) { rows.push(cur); cur = []; used = 0; } cur.push(s); used += s.W + zoneGap; }
  if (cur.length) rows.push(cur);
  const zones = [], units = []; let y = 0, width = 0;
  for (const row of rows) {
    let x = 0; const rh = Math.max(...row.map(s => s.H));
    for (const s of row) {
      zones.push({ id: s.z.id, title: s.z.title, plane: s.z.plane, x, y, w: s.W, h: rh, count: s.z.items.length });
      s.z.items.forEach((it, i) => units.push({ ...it, plane: s.z.plane, zone: s.z.id, x: x + pad + (i % s.c) * (w + gap), y: y + title + pad + Math.floor(i / s.c) * (h + gap), w, h }));
      x += s.W + zoneGap;
    }
    width = Math.max(width, x - zoneGap); y += rh + zoneGap;
  }
  return { w: Math.max(width, 1), h: Math.max(y - zoneGap, 1), zones, units };
}

// What the cluster is made of, as one string: the 3D scene is built once from it, so it is rebuilt when this changes (nodes added or removed,
// a part built or dropped). Empty while the cluster has no nodes (the stack is down or being rebuilt), which never triggers a rebuild.
export function topoSig(cl) {
  const c = cl || {}, nodes = c.nodes || [];
  if (!nodes.length) return '';
  return [nodes.map(n => `${n.name}:${n.kind}`).sort().join(','), Object.keys(c.services || {}).sort().join(','), (c.logins || []).map(l => `${l.name}:${l.mode}`).join(',')].join('|');
}

// The connections drawn between units (issue 1055), from the page's own graph (webui/graph.py): an edge is `measured` only when something counts it,
// every other one is declared wiring. A graph entity is mapped to the unit that stands for it; the node groups map to their zone. Lines run from
// box edge to box edge, so each ends at the tile (or zone) it joins.
const PLANE_C = { access: 'access', management: 'management', telemetry: 'monitoring', tickets: 'management', faults: 'control' };
function unitFor(id, plan) {
  const direct = { clients: 'c-clients', controller: 'a-ctld', 'k8s-api': 'a-apisrv', teleport: 'a-teleport', jump: 'a-jump' }[id];
  const u = plan.units.find(x => x.id === (direct || 'a-' + id) || x.id === 's-' + id);
  if (u) return u;
  const z = plan.zones.find(x => x.id === (id === 'nodes' ? 'cpu' : id === 'k8s-nodes' ? 'k8s' : '')) || (id === 'nodes' ? plan.zones.find(x => x.id === 'gpu') : null);
  return z ? { id: 'z-' + z.id, x: z.x, y: z.y, w: z.w, h: z.h } : null;
}
function onBox(b, tx, ty) {  // where the line from the centre of box b toward (tx, ty) leaves it
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const k = Math.min(dx ? (b.w / 2) / Math.abs(dx) : Infinity, dy ? (b.h / 2) / Math.abs(dy) : Infinity);
  return [cx + dx * k, cy + dy * k];
}
export function edgesOf(graph, plan) {
  const seen = new Set(), out = [];
  for (const e of (graph && graph.edges) || []) {
    const a = unitFor(e.from, plan), b = unitFor(e.to, plan);
    if (!a || !b || a.id === b.id || e.plane === 'faults') continue;
    const key = a.id + '>' + b.id + ':' + e.kind;
    if (seen.has(key)) continue; seen.add(key);
    const [x1, y1] = onBox(a, b.x + b.w / 2, b.y + b.h / 2), [x2, y2] = onBox(b, a.x + a.w / 2, a.y + a.h / 2);
    out.push({ id: e.id, from: e.from, to: e.to, a: a.id, b: b.id, kind: e.kind, plane: PLANE_C[e.plane] || 'control', measured: !!e.measured, x1, y1, x2, y2 });
  }
  return out;
}

export function planOf(cl, style) { return layout(describeTopology(cl), style); }

// Counts of units by state, for the plan's own summary line.
export function tally(units) { const t = { ok: 0, warn: 0, fault: 0, down: 0, unknown: 0 }; for (const u of units) t[u.state] = (t[u.state] || 0) + 1; return t; }
