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
test('the frame is held only while 3D is the view, the Topology tab shows and the page is visible', () => {
  assert.equal(frameWanted(true, 'nodes', false), true);
  assert.equal(frameWanted(false, 'nodes', false), false);
  assert.equal(frameWanted(true, 'traffic', false), false);
  assert.equal(frameWanted(true, 'nodes', true), false);
});
test('canDraw3d is false when the context is refused or the call throws', () => {
  const doc = got => ({ createElement: () => ({ getContext: () => got }) });
  assert.equal(canDraw3d(doc({})), true);
  assert.equal(canDraw3d(doc(null)), false);
  assert.equal(canDraw3d({ createElement: () => { throw new Error('x'); } }), false);
});

test('a diagram chosen for this visit counts as off, a remembered 3D choice wins', async () => {
  const { prefOf } = await import('../../static/js/m3dmodel.js');
  assert.equal(prefOf(null, null), null);
  assert.equal(prefOf(null, '1'), 'off');
  assert.equal(prefOf(null, '0'), 'off');
  assert.equal(prefOf('on', '0'), 'on');
  assert.equal(prefOf('off', null), 'off');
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
