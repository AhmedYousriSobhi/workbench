// Pure viewport, semantic LOD, breadcrumb, minimap and timeline maths for the 2D Topology map (issue 1057). No DOM.
export const MIN_K = 0.65;
export const MAX_K = 3.2;
export const ENTER_3D_K = 2.65;
export const LOD_NAME = ['Overview', 'Area', 'Detail'];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function fitView(world) {
  const x = world?.x ?? -8, y = world?.y ?? -8;
  const w = Math.max(1, world?.w ?? 100), h = Math.max(1, world?.h ?? 100);
  return { x, y, w, h, k: 1 };
}

export function clampView(v, world) {
  const f = fitView(world);
  const k = clamp(Number(v?.k) || 1, MIN_K, MAX_K);
  const w = f.w / k, h = f.h / k;
  const minX = f.x - w * 0.75, maxX = f.x + f.w - w * 0.25;
  const minY = f.y - h * 0.75, maxY = f.y + f.h - h * 0.25;
  const x = clamp(Number.isFinite(v?.x) ? v.x : f.x, minX, maxX);
  const y = clamp(Number.isFinite(v?.y) ? v.y : f.y, minY, maxY);
  return { x, y, w, h, k };
}

export function zoomAt(v, world, factor, normX = 0.5, normY = 0.5) {
  const cur = clampView(v, world);
  const f = clamp(Number(factor) || 1, 0.2, 5);
  const nx = clamp(normX, 0, 1), ny = clamp(normY, 0, 1);
  const nextK = clamp(cur.k * f, MIN_K, MAX_K);
  const fit = fitView(world);
  const nw = fit.w / nextK, nh = fit.h / nextK;
  const anchorX = cur.x + cur.w * nx, anchorY = cur.y + cur.h * ny;
  return clampView({ x: anchorX - nw * nx, y: anchorY - nh * ny, w: nw, h: nh, k: nextK }, fit);
}

export function panBy(v, world, dxFrac = 0, dyFrac = 0) {
  const cur = clampView(v, world);
  return clampView({ ...cur, x: cur.x + cur.w * dxFrac, y: cur.y + cur.h * dyFrac }, world);
}

export function centerOn(box, world, targetK = 1.9) {
  const f = fitView(world);
  if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) return f;
  const bw = Math.max(1, box.w || 1), bh = Math.max(1, box.h || 1);
  const maxFitK = Math.min(f.w / (bw * 1.6), f.h / (bh * 1.6));
  const k = clamp(Math.min(targetK, maxFitK), MIN_K, MAX_K);
  const w = f.w / k, h = f.h / k;
  const cx = box.x + bw / 2, cy = box.y + bh / 2;
  return clampView({ x: cx - w / 2, y: cy - h / 2, w, h, k }, f);
}

export function lodOf(k) {
  const v = Number(k) || 1;
  return v < 0.92 ? 0 : v < 1.65 ? 1 : 2;
}

export function wants3dEnter(k, factor, webgl) {
  return !!webgl && (Number(k) || 0) >= ENTER_3D_K && (Number(factor) || 1) > 1.05;
}

export function breadcrumbOf(plan, selId, linkId, v, linkTitleFn) {
  const out = [{ id: null, label: 'Cluster', kind: 'root' }];
  if (!plan) return out;
  const zones = plan.zones || [], units = plan.units || [];
  const u = selId && units.find(x => x.id === selId);
  if (u) {
    const z = zones.find(x => x.id === u.zone);
    if (z) out.push({ id: 'z-' + z.id, label: z.title, kind: 'zone', zone: z.id });
    out.push({ id: u.id, label: u.name, kind: 'unit' });
    return out;
  }
  if (linkId && typeof linkTitleFn === 'function') {
    const label = linkTitleFn(linkId);
    if (label) out.push({ id: linkId, label, kind: 'link' });
    return out;
  }
  if (v && (Number(v.k) || 1) > 1.05) {
    const cx = v.x + v.w / 2, cy = v.y + v.h / 2;
    let best = null, bd = Infinity;
    for (const z of zones) {
      const zcx = z.x + z.w / 2, zcy = z.y + z.h / 2;
      const d = (zcx - cx) ** 2 + (zcy - cy) ** 2;
      if (d < bd) { bd = d; best = z; }
    }
    if (best) out.push({ id: 'z-' + best.id, label: best.title, kind: 'zone', zone: best.id });
  }
  return out;
}

export function minimapRect(v, world, mapW = 160, mapH = 100) {
  const f = fitView(world), cur = clampView(v, f);
  const mw = Math.max(1, mapW), mh = Math.max(1, mapH);
  const rx = ((cur.x - f.x) / f.w) * mw, ry = ((cur.y - f.y) / f.h) * mh;
  const rw = (cur.w / f.w) * mw, rh = (cur.h / f.h) * mh;
  const x = clamp(rx, 0, Math.max(0, mw - 4));
  const y = clamp(ry, 0, Math.max(0, mh - 4));
  return { x, y, w: clamp(rw, 4, mw - x), h: clamp(rh, 4, mh - y) };
}

export function worldFromMinimap(mx, my, mapW, mapH, world) {
  const f = fitView(world);
  const nx = clamp(mx / Math.max(1, mapW), 0, 1);
  const ny = clamp(my / Math.max(1, mapH), 0, 1);
  return { x: f.x + nx * f.w, y: f.y + ny * f.h };
}

export function timelineTicks(events, now, windowMs = 300000) {
  if (!Array.isArray(events) || !events.length) return [];
  const tNow = Number(now) || Date.now(), win = Math.max(1000, Number(windowMs) || 300000);
  const start = tNow - win;
  const out = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || !(ev.t >= start && ev.t <= tNow + 1000)) continue;
    const pct = clamp(((ev.t - start) / win) * 100, 1, 99);
    out.push({ id: ev.id ?? i, pct, st: ev.st || 'ok', label: String(ev.label || ''), t: ev.t, unit: ev.unit || null });
  }
  return out;
}
