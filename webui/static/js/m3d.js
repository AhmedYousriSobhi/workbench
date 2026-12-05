import { S } from './state.js';
import { $ } from './util.js';
import { paintViewSeg } from './shell.js';
import { loadCluster } from './cluster.js';
import { showNode } from './node.js';
import { M3D_NOTE, PLANE3D, SCENE_TRAFFIC, cableOf, canDraw3d, exitTimeoutMs, frameWanted, from3d, measuredCables, navMode, pagePolarity, prefOf, to3d, transitionPlan, viewOf } from './m3dmodel.js';
import { paintMap2d, onDeep3d } from './topoplan.js';
import { topoSig } from './topomodel.js';
import { edgeRates, flowEdgeId } from './toporoute.js';

// The 3D topology is the Topology tab's default view. It is mounted in a shadow root (the page's CSS, ids and shortcuts and the model's never
// meet) while it is wanted and disposed when not, so the page holds one WebGL context at most. The Circuit and the classic diagram stay behind
// the list (nodes, services, the node panel) behind the other button, and in its place without WebGL (ADR 0092, issue 1054).
const BASE = '/static/model3d/', FAIL_NOTE = 'The 3D view could not start in this browser. Showing the list.';
// One data layer: the scene reads the page's own cluster snapshot and governor status instead of polling them again (it still polls Slurm
// stats and traffic, which the page reads only on demand). The page polls the cluster every 2 s while the scene is mounted (4 s otherwise).
// The shared choices (issue 1055): the part chosen in the scene becomes the map's and the list's selection (S.v2dSel, in the map's ids), and a
// cable is drawn measured only when its graph edge is (m3dmodel.js), the same evidence the 2D map shows.
let measured = new Set();
let mountFrom2d = false, leaving = false;
const FEED = { cluster: () => S.lastCl, gov: () => S.lastGov, refresh: () => loadCluster(), measured: id => measured.has(id),
  from2d: () => mountFrom2d,
  pageTheme: () => pagePolarity(document.documentElement.dataset.theme, typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches),
  onZoomOutTo2d: () => { if (S.m3d && !leaving) setView('2d'); },
  onSelect: id => { S.v2dSel = from3d(id); S.v2dLink = null; } };
let handle = null, tok = 0, up = false, viewHome = null, seat = 'list', mountSig = '', pendingSig = '', pendingN = 0;

function seatSwitcher(where) {  // the 3D | 2D | List switcher lives in the scene's top bar while 3D is the view, in the map's bar for 2D, in the view row otherwise
  const seg = $('viewseg');
  if (where === '3d') { $('m3dhold')?.remove(); seg.slot = 'views'; $('m3dhost').append(seg, linksChip(), archBtn(), fullBtn()); paintLinks3d(); }
  else { $('m3dhold')?.remove(); seg.removeAttribute('slot'); $('m3dfs')?.remove(); $('m3darch')?.remove(); $('m3dlinks')?.remove(); (where === '2d' ? $('t2dbar') : viewHome).prepend(seg); }
}

function holdSwitcher() {  // keep 3D | 2D | List visible and clickable above the ghost while the shadow root fetches and mounts
  const seg = $('viewseg');
  $('m3dfs')?.remove(); $('m3darch')?.remove(); $('m3dlinks')?.remove();
  seg.removeAttribute('slot');
  let h = $('m3dhold');
  if (!h) { h = document.createElement('div'); h.id = 'm3dhold'; h.className = 'm3dhold'; $('m3dwrap').append(h); }
  h.append(seg);
  seat = 'hold';
}

function fullBtn() {  // the scene alone: the browser's full screen on the box (Esc leaves it); it hides the page header and menu too
  let b = $('m3dfs'); if (b) return b;
  b = document.createElement('button'); b.id = 'm3dfs'; b.type = 'button'; b.className = 'btn small'; b.slot = 'views';
  b.textContent = '⛶'; b.title = 'Full screen: the scene alone (Esc leaves)'; b.setAttribute('aria-label', 'Show the 3D view full screen');
  b.onclick = () => { const w = $('m3dwrap'); if (document.fullscreenElement) document.exitFullscreen(); else if (w.requestFullscreen) w.requestFullscreen().catch(() => {}); };
  return b;
}

function archBtn() {  // the cluster architecture (what the cluster is made of), one click from the scene (issue 1055)
  let b = $('m3darch'); if (b) return b;
  b = document.createElement('button'); b.id = 'm3darch'; b.type = 'button'; b.className = 'btn small'; b.slot = 'views';
  b.textContent = 'Architecture'; b.title = 'Choose the nodes, login nodes and parts of this cluster'; b.onclick = () => $('planbtn').click();
  return b;
}

