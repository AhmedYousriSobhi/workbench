// The 3D topology (issue 1052): the pure choices, no DOM. The Topology tab opens on 3D when the browser can draw it and the
// visitor has not picked another view; without WebGL it stays on the Circuit and says so once (W-10).
export const M3D_NOTE = 'The 3D view needs WebGL, which this browser does not offer. Showing the Circuit.';

export function canDraw3d(doc = document) {  // WebGL 2 is what the vendored three.js (r160) needs; asking for the context is the reliable test
  try { return !!doc.createElement('canvas').getContext('webgl2'); } catch (e) { return false; }
}

// The choice in force: a remembered 3D choice wins; otherwise a diagram picked for this visit (sessionStorage
// 'workbench-circuit' is set by choosing Circuit or classic, and by the browser checks that pin a diagram) counts as off.
export function prefOf(stored, circuitThisVisit) { return stored === 'on' || stored === 'off' ? stored : (circuitThisVisit === null ? null : 'off'); }

// pref: the remembered choice ('on', 'off' or null). 3D is the default; an explicit 'off' keeps the Circuit.
export function want3d(webgl, pref) { return !!webgl && pref !== 'off'; }

// Whether the frame should hold the page: only while 3D is the view, the Topology tab shows and the page is visible, so the
// browser keeps one WebGL context at most and gives it back when the tab is left.
export function frameWanted(on, tab, hidden) { return !!on && tab === 'nodes' && !hidden; }

// The page's left navigation: an icon rail while the 3D Topology view needs the width, open elsewhere; a pinned choice ('rail' or 'open') wins.
export function navMode(pref, tab, on3d) { return pref === 'rail' || pref === 'open' ? pref : (tab === 'nodes' && on3d ? 'rail' : 'open'); }
