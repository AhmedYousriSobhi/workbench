import { S } from './state.js';
import { $ } from './util.js';
import { paintViewSeg } from './shell.js';
import { M3D_NOTE, canDraw3d, frameWanted, prefOf, want3d } from './m3dmodel.js';

// The 3D topology is the Topology tab's default view: the same /3d page, framed. The Circuit and the classic diagram stay
// behind the other two buttons until the native rewrite replaces them (issue 1052).
const SRC = '/3d?embed=1';

export function syncM3d() {  // load the frame while it is wanted, drop it otherwise (frees the WebGL context)
  const f = $('m3dframe'), want = frameWanted(S.m3d, $('main').dataset.tab, document.hidden);
  const have = f.getAttribute('src') === SRC;
  if (want && !have) f.setAttribute('src', SRC); else if (!want && have) f.removeAttribute('src');
}

export function setM3d(on, remember = true) {
  S.m3d = !!on && S.webgl;
  $('trafficpanel').toggleAttribute('data-m3d', S.m3d); $('m3dwrap').hidden = !S.m3d;
  if (remember && S.webgl) try { localStorage.setItem('workbench-m3d', S.m3d ? 'on' : 'off'); } catch (e) { /* not remembered */ }
  paintViewSeg(); syncM3d();
  window.dispatchEvent(new Event('resize'));
}

export function init() {
  S.webgl = canDraw3d();
  let stored = null, visit = null; try { stored = localStorage.getItem('workbench-m3d'); visit = sessionStorage.getItem('workbench-circuit'); } catch (e) { /* default */ }
  const pref = prefOf(stored, visit);
  const b = $('vw-3d');
  if (!S.webgl) { b.disabled = true; b.title = M3D_NOTE; $('m3dnote').textContent = M3D_NOTE; $('m3dnote').hidden = false; }
  b.onclick = () => setM3d(true);
  for (const id of ['vw-cv', 'vw-iso']) $(id).addEventListener('click', () => setM3d(false));
  document.addEventListener('visibilitychange', syncM3d);
  setM3d(want3d(S.webgl, pref), false);
}
