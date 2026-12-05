"""Screenshot and sanity-check the Web UI in headless Chromium (needs: pip install -e '.[browser]' && playwright install chromium).

    .venv/bin/python scripts/ui_shots.py [OUTDIR]     # default /tmp/workbench-ui-shots

Starts `python -m webui` on a free port, captures every tab at desktop and phone width in light and dark, and reports
console errors and horizontal overflow. Prints the PNG paths; exit 1 if any check fails.
"""
import contextlib
import json
import re
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from webui import blast, graph
from webui.app import login_url

SYNTH_CLUSTER = """lastCluster = JSON.stringify({logins: [{name: 'login', mode: 'both', port: 2222}, {name: 'login2', mode: 'teleport', port: null}], services: {'bmc-farm': true, 'bcm-mock': true, 'jira-mock': true, 'jira-real': true, 'gpu-exporter': true, 'dcgm-exporter': true, 'real-gpu': true, 'teleport': true, 'jump': true, 'controller': true}, actions: [{id: 'power-off', label: 'Power off', gpu_only: false}, {id: 'power-on', label: 'Power on', gpu_only: false}, {id: 'overheat', label: 'Overheat', gpu_only: false}, {id: 'fan-fail', label: 'Fan failure', gpu_only: false}, {id: 'clear', label: 'Clear faults', gpu_only: false}],
                            alerts: [{name: 'GpuXidCritical', severity: 'page', nodes: ['gpu002'], count: 1}, {name: 'JiraErrors', severity: 'warning', nodes: [], count: 1}],
                            nodes: ['cn001', 'cn002', 'cn003', 'cn004'].map(n => ({name: n, kind: 'compute', state: 'ok', label: 'Healthy', temp: 45, power: 'On', gpus: 0}))
                              .concat(['gpu001', 'gpu002'].map(n => ({name: n, kind: 'gpu', state: n === 'gpu002' ? 'fault' : 'ok', label: n === 'gpu002' ? 'GPU error' : 'Healthy', temp: 44, power: 'On', gpus: 8, gpus_busy: 4}))).concat([{name: 'rgpu001', kind: 'real-gpu', state: 'ok', label: 'Healthy', temp: 55, power: 'On', gpus: 1, gpus_busy: 1}])}); renderCluster(JSON.parse(lastCluster)); clearTimeout(clusterTimer); if (flowEs) flowEs.close(); flowSnap = {reachable: {'bmc-farm': true, 'bcm-mock': true, 'jira-mock': true, 'jira-real': true, 'gpu-exporter': true, 'dcgm-exporter': true, 'real-gpu': true, teleport: true}, totals: {'bmc-farm': 42, 'bcm-mock': 17, 'jira-mock': 9, 'jira-real': 0, 'gpu-exporter': 120, teleport: 5}, faults: 0}; recent = [{t: Date.now(), to: 'jira-mock', n: 4, fault: true}, {t: Date.now(), to: 'jira-real', n: 0, fault: true}, {t: Date.now(), to: 'bmc-farm', n: 6, fault: false}];"""  # six healthy nodes; stops the poll so the real (stopped) stack does not overwrite them
SYNTH_GRAPH = graph.build(
    {k: True for k in ("bmc-farm", "bcm-mock", "jira-mock", "jira-real", "gpu-exporter", "dcgm-exporter", "real-gpu", "teleport", "jump", "controller")},
    [{"name": n, "kind": "compute"} for n in ("cn001", "cn002", "cn003", "cn004")] + [{"name": n, "kind": "gpu"} for n in ("gpu001", "gpu002")],
    [{"name": "login", "mode": "both"}, {"name": "login2", "mode": "teleport"}])
SYNTH_CLUSTER = SYNTH_CLUSTER.replace("actions: [", "graph: " + json.dumps(SYNTH_GRAPH) + ", blast: " + json.dumps(blast.payload()) + ", actions: [", 1)
TEST_HOOK = "window.__WB_TEST = true; try { localStorage.setItem('workbench-m3d', 'off'); sessionStorage.getItem('workbench-tab') || sessionStorage.setItem('workbench-tab', 'nodes'); } catch (e) {}"  # (the classic diagram: the circuit is the default and has its own checks) main.js then exposes its modules as globals (webui/static/js/testhook.js) so the checks below can call them by name
VIEWPORTS = {"desktop": (1280, 900), "phone": (390, 800)}


WIRE_PROBE = """async () => {
  const w = await import('/static/js/wire.js');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.id = 'wirecheck'; svg.setAttribute('width', '100'); svg.setAttribute('height', '16');
  svg.append(w.buildWire({ d: 'M0 8 L90 8', plane: 'access', rpm: 12, errors: 2, label: 'probe' }), w.buildWire({ d: 'M0 8 L90 8', plane: 'data' }));
  document.body.append(svg);
  const look = sel => { const e = svg.querySelector(sel); if (!e) return null; const c = getComputedStyle(e); return { name: c.animationName, state: c.animationPlayState, dash: c.strokeDasharray, dur: c.animationDuration }; };
  return { pulse: look('.wire-pulse'), err: look('.wire-err'), idle: look('.wire-idle'), title: svg.querySelector('title').textContent, state: svg.querySelector('.wire').dataset.state,
           layers: svg.querySelectorAll('.wire')[0].children.length, idleLayers: svg.querySelectorAll('.wire')[1].children.length };
}"""
WIRE_PAUSE = """async () => {
  const pulse = () => getComputedStyle(document.querySelector('#wirecheck .wire-pulse')).animationPlayState;
  const before = pulse();
  Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  const hidden = { state: pulse(), flag: document.documentElement.hasAttribute('data-tab-hidden') };
  delete document.hidden;
  document.dispatchEvent(new Event('visibilitychange'));
  return { before, hidden, after: pulse(), flagAfter: document.documentElement.hasAttribute('data-tab-hidden') };
}"""


def check_wire(page) -> list[str]:
    """The shared wire (webui/static/js/wire.js, canvas.css): four strokes and a red dash, a text alternative, motion that stops
    under reduced motion and while the tab is hidden, and the self-hosted fonts that really load. Returns the problems found."""
    bad = []
    r = page.evaluate(WIRE_PROBE)
    if r["layers"] != 6 or r["idleLayers"] != 3:  # title + 4 strokes + error dash; title + base + idle stroke
        bad.append(f"unexpected layers {r['layers']}/{r['idleLayers']}")
    if r["state"] != "errors" or "probe: Access wire, 12 requests a minute, 2 errors" != r["title"]:
        bad.append(f"no text alternative: {r['title']!r} / {r['state']}")
    if not page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches"):
        for k in ("pulse", "err"):
            if r[k]["name"] != "wire-flow" or r[k]["state"] != "running":
                bad.append(f"{k} does not animate: {r[k]}")
        if r["pulse"]["dash"].replace("px", "").replace(",", "") != "2 18" or r["err"]["dash"].replace("px", "").replace(",", "") != "1 60":
            bad.append(f"dash patterns changed: {r['pulse']['dash']} / {r['err']['dash']}")
        p = page.evaluate(WIRE_PAUSE)
        if p["before"] != "running" or p["hidden"] != {"state": "paused", "flag": True} or p["after"] != "running" or p["flagAfter"]:
            bad.append(f"hidden tab does not pause the wires: {p}")
        page.emulate_media(reduced_motion="reduce")
        names = page.evaluate("[...document.querySelectorAll('#wirecheck .wire-pulse, #wirecheck .wire-err')].map(e => getComputedStyle(e).animationName)")
        page.emulate_media(reduced_motion="no-preference")
        if names != ["none", "none"]:
            bad.append(f"reduced motion leaves animation on: {names}")
    if r["idle"]["name"] != "none":
        bad.append("an idle wire animates")
    fonts = page.evaluate("Promise.all([document.fonts.load('600 16px Inter'), document.fonts.load('400 13px \"JetBrains Mono\"')]).then(f => f.map(x => x.length))")
    if fonts != [1, 1]:
        bad.append(f"fonts did not load from /static/fonts: {fonts}")
    page.evaluate("document.getElementById('wirecheck').remove()")
    return bad


# The badges' size on screen and whether any two overlap (issue 813): text >= 14 px, a tap target >= 40 px, no pill over another.
_POLL_CHECKED = False


def check_shell(page) -> list[str]:
    """Shell (issue 861 B2, B5, B6, E2): the left tiles only on Overview, an all-clear tick chip instead of a band, one selected workspace,
    SVG icons in the navigation. The zoom rail went with the old diagram (ADR 0092)."""
    bad = []
    for tab, tiles in (("home", True), ("run", False), ("nodes", False), ("traffic", False)):
        page.click(f"#tb-{tab}")
        page.wait_for_timeout(300)
        if page.locator("#kpis .kpi").count() and page.locator("#kpis").is_visible() != tiles:
            bad.append(f"{tab}: the left tiles must be {'shown' if tiles else 'hidden'} (Overview only)")
        if page.locator('[role=tab][aria-selected="true"]').count() != 1:
            bad.append(f"{tab}: exactly one workspace must be selected")
        clear = page.locator("#attn .ic.good").count() > 0
        if page.locator("#c-attn").is_visible() != clear or (tab == "traffic" and page.locator(".subbar").is_visible() == clear):
            bad.append(f"{tab}: all clear must show as the strip chip and no band; something to attend to as the band and no chip")
    if page.locator(".side .sidei .ic, .menuitem .ic").count() < 8 or page.locator(".side .sidei, .menuitem").evaluate_all("els => els.some(e => /[\u2302\u25b6\u25a6\u21c4\u2316\u2699\u271a\u21e9\u270e]/.test(e.textContent))"):
        bad.append("navigation and menu icons must be SVG, not font glyphs")
    page.click("#tb-nodes")
    return bad