function linksChip() {  // the same link words as the 2D map, in the scene's top bar: how many links are measured, declared, and busy now
  let c = $('m3dlinks'); if (c) return c;
  c = document.createElement('span'); c.id = 'm3dlinks'; c.className = 'm3dlinks small'; c.slot = 'views';
  c.title = 'A lit cable core is measured (something counts it); a dashed, dim one is declared wiring and never shows traffic. Busy: carried requests in the last 10 s.';
  return c;
}
export function paintLinks3d() {
  const c = $('m3dlinks'); if (!c) return;
  const edges = ((S.lastCl && S.lastCl.graph) || {}).edges || [], ids = new Set(edges.filter(e => e.plane !== 'faults').map(e => e.id)), m = new Set(edges.filter(e => e.measured && e.plane !== 'faults').map(e => e.id));
  const busy = Object.values(edgeRates(S.trHist, edges, Date.now())).filter(r => r.n).length;
  c.textContent = `━ ${m.size} measured · ┅ ${ids.size - m.size} declared · ${busy ? busy + ' busy' : 'quiet'}`;
}
// What the 2D map and the list chose, shown in the scene: the same part selected (and flown to), the plane or link in focus.
export function shareTo3d() {
  if (!handle) return;
  handle.focus(to3d(S.v2dSel));
  handle.emph({ plane: S.v2dPlane && S.v2dPlane !== 'all' ? PLANE3D[S.v2dPlane] : null, cable: S.v2dLink ? cableOf(S.v2dLink) : null });
}
export function syncM3dTheme() {
  if (handle && handle.syncPageTheme) handle.syncPageTheme(FEED.pageTheme());
}
// The page's flow feed in the scene: a request the counters saw on a measured link the scene draws as a cable pulses it (the scene's own traffic
// poll already pulses the HTTP mocks). The fault injector and declared links never pulse.
export function m3dFlow(events) {
  paintLinks3d();
  if (!handle || !S.lastCl) return;
  const edges = (S.lastCl.graph || {}).edges || [];
  for (const ev of events || []) { const c = cableOf(flowEdgeId(ev, edges)); if (c && !SCENE_TRAFFIC.has(c)) handle.pulse(c, (ev.err | 0) > 0); }
}

function css(sh) {  // the stylesheet must be loaded before the model measures its box
  return new Promise(res => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = BASE + 'model3d.css'; l.onload = l.onerror = () => res(); sh.append(l); });
}

async function start() {
  const my = ++tok, host = $('m3dhost'), sh = host.shadowRoot || host.attachShadow({ mode: 'open' }), from2d = mountFrom2d;
  $('m3dwrap').dataset.busy = '1';  // the box says so while the model builds
  sh.replaceChildren(); host.classList.add('native');
  const [html] = await Promise.all([fetch('/3d', { credentials: 'same-origin' }).then(r => r.text()), css(sh)]);
  if (my !== tok) return;
  const app = new DOMParser().parseFromString(html, 'text/html').getElementById('app');
  sh.append(document.importNode(app, true));
  const slot = document.createElement('slot'); slot.name = 'views'; sh.querySelector('#crumb').after(slot);
  seat = '3d'; seatSwitcher('3d');
  let h; mountSig = topoSig(S.lastCl); measured = measuredCables(S.lastCl && S.lastCl.graph);
  try { h = await (await import(BASE + 'app.js')).mount(sh, host, FEED); }
  catch (e) { if (my !== tok) return; throw e; }  // left while it was building: the half-made mount fails on its own cleared markup, which is not a failure to start
  if (my !== tok) { h.dispose(); return; }  // the view was left while it was starting
  handle = h; S.m3dLive = true; mountFrom2d = false; delete $('m3dwrap').dataset.busy;
  if (from2d && moving()) {
    handle.emph({ plane: S.v2dPlane && S.v2dPlane !== 'all' ? PLANE3D[S.v2dPlane] : null, cable: S.v2dLink ? cableOf(S.v2dLink) : null });
    handle.enterFrom2d(to3d(S.v2dSel), 650);
    settleGhost();
  } else {
    shareTo3d(); settleGhost();
  }
}

function stop() {
  $('m3dghost')?.remove(); $('m3dhold')?.remove(); tok++; leaving = false; mountFrom2d = false; S.m3dLive = false; delete $('m3dwrap').dataset.busy;
  if (handle) { handle.dispose(); handle = null; }
  const sh = $('m3dhost').shadowRoot; if (sh) sh.replaceChildren();
}

