// Cluster setup, "Review changes" (screen 4, U6) as data. Pure, so `node --test` covers it.
// Honesty rules: only what the page can derive is listed; restarts are limited to the two causes benchctl/stack.py has (the Slurm node list
// changed, accounting added); running jobs are known only from Slurm node states, so a node's jobs are "stop", never a count or ids.

const pad = i => String(i).padStart(3, '0');
export const targetNames = (prefix, count) => Array.from({ length: Math.max(0, count | 0) }, (_, i) => prefix + pad(i + 1));
const by = (nodes, f) => nodes.filter(f).map(n => n.name);
const missing = (a, b) => a.filter(x => !b.includes(x));

// nodes: cluster rows [{name, kind, gpus}]; want: {cpu, gpu, kcpu, kgpu, k8s} (k8s false: every Kubernetes node goes);
// prefixes: {cpu, gpu, kcpu, kgpu}; states: {node: Slurm state} or null when unread; parts*: Sets of part ids; labels: id -> label;
// loginsNow/loginsWant: arrays of names -> {adds, removes, restarts, jobs: {nodes, known}, changed}
export function planDiff({ nodes, want, prefixes, states, partsNow, partsWant, labels = {}, loginsNow = [], loginsWant = [] }) {
  const groups = [
    ['cpu', by(nodes, n => n.kind === 'compute'), want.cpu, true], ['gpu', by(nodes, n => n.kind === 'gpu'), want.gpu, true],
    ['kcpu', by(nodes, n => n.kind === 'k8s' && !n.gpus), want.k8s ? want.kcpu : 0, false], ['kgpu', by(nodes, n => n.kind === 'k8s' && n.gpus > 0), want.k8s ? want.kgpu : 0, false],
  ];
  const adds = [], removes = [], slurmRemoved = []; let slurmChanged = false;
  for (const [g, have, count, slurm] of groups) {
    const target = targetNames(prefixes[g], count), add = missing(target, have), rm = missing(have, target);
    adds.push(...add); removes.push(...rm);
    if (slurm && (add.length || rm.length)) slurmChanged = true;
    if (slurm) slurmRemoved.push(...rm);
  }
  const partName = id => labels[id] || id;
  const pAdd = [...partsWant].filter(p => !partsNow.has(p)), pRm = [...partsNow].filter(p => !partsWant.has(p));
  adds.push(...pAdd.map(partName)); removes.push(...pRm.map(partName));
  const lAdd = missing(loginsWant, loginsNow), lRm = missing(loginsNow, loginsWant);
  adds.push(...lAdd); removes.push(...lRm);
  const restarts = [];
  if (slurmChanged) restarts.push({ what: 'slurmctld', why: 'the node list changed' });
  else if (pAdd.includes('accounting')) restarts.push({ what: 'slurmctld', why: 'accounting was added' });
  if (slurmChanged && pAdd.includes('accounting')) restarts[0].why = 'the node list changed and accounting was added';
  const unitOf = { teleport: 'a-teleport', jump: 'a-jump', k8s: 'a-apisrv', accounting: 'a-dbd', bmc: 's-bmc-farm', bcm: 's-bcm-mock', jira: 's-jira-mock', 'jira-real': 's-jira-real', dcgm: 's-dcgm-exporter', 'real-gpu': 's-real-gpu', objectstore: 's-objectstore' };
  const ids = (nodes, parts, logins) => [...nodes.map(n => 'n-' + n), ...parts.map(p => unitOf[p]).filter(Boolean), ...logins.map(l => 'a-' + l)];
  const nodeAdds = adds.filter(n => !pAdd.map(partName).includes(n) && !lAdd.includes(n)), nodeRms = removes.filter(n => !pRm.map(partName).includes(n) && !lRm.includes(n));
  const addIds = ids(nodeAdds, pAdd, lAdd), removeIds = ids(nodeRms, pRm, lRm);
  const busy = states ? slurmRemoved.filter(n => ['allocated', 'mixed'].includes(states[n])) : [];
  const jobs = { known: !!states || !slurmRemoved.length, nodes: busy, removedSlurm: slurmRemoved };
  return { adds, removes, restarts, jobs, addIds, removeIds, changed: !!(adds.length || removes.length || restarts.length) };
}

