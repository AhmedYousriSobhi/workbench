// Labelled packets on the Circuit view (issue 990). Each /api/flow event sends a small pill along the wire it travelled, saying
// what moved (the protocol the part speaks); an answer the mock counted as an error is a second pill with a ✗, a fault a ◆.
// The receiving part gets a ring where the packet lands. The wire's dash pulse stays the "how busy" signal; a packet is one event.
//
// Cost stays flat: at most MAX_PACKETS pills, made once and reused (no new element per event or per frame), one animation loop
// that runs only while a packet is in flight. Colour lives in canvas.css (data-plane / data-kind); the pills are decorative
// (aria-hidden), because the Timeline already says every event in words.
//
//   attachPackets(layer);                                   // after the Circuit is drawn: a <g> on top of the parts
//   const r = routeFor(ev, spec.wires); if (r) sendPackets(ev, r, { faded: '0' });
//   onArrive(id => ...);                                    // the part a packet lands on
import { sv } from './svg.js';

export const MAX_PACKETS = 60;
export const SPEED = 520;              // user units a second: the same ground speed on every wire, so a long route takes longer
export const MIN_MS = 1100, MAX_MS = 3200;
export const STAGGER = 320;            // ms at least between two pills leaving the same point
export const MAX_WAIT = 1200;          // ms a pill may wait for its slot; later than that it is dropped, so pills never lag behind the traffic
const ACCESS = new Set(['clients', 'login', 'klogin', 'teleport', 'jump']);  // where a client's request can enter a wire
const SSH_KEY = /^(ssh|hop):/;

// The words on a pill: the protocol the part speaks, the same words its box shows. Unknown parts say "request", never a guess.
export const PROTO = { 'bmc-farm': 'Redfish', 'bcm-mock': 'CMDaemon', 'gpu-exporter': 'DCGM', 'dcgm-exporter': 'DCGM', 'real-gpu': 'DCGM',
  'jira-mock': 'REST', 'jira-real': 'REST', 'k8s-api': 'kubectl', teleport: 'tsh', slurmrestd: 'REST' };

export const pointsOf = d => { const n = (d.match(/-?\d+(\.\d+)?/g) || []).map(Number), pts = []; for (let i = 0; i + 1 < n.length; i += 2) pts.push({ x: n[i], y: n[i + 1] }); return pts; };

// The bus trunk up to the point where a drop leaves it.
export function trunkTo(bus, end) {
  for (let i = 0; i < bus.length - 1; i++) {
    const a = bus[i], b = bus[i + 1], onX = Math.min(a.x, b.x) <= end.x && end.x <= Math.max(a.x, b.x), onY = Math.min(a.y, b.y) <= end.y && end.y <= Math.max(a.y, b.y);
    if (onX && onY) return [...bus.slice(0, i + 1), end];
  }
  return [...bus, end];
}

// The path one event travels on the Circuit, or null when no drawn wire carries it (a packet is never put on a wire it did not use).
// SSH counters ride their own line; an HTTP service rides the bus trunk and then its drop; anything else the wire that ends at it.
export function routeFor(ev, wires) {
  const key = ev.to || '', live = wires.filter(w => w.present), pack = (w, pts) => ({ pts, to: w.to, plane: w.plane, wire: w });
  if (SSH_KEY.test(key)) { const w = live.find(x => x.ssh === key); return w ? pack(w, pointsOf(w.d)) : null; }
  const drop = live.find(w => w.key === 'drop-' + key), bus = live.find(w => w.bus);
  if (drop && bus) { const d = pointsOf(drop.d); return pack(drop, [...trunkTo(pointsOf(bus.d), d[0]), ...d.slice(1)]); }
  const w = live.find(x => x.to === key && x.from === 'clients') || live.find(x => x.to === key && ACCESS.has(x.from));  // never a wire between two servers (kwok to the API server is not a client's request)
  return w ? pack(w, pointsOf(w.d)) : null;
}

export const shorten = (s, n = 18) => (s = String(s || '')).length > n ? s.slice(0, n - 1) + '…' : s;
const times = n => n > 1 ? ` ×${n}` : '';

// The pills one event sends: [{ kind: 'req' | 'err' | 'fault', text, delay }].
export function packetsFor(ev) {
  if (ev.from === 'injector') return [{ kind: 'fault', text: '◆ ' + shorten(ev.label || 'fault'), delay: 0 }];
  const key = ev.to || '', n = Math.max(ev.n | 0, 0), err = Math.min(Math.max(ev.err | 0, 0), n), ok = n - err;
  const proto = SSH_KEY.test(key) ? (key.startsWith('hop:') ? 'ssh -J' : 'ssh') : PROTO[key] || 'request', out = [];
  if (ok) out.push({ kind: 'req', text: proto + times(ok) });
  if (err) out.push({ kind: 'err', text: '✗ ' + proto + times(err) });
  return out.map((p, i) => ({ ...p, delay: i * STAGGER }));
}

