import { S } from './state.js';
import { $, esc } from './util.js';
import { nodeAction } from './node.js';
import { kindOf } from './svg.js';
import { WHAT, mapOf, styleOf, tally } from './topomodel.js';
import { PLANE_ORDER, edgeRates, flowEdgeId, heat, packetsFor, planesOf, wayOf, polyMeasure, polyPointAt } from './toporoute.js';
import { attentionItems } from './homemodel.js';
import { LEVELS } from './governor.js';
import { LOD_NAME, breadcrumbOf, centerOn, clampView, fitView, lodOf, minimapRect, panBy, timelineTicks, wants3dEnter, worldFromMinimap, zoomAt } from './topoview.js';

// The 2D map (issue 1055): the cluster flattened onto one sheet, drawn from the same snapshot as the 3D view and the list, so it needs no
// WebGL. It is a layout choice, not a separate tool: click a unit for its facts, break and clear a node, or open it in the list.
// Connections run in lanes (toporoute.js): solid when something counts them, dashed when they are declared wiring. Live requests ride the measured
// ones as labelled packets, a busy link carries its count for the last 10 s, and a link with errors turns red and says so.
const WORD = { ok: 'healthy', warn: 'needs attention', fault: 'faulted', down: 'down', unknown: 'no data' };
const GLYPH = { ok: '✓', warn: '▲', fault: '✗', down: '⏻', unknown: '?' };  // the same marks as the list (cluster.js STATE_ICON; not imported: the two modules import each other)
const PLANE_NAME = { access: 'Access', control: 'Control', management: 'Management', monitoring: 'Monitoring' };
const KIND_NAME = { api: 'HTTP API requests', ssh: 'SSH key login', teleport: 'SSH through Teleport (tsh)', jump: 'SSH through a hop (ssh -J)', kubectl: 'kubectl to the Kubernetes API' };
let last = null, edges = [], baseHtml = '', rates = {}, orient = 'h';
let world = { x: -8, y: -8, w: 616, h: 416 }, view = fitView(world), deep3dCb = null, justPanned = false, tlPinned = null;
const tlEvents = [];
const memo = {};
export function onDeep3d(fn) { deep3dCb = typeof fn === 'function' ? fn : null; }
const MARK = u => (u.kind === 'clients' ? '' : GLYPH[u.state] || '?');
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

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
export const unitIcon = (k, x, y, sc) => `<path class="pic" transform="translate(${x} ${y}) scale(${sc})" d="${ICON[k] || ICON.svc}"/>`;
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

// One unit as SVG, in the chosen style. `extra` adds attributes (the architecture preview marks new and removed units with it).
export function unitTile(u, style, sel = false, extra = '') {
  const isNode = u.kind === 'cpu' || u.kind === 'gpu' || u.kind === 'k8s';
  const sub = isNode ? (u.label || WORD[u.state]) : (u.sub || shortKind(u.kind));
  const detParts = [];
  if (isNode && u.temp != null) detParts.push(`${Math.round(u.temp)}°C`);
  if (isNode && u.load != null) detParts.push(`${Math.round(u.load)}%`);
  else if (isNode && u.gpus) detParts.push(`${u.gpus} GPU`);
  const det = detParts.length ? detParts.join(' · ') : (u.sub || '');
  const load = u.load != null && u.load > 0 ? `<rect class="pl" x="${u.x + 14}" y="${u.y + u.h - 8}" width="${Math.round((u.w - 24) * Math.min(100, u.load) / 100)}" height="3" rx="1.5"/>` : '';
  const head = `<g class="pi st-${style}${sel ? ' sel' : ''}" data-id="${esc(u.id)}" data-zone="${esc(u.zone)}" data-state="${u.state}" data-plane="${u.plane}" data-kind="${u.kind}"${extra}>`;
  const box = `<rect class="pr" x="${u.x}" y="${u.y}" width="${u.w}" height="${u.h}" rx="8"/>`;
  if (style === 'badge') {
    return `${head}${box}<circle class="pc2" cx="${u.x + u.w / 2}" cy="${u.y + 31}" r="21"/>${unitIcon(u.kind, u.x + u.w / 2 - 14, u.y + 17, 1.17)}
      <text class="pn mid" x="${u.x + u.w / 2}" y="${u.y + 69}">${esc(clip(u.name, 11))}</text>${det ? `<text class="pdet" x="${u.x + u.w / 2}" y="${u.y + 79}">${esc(clip(det, 13))}</text>` : ''}<text class="pg2" x="${u.x + u.w - 9}" y="${u.y + 16}">${MARK(u)}</text></g>`;
  }
  if (style === 'dense') {
    return `${head}${box}<rect class="pb" x="${u.x}" y="${u.y + 5}" width="4" height="${u.h - 10}" rx="2"/>${unitIcon(u.kind, u.x + 10, u.y + 6, .75)}
      <text class="pn sm" x="${u.x + 31}" y="${u.y + 19}">${esc(clip(u.name, 10))}</text><text class="pg2" x="${u.x + u.w - 8}" y="${u.y + 19}">${MARK(u)}</text></g>`;
  }
  return `${head}${box}<rect class="pb" x="${u.x}" y="${u.y + 6}" width="4" height="${u.h - 12}" rx="2"/>${unitIcon(u.kind, u.x + u.w - 25, u.y + 5, .7)}
    <text class="pn" x="${u.x + 14}" y="${u.y + 20}">${esc(clip(u.name, 12))}</text>
    <text class="ps" x="${u.x + 14}" y="${u.y + 35}"><tspan class="pg">${MARK(u)}</tspan> ${esc(clip(sub, 15))}</text>${det ? `<text class="pdet" x="${u.x + 14}" y="${u.y + 35}">${esc(clip(det, 16))}</text>` : ''}${load}</g>`;
}
function shortKind(k) { return ({ login: 'login', teleport: 'gateway', jump: 'bastion', ctld: 'controller', dbd: 'accounting', kubectl: 'client', apisrv: 'API', svc: 'service' })[k] || k; }
export const zoneTile = z => `<g class="pz" data-plane="${z.plane}" data-zone="${esc(z.id)}"><rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="12"/><text x="${z.x + 14}" y="${z.foot ? z.y + z.h - 9 : z.y + 19}">${esc(z.title)} <tspan class="pc">${z.count}</tspan></text></g>`;

