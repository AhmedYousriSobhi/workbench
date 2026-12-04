import { S } from './state.js';
import { $, esc } from './util.js';
import { nodeAction } from './node.js';
import { kindOf } from './svg.js';
import { WHAT, planOf, tally } from './topomodel.js';

// The 2D map (issue 1055): the cluster flattened onto one sheet, drawn from the same snapshot as the 3D view and the list, so it needs no
// WebGL. It is a layout choice, not a separate tool: click a unit for its facts, break and clear a node, or open it in the list.
const WORD = { ok: 'healthy', warn: 'needs attention', fault: 'faulted', down: 'down', unknown: 'no data' };
const GLYPH = { ok: '✓', warn: '▲', fault: '✗', down: '⏻', unknown: '?' };  // the same marks as the list (cluster.js STATE_ICON; not imported: the two modules import each other)
let last = null;

function tile(u) {
  const sel = S.v2dSel === u.id, sub = u.kind === 'cpu' || u.kind === 'gpu' || u.kind === 'k8s' ? (u.label || WORD[u.state]) : (u.sub || WHAT[u.kind] ? (u.sub || '') || shortKind(u.kind) : '');
  const load = u.load != null && u.load > 0 ? `<rect class="pl" x="${u.x + 14}" y="${u.y + u.h - 8}" width="${Math.round((u.w - 24) * Math.min(100, u.load) / 100)}" height="3" rx="1.5"/>` : '';
  return `<g class="pi${sel ? ' sel' : ''}" data-id="${esc(u.id)}" data-state="${u.state}" data-plane="${u.plane}" data-kind="${u.kind}" tabindex="0" role="button" aria-pressed="${sel}" aria-label="${esc(u.name)}: ${esc(WHAT[u.kind] || 'service')}, ${WORD[u.state]}">
    <rect class="pr" x="${u.x}" y="${u.y}" width="${u.w}" height="${u.h}" rx="8"/><rect class="pb" x="${u.x}" y="${u.y + 6}" width="4" height="${u.h - 12}" rx="2"/>
    <text class="pn" x="${u.x + 14}" y="${u.y + 20}">${esc(u.name.length > 13 ? u.name.slice(0, 12) + '…' : u.name)}</text>
    <text class="ps" x="${u.x + 14}" y="${u.y + 35}"><tspan class="pg">${GLYPH[u.state] || '?'}</tspan> ${esc(sub.length > 15 ? sub.slice(0, 14) + '…' : sub)}</text>${load}</g>`;
}
function shortKind(k) { return ({ login: 'login', teleport: 'gateway', jump: 'bastion', ctld: 'controller', dbd: 'accounting', kubectl: 'client', apisrv: 'API', svc: 'service' })[k] || k; }

export function paintMap2d() {
  if (!S.v2d || !$('t2dmap')) return;
  const p = last = planOf(S.lastCl);
  if (S.v2dSel && !p.units.some(u => u.id === S.v2dSel)) S.v2dSel = null;
  const map = $('t2dmap'); map.setAttribute('viewBox', `-8 -8 ${p.w + 16} ${p.h + 16}`);
  map.innerHTML = p.zones.map(z => `<g class="pz" data-plane="${z.plane}"><rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="12"/><text x="${z.x + 14}" y="${z.y + 19}">${esc(z.title)} <tspan class="pc">${z.count}</tspan></text></g>`).join('') + p.units.map(tile).join('');
  const t = tally(p.units), bad = t.fault + t.down, warn = t.warn;
  $('t2dsum').textContent = `${p.units.length} units · ${bad ? bad + ' faulted or down · ' : ''}${warn ? warn + ' need attention · ' : ''}${t.ok} healthy`;
  paintDetail();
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
    ${n ? `<h4>Break it</h4><div class="actions">${acts.filter(a => !fix.has(a.id)).map(btn).join('')}</div><h4>Fix it</h4><div class="actions">${acts.filter(a => fix.has(a.id)).map(btn).join('')}</div>
    <button class="btn linkbtn" id="t2d-open" data-node="${esc(u.node)}">Open ${esc(u.node)} in the list</button>` : '<p class="dim small">Open the Traffic &amp; Communication tab to see what this part is asked and what it answers.</p>'}`;
  $('t2d-x').onclick = () => { S.v2dSel = null; paintMap2d(); };
  box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => nodeAction(b.dataset.node, b.dataset.act, b.textContent));
  const o = $('t2d-open'); if (o) o.onclick = async () => (await import('./home.js')).openNodeInTopology(o.dataset.node);
}

function pick(el) { const g = el.closest('.pi'); if (!g) return; S.v2dSel = S.v2dSel === g.dataset.id ? null : g.dataset.id; paintMap2d(); if (S.v2dSel) $('t2dmap').querySelector(`.pi[data-id="${CSS.escape(S.v2dSel)}"]`)?.focus(); }

export function init() {
  const map = $('t2dmap');
  map.addEventListener('click', e => pick(e.target));
  map.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e.target); } });
  $('t2dwrap').addEventListener('keydown', e => { if (e.key === 'Escape' && S.v2dSel) { e.stopPropagation(); S.v2dSel = null; paintMap2d(); } });
}
