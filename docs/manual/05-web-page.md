<p align="center"><img src="../assets/art/05-web-page-hero.svg" alt="A browser window with a small circuit of nodes joined by wires, and the governor socket beneath it" width="720"></p>

# 5. The web page

**In 30 seconds:** one dashboard over the governor, the cluster and the scenarios, on `127.0.0.1:8088`. It shows what is happening as a circuit you can zoom, lets you break a node and recover it, and never touches Docker itself.

## Do it

```bash
./scripts/benchctl start     # starts the page with the cluster; prints a one-time login link
./scripts/benchctl open      # prints a new link (valid 60 s, works once; the token is never in the URL)
```

By hand: `.venv/bin/python -m webui [port]` serves the page on `127.0.0.1:8088` by default. Sign in with `benchctl open`.

1. Open the link once. It sets a cookie.
2. The page fits one screen (1280 × 800 and up) with no page scrolling.

**Good to know**
- The token lives in `compose/generated/secrets/ui_token`.
- Anyone with the link on this machine can use the page, so keep it private.
- The page listens on `127.0.0.1` only.

![The Topology tab: the 3D model of the cluster fills the page, with a compact health panel on the left and a traffic panel on the right](img/web-topology-3d-light.png)

*A healthy cluster with Teleport on: L0 Normal, 5 of 5 services answering, 6 of 6 nodes healthy, "All clear" under Needs attention (sample data; the numbers on your page are live).*

## Layout

| Area | Shows |
|---|---|
| **Overview cards** | in the left rail on **Overview** only: nodes healthy, services up, GPUs busy (only with GPU nodes), faults applied. Every other workspace has the same counts in the top strip |
| **Services count** | one definition everywhere (top strip `Services 7/7`, the Overview tile, the header line, the Services list): it counts every part the page draws, each with its own reachability test (the four mocks, the real Jira, Kubernetes API, DCGM and GPU exporters, Teleport, the jump host and the controller, when built). 7/7 means all seven drawn parts answer |
| **View choice** | on Topology: **3D** or **List**, in the scene's top bar; remembered in this browser |
| **Left nav** | the workspaces: **Overview**, **Test run**, **Topology** (the 3D view and the list), **Traffic & Communication** |
| **Top strip** | governor level, free memory, healthy services and nodes, the running scenario; then **☰ Menu**, help and the theme switch |
| **Tabs and Needs attention** | the tabs *Nodes* and *Connections*, and one slim bar with every item that needs you, including one line per firing Prometheus alert (its name and nodes, as Alertmanager has it). The bar is one row: its heading counts the items and the rest scroll inside it; *Overview* lists them all. When nothing needs you there is no bar: the top strip shows a **✓ All clear** chip |

**Topology** is the 3D view by default, which fills the page under the top strip (the left menu shrinks to icons to give it room). The **List** view has two areas:
- **Left:** the **node list** (Compute, GPU, Kubernetes and Services).
- **Right:** **Connections**, which shows how to reach each part (address and a Copy button), and a **Timeline** tab that lists recent traffic and faults. A node opens here, in place of the list.

### The top strip and the menu

- The strip is for status only. Its **All clear** chip appears only when the Needs attention bar would be empty.
- The icons in the left navigation and the menu are drawn by the page (inline SVG, one size, the text colour), so they look the same on every machine. This manual writes them as the old symbols (⌂ ▶ ▦ ⇄ ⌖ ⚙ ✚ ⇩) to point at them.
- The theme switch cycles Auto, Light, Dark, **Midnight** (deep navy and neon accents) and **Dim** (soft slate, low glare). The choice is remembered.
- **☰ Menu** has two groups, each item with a one-line hint. Esc closes it. Scenarios are not a chip or a menu item: open **▶ Test run** in the left navigation.
  - *Configure:* **▦ Cluster architecture** (nodes, GPUs per node, optional parts, the plan) and **✚ Health checks**
  - *Share:* **⇩ Export**
- Press the level or memory chip to open the **Governor** panel.

**Cluster architecture** and **Governor** open on top of the page. Close them with **✕ Close**, Esc or a click outside. A node opens in the **Connections** area instead, so the list stays in view.

On a phone, and under 1100 px, the list and Connections stack in one column. The page has a skip link and landmarks, and it honours reduced motion.

![The dashboard on a phone, panels stacked (one phone screen: the panels stack in one column)](img/web-phone-light.png)

## Overview: the summary, one tab away

The tool opens on **Topology** (a dashboard of the cluster itself), not on Overview. Overview stays in the left menu for the summary below, and the Topology dashboard carries its needs-attention list, **Run a test** and **Cluster architecture** buttons.

Overview answers four questions without a click:
- **Is everything up?** **Needs attention** is the same list as the top strip, or "All clear".
- **What do I want to do?** Three cards: **Run a test** opens Scenarios, **Break one thing** opens Topology to choose a node, **Connect your client** opens Export.
- **How is each node?** A card shows its state as an icon and words. A load bar appears only where the GPU exporter measured one. A node with no reading says "no live reading".
- **Which services answer?** Each is tagged real or simulated.

Press a node card, or **Open gpu001** in an attention line, to open that node in **Topology**. Overview adds no polling of its own.

## The entity list