let navPref = null;
export function paintNav() {  // the navigation shrinks to icons while the 3D view needs the width (it opens over the page on hover or focus)
  const mode = navMode(navPref, $('main').dataset.tab, S.m3d || S.v2d), t = $('navtoggle');
  document.querySelector('.shell').dataset.nav = mode;
  t.setAttribute('aria-pressed', mode === 'rail'); t.title = mode === 'rail' ? 'Keep the menu open' : 'Shrink the menu to icons';
  t.querySelector('.ic').textContent = mode === 'rail' ? '»' : '«'; t.querySelector('.navtxt').textContent = mode === 'rail' ? 'Keep menu open' : 'Shrink menu';
}

// The scene is built once from the cluster it finds, so when the cluster changes shape (nodes applied or removed, a part built or dropped) it is
// built again: after the same new shape has been seen twice in a row (a rebuild reports nodes one after another), and never from an empty snapshot.
export function checkTopology() {
  paintLinks3d();
  if (!up || !S.m3dLive || leaving) return;
  const sig = topoSig(S.lastCl);
  if (!sig || sig === mountSig) { pendingSig = ''; pendingN = 0; return; }
  pendingN = sig === pendingSig ? pendingN + 1 : 1; pendingSig = sig;
  if (pendingN < 2) return;
  pendingSig = ''; pendingN = 0; up = false; stop(); up = true; start().catch(failed);
}

export function syncM3d() {
  paintNav();  // mount while wanted, dispose otherwise (frees the WebGL context)
  const tab = $('main').dataset.tab;
  if (leaving) {
    if (tab !== 'nodes') {
      leaving = false; up = false; stop();
      seat = '2d'; seatSwitcher('2d');
      $('m3dwrap').hidden = true; $('t2dwrap').hidden = false; paintMap2d();
    }
    return;
  }
  const want = frameWanted(S.m3d, tab);
  if (want && !up) { up = true; start().catch(failed); } else if (!want && up) { up = false; stop(); }
}

// Coordinated 2D <-> 3D morph (issue 1058). 2D to 3D: the flat map stays pinned while the scene mounts at top-down with no block drop,
// cross-fades once the first WebGL frame renders, and tilts down to isometric; 3D to 2D: the scene tilts up to top-down, cross-fades into
// the flat map, and then disposes WebGL. Never a second WebGL context; instant cut with reduced motion.
const moving = () => !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
function raiseGhost() {
  $('m3dghost')?.remove();
  const svg = $('t2dmap'); if (!moving() || !svg || !svg.querySelector('.pi')) return;
  const g = document.createElement('div'), c = svg.cloneNode(true);
  g.id = 'm3dghost'; g.className = 'm3dghost'; g.setAttribute('aria-hidden', 'true');
  c.removeAttribute('id'); c.querySelectorAll('[id]').forEach(el => el.removeAttribute('id')); c.querySelectorAll('[tabindex]').forEach(el => el.removeAttribute('tabindex'));
  g.append(c); $('m3dwrap').append(g);
}
function settleGhost() {
  const g = $('m3dghost'); if (!g) return;
  if (!moving()) { g.remove(); return; }
  requestAnimationFrame(() => g.classList.add('go'));
  setTimeout(() => g.remove(), 280);
}
function flatten(from) {
  const w = $('t2dwrap'); if (!moving()) return;
  w.classList.remove('t2denter', 'from3d'); void w.offsetWidth; w.classList.add('t2denter'); if (from === '3d') w.classList.add('from3d');
  clearTimeout(w._enter); w._enter = setTimeout(() => w.classList.remove('t2denter', 'from3d'), 320);
}

function failed(e) {  // WebGL refused after all (the probe passed but the context could not be made): one line, back to the Circuit
  console.error('The 3D view could not start:', e && e.stack || e);
  $('m3dghost')?.remove(); $('m3dhold')?.remove(); up = false; stop(); S.webgl = false; $('vw-3d').disabled = true; $('vw-3d').title = FAIL_NOTE;
  onDeep3d(null); if ($('t2d-deep3d')) $('t2d-deep3d').hidden = true;
  $('m3dnote').textContent = FAIL_NOTE; $('m3dnote').hidden = false; setView('2d', false);
}

export function setM3d(on, remember = true) { setView(on ? '3d' : 'list', remember); }  // kept for the callers that only know "3D or the list"

