import { servicesCount } from './servicecount.js';
import { S } from './state.js';
import { $, esc, setHTML, setText } from './util.js';
import { attentionItems, labChipText } from './homemodel.js';
import { paintHome } from './home.js';

export const LEVELS = ['Normal', 'Watching', 'Throttling', 'Freezing', 'Stopping', 'Emergency'];
export const MEANING = ['Plenty of free memory. Nothing is being limited.',
  'Free memory is getting low. The governor is watching closely.',
  'Low-priority containers are being throttled.',
  'Memory is tight. Low-priority containers are frozen and reclaimed; no new work is admitted.',
  'Very low. Containers are being stopped to protect the host.', 'Critical. Only the essential services are kept alive.'];
export const ICON = { ok: '✓', failed: '✗', skipped: '↷', pending: '○' };
export const mem = [],
  psi = [];

export function setChip(id, kind, icon, text) {
  const c = $(id); c.className = 'pillchip ' + kind + (c.tagName === 'BUTTON' ? '' : ''); c.innerHTML = `<b aria-hidden="true">${icon}</b> ${esc(text)}`;
}
export function paintAttention() {
  const items = attentionItems(S.lastGov, S.lastCl, LEVELS);
  $('attn').innerHTML = items.length ? items.map(i => `<li><span class="ic ${i.kind}" aria-hidden="true">${i.icon}</span><span>${esc(i.text)}</span></li>`).join('')
    : '<li><span class="ic good" aria-hidden="true">✓</span><span>All clear. Nothing needs you right now.</span></li>';
  $('attn-h').textContent = items.length > 1 ? `Needs attention (${items.length})` : 'Needs attention';  // the band is one row wide; the count says when more scroll inside it
  const clear = !items.length;  // B5 (#861): all clear is a tick chip in the strip; the band is only there when something needs you
  $('attn').closest('.subbar').hidden = clear; $('c-attn').hidden = !clear;
  if (clear) setChip('c-attn', 'good', '✓', 'All clear');
  paintHome();
}
export function paintHealth(c) {
  S.lastCl = c;
  const sc = servicesCount(c.services), up = sc.up, all = sc.all;
  const bad = c.nodes.filter(n => n.state !== 'ok').length, nn = c.nodes.length, stackDown = sc.stackDown || all === 0;
  setChip('c-svc', stackDown ? 'bad' : up < all ? 'warn' : 'good', stackDown ? '✗' : up < all ? '▲' : '✓', stackDown ? 'Stack not running' : `Services ${sc.ratio}`);
  setChip('c-nodes', stackDown ? 'warn' : bad ? 'warn' : 'good', stackDown ? '–' : bad ? '▲' : '✓', stackDown ? 'Nodes unknown' : `Nodes ${nn - bad}/${nn} healthy`);
  paintAttention();
}
export function spark(id, arr, lo, hi) {
  const span = Math.max(hi - lo, 1e-9);
  const pts = arr.map((v, i) => `${(i / Math.max(arr.length - 1, 1)) * 120},${38 - ((v - lo) / span) * 36}`).join(' ');
  $(id).querySelector('polyline').setAttribute('points', pts);
  $(id).querySelector('polygon').setAttribute('points', arr.length ? `0,40 ${pts} 120,40` : '');
}
export function renderLog() {
  const lines = S.lastLog.filter(l => !$('onlyactions').checked || !l.startsWith('inventory:')).reverse();
  $('logcount').textContent = `(${lines.length})`;
  $('audit').textContent = lines.length ? lines.join('\n') : 'Nothing to show yet: the governor has taken no actions.';
}
export function render(st) {
  const live = $('conn'); live.className = st.ok ? 'live' : ''; setText(live.lastElementChild, st.ok ? 'live' : 'governor offline');
  const banner = $('banner');
  if (!st.ok) {
    banner.style.setProperty('--lv', 'var(--bad)'); banner.className = 'banner';
    setHTML(banner, '<i class="orb" aria-hidden="true"></i><div><b>Governor not reachable</b><span class="m">Start it with <code>./scripts/benchctl start</code> (no sudo). Optional boot service: <code>sudo ./scripts/install-governor.sh</code>.</span></div>');
    S.lastGov = null; $('c-lab').hidden = true; setChip('c-level', 'bad', '✗', 'Governor offline'); paintAttention();
    return;
  }
  const l = Math.min(st.level, 5);
  banner.style.setProperty('--lv', `var(--L${l})`); banner.className = 'banner' + (l === 0 ? ' calm' : '');
  setHTML(banner, `<i class="orb" aria-hidden="true"></i><div><b>L${l} · ${LEVELS[l]}${st.dry_run ? ' (dry-run: no actions taken)' : ''}</b><span class="m">${MEANING[l]}${st.violations.length ? ` ${st.violations.length} security finding(s).` : ''}</span></div>`);
  const gb = (st.mem_available || 0) / 2 ** 30;
  S.lastGov = st; setChip('c-level', l <= 1 ? 'good' : l <= 2 ? 'warn' : 'bad', l === 0 ? '✓' : l <= 2 ? '▲' : '✗', `L${l} ${LEVELS[l]}`);
  $('c-mem').textContent = gb.toFixed(1) + ' GB free'; paintAttention();
  $('mem').textContent = gb.toFixed(2) + ' GB'; $('psi').textContent = (st.psi_some ?? 0).toFixed(1) + ' %';
  mem.push(gb); psi.push(st.psi_some ?? 0); if (mem.length > 120) { mem.shift(); psi.shift(); }
  const lo = Math.min(...mem), hi = Math.max(...mem), pad = Math.max(0.25, (1 - (hi - lo)) / 2);
  spark('sp-mem', mem, lo - pad, hi + pad);
  $('mem-lo').textContent = (lo - pad).toFixed(1) + ' GB'; $('mem-hi').textContent = (hi + pad).toFixed(1) + ' GB';
  const phi = Math.max(10, ...psi); spark('sp-psi', psi, 0, phi); $('psi-hi').textContent = phi.toFixed(0) + ' %';
  const lt = labChipText(st.lab), lc = $('c-lab'); lc.hidden = !lt; if (lt) setChip('c-lab', 'warn', '▲', lt);  // not the plain cluster: say so (issue 553)
  S.lastLog = st.audit; S.change = st.change || null; S.changes = st.changes || []; renderLog();
}

let events = null;
export function openGov() {  // the governor feed runs only while the page is visible (W-11, U1)
  if (events || document.hidden) return;
  events = new EventSource('/api/events');
  events.onmessage = e => render(JSON.parse(e.data));
  events.onerror = () => { $('conn').className = ''; setText($('conn').lastElementChild, 'reconnecting…'); };
}
export function closeGov() { if (events) { events.close(); events = null; } }
export function init() {
  $('onlyactions').onchange = renderLog;
  openGov();
}

export function init2() {
  $('c-level').onclick = $('c-mem').onclick = () => $('govdlg').showModal(); $('gov-close').onclick = () => $('govdlg').close();
  $('govdlg').addEventListener('click', e => { if (e.target === $('govdlg')) $('govdlg').close(); });

}
