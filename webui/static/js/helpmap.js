// The help's clickable cluster map (issue 1043). A help page marks a table with `<!-- map -->`; webui/wiki.py puts
// data-widget="map" on its wrapper, and this module draws one tile per row, grouped by the table's Layer column, with a
// detail panel for the picked part. The table stays (folded) as the accessible version; the GitHub wiki shows only the
// table. Columns: Part | Layer | Kind | What it is | Where you reach it. No inline style: classes, data-plane and tokens.

export const MAP_LAYERS = ['access', 'control', 'data', 'monitoring', 'management', 'workbench'];  // the dashboard's layers, then workbench's own
const KINDS = { real: 'real', simulated: 'sim', mixed: 'mixed', 'workbench tool': 'own' };

/** The Kind cell's text as a key: real, sim, mixed or own (unknown text counts as sim, the cautious reading). */
export function mapKind(text) {
  return KINDS[String(text).trim().toLowerCase()] || 'sim';
}

/** Header texts and row cell texts -> [{layer, label, tiles: [{row, name, kind, kindText}]}] in MAP_LAYERS order. */
export function mapGroups(headers, rows) {
  const col = name => headers.findIndex(h => h.trim().toLowerCase() === name);
  const [part, layer, kind] = [col('part'), col('layer'), col('kind')];
  if (part < 0 || layer < 0 || kind < 0) return [];
  const groups = new Map();
  rows.forEach((cells, row) => {
    const label = cells[layer].trim(), key = label.toLowerCase();
    if (!groups.has(key)) groups.set(key, { layer: key, label, tiles: [] });
    groups.get(key).tiles.push({ row, name: cells[part].trim(), kind: mapKind(cells[kind]), kindText: cells[kind].trim() });
  });
  const rank = k => (MAP_LAYERS.includes(k) ? MAP_LAYERS.indexOf(k) : MAP_LAYERS.length);
  return [...groups.values()].sort((a, b) => rank(a.layer) - rank(b.layer));
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function build(wrap, n) {
  const table = wrap.querySelector('table');
  if (!table) return;
  const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent);
  const trs = [...table.querySelectorAll('tbody tr')];
  const groups = mapGroups(headers, trs.map(tr => [...tr.cells].map(td => td.textContent)));
  if (!groups.length) return;
  const idx = name => headers.findIndex(h => h.trim().toLowerCase() === name);
  const what = idx('what it is'), where = idx('where you reach it');

  const box = el('section', 'cmap');
  box.setAttribute('aria-label', 'Cluster map');
  const legend = el('p', 'cmap-legend', 'Pick a part. Outline: solid = real, dashed = simulated, double = both, grey = a workbench tool.');
  const grid = el('div', 'cmap-grid');
  const detail = el('div', 'cmap-detail');
  detail.id = `cmap-detail-${n}`;
  detail.setAttribute('aria-live', 'polite');
  detail.append(el('p', 'cmap-hint', 'Pick a part above to see what it is and how to reach it.'));
  const buttons = [];

  const show = (tile, btn) => {
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    const cells = trs[tile.row].cells;
    detail.replaceChildren();
    const head = el('p', 'cmap-title');
    head.append(el('strong', '', tile.name), ' ', el('span', 'cmap-badge', tile.kindText));
    detail.append(head);
    for (const [label, i] of [['What it is', what], ['Where you reach it', where]]) {
      if (i < 0) continue;
      const p = el('p');
      p.append(el('span', 'cmap-label', `${label}: `), ...[...cells[i].childNodes].map(c => c.cloneNode(true)));
      detail.append(p);
    }
    if (matchMedia('(max-width: 860px)').matches) {  // one column: the panel sits below every tile, so bring it into view
      detail.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  };

  for (const g of groups) {
    const layer = el('div', 'cmap-layer');
    if (g.layer !== 'workbench') layer.dataset.plane = g.layer;
    layer.append(el('h3', '', g.label));
    const list = el('div', 'cmap-tiles');
    for (const t of g.tiles) {
      const b = el('button', 'cmap-tile');
      b.type = 'button';
      b.dataset.kind = t.kind;
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-controls', detail.id);
      b.append(el('span', 'cmap-name', t.name), el('span', 'cmap-kind', t.kindText));
      b.addEventListener('click', () => show(t, b));
      buttons.push(b);
      list.append(b);
    }
    layer.append(list);
    grid.append(layer);
  }
  box.append(legend, grid, detail);

  const fold = el('details', 'cmap-table');
  fold.append(el('summary', '', 'The same parts as a table'));
  wrap.replaceWith(box);
  box.after(fold);
  fold.append(wrap);
}

/** Turn every marked table of the page into a map; a no-op outside a browser or on a page without one. */
export function initHelpMap() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  document.querySelectorAll('[data-widget="map"]').forEach((wrap, n) => build(wrap, n));
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initHelpMap);
  else initHelpMap();
}