// Arrowheads, one per plane (a marker takes its colour from its own CSS, not from the line).
const DEFS = '<defs>' + PLANE_ORDER.map(p => `<marker id="t2a-${p}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path class="ah" data-plane="${p}" d="M0 1L10 5L0 9z"/></marker>`).join('') + '</defs>';

function edgeSvg(e) {
  if (!e.d) return '';
  const a = `data-key="${esc(e.key)}" data-id="${esc(e.id)}" data-plane="${e.plane}" data-kind="${esc(e.kind)}" data-measured="${e.measured}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" data-a="${esc(e.a)}" data-b="${esc(e.b)}"`;
  return `<g class="pe" ${a} data-hot="0"><path class="pw" d="${e.d}"/><path class="pk-l" d="${e.d}" marker-end="url(#t2a-${e.plane})"/>${e.measured ? `<path class="pf" d="${e.d}"/>` : ''}</g>`;
}
const counterSvg = e => (e.measured && e.lab ? `<g class="pcnt" data-id="${esc(e.id)}" data-key="${esc(e.key)}" transform="translate(${e.lab[0].toFixed(1)} ${e.lab[1].toFixed(1)})" visibility="hidden"><rect class="pcb" x="-13" y="-9" width="26" height="18" rx="9"/><text class="pct" y="4">0</text></g>` : '');

function narrow() { const w = $('t2dwrap') && $('t2dwrap').clientWidth; return !!w && w < 700; }

export function paintMap2d() {
  if (!S.v2d || !$('t2dmap')) return;
  const style = styleOf(S.v2dStyle); orient = narrow() ? 'v' : 'h';
  const m = mapOf(S.lastCl, S.lastCl && S.lastCl.graph, style, orient, memo); last = m.plan; edges = m.edges;
  if (S.v2dSel && !last.units.some(u => u.id === S.v2dSel)) S.v2dSel = null;
  if (S.v2dLink && !edges.some(e => e.id === S.v2dLink)) S.v2dLink = null;
  const order = [...edges].sort((x, y) => (x.measured === y.measured ? 0 : x.measured ? 1 : -1));  // measured lines on top where lanes meet
  const html = DEFS + last.zones.map(zoneTile).join('') + `<g class="pes">${order.map(edgeSvg).join('')}</g>`
    + last.units.map(u => unitTile(u, style, S.v2dSel === u.id, ` tabindex="0" role="button" aria-pressed="${S.v2dSel === u.id}" aria-label="${esc(u.name)}: ${esc(WHAT[u.kind] || 'service')}, ${WORD[u.state]}"`)).join('')
    + order.map(counterSvg).join('');
  const base = $('t2dbase');
  const nextWorld = { x: -8, y: -8, w: last.w + 16, h: last.h + 16 };
  const worldChanged = nextWorld.w !== world.w || nextWorld.h !== world.h;
  world = nextWorld;
  if (worldChanged) view = fitView(world);
  if (html !== baseHtml) {
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest('#t2dmap .pi');
    base.innerHTML = html; baseHtml = html;
    if (had) base.querySelector(`.pi[data-id="${CSS.escape(had.dataset.id)}"]`)?.focus();
  }
  applyView();
  const real = last.units.filter(u => u.kind !== 'clients'), t = tally(real), bad = t.fault + t.down, warn = t.warn, meas = edges.filter(e => e.measured && e.d);
  const links = new Set(edges.map(e => e.id)).size;
  $('t2dsum').textContent = `${real.length} units, ${t.ok} healthy${bad ? ` · ${bad} faulted or down` : ''}${warn ? ` · ${warn} need attention` : ''} · ${links} links, ${new Set(meas.map(e => e.id)).size} measured`;
  paintMapAttention(); paintPlaneChips();
  paintDetail(); markEdges(); paintMapTraffic(); paintTimeline();
}

