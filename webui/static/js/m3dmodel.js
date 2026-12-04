// The 3D topology (issue 1052): the pure choices, no DOM. The Topology tab opens on 3D when the browser can draw it and the
// visitor has not picked another view; without WebGL it stays on the Circuit and says so once (W-10).
export const M3D_NOTE = 'The 3D view needs WebGL, which this browser does not offer. Showing the 2D map.';

export function canDraw3d(doc = document) {  // WebGL 2 is what the vendored three.js (r160) needs; asking for the context is the reliable test
  try { return !!doc.createElement('canvas').getContext('webgl2'); } catch (e) { return false; }
}

// The choice in force: only a remembered 'on' or 'off' counts.
export function prefOf(stored) { return stored === 'on' || stored === 'off' || stored === '2d' ? stored : null; }

// The view in force (issue 1055): '3d', '2d' (the flat map: the choice of a visitor who finds 3D hard to run or control, and what WebGL-less browsers get) or 'list'.
export function viewOf(webgl, pref) { return pref === 'off' ? 'list' : pref === '2d' || !webgl ? '2d' : '3d'; }

// pref: the remembered choice ('on', 'off', '2d' or null). 3D is the default; an explicit 'off' keeps the list.
export function want3d(webgl, pref) { return !!webgl && pref !== 'off'; }

// Whether the scene should be mounted: only while 3D is the view and the Topology tab shows, so the browser keeps one WebGL context at most and
// gives it back when the tab is left. A hidden page (another app or browser tab in front) keeps it: the browser stops its frames and the scene
// stops its timers, and coming back costs nothing, where tearing it down made the model rebuild (issue 1055).
export function frameWanted(on, tab) { return !!on && tab === 'nodes'; }

// The page's left navigation: an icon rail while the 3D Topology view needs the width, open elsewhere; a pinned choice ('rail' or 'open') wins.
export function navMode(pref, tab, on3d)  /* on3d: a map (3D or 2D) is the view */ { return pref === 'rail' || pref === 'open' ? pref : (tab === 'nodes' && on3d ? 'rail' : 'open'); }