A plain list in three groups: *Compute nodes*, *GPU nodes* and *Services*. Each heading counts what is healthy ("4 of 4 healthy").

A card shows the status in words and an icon: ✓ healthy, ▲ warning, ✗ fault, ⏻ off.

| Card | Quick facts |
|---|---|
| GPU node | a utilisation meter, the percent, busy GPUs out of total, temperature, BCM state |
| Compute node | temperature, BCM state |
| Service | requests per minute and the total seen |

Healthy cards are quiet. Warning, fault and off cards are tinted and bold.

Slurm node states and CPU load are not shown, because the page has no Docker access by design. Use `benchctl describe node NAME`.

## Topology: the 3D view and the list

The **Topology** tab is the cluster itself. It opens on the **3D** view when the browser can draw WebGL.

- Three layouts of the same cluster: **3D**, a flat **2D** map and a **List**.
- The switcher (`3D | 2D | List`) is in the scene's top bar (in the map's bar, or above the list); your choice is remembered.
- The three layouts are one tool. A part you choose in one stays chosen in the others: switch from the map to 3D and the scene flies to it; choose a part in the scene and the map has it selected; a node chosen on the map opens in the list. The plane chips and a chosen link carry into 3D too.
- Going from the map to 3D, the map stays pinned while the scene loads top-down, cross-fades in, and tilts to the 3D view; going back, the scene tilts up to flat top-down before handing back to the 2D map. With reduced motion set, it switches immediately.
- The scene uses the map's words for links: a lit cable core is measured, a dashed, dim one is declared and never carries traffic. Its top bar counts them (`━ 10 measured · ┅ 12 declared · 3 busy`), and key logins and Teleport connections the counters see pulse their cables.
- Only the parts your cluster has are drawn. Without Kubernetes there is no Kubernetes rack, `kubectl` or API server; Teleport, the jump host, optional services (`Jira real`, `DCGM exporter`, `Real GPU`) and multiple login nodes appear whenever built, and the standalone `/3d` view keeps full sample mode.

![Topology, the 3D view: the cluster as a model with its health and traffic panels, the Test run dock and a timeline](img/web-topology-3d-light.png)

### The 3D view

The cluster as a 2.5D model you zoom through, on the same API and login as this page.
- It keeps all its panels: health, traffic, details, Test run and the timeline.
- It is drawn inside the page, so it shares the page's cluster snapshot and governor status.
- The **3D view** link in the header opens the same view on its own, full screen.
- The **⛶** button in the scene's top bar shows it full screen in the browser.

To give the scene room:
- The left menu shrinks to icons while the 3D view shows. Point at it, or Tab into it, to read the labels. **Keep menu open** pins it; the choice is remembered.
- The view's health and traffic panels start compact below 1500 px wide, still showing their counts. Press `[` or `]`, or the arrow on each, to open one; that choice is remembered too.
- The **Test run** dock at the bottom can be collapsed or expanded with its header button (it starts collapsed inside Topology since the page already has a Test run tab, and expands automatically while a scenario runs).
- Camera **Whole cluster** framing fits the built cluster automatically so smaller setups fill the viewport, and until you pick a 3D look explicitly, the scene follows the page's dark or light theme (**Studio** on dark themes, **Cartoon** on light).

| Zoom level | What it shows |
|---|---|
| Fleet | every cluster as one plate (one today), with its node, service and alarm counts |
| Overview | the Slurm and Kubernetes areas, outlined on the floor, with health counts |
| Area | every node, service and access point with its status |
| Detail | live numbers on each server face; scroll onto a rack and it unfolds flat in 2D |
| Inside | one part's address, how to connect (copyable commands) and full status |

- **Mouse:** click selects, drag turns and tilts, right-drag pans, scroll zooms where the pointer is.
- **Keys:** Ctrl K or `/` searches nodes, IPs, services, jobs and scenarios; `?` shows every shortcut; Esc goes back one step.
- **Timeline:** the strip along the bottom keeps the last 5 minutes of events; drag it back to replay them on the model, **LIVE** returns.
- **Actions:** the break-it buttons send the same node actions as this page (`/api/nodes/<node>/<action>`); scenarios run through `/api/scenarios/<name>/run`.
- **Looks:** Studio, Cartoon (six palettes) and Terminal, kept per browser.

Opened without the web UI (the file on its own), it says **SAMPLE** and runs on built-in sample data. Source: `webui/static/model3d/` (plain ES modules, three.js r160 vendored, no build step), route `/3d` in `webui/app.py`.

**No WebGL.** The 3D view needs WebGL 2. Where the browser has none (some remote desktops and headless tools), the **3D** button is disabled, one line says why, and the tab shows the 2D map.

### The 2D map

A flat map of the same cluster, for when 3D is hard to run or control. It needs no WebGL.

