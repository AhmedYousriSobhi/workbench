import test from 'node:test';
import assert from 'node:assert/strict';
import { describeTopology, layout, planOf, tally } from '../../static/js/topomodel.js';

const node = (name, kind, state = 'ok') => ({ name, kind, state, label: state, temp: 40, gpus: kind === 'gpu' ? 8 : 0 });
const slurm = { nodes: [node('cn001', 'compute'), node('cn002', 'compute'), node('gpu001', 'gpu')], services: { 'bmc-farm': true, 'bcm-mock': true, 'gpu-exporter': true }, logins: [{ name: 'login', mode: 'key', up: true }] };
const ids = cl => planOf(cl).units.map(u => u.id);
const zones = cl => planOf(cl).zones.map(z => z.id);

test('a Slurm-only cluster has no Kubernetes, Teleport or jump host', () => {
  assert.ok(!zones(slurm).includes('k8s') && !zones(slurm).includes('kctl'));
  assert.ok(!ids(slurm).includes('a-teleport') && !ids(slurm).includes('a-jump') && !ids(slurm).includes('a-kubectl'));
  assert.deepEqual(zones(slurm), ['clients', 'access', 'control', 'cpu', 'gpu', 'mgmt', 'mon']);
});
test('Kubernetes appears with its nodes, or with only its API server', () => {
  const withNodes = { ...slurm, nodes: [...slurm.nodes, node('kcn001', 'k8s')] };
  assert.ok(zones(withNodes).includes('k8s') && zones(withNodes).includes('kctl'));
  const apiOnly = { ...slurm, services: { ...slurm.services, 'k8s-api': true } };
  assert.ok(zones(apiOnly).includes('kctl') && !zones(apiOnly).includes('k8s'));
});
test('Teleport, the jump host and several login nodes join the access zone only when built', () => {
  const cl = { ...slurm, services: { ...slurm.services, teleport: true, jump: false }, logins: [{ name: 'login' }, { name: 'login2', mode: 'teleport', up: false }] };
  assert.ok(ids(cl).includes('a-teleport') && ids(cl).includes('a-jump') && ids(cl).includes('a-login2'));
  assert.equal(planOf(cl).units.find(u => u.id === 'a-jump').state, 'fault');
  assert.equal(planOf(cl).units.find(u => u.id === 'a-login2').state, 'down');
});
test('no snapshot is an empty plan that still has a size', () => {
  const p = planOf(null);
  assert.ok(p.w >= 1 && p.h >= 1);
  assert.deepEqual(p.units.map(u => u.kind).sort(), ['clients', 'ctld', 'dbd', 'login']);
});
test('every unit sits inside its zone and no two units overlap', () => {
  const big = { ...slurm, nodes: [...Array.from({ length: 30 }, (_, i) => node('cn' + i, 'compute')), ...Array.from({ length: 12 }, (_, i) => node('k' + i, 'k8s'))],
    services: { ...slurm.services, teleport: true, jump: true, 'k8s-api': true, 'jira-mock': true, 'jira-real': true } };
  const p = planOf(big), z = Object.fromEntries(p.zones.map(x => [x.id, x]));
  for (const u of p.units) { const q = z[u.zone]; assert.ok(u.x >= q.x && u.y >= q.y && u.x + u.w <= q.x + q.w && u.y + u.h <= q.y + q.h, u.id); assert.ok(u.x + u.w <= p.w && u.y + u.h <= p.h, u.id); }
  for (const a of p.units) for (const b of p.units) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} overlaps ${b.id}`);
});
test('the map reads left to right and the phone layout stacks every zone in one narrow column (issue 1055)', () => {
  const big = { ...slurm, nodes: [...slurm.nodes, node('kcn001', 'k8s')], services: { ...slurm.services, teleport: true, jump: true, 'k8s-api': true, 'jira-mock': true } };
  const h = planOf(big), v = planOf(big, 'badge', 'v'), x = id => h.zones.find(z => z.id === id).x, y = id => h.zones.find(z => z.id === id).y;
  assert.ok(x('clients') < x('gate') && x('gate') < x('access') && x('access') < x('control') && x('control') < x('cpu') && x('cpu') < x('gpu'));
  assert.equal(y('cpu'), y('gpu'));  // CPU and GPU sit side-by-side on the Slurm row (matching 3D)
  assert.equal(x('kctl'), x('control')); assert.equal(x('k8s'), x('cpu'));
  assert.equal(y('kctl'), y('k8s')); assert.ok(y('k8s') > y('cpu'));  // Kubernetes control and nodes share one aligned band below Slurm
  const gpuOnly = planOf({ ...slurm, nodes: [node('gpu001', 'gpu')] });
  assert.ok(gpuOnly.zones.find(z => z.id === 'gpu').x > gpuOnly.zones.find(z => z.id === 'control').x);
  assert.equal(new Set(v.zones.map(z => z.x)).size, 1); assert.ok(v.w <= 400, `phone width ${v.w}`);
  for (const p of [h, v]) for (const a of p.units) for (const b of p.units) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id}/${b.id}`);
});
test('layout differs by architecture and states are tallied', () => {
  assert.notDeepEqual(planOf(slurm).zones.map(z => [z.id, z.x, z.y]), planOf({ ...slurm, nodes: [node('kcn001', 'k8s')] }).zones.map(z => [z.id, z.x, z.y]));
  const t = tally(planOf({ ...slurm, nodes: [node('a', 'compute', 'fault'), node('b', 'compute')] }).units);
  assert.equal(t.fault, 1);
});
test('describeTopology keeps the node name for opening it', () => {
  assert.equal(describeTopology(slurm).zones.find(z => z.id === 'cpu').items[0].node, 'cn001');
  assert.equal(layout(describeTopology(slurm)).units.find(u => u.id === 'n-gpu001').gpus, 8);
});

