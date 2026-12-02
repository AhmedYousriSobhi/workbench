// The node-group level inside one very large cluster (issue 335): which groups collapse, what a group tile says, the layout
// that keeps its size when a group opens, and the keyboard order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATTN_ORDER, DETAIL_ROWS_MIN, GROUP_AT, GROUP_TITLE, MARKS_MAX, detailRows, fitMarks, groupEnt, groupGrid, groupPage, groupSummary, groupTabStops, groupsOn, nodeGroups } from '../../static/js/nodegroups.js';
import { channelXs, clearOf, groupRows } from '../../static/js/diagramroute.js';

const node = (name, kind, state = 'ok') => ({ name, kind, state, label: state === 'ok' ? 'Healthy' : 'Not healthy' });
const many = (n, kind, pre, bad = {}) => Array.from({ length: n }, (_, i) => node(pre + String(i + 1).padStart(3, '0'), kind, bad[i + 1] || 'ok'));
const big = () => [...many(120, 'compute', 'cn', { 7: 'fault', 19: 'down', 40: 'warn' }), ...many(30, 'gpu', 'gn'), node('rg001', 'real-gpu', 'fault'), ...many(12, 'k8s', 'kn')];

test('groups collapse from GROUP_AT nodes, a named constant: 50+ as the issue says', () => {
  assert.equal(GROUP_AT, 50);
  assert.equal(groupsOn(many(49, 'compute', 'cn')), false);
  assert.equal(groupsOn(many(50, 'compute', 'cn')), true);
  assert.equal(groupsOn([]), false);
});

test('the groups are compute, GPU (the real card joins it) and Kubernetes, in that order, empty ones left out', () => {
  const g = nodeGroups(big());
  assert.deepEqual(g.map(([k, a]) => [k, a.length]), [['compute', 120], ['gpu', 31], ['k8s', 12]]);
  assert.deepEqual(nodeGroups(many(60, 'k8s', 'kn')).map(([k]) => k), ['k8s']);
  assert.deepEqual([groupEnt('compute'), groupEnt('gpu'), groupEnt('k8s')], ['nodes', 'nodes', 'k8s-nodes']);  // the ids of webui/graph.py
  assert.deepEqual(Object.keys(GROUP_TITLE), ['compute', 'gpu', 'k8s']);
});

test('a group tile says the count, how many are healthy and the ones that are not, worst first, in words', () => {
  const s = groupSummary(nodeGroups(big())[0][1], 'compute');
  assert.equal(s.count, 120); assert.equal(s.ok, 117);
  assert.deepEqual(s.bad.map(n => n.name), ['cn007', 'cn019', 'cn040']);  // fault, down, warning: the order of ATTN_ORDER
  assert.deepEqual(ATTN_ORDER, ['fault', 'down', 'warn', 'unknown']);
  assert.equal(s.text, '120 compute nodes · 117 healthy · 3 need attention: 1 fault, 1 down, 1 warning');
  const one = groupSummary([node('a', 'gpu', 'unknown')], 'gpu');
  assert.equal(one.text, '1 GPU node · 0 healthy · 1 needs attention: 1 no data');
  assert.equal(groupSummary(many(3, 'k8s', 'kn'), 'k8s').attn, 'all healthy');
  assert.notEqual(groupSummary([node('a', 'compute')]).sig, groupSummary([node('a', 'compute', 'fault')]).sig);  // a state change repaints the tile
  assert.notEqual(groupSummary([node('a', 'compute', 'fault')]).sig, groupSummary([{ ...node('a', 'compute', 'fault'), label: 'Overheat' }]).sig);  // so does a new label (the mark's name)
});

test('marks fit the line; when not all fit, room is kept for +N more, and never more than MARKS_MAX', () => {
  assert.equal(fitMarks([50, 50, 50], 200, 40), 3);                   // all fit: no +N more needed
  assert.equal(fitMarks([50, 50, 50, 50], 200, 40), 2);               // 3 would fit, but then +N more would not
  assert.equal(fitMarks([300], 200, 40), 0);
  assert.equal(fitMarks(Array(40).fill(10), 10000, 40), MARKS_MAX);
  assert.equal(fitMarks([], 100, 40), 0);
});

test('an opened group shows a page at a time; the page is clamped', () => {
  const arr = many(120, 'compute', 'cn');
  assert.deepEqual((({ page, pages, first, last, total }) => ({ page, pages, first, last, total }))(groupPage(arr, 50, 1)), { page: 1, pages: 3, first: 51, last: 100, total: 120 });
  assert.equal(groupPage(arr, 50, 9).page, 2); assert.equal(groupPage(arr, 50, -1).page, 0);
  assert.equal(groupPage(arr, 50, 2).items.length, 20);
  assert.deepEqual(groupPage([], 10, 0), { items: [], page: 0, pages: 1, first: 0, last: 0, total: 0 });
});

test('the node area takes the free rows, at least DETAIL_ROWS_MIN, at most what the largest group needs', () => {
  const g = nodeGroups(big());  // largest group 120; at 10 columns it needs 12 rows
  assert.equal(detailRows(g, 10, 50, 14, 0), DETAIL_ROWS_MIN);
  assert.equal(detailRows(g, 10, 50, 14, 64 * 5), 5);
  assert.equal(detailRows(g, 10, 50, 14, 64 * 40), 12);
  assert.equal(detailRows(nodeGroups(many(50, 'compute', 'cn')), 60, 50, 14, 0), 1);  // the whole group fits one row
});