def check_run(page, shot: str) -> list[str]:
    """Test run (webui/static/js/testrun.js): the library, a chosen scenario's timeline before Play with the CLI-only steps marked in
    words (U7), the Client's eye panel, and no sideways scroll. Returns the problems found."""
    bad = []
    page.click("#tb-run")
    page.wait_for_selector("#list .scnsel", state="visible")
    if page.locator("#tab-nodes").is_visible() or page.locator("#scndlg").count():
        bad.append("Test run should be the only workspace shown and the scenarios drawer should be gone")
    names = page.locator("#list .scnsel").evaluate_all("els => els.map(e => e.dataset.name)")
    for name in names:  # the preview says what is CLI-only before anything runs, and says it in words
        page.click(f'#list .scnsel[data-name="{name}"]')
        try:
            page.wait_for_function("n => document.querySelector('#runtitle').textContent.startsWith(n) && document.querySelectorAll('#timeline li').length > 0", arg=name, timeout=15000)
        except PlaywrightError:  # name the scenario: a bare timeout does not say which preview never drew
            bad.append(f"{name}: the preview drew no title or timeline within 15 s (title now: {page.locator('#runtitle').text_content()!r})")
            continue
        tags, notice = page.locator("#timeline .clitag").count(), page.locator("#runcli").is_visible()
        cli_exp = "(CLI only)" in page.locator("#expects").inner_text()
        if bool(tags or cli_exp) != notice:
            bad.append(f"{name}: the CLI-only notice and the CLI-only marks disagree")
        if tags and "CLI only" not in page.locator("#timeline .clitag").first.text_content():
            bad.append(f"{name}: a CLI-only mark without words")
        if page.locator("#run-export").is_visible():
            bad.append(f"{name}: export offered before any run")
    clipped = page.evaluate("""() => [...document.querySelectorAll('#list .scn')].filter(li => { const b = li.querySelector('.btn'), c = li.getBoundingClientRect(), r = b.getBoundingClientRect();
        return r.right > c.right + 1 || r.left < c.left - 1 || b.scrollWidth > b.clientWidth + 1 || r.width < 40; }).map(li => li.dataset.name)""")
    if clipped:  # D1 (#861): a long title must wrap, never push Play out of its card
        bad.append(f"Play button clipped or cut off on: {', '.join(clipped[:5])}")
    chips = page.locator("#scngroups [data-group]")  # D2: group chips with counts; D3: one sentence on the card
    total = int(page.locator('#scngroups [data-group="all"] .dim').inner_text())
    if total != page.locator("#list .scn").count() or sum(int(t) for t in page.locator('#scngroups [data-group]:not([data-group="all"]) .dim').all_inner_texts()) != total:
        bad.append("the group chips do not add up to the scenarios listed")
    if chips.count() > 2:
        chips.nth(1).click()
        shown = page.locator("#list .scn:visible").count()
        if shown != int(page.locator("#scngroups [data-group]").nth(1).locator(".dim").inner_text()) or page.locator("#list .scn:visible:not([data-group='" + page.locator("#scngroups [data-group]").nth(1).get_attribute("data-group") + "'])").count():
            bad.append("a group chip must show exactly its scenarios")
        page.click('#scngroups [data-group="all"]')
    if page.locator("#list .scnd").evaluate_all("els => els.some(e => /[.!?]\\s+\\S/.test(e.textContent.trim().replace(/\\b(e\\.g|i\\.e)\\./gi, '')))"):
        bad.append("a scenario card must show the first sentence only")
    if not page.locator("#run-eye").inner_text().strip():
        bad.append("Client's eye panel is empty")
    if page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth + 1"):
        wide = page.evaluate("[...document.querySelectorAll('#tab-run *')].filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 3).map(e => e.tagName + '#' + e.id + '.' + e.className)")
        bad.append(f"Test run scrolls sideways ({wide})")
    page.screenshot(path=shot)
    page.click("#tb-nodes")
    return bad


