// Live counters over the Circuit view (issue 990): what the traffic is doing now, from the page's own flow data, nothing invented.
// Requests and SSH sessions in the last minute (the dots the page was told about), errors the mocks counted, faults in the last minute.
import { S } from './state.js';
import { $ } from './util.js';
import { stackUp } from './geometry.js';

const SSH_KEY = /^(ssh|hop):/;

export function liveCounts(recent, snap, now) {
  const cut = now - 60000, out = { req: 0, ssh: 0, errors: 0, faults: 0 };
  for (const e of recent || []) {
    if (!(e.t > cut)) continue;
    if (e.fault) out.faults++;
    else if (SSH_KEY.test(e.to || '')) out.ssh += e.n || 0;
    else out.req += e.n || 0;
  }
  for (const v of Object.values((snap && snap.errors) || {})) out.errors += v > 0 ? v : 0;
  return out;
}

// Each tile: [key, label for one, label for any other count, needs attention when above 0]. A tile says its state in words (▲), not only by colour.
export const TILES = [['req', 'request a minute', 'requests a minute'], ['ssh', 'SSH session a minute', 'SSH sessions a minute'],
  ['errors', 'error counted', 'errors counted', true], ['faults', 'fault in the last minute', 'faults in the last minute', true]];

export function tilesFor(c) {
  return TILES.map(([k, one, many, warns]) => ({ k, label: c[k] === 1 ? one : many, value: c[k], warn: !!warns && c[k] > 0 }));
}

let last = {};
export function paintLive() {
  const box = $('cvlive'); if (!box) return;
  box.classList.toggle('off', !stackUp());  // stack down: no numbers that cannot exist, the page's one notice says why (W-10)
  const tiles = tilesFor(liveCounts(S.recent, S.flowSnap, Date.now()));
  if (!box.firstChild) box.innerHTML = tiles.map(t => `<div class="cvl" data-k="${t.k}"><b></b><span></span></div>`).join('');
  for (const t of tiles) {
    const el = box.querySelector(`[data-k="${t.k}"]`), b = el.firstChild, text = (t.warn ? '▲ ' : '') + t.value;
    if (el.lastChild.textContent !== t.label) el.lastChild.textContent = t.label;
    el.classList.toggle('warn', t.warn);
    if (b.textContent !== text) { b.textContent = text; if (t.k in last) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); } }
    last[t.k] = t.value;
  }
}
