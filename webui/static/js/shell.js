import { S } from './state.js';
import { $ } from './util.js';
import { startAnalysis, stopAnalysis, leaveTraffic } from './analysis.js';
import { dockWide, paintReach } from './inspector.js';
import { paintConnections } from './connections.js';
import { paintLab } from './lab.js';
import { closeFlow, openFlow } from './flowfeed.js';
import { paintTraffic } from './traffic.js';
import { paintHome } from './home.js';
import { syncM3d, syncM3dTheme } from './m3d.js';
import { loadCluster, pauseCluster, resumeCluster } from './cluster.js';
import { closeGov, openGov } from './governor.js';
import { loadScenarios, poll, runChip } from './scenarios.js';
import { paintRunEye } from './testrun.js';

// Top menu: a disclosure (button + aria-expanded + list of buttons), closed by Escape, an outside click or choosing an item.
export function setMenu(open, refocus) {
  $('menu').hidden = !open; $('menubtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) { if (innerWidth <= 860) $('menu').style.top = ($('menubtn').getBoundingClientRect().bottom) + 'px'; $('menu').querySelector('.menuitem').focus(); }
  else if (refocus) $('menubtn').focus();
}

// The Topology tab shows the 3D view or the list (nodes and services, the node panel); the switcher's buttons are wired in m3d.js (ADR 0092).
export function paintViewSeg() {
  for (const [id, on] of [['vw-3d', !!S.m3d], ['vw-2d', !!S.v2d], ['vw-list', !S.m3d && !S.v2d]]) $(id).setAttribute('aria-pressed', on);
}

// theme: dark first (Midnight) until a choice is remembered; Auto follows the system; storage may be refused
export const THEMES = ['auto', 'light', 'dark', 'midnight', 'dim'],
  THEME_ICON = { auto: '◐ Auto', light: '☀ Light', dark: '☾ Dark', midnight: '✦ Midnight', dim: '☁ Dim' };
export function setTheme(t) {
  if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = t;
  $('theme').textContent = THEME_ICON[t]; $('theme').setAttribute('aria-label', `Colour theme: ${t}. Press to change.`); $('theme').dataset.t = t;
  try { localStorage.setItem('workbench-theme', t); } catch (e) { /* private mode: not remembered */ }
  syncM3dTheme();
}
// tabs: the live traffic feed runs only while its tab and the page are visible
export const TABS = ['home', 'run', 'nodes', 'traffic', 'conn', 'lab'];  // 'lab' is hidden until a config lab exists (W-10)
export function selectTab(t, focus) {
  TABS.forEach(k => { const on = k === t; $('tab-' + k).hidden = !on; $('tb-' + k).setAttribute('aria-selected', on); $('tb-' + k).tabIndex = on ? 0 : -1; });
  $('main').dataset.tab = t; document.querySelector('.shell').dataset.tab = t;  // the left tiles show on Overview only (B2, #861)
  if (focus) $('tb-' + t).focus();
  if ((t === 'run' || t === 'nodes' || t === 'traffic') && !document.hidden) openFlow(); else closeFlow();  // the run's Client's eye reads the same counters
  if (t === 'conn') paintConnections();
  if (t === 'lab') paintLab();
  if (t === 'home') paintHome();
  if (t === 'run') paintRunEye();
  if (t === 'traffic') paintTraffic();
  if (!document.hidden) startAnalysis(); else stopAnalysis();  // sampled from page load, so a rate exists when Traffic opens (it needs two readings)
  if (t !== 'traffic') leaveTraffic();
  syncM3d();
  try { sessionStorage.setItem('workbench-tab', t); } catch (e) { /* not remembered */ }
}

export function init() {
  $('menubtn').onclick = () => setMenu($('menu').hidden);
  $('menu').addEventListener('click', e => { if (e.target.closest('.menuitem')) setMenu(false); });  // the item's own handler opens its sheet
  document.addEventListener('click', e => { if (!$('menu').hidden && !e.target.closest('.menuwrap')) setMenu(false); });
  document.addEventListener('keydown', e => {
    if ($('menu').hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(false, true); return; }
    const items = [...$('menu').querySelectorAll('.menuitem')], i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
    if (e.key === 'Tab' && !e.shiftKey && i === items.length - 1) setMenu(false);  // tabbing past the last item leaves the menu
  }, true);

}

export function init2() {
  if (dockWide()) paintReach();
  $('theme').onclick = () => setTheme(THEMES[(THEMES.indexOf($('theme').dataset.t || 'auto') + 1) % THEMES.length]);
  let savedTheme = 'midnight'; try { savedTheme = localStorage.getItem('workbench-theme') || 'midnight'; } catch (e) { /* default */ }
  setTheme(THEMES.includes(savedTheme) ? savedTheme : 'midnight');

}

export function init3() {
  TABS.forEach((k, i) => {
    $('tb-' + k).onclick = () => selectTab(k);
    $('tb-' + k).onkeydown = e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); const vis = TABS.filter(x => !$('tb-' + x).hidden); selectTab(vis[(vis.indexOf(k) + d + vis.length) % vis.length], true); } };
  });
  // start
  loadCluster(); runChip(); loadScenarios(); poll();
  let savedTab = 'nodes'; try { savedTab = sessionStorage.getItem('workbench-tab') || 'nodes'; } catch (e) { /* default */ }  // the tool opens on the Topology dashboard (issue 1055); the Overview is a tab away
  selectTab(TABS.includes(savedTab) && !$('tb-' + savedTab).hidden ? savedTab : 'nodes');
  // the live feed is only worth its CPU while the page is visible
  document.addEventListener('visibilitychange', () => { if (document.hidden) { closeGov(); pauseCluster(); } else { openGov(); resumeCluster(); } if (document.hidden || ($('tab-nodes').hidden && $('tab-traffic').hidden && $('tab-run').hidden)) closeFlow(); else openFlow(); if (document.hidden) stopAnalysis(); else startAnalysis(); });

}