function applyView() {
  const map = $('t2dmap'); if (!map || !last) return;
  view = clampView(view, world);
  map.setAttribute('viewBox', `${view.x.toFixed(1)} ${view.y.toFixed(1)} ${view.w.toFixed(1)} ${view.h.toFixed(1)}`);
  const lod = lodOf(view.k);
  map.dataset.lod = String(lod);
  const z = $('t2d-zlvl'); if (z) z.textContent = `${Math.round(view.k * 100)}% · ${LOD_NAME[lod]}`;
  paintCrumb(); paintMinimap();
}

function paintCrumb() {
  const box = $('t2dcrumb'); if (!box || !last) return;
  const items = breadcrumbOf(last, S.v2dSel, S.v2dLink, view, id => { const e = linkOf(id); return e ? linkTitle(e) : ''; });
  box.innerHTML = items.map((c, i) => `${i ? '<span class="cs" aria-hidden="true">›</span>' : ''}<button type="button" class="cb" data-ckind="${c.kind}" data-cid="${esc(c.id || '')}"${i === items.length - 1 ? ' aria-current="location"' : ''}>${esc(c.label)}</button>`).join('');
}

function paintMinimap() {
  const svg = $('t2dminisvg'); if (!svg || !last) return;
  svg.setAttribute('viewBox', `${world.x} ${world.y} ${world.w} ${world.h}`);
  const r = minimapRect(view, world, world.w, world.h);
  const vx = world.x + r.x, vy = world.y + r.y;
  svg.innerHTML = last.zones.map(z => `<rect class="mz" data-plane="${z.plane}" data-zone="${esc(z.id)}" x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="10"><title>${esc(z.title)}</title></rect>`).join('')
    + `<rect class="mvbox" x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" rx="8"/>`;
}

function paintTimeline() {
  const mk = $('t2d-mk'), txt = $('t2d-evtxt'), live = $('t2d-live');
  if (!mk || !txt || !live) return;
  const ticks = timelineTicks(tlEvents, Date.now());
  mk.innerHTML = ticks.map(tk => `<button type="button" class="tk" data-tk="${esc(tk.id)}" data-st="${tk.st}" data-s="left:${tk.pct.toFixed(1)}%" title="${esc(tk.label)}"></button>`).join('');
  mk.querySelectorAll('[data-s]').forEach(el => { el.style.cssText = el.getAttribute('data-s'); });
  const active = tlPinned && ticks.find(t => String(t.id) === String(tlPinned));
  live.setAttribute('aria-pressed', active ? 'false' : 'true');
  live.textContent = active ? '↺ Return live' : '● Live';
  if (active) txt.textContent = active.label;
  else { const lastEv = ticks[ticks.length - 1]; txt.textContent = lastEv ? lastEv.label : 'No recent events'; }
}

// The Overview's "needs attention" list, embedded: what is wrong now, with the node one click away (it is selected on the map).
function paintMapAttention() {
  const items = attentionItems(S.lastGov, S.lastCl, LEVELS), box = $('t2dattn'), bad = items.some(i => i.kind === 'bad');
  box.hidden = !items.length; box.dataset.state = bad ? 'bad' : 'warn';
  box.innerHTML = items.slice(0, 4).map(i => `<li><span class="ic ${i.kind}" aria-hidden="true">${i.icon}</span><span>${esc(i.text)}</span>${i.node ? `<button type="button" class="linkbtn" data-sel="${esc(i.node)}">Show ${esc(i.node)}</button>` : ''}</li>`).join('')
    + (items.length > 4 ? `<li class="dim small">and ${items.length - 4} more: see the Overview</li>` : '');
}

// The plane filter: All, or one plane; the other planes' links step back (the units stay).
function paintPlaneChips() {
  const ps = planesOf(edges), box = $('t2dplanes');
  if (S.v2dPlane !== 'all' && !ps.includes(S.v2dPlane)) S.v2dPlane = 'all';
  const html = ps.length < 2 ? '' : ['all', ...ps].map(p => `<button type="button" class="chip2" data-plane="${p}" aria-pressed="${S.v2dPlane === p}">${p === 'all' ? 'All links' : PLANE_NAME[p]}</button>`).join('');
  if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; box.hidden = !html; }
}