test('the frame keeps its size, and every group tile its place, when a group opens or turns a page', () => {
  const nodes = big(), o = { gh: 100, hdr: 44, rows: 4 }, cols = 10, tw = 80, th = 50;
  const shut = groupGrid(nodes, cols, tw, th, o), place = r => r.items.filter(i => i[0] !== 'node').map(i => i.slice(0, 6).map(v => typeof v === 'object' && v ? v.page ?? '' : v));
  for (const open of ['compute', 'gpu', 'k8s']) for (const page of [0, 1, 2]) {
    const r = groupGrid(nodes, cols, tw, th, { ...o, open, page });
    assert.equal(r.h, shut.h, `${open} page ${page}`);
    assert.deepEqual(r.items.filter(i => i[0] === 'group' || i[0] === 'label'), shut.items.filter(i => i[0] === 'group' || i[0] === 'label'));
    assert.ok(r.items.filter(i => i[0] === 'node').length <= cols * o.rows);
  }
  assert.equal(shut.items.filter(i => i[0] === 'node').length, 0);  // collapsed: no node tiles at all
  assert.ok(place(shut).length > 0);
  const r = groupGrid(nodes, cols, tw, th, { ...o, open: 'compute', page: 1 }), names = r.items.filter(i => i[0] === 'node').map(i => i[1].name);
  assert.deepEqual([names[0], names.at(-1), r.page.pages], ['cn041', 'cn080', 3]);
  const nd = r.items.filter(i => i[0] === 'node'), det = r.items.find(i => i[0] === 'detail');
  assert.ok(nd.every(i => i[3] >= det[2] + o.hdr && i[3] + th <= r.h), 'the nodes sit in the node area, inside the frame');
});

test('a group tile leaves a clear channel for the kubectl lines to the Kubernetes group, and the rules do not move', () => {
  const nodes = big(), cols = 10, tw = 80, th = 50, r = groupGrid(nodes, cols, tw, th, { gh: 100, hdr: 44, rows: 3 });
  const tiles = r.items.filter(i => i[0] === 'group'), full = cols * (tw + 14) - 14;
  assert.deepEqual(tiles.map(i => [i[1], i[4]]), [['compute', full - tw - 14], ['gpu', full - tw - 14], ['k8s', full]]);
  const chs = clearOf(channelXs(100, cols, tw, 14), r.items, 100);
  assert.ok(chs.length >= 2 && chs.every(x => x > 100 + 24 + full - tw - 14), `clear channels: ${chs}`);
  assert.ok(groupGrid(nodes, cols, tw, th, { lane: false }).items.filter(i => i[0] === 'group').every(i => i[4] === full), 'the narrow drawing keeps no lane');
  assert.deepEqual(clearOf([1, 2, 3], [['label', 'compute', 50], ['node', {}, 0, 0]], 0), [1, 2, 3]);  // without group tiles nothing changes
  assert.deepEqual(clearOf([1, 2], [['label', 'compute', 50], ['group', 'compute', 24, 80, 900, 100]], 0), [1, 2]);  // no Kubernetes group: nothing to clear
  const rows = groupRows(r.items, 0), rows2 = groupRows(groupGrid(nodes, cols, tw, th, { gh: 100, hdr: 44, rows: 3, open: 'k8s' }).items, 0);
  assert.deepEqual(rows, rows2);
  assert.equal(rows.slurm.label, 'compute'); assert.ok(rows.k8s.rule > rows.slurm.rule);
});

test('keyboard order: each group, then the marks of its failing nodes, then the pages and the nodes of the opened group', () => {
  const nodes = big(), o = { gh: 100, hdr: 44, rows: 2 };
  const shut = groupTabStops(groupGrid(nodes, 10, 80, 50, o).items, { compute: 3, gpu: 1 });
  assert.deepEqual(shut, ['group:compute', 'mark:cn007', 'mark:cn019', 'mark:cn040', 'group:gpu', 'mark:rg001', 'group:k8s']);
  const open = groupTabStops(groupGrid(nodes, 10, 80, 50, { ...o, open: 'compute', page: 0 }).items, { compute: 2 });
  assert.deepEqual(open.slice(0, 7), ['group:compute', 'mark:cn007', 'mark:cn019', 'group:gpu', 'group:k8s', 'page:previous', 'page:next']);
  assert.deepEqual([open[7], open.length], ['node:cn001', 7 + 20]);
  const small = groupTabStops(groupGrid(nodes, 10, 80, 50, { ...o, rows: 2, open: 'k8s' }).items);
  assert.ok(!small.includes('page:next') && small.filter(x => x.startsWith('node:')).length === 12, 'one page: no page buttons');
  // every node is reachable: in the node area of its group, page by page
  const seen = new Set();
  for (const [k, arr] of nodeGroups(nodes)) for (let p = 0; p < Math.ceil(arr.length / 20); p++) groupTabStops(groupGrid(nodes, 10, 80, 50, { ...o, open: k, page: p }).items).filter(x => x.startsWith('node:')).forEach(x => seen.add(x.slice(5)));
  assert.equal(seen.size, nodes.length);
});

test('one group: its title, its tile, then the header of the node area', () => {
  const r = groupGrid(many(60, 'compute', 'cn'), 12, 80, 50, { rows: 5, gh: 90, hdr: 40 });
  assert.deepEqual(r.items.map(i => i[0]).slice(0, 3), ['label', 'group', 'detail']);
});
