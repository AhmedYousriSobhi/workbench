// The Topology layouts' shared model (issue 1055): what the cluster has, and where the 2D plan puts it. Pure: no DOM, no fetch.
import { BAND, COLUMNS, LANE, laneDemand, logicalEdges, routeEdges } from './toporoute.js';

// Only parts the cluster really has are described (a cluster without Kubernetes, Teleport or the jump host has none of them), and the
// arrangement is computed from what is there, so each architecture gets its own plan and no empty zone.
export const TILE = { w: 104, h: 46, gap: 10, pad: 14, title: 26, zoneGap: 16, maxW: 1040 };
// How a unit is drawn (the visitor picks one): cards say the most, badges say what a unit is at a glance, compact fits a large cluster.
export const STYLES = { card: { w: 104, h: 46 }, badge: { w: 86, h: 84 }, dense: { w: 112, h: 30 } };
export const styleOf = s => (s in STYLES ? s : 'card');

const KINDS = { compute: 'cpu', gpu: 'gpu', 'real-gpu': 'gpu', k8s: 'k8s' };
const MGMT = ['bmc-farm', 'bcm-mock', 'jira-mock', 'jira-real'], MON = ['gpu-exporter', 'dcgm-exporter', 'real-gpu'];
export const SERVICE_NAME = {
  'bmc-farm': 'BMC farm', 'bcm-mock': 'BCM', 'jira-mock': 'Jira (mock)', 'jira-real': 'Jira (real)', 'gpu-exporter': 'GPU exporter',
  'dcgm-exporter': 'DCGM exporter', 'real-gpu': 'Real GPU', teleport: 'Teleport', jump: 'Jump host', controller: 'Controller', 'k8s-api': 'kube-apiserver', objectstore: 'Object store',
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
  const gate = [...('teleport' in sv ? [unit('a-teleport', 'teleport', 'Teleport', sv.teleport ? 'ok' : 'fault')] : []),
    ...('jump' in sv ? [unit('a-jump', 'jump', 'Jump host', sv.jump ? 'ok' : 'fault')] : [])];
  const control = [unit('a-ctld', 'ctld', 'slurmctld', 'controller' in sv ? (sv.controller ? 'ok' : 'fault') : 'unknown'), ...(c.accounting === false ? [] : [unit('a-dbd', 'dbd', 'slurmdbd', 'unknown')])];  // accounting false: the architecture preview without slurmdbd
  const kctl = hasK8s ? [unit('a-kubectl', 'kubectl', 'kubectl', 'unknown'), unit('a-apisrv', 'apisrv', 'kube-apiserver', 'k8s-api' in sv ? (sv['k8s-api'] ? 'ok' : 'fault') : 'unknown')] : [];
  const svc = names => names.filter(k => k in sv).map(k => unit('s-' + k, 'svc', SERVICE_NAME[k] || k, sv[k] ? 'ok' : 'fault'));
  const known = new Set([...MGMT, ...MON, 'teleport', 'jump', 'controller', 'k8s-api']);
  const other = Object.keys(sv).filter(k => !known.has(k));
  return {
    zones: [
      { id: 'clients', title: 'Clients', plane: 'access', items: [unit('c-clients', 'clients', 'Clients', 'unknown', { sub: 'your client' })] },
      { id: 'gate', title: 'Gateways', plane: 'access', items: gate },
      { id: 'access', title: 'Login nodes', plane: 'access', items: logins },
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

// The map reads left to right the way a request travels (issue 1055): Clients, then the way in (Access), then the controllers, then the nodes, with
// the services in a band underneath. Columns and channels are kept free between the zones so the connections run in their own lanes and never
// cross a unit (toporoute.js routes them). `opts.lanes` is how many lanes each channel needs (from laneDemand); `opts.orient` 'v' stacks every zone
// in one column for a phone, with one spine of lanes on the left.
const MAXC = { clients: 1, gate: 1, access: 1, control: 1, kctl: 1, cpu: 3, gpu: 3, k8s: 3, mgmt: 4, mon: 3 };
const NODE_ZONES = new Set(['cpu', 'gpu', 'k8s']), K8S_ZONES = new Set(['kctl', 'k8s']);
const NARROW = 330;  // the content width of the phone layout, in map units

export function layout(model, style = 'card', opts = {}) {
  const { w, h, pad, gap, title, zoneGap } = { ...TILE, ...STYLES[styleOf(style)] };
  const lanes = opts.lanes || {}, v = opts.orient === 'v', fit = Math.max(1, Math.floor((NARROW - 2 * pad + gap) / (w + gap)));
  const size = (z, c) => { const r = Math.ceil(z.items.length / c); return { W: pad * 2 + c * w + (c - 1) * gap, H: title + pad * 2 + r * h + (r - 1) * gap }; };
  const ncols = z => Math.max(1, Math.min(v ? fit : (NODE_ZONES.has(z.id) && z.items.length <= 4 ? 2 : MAXC[z.id] || 3), z.items.length));
  const zones = [], units = [];
  const place = (z, x, y, zw, zh, col, foot = false) => {  // foot: the title goes under the units (the services band, whose links drop in from above)
    const c = ncols(z);
    zones.push({ id: z.id, title: z.title, plane: z.plane, x, y, w: zw, h: zh, count: z.items.length, col, foot });
    z.items.forEach((it, i) => units.push({ ...it, plane: z.plane, zone: z.id, col, x: x + pad + (i % c) * (w + gap), y: y + (foot ? 0 : title) + pad + Math.floor(i / c) * (h + gap), w, h }));
  };
  const by = Object.fromEntries(model.zones.map(z => [z.id, z]));
  if (v) {  // the phone: one column, a spine of lanes on its left
    const spine = lanes.spine ? 14 + lanes.spine * LANE : 6, zw = Math.max(...model.zones.map(z => size(z, ncols(z)).W), 1);
    let y = 0;
    for (const z of model.zones) { const s = size(z, ncols(z)); place(z, spine, y, zw, s.H, 0); y += s.H + zoneGap; }
    return { orient: 'v', w: spine + zw, h: Math.max(y - zoneGap, 1), zones, units, spine: { x: 0, w: spine }, cols: [{ x: spine, w: zw }], gut: [], top: { y: 0, h: 0 }, bot: { y: 0, h: 0 } };
  }
  const cols = COLUMNS.map(ids => ids.filter(id => by[id])).filter(ids => ids.length);
  const gl = lanes.g || [], topH = lanes.top ? 12 + lanes.top * LANE : 0;
  const cw = cols.map(ids => Math.max(...ids.map(id => size(by[id], ncols(by[id])).W)));
  const gw = cols.map((_, i) => 28 + Math.max(0, (gl[i] || 0) - 1) * LANE);
  const cx = []; cols.forEach((_, i) => cx.push(i ? cx[i - 1] + cw[i - 1] + gw[i - 1] : 0));
  const slurmH = Math.max(0, ...cols.map(ids => {
    const nonK = ids.filter(id => id !== 'clients' && !K8S_ZONES.has(id));
    return nonK.length ? nonK.reduce((s, id) => s + size(by[id], ncols(by[id])).H, 0) + (nonK.length - 1) * zoneGap : 0;
  }));
  const k8sY = topH + (slurmH ? slurmH + zoneGap : 0);
  const colY = cols.map(ids => {
    let y = topH;
    const ys = ids.map(id => {
      if (K8S_ZONES.has(id)) y = Math.max(y, k8sY);
      const s = size(by[id], ncols(by[id])), at = y;
      y += s.H + zoneGap;
      return at;
    });
    return { ys, h: ys.length ? y - zoneGap - topH : 0 };
  });
  const bandH = Math.max(0, ...colY.map(c => c.h));
  cols.forEach((ids, i) => {
    const off = ids[0] === 'clients' ? Math.max(0, (bandH - colY[i].h) / 2) : 0;  // the clients sit level with the middle of the map
    ids.forEach((id, j) => { const s = size(by[id], ncols(by[id])); place(by[id], cx[i], colY[i].ys[j] + off, cw[i], s.H, i); });
  });
  const band = BAND.filter(id => by[id]), botY = topH + bandH, botH = band.length ? 24 + (lanes.bot || 0) * LANE : 0;
  let bx = cols.length > 1 ? cx[1] : 0, bh = 0;
  for (const id of band) { const s = size(by[id], ncols(by[id])); place(by[id], bx, botY + botH, s.W, s.H, 'B', true); bx += s.W + zoneGap; bh = Math.max(bh, s.H); }
  const width = Math.max(cols.length ? cx[cols.length - 1] + cw[cols.length - 1] : 1, bx - zoneGap);
  return { orient: 'h', w: Math.max(width, 1), h: Math.max(botY + botH + bh, 1), zones, units, cols: cols.map((ids, i) => ({ x: cx[i], w: cw[i], ids })),
    gut: cols.map((_, i) => ({ x: cx[i] + cw[i], w: gw[i] })), top: { y: 0, h: topH }, bot: { y: botY, h: botH } };
}

// What the cluster is made of, as one string: the 3D scene is built once from it, so it is rebuilt when this changes (nodes added or removed,
// a part built or dropped). Empty while the cluster has no nodes (the stack is down or being rebuilt), which never triggers a rebuild.
export function topoSig(cl) {
  const c = cl || {}, nodes = c.nodes || [];
  if (!nodes.length) return '';
  return [nodes.map(n => `${n.name}:${n.kind}`).sort().join(','), Object.keys(c.services || {}).sort().join(','), (c.logins || []).map(l => `${l.name}:${l.mode}`).join(',')].join('|');
}

// The connections drawn between units (issue 1055), routed in lanes between the zones (toporoute.js). An edge is `measured` only when something
// counts it, every other one is declared wiring.
export function edgesOf(graph, plan) { return routeEdges(logicalEdges(graph, plan), plan); }

// The map in one call: the plan, laid out with room for the lanes its connections need, and the routed connections.
// `memo` (optional, kept by the caller) skips routing again when neither the connections nor the geometry changed (a state change is not a move).
export function mapOf(cl, graph, style, orient = 'h', memo = null) {
  const model = describeTopology(cl), logical = logicalEdges(graph, model);
  const plan = layout(model, style, { orient, lanes: laneDemand(logical, model, orient) });
  const key = memo && orient + '|' + plan.units.map(u => `${u.id}@${u.x},${u.y}`).join(';') + '|' + logical.map(e => `${e.key}:${e.measured}`).join(';');
  if (memo && memo.key === key) return { plan, edges: memo.edges };
  const edges = routeEdges(logical, plan);
  if (memo) { memo.key = key; memo.edges = edges; }
  return { plan, edges };
}

export function planOf(cl, style, orient) { return layout(describeTopology(cl), style, { orient }); }

// Counts of units by state, for the plan's own summary line.
export function tally(units) { const t = { ok: 0, warn: 0, fault: 0, down: 0, unknown: 0 }; for (const u of units) t[u.state] = (t[u.state] || 0) + 1; return t; }