const nameOf = id => { const u = last && last.units.find(x => x.id === id); if (u) return u.name; const z = last && last.zones.find(x => 'z-' + x.id === id); return z ? z.title : id; };
const linkOf = id => edges.find(e => e.id === id);
function rateText(e) {
  if (!e.measured) return 'Declared: how it is wired. Nothing counts it, so it never shows traffic.';
  const r = rates[e.id];
  if (!r || !r.n) return 'Measured: a counter backs it. Nothing in the last 10 s.';
  return `Measured: ${r.n} ${e.kind === 'ssh' || e.kind === 'jump' ? (r.n === 1 ? 'session' : 'sessions') : (r.n === 1 ? 'request' : 'requests')} in the last 10 s` + (r.err ? `, ${r.err} ✗ ${r.err === 1 ? 'error' : 'errors'}` : ', no errors') + (r.ms ? `, slowest ${Math.round(r.ms)} ms` : '') + '.';
}
const linkTitle = e => `${nameOf(e.a)} → ${e.to === 'nodes' ? 'Slurm nodes' : nameOf(e.b)}`;
const linkFacts = e => [['Carries', KIND_NAME[e.kind] || e.kind], ['Plane', PLANE_NAME[e.plane] || e.plane], ['Evidence', e.measured ? '━ measured' : '┅ declared'], ['Now', rateText(e)]];

function linksHtml(u) {
  const z = 'z-' + u.zone, seen = new Set(), mine = edges.filter(e => (e.a === u.id || e.b === u.id || e.b === z) && !seen.has(e.id) && seen.add(e.id));
  if (!mine.length) return '';
  return `<h4>Connections</h4><ul class="t2dlinks">${mine.slice(0, 14).map(e => `<li><button type="button" class="t2dlk" data-link="${esc(e.id)}" data-plane="${e.plane}"><span class="lk ${e.measured ? 'm' : 'd'}" aria-hidden="true">${e.measured ? '━' : '┅'}</span><span>${esc(e.a === u.id ? 'to ' + (e.to === 'nodes' ? 'Slurm nodes' : nameOf(e.b)) : 'from ' + nameOf(e.a))}</span><span class="dim small">${esc(e.kind)} · ${e.measured ? 'measured' : 'declared'}</span></button></li>`).join('')}</ul>`;
}

function paintDetail() {
  const box = $('t2ddetail'), e = S.v2dLink && linkOf(S.v2dLink), u = !e && last && last.units.find(x => x.id === S.v2dSel);
  box.hidden = !u && !e;
  if (e) {
    box.innerHTML = `<div class="pd-h"><h3>${esc(linkTitle(e))}</h3><button class="btn small" id="t2d-x" aria-label="Close the details">✕</button></div>
      <dl>${linkFacts(e).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <div class="actions">${[e.a, e.b].filter(id => !id.startsWith('z-')).map(id => `<button class="btn" data-pick="${esc(id)}">Show ${esc(nameOf(id))}</button>`).join('')}</div>`;
  } else if (u) {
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
    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => nodeAction(b.dataset.node, b.dataset.act, b.textContent));
    const o = $('t2d-open'); if (o) o.onclick = async () => (await import('./home.js')).openNodeInTopology(o.dataset.node);
  } else return;
  $('t2d-x').onclick = () => { S.v2dSel = null; S.v2dLink = null; paintMap2d(); };
}

// Emphasis, by attributes only: the selected unit's whole way (what it depends on and what it reaches) or the chosen link, the hovered link, and
// the plane filter. Everything else steps back.
function markEdges() {
  const map = $('t2dmap'), u = S.v2dSel && last && last.units.find(x => x.id === S.v2dSel), e = S.v2dLink && linkOf(S.v2dLink);
  const p = u ? wayOf(u, edges) : e ? { keys: new Set(edges.filter(x => x.id === e.id).map(x => x.key)), ids: new Set([e.a, e.b]) } : null;
  map.dataset.sel = p ? '1' : '';
  map.querySelectorAll('.pe').forEach(l => {
    l.dataset.on = p && p.keys.has(l.dataset.key) ? '1' : '';
    l.dataset.off = S.v2dPlane !== 'all' && l.dataset.plane !== S.v2dPlane ? '1' : '';
    l.dataset.hov = S.v2dHover && l.dataset.id === S.v2dHover ? '1' : '';
  });
  map.querySelectorAll('.pi').forEach(g => { g.dataset.on = p && (p.ids.has(g.dataset.id) || p.ids.has('z-' + g.dataset.zone)) ? '1' : ''; });
  map.querySelectorAll('.pcnt').forEach(c => { c.dataset.on = p && p.keys.has(c.dataset.key) ? '1' : ''; c.dataset.off = S.v2dPlane !== 'all' && (linkOf(c.dataset.id) || {}).plane !== S.v2dPlane ? '1' : ''; });
}

