import { S } from './state.js';
import { $, H, esc } from './util.js';
import { selectTab } from './shell.js';
import { setChip } from './governor.js';
import { eyeBase, firstSentence, groupCounts, scenarioGroup } from './testrunmodel.js';
import { paintRunEye, paintPreview } from './testrun.js';
import { paintRun } from './runlayer.js';

export function scnOpen(on) { if (on) selectTab('run'); }  // the Scenarios drawer became the Test run workspace (issue 509)
export async function runChip() {
  clearTimeout(S.chipTimer);
  try {
    const s = await (await fetch('/api/scenarios/run')).json(), c = $('c-run');
    c.hidden = !s.running;
    if (s.running) { const done = s.steps.filter(x => x.status !== 'pending').length; setChip('c-run', 'warn', '▶', `${s.name} running ${done}/${s.steps.length}`); c.onclick = () => scnOpen(true); }
    if (s.running && !(S.trLast && S.trLast.running)) poll();  // a run started in another tab: follow it every second (Test run and the run layer)
  } catch (e) { /* offline: the connection chip already says so */ }
  S.chipTimer = setTimeout(runChip, document.hidden ? 15000 : 3000);
}


let scnList = [], scnGroup = 'all';  // the library and the chip chosen (D2); the text filter is kept beside it
export async function loadScenarios() {
  const list = scnList = await (await fetch('/api/scenarios')).json();
  $('list').innerHTML = list.map(s =>
    `<li class="scn" data-name="${esc(s.name)}" data-group="${scenarioGroup(s.targets)}" data-q="${esc((s.name + ' ' + s.description).toLowerCase())}"><button type="button" class="scnsel" data-name="${esc(s.name)}" aria-label="Show ${esc(s.name)}"><span class="hd"><b>${esc(s.name)}</b><span class="pbadge">${s.steps} ${s.steps === 1 ? 'step' : 'steps'}</span></span><span class="scnd">${esc(firstSentence(s.description))}</span></button>
     <button class="btn" data-name="${esc(s.name)}" aria-label="Play ${esc(s.name)}">▶ Play</button></li>`).join('') || '<li class="dim">No scenarios found.</li>';
  document.querySelectorAll('#list .btn').forEach(b => b.onclick = () => play(b.dataset.name));
  document.querySelectorAll('#list .scnsel').forEach(b => b.onclick = () => selectScenario(b.dataset.name));
  paintGroups();
  filterScenarios();
  poll();
}
function paintGroups() {  // one chip per group with its count; "All" first; the text filter narrows inside the chosen group
  $('scngroups').innerHTML = [['all', 'All', scnList.length], ...groupCounts(scnList)].map(([k, l, n]) =>
    `<button type="button" class="btn small trchip" data-group="${k}" aria-pressed="${k === scnGroup}">${esc(l)} <span class="dim">${n}</span></button>`).join('');
  $('scngroups').querySelectorAll('[data-group]').forEach(b => b.onclick = () => { scnGroup = b.dataset.group; paintGroups(); filterScenarios(); });
}
export function filterScenarios() {
  const q = $('scnq').value.trim().toLowerCase();
  document.querySelectorAll('#list .scn').forEach(li => { li.hidden = (scnGroup !== 'all' && li.dataset.group !== scnGroup) || (!!q && !(li.dataset.q || li.textContent.toLowerCase()).includes(q)); });
}
export async function selectScenario(name) {  // what the scenario will do, and which steps only the CLI can do, before anything runs (U7)
  const r = await fetch(`/api/scenarios/${encodeURIComponent(name)}`);
  if (!r.ok) { $('runpanel').hidden = false; $('runnote').innerHTML = `<div class="notice">${esc((await r.json()).detail)}</div>`; return; }
  S.trPrev = await r.json();
  if (S.runHidden === `preview:${name}`) S.runHidden = '';  // picked again: its preview is back on the diagram
  poll();
}
export async function play(name) {
  scnOpen(true);
  if (!S.trPrev || S.trPrev.name !== name) await selectScenario(name);
  const r = await fetch(`/api/scenarios/${encodeURIComponent(name)}/run?speed=${$('speed').value}${$('trace').checked ? '&trace=1' : ''}`, { method: 'POST', headers: H });
  if (!r.ok) { $('runpanel').hidden = false; $('runnote').innerHTML = `<div class="notice">${esc((await r.json()).detail)}</div>`; return; }
  S.trRun = { name, startedAt: new Date().toISOString(), finishedAt: null, speed: +$('speed').value, base: eyeBase(S.flowSnap), end: null };  // counters at Play: the report shows the difference
  poll();
}
export async function stopRun() { await fetch('/api/scenarios/stop', { method: 'POST', headers: H }); }
export async function poll() {
  clearTimeout(S.pollTimer);
  const s = await (await fetch('/api/scenarios/run')).json();
  document.querySelectorAll('#list .btn').forEach(b => { b.disabled = !!s.running; });
  const shown = S.trPrev ? S.trPrev.name : s.name;
  document.querySelectorAll('#list .scn').forEach(li => { li.classList.toggle('active', !!s.running && li.dataset.name === s.name); li.classList.toggle('sel', li.dataset.name === shown); });
  if (s.name && (!S.trPrev || (s.running && S.trPrev.name !== s.name))) {  // a run started elsewhere (CLI, another tab): show it
    const r = await fetch(`/api/scenarios/${encodeURIComponent(s.name)}`); if (r.ok) S.trPrev = await r.json();
  }
  if (S.trRun && S.trRun.name === s.name && !s.running && !S.trRun.finishedAt) { S.trRun.finishedAt = new Date().toISOString(); S.trRun.end = eyeBase(S.flowSnap) && { ...eyeBase(S.flowSnap), reachable: { ...S.flowSnap.reachable } }; }
  S.trLast = s;
  paintPreview(s);
  paintRunEye();
  paintRun();
  if (s.running) S.pollTimer = setTimeout(poll, 1000);
}

// `/#run=NAME` (a link from the help's scenario cards, issue 1045): open Test run with that scenario picked, never played.
export function runFromHash(hash) {
  const m = String(hash || '').match(/^#run=([a-z0-9][a-z0-9-]*)$/);
  return m ? m[1] : null;
}
function openFromHash() {
  const name = runFromHash(location.hash);
  if (!name) return;
  scnOpen(true);
  selectScenario(name);
}

export function init2() {
  $('scnq').oninput = filterScenarios;
  openFromHash();
  window.addEventListener('hashchange', openFromHash);
}
