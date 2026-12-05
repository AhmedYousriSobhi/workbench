import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENTER_3D_K, MAX_K, MIN_K,
  breadcrumbOf, centerOn, clampView, fitView, lodOf, minimapRect, panBy, timelineTicks, wants3dEnter, worldFromMinimap, zoomAt,
} from '../../static/js/topoview.js';

const WORLD = { x: -8, y: -8, w: 616, h: 416 };
const PLAN = {
  zones: [
    { id: 'access', title: 'Login nodes', x: 100, y: 20, w: 120, h: 100 },
    { id: 'gpu', title: 'GPU nodes', x: 380, y: 20, w: 180, h: 140 },
  ],
  units: [
    { id: 'a-login', name: 'login', zone: 'access', x: 110, y: 50, w: 86, h: 84 },
    { id: 'n-gpu001', name: 'gpu001', zone: 'gpu', x: 400, y: 60, w: 86, h: 84 },
  ],
};

test('fitView, clampView, zoomAt, and panBy preserve bounds and anchor point (issue 1057)', () => {
  const f = fitView(WORLD);
  assert.deepEqual(f, { x: -8, y: -8, w: 616, h: 416, k: 1 });

  const zIn = zoomAt(f, WORLD, 2.0, 0.25, 0.5);
  assert.equal(zIn.k, 2.0);
  assert.equal(zIn.w, WORLD.w / 2);
  // Cursor world X at normX=0.25 must stay pinned
  assert.ok(Math.abs((zIn.x + zIn.w * 0.25) - (f.x + f.w * 0.25)) < 1e-6);
  assert.ok(Math.abs((zIn.y + zIn.h * 0.5) - (f.y + f.h * 0.5)) < 1e-6);

  const zMax = zoomAt(f, WORLD, 99, 0.5, 0.5);
  assert.equal(zMax.k, MAX_K);
  const zMin = zoomAt(f, WORLD, 0.05, 0.5, 0.5);
  assert.equal(zMin.k, MIN_K);

  const panned = panBy(zIn, WORLD, 10, 10);
  assert.ok(panned.x <= WORLD.x + WORLD.w - panned.w * 0.25 + 1e-6);
  assert.ok(panned.y <= WORLD.y + WORLD.h - panned.h * 0.25 + 1e-6);
  const clamped = clampView({ x: -9999, y: -9999, k: 1.5 }, WORLD);
  assert.ok(clamped.x >= WORLD.x - clamped.w * 0.75 - 1e-6);
});

test('centerOn frames unit nicely and lodOf / wants3dEnter classify levels cleanly', () => {
  const centered = centerOn(PLAN.units[1], WORLD, 1.9);
  assert.equal(centered.k, 1.9);
  const boxCx = PLAN.units[1].x + PLAN.units[1].w / 2;
  const viewCx = centered.x + centered.w / 2;
  assert.ok(Math.abs(boxCx - viewCx) < 1);

  assert.equal(lodOf(0.72), 0);
  assert.equal(lodOf(1.0), 1);
  assert.equal(lodOf(1.4), 1);
  assert.equal(lodOf(1.96), 2);

  assert.equal(wants3dEnter(ENTER_3D_K, 1.2, true), true);
  assert.equal(wants3dEnter(ENTER_3D_K, 1.2, false), false);
  assert.equal(wants3dEnter(ENTER_3D_K, 0.9, true), false);
  assert.equal(wants3dEnter(1.5, 1.2, true), false);
});

test('breadcrumbOf, minimapRect, worldFromMinimap, and timelineTicks match view state', () => {
  assert.deepEqual(breadcrumbOf(PLAN, null, null, fitView(WORLD)).map(c => c.label), ['Cluster']);
  assert.deepEqual(breadcrumbOf(PLAN, 'n-gpu001', null, fitView(WORLD)).map(c => c.label), ['Cluster', 'GPU nodes', 'gpu001']);
  assert.deepEqual(breadcrumbOf(PLAN, null, 'e1', fitView(WORLD), id => (id === 'e1' ? 'Clients → BMC' : '')).map(c => c.label), ['Cluster', 'Clients → BMC']);

  const zoomed = zoomAt(fitView(WORLD), WORLD, 2, 0.5, 0.5);
  assert.equal(breadcrumbOf(PLAN, null, null, zoomed)[1].label, 'Login nodes');

  const mr = minimapRect(zoomed, WORLD, 160, 100);
  assert.ok(mr.w > 70 && mr.w < 90 && mr.h > 40 && mr.h < 60);
  const pt = worldFromMinimap(80, 50, 160, 100, WORLD);
  assert.ok(Math.abs(pt.x - (WORLD.x + WORLD.w / 2)) < 1e-6);

  const now = 1_000_000;
  const ticks = timelineTicks([
    { id: 'old', t: now - 400000, st: 'ok', label: 'too old' },
    { id: 'mid', t: now - 150000, st: 'warn', label: 'cn002 overheat', unit: 'n-cn002' },
    { id: 'new', t: now - 5000, st: 'bad', label: 'bmc 503', unit: 's-bmc-farm' },
  ], now, 300000);
  assert.equal(ticks.length, 2);
  assert.ok(Math.abs(ticks[0].pct - 50) < 0.01);
  assert.equal(ticks[0].unit, 'n-cn002');
  assert.ok(ticks[1].pct > 95);
});
