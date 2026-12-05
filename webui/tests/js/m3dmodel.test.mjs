import test from 'node:test';
import assert from 'node:assert/strict';
import { canDraw3d, frameWanted, want3d } from '../../static/js/m3dmodel.js';

test('3D is the default when WebGL works, and an explicit off keeps the Circuit', () => {
  assert.equal(want3d(true, null), true);
  assert.equal(want3d(true, 'on'), true);
  assert.equal(want3d(true, 'off'), false);
});
test('without WebGL the view never turns on, whatever was remembered', () => {
  for (const pref of [null, 'on', 'off']) assert.equal(want3d(false, pref), false);
});
test('the scene is mounted only while 3D is the view and the Topology tab shows; a hidden page keeps it (no rebuild on return)', () => {
  assert.equal(frameWanted(true, 'nodes'), true);
  assert.equal(frameWanted(false, 'nodes'), false);
  assert.equal(frameWanted(true, 'traffic'), false);
  assert.equal(frameWanted(true, 'nodes', true), true);
});
test('canDraw3d is false when the context is refused or the call throws', () => {
  const doc = got => ({ createElement: () => ({ getContext: () => got }) });
  assert.equal(canDraw3d(doc({})), true);
  assert.equal(canDraw3d(doc(null)), false);
  assert.equal(canDraw3d({ createElement: () => { throw new Error('x'); } }), false);
});

test('only a remembered on or off counts as a choice', async () => {
  const { prefOf } = await import('../../static/js/m3dmodel.js');
  assert.equal(prefOf(null), null);
  assert.equal(prefOf('junk'), null);
  assert.equal(prefOf('on'), 'on');
  assert.equal(prefOf('off'), 'off');
});

test('the navigation is an icon rail only while the 3D Topology view shows, and a pinned choice wins', async () => {
  const { navMode } = await import('../../static/js/m3dmodel.js');
  assert.equal(navMode(null, 'nodes', true), 'rail');
  assert.equal(navMode(null, 'nodes', false), 'open');
  assert.equal(navMode(null, 'home', true), 'open');
  assert.equal(navMode('open', 'nodes', true), 'open');
  assert.equal(navMode('rail', 'home', false), 'rail');
  assert.equal(navMode('junk', 'nodes', true), 'rail');
});

test('the view in force: 3D by default, the 2D map without WebGL or by choice, the list when chosen (issue 1055)', async () => {
  const { viewOf, prefOf } = await import('../../static/js/m3dmodel.js');
  assert.equal(viewOf(true, null), '3d'); assert.equal(viewOf(true, 'on'), '3d');
  assert.equal(viewOf(true, '2d'), '2d'); assert.equal(viewOf(true, 'off'), 'list');
  for (const pref of [null, 'on', '2d']) assert.equal(viewOf(false, pref), '2d');  // no WebGL: the flat map, not the list
  assert.equal(viewOf(false, 'off'), 'list');
  assert.equal(prefOf('2d'), '2d');
});

test('the 2D map and the 3D scene translate a selected part both ways; parts without a twin are null (issues 1055, 1066)', async () => {
  const { to3d, from3d } = await import('../../static/js/m3dmodel.js');
  for (const [a, b] of [
    ['n-cn001', 'n-cn001'], ['a-login', 'login'], ['a-login2', 'login2'], ['a-login3', 'login3'],
    ['a-ctld', 'ctld'], ['a-teleport', 'teleport'], ['a-apisrv', 'apisrv'],
    ['s-bmc-farm', 's-bmc'], ['s-gpu-exporter', 's-gpuexp'], ['s-jira-real', 's-jirareal'],
    ['s-dcgm-exporter', 's-dcgm'], ['s-real-gpu', 's-realgpu'],
  ]) {
    assert.equal(to3d(a), b); assert.equal(from3d(b), a);
  }
  assert.equal(to3d('c-clients'), null); assert.equal(to3d(null), null); assert.equal(from3d('pool-cpu'), null); assert.equal(from3d('s-prom'), null);
});