// the review as lines of {icon, label, text} for the sheet: words and an icon, never colour alone
export function reviewLines(d) {
  const lines = [];
  if (!d.changed) return [{ kind: 'none', icon: '✓', label: 'No change', text: 'The plan matches what is running.' }];
  if (d.adds.length) lines.push({ kind: 'add', icon: '+', label: 'Adds', text: d.adds.join(', '), ids: d.addIds || [] });  // ids: the preview's units, lit when the line is hovered
  if (d.removes.length) lines.push({ kind: 'remove', icon: '−', label: 'Removes', text: d.removes.join(', '), ids: d.removeIds || [] });
  for (const r of d.restarts) lines.push({ kind: 'restart', icon: '↻', label: 'Restarts', text: `${r.what} (${r.why})`, ids: ['a-ctld'] });
  return lines;
}

// the jobs warning: null when nothing to say; `needsAck` blocks Apply until the box is ticked
export function jobsWarning(d) {
  const j = d.jobs;
  if (!j.removedSlurm.length) return null;
  if (!j.known) return { kind: 'unknown', icon: '▲', needsAck: false, title: 'Running jobs: not read', text: `${j.removedSlurm.join(', ')} will be removed. The page could not read Slurm's node states (the governor or the stack is not answering), so it cannot say whether jobs are running there. Removing a node stops its jobs.` };
  if (!j.nodes.length) return { kind: 'none', icon: '✓', needsAck: false, title: 'No running jobs on the nodes to remove', text: `Slurm reports ${j.removedSlurm.join(', ')} with no jobs.` };
  return { kind: 'stop', icon: '✗', needsAck: true, title: `Jobs will stop on ${j.nodes.length} node${j.nodes.length === 1 ? '' : 's'}`, text: `${j.nodes.join(', ')} ${j.nodes.length === 1 ? 'has' : 'have'} running jobs (Slurm state allocated or mixed). Removing a node kills its jobs.` };
}

// The live preview of the Cluster architecture sheet (issue 1055): the cluster the form describes, as the same kind of snapshot /api/cluster
// returns, so the 2D map's own model draws it (topomodel.js). Parts map to the services they add (benchctl/workbench.py PARTS); the GPU
// exporter farm is always on; accounting is slurmdbd. Nothing here is fetched: names follow the node prefixes the backend reported.
export const PART_SERVICE = { bmc: 'bmc-farm', bcm: 'bcm-mock', jira: 'jira-mock', 'jira-real': 'jira-real', teleport: 'teleport', jump: 'jump', k8s: 'k8s-api', dcgm: 'dcgm-exporter', 'real-gpu': 'real-gpu', objectstore: 'objectstore' };
// want: {cpu, gpu, gpus, kcpu, kgpu, k8s, parts: Set, controller, logins: [mode entries 'auth[:kind]']}; names: optional {cpu: [...], ...} of real node names (the cluster now)
export function previewCluster(want, prefixes, names = null) {
  const list = (g, n) => (names && names[g]) || targetNames(prefixes[g], n), node = (name, kind, gpus = 0) => ({ name, kind, gpus, state: 'unknown' });
  const nodes = [...list('cpu', want.cpu).map(n => node(n, 'compute')), ...list('gpu', want.gpu).map(n => node(n, 'gpu', want.gpus || 8)),
    ...(want.k8s ? [...list('kcpu', want.kcpu).map(n => node(n, 'k8s')), ...list('kgpu', want.kgpu).map(n => node(n, 'k8s', 8))] : [])];
  const services = { 'gpu-exporter': true };
  for (const p of want.parts) if (PART_SERVICE[p] && (p !== 'k8s' || want.k8s)) services[PART_SERVICE[p]] = true;
  if (want.controller) services.controller = true;
  const logins = (want.logins || []).map((m, i) => ({ name: i ? 'login' + (i + 1) : 'login', mode: m.split(':')[0], kind: m.split(':')[1] || 'both' }));
  return { nodes, services, logins, accounting: want.parts.has('accounting') };
}

// What changes, unit by unit: {id: 'new' | 'gone' | 'same'} between two described topologies (topomodel.describeTopology), and the union
// cluster to draw, so a removed unit keeps a place and is shown struck out.
export function previewDiff(nowIds, wantIds) {
  const out = {};
  for (const id of wantIds) out[id] = nowIds.has(id) ? 'same' : 'new';
  for (const id of nowIds) if (!wantIds.has(id)) out[id] = 'gone';
  return out;
}
export function unionCluster(a, b) {
  const byName = (x, y) => [...new Map([...x, ...y].map(n => [n.name, n])).values()];
  return { nodes: byName(a.nodes, b.nodes), services: { ...a.services, ...b.services }, logins: byName(a.logins, b.logins), accounting: a.accounting || b.accounting };
}
