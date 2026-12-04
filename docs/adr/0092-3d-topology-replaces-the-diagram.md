# ADR 0092: The 3D view becomes the topology; the old diagram is deprecated

Status: **Accepted** (2026-12-04). Issue 1052. Owner decisions in the session of 2026-12-04: the 3D view becomes the topology of the main page and the old Infrastructure architecture diagram and Circuit are deprecated; Traffic & Communication, Connections and the wire capture stay; a fallback exists where WebGL is missing; the work is phased (embed first, native modules after).

## Context

The 3D view (`webui/static/model3d/`, three.js r160 vendored, no build step) was built outside git as a separate page at `/3d`. The Topology tab still drew the Circuit and the classic diagram (about a dozen modules, ADR 0038 to 0041, 0091). Removing them at once touches their tests, `ui_shots.py`, `doc_shots.py` and the demo tour.

Research (2026-12-04): browsers cap active WebGL contexts at about 8 to 16 and Firefox counts them per origin, so an iframe does not give a second budget; the advice is one renderer and giving the context back. Other monitoring products (Apache SkyWalking's 3D infrastructure map, ManageEngine OpManager) pair 3D with 2D views rather than replace them outright. three.js offers a WebGL 2 check; r160 needs WebGL 2.

## Decision

1. **Phase 1 (issue 1052).** The Topology tab opens on **3D**, first as the `/3d` page in a same-origin frame. Issue 1054 replaced the frame with a native mount: the view is `mount(root, host)` in `webui/static/model3d/app.js`, mounted by `webui/static/js/m3d.js` into a **shadow root**, so the page's CSS, ids and shortcuts and the model's never meet (the model's CSS answers to `:host` as well as `body`; its overlays go inside the root). `dispose()` stops every timer, key listener and the render loop and releases the WebGL context. The view is mounted only while 3D is the view, the Topology tab shows and the page is visible, so the page holds one WebGL context at most. `/3d` stays a standalone page and is never framed (`frame-ancestors 'none'` everywhere).
2. **Fallback and the list.** The Topology tab has a **3D** and a **List** view. Without WebGL 2 the **3D** button is disabled, one line says why, and the tab shows the list (nodes and services as cards, the node panel with its actions, the Connections and Timeline panes); a failed start does the same.
3. **Phase 2 (issue 1054, done).** The old diagram is deleted: the Circuit, the 2.5D classic diagram, the zoom rail (Fleet, Cluster, Pool, Traffic, Requests), the lens chips, the focus and blast views, the node-group tiles, the run layer (a scenario drawn on the diagram), labelled packets and live counters, the Key and the hover pop-ups, with their tests, `ui_shots.py` checks, doc images and the README tours. The retired code is kept in the branch `archive/old-topology-diagram`. The Kubernetes API's per-user requests and Teleport's Kubernetes counters moved to the part inspector of Traffic & Communication; the Traffic tab shows both of its blocks (the links and the request analysis).
4. **Unchanged.** Traffic & Communication, Connections and the wire capture panel (W-17a to W-17c, W-18).

5. **Room for the scene (issue 1054).** The page's left navigation shrinks to a 56 px icon rail while the 3D Topology view shows; it opens over the page on hover or keyboard focus (no layout shift) and a button pins it open or closed (remembered). The 3D view's own health and traffic rails start compact (their counts stay visible) when the box is under 1500 px wide; a rail the visitor opened or closed keeps that choice. The box shows "Building the 3D model…" while it starts. The 3D view keeps all its panels (owner decision, 2026-12-04).

6. **One data layer (issue 1054).** Native, the scene takes the cluster snapshot (`S.lastCl`) and the governor status (`S.lastGov`) from the page instead of polling `/api/cluster` and `/api/status` again; the page polls the cluster every 2 s while the scene is mounted (4 s otherwise) and refreshes at once after a node action. The scene still polls Slurm stats and traffic, which the page reads only on demand. Standalone, `/3d` polls everything itself. Measured: in 12 s the page made 5 `/api/cluster` calls and none to `/api/status`.

7. **Archive.** The old topology (the Circuit, the 2.5D classic diagram, the lens, zoom rail, pool, fleet, overview, packets and run layer modules with their tests and doc shots) is kept as the branch `archive/old-topology-diagram`, cut from `dev` at 55490c5 before any 3D work. It is a pointer for reference, not a branch to merge; it is never deleted when the code is removed from `dev`.

8. **The 2D map and parts the cluster lacks (issue 1055).** The scene used to draw a fixed layout with sample nodes, so a cluster without Kubernetes still showed it. It is now built from the cluster description: racks, appliances, cables, zones and labels exist only for the pools, Teleport, jump host and Kubernetes that the cluster has, the services row moves up when Kubernetes is absent, and scenarios for absent parts are not offered. A third layout, the **2D map** (`3D | 2D | List`), is drawn as SVG from the same snapshot by a pure model (`webui/static/js/topomodel.js`, `topoplan.js`); it is interactive (a unit's panel, break and clear a node) and is the layout of a browser without WebGL, replacing the list as the fallback.

## Consequences

SPEC W-4, W-12, W-17c, W-19 and W-20 were rewritten with phase 2 (W-20 is retired). The scene still polls Slurm stats and traffic itself. Software-GL machines draw it slowly; a real GPU is fine.
