import { S } from './state.js';
import { $, esc } from './util.js';
import { nodeAction } from './node.js';
import { kindOf } from './svg.js';
import { WHAT, edgesOf, planOf, styleOf, tally } from './topomodel.js';
import { attentionItems } from './homemodel.js';
import { LEVELS } from './governor.js';

// The 2D map (issue 1055): the cluster flattened onto one sheet, drawn from the same snapshot as the 3D view and the list, so it needs no
// WebGL. It is a layout choice, not a separate tool: click a unit for its facts, break and clear a node, or open it in the list.
const WORD = { ok: 'healthy', warn: 'needs attention', fault: 'faulted', down: 'down', unknown: 'no data' };
const GLYPH = { ok: '✓', warn: '▲', fault: '✗', down: '⏻', unknown: '?' };  // the same marks as the list (cluster.js STATE_ICON; not imported: the two modules import each other)
let last = null, edges = [];
const MARK = u => (u.kind === 'clients' ? '' : GLYPH[u.state] || '?');

const ICON = {  // 24x24 line icons: what the unit is, readable without its name
  clients: 'M3 5h18v11H3z M8 20h8 M12 16v4',
  cpu: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
  gpu: 'M3 8h16v9H3z M19 10h2v5h-2 M7 12.5a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M13 11h4 M13 14h4',
  k8s: 'M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  login: 'M3 5h18v14H3z M6.5 10l3 2.5-3 2.5 M12 15h5',
  teleport: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  jump: 'M4 12h14 M13 7l5 5-5 5 M4 5v14',
  ctld: 'M8 21V9 M16 21V9 M6 21h12 M8 9l4-6 4 6 M8 14h8',
  dbd: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3z M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6 M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  kubectl: 'M5 6h14v10H5z M2 19h20',
  apisrv: 'M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z M9 12h6',
  svc: 'M4 5h16v6H4z M4 13h16v6H4z M7.5 8h.01 M7.5 16h.01',
};
const icon = (k, x, y, sc) => `<path class="pic" transform="translate(${x} ${y}) scale(${sc})" d="${ICON[k] || ICON.svc}"/>`;
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

function tile(u, style) {
  const sel = S.v2dSel === u.id, isNode = u.kind === 'cpu' || u.kind === 'gpu' || u.kind === 'k8s';
  const sub = isNode ? (u.label || WORD[u.state]) : (u.sub || shortKind(u.kind));
  const load = u.load != null && u.load > 0 ? `<rect class="pl" x="${u.x + 14}" y="${u.y + u.h - 8}" width="${Math.round((u.w - 24) * Math.min(100, u.load) / 100)}" height="3" rx="1.5"/>` : '';
  const head = `<g class="pi st-${style}${sel ? ' sel' : ''}" data-id="${esc(u.id)}" data-state="${u.state}" data-plane="${u.plane}" data-kind="${u.kind}" tabindex="0" role="button" aria-pressed="${sel}" aria-label="${esc(u.name)}: ${esc(WHAT[u.kind] || 'service')}, ${WORD[u.state]}">`;
  const box = `<rect class="pr" x="${u.x}" y="${u.y}" width="${u.w}" height="${u.h}" rx="8"/>`;
  if (style === 'badge') {
    return `${head}${box}<circle class="pc2" cx="${u.x + u.w / 2}" cy="${u.y + 31}" r="21"/>${icon(u.kind, u.x + u.w / 2 - 14, u.y + 17, 1.17)}
      <text class="pn mid" x="${u.x + u.w / 2}" y="${u.y + 69}">${esc(clip(u.name, 11))}</text><text class="pg2" x="${u.x + u.w - 9}" y="${u.y + 16}">${MARK(u)}</text></g>`;
  }
  if (style === 'dense') {
    return `${head}${box}<rect class="pb" x="${u.x}" y="${u.y + 5}" width="4" height="${u.h - 10}" rx="2"/>${icon(u.kind, u.x + 10, u.y + 6, .75)}
      <text class="pn sm" x="${u.x + 31}" y="${u.y + 19}">${esc(clip(u.name, 9))}</text><text class="pg2" x="${u.x + u.w - 8}" y="${u.y + 19}">${MARK(u)}</text></g>`;
  }
  return `${head}${box}<rect class="pb" x="${u.x}" y="${u.y + 6}" width="4" height="${u.h - 12}" rx="2"/>${icon(u.kind, u.x + u.w - 25, u.y + 5, .7)}
    <text class="pn" x="${u.x + 14}" y="${u.y + 20}">${esc(clip(u.name, 12))}</text>
    <text class="ps" x="${u.x + 14}" y="${u.y + 35}"><tspan class="pg">${MARK(u)}</tspan> ${esc(clip(sub, 15))}</text>${load}</g>`;
}
function shortKind(k) { return ({ login: 'login', teleport: 'gateway', jump: 'bastion', ctld: 'controller', dbd: 'accounting', kubectl: 'client', apisrv: 'API', svc: 'service' })[k] || k; }

