// The Circuit's block faces during a run's focus (issue 990): a top and a side face that share the box's top-right edge. No DOM.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthFaces, DEPTH } from '../../static/js/circuit.js';

test('the top face sits on the box top edge, the side face on its right edge, both DEPTH up and right', () => {
  const f = depthFaces(10, 20, 100, 50);
  assert.deepEqual(f.top, [[10, 20], [10 + DEPTH, 20 - DEPTH], [110 + DEPTH, 20 - DEPTH], [110, 20]]);
  assert.deepEqual(f.side, [[110, 20], [110 + DEPTH, 20 - DEPTH], [110 + DEPTH, 70 - DEPTH], [110, 70]]);
});

test('the two faces share one edge, so the block has no gap', () => {
  const f = depthFaces(0, 0, 40, 30, 6);
  assert.deepEqual([f.top[2], f.top[3]], [f.side[1], f.side[0]]);
});
