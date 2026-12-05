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

test('the 2D map and the 3D scene translate a selected part both ways; parts without a twin are null (issue 1055)', async () => {
  const { to3d, from3d } = await import('../../static/js/m3dmodel.js');
  for (const [a, b] of [['n-cn001', 'n-cn001'], ['a-ctld', 'ctld'], ['a-teleport', 'teleport'], ['a-apisrv', 'apisrv'], ['s-bmc-farm', 's-bmc'], ['s-gpu-exporter', 's-gpuexp']]) {
    assert.equal(to3d(a), b); assert.equal(from3d(b), a);
  }
  assert.equal(to3d('a-login3'), 'login'); assert.equal(from3d('login'), 'a-login');  // the scene has one login node
  assert.equal(to3d('c-clients'), null); assert.equal(to3d(null), null); assert.equal(from3d('pool-cpu'), null); assert.equal(from3d('s-prom'), null);
});

test('a 3D cable is measured only when its graph edge is; the scene own control wiring is declared (issue 1055)', async () => {
  const { cableOf, measuredCables, SCENE_TRAFFIC } = await import('../../static/js/m3dmodel.js');
  const graph = { edges: [{ id: 'clients>login:ssh', measured: true }, { id: 'teleport>login:teleport', measured: false }, { id: 'clients>jira-real:api', measured: false }, { id: 'clients>bmc-farm:api', measured: true }] };
  assert.deepEqual([...measuredCables(graph)].sort(), ['c-bmc', 'c-login']);
  assert.equal(cableOf('teleport>login:teleport'), 'tp-login'); assert.equal(cableOf('login>nodes:jump'), null);
  assert.ok(SCENE_TRAFFIC.has('c-bmc') && !SCENE_TRAFFIC.has('c-login'));
  assert.equal(measuredCables(null).size, 0);
});
