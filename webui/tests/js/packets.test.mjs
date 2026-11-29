// The Circuit's packets (issue 990): which wire an event rides, what its pills say, where a pill is, and the fixed pool. No DOM.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeFor, packetsFor, pointsOf, trunkTo, measure, pointAt, durationFor, makePool, shorten, spaced, slotFor, MAX_WAIT, MIN_MS, MAX_MS, STAGGER } from '../../static/js/packets.js';

const W = [
  { key: 'clients-login', from: 'clients', to: 'login', plane: 'access', d: 'M224 118 L380 118', present: true, ssh: 'ssh:login1' },
  { key: 'jump-login', from: 'jump', to: 'login', plane: 'access', d: 'M300 330 L545 330 L545 132 L380 132', present: true, ssh: 'hop:login1' },
  { key: 'clients-teleport', from: 'clients', to: 'teleport', plane: 'access', d: 'M224 228 L380 228', present: false },
  { key: 'klogin-api', from: 'klogin', to: 'k8s-api', plane: 'k8s', d: 'M500 508 L640 508', present: true },
  { key: 'bus', from: 'clients', to: 'bus', plane: 'access', d: 'M124 770 L124 850 L1500 850', present: true, bus: true },
  { key: 'drop-bmc-farm', from: 'clients', to: 'bmc-farm', plane: 'management', d: 'M400 850 L400 890', present: true, drop: true },
];

test('an HTTP service rides the bus trunk to its drop, then the drop', () => {
  const r = routeFor({ from: 'clients', to: 'bmc-farm', n: 2 }, W);
  assert.deepEqual(r.pts, [{ x: 124, y: 770 }, { x: 124, y: 850 }, { x: 400, y: 850 }, { x: 400, y: 890 }]);
  assert.equal(r.to, 'bmc-farm'); assert.equal(r.plane, 'management');
});

test('SSH counters ride their own line; a hop rides the jump line', () => {
  assert.equal(routeFor({ to: 'ssh:login1', n: 1 }, W).wire.key, 'clients-login');
  assert.equal(routeFor({ to: 'hop:login1', n: 1 }, W).wire.key, 'jump-login');
});

test('no packet on a wire that is not drawn or does not exist', () => {
  assert.equal(routeFor({ to: 'teleport', n: 1 }, W), null);        // not present
  assert.equal(routeFor({ to: 'jira-mock', n: 1 }, W), null);       // no drop for it
  assert.equal(routeFor({ to: 'ssh:login9', n: 1 }, W), null);
  assert.equal(routeFor({ to: 'k8s-api', n: 1 }, W).wire.key, 'klogin-api');
});

test('pills say the protocol and the count; errors are their own pill with a ✗; a fault is a ◆', () => {
  assert.deepEqual(packetsFor({ from: 'clients', to: 'bmc-farm', n: 1 }), [{ kind: 'req', text: 'Redfish', delay: 0 }]);
  assert.deepEqual(packetsFor({ from: 'clients', to: 'bmc-farm', n: 5, err: 2 }), [{ kind: 'req', text: 'Redfish ×3', delay: 0 }, { kind: 'err', text: '✗ Redfish ×2', delay: STAGGER }]);
  assert.deepEqual(packetsFor({ from: 'clients', to: 'gpu-exporter', n: 3, err: 3 }).map(p => p.kind), ['err']);
  assert.equal(packetsFor({ from: 'jump', to: 'hop:login1', n: 1 })[0].text, 'ssh -J');
  assert.equal(packetsFor({ from: 'clients', to: 'ssh:login1', n: 2 })[0].text, 'ssh ×2');
  assert.equal(packetsFor({ from: 'clients', to: 'something-new', n: 1 })[0].text, 'request');  // never a guessed protocol
  assert.deepEqual(packetsFor({ from: 'injector', to: 'bmc-farm', n: 1, label: 'power off a very long label' }), [{ kind: 'fault', text: '◆ power off a very …', delay: 0 }]);
  assert.deepEqual(packetsFor({ from: 'clients', to: 'bmc-farm', n: 0 }), []);
});

test('shorten keeps short labels and cuts long ones with an ellipsis', () => {
  assert.equal(shorten('abc'), 'abc'); assert.equal(shorten('x'.repeat(30), 10), 'x'.repeat(9) + '…'); assert.equal(shorten(undefined), '');
});

test('path points, trunk cut and position by distance', () => {
  assert.deepEqual(pointsOf('M1 2 L3 4 L-5 6.5'), [{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: -5, y: 6.5 }]);
  const bus = pointsOf('M124 770 L124 850 L1500 850');
  assert.deepEqual(trunkTo(bus, { x: 124, y: 800 }), [{ x: 124, y: 770 }, { x: 124, y: 800 }]);
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], cum = measure(pts);
  assert.deepEqual(cum, [0, 100, 150]);
  assert.deepEqual(pointAt(pts, cum, 0), { x: 0, y: 0 });
  assert.deepEqual(pointAt(pts, cum, 50), { x: 50, y: 0 });
  assert.deepEqual(pointAt(pts, cum, 125), { x: 100, y: 25 });
  assert.deepEqual(pointAt(pts, cum, 999), { x: 100, y: 50 });
  assert.deepEqual(pointAt(pts, cum, -5), { x: 0, y: 0 });
});

test('the same ground speed on every wire, clamped so short wires still read and long ones do not crawl', () => {
  assert.equal(durationFor(1), MIN_MS); assert.equal(durationFor(1e6), MAX_MS);
  assert.ok(durationFor(800) > durationFor(500));
});

test('the pool makes at most `size` elements and reuses the ones given back', () => {
  let made = 0; const p = makePool(2, () => ({ id: ++made }));
  const a = p.take(), b = p.take();
  assert.equal(p.take(), null); assert.equal(p.made, 2); assert.equal(p.busy, 2);
  p.give(a); p.give(a);  // giving twice does not duplicate it
  assert.equal(p.busy, 1); assert.equal(p.take(), a); assert.equal(p.take(), null);
  assert.ok(b);
});

test('pills leaving the same point keep STAGGER apart; the first one leaves when it wants', () => {
  assert.equal(spaced(1000, undefined), 1000);
  assert.equal(spaced(1000, 900), 900 + STAGGER);
  assert.equal(spaced(5000, 900), 5000);
});

test('a pill that would wait longer than MAX_WAIT for its slot is dropped, so a busy bus never lags behind the traffic', () => {
  assert.equal(slotFor(1000, undefined), 1000);
  assert.equal(slotFor(1000, 1000), 1000 + STAGGER);
  let last; const sent = [];
  for (let i = 0; i < 40; i++) { const t = slotFor(1000, last); if (t !== null) { sent.push(t); last = t; } }  // 40 pills asked for at once
  assert.ok(sent.length < 40 && sent.every(t => t - 1000 <= MAX_WAIT), `${sent.length} sent, last waits ${sent.at(-1) - 1000} ms`);
});

test('a request is never drawn on a wire between two servers', () => {
  const w = [
    { key: 'klogin-api', from: 'klogin', to: 'k8s-api', plane: 'k8s', d: 'M500 508 L640 508', present: false },
    { key: 'kwok-api', from: 'kwok', to: 'k8s-api', plane: 'k8s', d: 'M700 600 L640 520', present: true },
  ];
  assert.equal(routeFor({ from: 'clients', to: 'k8s-api', n: 1 }, w), null);
  w[0].present = true;
  assert.equal(routeFor({ from: 'clients', to: 'k8s-api', n: 1 }, w).wire.key, 'klogin-api');
});