- The map reads left to right the way a request travels and matches the 3D floorplan: Clients, Gateways (Teleport, jump host), Login nodes, the Slurm controller beside the CPU and GPU node pools, Kubernetes (control and nodes) aligned in its own band below Slurm, and the services (Management, Monitoring) in a band underneath.
- Only the parts that exist are drawn. Under 700 px wide the zones stack in one column.
- Each unit is a tile whose state is shown by a mark and a word, not colour alone.
- Click a unit for its floating panel on the right (without resizing the map on wide screens): what it is and its state.
- For a node the panel adds temperature, GPUs, the **Break it** and **Fix it** buttons (the same actions as the list) and **Open in the list**.
- Escape closes the panel, and every tile is a button you can reach with the keyboard.
- **Zoom, pan, and levels:** scroll, pinch, drag, press `+`/`−`/`0` or use the toolbar buttons to pan and zoom across three detail levels (**Overview**, **Area**, **Detail**). A **breadcrumb** and a bottom-right **minimap** jump directly to a zone or back to the full cluster; scrolling past Detail (or pressing **3D ↗**) zooms into the 3D scene, and zooming out past **Fleet** in 3D returns to the flat 2D map.
- A live 5-minute **timeline strip** along the bottom of the 2D map marks recent requests and faults as clickable ticks that jump to the affected unit.
- **Units** in the map's bar picks how a unit is drawn: **Badges** (an icon for what it is, the default), **Cards** (name and state words) or **Compact** (for a large cluster).
- Items that need you are listed above the map, each with a **Show** button that selects the node on the map.
- **Run a test** opens Test run, and **Cluster architecture** opens the sheet where you change what the cluster is made of. The 3D view's top bar has the same **Architecture** button.

![Topology, the 2D map with a GPU node selected and its panel](img/web-topology-2d-light.png)

#### Connections and traffic

Every connection of the cluster runs in its own lane between the zones, so lines never cross a unit or sit on top of each other. The colour is the plane (Access, Management, Monitoring), named in the legend, and the arrow points the way requests go.

- **Solid** means something counts it: a mock's request counter, a login node's or the jump host's key logins, Teleport's connections.
- **Dashed** means declared wiring: how the parts are joined. Nothing counts it, so it never shows traffic.
- The clients reach the services on one trunk per plane, under the map, that branches down to each service.
- A request rides its line as a small labelled packet (`Redfish ×3`, `ssh`, `ssh -J`). A failed answer is a red packet marked ✗.
- A line that carried requests in the last 10 seconds thickens, its core flows, and a badge on it gives the count (errors as `2✗`). Errors or an answer slower than 1.5 s turn it red.
- A fault you inject rings the unit it lands on.
- Hover a line to see what it is: its two ends, what it carries, the plane, measured or declared, and its count. Click it for the same as a card with buttons to its two ends.
- Select a unit to light its whole way: every link from the clients to it and every link from it onwards. The rest steps back. Its panel lists its links; hover or focus one to find it on the map.
- The chips above the map (**All links**, **Access**, **Management**, **Monitoring**) show one plane and step the others back. **Legend** opens or closes the key popover over the top-right corner of the map.
- With reduced motion set, packets and flowing cores stay still; the counts and colours still update.

![Topology, the 2D map: connections in lanes, measured and declared, live packets and counts](img/web-topology-links-light.png)

### The list view

![Topology, the list view: compute nodes, GPU nodes and services with their state](img/web-topology-list-light.png)

One row per part, grouped as **Compute nodes**, **GPU nodes**, **Kubernetes nodes** and **Services**, each with its state as a word and a mark (never colour alone).

- Open a node to see its **Summary**, its **Actions** (power off, overheat, fan failure, GPU error, then recover) and its **Info**; the panel replaces the list in place. **← All nodes** returns.
- **Connections** lists every part with its address and the command to try; **Timeline** lists what the page was told, newest first (requests to the services and the faults you apply).
- With the whole stack down the page shows one notice, **Needs attention**, and the command to start it; the list is hidden because nothing can answer.
- The Overview tab's node cards open the node here, in the list view.

The old Circuit and 2.5D diagrams, with their zoom levels, lenses and run layer, were retired with the 3D view (ADR 0092). They are kept in the branch `archive/old-topology-diagram`.

## Traffic & Communication

This workspace lists the documented links: protocol, port, real or simulated, observed or configured, and the measured probe latency.

Above the table:
- slurmctld's own request counts from `sdiag`;
- slurmdbd's answer to one `sacctmgr` query;
- Prometheus's scrape links.

The links are also drawn as a diagram, where the plane is the line's colour and dash pattern. The page opens in the dark Midnight theme until you pick another.

- Filter by plane, software or evidence. Click a link's source to open its inspector.
- A toolbar has plane chips, zoom, Fit and full screen.
- Below the map, a **Traffic activity timeline** shows requests and faults this page was told about, from 1 m to 1 h. It is kept only while the page is open.
- **The Kubernetes API counts requests per user** (issue 384, ADR 0087), in the inspector when you click *k8s-api* in the map:
  - The inspector lists each user's requests a minute (`nodes and pods only`) and the last requests.
  - The count comes from the API server's audit log, read by the governor (the page never reads Docker).
  - It covers only what the audit policy records: **nodes and pods only** (nodes, pods and their status, leases). Secrets, config maps and other objects are not counted.
  - A request made through Teleport counts for the Teleport user.
  - It covers the last 60 seconds, polled every 5 seconds, at memory levels L0-L1 only.
  - From L2 up, with the governor down, or with a governor service not restarted since this feature, the inspector says "not measured" and why, never 0.
  - The API server's own total for all callers is still shown as before.