export function paintMap2d() {
  if (!S.v2d || !$('t2dmap')) return;
  const style = styleOf(S.v2dStyle), p = last = planOf(S.lastCl, style);
  if (S.v2dSel && !p.units.some(u => u.id === S.v2dSel)) S.v2dSel = null;
  const map = $('t2dmap'); map.setAttribute('viewBox', `-8 -8 ${p.w + 16} ${p.h + 16}`);
  edges = edgesOf(S.lastCl && S.lastCl.graph, p);
  const lines = edges.map(e => `<line class="pe" data-id="${esc(e.id)}" data-plane="${e.plane}" data-kind="${e.kind}" data-measured="${e.measured}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" data-a="${esc(e.a)}" data-b="${esc(e.b)}" x1="${e.x1.toFixed(1)}" y1="${e.y1.toFixed(1)}" x2="${e.x2.toFixed(1)}" y2="${e.y2.toFixed(1)}"/>`).join('');
  map.innerHTML = p.zones.map(z => `<g class="pz" data-plane="${z.plane}"><rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="12"/><text x="${z.x + 14}" y="${z.y + 19}">${esc(z.title)} <tspan class="pc">${z.count}</tspan></text></g>`).join('') + lines + p.units.map(u => tile(u, style)).join('');
  const real = p.units.filter(u => u.kind !== 'clients'), t = tally(real), bad = t.fault + t.down, warn = t.warn;
  $('t2dsum').textContent = `${real.length} units · ${edges.length} connections · ${bad ? bad + ' faulted or down · ' : ''}${warn ? warn + ' need attention · ' : ''}${t.ok} healthy`;
  paintMapAttention();
  paintDetail(); markEdges(); paintMapTraffic();
}

// The Overview's "needs attention" list, embedded: what is wrong now, with the node one click away (it is selected on the map).
function paintMapAttention() {
  const items = attentionItems(S.lastGov, S.lastCl, LEVELS), box = $('t2dattn'), bad = items.some(i => i.kind === 'bad');
  box.hidden = !items.length; box.dataset.state = bad ? 'bad' : 'warn';
  box.innerHTML = items.slice(0, 4).map(i => `<li><span class="ic ${i.kind}" aria-hidden="true">${i.icon}</span><span>${esc(i.text)}</span>${i.node ? `<button type="button" class="linkbtn" data-sel="${esc(i.node)}">Show ${esc(i.node)}</button>` : ''}</li>`).join('')
    + (items.length > 4 ? `<li class="dim small">and ${items.length - 4} more: see the Overview</li>` : '');
}

function linksHtml(u) {
  const mine = edges.filter(e => e.a === u.id || e.b === u.id), name = id => (last.units.find(x => x.id === id) || { name: id.replace(/^z-/, '') }).name;
  if (!mine.length) return '';
  return `<h4>Connections</h4><ul class="t2dlinks">${mine.slice(0, 12).map(e => `<li><span class="lk ${e.measured ? 'm' : 'd'}" title="${e.measured ? 'measured: something counts it' : 'declared: how it is wired, not measured'}">${e.measured ? '━' : '┅'}</span> ${esc(e.a === u.id ? 'to ' + name(e.b) : 'from ' + name(e.a))} <span class="dim small">${esc(e.kind)}${e.measured ? '' : ', declared'}</span></li>`).join('')}</ul>`;
}