// Traffic on the connections: the page's own memory of what was asked (S.trHist, fed by /api/flow) over the last 10 s. A measured link that carried
// requests thickens and its core flows, its counter shows the count (and errors with a ✗); errors or a slow answer turn it red. Only attributes
// change: the map is not redrawn.
export function paintMapTraffic() {
  const map = $('t2dmap'); if (!S.v2d || !map) return;
  rates = edgeRates(S.trHist, edges, Date.now());
  let busy = 0;
  map.querySelectorAll('.pe').forEach(l => {
    const r = rates[l.dataset.id], n = r ? r.n : 0;
    const err = r && (r.err || r.ms > 1500) ? '1' : '';
    if (err && !l.dataset.err) l.parentNode.prepend(l);  // a red link goes under the others, so a trunk it shares keeps the colour of the healthy ones
    l.dataset.hot = heat(n); l.dataset.err = err;
  });
  map.querySelectorAll('.pcnt').forEach(c => {
    const r = rates[c.dataset.id], n = r ? r.n : 0;
    if (!n) { c.setAttribute('visibility', 'hidden'); return; }
    const txt = n + (r.err ? ` · ${r.err}✗` : ''), w = 14 + txt.length * 7;
    c.querySelector('text').textContent = txt; c.querySelector('rect').setAttribute('x', -w / 2); c.querySelector('rect').setAttribute('width', w);
    c.dataset.err = r.err ? '1' : ''; c.setAttribute('visibility', 'visible');
  });
  for (const id in rates) if (rates[id].n) busy++;
  const b = $('t2dbusy'); if (b) b.textContent = busy ? `· ${busy} busy now` : '· quiet';
  if (S.v2dLink && !$('t2ddetail').hidden) { const e = linkOf(S.v2dLink), dd = $('t2ddetail').querySelectorAll('dd'); if (e && dd[3]) dd[3].textContent = rateText(e); }
}

// ---- packets: a labelled pill per event on the link it travelled, from a fixed pool, one animation loop that runs only while one is in flight ----
const MAX_PK = 40, STAGGER = 280;  // one pill starts every STAGGER ms on the whole map: a pill is about 70 px wide and moves 0.3 px a ms, so two never ride the same trunk on top of each other
let pool = [], flying = [], raf = 0;
const lastStart = new Map();
function takePill() {
  const free = pool.find(p => !p.busy); if (free) return free;
  if (pool.length >= MAX_PK) return null;
  const NS = 'http://www.w3.org/2000/svg', g = document.createElementNS(NS, 'g'), r = document.createElementNS(NS, 'rect'), t = document.createElementNS(NS, 'text');
  g.setAttribute('class', 'pk'); g.setAttribute('visibility', 'hidden'); r.setAttribute('class', 'pkb'); r.setAttribute('y', -9); r.setAttribute('height', 18); r.setAttribute('rx', 9);
  t.setAttribute('class', 'pkt'); t.setAttribute('y', 4); g.append(r, t); $('t2dfly').append(g);
  const p = { g, r, t, busy: false }; pool.push(p); return p;
}
function flash(id) {  // a fault landed on a unit: a ring for a moment (the Timeline says it in words)
  const g = $('t2dmap').querySelector(`.pi[data-id="${CSS.escape(id)}"]`); if (!g) return;
  g.dataset.hit = ''; void g.getBoundingClientRect(); g.dataset.hit = '1'; clearTimeout(g._hit); g._hit = setTimeout(() => { g.dataset.hit = ''; }, 1400);
}
export function mapFlow(events) {
  if (!S.v2d || !$('t2dfly') || document.hidden) return;
  const now = performance.now(), ts = Date.now();
  for (const ev of events || []) {
    const unit = ev.nodes && ev.nodes[0] ? 'n-' + ev.nodes[0] : (ev.to ? 's-' + ev.to : null);
    const label = ev.from === 'injector' ? `${(ev.nodes || []).join(', ') || ev.to}: ${ev.label || 'fault'}`
      : `${ev.to || 'link'}: ${ev.n || 1}${ev.err ? ` (${ev.err}✗)` : ''}`;
    tlEvents.push({ id: `${ts}-${tlEvents.length}`, t: ts, st: ev.err ? 'bad' : ev.from === 'injector' ? 'warn' : 'ok', label, unit });
    if (tlEvents.length > 120) tlEvents.shift();
    if (ev.from === 'injector') { (ev.nodes || []).forEach(n => flash('n-' + n)); flash('s-' + ev.to); continue; }
    if (reduced()) continue;
    const id = flowEdgeId(ev, edges), e = id && edges.find(x => x.id === id && x.pts.length > 1);
    if (!e || (S.v2dPlane !== 'all' && e.plane !== S.v2dPlane)) continue;
    const cum = polyMeasure(e.pts), len = cum[cum.length - 1], dur = Math.min(2600, Math.max(900, len / 0.3));
    for (const pk of packetsFor(ev)) {
      const t0 = Math.max(now, (lastStart.get('*') || 0) + STAGGER); if (t0 - now > 1500) continue;
      const p = takePill(); if (!p) break;
      p.busy = true; lastStart.set('*', t0);
      p.t.textContent = pk.text; const w = Math.max(40, (p.t.getComputedTextLength ? p.t.getComputedTextLength() : pk.text.length * 6.5) + 16);
      p.r.setAttribute('x', -w / 2); p.r.setAttribute('width', w); p.g.dataset.plane = e.plane; p.g.dataset.kind = pk.kind;
      flying.push({ p, pts: e.pts, cum, len, t0, dur });
    }
  }
  paintTimeline();
  if (flying.length && !raf) raf = requestAnimationFrame(tick);
}
function tick(now) {
  flying = flying.filter(f => {
    const q = (now - f.t0) / f.dur;
    if (q < 0) return true;
    if (q >= 1) { f.p.g.setAttribute('visibility', 'hidden'); f.p.busy = false; return false; }
    const [x, y] = polyPointAt(f.pts, f.cum, q * f.len);
    f.p.g.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    f.p.g.style.opacity = Math.min(1, q / 0.08, (1 - q) / 0.08).toFixed(2);  // CSSOM, allowed under the strict CSP
    f.p.g.setAttribute('visibility', 'visible');
    return true;
  });
  raf = flying.length ? requestAnimationFrame(tick) : 0;
}
export function clearMapPackets() { if (raf) cancelAnimationFrame(raf); raf = 0; flying.forEach(f => { f.p.g.setAttribute('visibility', 'hidden'); f.p.busy = false; }); flying = []; }