def check_hidden(page) -> list[str]:
    """W-11 (U1, U2): a hidden tab closes the governor feed and stops polling the cluster; showing it again resumes both."""
    bad = []
    page.evaluate("(() => { window.__reqs = 0; const f = window.fetch.bind(window); window.fetch = (...a) => { if (String(a[0]).includes('/api/cluster')) window.__reqs++; return f(...a); }; })()")  # an expression that ends in a function would be called by evaluate
    page.evaluate("Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(5200)
    if page.evaluate("window.__reqs") != 0:
        bad.append("the cluster was polled while the page was hidden")
    page.evaluate("Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(1500)
    page.evaluate("delete document.hidden")
    if page.evaluate("window.__reqs") < 1:
        bad.append("showing the page did not resume cluster polling at once")
    return bad


def check_home(page) -> list[str]:
    """Overview (webui/static/js/home.js): one card per node with its state in words, the three start cards, services with real or
    simulated, and a node card opens that node in Topology. Returns the problems found."""
    bad = []
    page.click("#tb-home")
    page.wait_for_selector("#home-nodes .hn", state="visible")
    if page.locator("#tab-home").is_hidden() or page.locator("#tab-nodes").is_visible():
        bad.append("Overview should be the only workspace shown")
    if page.locator("#home-nodes .hn").count() != page.evaluate("lastCl.nodes.length"):
        bad.append("Overview shows a different number of node cards than the snapshot has nodes")
    if page.locator("#home-nodes .hn .pill").evaluate_all("els => els.some(e => !e.textContent.trim().replace(/[^A-Za-z]/g, ''))"):
        bad.append("a node card shows its state without words")
    if page.locator(".home-start .hcard").count() != 3 or not page.locator("#home-svcs .hs .tag").count():
        bad.append("Overview lacks the start cards or the services row")
    if page.locator("#home-attn-list li").count() < 1:
        bad.append("Needs attention shows neither an item nor the all-clear line")
    if page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"):
        bad.append("Overview scrolls sideways")
    first = page.locator("#home-nodes .hn").first.get_attribute("data-open")
    page.locator("#home-nodes .hn").first.click()
    page.wait_for_selector("#nodepane", state="visible")
    if page.locator("#tab-home").is_visible() or first not in page.inner_text("#nodetitle"):
        bad.append("a node card did not open that node in Topology")
    page.click("#node-back")
    return bad


def check_analysis(page) -> list[str]:
    """The Traffic analysis screen (webui/static/js/analysis.js) with synthetic /api/traffic data: the river, the findings and the
    rhythm appear, a rate is not shown before two readings exist, a hash opens and clears the focused wire, a stale hash clears
    itself, and nothing polls while another tab is open (W-11). Leaves the page on the Traffic tab. Returns the problems found."""
    global _POLL_CHECKED
    bad, hits = [], {"n": 0}
    now = time.time()
    row = lambda who, svc, shape, n, se: {"who": who, "service": svc, "shape": shape, "n": n, "ok": n - se, "client_error": 0, "server_error": se, "ms": n * 4.0, "hist": [n, 0, 0, 0, 0, 0, 0, 0, 0]}
    recent = [[round(now - 300 + i * 5, 3), "unknown", "jira-mock", "GET /rest/api/2/serverInfo", 200, 3.0] for i in range(60)]
    recent += [[round(now - t, 3), "python-requests", "jira-mock", "GET /rest/api/2/search?jql", 503, 600.0] for t in (50, 120, 200)]
    body = {"now": round(now, 3), "edges": [5, 10, 25, 50, 100, 250, 500, 1000], "services": {"bmc-farm": True, "bcm-mock": True, "jira-mock": True},
            "streams": [row("unknown", "jira-mock", "GET /rest/api/2/serverInfo", 60, 0), row("python-requests", "jira-mock", "GET /rest/api/2/search?jql", 30, 3)], "recent": sorted(recent)}

    def answer(route):
        hits["n"] += 1
        route.fulfill(json=body)

    cap = {"starts": 0, "stops": 0, "reads": 0}

    def capture(route):
        url = route.request.url
        if url.endswith("/api/capture/start"):
            cap["starts"] += 1
            return route.fulfill(json={"ok": True, "node": "x", "seconds": 300})
        if url.endswith("/api/capture/stop"):
            cap["stops"] += 1
            return route.fulfill(json={"ok": True, "running": False})
        cap["reads"] += 1
        msgs = [{"t": now - 2, "dir": "in", "peer": "10.141.255.1", "peer_name": "slurmctld", "port": 6818, "size": 120, "type": "REQUEST_PING", "type_id": 1008, "kind": "request", "latency_ms": None, "version": 11520, "flags": 0, "body_length": 8},
                {"t": now - 1, "dir": "in", "peer": "10.141.0.9", "port": 6818, "size": 63, "type": "unknown", "type_id": None, "kind": "unknown", "latency_ms": None, "note": "the header does not parse"}]
        route.fulfill(json={"ok": True, "running": True, "node": "x", "messages": msgs if cap["reads"] == 1 else [], "next": 2, "ended": None, "error": None, "seconds_left": 290, "class": "P5"})

    page.route("**/api/capture/*", capture)
    page.route("**/api/traffic*", answer)
    page.evaluate("stopAnalysis(); startAnalysis()")
    try:
        page.wait_for_selector("#an-river .an-node", timeout=5000)
        page.wait_for_function("document.querySelectorAll('#an-found-list .an-f.no-retry, #an-found-list .an-f.timer').length >= 2", timeout=5000)
    except Exception:  # noqa: BLE001
        page.unroute("**/api/traffic*")
        page.unroute("**/api/capture/*")
        return ["the Traffic analysis screen did not draw the river and the findings from /api/traffic"]
    r = page.evaluate("""() => ({ status: document.getElementById('an-status').textContent, note: document.getElementById('an-river-note').textContent,
        nodes: document.querySelectorAll('#an-river .an-node').length, cols: document.querySelectorAll('.an-col').length, unk: document.querySelectorAll('.an-col.unk').length,
        rate: [...document.querySelectorAll('#an-river .an-ns')].some(n => /req\\/min/.test(n.textContent) && !/not measured/.test(n.textContent)) })""")
    if "recording" not in r["status"] or r["nodes"] != 9 or r["cols"] < 1 or r["unk"] < 1:
        bad.append(f"the analysis screen is incomplete: {r}")
    if r["rate"] or "Waiting for two readings" not in r["note"]:
        bad.append(f"a rate was shown before two readings existed: {r}")
    first = page.evaluate("clusterNow().nodes[0].name")
    page.evaluate(f"location.hash = {first!r}")
    page.wait_for_timeout(300)
    if not page.is_visible("#an-focus") or first not in page.inner_text("#an-focus"):
        bad.append("a node hash did not open the focused wire")
    try:
        page.wait_for_function("document.getElementById('an-capstate') && /Capturing/.test(document.getElementById('an-capstate').textContent) && document.querySelectorAll('#an-log tbody tr[data-i]').length >= 2", timeout=5000)
    except Exception:  # noqa: BLE001
        bad.append(f"the focused wire did not start a capture and show its messages: {page.inner_text('#an-capstate')!r}")
    if "unknown type" not in page.inner_text("#an-log") or page.locator(".an-cap").count() < 2 or "decoded" not in page.inner_text("#an-decoded").lower() or cap["starts"] != 1:
        bad.append(f"the capture panel is incomplete (an unknown type must say so in words; one capture started): starts={cap['starts']}")
    stops = cap["stops"]
    page.click("#an-clear")
    if cap["stops"] != stops + 1:
        bad.append("closing the focused wire did not stop the capture")
    if page.is_visible("#an-focus") or page.evaluate("location.hash") != "":
        bad.append("Clear focus did not clear the focus and the hash")
    page.evaluate("location.hash = 'no-such-node'")
    page.wait_for_timeout(200)
    if page.is_visible("#an-focus"):
        bad.append("a hash that names no node opened a focused wire")
    page.evaluate("history.replaceState(null, '', location.pathname + location.search)")
    if not _POLL_CHECKED:
        _POLL_CHECKED = True
        page.evaluate(f"location.hash = {first!r}")
        page.wait_for_function("document.getElementById('an-capstate') && /Capturing/.test(document.getElementById('an-capstate').textContent)", timeout=5000)
        stops = cap["stops"]
        page.click("#tb-nodes")
        before, reads = hits["n"], cap["reads"]
        page.wait_for_timeout(3500)  # a poll every 3 s (kept while visible, #538), a capture read every 2 s (stopped off the Traffic tab)
        if cap["reads"] != reads:
            bad.append("the wire capture kept reading while another tab was open (W-11)")
        if hits["n"] == before:
            bad.append("the traffic sampling stopped on another tab: it runs while the page is visible so a rate exists when Traffic opens (issue 538)")
        if cap["stops"] != stops + 1:
            bad.append("leaving the Traffic tab did not stop the capture")
        page.evaluate("history.replaceState(null, '', location.pathname + location.search)")
        page.click("#tb-traffic")
    page.unroute("**/api/traffic*")
    page.unroute("**/api/capture/*")
    page.evaluate("stopAnalysis(); startAnalysis()")
    return bad


STACK_DOWN = {"logins": [{"name": "login", "mode": "ssh", "port": 2222, "ip": "10.141.255.254"}, {"name": "login2", "mode": "teleport", "port": None, "ip": "10.141.255.252"}],
              "services": {k: False for k in ("bmc-farm", "bcm-mock", "jira-mock", "gpu-exporter", "teleport", "jump", "controller")}, "nodes": [], "actions": []}


def check_stack_down(browser, base_url: str, ui_token: str, vp: str, size: tuple[int, int], scheme: str, shot: str) -> list[str]:
    """With the stack down (SPEC W-10, issue 861 A1 and A2): one recovery command on the whole screen, and no list of nodes or services that
    cannot exist. Answered with sample data, so no cluster is touched."""
    bad = []
    pg = browser.new_page(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme)
    pg.add_init_script(TEST_HOOK)
    pg.route("**/api/cluster", lambda r: r.fulfill(json=STACK_DOWN))
    pg.route("**/api/flow*", lambda r: r.abort())
    pg.goto(login_url(base_url, ui_token))
    pg.wait_for_function("typeof selectTab === 'function'", timeout=15000)
    pg.wait_for_selector("#attn", timeout=15000)
    pg.wait_for_timeout(800)
    said = pg.evaluate("document.body.innerText.split('benchctl start').length - 1")
    if said != 1:
        bad.append(f"stack down ({vp} {scheme}): the recovery command shows {said} times on the screen, expected once")
    if pg.locator("#stackdown").count():
        bad.append("stack down: the #stackdown notice is back, the Needs attention entry is the one message")
    if pg.locator("#nodesmain").is_visible():
        bad.append(f"stack down ({vp} {scheme}): the node and service list must be hidden when nothing can answer")
    pg.screenshot(path=shot)
    pg.close()
    return bad


def check_help_copy(browser, base_url: str, ui_token: str, vp: str, size: tuple[int, int], scheme: str) -> list[str]:
    """Every code block of the help has a Copy button (issue 1047) that copies the block and says so."""
    ctx = browser.new_context(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme, permissions=["clipboard-read", "clipboard-write"])
    pg, errs, bad = ctx.new_page(), [], []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(login_url(base_url, ui_token))
    pg.goto(base_url + "/help/tutorials/01-first-cluster")
    pg.wait_for_selector(".copybtn", timeout=15000)
    if pg.locator(".copybtn").count() != pg.locator("pre.code").count():
        bad.append(f"help copy ({vp} {scheme}): not every code block has a Copy button")
    pg.locator(".copybtn").first.click()
    pg.wait_for_timeout(200)
    if pg.evaluate("navigator.clipboard.readText()") != pg.locator("pre.code code").first.inner_text().rstrip("\n"):
        bad.append(f"help copy ({vp} {scheme}): the clipboard does not hold the block")
    if "Copied" not in pg.locator(".copy-status").inner_text():
        bad.append(f"help copy ({vp} {scheme}): nothing announced the copy")
    bad += [f"help copy ({vp} {scheme}): page error: {e}" for e in errs]
    ctx.close()
    return bad


def check_run_link(browser, base_url: str, ui_token: str, vp: str, size: tuple[int, int], scheme: str) -> list[str]:
    """The help's scenario cards link to `/#run=NAME` (issue 1045): the page opens Test run with that scenario picked, not played."""
    pg = browser.new_page(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme)
    pg.goto(login_url(base_url, ui_token))
    pg.goto(base_url + "/#run=node-down")
    pg.wait_for_timeout(2500)
    bad = []
    if pg.locator("#tb-run").get_attribute("aria-selected") != "true":
        bad.append(f"run link ({vp} {scheme}): /#run=node-down did not open Test run")
    if "node-down" not in pg.evaluate("[...document.querySelectorAll('#list .scn.sel')].map(e => e.dataset.name)"):
        bad.append(f"run link ({vp} {scheme}): node-down is not the picked scenario")
    pg.close()
    return bad


def check_help_map(browser, base_url: str, ui_token: str, vp: str, size: tuple[int, int], scheme: str, shot: str) -> list[str]:
    """The help's cluster map (issue 1043): tiles from chapter 1's table, a click and the keyboard fill the panel, no console
    error, no sideways scroll, every tile at least 40 px tall."""
    bad, errs = [], []
    pg = browser.new_page(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme)
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(login_url(base_url, ui_token))
    pg.goto(base_url + "/help/manual/01-what-it-is")
    pg.wait_for_selector(".cmap-tile", timeout=15000)
    if pg.locator(".cmap-tile").count() < 10:
        bad.append(f"help map ({vp} {scheme}): fewer than 10 tiles")
    if pg.evaluate("Math.min(...[...document.querySelectorAll('.cmap-tile')].map(b => b.getBoundingClientRect().height))") < 40:
        bad.append(f"help map ({vp} {scheme}): a tile is under 40 px tall")
    pg.locator(".cmap-tile").first.click()
    if "Where you reach it" not in pg.locator(".cmap-detail").inner_text():
        bad.append(f"help map ({vp} {scheme}): a click did not fill the panel")
    pg.keyboard.press("Tab")
    pg.keyboard.press("Enter")
    if pg.locator(".cmap-tile[aria-pressed=true]").count() != 1 or pg.locator(".cmap-tile").nth(1).get_attribute("aria-pressed") != "true":
        bad.append(f"help map ({vp} {scheme}): Tab then Enter did not pick the next tile")
    if pg.evaluate("document.documentElement.scrollWidth - innerWidth") > 0:
        bad.append(f"help map ({vp} {scheme}): the page scrolls sideways")
    bad += [f"help map ({vp} {scheme}): console error: {e}" for e in errs]
    pg.screenshot(path=shot)
    pg.close()
    return bad


SEVEN_PARTS = ("bmc-farm", "bcm-mock", "jira-mock", "gpu-exporter", "teleport", "jump", "controller")


def check_services_count(browser, base_url: str, ui_token: str, vp: str, size: tuple[int, int], scheme: str) -> list[str]:
    """One definition of the services count (issue 861 A3, ADR 0089): with six of seven drawn parts answering, the top-strip chip, the
    Services list heading and (where shown) the Overview tile all say 6 of 7. Sample data, no cluster is touched."""
    pg = browser.new_page(viewport={"width": size[0], "height": size[1]}, color_scheme=scheme)
    pg.add_init_script(TEST_HOOK)
    sample = {**STACK_DOWN, "services": {k: k != "jump" for k in SEVEN_PARTS}}
    pg.route("**/api/cluster", lambda r: r.fulfill(json=sample))
    pg.route("**/api/flow*", lambda r: r.abort())
    pg.goto(login_url(base_url, ui_token))
    pg.wait_for_function("typeof selectTab === 'function'", timeout=15000)
    pg.wait_for_function("document.querySelector('#c-svc').textContent.includes('/')", timeout=15000)
    pg.wait_for_timeout(500)
    got = pg.evaluate("[document.querySelector('#c-svc').textContent, document.querySelector('#cnt-svc').textContent, document.querySelector('#kpis').textContent]")
    pg.close()
    bad = []
    if "6/7" not in got[0]:
        bad.append(f"services count ({vp} {scheme}): the strip chip says {got[0]!r}, expected 6/7")
    if "6 of 7" not in got[1]:
        bad.append(f"services count ({vp} {scheme}): the Services list says {got[1]!r}, expected 6 of 7")
    if got[2].strip() and "6 of 7" not in got[2].replace("\xa0", " "):
        bad.append(f"services count ({vp} {scheme}): the Overview tile says {got[2]!r}, expected 6 of 7")
    return bad


GL_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]  # software WebGL, so the scene draws without a GPU


def wait_mounted(pg, expr: str, seconds: int = 90) -> bool:
    """Poll with evaluate (wait_for_function runs its predicate through eval, which the page's own CSP forbids on purpose)."""
    for _ in range(seconds * 2):
        if pg.evaluate(expr):
            return True
        pg.wait_for_timeout(500)
    return False


def check_3d(browser, base_url: str, ui_token: str, scheme: str) -> list[str]:
    """The 3D topology (ADR 0092, issue 1054): mounted natively in a shadow root (no frame), one canvas and nowhere else, the menu an icon rail
    while it shows, the switcher in the scene's top bar, List and back, and the context given back when the tab is left. Needs WebGL: run in a
    browser started with GL_ARGS."""
    bad, errs = [], []
    press = lambda i: pg.evaluate(f"document.getElementById('{i}').click()")  # a DOM click: software WebGL keeps the page too busy for the actionability wait
    pg = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme=scheme)
    pg.on("pageerror", lambda e: errs.append(str(e.stack)[:420]))
    pg.add_init_script("window.__WB_TEST = true; try { sessionStorage.setItem('workbench-tab', 'nodes'); localStorage.setItem('workbench-m3d', 'on'); } catch (e) {}")
    pg.goto(login_url(base_url, ui_token))
    mounted = "(() => { const h = document.getElementById('m3dhost'), w = document.getElementById('m3dwrap'); return !!(h && h.shadowRoot && h.shadowRoot.querySelector('canvas')) && !w.dataset.busy && !w.hidden; })()"
    if not wait_mounted(pg, mounted):
        why = str(pg.evaluate("({m3d: typeof m3d === 'undefined' ? null : m3d, webgl: typeof webgl === 'undefined' ? null : webgl, busy: document.getElementById('m3dwrap').dataset.busy || null, note: document.getElementById('m3dnote').textContent})"))
        pg.close()
        return [f"3D view ({scheme}): the scene did not mount: {why} {errs[:2]}"]
    st = pg.evaluate("""() => { const h = document.getElementById('m3dhost'), s = h.shadowRoot; return {frames: document.querySelectorAll('iframe').length,
        canvases: s.querySelectorAll('canvas').length, pageCanvases: document.querySelectorAll('canvas').length, nav: document.querySelector('.shell').dataset.nav,
        navW: document.querySelector('.side').getBoundingClientRect().width, pressed: document.getElementById('vw-3d').getAttribute('aria-pressed'),
        slot: !!s.querySelector('slot[name=views]'), seg: document.getElementById('viewseg').slot, box: h.getBoundingClientRect().width,
        attn: getComputedStyle(document.querySelector('.subbar')).display} }""")
    if st["frames"] or st["canvases"] != 1 or st["pageCanvases"]:
        bad.append(f"3D view ({scheme}): expected one canvas in the shadow root and no frame, got {st}")
    if st["nav"] != "rail" or st["navW"] > 70:
        bad.append(f"3D view ({scheme}): the menu must be an icon rail while the scene shows: {st['nav']} {st['navW']}")
    if st["pressed"] != "true" or not st["slot"] or st["seg"] != "views":
        bad.append(f"3D view ({scheme}): the 3D/List switcher must sit in the scene's top bar: {st}")
    if st["box"] < 800 or st["attn"] != "none":
        bad.append(f"3D view ({scheme}): the scene must have the width and the attention bar must step aside: {st}")
    have = pg.evaluate("""() => { const c = JSON.parse(lastCluster || '{}'), sv = c.services || {}, ks = (c.nodes || []).map(n => n.kind || '');
        const t = (document.getElementById('m3dhost').shadowRoot.getElementById('labels') || {}).textContent || ''; return {k8s: ks.some(k => /k8s/.test(k)) || 'k8s-api' in sv, teleport: 'teleport' in sv, jump: 'jump' in sv,
        shows: {k8s: /kubectl|kube-apiserver|Kubernetes/i.test(t), teleport: /Teleport proxy/i.test(t), jump: /Jump host/i.test(t)}} }""")
    for part in ("k8s", "teleport", "jump"):
        if not have[part] and have["shows"][part]:
            bad.append(f"3D view ({scheme}): the cluster has no {part} but the scene draws it: {have}")  # issue 1055: absent parts are not drawn
    vp = pg.evaluate("""() => { const h = document.getElementById('m3dhost'), s = h.shadowRoot, app = s.getElementById('app'), td = s.getElementById('td'),
        stg = s.getElementById('stage').getBoundingClientRect(), hb = window.__wb && window.__wb.homeBox, top = s.querySelector('.top');
        return {dc: app.classList.contains('dc'), exp: td && td.getAttribute('aria-expanded'), h: stg.height,
          th: h.className, hbZ: hb ? hb.max.z - hb.min.z : null, finite: !!(hb && Number.isFinite(hb.min.x) && Number.isFinite(hb.max.z)),
          topW: top.getBoundingClientRect().width, topScrollW: top.scrollWidth,
          z: window.__wb && window.__wb.cam ? window.__wb.H() / window.__wb.cam.dist : null}; }""")
    if not vp["dc"] or vp["exp"] != "false" or "th-studio" not in vp["th"] or not vp["finite"]:
        bad.append(f"3D view ({scheme}): native mount must start with collapsed dock, studio look on dark page, and finite homeBox: {vp}")
    if vp["topScrollW"] > vp["topW"] + 1 or vp["z"] is None or vp["z"] < 0.75:
        bad.append(f"3D view ({scheme}): top bar must fit without clipping and initial zoom must settle at Overview (z >= 0.75): {vp}")
    if not have["k8s"] and (vp["hbZ"] is None or vp["hbZ"] >= 23.5):
        bad.append(f"3D view ({scheme}): dynamic homeBox without Kubernetes must frame tighter than full Z span (24): {vp}")
    pg.evaluate("document.getElementById('m3dhost').shadowRoot.getElementById('td').click()")
    pg.wait_for_timeout(350)
    vp1 = pg.evaluate("""() => { const s = document.getElementById('m3dhost').shadowRoot;
        return {dc: s.getElementById('app').classList.contains('dc'), exp: s.getElementById('td').getAttribute('aria-expanded'), h: s.getElementById('stage').getBoundingClientRect().height}; }""")
    pg.evaluate("document.getElementById('m3dhost').shadowRoot.getElementById('td').click()")
    pg.wait_for_timeout(350)
    vp2 = pg.evaluate("""() => { const s = document.getElementById('m3dhost').shadowRoot;
        return {dc: s.getElementById('app').classList.contains('dc'), exp: s.getElementById('td').getAttribute('aria-expanded'), h: s.getElementById('stage').getBoundingClientRect().height}; }""")
    pg.evaluate("try { localStorage.removeItem('wb-dock'); } catch (e) {}")
    if vp1["dc"] or vp1["exp"] != "true" or vp1["h"] >= vp["h"] - 80 or not vp2["dc"] or vp2["exp"] != "false" or vp2["h"] <= vp1["h"] + 80:
        bad.append(f"3D view ({scheme}): toggling #td must expand and collapse #dock and resize the stage: h0={vp['h']} expanded={vp1} collapsed={vp2}")
    pg.evaluate("setTheme('light')")
    th1 = pg.evaluate("document.getElementById('m3dhost').className")
    pg.evaluate("document.getElementById('m3dhost').shadowRoot.querySelector('#thpop [data-th=\"studio\"]').click()")
    th2 = pg.evaluate("document.getElementById('m3dhost').className")
    pg.evaluate("setTheme('dark'); setTheme('light')")
    th3 = pg.evaluate("document.getElementById('m3dhost').className")
    pg.evaluate("try { localStorage.removeItem('wb-theme'); } catch (e) {} setTheme('midnight')")
    if "th-toon" not in th1 or "th-studio" not in th2 or "th-studio" not in th3:
        bad.append(f"3D view ({scheme}): unpinned 3D look must follow page theme, and an explicit 3D pick must stick: light={th1!r} picked={th2!r} after={th3!r}")
    pg.evaluate(SYNTH_CLUSTER)  # sample cluster, and every later poll answers with the same one (the page polls every 2 s while the scene shows)
    snap = pg.evaluate("lastCluster")
    pg.route("**/api/cluster", lambda r: r.fulfill(body=snap, content_type="application/json"))
    pg.wait_for_timeout(2500)  # a poll already in flight lands first
    pg.evaluate(SYNTH_CLUSTER)
    press("vw-list")
    pg.wait_for_timeout(500)
    st = pg.evaluate("""() => ({shadow: document.getElementById('m3dhost').shadowRoot.childElementCount, nav: document.querySelector('.shell').dataset.nav,
        home: document.getElementById('viewseg').parentElement.className, list: getComputedStyle(document.getElementById('nodesmain')).display})""")
    if st["shadow"] or st["nav"] != "open" or st["home"] != "row viewrow" or st["list"] == "none":
        bad.append(f"3D view ({scheme}): List must unmount the scene, open the menu, seat the switcher and show the list: {st}")
    press("vw-3d")
    if not wait_mounted(pg, mounted):
        bad.append(f"3D view ({scheme}): the scene did not mount again after List")
    # a hidden page (another app in front) must not rebuild the scene: the same canvas is still there when it comes back (issue 1055)
    pg.evaluate("document.getElementById('m3dhost').shadowRoot.querySelector('canvas').__keep = 1")
    pg.evaluate("Object.defineProperty(document, 'hidden', {value: true, configurable: true}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(600)
    pg.evaluate("Object.defineProperty(document, 'hidden', {value: false, configurable: true}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(600)
    if not pg.evaluate("(() => { const c = document.getElementById('m3dhost').shadowRoot.querySelector('canvas'); return !!c && c.__keep === 1; })()"):
        bad.append(f"3D view ({scheme}): hiding the page and coming back must keep the scene, not rebuild it")
    # applying nodes changes what the cluster is made of: the scene is built again from the new cluster (issue 1055)
    grown = json.loads(snap); grown["nodes"].append({**grown["nodes"][0], "name": "cn099", "kind": "compute"})
    pg.unroute("**/api/cluster")
    pg.route("**/api/cluster", lambda r: r.fulfill(body=json.dumps(grown), content_type="application/json"))
    for _ in range(40):
        pg.wait_for_timeout(1500)
        if pg.evaluate("(() => { const c = document.getElementById('m3dhost').shadowRoot.querySelector('canvas'); return !!c && c.__keep !== 1 && !document.getElementById('m3dwrap').dataset.busy; })()"):
            break
    pg.wait_for_timeout(1500)
    if "cn099" not in pg.evaluate("document.getElementById('m3dhost').shadowRoot.textContent"):
        bad.append(f"3D view ({scheme}): a node added to the cluster must appear in the scene (the scene is rebuilt)")
    press("tb-home")
    pg.wait_for_timeout(600)
    if pg.evaluate("document.getElementById('m3dhost').shadowRoot.childElementCount"):
        bad.append(f"3D view ({scheme}): leaving the tab must unmount the scene and give the WebGL context back")
    bad += [f"3D view ({scheme}): page error {e}" for e in errs]
    pg.close()
    return bad


def check_map2d(browser, base_url: str, ui_token: str, scheme: str, shot: str | None = None) -> list[str]:
    """The 2D map (issue 1055): a layout choice over the same data, no WebGL needed. It draws the units of the cluster and no part the cluster lacks,
    a click opens the unit's panel (with fault buttons for a node), Escape closes it, and the list stays one click away."""
    bad, errs = [], []
    pg = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme=scheme)
    pg.on("pageerror", lambda e: errs.append(str(e.stack)[:420]))
    pg.add_init_script("window.__WB_TEST = true; try { sessionStorage.setItem('workbench-tab', 'nodes'); localStorage.setItem('workbench-m3d', '2d'); } catch (e) {}")
    sample = json.loads((ROOT / "webui/tests/js/fixtures/topo-clusters.json").read_text())["access"]  # a fixed cluster with its graph (scripts/make_topo_fixture.py)
    sample = {**sample, "actions": [{"id": "power-off", "label": "Power off", "gpu_only": False}, {"id": "clear", "label": "Clear faults", "gpu_only": False}]}
    pg.route("**/api/cluster", lambda r: r.fulfill(json=sample))
    pg.goto(login_url(base_url, ui_token))
    for _ in range(60):
        if pg.evaluate("document.querySelectorAll('#t2dmap .pi[data-kind=cpu], #t2dmap .pi[data-kind=gpu]').length") > 0:  # the first snapshot may still be on its way
            break
        pg.wait_for_timeout(250)
    st = pg.evaluate("""() => { const c = JSON.parse(lastCluster || '{}'), sv = c.services || {}, ks = (c.nodes || []).map(n => n.kind || ''),
        zones = [...document.querySelectorAll('#t2dmap .pz text')].map(t => t.textContent.trim()), box = document.getElementById('t2dmap').getBoundingClientRect();
        return {units: document.querySelectorAll('#t2dmap .pi').length, nodes: (c.nodes || []).length, zones, w: box.width, h: box.height, pressed: document.getElementById('vw-2d').getAttribute('aria-pressed'),
        seg: document.getElementById('viewseg').parentElement.id, nav: document.querySelector('.shell').dataset.nav, k8s: ks.some(k => /k8s/.test(k)) || 'k8s-api' in sv, teleport: 'teleport' in sv,
        wrap: !document.getElementById('t2dwrap').hidden, m3d: document.getElementById('m3dwrap').hidden, list: getComputedStyle(document.getElementById('nodesmain')).display} }""")
    if st["units"] < st["nodes"] + 2 or not st["wrap"] or not st["m3d"]:
        bad.append(f"2D map ({scheme}): it should draw every node plus the access and control units: {st}")
    if st["pressed"] != "true" or st["seg"] != "t2dbar" or st["nav"] != "rail":
        bad.append(f"2D map ({scheme}): the switcher belongs in the map's bar and the menu is an icon rail: {st}")
    if st["w"] < 600 or st["h"] < 150:
        bad.append(f"2D map ({scheme}): the map is too small to read: {st}")
    if st["nodes"] and pg.evaluate("document.querySelectorAll('#t2dmap .pe').length") == 0:
        bad.append(f"2D map ({scheme}): the connections of the cluster must be drawn")
    pg.evaluate("trHist.push({t: Date.now(), from: 'clients', to: 'bmc-farm', n: 30}); paintMapTraffic()")
    hot = pg.evaluate("(document.querySelector('#t2dmap .pe[data-from=clients][data-to=bmc-farm]') || {dataset: {}}).dataset.hot")
    if hot != "3":
        bad.append(f"2D map ({scheme}): requests to a service must light its connection (hot {hot!r})")
    bad += check_map2d_links(pg, scheme)
    if not st["k8s"] and any("Kubernetes" in z for z in st["zones"]):
        bad.append(f"2D map ({scheme}): the cluster has no Kubernetes but the map draws it: {st['zones']}")
    if not st["teleport"] and any(z.startswith("Teleport") for z in st["zones"]):
        bad.append(f"2D map ({scheme}): Teleport is not built but drawn")
    if not pg.evaluate("!!document.querySelector('#t2dmap .pi[data-kind=cpu], #t2dmap .pi[data-kind=gpu]')"):
        pg.close()
        return bad + [f"2D map ({scheme}): no node was drawn: {st}"]
    w_before = pg.evaluate("document.getElementById('t2dmap').getBoundingClientRect().width")
    pg.evaluate("document.querySelector('#t2dmap .pi[data-kind=cpu], #t2dmap .pi[data-kind=gpu]').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
    pg.wait_for_timeout(300)
    d = pg.evaluate("""() => ({open: !document.getElementById('t2ddetail').hidden, acts: document.querySelectorAll('#t2ddetail [data-act]').length, sel: document.querySelectorAll('#t2dmap .pi.sel').length,
        opener: !!document.getElementById('t2d-open'), w: document.getElementById('t2dmap').getBoundingClientRect().width})""")
    if not d["open"] or d["sel"] != 1 or not d["opener"]:
        bad.append(f"2D map ({scheme}): clicking a node must open its panel: {d}")
    if abs(d["w"] - w_before) >= 2:
        bad.append(f"2D map ({scheme}): opening #t2ddetail must float without shrinking the map (before={w_before}, after={d['w']})")
    if d["open"] and d["acts"] < 2:
        bad.append(f"2D map ({scheme}): a node's panel needs its fault and fix buttons: {d}")
    z_check = pg.evaluate("""() => {
        const vb0 = document.getElementById('t2dmap').getAttribute('viewBox');
        document.getElementById('t2d-zin').click(); document.getElementById('t2d-zin').click();
        const lodIn = document.getElementById('t2dmap').dataset.lod, vbIn = document.getElementById('t2dmap').getAttribute('viewBox');
        const crumbs = [...document.querySelectorAll('#t2dcrumb .cb')].map(b => b.textContent);
        document.getElementById('t2d-zfit').click();
        const lodFit = document.getElementById('t2dmap').dataset.lod;
        document.getElementById('t2d-zout').click();
        const lodOut = document.getElementById('t2dmap').dataset.lod;
        document.getElementById('t2d-zfit').click();
        const miniZones = document.querySelectorAll('#t2dminisvg .mz').length, miniBox = document.querySelectorAll('#t2dminisvg .mvbox').length;
        const firstZone = document.querySelector('#t2dminisvg .mz');
        if (firstZone) firstZone.dispatchEvent(new MouseEvent('click', {bubbles: true}));
        const vbMini = document.getElementById('t2dmap').getAttribute('viewBox');
        document.getElementById('t2d-zfit').click();
        return {vb0, lodIn, vbIn, crumbs, lodFit, lodOut, miniZones, miniBox, vbMini, ticks: document.querySelectorAll('#t2d-mk .tk').length};
    }""")
    if z_check["lodIn"] != "2" or z_check["lodFit"] != "1" or z_check["lodOut"] != "0" or z_check["vbIn"] == z_check["vb0"]:
        bad.append(f"2D map ({scheme}): zoom controls must step through LOD 2 -> 1 -> 0: {z_check}")
    if "Cluster" not in z_check["crumbs"] or len(z_check["crumbs"]) < 2 or z_check["miniZones"] < 3 or z_check["miniBox"] != 1 or z_check["vbMini"] == z_check["vb0"]:
        bad.append(f"2D map ({scheme}): breadcrumb and minimap must reflect and navigate the viewport: {z_check}")
    if z_check["ticks"] < 1:
        bad.append(f"2D map ({scheme}): timeline strip must record flow event ticks: {z_check}")
    if shot:
        pg.screenshot(path=shot)
    pg.evaluate("document.getElementById('t2dwrap').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))")
    pg.wait_for_timeout(200)
    if pg.evaluate("!document.getElementById('t2ddetail').hidden"):
        bad.append(f"2D map ({scheme}): Escape must close the panel")
    pg.evaluate("document.querySelector('#t2dmap .pi').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
    pg.evaluate("document.getElementById('t2d-open') && document.getElementById('t2d-open').click()")
    pg.wait_for_timeout(500)
    pg.evaluate("(() => { const s = document.getElementById('t2dstyle'); s.value = 'badge'; s.dispatchEvent(new Event('change')); })()")
    pg.wait_for_timeout(200)
    sty = pg.evaluate("({badge: document.querySelectorAll('#t2dmap .pi.st-badge').length, units: document.querySelectorAll('#t2dmap .pi').length, icons: document.querySelectorAll('#t2dmap .pi .pic').length})")
    if not sty["units"] or sty["badge"] != sty["units"] or sty["icons"] < sty["units"]:
        bad.append(f"2D map ({scheme}): the Badges style must draw every unit with its icon: {sty}")
    pg.evaluate("(() => { const s = document.getElementById('t2dstyle'); s.value = 'card'; s.dispatchEvent(new Event('change')); })()")
    pg.evaluate("document.getElementById('t2d-arch').click()")
    pg.wait_for_timeout(500)
    if not pg.evaluate("!!document.querySelector('dialog[open], .sheet:not([hidden])')"):
        bad.append(f"2D map ({scheme}): the Cluster architecture button must open the architecture sheet")
    for _ in range(20):  # the sheet draws its preview once the options are read
        if pg.evaluate("document.querySelectorAll('#pl-preview .pi').length > 0"):
            break
        pg.wait_for_timeout(250)
    pg.evaluate("document.querySelector('[data-step=pl-cpu][data-d=\"1\"]').click()")
    pg.wait_for_timeout(300)
    pv = pg.evaluate("({units: document.querySelectorAll('#pl-preview .pi').length, added: document.querySelectorAll('#pl-preview .pi[data-diff=new]').length, plus: document.querySelectorAll('#pl-preview .pvplus').length, meter: document.querySelectorAll('#pl-meter rect').length})")
    if not pv["units"] or not pv["added"] or pv["plus"] != pv["added"] or pv["meter"] < 1:
        bad.append(f"2D map ({scheme}): the architecture sheet must preview the cluster, mark a node it adds with a + and show the memory meter: {pv}")
    pg.evaluate("document.querySelector('[data-step=pl-cpu][data-d=\"-1\"]').click()")
    pg.keyboard.press("Escape")
    pg.evaluate("document.getElementById('vw-list').click()")
    pg.wait_for_timeout(300)
    lst = pg.evaluate("({map: document.getElementById('t2dwrap').hidden, list: getComputedStyle(document.getElementById('nodesmain')).display, nav: document.querySelector('.shell').dataset.nav, seg: document.getElementById('viewseg').parentElement.className})")
    if not lst["map"] or lst["list"] == "none" or lst["nav"] != "open":
        bad.append(f"2D map ({scheme}): List must hide the map and show the list: {lst}")
    pg.evaluate("document.getElementById('vw-2d').click()")
    pg.wait_for_timeout(300)
    if pg.evaluate("document.getElementById('t2dwrap').hidden || document.querySelectorAll('#t2dmap .pi').length === 0"):
        bad.append(f"2D map ({scheme}): the map must come back after the list")
    bad += [f"2D map ({scheme}): page error {e}" for e in errs]
    pg.close()
    fresh = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme=scheme)  # a first visit: nothing stored but the layout choice
    fresh.add_init_script("try { localStorage.setItem('workbench-m3d', '2d'); } catch (e) {}")
    fresh.goto(login_url(base_url, ui_token))
    fresh.wait_for_timeout(1500)
    land = fresh.evaluate("({tab: document.getElementById('main').dataset.tab, map: !document.getElementById('t2dwrap').hidden})")
    if land != {"tab": "nodes", "map": True}:
        bad.append(f"2D map ({scheme}): the tool must open on the Topology dashboard: {land}")
    fresh.close()
    return bad


def check_switch(browser, base_url: str, ui_token: str, scheme: str) -> list[str]:
    """One tool, three layouts (issues 1055, 1058): coordinated 2D <-> 3D morph (top-down -> isometric in, isometric -> top-down out),
    switcher stays visible while building, shared selection across layouts, rapid toggle safety, and reduced motion instant cut."""
    bad, errs = [], []
    pg = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme=scheme)
    pg.on("pageerror", lambda e: errs.append(str(e.stack)[:420]))
    pg.add_init_script("window.__WB_TEST = true; try { sessionStorage.setItem('workbench-tab', 'nodes'); localStorage.setItem('workbench-m3d', '2d'); } catch (e) {}")
    sample = json.loads((ROOT / "webui/tests/js/fixtures/topo-clusters.json").read_text())["access"]
    pg.route("**/api/cluster", lambda r: r.fulfill(json={**sample, "actions": []}))
    pg.goto(login_url(base_url, ui_token))
    for _ in range(60):
        if pg.evaluate("document.querySelectorAll('#t2dmap .pi[data-kind=cpu]').length > 0"):
            break
        pg.wait_for_timeout(250)
    pg.evaluate("document.querySelector('#t2dmap .pi[data-id=n-cn002]').dispatchEvent(new MouseEvent('click', {bubbles: true})); document.getElementById('vw-3d').click()")
    ghost = pg.evaluate("""() => { const s = document.getElementById('viewseg').getBoundingClientRect();
        return {ghost: !!document.getElementById('m3dghost'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, segW: s.width, segH: s.height}; }""")
    if not ghost["ghost"] and not ghost["reduced"]:
        bad.append(f"switch ({scheme}): the map must stay as a picture while the scene builds: {ghost}")
    if ghost["segW"] <= 0 or ghost["segH"] <= 0:
        bad.append(f"switch ({scheme}): the 3D | 2D | List switcher must stay visible while the scene mounts: {ghost}")
    mounted = "(() => { const h = document.getElementById('m3dhost'), w = document.getElementById('m3dwrap'); return !!(h && h.shadowRoot && h.shadowRoot.querySelector('canvas')) && !w.dataset.busy && !w.hidden; })()"
    if not wait_mounted(pg, mounted):
        pg.close()
        return bad + [f"switch ({scheme}): the scene did not mount {errs[:2]}"]
    wait_mounted(pg, "(() => !document.getElementById('m3dghost') && !document.getElementById('m3dhold') && window.__wb && window.__wb.cam && window.__wb.cam.pitch < 0.9)()", seconds=15)
    pg.wait_for_timeout(200)
    st = pg.evaluate("""() => ({canvases: document.querySelectorAll('canvas').length + document.getElementById('m3dhost').shadowRoot.querySelectorAll('canvas').length,
        ghost: !!document.getElementById('m3dghost'), hold: !!document.getElementById('m3dhold'), sel: v2dSel,
        chip: (document.getElementById('m3dlinks') || {}).textContent || '', pitch: window.__wb && window.__wb.cam ? window.__wb.cam.pitch : null})""")
    if st["canvases"] != 1 or st["ghost"] or st["hold"] or st["sel"] != "n-cn002" or not re.search(r"[1-9]\d* measured", st["chip"]) or "declared" not in st["chip"]:
        bad.append(f"switch ({scheme}): one canvas, picture/hold gone, same part chosen and link counts in the scene's bar: {st}")
    if st["pitch"] is None or st["pitch"] >= 0.9:
        bad.append(f"switch ({scheme}): 2D -> 3D camera should settle to isometric (~0.52 rad), got pitch={st['pitch']!r}")
    ep = pg.evaluate("""() => { const ks = Object.keys(window.__wb.OBJ);
        window.__wb.select('login2'); const s2 = v2dSel;
        return {hasLogins: ['login', 'login2', 'login3'].every(k => ks.includes(k)),
          hasSvcs: ['s-bmc', 's-bcm', 's-jira', 's-gpuexp'].every(k => ks.includes(k)),
          noUnbuilt: ['s-prom', 's-alert', 's-grafana', 's-slurmrestd', 's-jirareal', 's-dcgm'].every(k => !ks.includes(k)),
          sel2: s2, ks}; }""")
    if not (ep["hasLogins"] and ep["hasSvcs"] and ep["noUnbuilt"]) or ep["sel2"] != "a-login2":
        bad.append(f"switch ({scheme}): 3D scene must match 2D logins and built services 1:1: {ep}")
    pg.evaluate("""() => { const sr = document.getElementById('m3dhost').shadowRoot, r2x = sr.querySelector('[data-r2x]');
        if (r2x) r2x.click();
        window.__wb.select('pool-cpu');
        window.__wb.fly({target: window.__wb.OBJ['pool-cpu'].group.position.clone().setY(1.8), dist: window.__wb.H() / 2}, 1); }""")
    pg.wait_for_timeout(100)
    pg.evaluate("""() => { const stg = document.getElementById('m3dhost').shadowRoot.getElementById('stage'), r = stg.getBoundingClientRect();
        stg.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2})); }""")
    pg.wait_for_timeout(300)
    vis = pg.evaluate("""() => Object.values(window.__wb.OBJ).filter(o => o.kind === 'node' && o.n.k === 'cpu')
        .map(o => ({id: o.id, vis: o.body.visible, grp: o.group.visible}))""")
    if not vis or not all(v["vis"] and v["grp"] for v in vis):
        bad.append(f"switch ({scheme}): hovering a node inside a selected rack must keep every CPU node visible: {vis}")
    pg.evaluate("window.__wb && window.__wb.select('n-gpu001')")
    pg.wait_for_timeout(300)
    if pg.evaluate("v2dSel") != "n-gpu001":
        bad.append(f"switch ({scheme}): a part chosen in the scene must become the map's selection: {pg.evaluate('v2dSel')}")
    pg.evaluate("document.getElementById('vw-2d').click()")
    pg.wait_for_timeout(550)
    back = pg.evaluate("({sel: (document.querySelector('#t2dmap .pi.sel') || {dataset: {}}).dataset.id, canvases: document.getElementById('m3dhost').shadowRoot ? document.getElementById('m3dhost').shadowRoot.querySelectorAll('canvas').length : 0})")
    if back != {"sel": "n-gpu001", "canvases": 0}:
        bad.append(f"switch ({scheme}): back on the map the scene's choice must be selected and the scene disposed: {back}")
    if not pg.evaluate("document.getElementById('t2d-deep3d').hidden"):
        pg.evaluate("document.getElementById('t2d-deep3d').click()")
        if not wait_mounted(pg, mounted):
            bad.append(f"switch ({scheme}): #t2d-deep3d deep zoom did not mount 3D")
        else:
            wait_mounted(pg, "(() => !document.getElementById('m3dghost') && !document.getElementById('m3dhold') && window.__wb && window.__wb.cam && window.__wb.cam.pitch < 0.9)()", seconds=15)
            pg.evaluate("document.getElementById('vw-2d').click()")
            pg.wait_for_timeout(550)
    pg.evaluate("document.getElementById('vw-3d').click(); document.getElementById('vw-2d').click()")
    for _ in range(20):
        if pg.evaluate("document.getElementById('m3dwrap').dataset.busy !== '1' && !document.getElementById('t2dwrap').hidden"):
            break
        pg.wait_for_timeout(250)
    pg.wait_for_timeout(300)
    rap = pg.evaluate("""() => ({canvases: document.querySelectorAll('canvas').length + (document.getElementById('m3dhost').shadowRoot ? document.getElementById('m3dhost').shadowRoot.querySelectorAll('canvas').length : 0),
        ghost: !!document.getElementById('m3dghost'), hold: !!document.getElementById('m3dhold'), mapHidden: document.getElementById('t2dwrap').hidden})""")
    if rap != {"canvases": 0, "ghost": False, "hold": False, "mapHidden": False}:
        bad.append(f"switch ({scheme}): rapid 2D -> 3D -> 2D toggle must leave 0 canvases, no ghost/hold, and 2D map visible: {rap}")
    pg.evaluate("document.getElementById('vw-list').click()")
    pg.wait_for_timeout(500)
    if pg.evaluate("document.getElementById('nodepane').hidden || openNode !== 'gpu001'"):
        bad.append(f"switch ({scheme}): the node chosen on the map must open in the list")
    bad += [f"switch ({scheme}): page error {e}" for e in errs]
    pg.close()
    if scheme == "dark":
        rm_errs = []
        rm = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme=scheme, reduced_motion="reduce")
        rm.on("pageerror", lambda e: rm_errs.append(str(e.stack)[:420]))
        rm.add_init_script("window.__WB_TEST = true; try { sessionStorage.setItem('workbench-tab', 'nodes'); localStorage.setItem('workbench-m3d', '2d'); } catch (e) {}")
        rm.route("**/api/cluster", lambda r: r.fulfill(json={**sample, "actions": []}))
        rm.goto(login_url(base_url, ui_token))
        for _ in range(60):
            if rm.evaluate("document.querySelectorAll('#t2dmap .pi[data-kind=cpu]').length > 0"):
                break
            rm.wait_for_timeout(250)
        rm.evaluate("document.getElementById('vw-3d').click()")
        if rm.evaluate("!!document.getElementById('m3dghost')"):
            bad.append("switch (reduced motion): 2D -> 3D must not create #m3dghost")
        if not wait_mounted(rm, mounted):
            bad.append("switch (reduced motion): the scene did not mount")
        else:
            rm.evaluate("document.getElementById('vw-2d').click()")
            rm.wait_for_timeout(120)
            if rm.evaluate("document.getElementById('m3dhost').shadowRoot ? document.getElementById('m3dhost').shadowRoot.querySelectorAll('canvas').length : 0") != 0:
                bad.append("switch (reduced motion): 3D -> 2D must dispose WebGL immediately")
        bad += [f"switch (reduced motion): page error {e}" for e in rm_errs]
        rm.close()
    return bad


