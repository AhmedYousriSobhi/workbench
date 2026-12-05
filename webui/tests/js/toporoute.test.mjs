import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapOf } from '../../static/js/topomodel.js';
import { cleanPts, edgeRates, flowEdgeId, heat, laneDemand, logicalEdges, packetsFor, planesOf, polyMeasure, polyPointAt, roundPath, wayOf } from '../../static/js/toporoute.js';
import { describeTopology } from '../../static/js/topomodel.js';

// cluster snapshots with the graph webui/graph.py derives for them (scripts/make_topo_fixture.py; tests/test_topo_fixture.py keeps it current)
const FIX = JSON.parse(readFileSync(new URL('./fixtures/topo-clusters.json', import.meta.url)));
const inside = (p, b, m = 0.5) => p[0] > b.x + m && p[0] < b.x + b.w - m && p[1] > b.y + m && p[1] < b.y + b.h - m;
function segHitsBox([a, b], box) {  // an axis-aligned segment through the inside of a box
  const m = 0.5, x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return x1 > box.x + m && x0 < box.x + box.w - m && y1 > box.y + m && y0 < box.y + box.h - m;
}

for (const name of Object.keys(FIX)) for (const orient of ['h', 'v']) for (const style of ['card', 'badge', 'dense']) {
  test(`routes (${name}, ${orient}, ${style}): no line crosses a unit or a zone it does not join, and each ends on the boxes it joins (issue 1055)`, () => {
    const cl = FIX[name], { plan, edges } = mapOf(cl, cl.graph, style, orient);
    const box = id => (id.startsWith('z-') ? plan.zones.find(z => 'z-' + z.id === id) : plan.units.find(u => u.id === id));
    const zoneOf = id => (id.startsWith('z-') ? id : 'z-' + box(id).zone);
    assert.ok(edges.length > 0);
    for (const e of edges) {
      if (!e.pts.length) { assert.equal(orient, 'v'); assert.equal(zoneOf(e.a), zoneOf(e.b)); continue; }  // inside one zone on the phone: listed, not drawn
      const [A, B] = orient === 'v' ? [box(zoneOf(e.a)), box(zoneOf(e.b))] : [box(e.a), box(e.b)];
      const onEdge = (p, b) => !inside(p, b) && p[0] >= b.x - 0.5 && p[0] <= b.x + b.w + 0.5 && p[1] >= b.y - 0.5 && p[1] <= b.y + b.h + 0.5;
      assert.ok(onEdge(e.pts[0], A), `${e.key} starts on ${e.a}`); assert.ok(onEdge(e.pts[e.pts.length - 1], B), `${e.key} ends on ${e.b}`);
      const segs = e.pts.slice(1).map((p, i) => [e.pts[i], p]);
      for (const [p, q] of segs) assert.ok(Math.abs(p[0] - q[0]) < 0.01 || Math.abs(p[1] - q[1]) < 0.01, `${e.key}: orthogonal`);
      for (const u of plan.units) if (u.id !== e.a && u.id !== e.b) for (const s of segs) assert.ok(!segHitsBox(s, u), `${e.key} crosses ${u.id}`);
      const own = new Set([zoneOf(e.a), zoneOf(e.b)]);
      for (const z of plan.zones) if (!own.has('z-' + z.id)) for (const s of segs) assert.ok(!segHitsBox(s, z), `${e.key} crosses zone ${z.id}`);
      assert.ok(e.d.startsWith('M') && Number.isFinite(e.len) && e.lab.every(Number.isFinite));
    }
  });
}

test('two unrelated links never share a stretch of line: each has its own lane, or shares its source comb or its target port (issue 1055)', () => {
  for (const name of Object.keys(FIX)) {
    const cl = FIX[name], { edges } = mapOf(cl, cl.graph, 'badge', 'h');
    const st = e => e.pts.slice(1).map((p, i) => [e.pts[i], p]);
    for (const e of edges) for (const f of edges) {
      if (e === f || e.a === f.a || e.b === f.b) continue;  // a comb from one unit, or links into one box: they meet on purpose
      for (const [a, b] of st(e)) for (const [c, d] of st(f)) {
        const h = Math.abs(a[1] - b[1]) < 0.01 && Math.abs(c[1] - d[1]) < 0.01 && Math.abs(a[1] - c[1]) < 0.5, v = Math.abs(a[0] - b[0]) < 0.01 && Math.abs(c[0] - d[0]) < 0.01 && Math.abs(a[0] - c[0]) < 0.5;
        const ov = h ? Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) - Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) : v ? Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) : 0;
        assert.ok(ov <= 1, `${name}: ${e.key} and ${f.key} overlap by ${ov}`);
      }
    }
  }
});