// Distance along a polyline: cumulative lengths once, then a point for any distance.
export function measure(pts) { const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)); return cum; }
export function pointAt(pts, cum, dist) {
  const tot = cum[cum.length - 1], d = Math.min(Math.max(dist, 0), tot);
  let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1], k = seg ? (d - cum[i - 1]) / seg : 0, a = pts[i - 1], b = pts[i] || a;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}
export const durationFor = len => Math.round(Math.min(MAX_MS, Math.max(MIN_MS, len / SPEED * 1000)));

// A fixed pool: take() returns a free element, or makes one while fewer than `size` exist, or null when all are in flight.
export function makePool(size, make) {
  const free = [], all = [];
  return {
    take() { if (free.length) return free.pop(); if (all.length >= size) return null; const e = make(); all.push(e); return e; },
    give(e) { if (!free.includes(e)) free.push(e); },
    get made() { return all.length; },
    get busy() { return all.length - free.length; },
  };
}

// ---- the DOM side: one layer, one loop ----
let layer = null, pool = null, flying = [], raf = 0;

export function attachPackets(g) {
  if (raf) cancelAnimationFrame(raf);
  raf = 0; flying = []; layer = g; lastStart.clear();
  pool = makePool(MAX_PACKETS, () => {
    const p = sv('g', { class: 'cvp', visibility: 'hidden' });
    p.append(sv('rect', { class: 'cvp-pill', y: -15, height: 30, rx: 15 }), sv('text', { class: 'cvp-text', y: 6, 'text-anchor': 'middle' }));
    layer.append(p); return p;
  });
}

function ring(at, plane, kind) {
  const r = sv('circle', { class: 'cvp-ring', cx: at.x, cy: at.y, r: 14, 'data-plane': plane, 'data-kind': kind });
  layer.append(r); setTimeout(() => r.remove(), 900);
}

// Pills that leave the same point keep STAGGER apart, across events and batches, so they never travel stacked.
const lastStart = new Map();
export const spaced = (want, last) => Math.max(want, (last ?? -Infinity) + STAGGER);
export const slotFor = (want, last) => { const t = spaced(want, last); return t - want > MAX_WAIT ? null : t; };  // null: too late to mean anything, drop it

export function sendPackets(ev, route, { faded = '0' } = {}) {
  if (!layer || !route || route.pts.length < 2) return 0;
  const cum = measure(route.pts), len = cum[cum.length - 1], dur = durationFor(len), now = performance.now(), from = `${route.pts[0].x},${route.pts[0].y}`;
  let sent = 0;
  for (const p of packetsFor(ev)) {
    const t0 = slotFor(now + p.delay, lastStart.get(from)); if (t0 === null) continue;
    const el = pool.take(); if (!el) break;
    const [pill, text] = el.children;
    text.textContent = p.text;
    const w = Math.max(56, (text.getComputedTextLength?.() || p.text.length * 11) + 28);
    pill.setAttribute('x', -w / 2); pill.setAttribute('width', w);
    el.setAttribute('data-plane', route.plane); el.setAttribute('data-kind', p.kind); el.setAttribute('data-faded', faded);
    lastStart.set(from, t0);
    flying.push({ el, pts: route.pts, cum, len, t0, dur, to: route.to, plane: route.plane, kind: p.kind, alpha: faded === '1' ? 0.1 : 1 });
    sent++;
  }
  if (sent && !raf) raf = requestAnimationFrame(tick);
  return sent;
}

function tick(now) {
  flying = flying.filter(f => {
    const q = (now - f.t0) / f.dur;
    if (q < 0) { f.el.setAttribute('visibility', 'hidden'); return true; }
    if (q >= 1) {
      f.el.setAttribute('visibility', 'hidden'); pool.give(f.el);
      if (f.alpha === 1 && now - f.t0 - f.dur < 400) { ring(f.pts[f.pts.length - 1], f.plane, f.kind); arrive(f.to); }  // a tab back from hidden lands its old packets quietly, no burst of rings; a faded layer's packet lands quietly too
      return false;
    }
    const pt = pointAt(f.pts, f.cum, q * f.len);
    f.el.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
    f.el.style.opacity = (f.alpha * Math.min(1, q / 0.08, (1 - q) / 0.06)).toFixed(3);  // CSSOM, allowed under the strict CSP; inline, so it carries the layer fade itself
    f.el.setAttribute('visibility', 'visible');
    return true;
  });
  raf = flying.length ? requestAnimationFrame(tick) : 0;
}

// The receiving part: Circuit sets this to light the part up while packets land.
let arrive = () => {};
export const onArrive = fn => { arrive = fn; };
export const inFlight = () => flying.length;
// Pause: every pill in flight or waiting goes now.
export function clearPackets() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0; lastStart.clear();
  for (const f of flying) { f.el.setAttribute('visibility', 'hidden'); pool.give(f.el); }
  flying = [];
}
