// The node-group level inside one very large cluster (issue 335, ADR 0029 addendum): from GROUP_AT nodes the classic diagram
// draws each node group (compute, GPU, Kubernetes) as one group tile, and the nodes of one opened group in a fixed area under
// the tiles, a page at a time. Pure numbers and plain objects (webui/tests/js/nodegroups.test.mjs); diagram.js draws. No imports.
//
// Stability: the frame never changes size when a group opens or closes. The group tiles keep their slots and the node area
// has the same number of rows whether it is empty or full, so the drawing's scale and every other part stay where they were.

export const GROUP_AT = 50;  // nodes in the cluster from which its node groups collapse to group tiles ("50+", issue 335)
export const GROUP_KINDS = ['compute', 'gpu', 'k8s'];
export const GROUP_TITLE = { compute: 'Slurm compute nodes', gpu: 'Slurm GPU nodes', k8s: 'Kubernetes nodes' };
export const GROUP_NOUN = { compute: ['compute node', 'compute nodes'], gpu: ['GPU node', 'GPU nodes'], k8s: ['Kubernetes node', 'Kubernetes nodes'] };
export const ATTN_ORDER = ['fault', 'down', 'warn', 'unknown'];  // worst first: the marks on a group tile and its words follow this order
export const ATTN_WORD = { fault: 'fault', down: 'down', warn: 'warning', unknown: 'no data' };
export const DETAIL_ROWS_MIN = 2;  // the node area under the group tiles is never shorter than this many tile rows
export const MARKS_MAX = 12;       // failing-node marks drawn on one group tile at most; the rest are counted (+N more) and in the bar

export const groupKind = n => n.kind === 'real-gpu' ? 'gpu' : n.kind;  // the real card's node sits with the GPU nodes (issue 428)
export const groupsOn = nodes => nodes.length >= GROUP_AT;
export const groupEnt = k => k === 'k8s' ? 'k8s-nodes' : 'nodes';  // the group's id in the declared graph (webui/graph.py)
export function nodeGroups(nodes) { return GROUP_KINDS.map(k => [k, nodes.filter(n => groupKind(n) === k)]).filter(g => g[1].length); }
const noun = (k, n) => GROUP_NOUN[k] ? GROUP_NOUN[k][n === 1 ? 0 : 1] : n === 1 ? 'node' : 'nodes';

// What a group tile says: the count, how many are healthy, the ones that are not (worst first), in words as well as marks.
export function groupSummary(arr, k = '') {
  const by = { fault: 0, down: 0, warn: 0, unknown: 0 }, rank = n => { const i = ATTN_ORDER.indexOf(n.state); return i < 0 ? ATTN_ORDER.length - 1 : i; };
  const bad = arr.map((n, i) => [n, i]).filter(([n]) => n.state !== 'ok').sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([n]) => n);
  for (const n of bad) by[ATTN_ORDER[rank(n)]]++;
  const ok = arr.length - bad.length, parts = ATTN_ORDER.filter(s => by[s]).map(s => `${by[s]} ${ATTN_WORD[s]}`);
  const head = `${arr.length} ${noun(k, arr.length)} · ${ok} healthy`;
  const attn = bad.length ? `${bad.length} ${bad.length === 1 ? 'needs' : 'need'} attention: ${parts.join(', ')}` : 'all healthy';
  return { count: arr.length, ok, bad, by, head, attn, text: `${head} · ${attn}`, sig: arr.map(n => n.name + ':' + n.state + ':' + (n.label || '')).join(',') };
}

// How many marks fit on one line of `avail` units: each mark has its width, and when not all fit, room is kept for the +N more text.
export function fitMarks(widths, avail, moreW, gap = 6, max = MARKS_MAX) {
  let used = 0, n = 0;
  for (const w of widths) { if (n >= max || used + w > avail) break; used += w + gap; n++; }
  if (n === widths.length) return n;
  while (n > 0 && widths.slice(0, n).reduce((a, w) => a + w + gap, 0) + moreW > avail) n--;
  return n;
}

// The page of an opened group shown in the node area: `per` tiles a page, the page number clamped.
export function groupPage(arr, per, page = 0) {
  const pages = Math.max(1, Math.ceil(arr.length / Math.max(1, per))), p = Math.min(Math.max(0, page | 0), pages - 1);
  return { items: arr.slice(p * per, (p + 1) * per), page: p, pages, first: arr.length ? p * per + 1 : 0, last: Math.min(arr.length, (p + 1) * per), total: arr.length };
}

// The rows the node area gets: what is free beside the Services column, at least DETAIL_ROWS_MIN, never more than the largest group needs.
export function detailRows(groups, cols, th, gap, free) {
  const need = Math.max(1, ...groups.map(([, a]) => Math.ceil(a.length / Math.max(1, cols))));
  return Math.max(Math.min(DETAIL_ROWS_MIN, need), Math.min(need, Math.floor(Math.max(0, free) / (th + gap))));
}

// The tiles of the Cluster nodes frame, relative to it, in drawing (and Tab) order. Without groups: ['label', kind, y] and
// ['node', n, x, y] as before. With groups: per group ['label', kind, y] and ['group', kind, x, y, w, h, nodes]; then
// ['detail', kind|null, y, page] (the header of the node area) and the opened group's ['node', n, x, y] of that page.
// `gh` is a group tile's height, `hdr` the node area's header, `rows` its tile rows. A group tile leaves the last tile column free
// when a Kubernetes group follows, so the kubectl lines come down a clear channel instead of through it (issue 388); `lane: false`
// for the narrow drawing, whose lines enter the frame from the left.
export function groupGrid(nodes, cols, tw, th, { top = 52, gap = 14, open = null, page = 0, gh = 100, hdr = 44, rows = DETAIL_ROWS_MIN, lane: lanes = true } = {}) {
  const items = [], groups = nodeGroups(nodes), full = cols * (tw + gap) - gap;
  let ry = top;
  groups.forEach(([k, arr], i) => {
    const lane = lanes && cols >= 3 && groups.slice(i + 1).some(([kk]) => kk === 'k8s');
    items.push(['label', k, ry]); ry += 26;
    items.push(['group', k, 24, ry, lane ? full - tw - gap : full, gh, arr]); ry += gh + 22;
  });
  const og = groups.find(([k]) => k === open), pg = og ? groupPage(og[1], cols * rows, page) : null;
  items.push(['detail', og ? open : null, ry, pg]); ry += hdr;
  if (pg) pg.items.forEach((n, i) => items.push(['node', n, 24 + (i % cols) * (tw + gap), ry + Math.floor(i / cols) * (th + gap)]));
  ry += rows * (th + gap) + 22;
  return { items, h: ry + 4, page: pg };
}

// The Tab order of the frame, as ids: a group tile, then the marks of its failing nodes, then the next group; then the node
// area's paging buttons and its nodes. `marks` maps a group kind to how many marks its tile shows.
export function groupTabStops(items, marks = {}) {
  const out = [];
  for (const it of items) {
    if (it[0] === 'group') { out.push('group:' + it[1]); groupSummary(it[6]).bad.slice(0, marks[it[1]] ?? 0).forEach(n => out.push('mark:' + n.name)); }
    else if (it[0] === 'detail' && it[3] && it[3].pages > 1) out.push('page:previous', 'page:next');
    else if (it[0] === 'node') out.push('node:' + it[1].name);
  }
  return out;
}
