import { S } from './state.js';
import { $ } from './util.js';
import { paintViewSeg } from './shell.js';
import { loadCluster } from './cluster.js';
import { M3D_NOTE, canDraw3d, frameWanted, navMode, prefOf, viewOf } from './m3dmodel.js';
import { paintMap2d } from './topoplan.js';
import { topoSig } from './topomodel.js';

// The 3D topology is the Topology tab's default view. It is mounted in a shadow root (the page's CSS, ids and shortcuts and the model's never
// meet) while it is wanted and disposed when not, so the page holds one WebGL context at most. The Circuit and the classic diagram stay behind
// the list (nodes, services, the node panel) behind the other button, and in its place without WebGL (ADR 0092, issue 1054).
const BASE = '/static/model3d/', FAIL_NOTE = 'The 3D view could not start in this browser. Showing the list.';
// One data layer: the scene reads the page's own cluster snapshot and governor status instead of polling them again (it still polls Slurm
// stats and traffic, which the page reads only on demand). The page polls the cluster every 2 s while the scene is mounted (4 s otherwise).
const FEED = { cluster: () => S.lastCl, gov: () => S.lastGov, refresh: () => loadCluster() };
let handle = null, tok = 0, up = false, viewHome = null, seat = 'list', mountSig = '', pendingSig = '', pendingN = 0;

function seatSwitcher(where) {  // the 3D | 2D | List switcher lives in the scene's top bar while 3D is the view, in the map's bar for 2D, in the view row otherwise
  const seg = $('viewseg');
  if (where === '3d') { seg.slot = 'views'; $('m3dhost').append(seg, archBtn(), fullBtn()); }
  else { seg.removeAttribute('slot'); $('m3dfs')?.remove(); $('m3darch')?.remove(); (where === '2d' ? $('t2dbar') : viewHome).prepend(seg); }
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

function css(sh) {  // the stylesheet must be loaded before the model measures its box
  return new Promise(res => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = BASE + 'model3d.css'; l.onload = l.onerror = () => res(); sh.append(l); });
}

async function start() {
  const my = ++tok, host = $('m3dhost'), sh = host.shadowRoot || host.attachShadow({ mode: 'open' });
  $('m3dwrap').dataset.busy = '1';  // the box says so while the model builds
  sh.replaceChildren(); host.classList.add('native');
  const [html] = await Promise.all([fetch('/3d', { credentials: 'same-origin' }).then(r => r.text()), css(sh)]);
  const app = new DOMParser().parseFromString(html, 'text/html').getElementById('app');
  sh.append(document.importNode(app, true));
  const slot = document.createElement('slot'); slot.name = 'views'; sh.querySelector('#crumb').after(slot);
  let h; mountSig = topoSig(S.lastCl);
  try { h = await (await import(BASE + 'app.js')).mount(sh, host, FEED); }
  catch (e) { if (my !== tok) return; throw e; }  // left while it was building: the half-made mount fails on its own cleared markup, which is not a failure to start
  if (my !== tok) { h.dispose(); return; }  // the view was left while it was starting
  handle = h; S.m3dLive = true; delete $('m3dwrap').dataset.busy;
}

function stop() {
  tok++; S.m3dLive = false; delete $('m3dwrap').dataset.busy;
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
  if (!up || !S.m3dLive) return;
  const sig = topoSig(S.lastCl);
  if (!sig || sig === mountSig) { pendingSig = ''; pendingN = 0; return; }
  pendingN = sig === pendingSig ? pendingN + 1 : 1; pendingSig = sig;
  if (pendingN < 2) return;
  pendingSig = ''; pendingN = 0; up = false; stop(); up = true; start().catch(failed);
}

export function syncM3d() {
  paintNav();  // mount while wanted, dispose otherwise (frees the WebGL context)
  const want = frameWanted(S.m3d, $('main').dataset.tab);
  if (want && !up) { up = true; start().catch(failed); } else if (!want && up) { up = false; stop(); }
}

function failed(e) {  // WebGL refused after all (the probe passed but the context could not be made): one line, back to the Circuit
  console.error('The 3D view could not start:', e && e.stack || e);
  up = false; stop(); S.webgl = false; $('vw-3d').disabled = true; $('vw-3d').title = FAIL_NOTE;
  $('m3dnote').textContent = FAIL_NOTE; $('m3dnote').hidden = false; setView('2d', false);
}

export function setM3d(on, remember = true) { setView(on ? '3d' : 'list', remember); }  // kept for the callers that only know "3D or the list"

export function setView(v, remember = true) {
  S.m3d = v === '3d' && S.webgl; S.v2d = v === '2d';
  const now = S.m3d ? '3d' : S.v2d ? '2d' : 'list';
  if (now !== seat) { seat = now; seatSwitcher(now); }
  $('trafficpanel').toggleAttribute('data-m3d', S.m3d || S.v2d); $('m3dwrap').hidden = !S.m3d; $('t2dwrap').hidden = !S.v2d;
  if (remember) try { localStorage.setItem('workbench-m3d', now === '3d' ? 'on' : now === '2d' ? '2d' : 'off'); } catch (e) { /* not remembered */ }
  paintViewSeg(); syncM3d(); paintMap2d();
  window.dispatchEvent(new Event('resize'));
}

export function init() {
  S.webgl = canDraw3d(); viewHome = $('viewseg').parentElement;
  let stored = null; try { stored = localStorage.getItem('workbench-m3d'); } catch (e) { /* default */ }
  const pref = prefOf(stored), b = $('vw-3d');
  if (!S.webgl) { b.disabled = true; b.title = M3D_NOTE; $('m3dnote').textContent = M3D_NOTE; $('m3dnote').hidden = false; }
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