// Traffic on the connections: the page's own memory of what was asked (S.trHist, fed by /api/flow) over the last 10 s. A line that carried requests
// is marked and its dashes move; the lines of the selected unit stand out and the rest step back. Only attributes change: the map is not redrawn.
export function paintMapTraffic() {
  const map = $('t2dmap'); if (!S.v2d || !map) return;
  const cut = Date.now() - 10000, hits = {};
  for (const h of S.trHist || []) if (h.t > cut) hits[h.from + '>' + h.to] = (hits[h.from + '>' + h.to] || 0) + (h.n || 0);
  map.querySelectorAll('.pe').forEach(l => { const n = hits[l.dataset.from + '>' + l.dataset.to] || 0; l.dataset.hot = n >= 20 ? 3 : n >= 5 ? 2 : n >= 1 ? 1 : 0; });
}
function markEdges() {
  const map = $('t2dmap'), sel = S.v2dSel;
  map.dataset.sel = sel ? '1' : '';
  map.querySelectorAll('.pe').forEach(l => { l.dataset.on = sel && (l.dataset.a === sel || l.dataset.b === sel) ? '1' : ''; });
}

function paintDetail() {
  const box = $('t2ddetail'), u = last && last.units.find(x => x.id === S.v2dSel);
  box.hidden = !u; if (!u) return;
  const c = S.lastCl || { nodes: [], actions: [] }, n = u.node && c.nodes.find(x => x.name === u.node);
  const facts = [['Is', WHAT[u.kind] || 'Service'], ['State', `${GLYPH[u.state]} ${WORD[u.state]}${u.label && u.label !== WORD[u.state] ? ' · ' + u.label : ''}`]];
  if (n) { if (n.temp != null) facts.push(['Temperature', Math.round(n.temp) + ' °C']); if (n.gpus) facts.push(['GPUs', String(n.gpus)]); if (n.gpu_util != null) facts.push(['GPU use', n.gpu_util + '%']); }
  const acts = n ? (c.actions || []).filter(a => !a.gpu_only || kindOf(n) === 'gpu' || (n.kind === 'k8s' && n.gpus > 0)) : [];
  const fix = new Set(['power-on', 'clear']), btn = a => `<button class="btn${fix.has(a.id) ? ' pri' : ''}" data-act="${a.id}" data-node="${esc(u.node)}">${esc(a.label)}</button>`;
  box.innerHTML = `<div class="pd-h"><h3>${esc(u.name)}</h3><button class="btn small" id="t2d-x" aria-label="Close the details">✕</button></div>
    <dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${linksHtml(u)}
    ${n ? `<h4>Break it</h4><div class="actions">${acts.filter(a => !fix.has(a.id)).map(btn).join('')}</div><h4>Fix it</h4><div class="actions">${acts.filter(a => fix.has(a.id)).map(btn).join('')}</div>
    <button class="btn linkbtn" id="t2d-open" data-node="${esc(u.node)}">Open ${esc(u.node)} in the list</button>` : '<p class="dim small">Open the Traffic &amp; Communication tab to see what this part is asked and what it answers.</p>'}`;
  $('t2d-x').onclick = () => { S.v2dSel = null; paintMap2d(); };
  box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => nodeAction(b.dataset.node, b.dataset.act, b.textContent));
  const o = $('t2d-open'); if (o) o.onclick = async () => (await import('./home.js')).openNodeInTopology(o.dataset.node);
}

function pick(el) { const g = el.closest('.pi'); if (!g) return; S.v2dSel = S.v2dSel === g.dataset.id ? null : g.dataset.id; paintMap2d(); if (S.v2dSel) $('t2dmap').querySelector(`.pi[data-id="${CSS.escape(S.v2dSel)}"]`)?.focus(); }

export function init() {
  const map = $('t2dmap'), sel = $('t2dstyle');
  try { sel.value = styleOf(localStorage.getItem('workbench-2dstyle') || 'badge'); } catch (e) { sel.value = 'badge'; }
  S.v2dStyle = sel.value;
  sel.onchange = () => { S.v2dStyle = sel.value; try { localStorage.setItem('workbench-2dstyle', sel.value); } catch (e) { /* not remembered */ } paintMap2d(); };
  $('t2d-run').onclick = () => import('./scenarios.js').then(m => m.scnOpen(true));
  $('t2d-arch').onclick = () => $('planbtn').click();
  $('t2dattn').addEventListener('click', e => { const b = e.target.closest('[data-sel]'); if (b) { S.v2dSel = 'n-' + b.dataset.sel; paintMap2d(); } });
  map.addEventListener('click', e => pick(e.target));
  map.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e.target); } });
  $('t2dwrap').addEventListener('keydown', e => { if (e.key === 'Escape' && S.v2dSel) { e.stopPropagation(); S.v2dSel = null; paintMap2d(); } });
}
