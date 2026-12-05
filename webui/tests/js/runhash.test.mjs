// The help's "open it in Test run" link (issue 1045): `#run=NAME` picks a scenario; anything else is not a run link.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFromHash } from '../../static/js/scenarios.js';
import { parseWireHash } from '../../static/js/trafficanalysis.js';

test('a run link names one scenario', () => {
  assert.equal(runFromHash('#run=node-down'), 'node-down');
  for (const h of ['', '#', '#run=', '#run=../x', '#run=Node', '#cn001', '#run=a b', 'run=node-down']) assert.equal(runFromHash(h), null, h);
});

test('a run link is never read as a wire link', () => {
  assert.equal(parseWireHash('#run=cn001', ['workbench'], ['cn001']), null);
});