// ---- hover: a link under the pointer says what it is ----
function showTip(l, ev) {
  const e = linkOf(l.dataset.id), tip = $('t2dtip'); if (!e) return;
  tip.innerHTML = `<b>${esc(linkTitle(e))}</b><span>${esc(KIND_NAME[e.kind] || e.kind)} · ${esc(PLANE_NAME[e.plane] || e.plane)}</span><span>${esc(rateText(e))}</span>`;
  tip.hidden = false; moveTip(ev);
}
function moveTip(ev) {
  const tip = $('t2dtip'), box = $('t2dtip').parentElement.getBoundingClientRect();
  const x = Math.min(box.width - tip.offsetWidth - 8, Math.max(8, ev.clientX - box.left + 14)), y = Math.max(8, ev.clientY - box.top + 16);
  tip.style.left = x + 'px'; tip.style.top = y + 'px';  // CSSOM, allowed under the strict CSP
}
function hover(id) { if (S.v2dHover === id) return; S.v2dHover = id; $('t2dmap').querySelectorAll('.pe').forEach(l => { l.dataset.hov = id && l.dataset.id === id ? '1' : ''; }); }

function pick(el) {
  if (justPanned) return;
  const g = el.closest('.pi'), l = el.closest('.pe');
  if (g) {
    S.v2dLink = null; S.v2dSel = S.v2dSel === g.dataset.id ? null : g.dataset.id;
    const u = S.v2dSel && last && last.units.find(x => x.id === S.v2dSel);
    if (u && view.k > 1.05) view = centerOn(u, world, view.k);
  } else if (l) { S.v2dSel = null; S.v2dLink = S.v2dLink === l.dataset.id ? null : l.dataset.id; }
  else return;
  paintMap2d();
  if (S.v2dSel) $('t2dmap').querySelector(`.pi[data-id="${CSS.escape(S.v2dSel)}"]`)?.focus();
}

export function setMapLegend(on) {
  S.v2dLegend = !!on; $('t2dlegend').hidden = !S.v2dLegend; $('t2d-leg').setAttribute('aria-expanded', String(S.v2dLegend));
  try { localStorage.setItem('workbench-2dlegend', S.v2dLegend ? '1' : '0'); } catch (e) { /* not remembered */ }
}