test('a 3D cable is measured only when its graph edge is; dynamic login and optional service cables map 1:1 (issues 1055, 1066)', async () => {
  const { cableOf, measuredCables, SCENE_TRAFFIC } = await import('../../static/js/m3dmodel.js');
  const graph = { edges: [
    { id: 'clients>login:ssh', measured: true }, { id: 'clients>login3:ssh', measured: true },
    { id: 'teleport>login2:teleport', measured: false }, { id: 'clients>jira-real:api', measured: false },
    { id: 'clients>bmc-farm:api', measured: true }, { id: 'clients>dcgm-exporter:api', measured: true },
  ] };
  assert.deepEqual([...measuredCables(graph)].sort(), ['c-bmc', 'c-dcgm', 'c-login', 'c-login3']);
  assert.equal(cableOf('teleport>login:teleport'), 'tp-login');
  assert.equal(cableOf('teleport>login2:teleport'), 'tp-login2');
  assert.equal(cableOf('clients>login3:ssh'), 'c-login3');
  assert.equal(cableOf('clients>real-gpu:api'), 'c-realgpu');
  assert.equal(cableOf('login>nodes:jump'), null);
  assert.ok(SCENE_TRAFFIC.has('c-bmc') && !SCENE_TRAFFIC.has('c-login'));
  assert.equal(measuredCables(null).size, 0);
});

test('coordinated 2D <-> 3D transition plans and timeouts (issue 1058)', async () => {
  const { TOP_VIEW, ISO_VIEW, transitionPlan, exitTimeoutMs } = await import('../../static/js/m3dmodel.js');
  assert.equal(TOP_VIEW.yaw, 0);
  assert.ok(TOP_VIEW.pitchDeg > 0 && TOP_VIEW.pitchDeg <= 82);
  assert.ok(ISO_VIEW.yaw > 0 && ISO_VIEW.pitchDeg < TOP_VIEW.pitchDeg);
  assert.equal(transitionPlan('2d', '3d', false), 'morph-in');
  assert.equal(transitionPlan('3d', '2d', false), 'morph-out');
  assert.equal(transitionPlan('list', '2d', false), 'fade-in');
  assert.equal(transitionPlan('list', '3d', false), 'cut');
  assert.equal(transitionPlan('3d', 'list', false), 'cut');
  assert.equal(transitionPlan('2d', 'list', false), 'cut');
  for (const from of ['2d', '3d', 'list']) {
    assert.equal(transitionPlan(from, from, false), 'cut');
    for (const to of ['2d', '3d', 'list']) {
      assert.equal(transitionPlan(from, to, true), 'cut');
    }
  }
  assert.equal(exitTimeoutMs(260), 380);
  assert.equal(exitTimeoutMs(0), 120);
});

test('3D theme polarity, default look, dock collapse, and dynamic homeBox (issue 1064)', async () => {
  const { pagePolarity, default3dTheme, dockCollapsed, computeHomeBox } = await import('../../static/js/m3dmodel.js');
  assert.equal(pagePolarity('light', true), 'light');
  assert.equal(pagePolarity('midnight', false), 'dark');
  assert.equal(pagePolarity('dark', false), 'dark');
  assert.equal(pagePolarity('dim', false), 'dark');
  assert.equal(pagePolarity('auto', true), 'dark');
  assert.equal(pagePolarity('auto', false), 'light');
  assert.equal(pagePolarity(undefined, false), 'light');

  assert.equal(default3dTheme(null, 'dark'), 'studio');
  assert.equal(default3dTheme(null, 'light'), 'toon');
  assert.equal(default3dTheme('term', 'light'), 'term');
  assert.equal(default3dTheme('toon', 'dark'), 'toon');
  assert.equal(default3dTheme('bogus', 'dark'), 'studio');

  assert.equal(dockCollapsed(null, true), true);
  assert.equal(dockCollapsed(null, false), false);
  assert.equal(dockCollapsed('0', true), false);
  assert.equal(dockCollapsed('1', false), true);

  assert.deepEqual(computeHomeBox([]), { min: [-20, 0, -12], max: [14, 2.4, 12] });
  const tiny = computeHomeBox([{ minX: -2, maxX: 2, minZ: -1, maxZ: 1 }]);
  assert.equal(tiny.max[0] - tiny.min[0], 12);
  assert.equal(tiny.max[2] - tiny.min[2], 10);

  const slurmOnly = computeHomeBox([
    { minX: -19, maxX: -15, minZ: -8, maxZ: 5 },
    { minX: 2, maxX: 5.5, minZ: -8.3, maxZ: -5.7 },
    { minX: -13.8, maxX: 13.8, minZ: 6.2, maxZ: 7.8 },
  ]);
  const full = computeHomeBox([
    { minX: -19, maxX: -15, minZ: -8, maxZ: 5 },
    { minX: 2, maxX: 10.3, minZ: -8.3, maxZ: -5.7 },
    { minX: -13.8, maxX: 13.8, minZ: 9.2, maxZ: 10.8 },
  ]);
  assert.ok((slurmOnly.max[2] - slurmOnly.min[2]) < (full.max[2] - full.min[2]));
  assert.ok(slurmOnly.max[2] < 12);
});