export function setView(v, remember = true) {
  const was = leaving ? '2d' : (S.m3d ? '3d' : S.v2d ? '2d' : 'list');
  if (was === 'list' && S.openNode && !$('nodepane').hidden) S.v2dSel = 'n-' + S.openNode;  // the node open in the list stays chosen on the map and in the scene
  const target = v === '3d' && !S.webgl ? '2d' : v;
  const plan = transitionPlan(was, target, !moving());

  if (target === '3d' && leaving && up && handle) {
    tok++; leaving = false; S.m3d = true; S.v2d = false;
    if (remember) try { localStorage.setItem('workbench-m3d', 'on'); } catch (e) { /* not remembered */ }
    if (seat !== '3d') { seat = '3d'; seatSwitcher('3d'); }
    handle.emph({ plane: S.v2dPlane && S.v2dPlane !== 'all' ? PLANE3D[S.v2dPlane] : null, cable: S.v2dLink ? cableOf(S.v2dLink) : null });
    handle.enterFrom2d(to3d(S.v2dSel), 450);
    paintViewSeg(); paintNav();
    window.dispatchEvent(new Event('resize'));
    return;
  }

  if (plan === 'morph-out' && up && handle && !$('m3dghost')) {
    leaving = true; const my = ++tok, waitMs = 260;
    S.m3d = false; S.v2d = true;
    if (remember) try { localStorage.setItem('workbench-m3d', '2d'); } catch (e) { /* not remembered */ }
    paintViewSeg();
    Promise.race([handle.tiltToFlat(waitMs), new Promise(r => setTimeout(r, exitTimeoutMs(waitMs)))]).then(() => {
      if (my !== tok) return;
      leaving = false; up = false; stop();
      seat = '2d'; seatSwitcher('2d');
      $('trafficpanel').toggleAttribute('data-m3d', true); $('m3dwrap').hidden = true; $('t2dwrap').hidden = false;
      flatten('3d'); paintMap2d(); paintNav();
      window.dispatchEvent(new Event('resize'));
    });
    return;
  }

  if (leaving) { leaving = false; tok++; }
  S.m3d = target === '3d'; S.v2d = target === '2d';
  const now = S.m3d ? '3d' : S.v2d ? '2d' : 'list';
  if (now === '3d' && !up) {
    mountFrom2d = plan === 'morph-in';
    if (mountFrom2d) raiseGhost();
    holdSwitcher();
  } else if (now !== seat) {
    seat = now; seatSwitcher(now);
  }
  $('trafficpanel').toggleAttribute('data-m3d', S.m3d || S.v2d); $('m3dwrap').hidden = !S.m3d; $('t2dwrap').hidden = !S.v2d;
  if (now === '2d' && was !== '2d' && plan !== 'cut') flatten(was);
  if (now === 'list' && was !== 'list' && S.v2dSel && S.v2dSel.startsWith('n-')) showNode(S.v2dSel.slice(2));  // and the other way: the chosen node opens in the list
  if (remember) try { localStorage.setItem('workbench-m3d', now === '3d' ? 'on' : now === '2d' ? '2d' : 'off'); } catch (e) { /* not remembered */ }
  paintViewSeg(); syncM3d(); paintMap2d();
  window.dispatchEvent(new Event('resize'));
}

export function init() {
  S.webgl = canDraw3d(); viewHome = $('viewseg').parentElement;
  let stored = null; try { stored = localStorage.getItem('workbench-m3d'); } catch (e) { /* default */ }
  const pref = prefOf(stored), b = $('vw-3d');
  if (!S.webgl) { b.disabled = true; b.title = M3D_NOTE; $('m3dnote').textContent = M3D_NOTE; $('m3dnote').hidden = false; }
  else { onDeep3d(() => { if (S.webgl) setView('3d'); }); if ($('t2d-deep3d')) $('t2d-deep3d').hidden = false; }
  b.onclick = () => setView('3d');
  $('vw-2d').onclick = () => setView('2d');
  try { navPref = localStorage.getItem('workbench-nav'); } catch (e) { /* auto */ }
  $('navtoggle').onclick = () => {
    navPref = document.querySelector('.shell').dataset.nav === 'rail' ? 'open' : 'rail';
    try { localStorage.setItem('workbench-nav', navPref); } catch (e) { /* not remembered */ }
    paintNav(); window.dispatchEvent(new Event('resize'));
  };
  $('vw-list').onclick = () => setM3d(false);
  document.addEventListener('visibilitychange', syncM3d);
  setView(viewOf(S.webgl, pref), false);
}