test('the clients reach the services on one trunk per plane, and the map reads left to right (issue 1055)', () => {
  const cl = FIX.access, { plan, edges } = mapOf(cl, cl.graph, 'badge', 'h');
  const svc = edges.filter(e => e.a === 'c-clients' && e.b.startsWith('s-'));
  const byPlane = {}; for (const e of svc) (byPlane[e.plane] = byPlane[e.plane] || new Set()).add(e.pts[1][1]);
  for (const p in byPlane) assert.equal(byPlane[p].size, 1, `${p}: one bus lane`);
  assert.ok(Object.keys(byPlane).length >= 2);
  const x = id => plan.zones.find(z => z.id === id).x, y = id => plan.zones.find(z => z.id === id).y;
  assert.ok(x('clients') < x('gate') && x('gate') < x('access') && x('access') < x('control') && x('control') < x('cpu') && x('cpu') < x('gpu'));
  assert.equal(y('cpu'), y('gpu'));
  const band = plan.zones.find(z => z.id === 'mgmt'); assert.ok(plan.zones.filter(z => z.col !== 'B').every(z => z.y + z.h <= band.y));
});

test('a link to the Slurm nodes ends at both the CPU and the GPU zone, as one connection (issue 1055)', () => {
  const cl = FIX.slurm, model = describeTopology(cl), l = logicalEdges(cl.graph, model).filter(e => e.to === 'nodes');
  assert.deepEqual(l.map(e => e.b).sort(), ['z-cpu', 'z-gpu']);
  assert.equal(new Set(l.map(e => e.id)).size, 1); assert.equal(new Set(l.map(e => e.key)).size, 2);
  assert.ok(logicalEdges(cl.graph, model).every(e => e.plane !== 'control' || e.kind !== 'inj'));  // the fault injector is not a connection
});

test('lane demand counts each channel once per comb, and the phone layout has one spine (issue 1055)', () => {
  const cl = FIX.access, model = describeTopology(cl), l = logicalEdges(cl.graph, model);
  const h = laneDemand(l, model, 'h'), v = laneDemand(l, model, 'v');
  assert.equal(h.bot, 2);  // management and monitoring trunks
  assert.ok(h.top > 0 && h.g.some(n => n > 0)); assert.equal(h.spine, 0);
  assert.ok(v.spine > 0 && v.top === 0 && v.bot === 0);
});

test('a flow event finds the measured link it travelled, never a declared one (issue 1055)', () => {
  const cl = FIX.access, { edges } = mapOf(cl, cl.graph, 'card');
  assert.equal(flowEdgeId({ from: 'clients', to: 'bmc-farm' }, edges), 'clients>bmc-farm:api');
  assert.equal(flowEdgeId({ from: 'clients', to: 'ssh:login' }, edges), 'clients>login:ssh');
  assert.equal(flowEdgeId({ from: 'clients', to: 'ssh:jump' }, edges), 'clients>jump:ssh');
  assert.equal(flowEdgeId({ from: 'jump', to: 'hop:login3' }, edges), 'jump>login3:jump');
  assert.equal(flowEdgeId({ from: 'clients', to: 'ssh:login2' }, edges), null);  // a Teleport-only node has no direct line
  assert.equal(flowEdgeId({ from: 'injector', to: 'bmc-farm' }, edges), null);
  assert.equal(flowEdgeId({ from: 'state', to: 'nodes' }, edges), null);
  const declared = edges.find(e => !e.measured);
  assert.equal(flowEdgeId({ from: declared.from, to: declared.to }, edges), null);
  const real = FIX.full, m = mapOf(real, real.graph, 'card');
  assert.equal(flowEdgeId({ from: 'clients', to: 'jira-real' }, m.edges), null);  // the real Jira publishes no counter: declared only
});