test('serviceFilter and loginPositions keep 1:1 entity parity with 2D (issue 1066)', async () => {
  const { serviceFilter, loginPositions } = await import('../../static/js/m3dmodel.js');
  const all = [
    { id: 'slurmrestd' },
    { id: 'bmc', svk: 'bmc-farm' },
    { id: 'jirareal', svk: 'jira-real', liveOnly: 1 },
    { id: 'dcgm', svk: 'dcgm-exporter', liveOnly: 1 },
    { id: 'prom', monStack: 1 },
  ];
  assert.deepEqual(serviceFilter(all, null).map(s => s.id), ['slurmrestd', 'bmc', 'prom']);
  assert.deepEqual(serviceFilter(all, { services: { 'bmc-farm': true } }).map(s => s.id), ['bmc']);
  assert.deepEqual(serviceFilter(all, { services: { 'bmc-farm': true, 'jira-real': true, 'dcgm-exporter': false }, alerts: [] }).map(s => s.id), ['bmc', 'jirareal', 'dcgm', 'prom']);

  const p1 = loginPositions(1);
  assert.equal(p1.length, 1);
  assert.deepEqual(p1[0], { x: -10.6, z: -7, scale: 1 });
  const p3 = loginPositions(3);
  assert.equal(p3.length, 3);
  assert.ok(p3.every(p => p.scale === 1 && p.x < -5.2 && p.x > -14));
  const p8 = loginPositions(8);
  assert.equal(p8.length, 8);
  for (let i = 0; i < p8.length; i++) {
    assert.ok(p8[i].x <= -6.1 && p8[i].z <= -1.0, `login ${i} stayed clear of ctld/dbd/jump`);
    for (let j = i + 1; j < p8.length; j++) {
      assert.ok(Math.hypot(p8[i].x - p8[j].x, p8[i].z - p8[j].z) >= 1.9, `logins ${i} and ${j} do not overlap`);
    }
  }
});

test('serviceLayout, serviceTrunks, pulseArcPoints, pulseScaleForDist, and wireLodScale route clear 3D traffic (#1076)', async () => {
  const { serviceLayout, serviceTrunks, pulseArcPoints, pulseScaleForDist, wireLodScale } = await import('../../static/js/m3dmodel.js');
  const sv = [
    { id: 'slurmrestd', pl: 'control' },
    { id: 'bmc', pl: 'mgmt' }, { id: 'bcm', pl: 'mgmt' }, { id: 'jira', pl: 'mgmt' },
    { id: 'gpuexp', pl: 'mon' }, { id: 'prom', pl: 'mon' }, { id: 'graf', pl: 'mon' },
  ];
  const lay = serviceLayout(sv);
  assert.equal(lay.xs.length, 7);
  assert.equal(lay.runs.length, 3);
  assert.ok(Math.abs(lay.xs[0] + lay.xs[6]) < 1e-6);
  assert.ok((lay.xs[4] - lay.xs[3]) > (lay.xs[2] - lay.xs[1]));

  const { trunks, taps } = serviceTrunks(lay.runs, lay.xs, -3);
  assert.equal(trunks.length, 3);
  assert.equal(taps.length, 7);
  // Zero crossings: outer right islands take outer left X drops and outer +Z front promenade lanes
  for (let i = 1; i < trunks.length; i++) {
    assert.ok(trunks[i].zLane > trunks[i - 1].zLane);
    assert.ok(trunks[i].xLane < trunks[i - 1].xLane);
  }
  assert.deepEqual(taps[0].pts[3], [lay.xs[0], 8.15]);

  const arc = pulseArcPoints([0, 0.145, 0], [10, 0.145, 10]);
  assert.equal(arc.length, 3);
  assert.ok(arc[1][1] >= 2.1 && arc[1][1] <= 4.0);
  assert.equal(pulseArcPoints({ x: -2, y: 1, z: 0 }, { x: 2, y: 1, z: 0 }, 2.5)[1][1], 3.5);

  assert.equal(pulseScaleForDist(50, 0), 1);
  assert.ok(pulseScaleForDist(180, 90) > pulseScaleForDist(90, 90));
  assert.ok(pulseScaleForDist(500, 90) <= 2.3);
  assert.equal(wireLodScale(false, 200, 90), 1);
  assert.equal(wireLodScale(true, 150, 90), 0.5);
  assert.equal(wireLodScale(true, 100, 90), 1);
});