test('the unit style changes the tile size and never overlaps or leaves a zone (issue 1055)', async () => {
  const { STYLES, styleOf } = await import('../../static/js/topomodel.js');
  assert.equal(styleOf('nope'), 'card'); assert.equal(styleOf('badge'), 'badge');
  const big = { ...slurm, nodes: Array.from({ length: 24 }, (_, i) => node('cn' + i, 'compute')) };
  for (const st of Object.keys(STYLES)) {
    const p = planOf(big, st);
    assert.equal(p.units[0].w, STYLES[st].w);
    for (const a of p.units) { assert.ok(a.x + a.w <= p.w && a.y + a.h <= p.h, st + a.id); for (const b of p.units) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${st} ${a.id}/${b.id}`); }
  }
  assert.ok(planOf(big, 'dense').h < planOf(big, 'card').h);
});

test('the topology signature changes with the nodes, parts and login nodes, and is empty without nodes (issue 1055)', async () => {
  const { topoSig } = await import('../../static/js/topomodel.js');
  const a = topoSig(slurm), more = topoSig({ ...slurm, nodes: [...slurm.nodes, node('cn003', 'compute')] });
  assert.notEqual(a, more);
  assert.notEqual(a, topoSig({ ...slurm, services: { ...slurm.services, teleport: true } }));
  assert.notEqual(a, topoSig({ ...slurm, logins: [{ name: 'login', mode: 'both' }] }));
  assert.equal(a, topoSig({ ...slurm, nodes: [...slurm.nodes].reverse() }));  // order does not matter
  assert.equal(topoSig({ nodes: [], services: {} }), ''); assert.equal(topoSig(null), '');
});

test('connections: the graph edges are drawn between the units that stand for their ends, and only for parts that exist (issue 1055)', async () => {
  const { edgesOf } = await import('../../static/js/topomodel.js');
  const cl = { ...slurm, services: { ...slurm.services, teleport: true }, logins: [{ name: 'login', mode: 'both', up: true }] };
  const graph = { edges: [
    { id: 'a', from: 'clients', to: 'bmc-farm', plane: 'management', kind: 'api', measured: true },
    { id: 'b', from: 'clients', to: 'teleport', plane: 'access', kind: 'api', measured: false },
    { id: 'c', from: 'login', to: 'nodes', plane: 'access', kind: 'jump', measured: false },
    { id: 'd', from: 'faults', to: 'bmc-farm', plane: 'faults', kind: 'inj', measured: true },
    { id: 'e', from: 'clients', to: 'k8s-api', plane: 'management', kind: 'api', measured: false },
  ] };
  const p = planOf(cl), es = edgesOf(graph, p);
  assert.deepEqual([...new Set(es.map(e => e.id))].sort(), ['a', 'b', 'c']);  // the fault injector is not a connection, and k8s-api is not in this cluster
  assert.equal(es.find(e => e.id === 'a').measured, true); assert.equal(es.find(e => e.id === 'b').measured, false);
  assert.equal(es.find(e => e.id === 'a').b, 's-bmc-farm'); assert.deepEqual(es.filter(e => e.id === 'c').map(e => e.b).sort(), ['z-cpu', 'z-gpu']);  // the Slurm nodes are both node zones
  for (const e of es) for (const pt of e.pts) assert.ok(pt.every(Number.isFinite));
  assert.deepEqual(edgesOf(null, p), []);
});
