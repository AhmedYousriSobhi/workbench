// The help's Copy buttons (issue 1047): what a block copies.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyText } from '../../static/js/helpcopy.js';

test('a block copies its code as shown, without trailing newlines', () => {
  assert.equal(copyText('./scripts/benchctl start\n./scripts/benchctl get nodes\n\n'), './scripts/benchctl start\n./scripts/benchctl get nodes');
  assert.equal(copyText('  indented stays  '), '  indented stays  ');
  assert.equal(copyText(undefined), '');
});
