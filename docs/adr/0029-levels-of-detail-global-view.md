# ADR 0029: Levels of detail: a global overview and the full diagram

Status: accepted (issue 321; builds on ADR 0028 and the declared graph, issue 312)

## Context
At 50 or more nodes, or with several clusters, the full diagram stops being legible: tiles shrink to nothing. Network-trace
tools solve this with semantic zoom: an overview first, detail on demand.

## Decision
- **Levels.** `overview` condenses a cluster to one card: clients, access (login nodes and the Teleport proxy) and the node
  groups with a health bar (one segment per node: filled is healthy, an outlined taller segment is not, and the text says the
  count), the services as pills (a mark and the word, never colour alone) and the fault count. `full` is the diagram of ADR 0028.
  Counts come from the snapshot the page already has; nothing is invented.
- **Automatic.** Above 24 nodes the page opens at the overview. The **Overview / Full diagram** button pins a level (remembered
  for the browser session).
- **Moving between them.** Hovering or focusing the card shows a preview of the design underneath (a small HTML diagram, no
  navigation). Double-click, Enter, or the **Open full design** button enters the cluster; a breadcrumb (*All clusters > workbench*)
  and Esc leave it. On a phone one tap enters. A table of clusters (state and counts) is in the page for screen readers.
- **Renderer.** `buildFlow` calls `buildOverview` for the overview level; the overview draws in pixel units of its panel, so text is
  never scaled, and wraps lists by measured width instead of cutting them.

## Consequences
- Only one cluster exists today, so the overview shows one card; the card is a function of a cluster, so several clusters become a
  grid of cards without a new renderer (multi-cluster plan, PR 239).
- The preview is a structured summary, not a scaled copy of the full diagram: cheaper, and readable at any size.
- **Several clusters (issue 327).** When `/api/cluster` carries a `clusters` list (each with its own nodes, logins, services, and
  optionally reachability and fault counts) the overview is a grid of cards, sized to fit the panel (compact cards beyond a few,
  a scrolling panel beyond that); a card with a failing node is marked with `▲` and a dashed border. Entering a card scopes the
  page (diagram, node list, Connections) to that cluster until Esc or the breadcrumb. Without the field the page is unchanged.
  The data contract is in `webui/graph.py` (issue 328): `attach(snapshot)` gives a snapshot with `clusters` one graph each (plain
  ids, shown when that cluster is entered) and a merged top-level graph whose ids and edge ends are prefixed `cluster/` with a
  `cluster` field; no edge joins two clusters (tested). Nothing produces more than one cluster yet, so the grid is exercised with
  synthetic data in `scripts/ui_shots.py`; the multi-cluster plan (PR 239) supplies the sources.
- A group level inside one very large cluster (expand a node group): see the addendum below (issue 335).

## Addendum: the node-group level inside one very large cluster (issue 335)

**Decision.** From `GROUP_AT` nodes (50, "50+" in the issue; `webui/static/js/nodegroups.js`) the classic diagram (2.5D and Flat) draws
each node group (Slurm compute, Slurm GPU with the real card, Kubernetes) as one **group tile**: the count and how many are healthy,
a health bar (one segment per node: filled is healthy, an outlined taller segment is not), the nodes that need attention counted
by state in words (`3 need attention: 1 fault, 1 down, 1 warning`) and a **mark** per failing node (its state glyph and name).
Double-click, Enter or Space on a group tile, or its **Show nodes** pill (a 40 px target), opens it; Esc, the tile again, or the
cluster's name in the breadcrumb (*All clusters › workbench › Slurm compute nodes*) closes it. On a touch screen (a coarse pointer, or
640 px and narrower) one tap opens it. Switching to the Circuit view closes it.

- **Stable layout.** The group tiles keep fixed slots and the opened group's nodes appear in a **node area** under them. The
  node area has the same number of rows whether it is empty or full, so the drawing never changes size or scale: no other part
  moves when a group opens or a page turns (Node test and `ui_shots.py`). The rows are what the Services column leaves free, at
  least two; a group with more nodes than fit is shown a page at a time (**◂ Previous**, **Next ▸**, *nodes 31–60 of 150*).
- **One group open at a time.** Opening another closes the first; a level change or entering another cluster closes it.
- **Failing nodes are never hidden.** Every one is a taller outlined segment of the bar and is counted in words; the marks show up
  to 12 of them, worst first (fault, down, warning, no data), then `+N more`; a narrow tile (the phone drawing) says the short
  count, or only the marks, to make room. A mark is a button that opens the node like a node
  tile, and a double-click focuses it. A group tile with a failing node keeps its colour under the focus view and the lenses.
- **Keyboard.** Tab order: a group tile, the marks of its failing nodes, the next group, then the node area's page buttons and
  its nodes (`groupTabStops`; `ui_shots.py` walks Tab through the page and compares, collapsed and open). Every node is reachable: through its group's pages, its mark, or the node list beside the
  diagram. After Enter or Esc the keyboard stays on the group tile; a page button keeps it after a page turn.
- **Entities.** A group tile carries the graph's group id (`nodes` for the Slurm groups, `k8s-nodes`), so F, the focus view, the
  lenses and the blast radius treat it as the group. Its double-click opens the group instead of focusing it. A blast on a node
  without a tile of its own marks its group tile (`data-names`), and the fault dots for it end there.
- **Lines.** Lines still end on the rule over their group. A Slurm group tile above the Kubernetes group leaves the last tile
  column free, so the kubectl lines come down a clear channel instead of through it (`clearOf` in `diagramroute.js`); the narrow
  drawing, whose lines enter from the left, keeps no such column.
- **Tap targets.** A mark's target is 40 px of the drawing's layout scale. Where the classic diagram is drawn smaller than that
  scale (its scale cap in a narrow panel at 1280x900, the phone drawing that scrolls sideways) every part is smaller, node tiles
  too; `ui_shots.py` checks 40 px where the scale holds (1920x1080).
- **The Circuit view is unchanged.** It already condenses a large pool (one square per eight nodes above 64) and opens a pool at
  the Pool level, so the group level is for the classic diagram only.

**Not decided here.** A way to pin "every node, no groups" for one visit; a per-group threshold (today a small group in a
large cluster collapses too, which keeps the rule one sentence).