- The diagram is one fixed architecture, so every group is always drawn. A part is grayed, never dropped, when:
  - this cluster lacks it;
  - the page cannot read it yet (slurmdbd, until it answers a query);
  - it is planned and not built (shared storage).
- Click a part to see what it is, whether it answers and its links.
- The node parts (`nodes`, `slurmd`, and `kwok` for Kubernetes) show how many nodes are in service (`▲ nodes 5/6`). They follow a drain, power-off, GPU or Kubernetes fault within about 5 seconds, without a reload.
  - Slurm's states come from one `sinfo` through the governor. The rest come from the cluster poll.
  - The links to them say `▲ up, 1 of 6 nodes out`, and every change is a line in the activity timeline.

**Rearrange the diagram**
- **Reorder the parts inside a group:** drag a part up or down, press Alt+Up or Alt+Down, or use **▲ Up** and **▼ Down** in its inspector. These work with a finger too. A press that barely moves is a click.
- **Move a group:** drag it, or use the arrow keys. On a touch screen turn on **Move** first, otherwise a finger scrolls the page. The lines re-route.
- **Undo:** the layout is kept in the browser. **Reset layout** undoes it.
- **Follow the path** shows the chain a part belongs to. Then use **Connections**, **Scenarios** and **Cluster architecture**.

## Traffic analysis: who asks the mocks, and how it ends