test('rates sum the last 10 s per link, with errors and the slowest answer; heat has four steps (issue 1055)', () => {
  const cl = FIX.access, { edges } = mapOf(cl, cl.graph, 'card'), now = 100000;
  const r = edgeRates([{ t: now - 1000, from: 'clients', to: 'bmc-farm', n: 4, err: 1, ms: 30 }, { t: now - 2000, from: 'clients', to: 'bmc-farm', n: 3, ms: 900 },
    { t: now - 20000, from: 'clients', to: 'bmc-farm', n: 50 }, { t: now - 500, from: 'jump', to: 'hop:login', n: 2 }, { t: now - 500, from: 'state', to: 'nodes', n: 0 }], edges, now);
  assert.deepEqual(r['clients>bmc-farm:api'], { n: 7, err: 1, ms: 900 });
  assert.equal(r['jump>login:jump'].n, 2); assert.equal(Object.keys(r).length, 2);
  assert.deepEqual([0, 1, 5, 20].map(heat), [0, 1, 2, 3]);
});

test('packets say the protocol and how many, and mark errors with a ✗ (issue 1055)', () => {
  assert.deepEqual(packetsFor({ from: 'clients', to: 'bmc-farm', n: 5, err: 2 }), [{ kind: 'req', text: 'Redfish ×3' }, { kind: 'err', text: '✗ Redfish ×2' }]);
  assert.deepEqual(packetsFor({ from: 'jump', to: 'hop:login', n: 1 }), [{ kind: 'req', text: 'ssh -J' }]);
  assert.deepEqual(packetsFor({ from: 'clients', to: 'mystery', n: 1 }), [{ kind: 'req', text: 'request' }]);
  assert.deepEqual(packetsFor({ from: 'clients', to: 'bmc-farm', n: 0 }), []);
});

test('a selected unit lights its whole way: what leads to it and what it reaches, nothing else (issue 1055)', () => {
  const cl = FIX.access, { plan, edges } = mapOf(cl, cl.graph, 'card');
  const w = wayOf(plan.units.find(u => u.id === 'a-login2'), edges), ids = [...w.keys].map(k => k.split('@')[0]);
  assert.ok(ids.includes('teleport>login2:teleport') && ids.includes('clients>teleport:api') && ids.includes('login2>nodes:jump'));
  assert.ok(!ids.includes('clients>bmc-farm:api') && !ids.includes('clients>login:ssh'));
  const n = wayOf(plan.units.find(u => u.id === 'n-cn001'), edges);  // a node: the links into its zone and what leads to them
  assert.ok([...n.keys].some(k => k.startsWith('login>nodes')) && n.ids.has('c-clients'));
  assert.equal(wayOf(null, edges).keys.size, 0);
});

test('geometry helpers: points along a polyline, rounded corners, clean lines, planes in order', () => {
  const pts = [[0, 0], [10, 0], [10, 10]], cum = polyMeasure(pts);
  assert.deepEqual(cum, [0, 10, 20]); assert.deepEqual(polyPointAt(pts, cum, 15), [10, 5]); assert.deepEqual(polyPointAt(pts, cum, 99), [10, 10]);
  assert.match(roundPath(pts), /^M0 0 L5 0 Q10 0 10 5 L10 10$/); assert.equal(roundPath([[1, 1]]), '');
  assert.deepEqual(cleanPts([[0, 0], [0, 0], [5, 0], [10, 0], [10, 5]]), [[0, 0], [10, 0], [10, 5]]);
  assert.deepEqual(planesOf([{ plane: 'monitoring' }, { plane: 'access' }]), ['access', 'monitoring']);
});

test('counters never overlap: a counter that would sit on another slides along its own line (issue 1055)', async () => {
  const { clashes } = await import('../../static/js/toporoute.js');
  for (const name of Object.keys(FIX)) for (const orient of ['h', 'v']) {
    const cl = FIX[name], { edges } = mapOf(cl, cl.graph, 'badge', orient), labs = edges.filter(e => e.measured && e.lab && e.pts.length).map(e => e.lab);
    let worst = 0;
    for (let i = 0; i < labs.length; i++) for (let j = i + 1; j < labs.length; j++) if (clashes(labs[i], labs[j])) worst++;
    assert.equal(worst, 0, `${name} ${orient}: ${worst} overlapping counter pairs`);
  }
});
