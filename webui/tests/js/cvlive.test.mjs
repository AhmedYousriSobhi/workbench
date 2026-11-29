// The Circuit's live counters (issue 990): counted from the page's own flow data, last minute only, nothing invented. No DOM.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveCounts, tilesFor, TILES } from '../../static/js/cvlive.js';

const now = 1_000_000;

test('requests and SSH sessions count the last minute only; faults count events, not n', () => {
  const recent = [
    { t: now - 1000, to: 'bmc-farm', n: 5 }, { t: now - 2000, to: 'gpu-exporter', n: 3 },
    { t: now - 3000, to: 'ssh:login', n: 2 }, { t: now - 4000, to: 'hop:login', n: 1 },
    { t: now - 5000, to: 'bcm-mock', n: 0, fault: true },
    { t: now - 61000, to: 'bmc-farm', n: 99 }, { t: now - 70000, to: 'bcm-mock', n: 0, fault: true },
  ];
  assert.deepEqual(liveCounts(recent, { errors: { 'bmc-farm': 2, 'jira-mock': 0, x: -1 } }, now), { req: 8, ssh: 3, errors: 2, faults: 1 });
});

test('no data is all zeros, not an error', () => {
  assert.deepEqual(liveCounts(undefined, null, now), { req: 0, ssh: 0, errors: 0, faults: 0 });
});

test('only errors and faults can need attention, and then the tile says so', () => {
  const t = tilesFor({ req: 40, ssh: 2, errors: 1, faults: 0 });
  assert.deepEqual(t.map(x => x.k), TILES.map(x => x[0]));
  assert.deepEqual(t.map(x => x.warn), [false, false, true, false]);
});

test('a count of one reads in the singular', () => {
  const t = tilesFor({ req: 1, ssh: 0, errors: 2, faults: 1 });
  assert.deepEqual(t.map(x => x.label), ['request a minute', 'SSH sessions a minute', 'errors counted', 'fault in the last minute']);
});