![The Traffic tab's analysis: the request river, the probe, what was found and the rhythm](img/web-traffic-analysis-light.png)

At the **Requests** stop, the page reads the mocks' own record of client requests from `/api/traffic`.
- It reads every 3 seconds, on every screen while the page is visible and never while it is hidden. A rate therefore exists when you open the tab. Only the Traffic tab draws it.
- It records only **who asked** (the User-Agent's product token, for example `curl`), the method and path shape, how it ended and how long it took.
- It never records a value, a header or a secret.

The analysis has these parts:
- **Request river:** callers on the left, the service that answered in the middle, how it ended on the right (2xx, slower than the 95th percentile, 4xx, 5xx).
  - A band's width follows the square root of requests a minute. Moving dots are live requests. Red is an error.
  - A rate needs two readings 5 seconds apart, so the first seconds say "not measured", never 0.
  - Pick a stream chip to look at one alone. A hidden table repeats the numbers for screen readers.
- **Probe:** Rate, Delay, Errors, Rhythm and Path for the chosen stream. It has a big reading, the last two minutes as a trace, and a one-line verdict. Delay shows the edge of a latency bucket ("10 ms or less"), not an exact figure.
- **Found in this window:**
  - a caller that did not ask again after server errors;
  - several calls fired in the same half second;
  - a repeating request whose caller sent no User-Agent (nothing says what runs that timer).
- **Rhythm:** the repeating periods found per stream (at least eight requests and three repeats). Each column beats at its own pace and is labelled with who runs it.
- **Window:** last minute, last 5 minutes, or since the page opened.

### Focused wire and message capture

Open a node's wire in one of two ways:
- press a pool tile's **Wire in Traffic ↗**;
- follow a link such as `http://127.0.0.1:8088/#workbench-gpu003` (`#<cluster>-<node>`).

The panel shows the node's declared wiring (BMC farm and slurmctld for a Slurm node, KWOK for a Kubernetes node), **Back to the pool**, **Clear focus**, and a **capture of its messages**.

![The Focused wire panel: the tube, the message log and the decoded latest message](img/web-wire-capture-light.png)

The capture is **off unless the panel is open**.
- It starts when the panel opens.
- It stops when you close the panel, switch tab, or after 5 minutes. A bar says how long is left.
- It is a class P5 job of the governor, one wire at a time, and starts only at L0 to L1. At L2 or above the panel says "paused: memory pressure".
- The always-on counters stay masked. The capture tells nodes apart by their fixed IP address instead.

What is captured:
- **A Slurm node:** `tcpdump` inside the node's container, on ports 6817 and 6818, limited by time and packet count. The message type comes from the Slurm message header (decoded for the pinned Slurm release). A header that does not parse shows as **▲ unknown type** with only its direction, size and timing, never a guess.
- **A Kubernetes node:** the API server's audit log, narrowed to the node's lease and node object and its pods (who asked, what, the answer code and time). The policy is metadata only, so it holds no request or response body.

Reading it:
- The **tube** shows the newest messages. Requests to the node are on the upper lane, what the node sends on the lower one.
- Click a row of the **log** for its decoded view: type, direction, peer, protocol version, flags, length, answer time.

**Good to know**
- Messages stay in the page's memory. Nothing is written to disk, and nothing from a message body is read.
- Run one by hand: `./scripts/benchctl get capture gpu001 --seconds 30`.

## Teleport from the page

Teleport is a part like the others, so you control it from the **Cluster architecture** sheet.

1. Open **left nav → ⚙ Cluster architecture**.
2. Under **Access**, tick **Teleport** (+256 MB). The memory bar shows whether it fits.
3. Press **Apply to the running workbench**, then press it again to confirm.
4. When the apply finishes, the `teleport` card appears in the list and the part in the 3D view.
5. Open **Connections**. The **Teleport (SSH through a proxy)** row has the address, a copy-ready `tsh` command and the identity file to use.

![The Connections tab: the Teleport row has the address, a command to copy and the identity file](img/web-teleport-connection-light.png)

To turn it off, untick it and apply again.

Two things stay in a terminal, because the page has no Docker access by design:
- the one-time link for a `tsh login` password and code: `./scripts/benchctl add invite alice`;
- the `tsh` commands themselves.

The full walk-through is in [Nodes and shells](04-nodes-and-shells.md#teleport-tsh-to-the-login-node-and-the-nodes).

## A node: actions and info

Click a node card in the list, or use **Actions** on a node in the 3D view. In the list the panel opens in the **Connections** area, not as a pop-up, and that area grows to make room, so you can watch the list while you act.

The selected node is outlined in the list. The header has **← All nodes** (Esc does the same), the node's name and its live state.

### Summary

The first card gives the state in words, then what the page can read:

| Row | Shows |
|---|---|
| *Reason* | Slurm's own reason for a drained or down node, from `sinfo`, or "none (healthy)" |
| *Jobs* | the running job ids and their users, from `squeue`, or "none running" |
| *Hardware* | GPUs, CPU temperature, fans |
| *Faults* | GPU XID, InfiniBand ports down, NIC flapping; only when there are some |
| *Power*, *Address*, *BMC* | as named |
| *Tickets* | the Jira mock's tickets for the node: key, status and priority in words, and the summary |

The card also has the **ssh command** with **Copy command**.

- *Reason* and *Jobs* come through the governor's read-only `slurm-stats` and refresh every few seconds while the panel is open.
- When the stats are unavailable, the stack or governor is down, or the governor is at L3 or above, the page shows one notice in the Reason row and no Jobs row. `benchctl describe node NAME` still has the reason.
- A value it cannot read says "not measured", never zero.
- A Kubernetes node has a shorter summary: no address, no SSH, no Slurm job.
- It shows the Kubernetes state, power, temperature and BCM state, and has the BMC fault buttons (the GPU error on a GPU node).
- The card is the worse of the API's state and the machine's, and names both: `NotReady (Overheating (92 °C))`.
- The NotReady half of a power-off or overheat goes through the governor, which has the Docker the page lacks (`benchctl start` runs one with `--workdir`; refused at L2 and above).
- *Tickets* is a search for the label `node-NAME`, which is how the mock's ops integration labels the tickets it files. It says "none" when there are none, and shows one notice when the mock does not answer.
- *Tickets* reads the mock only. Whether a real Jira labels tickets that way is not known, so the row is not shown for it.

### Actions

- **Faults:** **Power off**, **Overheat (92 °C)**, **Fan failure**, **GPU error (XID 79)** (GPU nodes only), **InfiniBand port down** and **NIC flapping**.
- **Recover:** **Power on** and **Clear faults**.
- **Workload:** *Run 1 CPU, 5 min*. GPU nodes also offer 1 GPU or all GPUs, for 5 or 30 min.

The result appears under the buttons, the card changes state and a diamond shows the injection. Nothing here opens a shell on a node. Use [`docker exec`](04-nodes-and-shells.md).

![The node panel's Actions card: Power off, then under Recover, Clear faults (the buttons shown depend on the node's state)](img/web-fault-actions-light.png)

*The Actions card of a powered-off node.*

**Power off and Slurm.** Power off does four things:
1. It sets the BMC and BCM state.
2. It makes the GPU exporter stop publishing the node, so its GPU series vanish from Grafana.
3. It asks the governor to **freeze the node's container**, so its `slurmd` stops answering, as on a dead host.
4. `slurmctld` notices by itself. `sinfo` shows the node `down*` (reason *Not responding*) after about 30 s (`SlurmdTimeout=15`, `MessageTimeout=5`).

Power on thaws it. With `ReturnToService=1`, Slurm returns it on its own after its next answer.

**If the node was not frozen.** Freezing needs the governor started with `--workdir` (the launcher does) and level L0-L1. Otherwise the page says the node was not frozen and names `benchctl set node NAME off`.

**IB port down and NIC flapping** show on the node card as a warning, and the health check drains the node.

**The Workload card** submits a job on that node through the governor (`benchctl submit`).
- `squeue` lists it.
- The node shows allocated.
- A GPU job shows its GPUs busy.
- `benchctl set node NAME down|resume` sets the Slurm state by hand instead.

A node set `down` by hand stays down until `resume`. One that went down by not answering returns by itself.

**A cluster built before `ReturnToService=1` was set** keeps the old behaviour until its `slurm.conf` is regenerated and reloaded:

```bash
./scripts/benchctl up
./scripts/benchctl exec slurmctld -- scontrol reconfigure
```

### Info

- **How to reach the node:** SSH command, key file, BMC login.
- **What is known about it:** BMC state, GPUs busy and idle.

It is the same text as `benchctl describe node NAME`, minus the Docker and Slurm lines, because this page has no Docker access. The container IP needs Docker, so run `./scripts/benchctl describe node cn001`. It prints an `IP:` line.

![cn002 open in the node panel: Powered off, 18 °C, with its address and the command to reach it](img/web-node-powered-off-light.png)

*After Power off on cn002: the node is marked "Powered off" in words as well as colour, BCM shows DOWN, and the strip counts 5 of 6 nodes healthy. Press Clear faults to undo.*

## Plan: change the workbench

![The Cluster architecture sheet: Slurm and Kubernetes node counts, login nodes, optional parts, and the summary](img/web-cluster-architecture-light.png)

**▦ Cluster architecture** opens a wide sheet with one card per concern. A summary beside it stays in view (on a phone it stacks under the cards).

**See it before you build it.** The top of the sheet draws the cluster your choices would build, with the same zones and icons as the 2D map, and redraws as you change anything.
- A unit Apply adds is marked **+** with a bold ring; a unit it removes is struck through and faded; the rest is as it runs now. The badge counts them.
- Hover or focus a line of **Review changes** to light the units it is about.
- Presets fill the form in one press: **Slurm only**, **Slurm + Kubernetes**, **+ Teleport and jump host**. They change nothing until you review and apply.
- The memory meter fills with what the plan needs out of the free memory; the dashed mark is the 1 GB that must stay free. It turns red when the plan does not fit.

| Card | What you set |
|---|---|
| **Slurm cluster** | steppers for CPU nodes, GPU nodes and GPUs per node, each with what one node is (for example 8 CPUs, 4 GB; H200) |
| **Kubernetes cluster** | an Enabled switch and steppers for its own CPU and GPU nodes (KWOK), separate from the Slurm nodes; the card collapses to one line while it is off |
| **Login nodes** | one card per login node: *Way in* (SSH, Teleport, Both) and *Serves* (Slurm, Kubernetes, Both); two presets, *One shared login* and *Separate s-login and k-login* |
| **Optional parts** | toggles grouped by category as in the `--ticketing` and `--hardware` flags (accounting, Jira, BMC, BCM, Teleport, scenarios, load); each shows the memory limit it adds, and the toggles show what is built now |

**BMCs per node.** Switch *BMC* on to see the nodes that get a BMC address (all by default).
- Each BMC is its own small container with its own address (`10.148.x.y:443`).
- It costs 16 MB at most (about 3 MB used), shown in the memory bar.
- Switch off the nodes you do not need. Apply removes their BMCs.
- A node panel shows its BMC address, or "none for this node".

### Read the summary

- It lists the node counts per scheduler, the logins, and the memory it needs against free memory (for example "1.7 GB needed of 4.5 GB free").
- It shows the `benchctl up ...` command for a terminal.
- It shows the change against what runs now ("GPU nodes 2 → 3 (+1)"). Editing the numbers only estimates.
- **Projected memory** (under the memory bar, read-only) states the budget (free memory minus the 1 GB safety floor), the projected need and what is left. A table gives the expected use and cap per part.
- When the selection needs more than the budget, a **▲ Over budget** notice says by how much, in words and an icon.
- The page only shows the projection. The governor still refuses an over-budget Apply.

### Review, then apply

1. Read **Review changes** at the top of the summary. It says what Apply will do:
   - **+ Adds:** nodes, parts, login nodes;
   - **− Removes:** the same;
   - **↻ Restarts:** slurmctld, only when the Slurm node list changed or accounting was added.
2. If a node to be removed is `allocated` or `mixed` in Slurm, the sheet says jobs will stop. **Apply** stays disabled until you tick **I understand**.
3. Press **Apply to the running workbench**, then press it again to confirm. The governor rebuilds the workbench: new nodes start and unwanted nodes are removed.
4. Watch the **Progress** list. It shows the governor's stages (Build images, each start stage, Restart slurmctld) as waiting, running, done with seconds, or failed. The sheet names the job, for example `Job #7: nodes (1 of 3 stages done)`.
5. When the build is done the sheet shows a tick, closes by itself after a moment and a line says **Cluster built**. On a failure it stays open with the reason.
6. The Topology tab follows: the 2D map redraws at once, and the 3D scene is built again from the new cluster.

**Good to know**
- Slurm's states are read once with `sinfo` when the sheet opens. If they cannot be read, the sheet says so. It does not guess, and it does not list job ids.
- The stages come from the governor, not from the log text. If an older governor reports no stages, the sheet says so and points to Governor activity.

See [choose the workbench](../guides/choose-workbench.md).

**If the sheet says "Could not load the options".** The page and the process behind it are different versions. Restart it and reload:

```bash
./scripts/benchctl stop
./scripts/benchctl start
```

## Test run

**▶ Test run** opens one workspace for a whole test, with the library on the left and the chosen scenario on the right. Open it from the left nav, or with **Open Test run** on Overview. While a scenario runs, its chip in the top strip (name and step count) also opens it. A long scenario name wraps inside its card, so **▶ Play** is always whole.

1. **Pick.** Click a scenario's name. You see its description, its length and every step as it will play, **before anything starts**.
2. **Play.**
   1. Pick a group chip (**Auth**, **Kubernetes**, **Jira**, **SSH**, **Network**, **Hardware**, **Slurm**; each shows how many scenarios it holds) and type in *Filter scenarios*. A scenario sits in the first of those groups, in that order, that one of its steps targets; the card shows the first sentence of its description, and the full text is in the detail pane.
   2. Pick a speed. It applies to all.
   3. Tick **Slurm trace** if you want what the jobs and Slurm's logs did around each step ([Slurm resilience](../guides/slurm-resilience.md)).
   4. Press **▶ Play**.
3. **Watch.** The steps, a progress bar, **Stop**, the expectations (pending, then passed or failed) and **Client's eye** update live.
4. **Read Client's eye.** For each service it shows the calls the mock counted during the run, and the errors where the mock counts them.
5. **Export.** When the run ends, **Markdown** or **JSON** downloads a report built in the browser.
   - It has the run's start, end and length.
   - For each step it has the planned time and when it ran (seconds after Play).
   - Each expectation has its result, its time and its words.
   - A similar report is on the command line after the run, with no browser: `./scripts/benchctl export test-report last` (Markdown, or `--json`).
   - The command adds the node states, faults and alerts as at export ([guide](../guides/client-testing.md#attach-a-test-report-to-a-bug-report)).
   - The page's own buttons count the calls from the tab's reading at Play; the command uses the counters the page process keeps from Play to the end, so it does not depend on a tab being open.

**Steps the page cannot run**
- An expectation that only the CLI can check says **skipped (CLI only)** and, under the list, gives the command with a **Copy** button.
- They are marked **↷ CLI only**, with the reason. A notice gives the command that runs everything: `./scripts/benchctl scenario run NAME` (**Copy** puts it on the clipboard).
- The page has no Docker by design. Only its `slurm` steps (drain, resume, job and daemon steps, done by the governor) and the mocks' own steps run here.
- The rest, and the expectations that need the host, are skipped.
- A skip is not a pass. The result says **Passed, with skipped steps** when there were any.
- A step the governor refuses (memory level L2 and above) or cannot do (started without `--workdir`) shows **skipped** with the reason.

**Client's eye**
- **n/a** means the mock keeps no counter. It is never zero.
- The basis is counters, not a trace of which endpoint was used.

**The report** holds what was injected and what each step did, the expectations, and what the client called during the run. Nothing is stored on the server or in the repository. It holds no hostnames, tokens or paths.

While a scenario runs, the top strip shows it. Press that chip to open Test run. A run started from the CLI or another tab is shown too.

![Run panel showing node-down, step 2 of 6, with each step marked ok or pending and a Stop button](img/web-scenario-running-light.png)

*A scenario playing (node-down, step 2 of 6). Stop aborts.*

## Governor

Press the level chip (for example **✓ L0 Normal**) or the memory chip. The panel shows:
- the level and what it means;
- free memory and pressure, with two-minute trends;
- the governor's log (*Governor activity*, newest first).

A change the page asked for ends with a line such as `apply-plan=4cpu+2gpu: done (#3 14:50:12)`. The number and time make every line unique, which is how the sheet knows *this* apply finished.

If the governor is offline, or memory is tight (L2 and up), the same is also listed under *Needs attention*.

## Connections

The **Connections** tab lists every part with its address, a command you can copy, and the **file that holds its credential**. The parts are the login node, nodes, BMC, BCM, Jira, Slurm REST, GPU exporter, Prometheus, Grafana and this page. The page shows paths, never secrets.

The last column, **Open**, has one-click actions for the parts that have one:
- **Open ... ↗** opens a web page in a new tab: Grafana, Prometheus, jira-mock, the GPU metrics, the Teleport web UI, the Redfish endpoint and this page. The links use the ports published on `127.0.0.1`, so they work without the Docker network route.
- **Open in SSH app (needs a handler)** is on a login node that takes a key. It hands the address to the terminal your desktop registered for `ssh://`.
- **Copy benchctl ssh** gives `benchctl ssh alice@<node>`, a real SSH login as that user through the login node. The button says "Copied" and the page announces it to screen readers.

**Good to know**
- Links to an API say so (**Open jira-mock API (JSON)**, **Open Redfish API (JSON, certificate warning)**). You get raw JSON, not a page. The browser warns about the Redfish self-signed certificate. Both are expected.
- Not every desktop has an `ssh://` handler, so the browser may ask which app to use. **Copy benchctl ssh**, the first action of the row, works everywhere.
- `benchctl ssh <node>` without a user is a root shell. A node's panel has the same command with the node filled in.
- The page never opens a terminal itself (it has no Docker or root access). A part with nothing to open shows "none".
- The row **This page** also says whether the optional desktop-helper title token is on (issue 983): "Desktop helper switch on" when the page started with `WORKBENCH_DESKTOP_HELPER=1`, or, when only your browser's key is set, that the page started without it and the command to restart it. With neither, it says nothing. How to turn it on: [getting-started](../guides/getting-started.md#let-a-desktop-helper-see-only-this-tab-optional).

## Health checks: what drains a node

Open **☰ Menu → Configure → ✚ Health checks** for the list of checks every node's health check runs, in run order.
- **Reorder:** drag a block by its handle, or use the ↑ ↓ buttons.
- **Switch a check on or off:** tick it.
- **Edit a parameter:** change it and leave the field.
- **Remove:** press ✕.
- **Add:** drag a template (`metric-above`, `metric-below`) into the list, or press it. Then name it and fill in its parameters.

Each change is checked before it is saved: syntax, parameters, and a run on healthy sample metrics. A refusal shows one line, and the list returns to what was saved. Nodes use the change within 30 s, with no rebuild.

The page adds checks from templates only. Your own script goes in with `benchctl add check NAME --script FILE`. See [NHC checks](../guides/nhc-checks.md).

## Export: a profile file for the monitoring client

**☰ Menu → Share → ⇩ Export** downloads `bench-profile.json` for the cluster on disk. That is the workbench last built, else the profile `up` started. Tick *One BMC target per node* to include the BMC farm.

The file never holds secrets. After a successful download, the sheet lists what to set by hand:
- the SSH key: `benchctl ssh-key install`;
- the Grafana token: `compose/generated/secrets/grafana_viewer_token`;
- the BMC password, if asked for;
- Jira needs no token.

It also warns when Slurm accounting is missing, because `sacct` would fail. See [export a profile](../guides/export-profile.md).

## One message per condition

If the cluster is down, the page shows one notice and one *Needs attention* entry. It hides data that cannot exist (the entity list) and names the recovery command, which never needs `sudo`. If the governor is down, it says so the same way.

![The dashboard with the stack stopped: one notice, one Needs attention entry, no node data](img/web-stack-down-light.png)

*The cluster is stopped: one notice with the command to start it, services shown offline with dashed outlines, and no node list. The memory figures are the host's, taken at the time of the screenshot.*

## Help inside the page

**? Help** in the header opens this manual, the guides, the architecture notes and the decisions as linked pages at `/help/`. It has a sidebar, a search box and **← Dashboard** to go back. It needs the same login as the page.

The help opens on **What do you want to do?**, a short list of common tasks. In the sidebar, Manual and Tutorials are open; click Guides, Architecture, Decisions or For AI agents to unfold them.

Each sidebar group says what it holds. A tutorial is one task, step by step, shown with its step number and how long it takes. A guide is one topic in depth. Each manual chapter and tutorial ends with **Previous** and **Next** links.

Long tables read as cards in the help: the command or name on its own line, the description under it. A card for a scenario also shows its timeline, its steps in words, and how to run it. **open it in Test run** opens this page's Test run with the scenario picked; press **Play** yourself. A scenario that needs the terminal says so.

Every code block in the help has a **Copy** button in its corner.

Start with [Which command do I use?](11-which-command.md) when the commands are new.

[What workbench is](01-what-it-is.md) opens with a clickable map of the cluster. Pick a part to see whether it is real, simulated or a workbench tool, what it is, and how to reach it. The same parts are listed as a table under the map.

![The help pages: the manual's sidebar on the left and the "Which command do I use?" table on the right](img/web-help-light.png)

## Text size and security

- **Text size:** text is sized in `rem`, so the browser's own font-size setting (and zoom) scales it. Running text is at least 14 px at the default setting. The Traffic map's labels are drawn in fixed units inside the picture and scale with the picture.
- **Content-Security-Policy:** the page, its files and the help pages (`/help`, stylesheet `static/help.css`) are served with a strict policy. Scripts and styles come only from the page's own origin. There is no inline script or style, no framing, no objects.
- **If you add a template:** set sizes through classes or the `data-w`, `data-flex`, `data-p` and `data-bg` attributes (`paintDyn` applies them). A `style="..."` attribute is blocked, and a test fails.

## Limits

- The Profile and Budget manager (edit `sim.yaml` in the page) is **not built**. Edit the file ([chapter 8](08-configuration.md)).
- Backend memory stays under 50 MB. Starlette and one static page, no framework, no CDN.
- Browser debugging for developers: `.venv/bin/python scripts/ui_shots.py` ([reference](10-reference.md)). The page is plain ES modules under `webui/static/js/` with no build step. `node --test "webui/tests/js/*.test.mjs"` runs its logic tests.

## What you will see

The screenshots in this chapter come from sample data, so the numbers differ from your cluster and the shapes match.

## Under the hood

The page is a small Starlette server (`webui/app.py`) and static ES modules, with no build step. It never gets Docker or root. It talks to the governor's Unix socket (`/run/workbench/gov.sock`) and to the mocks' HTTP endpoints. Scenarios it plays run with `host=False`, so steps that need Docker are skipped, not failed.

> [!HOOD]
> The traffic counts come from the mocks' request counters and the login and jump containers' SSH session counters (ADR 0088), not from packet capture, and the live feed (server-sent events) is open only while the tab is visible; animation stops at governor level L3 and under reduced motion.

Source: `webui/app.py`, `webui/flow.py`, `webui/cluster.py`, SPEC W-3, W-11 and GV-9, ADR 0007, ADR 0009, ADR 0088.

## Tips and gotchas

> [!TIP]
> Press Esc to leave a node's panel; **Clear faults** undoes every fault you injected.

> [!WARNING]
> Anyone with the login link on this machine can use the page, so keep it private. The page listens on `127.0.0.1` only.

## If it goes wrong

| You see | Why | Do this |
|---|---|---|
| one notice that the stack is down | the cluster is stopped | run the command the notice names; it never needs `sudo` |
| a notice that the governor is down | no governor is running | `./scripts/benchctl start` |

## Learn more

[Scenarios and faults](06-scenarios.md) · [The governor](07-governor.md) · [Web UI canvas](../guides/web-ui-canvas.md) · [ADR 0009](../adr/0009-traffic-dots-from-request-counters.md)