def check_map2d_links(pg, scheme: str) -> list[str]:
    """The 2D map's connections (issue 1055): lanes with arrows, measured solid and declared dashed, live packets and counters on measured links only,
    a declared link never lit, the plane filter, the legend toggle, a link's card, and a selected unit's whole way."""
    bad = []
    shape = pg.evaluate("""() => { const pe = [...document.querySelectorAll('#t2dmap .pe')];
        return {n: pe.length, drawn: pe.every(g => (g.querySelector('.pk-l').getAttribute('d') || '').startsWith('M')), arrows: pe.every(g => /url\\(#t2a-/.test(g.querySelector('.pk-l').getAttribute('marker-end') || '')),
          dashed: pe.filter(g => g.dataset.measured === 'false').every(g => getComputedStyle(g.querySelector('.pk-l')).strokeDasharray !== 'none'),
          solid: pe.filter(g => g.dataset.measured === 'true').every(g => getComputedStyle(g.querySelector('.pk-l')).strokeDasharray === 'none')} }""")
    if not (shape["n"] and shape["drawn"] and shape["arrows"] and shape["dashed"] and shape["solid"]):
        bad.append(f"2D map ({scheme}): every link needs a routed path with an arrow, solid when measured and dashed when declared: {shape}")
    pg.evaluate("""trHist.push({t: Date.now(), from: 'teleport', to: 'login2', n: 50}); paintMapTraffic();
        onFlow({level: 0, cursor: 5, events: [{from: 'clients', to: 'bmc-farm', n: 4, err: 1}], totals: {}, errors: {}, reachable: {}})""")
    pg.wait_for_timeout(400)
    tr = pg.evaluate("""() => { const c = document.querySelector('#t2dmap .pcnt[data-id="clients>bmc-farm:api"]');
        return {declared: (document.querySelector('#t2dmap .pe[data-from=teleport][data-to=login2]') || {dataset: {}}).dataset.hot, pills: [...document.querySelectorAll('#t2dmap .pk')].filter(p => p.getAttribute('visibility') === 'visible').map(p => p.textContent),
          counter: c && c.getAttribute('visibility') === 'visible' ? c.textContent : null, err: (document.querySelector('#t2dmap .pe[data-id="clients>bmc-farm:api"]') || {dataset: {}}).dataset.err} }""")
    if tr["declared"] not in ("0", None):
        bad.append(f"2D map ({scheme}): a declared link must never show traffic: {tr}")
    if not tr["counter"] or "✗" not in tr["counter"] or tr["err"] != "1":
        bad.append(f"2D map ({scheme}): a busy measured link needs its count, with errors marked ✗ and the link red: {tr}")
    if not pg.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches") and not any("Redfish" in p for p in tr["pills"]):
        bad.append(f"2D map ({scheme}): a request must ride its link as a labelled packet: {tr}")
    pg.evaluate("document.querySelector('#t2dplanes [data-plane=management]').click()")
    off = pg.evaluate("[...document.querySelectorAll('#t2dmap .pe')].every(g => (g.dataset.plane === 'management') !== (g.dataset.off === '1'))")
    pg.evaluate("document.querySelector('#t2dplanes [data-plane=all]').click()")
    if not off:
        bad.append(f"2D map ({scheme}): the Management filter must step every other plane back and only those")
    init_leg = pg.evaluate("[document.getElementById('t2dlegend').hidden, document.getElementById('t2d-leg').getAttribute('aria-expanded')]")
    pg.evaluate("document.getElementById('t2d-leg').click()")
    shown_leg = pg.evaluate("[document.getElementById('t2dlegend').hidden, document.getElementById('t2d-leg').getAttribute('aria-expanded')]")
    pg.evaluate("document.getElementById('t2d-leg').click()")
    if init_leg != [True, "false"] or shown_leg != [False, "true"] or not pg.evaluate("document.getElementById('t2dlegend').hidden"):
        bad.append(f"2D map ({scheme}): the Legend button must start closed and toggle the floating legend: init={init_leg} shown={shown_leg}")
    pg.evaluate("document.querySelector('#t2dmap .pe[data-id=\"clients>bmc-farm:api\"] .pw').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
    pg.wait_for_timeout(200)
    card = pg.evaluate("document.getElementById('t2ddetail').hidden ? '' : document.getElementById('t2ddetail').textContent")
    if "BMC farm" not in card or "measured" not in card.lower():
        bad.append(f"2D map ({scheme}): clicking a link must open its card (ends, kind, measured or declared): {card[:160]!r}")
    pg.evaluate("document.querySelector('#t2dmap .pi[data-id=a-login2]').dispatchEvent(new MouseEvent('click', {bubbles: true}))")
    pg.wait_for_timeout(200)
    way = pg.evaluate("""() => ({tp: (document.querySelector('#t2dmap .pe[data-id="teleport>login2:teleport"]') || {dataset: {}}).dataset.on, bmc: document.querySelector('#t2dmap .pe[data-id="clients>bmc-farm:api"]').dataset.on,
        links: document.querySelectorAll('#t2ddetail [data-link]').length})""")
    if way["tp"] != "1" or way["bmc"] or not way["links"]:
        bad.append(f"2D map ({scheme}): a selected unit must light its own way only and list its links: {way}")
    pg.evaluate("document.getElementById('t2d-x').click()")
    return bad


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def capture(out: Path) -> dict:
    """{"shots": [paths], "console_errors": [...], "overflow": [...], "a11y": [...]}"""
    out.mkdir(parents=True, exist_ok=True)
    port = free_port()
    proc = subprocess.Popen([sys.executable, "-m", "webui", str(port)], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    result: dict = {"shots": [], "console_errors": [], "overflow": [], "a11y": []}
    try:
        base_url = proc.stdout.readline().split("UI: ")[1].strip().removesuffix("/login")
        ui_token = (ROOT / "compose/generated/secrets/ui_token").read_text().strip()  # a one-time code, no token in the URL (#466)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            first = browser.new_page(viewport={"width": 1280, "height": 900}, color_scheme="light")  # nothing stored: dark first; the one page that keeps the CSP (#517)
            first.on("console", lambda m, r=result: r["a11y"].append("CSP violation: " + m.text[:160]) if "Content Security Policy" in m.text else None)
            first.goto(login_url(base_url, ui_token))
            first.wait_for_timeout(500)
            for tab in first.locator("nav a, nav button, [role=tab]").all()[:12]:  # visit each screen so its templates run under the policy
                with contextlib.suppress(PlaywrightError):  # a tab that is hidden or covered is not what this loop checks
                    tab.click(timeout=1500)
                    first.wait_for_timeout(400)
            if first.evaluate("document.documentElement.dataset.theme") != "midnight":
                result["a11y"].append("a first visit does not start in the dark theme")
            first.close()
            for theme in ("light", "dark", "midnight", "dim"):      # no flash: with the app's own scripts blocked, <html> already carries the saved theme
                fp = browser.new_page(viewport={"width": 1280, "height": 900}, bypass_csp=True)
                fp.route("**/static/js/main.js", lambda route: route.abort())
                fp.add_init_script(f"localStorage.setItem('workbench-theme','{theme}')")
                fp.goto(login_url(base_url, ui_token))
                fp.wait_for_timeout(400)
                if fp.evaluate("document.documentElement.dataset.theme") != theme:
                    result["a11y"].append(f"theme flash: saved {theme}, but the first paint has no theme (theme-init.js did not run)")
                fp.close()
            gl = p.chromium.launch(args=GL_ARGS)
            for scheme in ("light", "dark"):
                result["a11y"].extend(check_3d(gl, base_url, ui_token, scheme))
                result["a11y"].extend(check_switch(gl, base_url, ui_token, scheme))
            gl.close()
            for scheme in ("light", "dark"):
                result["a11y"].extend(check_map2d(browser, base_url, ui_token, scheme, str(out / f"map2d-desktop-{scheme}.png")))
                result["shots"].append(str(out / f"map2d-desktop-{scheme}.png"))
            for scheme in ("light", "dark"):
                for vp, (w, h) in VIEWPORTS.items():
                    page = browser.new_page(viewport={"width": w, "height": h}, color_scheme=scheme, bypass_csp=True)
                    page.add_init_script(TEST_HOOK)
                    page.add_init_script("localStorage.setItem('workbench-theme','auto')")  # the shots follow the system scheme; the default is checked above
                    page.on("console", lambda m, r=result: r["console_errors"].append(m.text + " " + m.location.get("url", "")) if m.type == "error" else None)
                    page.on("pageerror", lambda e, r=result: r["console_errors"].append(str(e)))
                    deadline = time.time() + 15
                    while True:
                        try:
                            page.goto(login_url(base_url, ui_token))
                            break
                        except Exception:
                            if time.time() > deadline:
                                raise
                            time.sleep(0.3)
                    page.wait_for_timeout(2000)
                    page.wait_for_function("typeof selectTab === 'function'", timeout=15000)  # main.js loads the test hook after its own imports
                    for problem in check_wire(page):
                        result["a11y"].append(f"wire component {vp} {scheme}: {problem}")
                    path = out / f"dashboard-{vp}-{scheme}.png"
                    page.screenshot(path=str(path), full_page=True)
                    result["shots"].append(str(path))
                    if page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"):
                        result["overflow"].append(f"dashboard {vp} {scheme}")
                    for sel in ("#banner", "#attn", "#list .btn", "#services .er", ".node"):
                        if page.locator(sel).count() == 0:
                            result["a11y"].append(f"dashboard is missing {sel}")
                    down = "simulation stack is not running" in page.locator("#attn").inner_text()  # stack down: one notice, nothing repeating it
                    for sel in ("#svcpanel", "#br-compute"):
                        if page.locator(sel).is_visible() == down:
                            result["a11y"].append(f"{sel} must be {'hidden' if down else 'shown'} when the stack is {'down' if down else 'up'}")
                    page.keyboard.press("Tab")  # the skip link is the first stop
                    if not page.evaluate("document.activeElement.className === 'skip'"):
                        result["a11y"].append("skip link is not the first tab stop")
                    # landmarks and heading, theme toggle
                    if page.locator("main#main").count() != 1 or page.locator("header.top h1").count() != 1 or page.locator("aside").count() != 0:
                        result["a11y"].append("missing main landmark or page heading")
                    page.click("#theme")
                    if page.evaluate("document.documentElement.dataset.theme") != "light":
                        result["a11y"].append("theme toggle did not switch to light")
                    page.click("#theme")
                    if page.evaluate("document.documentElement.dataset.theme") != "dark":
                        result["a11y"].append("theme toggle did not switch to dark")
                    for problem in check_shell(page):
                        result["a11y"].append(f"shell {vp} {scheme}: {problem}")
                    for problem in check_home(page):
                        result["a11y"].append(f"overview {vp} {scheme}: {problem}")
                    hpath = out / f"overview-{vp}-{scheme}.png"
                    page.click("#tb-home")
                    page.screenshot(path=str(hpath), full_page=True)
                    result["shots"].append(str(hpath))
                    page.click("#tb-traffic")  # documented links, real or simulated, observed or configured
                    page.wait_for_selector("#tr-rows tr td:nth-child(3)", state="attached")
                    for problem in check_analysis(page):
                        result["a11y"].append(f"analysis {vp} {scheme}: {problem}")
                    tpath = out / f"traffic-{vp}-{scheme}.png"
                    page.screenshot(path=str(tpath), full_page=True)
                    result["shots"].append(str(tpath))
                    if page.locator("#tr-rows tr").count() < 5:
                        result["a11y"].append("traffic tab lists fewer than 5 links")
                    page.click("#tr-chips [data-plane] >> nth=1")  # a plane chip narrows the rows, All restores them
                    if page.locator("#tr-rows tr").count() >= page.evaluate("trRows.length") + 1:
                        result["a11y"].append("plane chip did not narrow the links")
                    page.click("#tr-chips [data-plane=all]")
                    page.click("#tr-zin")
                    if page.evaluate("trZoom") <= 1:
                        result["a11y"].append("zoom in did nothing")
                    page.click("#tr-zfit")
                    page.click("#tr-map [data-link] >> nth=0", force=True)  # inspector, then the path through that link
                    page.wait_for_selector("#tr-insp:not([hidden])")
                    page.click("#tr-follow")
                    page.wait_for_selector("#tr-path:not([hidden])")
                    if page.locator("#tr-rows tr").count() < 1:
                        result["a11y"].append("following a path left no links")
                    page.click("#tr-clear")
                    page.click("#tb-conn")  # connections tab: every entity listed with an address and a credential location
                    page.wait_for_selector("#conn-rows tr td code")
                    cpath = out / f"connections-{vp}-{scheme}.png"
                    page.screenshot(path=str(cpath), full_page=True)
                    result["shots"].append(str(cpath))
                    if page.locator("#conn-rows tr").count() < 8:
                        result["a11y"].append("connections tab lists fewer than 8 parts")
                    page.click("#tb-nodes")  # the Topology tab in its list view (check_3d covers the scene): the node list, the services, one switcher
                    page.evaluate(SYNTH_CLUSTER)
                    page.wait_for_timeout(300)
                    if page.get_attribute("#vw-list", "aria-pressed") != "true" or page.locator("#nodesmain:visible").count() != 1 or page.locator("#nodes-compute .node").count() < 1:
                        result["a11y"].append(f"Topology list view ({vp} {scheme}) is missing the node list or the switcher state")
                    page.evaluate("""onFlow({level: 0, cursor: 9, events: [{from: 'clients', to: 'bmc-farm', n: 3, err: 2, label: 'requests', nodes: []},
                        {from: 'clients', to: 'jira-mock', n: 2, label: 'requests', nodes: []}, {from: 'clients', to: 'teleport', n: 2, label: 'requests', nodes: []}, {from: 'injector', to: 'bmc-farm', n: 1, label: 'overheat on cn002', nodes: ['cn002']}],
                        errors: {'bmc-farm': 2}, totals: {'bmc-farm': 3, 'bcm-mock': 0, 'jira-mock': 2, 'gpu-exporter': 0, teleport: 2}, reachable: {'bmc-farm': true, 'bcm-mock': true, 'jira-mock': true, 'jira-real': true, 'gpu-exporter': true, teleport: true}})""")
                    page.wait_for_timeout(300)
                    if "2 errors" not in page.text_content("#timeline-feed"):
                        result["a11y"].append(f"errors have no text equivalent in the Timeline (#314): {page.text_content('#timeline-feed')[:80]!r}")
                    page.click("#menubtn")  # the top menu: opens as a disclosure, stays on screen, Escape closes it and returns focus
                    if page.get_attribute("#menubtn", "aria-expanded") != "true" or page.locator("#menu:visible").count() != 1:
                        result["a11y"].append("menu did not open")
                    mbox = page.locator("#menu").bounding_box() or {"x": -1, "y": -1, "width": 0, "height": 0}
                    if mbox["x"] < 0 or mbox["x"] + mbox["width"] > w + 1 or mbox["y"] + mbox["height"] > h + 1:
                        result["a11y"].append(f"menu does not fit the {vp} screen")
                    mpath = out / f"menu-{vp}-{scheme}.png"
                    page.screenshot(path=str(mpath))
                    result["shots"].append(str(mpath))
                    page.keyboard.press("Escape")
                    if page.locator("#menu:visible").count() or page.evaluate("document.activeElement.id") != "menubtn":
                        result["a11y"].append("Escape must close the menu and return focus to the Menu button")
                    sdpath = out / f"stackdown-{vp}-{scheme}.png"
                    for problem in check_stack_down(browser, base_url, ui_token, vp, (w, h), scheme, str(sdpath)):
                        result["a11y"].append(problem)
                    result["shots"].append(str(sdpath))
                    for problem in check_services_count(browser, base_url, ui_token, vp, (w, h), scheme):
                        result["a11y"].append(problem)
                    for problem in check_run_link(browser, base_url, ui_token, vp, (w, h), scheme):
                        result["a11y"].append(problem)
                    for problem in check_help_copy(browser, base_url, ui_token, vp, (w, h), scheme):
                        result["a11y"].append(problem)

                    hmpath = out / f"helpmap-{vp}-{scheme}.png"
                    for problem in check_help_map(browser, base_url, ui_token, vp, (w, h), scheme, str(hmpath)):
                        result["a11y"].append(problem)
                    result["shots"].append(str(hmpath))
                    spath = out / f"testrun-{vp}-{scheme}.png"
                    for problem in check_run(page, str(spath)):
                        result["a11y"].append(problem)
                    result["shots"].append(str(spath))
                    page.click("#planbtn")  # planner sheet: opens, estimates, reacts to a stepper press, shows the command
                    page.wait_for_function("document.querySelector('#pl-msg').textContent.length > 5")
                    page.click("[data-step=pl-cpu][data-d='-1']")
                    page.wait_for_function("document.querySelector('#pl-cmd').textContent.includes('--cpu-nodes') || document.querySelector('#pl-cmd').textContent.startsWith('Does not fit')")
                    page.wait_for_function("document.querySelector('#pl-review').textContent.includes('Removes')")  # 6d: the review names what Apply removes and restarts
                    rv = page.evaluate("({lines: document.querySelector('#pl-review').textContent, jobs: !document.querySelector('#pl-jobs').hidden, apply: document.querySelector('#pl-apply').disabled})")
                    if "cn004" not in rv["lines"] or "slurmctld" not in rv["lines"] or not rv["jobs"]:
                        result["a11y"].append(f"plan review ({vp} {scheme}): {rv}")
                    # a removed node with jobs: the tick gates Apply. The sheet's own read of the node states can land after the first set and hide the tick again, so set,
                    # read and tick in one step, repeated until the row is shown
                    page.wait_for_function("""(() => { planStates = {cn004: 'allocated'}; paintReview(); if (document.querySelector('#pl-ackrow').hidden) return false;
                      window.__ak = {row: true, blocked: document.querySelector('#pl-apply').disabled, stop: document.querySelector('#pl-jobs').className.includes('stop')};
                      const t = document.querySelector('#pl-ack'); t.checked = true; t.dispatchEvent(new Event('change')); return true; })()""")
                    ak = page.evaluate("window.__ak")
                    if not (ak["row"] and ak["blocked"] and ak["stop"]) or page.evaluate("document.querySelector('#pl-apply').disabled"):
                        result["a11y"].append(f"plan review: running jobs must block Apply until ticked ({vp} {scheme}): {ak}")
                    page.evaluate("planStates = null; paintReview()")
                    page.evaluate("(() => { change = {job: 7, label: 'apply-plan', state: 'running', started: 1, finished: null, stages: [{name: 'Build images', state: 'done', secs: 12.4}, {name: 'Nodes', state: 'running', secs: null}, {name: 'Login node', state: 'waiting', secs: null}]}; changes = []; paintProgress(7); })()")  # U5: the governor's stages, not the log text
                    pg = page.evaluate("({shown: !document.querySelector('#pl-prog').hidden, rows: [...document.querySelectorAll('#pl-stages li')].map(l => [...l.children].map(c => c.textContent).join(' ')), msg: document.querySelector('#pl-apply-msg').textContent})")
                    if not pg["shown"] or pg["rows"] != ["✓ Build images 12 s", "▶ Nodes running", "○ Login node waiting"] or "1 of 3 stages done" not in pg["msg"]:
                        result["a11y"].append(f"apply progress ({vp} {scheme}): {pg}")
                    ppath = out / f"plan-{vp}-{scheme}.png"
                    page.screenshot(path=str(ppath))
                    result["shots"].append(str(ppath))
                    box = page.locator("#plandlg").bounding_box()
                    if box["x"] < -1 or box["x"] + box["width"] > w + 1:
                        result["overflow"].append(f"plan sheet {vp} {scheme}")
                    page.click("#plan-close")
                    if page.locator("#plandlg[open]").count():
                        result["a11y"].append("plan sheet did not close")
                    page.click("#tb-nodes")
                    page.evaluate(SYNTH_CLUSTER)
                    page.evaluate("showNode('cn001')")  # node panel replaces the list in place: info and actions as two cards, traffic stays visible
                    page.wait_for_selector("#nodepane:not([hidden])")
                    page.wait_for_function("document.querySelector('#nodetext').textContent.includes('Name:')")
                    dpath = out / f"node-details-{vp}-{scheme}.png"
                    page.screenshot(path=str(dpath), full_page=True)
                    result["shots"].append(str(dpath))
                    if page.locator("dialog[open]").count():
                        result["a11y"].append("node panel must not open a dialog over the page")
                    sm = page.evaluate("({keys: [...document.querySelectorAll('#nodesum dt')].map(e => e.textContent), reach: $('nodereach').hidden})")
                    if not {"Reason", "Hardware", "Power", "Address", "BMC"} <= set(sm["keys"]) or sm["reach"]:
                        result["a11y"].append(f"node summary: {sm}")
                    if vp == "desktop" and page.locator("#nodeacts-fault .btn").count() < 3:
                        result["a11y"].append("node panel is missing its fault actions")
                    page.click("#node-back")
                    if not page.locator("#nodepane").is_hidden() or page.locator("#tree").is_hidden():
                        result["a11y"].append(f"node panel did not close ({vp} {scheme}: panel hidden={page.locator('#nodepane').is_hidden()} tree hidden={page.locator('#tree').is_hidden()})")
                    if vp == "desktop" and scheme == "dark":
                        result["a11y"].extend(check_hidden(page))
                    page.close()
            for w, h in ((1280, 900), (1920, 1080), (375, 812)):  # the Topology list view never overflows sideways
                page = browser.new_page(viewport={"width": w, "height": h}, bypass_csp=True)
                page.add_init_script(TEST_HOOK)
                page.goto(login_url(base_url, ui_token))
                page.wait_for_selector("#nodesmain", state="attached")
                page.wait_for_timeout(1200)
                page.evaluate(SYNTH_CLUSTER)
                page.wait_for_timeout(300)
                if page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"):
                    result["overflow"].append(f"topology list {w}x{h}")
                page.close()
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    return result


if __name__ == "__main__":
    res = capture(Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/workbench-ui-shots"))
    print("\n".join(res["shots"]))
    for key in ("console_errors", "overflow", "a11y"):
        for item in res[key]:
            print(f"{key}: {item}")
    sys.exit(1 if any(res[k] for k in ("console_errors", "overflow", "a11y")) else 0)