export function init() {
  const map = $('t2dmap'), sel = $('t2dstyle');
  map.innerHTML = '<g id="t2dbase"></g><g id="t2dfly" aria-hidden="true"></g>';
  try { sel.value = styleOf(localStorage.getItem('workbench-2dstyle') || 'badge'); } catch (e) { sel.value = 'badge'; }
  S.v2dStyle = sel.value;
  sel.onchange = () => { S.v2dStyle = sel.value; try { localStorage.setItem('workbench-2dstyle', sel.value); } catch (e) { /* not remembered */ } clearMapPackets(); paintMap2d(); };
  let leg = false; try { leg = localStorage.getItem('workbench-2dlegend') === '1'; } catch (e) { /* closed */ }
  setMapLegend(leg);
  $('t2d-leg').onclick = () => setMapLegend(!S.v2dLegend);
  $('t2d-run').onclick = () => import('./scenarios.js').then(m => m.scnOpen(true));
  $('t2d-arch').onclick = () => $('planbtn').click();
  $('t2dattn').addEventListener('click', e => { const b = e.target.closest('[data-sel]'); if (b) { S.v2dLink = null; S.v2dSel = 'n-' + b.dataset.sel; const u = last && last.units.find(x => x.id === S.v2dSel); if (u) view = centerOn(u, world, Math.max(view.k, 1.45)); paintMap2d(); } });
  $('t2dplanes').addEventListener('click', e => { const b = e.target.closest('[data-plane]'); if (!b) return; S.v2dPlane = b.dataset.plane; $('t2dplanes').dataset.html = ''; paintPlaneChips(); markEdges(); });
  $('t2d-zin').onclick = () => { const f = 1.4; if (wants3dEnter(view.k, f, !!deep3dCb)) return deep3dCb(); view = zoomAt(view, world, f, 0.5, 0.5); applyView(); };
  $('t2d-zout').onclick = () => { view = zoomAt(view, world, 1 / 1.4, 0.5, 0.5); applyView(); };
  $('t2d-zfit').onclick = () => { view = fitView(world); applyView(); };
  $('t2d-deep3d').onclick = () => { if (deep3dCb) deep3dCb(); };
  $('t2dcrumb').addEventListener('click', e => {
    const b = e.target.closest('.cb'); if (!b) return;
    const k = b.dataset.ckind, id = b.dataset.cid;
    if (k === 'root') { S.v2dSel = null; S.v2dLink = null; view = fitView(world); paintMap2d(); }
    else if (k === 'zone') { S.v2dSel = null; S.v2dLink = null; const z = last && last.zones.find(x => 'z-' + x.id === id); if (z) view = centerOn(z, world, 1.45); paintMap2d(); }
    else if (k === 'unit') { const u = last && last.units.find(x => x.id === id); if (u) { view = centerOn(u, world, 1.9); applyView(); } }
  });
  $('t2dminisvg').addEventListener('click', e => {
    if (!last) return;
    const zEl = e.target.closest('[data-zone]');
    if (zEl) { const z = last.zones.find(x => x.id === zEl.dataset.zone); if (z) { view = centerOn(z, world, Math.max(view.k, 1.35)); applyView(); return; } }
    const rect = $('t2dminisvg').getBoundingClientRect();
    const pt = worldFromMinimap(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, world);
    view = centerOn({ x: pt.x - 10, y: pt.y - 10, w: 20, h: 20 }, world, Math.max(view.k, 1.35)); applyView();
  });
  $('t2d-live').onclick = () => { tlPinned = null; paintTimeline(); };
  $('t2d-mk').addEventListener('click', e => {
    const b = e.target.closest('[data-tk]'); if (!b) return;
    tlPinned = b.dataset.tk;
    const tk = timelineTicks(tlEvents, Date.now()).find(x => String(x.id) === String(tlPinned));
    if (tk && tk.unit && last) { const u = last.units.find(x => x.id === tk.unit); if (u) { S.v2dLink = null; S.v2dSel = u.id; view = centerOn(u, world, Math.max(view.k, 1.55)); paintMap2d(); } }
    paintTimeline();
  });
  let drag = null; const ptrs = new Map(); let pinch = 0;
  map.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) { const ps = [...ptrs.values()]; pinch = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y); drag = null; return; }
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
  });
  map.addEventListener('pointermove', e => {
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2 && pinch > 0) {
      const ps = [...ptrs.values()], d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), rect = map.getBoundingClientRect();
      const cx = ((ps[0].x + ps[1].x) / 2 - rect.left) / Math.max(1, rect.width), cy = ((ps[0].y + ps[1].y) / 2 - rect.top) / Math.max(1, rect.height);
      view = zoomAt(view, world, d / pinch, cx, cy); pinch = d; applyView(); return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved) { drag.moved = true; map.classList.add('pan'); try { map.setPointerCapture(e.pointerId); } catch (_) {} }
    const rect = map.getBoundingClientRect();
    view = clampView({ ...view, x: drag.vx - (dx / Math.max(1, rect.width)) * view.w, y: drag.vy - (dy / Math.max(1, rect.height)) * view.h }, world);
    applyView();
  });
  const endDrag = e => {
    ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = 0;
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.moved) { justPanned = true; setTimeout(() => { justPanned = false; }, 0); }
    drag = null; map.classList.remove('pan');
  };
  map.addEventListener('pointerup', endDrag); map.addEventListener('pointercancel', endDrag);
  map.addEventListener('wheel', e => {
    e.preventDefault();
    const dy = Math.max(-240, Math.min(240, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY)), f = Math.exp(-dy * 0.0018);
    if (wants3dEnter(view.k, f, !!deep3dCb)) { deep3dCb(); return; }
    const rect = map.getBoundingClientRect();
    view = zoomAt(view, world, f, (e.clientX - rect.left) / Math.max(1, rect.width), (e.clientY - rect.top) / Math.max(1, rect.height));
    applyView();
  }, { passive: false });
  map.addEventListener('dblclick', e => {
    const uEl = e.target.closest('.pi'), zEl = e.target.closest('.pz');
    if (uEl && last) {
      const u = last.units.find(x => x.id === uEl.dataset.id);
      if (u && lodOf(view.k) >= 2 && deep3dCb) { S.v2dSel = u.id; deep3dCb(); return; }
      if (u) { S.v2dLink = null; S.v2dSel = u.id; view = centerOn(u, world, 1.9); paintMap2d(); return; }
    }
    if (zEl && last) { const z = last.zones.find(x => x.id === zEl.dataset.zone); if (z) { view = centerOn(z, world, 1.45); applyView(); return; } }
    const rect = map.getBoundingClientRect();
    view = zoomAt(view, world, 1.45, (e.clientX - rect.left) / Math.max(1, rect.width), (e.clientY - rect.top) / Math.max(1, rect.height));
    applyView();
  });
  map.addEventListener('click', e => pick(e.target));
  map.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e.target); } });
  map.addEventListener('pointerover', e => { const l = e.target.closest('.pe'); if (l) { hover(l.dataset.id); showTip(l, e); } });
  map.addEventListener('pointermove', e => { if (!$('t2dtip').hidden) moveTip(e); });
  map.addEventListener('pointerout', e => { const l = e.target.closest('.pe'); if (l && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.pe') === l)) { hover(null); $('t2dtip').hidden = true; } });
  const det = $('t2ddetail');  // the panel's link list: hover or focus a link to see it on the map, press it for its card
  det.addEventListener('pointerover', e => { const b = e.target.closest('[data-link]'); if (b) hover(b.dataset.link); });
  det.addEventListener('pointerout', e => { if (e.target.closest('[data-link]')) hover(null); });
  det.addEventListener('focusin', e => { const b = e.target.closest('[data-link]'); hover(b ? b.dataset.link : null); });
  det.addEventListener('click', e => {
    const b = e.target.closest('[data-link]'), p = e.target.closest('[data-pick]');
    if (b) { S.v2dSel = null; S.v2dLink = b.dataset.link; hover(null); paintMap2d(); $('t2d-x')?.focus(); }
    else if (p) { S.v2dLink = null; S.v2dSel = p.dataset.pick; const u = last && last.units.find(x => x.id === S.v2dSel); if (u) view = centerOn(u, world, Math.max(view.k, 1.45)); paintMap2d(); }
  });
  $('t2dwrap').addEventListener('click', e => { if (S.v2dLegend && !e.target.closest('#t2dlegend, #t2d-leg')) setMapLegend(false); });
  $('t2dwrap').addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); $('t2d-zin').click(); return; }
    if (e.key === '-') { e.preventDefault(); $('t2d-zout').click(); return; }
    if (e.key === '0') { e.preventDefault(); $('t2d-zfit').click(); return; }
    if (view.k > 1.02 && !e.target.closest('.pi') && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
      e.preventDefault();
      const step = 0.14;
      view = panBy(view, world, e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
      applyView(); return;
    }
    if (e.key !== 'Escape') return;
    if (S.v2dSel || S.v2dLink) { e.stopPropagation(); S.v2dSel = null; S.v2dLink = null; paintMap2d(); }
    else if (S.v2dLegend) { e.stopPropagation(); setMapLegend(false); $('t2d-leg')?.focus(); }
    else if (Math.abs(view.k - 1) > 0.02) { e.stopPropagation(); view = fitView(world); applyView(); }
  });
  let ro = orient; window.addEventListener('resize', () => { if (S.v2d && (narrow() ? 'v' : 'h') !== ro) { ro = narrow() ? 'v' : 'h'; clearMapPackets(); paintMap2d(); } });
}
