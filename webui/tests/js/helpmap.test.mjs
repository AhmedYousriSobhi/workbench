// The help's cluster map as data (issue 1043): table rows -> tiles grouped by layer, in the dashboard's layer order.
import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAP_LAYERS, mapGroups, mapKind } from '../../static/js/helpmap.js';

const H = ['Part', 'Layer', 'Kind', 'What it is', 'Where you reach it'];

test('kinds map to the outline keys, unknown text counts as simulated', () => {
  assert.deepEqual(['Real', 'Simulated', 'Mixed', 'workbench tool', 'whatever'].map(mapKind), ['real', 'sim', 'mixed', 'own', 'sim']);
});

test('rows group by layer in the dashboard order, keeping table order inside a layer', () => {
  const g = mapGroups(H, [['Governor', 'workbench', 'workbench tool', '', ''], ['bmc', 'Management', 'Simulated', '', ''],
                          ['login', 'Access', 'Real', '', ''], ['rest', 'Access', 'Real', '', '']]);
  assert.deepEqual(g.map(x => x.layer), ['access', 'management', 'workbench']);
  assert.deepEqual(g[0].tiles.map(t => [t.name, t.row]), [['login', 2], ['rest', 3]]);
  assert.equal(g[1].tiles[0].kind, 'sim');
});

test('a table without Part, Layer and Kind columns gives no map', () => {
  assert.deepEqual(mapGroups(['Part', 'What it is'], [['a', 'b']]), []);
});

test('chapter 1 parts table is a valid map: every layer known, every kind one of the four words', () => {
  const md = readFileSync(new URL('../../../docs/manual/01-what-it-is.md', import.meta.url), 'utf8');
  const lines = md.split('<!-- map -->\n')[1].split('\n\n')[0].trim().split('\n');
  const cells = l => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const head = cells(lines[0]), rows = lines.slice(2).map(cells);
  const groups = mapGroups(head, rows);
  assert.ok(groups.length >= 5);
  for (const g of groups) assert.ok(MAP_LAYERS.includes(g.layer), g.layer);
  for (const r of rows) assert.ok(['real', 'simulated', 'mixed', 'workbench tool'].includes(r[2].toLowerCase()), r[2]);
});
